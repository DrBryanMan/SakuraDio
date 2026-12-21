"""Manual DB backup runner and selective catalog JSON sync (safe for live prod without overwriting users/chat)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from backend.config import settings
from backend.db.models import Track
from backend.services.catalog import canonical_track_key
from backend.services.mood import normalize_mood
from backend.services.security import ensure_within_dir
from backend.services.ytm import extract_video_id, ytm_service, ytm_watch_url
from backend.services.ytm_audit import ytm_verified_store

logger = logging.getLogger(__name__)

BACKUP_GLOB = "sakuradio-*.gz"
SYNC_FORMAT = "sakuradio-catalog-sync-v1"
_VALID_YTM_STATUSES = {"unsearched", "resolved", "not_found"}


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
) -> dict[str, Any]:
    """Fetch catalog sync bundle directly from a remote SakuraDio server and merge into local DB."""
    url, token = _resolve_remote_credentials(remote_url, admin_token)
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=12.0, read=60.0, write=30.0, pool=10.0)) as client:
            resp = await client.get(f"{url}/api/admin/sync/export-catalog", headers=_remote_headers(token))
    except httpx.RequestError as exc:
        raise RuntimeError(f"Не вдалося підключитися до {url}: {exc}") from exc
    if resp.status_code >= 400:
        raise RuntimeError(f"Помилка отримання даних із {url}: {_extract_remote_error(resp)}")
    bundle = resp.json()
    res = await import_catalog_sync_payload(
        session,
        bundle,
        dry_run=dry_run,
        apply_ytm=apply_ytm,
        apply_mood=apply_mood,
        apply_verified=apply_verified,
    )
    return {"direction": "pull", "remoteUrl": url, "remoteTrackCount": int(bundle.get("trackCount") or 0), **res}


async def push_catalog_to_remote(
    session: AsyncSession,
    *,
    remote_url: str | None = None,
    admin_token: str | None = None,
    dry_run: bool = True,
    apply_ytm: bool = True,
    apply_mood: bool = True,
    apply_verified: bool = True,
) -> dict[str, Any]:
    """Export local catalog sync bundle and push it directly to a remote SakuraDio server."""
    url, token = _resolve_remote_credentials(remote_url, admin_token)
    bundle = await export_catalog_sync_payload(session)
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=12.0, read=60.0, write=60.0, pool=10.0)) as client:
            resp = await client.post(
                f"{url}/api/admin/sync/import-catalog",
                headers=_remote_headers(token),
                json={
                    "data": bundle,
                    "dryRun": bool(dry_run),
                    "applyYtm": bool(apply_ytm),
                    "applyMood": bool(apply_mood),
                    "applyVerified": bool(apply_verified),
                },
            )
    except httpx.RequestError as exc:
        raise RuntimeError(f"Не вдалося підключитися до {url}: {exc}") from exc
    if resp.status_code >= 400:
        raise RuntimeError(f"Помилка відправки даних на {url}: {_extract_remote_error(resp)}")
    remote_res = resp.json()
    if not isinstance(remote_res, dict):
        raise RuntimeError(f"Неочікувана відповідь від {url}")
    remote_res.pop("ok", None)
    return {"direction": "push", "remoteUrl": url, "localTrackCount": int(bundle.get("trackCount") or 0), **remote_res}


async def export_catalog_sync_payload(session: AsyncSession) -> dict[str, Any]:
    """Export track YTM/mood metadata and YTM verified cache as a portable JSON bundle."""
    tracks = (
        await session.execute(
            select(Track).options(selectinload(Track.anime)).order_by(Track.created_at.asc())
        )
    ).scalars().all()

    exported_tracks: list[dict[str, Any]] = []
    for tr in tracks:
        exported_tracks.append(
            {
                "id": tr.id,
                "malId": tr.anime.mal_id if tr.anime else None,
                "animeTitle": tr.anime.title if tr.anime else None,
                "title": tr.title,
                "type": tr.type,
                "typeNumber": tr.type_number,
                "ytmVideoId": tr.ytm_video_id,
                "ytmClipVideoId": tr.ytm_clip_video_id,
                "linkYoutubeMusic": tr.link_youtube_music,
                "ytmStatus": tr.ytm_status,
                "duration": tr.duration,
                "mood": tr.mood,
                "energy": tr.energy,
                "bpm": tr.bpm,
                "moodLocked": bool(tr.mood_locked),
            }
        )

    # Read verified cache snapshot cleanly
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
        "trackCount": len(exported_tracks),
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


async def import_catalog_sync_payload(
    session: AsyncSession,
    payload: dict[str, Any],
    *,
    dry_run: bool = True,
    apply_ytm: bool = True,
    apply_mood: bool = True,
    apply_verified: bool = True,
) -> dict[str, Any]:
    """Selectively merge YTM/mood fields and verified cache from a sync JSON bundle into DB.

    Leaves users, chat, playlists, listen logs, blossom balances, and achievements completely untouched.
    """
    if not isinstance(payload, dict) or not isinstance(payload.get("tracks"), list):
        raise ValueError("Некоректний формат JSON-файлу синхронізації (очікується список tracks)")

    db_tracks = (
        await session.execute(select(Track).options(selectinload(Track.anime)))
    ).scalars().all()

    by_id: dict[str, Track] = {tr.id: tr for tr in db_tracks}
    by_fallback: dict[tuple[int, str, str], Track] = {}
    for tr in db_tracks:
        fk = _track_fallback_key(tr.anime.mal_id if tr.anime else None, tr.title, tr.type)
        if fk is not None and fk not in by_fallback:
            by_fallback[fk] = tr

    matched = 0
    unmatched = 0
    ytm_changed = 0
    mood_changed = 0
    verified_merged = 0
    changes_preview: list[dict[str, Any]] = []
    invalidated_vids: set[str] = set()
    resulting_vid_by_id: dict[str, str | None] = {tr.id: tr.ytm_video_id for tr in db_tracks}
    local_id_to_target_id: dict[str, str] = {}

    for row in payload.get("tracks") or []:
        if not isinstance(row, dict):
            continue
        target: Track | None = None
        row_id = str(row.get("id") or "").strip()
        if row_id and row_id in by_id:
            target = by_id[row_id]
        else:
            fk = _track_fallback_key(row.get("malId"), row.get("title"), row.get("type"))
            if fk is not None:
                target = by_fallback.get(fk)

        if target is None:
            unmatched += 1
            continue
        matched += 1
        if row_id:
            local_id_to_target_id[row_id] = target.id

        row_diffs: list[str] = []
        if apply_ytm:
            raw_vid = row.get("ytmVideoId")
            new_vid = extract_video_id(str(raw_vid)) if raw_vid else None
            raw_clip = row.get("ytmClipVideoId")
            new_clip = extract_video_id(str(raw_clip)) if raw_clip else None
            new_status = str(row.get("ytmStatus") or "").strip()
            if new_status not in _VALID_YTM_STATUSES:
                new_status = "resolved" if new_vid else target.ytm_status
            new_link = ytm_watch_url(new_vid) if new_vid else None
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
                new_vid != target.ytm_video_id
                or new_clip != target.ytm_clip_video_id
                or new_status != target.ytm_status
            ):
                row_diffs.append(
                    f"YTM: {target.ytm_video_id or '—'} ({target.ytm_status}) → {new_vid or '—'} ({new_status})"
                )
                resulting_vid_by_id[target.id] = new_vid
                if not dry_run:
                    if target.ytm_video_id:
                        invalidated_vids.add(target.ytm_video_id)
                    if new_vid:
                        invalidated_vids.add(new_vid)
                    target.ytm_video_id = new_vid
                    target.ytm_clip_video_id = new_clip
                    target.link_youtube_music = new_link
                    target.ytm_status = new_status
                    if new_dur is not None:
                        target.duration = new_dur
                ytm_changed += 1

        if apply_mood:
            new_mood = normalize_mood(row.get("mood")) if row.get("mood") else None
            new_energy = row.get("energy")
            new_bpm = row.get("bpm")
            new_locked = bool(row.get("moodLocked", target.mood_locked))
            if new_mood is not None and (
                new_mood != target.mood
                or (new_energy is not None and new_energy != target.energy)
                or (new_bpm is not None and new_bpm != target.bpm)
                or new_locked != bool(target.mood_locked)
            ):
                row_diffs.append(f"mood: {target.mood or '—'} → {new_mood}")
                if not dry_run:
                    target.mood = new_mood
                    if new_energy is not None:
                        target.energy = float(new_energy)
                    if new_bpm is not None:
                        target.bpm = float(new_bpm)
                    target.mood_locked = new_locked
                mood_changed += 1

        if row_diffs and len(changes_preview) < 50:
            changes_preview.append(
                {
                    "trackId": target.id,
                    "title": target.title,
                    "anime": target.anime.title if target.anime else "",
                    "changes": row_diffs,
                }
            )

    raw_verified = payload.get("verifiedCache")
    if apply_verified and isinstance(raw_verified, dict):
        for tid_raw, entry in raw_verified.items():
            if not isinstance(entry, dict):
                continue
            tid = str(tid_raw).strip()
            mapped_tid = local_id_to_target_id.get(tid, tid)
            tr_obj = by_id.get(mapped_tid)
            vid = extract_video_id(str(entry.get("videoId") or ""))
            if tr_obj is None or not vid:
                continue
            # Only merge verified cache entries matching the track's resulting videoId
            if resulting_vid_by_id.get(mapped_tid) != vid:
                continue
            verified_merged += 1
            if not dry_run:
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
        if ytm_changed or mood_changed:
            await session.commit()
        for vid in invalidated_vids:
            ytm_service.invalidate_stream(vid)
        if apply_verified and verified_merged > 0:
            ytm_verified_store.flush()

    return {
        "dryRun": bool(dry_run),
        "matched": matched,
        "unmatched": unmatched,
        "ytmChanged": ytm_changed,
        "moodChanged": mood_changed,
        "verifiedMerged": verified_merged,
        "preview": changes_preview,
    }
