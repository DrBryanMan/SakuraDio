"""3-phase Night Mode schedule computation and deep-night copy."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

VALID_NIGHT_POLICIES: tuple[str, ...] = ("block_energetic", "block_intense")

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
