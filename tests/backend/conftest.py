"""Shared pytest fixtures with isolated SQLite DB, temp media dir, and mocked YTM service."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from backend.config import settings
from backend.db.database import create_engine_for_url, get_session, init_db
from backend.main import create_app
from backend.services.radio import RadioEngine
from backend.services.security import rate_limiter


class FakeYTMService:
    """Deterministic in-memory YTM mock for fast, offline tests."""

    def __init__(self) -> None:
        self.resolve_map: dict[str, dict[str, Any] | None] = {}
        self.stream_map: dict[str, dict[str, Any] | None] = {}
        self.video_stream_map: dict[str, dict[str, Any] | None] = {}
        self.resolve_calls: list[tuple[str, str, str]] = []

    async def search(self, query_str: str, search_filter: str = "songs", limit: int = 10) -> list[dict[str, Any]]:
        return [
            {
                "id": "dQw4w9WgXcQ",
                "title": query_str,
                "artist": "Mock Artist",
                "duration": 212,
                "thumbnail": None,
                "type": "song",
                "url": "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
            }
        ]

    async def extract_stream_info(self, video_id: str, *, force: bool = False) -> dict[str, Any] | None:
        if video_id in self.stream_map:
            return self.stream_map[video_id]
        return {
            "videoId": video_id,
            "url": f"https://example.invalid/stream/{video_id}.m4a",
            "headers": {},
            "content_type": "audio/mp4",
            "duration": 195.0,
            "ts": 9999999999.0,
        }

    async def extract_video_stream_info(self, video_id: str, *, force: bool = False) -> dict[str, Any] | None:
        if video_id in self.video_stream_map:
            return self.video_stream_map[video_id]
        return {
            "videoId": video_id,
            "url": f"https://example.invalid/stream/{video_id}.mp4",
            "headers": {},
            "content_type": "video/mp4",
            "duration": 195.0,
        }

    def invalidate_stream(self, video_id: str) -> None:
        pass

    def schedule_prefetch(self, video_id: str) -> None:
        pass

    async def resolve_artist_channel_id(self, raw: str | None) -> str | None:
        from backend.services.ytm import extract_ytm_channel_id

        return extract_ytm_channel_id(raw)

    async def search_artists(self, query_str: str, limit: int = 10) -> list[dict[str, Any]]:
        return []

    async def detect_artist_channels_from_tracks(
        self, video_ids: list[str], *, expected_name: str = "", expected_alias: str | None = None
    ) -> list[dict[str, Any]]:
        return []

    async def fetch_artist_metadata_by_channel(self, channel_id: str) -> dict[str, Any] | None:
        return None

    async def resolve_track(
        self, title: str, artist_display: str = "", anime_title: str = ""
    ) -> dict[str, Any] | None:
        self.resolve_calls.append((title, artist_display, anime_title))
        key = title.strip().lower()
        if key in self.resolve_map:
            return self.resolve_map[key]
        vid = f"vid_{abs(hash(key)) % 10**7:07d}"[:11].ljust(11, "x")
        return {
            "videoId": vid,
            "url": f"https://music.youtube.com/watch?v={vid}",
            "duration": 204.0,
            "stream": await self.extract_stream_info(vid),
        }


@pytest_asyncio.fixture
async def test_env(tmp_path: Path, monkeypatch):
    """Set up isolated SQLite DB, temp media directories, and test RadioEngine."""
    rate_limiter.reset()

    db_file = tmp_path / "test.db"
    db_url = f"sqlite+aiosqlite:///{db_file.as_posix()}"
    media_root = tmp_path / "media"

    monkeypatch.setattr(settings, "media_dir", media_root)
    monkeypatch.setattr(settings, "admin_password", "secret123")
    monkeypatch.setattr(settings, "admin_username", "")
    monkeypatch.setattr(settings, "admin_token", "tok_test_admin")
    monkeypatch.setattr(settings, "log_file_enabled", False)
    monkeypatch.setattr(settings, "error_telegram_enabled", False)
    settings.ensure_dirs()

    eng = create_engine_for_url(db_url)
    session_maker = async_sessionmaker(eng, expire_on_commit=False, class_=AsyncSession)
    await init_db(eng)

    fake_ytm = FakeYTMService()
    engine_inst = RadioEngine(session_factory=session_maker, ytm=fake_ytm)

    # Patch module-level references used by routers
    import backend.routers.admin as admin_router
    import backend.routers.auth as auth_router
    import backend.routers.importers as importers_router
    import backend.routers.media as media_router
    import backend.routers.playlists as playlists_router
    import backend.routers.public as public_router
    import backend.routers.stream as stream_router
    import backend.routers.users as users_router
    import backend.routers.ws as ws_router
    import backend.services.radio as radio_mod
    import backend.services.ytm_audit as audit_mod

    monkeypatch.setattr(audit_mod, "ytm_audit_runner", audit_mod.YtmAuditRunner())

    monkeypatch.setattr(radio_mod, "radio_engine", engine_inst)
    monkeypatch.setattr(admin_router, "radio_engine", engine_inst)
    monkeypatch.setattr(admin_router, "ytm_service", fake_ytm)
    monkeypatch.setattr(auth_router, "radio_engine", engine_inst)
    monkeypatch.setattr(importers_router, "radio_engine", engine_inst)
    monkeypatch.setattr(playlists_router, "radio_engine", engine_inst)
    monkeypatch.setattr(public_router, "radio_engine", engine_inst)
    monkeypatch.setattr(public_router, "ytm_service", fake_ytm)
    monkeypatch.setattr(stream_router, "radio_engine", engine_inst)
    monkeypatch.setattr(users_router, "radio_engine", engine_inst)
    monkeypatch.setattr(ws_router, "radio_engine", engine_inst)
    monkeypatch.setattr(media_router, "ytm_service", fake_ytm)

    app = create_app()

    async def _override_session():
        async with session_maker() as s:
            yield s

    app.dependency_overrides[get_session] = _override_session

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield {
            "app": app,
            "client": client,
            "session_factory": session_maker,
            "radio": engine_inst,
            "ytm": fake_ytm,
            "media_dir": media_root,
        }

    await audit_mod.ytm_audit_runner.shutdown()
    await engine_inst.stop()
    await eng.dispose()
