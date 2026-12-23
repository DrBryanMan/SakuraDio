"""Server-authoritative synchronized radio engine, queue, voting, cooldown, and WebSocket hub."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import random
import re
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from weakref import WeakKeyDictionary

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
    new_uuid,
    PlayLog,
    RadioCheckpoint,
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
from backend.services.holiday_timer import (
    MAX_HOLIDAY_TARGET_MS,
    MIN_HOLIDAY_TARGET_MS,
    VALID_HOLIDAY_TIMER_ANNUAL_PRESETS,
    VALID_HOLIDAY_TIMER_PRESETS,
    VALID_HOLIDAY_TIMER_STYLES,
    parse_auto_presets,
)
from backend.services.listening import ListeningClock
from backend.services.night_mode import (
    DEEP_NIGHT_JOKES,
    VALID_NIGHT_POLICIES,
    compute_night_mode_state,
)
from backend.services.playback import build_pool, inspect_source, mark_alternate_playback, probe_track
from backend.services.playlists import load_playlist_broadcast_info
from backend.services.radio_settings import load_json_dict, write_json_atomic
from backend.services.rewards import refund_tracks
from backend.services.security import decode_session_token, rate_limiter
from backend.services.voteskip import (
    compute_voteskip_required,
    evaluate_voteskip_global_block,
    format_voteskip_error,
    is_order_track,
    prune_solo_history,
)
from backend.services.smart_mix import (
    DEFAULT_SMART_MIX_EXPLORATION,
    VALID_AUTO_MIX_MODES,
    pick_smart_candidate,
    score_candidates,
    smart_mix_cache,
)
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

_UNSET: Any = object()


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
    voteskip_voters: frozenset[str] = field(default_factory=frozenset)
    voteskip_personalizer: Callable[[str | None], dict[str, Any]] | None = None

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
        if self.voteskip_personalizer is not None and "voteSkip" in out:
            vs_patch = self.voteskip_personalizer(user_id)
            out = {
                **out,
                "voteSkip": {
                    **out["voteSkip"],
                    "isMine": bool(user_id and user_id in self.voteskip_voters),
                    **vs_patch,
                },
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
        self.catalog_version = time.time_ns() // 1000
        self._catalog_edits: deque[tuple[frozenset[str], frozenset[str]]] = deque(maxlen=32)
        self._pool = None
        self._advance_lock = asyncio.Lock()
        self._failed_videos = set()
        self._hearing = ListeningClock()
        self._flush_task = None
        self._state_revision = 0
        self.boot = time.monotonic()
        self.metrics = {"orders": deque(maxlen=100), "changes": deque(maxlen=100)}
        self.connections = self.failures = 0
        self._recent_connections = deque(maxlen=2048)
        self.reconnect_times = deque(maxlen=2048)
        self.current: dict[str, Any] | None = None
        persisted = load_json_dict(self._settings_file_path())
        self.cooldown_seconds: int = self._load_persisted_int(
            "cooldownSeconds", settings.cooldown_seconds, data=persisted
        )
        self.anime_cooldown_seconds: int = self._load_persisted_int(
            "animeCooldownSeconds", settings.anime_cooldown_seconds, data=persisted
        )
        self.active_playlist_id: str | None = self._load_persisted_str("activePlaylistId", data=persisted)
        persisted_mode = self._load_persisted_str("activePlaylistMode", data=persisted)
        self.active_playlist_mode: str = "sequential" if persisted_mode == "sequential" else "shuffle"
        self.beta_free_blossom: bool = self._load_persisted_bool("betaFreeBlossom", True, data=persisted)
        self.holiday_timer_enabled: bool = self._load_persisted_bool("holidayTimerEnabled", True, data=persisted)
        persisted_timer_style = self._load_persisted_str("holidayTimerStyle", data=persisted)
        self.holiday_timer_style: str = (
            persisted_timer_style
            if persisted_timer_style in VALID_HOLIDAY_TIMER_STYLES
            else "bridge"
        )
        self.holiday_timer_target_at: int | None = self._load_persisted_epoch_ms(
            "holidayTimerTargetAt", data=persisted
        )
        self.holiday_timer_started_at: int | None = self._load_persisted_epoch_ms(
            "holidayTimerStartedAt", data=persisted
        )
        persisted_timer_preset = self._load_persisted_str("holidayTimerPreset", data=persisted)
        self.holiday_timer_preset: str = (
            persisted_timer_preset
            if persisted_timer_preset in VALID_HOLIDAY_TIMER_PRESETS
            else ("custom" if self.holiday_timer_target_at is not None else "new_year")
        )
        self.holiday_timer_label: str | None = self._load_persisted_str("holidayTimerLabel", data=persisted)
        self.holiday_timer_celebration: str | None = self._load_persisted_str(
            "holidayTimerCelebration", data=persisted
        )
        self.holiday_timer_auto_schedule: bool = self._load_persisted_bool(
            "holidayTimerAutoSchedule", True, data=persisted
        )
        self.holiday_timer_auto_lead_days: int = max(
            1, min(30, self._load_persisted_int("holidayTimerAutoLeadDays", 7, data=persisted))
        )
        self.holiday_timer_auto_presets: list[str] = parse_auto_presets(
            persisted.get("holidayTimerAutoPresets")
        )
        self.night_mode_enabled: bool = self._load_persisted_bool("nightModeEnabled", False, data=persisted)
        self.night_mode_start_hour: int = self._load_persisted_int("nightModeStartHour", 23, data=persisted) % 24
        self.night_mode_end_hour: int = self._load_persisted_int("nightModeEndHour", 7, data=persisted) % 24
        self.night_mode_transition_minutes: int = min(
            180, self._load_persisted_int("nightModeTransitionMinutes", 60, data=persisted)
        )
        persisted_policy = self._load_persisted_str("nightModePolicy", data=persisted)
        self.night_mode_policy: str = (
            persisted_policy if persisted_policy in VALID_NIGHT_POLICIES else "block_energetic"
        )
        self.night_mode_timezone: str = (
            self._load_persisted_str("nightModeTimezone", data=persisted) or "Europe/Kyiv"
        )
        persisted_mix_mode = self._load_persisted_str("autoMixMode", data=persisted)
        self.auto_mix_mode: str = (
            persisted_mix_mode if persisted_mix_mode in VALID_AUTO_MIX_MODES else "random"
        )
        self.smart_mix_exploration: float = self._load_persisted_float(
            "smartMixExploration", DEFAULT_SMART_MIX_EXPLORATION, min_val=0.0, max_val=0.6, data=persisted
        )
        self.smart_mix_show_reason: bool = self._load_persisted_bool("smartMixShowReason", True, data=persisted)
        # Voteskip settings & in-memory state (no DB migration required)
        self.voteskip_enabled: bool = self._load_persisted_bool("voteskipEnabled", True, data=persisted)
        self.voteskip_ratio: float = self._load_persisted_float(
            "voteskipRatio", 0.60, min_val=0.5, max_val=1.0, data=persisted
        )
        self.voteskip_min_age_sec: int = max(
            0, min(60, self._load_persisted_int("voteskipMinAgeSec", 15, data=persisted))
        )
        self.voteskip_min_remaining_sec: int = max(
            0, min(60, self._load_persisted_int("voteskipMinRemainingSec", 10, data=persisted))
        )
        self.voteskip_cooldown_sec: int = max(
            0, min(600, self._load_persisted_int("voteskipCooldownSec", 120, data=persisted))
        )
        self.voteskip_allow_solo: bool = self._load_persisted_bool("voteskipAllowSolo", True, data=persisted)
        self.voteskip_solo_cooldown_sec: int = max(
            0, min(1800, self._load_persisted_int("voteskipSoloCooldownSec", 300, data=persisted))
        )
        self.voteskip_solo_max_per_hour: int = max(
            1, min(20, self._load_persisted_int("voteskipSoloMaxPerHour", 3, data=persisted))
        )
        self._voteskip_track_key: tuple[str, int] | None = None
        self._voteskip_voters: set[str] = set()
        self._voteskip_cooldown_until: float = 0.0
        self._voteskip_solo_history: dict[str, deque[float]] = {}
        self._active_playlist_info: dict[str, Any] | None = None
        self._playlist_cursor_track_id: str | None = None
        self._cooldowns: dict[str, dict[str, Any]] = {}  # track_id -> {played_at, expires_at, custom}
        self._anime_cooldowns: dict[str, dict[str, Any]] = {}  # anime_id -> {played_at, expires_at, custom}
        self._timer_task: asyncio.Task[Any] | None = None
        self._prefetch_task: asyncio.Task[Any] | None = None
        self._order_warmups: dict[str, asyncio.Task] = {}
        self._prepared_orders: dict[str, tuple[float, int, Any]] = {}
        self._upcoming_context: tuple | None = None
        self._upcoming_track_id: str | None = None
        self._upcoming_preview: dict[str, Any] | None = None
        self._upcoming_pick_reason: dict[str, Any] | None = None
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

    def is_hearing(self, uid):
        now = time.time()
        cur = self.current
        if not cur or self.broadcast_paused or now >= cur["startedAt"] / 1000 + cur["duration"]:
            return False
        return any(m.get("userId") == uid and m.get("listening") and m.get("heardUntil", 0) > now
                   for m in self._clients.values())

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

    def _read_settings_dict(self, data: dict[str, Any] | None) -> dict[str, Any]:
        return data if data is not None else load_json_dict(self._settings_file_path())

    def _load_persisted_int(
        self, key: str, default_val: int, *, data: dict[str, Any] | None = None
    ) -> int:
        fallback = max(0, min(86400, int(default_val)))
        src = self._read_settings_dict(data)
        val = src.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            return max(0, min(86400, int(val)))
        return fallback

    def _load_persisted_str(self, key: str, *, data: dict[str, Any] | None = None) -> str | None:
        src = self._read_settings_dict(data)
        val = src.get(key)
        if isinstance(val, str):
            return val.strip() or None
        return None

    def _load_persisted_epoch_ms(self, key: str, *, data: dict[str, Any] | None = None) -> int | None:
        src = self._read_settings_dict(data)
        val = src.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            ms = int(val)
            if MIN_HOLIDAY_TARGET_MS <= ms <= MAX_HOLIDAY_TARGET_MS:
                return ms
        return None

    def _load_persisted_auto_presets(self, *, data: dict[str, Any] | None = None) -> list[str]:
        src = self._read_settings_dict(data)
        return parse_auto_presets(src.get("holidayTimerAutoPresets"))

    def _load_persisted_bool(
        self, key: str, default_val: bool, *, data: dict[str, Any] | None = None
    ) -> bool:
        src = self._read_settings_dict(data)
        val = src.get(key)
        if isinstance(val, bool):
            return val
        return default_val

    def _load_persisted_float(
        self,
        key: str,
        default_val: float,
        *,
        min_val: float = 0.0,
        max_val: float = 1.0,
        data: dict[str, Any] | None = None,
    ) -> float:
        fallback = max(min_val, min(max_val, float(default_val)))
        src = self._read_settings_dict(data)
        val = src.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            return max(min_val, min(max_val, float(val)))
        return fallback

    def _save_persisted_settings(self) -> None:
        path = self._settings_file_path()
        try:
            data = load_json_dict(path)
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
            data["autoMixMode"] = self.auto_mix_mode
            data["smartMixExploration"] = round(self.smart_mix_exploration, 3)
            data["smartMixShowReason"] = self.smart_mix_show_reason
            data["voteskipEnabled"] = self.voteskip_enabled
            data["voteskipRatio"] = round(self.voteskip_ratio, 2)
            data["voteskipMinAgeSec"] = self.voteskip_min_age_sec
            data["voteskipMinRemainingSec"] = self.voteskip_min_remaining_sec
            data["voteskipCooldownSec"] = self.voteskip_cooldown_sec
            data["voteskipAllowSolo"] = self.voteskip_allow_solo
            data["voteskipSoloCooldownSec"] = self.voteskip_solo_cooldown_sec
            data["voteskipSoloMaxPerHour"] = self.voteskip_solo_max_per_hour
            write_json_atomic(path, data)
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
            self._clear_upcoming()
        await self.broadcast_state()
        return self.get_night_mode_state()

    def get_smart_mix_config(self) -> dict[str, Any]:
        return {
            "mode": self.auto_mix_mode,
            "enabled": self.auto_mix_mode == "smart_mix",
            "exploration": round(self.smart_mix_exploration, 2),
            "showReason": self.smart_mix_show_reason,
        }

    async def set_smart_mix_settings(
        self,
        *,
        mode: str | None = None,
        exploration: float | None = None,
        show_reason: bool | None = None,
    ) -> dict[str, Any]:
        async with self._lock:
            if mode is not None and mode in VALID_AUTO_MIX_MODES:
                self.auto_mix_mode = mode
            if exploration is not None:
                self.smart_mix_exploration = max(0.0, min(0.6, float(exploration)))
            if show_reason is not None:
                self.smart_mix_show_reason = bool(show_reason)
            self._save_persisted_settings()
            self._clear_upcoming()
        await self.broadcast_state()
        return self.get_smart_mix_config()

    def get_voteskip_config(self) -> dict[str, Any]:
        return {
            "enabled": self.voteskip_enabled,
            "ratio": round(self.voteskip_ratio, 2),
            "minAgeSec": self.voteskip_min_age_sec,
            "minRemainingSec": self.voteskip_min_remaining_sec,
            "cooldownSec": self.voteskip_cooldown_sec,
            "allowSolo": self.voteskip_allow_solo,
            "soloCooldownSec": self.voteskip_solo_cooldown_sec,
            "soloMaxPerHour": self.voteskip_solo_max_per_hour,
        }

    async def set_voteskip_settings(
        self,
        *,
        enabled: bool | None = None,
        ratio: float | None = None,
        min_age_sec: int | None = None,
        cooldown_sec: int | None = None,
        allow_solo: bool | None = None,
        solo_cooldown_sec: int | None = None,
        solo_max_per_hour: int | None = None,
    ) -> dict[str, Any]:
        async with self._lock:
            if enabled is not None:
                self.voteskip_enabled = bool(enabled)
                if not self.voteskip_enabled:
                    self._voteskip_voters.clear()
            if ratio is not None:
                self.voteskip_ratio = max(0.5, min(1.0, float(ratio)))
            if min_age_sec is not None:
                self.voteskip_min_age_sec = max(0, min(60, int(min_age_sec)))
            if cooldown_sec is not None:
                self.voteskip_cooldown_sec = max(0, min(600, int(cooldown_sec)))
            if allow_solo is not None:
                self.voteskip_allow_solo = bool(allow_solo)
            if solo_cooldown_sec is not None:
                self.voteskip_solo_cooldown_sec = max(0, min(1800, int(solo_cooldown_sec)))
            if solo_max_per_hour is not None:
                self.voteskip_solo_max_per_hour = max(1, min(20, int(solo_max_per_hour)))
            self._save_persisted_settings()
        await self.broadcast_state()
        return self.get_voteskip_config()

    def _sync_voteskip_track(self) -> tuple[str, int] | None:
        cur = self.current
        if self.broadcast_paused or not cur or not cur.get("id"):
            self._voteskip_track_key = None
            self._voteskip_voters.clear()
            return None
        key = (str(cur["id"]), int(cur.get("startedAt") or 0))
        if key != self._voteskip_track_key:
            self._voteskip_track_key = key
            self._voteskip_voters.clear()
        return key

    def _eligible_voteskip_user_ids(self) -> set[str]:
        return {
            str(meta["userId"])
            for meta in self._clients.values()
            if meta.get("listening") and meta.get("userId")
        }

    def _prune_solo_history(self, user_id: str, now_sec: float) -> deque[float]:
        return prune_solo_history(self._voteskip_solo_history, user_id, now_sec)

    def _voteskip_required_for(self, eligible_count: int) -> int:
        return compute_voteskip_required(
            eligible_count,
            ratio=self.voteskip_ratio,
            allow_solo=self.voteskip_allow_solo,
        )

    @staticmethod
    def _is_current_track_order(cur: dict[str, Any] | None) -> bool:
        return is_order_track(cur)

    def _voteskip_global_block(
        self,
        *,
        cur: dict[str, Any] | None,
        eligible_count: int,
        now_sec: float,
    ) -> tuple[str | None, int, int]:
        """Return (block_reason, cooldown_remaining_sec, required_votes)."""
        return evaluate_voteskip_global_block(
            enabled=self.voteskip_enabled,
            broadcast_paused=self.broadcast_paused,
            cur=cur,
            eligible_count=eligible_count,
            now_sec=now_sec,
            cooldown_until=self._voteskip_cooldown_until,
            min_age_sec=self.voteskip_min_age_sec,
            min_remaining_sec=self.voteskip_min_remaining_sec,
            ratio=self.voteskip_ratio,
            allow_solo=self.voteskip_allow_solo,
        )

    def _build_voteskip_base_and_personalizer(
        self,
        now_sec: float,
    ) -> tuple[dict[str, Any], frozenset[str], Callable[[str | None], dict[str, Any]]]:
        self._sync_voteskip_track()
        cur = self.current
        eligible_uids = self._eligible_voteskip_user_ids()
        # Drop stale voters no longer listening online
        if self._voteskip_voters:
            self._voteskip_voters.intersection_update(eligible_uids)
        eligible_count = len(eligible_uids)
        is_order = self._is_current_track_order(cur)
        block_reason, cd_rem, required = self._voteskip_global_block(
            cur=cur,
            eligible_count=eligible_count,
            now_sec=now_sec,
        )
        is_solo = eligible_count == 1
        track_id = str(cur.get("id") or "") if cur else ""
        voters_frozen = frozenset(self._voteskip_voters)
        base_payload: dict[str, Any] = {
            **self.get_voteskip_config(),
            "trackId": track_id,
            "votesCount": len(voters_frozen),
            "required": required,
            "eligible": eligible_count,
            "isOrderProtected": is_order,
            "isSolo": is_solo,
            "cooldownRemaining": cd_rem,
            "isMine": False,
            "canVote": False,
            "reason": block_reason,
            "soloRemaining": None,
            "soloCooldownRemaining": 0,
        }
        eligible_frozen = frozenset(eligible_uids)
        solo_max = self.voteskip_solo_max_per_hour
        solo_cd_sec = self.voteskip_solo_cooldown_sec
        solo_allow = self.voteskip_allow_solo

        # Precompute solo stats only for currently eligible solo listener if needed
        solo_snapshot: dict[str, tuple[int, int]] = {}
        if is_solo and solo_allow and eligible_frozen:
            solo_uid = next(iter(eligible_frozen))
            hist = self._prune_solo_history(solo_uid, now_sec)
            used = len(hist)
            rem_attempts = max(0, solo_max - used)
            solo_cd_rem = 0
            if hist and solo_cd_sec > 0:
                solo_cd_rem = max(0, int(math.ceil((hist[-1] + solo_cd_sec) - now_sec)))
            solo_snapshot[solo_uid] = (rem_attempts, solo_cd_rem)

        def _personalize(user_id: str | None) -> dict[str, Any]:
            if not user_id:
                return {"canVote": False, "reason": "auth_required"}
            if user_id not in eligible_frozen:
                return {"canVote": False, "reason": "not_listening"}
            if is_solo:
                rem_attempts, solo_cd_rem = solo_snapshot.get(user_id, (solo_max, 0))
                if rem_attempts <= 0:
                    return {
                        "canVote": False,
                        "reason": "solo_limit",
                        "soloRemaining": 0,
                        "soloCooldownRemaining": solo_cd_rem,
                    }
                if solo_cd_rem > 0:
                    return {
                        "canVote": False,
                        "reason": "solo_cooldown",
                        "soloRemaining": rem_attempts,
                        "soloCooldownRemaining": solo_cd_rem,
                    }
                return {
                    "canVote": True,
                    "reason": None,
                    "soloRemaining": rem_attempts,
                    "soloCooldownRemaining": 0,
                }
            return {"canVote": True, "reason": None}

        return base_payload, voters_frozen, (None if block_reason is not None else _personalize)

    async def toggle_voteskip(self, *, user_id: str | None) -> dict[str, Any]:
        """Toggle the current registered listener's voteskip vote and skip if quorum reached."""
        if not user_id:
            raise RadioError("Увійдіть в акаунт, щоб голосувати за пропуск треку")
        skipped = False
        is_solo_skip = False
        voted = False
        skip_event_msg = ""
        async with self._lock:
            now_sec = time.time()
            self._sync_voteskip_track()
            cur = self.current
            eligible_uids = self._eligible_voteskip_user_ids()
            self._voteskip_voters.intersection_update(eligible_uids)
            eligible_count = len(eligible_uids)
            block_reason, cd_rem, required = self._voteskip_global_block(
                cur=cur,
                eligible_count=eligible_count,
                now_sec=now_sec,
            )
            if block_reason is not None:
                err_msg = format_voteskip_error(block_reason, cd_rem)
                if err_msg:
                    raise RadioError(err_msg)
            if user_id not in eligible_uids:
                raise RadioError("Увімкніть відтворення етеру, щоб голосувати за пропуск")

            if user_id in self._voteskip_voters:
                self._voteskip_voters.discard(user_id)
                voted = False
            else:
                is_solo = eligible_count == 1
                if is_solo:
                    hist = self._prune_solo_history(user_id, now_sec)
                    if len(hist) >= self.voteskip_solo_max_per_hour:
                        raise RadioError(
                            f"Вичерпано ліміт соло-пропусків ({self.voteskip_solo_max_per_hour} на годину)"
                        )
                    if hist and self.voteskip_solo_cooldown_sec > 0:
                        solo_cd_rem = int(math.ceil((hist[-1] + self.voteskip_solo_cooldown_sec) - now_sec))
                        if solo_cd_rem > 0:
                            mins, secs = divmod(solo_cd_rem, 60)
                            raise RadioError(f"Наступний соло-пропуск буде доступний через {mins}:{secs:02d}")
                self._voteskip_voters.add(user_id)
                voted = True
                if len(self._voteskip_voters) >= required:
                    skipped = True
                    is_solo_skip = is_solo
                    if is_solo:
                        hist = self._prune_solo_history(user_id, now_sec)
                        hist.append(now_sec)
                        self._voteskip_solo_history[user_id] = hist
                        skip_event_msg = "Соло-пропуск: перемикаємось на наступний трек"
                    else:
                        if self.voteskip_cooldown_sec > 0:
                            self._voteskip_cooldown_until = now_sec + self.voteskip_cooldown_sec
                        skip_event_msg = "Слухачі проголосували за пропуск — перемикаємось далі"
                    skipped_tid = str(cur["id"]) if cur and cur.get("id") else ""
                    if skipped_tid:
                        skip_cd = max(self.cooldown_seconds * 2, 1800)
                        prev = self._cooldowns.get(skipped_tid) or {}
                        self._cooldowns[skipped_tid] = {
                            "played_at": float(prev.get("played_at") or now_sec),
                            "expires_at": max(float(prev.get("expires_at") or 0.0), now_sec + skip_cd),
                            "custom": False,
                        }
                    self._voteskip_voters.clear()
                    self._voteskip_track_key = None

        if skipped:
            await self.broadcast_event(skip_event_msg)
            await self.play_next()
            return {"skipped": True, "voted": True, "solo": is_solo_skip}
        await self.broadcast_state()
        return {"skipped": False, "voted": voted, "solo": False}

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
            await self._checkpoint()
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
            await self._checkpoint()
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
            await self._checkpoint()
        await self.broadcast_state()

    async def clear_all_cooldowns(self) -> int:
        async with self._lock:
            count = len(self._cooldowns)
            self._cooldowns.clear()
            await self._checkpoint()
        await self.broadcast_state()
        return count

    async def clear_all_anime_cooldowns(self) -> int:
        async with self._lock:
            count = len(self._anime_cooldowns)
            self._anime_cooldowns.clear()
            await self._checkpoint()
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
        safe_dur = max(0.05, duration_sec)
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
                # Prepare for manual skips too. Retry near the end if the queue or mix changed.
                deadline = loop.time() + max(1.0, safe_dur - 18.0)
                await asyncio.sleep(min(2.0, max(0.0, deadline - loop.time())))
                await self._prefetch_upcoming()
                if deadline > loop.time():
                    await asyncio.sleep(deadline - loop.time())
                    if not self._upcoming_track_id or self._upcoming_context != self._selection_context():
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

        expected = self.current

        async def _on_retry() -> None:
            try:
                await asyncio.sleep(max(3.0, float(delay_sec)))
                if self._started and not self.broadcast_paused and self.current is expected:
                    await self.play_next()
            except asyncio.CancelledError:
                return
            except Exception as exc:
                logger.exception("Radio retry timer error: %s", exc)

        self._timer_task = loop.create_task(_on_retry())

    async def _checkpoint(self, session=None):
        payload = json.dumps(dict(current=self.current, paused=self.broadcast_paused,
                                  playlist=self.active_playlist_id, cursor=self._playlist_cursor_track_id,
                                  tracks=self._cooldowns, anime=self._anime_cooldowns))
        if session is None:
            async with self._session_factory() as db:
                await db.merge(RadioCheckpoint(id=1, payload=payload))
                await db.commit()
        else:
            await session.merge(RadioCheckpoint(id=1, payload=payload))

    async def _restore(self):
        async with self._session_factory() as session:
            row = await session.get(RadioCheckpoint, 1)
            if not row:
                return False
            try:
                saved = json.loads(row.payload)
            except ValueError:
                return False
            self._cooldowns = saved["tracks"]
            self._anime_cooldowns = saved["anime"]
            self._prune_cooldowns()
            self._prune_anime_cooldowns()
            if self.active_playlist_id == saved["playlist"]:
                self._playlist_cursor_track_id = saved["cursor"]
            self.broadcast_paused = saved["paused"]
            if self.broadcast_paused:
                return True
            cur = saved["current"]
            if not cur or not cur.get("meterId"):
                return False
            log = await session.get(PlayLog, cur["meterId"])
            if not log or log.track_id != cur["id"]:
                return False
            track = await load_track_with_relations(session, cur["id"])
            if not track or track.is_banned:
                return False
        remaining = cur["duration"] - (time.time() - cur["startedAt"] / 1000)
        if remaining <= 0 or remaining > cur["duration"] + 1:
            return False
        probe = await self._probe(cur["id"])
        if not probe or not probe.source or not probe.matches(track):
            return False
        cur.update(probe.serialize(track))
        remaining = cur["duration"] - (time.time() - cur["startedAt"] / 1000)
        if remaining <= 0:
            return False
        self.current = cur
        self._schedule_track_timers(remaining)
        return True

    async def flush_listening(self):
        async with self._lock:
            self._hearing.sync(self._clients.values(), self.current)
            if self._hearing.pending:
                async with self._session_factory() as session:
                    batch = await self._hearing.flush(session)
                    await session.commit()
                self._hearing.acknowledge(batch)

    async def _flush_loop(self):
        while True:
            await asyncio.sleep(15)
            try:
                await self.flush_listening()
            except Exception:
                logger.exception("Failed to flush listening intervals")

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
        async with self._session_factory() as session:
            await self._load_playable_pool(session)
        self.current = None
        if not await self._restore():
            await self.play_next()
        self._flush_task = asyncio.create_task(self._flush_loop())

    async def stop(self) -> None:
        self._started = False
        if self._flush_task:
            self._flush_task.cancel()
            await asyncio.gather(self._flush_task, return_exceptions=True)
            self._flush_task = None
        await self.flush_listening()
        tasks = [t for t in (self._timer_task, self._prefetch_task) if t and not t.done()]
        self._cancel_timers()
        for task in self._order_warmups.values():
            task.cancel()
            tasks.append(task)
        self._prepared_orders.clear()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        for ws in list(self._clients.keys()):
            try:
                await ws.close()
            except Exception:
                pass
        self._clients.clear()

    async def _load_playable_pool(self, session):
        if self._pool is None:
            version = self.catalog_version
            pool = await build_pool(session)
            if version == self.catalog_version:
                self._pool = pool
                self._pool_size = len(pool)
            return pool
        return self._pool

    def invalidate_catalog(self, *, rebuild_pool=True, track_ids=(), artist_ids=()):
        self.catalog_version += 1
        # Only in-place track edits can be replayed. Structural changes require a full reload.
        if track_ids:
            self._catalog_edits.append((frozenset(track_ids), frozenset(artist_ids)))
            if self._upcoming_track_id in track_ids:
                self._clear_upcoming()
        else:
            self._catalog_edits.clear()
        if rebuild_pool:
            self._pool = None

    def catalog_edits_since(self, version: int) -> tuple[set[str], set[str]] | None:
        count = self.catalog_version - version
        if not 0 < count <= len(self._catalog_edits):
            return None
        tracks, artists = set(), set()
        for tids, aids in list(self._catalog_edits)[-count:]:
            tracks.update(tids)
            artists.update(aids)
        return tracks, artists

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

    async def _ensure_track_playable(self, session, track):
        result = await inspect_source(self._ytm, track, [], allow_tv=False)
        return bool(result.source), await result.apply(session, track)

    async def _probe(self, tid):
        return await probe_track(self._session_factory, self._ytm, tid, self.catalog_version)

    def _prepare_order(self, tid: str) -> None:
        """Overlap source lookup with the order dialog. Never write or reserve a vote."""
        now = time.monotonic()
        self._prepared_orders = {
            key: entry for key, entry in self._prepared_orders.items()
            if entry[0] > now and entry[1] == self.catalog_version
        }
        if (not tid or len(tid) > 36 or tid in self._order_warmups or tid in self._prepared_orders
                or len(self._order_warmups) >= 3 or len(self._prepared_orders) >= 32):
            return
        version = self.catalog_version

        async def warm():
            try:
                result = await self._probe(tid)
                if result and result.source == "ytm" and version == self.catalog_version:
                    self._prepared_orders[tid] = (time.monotonic() + 45, version, result)
            except Exception:
                logger.debug("Order warmup failed for %s", tid, exc_info=True)
            finally:
                self._order_warmups.pop(tid, None)

        self._order_warmups[tid] = asyncio.create_task(warm())

    async def _order_probe(self, tid: str):
        prepared = self._prepared_orders.pop(tid, None)
        if prepared and prepared[0] > time.monotonic() and prepared[1] == self.catalog_version:
            return prepared[2]
        # probe_track shares any still-running lookup.
        return await self._probe(tid)

    def source_for(self, tid):
        for item in (self.current, self._upcoming_preview):
            if item and item["id"] == tid:
                return item
        return None

    async def failover(self, current, video_id):
        """Move the entire broadcast together if opening the selected stream fails."""
        if current is not self.current or not current or current.get("ytmVideoId") != video_id:
            return
        excluded = tuple(sorted(self._failed_videos | {video_id}))
        probe = await probe_track(self._session_factory, self._ytm, current["id"],
                                  self.catalog_version, excluded)
        if not probe or not probe.source:
            return
        async with self._lock, self._session_factory() as session:
            if self.current is not current:
                return
            track = await load_track_with_relations(session, current["id"])
            if not probe.matches(track):
                return
            self._failed_videos.add(video_id)
            self.failures += 1
            probe.checks[video_id] = False
            await probe.apply(session, track)
            now = time.time()
            remaining = probe.duration - (now - current["startedAt"] / 1000)
            self.current = {**current, **probe.serialize(track),
                            "streamRevision": max(current["streamRevision"] + 1, int(now * 1000))}
            await self._checkpoint(session)
            await session.commit()
            self._hearing.sync(self._clients.values(), self.current)
            if self._started:
                self._schedule_track_timers(max(.05, remaining))
        await self.broadcast_state()

    def _selection_context(self) -> tuple:
        listeners = frozenset(
            meta["userId"] for meta in self._clients.values() if meta.get("listening") and meta.get("userId")
        ) if self.auto_mix_mode == "smart_mix" and not self.active_playlist_id else None
        return (self.active_playlist_id, self.active_playlist_mode, self.auto_mix_mode,
                self.get_night_mode_state()["phase"], listeners)

    def _clear_upcoming(self) -> None:
        self._upcoming_context = None
        self._upcoming_track_id = None
        self._upcoming_preview = None
        self._upcoming_pick_reason = None

    @staticmethod
    def _build_upcoming_preview(serialized: dict[str, Any], *, from_queue: bool) -> dict[str, Any]:
        return {
            "id": serialized["id"],
            "title": serialized["title"],
            "artistDisplay": serialized.get("artistDisplay") or "",
            "audioUrl": serialized.get("audioUrl") or "",
            "duration": normalize_playable_duration(serialized.get("duration")),
            "fromQueue": bool(from_queue),
            "audioFileId": serialized.get("audioFileId"),
            "audioSource": serialized.get("audioSource"),
            "ytmVideoId": serialized.get("ytmVideoId"),
        }

    async def _pick_auto_next_track(
        self,
        session: AsyncSession,
        pool,
        *,
        advance_cursor: bool,
        check=None,
        reason_out: dict[str, Any] | None = None,
    ) -> tuple[Track | None, bool]:
        """Pick next playable track from active broadcast playlist, Smart Mix, or random catalog pool."""
        pool_by_id = {t.id: t for t in pool}
        current_id = self.current["id"] if self.current else None
        recent_ids = set(self.get_cooldown_track_ids())
        recent_anime_ids = set(self.get_anime_cooldown_map().keys())
        catalog_mutated = False
        chosen_track: Track | None = None
        if reason_out is not None:
            reason_out.clear()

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

        smart_meta_index = None
        smart_profile = None
        night_is_active = False
        if not playlist_ordered_ids:
            night_state = self.get_night_mode_state()
            night_is_active = bool(night_state["isNight"])
            if self.auto_mix_mode == "smart_mix":
                listening_uids = {
                    str(meta["userId"])
                    for meta in self._clients.values()
                    if meta.get("listening") and meta.get("userId")
                }
                if listening_uids:
                    try:
                        smart_meta_index, smart_profile = await smart_mix_cache.get_room_profile(
                            session, listening_uids, self.catalog_version
                        )
                    except Exception:
                        logger.exception("Smart Mix profile load failed; falling back to random")
                        smart_meta_index = None
                        smart_profile = None

        if check:
            await session.close()
        if playlist_ordered_ids and self.active_playlist_mode == "sequential":
            start_idx = 0
            if self._playlist_cursor_track_id in playlist_ordered_ids:
                start_idx = (playlist_ordered_ids.index(self._playlist_cursor_track_id) + 1) % len(
                    playlist_ordered_ids
                )
            rotated = playlist_ordered_ids[start_idx:] + playlist_ordered_ids[:start_idx]
            for candidate_id in rotated[: min(8, len(rotated))]:
                candidate = pool_by_id[candidate_id]
                ok, mutated = await (check(candidate) if check else self._ensure_track_playable(session, candidate))
                if mutated:
                    catalog_mutated = True
                if ok:
                    chosen_track = candidate
                    if advance_cursor:
                        self._playlist_cursor_track_id = candidate.id
                    break
        else:
            source_ids = playlist_ordered_ids if playlist_ordered_ids else list(pool_by_id.keys())
            if not playlist_ordered_ids and night_is_active:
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
            scored_smart = None
            if (
                not playlist_ordered_ids
                and smart_meta_index is not None
                and smart_profile is not None
                and not smart_profile.is_empty
            ):
                scored_smart = score_candidates(
                    source_ids,
                    smart_meta_index,
                    smart_profile,
                    night_is_active=night_is_active,
                )
            tried: set[str] = set()
            for _ in range(min(8, len(source_ids))):
                remaining = [tid for tid in source_ids if tid not in tried]
                fresh_anime_pool = [
                    tid
                    for tid in remaining
                    if tid not in recent_ids and pool_by_id[tid].anime_id not in recent_anime_ids
                ]
                chosen_reason: dict[str, Any] | None = None
                if scored_smart:
                    allowed_ids = set(fresh_anime_pool) if fresh_anime_pool else {
                        tid for tid in remaining if tid not in recent_ids
                    }
                    if not allowed_ids:
                        allowed_ids = {tid for tid in remaining if tid != current_id} or set(remaining)
                    eligible_scored = [c for c in scored_smart if c.track_id in allowed_ids]
                    smart_pick = pick_smart_candidate(
                        eligible_scored,
                        listener_count=smart_profile.listener_count,
                        exploration=self.smart_mix_exploration,
                        night_is_active=night_is_active,
                    )
                    candidate_id = smart_pick.track_id if smart_pick else None
                    chosen_reason = smart_pick.reason if smart_pick else None
                elif fresh_anime_pool:
                    candidate_id = select_random_track_id(fresh_anime_pool, set(), current_id)
                else:
                    candidate_id = select_random_track_id(remaining, recent_ids, current_id)
                if not candidate_id:
                    break
                tried.add(candidate_id)
                candidate = pool_by_id[candidate_id]
                ok, mutated = await (check(candidate) if check else self._ensure_track_playable(session, candidate))
                if mutated:
                    catalog_mutated = True
                if ok:
                    chosen_track = candidate
                    if reason_out is not None and chosen_reason and self.smart_mix_show_reason:
                        reason_out["value"] = chosen_reason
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
                ok, mutated = await (check(candidate) if check else self._ensure_track_playable(session, candidate))
                if mutated:
                    catalog_mutated = True
                if ok:
                    chosen_track = candidate
                    break

        return chosen_track, catalog_mutated

    async def _prepare_transition(self, *, prefetch=False, pick_reason_out: dict[str, Any] | None = None):
        async with self._session_factory() as session:
            queue = await self._load_sorted_queue(session)
            pool = await self._load_playable_pool(session)
        attempts = {}
        selected = None
        if pick_reason_out is not None:
            pick_reason_out.clear()

        async def check(candidate):
            tid = candidate.id
            if tid not in attempts:
                attempts[tid] = await self._probe(tid)
            return bool(attempts[tid] and attempts[tid].source), False

        try:
            async with asyncio.timeout(16):
                for row in queue:
                    if (await check(row.track))[0]:
                        return attempts, (row.track_id, row.id)
                    if prefetch:
                        return attempts, None
                if self._upcoming_track_id and not prefetch and self._upcoming_context == self._selection_context():
                    upcoming = next((t for t in pool if t.id == self._upcoming_track_id), None)
                    if upcoming and (await check(upcoming))[0]:
                        if pick_reason_out is not None and self._upcoming_pick_reason:
                            pick_reason_out["value"] = self._upcoming_pick_reason
                        return attempts, upcoming.id
                if pool:
                    async with self._session_factory() as session:
                        selected, _ = await self._pick_auto_next_track(
                            session,
                            pool,
                            advance_cursor=False,
                            check=check,
                            reason_out=pick_reason_out,
                        )
        except TimeoutError:
            logger.warning("Playback selection timed out")
        return attempts, selected.id if selected else None

    async def _prefetch_upcoming(self):
        current = self.current
        if not current or self.broadcast_paused:
            return
        context = self._selection_context()
        version = self.catalog_version
        reason_out: dict[str, Any] = {}
        attempts, tid = await self._prepare_transition(prefetch=True, pick_reason_out=reason_out)
        if not tid or isinstance(tid, tuple):
            return
        async with self._lock, self._session_factory() as session:
            if (self.current is not current or self.broadcast_paused
                    or version != self.catalog_version or context != self._selection_context()):
                return
            if await session.scalar(select(QueueItem.id).limit(1)):
                return
            track = await load_track_with_relations(session, tid)
            probe = attempts[tid]
            if not probe.matches(track):
                return
            mutated = await probe.apply(session, track)
            await session.commit()
            if mutated:
                self.invalidate_catalog(rebuild_pool=probe.missing, track_ids=[tid])
            self._upcoming_track_id = tid
            self._upcoming_context = context
            self._upcoming_pick_reason = reason_out.get("value")
            self._upcoming_preview = self._build_upcoming_preview(probe.serialize(track), from_queue=False)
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

    async def play_next(self):
        started = time.monotonic()
        previous = self.current
        async with self._advance_lock:
            if self.current is not previous or self.broadcast_paused:
                return
            # A vote may change the winner during extraction. Re-read the queue under
            # the mutation lock and retry only if the new winner was not probed.
            for _ in range(3):
                config = (
                    self.active_playlist_id,
                    self.active_playlist_mode,
                    self.catalog_version,
                    self.auto_mix_mode,
                )
                reason_out: dict[str, Any] = {}
                attempts, selected = await self._prepare_transition(pick_reason_out=reason_out)
                if self.current is not previous:
                    return
                if (
                    await self._commit_transition(
                        attempts,
                        selected,
                        config,
                        pick_reason=reason_out.get("value"),
                    )
                    is not False
                ):
                    self.metrics["changes"].append(time.monotonic() - started)
                    self.failures += sum(1 for p in attempts.values() if not p or not p.source)
                    return
            if self._started and not self.broadcast_paused:
                self._schedule_retry_timer(1)

    async def _commit_transition(self, attempts, selected, config, *, pick_reason: dict[str, Any] | None = None):
        broadcast_needed = False
        deleted_order_msg_ids = []
        async with self._lock:
            if self.broadcast_paused:
                return
            if config != (
                self.active_playlist_id,
                self.active_playlist_mode,
                self.catalog_version,
                self.auto_mix_mode,
            ):
                return False
            async with self._session_factory() as session:
                pool = await self._load_playable_pool(session)
                queue = await self._load_sorted_queue(session)
                chosen_track = chosen_queue_item = None
                mutated = False
                for item in queue:
                    probe = attempts.get(item.track_id)
                    if not probe or not probe.matches(item.track):
                        if selected:
                            return False
                        break  # budget exhausted; leave unchecked votes in place
                    mutated |= await probe.apply(session, item.track)
                    if probe.source:
                        if isinstance(selected, tuple) and selected[1] != item.id:
                            return False
                        chosen_track, chosen_queue_item = item.track, item
                        break
                    await refund_tracks(session, [item.track_id])
                    await session.delete(item)
                    await session.flush()
                if selected and not chosen_track:
                    # A withdrawn request must not turn into an automatic play.
                    if isinstance(selected, tuple) or not any(t.id == selected for t in pool):
                        return False
                    chosen_track = await load_track_with_relations(session, selected)
                    probe = attempts[selected]
                    if not probe.matches(chosen_track):
                        return False
                    mutated |= await probe.apply(session, chosen_track)
                    if self.active_playlist_id:
                        self._playlist_cursor_track_id = selected
                self._clear_upcoming()
                if chosen_track is None:
                    self.current = None
                    if self._started and pool:
                        self._schedule_retry_timer(15)
                    else:
                        self._cancel_timers()
                    deleted_order_msg_ids = await self._cleanup_finished_order_chat_messages(session)
                    await self._checkpoint(session)
                    await session.commit()
                    self._hearing.sync(self._clients.values(), self.current)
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

                    self._failed_videos.clear()
                    serialized = probe.serialize(chosen_track)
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
                        "pickReason": pick_reason if chosen_queue_item is None else None,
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
                    play_entry.metered = True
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
                    self.current["meterId"] = play_entry.id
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

                    await self._checkpoint(session)
                    await session.commit()
                    self._hearing.sync(self._clients.values(), self.current)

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
                if mutated:
                    self.invalidate_catalog(
                        rebuild_pool=any(p and p.missing for p in attempts.values()), track_ids=attempts
                    )

        await self.notify_refunds(session)
        if deleted_order_msg_ids:
            await self._broadcast_chat_deletes(deleted_order_msg_ids)
        if broadcast_needed:
            await self.broadcast_state()
        for uid, notif_payload in locals().get("pending_notifs", []):
            await self.send_to_user(uid, {"type": "notification", "notification": notif_payload})
            from backend.services.telegram import enqueue_telegram_notification

            enqueue_telegram_notification(uid, notif_payload)

    async def notify_refunds(self, session):
        for uid in session.info.pop("refunds", ()):
            await self.send_to_user(uid, {"type": "rewards_changed"})

    async def on_track_verified(self, track_id: str, version: str | None) -> None:
        """Refresh the badge without reloading the playable pool or restarting audio."""
        async with self._lock:
            self.invalidate_catalog(rebuild_pool=False, track_ids=[track_id])
            current = self.current
            if current and current["id"] == track_id and not current.get("alternatePlayback"):
                if version is None:
                    current["verified"] = False
                elif current.get("reviewVersion") == version:
                    current["verified"] = True
        await self.broadcast_state()

    async def on_track_mood_verified(self, track_id: str, verified: bool) -> None:
        """Refresh moodLocked state without reloading the playable pool or restarting audio."""
        async with self._lock:
            self.invalidate_catalog(rebuild_pool=False, track_ids=[track_id])
            current = self.current
            if current and current["id"] == track_id:
                current["moodLocked"] = bool(verified)
        await self.broadcast_state()

    async def on_catalog_changed(self, reason: str = "", *, track_ids=(), artist_ids=()) -> None:
        """Rebuild pool after catalog mutations, clean invalid queue entries, recover from silence."""
        should_advance = False
        deleted_order_msg_ids: list[str] = []
        async with self._lock:
            self.invalidate_catalog(track_ids=track_ids, artist_ids=artist_ids)
            async with self._session_factory() as session:
                pool = await self._load_playable_pool(session)
                pool_ids = {t.id for t in pool}
                if self._upcoming_track_id and self._upcoming_track_id not in pool_ids:
                    self._clear_upcoming()

                # Clean orphaned / unplayable queue items
                q_items = (await session.execute(select(QueueItem))).scalars().all()
                for item in q_items:
                    if item.track_id not in pool_ids:
                        await refund_tracks(session, [item.track_id])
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
                            # Metadata edits must not undo the source selected for this play.
                            for field in ("duration", "ytmVideoId", "audioSource", "audioUrl", "audioFileId"):
                                ser.pop(field, None)
                            self.current.update(ser)
                            mark_alternate_playback(self.current, refreshed)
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

        await self.notify_refunds(session)
        logger.info("Catalog updated (v%s): %s", self.catalog_version, reason or "mutation")
        if deleted_order_msg_ids:
            await self._broadcast_chat_deletes(deleted_order_msg_ids)
        if should_advance:
            await self.play_next()
        else:
            await self.broadcast_state()

    async def hot_swap_track_version(self, track_id: str, *, artist_ids=()) -> None:
        """Immediately switch live broadcast to newly selected YTM version if track is playing."""
        swapped = False
        async with self._lock:
            self.invalidate_catalog(track_ids=[track_id], artist_ids=artist_ids)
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
                            "meterId": self.current.get("meterId"),
                            "streamRevision": now_ms,
                        }
                        if self._started:
                            self._schedule_track_timers(duration)
                        await self._checkpoint(session)
                        await session.commit()
                        self._failed_videos.clear()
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
        queue_item_id: str | None = None,
    ) -> dict[str, Any]:
        """Add a track request or vote to the queue following PROMPT.md section 3.1."""
        started = time.monotonic()
        clean_nick = (nick or "").strip()[:30] or "Анонім"
        clean_target = re.sub(r"^(?:для(?:\s+|$))+", "", (target or "").strip(), flags=re.IGNORECASE)[:30].strip() or None
        clean_message = (message or "").strip()[:80] or None

        event_text = ""
        start_from_silence = False
        order_chat_msg: ChatMessage | None = None
        acting_guest: GuestProfile | None = None
        guest_client_ids: list[str] = []
        updated_guest_msg_ids: list[str] = []

        async with self._session_factory() as session:
            if self.current and self.current["id"] == track_id:
                raise RadioError("Ця пісня зараз грає")
            queued = await session.scalar(select(QueueItem.id).where(QueueItem.track_id == track_id))
            if queue_item_id is not None and queued != queue_item_id:
                raise RadioError("Цього замовлення вже немає в черзі")
            if not queued:
                if not user_id and is_anonymous_nick(nick):
                    guest_id = await get_guest_id_for_client(session, client_id)
                    guest = await session.get(GuestProfile, guest_id) if guest_id else None
                    if guest is None or is_anonymous_nick(guest.current_nick):
                        raise RadioError("Щоб замовити трек, увійдіть або вкажіть нік")
                already = QueueVote.client_id == client_id
                if user_id:
                    already = or_(already, QueueVote.user_id == user_id)
                if await session.scalar(select(QueueVote.id).where(already).limit(1)):
                    raise RadioError("Ви вже віддали голос. Дочекайтесь відтворення вашої пісні.")
        probe = None if queued else await self._order_probe(track_id)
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
                receipt = new_uuid()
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

                # A vote must still refer to the same order after acquiring the lock.
                if queue_item_id is not None and (existing_item is None or existing_item.id != queue_item_id):
                    raise RadioError("Цього замовлення вже немає в черзі")
                if acting_user is None and is_anonymous_nick(clean_nick):
                    action = "підтримати" if existing_item is not None else "замовити"
                    raise RadioError(f"Щоб {action} трек, увійдіть або вкажіть нік")

                if existing_item is None:
                    rem_anime = self.get_anime_cooldown_remaining(track.anime_id)
                    if rem_anime > 0:
                        mins, secs = divmod(rem_anime, 60)
                        raise RadioError(
                            f"Трек із цього тайтлу вже грав нещодавно. Зачекайте {mins}:{secs:02d}."
                        )

                if existing_item is None:
                    # First time this track enters queue — ensure it can actually play (auto-resolve YTM!)
                    if probe is None or not probe.matches(track):
                        raise RadioError("Трек змінився, повторіть замовлення")
                    mutated = await probe.apply(session, track)
                    ok = bool(probe.source)
                    if not ok:
                        await session.commit()
                        if mutated:
                            self.invalidate_catalog(rebuild_pool=probe.missing, track_ids=[track_id])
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
                            receipt=receipt,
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
                            receipt=receipt,
                            weight=frozen_weight,
                            is_blossom=blossom,
                        )
                    )
                    serialized = serialize_track(track)
                    event_text = f"@{clean_nick} підтримав «{serialized['title']}»"

                if blossom and acting_user is not None:
                    from fastapi import HTTPException
                    try:
                        await add_ledger(session, acting_user, "blossom_spend", blossom_delta=-1,
                                         operation=f"spend:{receipt}", note=serialized["title"])
                    except HTTPException as exc:
                        raise RadioError(exc.detail) from exc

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

                if existing_item is None and mutated:
                    self.invalidate_catalog(rebuild_pool=probe.missing, track_ids=[track_id])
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
        self.metrics["orders"].append(time.monotonic() - started)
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
                first = await session.scalar(select(QueueVote.id).where(QueueVote.queue_item_id == item_id)
                                             .order_by(QueueVote.voted_at, QueueVote.id).limit(1))
                if vote.id == first:
                    item = await session.get(QueueItem, item_id)
                    item.target = item.message = None
                    removed = await session.scalars(delete(ChatMessage).where(
                        ChatMessage.kind == "order", ChatMessage.track_id == track_id
                    ).returning(ChatMessage.id))
                    deleted_order_msg_ids.extend(removed)
                await session.delete(vote)
                await session.flush()

                if was_blossom and vote_user_id:
                    user = await session.get(User, vote_user_id)
                    if user:
                        from backend.services.rewards import add_ledger
                        await add_ledger(session, user, "blossom_refund", blossom_delta=1, note="Відкликано заявку", operation=f"refund:{vote.receipt}")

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
                    deleted_order_msg_ids.extend(await self._cleanup_finished_order_chat_messages(session))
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
                self._hearing = ListeningClock()
                counts = await reset_all_stats(session)
                await session.commit()
            if self.current is not None:
                self.current["playLogId"] = self.current["meterId"] = None
                await self._checkpoint()

        await self.broadcast_state()
        await self.broadcast_event("Адміністратор скинув статистику етеру")
        return counts

    async def pause_broadcast(self) -> bool:
        """Pause live broadcast playback while keeping queue orders open."""
        deleted_order_msg_ids: list[str] = []
        async with self._lock:
            was_paused = self.broadcast_paused
            self._hearing.sync([], None)
            self.broadcast_paused = True
            self.current = None
            self._clear_upcoming()
            self._cancel_timers()
            await self._checkpoint()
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
            await self._checkpoint()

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
        self._state_revision += 1
        revision = self._state_revision
        now_ms = int(time.time() * 1000)
        current_out = None
        if self.current is not None:
            elapsed = max(0.0, (now_ms - int(self.current["startedAt"])) / 1000.0)
            current_out = {k: v for k, v in self.current.items() if k not in ("playLogId", "meterId")}
            if not self.smart_mix_show_reason:
                current_out.pop("pickReason", None)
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
        voteskip_base, voteskip_voters, voteskip_personalizer = self._build_voteskip_base_and_personalizer(
            now_ms / 1000.0
        )
        upcoming_out: dict[str, Any] | None = None
        if not self.broadcast_paused and current_out is not None:
            if queue_out:
                upcoming_out = self._build_upcoming_preview(queue_out[0], from_queue=True)
            elif self._upcoming_preview and self._upcoming_preview.get("id") != current_out.get("id"):
                upcoming_out = self._upcoming_preview
        snapshot.payload = {
            "type": "state",
            "stateRevision": revision,
            "canPrepareOrder": True,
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
            "smartMix": self.get_smart_mix_config(),
            "voteSkip": voteskip_base,
            "liveReactions": self.build_live_reactions_payload(),
        }
        snapshot.voteskip_voters = voteskip_voters
        snapshot.voteskip_personalizer = voteskip_personalizer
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
                meta["sequence"] = meta.get("sequence", 0) + 1
                await asyncio.wait_for(ws.send_json({**payload, "sequence": meta["sequence"]}), timeout=WS_SEND_TIMEOUT)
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

        self.connections += 1
        now = time.monotonic()
        client_key = hash(client_id)
        if any(key == client_key and ts > now - 60 for ts, key in self._recent_connections):
            self.reconnect_times.append(now)
        self._recent_connections.append((now, client_key))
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

    async def authenticate_ws(self, ws: WebSocket, token: str) -> bool:
        """Upgrade an already-open WebSocket connection using a first-frame session token."""
        meta = self._clients.get(ws)
        if not meta or not token:
            return False
        payload = decode_session_token(str(token).strip())
        if not payload:
            await self._send_ws(ws, {"type": "error", "message": "Недійсний токен сесії"})
            return False

        user_id = str(payload["uid"]) if payload.get("uid") else None
        is_admin = bool(payload.get("role") == "admin")
        username: str | None = None
        avatar: str | None = None
        role = "admin" if is_admin else "guest"

        if user_id:
            async with self._session_factory() as session:
                user_row = await session.get(User, user_id)
                if user_row is None:
                    await self._send_ws(ws, {"type": "error", "message": "Користувача не знайдено"})
                    return False
                username = user_row.username
                avatar = user_row.avatar
                role = user_row.role or "user"
                is_admin = bool(is_admin or role == "admin")

        old_uid = meta.get("userId")
        if user_id:
            meta["userId"] = user_id
            meta["guestId"] = None
            meta["username"] = username
            meta["nick"] = username or meta.get("nick") or ""
            meta["avatar"] = avatar
            meta["avatarHue"] = None
        meta["isAdmin"] = is_admin
        meta["role"] = role
        self._hearing.sync(self._clients.values(), self.current)

        history = await self.get_chat_history_payload(
            client_id=meta["clientId"],
            user_id=meta.get("userId"),
            guest_id=meta.get("guestId"),
        )
        await self._send_ws(ws, history)
        await self.broadcast_state()
        await self.broadcast_room_users()
        if user_id:
            await self.broadcast_presence(user_id)
        if old_uid and old_uid != user_id:
            await self.broadcast_presence(old_uid)
        return True

    async def unregister_ws(self, ws: WebSocket) -> None:
        meta = self._clients.pop(ws, None)
        self._hearing.sync(self._clients.values(), self.current)
        if meta is None and ws not in self._evicted_users:
            return
        uid = meta.get("userId") if meta is not None else self._evicted_users.pop(ws)
        if uid and uid not in self._eligible_voteskip_user_ids():
            self._voteskip_voters.discard(str(uid))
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

    _PUBLIC_NOW_PLAYING_CURRENT_KEYS = (
        "id",
        "animeId",
        "animeTitle",
        "animeOriginalTitle",
        "animeTitleJa",
        "animePoster",
        "releaseId",
        "releaseTitle",
        "releaseType",
        "releaseYear",
        "trackNumber",
        "title",
        "artistIds",
        "artists",
        "artistDisplay",
        "type",
        "typeNumber",
        "typeLabel",
        "themeType",
        "episode",
        "part",
        "partLabel",
        "partTitle",
        "album",
        "links",
        "audioSource",
        "playable",
        "audioUrl",
        "previewUrl",
        "hasTvAudio",
        "videoUrl",
        "tvVideo",
        "duration",
        "mood",
        "energy",
        "bpm",
        "startedAt",
        "requestedBy",
        "requestedByUsername",
        "requestedByAvatar",
        "target",
        "message",
    )

    async def build_now_playing_payload(self, queue_limit: int = 5) -> dict[str, Any]:
        """Lightweight public now-playing snapshot for /api/now-playing and embed widgets."""
        now_ms = int(time.time() * 1000)
        current_out = None
        if self.current is not None:
            elapsed = max(0.0, (now_ms - int(self.current["startedAt"])) / 1000.0)
            current_out = {
                k: self.current[k]
                for k in self._PUBLIC_NOW_PLAYING_CURRENT_KEYS
                if k in self.current
            }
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
            if msg_type == "auth":
                await self.authenticate_ws(ws, str(raw.get("token") or ""))
                return
            if msg_type == "resync":
                history = await self.get_chat_history_payload(client_id=client_id, user_id=user_id,
                                                              guest_id=meta.get("guestId"))
                await self._send_ws(ws, history)
                await self._send_ws(ws, await self.build_state_payload(client_id, user_id))
                await self._send_ws(ws, {"type": "rewards_changed"})
            elif msg_type == "prepare_order":
                if rate_limiter.check(f"ws:prepare:{client_ip}", 3, 15.0):
                    self._prepare_order(str(raw.get("trackId") or "").strip())
            elif msg_type == "request":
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
                    queue_item_id=str(raw["queueItemId"]) if raw.get("queueItemId") is not None else None,
                )
                if user_id:
                    await self._send_ws(ws, {"type": "rewards_changed"})
            elif msg_type == "unvote":
                await self.unvote(client_id=client_id, user_id=user_id)
                if user_id:
                    await self._send_ws(ws, {"type": "rewards_changed"})
            elif msg_type == "presence":
                new_listening = bool(raw.get("listening"))
                changed = meta.get("listening") != new_listening
                meta["listening"] = new_listening
                meta["heardUntil"] = time.time() + 40 if new_listening else 0
                self._hearing.sync(self._clients.values(), self.current)
                if changed:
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
                    if user_id and not new_listening and user_id not in self._eligible_voteskip_user_ids():
                        self._voteskip_voters.discard(str(user_id))
                    await self.broadcast_room_users()
                    if user_id:
                        await self.broadcast_presence(user_id)
                        await self.broadcast_state()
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
            elif msg_type == "voteskip_toggle":
                if not rate_limiter.check(f"ws:voteskip:{client_id}", 1, 1.2):
                    raise RadioError("Занадто часто. Зачекайте секунду.")
                await self.toggle_voteskip(user_id=user_id)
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
