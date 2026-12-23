"""Tests for manual backups API (auth, path traversal guard, list/download) and selective catalog JSON sync."""

from __future__ import annotations

import gzip
from pathlib import Path

import pytest

from backend.db.models import Anime, Track
from backend.services.backups import resolve_backup_path
from backend.services.ytm_audit import ytm_verified_store


def test_resolve_backup_path_blocks_traversal(tmp_path, monkeypatch):
    from backend.config import settings

    monkeypatch.setattr(settings, "media_dir", tmp_path / "media")
    bdir = tmp_path / "backups"
    bdir.mkdir(parents=True)
    monkeypatch.setenv("BACKUP_DIR", str(bdir))

    with pytest.raises(ValueError):
        resolve_backup_path("../secret.gz")
    with pytest.raises(ValueError):
        resolve_backup_path("not-sakuradio.gz")
    with pytest.raises(ValueError):
        resolve_backup_path("sakuradio-123.sql")
    with pytest.raises(FileNotFoundError):
        resolve_backup_path("sakuradio-20261221-000000.sqlite.gz")


@pytest.mark.asyncio
async def test_manual_backup_list_download_and_catalog_sync(test_env, monkeypatch, tmp_path):
    from backend.config import settings

    client = test_env["client"]
    sf = test_env["session_factory"]
    bdir = tmp_path / "backups"
    bdir.mkdir(parents=True)
    monkeypatch.setenv("BACKUP_DIR", str(bdir))

    # Auth required
    assert (await client.get("/api/admin/backups")).status_code == 401
    assert (await client.get("/api/admin/sync/export-catalog")).status_code == 401

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    # Seed one valid backup archive and verify list + download
    sample_gz = bdir / "sakuradio-20261221-120000.sqlite.gz"
    with gzip.open(sample_gz, "wb") as fh:
        fh.write(b"fake sqlite dump")

    r_list = await client.get("/api/admin/backups", headers=headers)
    assert r_list.status_code == 200
    assert r_list.json()["items"][0]["filename"] == sample_gz.name

    r_dl = await client.get(f"/api/admin/backups/{sample_gz.name}", headers=headers)
    assert r_dl.status_code == 200
    assert r_dl.content == sample_gz.read_bytes()

    # Seed anime + track for selective catalog sync
    async with sf() as s:
        anime = Anime(title="Sync Anime", mal_id=99911)
        s.add(anime)
        await s.flush()
        tr = Track(
            anime_id=anime.id,
            title="I'm ALIVE!",
            type="ED",
            ytm_video_id="badVid00001",
            ytm_status="resolved",
            mood="energetic",
        )
        s.add(tr)
        await s.commit()
        tid = tr.id

    # Export catalog JSON
    r_exp = await client.get("/api/admin/sync/export-catalog", headers=headers)
    assert r_exp.status_code == 200
    bundle = r_exp.json()
    assert bundle["format"] == "sakuradio-catalog-sync-v2"
    assert bundle["trackCount"] == 1

    # Simulate local edit in exported bundle (replace YTM + mood + verified cache)
    bundle["tracks"][0]["ytmVideoId"] = "goodVid0001"
    bundle["tracks"][0]["ytmStatus"] = "resolved"
    bundle["tracks"][0]["mood"] = "calm"
    bundle["tracks"][0]["moodLocked"] = True
    bundle["verifiedCache"] = {
        tid: {"videoId": "goodVid0001", "source": "replaced", "metaScore": 1.08, "audioChecked": False}
    }

    # 1. Dry-run preview must NOT modify DB
    r_dry = await client.post(
        "/api/admin/sync/import-catalog",
        json={"data": bundle, "dryRun": True, "applyYtm": True, "applyMood": True, "applyVerified": True},
        headers=headers,
    )
    assert r_dry.status_code == 200
    dry_data = r_dry.json()
    assert dry_data["dryRun"] is True
    assert dry_data["ytmChanged"] == 1
    assert dry_data["moodChanged"] == 1
    assert dry_data["verifiedMerged"] == 1

    async with sf() as s:
        still_old = await s.get(Track, tid)
        assert still_old is not None and still_old.ytm_video_id == "badVid00001"

    # 2. Real apply updates track + verified cache
    ytm_verified_store.clear()
    r_apply = await client.post(
        "/api/admin/sync/import-catalog",
        json={"data": bundle, "dryRun": False, "applyYtm": True, "applyMood": True, "applyVerified": True},
        headers=headers,
    )
    assert r_apply.status_code == 200
    assert r_apply.json()["ytmChanged"] == 1

    async with sf() as s:
        updated = await s.get(Track, tid)
        assert updated is not None
        assert updated.ytm_video_id == "goodVid0001"
        assert updated.mood == "calm"
        assert updated.mood_locked is True

    assert ytm_verified_store.is_verified(tid, "goodVid0001") is True
    ytm_verified_store.clear()


@pytest.mark.asyncio
async def test_remote_pull_and_push_endpoints(test_env, monkeypatch):
    from backend.services import backups as backups_svc

    client = test_env["client"]
    sf = test_env["session_factory"]

    # Static ADMIN_TOKEN Bearer header must authorize admin endpoints (used by direct remote sync)
    r_tok_ok = await client.get(
        "/api/admin/sync/export-catalog",
        headers={"Authorization": "Bearer tok_test_admin"},
    )
    assert r_tok_ok.status_code == 200
    r_tok_bad = await client.get(
        "/api/admin/sync/export-catalog",
        headers={"Authorization": "Bearer wrong_token"},
    )
    assert r_tok_bad.status_code == 401

    assert (await client.post("/api/admin/sync/remote/pull", json={})).status_code == 401
    assert (await client.post("/api/admin/sync/remote/push", json={})).status_code == 401

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    async with sf() as s:
        anime = Anime(title="Remote Sync Anime", mal_id=88822)
        s.add(anime)
        await s.flush()
        tr = Track(
            anime_id=anime.id,
            title="Remote Track",
            type="OP",
            ytm_video_id="oldVid00001",
            ytm_status="resolved",
        )
        s.add(tr)
        await s.commit()
        tid = tr.id

    # Validation error when URL/token missing
    r_bad = await client.post("/api/admin/sync/remote/pull", json={"remoteUrl": "ftp://bad"}, headers=headers)
    assert r_bad.status_code == 400

    class FakeResp:
        def __init__(self, status_code, payload):
            self.status_code = status_code
            self._payload = payload

        def json(self):
            return self._payload

    captured_calls: list[tuple[str, str, dict | None]] = []

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url, headers=None):
            captured_calls.append(("GET", url, None))
            assert headers and headers["Authorization"] == "Bearer tok_remote"
            return FakeResp(
                200,
                {
                    "format": "sakuradio-catalog-sync-v1",
                    "trackCount": 1,
                    "tracks": [
                        {
                            "id": tid,
                            "malId": 88822,
                            "title": "Remote Track",
                            "type": "OP",
                            "ytmVideoId": "newVid00002",
                            "ytmStatus": "resolved",
                        }
                    ],
                    "verifiedCache": {},
                },
            )

        async def post(self, url, headers=None, json=None, content=None):
            import gzip as _gzip
            import json as _json
            body_obj = json
            hdrs = headers or {}
            if body_obj is None and content is not None:
                is_gz = "gzip" in (hdrs.get("X-Payload-Encoding") or hdrs.get("Content-Encoding") or "").lower()
                raw = _gzip.decompress(content) if is_gz else content
                body_obj = _json.loads(raw.decode("utf-8"))
            captured_calls.append(("POST", url, body_obj))
            assert hdrs and hdrs["Authorization"] == "Bearer tok_remote"
            if url.endswith("/export-delta"):
                return FakeResp(404, {"detail": "Not found"})
            return FakeResp(
                200,
                {
                    "ok": True,
                    "dryRun": bool(body_obj.get("dryRun", True)),
                    "matched": 1,
                    "unmatched": 0,
                    "ytmChanged": 1,
                    "moodChanged": 0,
                    "verificationChanged": 0,
                    "verifiedMerged": 0,
                    "preview": [],
                },
            )

    monkeypatch.setattr(backups_svc.httpx, "AsyncClient", FakeAsyncClient)

    r_pull = await client.post(
        "/api/admin/sync/remote/pull",
        json={"remoteUrl": "https://prod.example", "adminToken": "tok_remote", "dryRun": False},
        headers=headers,
    )
    assert r_pull.status_code == 200
    assert r_pull.json()["direction"] == "pull"
    assert r_pull.json()["ytmChanged"] == 1

    async with sf() as s:
        assert (await s.get(Track, tid)).ytm_video_id == "newVid00002"

    r_push = await client.post(
        "/api/admin/sync/remote/push",
        json={"remoteUrl": "https://prod.example", "adminToken": "tok_remote", "dryRun": True},
        headers=headers,
    )
    assert r_push.status_code == 200
    assert r_push.json()["direction"] == "push"
    assert r_push.json()["dryRun"] is True
    assert r_push.json()["syncMode"] == "full"
    assert any(m == "GET" and u.endswith("/export-catalog") for m, u, _ in captured_calls)
    push_posts = [b for m, u, b in captured_calls if m == "POST" and u.endswith("/import-catalog")]
    assert len(push_posts) == 1
    assert push_posts[0]["data"]["tracks"][0]["ytmVideoId"] == "newVid00002"


@pytest.mark.asyncio
async def test_catalog_sync_creates_missing_animes_artists_releases_and_tracks(test_env):
    from sqlalchemy import select
    from backend.db.models import Artist, ArtistRelease, TrackArtist

    client = test_env["client"]
    sf = test_env["session_factory"]
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    # Existing track with resolved videoId must NOT be downgraded to not_found for the same videoId
    async with sf() as s:
        existing_a = Anime(title="Existing Anime", mal_id=111)
        s.add(existing_a)
        await s.flush()
        existing_tr = Track(
            anime_id=existing_a.id,
            title="Startear",
            type="ED",
            ytm_video_id="apihZDgqkIQ",
            ytm_status="resolved",
        )
        s.add(existing_tr)
        await s.commit()
        existing_tid = existing_tr.id

    bundle = {
        "format": "sakuradio-catalog-sync-v2",
        "animes": [
            {"id": "an_new_1", "malId": 55501, "title": "New Synced Anime", "titleUa": "Нове аніме", "year": 2025},
        ],
        "artists": [
            {"id": "ar_new_1", "name": "BECCA", "nameNormalized": "becca", "alias": "Becca"},
        ],
        "releases": [
            {"id": "rel_new_1", "artistId": "ar_new_1", "title": "Alive Single", "releaseType": "single", "year": 2008},
        ],
        "tracks": [
            {
                "id": existing_tid,
                "malId": 111,
                "title": "Startear",
                "type": "ED",
                "ytmVideoId": "apihZDgqkIQ",
                "ytmStatus": "not_found",
            },
            {
                "id": "tr_ost_1",
                "animeId": "an_new_1",
                "malId": 55501,
                "title": "New OST OP",
                "type": "OP",
                "typeNumber": 1,
                "ytmVideoId": "ostVid00001",
                "ytmStatus": "resolved",
                "mood": "energetic",
                "artistIds": ["ar_new_1"],
            },
            {
                "id": "tr_personal_1",
                "releaseId": "rel_new_1",
                "trackNumber": 1,
                "title": "I'm ALIVE! (Solo)",
                "ytmVideoId": "soloVid0001",
                "ytmStatus": "resolved",
                "artistIds": ["ar_new_1"],
            },
        ],
        "verifiedCache": {
            "tr_personal_1": {"videoId": "soloVid0001", "source": "ok", "audioChecked": False},
        },
    }

    # 1. Dry-run creates nothing in DB
    r_dry = await client.post(
        "/api/admin/sync/import-catalog",
        json={"data": bundle, "dryRun": True, "createMissing": True},
        headers=headers,
    )
    assert r_dry.status_code == 200
    d = r_dry.json()
    assert d["animesCreated"] == 1
    assert d["artistsCreated"] == 1
    assert d["releasesCreated"] == 1
    assert d["tracksCreated"] == 2
    assert d["ytmChanged"] == 0  # resolved -> not_found guard prevented downgrade!
    assert d["verifiedMerged"] == 1

    async with sf() as s:
        assert await s.get(Anime, "an_new_1") is None

    # 2. Real apply creates all entities + TrackArtist links + preserves resolved status
    ytm_verified_store.clear()
    r_real = await client.post(
        "/api/admin/sync/import-catalog",
        json={"data": bundle, "dryRun": False, "createMissing": True},
        headers=headers,
    )
    assert r_real.status_code == 200
    r_data = r_real.json()
    assert r_data["animesCreated"] == 1
    assert r_data["artistsCreated"] == 1
    assert r_data["releasesCreated"] == 1
    assert r_data["tracksCreated"] == 2

    async with sf() as s:
        assert (await s.get(Track, existing_tid)).ytm_status == "resolved"
        assert (await s.get(Anime, "an_new_1")).title_ua == "Нове аніме"
        assert (await s.get(Artist, "ar_new_1")).name == "BECCA"
        assert (await s.get(ArtistRelease, "rel_new_1")).title == "Alive Single"
        tr_personal = await s.get(Track, "tr_personal_1")
        assert tr_personal is not None and tr_personal.release_id == "rel_new_1"
        links = (await s.execute(select(TrackArtist).where(TrackArtist.track_id == "tr_personal_1"))).scalars().all()
        assert len(links) == 1 and links[0].artist_id == "ar_new_1"

    assert ytm_verified_store.is_verified("tr_personal_1", "soloVid0001") is True
    ytm_verified_store.clear()


@pytest.mark.asyncio
async def test_catalog_sync_transfers_track_verification_and_gzip(test_env):
    import gzip
    import json
    from backend.db.models import Anime, Track
    from backend.services.backups import export_catalog_sync_payload
    from backend.services.catalog import load_track_with_relations, review_version

    client = test_env["client"]
    sf = test_env["session_factory"]

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    async with sf() as s:
        anime = Anime(title="Verified Sync Anime", mal_id=77711)
        s.add(anime)
        await s.flush()
        tr_same = Track(
            id="tr_ver_same",
            anime_id=anime.id,
            title="Verified Song One",
            type="OP",
            ytm_video_id="verVid00001",
            ytm_status="resolved",
        )
        tr_src_fb = Track(
            id="tr_ver_fb_src",
            anime_id=anime.id,
            title="Verified Fallback Song",
            type="ED",
            ytm_video_id="verVid00002",
            ytm_status="resolved",
        )
        s.add_all([tr_same, tr_src_fb])
        await s.commit()

        loaded_same = await load_track_with_relations(s, tr_same.id)
        loaded_fb = await load_track_with_relations(s, tr_src_fb.id)
        loaded_same.verified_version = review_version(loaded_same)
        loaded_fb.verified_version = review_version(loaded_fb)
        await s.commit()

        bundle = await export_catalog_sync_payload(s)

    by_src = {t["id"]: t for t in bundle["tracks"]}
    assert by_src["tr_ver_same"]["isVerified"] is True
    assert by_src["tr_ver_fb_src"]["isVerified"] is True

    # Reset target track 1 to unverified, and simulate fallback match with a different ID for track 2
    async with sf() as s:
        t1 = await s.get(Track, "tr_ver_same")
        t1.verified_version = None
        t2_old = await s.get(Track, "tr_ver_fb_src")
        anime_id = t2_old.anime_id
        await s.delete(t2_old)
        await s.flush()
        t2_new = Track(
            id="tr_ver_fb_dst",
            anime_id=anime_id,
            title="Verified Fallback Song",
            type="ED",
            ytm_video_id="verVid00002",
            ytm_status="resolved",
            verified_version=None,
        )
        s.add(t2_new)
        await s.commit()

    # Send gzip-compressed payload with applyVerification=True
    gz_body = gzip.compress(
        json.dumps(
            {
                "data": bundle,
                "dryRun": False,
                "applyYtm": True,
                "applyMood": False,
                "applyVerified": False,
                "applyVerification": True,
                "createMissing": False,
            }
        ).encode("utf-8")
    )
    r_imp = await client.post(
        "/api/admin/sync/import-catalog",
        content=gz_body,
        headers={**headers, "Content-Type": "application/json", "Content-Encoding": "gzip"},
    )
    assert r_imp.status_code == 200, r_imp.text
    assert r_imp.json()["verificationChanged"] == 2

    async with sf() as s:
        l1 = await load_track_with_relations(s, "tr_ver_same")
        l2 = await load_track_with_relations(s, "tr_ver_fb_dst")
        assert l1.verified_version == review_version(l1)
        assert l2.verified_version == review_version(l2)

    # Guard: if target video_id differs and applyYtm=False, verification must NOT be applied
    async with sf() as s:
        t1 = await s.get(Track, "tr_ver_same")
        t1.ytm_video_id = "diffVid9999"
        t1.verified_version = None
        await s.commit()

    r_guard = await client.post(
        "/api/admin/sync/import-catalog",
        json={
            "data": bundle,
            "dryRun": False,
            "applyYtm": False,
            "applyMood": False,
            "applyVerified": False,
            "applyVerification": True,
            "createMissing": False,
        },
        headers=headers,
    )
    assert r_guard.status_code == 200
    assert r_guard.json()["verificationChanged"] == 0
    async with sf() as s:
        assert (await s.get(Track, "tr_ver_same")).verified_version is None


@pytest.mark.asyncio
async def test_remote_sync_start_and_status_job(test_env, monkeypatch):
    import asyncio
    from backend.services import backups as backups_svc

    client = test_env["client"]
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    async def fake_pull(session, *, on_progress=None, **kwargs):
        if on_progress:
            on_progress("download", "Downloading…", 20)
            on_progress("merge", "Merging…", 75)
        return {
            "direction": "pull",
            "remoteUrl": kwargs.get("remote_url"),
            "dryRun": kwargs.get("dry_run", True),
            "matched": 3,
            "unmatched": 0,
            "animesCreated": 0,
            "artistsCreated": 0,
            "releasesCreated": 0,
            "tracksCreated": 0,
            "ytmChanged": 1,
            "moodChanged": 0,
            "verificationChanged": 2,
            "verifiedMerged": 0,
            "preview": [],
        }

    monkeypatch.setattr(backups_svc, "pull_catalog_from_remote", fake_pull)

    r_bad = await client.post(
        "/api/admin/sync/remote/start",
        json={"direction": "pull", "remoteUrl": "ftp://invalid", "adminToken": "tok"},
        headers=headers,
    )
    assert r_bad.status_code == 400

    r_start = await client.post(
        "/api/admin/sync/remote/start",
        json={"direction": "pull", "remoteUrl": "https://prod.example", "adminToken": "tok_ok", "dryRun": True},
        headers=headers,
    )
    assert r_start.status_code == 202
    job_id = r_start.json()["id"]

    status_data = None
    for _ in range(30):
        r_st = await client.get(f"/api/admin/sync/remote/status/{job_id}", headers=headers)
        assert r_st.status_code == 200
        status_data = r_st.json()
        if status_data["state"] in ("done", "error"):
            break
        await asyncio.sleep(0.05)

    assert status_data is not None
    assert status_data["state"] == "done"
    assert status_data["percent"] == 100
    assert status_data["result"]["verificationChanged"] == 2


@pytest.mark.asyncio
async def test_catalog_delta_sync_manifest_push_and_pull(test_env, monkeypatch):
    import gzip
    import json
    from backend.db.models import Anime, Track
    from backend.services import backups as backups_svc

    client = test_env["client"]
    sf = test_env["session_factory"]
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    async with sf() as s:
        anime = Anime(title="Delta Sync Anime", mal_id=66611)
        s.add(anime)
        await s.flush()
        tracks = [
            Track(id="tr_d1", anime_id=anime.id, title="Track One", type="OP", ytm_video_id="vidD0000001", ytm_status="resolved"),
            Track(id="tr_d2", anime_id=anime.id, title="Track Two", type="ED", ytm_video_id="vidD0000002", ytm_status="resolved"),
            Track(id="tr_d3", anime_id=anime.id, title="Track Three", type="OST", ytm_video_id="vidD0000003", ytm_status="resolved"),
        ]
        s.add_all(tracks)
        await s.commit()

    # 1. Fetch manifest via HTTP endpoint
    r_man = await client.get("/api/admin/sync/manifest", headers=headers)
    assert r_man.status_code == 200
    manifest = r_man.json()
    assert manifest["format"] == backups_svc.MANIFEST_FORMAT
    assert manifest["trackCount"] == 3
    assert set(manifest["tracksById"].keys()) == {"tr_d1", "tr_d2", "tr_d3"}

    # 2. Simulate 1 changed track in target manifest -> export-delta returns ONLY that 1 track
    modified_manifest = json.loads(json.dumps(manifest))
    modified_manifest["tracksById"]["tr_d2"] = backups_svc._pack_track_state(
        "oldVid99999", None, "resolved", None, None, None, False, False
    )
    gz_req = gzip.compress(
        json.dumps(
            {
                "manifest": modified_manifest,
                "applyYtm": True,
                "applyMood": True,
                "applyVerified": False,
                "applyVerification": True,
                "createMissing": False,
            }
        ).encode("utf-8")
    )
    r_delta = await client.post(
        "/api/admin/sync/export-delta",
        content=gz_req,
        headers={**headers, "Content-Type": "application/octet-stream", "X-Payload-Encoding": "gzip"},
    )
    assert r_delta.status_code == 200, r_delta.text
    delta = r_delta.json()
    assert delta["unchangedMatched"] == 2
    assert delta["hasChanges"] is True
    assert [t["id"] for t in delta["data"]["tracks"]] == ["tr_d2"]

    # 3. Push when remote manifest matches identically -> ZERO POST /import-catalog calls!
    import_posts: list[dict] = []

    class FakeResp:
        def __init__(self, status_code, payload):
            self.status_code = status_code
            self._payload = payload
            self.content = json.dumps(payload).encode("utf-8")

        def json(self):
            return self._payload

    class DeltaClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url, headers=None):
            if url.endswith("/manifest"):
                return FakeResp(200, current_remote_manifest)
            return FakeResp(404, {"detail": "nope"})

        async def post(self, url, headers=None, json=None, content=None):
            hdrs = headers or {}
            if url.endswith("/export-delta"):
                return FakeResp(200, delta)
            if url.endswith("/import-catalog"):
                assert hdrs.get("X-Payload-Encoding") == "gzip"
                assert hdrs.get("Content-Type") == "application/octet-stream"
                payload_obj = json if json is not None else __import__("json").loads(gzip.decompress(content).decode("utf-8"))
                import_posts.append(payload_obj)
                return FakeResp(
                    200,
                    {
                        "ok": True,
                        "dryRun": payload_obj["dryRun"],
                        "matched": len(payload_obj["data"]["tracks"]),
                        "unmatched": 0,
                        "animesCreated": 0,
                        "artistsCreated": 0,
                        "releasesCreated": 0,
                        "tracksCreated": 0,
                        "ytmChanged": len(payload_obj["data"]["tracks"]),
                        "moodChanged": 0,
                        "verificationChanged": 0,
                        "verifiedMerged": 0,
                        "preview": [],
                    },
                )
            return FakeResp(404, {"detail": "nope"})

    monkeypatch.setattr(backups_svc.httpx, "AsyncClient", DeltaClient)

    current_remote_manifest = manifest
    async with sf() as s:
        res_noop = await backups_svc.push_catalog_to_remote(
            s, remote_url="https://prod.example", admin_token="tok_ok", dry_run=True, apply_verified=False
        )
    assert res_noop["syncMode"] == "delta"
    assert res_noop["transferBytes"] == 0
    assert res_noop["matched"] == 3
    assert import_posts == []

    # 4. Push when 1 track differs -> sends ONLY that 1 track via X-Payload-Encoding: gzip
    current_remote_manifest = modified_manifest
    async with sf() as s:
        res_one = await backups_svc.push_catalog_to_remote(
            s, remote_url="https://prod.example", admin_token="tok_ok", dry_run=True, apply_verified=False
        )
    assert res_one["syncMode"] == "delta"
    assert res_one["matched"] == 3
    assert res_one["ytmChanged"] == 1
    assert len(import_posts) == 1
    assert [t["id"] for t in import_posts[0]["data"]["tracks"]] == ["tr_d2"]

    # 5. Pull via export-delta
    async with sf() as s:
        res_pull = await backups_svc.pull_catalog_from_remote(
            s, remote_url="https://prod.example", admin_token="tok_ok", dry_run=True, apply_verified=False
        )
    assert res_pull["syncMode"] == "delta"
    assert res_pull["matched"] == 3
    assert res_pull["remoteTrackCount"] == 3


