"""Holiday timer constants and preset normalization helpers."""

from __future__ import annotations

from typing import Any

VALID_HOLIDAY_TIMER_STYLES: tuple[str, ...] = ("bridge", "classic", "divergence")
VALID_HOLIDAY_TIMER_ANNUAL_PRESETS: tuple[str, ...] = (
    "new_year",
    "christmas",
    "st_nicholas",
    "spring_sakura",
    "halloween",
)
VALID_HOLIDAY_TIMER_PRESETS: tuple[str, ...] = (*VALID_HOLIDAY_TIMER_ANNUAL_PRESETS, "custom")
MIN_HOLIDAY_TARGET_MS = 946_684_800_000   # 2000-01-01 UTC
MAX_HOLIDAY_TARGET_MS = 4_102_444_800_000 # 2100-01-01 UTC


def parse_auto_presets(raw: Any) -> list[str]:
    """Return deduplicated valid annual holiday timer presets, defaulting to all."""
    if not isinstance(raw, list):
        return list(VALID_HOLIDAY_TIMER_ANNUAL_PRESETS)
    seen: list[str] = []
    for item in raw:
        if item in VALID_HOLIDAY_TIMER_ANNUAL_PRESETS and item not in seen:
            seen.append(item)
    return seen
