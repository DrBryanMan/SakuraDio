"""Achievements catalog service, condition registry, safe SVG upload sanitizer, and manual grants."""

from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from typing import Any
from uuid import uuid4

from fastapi import HTTPException, UploadFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.config import settings
from backend.db.models import AchievementDefinition, MediaImage, User, UserAchievement, utcnow
from backend.services.rewards import add_ledger
from backend.services.security import ensure_within_dir

VALID_RARITIES = ("common", "rare", "epic", "legendary")
VALID_CATEGORIES = ("radio", "orders", "listening", "playlists", "social", "events", "secret")
VALID_STATUSES = ("draft", "published", "archived")
VALID_TRIGGER_MODES = ("metric", "manual", "custom")
MAX_TIERS = 5
MAX_SVG_BYTES = 256 * 1024

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,62}$")
UNSAFE_DTD_RE = re.compile(rb"<!(?:DOCTYPE|ENTITY)\b", re.IGNORECASE)
UNSAFE_URI_RE = re.compile(r"^\s*(?:javascript|vbscript|data\s*:\s*text/html)\s*:", re.IGNORECASE)
EXTERNAL_REF_RE = re.compile(r"^\s*(?:https?:|//)", re.IGNORECASE)

FORBIDDEN_SVG_TAGS = frozenset({
    "script",
    "foreignobject",
    "iframe",
    "object",
    "embed",
    "audio",
    "video",
    "handler",
})

METRIC_REGISTRY: list[dict[str, Any]] = [
    {"key": "orders_played", "label": "Замовлення прозвучали в етері", "group": "Етер", "params": []},
    {"key": "orders_created", "label": "Створено замовлень у чергу", "group": "Етер", "params": []},
    {"key": "votes_cast", "label": "Голосів підтримки у черзі", "group": "Етер", "params": []},
    {"key": "orders_with_dedication", "label": "Замовлення з присвятою або повідомленням", "group": "Етер", "params": []},
    {
        "key": "orders_by_track_type",
        "label": "Замовлення треків певного типу",
        "group": "Етер",
        "params": [{"id": "trackType", "label": "Тип треку", "type": "select", "options": ["OP", "ED", "OST"], "default": "OP"}],
    },
    {"key": "unique_tracks_ordered", "label": "Унікальних треків замовлено", "group": "Етер", "params": []},
    {"key": "unique_animes_ordered", "label": "Унікальних аніме замовлено", "group": "Етер", "params": []},
    {"key": "unique_artists_ordered", "label": "Унікальних виконавців замовлено", "group": "Етер", "params": []},
    {
        "key": "orders_in_minute_window",
        "label": "Замовлення у часовому вікні (ЧЧ:ХХ)",
        "group": "Етер",
        "params": [
            {"id": "fromTime", "label": "З (ЧЧ:ХХ)", "type": "text", "default": "00:00"},
            {"id": "toTime", "label": "До (ЧЧ:ХХ)", "type": "text", "default": "00:05"},
        ],
    },
    {"key": "tracks_listened", "label": "Прослухано замовлених треків в етері", "group": "Прослуховування", "params": []},
    {
        "key": "listens_in_time_window",
        "label": "Прослуховування у вікні годин",
        "group": "Прослуховування",
        "params": [
            {"id": "hourFrom", "label": "З години", "type": "number", "default": 0},
            {"id": "hourTo", "label": "До години", "type": "number", "default": 5},
        ],
    },
    {"key": "listening_days_streak", "label": "Днів поспіль у етері (серія)", "group": "Прослуховування", "params": []},
    {"key": "tv_videos_watched", "label": "Переглянуто TV-size OP/ED", "group": "Прослуховування", "params": []},
    {"key": "favorites_count", "label": "Треків в «Обраному»", "group": "Колекція", "params": []},
    {
        "key": "playlists_created",
        "label": "Створено публічних плейлистів",
        "group": "Колекція",
        "params": [{"id": "minTracks", "label": "Мін. треків", "type": "number", "default": 5}],
    },
    {"key": "playlist_max_tracks", "label": "Макс. треків в одному публічному плейлисті", "group": "Колекція", "params": []},
    {"key": "playlist_likes_given", "label": "Лайків поставлено чужим плейлистам", "group": "Колекція", "params": []},
    {"key": "playlist_likes_received", "label": "Лайків отримано на власні плейлисти", "group": "Колекція", "params": []},
    {"key": "chat_messages_sent", "label": "Повідомлень у чаті етеру", "group": "Спільнота", "params": []},
    {"key": "proposals_approved", "label": "Схвалених заявок у каталог", "group": "Спільнота", "params": []},
    {"key": "proposal_votes_cast", "label": "Голосів за заявки інших", "group": "Спільнота", "params": []},
    {"key": "referrals_completed", "label": "Запрошених друзів", "group": "Спільнота", "params": []},
    {"key": "hikka_linked", "label": "Прив'язано профіль Hikka", "group": "Профіль", "params": []},
    {"key": "custom_avatar_set", "label": "Встановлено власний аватар", "group": "Профіль", "params": []},
    {
        "key": "blossom_activated",
        "label": "Активовано рівень Blossom",
        "group": "Події",
        "params": [{"id": "tier", "label": "Рівень", "type": "select", "options": ["any", "sakura", "peony", "lotus"], "default": "any"}],
    },
]

CUSTOM_HANDLERS: list[dict[str, str]] = [
    {"key": "session_marathon_25", "label": "25 треків за одну безперервну сесію"},
    {"key": "leaderboard_top3", "label": "Потрапити у Топ-3 за голосами"},
    {"key": "same_track_5", "label": "Замовити один трек 5 разів"},
    {"key": "same_artist_3_row", "label": "3 різні треки одного виконавця підряд"},
    {"key": "self_dedication", "label": "Замовлення з присвятою самому собі"},
    {"key": "order_5_votes", "label": "Замовлення зібрало 5+ голосів у черзі"},
    {"key": "five_ed_in_row", "label": "5 ендингів підряд без жодного OP"},
    {"key": "first_after_random", "label": "Перше замовлення після random (порожня черга)"},
    {"key": "op_ed_ost_same_day", "label": "OP, ED та OST за один день"},
    {"key": "first_ever_track_order", "label": "Першим замовити трек у sakuradio."},
    {"key": "sole_night_listener", "label": "Єдиний слухач в етері після 03:00"},
    {"key": "five_favs_same_anime", "label": "5+ треків з одного аніме в «Обраному»"},
]

METRIC_KEYS = frozenset(m["key"] for m in METRIC_REGISTRY)
CUSTOM_HANDLER_KEYS = frozenset(h["key"] for h in CUSTOM_HANDLERS)


def _local_tag_name(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[-1].lower()
    return tag.lower()


def _sanitize_svg_element(el: ET.Element) -> None:
    for child in list(el):
        local_child = _local_tag_name(child.tag)
        if local_child in FORBIDDEN_SVG_TAGS:
            el.remove(child)
            continue
        if local_child == "style" and child.text:
            lowered = child.text.lower()
            if "@import" in lowered or "javascript:" in lowered or "http://" in lowered or "https://" in lowered:
                el.remove(child)
                continue
        _sanitize_svg_element(child)

    for attr_name in list(el.attrib.keys()):
        local = _local_tag_name(attr_name)
        val = el.attrib.get(attr_name, "")
        if local.startswith("on"):
            del el.attrib[attr_name]
            continue
        if UNSAFE_URI_RE.match(val):
            del el.attrib[attr_name]
            continue
        if local in {"href", "src"} and EXTERNAL_REF_RE.match(val):
            del el.attrib[attr_name]
            continue
        if "url(" in val.lower() and ("http://" in val.lower() or "https://" in val.lower()):
            del el.attrib[attr_name]


def sanitize_svg_bytes(raw_bytes: bytes) -> bytes:
    """Validate and sanitize an uploaded SVG file so it is safe to store and serve."""
    if not raw_bytes or not raw_bytes.strip():
        raise HTTPException(status_code=400, detail="SVG-файл порожній")
    if len(raw_bytes) > MAX_SVG_BYTES:
        raise HTTPException(status_code=400, detail="SVG-файл занадто великий (макс. 256 КБ)")
    if UNSAFE_DTD_RE.search(raw_bytes):
        raise HTTPException(status_code=400, detail="SVG не може містити DOCTYPE або ENTITY")

    try:
        ET.register_namespace("", "http://www.w3.org/2000/svg")
        ET.register_namespace("xlink", "http://www.w3.org/1999/xlink")
        root = ET.fromstring(raw_bytes)
    except ET.ParseError as exc:
        raise HTTPException(status_code=400, detail=f"Некоректний XML/SVG файл: {exc}")

    if _local_tag_name(root.tag) != "svg":
        raise HTTPException(status_code=400, detail="Кореневий елемент файлу має бути <svg>")

    _sanitize_svg_element(root)
    return ET.tostring(root, encoding="utf-8", xml_declaration=False)


async def save_uploaded_achievement_svg(session: AsyncSession, upload: UploadFile) -> str:
    """Sanitize and persist an uploaded SVG achievement icon, returning its /media/{id} URL."""
    raw = await upload.read(MAX_SVG_BYTES + 1)
    if len(raw) > MAX_SVG_BYTES:
        raise HTTPException(status_code=400, detail="SVG-файл занадто великий (макс. 256 КБ)")
    cleaned = sanitize_svg_bytes(raw)

    settings.images_dir.mkdir(parents=True, exist_ok=True)
    img_id = str(uuid4())
    filename = f"ach-{img_id}.svg"
    disk_path = ensure_within_dir(settings.images_dir, settings.images_dir / filename)
    disk_path.write_bytes(cleaned)

    record = MediaImage(
        id=img_id,
        filename=filename,
        mime="image/svg+xml",
        size=len(cleaned),
    )
    session.add(record)
    await session.flush()
    return f"/media/{img_id}"


def _dt_to_ms(dt) -> int:
    if not dt:
        return 0
    return int(dt.timestamp() * 1000)


def _normalize_tiers(raw_tiers: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not raw_tiers or not isinstance(raw_tiers, list):
        raise HTTPException(status_code=400, detail="Потрібен щонайменше 1 етап досягнення")
    if len(raw_tiers) > MAX_TIERS:
        raise HTTPException(status_code=400, detail=f"Максимум {MAX_TIERS} етапів на одне досягнення")

    cleaned: list[dict[str, Any]] = []
    prev_target = 0
    for idx, tr in enumerate(raw_tiers):
        target = int(tr.get("target", 0) or 0)
        reward = int(tr.get("rewardPetals", 0) or 0)
        label = str(tr.get("label") or "").strip()[:80]
        if target < 1:
            raise HTTPException(status_code=400, detail=f"Ціль етапу #{idx + 1} має бути >= 1")
        if idx > 0 and target <= prev_target:
            raise HTTPException(status_code=400, detail="Цілі етапів мають строго зростати")
        if reward < 0 or reward > 1000:
            raise HTTPException(status_code=400, detail="Нагорода в пелюстках має бути від 0 до 1000")
        prev_target = target
        cleaned.append({"target": target, "rewardPetals": reward, "label": label})
    return cleaned


def _validate_definition_fields(payload: dict[str, Any], *, is_create: bool) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if is_create:
        slug = str(payload.get("id") or "").strip().lower()
        if not SLUG_RE.match(slug):
            raise HTTPException(
                status_code=400,
                detail="ID (slug) має містити 2–63 символи: латиниця, цифри, _ або -",
            )
        out["id"] = slug

    title = str(payload.get("title") or "").strip()
    if not title or len(title) > 100:
        raise HTTPException(status_code=400, detail="Назва досягнення обов'язкова (до 100 символів)")
    out["title"] = title

    out["description"] = str(payload.get("description") or "").strip()[:300]

    category = str(payload.get("category") or "radio").strip().lower()
    if category not in VALID_CATEGORIES:
        raise HTTPException(status_code=400, detail=f"Невідома категорія: {category}")
    out["category"] = category

    out["icon"] = str(payload.get("icon") or "").strip()[:255]

    rarity = str(payload.get("rarity") or "common").strip().lower()
    if rarity not in VALID_RARITIES:
        raise HTTPException(status_code=400, detail=f"Невідома рідкість: {rarity}")
    out["rarity"] = rarity

    out["is_secret"] = bool(payload.get("isSecret", False))

    status = str(payload.get("status") or "draft").strip().lower()
    if status not in VALID_STATUSES:
        raise HTTPException(status_code=400, detail=f"Невідомий статус: {status}")
    out["status"] = status

    sort_order = int(payload.get("sortOrder", 100) or 0)
    out["sort_order"] = max(-9999, min(9999, sort_order))

    trigger_mode = str(payload.get("triggerMode") or "metric").strip().lower()
    if trigger_mode not in VALID_TRIGGER_MODES:
        raise HTTPException(status_code=400, detail=f"Невідомий режим умови: {trigger_mode}")
    out["trigger_mode"] = trigger_mode

    metric_key = str(payload.get("metricKey") or "").strip() or None
    if trigger_mode == "metric":
        if not metric_key or metric_key not in METRIC_KEYS:
            raise HTTPException(status_code=400, detail="Оберіть коректну метрику з реєстру")
    elif trigger_mode == "custom":
        if not metric_key:
            raise HTTPException(status_code=400, detail="Вкажіть ключ кодового тригера")
    else:
        metric_key = None
    out["metric_key"] = metric_key

    raw_params = payload.get("params")
    if isinstance(raw_params, dict):
        out["condition_params_json"] = json.dumps(raw_params, ensure_ascii=False)
    else:
        out["condition_params_json"] = "{}"

    tiers = _normalize_tiers(payload.get("tiers") or [])
    out["tiers_json"] = json.dumps(tiers, ensure_ascii=False)
    return out


def serialize_achievement_definition(defn: AchievementDefinition) -> dict[str, Any]:
    try:
        params = json.loads(defn.condition_params_json or "{}")
        if not isinstance(params, dict):
            params = {}
    except (TypeError, ValueError):
        params = {}
    try:
        tiers = json.loads(defn.tiers_json or "[]")
        if not isinstance(tiers, list):
            tiers = []
    except (TypeError, ValueError):
        tiers = []

    return {
        "id": defn.id,
        "title": defn.title,
        "description": defn.description,
        "category": defn.category,
        "icon": defn.icon,
        "rarity": defn.rarity,
        "isSecret": bool(defn.is_secret),
        "status": defn.status,
        "sortOrder": int(defn.sort_order or 0),
        "triggerMode": defn.trigger_mode,
        "metricKey": defn.metric_key or "",
        "params": params,
        "tiers": tiers,
        "createdAt": _dt_to_ms(defn.created_at),
        "updatedAt": _dt_to_ms(defn.updated_at),
    }


async def list_achievement_definitions(session: AsyncSession) -> list[dict[str, Any]]:
    rows = (
        await session.execute(
            select(AchievementDefinition).order_by(
                AchievementDefinition.sort_order.asc(),
                AchievementDefinition.created_at.desc(),
            )
        )
    ).scalars().all()
    return [serialize_achievement_definition(r) for r in rows]


async def create_achievement_definition(
    session: AsyncSession, payload: dict[str, Any]
) -> dict[str, Any]:
    fields = _validate_definition_fields(payload, is_create=True)
    existing = await session.get(AchievementDefinition, fields["id"])
    if existing:
        raise HTTPException(status_code=409, detail=f"Досягнення з ID «{fields['id']}» вже існує")

    defn = AchievementDefinition(**fields)
    session.add(defn)
    await session.flush()
    return serialize_achievement_definition(defn)


async def update_achievement_definition(
    session: AsyncSession, achievement_id: str, payload: dict[str, Any]
) -> dict[str, Any]:
    defn = await session.get(AchievementDefinition, achievement_id)
    if not defn:
        raise HTTPException(status_code=404, detail="Досягнення не знайдено")
    fields = _validate_definition_fields(payload, is_create=False)
    for k, v in fields.items():
        setattr(defn, k, v)
    defn.updated_at = utcnow()
    await session.flush()
    return serialize_achievement_definition(defn)


async def delete_achievement_definition(session: AsyncSession, achievement_id: str) -> None:
    defn = await session.get(AchievementDefinition, achievement_id)
    if not defn:
        raise HTTPException(status_code=404, detail="Досягнення не знайдено")
    await session.delete(defn)
    await session.flush()


async def grant_manual_achievement(
    session: AsyncSession,
    *,
    user_id: str,
    achievement_id: str,
    tier: int | None = None,
) -> dict[str, Any]:
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Учасника не знайдено")
    defn = await session.get(AchievementDefinition, achievement_id)
    if not defn:
        raise HTTPException(status_code=404, detail="Досягнення не знайдено")

    serialized = serialize_achievement_definition(defn)
    tiers = serialized["tiers"] or [{"target": 1, "rewardPetals": 0}]
    max_tier = len(tiers)
    target_tier = max_tier if tier is None else max(1, min(max_tier, int(tier)))
    target_progress = int(tiers[target_tier - 1].get("target", 1) or 1)

    ua = await session.get(UserAchievement, (user.id, defn.id))
    prev_tier = int(ua.unlocked_tier) if ua else 0
    now = utcnow()
    if ua is None:
        ua = UserAchievement(
            user_id=user.id,
            achievement_id=defn.id,
            progress=target_progress,
            unlocked_tier=target_tier,
            unlocked_at=now if target_tier >= max_tier else None,
            last_tier_at=now,
            granted_by_admin=True,
        )
        session.add(ua)
    else:
        ua.progress = max(int(ua.progress or 0), target_progress)
        if target_tier > ua.unlocked_tier:
            ua.unlocked_tier = target_tier
            ua.last_tier_at = now
        if ua.unlocked_tier >= max_tier and ua.unlocked_at is None:
            ua.unlocked_at = now
        ua.granted_by_admin = True
        ua.updated_at = now

    petals_awarded = 0
    if target_tier > prev_tier:
        for idx in range(prev_tier, target_tier):
            petals_awarded += int(tiers[idx].get("rewardPetals", 0) or 0)
        if petals_awarded > 0:
            await add_ledger(
                session,
                user,
                "achievement_reward",
                blossom_delta=petals_awarded,
                note=f"Досягнення: {defn.title} (етап {target_tier}/{max_tier})",
            )

    await session.flush()
    return {
        "userId": user.id,
        "username": user.username,
        "achievementId": defn.id,
        "unlockedTier": ua.unlocked_tier,
        "maxTier": max_tier,
        "petalsAwarded": petals_awarded,
    }
