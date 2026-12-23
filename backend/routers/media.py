"""Audio streaming (HTTP Range 206 for local files and YTM proxy) and uploaded media image serving."""

from __future__ import annotations

import logging
import re
import stat
from pathlib import Path
from typing import AsyncIterator

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse, StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from backend.config import settings
from backend.db.database import get_session
from backend.db.models import AudioFile, MediaImage
from backend.services.catalog import audio_file_disk_path, load_track_with_relations
from backend.services.media_cache import ytm_audio_cache
from backend.services.preview import is_allowed_preview_url, resolve_external_preview_url
from backend.services.security import ensure_within_dir, extract_admin_session, require_admin
from backend.services.theme_sources import sanitize_tv_audio_filename, sanitize_tv_video_filename
from backend.services.ytm import extract_video_id, ytm_service

logger = logging.getLogger(__name__)
router = APIRouter(tags=["media"])

RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")
CHUNK_SIZE = 64 * 1024
TV_VIDEO_CDN_HOSTS = (
    "https://eudist.animemusicquiz.com",
    "https://naedist.animemusicquiz.com",
)
TV_VIDEO_HEADERS = {
    "User-Agent": "SakuraDio/2.0 (Anime Online Radio)",
}

_shared_media_client: httpx.AsyncClient | None = None


def _get_shared_media_client() -> httpx.AsyncClient:
    global _shared_media_client
    if _shared_media_client is None or _shared_media_client.is_closed:
        _shared_media_client = httpx.AsyncClient(
            timeout=httpx.Timeout(connect=12.0, read=30.0, write=30.0, pool=12.0),
            limits=httpx.Limits(max_connections=40, max_keepalive_connections=16),
            follow_redirects=True,
        )
    return _shared_media_client


async def close_media_http_client() -> None:
    global _shared_media_client
    if _shared_media_client is not None and not _shared_media_client.is_closed:
        await _shared_media_client.aclose()
    _shared_media_client = None


def _parse_range_header(range_header: str, file_size: int) -> tuple[int, int] | None:
    match = RANGE_RE.match(range_header.strip())
    if not match:
        return None
    start_s, end_s = match.groups()
    if not start_s and not end_s:
        return None
    if start_s == "":
        suffix_len = int(end_s)
        if suffix_len <= 0:
            return None
        start = max(0, file_size - suffix_len)
        end = file_size - 1
    else:
        start = int(start_s)
        end = int(end_s) if end_s else file_size - 1
        end = min(end, file_size - 1)
    if start < 0 or start >= file_size or end < start:
        return None
    return start, end


def _stream_local_audio(request: Request, file_path: Path, content_type: str) -> StreamingResponse:
    try:
        st = file_path.stat()
    except OSError as exc:
        raise HTTPException(status_code=404, detail="Аудіофайл відсутній на диску") from exc
    if not stat.S_ISREG(st.st_mode):
        raise HTTPException(status_code=404, detail="Аудіофайл відсутній на диску")

    file_size = st.st_size
    range_header = request.headers.get("range")
    headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=3600",
    }

    if range_header:
        parsed = _parse_range_header(range_header, file_size)
        if parsed is None:
            raise HTTPException(
                status_code=416,
                detail="Некоректний діапазон Range",
                headers={"Content-Range": f"bytes */{file_size}"},
            )
        start, end = parsed
        length = end - start + 1
        headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"
        headers["Content-Length"] = str(length)

        def _iter_slice() -> bytes:
            with file_path.open("rb") as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    data = f.read(min(CHUNK_SIZE, remaining))
                    if not data:
                        break
                    remaining -= len(data)
                    yield data

        return StreamingResponse(
            _iter_slice(),
            status_code=206,
            media_type=content_type,
            headers=headers,
        )

    headers["Content-Length"] = str(file_size)

    def _iter_full() -> bytes:
        with file_path.open("rb") as f:
            while True:
                data = f.read(CHUNK_SIZE)
                if not data:
                    break
                yield data

    return StreamingResponse(_iter_full(), status_code=200, media_type=content_type, headers=headers)


async def _proxy_ytm_stream(request: Request, video_id: str, *, kind: str = "audio") -> StreamingResponse:
    is_video = kind == "video"
    if not is_video:
        cached = ytm_audio_cache.get_cached(video_id)
        if cached is not None:
            return _stream_local_audio(request, cached[0], cached[1])

    extract_fn = ytm_service.extract_video_stream_info if is_video else ytm_service.extract_stream_info
    default_ct = "video/mp4" if is_video else "audio/mp4"
    label = "відеопотік" if is_video else "аудіопотік"

    stream_info = await extract_fn(video_id)
    if not stream_info:
        raise HTTPException(status_code=502, detail=f"Не вдалося отримати {label} YouTube Music")

    range_header = request.headers.get("range")
    client = _get_shared_media_client()

    upstream_resp: httpx.Response | None = None
    for attempt in range(2):
        req_headers = dict(stream_info.get("headers") or {})
        if range_header:
            req_headers["Range"] = range_header
        try:
            req = client.build_request("GET", stream_info["url"], headers=req_headers)
            resp = await client.send(req, stream=True)
            if resp.status_code in {401, 403} and attempt == 0:
                await resp.aclose()
                if not is_video:
                    ytm_audio_cache.invalidate(video_id)
                stream_info = await extract_fn(video_id, force=True)
                if stream_info:
                    continue
            if resp.status_code >= 400:
                status_code = resp.status_code
                await resp.aclose()
                raise HTTPException(status_code=502, detail=f"Помилка потоку YTM ({status_code})")
            upstream_resp = resp
            break
        except HTTPException:
            raise
        except Exception as exc:
            logger.warning("YTM %s stream proxy error for %s: %s", kind, video_id, exc)
            raise HTTPException(status_code=502, detail="Помилка з'єднання з YouTube Music") from exc

    if upstream_resp is None:
        raise HTTPException(status_code=502, detail=f"Не вдалося відкрити {label}")

    if not is_video:
        ytm_audio_cache.schedule_fill(video_id, stream_info, client)

    resp_headers: dict[str, str] = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
    }
    if cl := upstream_resp.headers.get("content-length"):
        resp_headers["Content-Length"] = cl
    if cr := upstream_resp.headers.get("content-range"):
        resp_headers["Content-Range"] = cr
    content_type = upstream_resp.headers.get("content-type") or stream_info.get("content_type") or default_ct

    async def _body_gen() -> AsyncIterator[bytes]:
        try:
            async for chunk in upstream_resp.aiter_bytes(chunk_size=CHUNK_SIZE):
                yield chunk
        except Exception:
            return
        finally:
            await upstream_resp.aclose()

    return StreamingResponse(
        _body_gen(),
        status_code=upstream_resp.status_code,
        media_type=content_type,
        headers=resp_headers,
    )


async def _proxy_ytm_audio(request: Request, video_id: str) -> StreamingResponse:
    return await _proxy_ytm_stream(request, video_id, kind="audio")


def _ensure_track_media_accessible(track: Any, request: Request) -> None:
    if not track:
        raise HTTPException(status_code=404, detail="Трек не знайдено")
    if getattr(track, "is_banned", False):
        payload, _ = extract_admin_session(request)
        if payload is None:
            raise HTTPException(status_code=404, detail="Трек не знайдено")


@router.get("/audio/track/{track_id}")
async def stream_track_audio(
    track_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> StreamingResponse:
    """Unified track audio endpoint: local file -> full YTM stream -> AnisongDB MP3 fallback."""
    track = await load_track_with_relations(session, track_id)
    _ensure_track_media_accessible(track, request)
    assert track is not None

    local_path: Path | None = None
    local_mime = ""
    if track.audio_file_id and track.audio_file:
        cand = audio_file_disk_path(track.audio_file)
        if cand.exists():
            local_path = cand
            local_mime = track.audio_file.mime

    video_id = track.ytm_video_id or extract_video_id(track.link_youtube_music) or track.alternate_video_id
    ytm_status = "resolved" if video_id and video_id == track.alternate_video_id else track.ytm_status
    from backend.services.radio import radio_engine
    live = bool(request.query_params.get("rev")) and request.query_params.get("personal") != "1"
    chosen = radio_engine.source_for(track_id) if live else None
    if chosen:
        if chosen.get("audioSource") == "anisongdb":
            local_path = video_id = None
        elif chosen.get("audioSource") == "ytm" and chosen.get("ytmVideoId"):
            local_path = None
            video_id = chosen["ytmVideoId"]
            ytm_status = "resolved"
    tv_audio = track.tv_audio
    # A live preload may precede the final source selection. Never serve different
    # bytes under its recording key, including on a later Range request.
    expected = request.query_params.get("recording")
    if expected:
        if local_path is not None:
            actual = f"local:{track.audio_file_id}"
        elif video_id and ytm_status != "not_found":
            actual = f"ytm:{video_id}"
        else:
            actual = "anisongdb" if tv_audio else ""
        if expected != actual:
            raise HTTPException(status_code=409, detail="Джерело аудіо змінилося")
    # Release DB connection back to pool BEFORE yt-dlp extraction or streaming begins.
    await session.close()

    if local_path is not None:
        return _stream_local_audio(request, local_path, local_mime)

    if video_id and ytm_status != "not_found":
        try:
            return await _proxy_ytm_stream(request, video_id, kind="audio")
        except HTTPException:
            if chosen is not None and chosen is radio_engine.current and chosen.get("audioSource") == "ytm":
                await radio_engine.failover(chosen, video_id)
            if expected or live:
                # A successful broadcast failover publishes a new streamRevision.
                # Clients must reload that revision rather than cache a TV cut as YTM.
                raise
            if tv_audio:
                return await _proxy_amq_media(request, tv_audio, kind="audio")
            raise

    if tv_audio:
        response = await _proxy_amq_media(request, tv_audio, kind="audio")
        response.headers["Cache-Control"] = "no-store"
        return response

    if video_id:
        return await _proxy_ytm_stream(request, video_id, kind="audio")

    raise HTTPException(status_code=404, detail="Для цього треку немає готового аудіоджерела")


@router.get("/audio/preview/{track_id}")
async def stream_track_preview(
    track_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> StreamingResponse:
    """Fast short preview endpoint for catalog/favorites/search:
    1. AnisongDB MP3 (instant ~150ms static CDN)
    2. Bound local audio file
    3. iTunes / Deezer 30s preview
    4. YTM audio stream fallback
    """
    track = await load_track_with_relations(session, track_id)
    _ensure_track_media_accessible(track, request)
    assert track is not None

    tv_audio = track.tv_audio
    local_path: Path | None = None
    local_mime = ""
    if track.audio_file_id and track.audio_file:
        cand = audio_file_disk_path(track.audio_file)
        if cand.exists():
            local_path = cand
            local_mime = track.audio_file.mime

    artist_names = [
        lnk.artist.name
        for lnk in sorted(track.artist_links or [], key=lambda x: x.position)
        if lnk.artist is not None
    ]
    resolved_track_id = track.id
    resolved_title = track.title
    video_id = track.ytm_video_id or extract_video_id(track.link_youtube_music) or track.alternate_video_id
    # Release DB connection immediately before external HTTP / yt-dlp / streaming I/O.
    await session.close()

    if tv_audio:
        try:
            return await _proxy_amq_media(request, tv_audio, kind="audio")
        except HTTPException:
            pass

    if local_path is not None:
        return _stream_local_audio(request, local_path, local_mime)

    ext_preview = await resolve_external_preview_url(
        resolved_track_id,
        title=resolved_title,
        artist_display=", ".join(artist_names),
    )
    if ext_preview and is_allowed_preview_url(ext_preview.get("url")):
        try:
            return await _proxy_external_preview(
                request,
                ext_preview["url"],
                default_ct=ext_preview.get("content_type") or "audio/mpeg",
            )
        except HTTPException:
            pass

    if video_id:
        return await _proxy_ytm_stream(request, video_id, kind="audio")

    raise HTTPException(status_code=404, detail="Прев'ю для цього треку недоступне")


@router.get("/video/track/{track_id}")
async def stream_track_video(
    track_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> StreamingResponse:
    """Proxy synchronized YouTube video stream (<= 720p MP4) using manual clip override or track's YTM ID."""
    track = await load_track_with_relations(session, track_id)
    _ensure_track_media_accessible(track, request)
    assert track is not None

    video_id = track.ytm_clip_video_id or track.ytm_video_id or extract_video_id(track.link_youtube_music)
    await session.close()
    if not video_id:
        raise HTTPException(status_code=404, detail="Для цього треку немає доступного відеопотоку")

    return await _proxy_ytm_stream(request, video_id, kind="video")


async def _proxy_amq_media(request: Request, filename: str, *, kind: str = "video") -> StreamingResponse:
    is_audio = kind == "audio"
    safe_name = sanitize_tv_audio_filename(filename) if is_audio else sanitize_tv_video_filename(filename)
    if not safe_name:
        raise HTTPException(status_code=404, detail="Некоректне ім'я медіафайлу")

    range_header = request.headers.get("range")
    req_headers = dict(TV_VIDEO_HEADERS)
    if range_header:
        req_headers["Range"] = range_header

    client = _get_shared_media_client()

    upstream_resp: httpx.Response | None = None
    last_status: int | None = None
    for host in TV_VIDEO_CDN_HOSTS:
        url = f"{host}/{safe_name}"
        try:
            req = client.build_request("GET", url, headers=req_headers)
            resp = await client.send(req, stream=True)
            if resp.status_code >= 400:
                last_status = resp.status_code
                await resp.aclose()
                continue
            upstream_resp = resp
            break
        except Exception as exc:
            logger.warning("AMQ CDN %s failed for %s: %s", host, safe_name, exc)
            continue

    if upstream_resp is None:
        detail = f"Не вдалося завантажити медіафайл ({last_status or 'CDN недоступний'})"
        raise HTTPException(status_code=502, detail=detail)

    lower = safe_name.lower()
    if is_audio:
        default_ct = "audio/mp4" if lower.endswith(".m4a") else ("audio/ogg" if lower.endswith(".ogg") else "audio/mpeg")
    else:
        default_ct = "video/mp4" if lower.endswith(".mp4") else "video/webm"

    resp_headers: dict[str, str] = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=86400",
    }
    if cl := upstream_resp.headers.get("content-length"):
        resp_headers["Content-Length"] = cl
    if cr := upstream_resp.headers.get("content-range"):
        resp_headers["Content-Range"] = cr
    content_type = upstream_resp.headers.get("content-type") or default_ct

    async def _body_gen() -> AsyncIterator[bytes]:
        try:
            async for chunk in upstream_resp.aiter_bytes(chunk_size=CHUNK_SIZE):
                yield chunk
        except Exception:
            return
        finally:
            await upstream_resp.aclose()

    return StreamingResponse(
        _body_gen(),
        status_code=upstream_resp.status_code,
        media_type=content_type,
        headers=resp_headers,
    )


async def _proxy_tv_video(request: Request, filename: str) -> StreamingResponse:
    return await _proxy_amq_media(request, filename, kind="video")


async def _proxy_external_preview(request: Request, url: str, *, default_ct: str = "audio/mpeg") -> StreamingResponse:
    if not is_allowed_preview_url(url):
        raise HTTPException(status_code=400, detail="Недозволене джерело прев'ю")

    req_headers = dict(TV_VIDEO_HEADERS)
    if range_header := request.headers.get("range"):
        req_headers["Range"] = range_header

    client = _get_shared_media_client()
    try:
        req = client.build_request("GET", url, headers=req_headers)
        upstream_resp = await client.send(req, stream=True)
        if upstream_resp.status_code >= 400:
            code = upstream_resp.status_code
            await upstream_resp.aclose()
            raise HTTPException(status_code=502, detail=f"Помилка прев'ю ({code})")
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("External preview proxy error for %s: %s", url, exc)
        raise HTTPException(status_code=502, detail="Помилка завантаження прев'ю") from exc

    resp_headers: dict[str, str] = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=3600",
    }
    if cl := upstream_resp.headers.get("content-length"):
        resp_headers["Content-Length"] = cl
    if cr := upstream_resp.headers.get("content-range"):
        resp_headers["Content-Range"] = cr
    content_type = upstream_resp.headers.get("content-type") or default_ct

    async def _body_gen() -> AsyncIterator[bytes]:
        try:
            async for chunk in upstream_resp.aiter_bytes(chunk_size=CHUNK_SIZE):
                yield chunk
        except Exception:
            return
        finally:
            await upstream_resp.aclose()

    return StreamingResponse(
        _body_gen(),
        status_code=upstream_resp.status_code,
        media_type=content_type,
        headers=resp_headers,
    )


@router.get("/video/tv/{track_id}")
async def stream_track_tv_video(
    track_id: str,
    request: Request,
    q: str = Query(default="hq"),
    session: AsyncSession = Depends(get_session),
) -> StreamingResponse:
    """Proxy TV-size anime OP/ED WebM (HQ 720p or MQ 480p) with Range 206 seeking."""
    track = await load_track_with_relations(session, track_id)
    _ensure_track_media_accessible(track, request)
    assert track is not None

    quality = q.strip().lower()
    if quality == "mq":
        chosen = track.tv_video_mq or track.tv_video_hq
    else:
        chosen = track.tv_video_hq or track.tv_video_mq
    await session.close()

    if not chosen:
        raise HTTPException(status_code=404, detail="Для цього треку немає TV-size відео")

    return await _proxy_tv_video(request, chosen)


@router.get("/audio/file/{file_id}")
async def stream_audio_file(
    file_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> StreamingResponse:
    af = await session.get(AudioFile, file_id)
    if not af:
        raise HTTPException(status_code=404, detail="Аудіофайл не знайдено")
    if af.status == "pending":
        payload, _ = extract_admin_session(request)
        if payload is None:
            raise HTTPException(status_code=403, detail="Доступ лише для адміністратора")
    path = audio_file_disk_path(af)
    mime = af.mime
    await session.close()
    return _stream_local_audio(request, path, mime)


@router.get("/audio/ytm/preview/{video_id}")
async def stream_ytm_preview(
    video_id: str,
    request: Request,
    _admin: dict = Depends(require_admin),
) -> StreamingResponse:
    """Admin-only audio preview stream when picking an alternative YouTube Music version."""
    clean_id = extract_video_id(video_id)
    if not clean_id:
        raise HTTPException(status_code=400, detail="Некоректний YouTube video ID")
    return await _proxy_ytm_stream(request, clean_id, kind="audio")


@router.get("/video/ytm/preview/{video_id}")
async def stream_ytm_video_preview(
    video_id: str,
    request: Request,
    _admin: dict = Depends(require_admin),
) -> StreamingResponse:
    """Admin-only video preview stream when manually picking a music video clip."""
    clean_id = extract_video_id(video_id)
    if not clean_id:
        raise HTTPException(status_code=400, detail="Некоректний YouTube video ID")
    return await _proxy_ytm_stream(request, clean_id, kind="video")


@router.get("/audio/{file_id}")
async def stream_audio_alias(
    file_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> StreamingResponse:
    """Compatibility alias matching PROMPT.md GET /audio/:fileId."""
    return await stream_audio_file(file_id, request, session)


@router.get("/media/{image_id}")
async def serve_media_image(
    image_id: str,
    session: AsyncSession = Depends(get_session),
) -> FileResponse:
    img = await session.get(MediaImage, image_id)
    if not img:
        raise HTTPException(status_code=404, detail="Зображення не знайдено")
    path = ensure_within_dir(settings.images_dir, settings.images_dir / img.filename)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Файл зображення відсутній")
    headers = {"Cache-Control": "public, max-age=86400"}
    if img.mime == "image/svg+xml":
        headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
        headers["X-Content-Type-Options"] = "nosniff"
    return FileResponse(
        path=str(path),
        media_type=img.mime,
        headers=headers,
    )
