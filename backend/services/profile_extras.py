"""Extended Participant Profile services: customization validation, Blossom tier gating,
follows, wall & dedications feed, daily order streak, annual activity heatmap,
favorite anime showcase, full history, and hovercard payload."""

from __future__ import annotations

import json
import re
from collections import defaultdict
from collections.abc import Callable
from datetime import date, datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import and_, case, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from backend.db.models import (
    Anime,
    ListenLog,
    ProfileWallPost,
    RequestLog,
    Track,
    TrackArtist,
    User,
    UserFavorite,
    UserFollow,
    utcnow,
)
from backend.services.catalog import load_track_with_relations, serialize_track
from backend.services.levels import compute_user_level_info
from backend.services.rewards import active_premium_tier
from backend.services.stats import QUEUE_ACTION_EVENTS

TIER_RANK: dict[str, int] = {"sakura": 1, "peony": 2, "lotus": 3}
TIER_LABEL_BY_RANK: dict[int, str] = {1: "Sakura", 2: "Peony", 3: "Lotus"}

COVER_PRESET_MIN_TIER: dict[str, int] = {
    "sakura-tree": 1,
    "sumie-ink": 1,
    "sakura-detailed": 2,
    "christmas-cozy": 2,
    "tokyo-lofi": 2,
    "fresco-frieren": 3,
    "stained-glass-frieren": 3,
    "araki-frieren": 3,
    "araki-naruto": 3,
    "araki-luffy": 3,
    "araki-ichigo": 3,
    "araki-levi": 3,
    "araki-gojo": 3,
    "araki-tanjiro": 3,
    "araki-asuka": 3,
    "araki-lucy": 3,
    "araki-morioh": 3,
    "araki-venice": 3,
}
VALID_COVER_LAYOUTS = {"classic", "tall", "full"}
VALID_GENDERS = {"male", "female"}
VALID_SOCIAL_KEYS = ("telegram", "discord", "anilist", "mal")
MAX_BIO_LEN = 160
MAX_WALL_TEXT_LEN = 300
MAX_SHOWCASE_ANIMES = 3

COVER_POSITION_RE = re.compile(r"^\s*(\d{1,3}(?:\.\d+)?)\s*%?\s+(\d{1,3}(?:\.\d+)?)\s*%?\s*$")
CONTROL_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
HANDLE_RE = re.compile(r"^[A-Za-z0-9_.-]{2,64}$")


def _kyiv_tz():
    try:
        return ZoneInfo("Europe/Kyiv")
    except Exception:
        return timezone.utc


def _dt_to_ms(dt: datetime | None) -> int | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


def _to_local_date(dt: datetime, tz) -> date:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(tz).date()


def user_blossom_rank(user: User) -> int:
    if user.role == "admin":
        return 3
    tier = active_premium_tier(user)
    return TIER_RANK.get(tier or "", 0)


def validate_bio(raw: str | None) -> str | None:
    if raw is None:
        return None
    cleaned = CONTROL_CHARS_RE.sub("", str(raw)).replace("\r\n", "\n").replace("\r", "\n")
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    if not cleaned:
        return None
    if len(cleaned) > MAX_BIO_LEN:
        raise HTTPException(status_code=400, detail=f"Опис профілю не може перевищувати {MAX_BIO_LEN} символів")
    return cleaned


def validate_gender(raw: str | None) -> str | None:
    if raw is None:
        return None
    cleaned = str(raw).strip().lower()
    if not cleaned or cleaned in {"none", "unspecified"}:
        return None
    if cleaned not in VALID_GENDERS:
        raise HTTPException(status_code=400, detail="Стать має бути: male, female або не вказано")
    return cleaned


def validate_cover_layout(raw: str | None) -> str:
    cleaned = str(raw or "").strip().lower()
    if cleaned not in VALID_COVER_LAYOUTS:
        raise HTTPException(status_code=400, detail="Висота банера має бути: classic, tall або full")
    return cleaned


def validate_cover_position(raw: str | None) -> str | None:
    if raw is None:
        return None
    cleaned = str(raw).strip().lower()
    if not cleaned or cleaned in {"auto", "default"}:
        return None
    m = COVER_POSITION_RE.match(cleaned)
    if not m:
        raise HTTPException(status_code=400, detail="Некоректна позиція банера (очікується 'X% Y%')")
    x = float(m.group(1))
    y = float(m.group(2))
    if not (0.0 <= x <= 100.0 and 0.0 <= y <= 100.0):
        raise HTTPException(status_code=400, detail="Позиція банера має бути в межах 0–100%")
    return f"{round(x)}% {round(y)}%"


def validate_cover_preset(raw: str | None, *, user: User) -> str | None:
    if raw is None:
        return None
    cleaned = str(raw).strip().lower()
    if not cleaned or cleaned == "default":
        return None
    if cleaned not in COVER_PRESET_MIN_TIER:
        raise HTTPException(status_code=400, detail="Невідомий пресет банера")
    required = COVER_PRESET_MIN_TIER[cleaned]
    if user_blossom_rank(user) < required:
        tier_name = TIER_LABEL_BY_RANK.get(required, "Blossom")
        raise HTTPException(
            status_code=403,
            detail=f"Цей художній банер доступний із рівня Blossom {tier_name}",
        )
    return cleaned


def effective_cover_preset(user: User) -> str | None:
    preset = (user.cover_preset or "").strip().lower()
    if not preset or preset not in COVER_PRESET_MIN_TIER:
        return None
    if user_blossom_rank(user) < COVER_PRESET_MIN_TIER[preset]:
        return None
    return preset


def _clean_social_value(key: str, raw_val: Any) -> str | None:
    s = CONTROL_CHARS_RE.sub("", str(raw_val or "")).strip()
    if not s:
        return None
    if len(s) > 160:
        raise HTTPException(status_code=400, detail=f"Занадто довге значення для {key}")
    low = s.lower()
    if low.startswith(("javascript:", "data:", "vbscript:")):
        raise HTTPException(status_code=400, detail=f"Неприпустиме посилання для {key}")

    if key == "telegram":
        if low.startswith(("https://t.me/", "http://t.me/", "https://telegram.me/")):
            return s.replace("http://", "https://", 1)
        handle = s.lstrip("@")
        if not re.match(r"^[A-Za-z0-9_]{3,64}$", handle):
            raise HTTPException(status_code=400, detail="Некоректний Telegram нікнейм або посилання")
        return f"@{handle}"

    if key == "discord":
        if low.startswith(("https://discord.gg/", "https://discord.com/users/")):
            return s
        if len(s) < 2 or len(s) > 64 or any(ch in s for ch in "<>\"'"):
            raise HTTPException(status_code=400, detail="Некоректний Discord нікнейм")
        return s

    if key == "anilist":
        if low.startswith(("https://anilist.co/user/", "http://anilist.co/user/")):
            return s.replace("http://", "https://", 1)
        handle = s.lstrip("@")
        if not HANDLE_RE.match(handle):
            raise HTTPException(status_code=400, detail="Некоректний AniList нікнейм або посилання")
        return handle

    if key == "mal":
        if low.startswith(("https://myanimelist.net/profile/", "http://myanimelist.net/profile/")):
            return s.replace("http://", "https://", 1)
        handle = s.lstrip("@")
        if not HANDLE_RE.match(handle):
            raise HTTPException(status_code=400, detail="Некоректний MyAnimeList нікнейм або посилання")
        return handle

    return None


def validate_social_links(raw: Any) -> dict[str, str]:
    if raw is None or raw == "":
        return {}
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Некоректний формат соцпосилань") from exc
    if not isinstance(raw, dict):
        raise HTTPException(status_code=400, detail="Некоректний формат соцпосилань")
    out: dict[str, str] = {}
    for k in VALID_SOCIAL_KEYS:
        if k in raw:
            val = _clean_social_value(k, raw.get(k))
            if val:
                out[k] = val
    return out


def parse_social_links(raw_json: str | None) -> dict[str, str]:
    if not raw_json:
        return {}
    try:
        data = json.loads(raw_json)
        if not isinstance(data, dict):
            return {}
        return {k: str(v) for k, v in data.items() if k in VALID_SOCIAL_KEYS and isinstance(v, str) and v.strip()}
    except Exception:
        return {}


def parse_privacy(raw_json: str | None) -> dict[str, bool]:
    defaults = {
        "hidePresence": False,
        "hideHistory": False,
        "hideFavorites": False,
        "smartMixOptOut": False,
    }
    if not raw_json:
        return defaults
    try:
        data = json.loads(raw_json)
        if not isinstance(data, dict):
            return defaults
        return {
            "hidePresence": bool(data.get("hidePresence")),
            "hideHistory": bool(data.get("hideHistory")),
            "hideFavorites": bool(data.get("hideFavorites")),
            "smartMixOptOut": bool(data.get("smartMixOptOut")),
        }
    except Exception:
        return defaults


def effective_privacy(user: User) -> dict[str, bool]:
    parsed = parse_privacy(user.privacy_json)
    if user_blossom_rank(user) < 1:
        return {
            "hidePresence": False,
            "hideHistory": False,
            "hideFavorites": False,
            "smartMixOptOut": bool(parsed.get("smartMixOptOut")),
        }
    return parsed


def validate_privacy(raw: Any, *, user: User) -> dict[str, bool]:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Некоректний формат налаштувань приватності") from exc
    if not isinstance(raw, dict):
        raise HTTPException(status_code=400, detail="Некоректний формат налаштувань приватності")
    existing = parse_privacy(user.privacy_json)
    smart_mix_opt_out = (
        bool(raw.get("smartMixOptOut"))
        if "smartMixOptOut" in raw
        else bool(existing.get("smartMixOptOut"))
    )
    blossom_flags = {
        "hidePresence": bool(raw.get("hidePresence")),
        "hideHistory": bool(raw.get("hideHistory")),
        "hideFavorites": bool(raw.get("hideFavorites")),
    }
    if any(blossom_flags.values()) and user_blossom_rank(user) < 1:
        raise HTTPException(
            status_code=403,
            detail="Налаштування приватності профілю доступні з рівня Blossom Sakura",
        )
    return {
        **blossom_flags,
        "smartMixOptOut": smart_mix_opt_out,
    }


def parse_showcase_anime_ids(raw_json: str | None) -> list[str]:
    if not raw_json:
        return []
    try:
        data = json.loads(raw_json)
        if not isinstance(data, list):
            return []
        seen: set[str] = set()
        out: list[str] = []
        for item in data:
            s = str(item or "").strip()
            if s and s not in seen:
                seen.add(s)
                out.append(s)
            if len(out) >= MAX_SHOWCASE_ANIMES:
                break
        return out
    except Exception:
        return []


async def validate_showcase_anime_ids(session: AsyncSession, user_id: str, raw: Any) -> list[str]:
    if raw is None or raw == "":
        return []
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Некоректний список вітрини тайтлів") from exc
    if not isinstance(raw, list):
        raise HTTPException(status_code=400, detail="Некоректний список вітрини тайтлів")

    deduped: list[str] = []
    seen: set[str] = set()
    for item in raw:
        aid = str(item or "").strip()
        if aid and aid not in seen:
            seen.add(aid)
            deduped.append(aid)
    if len(deduped) > MAX_SHOWCASE_ANIMES:
        raise HTTPException(status_code=400, detail=f"На вітрину можна додати щонайбільше {MAX_SHOWCASE_ANIMES} тайтли")
    if not deduped:
        return []

    liked_animes = set(
        (
            await session.execute(
                select(func.distinct(Track.anime_id))
                .join(UserFavorite, UserFavorite.track_id == Track.id)
                .where(
                    UserFavorite.user_id == user_id,
                    Track.is_banned.is_(False),
                    Track.anime_id.in_(deduped),
                )
            )
        ).scalars().all()
    )
    missing = [aid for aid in deduped if aid not in liked_animes]
    if missing:
        raise HTTPException(
            status_code=400,
            detail="На вітрину можна обрати лише ті аніме, треки яких є у вашому «Обраному»",
        )
    return deduped


async def load_showcase_animes(
    session: AsyncSession,
    user_id: str,
    anime_ids: list[str],
) -> list[dict[str, Any]]:
    if not anime_ids:
        return []

    animes = (
        await session.execute(select(Anime).where(Anime.id.in_(anime_ids)))
    ).scalars().all()
    animes_by_id = {a.id: a for a in animes}

    fav_rows = (
        await session.execute(
            select(UserFavorite)
            .join(Track, Track.id == UserFavorite.track_id)
            .where(
                UserFavorite.user_id == user_id,
                Track.is_banned.is_(False),
                Track.anime_id.in_(anime_ids),
            )
            .options(
                selectinload(UserFavorite.track).selectinload(Track.anime),
                selectinload(UserFavorite.track).selectinload(Track.release),
                selectinload(UserFavorite.track).selectinload(Track.audio_file),
                selectinload(UserFavorite.track).selectinload(Track.artist_links).selectinload(TrackArtist.artist),
            )
            .order_by(desc(UserFavorite.created_at))
        )
    ).scalars().all()

    tracks_by_anime: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for fav in fav_rows:
        if fav.track is None or fav.track.is_banned:
            continue
        tracks_by_anime[fav.track.anime_id].append(serialize_track(fav.track))

    result: list[dict[str, Any]] = []
    for aid in anime_ids:
        an = animes_by_id.get(aid)
        liked_tracks = tracks_by_anime.get(aid) or []
        if not an or not liked_tracks:
            continue
        result.append(
            {
                "animeId": an.id,
                "animeTitle": an.title_ua or an.title,
                "animeOriginalTitle": an.title,
                "animeTitleJa": an.title_ja,
                "animePoster": an.poster,
                "likedTracks": liked_tracks[:5],
                "likedTracksCount": len(liked_tracks),
            }
        )
    return result


async def compute_order_streak_and_heatmap(
    session: AsyncSession,
    user_id: str,
    *,
    include_heatmap: bool = True,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Compute daily order streak (Europe/Kyiv) and optionally 365-day annual activity heatmap."""
    tz = _kyiv_tz()
    today = datetime.now(tz).date()
    start_day = today - timedelta(days=364)
    cutoff_utc = datetime.now(timezone.utc) - timedelta(days=370)

    order_dts = (
        await session.execute(
            select(RequestLog.requested_at)
            .where(
                RequestLog.user_id == user_id,
                RequestLog.event_type.in_(QUEUE_ACTION_EVENTS),
            )
            .order_by(RequestLog.requested_at.asc())
        )
    ).scalars().all()

    orders_by_day: dict[date, int] = defaultdict(int)
    for dt in order_dts:
        if dt is not None:
            orders_by_day[_to_local_date(dt, tz)] += 1

    sorted_days = sorted(orders_by_day.keys())
    total_active_days = len(sorted_days)
    active_today = today in orders_by_day

    best_streak = 0
    run = 0
    prev_day: date | None = None
    for d in sorted_days:
        if prev_day is not None and (d - prev_day).days == 1:
            run += 1
        else:
            run = 1
        if run > best_streak:
            best_streak = run
        prev_day = d

    current_streak = 0
    cursor = today if active_today else (today - timedelta(days=1))
    while cursor in orders_by_day:
        current_streak += 1
        cursor -= timedelta(days=1)

    order_streak = {
        "current": current_streak,
        "best": best_streak,
        "activeToday": active_today,
        "totalActiveDays": total_active_days,
    }
    if not include_heatmap:
        return order_streak, {"totalEvents": 0, "days": []}

    listen_dts = (
        await session.execute(
            select(ListenLog.listened_at).where(
                ListenLog.user_id == user_id,
                ListenLog.listened_at >= cutoff_utc,
            )
        )
    ).scalars().all()

    listens_by_day: dict[date, int] = defaultdict(int)
    for dt in listen_dts:
        if dt is not None:
            d = _to_local_date(dt, tz)
            if d >= start_day:
                listens_by_day[d] += 1

    days_list: list[dict[str, Any]] = []
    total_events = 0
    max_total = 0
    for offset in range(365):
        d = start_day + timedelta(days=offset)
        o_cnt = orders_by_day.get(d, 0)
        l_cnt = listens_by_day.get(d, 0)
        tot = o_cnt + l_cnt
        total_events += tot
        if tot > max_total:
            max_total = tot
        days_list.append(
            {
                "date": d.isoformat(),
                "orders": o_cnt,
                "listens": l_cnt,
                "total": tot,
            }
        )

    for item in days_list:
        tot = item["total"]
        if tot <= 0:
            lvl = 0
        elif max_total <= 4:
            lvl = min(4, tot)
        else:
            ratio = tot / max_total
            if ratio <= 0.25:
                lvl = 1
            elif ratio <= 0.50:
                lvl = 2
            elif ratio <= 0.75:
                lvl = 3
            else:
                lvl = 4
        item["level"] = lvl

    heatmap = {
        "totalEvents": total_events,
        "days": days_list,
    }
    return order_streak, heatmap


async def get_follow_state(
    session: AsyncSession,
    target_user_id: str,
    viewer_user_id: str | None = None,
) -> dict[str, Any]:
    followers_count = int(
        (
            await session.execute(
                select(func.count()).select_from(UserFollow).where(UserFollow.following_id == target_user_id)
            )
        ).scalar_one()
        or 0
    )
    following_count = int(
        (
            await session.execute(
                select(func.count()).select_from(UserFollow).where(UserFollow.follower_id == target_user_id)
            )
        ).scalar_one()
        or 0
    )
    is_following = False
    is_followed_by = False
    if viewer_user_id and viewer_user_id != target_user_id:
        is_following = (
            await session.get(UserFollow, {"follower_id": viewer_user_id, "following_id": target_user_id})
        ) is not None
        is_followed_by = (
            await session.get(UserFollow, {"follower_id": target_user_id, "following_id": viewer_user_id})
        ) is not None

    return {
        "followersCount": followers_count,
        "followingCount": following_count,
        "isFollowing": is_following,
        "isFollowedBy": is_followed_by,
        "isMutual": is_following and is_followed_by,
    }


async def follow_user(session: AsyncSession, follower_id: str, target_user: User) -> dict[str, Any]:
    if follower_id == target_user.id:
        raise HTTPException(status_code=400, detail="Не можна підписатися на власний профіль")
    existing = await session.get(UserFollow, {"follower_id": follower_id, "following_id": target_user.id})
    if existing is None:
        session.add(UserFollow(follower_id=follower_id, following_id=target_user.id))
        await session.flush()
    return await get_follow_state(session, target_user.id, follower_id)


async def unfollow_user(session: AsyncSession, follower_id: str, target_user: User) -> dict[str, Any]:
    existing = await session.get(UserFollow, {"follower_id": follower_id, "following_id": target_user.id})
    if existing is not None:
        await session.delete(existing)
        await session.flush()
    return await get_follow_state(session, target_user.id, follower_id)


async def list_user_follows(
    session: AsyncSession,
    target_user_id: str,
    *,
    tab: str,
    viewer_user_id: str | None,
    viewer_is_admin: bool,
    presence_lookup: Callable[[str], str],
) -> dict[str, Any]:
    from backend.services.users import serialize_user_brief

    if tab == "following":
        stmt = (
            select(User)
            .join(UserFollow, UserFollow.following_id == User.id)
            .where(UserFollow.follower_id == target_user_id)
            .order_by(desc(UserFollow.created_at))
        )
    else:
        stmt = (
            select(User)
            .join(UserFollow, UserFollow.follower_id == User.id)
            .where(UserFollow.following_id == target_user_id)
            .order_by(desc(UserFollow.created_at))
        )

    users = (await session.execute(stmt)).scalars().all()
    viewer_following: set[str] = set()
    viewer_followers: set[str] = set()
    if viewer_user_id:
        viewer_following = set(
            (
                await session.execute(
                    select(UserFollow.following_id).where(UserFollow.follower_id == viewer_user_id)
                )
            ).scalars().all()
        )
        viewer_followers = set(
            (
                await session.execute(
                    select(UserFollow.follower_id).where(UserFollow.following_id == viewer_user_id)
                )
            ).scalars().all()
        )

    items: list[dict[str, Any]] = []
    for u in users:
        raw_pres = presence_lookup(u.id)
        brief = serialize_user_brief(
            u,
            presence=raw_pres,
            viewer_user_id=viewer_user_id,
            viewer_is_admin=viewer_is_admin,
        )
        is_f = bool(viewer_user_id and u.id in viewer_following)
        is_fb = bool(viewer_user_id and u.id in viewer_followers)
        items.append(
            {
                **brief,
                "isFollowing": is_f,
                "isFollowedBy": is_fb,
                "isMutual": is_f and is_fb,
            }
        )
    return {"tab": tab, "total": len(items), "items": items}


def validate_wall_post_text(raw: str | None) -> str:
    cleaned = CONTROL_CHARS_RE.sub("", str(raw or "")).replace("\r\n", "\n").replace("\r", "\n")
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="Текст допису не може бути порожнім")
    if len(cleaned) > MAX_WALL_TEXT_LEN:
        raise HTTPException(
            status_code=400,
            detail=f"Допис не може перевищувати {MAX_WALL_TEXT_LEN} символів",
        )
    return cleaned


async def list_wall_feed(
    session: AsyncSession,
    profile_user: User,
    *,
    kind: str = "all",
    offset: int = 0,
    limit: int = 20,
    viewer_user_id: str | None = None,
    viewer_is_admin: bool = False,
) -> dict[str, Any]:
    """Return merged chronological feed of wall posts + received track dedications."""
    posts = (
        await session.execute(
            select(ProfileWallPost)
            .where(ProfileWallPost.profile_user_id == profile_user.id)
            .options(selectinload(ProfileWallPost.author))
            .order_by(desc(ProfileWallPost.created_at))
        )
    ).scalars().all()

    ded_rows = (
        await session.execute(
            select(RequestLog)
            .where(
                RequestLog.event_type == "order",
                RequestLog.target.is_not(None),
                func.lower(func.trim(RequestLog.target)) == profile_user.username_normalized,
            )
            .order_by(desc(RequestLog.requested_at), desc(RequestLog.id))
            .limit(200)
        )
    ).scalars().all()

    ded_track_ids = list({str(r.track_id) for r in ded_rows if r.track_id})
    ded_author_ids = list({str(r.user_id) for r in ded_rows if r.user_id})

    tracks_by_id: dict[str, dict[str, Any]] = {}
    if ded_track_ids:
        t_rows = (
            await session.execute(
                select(Track)
                .where(Track.id.in_(ded_track_ids))
                .options(
                    selectinload(Track.anime),
                    selectinload(Track.audio_file),
                    selectinload(Track.artist_links).selectinload(TrackArtist.artist),
                )
            )
        ).scalars().all()
        for tr in t_rows:
            if not tr.is_banned:
                tracks_by_id[tr.id] = serialize_track(tr)

    authors_by_id: dict[str, User] = {}
    if ded_author_ids:
        u_rows = (await session.execute(select(User).where(User.id.in_(ded_author_ids)))).scalars().all()
        for u in u_rows:
            authors_by_id[u.id] = u

    merged: list[dict[str, Any]] = []
    for p in posts:
        can_del = bool(
            viewer_is_admin
            or (viewer_user_id and (viewer_user_id == p.author_user_id or viewer_user_id == profile_user.id))
        )
        merged.append(
            {
                "id": p.id,
                "kind": "post",
                "text": p.text,
                "createdAt": _dt_to_ms(p.created_at) or 0,
                "canDelete": can_del,
                "author": {
                    "id": p.author.id if p.author else p.author_user_id,
                    "username": p.author.username if p.author else "Учасник",
                    "avatar": p.author.avatar if p.author else None,
                    "isAdmin": bool(p.author and p.author.role == "admin"),
                    "premiumTier": active_premium_tier(p.author) if p.author else None,
                },
            }
        )

    for r in ded_rows:
        au = authors_by_id.get(str(r.user_id)) if r.user_id else None
        tr_ser = tracks_by_id.get(str(r.track_id)) if r.track_id else None
        merged.append(
            {
                "id": f"ded-{r.id}",
                "kind": "dedication",
                "text": r.message or "",
                "target": r.target,
                "createdAt": _dt_to_ms(r.requested_at) or 0,
                "canDelete": False,
                "author": {
                    "id": au.id if au else None,
                    "username": au.username if au else r.nick,
                    "avatar": au.avatar if au else None,
                    "isAdmin": bool(au and au.role == "admin"),
                    "premiumTier": active_premium_tier(au) if au else None,
                },
                "track": tr_ser
                or {
                    "id": r.track_id,
                    "title": r.track_title,
                    "artistDisplay": r.artist_display,
                    "animeTitle": r.anime_title,
                    "animePoster": None,
                    "type": None,
                },
            }
        )

    merged.sort(key=lambda x: x["createdAt"], reverse=True)
    counts = {
        "all": len(merged),
        "post": len(posts),
        "dedication": len(ded_rows),
    }

    if kind in {"post", "dedication"}:
        filtered = [it for it in merged if it["kind"] == kind]
    else:
        filtered = merged

    sliced = filtered[offset : offset + limit]
    return {
        "items": sliced,
        "counts": counts,
        "total": len(filtered),
        "hasMore": offset + len(sliced) < len(filtered),
        "wallEnabled": bool(profile_user.wall_enabled),
    }


async def create_wall_post(
    session: AsyncSession,
    profile_user: User,
    author_user: User,
    text: str,
) -> dict[str, Any]:
    if not profile_user.wall_enabled and profile_user.id != author_user.id and author_user.role != "admin":
        raise HTTPException(status_code=403, detail="Власник профілю закрив стіну для нових дописів")
    cleaned = validate_wall_post_text(text)
    post = ProfileWallPost(
        profile_user_id=profile_user.id,
        author_user_id=author_user.id,
        text=cleaned,
    )
    session.add(post)
    await session.flush()
    return {
        "id": post.id,
        "kind": "post",
        "text": post.text,
        "createdAt": _dt_to_ms(post.created_at) or 0,
        "canDelete": True,
        "author": {
            "id": author_user.id,
            "username": author_user.username,
            "avatar": author_user.avatar,
            "isAdmin": author_user.role == "admin",
            "premiumTier": active_premium_tier(author_user),
        },
    }


async def delete_wall_post(
    session: AsyncSession,
    profile_user_id: str,
    post_id: str,
    *,
    actor_user_id: str,
    actor_is_admin: bool,
) -> bool:
    post = await session.get(ProfileWallPost, post_id)
    if not post or post.profile_user_id != profile_user_id:
        raise HTTPException(status_code=404, detail="Допис не знайдено")
    if not (actor_is_admin or actor_user_id == post.author_user_id or actor_user_id == profile_user_id):
        raise HTTPException(status_code=403, detail="Недостатньо прав для видалення цього допису")
    await session.delete(post)
    await session.flush()
    return True


async def list_user_history(
    session: AsyncSession,
    user: User,
    *,
    event_type: str = "all",
    query: str = "",
    offset: int = 0,
    limit: int = 30,
    viewer_user_id: str | None = None,
    viewer_is_admin: bool = False,
    presence: str = "offline",
) -> dict[str, Any]:
    from backend.services.users import serialize_user_brief

    is_self = bool(viewer_user_id and viewer_user_id == user.id)
    priv = effective_privacy(user)
    if priv["hideHistory"] and not is_self and not viewer_is_admin:
        raise HTTPException(status_code=403, detail="Учасник приховав історію замовлень")

    has_ded_expr = or_(
        and_(RequestLog.target.is_not(None), func.length(func.trim(RequestLog.target)) > 0),
        and_(RequestLog.message.is_not(None), func.length(func.trim(RequestLog.message)) > 0),
    )

    counts_row = (
        await session.execute(
            select(
                func.count(RequestLog.id),
                func.sum(case((RequestLog.event_type == "order", 1), else_=0)),
                func.sum(case((RequestLog.event_type == "vote", 1), else_=0)),
                func.sum(case((RequestLog.event_type == "played", 1), else_=0)),
                func.sum(case((has_ded_expr, 1), else_=0)),
            ).where(RequestLog.user_id == user.id)
        )
    ).one()

    counts = {
        "all": int(counts_row[0] or 0),
        "order": int(counts_row[1] or 0),
        "vote": int(counts_row[2] or 0),
        "played": int(counts_row[3] or 0),
        "dedication": int(counts_row[4] or 0),
    }

    conditions = [RequestLog.user_id == user.id]
    ev = (event_type or "all").strip().lower()
    if ev in {"order", "vote", "played"}:
        conditions.append(RequestLog.event_type == ev)
    elif ev == "dedication":
        conditions.append(has_ded_expr)

    q_clean = (query or "").strip()
    if q_clean:
        like_pat = f"%{q_clean}%"
        conditions.append(
            or_(
                RequestLog.track_title.ilike(like_pat),
                RequestLog.artist_display.ilike(like_pat),
                RequestLog.anime_title.ilike(like_pat),
                RequestLog.target.ilike(like_pat),
                RequestLog.message.ilike(like_pat),
            )
        )

    total = int(
        (await session.execute(select(func.count(RequestLog.id)).where(*conditions))).scalar_one() or 0
    )
    rows = (
        await session.execute(
            select(RequestLog)
            .where(*conditions)
            .order_by(desc(RequestLog.requested_at), desc(RequestLog.id))
            .offset(offset)
            .limit(limit)
        )
    ).scalars().all()

    track_ids = list({str(r.track_id) for r in rows if r.track_id})
    posters_by_track: dict[str, str | None] = {}
    if track_ids:
        t_rows = (
            await session.execute(
                select(Track).where(Track.id.in_(track_ids)).options(selectinload(Track.anime))
            )
        ).scalars().all()
        for tr in t_rows:
            posters_by_track[tr.id] = tr.anime.poster if tr.anime else None

    items = [
        {
            "id": r.id,
            "trackId": r.track_id,
            "title": r.track_title,
            "artist": r.artist_display,
            "animeTitle": r.anime_title,
            "animePoster": posters_by_track.get(str(r.track_id)) if r.track_id else None,
            "target": r.target,
            "message": r.message,
            "eventType": r.event_type,
            "requestedAt": _dt_to_ms(r.requested_at),
        }
        for r in rows
    ]

    return {
        "user": serialize_user_brief(
            user,
            presence=presence,
            viewer_user_id=viewer_user_id,
            viewer_is_admin=viewer_is_admin,
        ),
        "counts": counts,
        "total": total,
        "items": items,
        "hasMore": offset + len(items) < total,
    }


async def build_user_hovercard_payload(
    session: AsyncSession,
    user: User,
    *,
    presence: str,
    viewer_user_id: str | None = None,
    viewer_is_admin: bool = False,
) -> dict[str, Any]:
    from backend.services.users import serialize_user_brief

    req_row = (
        await session.execute(
            select(
                func.sum(case((RequestLog.event_type == "order", 1), else_=0)),
                func.sum(case((RequestLog.event_type == "vote", 1), else_=0)),
                func.sum(case((RequestLog.event_type == "played", 1), else_=0)),
            ).where(RequestLog.user_id == user.id)
        )
    ).one()
    direct_orders = int(req_row[0] or 0)
    direct_votes = int(req_row[1] or 0)
    played_orders = int(req_row[2] or 0)

    listens_count = int(
        (await session.execute(select(func.count(ListenLog.id)).where(ListenLog.user_id == user.id))).scalar_one()
        or 0
    )

    level_info = await compute_user_level_info(
        session,
        user.id,
        direct_orders=direct_orders,
        direct_votes=direct_votes,
        played_orders=played_orders,
        listens_count=listens_count,
    )
    order_streak, _ = await compute_order_streak_and_heatmap(session, user.id, include_heatmap=False)
    social = await get_follow_state(session, user.id, viewer_user_id)

    pinned_track: dict[str, Any] | None = None
    if user.pinned_track_id:
        tr = await load_track_with_relations(session, user.pinned_track_id)
        if tr and not tr.is_banned:
            pinned_track = serialize_track(tr)

    return {
        "user": serialize_user_brief(
            user,
            presence=presence,
            viewer_user_id=viewer_user_id,
            viewer_is_admin=viewer_is_admin,
        ),
        "levelInfo": level_info,
        "orderStreak": order_streak,
        "social": social,
        "pinnedTrack": pinned_track,
    }
