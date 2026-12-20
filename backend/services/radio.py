"""Server-authoritative synchronized radio engine, queue, voting, cooldown, and WebSocket hub."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import random
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from weakref import WeakKeyDictionary
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import WebSocket
from sqlalchemy import delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import selectinload

from backend.config import settings
from backend.db.database import async_session_factory
from backend.db.models import (
    Anime,
    ChatMessage,
    GuestProfile,
    PlayLog,
    QueueItem,
    QueueVote,
    Track,
    TrackArtist,
    User,
    utcnow,
)
from backend.services.audio_meta import normalize_playable_duration
from backend.services.catalog import audio_file_disk_path, load_track_with_relations, serialize_track
from backend.services.chat import (
    CHAT_HISTORY_LIMIT,
    CHAT_REACTION_EMOJI_SET,
    create_order_chat_message,
    create_playlist_chat_message,
    create_text_chat_message,
    delete_chat_message_by_id,
    delete_finished_order_chat_messages,
    extract_room_mentions,
    load_pinned_chat_message,
    load_recent_chat_messages,
    load_registered_mention_users,
    make_reactor_key,
    sanitize_chat_text,
    serialize_chat_message,
    serialize_chat_reactions,
    set_chat_message_pinned,
    toggle_chat_message_reaction,
)
from backend.services.guests import (
    GuestNickError,
    change_guest_nick,
    clean_guest_nick_input,
    get_guest_id_for_client,
    is_anonymous_nick,
    resolve_or_create_guest,
    serialize_guest_brief,
)
from backend.services.playlists import load_playlist_broadcast_info
from backend.services.security import rate_limiter
from backend.services.stats import (
    get_state_stats_summary,
    record_play,
    record_request_event,
    record_user_listens,
    remove_pending_vote_request_log,
    reset_all_stats,
)
from backend.services.ytm import YTMService, YTMTransientError, ytm_service

LIVE_REACTION_EMOJIS: tuple[str, ...] = ("🔥", "🌸", "😭", "⚡", "💜", "🎶")
LIVE_REACTION_EMOJI_SET = frozenset(LIVE_REACTION_EMOJIS)
LIVE_REACTION_MIN_INTERVAL_SEC = 0.65

logger = logging.getLogger(__name__)
WS_SEND_TIMEOUT = 2.0

MAX_ACTIVE_VOTES_PER_IP = 4  # Allows friends on same Wi-Fi/NAT while blocking tab-spam

VALID_NIGHT_POLICIES = ("block_energetic", "block_intense")
VALID_HOLIDAY_TIMER_STYLES = ("bridge", "classic", "divergence")
VALID_HOLIDAY_TIMER_ANNUAL_PRESETS = (
    "new_year",
    "christmas",
    "st_nicholas",
    "spring_sakura",
    "halloween",
)
VALID_HOLIDAY_TIMER_PRESETS = (*VALID_HOLIDAY_TIMER_ANNUAL_PRESETS, "custom")
MIN_HOLIDAY_TARGET_MS = 946_684_800_000   # 2000-01-01 UTC
MAX_HOLIDAY_TARGET_MS = 4_102_444_800_000 # 2100-01-01 UTC
_UNSET: Any = object()
DEEP_NIGHT_JOKES: tuple[str, ...] = (
    "🌙 Тссс… люди вже сплять! Цей трек розбудить половину чату — давай щось спокійніше до {until} 😴",
    "🛌 Гей, ти розбудиш усіх сусідів по етеру! Вночі хардкор під замком — обери щось м'якше 🌙",
    "🔇 Занадто гучно для нічного етеру! Слухачі вже вкрилися пледиком — збережи цей бенгер на ранок ✨",
    "🦉 Навіть нічні сови попросили прикрутити гучність. До {until} граємо лише спокійні треки 🌙",
    "🌸 Тссс! Сакура вже спить, а цей трек підніме на ноги весь Токіо. Обери щось затишніше до ранку 🌙",
    "⚔️ Шонен-бійка серед ночі?! Люди сплять — розбудиш! Повертайся з цим треком після {until} 😴",
    "🎸 Гітари вже відпочивають у чохлах. Вночі в етері лише спокійні вайби, щоб нікого не розбудити 🌙",
    "🍵 Зараз час для теплого чаю і тихих ендінгів, а не для слему під вікнами. Спробуй щось спокійніше! ✨",
)


def _resolve_timezone(tz_name: str) -> Any:
    try:
        return ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, KeyError, ValueError):
        return timezone(timedelta(hours=2))


def compute_night_mode_state(
    now_utc: datetime | None = None,
    *,
    enabled: bool = False,
    start_hour: int = 23,
    end_hour: int = 7,
    transition_minutes: int = 60,
    policy: str = "block_energetic",
    timezone_name: str = "Europe/Kyiv",
) -> dict[str, Any]:
    """Compute current 3-phase Night Mode state (day | transition_start | deep_night | transition_end)."""
    s_hour = int(start_hour) % 24
    e_hour = int(end_hour) % 24
    trans_min = max(0, min(180, int(transition_minutes)))
    norm_policy = policy if policy in VALID_NIGHT_POLICIES else "block_energetic"
    restricted = ["energetic", "intense"] if norm_policy == "block_energetic" else ["intense"]

    tz = _resolve_timezone(timezone_name or "Europe/Kyiv")
    dt_utc = now_utc if now_utc is not None else datetime.now(timezone.utc)
    if dt_utc.tzinfo is None:
        dt_utc = dt_utc.replace(tzinfo=timezone.utc)
    local_dt = dt_utc.astimezone(tz)
    now_min = local_dt.hour * 60 + local_dt.minute
    start_min = s_hour * 60
    window_min = ((e_hour - s_hour) % 24) * 60
    if window_min == 0:
        window_min = 1440  # Full 24h when start == end

    eff_trans = min(trans_min, window_min // 2)
    deep_end_total_min = (start_min + window_min - eff_trans) % 1440
    deep_until_str = f"{deep_end_total_min // 60:02d}:{deep_end_total_min % 60:02d}"
    night_end_str = f"{e_hour:02d}:00"

    phase = "day"
    is_night = False
    if enabled:
        elapsed = (now_min - start_min) % 1440
        if elapsed < window_min:
            is_night = True
            if eff_trans > 0 and elapsed < eff_trans:
                phase = "transition_start"
            elif eff_trans > 0 and (window_min - elapsed) <= eff_trans:
                phase = "transition_end"
            else:
                phase = "deep_night"

    return {
        "enabled": bool(enabled),
        "phase": phase,
        "isNight": is_night,
        "startHour": s_hour,
        "endHour": e_hour,
        "transitionMinutes": trans_min,
        "policy": norm_policy,
        "restrictedMoods": restricted,
        "timezone": timezone_name or "Europe/Kyiv",
        "localTime": f"{local_dt.hour:02d}:{local_dt.minute:02d}",
        "deepNightUntil": deep_until_str,
        "nightEnd": night_end_str,
    }


class RadioError(Exception):
    """Domain error with a user-facing Ukrainian message."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


def sort_queue_items(items: list[QueueItem]) -> list[QueueItem]:
    """Sort queue by frozen vote weight DESC, then first vote timestamp ASC."""

    def _first_vote_ts(item: QueueItem) -> float:
        if item.votes:
            first = min(item.votes, key=lambda v: v.voted_at)
            dt = first.voted_at
        else:
            dt = item.created_at
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()

    return sorted(items, key=lambda item: (-sum(int(v.weight or 1) for v in item.votes), _first_vote_ts(item)))


def select_random_track_id(
    pool_ids: list[str],
    recent_ids: set[str],
    current_track_id: str | None = None,
    rng: random.Random | None = None,
) -> str | None:
    """Select a random track from pool applying 10-min cooldown and graceful fallbacks (PROMPT.md 3)."""
    if not pool_ids:
        return None
    chooser = rng or random
    fresh = [tid for tid in pool_ids if tid not in recent_ids]
    if fresh:
        return chooser.choice(fresh)
    if current_track_id:
        not_current = [tid for tid in pool_ids if tid != current_track_id]
        if not_current:
            return chooser.choice(not_current)
    return chooser.choice(pool_ids)


@dataclass
class _StateSnapshot:
    """One broadcast only. Keep private vote ownership out of the wire payload."""

    payload: dict[str, Any]
    by_client: dict[str, list[tuple[int, int]]] = field(default_factory=dict)
    by_user: dict[str, list[tuple[int, int]]] = field(default_factory=dict)
    reactions_by_emoji: dict[str, frozenset[str]] = field(default_factory=dict)

    def for_listener(self, client_id: str | None, user_id: str | None) -> dict[str, Any]:
        positions = set(self.by_client.get(client_id, ())) if client_id else set()
        if user_id:
            positions.update(self.by_user.get(user_id, ()))
        mine_reactions: list[str] = []
        if self.reactions_by_emoji:
            r_key = make_reactor_key(user_id=user_id, client_id=client_id)
            if r_key:
                for em in LIVE_REACTION_EMOJIS:
                    voters = self.reactions_by_emoji.get(em)
                    if voters and r_key in voters:
                        mine_reactions.append(em)
        if not positions and not mine_reactions:
            return self.payload
        out = self.payload
        if positions:
            queue = self.payload["queue"].copy()
            for row, index in positions:
                votes = queue[row]["votes"].copy()
                votes[index] = {**votes[index], "isMine": True}
                queue[row] = {**queue[row], "votes": votes}
            out = {**out, "queue": queue}
        if mine_reactions:
            out = {
                **out,
                "liveReactions": {**out["liveReactions"], "mine": mine_reactions},
            }
        return out


class RadioEngine:
    """Single source of truth for broadcast playback, queue, cooldowns, and WS clients."""

    def __init__(
        self,
        session_factory: async_sessionmaker[AsyncSession] | None = None,
        ytm: YTMService | None = None,
    ) -> None:
        self._session_factory = session_factory or async_session_factory
        self._ytm = ytm or ytm_service
        self._lock = asyncio.Lock()
        self.catalog_version: int = 1
        self.current: dict[str, Any] | None = None
        self.cooldown_seconds: int = self._load_persisted_int("cooldownSeconds", settings.cooldown_seconds)
        self.anime_cooldown_seconds: int = self._load_persisted_int(
            "animeCooldownSeconds", settings.anime_cooldown_seconds
        )
        self.active_playlist_id: str | None = self._load_persisted_str("activePlaylistId")
        persisted_mode = self._load_persisted_str("activePlaylistMode")
        self.active_playlist_mode: str = "sequential" if persisted_mode == "sequential" else "shuffle"
        self.beta_free_blossom: bool = self._load_persisted_bool("betaFreeBlossom", True)
        self.holiday_timer_enabled: bool = self._load_persisted_bool("holidayTimerEnabled", True)
        persisted_timer_style = self._load_persisted_str("holidayTimerStyle")
        self.holiday_timer_style: str = (
            persisted_timer_style
            if persisted_timer_style in VALID_HOLIDAY_TIMER_STYLES
            else "bridge"
        )
        self.holiday_timer_target_at: int | None = self._load_persisted_epoch_ms("holidayTimerTargetAt")
        self.holiday_timer_started_at: int | None = self._load_persisted_epoch_ms("holidayTimerStartedAt")
        persisted_timer_preset = self._load_persisted_str("holidayTimerPreset")
        self.holiday_timer_preset: str = (
            persisted_timer_preset
            if persisted_timer_preset in VALID_HOLIDAY_TIMER_PRESETS
            else ("custom" if self.holiday_timer_target_at is not None else "new_year")
        )
        self.holiday_timer_label: str | None = self._load_persisted_str("holidayTimerLabel")
        self.holiday_timer_celebration: str | None = self._load_persisted_str("holidayTimerCelebration")
        self.holiday_timer_auto_schedule: bool = self._load_persisted_bool("holidayTimerAutoSchedule", True)
        self.holiday_timer_auto_lead_days: int = max(
            1, min(30, self._load_persisted_int("holidayTimerAutoLeadDays", 7))
        )
        self.holiday_timer_auto_presets: list[str] = self._load_persisted_auto_presets()
        self.night_mode_enabled: bool = self._load_persisted_bool("nightModeEnabled", False)
        self.night_mode_start_hour: int = self._load_persisted_int("nightModeStartHour", 23) % 24
        self.night_mode_end_hour: int = self._load_persisted_int("nightModeEndHour", 7) % 24
        self.night_mode_transition_minutes: int = min(
            180, self._load_persisted_int("nightModeTransitionMinutes", 60)
        )
        persisted_policy = self._load_persisted_str("nightModePolicy")
        self.night_mode_policy: str = (
            persisted_policy if persisted_policy in VALID_NIGHT_POLICIES else "block_energetic"
        )
        self.night_mode_timezone: str = self._load_persisted_str("nightModeTimezone") or "Europe/Kyiv"
        self._active_playlist_info: dict[str, Any] | None = None
        self._playlist_cursor_track_id: str | None = None
        self._cooldowns: dict[str, dict[str, Any]] = {}  # track_id -> {played_at, expires_at, custom}
        self._anime_cooldowns: dict[str, dict[str, Any]] = {}  # anime_id -> {played_at, expires_at, custom}
        self._timer_task: asyncio.Task[Any] | None = None
        self._prefetch_task: asyncio.Task[Any] | None = None
        self._upcoming_track_id: str | None = None
        self._upcoming_preview: dict[str, Any] | None = None
        self._started = False
        self.broadcast_paused: bool = False
        self._clients: dict[WebSocket, dict[str, Any]] = {}
        self._evicted_users = WeakKeyDictionary()
        self._pool_size: int = 0
        self._state_listeners: list[Any] = []
        self._extra_listeners_counter: Any = None

    def register_state_listener(self, callback: Any) -> None:
        if callback not in self._state_listeners:
            self._state_listeners.append(callback)

    def set_extra_listeners_counter(self, counter_fn: Any) -> None:
        self._extra_listeners_counter = counter_fn

    def _notify_state_listeners(self) -> None:
        for cb in list(self._state_listeners):
            try:
                cb()
            except Exception as exc:
                logger.debug("Radio state listener failed: %s", exc)

    @property
    def listeners_count(self) -> int:
        unique_keys: set[str] = set()
        for meta in self._clients.values():
            uid = meta.get("userId")
            if uid:
                unique_keys.add(f"uid:{uid}")
            elif meta.get("guestId"):
                unique_keys.add(f"gid:{meta['guestId']}")
            else:
                unique_keys.add(f"cid:{meta.get('clientId', '')}")
        extra = 0
        if callable(self._extra_listeners_counter):
            try:
                extra = max(0, int(self._extra_listeners_counter()))
            except Exception:
                extra = 0
        return len(unique_keys) + extra

    def get_user_presence(self, user_id: str | None) -> str:
        """Return live WebSocket presence for a user: 'listening' | 'online' | 'offline'."""
        if not user_id:
            return "offline"
        is_online = False
        for meta in self._clients.values():
            if meta.get("userId") == user_id:
                is_online = True
                if meta.get("listening"):
                    return "listening"
        return "online" if is_online else "offline"

    def user_presence_snapshot(self) -> dict[str, str]:
        """Index connected users once for bulk lookups across multiple devices."""
        result = {}
        for meta in self._clients.values():
            uid = meta.get("userId")
            if uid:
                if meta.get("listening"):
                    result[uid] = "listening"
                else:
                    result.setdefault(uid, "online")
        return result

    @property
    def pool_size(self) -> int:
        return self._pool_size

    def _settings_file_path(self) -> Path:
        return settings.media_dir.parent / "radio_settings.json"

    def _load_persisted_int(self, key: str, default_val: int) -> int:
        fallback = max(0, min(86400, int(default_val)))
        path = self._settings_file_path()
        try:
            if path.exists():
                data = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(data, dict) and isinstance(data.get(key), (int, float)):
                    return max(0, min(86400, int(data[key])))
        except Exception as exc:
            logger.debug("Failed to load radio_settings.json: %s", exc)
        return fallback

    def _load_persisted_str(self, key: str) -> str | None:
        path = self._settings_file_path()
        try:
            if path.exists():
                data = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(data, dict) and isinstance(data.get(key), str):
                    val = data[key].strip()
                    return val or None
        except Exception as exc:
            logger.debug("Failed to load radio_settings.json (%s): %s", key, exc)
        return None

    def _load_persisted_epoch_ms(self, key: str) -> int | None:
        path = self._settings_file_path()
        try:
            if path.exists():
                data = json.loads(path.read_text(encoding="utf-8"))
                val = data.get(key) if isinstance(data, dict) else None
                if isinstance(val, (int, float)) and not isinstance(val, bool):
                    ms = int(val)
                    if MIN_HOLIDAY_TARGET_MS <= ms <= MAX_HOLIDAY_TARGET_MS:
                        return ms
        except Exception as exc:
            logger.debug("Failed to load radio_settings.json (%s): %s", key, exc)
        return None

    def _load_persisted_auto_presets(self) -> list[str]:
        path = self._settings_file_path()
        try:
            if path.exists():
                data = json.loads(path.read_text(encoding="utf-8"))
                raw = data.get("holidayTimerAutoPresets") if isinstance(data, dict) else None
                if isinstance(raw, list):
                    seen: list[str] = []
                    for item in raw:
                        if item in VALID_HOLIDAY_TIMER_ANNUAL_PRESETS and item not in seen:
                            seen.append(item)
                    return seen
        except Exception as exc:
            logger.debug("Failed to load radio_settings.json (holidayTimerAutoPresets): %s", exc)
        return list(VALID_HOLIDAY_TIMER_ANNUAL_PRESETS)

    def _load_persisted_bool(self, key: str, default_val: bool) -> bool:
        path = self._settings_file_path()
        try:
            if path.exists():
                data = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(data, dict) and isinstance(data.get(key), bool):
                    return data[key]
        except Exception as exc:
            logger.debug("Failed to load radio_settings.json (%s): %s", key, exc)
        return default_val

    def _save_persisted_settings(self) -> None:
        path = self._settings_file_path()
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            data: dict[str, Any] = {}
            if path.exists():
                try:
                    loaded = json.loads(path.read_text(encoding="utf-8"))
                    if isinstance(loaded, dict):
                        data = loaded
                except Exception:
                    data = {}
            data["cooldownSeconds"] = self.cooldown_seconds
            data["animeCooldownSeconds"] = self.anime_cooldown_seconds
            data["activePlaylistId"] = self.active_playlist_id
            data["activePlaylistMode"] = self.active_playlist_mode
            data["betaFreeBlossom"] = self.beta_free_blossom
            data["holidayTimerEnabled"] = self.holiday_timer_enabled
            data["holidayTimerStyle"] = self.holiday_timer_style
            data["holidayTimerPreset"] = self.holiday_timer_preset
            data["holidayTimerTargetAt"] = self.holiday_timer_target_at
            data["holidayTimerStartedAt"] = self.holiday_timer_started_at
            data["holidayTimerLabel"] = self.holiday_timer_label
            data["holidayTimerCelebration"] = self.holiday_timer_celebration
            data["holidayTimerAutoSchedule"] = self.holiday_timer_auto_schedule
            data["holidayTimerAutoLeadDays"] = self.holiday_timer_auto_lead_days
            data["holidayTimerAutoPresets"] = self.holiday_timer_auto_presets
            data["nightModeEnabled"] = self.night_mode_enabled
            data["nightModeStartHour"] = self.night_mode_start_hour
            data["nightModeEndHour"] = self.night_mode_end_hour
            data["nightModeTransitionMinutes"] = self.night_mode_transition_minutes
            data["nightModePolicy"] = self.night_mode_policy
            data["nightModeTimezone"] = self.night_mode_timezone
            path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception as exc:
            logger.warning("Failed to persist radio_settings.json: %s", exc)

    async def set_beta_free_blossom(self, enabled: bool) -> bool:
        next_val = bool(enabled)
        async with self._lock:
            self.beta_free_blossom = next_val
            self._save_persisted_settings()
        await self.broadcast_state()
        return self.beta_free_blossom

    def get_holiday_timer_config(self) -> dict[str, Any]:
        return {
            "enabled": self.holiday_timer_enabled,
            "style": self.holiday_timer_style,
            "preset": self.holiday_timer_preset,
            "targetAt": self.holiday_timer_target_at,
            "startedAt": self.holiday_timer_started_at,
            "targetLabel": self.holiday_timer_label,
            "celebrationText": self.holiday_timer_celebration,
            "autoSchedule": self.holiday_timer_auto_schedule,
            "autoLeadDays": self.holiday_timer_auto_lead_days,
            "autoPresets": list(self.holiday_timer_auto_presets),
        }

    async def set_holiday_timer_style(self, style: str) -> str:
        cfg = await self.update_holiday_timer_config(style=style)
        return str(cfg["style"])

    async def update_holiday_timer_config(
        self,
        *,
        enabled: Any = _UNSET,
        style: Any = _UNSET,
        preset: Any = _UNSET,
        target_at: Any = _UNSET,
        target_label: Any = _UNSET,
        celebration_text: Any = _UNSET,
        auto_schedule: Any = _UNSET,
        auto_lead_days: Any = _UNSET,
        auto_presets: Any = _UNSET,
    ) -> dict[str, Any]:
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        async with self._lock:
            if enabled is not _UNSET and enabled is not None:
                self.holiday_timer_enabled = bool(enabled)
            if style is not _UNSET and style is not None:
                self.holiday_timer_style = style if style in VALID_HOLIDAY_TIMER_STYLES else "bridge"
            if preset is not _UNSET and preset is not None:
                next_preset = preset if preset in VALID_HOLIDAY_TIMER_PRESETS else "new_year"
                self.holiday_timer_preset = next_preset
                if next_preset != "custom" and target_at is _UNSET:
                    self.holiday_timer_target_at = None
                    self.holiday_timer_started_at = None
            if target_at is not _UNSET:
                if target_at is None:
                    self.holiday_timer_target_at = None
                    self.holiday_timer_started_at = None
                    if preset is _UNSET and self.holiday_timer_preset == "custom":
                        self.holiday_timer_preset = "new_year"
                else:
                    next_target = int(target_at)
                    if MIN_HOLIDAY_TARGET_MS <= next_target <= MAX_HOLIDAY_TARGET_MS:
                        if next_target != self.holiday_timer_target_at:
                            self.holiday_timer_started_at = now_ms
                        self.holiday_timer_target_at = next_target
                        if preset is _UNSET:
                            self.holiday_timer_preset = "custom"
            if target_label is not _UNSET:
                cleaned_lbl = str(target_label).strip()[:32] if isinstance(target_label, str) else ""
                self.holiday_timer_label = cleaned_lbl or None
            if celebration_text is not _UNSET:
                cleaned_cel = str(celebration_text).strip()[:48] if isinstance(celebration_text, str) else ""
                self.holiday_timer_celebration = cleaned_cel or None
            if auto_schedule is not _UNSET and auto_schedule is not None:
                self.holiday_timer_auto_schedule = bool(auto_schedule)
            if auto_lead_days is not _UNSET and auto_lead_days is not None:
                self.holiday_timer_auto_lead_days = max(1, min(30, int(auto_lead_days)))
            if auto_presets is not _UNSET and isinstance(auto_presets, list):
                cleaned_presets: list[str] = []
                for item in auto_presets:
                    if item in VALID_HOLIDAY_TIMER_ANNUAL_PRESETS and item not in cleaned_presets:
                        cleaned_presets.append(item)
                self.holiday_timer_auto_presets = cleaned_presets
            self._save_persisted_settings()
        await self.broadcast_state()
        return self.get_holiday_timer_config()

    def get_night_mode_state(self, now_utc: datetime | None = None) -> dict[str, Any]:
        return compute_night_mode_state(
            now_utc,
            enabled=self.night_mode_enabled,
            start_hour=self.night_mode_start_hour,
            end_hour=self.night_mode_end_hour,
            transition_minutes=self.night_mode_transition_minutes,
            policy=self.night_mode_policy,
            timezone_name=self.night_mode_timezone,
        )

    async def set_night_mode_settings(
        self,
        *,
        enabled: bool | None = None,
        start_hour: int | None = None,
        end_hour: int | None = None,
        transition_minutes: int | None = None,
        policy: str | None = None,
        timezone_name: str | None = None,
    ) -> dict[str, Any]:
        async with self._lock:
            if enabled is not None:
                self.night_mode_enabled = bool(enabled)
            if start_hour is not None:
                self.night_mode_start_hour = int(start_hour) % 24
            if end_hour is not None:
                self.night_mode_end_hour = int(end_hour) % 24
            if transition_minutes is not None:
                self.night_mode_transition_minutes = max(0, min(180, int(transition_minutes)))
            if policy is not None and policy in VALID_NIGHT_POLICIES:
                self.night_mode_policy = policy
            if timezone_name is not None and timezone_name.strip():
                self.night_mode_timezone = timezone_name.strip()[:64]
            self._save_persisted_settings()
            self._upcoming_track_id = None
            self._upcoming_preview = None
        await self.broadcast_state()
        return self.get_night_mode_state()

    async def set_active_playlist(
        self,
        playlist_id: str | None,
        *,
        mode: str = "shuffle",
    ) -> dict[str, Any] | None:
        clean_mode = "sequential" if str(mode or "").strip().lower() == "sequential" else "shuffle"
        clean_pid = str(playlist_id).strip() if playlist_id else None
        async with self._lock:
            if not clean_pid:
                self.active_playlist_id = None
                self.active_playlist_mode = clean_mode
                self._active_playlist_info = None
                self._playlist_cursor_track_id = None
                self._clear_upcoming()
                self._save_persisted_settings()
            else:
                async with self._session_factory() as session:
                    info, pl_track_ids = await load_playlist_broadcast_info(
                        session, clean_pid, mode=clean_mode
                    )
                    if info is None:
                        raise RadioError("Плейлист не знайдено")
                    pool = await self._load_playable_pool(session)
                    pool_ids = {t.id for t in pool}
                    playable_ids = [tid for tid in pl_track_ids if tid in pool_ids]
                    if not playable_ids:
                        raise RadioError("У цьому плейлисті немає доступних треків для етеру")
                    info["tracksCount"] = len(playable_ids)
                if self.active_playlist_id != clean_pid:
                    self._playlist_cursor_track_id = None
                self.active_playlist_id = clean_pid
                self.active_playlist_mode = clean_mode
                self._active_playlist_info = info
                self._clear_upcoming()
                self._save_persisted_settings()
        await self.broadcast_state()
        return self._active_playlist_info

    async def refresh_active_playlist_info(self, *, playlist_id_hint: str | None = None) -> None:
        changed = False
        async with self._lock:
            if not self.active_playlist_id:
                return
            if playlist_id_hint and playlist_id_hint != self.active_playlist_id:
                return
            async with self._session_factory() as session:
                info, pl_track_ids = await load_playlist_broadcast_info(
                    session,
                    self.active_playlist_id,
                    mode=self.active_playlist_mode,
                )
                if info is None:
                    self.active_playlist_id = None
                    self._active_playlist_info = None
                    self._playlist_cursor_track_id = None
                    self._save_persisted_settings()
                    changed = True
                else:
                    pool = await self._load_playable_pool(session)
                    pool_ids = {t.id for t in pool}
                    playable_ids = [tid for tid in pl_track_ids if tid in pool_ids]
                    if not playable_ids:
                        self.active_playlist_id = None
                        self._active_playlist_info = None
                        self._playlist_cursor_track_id = None
                        self._save_persisted_settings()
                        changed = True
                    else:
                        info["tracksCount"] = len(playable_ids)
                        self._active_playlist_info = info
                        changed = True
        if changed:
            await self.broadcast_state()

    def _prune_cooldowns(self, now: float | None = None) -> dict[str, dict[str, Any]]:
        now_ts = now if now is not None else time.time()
        expired = [tid for tid, entry in self._cooldowns.items() if float(entry.get("expires_at", 0.0)) <= now_ts]
        for tid in expired:
            self._cooldowns.pop(tid, None)
        return self._cooldowns

    def _prune_anime_cooldowns(self, now: float | None = None) -> dict[str, dict[str, Any]]:
        now_ts = now if now is not None else time.time()
        expired = [
            aid for aid, entry in self._anime_cooldowns.items() if float(entry.get("expires_at", 0.0)) <= now_ts
        ]
        for aid in expired:
            self._anime_cooldowns.pop(aid, None)
        return self._anime_cooldowns

    def get_cooldown_map(self, now: float | None = None) -> dict[str, int]:
        active = self._prune_cooldowns(now)
        return {tid: int(round(float(entry["expires_at"]) * 1000)) for tid, entry in active.items()}

    def get_anime_cooldown_map(self, now: float | None = None) -> dict[str, int]:
        active = self._prune_anime_cooldowns(now)
        return {aid: int(round(float(entry["expires_at"]) * 1000)) for aid, entry in active.items()}

    def get_cooldown_track_ids(self, now: float | None = None) -> list[str]:
        return list(self.get_cooldown_map(now).keys())

    def get_cooldown_remaining(self, track_id: str, now: float | None = None) -> int:
        now_ts = now if now is not None else time.time()
        active = self._prune_cooldowns(now_ts)
        entry = active.get(track_id)
        if not entry:
            return 0
        return max(0, int(math.ceil(float(entry["expires_at"]) - now_ts)))

    def get_anime_cooldown_remaining(self, anime_id: str | None, now: float | None = None) -> int:
        if not anime_id:
            return 0
        now_ts = now if now is not None else time.time()
        active = self._prune_anime_cooldowns(now_ts)
        entry = active.get(anime_id)
        if not entry:
            return 0
        return max(0, int(math.ceil(float(entry["expires_at"]) - now_ts)))

    def is_in_cooldown(self, track_id: str, now: float | None = None) -> bool:
        return self.get_cooldown_remaining(track_id, now) > 0

    def is_anime_in_cooldown(self, anime_id: str | None, now: float | None = None) -> bool:
        return self.get_anime_cooldown_remaining(anime_id, now) > 0

    async def set_cooldown_settings(
        self,
        *,
        cooldown_seconds: int | None = None,
        anime_cooldown_seconds: int | None = None,
    ) -> tuple[int, int]:
        now_ts = time.time()
        async with self._lock:
            if cooldown_seconds is not None:
                clamped = max(0, min(86400, int(cooldown_seconds)))
                self.cooldown_seconds = clamped
                if clamped == 0:
                    self._cooldowns.clear()
                else:
                    for entry in self._cooldowns.values():
                        if not entry.get("custom"):
                            entry["expires_at"] = float(entry.get("played_at", now_ts)) + clamped
                    self._prune_cooldowns(now_ts)

            if anime_cooldown_seconds is not None:
                clamped_anime = max(0, min(86400, int(anime_cooldown_seconds)))
                self.anime_cooldown_seconds = clamped_anime
                if clamped_anime == 0:
                    self._anime_cooldowns.clear()
                else:
                    for entry in self._anime_cooldowns.values():
                        if not entry.get("custom"):
                            entry["expires_at"] = float(entry.get("played_at", now_ts)) + clamped_anime
                    self._prune_anime_cooldowns(now_ts)

            self._save_persisted_settings()
        await self.broadcast_state()
        return self.cooldown_seconds, self.anime_cooldown_seconds

    async def set_cooldown_seconds(self, seconds: int) -> int:
        cd, _ = await self.set_cooldown_settings(cooldown_seconds=seconds)
        return cd

    async def set_track_cooldown(self, track_id: str, remaining_seconds: int) -> None:
        clamped = max(0, min(86400, int(remaining_seconds)))
        now_ts = time.time()
        async with self._lock:
            if clamped <= 0:
                self._cooldowns.pop(track_id, None)
            else:
                prev_played = float(self._cooldowns.get(track_id, {}).get("played_at", now_ts))
                self._cooldowns[track_id] = {
                    "played_at": prev_played,
                    "expires_at": now_ts + clamped,
                    "custom": True,
                }
            self._prune_cooldowns(now_ts)
        await self.broadcast_state()

    async def set_anime_cooldown(self, anime_id: str, remaining_seconds: int) -> None:
        clamped = max(0, min(86400, int(remaining_seconds)))
        now_ts = time.time()
        async with self._lock:
            if clamped <= 0:
                self._anime_cooldowns.pop(anime_id, None)
            else:
                prev_played = float(self._anime_cooldowns.get(anime_id, {}).get("played_at", now_ts))
                self._anime_cooldowns[anime_id] = {
                    "played_at": prev_played,
                    "expires_at": now_ts + clamped,
                    "custom": True,
                }
            self._prune_anime_cooldowns(now_ts)
        await self.broadcast_state()

    async def clear_all_cooldowns(self) -> int:
        async with self._lock:
            count = len(self._cooldowns)
            self._cooldowns.clear()
        await self.broadcast_state()
        return count

    async def clear_all_anime_cooldowns(self) -> int:
        async with self._lock:
            count = len(self._anime_cooldowns)
            self._anime_cooldowns.clear()
        await self.broadcast_state()
        return count

    async def get_cooldowns_overview(self) -> dict[str, Any]:
        now_ts = time.time()
        now_ms = int(now_ts * 1000)
        active = dict(self._prune_cooldowns(now_ts))
        active_animes = dict(self._prune_anime_cooldowns(now_ts))
        track_ids = list(active.keys())
        anime_ids = list(active_animes.keys())
        tracks_by_id: dict[str, dict[str, Any]] = {}
        animes_by_id: dict[str, Anime] = {}
        if track_ids or anime_ids:
            async with self._session_factory() as session:
                if track_ids:
                    stmt = (
                        select(Track)
                        .where(Track.id.in_(track_ids))
                        .options(
                            selectinload(Track.anime),
                            selectinload(Track.release),
                            selectinload(Track.audio_file),
                            selectinload(Track.artist_links).selectinload(TrackArtist.artist),
                        )
                    )
                    rows = (await session.execute(stmt)).scalars().all()
                    for tr in rows:
                        tracks_by_id[tr.id] = serialize_track(tr)
                if anime_ids:
                    a_rows = (await session.execute(select(Anime).where(Anime.id.in_(anime_ids)))).scalars().all()
                    for an in a_rows:
                        animes_by_id[an.id] = an

        items: list[dict[str, Any]] = []
        for tid, entry in active.items():
            expires_at = float(entry["expires_at"])
            remaining = max(0, int(math.ceil(expires_at - now_ts)))
            if remaining <= 0:
                continue
            ser = tracks_by_id.get(tid)
            items.append(
                {
                    "trackId": tid,
                    "title": ser["title"] if ser else tid,
                    "artistDisplay": ser["artistDisplay"] if ser else "",
                    "animeTitle": ser["animeTitle"] if ser else "",
                    "animePoster": ser["animePoster"] if ser else None,
                    "expiresAt": int(round(expires_at * 1000)),
                    "remainingSeconds": remaining,
                    "custom": bool(entry.get("custom")),
                }
            )
        items.sort(key=lambda x: (-x["remainingSeconds"], x["title"].lower()))

        anime_items: list[dict[str, Any]] = []
        for aid, entry in active_animes.items():
            expires_at = float(entry["expires_at"])
            remaining = max(0, int(math.ceil(expires_at - now_ts)))
            if remaining <= 0:
                continue
            an = animes_by_id.get(aid)
            anime_items.append(
                {
                    "animeId": aid,
                    "title": (an.title_ua or an.title) if an else aid,
                    "originalTitle": an.title if an else "",
                    "titleJa": an.title_ja if an else None,
                    "poster": an.poster if an else None,
                    "expiresAt": int(round(expires_at * 1000)),
                    "remainingSeconds": remaining,
                    "custom": bool(entry.get("custom")),
                }
            )
        anime_items.sort(key=lambda x: (-x["remainingSeconds"], x["title"].lower()))

        return {
            "cooldownSeconds": self.cooldown_seconds,
            "animeCooldownSeconds": self.anime_cooldown_seconds,
            "serverTime": now_ms,
            "items": items,
            "animeItems": anime_items,
        }

    def _cancel_timers(self) -> None:
        try:
            current = asyncio.current_task()
        except RuntimeError:
            current = None
        if self._timer_task and not self._timer_task.done() and self._timer_task is not current:
            self._timer_task.cancel()
        self._timer_task = None
        if self._prefetch_task and not self._prefetch_task.done() and self._prefetch_task is not current:
            self._prefetch_task.cancel()
        self._prefetch_task = None

    def _schedule_track_timers(self, duration_sec: float) -> None:
        self._cancel_timers()
        safe_dur = normalize_playable_duration(duration_sec)
        loop = asyncio.get_running_loop()

        async def _on_end() -> None:
            try:
                await asyncio.sleep(safe_dur)
                await self.play_next()
            except asyncio.CancelledError:
                return
            except Exception as exc:
                logger.exception("Radio timer error: %s", exc)
                await asyncio.sleep(3)
                await self.play_next()

        async def _on_prefetch() -> None:
            try:
                delay = max(1.0, safe_dur - 18.0)
                await asyncio.sleep(delay)
                await self._prefetch_upcoming()
            except asyncio.CancelledError:
                return
            except Exception as exc:
                logger.debug("Prefetch check ignored error: %s", exc)

        self._timer_task = loop.create_task(_on_end())
        self._prefetch_task = loop.create_task(_on_prefetch())

    def _schedule_retry_timer(self, delay_sec: float = 15.0) -> None:
        self._cancel_timers()
        loop = asyncio.get_running_loop()

        async def _on_retry() -> None:
            try:
                await asyncio.sleep(max(3.0, float(delay_sec)))
                if self._started and not self.broadcast_paused and self.current is None:
                    await self.play_next()
            except asyncio.CancelledError:
                return
            except Exception as exc:
                logger.exception("Radio retry timer error: %s", exc)

        self._timer_task = loop.create_task(_on_retry())

    async def start(self) -> None:
        """Load persisted cooldowns & start broadcast if tracks exist."""
        if self._started:
            return
        self._started = True
        max_cd = max(self.cooldown_seconds, self.anime_cooldown_seconds)
        if max_cd > 0:
            async with self._session_factory() as session:
                cutoff_dt = utcnow() - timedelta(seconds=max_cd)
                rows = (
                    await session.execute(
                        select(PlayLog.track_id, PlayLog.played_at, Track.anime_id)
                        .outerjoin(Track, Track.id == PlayLog.track_id)
                        .where(PlayLog.track_id.is_not(None), PlayLog.played_at > cutoff_dt)
                        .order_by(PlayLog.played_at.asc())
                    )
                ).all()
                now_ts = time.time()
                for tid, dt, aid in rows:
                    if tid and dt:
                        if dt.tzinfo is None:
                            dt = dt.replace(tzinfo=timezone.utc)
                        played_ts = dt.timestamp()
                        if self.cooldown_seconds > 0:
                            exp_ts = played_ts + self.cooldown_seconds
                            if exp_ts > now_ts:
                                self._cooldowns[str(tid)] = {
                                    "played_at": played_ts,
                                    "expires_at": exp_ts,
                                    "custom": False,
                                }
                        if aid and self.anime_cooldown_seconds > 0:
                            anime_exp_ts = played_ts + self.anime_cooldown_seconds
                            if anime_exp_ts > now_ts:
                                self._anime_cooldowns[str(aid)] = {
                                    "played_at": played_ts,
                                    "expires_at": anime_exp_ts,
                                    "custom": False,
                                }
        if self.active_playlist_id:
            await self.refresh_active_playlist_info()
        await self.play_next()

    async def stop(self) -> None:
        self._started = False
        tasks = [t for t in (self._timer_task, self._prefetch_task) if t and not t.done()]
        self._cancel_timers()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        for ws in list(self._clients.keys()):
            try:
                await ws.close()
            except Exception:
                pass
        self._clients.clear()

    async def _load_playable_pool(self, session: AsyncSession) -> list[Track]:
        stmt = (
            select(Track)
            .where(Track.is_banned.is_(False))
            .options(
                selectinload(Track.anime),
                selectinload(Track.release),
                selectinload(Track.audio_file),
                selectinload(Track.artist_links).selectinload(TrackArtist.artist),
            )
        )
        tracks = (await session.execute(stmt)).scalars().all()
        pool: list[Track] = []
        for tr in tracks:
            if tr.audio_file_id and tr.audio_file:
                if audio_file_disk_path(tr.audio_file).exists():
                    pool.append(tr)
                continue
            if tr.ytm_status != "not_found" or tr.tv_audio:
                pool.append(tr)
        self._pool_size = len(pool)
        return pool

    async def load_sorted_queue(self, session: AsyncSession) -> list[QueueItem]:
        stmt = select(QueueItem).options(
            selectinload(QueueItem.votes).selectinload(QueueVote.user),
            selectinload(QueueItem.track).selectinload(Track.anime),
            selectinload(QueueItem.track).selectinload(Track.release),
            selectinload(QueueItem.track).selectinload(Track.audio_file),
            selectinload(QueueItem.track)
            .selectinload(Track.artist_links)
            .selectinload(TrackArtist.artist),
        )
        items = (await session.execute(stmt)).scalars().all()
        valid = [it for it in items if it.votes and it.track is not None and not it.track.is_banned]
        return sort_queue_items(valid)

    async def _load_sorted_queue(self, session: AsyncSession) -> list[QueueItem]:
        return await self.load_sorted_queue(session)

    async def _ensure_track_playable(
        self,
        session: AsyncSession,
        track: Track,
    ) -> tuple[bool, bool]:
        """Ensure track has either an existing local file or valid YTM videoId + stream.

        Returns (is_playable, catalog_was_mutated).
        """
        if track.is_banned:
            return False, False
        if track.audio_file_id and track.audio_file:
            path = audio_file_disk_path(track.audio_file)
            if path.exists():
                track.duration = normalize_playable_duration(track.audio_file.duration or track.duration)
                return True, False

        if track.ytm_video_id:
            stream = await self._ytm.extract_stream_info(track.ytm_video_id)
            if stream:
                new_dur = normalize_playable_duration(stream.get("duration") or track.duration)
                mutated = False
                if abs(new_dur - (track.duration or 0.0)) > 1.5:
                    track.duration = new_dur
                    mutated = True
                if track.ytm_status != "resolved":
                    track.ytm_status = "resolved"
                    mutated = True
                if mutated:
                    await session.flush()
                return True, mutated
            # Saved video temporarily unavailable (network/yt-dlp glitch or rate limit).
            # Never poison a track that already has ytm_video_id with ytm_status="not_found".
            logger.warning(
                "Saved YTM video %s temporarily unavailable for track %s (%s); skipping without marking not_found",
                track.ytm_video_id,
                track.id,
                track.title,
            )
            return False, False

        if track.ytm_status == "not_found":
            if track.tv_audio:
                track.duration = normalize_playable_duration(track.tv_video_duration or track.duration)
                return True, False
            return False, False

        serialized = serialize_track(track)
        try:
            resolved = await self._ytm.resolve_track(
                title=track.title,
                artist_display=serialized["artistDisplay"],
                anime_title=serialized["animeOriginalTitle"] or serialized["animeTitle"],
            )
        except YTMTransientError as exc:
            logger.warning(
                "Transient YTM error while resolving track %s (%s); keeping ytm_status=%s: %s",
                track.id,
                track.title,
                track.ytm_status,
                exc,
            )
            return False, False
        if resolved:
            track.ytm_video_id = resolved["videoId"]
            track.link_youtube_music = resolved["url"]
            track.duration = normalize_playable_duration(resolved["duration"])
            track.ytm_status = "resolved"
            await session.flush()
            logger.info("Auto-resolved YTM for track %s (%s) -> %s", track.id, track.title, track.ytm_video_id)
            return True, True

        track.ytm_status = "not_found"
        if track.tv_audio:
            track.duration = normalize_playable_duration(track.tv_video_duration or track.duration)
            await session.flush()
            logger.info(
                "Track %s (%s) not found on YTM, falling back to AnisongDB audio %s",
                track.id,
                track.title,
                track.tv_audio,
            )
            return True, True
        await session.flush()
        logger.warning("Track %s (%s) not found on YouTube Music", track.id, track.title)
        return False, True

    def _clear_upcoming(self) -> None:
        self._upcoming_track_id = None
        self._upcoming_preview = None

    @staticmethod
    def _build_upcoming_preview(serialized: dict[str, Any], *, from_queue: bool) -> dict[str, Any]:
        return {
            "id": serialized["id"],
            "title": serialized["title"],
            "artistDisplay": serialized.get("artistDisplay") or "",
            "audioUrl": serialized.get("audioUrl") or "",
            "duration": normalize_playable_duration(serialized.get("duration")),
            "fromQueue": bool(from_queue),
        }

    async def _pick_auto_next_track(
        self,
        session: AsyncSession,
        pool: list[Track],
        *,
        advance_cursor: bool,
    ) -> tuple[Track | None, bool]:
        """Pick next playable track from active broadcast playlist or random catalog pool."""
        pool_by_id = {t.id: t for t in pool}
        current_id = self.current["id"] if self.current else None
        recent_ids = set(self.get_cooldown_track_ids())
        recent_anime_ids = set(self.get_anime_cooldown_map().keys())
        catalog_mutated = False
        chosen_track: Track | None = None

        playlist_ordered_ids: list[str] = []
        if self.active_playlist_id:
            info, pl_tids = await load_playlist_broadcast_info(
                session,
                self.active_playlist_id,
                mode=self.active_playlist_mode,
            )
            if info is not None:
                playlist_ordered_ids = [tid for tid in pl_tids if tid in pool_by_id]
                if playlist_ordered_ids:
                    info["tracksCount"] = len(playlist_ordered_ids)
                    self._active_playlist_info = info
                else:
                    self.active_playlist_id = None
                    self._active_playlist_info = None
                    self._playlist_cursor_track_id = None
                    self._save_persisted_settings()
            else:
                self.active_playlist_id = None
                self._active_playlist_info = None
                self._playlist_cursor_track_id = None
                self._save_persisted_settings()

        if playlist_ordered_ids and self.active_playlist_mode == "sequential":
            start_idx = 0
            if self._playlist_cursor_track_id in playlist_ordered_ids:
                start_idx = (playlist_ordered_ids.index(self._playlist_cursor_track_id) + 1) % len(
                    playlist_ordered_ids
                )
            rotated = playlist_ordered_ids[start_idx:] + playlist_ordered_ids[:start_idx]
            for candidate_id in rotated[: min(8, len(rotated))]:
                candidate = pool_by_id[candidate_id]
                ok, mutated = await self._ensure_track_playable(session, candidate)
                if mutated:
                    catalog_mutated = True
                if ok:
                    chosen_track = candidate
                    if advance_cursor:
                        self._playlist_cursor_track_id = candidate.id
                    break
        else:
            source_ids = playlist_ordered_ids if playlist_ordered_ids else list(pool_by_id.keys())
            if not playlist_ordered_ids:
                night_state = self.get_night_mode_state()
                if night_state["isNight"]:
                    calm_ids = [tid for tid in source_ids if pool_by_id[tid].mood == "calm"]
                    if len(calm_ids) >= 3:
                        source_ids = calm_ids
                    else:
                        soft_ids = [
                            tid
                            for tid in source_ids
                            if pool_by_id[tid].mood in {"calm", "balanced"}
                        ]
                        if soft_ids:
                            source_ids = soft_ids
            tried: set[str] = set()
            for _ in range(min(8, len(source_ids))):
                remaining = [tid for tid in source_ids if tid not in tried]
                fresh_anime_pool = [
                    tid
                    for tid in remaining
                    if tid not in recent_ids and pool_by_id[tid].anime_id not in recent_anime_ids
                ]
                if fresh_anime_pool:
                    candidate_id = select_random_track_id(fresh_anime_pool, set(), current_id)
                else:
                    candidate_id = select_random_track_id(remaining, recent_ids, current_id)
                if not candidate_id:
                    break
                tried.add(candidate_id)
                candidate = pool_by_id[candidate_id]
                ok, mutated = await self._ensure_track_playable(session, candidate)
                if mutated:
                    catalog_mutated = True
                if ok:
                    chosen_track = candidate
                    if advance_cursor and playlist_ordered_ids:
                        self._playlist_cursor_track_id = candidate.id
                    break

        # Fallback to full catalog if active playlist failed to yield a playable track
        if chosen_track is None and playlist_ordered_ids:
            tried_fb: set[str] = set()
            for _ in range(min(8, len(pool))):
                remaining = [tid for tid in pool_by_id if tid not in tried_fb]
                candidate_id = select_random_track_id(remaining, recent_ids, current_id)
                if not candidate_id:
                    break
                tried_fb.add(candidate_id)
                candidate = pool_by_id[candidate_id]
                ok, mutated = await self._ensure_track_playable(session, candidate)
                if mutated:
                    catalog_mutated = True
                if ok:
                    chosen_track = candidate
                    break

        return chosen_track, catalog_mutated

    async def _prefetch_upcoming(self) -> None:
        broadcast_needed = False
        async with self._lock:
            if self.broadcast_paused or self.current is None:
                return
            async with self._session_factory() as session:
                queue_items = await self._load_sorted_queue(session)
                if queue_items:
                    self._clear_upcoming()
                    top_track = queue_items[0].track
                    if top_track and not top_track.audio_file_id and top_track.ytm_video_id:
                        self._ytm.schedule_prefetch(top_track.ytm_video_id)
                    return

                pool = await self._load_playable_pool(session)
                if not pool:
                    return
                chosen, mutated = await self._pick_auto_next_track(session, pool, advance_cursor=False)
                if mutated:
                    self.catalog_version += 1
                    await session.commit()
                if chosen is not None:
                    if not chosen.audio_file_id and chosen.ytm_video_id:
                        self._ytm.schedule_prefetch(chosen.ytm_video_id)
                    ser = serialize_track(chosen)
                    self._upcoming_track_id = chosen.id
                    self._upcoming_preview = self._build_upcoming_preview(ser, from_queue=False)
                    broadcast_needed = True

        if broadcast_needed:
            await self.broadcast_state()

    async def _cleanup_finished_order_chat_messages(self, session: AsyncSession) -> list[str]:
        """Remove chat order cards whose tracks are neither currently playing nor queued."""
        active_ids: set[str] = set()
        if self.current and self.current.get("id"):
            active_ids.add(str(self.current["id"]))
        queued_track_ids = (await session.execute(select(QueueItem.track_id))).scalars().all()
        for tid in queued_track_ids:
            if tid:
                active_ids.add(str(tid))
        return await delete_finished_order_chat_messages(session, active_track_ids=active_ids)

    async def _broadcast_chat_deletes(self, message_ids: list[str]) -> None:
        for mid in message_ids:
            await self.broadcast_chat_delete(mid)

    async def play_next(self) -> None:
        """Advance broadcast to the top queued item or a cooldown-respecting random track."""
        broadcast_needed = False
        deleted_order_msg_ids: list[str] = []
        async with self._lock:
            preselected_id = self._upcoming_track_id
            self._clear_upcoming()
            if self.broadcast_paused:
                self.current = None
                self._cancel_timers()
                return
            async with self._session_factory() as session:
                pool = await self._load_playable_pool(session)
                if not pool:
                    self.current = None
                    self._cancel_timers()
                    deleted_order_msg_ids = await self._cleanup_finished_order_chat_messages(session)
                    if deleted_order_msg_ids:
                        await session.commit()
                    broadcast_needed = True
                else:
                    queue_items = await self._load_sorted_queue(session)
                    chosen_track: Track | None = None
                    chosen_queue_item: QueueItem | None = None
                    catalog_mutated = False

                    # 1. Try queued tracks in priority order
                    for q_item in queue_items:
                        ok, mutated = await self._ensure_track_playable(session, q_item.track)
                        if mutated:
                            catalog_mutated = True
                        if ok:
                            chosen_track = q_item.track
                            chosen_queue_item = q_item
                            break
                        else:
                            # Unplayable track cannot remain stuck in queue
                            await session.delete(q_item)
                            await session.flush()

                    # 2. Reuse pre-selected upcoming track if still valid (matches client crossfade preload)
                    if chosen_track is None and preselected_id:
                        pool_by_id = {t.id: t for t in pool}
                        current_id = self.current["id"] if self.current else None
                        candidate = pool_by_id.get(preselected_id)
                        if candidate is not None and candidate.id != current_id:
                            ok, mutated = await self._ensure_track_playable(session, candidate)
                            if mutated:
                                catalog_mutated = True
                            if ok:
                                chosen_track = candidate
                                if self.active_playlist_id:
                                    self._playlist_cursor_track_id = candidate.id

                    # 3. Otherwise pick from active broadcast playlist (if set) or random catalog pool
                    if chosen_track is None:
                        chosen_track, auto_mutated = await self._pick_auto_next_track(
                            session, pool, advance_cursor=True
                        )
                        if auto_mutated:
                            catalog_mutated = True

                    if catalog_mutated:
                        self.catalog_version += 1

                    if chosen_track is None:
                        self.current = None
                        if self._started and not self.broadcast_paused:
                            logger.warning(
                                "No playable track resolved from non-empty pool (%d tracks); scheduling retry in 15s",
                                len(pool),
                            )
                            self._schedule_retry_timer(15.0)
                        else:
                            self._cancel_timers()
                        deleted_order_msg_ids = await self._cleanup_finished_order_chat_messages(session)
                        await session.commit()
                        broadcast_needed = True
                    else:
                        requested_by: str | None = None
                        requested_by_user_id: str | None = None
                        requested_by_username: str | None = None
                        requested_by_avatar: str | None = None
                        target: str | None = None
                        message: str | None = None
                        if chosen_queue_item is not None:
                            first_vote = min(chosen_queue_item.votes, key=lambda v: v.voted_at)
                            requested_by = first_vote.user.username if first_vote.user else first_vote.nick
                            requested_by_user_id = first_vote.user_id
                            requested_by_username = first_vote.user.username if first_vote.user else None
                            requested_by_avatar = first_vote.user.avatar if first_vote.user else None
                            target = chosen_queue_item.target
                            message = chosen_queue_item.message
                            await session.delete(chosen_queue_item)
                            await session.flush()

                        serialized = serialize_track(chosen_track)
                        now_sec = time.time()
                        now_ms = int(now_sec * 1000)
                        duration = normalize_playable_duration(serialized["duration"])

                        self.current = {
                            **serialized,
                            "duration": duration,
                            "startedAt": now_ms,
                            "requestedBy": requested_by,
                            "requestedByUserId": requested_by_user_id,
                            "requestedByUsername": requested_by_username,
                            "requestedByAvatar": requested_by_avatar,
                            "target": target,
                            "message": message,
                            "streamRevision": now_ms,
                        }
                        if self.cooldown_seconds > 0:
                            self._cooldowns[chosen_track.id] = {
                                "played_at": now_sec,
                                "expires_at": now_sec + self.cooldown_seconds,
                                "custom": False,
                            }
                        if self.anime_cooldown_seconds > 0 and chosen_track.anime_id:
                            self._anime_cooldowns[chosen_track.anime_id] = {
                                "played_at": now_sec,
                                "expires_at": now_sec + self.anime_cooldown_seconds,
                                "custom": False,
                            }
                        self._prune_cooldowns(now_sec)
                        self._prune_anime_cooldowns(now_sec)

                        play_entry = await record_play(
                            session,
                            track_data=serialized,
                            requested_by=requested_by,
                            requested_by_user_id=requested_by_user_id,
                        )
                        if requested_by is not None:
                            from backend.services.rewards import reward_referral_on_play
                            await reward_referral_on_play(session, requested_by_user_id)
                            self.current["playLogId"] = play_entry.id
                            await record_request_event(
                                session,
                                track_data=serialized,
                                nick=requested_by,
                                user_id=requested_by_user_id,
                                target=target,
                                message=message,
                                event_type="played",
                            )
                            listening_uids = {
                                str(meta["userId"])
                                for meta in self._clients.values()
                                if meta.get("listening") and meta.get("userId")
                            }
                            if listening_uids:
                                await record_user_listens(
                                    session,
                                    play_log_id=play_entry.id,
                                    user_ids=listening_uids,
                                    track_id=chosen_track.id,
                                    anime_id=chosen_track.anime_id,
                                )
                        else:
                            self.current["playLogId"] = None
                        deleted_order_msg_ids = await self._cleanup_finished_order_chat_messages(session)
                        pending_notifs: list[tuple[str, dict[str, Any]]] = []
                        from backend.services.notifications import create_notification

                        if requested_by_user_id:
                            n_play = await create_notification(
                                session,
                                user_id=requested_by_user_id,
                                kind="order_playing",
                                title="Твоє замовлення зараз в етері!",
                                body=f"{serialized['title']} — {serialized['artistDisplay']}",
                                link="/",
                            )
                            if n_play:
                                pending_notifs.append((requested_by_user_id, n_play))

                        remaining_q = await self._load_sorted_queue(session)
                        if remaining_q:
                            next_qi = remaining_q[0]
                            next_votes = list(next_qi.votes or [])
                            if next_votes:
                                next_first = min(next_votes, key=lambda v: v.voted_at)
                                if next_first.user_id and next_first.user_id != requested_by_user_id:
                                    next_title = next_qi.track.title if next_qi.track else ""
                                    if next_title:
                                        n_next = await create_notification(
                                            session,
                                            user_id=next_first.user_id,
                                            kind="order_next",
                                            title="Твій трек вийде в етер наступним!",
                                            body=next_title,
                                            link="/",
                                        )
                                        if n_next:
                                            pending_notifs.append((next_first.user_id, n_next))

                        await session.commit()

                        if self._started:
                            self._schedule_track_timers(duration)
                        broadcast_needed = True
                        logger.info(
                            "Now playing: %s — %s (%s, %.1fs, by=%s)",
                            serialized["title"],
                            serialized["artistDisplay"],
                            serialized["audioSource"],
                            duration,
                            requested_by or "random",
                        )

        if deleted_order_msg_ids:
            await self._broadcast_chat_deletes(deleted_order_msg_ids)
        if broadcast_needed:
            await self.broadcast_state()
        for uid, notif_payload in locals().get("pending_notifs", []):
            await self.send_to_user(uid, {"type": "notification", "notification": notif_payload})
            from backend.services.telegram import enqueue_telegram_notification

            enqueue_telegram_notification(uid, notif_payload)

    async def on_catalog_changed(self, reason: str = "") -> None:
        """Rebuild pool after catalog mutations, clean invalid queue entries, recover from silence."""
        should_advance = False
        deleted_order_msg_ids: list[str] = []
        async with self._lock:
            self.catalog_version += 1
            async with self._session_factory() as session:
                pool = await self._load_playable_pool(session)
                pool_ids = {t.id for t in pool}
                if self._upcoming_track_id and self._upcoming_track_id not in pool_ids:
                    self._clear_upcoming()

                # Clean orphaned / unplayable queue items
                q_items = (await session.execute(select(QueueItem))).scalars().all()
                for item in q_items:
                    if item.track_id not in pool_ids:
                        await session.delete(item)
                await session.flush()

                if self.current is not None:
                    cur_id = self.current["id"]
                    if cur_id not in pool_ids:
                        if self.broadcast_paused:
                            self.current = None
                            self._cancel_timers()
                        else:
                            should_advance = True
                    else:
                        # Refresh metadata snapshot of currently playing track
                        refreshed = await load_track_with_relations(session, cur_id)
                        if refreshed:
                            ser = serialize_track(refreshed)
                            self.current.update(ser)
                elif pool_ids and self._started and not self.broadcast_paused:
                    should_advance = True

                # Keep active thematic broadcast playlist metadata in sync with catalog pool
                if self.active_playlist_id:
                    info, pl_tids = await load_playlist_broadcast_info(
                        session,
                        self.active_playlist_id,
                        mode=self.active_playlist_mode,
                    )
                    playable_pl_ids = [tid for tid in pl_tids if tid in pool_ids] if info else []
                    if info and playable_pl_ids:
                        info["tracksCount"] = len(playable_pl_ids)
                        self._active_playlist_info = info
                    else:
                        self.active_playlist_id = None
                        self._active_playlist_info = None
                        self._playlist_cursor_track_id = None
                        self._save_persisted_settings()

                deleted_order_msg_ids = await self._cleanup_finished_order_chat_messages(session)
                await session.commit()

        logger.info("Catalog updated (v%s): %s", self.catalog_version, reason or "mutation")
        if deleted_order_msg_ids:
            await self._broadcast_chat_deletes(deleted_order_msg_ids)
        if should_advance:
            await self.play_next()
        else:
            await self.broadcast_state()

    async def hot_swap_track_version(self, track_id: str) -> None:
        """Immediately switch live broadcast to newly selected YTM version if track is playing."""
        swapped = False
        async with self._lock:
            self.catalog_version += 1
            if self.current and self.current["id"] == track_id and not self.current.get("audioFileId"):
                async with self._session_factory() as session:
                    refreshed = await load_track_with_relations(session, track_id)
                    if refreshed:
                        ser = serialize_track(refreshed)
                        now_ms = int(time.time() * 1000)
                        duration = normalize_playable_duration(ser["duration"])
                        self.current = {
                            **ser,
                            "duration": duration,
                            "startedAt": now_ms,
                            "requestedBy": self.current.get("requestedBy"),
                            "requestedByUserId": self.current.get("requestedByUserId"),
                            "requestedByUsername": self.current.get("requestedByUsername"),
                            "requestedByAvatar": self.current.get("requestedByAvatar"),
                            "target": self.current.get("target"),
                            "message": self.current.get("message"),
                            "playLogId": self.current.get("playLogId"),
                            "streamRevision": now_ms,
                        }
                        if self._started:
                            self._schedule_track_timers(duration)
                        swapped = True

        await self.broadcast_state()
        if swapped:
            await self.broadcast_event("Адміністратор оновив версію поточного треку")

    async def _prepare_guest_actor(
        self,
        session: AsyncSession,
        *,
        client_id: str,
        client_ip: str,
        requested_nick: str,
    ) -> tuple[GuestProfile, str, list[str], list[str], bool]:
        """Resolve GuestProfile and apply nick validation/update if guest supplied a new non-anonymous nick."""
        clean_req = clean_guest_nick_input(requested_nick)
        if not is_anonymous_nick(clean_req):
            try:
                res = await change_guest_nick(
                    session,
                    client_id=client_id,
                    client_ip=client_ip,
                    new_nick_raw=clean_req,
                )
            except GuestNickError as err:
                raise RadioError(err.message) from err
            return (
                res["guest"],
                res["displayNick"],
                res["clientIds"],
                res["updatedMessageIds"],
                bool(res["changed"]),
            )

        try:
            guest = await resolve_or_create_guest(
                session,
                client_id=client_id,
                client_ip=client_ip,
                candidate_nick=None,
            )
        except GuestNickError as err:
            raise RadioError(err.message) from err
        return guest, (guest.current_nick or "Анонім"), [client_id], [], False

    def _sync_guest_ws_meta(
        self,
        guest: GuestProfile,
        client_ids: list[str],
    ) -> bool:
        """Keep in-memory WS metadata in sync across all open guest tabs belonging to the same GuestProfile."""
        cid_set = set(client_ids)
        target_nick = guest.current_nick or ""
        target_hue = int(guest.avatar_hue) % 360
        room_changed = False
        for meta in self._clients.values():
            if meta.get("userId"):
                continue
            if meta.get("guestId") == guest.id or meta.get("clientId") in cid_set:
                if (
                    meta.get("guestId") != guest.id
                    or meta.get("nick") != target_nick
                    or meta.get("avatarHue") != target_hue
                ):
                    meta["guestId"] = guest.id
                    meta["nick"] = target_nick
                    meta["avatarHue"] = target_hue
                    room_changed = True
        return room_changed

    async def apply_guest_nick_change(
        self,
        *,
        client_id: str,
        client_ip: str,
        nick: str,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """Validate, persist, and broadcast a guest nickname change across room presence, chat, and queue."""
        async with self._session_factory() as session:
            res = await change_guest_nick(
                session,
                client_id=client_id,
                client_ip=client_ip,
                new_nick_raw=nick,
                now=now,
            )
            await session.commit()

        guest: GuestProfile = res["guest"]
        client_ids: list[str] = res["clientIds"]
        updated_msg_ids: list[str] = res["updatedMessageIds"]
        queue_updated: bool = bool(res["queueUpdated"])
        display_nick: str = res["displayNick"]

        room_changed = self._sync_guest_ws_meta(guest, client_ids)
        if room_changed:
            await self.broadcast_room_users()
        if updated_msg_ids:
            await self.broadcast_chat_nick_update(
                updated_msg_ids,
                display_nick,
                avatar_hue=int(guest.avatar_hue) % 360,
            )
        if queue_updated:
            await self.broadcast_state()

        return {
            "ok": True,
            "changed": bool(res["changed"]),
            "updatedMessageIds": updated_msg_ids,
            "guest": serialize_guest_brief(guest, now=now),
        }

    async def request_track(
        self,
        *,
        client_id: str,
        client_ip: str,
        track_id: str,
        nick: str,
        user_id: str | None = None,
        target: str | None = None,
        message: str | None = None,
        blossom: bool = False,
    ) -> dict[str, Any]:
        """Add a track request or vote to the queue following PROMPT.md section 3.1."""
        clean_nick = (nick or "").strip()[:30] or "Анонім"
        clean_target = (target or "").strip()[:30] or None
        clean_message = (message or "").strip()[:80] or None

        event_text = ""
        start_from_silence = False
        order_chat_msg: ChatMessage | None = None
        acting_guest: GuestProfile | None = None
        guest_client_ids: list[str] = []
        updated_guest_msg_ids: list[str] = []

        async with self._lock:
            async with self._session_factory() as session:
                acting_user: User | None = None
                if user_id:
                    acting_user = await session.get(User, user_id)
                    if acting_user is not None:
                        clean_nick = acting_user.username
                else:
                    (
                        acting_guest,
                        clean_nick,
                        guest_client_ids,
                        updated_guest_msg_ids,
                        _,
                    ) = await self._prepare_guest_actor(
                        session,
                        client_id=client_id,
                        client_ip=client_ip,
                        requested_nick=nick,
                    )

                if blossom and acting_user is None:
                    raise RadioError("Голоси з пелюстками доступні лише зареєстрованим користувачам")
                if blossom and int(acting_user.blossom_balance or 0) < 1:
                    raise RadioError("Недостатньо пелюсток")
                from backend.services.rewards import add_ledger, vote_weight
                frozen_weight = vote_weight(acting_user) + (99 if blossom else 0)

                track = await load_track_with_relations(session, track_id)
                if not track:
                    raise RadioError("Трек не знайдено в каталозі")
                if track.is_banned:
                    if track.banned_reason:
                        raise RadioError(f"Цей трек заблоковано: {track.banned_reason}")
                    raise RadioError("Цей трек заблоковано адміністратором")

                night_state = self.get_night_mode_state()
                if (
                    night_state["phase"] == "deep_night"
                    and track.mood in night_state["restrictedMoods"]
                ):
                    joke = random.choice(DEEP_NIGHT_JOKES).format(until=night_state["deepNightUntil"])
                    raise RadioError(joke)

                if self.current and self.current["id"] == track_id:
                    raise RadioError("Ця пісня зараз грає")

                rem_cd = self.get_cooldown_remaining(track_id)
                if rem_cd > 0:
                    mins, secs = divmod(rem_cd, 60)
                    raise RadioError(f"Ця пісня вже грала нещодавно. Зачекайте {mins}:{secs:02d}.")

                vote_filter = (
                    or_(QueueVote.client_id == client_id, QueueVote.user_id == acting_user.id)
                    if acting_user is not None
                    else QueueVote.client_id == client_id
                )
                existing_client_vote = (
                    await session.execute(select(QueueVote).where(vote_filter))
                ).scalar_one_or_none()
                if existing_client_vote is not None:
                    raise RadioError("Ви вже віддали голос. Дочекайтесь відтворення вашої пісні.")

                if client_ip and client_ip not in {"unknown", "127.0.0.1", "::1"}:
                    ip_votes = (
                        await session.execute(
                            select(QueueVote.id).where(QueueVote.client_ip == client_ip)
                        )
                    ).scalars().all()
                    if len(ip_votes) >= MAX_ACTIVE_VOTES_PER_IP:
                        raise RadioError("Занадто багато активних голосів з вашої мережі. Зачекайте.")

                existing_item = (
                    await session.execute(
                        select(QueueItem)
                        .where(QueueItem.track_id == track_id)
                        .options(selectinload(QueueItem.votes))
                    )
                ).scalar_one_or_none()

                if existing_item is None:
                    rem_anime = self.get_anime_cooldown_remaining(track.anime_id)
                    if rem_anime > 0:
                        mins, secs = divmod(rem_anime, 60)
                        raise RadioError(
                            f"Трек із цього тайтлу вже грав нещодавно. Зачекайте {mins}:{secs:02d}."
                        )

                if existing_item is None:
                    # First time this track enters queue — ensure it can actually play (auto-resolve YTM!)
                    ok, mutated = await self._ensure_track_playable(session, track)
                    if mutated:
                        self.catalog_version += 1
                    if not ok:
                        await session.commit()
                        raise RadioError(
                            "Не вдалося знайти цю пісню на YouTube Music. Ви можете запропонувати її файл у розділі «Запити»."
                        )

                    q_item = QueueItem(
                        track_id=track.id,
                        target=clean_target,
                        message=clean_message,
                    )
                    session.add(q_item)
                    await session.flush()
                    session.add(
                        QueueVote(
                            queue_item_id=q_item.id,
                            client_id=client_id,
                            user_id=acting_user.id if acting_user else None,
                            client_ip=client_ip,
                            nick=clean_nick,
                            weight=frozen_weight,
                            is_blossom=blossom,
                        )
                    )
                    await session.flush()
                    serialized = serialize_track(track)
                    event_text = f"@{clean_nick} замовив «{serialized['title']}»"

                    sorted_q = await self._load_sorted_queue(session)
                    initial_pos = next(
                        (idx + 1 for idx, qi in enumerate(sorted_q) if qi.track_id == track.id),
                        len(sorted_q) or 1,
                    )
                    order_chat_msg = await create_order_chat_message(
                        session,
                        client_id=client_id,
                        user=acting_user,
                        guest=acting_guest,
                        nick=clean_nick,
                        track_data=serialized,
                        target=clean_target,
                        message=clean_message,
                        queue_position=initial_pos,
                        votes_count=frozen_weight,
                    )
                else:
                    # Additional vote keeps first requester's dedication intact
                    session.add(
                        QueueVote(
                            queue_item_id=existing_item.id,
                            client_id=client_id,
                            user_id=acting_user.id if acting_user else None,
                            client_ip=client_ip,
                            nick=clean_nick,
                            weight=frozen_weight,
                            is_blossom=blossom,
                        )
                    )
                    serialized = serialize_track(track)
                    event_text = f"@{clean_nick} підтримав «{serialized['title']}»"

                if blossom and acting_user is not None:
                    await add_ledger(session, acting_user, "blossom_spend", blossom_delta=-1, note=serialized["title"])

                is_own_order = existing_item is None
                if existing_item is not None and existing_item.votes:
                    first_vote = min(existing_item.votes, key=lambda v: v.voted_at)
                    if acting_user is not None and first_vote.user_id == acting_user.id:
                        is_own_order = True
                    elif acting_user is None and first_vote.client_id == client_id:
                        is_own_order = True

                await record_request_event(
                    session,
                    track_data=serialized,
                    nick=clean_nick,
                    user_id=acting_user.id if acting_user else None,
                    target=clean_target if existing_item is None else None,
                    message=clean_message if existing_item is None else None,
                    event_type="order" if is_own_order else "vote",
                )
                dedication_notif: tuple[str, dict[str, Any]] | None = None
                if existing_item is None and clean_target:
                    target_norm = clean_target.strip().lower()
                    target_user = (
                        await session.execute(select(User).where(User.username_normalized == target_norm))
                    ).scalar_one_or_none()
                    if target_user is not None and (acting_user is None or target_user.id != acting_user.id):
                        from backend.services.notifications import create_notification

                        ded_body = (
                            f"{serialized['title']} — {clean_message}"
                            if clean_message
                            else f"{serialized['title']} — {serialized['artistDisplay']}"
                        )
                        n_ded = await create_notification(
                            session,
                            user_id=target_user.id,
                            kind="dedication",
                            title=f"{clean_nick} присвятив(ла) тобі трек 💌",
                            body=ded_body,
                            link=f"/u/{target_user.username}",
                            actor_username=clean_nick,
                            actor_avatar=acting_user.avatar if acting_user else None,
                        )
                        if n_ded:
                            dedication_notif = (target_user.id, n_ded)

                await session.commit()

                if self.current is None and self._started and not self.broadcast_paused:
                    start_from_silence = True

        if acting_guest is not None:
            if self._sync_guest_ws_meta(acting_guest, guest_client_ids):
                await self.broadcast_room_users()
            if updated_guest_msg_ids:
                await self.broadcast_chat_nick_update(
                    updated_guest_msg_ids,
                    clean_nick,
                    avatar_hue=int(acting_guest.avatar_hue) % 360,
                )

        if start_from_silence:
            await self.play_next()
        else:
            await self.broadcast_state()

        if order_chat_msg is not None:
            await self.broadcast_chat_message(order_chat_msg)

        if event_text:
            await self.broadcast_event(event_text)
        if locals().get("dedication_notif"):
            d_uid, d_payload = dedication_notif
            await self.send_to_user(d_uid, {"type": "notification", "notification": d_payload})
            from backend.services.telegram import enqueue_telegram_notification

            enqueue_telegram_notification(d_uid, d_payload)
        return {"ok": True, "message": event_text}

    async def unvote(self, *, client_id: str, user_id: str | None = None) -> dict[str, Any]:
        """Remove active vote for client_id/user_id; remove QueueItem if 0 votes remain."""
        changed = False
        deleted_order_msg_ids: list[str] = []
        async with self._lock:
            async with self._session_factory() as session:
                vote_filter = (
                    or_(QueueVote.client_id == client_id, QueueVote.user_id == user_id)
                    if user_id
                    else QueueVote.client_id == client_id
                )
                vote = (await session.execute(select(QueueVote).where(vote_filter))).scalar_one_or_none()
                if vote is None:
                    raise RadioError("У вас немає активного голосу в черзі")

                item_id = vote.queue_item_id
                track_id = (
                    await session.execute(select(QueueItem.track_id).where(QueueItem.id == item_id))
                ).scalar_one_or_none()
                vote_user_id = vote.user_id
                vote_nick = vote.nick
                was_blossom = bool(vote.is_blossom)
                await session.delete(vote)
                await session.flush()

                if was_blossom and vote_user_id:
                    user = await session.get(User, vote_user_id)
                    if user:
                        from backend.services.rewards import add_ledger
                        await add_ledger(session, user, "blossom_refund", blossom_delta=1, note="Відкликано заявку")

                await remove_pending_vote_request_log(
                    session,
                    track_id=track_id,
                    user_id=vote_user_id,
                    nick=vote_nick,
                )

                remaining = (
                    await session.execute(
                        select(QueueVote.id).where(QueueVote.queue_item_id == item_id)
                    )
                ).scalars().all()
                if not remaining:
                    await session.execute(delete(QueueItem).where(QueueItem.id == item_id))
                    await session.flush()
                    deleted_order_msg_ids = await self._cleanup_finished_order_chat_messages(session)
                await session.commit()
                changed = True

        if deleted_order_msg_ids:
            await self._broadcast_chat_deletes(deleted_order_msg_ids)
        if changed:
            await self.broadcast_state()
        return {"ok": True}

    async def reset_statistics(self) -> dict[str, int]:
        """Clear all accumulated order, play, and listening statistics (admin action)."""
        async with self._lock:
            async with self._session_factory() as session:
                counts = await reset_all_stats(session)
                await session.commit()
            if self.current is not None:
                self.current["playLogId"] = None

        await self.broadcast_state()
        await self.broadcast_event("Адміністратор скинув статистику етеру")
        return counts

    async def pause_broadcast(self) -> bool:
        """Pause live broadcast playback while keeping queue orders open."""
        deleted_order_msg_ids: list[str] = []
        async with self._lock:
            was_paused = self.broadcast_paused
            self.broadcast_paused = True
            self.current = None
            self._clear_upcoming()
            self._cancel_timers()
            async with self._session_factory() as session:
                deleted_order_msg_ids = await self._cleanup_finished_order_chat_messages(session)
                if deleted_order_msg_ids:
                    await session.commit()

        if deleted_order_msg_ids:
            await self._broadcast_chat_deletes(deleted_order_msg_ids)
        await self.broadcast_state()
        if not was_paused:
            await self.broadcast_event("Адміністратор зупинив етер. Черга замовлень відкрита!")
        return True

    async def resume_broadcast(self) -> bool:
        """Resume live broadcast playback from queue or random pool."""
        async with self._lock:
            was_paused = self.broadcast_paused
            self.broadcast_paused = False
            needs_play = self.current is None

        if needs_play:
            await self.play_next()
        else:
            await self.broadcast_state()
        if was_paused:
            await self.broadcast_event("Адміністратор відновив етер!")
        return False

    async def build_state_payload(
        self,
        client_id: str | None = None,
        user_id: str | None = None,
    ) -> dict[str, Any]:
        """Build complete state message personalized ONLY by isMine (never exposes other clientIds/IPs)."""
        snapshot = await self._build_state_snapshot()
        return snapshot.for_listener(client_id, user_id)

    async def _build_state_snapshot(self) -> _StateSnapshot:
        now_ms = int(time.time() * 1000)
        current_out = None
        if self.current is not None:
            elapsed = max(0.0, (now_ms - int(self.current["startedAt"])) / 1000.0)
            current_out = {k: v for k, v in self.current.items() if k != "playLogId"}
            current_out["elapsed"] = round(elapsed, 2)

        async with self._session_factory() as session:
            stats_summary = await get_state_stats_summary(session)
            queue_items = await self._load_sorted_queue(session)

        snapshot = _StateSnapshot(payload={})
        queue_out = []
        for row, item in enumerate(queue_items):
            ser = serialize_track(item.track)
            ordered_votes = sorted(item.votes, key=lambda v: v.voted_at)
            for index, vote in enumerate(ordered_votes):
                if vote.client_id:
                    snapshot.by_client.setdefault(vote.client_id, []).append((row, index))
                if vote.user_id:
                    snapshot.by_user.setdefault(vote.user_id, []).append((row, index))
            first_vote = ordered_votes[0] if ordered_votes else None
            first_user = first_vote.user if first_vote else None
            queue_out.append(
                {
                    **ser,
                    "queueItemId": item.id,
                    "target": item.target,
                    "message": item.message,
                    "votes": [
                        {
                            "nick": v.user.username if v.user else v.nick,
                            "username": v.user.username if v.user else None,
                            "isMine": False,
                            "weight": int(v.weight or 1),
                            "isBlossom": bool(v.is_blossom),
                        }
                        for v in ordered_votes
                    ],
                    "votesCount": sum(int(v.weight or 1) for v in ordered_votes),
                    "votersCount": len(ordered_votes),
                    "blossomBoosters": [v.user.username if v.user else v.nick for v in ordered_votes if v.is_blossom],
                    "requestedBy": (
                        first_user.username
                        if first_user
                        else (first_vote.nick if first_vote else "Анонім")
                    ),
                    "requestedByUsername": first_user.username if first_user else None,
                    "requestedByAvatar": first_user.avatar if first_user else None,
                }
            )

        cooldown_map = self.get_cooldown_map(now_ms / 1000.0)
        anime_cooldown_map = self.get_anime_cooldown_map(now_ms / 1000.0)
        upcoming_out: dict[str, Any] | None = None
        if not self.broadcast_paused and current_out is not None:
            if queue_out:
                upcoming_out = self._build_upcoming_preview(queue_out[0], from_queue=True)
            elif self._upcoming_preview and self._upcoming_preview.get("id") != current_out.get("id"):
                upcoming_out = self._upcoming_preview
        snapshot.payload = {
            "type": "state",
            "serverTime": now_ms,
            "broadcastPaused": self.broadcast_paused,
            "betaFreeBlossom": self.beta_free_blossom,
            "holidayTimerStyle": self.holiday_timer_style,
            "holidayTimer": self.get_holiday_timer_config(),
            "current": current_out,
            "upcoming": upcoming_out,
            "queue": queue_out,
            "cooldownTrackIds": list(cooldown_map.keys()),
            "cooldowns": cooldown_map,
            "cooldownSeconds": self.cooldown_seconds,
            "animeCooldowns": anime_cooldown_map,
            "animeCooldownSeconds": self.anime_cooldown_seconds,
            "stats": stats_summary,
            "catalogVersion": self.catalog_version,
            "listenersCount": self.listeners_count,
            "activePlaylist": self._active_playlist_info,
            "nightMode": self.get_night_mode_state(),
            "liveReactions": self.build_live_reactions_payload(),
        }
        raw_reactions: dict[str, set[str]] = getattr(self, "_live_track_reactions", {})
        if raw_reactions:
            snapshot.reactions_by_emoji = {
                em: frozenset(voters) for em, voters in raw_reactions.items() if voters
            }
        return snapshot

    @staticmethod
    def _guest_public_key(client_id: str) -> str:
        digest = hashlib.sha256(client_id.encode("utf-8")).hexdigest()[:10]
        return f"g:{digest}"

    def build_room_users_payload(
        self,
        *,
        client_id: str | None = None,
        user_id: str | None = None,
        guest_id: str | None = None,
    ) -> dict[str, Any]:
        """Build deduplicated list of online users in the room (never leaks raw clientIds/IPs)."""
        named: dict[str, dict[str, Any]] = {}
        anon_keys: set[str] = set()

        for meta in self._clients.values():
            uid = meta.get("userId")
            gid = meta.get("guestId")
            cid = str(meta.get("clientId") or "")
            listening = bool(meta.get("listening"))
            if uid:
                key = f"u:{uid}"
                is_self = bool(user_id and uid == user_id)
                username = str(meta.get("username") or meta.get("nick") or "").strip()
                if not username:
                    anon_keys.add(key)
                    continue
                entry = named.get(key)
                if entry is None:
                    named[key] = {
                        "key": key,
                        "nick": username,
                        "username": username,
                        "avatar": meta.get("avatar"),
                        "avatarHue": None,
                        "role": meta.get("role") or "user",
                        "listening": listening,
                        "isSelf": is_self,
                    }
                else:
                    entry["listening"] = bool(entry["listening"] or listening)
                    entry["isSelf"] = bool(entry["isSelf"] or is_self)
            else:
                guest_nick = str(meta.get("nick") or "").strip()
                identity_seed = str(gid or cid)
                if is_anonymous_nick(guest_nick):
                    anon_keys.add(f"g:{identity_seed}")
                    continue
                pub_key = self._guest_public_key(identity_seed)
                is_self = bool(
                    (guest_id and gid and gid == guest_id)
                    or (client_id and cid == client_id)
                )
                entry = named.get(pub_key)
                if entry is None:
                    named[pub_key] = {
                        "key": pub_key,
                        "nick": guest_nick,
                        "username": None,
                        "avatar": None,
                        "avatarHue": meta.get("avatarHue"),
                        "role": "guest",
                        "listening": listening,
                        "isSelf": is_self,
                    }
                else:
                    entry["listening"] = bool(entry["listening"] or listening)
                    entry["isSelf"] = bool(entry["isSelf"] or is_self)
                    entry["nick"] = guest_nick
                    if meta.get("avatarHue") is not None:
                        entry["avatarHue"] = meta.get("avatarHue")

        role_rank = {"admin": 0, "user": 1, "guest": 2}
        users_list = sorted(
            named.values(),
            key=lambda u: (
                0 if u["listening"] else 1,
                role_rank.get(str(u["role"]), 2),
                str(u["nick"]).casefold(),
            ),
        )
        return {
            "type": "room_users",
            "users": users_list,
            "anonymousCount": len(anon_keys),
            "listenersCount": self.listeners_count,
        }

    async def get_chat_history_payload(
        self,
        *,
        client_id: str | None = None,
        user_id: str | None = None,
        guest_id: str | None = None,
        limit: int = CHAT_HISTORY_LIMIT,
    ) -> dict[str, Any]:
        resolved_guest_id = guest_id
        async with self._session_factory() as session:
            deleted_ids = await self._cleanup_finished_order_chat_messages(session)
            if deleted_ids:
                await session.commit()
            if not user_id and not resolved_guest_id and client_id:
                resolved_guest_id = await get_guest_id_for_client(session, client_id)
            rows = await load_recent_chat_messages(session, limit=limit)
            pinned_row = await load_pinned_chat_message(session)
        room = self.build_room_users_payload(
            client_id=client_id,
            user_id=user_id,
            guest_id=resolved_guest_id,
        )
        return {
            "type": "chat_history",
            "messages": [
                serialize_chat_message(
                    row,
                    client_id=client_id,
                    user_id=user_id,
                    guest_id=resolved_guest_id,
                )
                for row in rows
            ],
            "pinnedMessage": (
                serialize_chat_message(
                    pinned_row,
                    client_id=client_id,
                    user_id=user_id,
                    guest_id=resolved_guest_id,
                )
                if pinned_row is not None
                else None
            ),
            "roomUsers": room["users"],
            "anonymousCount": room["anonymousCount"],
            "listenersCount": room["listenersCount"],
        }

    async def send_chat_message(
        self,
        *,
        client_id: str,
        client_ip: str,
        text: str,
        nick: str = "",
        user_id: str | None = None,
    ) -> dict[str, Any]:
        """Validate, persist, and broadcast a user chat message with room @mentions."""
        if not rate_limiter.check(f"chat:cid:{client_id}", 6, 10.0) or not rate_limiter.check(
            f"chat:ip:{client_ip}", 15, 10.0
        ):
            raise RadioError("Занадто багато повідомлень. Зачекайте кілька секунд.")

        clean_text = sanitize_chat_text(text)
        if not clean_text:
            raise RadioError("Повідомлення не може бути порожнім")

        clean_nick = (nick or "").strip()[:30] or "Анонім"
        acting_guest: GuestProfile | None = None
        guest_client_ids: list[str] = []
        updated_guest_msg_ids: list[str] = []

        async with self._session_factory() as session:
            acting_user: User | None = None
            if user_id:
                acting_user = await session.get(User, user_id)
                if acting_user is not None:
                    clean_nick = acting_user.username
            else:
                (
                    acting_guest,
                    clean_nick,
                    guest_client_ids,
                    updated_guest_msg_ids,
                    _,
                ) = await self._prepare_guest_actor(
                    session,
                    client_id=client_id,
                    client_ip=client_ip,
                    requested_nick=nick,
                )

            room_users = self.build_room_users_payload()["users"]
            registered_users = (
                await load_registered_mention_users(session, include_profile=False)
                if "@" in clean_text
                else None
            )
            mentions = extract_room_mentions(
                clean_text,
                room_users,
                registered_users=registered_users,
            )
            msg = await create_text_chat_message(
                session,
                client_id=client_id,
                user=acting_user,
                guest=acting_guest,
                nick=clean_nick,
                text=clean_text,
                mentions=mentions,
            )
            mention_notifs: list[tuple[str, dict[str, Any]]] = []
            if mentions:
                from backend.services.notifications import create_notification

                notified_uids: set[str] = set()
                for m in mentions:
                    m_uid = str(m.get("userId") or "").strip()
                    if not m_uid or m_uid == str(user_id or "") or m_uid in notified_uids:
                        continue
                    notified_uids.add(m_uid)
                    n_m = await create_notification(
                        session,
                        user_id=m_uid,
                        kind="chat_mention",
                        title=f"{clean_nick} згадав(ла) тебе в чаті",
                        body=clean_text[:140],
                        link="/chat",
                        actor_username=clean_nick,
                        actor_avatar=acting_user.avatar if acting_user else None,
                    )
                    if n_m:
                        mention_notifs.append((m_uid, n_m))

            await session.commit()

        if acting_guest is not None:
            if self._sync_guest_ws_meta(acting_guest, guest_client_ids):
                await self.broadcast_room_users()
            if updated_guest_msg_ids:
                await self.broadcast_chat_nick_update(
                    updated_guest_msg_ids,
                    clean_nick,
                    avatar_hue=int(acting_guest.avatar_hue) % 360,
                )

        await self.broadcast_chat_message(msg)
        for m_uid, m_payload in locals().get("mention_notifs", []):
            await self.send_to_user(m_uid, {"type": "notification", "notification": m_payload})
            from backend.services.telegram import enqueue_telegram_notification

            enqueue_telegram_notification(m_uid, m_payload)
        return {
            "ok": True,
            "message": serialize_chat_message(
                msg,
                client_id=client_id,
                user_id=user_id,
                guest_id=acting_guest.id if acting_guest else None,
            ),
        }

    async def share_playlist_to_chat(
        self,
        *,
        playlist_summary: dict[str, Any],
        client_id: str,
        client_ip: str,
        nick: str = "",
        user_id: str | None = None,
        comment: str = "",
    ) -> dict[str, Any]:
        """Post a rich playlist card into room chat and broadcast to all WS clients."""
        if not rate_limiter.check(f"chat:cid:{client_id}", 6, 10.0) or not rate_limiter.check(
            f"chat:ip:{client_ip}", 15, 10.0
        ):
            raise RadioError("Занадто багато повідомлень. Зачекайте кілька секунд.")

        clean_nick = (nick or "").strip()[:30] or "Анонім"
        acting_guest: GuestProfile | None = None
        guest_client_ids: list[str] = []
        updated_guest_msg_ids: list[str] = []

        async with self._session_factory() as session:
            acting_user: User | None = None
            if user_id:
                acting_user = await session.get(User, user_id)
                if acting_user is not None:
                    clean_nick = acting_user.username
            else:
                (
                    acting_guest,
                    clean_nick,
                    guest_client_ids,
                    updated_guest_msg_ids,
                    _,
                ) = await self._prepare_guest_actor(
                    session,
                    client_id=client_id,
                    client_ip=client_ip,
                    requested_nick=nick,
                )

            msg = await create_playlist_chat_message(
                session,
                client_id=client_id,
                user=acting_user,
                guest=acting_guest,
                nick=clean_nick,
                playlist_summary=playlist_summary,
                comment=comment,
            )
            await session.commit()

        if acting_guest is not None:
            if self._sync_guest_ws_meta(acting_guest, guest_client_ids):
                await self.broadcast_room_users()
            if updated_guest_msg_ids:
                await self.broadcast_chat_nick_update(
                    updated_guest_msg_ids,
                    clean_nick,
                    avatar_hue=int(acting_guest.avatar_hue) % 360,
                )

        await self.broadcast_chat_message(msg)
        return {
            "ok": True,
            "message": serialize_chat_message(
                msg,
                client_id=client_id,
                user_id=user_id,
                guest_id=acting_guest.id if acting_guest else None,
            ),
        }

    async def delete_chat_message(
        self,
        *,
        message_id: str,
        client_id: str | None = None,
        user_id: str | None = None,
        guest_id: str | None = None,
        is_admin: bool = False,
    ) -> bool:
        clean_id = str(message_id or "").strip()
        if not clean_id:
            raise RadioError("Не вказано повідомлення")
        async with self._session_factory() as session:
            msg = await session.get(ChatMessage, clean_id)
            if msg is None:
                raise RadioError("Повідомлення не знайдено")
            resolved_gid = guest_id
            if not user_id and not resolved_gid and client_id:
                resolved_gid = await get_guest_id_for_client(session, client_id)
            is_author = bool(
                (client_id and msg.client_id and msg.client_id == client_id)
                or (user_id and msg.user_id and msg.user_id == user_id)
                or (resolved_gid and msg.guest_id and msg.guest_id == resolved_gid)
            )
            if not is_admin and not is_author:
                raise RadioError("Немає прав на видалення цього повідомлення")
            was_pinned = bool(msg.is_pinned)
            await delete_chat_message_by_id(session, clean_id)
            await session.commit()

        await self.broadcast_chat_delete(clean_id)
        if was_pinned:
            await self.broadcast_chat_pinned(None)
        return True

    async def react_chat_message(
        self,
        *,
        message_id: str,
        emoji: str,
        client_id: str,
        user_id: str | None = None,
        nick: str | None = None,
    ) -> dict[str, Any]:
        clean_id = str(message_id or "").strip()
        clean_emoji = str(emoji or "").strip()
        if not clean_id:
            raise RadioError("Не вказано повідомлення")
        if clean_emoji not in CHAT_REACTION_EMOJI_SET:
            raise RadioError("Непідтримувана реакція")
        r_key = make_reactor_key(user_id=user_id, client_id=client_id)
        if not r_key:
            raise RadioError("Не вдалося визначити учасника")

        async with self._session_factory() as session:
            msg = await session.get(ChatMessage, clean_id)
            if msg is None:
                raise RadioError("Повідомлення не знайдено")
            display_nick = (nick or "Анонім").strip()[:30] or "Анонім"
            if user_id:
                u = await session.get(User, user_id)
                if u is not None:
                    display_nick = u.username
            reactions = await toggle_chat_message_reaction(
                session,
                message_id=clean_id,
                emoji=clean_emoji,
                reactor_key=r_key,
                reactor_nick=display_nick,
                user_id=user_id,
            )
            await session.commit()

        await self.broadcast_chat_reactions(clean_id, reactions)
        return {
            "ok": True,
            "id": clean_id,
            "reactions": serialize_chat_reactions(reactions, reactor_key=r_key),
        }

    async def pin_chat_message(
        self,
        *,
        message_id: str,
        pinned: bool,
        is_admin: bool = False,
    ) -> dict[str, Any]:
        if not is_admin:
            raise RadioError("Закріплювати повідомлення можуть лише адміністратори")
        clean_id = str(message_id or "").strip()
        if not clean_id:
            raise RadioError("Не вказано повідомлення")
        async with self._session_factory() as session:
            msg = await session.get(ChatMessage, clean_id)
            if msg is None:
                raise RadioError("Повідомлення не знайдено")
            pinned_msg = await set_chat_message_pinned(session, message_id=clean_id, pinned=bool(pinned))
            await session.commit()

        serialized = serialize_chat_message(pinned_msg) if pinned_msg is not None else None
        await self.broadcast_chat_pinned(serialized)
        return {"ok": True, "pinnedMessage": serialized}

    async def refresh_user_room_profile(
        self,
        user_id: str,
        *,
        username: str | None = None,
        avatar: str | None = None,
        role: str | None = None,
    ) -> None:
        """Sync updated username/avatar/role into live room presence without forcing WS reconnect."""
        changed = False
        for meta in self._clients.values():
            if meta.get("userId") != user_id:
                continue
            if username is not None and meta.get("username") != username:
                meta["username"] = username
                meta["nick"] = username
                changed = True
            if meta.get("avatar") != avatar:
                meta["avatar"] = avatar
                changed = True
            if role is not None and meta.get("role") != role:
                meta["role"] = role
                meta["isAdmin"] = role == "admin"
                changed = True
        if changed:
            await self.broadcast_room_users()

    async def _send_ws(self, ws: WebSocket, payload: dict[str, Any]) -> bool:
        meta = self._clients.get(ws)
        if meta is None:
            return False
        lock = meta.get("_send_lock")
        if lock is None:
            lock = meta["_send_lock"] = asyncio.Lock()
        async with lock:
            if self._clients.get(ws) is not meta:
                return False
            try:
                await asyncio.wait_for(ws.send_json(payload), timeout=WS_SEND_TIMEOUT)
                return True
            except Exception:
                if self._clients.pop(ws, None) is meta:
                    # Preserve presence cleanup for the endpoint's finally block.
                    self._evicted_users[ws] = meta.get("userId")
                try:
                    await asyncio.wait_for(ws.close(), timeout=0.25)
                except Exception:
                    pass
                return False

    async def _fanout(
        self,
        make_payload: Callable[[dict[str, Any]], dict[str, Any]],
        *,
        user_id: str | None = None,
    ) -> int:
        """Deliver concurrently across sockets and in order on each socket."""
        async def deliver(ws, meta):
            try:
                payload = make_payload(meta)
            except Exception:
                logger.exception("Failed to prepare WebSocket message")
                return False
            return await self._send_ws(ws, payload)

        return sum(await asyncio.gather(*(
            deliver(ws, meta) for ws, meta in list(self._clients.items())
            if user_id is None or str(meta.get("userId") or "") == user_id
        )))

    async def broadcast_room_users(self) -> None:
        if not self._clients:
            return
        # Build & sort base room users list ONCE, then personalize only isSelf per recipient
        base = self.build_room_users_payload()
        base_users = base["users"]
        anon_count = base["anonymousCount"]
        listeners = base["listenersCount"]

        def personalize(meta):
            uid = meta.get("userId")
            gid = meta.get("guestId")
            self_key = f"u:{uid}" if uid else self._guest_public_key(str(gid or meta.get("clientId") or ""))
            return {
                "type": "room_users",
                "users": [{**u, "isSelf": u["key"] == self_key} for u in base_users],
                "anonymousCount": anon_count,
                "listenersCount": listeners,
            }

        await self._fanout(personalize)

    async def send_to_user(self, user_id: str, payload: dict[str, Any]) -> int:
        """Send a JSON event to all active WebSocket connections belonging to user_id."""
        if not self._clients or not user_id:
            return 0
        target_uid = str(user_id)
        return await self._fanout(lambda _: payload, user_id=target_uid)

    async def broadcast_chat_message(self, msg: ChatMessage) -> None:
        if not self._clients:
            return
        # Serialize JSON payload ONCE, then personalize only isMine per recipient
        base_msg = serialize_chat_message(msg)

        def personalize(meta):
            mine = any(key and key == owner for key, owner in (
                (meta.get("clientId"), msg.client_id),
                (meta.get("userId"), msg.user_id),
                (meta.get("guestId"), msg.guest_id),
            ))
            return {"type": "chat_message", "message": {**base_msg, "isMine": mine}}

        await self._fanout(personalize)

    async def broadcast_chat_nick_update(
        self,
        message_ids: list[str],
        nick: str,
        *,
        avatar_hue: int | None = None,
    ) -> None:
        if not self._clients or not message_ids:
            return
        payload: dict[str, Any] = {
            "type": "chat_nick_update",
            "messageIds": list(message_ids),
            "nick": nick,
        }
        if avatar_hue is not None:
            payload["avatarHue"] = int(avatar_hue) % 360
        await self._fanout(lambda _: payload)

    async def broadcast_chat_delete(self, message_id: str) -> None:
        if not self._clients:
            return
        payload = {"type": "chat_delete", "id": message_id}
        await self._fanout(lambda _: payload)

    async def broadcast_chat_reactions(self, message_id: str, reactions: list[Any]) -> None:
        if not self._clients:
            return
        await self._fanout(
            lambda meta: {
                "type": "chat_reactions",
                "id": message_id,
                "reactions": serialize_chat_reactions(
                    reactions,
                    reactor_key=make_reactor_key(
                        user_id=meta.get("userId"),
                        client_id=meta.get("clientId"),
                    ),
                ),
            }
        )

    def _sync_live_reactions_track(self) -> str:
        cur = self.current
        key = f"{cur.get('id') or ''}:{cur.get('startedAt') or ''}" if cur else ""
        if getattr(self, "_live_track_key", None) != key:
            self._live_track_key = key
            self._live_track_reactions: dict[str, set[str]] = {}
        return key

    def build_live_reactions_payload(self, *, reactor_key: str | None = None) -> dict[str, Any]:
        self._sync_live_reactions_track()
        cur = self.current
        track_id = str(cur.get("id") or "") if cur else ""
        store_map: dict[str, set[str]] = getattr(self, "_live_track_reactions", {})
        counts: dict[str, int] = {}
        mine: list[str] = []
        for em in LIVE_REACTION_EMOJIS:
            voters = store_map.get(em)
            if voters:
                counts[em] = len(voters)
                if reactor_key and reactor_key in voters:
                    mine.append(em)
        return {"trackId": track_id, "counts": counts, "mine": mine}

    async def broadcast_live_reaction(
        self,
        *,
        client_id: str,
        emoji: str,
        user_id: str | None = None,
        nick: str | None = None,
    ) -> dict[str, Any] | None:
        clean_emoji = str(emoji or "").strip()
        if clean_emoji not in LIVE_REACTION_EMOJI_SET:
            raise RadioError("Непідтримувана жива реакція")
        if not self.current:
            return None
        r_key = make_reactor_key(user_id=user_id, client_id=client_id)
        if not r_key:
            return None

        self._sync_live_reactions_track()
        now = time.monotonic()
        if not hasattr(self, "_live_reaction_last_ts"):
            self._live_reaction_last_ts: dict[str, float] = {}
        last_ts = self._live_reaction_last_ts.get(r_key, 0.0)
        if now - last_ts < 0.35:
            return None
        self._live_reaction_last_ts[r_key] = now
        if len(self._live_reaction_last_ts) > 2000:
            cutoff = now - 30.0
            self._live_reaction_last_ts = {
                k: v for k, v in self._live_reaction_last_ts.items() if v >= cutoff
            }

        voters = self._live_track_reactions.setdefault(clean_emoji, set())
        if r_key in voters:
            voters.remove(r_key)
            added = False
            if not voters:
                self._live_track_reactions.pop(clean_emoji, None)
        else:
            voters.add(r_key)
            added = True

        track_id = str(self.current.get("id") or "")
        clean_nick = (nick or "").strip()[:30] or None
        if self._clients:
            await self._fanout(
                lambda meta: {
                    "type": "live_reaction",
                    "emoji": clean_emoji,
                    "added": added,
                    "trackId": track_id,
                    "nick": clean_nick,
                    "isMine": make_reactor_key(
                        user_id=meta.get("userId"),
                        client_id=meta.get("clientId"),
                    )
                    == r_key,
                    "liveReactions": self.build_live_reactions_payload(
                        reactor_key=make_reactor_key(
                            user_id=meta.get("userId"),
                            client_id=meta.get("clientId"),
                        )
                    ),
                }
            )
        return {
            "added": added,
            "emoji": clean_emoji,
            "liveReactions": self.build_live_reactions_payload(reactor_key=r_key),
        }

    async def broadcast_chat_pinned(self, message_payload: dict[str, Any] | None) -> None:
        if not self._clients:
            return
        payload = {"type": "chat_pinned", "message": message_payload}
        await self._fanout(lambda _: payload)

    async def register_ws(
        self,
        ws: WebSocket,
        client_id: str,
        client_ip: str,
        user_id: str | None = None,
        is_admin: bool = False,
        nick: str | None = None,
    ) -> None:
        username: str | None = None
        avatar: str | None = None
        role = "admin" if is_admin else "guest"
        guest_nick = clean_guest_nick_input(nick)
        guest_id: str | None = None
        avatar_hue: int | None = None
        guest_brief: dict[str, Any] | None = None
        updated_msg_ids: list[str] = []
        updated_display_nick = "Анонім"

        async with self._session_factory() as session:
            if user_id:
                user_row = await session.get(User, user_id)
                if user_row is not None:
                    username = user_row.username
                    avatar = user_row.avatar
                    role = user_row.role or "user"
                    is_admin = bool(is_admin or role == "admin")
            else:
                guest = await resolve_or_create_guest(
                    session,
                    client_id=client_id,
                    client_ip=client_ip,
                    candidate_nick=guest_nick if not is_anonymous_nick(guest_nick) else None,
                )
                if guest.current_nick is None and not is_anonymous_nick(guest_nick):
                    try:
                        res = await change_guest_nick(
                            session,
                            client_id=client_id,
                            client_ip=client_ip,
                            new_nick_raw=guest_nick,
                        )
                        guest = res["guest"]
                        updated_msg_ids = res["updatedMessageIds"]
                        updated_display_nick = res["displayNick"]
                    except GuestNickError:
                        pass
                await session.commit()
                guest_id = guest.id
                avatar_hue = int(guest.avatar_hue) % 360
                guest_nick = guest.current_nick or ""
                guest_brief = serialize_guest_brief(guest)

        self._clients[ws] = {
            "clientId": client_id,
            "clientIp": client_ip,
            "userId": user_id,
            "guestId": guest_id,
            "isAdmin": is_admin,
            "username": username,
            "nick": username or guest_nick,
            "avatar": avatar,
            "avatarHue": avatar_hue,
            "role": role,
            "listening": False,
        }
        hello_payload: dict[str, Any] = {
            "type": "hello",
            "clientId": client_id,
            "serverTime": int(time.time() * 1000),
        }
        if guest_brief is not None:
            hello_payload["guest"] = guest_brief
        if not await self._send_ws(ws, hello_payload):
            return
        try:
            history_payload = await self.get_chat_history_payload(
                client_id=client_id,
                user_id=user_id,
                guest_id=guest_id,
            )
            if not await self._send_ws(ws, history_payload):
                return
        except Exception as exc:
            logger.debug("Failed to send chat_history on connect: %s", exc)
        await self.broadcast_state()
        await self.broadcast_room_users()
        if updated_msg_ids:
            await self.broadcast_chat_nick_update(
                updated_msg_ids,
                updated_display_nick,
                avatar_hue=avatar_hue,
            )
        if user_id:
            await self.broadcast_presence(user_id)

    async def unregister_ws(self, ws: WebSocket) -> None:
        meta = self._clients.pop(ws, None)
        if meta is None and ws not in self._evicted_users:
            return
        uid = meta.get("userId") if meta is not None else self._evicted_users.pop(ws)
        if uid and self.get_user_presence(uid) == "offline":
            try:
                async with self._session_factory() as session:
                    user = await session.get(User, uid)
                    if user is not None:
                        user.last_seen_at = utcnow()
                        await session.commit()
            except Exception:
                pass
        await self.broadcast_state()
        await self.broadcast_room_users()
        if uid:
            await self.broadcast_presence(uid)

    async def broadcast_presence(self, user_id: str) -> None:
        if not self._clients:
            return
        presence = self.get_user_presence(user_id)
        payload = {
            "type": "presence",
            "userId": user_id,
            "presence": presence,
            "lastSeenAt": int(time.time() * 1000),
        }
        await self._fanout(lambda _: payload)

    async def build_now_playing_payload(self, queue_limit: int = 5) -> dict[str, Any]:
        """Lightweight public now-playing snapshot for /api/now-playing and embed widgets."""
        now_ms = int(time.time() * 1000)
        current_out = None
        if self.current is not None:
            elapsed = max(0.0, (now_ms - int(self.current["startedAt"])) / 1000.0)
            current_out = {k: v for k, v in self.current.items() if k != "playLogId"}
            current_out["elapsed"] = round(elapsed, 2)

        queue_out: list[dict[str, Any]] = []
        async with self._session_factory() as session:
            queue_items = await self._load_sorted_queue(session)
        for item in queue_items[: max(0, queue_limit)]:
            ser = serialize_track(item.track)
            ordered_votes = sorted(item.votes, key=lambda v: v.voted_at)
            first_vote = ordered_votes[0] if ordered_votes else None
            first_user = first_vote.user if first_vote else None
            queue_out.append(
                {
                    "id": ser["id"],
                    "title": ser["title"],
                    "artistDisplay": ser["artistDisplay"],
                    "animeTitle": ser["animeTitle"],
                    "animePoster": ser["animePoster"],
                    "themeType": ser.get("themeType"),
                    "duration": ser.get("duration"),
                    "votesCount": sum(int(v.weight or 1) for v in ordered_votes),
                    "requestedBy": (
                        first_user.username
                        if first_user
                        else (first_vote.nick if first_vote else "Анонім")
                    ),
                }
            )

        upcoming_out: dict[str, Any] | None = None
        if not self.broadcast_paused and current_out is not None:
            if queue_out:
                upcoming_out = queue_out[0]
            elif self._upcoming_preview and self._upcoming_preview.get("id") != current_out.get("id"):
                upcoming_out = self._upcoming_preview

        return {
            "serverTime": now_ms,
            "broadcastPaused": self.broadcast_paused,
            "listenersCount": self.listeners_count,
            "current": current_out,
            "upcoming": upcoming_out,
            "queue": queue_out,
            "activePlaylist": self._active_playlist_info,
        }

    async def broadcast_state(self) -> None:
        self._notify_state_listeners()
        if not self._clients:
            return
        try:
            snapshot = await self._build_state_snapshot()
        except Exception:
            logger.exception("Failed to prepare radio state for broadcast")
            return
        await self._fanout(lambda meta: snapshot.for_listener(meta["clientId"], meta.get("userId")))

    async def broadcast_event(self, message: str) -> None:
        if not self._clients:
            return
        payload = {"type": "event", "message": message}
        await self._fanout(lambda _: payload)

    async def handle_ws_message(self, ws: WebSocket, raw: dict[str, Any]) -> None:
        meta = self._clients.get(ws)
        if not meta:
            return
        client_id = meta["clientId"]
        client_ip = meta["clientIp"]
        user_id = meta.get("userId")

        # Rate-limit WS messages per clientId and IP
        if not rate_limiter.check(f"ws:cid:{client_id}", 15, 10.0) or not rate_limiter.check(
            f"ws:ip:{client_ip}", 40, 10.0
        ):
            await self._send_ws(ws, {"type": "error", "message": "Занадто багато дій. Зачекайте кілька секунд."})
            return

        msg_type = str(raw.get("type") or "").strip()
        try:
            if msg_type == "request":
                track_id = str(raw.get("trackId") or "").strip()
                if not track_id:
                    raise RadioError("Не вказано трек")
                await self.request_track(
                    client_id=client_id,
                    client_ip=client_ip,
                    track_id=track_id,
                    nick=str(raw.get("nick") or ""),
                    user_id=user_id,
                    target=raw.get("target"),
                    message=raw.get("message"),
                    blossom=bool(raw.get("blossom")),
                )
                if user_id:
                    await self._send_ws(ws, {"type": "rewards_changed"})
            elif msg_type == "unvote":
                await self.unvote(client_id=client_id, user_id=user_id)
                if user_id:
                    await self._send_ws(ws, {"type": "rewards_changed"})
            elif msg_type == "presence":
                new_listening = bool(raw.get("listening"))
                if meta.get("listening") != new_listening:
                    meta["listening"] = new_listening
                    if (
                        new_listening
                        and user_id
                        and self.current is not None
                        and self.current.get("requestedBy") is not None
                        and self.current.get("playLogId") is not None
                    ):
                        try:
                            async with self._session_factory() as session:
                                await record_user_listens(
                                    session,
                                    play_log_id=int(self.current["playLogId"]),
                                    user_ids=[str(user_id)],
                                    track_id=self.current.get("id"),
                                    anime_id=self.current.get("animeId"),
                                )
                                await session.commit()
                        except Exception as exc:
                            logger.debug("Failed to record mid-track listen: %s", exc)
                    await self.broadcast_room_users()
                    if user_id:
                        await self.broadcast_presence(user_id)
            elif msg_type == "chat_identify":
                if not user_id:
                    try:
                        await self.apply_guest_nick_change(
                            client_id=client_id,
                            client_ip=client_ip,
                            nick=str(raw.get("nick") or ""),
                        )
                    except GuestNickError as err:
                        raise RadioError(err.message) from err
            elif msg_type == "chat_send":
                await self.send_chat_message(
                    client_id=client_id,
                    client_ip=client_ip,
                    text=str(raw.get("text") or ""),
                    nick=str(raw.get("nick") or meta.get("nick") or ""),
                    user_id=user_id,
                )
            elif msg_type == "chat_delete":
                await self.delete_chat_message(
                    message_id=str(raw.get("id") or ""),
                    client_id=client_id,
                    user_id=user_id,
                    guest_id=meta.get("guestId"),
                    is_admin=bool(meta.get("isAdmin")),
                )
            elif msg_type == "chat_react":
                await self.react_chat_message(
                    message_id=str(raw.get("id") or ""),
                    emoji=str(raw.get("emoji") or ""),
                    client_id=client_id,
                    user_id=user_id,
                    nick=str(meta.get("nick") or ""),
                )
            elif msg_type == "chat_pin":
                await self.pin_chat_message(
                    message_id=str(raw.get("id") or ""),
                    pinned=bool(raw.get("pinned", True)),
                    is_admin=bool(meta.get("isAdmin")),
                )
            elif msg_type == "live_reaction":
                await self.broadcast_live_reaction(
                    client_id=client_id,
                    user_id=user_id,
                    emoji=str(raw.get("emoji") or ""),
                    nick=str(meta.get("nick") or ""),
                )
            elif msg_type == "ping":
                await self._send_ws(ws, {"type": "pong", "serverTime": int(time.time() * 1000)})
            else:
                await self._send_ws(ws, {"type": "error", "message": "Невідома команда"})
        except RadioError as err:
            await self._send_ws(ws, {"type": "error", "message": err.message})
        except Exception as exc:
            logger.exception("Unhandled WS message error: %s", exc)
            await self._send_ws(ws, {"type": "error", "message": "Внутрішня помилка сервера"})


radio_engine = RadioEngine()
