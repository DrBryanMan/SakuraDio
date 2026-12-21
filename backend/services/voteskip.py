"""Pure Voteskip calculation, guard, and formatting helpers."""

from __future__ import annotations

import math
from collections import deque
from typing import Any


def compute_voteskip_required(eligible_count: int, *, ratio: float, allow_solo: bool) -> int:
    if eligible_count <= 0:
        return 0
    if eligible_count == 1:
        return 1 if allow_solo else 2
    return max(2, math.ceil(eligible_count * ratio))


def is_order_track(cur: dict[str, Any] | None) -> bool:
    if not cur:
        return False
    return bool(cur.get("requestedBy") or cur.get("requestedByUserId"))


def prune_solo_history(
    history_map: dict[str, deque[float]],
    user_id: str,
    now_sec: float,
    *,
    window_sec: float = 3600.0,
) -> deque[float]:
    hist = history_map.get(user_id)
    if not hist:
        return deque()
    cutoff = now_sec - window_sec
    while hist and hist[0] <= cutoff:
        hist.popleft()
    if not hist:
        history_map.pop(user_id, None)
        return deque()
    return hist


def evaluate_voteskip_global_block(
    *,
    enabled: bool,
    broadcast_paused: bool,
    cur: dict[str, Any] | None,
    eligible_count: int,
    now_sec: float,
    cooldown_until: float,
    min_age_sec: int,
    min_remaining_sec: int,
    ratio: float,
    allow_solo: bool,
) -> tuple[str | None, int, int]:
    """Return `(block_reason, remaining_sec, required_votes)`."""
    if not enabled:
        return "disabled", 0, 0
    if broadcast_paused or not cur or not cur.get("id"):
        return "paused", 0, 0
    if is_order_track(cur):
        return "order_protected", 0, 0
    required = compute_voteskip_required(eligible_count, ratio=ratio, allow_solo=allow_solo)
    cd_rem = max(0, int(math.ceil(cooldown_until - now_sec)))
    if cd_rem > 0:
        return "cooldown", cd_rem, required
    started_ms = int(cur.get("startedAt") or int(now_sec * 1000))
    elapsed_sec = max(0.0, now_sec - started_ms / 1000.0)
    duration_sec = float(cur.get("duration") or 0.0)
    if elapsed_sec < min_age_sec:
        return "too_early", int(math.ceil(min_age_sec - elapsed_sec)), required
    if duration_sec > 0.0 and (duration_sec - elapsed_sec) < min_remaining_sec:
        return "too_late", 0, required
    if eligible_count == 1 and not allow_solo:
        return "solo_disabled", 0, 2
    return None, 0, required


def format_voteskip_error(reason: str, remaining_sec: int) -> str | None:
    if reason == "disabled":
        return "Голосування за пропуск зараз вимкнено"
    if reason == "paused":
        return "Етер зараз на паузі"
    if reason == "order_protected":
        return "Замовлені треки не можна пропускати голосуванням — це лише для авто-етеру"
    if reason == "cooldown":
        mins, secs = divmod(remaining_sec, 60)
        return f"Зачекайте {mins}:{secs:02d} перед наступним голосуванням за пропуск"
    if reason == "too_early":
        return f"Дайте треку пограти ще {remaining_sec} с перед голосуванням за пропуск"
    if reason == "too_late":
        return "Цей трек уже майже закінчився"
    if reason == "solo_disabled":
        return "Для пропуску потрібно щонайменше 2 слухачі онлайн"
    return None
