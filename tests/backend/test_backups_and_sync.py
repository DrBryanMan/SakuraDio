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
    assert bundle["format"] == "sakuradio-catalog-sync-v1"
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

        async def post(self, url, headers=None, json=None):
            captured_calls.append(("POST", url, json))
            assert headers and headers["Authorization"] == "Bearer tok_remote"
            return FakeResp(
                200,
                {
                    "ok": True,
                    "dryRun": json["dryRun"],
                    "matched": 1,
                    "unmatched": 0,
                    "ytmChanged": 1,
                    "moodChanged": 0,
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
    assert captured_calls[0][0] == "GET"
    assert captured_calls[1][0] == "POST"
    assert captured_calls[1][2]["data"]["tracks"][0]["ytmVideoId"] == "newVid00002"
