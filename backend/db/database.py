"""Async SQLAlchemy engine and session helpers."""

from __future__ import annotations

from collections.abc import AsyncIterator

from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from backend.config import settings


class Base(DeclarativeBase):
    """Base declarative class for all ORM models."""


def _configure_sqlite_pragma(dbapi_connection, _connection_record) -> None:
    cursor = dbapi_connection.cursor()
    try:
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute("PRAGMA busy_timeout=30000")
        cursor.execute("PRAGMA temp_store=MEMORY")
        cursor.execute("PRAGMA cache_size=-16000")
    finally:
        cursor.close()


def create_engine_for_url(database_url: str) -> AsyncEngine:
    # SQLAlchemy uses AsyncAdaptedQueuePool for sqlite+aiosqlite as well (default 5+10).
    eng = create_async_engine(
        database_url,
        future=True,
        connect_args={"timeout": 30},
        **({} if database_url.endswith(":memory:") else
           dict(pool_size=10, max_overflow=20, pool_timeout=30, pool_recycle=1800)),
    )
    event.listen(eng.sync_engine, "connect", _configure_sqlite_pragma)
    return eng


engine: AsyncEngine = create_engine_for_url(settings.database_url)
async_session_factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)


async def init_db(target_engine: AsyncEngine | None = None) -> None:
    """Create any missing tables (used in tests and bootstrap; Alembic manages schema upgrades)."""
    from backend.db import models  # noqa: F401

    eng = target_engine or engine
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)


async def optimize_db(target_engine: AsyncEngine | None = None) -> None:
    """Run SQLite `PRAGMA optimize` on graceful shutdown to keep query planner stats fresh."""
    from sqlalchemy import text

    eng = target_engine or engine
    if not str(eng.url).startswith("sqlite"):
        return
    try:
        async with eng.begin() as conn:
            await conn.execute(text("PRAGMA optimize"))
    except Exception:
        pass


async def get_session() -> AsyncIterator[AsyncSession]:
    async with async_session_factory() as session:
        yield session
