"""Hikka user watchlist synchronization service for sakuradio. Favorites."""

from __future__ import annotations

import logging
from datetime import timedelta
from typing import Any

import httpx
from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.models import Anime, User, utcnow
from backend.services.catalog import load_track_with_relations, parse_genres_json
from backend.services.hikka import (
    HTTP_HEADERS,
    HikkaApiError,
    HikkaAuthError,
    VALID_HIKKA_WATCH_STATUSES,
    fetch_hikka_anime,
    fetch_hikka_anime_detail,
    fetch_hikka_token_info,
    fetch_hikka_user_watchlist,
    fetch_hikka_watch_entry,
    ping_hikka_token_keepalive,
    upsert_hikka_watch_entry,
)
from backend.services.users import (
    VALID_HIKKA_WATCHLIST_MODES,
    clear_hikka_watchlist_token,
    get_valid_hikka_watchlist_token,
    normalize_hikka_watchlist_mode,
    parse_hikka_scopes,
)

logger = logging.getLogger(__name__)

SKIP_WATCH_STATUSES = {"completed", "watching", "planned"}
RESUME_WATCH_STATUSES = {"on_hold", "dropped"}
ALLOWED_MUTATION_STATUSES = {"planned", "watching"}


def evaluate_watchlist_decision(mode: str, watch_status: str | None) -> str:
    """Decide how sakuradio. should react after favoriting a track given user mode and Hikka status.

    Returns one of:
      - 'skip': Do not prompt or modify Hikka (never mode, already completed/watching/planned, or always + paused/dropped)
      - 'auto_plan': Silently add title to Hikka 'planned' (always mode + title not yet in any list)
      - 'prompt_plan': Prompt user to add title to Hikka 'planned' (ask mode + title not yet in any list)
      - 'prompt_resume': Prompt user to resume watching -> 'watching' (ask mode + title in on_hold or dropped)
    """
    norm_mode = mode if mode in VALID_HIKKA_WATCHLIST_MODES else "ask"
    norm_status = str(watch_status or "").strip().lower() or None

    if norm_mode == "never":
        return "skip"
    if norm_status in SKIP_WATCH_STATUSES:
        return "skip"
    if norm_status in RESUME_WATCH_STATUSES:
        return "prompt_resume" if norm_mode == "ask" else "skip"
    # Not in any Hikka watchlist yet
    return "auto_plan" if norm_mode == "always" else "prompt_plan"


def build_anime_dialog_payload(
    anime: Anime,
    hikka_detail: dict[str, Any] | None,
    slug: str | None,
) -> dict[str, Any]:
    """Combine live Hikka anime metadata with local DB fallbacks for the watchlist dialog."""
    det = hikka_detail or {}
    resolved_slug = (det.get("hikkaSlug") or slug or anime.hikka_slug or "").strip() or None
    local_genres = parse_genres_json(anime.genres_json)
    genres = list(det.get("genres") or []) or local_genres

    title_ua = (det.get("titleUa") or anime.title_ua or "").strip() or None
    title_en = (det.get("titleEn") or anime.title or "").strip() or None
    title_ja = (det.get("titleJa") or anime.title_ja or "").strip() or None
    display_title = title_ua or title_en or title_ja or anime.title

    episodes_total = det.get("episodesTotal") or det.get("episodes") or anime.episodes
    episodes_released = det.get("episodesReleased")

    return {
        "animeId": anime.id,
        "malId": det.get("malId") or anime.mal_id,
        "hikkaSlug": resolved_slug,
        "hikkaUrl": det.get("hikkaUrl") or (f"https://hikka.io/anime/{resolved_slug}" if resolved_slug else None),
        "title": title_en or anime.title,
        "titleUa": title_ua,
        "titleJa": title_ja,
        "displayTitle": display_title,
        "poster": det.get("poster") or anime.poster,
        "score": det.get("score") if det.get("score") is not None else anime.score,
        "scoredBy": det.get("scoredBy"),
        "mediaType": det.get("mediaType") or anime.media_type,
        "status": det.get("status") or anime.status,
        "episodes": episodes_total,
        "episodesReleased": episodes_released,
        "year": det.get("year") if det.get("year") is not None else anime.year,
        "season": det.get("season") or anime.season,
        "studio": det.get("studio") or anime.studio,
        "genres": genres[:6],
        "rating": det.get("rating"),
        "synopsisUa": det.get("synopsisUa"),
        "synopsisEn": det.get("synopsisEn"),
    }


async def resolve_anime_hikka_slug(session: AsyncSession, anime: Anime) -> str | None:
    """Return an anime's Hikka slug, backfilling via MAL ID when missing."""
    existing = (anime.hikka_slug or "").strip()
    if existing:
        return existing
    if not anime.mal_id:
        return None
    basic = await fetch_hikka_anime(int(anime.mal_id))
    resolved = str((basic or {}).get("hikkaSlug") or "").strip()
    if resolved:
        anime.hikka_slug = resolved
        await session.flush()
        return resolved
    return None


async def _sync_token_expiry_if_stale(
    user: User,
    access_token: str,
    *,
    client: httpx.AsyncClient,
    threshold_seconds: int = 15 * 60,
) -> None:
    """Refresh cached `hikka_token_expires_at` from /auth/token/info after a live API call if nearing/past expiry."""
    exp = user.hikka_token_expires_at
    if exp is not None:
        exp_utc = exp if exp.tzinfo is not None else exp.replace(tzinfo=utcnow().tzinfo)
        if exp_utc.timestamp() > utcnow().timestamp() + threshold_seconds:
            return
    try:
        info = await fetch_hikka_token_info(access_token, client=client)
    except HikkaAuthError:
        return
    if not info:
        return
    if info.get("expiresAt") is not None:
        user.hikka_token_expires_at = info["expiresAt"]
    if info.get("scopes"):
        scopes = sorted(parse_hikka_scopes(info["scopes"]))
        if scopes:
            user.hikka_token_scopes = ",".join(scopes)[:255]


async def refresh_expiring_hikka_tokens(
    session: AsyncSession,
    *,
    lead_seconds: int = 15 * 60,
) -> dict[str, int]:
    """Keep active Hikka OAuth tokens alive before Hikka's sliding TTL expires by pinging /user/me."""
    cutoff = utcnow() + timedelta(seconds=max(60, int(lead_seconds)))
    stmt = select(User).where(
        User.hikka_reference.is_not(None),
        User.hikka_access_token_enc.is_not(None),
        or_(User.hikka_token_expires_at.is_(None), User.hikka_token_expires_at <= cutoff),
    )
    users = list((await session.execute(stmt)).scalars().all())
    stats = {"checked": len(users), "refreshed": 0, "revoked": 0, "errors": 0}
    if not users:
        return stats

    async with httpx.AsyncClient(timeout=12.0, headers=HTTP_HEADERS, follow_redirects=True) as client:
        for user in users:
            token = get_valid_hikka_watchlist_token(user)
            if not token:
                continue
            try:
                info = await ping_hikka_token_keepalive(token, client=client)
                if info.get("expiresAt") is not None:
                    user.hikka_token_expires_at = info["expiresAt"]
                if info.get("scopes"):
                    scopes = sorted(parse_hikka_scopes(info["scopes"]))
                    if scopes:
                        user.hikka_token_scopes = ",".join(scopes)[:255]
                stats["refreshed"] += 1
            except HikkaAuthError:
                clear_hikka_watchlist_token(user)
                stats["revoked"] += 1
                logger.info("Cleared expired/revoked Hikka token for user @%s during keepalive", user.hikka_username)
            except HikkaApiError as exc:
                stats["errors"] += 1
                logger.debug("Hikka keepalive skipped for @%s: %s", user.hikka_username, exc)

    if stats["refreshed"] or stats["revoked"]:
        await session.flush()
    return stats


async def handle_favorite_watchlist_check(
    session: AsyncSession,
    user: User,
    track_id: str,
) -> dict[str, Any]:
    """Inspect a favorited track's anime in the user's Hikka watchlist and auto-plan or return prompt metadata."""
    mode = user.hikka_watchlist_mode if user.hikka_watchlist_mode in VALID_HIKKA_WATCHLIST_MODES else "ask"
    if not user.hikka_reference:
        return {"action": "skip", "reason": "no_hikka", "mode": mode}
    if mode == "never":
        return {"action": "skip", "reason": "disabled", "mode": mode}

    track = await load_track_with_relations(session, track_id)
    if not track or track.is_banned or not track.anime:
        return {"action": "skip", "reason": "track_not_found", "mode": mode}

    anime = track.anime
    slug = await resolve_anime_hikka_slug(session, anime)
    if not slug:
        return {"action": "skip", "reason": "no_hikka_slug", "mode": mode}

    token = get_valid_hikka_watchlist_token(user)
    if not token:
        return {
            "action": "reauth",
            "needsReauth": True,
            "mode": mode,
            "hikkaUsername": user.hikka_username,
            "anime": build_anime_dialog_payload(anime, None, slug),
        }

    try:
        async with httpx.AsyncClient(timeout=12.0, headers=HTTP_HEADERS, follow_redirects=True) as client:
            watch_entry = await fetch_hikka_watch_entry(slug, token, client=client)
            await _sync_token_expiry_if_stale(user, token, client=client)
            watch_status = (watch_entry or {}).get("status")
            decision = evaluate_watchlist_decision(mode, watch_status)
            if decision == "skip":
                return {
                    "action": "skip",
                    "reason": watch_status or "skipped",
                    "watchStatus": watch_status,
                    "mode": mode,
                }

            if decision == "auto_plan":
                updated = await upsert_hikka_watch_entry(slug, token, status="planned", client=client)
                return {
                    "action": "auto_added",
                    "targetStatus": "planned",
                    "watchStatus": updated.get("status") or "planned",
                    "watchEntry": updated,
                    "anime": build_anime_dialog_payload(anime, None, slug),
                    "mode": mode,
                    "hikkaUsername": user.hikka_username,
                }

            hikka_detail = await fetch_hikka_anime_detail(slug, client=client)
    except HikkaAuthError:
        clear_hikka_watchlist_token(user)
        await session.flush()
        return {
            "action": "reauth",
            "needsReauth": True,
            "mode": mode,
            "hikkaUsername": user.hikka_username,
            "anime": build_anime_dialog_payload(anime, None, slug),
        }
    except HikkaApiError as exc:
        logger.warning("Hikka watchlist check failed for user=%s slug=%s: %s", user.id, slug, exc)
        return {"action": "skip", "reason": "hikka_unavailable", "mode": mode}

    anime_payload = build_anime_dialog_payload(anime, hikka_detail, slug)

    if decision == "prompt_resume":
        return {
            "action": "prompt_resume",
            "targetStatus": "watching",
            "watchStatus": watch_status,
            "watchEntry": watch_entry,
            "anime": anime_payload,
            "mode": mode,
            "hikkaUsername": user.hikka_username,
        }

    return {
        "action": "prompt_plan",
        "targetStatus": "planned",
        "watchStatus": None,
        "watchEntry": None,
        "anime": anime_payload,
        "mode": mode,
        "hikkaUsername": user.hikka_username,
    }


async def apply_hikka_watchlist_status(
    session: AsyncSession,
    user: User,
    slug: str,
    *,
    target_status: str,
    watchlist_mode: str | None = None,
) -> dict[str, Any]:
    """Add or resume an anime in the user's Hikka watchlist, optionally updating their sakuradio. prompt mode."""
    cleaned_slug = (slug or "").strip()
    if not cleaned_slug:
        raise HTTPException(status_code=400, detail="Не вказано Hikka slug аніме")
    norm_status = str(target_status or "").strip().lower()
    if norm_status not in ALLOWED_MUTATION_STATUSES:
        raise HTTPException(status_code=400, detail="Підтримуються лише статуси planned або watching")

    norm_watchlist_mode = (
        normalize_hikka_watchlist_mode(watchlist_mode) if watchlist_mode is not None else None
    )

    if not user.hikka_reference:
        raise HTTPException(status_code=400, detail="Спочатку прив'яжіть акаунт Hikka")

    token = get_valid_hikka_watchlist_token(user)
    if not token:
        raise HTTPException(
            status_code=401,
            detail="Потрібно оновити дозвіл Hikka для керування списками перегляду",
        )

    try:
        async with httpx.AsyncClient(timeout=12.0, headers=HTTP_HEADERS, follow_redirects=True) as client:
            existing_entry: dict[str, Any] | None = None
            if norm_status == "watching":
                existing_entry = await fetch_hikka_watch_entry(cleaned_slug, token, client=client)
            updated = await upsert_hikka_watch_entry(
                cleaned_slug,
                token,
                status=norm_status,
                existing_entry=existing_entry,
                client=client,
            )
            await _sync_token_expiry_if_stale(user, token, client=client)
    except HikkaAuthError as exc:
        clear_hikka_watchlist_token(user)
        await session.commit()
        raise HTTPException(
            status_code=401,
            detail="Дозвіл Hikka застарів або відкликано. Підтвердіть доступ ще раз у Налаштуваннях.",
        ) from exc
    except HikkaApiError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    if norm_watchlist_mode is not None:
        user.hikka_watchlist_mode = norm_watchlist_mode
    await session.flush()
    return {
        "ok": True,
        "slug": cleaned_slug,
        "status": updated.get("status") or norm_status,
        "entry": updated,
        "watchlistMode": user.hikka_watchlist_mode,
    }


async def load_my_hikka_watchlist(
    session: AsyncSession,
    user: User,
    *,
    watch_status: str | None = None,
    page: int = 1,
    size: int = 50,
) -> dict[str, Any]:
    """Return paginated entries from the authenticated user's Hikka watchlist."""
    if not user.hikka_reference or not user.hikka_username:
        raise HTTPException(status_code=400, detail="Акаунт Hikka не прив'язаний")
    if watch_status is not None and watch_status.strip().lower() not in VALID_HIKKA_WATCH_STATUSES:
        raise HTTPException(status_code=400, detail="Некоректний статус фільтра списку Hikka")

    token = get_valid_hikka_watchlist_token(user)
    try:
        data = await fetch_hikka_user_watchlist(
            user.hikka_username,
            access_token=token,
            watch_status=watch_status.strip().lower() if watch_status else None,
            page=page,
            size=size,
        )
    except HikkaAuthError as exc:
        clear_hikka_watchlist_token(user)
        await session.commit()
        raise HTTPException(
            status_code=401,
            detail="Дозвіл Hikka застарів. Оновіть доступ до списків у Налаштуваннях.",
        ) from exc
    except HikkaApiError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return {
        **data,
        "hikkaUsername": user.hikka_username,
        "watchlistReady": token is not None,
    }
