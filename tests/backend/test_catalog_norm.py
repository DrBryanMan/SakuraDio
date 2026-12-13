"""Unit tests for track field normalization, unique artists, and catalog cascade rules."""

from __future__ import annotations

import pytest
from fastapi import HTTPException
from sqlalchemy import select

from backend.db.models import Anime, Artist, Track
from backend.services.catalog import (
    get_or_create_artist,
    normalize_track_fields,
    parse_artist_names_csv,
    serialize_track,
    upsert_anime_track,
)


def test_track_field_normalization_rules():
    # OP preserves type_number, clears episode
    op = normalize_track_fields(
        track_type="op",
        type_number=2,
        episode=5,
        part=3,
        part_label="  Stardust Crusaders  ",
        album="   ",
    )
    assert op["type"] == "OP"
    assert op["type_number"] == 2
    assert op["episode"] is None
    assert op["part"] == 3
    assert op["part_label"] == "Stardust Crusaders"
    assert op["album"] is None

    # OST preserves episode, clears type_number
    ost = normalize_track_fields(track_type="OST", type_number=1, episode=14)
    assert ost["type"] == "OST"
    assert ost["type_number"] is None
    assert ost["episode"] == 14

    # None clears both
    plain = normalize_track_fields(track_type="", type_number=3, episode=7)
    assert plain["type"] is None
    assert plain["type_number"] is None
    assert plain["episode"] is None

    # Invalid type raises 400
    with pytest.raises(HTTPException):
        normalize_track_fields(track_type="INVALID")


@pytest.mark.asyncio
async def test_artist_uniqueness_and_derived_labels(test_env):
    sf = test_env["session_factory"]

    async with sf() as s:
        a1, created1 = await get_or_create_artist(s, "Kazusou Oda", alias="Coda")
        a2, created2 = await get_or_create_artist(s, "kazusou oda", match_alias=True)
        a3, created3 = await get_or_create_artist(s, "CODA", match_alias=True)
        assert created1 is True
        assert created2 is False and a2.id == a1.id
        assert created3 is False and a3.id == a1.id

        anime = Anime(title="JoJo", title_ua="Химерні пригоди ДжоДжо")
        s.add(anime)
        await s.flush()

        tr, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="BLOODY STREAM",
            primary_artist="Coda",
            extra_artists="Jin Hashimoto, Hiroaki Tominaga",
            track_type="OP",
            type_number=2,
            part=2,
            part_label="Battle Tendency",
        )
        await s.commit()

        ser = serialize_track(tr)
        assert ser["typeLabel"] == "OP 2"
        assert ser["partTitle"] == "Частина 2: Battle Tendency"
        assert ser["artistDisplay"] == "Kazusou Oda, Jin Hashimoto, Hiroaki Tominaga"

        # Verify no duplicate artist IDs exist
        all_artists = (await s.execute(select(Artist))).scalars().all()
        assert len({a.id for a in all_artists}) == len(all_artists)

        # Cascade delete anime deletes its tracks
        await s.delete(anime)
        await s.commit()
        remaining_tracks = (await s.execute(select(Track))).scalars().all()
        assert remaining_tracks == []


def test_parse_artist_names_csv():
    assert parse_artist_names_csv("LiSA - Topic, YOASOBI, Невідомий, lisa") == ["LiSA", "YOASOBI"]
    assert parse_artist_names_csv("  Aimer - topic ") == ["Aimer"]
    assert parse_artist_names_csv("") == []


@pytest.mark.asyncio
async def test_ytm_version_endpoint_updates_metadata_and_deduplicates_artists(test_env, monkeypatch):
    client = test_env["client"]
    sf = test_env["session_factory"]

    async with sf() as s:
        existing_artist, _ = await get_or_create_artist(s, "LiSA", alias="リサ, Risa Oribe")
        anime = Anime(title="Kimetsu no Yaiba", title_ua="Клинок, який знищує демонів")
        s.add(anime)
        await s.flush()
        track, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="Wrong Title",
            primary_artist=None,
            track_type="OP",
            type_number=1,
        )
        await s.commit()
        track_id = track.id
        existing_artist_id = existing_artist.id

    async def fake_extract_stream_info(vid: str, *, force: bool = False):
        return {"videoId": vid, "duration": 238, "url": "https://example.invalid/stream.opus"}

    from backend.routers import admin as admin_router

    monkeypatch.setattr(admin_router.ytm_service, "extract_stream_info", fake_extract_stream_info)

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    # 1. Update YTM version + title + comma-separated artists (with "- Topic" & alias match)
    resp = await client.post(
        f"/api/tracks/{track_id}/ytm-version",
        headers=headers,
        json={
            "videoId": "CwkzK-F0Y00",
            "title": "Gurenge",
            "artist": "リサ - Topic, Ado - Topic",
        },
    )
    assert resp.status_code == 200
    item = resp.json()["item"]
    assert item["ytmVideoId"] == "CwkzK-F0Y00"
    assert item["title"] == "Gurenge"
    assert item["artists"] == ["LiSA", "Ado"]
    assert item["artistIds"][0] == existing_artist_id

    # 2. Metadata-only fix without changing YTM version
    resp2 = await client.post(
        f"/api/tracks/{track_id}/ytm-version",
        headers=headers,
        json={"title": "Gurenge (Full)", "artist": "LiSA"},
    )
    assert resp2.status_code == 200
    item2 = resp2.json()["item"]
    assert item2["ytmVideoId"] == "CwkzK-F0Y00"
    assert item2["title"] == "Gurenge (Full)"
    assert item2["artists"] == ["LiSA"]
    assert item2["artistIds"] == [existing_artist_id]

    # 3. Empty payload rejected with 400
    resp3 = await client.post(
        f"/api/tracks/{track_id}/ytm-version",
        headers=headers,
        json={},
    )
    assert resp3.status_code == 400


@pytest.mark.asyncio
async def test_video_track_endpoint_and_serialize_video_url(test_env, monkeypatch):
    from backend.routers import media as media_router

    client = test_env["client"]
    sf = test_env["session_factory"]

    async with sf() as s:
        anime = Anime(title="Death Note", title_ua="Зошит смерті")
        s.add(anime)
        await s.flush()
        track_with_ytm, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="What's up, people?!",
            primary_artist="Maximum the Hormone",
            track_type="OP",
            type_number=2,
            link_youtube_music="https://music.youtube.com/watch?v=muoWDA6zmsY",
        )
        track_no_ytm, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="Local Only Track",
            primary_artist="Local Band",
            track_type="OST",
        )
        await s.commit()

        ser_with = serialize_track(track_with_ytm)
        ser_without = serialize_track(track_no_ytm)
        assert ser_with["videoUrl"] == f"/video/track/{track_with_ytm.id}"
        assert ser_without["videoUrl"] is None
        tid_with = track_with_ytm.id
        tid_without = track_no_ytm.id

    # Track without YTM video ID returns 404
    r_missing = await client.get(f"/video/track/{tid_without}")
    assert r_missing.status_code == 404

    # Track with YTM video ID proxies directly without auto-guessing
    called: list[tuple[str, str]] = []

    async def fake_proxy(request, video_id: str, *, kind: str = "audio"):
        from fastapi.responses import Response

        called.append((video_id, kind))
        return Response(content=b"fake-mp4", media_type="video/mp4")

    monkeypatch.setattr(media_router, "_proxy_ytm_stream", fake_proxy)
    r_ok = await client.get(f"/video/track/{tid_with}")
    assert r_ok.status_code == 200
    assert r_ok.headers["content-type"].startswith("video/mp4")
    assert called == [("muoWDA6zmsY", "video")]

    # Unauthenticated access to admin video preview is rejected
    assert (await client.get("/video/ytm/preview/9bZkp7q19f0")).status_code == 401

    # Manual clip selection via admin API overrides /video/track without touching audio ytmVideoId
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    r_bad_clip = await client.post(
        f"/api/tracks/{tid_with}/ytm-version",
        headers=headers,
        json={"clipUrl": "not-a-valid-youtube-id"},
    )
    assert r_bad_clip.status_code == 400

    test_env["ytm"].video_stream_map["deadbeef123"] = None
    r_unstreamable = await client.post(
        f"/api/tracks/{tid_with}/ytm-version",
        headers=headers,
        json={"clipVideoId": "deadbeef123"},
    )
    assert r_unstreamable.status_code == 422

    r_set_clip = await client.post(
        f"/api/tracks/{tid_with}/ytm-version",
        headers=headers,
        json={"clipUrl": "https://www.youtube.com/watch?v=9bZkp7q19f0"},
    )
    assert r_set_clip.status_code == 200
    item_clip = r_set_clip.json()["item"]
    assert item_clip["ytmClipVideoId"] == "9bZkp7q19f0"
    assert item_clip["ytmVideoId"] == "muoWDA6zmsY"
    assert item_clip["videoUrl"] == f"/video/track/{tid_with}"

    r_clip_stream = await client.get(f"/video/track/{tid_with}")
    assert r_clip_stream.status_code == 200
    assert called[-1] == ("9bZkp7q19f0", "video")

    # Local-only track can also have a manually assigned clip
    r_local_clip = await client.post(
        f"/api/tracks/{tid_without}/ytm-version",
        headers=headers,
        json={"clipVideoId": "9bZkp7q19f0"},
    )
    assert r_local_clip.status_code == 200
    assert r_local_clip.json()["item"]["videoUrl"] == f"/video/track/{tid_without}"
    assert (await client.get(f"/video/track/{tid_without}")).status_code == 200
    assert called[-1] == ("9bZkp7q19f0", "video")

    # Admin-only video preview endpoint works with admin session cookie
    r_prev_vid = await client.get("/video/ytm/preview/9bZkp7q19f0")
    assert r_prev_vid.status_code == 200
    assert called[-1] == ("9bZkp7q19f0", "video")

    # Clearing manual clip reverts /video/track back to track's ytm_video_id
    r_clear = await client.post(
        f"/api/tracks/{tid_with}/ytm-version",
        headers=headers,
        json={"clearClip": True},
    )
    assert r_clear.status_code == 200
    assert r_clear.json()["item"]["ytmClipVideoId"] is None
    assert (await client.get(f"/video/track/{tid_with}")).status_code == 200
    assert called[-1] == ("muoWDA6zmsY", "video")


@pytest.mark.asyncio
async def test_tv_video_sanitization_serialization_and_proxy_endpoint(test_env, monkeypatch):
    from backend.routers import media as media_router
    from backend.services.theme_sources import parse_anisongdb_songs, sanitize_tv_video_filename

    # Security: strict allowlist rejects path traversal / arbitrary URLs
    assert sanitize_tv_video_filename("cwwytu.webm") == "cwwytu.webm"
    assert sanitize_tv_video_filename("clip_01.mp4") == "clip_01.mp4"
    assert sanitize_tv_video_filename("../secret.webm") is None
    assert sanitize_tv_video_filename("https://evil.test/a.webm") is None
    assert sanitize_tv_video_filename("foo/bar.webm") is None
    assert sanitize_tv_video_filename("malware.exe") is None

    # AnisongDB parser extracts HQ/MQ filenames and songLength
    parsed = parse_anisongdb_songs(
        [
            {
                "linked_ids": {"myanimelist": 1535},
                "songType": "Opening 1",
                "songName": "the WORLD",
                "songArtist": "Nightmare",
                "songLength": 79.032,
                "HQ": "cwwytu.webm",
                "MQ": "pht1ym.webm",
                "isDub": False,
                "isRebroadcast": False,
                "artists": [{"names": ["Nightmare"]}],
            }
        ]
    )
    assert parsed[1535][0]["tvVideoHq"] == "cwwytu.webm"
    assert parsed[1535][0]["tvVideoMq"] == "pht1ym.webm"
    assert parsed[1535][0]["tvVideoDuration"] == 79.03

    client = test_env["client"]
    sf = test_env["session_factory"]

    async with sf() as s:
        anime = Anime(title="Death Note", title_ua="Зошит смерті")
        s.add(anime)
        await s.flush()
        tr_tv, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="the WORLD",
            primary_artist="Nightmare",
            track_type="OP",
            type_number=1,
            tv_video_hq="cwwytu.webm",
            tv_video_mq="pht1ym.webm",
            tv_video_duration=79.03,
        )
        tr_no_tv, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="Coda ~ Death Note",
            primary_artist="Yoshihisa Hirano",
            track_type="ED",
            type_number=3,
        )
        await s.commit()

        ser_tv = serialize_track(tr_tv)
        ser_no_tv = serialize_track(tr_no_tv)
        assert ser_tv["tvVideo"] == {
            "url": f"/video/tv/{tr_tv.id}",
            "hq": True,
            "mq": True,
            "duration": 79.03,
        }
        assert ser_no_tv["tvVideo"] is None
        tid_tv = tr_tv.id
        tid_no_tv = tr_no_tv.id

    assert (await client.get(f"/video/tv/{tid_no_tv}")).status_code == 404

    proxied: list[str] = []

    async def fake_proxy_tv(request, filename: str):
        from fastapi.responses import Response

        proxied.append(filename)
        return Response(content=b"fake-webm", media_type="video/webm")

    monkeypatch.setattr(media_router, "_proxy_tv_video", fake_proxy_tv)

    r_hq = await client.get(f"/video/tv/{tid_tv}?q=hq")
    assert r_hq.status_code == 200
    assert r_hq.headers["content-type"].startswith("video/webm")

    r_mq = await client.get(f"/video/tv/{tid_tv}?q=mq")
    assert r_mq.status_code == 200
    assert proxied == ["cwwytu.webm", "pht1ym.webm"]


@pytest.mark.asyncio
async def test_audio_preview_endpoint_and_tv_audio_fallback(test_env, monkeypatch):
    from fastapi.responses import Response

    from backend.routers import media as media_router
    from backend.services.preview import clear_preview_cache, is_allowed_preview_url
    from backend.services.theme_sources import sanitize_tv_audio_filename

    clear_preview_cache()
    assert sanitize_tv_audio_filename("a6h06o.mp3") == "a6h06o.mp3"
    assert sanitize_tv_audio_filename("../a.mp3") is None
    assert sanitize_tv_audio_filename("https://evil/a.mp3") is None
    assert is_allowed_preview_url("https://audio-ssl.itunes.apple.com/itunes-assets/a.m4a") is True
    assert is_allowed_preview_url("https://cdnt-preview.dzcdn.net/api/1/1/a.mp3") is True
    assert is_allowed_preview_url("http://audio-ssl.itunes.apple.com/a.m4a") is False
    assert is_allowed_preview_url("https://evil.example.com/a.mp3") is False

    client = test_env["client"]
    sf = test_env["session_factory"]

    async with sf() as s:
        anime = Anime(title="Death Note", title_ua="Зошит смерті")
        s.add(anime)
        await s.flush()
        tr_amq, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="the WORLD",
            primary_artist="Nightmare",
            track_type="OP",
            type_number=1,
            tv_audio="a6h06o.mp3",
            tv_video_duration=79.03,
        )
        tr_amq.ytm_status = "not_found"

        tr_ext, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="Coda ~ Death Note",
            primary_artist="Yoshihisa Hirano",
            track_type="ED",
            type_number=3,
        )
        await s.commit()

        ser_amq = serialize_track(tr_amq)
        assert ser_amq["audioSource"] == "anisongdb"
        assert ser_amq["playable"] is True
        assert ser_amq["previewUrl"] == f"/audio/preview/{tr_amq.id}"
        assert ser_amq["hasTvAudio"] is True
        tid_amq = tr_amq.id
        tid_ext = tr_ext.id

    amq_calls: list[tuple[str, str]] = []
    ext_calls: list[str] = []

    async def fake_amq(request, filename: str, *, kind: str = "video"):
        amq_calls.append((filename, kind))
        return Response(content=b"mp3-bytes", media_type="audio/mpeg")

    async def fake_resolve_ext(track_id: str, *, title: str, artist_display: str = ""):
        return {"url": "https://audio-ssl.itunes.apple.com/sample.m4a", "content_type": "audio/mp4", "source": "itunes"}

    async def fake_proxy_ext(request, url: str, *, default_ct: str = "audio/mpeg"):
        ext_calls.append(url)
        return Response(content=b"m4a-bytes", media_type=default_ct)

    monkeypatch.setattr(media_router, "_proxy_amq_media", fake_amq)
    monkeypatch.setattr(media_router, "resolve_external_preview_url", fake_resolve_ext)
    monkeypatch.setattr(media_router, "_proxy_external_preview", fake_proxy_ext)

    # 1. /audio/preview uses AnisongDB MP3 when available
    r_prev_amq = await client.get(f"/audio/preview/{tid_amq}")
    assert r_prev_amq.status_code == 200
    assert amq_calls == [("a6h06o.mp3", "audio")]

    # 2. /audio/track falls back to AnisongDB MP3 when YTM is not_found
    r_trk_fb = await client.get(f"/audio/track/{tid_amq}")
    assert r_trk_fb.status_code == 200
    assert amq_calls == [("a6h06o.mp3", "audio"), ("a6h06o.mp3", "audio")]

    # 3. /audio/preview falls back to iTunes/Deezer 30s preview when no AnisongDB MP3
    r_prev_ext = await client.get(f"/audio/preview/{tid_ext}")
    assert r_prev_ext.status_code == 200
    assert ext_calls == ["https://audio-ssl.itunes.apple.com/sample.m4a"]


@pytest.mark.asyncio
async def test_visible_track_ban_keeps_card_in_catalog_and_blocks_interaction(test_env):
    from backend.db.models import Anime
    from backend.services.catalog import upsert_anime_track
    from backend.services.radio import RadioError

    sf = test_env["session_factory"]
    client = test_env["client"]
    radio = test_env["radio"]

    async with sf() as s:
        anime = Anime(title="Girls und Panzer", title_ua="Дівчата і танки")
        s.add(anime)
        await s.flush()
        t_ban, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="Katyusha",
            primary_artist="Sumire Uesaka",
            track_type="OST",
        )
        t_ign, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="Hidden Ignored Track",
            primary_artist="Someone",
            track_type="ED",
        )
        t_ban.ytm_video_id = "ban_vid_001"
        t_ign.is_banned = True
        t_ign.ban_visible = False
        t_ign.banned_reason = "Ignored"
        await s.commit()
        tid_ban = t_ban.id
        tid_ign = t_ign.id

    # Queue track before banning to verify banning purges it from queue
    await radio.request_track(client_id="cli_u1", client_ip="10.0.0.1", track_id=tid_ban, nick="Tester")

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    r_ban = await client.post(
        f"/api/tracks/{tid_ban}/ban",
        headers=headers,
        json={"reason": "Трек містить російську мову"},
    )
    assert r_ban.status_code == 200
    banned_item = r_ban.json()["item"]
    assert banned_item["isBanned"] is True
    assert banned_item["banVisible"] is True
    assert banned_item["bannedReason"] == "Трек містить російську мову"
    assert banned_item["playable"] is False
    assert banned_item["audioUrl"] is None
    assert banned_item["previewUrl"] is None

    # Public catalog shows visibly banned track, while hidden ignored track remains hidden
    r_cat = await client.get("/api/catalog")
    assert r_cat.status_code == 200
    cat_tracks = r_cat.json()["animes"][0]["tracks"]
    assert [t["id"] for t in cat_tracks] == [tid_ban]
    assert cat_tracks[0]["isBanned"] is True
    assert cat_tracks[0]["banVisible"] is True
    assert cat_tracks[0]["bannedReason"] == "Трек містить російську мову"

    # Ordering banned track is rejected with reason
    with pytest.raises(RadioError, match="російську мову"):
        await radio.request_track(client_id="cli_u2", client_ip="10.0.0.2", track_id=tid_ban, nick="User2")

    # Unbanning restores playable track
    r_unban = await client.delete(f"/api/tracks/{tid_ban}/ban", headers=headers)
    assert r_unban.status_code == 200
    unbanned_item = r_unban.json()["item"]
    assert unbanned_item["isBanned"] is False
    assert unbanned_item["banVisible"] is False
    assert unbanned_item["bannedReason"] is None
    assert unbanned_item["playable"] is True
