"""External live MP3 radio stream (/stream.mp3), playlist files (.m3u, .pls, .xspf), and public /api/now-playing."""

from __future__ import annotations

import asyncio
import logging
from typing import AsyncIterator

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse, PlainTextResponse, StreamingResponse

from backend.config import settings
from backend.services.live_stream import (
    ICY_METAINT,
    STATION_GENRE,
    STATION_NAME,
    build_m3u_playlist,
    build_pls_playlist,
    build_xspf_playlist,
    icy_metadata_stream,
    live_stream_hub,
)
from backend.services.radio import radio_engine

logger = logging.getLogger(__name__)
router = APIRouter(tags=["stream"])


def _resolve_public_origin(request: Request) -> str:
    """Resolve the public-facing base URL for playlist links and ICY headers."""
    if settings.public_app_url:
        return settings.public_app_url.rstrip("/")
    if settings.callback_url:
        return settings.callback_url.rstrip("/")
    proto = request.headers.get("x-forwarded-proto") if settings.trust_proxy_headers else None
    host = request.headers.get("x-forwarded-host") if settings.trust_proxy_headers else None
    scheme = (proto.split(",")[0].strip() if proto else request.url.scheme) or "http"
    netloc = (host.split(",")[0].strip() if host else request.headers.get("host") or request.url.netloc)
    # On local IPv4-only dev servers, avoid `localhost` in playlist URLs because VLC/players may time out on IPv6 ::1
    if settings.host == "127.0.0.1" and (netloc == "localhost" or netloc.startswith("localhost:")):
        netloc = "127.0.0.1" + netloc[len("localhost") :]
    return f"{scheme}://{netloc}".rstrip("/")


@router.get("/api/now-playing")
async def get_now_playing(request: Request) -> JSONResponse:
    """Lightweight public now-playing JSON for embed widgets, Discord bots, OBS scripts, and integrations."""
    origin = _resolve_public_origin(request)
    payload = await radio_engine.build_now_playing_payload(queue_limit=5)
    payload["stream"] = {
        "enabled": settings.live_stream_enabled and live_stream_hub.ffmpeg_available(),
        "bitrate": settings.live_stream_bitrate,
        "listenersCount": live_stream_hub.listeners_count,
        "mp3Url": f"{origin}/stream.mp3",
        "m3uUrl": f"{origin}/stream.m3u",
        "plsUrl": f"{origin}/stream.pls",
        "xspfUrl": f"{origin}/stream.xspf",
    }
    return JSONResponse(
        payload,
        headers={
            "Cache-Control": "public, max-age=2",
        },
    )


@router.get("/stream.m3u")
async def download_m3u_playlist(request: Request) -> PlainTextResponse:
    origin = _resolve_public_origin(request)
    body = build_m3u_playlist(f"{origin}/stream.mp3", station_name=STATION_NAME)
    return PlainTextResponse(
        content=body,
        media_type="audio/x-mpegurl; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="sakuradio.m3u"',
            "Cache-Control": "no-cache",
        },
    )


@router.get("/stream.pls")
async def download_pls_playlist(request: Request) -> PlainTextResponse:
    origin = _resolve_public_origin(request)
    body = build_pls_playlist(f"{origin}/stream.mp3", station_name=STATION_NAME)
    return PlainTextResponse(
        content=body,
        media_type="audio/x-scpls; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="sakuradio.pls"',
            "Cache-Control": "no-cache",
        },
    )


@router.get("/stream.xspf")
async def download_xspf_playlist(request: Request) -> Response:
    origin = _resolve_public_origin(request)
    body = build_xspf_playlist(f"{origin}/stream.mp3", station_name=STATION_NAME, site_url=origin)
    return Response(
        content=body,
        media_type="application/xspf+xml; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="sakuradio.xspf"',
            "Cache-Control": "no-cache",
        },
    )


@router.api_route("/stream", methods=["GET", "HEAD"])
@router.api_route("/stream.mp3", methods=["GET", "HEAD"])
async def stream_live_mp3(request: Request) -> Response:
    """Continuous Icecast/SHOUTcast-compatible MP3 stream with optional ICY metadata."""
    if not settings.live_stream_enabled:
        raise HTTPException(status_code=503, detail="Зовнішній радіострім вимкнено в налаштуваннях сервера")

    wants_icy = request.headers.get("icy-metadata", "").strip() == "1"
    origin = _resolve_public_origin(request)

    headers = {
        "icy-name": STATION_NAME,
        "icy-genre": STATION_GENRE,
        "icy-url": origin,
        "icy-br": str(settings.live_stream_bitrate),
        "icy-pub": "0",
        "Cache-Control": "no-cache, no-store",
        "Pragma": "no-cache",
        "X-Accel-Buffering": "no",
    }
    if wants_icy:
        headers["icy-metaint"] = str(ICY_METAINT)

    if request.method == "HEAD":
        if not live_stream_hub.ffmpeg_available():
            raise HTTPException(
                status_code=503,
                detail="На сервері відсутній ffmpeg — зовнішній MP3-стрім недоступний",
            )
        return Response(status_code=200, media_type="audio/mpeg", headers=headers)

    try:
        queue = await live_stream_hub.subscribe()
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=503,
            detail="На сервері відсутній ffmpeg — зовнішній MP3-стрім недоступний",
        ) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    async def _raw_chunks() -> AsyncIterator[bytes]:
        try:
            while True:
                if await request.is_disconnected():
                    break
                try:
                    chunk = await asyncio.wait_for(queue.get(), timeout=15.0)
                except asyncio.TimeoutError:
                    continue
                if chunk is None:
                    break
                yield chunk
        except asyncio.CancelledError:
            raise
        finally:
            await live_stream_hub.unsubscribe(queue)

    body = (
        icy_metadata_stream(_raw_chunks(), lambda: live_stream_hub.current_title, metaint=ICY_METAINT)
        if wants_icy
        else _raw_chunks()
    )

    return StreamingResponse(
        body,
        status_code=200,
        media_type="audio/mpeg",
        headers=headers,
    )
