"""sakuradio. FastAPI application entrypoint."""

from __future__ import annotations

import logging
import asyncio
import random
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend.config import settings
from backend.db.database import async_session_factory, init_db, optimize_db
from backend.routers import admin, auth, importers, media, playlists, public, stream, users, ws
from backend.services.live_stream import live_stream_hub
from backend.services.logs import install_log_handler, log_service
from backend.services.media_cache import ytm_audio_cache
from backend.services.radio import radio_engine
from backend.services.chat import delete_expired_chat_messages
from backend.services.hikka_watchlist import refresh_expiring_hikka_tokens
from backend.services.stats import backfill_legacy_order_events, prune_old_history
from backend.services.premium_notifications import send_premium_expiry_reminders
from backend.services.telegram import close_telegram_http_client, telegram_bot_worker
from backend.services.ytm import ytm_service

logging.basicConfig(
    level=getattr(logging, settings.log_level, logging.INFO),
    format="%(asctime)s %(levelname)-7s [%(name)s] %(message)s",
)
install_log_handler()
logger = logging.getLogger("sakuradio")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings.ensure_dirs()
    install_log_handler()
    await log_service.start_telegram_worker()
    await init_db()
    async with async_session_factory() as session:
        migrated = await backfill_legacy_order_events(session)
        if migrated:
            await session.commit()
            logger.info("Reclassified %d legacy order RequestLog rows from 'vote' to 'order'", migrated)
    if settings.admin_password == "changeme":
        logger.warning(
            "ADMIN_PASSWORD is still set to default 'changeme'! Set a strong password in .env before tunneling."
        )
    if settings.cors_origins == ["*"]:
        logger.warning(
            "CORS_ORIGINS is set to '*'; combined with allow_credentials=True this permits credentialed "
            "cross-origin reads from any origin. Set an explicit allowlist in production."
        )
    await radio_engine.start()
    await telegram_bot_worker.start()
    live_stream_hub.bind_radio_engine(radio_engine)
    radio_engine.register_state_listener(live_stream_hub.notify_state_changed)
    radio_engine.set_extra_listeners_counter(lambda: live_stream_hub.listeners_count)
    from backend.services.import_jobs import worker
    imports_task = asyncio.create_task(worker(async_session_factory, radio_engine))
    reminder_task = asyncio.create_task(_premium_reminder_loop())
    chat_cleanup_task = asyncio.create_task(_chat_cleanup_loop())
    hikka_keepalive_task = asyncio.create_task(_hikka_token_keepalive_loop())
    logger.info("sakuradio. started on http://%s:%s", settings.host, settings.port)
    try:
        yield
    finally:
        imports_task.cancel()
        reminder_task.cancel()
        chat_cleanup_task.cancel()
        hikka_keepalive_task.cancel()
        for bg_task in (imports_task, reminder_task, chat_cleanup_task, hikka_keepalive_task):
            try:
                await bg_task
            except asyncio.CancelledError:
                pass
        await live_stream_hub.stop()
        await telegram_bot_worker.stop()
        await close_telegram_http_client()
        await radio_engine.stop()
        from backend.services.ytm_audit import ytm_audit_runner
        await ytm_audit_runner.shutdown()
        await ytm_service.cancel_prefetches()
        ytm_service.flush_stream_cache(force=True)
        await importers.shutdown_ost_overview_tasks()
        await ytm_audio_cache.close()
        await media.close_media_http_client()
        await optimize_db()
        logger.info("sakuradio. stopped cleanly")
        await log_service.stop_telegram_worker()
        log_service.stop_disk_writer()


async def _sleep_with_jitter(base_seconds: float, *, max_jitter: float = 30.0) -> None:
    jitter = random.uniform(0.0, min(max_jitter, base_seconds * 0.1))
    await asyncio.sleep(base_seconds + jitter)


async def _premium_reminder_loop() -> None:
    await asyncio.sleep(random.uniform(1.0, 5.0))
    backoff = 60.0
    while True:
        try:
            await send_premium_expiry_reminders()
            backoff = 60.0
            await _sleep_with_jitter(3600)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Premium reminder job failed: %s (retry in %.0fs)", exc, backoff)
            await _sleep_with_jitter(backoff, max_jitter=15.0)
            backoff = min(3600.0, backoff * 2)


async def _chat_cleanup_loop() -> None:
    await asyncio.sleep(random.uniform(2.0, 6.0))
    backoff = 60.0
    while True:
        try:
            async with async_session_factory() as session:
                deleted_ids = await delete_expired_chat_messages(session, retention_days=settings.chat_retention_days)
                pruned = (
                    await prune_old_history(session, retention_days=settings.history_retention_days)
                    if settings.history_retention_days > 0
                    else {"deletedPlays": 0, "deletedRequests": 0}
                )
                await session.commit()
            for message_id in deleted_ids:
                await radio_engine.broadcast_chat_delete(message_id)
            if deleted_ids:
                logger.info("Deleted %d expired chat messages", len(deleted_ids))
            if pruned["deletedPlays"] or pruned["deletedRequests"]:
                logger.info(
                    "Pruned old history: plays=%d requests=%d (retention=%dd)",
                    pruned["deletedPlays"],
                    pruned["deletedRequests"],
                    settings.history_retention_days,
                )
            backoff = 60.0
            await _sleep_with_jitter(3600)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Chat/history cleanup failed (retry in %.0fs)", backoff)
            await _sleep_with_jitter(backoff, max_jitter=15.0)
            backoff = min(3600.0, backoff * 2)


async def _hikka_token_keepalive_loop() -> None:
    await asyncio.sleep(random.uniform(1.0, 4.0))
    backoff = 30.0
    while True:
        try:
            async with async_session_factory() as session:
                stats = await refresh_expiring_hikka_tokens(session, lead_seconds=15 * 60)
                if stats["refreshed"] or stats["revoked"]:
                    await session.commit()
                    logger.info(
                        "Hikka token keepalive: refreshed=%d revoked=%d errors=%d",
                        stats["refreshed"],
                        stats["revoked"],
                        stats["errors"],
                    )
            backoff = 30.0
            await _sleep_with_jitter(600)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Hikka token keepalive job failed: %s (retry in %.0fs)", exc, backoff)
            await _sleep_with_jitter(backoff, max_jitter=10.0)
            backoff = min(600.0, backoff * 2)


class _SafeGZipMiddleware(GZipMiddleware):
    """GZip API/CSS/JS responses while skipping binary media & Range streams."""

    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http":
            path = scope.get("path", "")
            if path.startswith(("/audio/", "/video/", "/media/", "/stream", "/assets/fonts/")):
                await self.app(scope, receive, send)
                return
        await super().__call__(scope, receive, send)


def create_app() -> FastAPI:
    application = FastAPI(
        title="sakuradio. API",
        version="2.0.0",
        lifespan=lifespan,
    )

    # CORS configured to support both local same-origin and GitHub Pages -> Tunnel cross-origin
    cors_origins = settings.cors_origins
    if cors_origins == ["*"]:
        application.add_middleware(
            CORSMiddleware,
            allow_origin_regex=r"https?://.*",
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
            expose_headers=["Content-Range", "Accept-Ranges", "Content-Length"],
        )
    else:
        application.add_middleware(
            CORSMiddleware,
            allow_origins=cors_origins,
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
            expose_headers=["Content-Range", "Accept-Ranges", "Content-Length"],
        )

    application.add_middleware(_SafeGZipMiddleware, minimum_size=1000, compresslevel=5)

    @application.middleware("http")
    async def add_security_headers(request: Request, call_next):
        try:
            response = await call_next(request)
        except Exception:
            client_host = request.client.host if request.client else "unknown"
            logger.exception("Unhandled HTTP error on %s %s (from %s)", request.method, request.url.path, client_host)
            raise
        if response.status_code >= 500:
            client_host = request.client.host if request.client else "unknown"
            logger.error("HTTP %d on %s %s (from %s)", response.status_code, request.method, request.url.path, client_host)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        if request.url.path.startswith("/assets/fonts/") and response.status_code == 200:
            response.headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
        elif request.url.path.startswith(("/js/", "/css/")) and response.status_code in (200, 304):
            response.headers.setdefault("Cache-Control", "no-cache")
        return response

    application.include_router(public.router)
    application.include_router(auth.router)
    application.include_router(users.router)
    application.include_router(playlists.router)
    application.include_router(media.router)
    application.include_router(stream.router)
    application.include_router(admin.router)
    application.include_router(importers.router)
    application.include_router(ws.router)

    static_root: Path = settings.static_dir
    if static_root.exists():
        for subdir in ("css", "js", "assets"):
            sub_path = static_root / subdir
            if sub_path.exists():
                application.mount(f"/{subdir}", StaticFiles(directory=str(sub_path)), name=f"static-{subdir}")

        @application.get("/config.json")
        async def serve_config_json():
            cfg = static_root / "config.json"
            if cfg.exists():
                return FileResponse(str(cfg), media_type="application/json", headers={"Cache-Control": "no-store"})
            return JSONResponse({"apiBaseUrl": ""})

        @application.get("/embed", include_in_schema=False)
        async def serve_embed_page():
            embed_file = static_root / "embed.html"
            if embed_file.exists():
                return FileResponse(str(embed_file), media_type="text/html; charset=utf-8")
            raise HTTPException(status_code=404, detail="Віджет не знайдено")

        @application.get("/{full_path:path}", include_in_schema=False)
        async def spa_fallback(full_path: str):
            # Never swallow API / audio / video / media / stream / ws 404s
            if full_path.startswith(("api/", "audio/", "video/", "media/", "stream/", "ws")) or full_path in {
                "api",
                "audio",
                "video",
                "media",
                "stream",
            }:
                raise HTTPException(status_code=404, detail="Не знайдено")
            candidate = (static_root / full_path).resolve()
            if full_path and candidate.is_file():
                try:
                    candidate.relative_to(static_root.resolve())
                    return FileResponse(str(candidate))
                except ValueError:
                    raise HTTPException(status_code=404, detail="Не знайдено")
            index_file = static_root / "index.html"
            if index_file.exists():
                return FileResponse(str(index_file), media_type="text/html; charset=utf-8")
            return JSONResponse({"service": "sakuradio. API", "status": "ok"})

    return application


app = create_app()
