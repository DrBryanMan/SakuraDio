"""Tests for anime & artist rich metadata enrichment, fallbacks, CRUD, and bulk sync endpoints."""

from __future__ import annotations

import httpx
import pytest
from sqlalchemy import select

from backend.db.models import Anime, Artist, Track, TrackArtist
from backend.services.animethemes import fetch_anilist_anime_metadata, fetch_anilist_staff_photo
from backend.services.catalog import (
    enrich_anime_metadata,
    enrich_artist_metadata,
    serialize_anime,
    serialize_artist,
)
from backend.services.hikka import (
    clear_hikka_detail_cache,
    fetch_hikka_anime_detail,
    search_hikka_person_metadata,
)
from backend.services.theme_sources import person_names_match


# (no module-level token header needed; tests log in via /api/auth/login)


def _mock_async_client(monkeypatch, module, handler):
    transport = httpx.MockTransport(handler)

    class _PatchedClient(httpx.AsyncClient):
        def __init__(self, *args, **kwargs):
            kwargs.pop("transport", None)
            kwargs["transport"] = transport
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(module.httpx, "AsyncClient", _PatchedClient)


def test_person_names_match_strict_and_reversed():
    assert person_names_match(["Kenshi Yonezu"], ["Kenshi Yonezu"])
    assert person_names_match(["Kenshi Yonezu"], ["Yonezu Kenshi"])
    assert person_names_match(["Eve"], ["EVE"])
    assert person_names_match(["milet"], ["milet", "ミレイ"])
    assert not person_names_match(["milet"], ["milktub"])
    assert not person_names_match(["YOASOBI"], ["Ayase"])


@pytest.mark.asyncio
async def test_hikka_detail_and_people_search(monkeypatch):
    import backend.services.hikka as hikka_mod

    clear_hikka_detail_cache()

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/anime/sousou-no-frieren":
            return httpx.Response(
                200,
                json={
                    "mal_id": 52991,
                    "slug": "sousou-no-frieren",
                    "title_en": "Frieren: Beyond Journey's End",
                    "title_ja": "Sousou no Frieren",
                    "title_ua": "Проводжальниця Фрірен",
                    "image": "https://cdn.hikka.io/frieren-poster.jpg",
                    "year": 2023,
                    "season": "fall",
                    "media_type": "tv",
                    "status": "finished",
                    "episodes_total": 28,
                    "score": 9.3,
                    "genres": [
                        {"name_ua": "Пригоди", "name_en": "Adventure"},
                        {"name_ua": "Драма", "name_en": "Drama"},
                        {"name_ua": "Фентезі", "name_en": "Fantasy"},
                    ],
                    "companies": [
                        {"type": "studio", "company": {"name": "Madhouse"}},
                        {"type": "producer", "company": {"name": "Aniplex"}},
                    ],
                    "ost": [],
                },
            )
        if request.url.path == "/people":
            return httpx.Response(
                200,
                json={
                    "list": [
                        {
                            "slug": "milktub",
                            "name_en": "milktub",
                            "image": "https://cdn.hikka.io/milktub.jpg",
                            "description_ua": "Інший гурт",
                        },
                        {
                            "slug": "kenshi-yonezu",
                            "name_en": "Yonezu Kenshi",
                            "name_native": "米津玄師",
                            "synonyms": [],
                            "image": "https://cdn.hikka.io/yonezu.jpg",
                            "description_ua": "<p>Японський [b]співак[/b] і продюсер.</p>",
                        },
                    ]
                },
            )
        return httpx.Response(404)

    _mock_async_client(monkeypatch, hikka_mod, handler)

    det = await fetch_hikka_anime_detail("sousou-no-frieren")
    assert det is not None
    assert det["title"] == "Frieren: Beyond Journey's End"
    assert det["titleJa"] == "Sousou no Frieren"
    assert det["titleUa"] == "Проводжальниця Фрірен"
    assert det["year"] == 2023
    assert det["season"] == "fall"
    assert det["mediaType"] == "tv"
    assert det["status"] == "finished"
    assert det["episodes"] == 28
    assert det["score"] == 9.3
    assert det["studio"] == "Madhouse"
    assert det["genres"] == ["Пригоди", "Драма", "Фентезі"]
    assert "synopsis" not in det

    person = await search_hikka_person_metadata("Kenshi Yonezu")
    assert person is not None
    assert person["photo"] == "https://cdn.hikka.io/yonezu.jpg"
    assert person["bio"] == "Японський співак і продюсер."

    mismatch = await search_hikka_person_metadata("milet")
    assert mismatch is None


@pytest.mark.asyncio
async def test_anilist_anime_banner_and_staff_photo(monkeypatch):
    import backend.services.animethemes as at_mod

    def handler(request: httpx.Request) -> httpx.Response:
        body = request.read().decode("utf-8")
        if "bannerImage" in body:
            return httpx.Response(
                200,
                json={
                    "data": {
                        "Media": {
                            "id": 154587,
                            "bannerImage": "https://s4.anilist.co/file/anilistcdn/media/anime/banner/154587.jpg",
                            "format": "TV",
                            "status": "FINISHED",
                            "episodes": 28,
                            "season": "FALL",
                            "seasonYear": 2023,
                            "averageScore": 91,
                            "genres": ["Adventure", "Drama"],
                            "studios": {"nodes": [{"name": "Madhouse"}]},
                        }
                    }
                },
            )
        return httpx.Response(
            200,
            json={
                "data": {
                    "Page": {
                        "staff": [
                            {
                                "id": 1,
                                "name": {"full": "Fake Placeholder", "native": None, "alternative": []},
                                "image": {"large": "https://s4.anilist.co/default.jpg"},
                            },
                            {
                                "id": 2,
                                "name": {"full": "milet", "native": "milet", "alternative": ["Milet"]},
                                "image": {"large": "https://s4.anilist.co/staff/milet.jpg"},
                            },
                        ]
                    }
                }
            },
        )

    _mock_async_client(monkeypatch, at_mod, handler)

    ani = await fetch_anilist_anime_metadata(52991)
    assert ani is not None
    assert ani["banner"] == "https://s4.anilist.co/file/anilistcdn/media/anime/banner/154587.jpg"
    assert ani["score"] == 9.1
    assert ani["studio"] == "Madhouse"

    photo = await fetch_anilist_staff_photo("milet")
    assert photo == "https://s4.anilist.co/staff/milet.jpg"

    no_placeholder = await fetch_anilist_staff_photo("Fake Placeholder")
    assert no_placeholder is None


@pytest.mark.asyncio
async def test_enrichment_preserves_local_media_and_ukrainian_bio(test_env, monkeypatch):
    import backend.routers.admin as admin_mod
    import backend.services.catalog as cat_mod

    async def fake_hikka_detail(slug: str, **_kwargs):
        return {
            "malId": 52991,
            "hikkaSlug": slug,
            "titleUa": "Проводжальниця Фрірен",
            "poster": "https://cdn.hikka.io/remote-poster.jpg",
            "year": 2023,
            "season": "fall",
            "mediaType": "tv",
            "status": "finished",
            "episodes": 28,
            "score": 9.3,
            "studio": "Madhouse",
            "genres": ["Пригоди", "Фентезі"],
        }

    async def fake_anilist(mal_id: int):
        return {
            "banner": "https://s4.anilist.co/banner-frieren.jpg",
            "year": 2023,
            "season": "fall",
            "mediaType": "tv",
            "status": "finished",
            "episodes": 28,
            "score": 9.1,
            "studio": "Madhouse",
            "genres": ["Adventure"],
        }

    async def fake_ytm(name: str, *, alias: str | None = None):
        return {
            "photo": "https://lh3.googleusercontent.com/ytm=w544-h544",
            "banner": "https://lh3.googleusercontent.com/banner=w1920-h800",
            "bio": "English YTM bio.",
            "subscribers": "7.5M",
            "ytmChannelId": "UC123",
            "linkYoutubeMusic": "https://music.youtube.com/channel/UC123",
        }

    async def fake_hikka_person(name: str, *, alias: str | None = None):
        return None

    async def fake_anilist_staff(name: str, *, alias: str | None = None):
        return "https://s4.anilist.co/staff/fallback.jpg"

    monkeypatch.setattr(cat_mod, "fetch_hikka_anime_detail", fake_hikka_detail)
    monkeypatch.setattr(cat_mod, "fetch_anilist_anime_metadata", fake_anilist)
    monkeypatch.setattr(cat_mod, "fetch_artist_metadata", fake_ytm)
    monkeypatch.setattr(cat_mod, "search_hikka_person_metadata", fake_hikka_person)
    monkeypatch.setattr(cat_mod, "fetch_anilist_staff_photo", fake_anilist_staff)

    async with test_env["session_factory"]() as session:
        anime = Anime(
            mal_id=52991,
            hikka_slug="sousou-no-frieren",
            title="Frieren",
            poster="/media/custom-poster.png",
        )
        artist = Artist(
            name="YOASOBI",
            name_normalized="yoasobi",
            photo="/media/custom-photo.png",
            bio="Український переклад біографії.",
        )
        session.add_all([anime, artist])
        await session.flush()

        changed_anime = await enrich_anime_metadata(session, anime, force=True)
        assert changed_anime is True
        # Local poster must NOT be overwritten, and anime banners are intentionally not pulled
        assert anime.poster == "/media/custom-poster.png"
        assert anime.banner is None
        assert anime.year == 2023
        assert anime.studio == "Madhouse"
        ser_anime = serialize_anime(anime, include_tracks=False)
        assert ser_anime["genres"] == ["Пригоди", "Фентезі"]
        assert "synopsis" not in ser_anime

        changed_artist = await enrich_artist_metadata(session, artist, force=True)
        assert changed_artist is True
        # Local photo & Ukrainian bio must NOT be overwritten by remote English data
        assert artist.photo == "/media/custom-photo.png"
        assert artist.bio == "Український переклад біографії."
        assert artist.banner == "https://lh3.googleusercontent.com/banner=w1920-h800"
        assert artist.subscribers == "7.5M"
        ser_artist = serialize_artist(artist)
        assert ser_artist["links"]["youtubeMusic"] == "https://music.youtube.com/channel/UC123"


@pytest.mark.asyncio
async def test_admin_crud_and_sync_endpoints(test_env, monkeypatch):
    import backend.routers.admin as admin_mod
    import backend.services.catalog as cat_mod

    async def fake_anime_fetch(title: str, title_ua=None, mal_id=None, hikka_slug=None):
        return {
            "malId": mal_id or 5114,
            "hikkaSlug": hikka_slug or "fmab",
            "titleUa": title_ua or "Сталевий алхімік",
            "poster": "https://cdn.hikka.io/fmab.jpg",
            "banner": "https://s4.anilist.co/fmab-banner.jpg",
            "year": 2009,
            "season": "spring",
            "mediaType": "tv",
            "status": "finished",
            "episodes": 64,
            "score": 9.1,
            "studio": "Bones",
            "genres": ["Екшн", "Пригоди"],
        }

    async def fake_artist_fetch(name: str, alias=None):
        return {
            "photo": "https://s4.anilist.co/yui.jpg",
            "banner": "https://ytm.example/yui-banner.jpg",
            "bio": "Japanese singer-songwriter.",
            "subscribers": "500K",
            "ytmChannelId": "UCyui",
            "linkYoutubeMusic": "https://music.youtube.com/channel/UCyui",
        }

    monkeypatch.setattr(cat_mod, "fetch_anime_external_metadata", fake_anime_fetch)
    monkeypatch.setattr(cat_mod, "fetch_artist_external_metadata", fake_artist_fetch)
    monkeypatch.setattr(admin_mod, "fetch_anime_external_metadata", fake_anime_fetch)
    monkeypatch.setattr(admin_mod, "fetch_artist_external_metadata", fake_artist_fetch)

    async with test_env["session_factory"]() as session:
        anime = Anime(title="Fullmetal Alchemist: Brotherhood", mal_id=5114)
        artist = Artist(name="YUI", name_normalized="yui")
        session.add_all([anime, artist])
        await session.flush()
        track = Track(anime_id=anime.id, title="again", type="OP", type_number=1)
        session.add(track)
        await session.flush()
        session.add(TrackArtist(track_id=track.id, artist_id=artist.id, position=0))
        await session.commit()
        anime_id = anime.id
        artist_id = artist.id

    client: AsyncClient = test_env["client"]
    login_res = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login_res.status_code == 200
    login_data = login_res.json()
    admin_hdr = {
        "Authorization": f"Bearer {login_data['bearerToken']}",
        "X-CSRF-Token": login_data["csrfToken"],
    }

    # Bulk missing sync for animes & artists
    res_bulk_anime = await client.post("/api/admin/animes/sync-metadata-missing", headers=admin_hdr)
    assert res_bulk_anime.status_code == 200
    assert res_bulk_anime.json()["updated"] == 1

    res_bulk_artist = await client.post("/api/admin/artists/sync-metadata-missing", headers=admin_hdr)
    assert res_bulk_artist.status_code == 200
    assert res_bulk_artist.json()["updated"] == 1

    # Single PUT updates with new metadata fields
    res_put_anime = await client.put(
        f"/api/animes/{anime_id}",
        headers=admin_hdr,
        json={
            "title": "Fullmetal Alchemist: Brotherhood",
            "titleUa": "Сталевий алхімік: Братерство",
            "banner": "https://cdn.example/custom-banner.jpg",
            "year": 2009,
            "season": "spring",
            "mediaType": "tv",
            "status": "finished",
            "episodes": 64,
            "score": 9.2,
            "studio": "Bones",
            "genres": "Екшн, Пригоди, Драма",
        },
    )
    assert res_put_anime.status_code == 200
    anime_item = res_put_anime.json()["item"]
    assert anime_item["banner"] == "https://cdn.example/custom-banner.jpg"
    assert anime_item["genres"] == ["Екшн", "Пригоди", "Драма"]
    assert anime_item["score"] == 9.2

    res_put_artist = await client.put(
        f"/api/artists/{artist_id}",
        headers=admin_hdr,
        json={
            "name": "YUI",
            "alias": "ЮІ",
            "banner": "https://cdn.example/yui-custom.jpg",
            "bio": "Японська співачка та авторка пісень.",
            "linkSpotify": "https://open.spotify.com/artist/123",
        },
    )
    assert res_put_artist.status_code == 200
    art_item = res_put_artist.json()["item"]
    assert art_item["bio"] == "Японська співачка та авторка пісень."
    assert art_item["links"]["spotify"] == "https://open.spotify.com/artist/123"

    # Catalog endpoint exposes all rich metadata
    cat_res = await client.get("/api/catalog")
    assert cat_res.status_code == 200
    cat = cat_res.json()
    assert cat["animes"][0]["studio"] == "Bones"
    assert cat["artists"][0]["banner"] == "https://cdn.example/yui-custom.jpg"


def test_extract_ytm_channel_id_and_handle():
    from backend.services.ytm import extract_ytm_channel_id, extract_ytm_handle

    cid = "UCqEfdAPzd22ZZSqbDOQQGMQ"
    assert extract_ytm_channel_id(cid) == cid
    assert extract_ytm_channel_id(f"https://music.youtube.com/channel/{cid}?si=abc") == cid
    assert extract_ytm_channel_id(f"https://www.youtube.com/channel/{cid}/releases") == cid
    assert extract_ytm_channel_id(f"https://music.youtube.com/browse/{cid}") == cid
    assert extract_ytm_channel_id("https://music.youtube.com/watch?v=dQw4w9WgXcQ") is None
    assert extract_ytm_channel_id("not-a-channel") is None

    assert extract_ytm_handle("@LiSA_OLiVE") == "@LiSA_OLiVE"
    assert extract_ytm_handle("https://www.youtube.com/@LiSA_OLiVE/videos") == "@LiSA_OLiVE"
    assert extract_ytm_handle("https://music.youtube.com/@LiSA_OLiVE") == "@LiSA_OLiVE"
    assert extract_ytm_handle("https://example.com/@LiSA_OLiVE") is None


@pytest.mark.asyncio
async def test_replace_artist_ytm_source_and_candidates(test_env, monkeypatch):
    import backend.routers.admin as admin_mod
    import backend.services.catalog as cat_mod

    blackpink_cid = "UC35HKvKqaL4s_Blackpink01"
    jp_lisa_cid = "UCqEfdAPzd22ZZSqbDOQQGMQ"

    async def fake_resolve(raw: str | None):
        if raw and "@LiSA_OLiVE" in raw:
            return jp_lisa_cid
        from backend.services.ytm import extract_ytm_channel_id

        return extract_ytm_channel_id(raw)

    async def fake_by_channel(channel_id: str):
        if channel_id == jp_lisa_cid:
            return {
                "name": "LiSA",
                "photo": "https://lh3.googleusercontent.com/jp-lisa=w544-h544",
                "banner": None,  # deliberately absent to verify stale Blackpink banner is cleared
                "bio": "Risa Oribe, better known by her stage name LiSA, is a Japanese singer.",
                "subscribers": "3.2M",
                "ytmChannelId": jp_lisa_cid,
                "linkYoutubeMusic": f"https://music.youtube.com/channel/{jp_lisa_cid}",
            }
        return None

    async def fake_search_by_name(name: str, *, alias: str | None = None):
        raise AssertionError("sync-metadata must not search by name when ytm_channel_id is pinned")

    async def fake_search_artists(query: str, limit: int = 10):
        return [
            {
                "channelId": blackpink_cid,
                "name": "LISA",
                "photo": "https://lh3.googleusercontent.com/bp-lisa",
                "subscribers": "20M",
                "url": f"https://music.youtube.com/channel/{blackpink_cid}",
                "source": "search",
            },
            {
                "channelId": jp_lisa_cid,
                "name": "LiSA",
                "photo": "https://lh3.googleusercontent.com/jp-lisa",
                "subscribers": "3.2M",
                "url": f"https://music.youtube.com/channel/{jp_lisa_cid}",
                "source": "search",
            },
        ]

    async def fake_detect_from_tracks(video_ids: list[str], *, expected_name: str = "", expected_alias: str | None = None):
        assert "CwkzK-F0Y00" in video_ids
        return [
            {
                "channelId": jp_lisa_cid,
                "name": "LiSA",
                "photo": "https://lh3.googleusercontent.com/jp-lisa",
                "subscribers": "3.2M",
                "url": f"https://music.youtube.com/channel/{jp_lisa_cid}",
                "source": "tracks",
            }
        ]

    async def fake_hikka_person(name: str, *, alias: str | None = None):
        return {"photo": None, "bio": "Ріса Орібе (LiSA) — японська співачка.", "slug": "lisa"}

    for ytm_obj in (admin_mod.ytm_service, cat_mod.ytm_service):
        monkeypatch.setattr(ytm_obj, "resolve_artist_channel_id", fake_resolve)
        monkeypatch.setattr(ytm_obj, "fetch_artist_metadata_by_channel", fake_by_channel)
        monkeypatch.setattr(ytm_obj, "search_artists", fake_search_artists)
        monkeypatch.setattr(ytm_obj, "detect_artist_channels_from_tracks", fake_detect_from_tracks)
    monkeypatch.setattr(cat_mod, "fetch_artist_metadata", fake_search_by_name)
    monkeypatch.setattr(cat_mod, "search_hikka_person_metadata", fake_hikka_person)

    async with test_env["session_factory"]() as session:
        anime = Anime(title="Demon Slayer", mal_id=38000)
        artist = Artist(
            name="LiSA",
            name_normalized="lisa",
            photo="https://lh3.googleusercontent.com/bp-lisa",
            banner="https://lh3.googleusercontent.com/bp-banner",
            bio="Lalisa Manobal (BLACKPINK).",
            subscribers="20M",
            ytm_channel_id=blackpink_cid,
            link_youtube_music=f"https://music.youtube.com/channel/{blackpink_cid}",
        )
        session.add_all([anime, artist])
        await session.flush()
        track = Track(
            anime_id=anime.id,
            title="Gurenge",
            type="OP",
            type_number=1,
            ytm_video_id="CwkzK-F0Y00",
            ytm_status="found",
        )
        session.add(track)
        await session.flush()
        session.add(TrackArtist(track_id=track.id, artist_id=artist.id, position=0))
        await session.commit()
        artist_id = artist.id
        track_id = track.id

    client: AsyncClient = test_env["client"]
    login_res = await client.post("/api/auth/login", json={"password": "secret123"})
    login_data = login_res.json()
    admin_hdr = {
        "Authorization": f"Bearer {login_data['bearerToken']}",
        "X-CSRF-Token": login_data["csrfToken"],
    }

    # 1. Candidates endpoint puts track-detected Japanese LiSA first and deduplicates
    cand_res = await client.get(f"/api/artists/{artist_id}/ytm-candidates", headers=admin_hdr)
    assert cand_res.status_code == 200
    cand_body = cand_res.json()
    assert cand_body["currentChannelId"] == blackpink_cid
    assert [c["channelId"] for c in cand_body["items"]] == [jp_lisa_cid, blackpink_cid]
    assert cand_body["items"][0]["source"] == "tracks"

    # 2. Replace artist via @handle URL; stale banner is cleared, Hikka UA bio applied, track link preserved
    rep_res = await client.post(
        f"/api/artists/{artist_id}/ytm-source",
        headers=admin_hdr,
        json={"url": "https://www.youtube.com/@LiSA_OLiVE", "includeHikka": True},
    )
    assert rep_res.status_code == 200
    item = rep_res.json()["item"]
    assert item["ytmChannelId"] == jp_lisa_cid
    assert item["links"]["youtubeMusic"] == f"https://music.youtube.com/channel/{jp_lisa_cid}"
    assert item["photo"] == "https://lh3.googleusercontent.com/jp-lisa=w544-h544"
    assert item["banner"] is None
    assert item["subscribers"] == "3.2M"
    assert item["bio"] == "Ріса Орібе (LiSA) — японська співачка."
    assert item["trackIds"] == [track_id]

    # 3. Subsequent sync-metadata uses pinned ytm_channel_id (does NOT fall back to name search)
    sync_res = await client.post(f"/api/artists/{artist_id}/sync-metadata", headers=admin_hdr)
    assert sync_res.status_code == 200
    assert sync_res.json()["item"]["ytmChannelId"] == jp_lisa_cid

    # 4. Manual PUT with linkYoutubeMusic also updates ytm_channel_id
    put_res = await client.put(
        f"/api/artists/{artist_id}",
        headers=admin_hdr,
        json={"name": "LiSA", "linkYoutubeMusic": f"https://music.youtube.com/channel/{blackpink_cid}"},
    )
    assert put_res.status_code == 200
    assert put_res.json()["item"]["ytmChannelId"] == blackpink_cid
