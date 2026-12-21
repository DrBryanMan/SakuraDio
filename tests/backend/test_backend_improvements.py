"""Tests covering Part 2 backend improvements."""

from __future__ import annotations

import asyncio
import time
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
from sqlalchemy import text

from backend.config import settings
from backend.db.database import optimize_db
from backend.db.models import ChatMessage, PlayLog, RequestLog, User, utcnow
from backend.services.levels import load_levels_config, save_levels_config
from backend.services.logs import LogService
from backend.services.media_cache import YtmAudioCache
from backend.services.radio import RadioEngine
from backend.services.radio_settings import load_json_dict, write_json_atomic
from backend.services.security import SlidingWindowRateLimiter, create_session_token
from backend.services.stats import _stats_cache, get_state_stats_summary, prune_old_history
from backend.services.ytm import YTMService


def test_atomic_json_and_single_read_radio_settings(tmp_path: Path, monkeypatch):
    media_dir = tmp_path / "media"
    media_dir.mkdir(parents=True)
    monkeypatch.setattr(settings, "media_dir", media_dir)

    cfg_path = tmp_path / "radio_settings.json"
    write_json_atomic(cfg_path, {"cooldownSeconds": 123, "voteskipRatio": 0.75, "autoMixMode": "smart_mix"})
    assert not list(tmp_path.glob("*.tmp"))
    assert load_json_dict(cfg_path)["cooldownSeconds"] == 123

    read_calls = 0
    orig_read_text = Path.read_text

    def counting_read(self, *args, **kwargs):
        nonlocal read_calls
        if self == cfg_path:
            read_calls += 1
        return orig_read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", counting_read)
    engine = RadioEngine()
    assert read_calls == 1
    assert engine.cooldown_seconds == 123
    assert engine.voteskip_ratio == pytest.approx(0.75)
    assert engine.auto_mix_mode == "smart_mix"


def test_levels_config_mtime_cache(tmp_path: Path, monkeypatch):
    media_dir = tmp_path / "media"
    media_dir.mkdir(parents=True)
    monkeypatch.setattr(settings, "media_dir", media_dir)

    saved = save_levels_config(10, [{"minLevel": 1, "title": "Новачок"}])
    assert saved["maxLevel"] == 10

    cfg_path = tmp_path / "levels_config.json"
    read_calls = 0
    orig_read_text = Path.read_text

    def counting_read(self, *args, **kwargs):
        nonlocal read_calls
        if self == cfg_path:
            read_calls += 1
        return orig_read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", counting_read)
    first = load_levels_config()
    second = load_levels_config()
    assert first == second
    assert read_calls == 0  # served from cache populated by save_levels_config


def test_rate_limiter_no_empty_buckets_and_ttl_sweep(monkeypatch):
    rl = SlidingWindowRateLimiter()
    now = 100.0
    monkeypatch.setattr(time, "monotonic", lambda: now)

    assert rl.check("zero", 0, 10.0) is False
    assert "zero" not in rl._buckets

    assert rl.check("k1", 2, 10.0) is True
    assert rl.check("k1", 2, 10.0) is True
    assert rl.check("k1", 2, 10.0) is False

    # Advance past window and sweep interval
    now = 200.0
    assert rl.check("k2", 2, 10.0) is True
    assert "k1" not in rl._buckets
    assert "k2" in rl._buckets


class _FakeWs:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send_json(self, payload: dict) -> None:
        self.sent.append(payload)

    async def close(self) -> None:
        pass


@pytest.mark.asyncio
async def test_ws_first_frame_auth_upgrades_connection(test_env):
    engine = test_env["radio"]
    async with test_env["session_factory"]() as session:
        user = User(id="u_ws_auth", username="AuthUser", username_normalized="authuser", role="user")
        session.add(user)
        await session.commit()

    ws = _FakeWs()
    await engine.register_ws(ws, client_id="cli_wsauth1", client_ip="127.0.0.1", user_id=None)
    assert engine._clients[ws]["userId"] is None

    token, _csrf = create_session_token(role="user", user_id="u_ws_auth")
    await engine.handle_ws_message(ws, {"type": "auth", "token": token})
    assert engine._clients[ws]["userId"] == "u_ws_auth"
    assert engine._clients[ws]["username"] == "AuthUser"
    assert engine._clients[ws]["guestId"] is None


@pytest.mark.asyncio
async def test_ytm_audio_cache_fill_hit_evict_and_invalidate(tmp_path: Path, monkeypatch):
    media_dir = tmp_path / "media"
    media_dir.mkdir(parents=True)
    monkeypatch.setattr(settings, "media_dir", media_dir)

    cache = YtmAudioCache(max_files=2, max_bytes=10 * 1024 * 1024, ttl_seconds=300)

    def handler(request: httpx.Request) -> httpx.Response:
        vid = request.url.path.strip("/")
        return httpx.Response(200, headers={"content-type": "audio/mp4"}, content=f"audio-{vid}".encode() * 64)

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        assert await cache.fill_from_upstream("vid_aaaa111", {"url": "https://example.test/a"}, client)
        hit = cache.get_cached("vid_aaaa111")
        assert hit is not None and hit[1] == "audio/mp4"
        assert hit[0].read_bytes().startswith(b"audio-a")

        # Add two more files -> oldest evicted (max_files=2)
        await asyncio.sleep(0.02)
        assert await cache.fill_from_upstream("vid_bbbb222", {"url": "https://example.test/b"}, client)
        await asyncio.sleep(0.02)
        assert await cache.fill_from_upstream("vid_cccc333", {"url": "https://example.test/c"}, client)

        assert cache.get_cached("vid_aaaa111") is None
        assert cache.get_cached("vid_bbbb222") is not None
        assert cache.get_cached("vid_cccc333") is not None

        cache.invalidate("vid_bbbb222")
        assert cache.get_cached("vid_bbbb222") is None
    await cache.close()


@pytest.mark.asyncio
async def test_ytm_prefetch_dedup_and_disk_persistence(tmp_path: Path, monkeypatch):
    media_dir = tmp_path / "media"
    media_dir.mkdir(parents=True)
    monkeypatch.setattr(settings, "media_dir", media_dir)

    svc = YTMService()
    calls = 0

    async def fake_extract(vid: str, *, force: bool = False):
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.05)
        entry = {"videoId": vid, "url": f"https://example.test/{vid}", "headers": {}, "ts": time.time()}
        svc._stream_cache.set(vid, entry)
        svc._stream_cache_dirty = True
        svc.flush_stream_cache(force=True)
        return entry

    monkeypatch.setattr(svc, "extract_stream_info", fake_extract)
    svc.schedule_prefetch("dQw4w9WgXcQ")
    svc.schedule_prefetch("dQw4w9WgXcQ")
    assert len(svc._prefetch_tasks) == 1
    await asyncio.gather(*list(svc._prefetch_tasks.values()))
    assert calls == 1

    # Fresh service instance loads persisted cache from disk
    svc2 = YTMService()
    svc2._ensure_stream_cache_loaded()
    loaded = svc2._stream_cache.get("dQw4w9WgXcQ")
    assert loaded is not None and loaded["url"] == "https://example.test/dQw4w9WgXcQ"


def test_logs_tail_reader_and_async_writer(tmp_path: Path, monkeypatch):
    media_dir = tmp_path / "media"
    media_dir.mkdir(parents=True)
    monkeypatch.setattr(settings, "media_dir", media_dir)
    monkeypatch.setattr(settings, "log_file_enabled", True)

    svc = LogService(max_entries=100)
    for i in range(40):
        svc.record(level="INFO", logger_name="test", message=f"Line {i}", notify_telegram=False)
    svc.flush_disk_writer(timeout=2.0)
    svc.stop_disk_writer(timeout=2.0)

    reader = LogService(max_entries=100)
    loaded = reader.load_from_disk(limit=5)
    assert loaded == 5
    msgs = [e["message"] for e in reader._entries]
    assert msgs == [f"Line {i}" for i in range(35, 40)]


@pytest.mark.asyncio
async def test_stats_targeted_invalidation_and_history_retention(test_env):
    sf = test_env["session_factory"]
    async with sf() as session:
        summary = await get_state_stats_summary(session)
        assert isinstance(summary, dict)
        eng = session.get_bind().engine
        assert eng in _stats_cache

    # Committing an unrelated ChatMessage must NOT evict stats cache
    async with sf() as session:
        session.add(ChatMessage(kind="text", nick="Guest", text="hello"))
        await session.commit()
    async with sf() as session:
        assert session.get_bind().engine in _stats_cache

    # Committing a PlayLog MUST evict stats cache
    async with sf() as session:
        old_ts = utcnow() - timedelta(days=40)
        new_ts = utcnow() - timedelta(days=2)
        session.add_all([
            PlayLog(track_title="Old", artist_display="A", anime_title="An", played_at=old_ts),
            PlayLog(track_title="New", artist_display="A", anime_title="An", played_at=new_ts),
            RequestLog(track_title="Old", artist_display="A", anime_title="An", nick="U", event_type="order", requested_at=old_ts),
        ])
        await session.commit()
    async with sf() as session:
        assert session.get_bind().engine not in _stats_cache
        await get_state_stats_summary(session)
        assert session.get_bind().engine in _stats_cache

    # Retention=0 is a no-op
    async with sf() as session:
        res0 = await prune_old_history(session, retention_days=0)
        assert res0 == {"deletedPlays": 0, "deletedRequests": 0}
        # Retention=30 deletes only old rows AND bulk delete invalidates cache
        res30 = await prune_old_history(session, retention_days=30)
        await session.commit()
        assert res30["deletedPlays"] == 1
        assert res30["deletedRequests"] == 1
        assert session.get_bind().engine not in _stats_cache


@pytest.mark.asyncio
async def test_health_endpoint_and_sqlite_pragmas(test_env):
    client = test_env["client"]
    resp = await client.get("/api/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["ok"] is True
    assert data["dbOk"] is True
    assert "radioRunning" in data
    assert "telegramWorkerOk" in data

    async with test_env["session_factory"]() as session:
        temp_store = (await session.execute(text("PRAGMA temp_store"))).scalar()
        cache_size = (await session.execute(text("PRAGMA cache_size"))).scalar()
        assert int(temp_store) == 2  # MEMORY
        assert int(cache_size) == -16000
        await optimize_db(session.get_bind().engine)
