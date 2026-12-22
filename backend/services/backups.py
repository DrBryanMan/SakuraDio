"""Manual DB backup runner and selective catalog JSON sync (safe for live prod without overwriting users/chat)."""

from __future__ import annotations

import asyncio
import gzip
import json
import logging
import os
import time
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
from uuid import uuid4

import httpx
from sqlalchemy import bindparam, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from backend.config import settings
from backend.db.models import Anime, Artist, ArtistRelease, Track, TrackArtist, new_uuid
from backend.services.catalog import canonical_track_key, compute_review_version, normalize_name
from backend.services.mood import normalize_mood
from backend.services.security import ensure_within_dir
from backend.services.ytm import extract_video_id, ytm_service, ytm_watch_url
from backend.services.ytm_audit import ytm_verified_store

logger = logging.getLogger(__name__)

BACKUP_GLOB = "sakuradio-*.gz"
SYNC_FORMAT = "sakuradio-catalog-sync-v2"
_VALID_YTM_STATUSES = {"unsearched", "resolved", "not_found"}
_BULK_CHUNK_SIZE = 500
_SYNC_JOB_TTL_SEC = 15 * 60.0
_sync_jobs: dict[str, dict[str, Any]] = {}

ProgressCb = Callable[[str, str, int | None], None]


def _emit_progress(cb: ProgressCb | None, stage: str, message: str, percent: int | None = None) -> None:
    if cb is None:
        return
    try:
        cb(stage, message, percent)
    except Exception:
        pass


def _prune_sync_jobs() -> None:
    now = time.monotonic()
    stale = [
        jid for jid, job in _sync_jobs.items()
        if job.get("state") != "running" and (now - float(job.get("updatedMono") or 0.0)) > _SYNC_JOB_TTL_SEC
    ]
    for jid in stale:
        _sync_jobs.pop(jid, None)


def create_remote_sync_job(direction: str, dry_run: bool) -> dict[str, Any]:
    _prune_sync_jobs()
    jid = str(uuid4())
    now = time.monotonic()
    job = {
        "id": jid,
        "direction": direction,
        "dryRun": bool(dry_run),
        "state": "running",
        "stage": "init",
        "message": "Підготовка синхронізації…",
        "percent": 5,
        "startedMono": now,
        "updatedMono": now,
        "finishedMono": None,
        "result": None,
        "error": None,
    }
    _sync_jobs[jid] = job
    return get_remote_sync_job(jid) or {}


def update_remote_sync_job(
    job_id: str,
    *,
    stage: str | None = None,
    message: str | None = None,
    percent: int | None = None,
    state: str | None = None,
    result: dict[str, Any] | None = None,
    error: str | None = None,
) -> None:
    job = _sync_jobs.get(job_id)
    if job is None:
        return
    now = time.monotonic()
    job["updatedMono"] = now
    if stage is not None:
        job["stage"] = stage
    if message is not None:
        job["message"] = message
    job["percent"] = percent
    if state is not None:
        job["state"] = state
        if state in ("done", "error"):
            job["finishedMono"] = now
    if result is not None:
        job["result"] = result
    if error is not None:
        job["error"] = error


def get_remote_sync_job(job_id: str) -> dict[str, Any] | None:
    job = _sync_jobs.get(job_id)
    if job is None:
        return None
    end_mono = float(job["finishedMono"]) if job.get("finishedMono") is not None else time.monotonic()
    elapsed_ms = max(0, int((end_mono - float(job.get("startedMono") or end_mono)) * 1000))
    return {
        "id": job["id"],
        "direction": job["direction"],
        "dryRun": job["dryRun"],
        "state": job["state"],
        "stage": job["stage"],
        "message": job["message"],
        "percent": job["percent"],
        "elapsedMs": elapsed_ms,
        "result": job["result"],
        "error": job["error"],
    }


def _gzip_json_bytes(payload: dict[str, Any]) -> bytes:
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return gzip.compress(raw, compresslevel=5)


def get_backup_dir() -> Path:
    raw = os.getenv("BACKUP_DIR", "").strip()
    if raw:
        return Path(raw)
    return settings.media_dir.parent / "backups"


def _backup_keep() -> int:
    try:
        return max(1, min(100, int(os.getenv("BACKUP_KEEP", "14"))))
    except ValueError:
        return 14


def list_backups() -> list[dict[str, Any]]:
    directory = get_backup_dir()
    if not directory.is_dir():
        return []
    files = sorted(
        (p for p in directory.glob(BACKUP_GLOB) if p.is_file()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    out: list[dict[str, Any]] = []
    for p in files:
        stat = p.stat()
        out.append(
            {
                "filename": p.name,
                "sizeBytes": stat.st_size,
                "createdAt": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
                "createdAtMs": int(stat.st_mtime * 1000),
            }
        )
    return out


def resolve_backup_path(filename: str) -> Path:
    clean = Path(filename).name
    if not clean or clean != filename or not clean.startswith("sakuradio-") or not clean.endswith(".gz"):
        raise ValueError("Некоректне ім'я файлу бекапу")
    directory = get_backup_dir().resolve()
    target = ensure_within_dir(directory, directory / clean)
    if not target.is_file():
        raise FileNotFoundError("Файл бекапу не знайдено")
    return target


def backup_capabilities() -> dict[str, Any]:
    tg_configured = bool(settings.backup_telegram_bot_token and settings.backup_telegram_chat_id)
    return {
        "dbDialect": "sqlite",
        "canCreateDump": True,
        "telegramConfigured": tg_configured,
        "backupDir": str(get_backup_dir()),
        "remoteSyncUrl": settings.remote_sync_url,
        "remoteSyncTokenConfigured": bool(settings.remote_sync_admin_token),
    }


def _run_backup_sync(*, send_telegram: bool = True) -> dict[str, Any]:
    from scripts import backup as backup_script

    out_path = backup_script.run_once(
        send_tg=send_telegram,
        database_url=settings.database_url,
        directory=get_backup_dir(),
        keep=_backup_keep(),
    )
    stat = out_path.stat()
    return {
        "filename": out_path.name,
        "sizeBytes": stat.st_size,
        "createdAt": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
        "createdAtMs": int(stat.st_mtime * 1000),
        "telegramSent": bool(
            send_telegram and settings.backup_telegram_bot_token and settings.backup_telegram_chat_id
        ),
    }


async def trigger_backup_now(*, send_telegram: bool = True) -> dict[str, Any]:
    return await asyncio.to_thread(_run_backup_sync, send_telegram=send_telegram)


def _resolve_remote_credentials(remote_url: str | None, admin_token: str | None) -> tuple[str, str]:
    url = (remote_url or settings.remote_sync_url or "").strip().rstrip("/")
    token = (admin_token or settings.remote_sync_admin_token or "").strip()
    if not url:
        raise ValueError("Вкажіть URL віддаленого сервера (або REMOTE_SYNC_URL у .env)")
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("URL віддаленого сервера має починатися з http:// або https://")
    if not token:
        raise ValueError("Вкажіть Admin Token віддаленого сервера (або REMOTE_SYNC_ADMIN_TOKEN у .env)")
    return url, token


def _remote_headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
        "ngrok-skip-browser-warning": "1",
    }


def _extract_remote_error(resp: httpx.Response) -> str:
    try:
        data = resp.json()
        if isinstance(data, dict) and data.get("detail"):
            return str(data["detail"])
    except Exception:
        pass
    return f"HTTP {resp.status_code}"


async def pull_catalog_from_remote(
    session: AsyncSession,
    *,
    remote_url: str | None = None,
    admin_token: str | None = None,
    dry_run: bool = True,
    apply_ytm: bool = True,
    apply_mood: bool = True,
    apply_verified: bool = True,
    apply_verification: bool = True,
    create_missing: bool = False,
    on_progress: ProgressCb | None = None,
) -> dict[str, Any]:
    """Fetch catalog sync bundle directly from a remote SakuraDio server and merge into local DB."""
    url, token = _resolve_remote_credentials(remote_url, admin_token)
    _emit_progress(on_progress, "download", f"Завантаження каталогу з {urlparse(url).netloc or url}…", 15)
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=12.0, read=180.0, write=30.0, pool=10.0)) as client:
            resp = await client.get(f"{url}/api/admin/sync/export-catalog", headers=_remote_headers(token))
    except httpx.RequestError as exc:
        raise RuntimeError(f"Не вдалося підключитися до {url}: {exc}") from exc
    if resp.status_code >= 400:
        raise RuntimeError(f"Помилка отримання даних із {url}: {_extract_remote_error(resp)}")
    _emit_progress(on_progress, "parse", "Розбір отриманого пакету…", 38)
    bundle = resp.json()
    res = await import_catalog_sync_payload(
        session,
        bundle,
        dry_run=dry_run,
        apply_ytm=apply_ytm,
        apply_mood=apply_mood,
        apply_verified=apply_verified,
        apply_verification=apply_verification,
        create_missing=create_missing,
        on_progress=on_progress,
    )
    _emit_progress(on_progress, "finalize", "Завершення…", 98)
    return {
        "direction": "pull",
        "remoteUrl": url,
        "remoteFormat": str(bundle.get("format") or "sakuradio-catalog-sync-v1"),
        "remoteAnimeCount": len(bundle.get("animes") or []) if isinstance(bundle.get("animes"), list) else None,
        "remoteArtistCount": len(bundle.get("artists") or []) if isinstance(bundle.get("artists"), list) else None,
        "remoteReleaseCount": len(bundle.get("releases") or []) if isinstance(bundle.get("releases"), list) else None,
        "remoteTrackCount": int(bundle.get("trackCount") or 0),
        **res,
    }


async def push_catalog_to_remote(
    session: AsyncSession,
    *,
    remote_url: str | None = None,
    admin_token: str | None = None,
    dry_run: bool = True,
    apply_ytm: bool = True,
    apply_mood: bool = True,
    apply_verified: bool = True,
    apply_verification: bool = True,
    create_missing: bool = False,
    on_progress: ProgressCb | None = None,
) -> dict[str, Any]:
    """Export local catalog sync bundle (gzip-compressed with JSON fallback) and push to a remote SakuraDio server."""
    url, token = _resolve_remote_credentials(remote_url, admin_token)
    host = urlparse(url).netloc or url
    _emit_progress(on_progress, "export", "Експорт локального каталогу…", 15)
    bundle = await export_catalog_sync_payload(session)
    req_body = {
        "data": bundle,
        "dryRun": bool(dry_run),
        "applyYtm": bool(apply_ytm),
        "applyMood": bool(apply_mood),
        "applyVerified": bool(apply_verified),
        "applyVerification": bool(apply_verification),
        "createMissing": bool(create_missing),
    }
    _emit_progress(on_progress, "compress", f"Стиснення пакету ({bundle['trackCount']} треків)…", 35)
    gz_bytes = await asyncio.to_thread(_gzip_json_bytes, req_body)
    size_mb = len(gz_bytes) / (1024 * 1024)
    _emit_progress(
        on_progress,
        "upload",
        f"Відправка {size_mb:.1f} МБ на {host} та обробка сервером…",
        None,
    )
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=12.0, read=180.0, write=180.0, pool=10.0)) as client:
            gz_headers = {
                **_remote_headers(token),
                "Content-Type": "application/json",
                "Content-Encoding": "gzip",
            }
            used_json_fallback = False
            try:
                resp = await client.post(
                    f"{url}/api/admin/sync/import-catalog",
                    headers=gz_headers,
                    content=gz_bytes,
                )
            except TypeError:
                used_json_fallback = True
                resp = await client.post(
                    f"{url}/api/admin/sync/import-catalog",
                    headers=_remote_headers(token),
                    json=req_body,
                )
            # Backward compatibility with older remote backends that don't decode Content-Encoding: gzip
            if not used_json_fallback and resp.status_code in (400, 415, 422):
                _emit_progress(on_progress, "upload", f"Повторна відправка JSON на {host}…", None)
                resp = await client.post(
                    f"{url}/api/admin/sync/import-catalog",
                    headers=_remote_headers(token),
                    json=req_body,
                )
    except httpx.RequestError as exc:
        raise RuntimeError(f"Не вдалося підключитися до {url}: {exc}") from exc
    if resp.status_code >= 400:
        raise RuntimeError(f"Помилка відправки даних на {url}: {_extract_remote_error(resp)}")
    remote_res = resp.json()
    if not isinstance(remote_res, dict):
        raise RuntimeError(f"Неочікувана відповідь від {url}")
    remote_res.pop("ok", None)
    remote_res.setdefault("verificationChanged", 0)
    _emit_progress(on_progress, "finalize", "Готово", 100)
    return {"direction": "push", "remoteUrl": url, "localTrackCount": int(bundle.get("trackCount") or 0), **remote_res}


async def export_catalog_sync_payload(
    session: AsyncSession,
    *,
    on_progress: ProgressCb | None = None,
) -> dict[str, Any]:
    """Export full catalog (animes, artists, releases, tracks, review verification, verified cache) via flat Core queries."""
    _emit_progress(on_progress, "export", "Читання аніме та виконавців…", 10)
    anime_rows = (
        await session.execute(
            select(
                Anime.id,
                Anime.mal_id,
                Anime.animethemes_id,
                Anime.hikka_slug,
                Anime.title,
                Anime.title_ja,
                Anime.title_ua,
                Anime.poster,
                Anime.banner,
                Anime.year,
                Anime.season,
                Anime.media_type,
                Anime.status,
                Anime.episodes,
                Anime.score,
                Anime.studio,
                Anime.genres_json,
                Anime.has_franchise,
            ).order_by(Anime.created_at.asc())
        )
    ).all()

    anime_meta_by_id: dict[str, tuple[int | None, str]] = {
        str(r.id): (r.mal_id, r.title) for r in anime_rows
    }
    exported_animes = [
        {
            "id": r.id,
            "malId": r.mal_id,
            "animethemesId": r.animethemes_id,
            "hikkaSlug": r.hikka_slug,
            "title": r.title,
            "titleJa": r.title_ja,
            "titleUa": r.title_ua,
            "poster": r.poster,
            "banner": r.banner,
            "year": r.year,
            "season": r.season,
            "mediaType": r.media_type,
            "status": r.status,
            "episodes": r.episodes,
            "score": r.score,
            "studio": r.studio,
            "genresJson": r.genres_json,
            "hasFranchise": r.has_franchise,
        }
        for r in anime_rows
    ]

    artist_rows = (
        await session.execute(
            select(
                Artist.id,
                Artist.name,
                Artist.name_normalized,
                Artist.alias,
                Artist.photo,
                Artist.banner,
                Artist.bio,
                Artist.ytm_channel_id,
                Artist.subscribers,
                Artist.link_youtube_music,
                Artist.link_spotify,
            ).order_by(Artist.created_at.asc())
        )
    ).all()

    artist_name_by_id: dict[str, str] = {str(r.id): r.name for r in artist_rows}
    exported_artists = [
        {
            "id": r.id,
            "name": r.name,
            "nameNormalized": r.name_normalized,
            "alias": r.alias,
            "photo": r.photo,
            "banner": r.banner,
            "bio": r.bio,
            "ytmChannelId": r.ytm_channel_id,
            "subscribers": r.subscribers,
            "linkYoutubeMusic": r.link_youtube_music,
            "linkSpotify": r.link_spotify,
        }
        for r in artist_rows
    ]

    release_rows = (
        await session.execute(
            select(
                ArtistRelease.id,
                ArtistRelease.artist_id,
                ArtistRelease.title,
                ArtistRelease.release_type,
                ArtistRelease.year,
                ArtistRelease.cover,
                ArtistRelease.ytm_browse_id,
            ).order_by(ArtistRelease.created_at.asc())
        )
    ).all()

    exported_releases = [
        {
            "id": r.id,
            "artistId": r.artist_id,
            "title": r.title,
            "releaseType": r.release_type,
            "year": r.year,
            "cover": r.cover,
            "ytmBrowseId": r.ytm_browse_id,
        }
        for r in release_rows
    ]

    _emit_progress(on_progress, "export", "Читання треків і верифікації…", 20)
    link_rows = (
        await session.execute(
            select(TrackArtist.track_id, TrackArtist.artist_id).order_by(
                TrackArtist.track_id, TrackArtist.position
            )
        )
    ).all()
    artist_ids_by_track: dict[str, list[str]] = {}
    for tr_id, ar_id in link_rows:
        artist_ids_by_track.setdefault(str(tr_id), []).append(str(ar_id))

    track_rows = (
        await session.execute(
            select(
                Track.id,
                Track.anime_id,
                Track.release_id,
                Track.track_number,
                Track.title,
                Track.type,
                Track.type_number,
                Track.episode,
                Track.part,
                Track.part_label,
                Track.album,
                Track.link_youtube_music,
                Track.link_spotify,
                Track.ytm_video_id,
                Track.ytm_clip_video_id,
                Track.verified_version,
                Track.ytm_status,
                Track.animethemes_slug,
                Track.tv_video_hq,
                Track.tv_video_mq,
                Track.tv_audio,
                Track.tv_video_duration,
                Track.audio_file_id,
                Track.duration,
                Track.mood,
                Track.energy,
                Track.bpm,
                Track.mood_locked,
                Track.is_banned,
                Track.ban_visible,
                Track.banned_reason,
            ).order_by(Track.created_at.asc())
        )
    ).all()

    exported_tracks: list[dict[str, Any]] = []
    for tr in track_rows:
        a_meta = anime_meta_by_id.get(str(tr.anime_id)) if tr.anime_id else None
        tr_artist_ids = artist_ids_by_track.get(str(tr.id), [])
        is_verified = False
        if tr.verified_version:
            cur_ver = compute_review_version(
                track_id=tr.id,
                anime_id=tr.anime_id,
                release_id=tr.release_id,
                title=tr.title,
                track_type=tr.type,
                type_number=tr.type_number,
                episode=tr.episode,
                part=tr.part,
                part_label=tr.part_label,
                album=tr.album,
                audio_file_id=tr.audio_file_id,
                ytm_video_id=tr.ytm_video_id,
                link_youtube_music=tr.link_youtube_music,
                tv_audio=tr.tv_audio,
                link_spotify=tr.link_spotify,
                artists=[
                    (aid, artist_name_by_id[aid])
                    for aid in tr_artist_ids
                    if aid in artist_name_by_id
                ],
            )
            is_verified = tr.verified_version == cur_ver

        exported_tracks.append(
            {
                "id": tr.id,
                "animeId": tr.anime_id,
                "releaseId": tr.release_id,
                "trackNumber": tr.track_number,
                "malId": a_meta[0] if a_meta else None,
                "animeTitle": a_meta[1] if a_meta else None,
                "title": tr.title,
                "type": tr.type,
                "typeNumber": tr.type_number,
                "episode": tr.episode,
                "part": tr.part,
                "partLabel": tr.part_label,
                "album": tr.album,
                "linkYoutubeMusic": tr.link_youtube_music,
                "linkSpotify": tr.link_spotify,
                "ytmVideoId": tr.ytm_video_id,
                "ytmClipVideoId": tr.ytm_clip_video_id,
                "verifiedVersion": tr.verified_version,
                "isVerified": is_verified,
                "ytmStatus": tr.ytm_status,
                "animethemesSlug": tr.animethemes_slug,
                "tvVideoHq": tr.tv_video_hq,
                "tvVideoMq": tr.tv_video_mq,
                "tvAudio": tr.tv_audio,
                "tvVideoDuration": tr.tv_video_duration,
                "duration": tr.duration,
                "mood": tr.mood,
                "energy": tr.energy,
                "bpm": tr.bpm,
                "moodLocked": bool(tr.mood_locked),
                "isBanned": bool(tr.is_banned),
                "banVisible": bool(tr.ban_visible),
                "bannedReason": tr.banned_reason,
                "artistIds": tr_artist_ids,
            }
        )

    verified_snapshot: dict[str, Any] = {}
    verified_path = ytm_verified_store._path()
    if verified_path.is_file():
        try:
            raw = json.loads(verified_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                verified_snapshot = raw
        except (OSError, json.JSONDecodeError):
            verified_snapshot = {}

    return {
        "format": SYNC_FORMAT,
        "exportedAt": datetime.now(timezone.utc).isoformat(),
        "animeCount": len(exported_animes),
        "artistCount": len(exported_artists),
        "releaseCount": len(exported_releases),
        "trackCount": len(exported_tracks),
        "animes": exported_animes,
        "artists": exported_artists,
        "releases": exported_releases,
        "tracks": exported_tracks,
        "verifiedCache": verified_snapshot,
    }


def _track_fallback_key(mal_id: Any, title: Any, track_type: Any) -> tuple[int, str, str] | None:
    if mal_id is None:
        return None
    try:
        mid = int(mal_id)
    except (TypeError, ValueError):
        return None
    canon = canonical_track_key(str(title or ""))
    if not canon:
        return None
    return (mid, canon, str(track_type or "").upper())


async def _exec_bulk_insert(session: AsyncSession, table_cls: Any, rows: list[dict[str, Any]]) -> None:
    tbl = table_cls.__table__
    for offset in range(0, len(rows), _BULK_CHUNK_SIZE):
        await session.execute(insert(tbl), rows[offset : offset + _BULK_CHUNK_SIZE])
        await session.commit()


async def import_catalog_sync_payload(
    session: AsyncSession,
    payload: dict[str, Any],
    *,
    dry_run: bool = True,
    apply_ytm: bool = True,
    apply_mood: bool = True,
    apply_verified: bool = True,
    apply_verification: bool = True,
    create_missing: bool = False,
    on_progress: ProgressCb | None = None,
) -> dict[str, Any]:
    """Fast Core-batched merge for catalog entities, YTM bindings, mood/BPM, track verification, and verified cache.

    Leaves users, chat, playlists, listen logs, blossom balances, and achievements completely untouched.
    """
    if not isinstance(payload, dict) or not isinstance(payload.get("tracks"), list):
        raise ValueError("Некоректний формат JSON-файлу синхронізації (очікується список tracks)")

    now_dt = datetime.now(timezone.utc)
    _emit_progress(on_progress, "load_db", "Завантаження поточного індексу БД…", 42)

    db_anime_rows = (
        await session.execute(select(Anime.id, Anime.mal_id, Anime.animethemes_id, Anime.title))
    ).all()
    db_artist_rows = (
        await session.execute(select(Artist.id, Artist.name, Artist.name_normalized))
    ).all()
    db_release_rows = (
        await session.execute(
            select(
                ArtistRelease.id,
                ArtistRelease.artist_id,
                ArtistRelease.title,
                ArtistRelease.release_type,
                ArtistRelease.ytm_browse_id,
            )
        )
    ).all()
    db_link_rows = (
        await session.execute(
            select(TrackArtist.track_id, TrackArtist.artist_id).order_by(
                TrackArtist.track_id, TrackArtist.position
            )
        )
    ).all()
    db_track_rows = (
        await session.execute(
            select(
                Track.id,
                Track.anime_id,
                Track.release_id,
                Track.title,
                Track.type,
                Track.type_number,
                Track.episode,
                Track.part,
                Track.part_label,
                Track.album,
                Track.audio_file_id,
                Track.link_youtube_music,
                Track.link_spotify,
                Track.ytm_video_id,
                Track.ytm_clip_video_id,
                Track.verified_version,
                Track.ytm_status,
                Track.tv_audio,
                Track.duration,
                Track.mood,
                Track.energy,
                Track.bpm,
                Track.mood_locked,
            )
        )
    ).all()

    anime_by_id: dict[str, str] = {}
    anime_title_by_id: dict[str, str] = {}
    anime_mal_by_id: dict[str, int | None] = {}
    animes_by_mal: dict[int, str] = {}
    animes_by_at: dict[int, str] = {}
    for r in db_anime_rows:
        aid = str(r.id)
        anime_by_id[aid] = aid
        anime_title_by_id[aid] = r.title
        anime_mal_by_id[aid] = r.mal_id
        if r.mal_id is not None:
            animes_by_mal[int(r.mal_id)] = aid
        if r.animethemes_id is not None:
            animes_by_at[int(r.animethemes_id)] = aid

    artists_by_id: dict[str, str] = {}
    artist_name_by_id: dict[str, str] = {}
    artists_by_norm: dict[str, str] = {}
    for r in db_artist_rows:
        arid = str(r.id)
        artists_by_id[arid] = arid
        artist_name_by_id[arid] = r.name
        artists_by_norm[r.name_normalized] = arid

    releases_by_id: set[str] = set()
    releases_by_browse: dict[tuple[str, str], str] = {}
    releases_by_title: dict[tuple[str, str, str], str] = {}
    for r in db_release_rows:
        rid = str(r.id)
        releases_by_id.add(rid)
        if r.ytm_browse_id:
            releases_by_browse[(str(r.artist_id), r.ytm_browse_id)] = rid
        releases_by_title[(str(r.artist_id), r.title.strip().lower(), str(r.release_type or "single").lower())] = rid

    existing_track_artist_ids: dict[str, list[str]] = {}
    for tr_id, ar_id in db_link_rows:
        existing_track_artist_ids.setdefault(str(tr_id), []).append(str(ar_id))

    by_id: dict[str, dict[str, Any]] = {}
    by_fallback: dict[tuple[int, str, str], dict[str, Any]] = {}
    by_release_track: dict[tuple[str, str], dict[str, Any]] = {}
    resulting_vid_by_id: dict[str, str | None] = {}
    for r in db_track_rows:
        tid = str(r.id)
        td = {
            "id": tid,
            "anime_id": r.anime_id,
            "release_id": r.release_id,
            "title": r.title,
            "type": r.type,
            "type_number": r.type_number,
            "episode": r.episode,
            "part": r.part,
            "part_label": r.part_label,
            "album": r.album,
            "audio_file_id": r.audio_file_id,
            "link_youtube_music": r.link_youtube_music,
            "link_spotify": r.link_spotify,
            "ytm_video_id": r.ytm_video_id,
            "ytm_clip_video_id": r.ytm_clip_video_id,
            "verified_version": r.verified_version,
            "ytm_status": r.ytm_status,
            "tv_audio": r.tv_audio,
            "duration": r.duration,
            "mood": r.mood,
            "energy": r.energy,
            "bpm": r.bpm,
            "mood_locked": bool(r.mood_locked),
        }
        by_id[tid] = td
        resulting_vid_by_id[tid] = r.ytm_video_id
        if r.anime_id:
            a_mal = anime_mal_by_id.get(str(r.anime_id))
            fk = _track_fallback_key(a_mal, r.title, r.type)
            if fk is not None and fk not in by_fallback:
                by_fallback[fk] = td
        if r.release_id:
            rk = (str(r.release_id), canonical_track_key(r.title))
            if rk[1] and rk not in by_release_track:
                by_release_track[rk] = td

    anime_id_map: dict[str, str] = {}
    artist_id_map: dict[str, str] = {}
    release_id_map: dict[str, str] = {}
    anime_title_by_src_id: dict[str, str] = {}
    local_id_to_target_id: dict[str, str] = {}

    animes_created = 0
    artists_created = 0
    releases_created = 0
    tracks_created = 0
    matched = 0
    unmatched = 0
    ytm_changed = 0
    mood_changed = 0
    verification_changed = 0
    verified_merged = 0
    changes_preview: list[dict[str, Any]] = []
    invalidated_vids: set[str] = set()

    # 1. Sync Animes
    new_anime_rows: list[dict[str, Any]] = []
    for row in payload.get("animes") or []:
        if not isinstance(row, dict):
            continue
        src_id = str(row.get("id") or "").strip()
        raw_title = str(row.get("title") or "").strip()
        if not raw_title:
            continue
        if src_id:
            anime_title_by_src_id[src_id] = raw_title
        mal_id = int(row["malId"]) if row.get("malId") is not None else None
        at_id = int(row["animethemesId"]) if row.get("animethemesId") is not None else None

        existing_aid = (
            anime_by_id.get(src_id)
            or (animes_by_mal.get(mal_id) if mal_id is not None else None)
            or (animes_by_at.get(at_id) if at_id is not None else None)
        )
        if existing_aid is not None:
            if src_id:
                anime_id_map[src_id] = existing_aid
            continue
        if not create_missing:
            continue

        animes_created += 1
        if len(changes_preview) < 50:
            changes_preview.append(
                {
                    "title": str(row.get("titleUa") or raw_title),
                    "anime": "Новий тайтл",
                    "changes": [f"create: аніме{f' (MAL #{mal_id})' if mal_id else ''}"],
                }
            )
        if dry_run:
            if src_id:
                anime_id_map[src_id] = f"__new_anime__:{src_id}"
            continue

        new_aid = src_id if src_id and src_id not in anime_by_id else new_uuid()
        eff_mal = mal_id if mal_id is not None and mal_id not in animes_by_mal else None
        eff_at = at_id if at_id is not None and at_id not in animes_by_at else None
        new_anime_rows.append(
            {
                "id": new_aid,
                "mal_id": eff_mal,
                "animethemes_id": eff_at,
                "hikka_slug": row.get("hikkaSlug"),
                "title": raw_title[:255],
                "title_ja": (str(row["titleJa"])[:255] if row.get("titleJa") else None),
                "title_ua": (str(row["titleUa"])[:255] if row.get("titleUa") else None),
                "poster": row.get("poster"),
                "banner": row.get("banner"),
                "year": (int(row["year"]) if row.get("year") is not None else None),
                "season": row.get("season"),
                "media_type": row.get("mediaType"),
                "status": row.get("status"),
                "episodes": (int(row["episodes"]) if row.get("episodes") is not None else None),
                "score": (float(row["score"]) if row.get("score") is not None else None),
                "studio": (str(row["studio"])[:200] if row.get("studio") else None),
                "genres_json": row.get("genresJson"),
                "has_franchise": row.get("hasFranchise"),
                "created_at": now_dt,
                "updated_at": now_dt,
            }
        )
        anime_by_id[new_aid] = new_aid
        anime_title_by_id[new_aid] = raw_title[:255]
        anime_mal_by_id[new_aid] = eff_mal
        if eff_mal is not None:
            animes_by_mal[eff_mal] = new_aid
        if eff_at is not None:
            animes_by_at[eff_at] = new_aid
        if src_id:
            anime_id_map[src_id] = new_aid

    if not dry_run and new_anime_rows:
        _emit_progress(on_progress, "animes", f"Створення аніме (+{len(new_anime_rows)})…", 50)
        await _exec_bulk_insert(session, Anime, new_anime_rows)

    # 2. Sync Artists
    new_artist_rows: list[dict[str, Any]] = []
    for row in payload.get("artists") or []:
        if not isinstance(row, dict):
            continue
        src_id = str(row.get("id") or "").strip()
        raw_name = str(row.get("name") or "").strip()
        if not raw_name:
            continue
        norm_name = str(row.get("nameNormalized") or "").strip() or normalize_name(raw_name)

        existing_arid = artists_by_id.get(src_id) or artists_by_norm.get(norm_name)
        if existing_arid is not None:
            if src_id:
                artist_id_map[src_id] = existing_arid
            continue
        if not create_missing:
            continue

        artists_created += 1
        if len(changes_preview) < 50:
            changes_preview.append(
                {
                    "title": raw_name,
                    "anime": "Новий виконавець",
                    "changes": ["create: виконавець"],
                }
            )
        if dry_run:
            if src_id:
                artist_id_map[src_id] = f"__new_artist__:{src_id}"
            continue

        new_arid = src_id if src_id and src_id not in artists_by_id else new_uuid()
        new_artist_rows.append(
            {
                "id": new_arid,
                "name": raw_name[:200],
                "name_normalized": norm_name[:200],
                "alias": (str(row["alias"])[:200] if row.get("alias") else None),
                "photo": row.get("photo"),
                "banner": row.get("banner"),
                "bio": row.get("bio"),
                "ytm_channel_id": (str(row["ytmChannelId"])[:64] if row.get("ytmChannelId") else None),
                "subscribers": (str(row["subscribers"])[:40] if row.get("subscribers") else None),
                "link_youtube_music": (str(row["linkYoutubeMusic"])[:500] if row.get("linkYoutubeMusic") else None),
                "link_spotify": (str(row["linkSpotify"])[:500] if row.get("linkSpotify") else None),
                "created_at": now_dt,
                "updated_at": now_dt,
            }
        )
        artists_by_id[new_arid] = new_arid
        artist_name_by_id[new_arid] = raw_name[:200]
        artists_by_norm[norm_name[:200]] = new_arid
        if src_id:
            artist_id_map[src_id] = new_arid

    if not dry_run and new_artist_rows:
        _emit_progress(on_progress, "artists", f"Створення артистів (+{len(new_artist_rows)})…", 58)
        await _exec_bulk_insert(session, Artist, new_artist_rows)

    # 3. Sync Artist Releases
    new_release_rows: list[dict[str, Any]] = []
    for row in payload.get("releases") or []:
        if not isinstance(row, dict):
            continue
        src_id = str(row.get("id") or "").strip()
        src_artist_id = str(row.get("artistId") or "").strip()
        raw_title = str(row.get("title") or "").strip()
        if not raw_title or not src_artist_id:
            continue
        mapped_artist_id = artist_id_map.get(src_artist_id) or (
            src_artist_id if src_artist_id in artists_by_id else None
        )
        if not mapped_artist_id:
            continue
        rel_type = str(row.get("releaseType") or "single").strip().lower()[:20] or "single"
        browse_id = str(row.get("ytmBrowseId") or "").strip() or None

        existing_rid = (
            (src_id if src_id in releases_by_id else None)
            or (releases_by_browse.get((mapped_artist_id, browse_id)) if browse_id else None)
            or releases_by_title.get((mapped_artist_id, raw_title.lower(), rel_type))
        )
        if existing_rid is not None:
            if src_id:
                release_id_map[src_id] = existing_rid
            continue
        if not create_missing:
            continue

        releases_created += 1
        if len(changes_preview) < 50:
            changes_preview.append(
                {
                    "title": raw_title,
                    "anime": f"Новий реліз ({rel_type})",
                    "changes": ["create: особистий реліз виконавця"],
                }
            )
        if dry_run:
            if src_id:
                release_id_map[src_id] = f"__new_release__:{src_id}"
            continue

        new_rid = src_id if src_id and src_id not in releases_by_id else new_uuid()
        new_release_rows.append(
            {
                "id": new_rid,
                "artist_id": mapped_artist_id,
                "title": raw_title[:255],
                "release_type": rel_type,
                "year": (int(row["year"]) if row.get("year") is not None else None),
                "cover": row.get("cover"),
                "ytm_browse_id": (browse_id[:64] if browse_id else None),
                "created_at": now_dt,
                "updated_at": now_dt,
            }
        )
        releases_by_id.add(new_rid)
        if browse_id:
            releases_by_browse[(mapped_artist_id, browse_id[:64])] = new_rid
        releases_by_title[(mapped_artist_id, raw_title.lower(), rel_type)] = new_rid
        if src_id:
            release_id_map[src_id] = new_rid

    if not dry_run and new_release_rows:
        _emit_progress(on_progress, "releases", f"Створення релізів (+{len(new_release_rows)})…", 64)
        await _exec_bulk_insert(session, ArtistRelease, new_release_rows)

    # 4. Sync Tracks (update existing + optionally create missing OST and personal artist tracks)
    incoming_tracks = payload.get("tracks") or []
    total_incoming = len(incoming_tracks)
    new_track_rows: list[dict[str, Any]] = []
    new_link_rows: list[dict[str, Any]] = []
    track_updates: list[dict[str, Any]] = []

    for idx, row in enumerate(incoming_tracks):
        if idx > 0 and idx % 2000 == 0 and total_incoming > 0:
            pct = 66 + int((idx / total_incoming) * 20)
            _emit_progress(on_progress, "tracks", f"Обробка треків {idx}/{total_incoming}…", pct)
        if not isinstance(row, dict):
            continue
        row_id = str(row.get("id") or "").strip()
        src_anime_id = str(row.get("animeId") or "").strip()
        src_release_id = str(row.get("releaseId") or "").strip()
        mapped_anime_id = anime_id_map.get(src_anime_id) or (
            src_anime_id if src_anime_id in anime_by_id else None
        )
        mapped_release_id = release_id_map.get(src_release_id) or (
            src_release_id if src_release_id in releases_by_id else None
        )

        target: dict[str, Any] | None = None
        if row_id and row_id in by_id:
            target = by_id[row_id]
        elif mapped_release_id and not mapped_release_id.startswith("__new_"):
            rk = (mapped_release_id, canonical_track_key(str(row.get("title") or "")))
            if rk[1]:
                target = by_release_track.get(rk)
        if target is None:
            fk = _track_fallback_key(row.get("malId"), row.get("title"), row.get("type"))
            if fk is not None:
                target = by_fallback.get(fk)

        raw_vid = row.get("ytmVideoId")
        src_vid = extract_video_id(str(raw_vid)) if raw_vid else None
        src_is_verified = bool(
            row.get("isVerified") is True
            or ("isVerified" not in row and row.get("verifiedVersion"))
        )

        if target is None:
            raw_title = str(row.get("title") or "").strip()
            if not create_missing or not raw_title or (not mapped_anime_id and not mapped_release_id):
                unmatched += 1
                continue

            tracks_created += 1
            raw_clip = row.get("ytmClipVideoId")
            new_clip = extract_video_id(str(raw_clip)) if raw_clip else None
            new_status = str(row.get("ytmStatus") or "").strip()
            if new_status not in _VALID_YTM_STATUSES:
                new_status = "resolved" if src_vid else "unsearched"
            new_mood = normalize_mood(row.get("mood")) if (apply_mood and row.get("mood")) else None
            eff_ytm_vid = src_vid if apply_ytm else None
            should_verify_new = bool(apply_verification and src_is_verified and eff_ytm_vid == src_vid)
            if should_verify_new:
                verification_changed += 1

            if len(changes_preview) < 50:
                kind_lbl = "особистий трек" if mapped_release_id else "OST-трек"
                create_changes = [f"create: {kind_lbl}{f' ({src_vid})' if src_vid else ''}"]
                if should_verify_new:
                    create_changes.append("verified: підтверджено")
                changes_preview.append(
                    {
                        "title": raw_title,
                        "anime": str(row.get("animeTitle") or anime_title_by_src_id.get(src_anime_id) or kind_lbl),
                        "changes": create_changes,
                    }
                )
            if dry_run:
                if row_id:
                    local_id_to_target_id[row_id] = f"__new_track__:{row_id}"
                    resulting_vid_by_id[f"__new_track__:{row_id}"] = eff_ytm_vid
                continue

            raw_dur = row.get("duration")
            try:
                dur_val = float(raw_dur) if raw_dur is not None and float(raw_dur) > 0 else 180.0
            except (TypeError, ValueError):
                dur_val = 180.0

            new_tid = row_id if row_id and row_id not in by_id else new_uuid()
            eff_anime_id = mapped_anime_id if (mapped_anime_id and not mapped_anime_id.startswith("__new_")) else None
            eff_release_id = mapped_release_id if (mapped_release_id and not mapped_release_id.startswith("__new_")) else None
            eff_type = str(row["type"])[:10] if row.get("type") else None
            eff_type_num = int(row["typeNumber"]) if row.get("typeNumber") is not None else None
            eff_episode = int(row["episode"]) if row.get("episode") is not None else None
            eff_part = int(row["part"]) if row.get("part") is not None else None
            eff_part_label = str(row["partLabel"])[:200] if row.get("partLabel") else None
            eff_album = str(row["album"])[:200] if row.get("album") else None
            eff_link_ytm = ytm_watch_url(src_vid) if (apply_ytm and src_vid) else row.get("linkYoutubeMusic")
            eff_link_sp = str(row["linkSpotify"])[:500] if row.get("linkSpotify") else None
            eff_tv_audio = str(row["tvAudio"])[:255] if row.get("tvAudio") else None

            mapped_artist_pairs: list[tuple[str, str]] = []
            seen_aids: set[str] = set()
            pos = 0
            for src_aid in row.get("artistIds") or []:
                aid_str = str(src_aid or "").strip()
                mapped_aid = artist_id_map.get(aid_str) or (aid_str if aid_str in artists_by_id else None)
                if not mapped_aid or mapped_aid.startswith("__new_") or mapped_aid in seen_aids:
                    continue
                seen_aids.add(mapped_aid)
                new_link_rows.append({"track_id": new_tid, "artist_id": mapped_aid, "position": pos})
                if mapped_aid in artist_name_by_id:
                    mapped_artist_pairs.append((mapped_aid, artist_name_by_id[mapped_aid]))
                pos += 1

            eff_verified_ver = (
                compute_review_version(
                    track_id=new_tid,
                    anime_id=eff_anime_id,
                    release_id=eff_release_id,
                    title=raw_title[:255],
                    track_type=eff_type,
                    type_number=eff_type_num,
                    episode=eff_episode,
                    part=eff_part,
                    part_label=eff_part_label,
                    album=eff_album,
                    audio_file_id=None,
                    ytm_video_id=eff_ytm_vid,
                    link_youtube_music=eff_link_ytm,
                    tv_audio=eff_tv_audio,
                    link_spotify=eff_link_sp,
                    artists=mapped_artist_pairs,
                )
                if should_verify_new
                else None
            )

            new_track_rows.append(
                {
                    "id": new_tid,
                    "anime_id": eff_anime_id,
                    "release_id": eff_release_id,
                    "track_number": (int(row["trackNumber"]) if row.get("trackNumber") is not None else None),
                    "title": raw_title[:255],
                    "type": eff_type,
                    "type_number": eff_type_num,
                    "episode": eff_episode,
                    "part": eff_part,
                    "part_label": eff_part_label,
                    "album": eff_album,
                    "link_youtube_music": eff_link_ytm,
                    "link_spotify": eff_link_sp,
                    "ytm_video_id": eff_ytm_vid,
                    "ytm_clip_video_id": new_clip if apply_ytm else None,
                    "verified_version": eff_verified_ver,
                    "ytm_status": new_status if apply_ytm else "unsearched",
                    "animethemes_slug": (str(row["animethemesSlug"])[:100] if row.get("animethemesSlug") else None),
                    "tv_video_hq": (str(row["tvVideoHq"])[:255] if row.get("tvVideoHq") else None),
                    "tv_video_mq": (str(row["tvVideoMq"])[:255] if row.get("tvVideoMq") else None),
                    "tv_audio": eff_tv_audio,
                    "tv_video_duration": (float(row["tvVideoDuration"]) if row.get("tvVideoDuration") is not None else None),
                    "audio_file_id": None,
                    "duration": dur_val,
                    "mood": new_mood,
                    "energy": (float(row["energy"]) if (new_mood and row.get("energy") is not None) else None),
                    "bpm": (float(row["bpm"]) if (new_mood and row.get("bpm") is not None) else None),
                    "mood_locked": bool(row.get("moodLocked", False)) if new_mood else False,
                    "is_banned": bool(row.get("isBanned", False)),
                    "ban_visible": bool(row.get("banVisible", False)),
                    "banned_reason": (str(row["bannedReason"])[:200] if row.get("bannedReason") else None),
                    "created_at": now_dt,
                    "updated_at": now_dt,
                }
            )
            by_id[new_tid] = {
                "id": new_tid,
                "ytm_video_id": eff_ytm_vid,
            }
            resulting_vid_by_id[new_tid] = eff_ytm_vid
            if row_id:
                local_id_to_target_id[row_id] = new_tid
            continue

        matched += 1
        tid = target["id"]
        if row_id:
            local_id_to_target_id[row_id] = tid

        row_diffs: list[str] = []
        changed_existing = False
        if apply_ytm:
            raw_clip = row.get("ytmClipVideoId")
            new_clip = extract_video_id(str(raw_clip)) if raw_clip else None
            new_status = str(row.get("ytmStatus") or "").strip()
            if new_status not in _VALID_YTM_STATUSES:
                new_status = "resolved" if src_vid else target["ytm_status"]
            if src_vid == target["ytm_video_id"] and target["ytm_status"] == "resolved" and new_status == "not_found":
                new_status = "resolved"
            new_link = ytm_watch_url(src_vid) if src_vid else None
            raw_dur = row.get("duration")
            new_dur: float | None = None
            if raw_dur is not None:
                try:
                    d_val = float(raw_dur)
                    if d_val > 0:
                        new_dur = d_val
                except (TypeError, ValueError):
                    new_dur = None

            if (
                src_vid != target["ytm_video_id"]
                or new_clip != target["ytm_clip_video_id"]
                or new_status != target["ytm_status"]
            ):
                row_diffs.append(
                    f"YTM: {target['ytm_video_id'] or '—'} ({target['ytm_status']}) → {src_vid or '—'} ({new_status})"
                )
                resulting_vid_by_id[tid] = src_vid
                if not dry_run:
                    if target["ytm_video_id"]:
                        invalidated_vids.add(target["ytm_video_id"])
                    if src_vid:
                        invalidated_vids.add(src_vid)
                target["ytm_video_id"] = src_vid
                target["ytm_clip_video_id"] = new_clip
                target["link_youtube_music"] = new_link
                target["ytm_status"] = new_status
                if new_dur is not None:
                    target["duration"] = new_dur
                ytm_changed += 1
                changed_existing = True

        if apply_mood:
            new_mood = normalize_mood(row.get("mood")) if row.get("mood") else None
            new_energy = row.get("energy")
            new_bpm = row.get("bpm")
            new_locked = bool(row.get("moodLocked", target["mood_locked"]))
            if new_mood is not None and (
                new_mood != target["mood"]
                or (new_energy is not None and new_energy != target["energy"])
                or (new_bpm is not None and new_bpm != target["bpm"])
                or new_locked != bool(target["mood_locked"])
            ):
                row_diffs.append(f"mood: {target['mood'] or '—'} → {new_mood}")
                target["mood"] = new_mood
                if new_energy is not None:
                    target["energy"] = float(new_energy)
                if new_bpm is not None:
                    target["bpm"] = float(new_bpm)
                target["mood_locked"] = new_locked
                mood_changed += 1
                changed_existing = True

        if apply_verification and src_is_verified and target["ytm_video_id"] == src_vid:
            t_artists = [
                (aid, artist_name_by_id[aid])
                for aid in existing_track_artist_ids.get(tid, [])
                if aid in artist_name_by_id
            ]
            target_ver = compute_review_version(
                track_id=tid,
                anime_id=target["anime_id"],
                release_id=target["release_id"],
                title=target["title"],
                track_type=target["type"],
                type_number=target["type_number"],
                episode=target["episode"],
                part=target["part"],
                part_label=target["part_label"],
                album=target["album"],
                audio_file_id=target["audio_file_id"],
                ytm_video_id=target["ytm_video_id"],
                link_youtube_music=target["link_youtube_music"],
                tv_audio=target["tv_audio"],
                link_spotify=target["link_spotify"],
                artists=t_artists,
            )
            if target["verified_version"] != target_ver:
                row_diffs.append("verified: підтверджено")
                target["verified_version"] = target_ver
                verification_changed += 1
                changed_existing = True

        if changed_existing and not dry_run:
            track_updates.append(
                {
                    "_id": tid,
                    "ytm_video_id": target["ytm_video_id"],
                    "ytm_clip_video_id": target["ytm_clip_video_id"],
                    "link_youtube_music": target["link_youtube_music"],
                    "ytm_status": target["ytm_status"],
                    "duration": target["duration"],
                    "mood": target["mood"],
                    "energy": target["energy"],
                    "bpm": target["bpm"],
                    "mood_locked": target["mood_locked"],
                    "verified_version": target["verified_version"],
                    "updated_at": now_dt,
                }
            )

        if row_diffs and len(changes_preview) < 50:
            a_title = anime_title_by_id.get(str(target["anime_id"]), "") if target["anime_id"] else ""
            changes_preview.append(
                {
                    "trackId": tid,
                    "title": target["title"],
                    "anime": a_title,
                    "changes": row_diffs,
                }
            )

    if not dry_run:
        if new_track_rows:
            _emit_progress(on_progress, "write_tracks", f"Створення треків (+{len(new_track_rows)})…", 88)
            await _exec_bulk_insert(session, Track, new_track_rows)
        if new_link_rows:
            await _exec_bulk_insert(session, TrackArtist, new_link_rows)
        if track_updates:
            _emit_progress(on_progress, "update_tracks", f"Оновлення треків ({len(track_updates)})…", 92)
            track_tbl = Track.__table__
            stmt = (
                update(track_tbl)
                .where(track_tbl.c.id == bindparam("_id"))
                .values(
                    ytm_video_id=bindparam("ytm_video_id"),
                    ytm_clip_video_id=bindparam("ytm_clip_video_id"),
                    link_youtube_music=bindparam("link_youtube_music"),
                    ytm_status=bindparam("ytm_status"),
                    duration=bindparam("duration"),
                    mood=bindparam("mood"),
                    energy=bindparam("energy"),
                    bpm=bindparam("bpm"),
                    mood_locked=bindparam("mood_locked"),
                    verified_version=bindparam("verified_version"),
                    updated_at=bindparam("updated_at"),
                )
            )
            for offset in range(0, len(track_updates), _BULK_CHUNK_SIZE):
                await session.execute(stmt, track_updates[offset : offset + _BULK_CHUNK_SIZE])
                await session.commit()

    raw_verified = payload.get("verifiedCache")
    if apply_verified and isinstance(raw_verified, dict):
        _emit_progress(on_progress, "cache", "Злиття кешу перевірених…", 95)
        for tid_raw, entry in raw_verified.items():
            if not isinstance(entry, dict):
                continue
            tid = str(tid_raw).strip()
            mapped_tid = local_id_to_target_id.get(tid, tid)
            vid = extract_video_id(str(entry.get("videoId") or ""))
            if not vid:
                continue
            if mapped_tid not in by_id and not (dry_run and mapped_tid.startswith("__new_track__:")):
                continue
            if resulting_vid_by_id.get(mapped_tid) != vid:
                continue
            verified_merged += 1
            if not dry_run and not mapped_tid.startswith("__new_track__:"):
                ytm_verified_store.mark_verified(
                    mapped_tid,
                    vid,
                    source=str(entry.get("source") or "ok"),
                    meta_score=entry.get("metaScore"),
                    audio_score=entry.get("audioScore"),
                    audio_checked=bool(entry.get("audioChecked")),
                    save=False,
                )

    if not dry_run:
        for vid in invalidated_vids:
            ytm_service.invalidate_stream(vid)
        if apply_verified and verified_merged > 0:
            ytm_verified_store.flush()

    return {
        "dryRun": bool(dry_run),
        "matched": matched,
        "unmatched": unmatched,
        "animesCreated": animes_created,
        "artistsCreated": artists_created,
        "releasesCreated": releases_created,
        "tracksCreated": tracks_created,
        "ytmChanged": ytm_changed,
        "moodChanged": mood_changed,
        "verificationChanged": verification_changed,
        "verifiedMerged": verified_merged,
        "preview": changes_preview,
    }
