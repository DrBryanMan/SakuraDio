/** Pure crossfade & preload timing logic for synchronized dual-deck radio playback. */

export const PRELOAD_LEAD_SEC = 5.0;
export const FADE_OUT_SEC = 3.0;
export const OVERLAP_START_SEC = 1.0;
export const FADE_IN_SEC = 1.0;
export const QUICK_FADE_SEC = 0.25;
export const MIN_TRACK_DURATION_FOR_FADE_SEC = 8.0;

// The same catalog track can air as a TV cut, a full recording or an alternate upload.
export function recordingKey(track) {
  if (track?.audioSource === "ytm" && track.ytmVideoId) return "ytm:" + track.ytmVideoId;
  if (track?.audioSource === "local" && track.audioFileId) return "local:" + track.audioFileId;
  if (track?.audioSource === "anisongdb") return "anisongdb";
  return "";
}

export function matchesPreload(deck, track) {
  return Boolean(track && deck.trackId === track.id && deck.recording && deck.recording === recordingKey(track));
}

function clamp01(val) {
  if (!Number.isFinite(val)) return 0;
  return Math.min(1, Math.max(0, val));
}

/**
 * Equal-power fade-out gain (1 -> 0 as remainingSec approaches 0).
 * Uses quarter-sine curve so perceived loudness decays smoothly without an abrupt drop.
 */
export function computeFadeOutGain(remainingSec, fadeOutSec = FADE_OUT_SEC) {
  if (!Number.isFinite(remainingSec) || fadeOutSec <= 0) return 1;
  if (remainingSec >= fadeOutSec) return 1;
  if (remainingSec <= 0) return 0;
  const ratio = clamp01(remainingSec / fadeOutSec);
  return Math.sin(ratio * (Math.PI / 2));
}

/**
 * Equal-power fade-in gain (0 -> 1 as elapsedSec progresses from 0 to fadeInSec).
 */
export function computeFadeInGain(elapsedSec, fadeInSec = FADE_IN_SEC) {
  if (!Number.isFinite(elapsedSec) || fadeInSec <= 0) return 1;
  if (elapsedSec <= 0) return 0;
  if (elapsedSec >= fadeInSec) return 1;
  const ratio = clamp01(elapsedSec / fadeInSec);
  return Math.sin(ratio * (Math.PI / 2));
}

/**
 * Determine the next track to preload from live radio state.
 * Queue head always takes priority over pre-selected random/playlist upcoming track.
 */
export function resolveUpcomingTrack(radio) {
  if (!radio || radio.broadcastPaused || !radio.current) return null;
  const curId = radio.current.id;
  const queueTop = Array.isArray(radio.queue) && radio.queue.length > 0 ? radio.queue[0] : null;
  const candidate = queueTop && queueTop.id && queueTop.audioUrl ? queueTop : radio.upcoming;
  if (!candidate || !candidate.id || !candidate.audioUrl) return null;
  if (candidate.id === curId) return null;
  return candidate;
}

/**
 * Evaluate what the dual-deck audio player should do on the current playback tick.
 */
export function evaluateTransitionTick({
  current,
  upcoming,
  elapsedSec,
  standbyTrackId = "",
  standbyReady = false,
  standbyCrossfading = false,
}) {
  const durationSec = Number(current?.duration || 0);
  if (!current || !Number.isFinite(durationSec) || durationSec <= 0) {
    return {
      remainingSec: Infinity,
      shouldPreload: false,
      preloadTrack: null,
      shouldFadeOut: false,
      activeTargetGain: 1,
      shouldStartOverlap: false,
      shouldCancelStandby: Boolean(standbyTrackId && !standbyCrossfading),
    };
  }

  const remainingSec = Math.max(0, durationSec - Math.max(0, Number(elapsedSec || 0)));
  const allowFade = durationSec >= MIN_TRACK_DURATION_FOR_FADE_SEC;
  const hasUpcoming = Boolean(upcoming && upcoming.id && upcoming.audioUrl && upcoming.id !== current.id);

  const shouldCancelStandby = Boolean(
    standbyTrackId &&
      !standbyCrossfading &&
      (!hasUpcoming || upcoming.id !== standbyTrackId || remainingSec > PRELOAD_LEAD_SEC + 2.0),
  );

  const shouldPreload = Boolean(
    hasUpcoming &&
      !standbyCrossfading &&
      remainingSec <= PRELOAD_LEAD_SEC &&
      standbyTrackId !== upcoming.id,
  );

  const shouldFadeOut = Boolean(allowFade && remainingSec <= FADE_OUT_SEC);
  const activeTargetGain = shouldFadeOut ? computeFadeOutGain(remainingSec, FADE_OUT_SEC) : 1;

  const shouldStartOverlap = Boolean(
    allowFade &&
      hasUpcoming &&
      !standbyCrossfading &&
      standbyTrackId === upcoming.id &&
      standbyReady &&
      remainingSec <= OVERLAP_START_SEC,
  );

  return {
    remainingSec,
    shouldPreload,
    preloadTrack: shouldPreload ? upcoming : null,
    shouldFadeOut,
    activeTargetGain,
    shouldStartOverlap,
    shouldCancelStandby,
  };
}
