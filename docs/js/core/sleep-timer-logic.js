/**
 * Pure DOM-free helpers for the Sleep Timer.
 * Unit-tested directly in Node.js (`node --test`).
 */

export const SLEEP_TIMER_PRESETS = Object.freeze([15, 30, 45, 60, 90]);
export const SLEEP_TIMER_FADE_MS = 10_000;
export const SLEEP_TIMER_MIN_MINUTES = 1;
export const SLEEP_TIMER_MAX_MINUTES = 240;

export function clampSleepMinutes(minutes) {
  const n = Math.round(Number(minutes));
  if (!Number.isFinite(n)) return null;
  if (n < SLEEP_TIMER_MIN_MINUTES || n > SLEEP_TIMER_MAX_MINUTES) return null;
  return n;
}

export function getSleepTimerRemainingMs(timerState, nowMs = Date.now()) {
  if (!timerState || timerState.mode !== "duration") return 0;
  const endsAt = Number(timerState.endsAt);
  if (!Number.isFinite(endsAt) || endsAt <= 0) return 0;
  return Math.max(0, endsAt - nowMs);
}

export function isSleepTimerActive(timerState) {
  return Boolean(timerState && (timerState.mode === "duration" || timerState.mode === "end_of_track"));
}

/**
 * Returns audio ducking multiplier in [0, 1] during the final fade-out window.
 */
export function computeSleepFadeMultiplier(remainingMs, fadeMs = SLEEP_TIMER_FADE_MS) {
  const rem = Number(remainingMs);
  const fade = Number(fadeMs);
  if (!Number.isFinite(rem) || rem <= 0) return 0;
  if (!Number.isFinite(fade) || fade <= 0 || rem >= fade) return 1;
  const ratio = rem / fade;
  // Gentle ease-in curve (perceptually smoother volume fade-out)
  return Math.max(0, Math.min(1, Number((ratio * ratio).toFixed(3))));
}

/**
 * Format remaining sleep timer duration for compact badges (MM:SS or H:MM:SS).
 */
export function formatSleepRemaining(remainingMs) {
  const totalSec = Math.max(0, Math.ceil(Number(remainingMs || 0) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${pad(m)}:${pad(s)}`;
}
