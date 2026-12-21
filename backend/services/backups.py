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
from backend.db.models import Anime, Artist, ArtistRelease, Track, TrackArtist, new_uuid
from backend.services.catalog import canonical_track_key, normalize_name
from backend.services.mood import normalize_mood
from backend.services.security import ensure_within_dir
from backend.services.ytm import extract_video_id, ytm_service, ytm_watch_url
from backend.services.ytm_audit import ytm_verified_store

logger = logging.getLogger(__name__)

BACKUP_GLOB = "sakuradio-*.gz"
SYNC_FORMAT = "sakuradio-catalog-sync-v2"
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
    create_missing: bool = False,
) -> dict[str, Any]:
    """Fetch catalog sync bundle directly from a remote SakuraDio server and merge into local DB."""
    url, token = _resolve_remote_credentials(remote_url, admin_token)
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=12.0, read=90.0, write=30.0, pool=10.0)) as client:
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
        create_missing=create_missing,
    )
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
    create_missing: bool = False,
) -> dict[str, Any]:
    """Export local catalog sync bundle and push it directly to a remote SakuraDio server."""
    url, token = _resolve_remote_credentials(remote_url, admin_token)
    bundle = await export_catalog_sync_payload(session)
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=12.0, read=90.0, write=90.0, pool=10.0)) as client:
            resp = await client.post(
                f"{url}/api/admin/sync/import-catalog",
                headers=_remote_headers(token),
                json={
                    "data": bundle,
                    "dryRun": bool(dry_run),
                    "applyYtm": bool(apply_ytm),
                    "applyMood": bool(apply_mood),
                    "applyVerified": bool(apply_verified),
                    "createMissing": bool(create_missing),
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
    """Export full catalog (animes, artists, artist releases, OST & personal tracks, verified cache) as JSON."""
    animes = (await session.execute(select(Anime).order_by(Anime.created_at.asc()))).scalars().all()
    artists = (await session.execute(select(Artist).order_by(Artist.created_at.asc()))).scalars().all()
    releases = (
        await session.execute(select(ArtistRelease).order_by(ArtistRelease.created_at.asc()))
    ).scalars().all()
    tracks = (
        await session.execute(
            select(Track)
            .options(selectinload(Track.anime), selectinload(Track.artist_links))
            .order_by(Track.created_at.asc())
        )
    ).scalars().all()

    exported_animes = [
        {
            "id": a.id,
            "malId": a.mal_id,
            "animethemesId": a.animethemes_id,
            "hikkaSlug": a.hikka_slug,
            "title": a.title,
            "titleJa": a.title_ja,
            "titleUa": a.title_ua,
            "poster": a.poster,
            "banner": a.banner,
            "year": a.year,
            "season": a.season,
            "mediaType": a.media_type,
            "status": a.status,
            "episodes": a.episodes,
            "score": a.score,
            "studio": a.studio,
            "genresJson": a.genres_json,
            "hasFranchise": a.has_franchise,
        }
        for a in animes
    ]

    exported_artists = [
        {
            "id": ar.id,
            "name": ar.name,
            "nameNormalized": ar.name_normalized,
            "alias": ar.alias,
            "photo": ar.photo,
            "banner": ar.banner,
            "bio": ar.bio,
            "ytmChannelId": ar.ytm_channel_id,
            "subscribers": ar.subscribers,
            "linkYoutubeMusic": ar.link_youtube_music,
            "linkSpotify": ar.link_spotify,
        }
        for ar in artists
    ]

    exported_releases = [
        {
            "id": rel.id,
            "artistId": rel.artist_id,
            "title": rel.title,
            "releaseType": rel.release_type,
            "year": rel.year,
            "cover": rel.cover,
            "ytmBrowseId": rel.ytm_browse_id,
        }
        for rel in releases
    ]

    exported_tracks: list[dict[str, Any]] = []
    for tr in tracks:
        ordered_links = sorted(tr.artist_links or [], key=lambda lnk: lnk.position)
        exported_tracks.append(
            {
                "id": tr.id,
                "animeId": tr.anime_id,
                "releaseId": tr.release_id,
                "trackNumber": tr.track_number,
                "malId": tr.anime.mal_id if tr.anime else None,
                "animeTitle": tr.anime.title if tr.anime else None,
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
                "artistIds": [lnk.artist_id for lnk in ordered_links],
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


async def import_catalog_sync_payload(
    session: AsyncSession,
    payload: dict[str, Any],
    *,
    dry_run: bool = True,
    apply_ytm: bool = True,
    apply_mood: bool = True,
    apply_verified: bool = True,
    create_missing: bool = False,
) -> dict[str, Any]:
    """Selectively merge catalog entities (animes, artists, releases, tracks) and verified cache.

    When `create_missing=True`, creates absent animes, artists, artist releases, personal tracks,
    and OST tracks directly from the bundle without re-parsing external APIs.
    Leaves users, chat, playlists, listen logs, blossom balances, and achievements completely untouched.
    """
    if not isinstance(payload, dict) or not isinstance(payload.get("tracks"), list):
        raise ValueError("Некоректний формат JSON-файлу синхронізації (очікується список tracks)")

    db_animes = (await session.execute(select(Anime))).scalars().all()
    db_artists = (await session.execute(select(Artist))).scalars().all()
    db_releases = (await session.execute(select(ArtistRelease))).scalars().all()
    db_tracks = (
        await session.execute(select(Track).options(selectinload(Track.anime), selectinload(Track.artist_links)))
    ).scalars().all()

    animes_by_id: dict[str, Anime] = {a.id: a for a in db_animes}
    animes_by_mal: dict[int, Anime] = {int(a.mal_id): a for a in db_animes if a.mal_id is not None}
    animes_by_at: dict[int, Anime] = {int(a.animethemes_id): a for a in db_animes if a.animethemes_id is not None}

    artists_by_id: dict[str, Artist] = {ar.id: ar for ar in db_artists}
    artists_by_norm: dict[str, Artist] = {ar.name_normalized: ar for ar in db_artists}

    releases_by_id: dict[str, ArtistRelease] = {rel.id: rel for rel in db_releases}
    releases_by_browse: dict[tuple[str, str], ArtistRelease] = {
        (rel.artist_id, rel.ytm_browse_id): rel for rel in db_releases if rel.ytm_browse_id
    }
    releases_by_title: dict[tuple[str, str, str], ArtistRelease] = {
        (rel.artist_id, rel.title.strip().lower(), str(rel.release_type or "single").lower()): rel
        for rel in db_releases
    }

    by_id: dict[str, Track] = {tr.id: tr for tr in db_tracks}
    by_fallback: dict[tuple[int, str, str], Track] = {}
    by_release_track: dict[tuple[str, str], Track] = {}
    for tr in db_tracks:
        fk = _track_fallback_key(tr.anime.mal_id if tr.anime else None, tr.title, tr.type)
        if fk is not None and fk not in by_fallback:
            by_fallback[fk] = tr
        if tr.release_id:
            rk = (tr.release_id, canonical_track_key(tr.title))
            if rk[1] and rk not in by_release_track:
                by_release_track[rk] = tr

    anime_id_map: dict[str, str] = {}
    artist_id_map: dict[str, str] = {}
    release_id_map: dict[str, str] = {}

    animes_created = 0
    artists_created = 0
    releases_created = 0
    tracks_created = 0
    matched = 0
    unmatched = 0
    ytm_changed = 0
    mood_changed = 0
    verified_merged = 0
    changes_preview: list[dict[str, Any]] = []
    invalidated_vids: set[str] = set()
    resulting_vid_by_id: dict[str, str | None] = {tr.id: tr.ytm_video_id for tr in db_tracks}
    local_id_to_target_id: dict[str, str] = {}
    anime_title_by_src_id: dict[str, str] = {}

    pending_writes = 0

    async def _flush_batch(force: bool = False) -> None:
        nonlocal pending_writes
        if dry_run or pending_writes == 0:
            return
        if force or pending_writes >= 400:
            await session.commit()
            pending_writes = 0

    # 1. Sync Animes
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

        existing_a: Anime | None = (
            animes_by_id.get(src_id)
            or (animes_by_mal.get(mal_id) if mal_id is not None else None)
            or (animes_by_at.get(at_id) if at_id is not None else None)
        )
        if existing_a is not None:
            if src_id:
                anime_id_map[src_id] = existing_a.id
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

        new_a = Anime(
            id=src_id if src_id and src_id not in animes_by_id else new_uuid(),
            mal_id=mal_id if mal_id not in animes_by_mal else None,
            animethemes_id=at_id if at_id not in animes_by_at else None,
            hikka_slug=row.get("hikkaSlug"),
            title=raw_title[:255],
            title_ja=(str(row["titleJa"])[:255] if row.get("titleJa") else None),
            title_ua=(str(row["titleUa"])[:255] if row.get("titleUa") else None),
            poster=row.get("poster"),
            banner=row.get("banner"),
            year=(int(row["year"]) if row.get("year") is not None else None),
            season=row.get("season"),
            media_type=row.get("mediaType"),
            status=row.get("status"),
            episodes=(int(row["episodes"]) if row.get("episodes") is not None else None),
            score=(float(row["score"]) if row.get("score") is not None else None),
            studio=(str(row["studio"])[:200] if row.get("studio") else None),
            genres_json=row.get("genresJson"),
            has_franchise=row.get("hasFranchise"),
        )
        session.add(new_a)
        animes_by_id[new_a.id] = new_a
        if new_a.mal_id is not None:
            animes_by_mal[int(new_a.mal_id)] = new_a
        if new_a.animethemes_id is not None:
            animes_by_at[int(new_a.animethemes_id)] = new_a
        if src_id:
            anime_id_map[src_id] = new_a.id
        pending_writes += 1
        await _flush_batch()

    await _flush_batch(force=True)

    # 2. Sync Artists
    for row in payload.get("artists") or []:
        if not isinstance(row, dict):
            continue
        src_id = str(row.get("id") or "").strip()
        raw_name = str(row.get("name") or "").strip()
        if not raw_name:
            continue
        norm_name = str(row.get("nameNormalized") or "").strip() or normalize_name(raw_name)

        existing_ar: Artist | None = artists_by_id.get(src_id) or artists_by_norm.get(norm_name)
        if existing_ar is not None:
            if src_id:
                artist_id_map[src_id] = existing_ar.id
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

        new_ar = Artist(
            id=src_id if src_id and src_id not in artists_by_id else new_uuid(),
            name=raw_name[:200],
            name_normalized=norm_name[:200],
            alias=(str(row["alias"])[:200] if row.get("alias") else None),
            photo=row.get("photo"),
            banner=row.get("banner"),
            bio=row.get("bio"),
            ytm_channel_id=(str(row["ytmChannelId"])[:64] if row.get("ytmChannelId") else None),
            subscribers=(str(row["subscribers"])[:40] if row.get("subscribers") else None),
            link_youtube_music=(str(row["linkYoutubeMusic"])[:500] if row.get("linkYoutubeMusic") else None),
            link_spotify=(str(row["linkSpotify"])[:500] if row.get("linkSpotify") else None),
        )
        session.add(new_ar)
        artists_by_id[new_ar.id] = new_ar
        artists_by_norm[new_ar.name_normalized] = new_ar
        if src_id:
            artist_id_map[src_id] = new_ar.id
        pending_writes += 1
        await _flush_batch()

    await _flush_batch(force=True)

    # 3. Sync Artist Releases (personal singles / EPs / albums)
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

        existing_rel: ArtistRelease | None = (
            releases_by_id.get(src_id)
            or (releases_by_browse.get((mapped_artist_id, browse_id)) if browse_id else None)
            or releases_by_title.get((mapped_artist_id, raw_title.lower(), rel_type))
        )
        if existing_rel is not None:
            if src_id:
                release_id_map[src_id] = existing_rel.id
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

        new_rel = ArtistRelease(
            id=src_id if src_id and src_id not in releases_by_id else new_uuid(),
            artist_id=mapped_artist_id,
            title=raw_title[:255],
            release_type=rel_type,
            year=(int(row["year"]) if row.get("year") is not None else None),
            cover=row.get("cover"),
            ytm_browse_id=(browse_id[:64] if browse_id else None),
        )
        session.add(new_rel)
        releases_by_id[new_rel.id] = new_rel
        if new_rel.ytm_browse_id:
            releases_by_browse[(new_rel.artist_id, new_rel.ytm_browse_id)] = new_rel
        releases_by_title[(new_rel.artist_id, new_rel.title.strip().lower(), rel_type)] = new_rel
        if src_id:
            release_id_map[src_id] = new_rel.id
        pending_writes += 1
        await _flush_batch()

    await _flush_batch(force=True)

    # 4. Sync Tracks (update existing + optionally create missing OST and personal artist tracks)
    for row in payload.get("tracks") or []:
        if not isinstance(row, dict):
            continue
        row_id = str(row.get("id") or "").strip()
        src_anime_id = str(row.get("animeId") or "").strip()
        src_release_id = str(row.get("releaseId") or "").strip()
        mapped_anime_id = anime_id_map.get(src_anime_id) or (
            src_anime_id if src_anime_id in animes_by_id else None
        )
        mapped_release_id = release_id_map.get(src_release_id) or (
            src_release_id if src_release_id in releases_by_id else None
        )

        target: Track | None = None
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

        if target is None:
            raw_title = str(row.get("title") or "").strip()
            if not create_missing or not raw_title or (not mapped_anime_id and not mapped_release_id):
                unmatched += 1
                continue

            tracks_created += 1
            raw_vid = row.get("ytmVideoId")
            new_vid = extract_video_id(str(raw_vid)) if raw_vid else None
            raw_clip = row.get("ytmClipVideoId")
            new_clip = extract_video_id(str(raw_clip)) if raw_clip else None
            new_status = str(row.get("ytmStatus") or "").strip()
            if new_status not in _VALID_YTM_STATUSES:
                new_status = "resolved" if new_vid else "unsearched"
            new_mood = normalize_mood(row.get("mood")) if (apply_mood and row.get("mood")) else None

            if len(changes_preview) < 50:
                kind_lbl = "особистий трек" if mapped_release_id else "OST-трек"
                changes_preview.append(
                    {
                        "title": raw_title,
                        "anime": str(row.get("animeTitle") or anime_title_by_src_id.get(src_anime_id) or kind_lbl),
                        "changes": [f"create: {kind_lbl}{f' ({new_vid})' if new_vid else ''}"],
                    }
                )
            if dry_run:
                if row_id:
                    local_id_to_target_id[row_id] = f"__new_track__:{row_id}"
                    resulting_vid_by_id[f"__new_track__:{row_id}"] = new_vid if apply_ytm else None
                continue

            raw_dur = row.get("duration")
            try:
                dur_val = float(raw_dur) if raw_dur is not None and float(raw_dur) > 0 else 180.0
            except (TypeError, ValueError):
                dur_val = 180.0

            new_tr = Track(
                id=row_id if row_id and row_id not in by_id else new_uuid(),
                anime_id=mapped_anime_id if (mapped_anime_id and not mapped_anime_id.startswith("__new_")) else None,
                release_id=mapped_release_id if (mapped_release_id and not mapped_release_id.startswith("__new_")) else None,
                track_number=(int(row["trackNumber"]) if row.get("trackNumber") is not None else None),
                title=raw_title[:255],
                type=(str(row["type"])[:10] if row.get("type") else None),
                type_number=(int(row["typeNumber"]) if row.get("typeNumber") is not None else None),
                episode=(int(row["episode"]) if row.get("episode") is not None else None),
                part=(int(row["part"]) if row.get("part") is not None else None),
                part_label=(str(row["partLabel"])[:200] if row.get("partLabel") else None),
                album=(str(row["album"])[:200] if row.get("album") else None),
                link_youtube_music=(ytm_watch_url(new_vid) if (apply_ytm and new_vid) else row.get("linkYoutubeMusic")),
                link_spotify=(str(row["linkSpotify"])[:500] if row.get("linkSpotify") else None),
                ytm_video_id=new_vid if apply_ytm else None,
                ytm_clip_video_id=new_clip if apply_ytm else None,
                ytm_status=new_status if apply_ytm else "unsearched",
                animethemes_slug=(str(row["animethemesSlug"])[:100] if row.get("animethemesSlug") else None),
                tv_video_hq=(str(row["tvVideoHq"])[:255] if row.get("tvVideoHq") else None),
                tv_video_mq=(str(row["tvVideoMq"])[:255] if row.get("tvVideoMq") else None),
                tv_audio=(str(row["tvAudio"])[:255] if row.get("tvAudio") else None),
                tv_video_duration=(float(row["tvVideoDuration"]) if row.get("tvVideoDuration") is not None else None),
                duration=dur_val,
                mood=new_mood,
                energy=(float(row["energy"]) if (new_mood and row.get("energy") is not None) else None),
                bpm=(float(row["bpm"]) if (new_mood and row.get("bpm") is not None) else None),
                mood_locked=bool(row.get("moodLocked", False)) if new_mood else False,
                is_banned=bool(row.get("isBanned", False)),
                ban_visible=bool(row.get("banVisible", False)),
                banned_reason=(str(row["bannedReason"])[:200] if row.get("bannedReason") else None),
            )
            session.add(new_tr)

            # Recreate ordered TrackArtist links
            seen_aids: set[str] = set()
            pos = 0
            for src_aid in row.get("artistIds") or []:
                aid_str = str(src_aid or "").strip()
                mapped_aid = artist_id_map.get(aid_str) or (aid_str if aid_str in artists_by_id else None)
                if not mapped_aid or mapped_aid.startswith("__new_") or mapped_aid in seen_aids:
                    continue
                seen_aids.add(mapped_aid)
                session.add(TrackArtist(track_id=new_tr.id, artist_id=mapped_aid, position=pos))
                pos += 1

            by_id[new_tr.id] = new_tr
            resulting_vid_by_id[new_tr.id] = new_tr.ytm_video_id
            if row_id:
                local_id_to_target_id[row_id] = new_tr.id
            pending_writes += 1
            await _flush_batch()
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
            # Never downgrade an existing resolved binding to not_found for the exact same videoId
            if new_vid == target.ytm_video_id and target.ytm_status == "resolved" and new_status == "not_found":
                new_status = "resolved"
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
        await _flush_batch(force=True)
        if session.new or session.dirty or session.deleted:
            await session.commit()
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
        "verifiedMerged": verified_merged,
        "preview": changes_preview,
    }
