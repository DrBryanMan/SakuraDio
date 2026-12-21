"""Participant XP, level progression curve, and admin-editable level titles/cap configuration."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.config import settings
from backend.db.models import AnimeProposal, Playlist, PlaylistLike, SongProposal

logger = logging.getLogger(__name__)

XP_WEIGHTS: dict[str, int] = {
    "order": 15,
    "vote": 5,
    "played": 10,
    "listen": 3,
    "proposalApproved": 40,
    "playlistLikeReceived": 10,
}

DEFAULT_MAX_LEVEL = 50
DEFAULT_LEVEL_TITLES: list[dict[str, Any]] = [
    {"minLevel": 1, "title": "Новачок етеру"},
    {"minLevel": 3, "title": "Слухач"},
    {"minLevel": 6, "title": "Меломан"},
    {"minLevel": 10, "title": "Хранитель OST"},
    {"minLevel": 15, "title": "Маестро сакури"},
    {"minLevel": 25, "title": "Легенда етеру"},
]


def _config_path() -> Path:
    return settings.media_dir.parent / "levels_config.json"


def normalize_levels_config(raw: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {
            "maxLevel": DEFAULT_MAX_LEVEL,
            "titles": [dict(t) for t in DEFAULT_LEVEL_TITLES],
        }
    try:
        max_level = int(raw.get("maxLevel", DEFAULT_MAX_LEVEL))
    except (TypeError, ValueError):
        max_level = DEFAULT_MAX_LEVEL
    max_level = max(1, min(200, max_level))

    raw_titles = raw.get("titles")
    cleaned_map: dict[int, str] = {}
    if isinstance(raw_titles, list):
        for entry in raw_titles:
            if not isinstance(entry, dict):
                continue
            try:
                ml = int(entry.get("minLevel", 1))
            except (TypeError, ValueError):
                continue
            title = " ".join(str(entry.get("title") or "").strip().split())[:48]
            if not title:
                continue
            ml = max(1, min(max_level, ml))
            cleaned_map[ml] = title

    if not cleaned_map:
        for item in DEFAULT_LEVEL_TITLES:
            if item["minLevel"] <= max_level:
                cleaned_map[item["minLevel"]] = item["title"]
    if 1 not in cleaned_map:
        cleaned_map[1] = DEFAULT_LEVEL_TITLES[0]["title"]

    titles = [{"minLevel": ml, "title": cleaned_map[ml]} for ml in sorted(cleaned_map.keys())]
    return {"maxLevel": max_level, "titles": titles}


_levels_cache: tuple[str, int, int, dict[str, Any]] | None = None


def load_levels_config() -> dict[str, Any]:
    global _levels_cache
    path = _config_path()
    path_key = str(path)
    try:
        st = path.stat()
    except OSError:
        _levels_cache = None
        return normalize_levels_config(None)
    cached = _levels_cache
    if cached is not None and cached[0] == path_key and cached[1] == st.st_mtime_ns and cached[2] == st.st_size:
        return {
            "maxLevel": cached[3]["maxLevel"],
            "titles": [dict(t) for t in cached[3]["titles"]],
        }
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        cfg = normalize_levels_config(data)
        _levels_cache = (path_key, st.st_mtime_ns, st.st_size, cfg)
        return {
            "maxLevel": cfg["maxLevel"],
            "titles": [dict(t) for t in cfg["titles"]],
        }
    except Exception as exc:
        logger.debug("Failed to read levels_config.json: %s", exc)
        return normalize_levels_config(None)


def save_levels_config(max_level: int, titles: list[dict[str, Any]]) -> dict[str, Any]:
    if not isinstance(max_level, int) or max_level < 1 or max_level > 200:
        raise HTTPException(status_code=400, detail="Кількість рівнів має бути від 1 до 200")
    if not isinstance(titles, list) or not titles:
        raise HTTPException(status_code=400, detail="Додайте хоча б одну назву рівня")

    parsed: dict[int, str] = {}
    for entry in titles:
        if not isinstance(entry, dict):
            continue
        try:
            ml = int(entry.get("minLevel", 0))
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail="Некоректний мінімальний рівень") from exc
        if ml < 1 or ml > max_level:
            raise HTTPException(
                status_code=400,
                detail=f"Мінімальний рівень для титулу має бути в межах 1..{max_level}",
            )
        title = " ".join(str(entry.get("title") or "").strip().split())
        if len(title) < 2 or len(title) > 48:
            raise HTTPException(
                status_code=400,
                detail="Назва титулу має містити від 2 до 48 символів",
            )
        parsed[ml] = title

    if 1 not in parsed:
        raise HTTPException(status_code=400, detail="Обов'язково має бути титул для рівня 1")

    cfg = {
        "maxLevel": max_level,
        "titles": [{"minLevel": ml, "title": parsed[ml]} for ml in sorted(parsed.keys())],
    }
    from backend.services.radio_settings import write_json_atomic

    global _levels_cache
    path = _config_path()
    write_json_atomic(path, cfg)
    try:
        st = path.stat()
        _levels_cache = (str(path), st.st_mtime_ns, st.st_size, cfg)
    except OSError:
        _levels_cache = None
    return cfg


def xp_needed_for_next_level(level: int) -> int:
    """XP required to advance from `level` to `level + 1`."""
    return 100 + max(0, level - 1) * 60


def resolve_level_title(level: int, titles: list[dict[str, Any]]) -> str:
    chosen = DEFAULT_LEVEL_TITLES[0]["title"]
    for item in titles:
        if level >= int(item.get("minLevel", 1)):
            chosen = str(item.get("title") or chosen)
    return chosen


def compute_level_from_xp(total_xp: int, config: dict[str, Any] | None = None) -> dict[str, Any]:
    cfg = config or load_levels_config()
    max_level = int(cfg.get("maxLevel", DEFAULT_MAX_LEVEL))
    titles = cfg.get("titles") or DEFAULT_LEVEL_TITLES

    xp = max(0, int(total_xp or 0))
    level = 1
    floor_xp = 0
    while level < max_level:
        step = xp_needed_for_next_level(level)
        if xp < floor_xp + step:
            in_level = xp - floor_xp
            pct = round((in_level / step) * 100) if step > 0 else 100
            return {
                "xp": xp,
                "level": level,
                "maxLevel": max_level,
                "title": resolve_level_title(level, titles),
                "currentLevelXp": in_level,
                "nextLevelXp": step,
                "remainingXp": max(0, step - in_level),
                "progressPct": max(0, min(100, pct)),
                "isMaxLevel": False,
            }
        floor_xp += step
        level += 1

    return {
        "xp": xp,
        "level": max_level,
        "maxLevel": max_level,
        "title": resolve_level_title(max_level, titles),
        "currentLevelXp": xp - floor_xp,
        "nextLevelXp": 0,
        "remainingXp": 0,
        "progressPct": 100,
        "isMaxLevel": True,
    }


async def compute_user_level_info(
    session: AsyncSession,
    user_id: str,
    *,
    direct_orders: int,
    direct_votes: int,
    played_orders: int,
    listens_count: int,
    config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    approved_songs = int(
        (
            await session.execute(
                select(func.count(SongProposal.id)).where(
                    SongProposal.user_id == user_id,
                    SongProposal.status == "approved",
                )
            )
        ).scalar_one()
        or 0
    )
    approved_animes = int(
        (
            await session.execute(
                select(func.count(AnimeProposal.id)).where(
                    AnimeProposal.user_id == user_id,
                    AnimeProposal.status == "approved",
                )
            )
        ).scalar_one()
        or 0
    )
    approved_proposals = approved_songs + approved_animes

    playlist_likes_received = int(
        (
            await session.execute(
                select(func.count(PlaylistLike.user_id))
                .join(Playlist, Playlist.id == PlaylistLike.playlist_id)
                .where(
                    Playlist.owner_user_id == user_id,
                    PlaylistLike.user_id != user_id,
                )
            )
        ).scalar_one()
        or 0
    )

    breakdown = {
        "orders": direct_orders * XP_WEIGHTS["order"],
        "votes": direct_votes * XP_WEIGHTS["vote"],
        "played": played_orders * XP_WEIGHTS["played"],
        "listens": listens_count * XP_WEIGHTS["listen"],
        "proposals": approved_proposals * XP_WEIGHTS["proposalApproved"],
        "playlistLikes": playlist_likes_received * XP_WEIGHTS["playlistLikeReceived"],
    }
    total_xp = sum(breakdown.values())
    info = compute_level_from_xp(total_xp, config=config)
    info["breakdown"] = breakdown
    info["weights"] = dict(XP_WEIGHTS)
    return info
