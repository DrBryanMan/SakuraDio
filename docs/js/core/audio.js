/** Synchronized server-time dual-deck radio audio player with smooth crossfade & shared Web Audio API graph. */

import { mediaUrl } from "./config.js";
import {
  emit,
  getCurrentPersonalTrack,
  hasPersonalStreamAccess,
  isPersonalStreamActive,
  store,
  subscribe,
} from "./store.js";
import { t } from "../i18n/uk.js";
import { showToast } from "../components/toast.js";
import {
  FADE_IN_SEC,
  QUICK_FADE_SEC,
  evaluateTransitionTick,
  recordingKey,
  matchesPreload,
  resolveUpcomingTrack,
} from "./audio-transition-logic.js";
import {
  buildPersonalQueueFromPlaylist,
  buildPersonalQueueFromTrack,
  cycleRepeatMode,
  normalizePersonalTrack,
  promoteTrackToFrontOfPersonalQueue,
  removePersonalTrackAt,
  resolveNextPersonalIndex,
  resolvePrevPersonalIndex,
} from "./personal-player-logic.js";

const LS_DEFAULT_VOL = "sakuradio:default-volume";
const LS_LEGACY_VOL = "sakuradio:volume";
const FALLBACK_DEFAULT_VOL = 0.8;
const TICK_INTERVAL_MS = 200;

function createDeck(name) {
  const el = new Audio();
  el.preload = "auto";
  el.crossOrigin = "anonymous";
  return {
    name,
    el,
    source: null,
    gainNode: null,
    fadeGain: 1,
    trackId: "",
    recording: "",
    ready: false,
    crossfading: false,
    fadeOutTimer: null,
    preloadCleanup: null,
  };
}

const deckA = createDeck("A");
const deckB = createDeck("B");
let activeDeck = deckA;
let standbyDeck = deckB;

let audioCtx = null;
let masterGain = null;
let activeStreamKey = "";
let loadGeneration = 0;
let activeCleanup = null;
let retryTimer = null;
let retryCount = 0;
let progressInterval = null;
let beforePersonalAutoAdvance = null;
const duckTokens = new Map();

export function setBeforePersonalAutoAdvance(fn) {
  beforePersonalAutoAdvance = typeof fn === "function" ? fn : null;
}

function getEffectiveDuckMultiplier() {
  if (duckTokens.size === 0) return 1;
  let minMult = 1;
  for (const m of duckTokens.values()) {
    if (m < minMult) minMult = m;
  }
  return minMult;
}

function clampVolume(val, fallback = FALLBACK_DEFAULT_VOL) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(1, Math.max(0, Math.round(num * 100) / 100));
}

function clampGain(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.min(1, Math.max(0, num));
}

function getEffectiveMasterVolume() {
  const baseVol = store.audio.muted ? 0 : store.audio.volume;
  return clampVolume(baseVol * getEffectiveDuckMultiplier(), 0);
}

export function getDefaultVolume() {
  try {
    const rawDefault = localStorage.getItem(LS_DEFAULT_VOL);
    if (rawDefault !== null && rawDefault !== "") {
      return clampVolume(rawDefault);
    }
    const legacy = JSON.parse(localStorage.getItem(LS_LEGACY_VOL) || "null");
    if (legacy && typeof legacy.volume === "number" && Number.isFinite(legacy.volume)) {
      return clampVolume(legacy.volume);
    }
  } catch {}
  return FALLBACK_DEFAULT_VOL;
}

export function setDefaultVolume(vol01) {
  const clamped = clampVolume(vol01);
  try {
    localStorage.setItem(LS_DEFAULT_VOL, String(clamped));
    localStorage.removeItem(LS_LEGACY_VOL);
  } catch {}
  return clamped;
}

function applyAudioVolume() {
  const masterVol = getEffectiveMasterVolume();
  if (audioCtx && masterGain) {
    const now = audioCtx.currentTime;
    try {
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setTargetAtTime(masterVol, now, 0.015);
    } catch {
      masterGain.gain.value = masterVol;
    }
    deckA.el.volume = 1;
    deckB.el.volume = 1;
    return;
  }
  deckA.el.volume = clampVolume(masterVol * deckA.fadeGain, 0);
  deckB.el.volume = clampVolume(masterVol * deckB.fadeGain, 0);
}

function setDeckFade(deck, targetGain, rampSec = 0) {
  const clamped = clampGain(targetGain);
  deck.fadeGain = clamped;
  if (audioCtx && deck.gainNode) {
    const now = audioCtx.currentTime;
    const param = deck.gainNode.gain;
    try {
      param.cancelScheduledValues(now);
      if (rampSec > 0.005) {
        param.setValueAtTime(param.value, now);
        param.linearRampToValueAtTime(clamped, now + rampSec);
      } else {
        param.setValueAtTime(clamped, now);
      }
    } catch {
      param.value = clamped;
    }
    return;
  }
  deck.el.volume = clampVolume(getEffectiveMasterVolume() * clamped, 0);
}

/**
 * Temporarily duck/silence the live radio output (e.g. while previewing another track)
 * without stopping playback or altering the user's listening/mute state.
 */
export function setAudioDucking(token, active, multiplier = 0) {
  if (!token) return;
  if (active) {
    duckTokens.set(token, clampVolume(multiplier, 0));
  } else {
    duckTokens.delete(token);
  }
  applyAudioVolume();
}

function clearPendingLoad() {
  clearTimeout(retryTimer);
  retryTimer = null;
  if (typeof activeCleanup === "function") {
    try {
      activeCleanup();
    } catch {}
    activeCleanup = null;
  }
}

function clearDeckPreload(deck) {
  if (typeof deck.preloadCleanup === "function") {
    try {
      deck.preloadCleanup();
    } catch {}
    deck.preloadCleanup = null;
  }
}

function resetDeck(deck) {
  clearTimeout(deck.fadeOutTimer);
  deck.fadeOutTimer = null;
  clearDeckPreload(deck);
  deck.trackId = "";
  deck.recording = "";
  deck.ready = false;
  deck.crossfading = false;
  setDeckFade(deck, 0, 0);
  try {
    deck.el.pause();
    deck.el.removeAttribute("src");
    deck.el.load();
  } catch {}
}

function fadeOutAndStopDeck(deck, durationSec = QUICK_FADE_SEC) {
  clearTimeout(deck.fadeOutTimer);
  deck.fadeOutTimer = null;
  clearDeckPreload(deck);
  deck.crossfading = false;
  if (deck.el.paused || deck.fadeGain <= 0.01 || durationSec <= 0.02) {
    resetDeck(deck);
    return;
  }
  setDeckFade(deck, 0, durationSec);
  deck.fadeOutTimer = setTimeout(() => {
    deck.fadeOutTimer = null;
    if (deck !== activeDeck) {
      resetDeck(deck);
    }
  }, Math.ceil(durationSec * 1000) + 60);
}

/**
 * Lazily construct the single shared AudioContext + dual-deck GainNodes -> masterGain on user gesture.
 * AudioMotionAnalyzer / visualizer taps `sourceNode` (masterGain) so crossfades visualize seamlessly.
 */
export function ensureAudioGraph() {
  if (audioCtx && masterGain) {
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return { audioCtx, sourceNode: masterGain };
  }
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  try {
    audioCtx = new Ctx();
    masterGain = audioCtx.createGain();
    masterGain.gain.setValueAtTime(getEffectiveMasterVolume(), audioCtx.currentTime);
    masterGain.connect(audioCtx.destination);

    for (const deck of [deckA, deckB]) {
      deck.source = audioCtx.createMediaElementSource(deck.el);
      deck.gainNode = audioCtx.createGain();
      deck.gainNode.gain.setValueAtTime(deck.fadeGain, audioCtx.currentTime);
      deck.source.connect(deck.gainNode);
      deck.gainNode.connect(masterGain);
      deck.el.volume = 1;
    }

    emit("audioGraphReady", { audioCtx, sourceNode: masterGain });
    return { audioCtx, sourceNode: masterGain };
  } catch (err) {
    console.warn("Web Audio initialization skipped:", err);
    return null;
  }
}

export function getAudioGraph() {
  return audioCtx && masterGain ? { audioCtx, sourceNode: masterGain } : null;
}

export function getAudioElement() {
  return activeDeck.el;
}

export function getAudioElements() {
  return [deckA.el, deckB.el];
}

export function getServerNowMs() {
  return Date.now() + store.clockOffsetMs;
}

export function computeLiveElapsedSec() {
  const cur = store.radio.current;
  if (!cur || !cur.startedAt) return 0;
  const elapsed = (getServerNowMs() - Number(cur.startedAt)) / 1000;
  const dur = Number(cur.duration || 180);
  return Math.max(0, Math.min(dur, elapsed));
}

function buildStreamKey(cur) {
  if (!cur) return "";
  return `${cur.id}:${cur.streamRevision || cur.startedAt || 0}:${recordingKey(cur)}`;
}

function buildTrackAudioUrl(track, { isRetry = false, retryNum = 0, personal = false } = {}) {
  const sep = track.audioUrl.includes("?") ? "&" : "?";
  const rev = encodeURIComponent(track.streamRevision || track.startedAt || (!personal && store.radio.current?.startedAt) || track.id || 1);
  const recording = personal ? "" : recordingKey(track);
  const sourceTag = personal ? "&personal=1" : recording ? `&recording=${encodeURIComponent(recording)}` : "";
  const retryTag = isRetry ? `&r=${retryNum}` : "";
  return mediaUrl(`${track.audioUrl}${sep}rev=${rev}${sourceTag}${retryTag}`);
}

function scheduleStreamRetry(key) {
  if (!store.audio.listening || activeStreamKey !== key) return;
  const cur = store.radio.current;
  if (!cur) return;
  const dur = Number(cur.duration || 0);
  if (dur > 0 && computeLiveElapsedSec() >= dur - 2) {
    // Track is practically finished; wait for the next track from the server
    return;
  }
  if (retryCount >= 2) {
    store.audio.loading = false;
    emit("audio");
    showToast(t.radio.audioLoadError, "err");
    return;
  }
  retryCount += 1;
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    if (store.audio.listening && activeStreamKey === key) {
      loadAndSyncCurrentTrack({ isRetry: true });
    }
  }, 1500 * retryCount);
}

function preloadStandbyTrack(track) {
  if (!track || !track.id || !track.audioUrl) return;
  if (!recordingKey(track) || matchesPreload(standbyDeck, track)) return;

  resetDeck(standbyDeck);
  const targetDeck = standbyDeck;
  const trackId = track.id;
  targetDeck.trackId = trackId;
  targetDeck.recording = recordingKey(track);
  targetDeck.ready = false;
  targetDeck.crossfading = false;
  setDeckFade(targetDeck, 0, 0);

  const onReady = () => {
    if (targetDeck !== standbyDeck || targetDeck.trackId !== trackId) return;
    targetDeck.ready = true;
    clearDeckPreload(targetDeck);
  };
  const onError = () => {
    if (targetDeck !== standbyDeck || targetDeck.trackId !== trackId) return;
    // Keep the failed identity until transition so each tick doesn't retry the preload.
    clearDeckPreload(targetDeck);
  };

  targetDeck.el.addEventListener("canplay", onReady, { once: true });
  targetDeck.el.addEventListener("loadeddata", onReady, { once: true });
  targetDeck.el.addEventListener("error", onError, { once: true });

  targetDeck.preloadCleanup = () => {
    targetDeck.el.removeEventListener("canplay", onReady);
    targetDeck.el.removeEventListener("loadeddata", onReady);
    targetDeck.el.removeEventListener("error", onError);
  };

  targetDeck.el.src = buildTrackAudioUrl(track);
  targetDeck.el.load();
}

async function startOverlapCrossfade() {
  const deck = standbyDeck;
  if (!store.audio.listening || !deck.trackId || !deck.ready || deck.crossfading) return;
  deck.crossfading = true;

  if (audioCtx && audioCtx.state === "suspended") {
    try {
      await audioCtx.resume();
    } catch {}
  }

  try {
    deck.el.currentTime = 0;
  } catch {}
  setDeckFade(deck, 0, 0);

  try {
    await deck.el.play();
    if (!store.audio.listening || (deck !== standbyDeck && deck !== activeDeck)) {
      resetDeck(deck);
      return;
    }
    setDeckFade(deck, 1, FADE_IN_SEC);
  } catch {
    deck.crossfading = false;
  }
}

async function promoteStandbyToActive(cur) {
  const prevDeck = activeDeck;
  const nextDeck = standbyDeck;
  const key = buildStreamKey(cur);

  clearPendingLoad();
  clearDeckPreload(nextDeck);
  clearTimeout(nextDeck.fadeOutTimer);
  nextDeck.fadeOutTimer = null;

  activeDeck = nextDeck;
  activeDeck.recording = "";
  standbyDeck = prevDeck;
  activeStreamKey = key;
  retryCount = 0;
  const gen = ++loadGeneration;

  // Finish fading out the previous track smoothly without a hard cut
  fadeOutAndStopDeck(prevDeck, prevDeck.fadeGain > 0.05 ? 0.45 : 0.12);

  if (nextDeck.crossfading && !nextDeck.el.paused) {
    nextDeck.crossfading = false;
    setDeckFade(nextDeck, 1, 0.35);
    store.audio.loading = false;
    emit("audio");
    return;
  }

  // Standby was preloaded & ready, start it immediately with a smooth fade-in
  nextDeck.crossfading = false;
  const offset = computeLiveElapsedSec();
  try {
    if (offset > 1.2) {
      if (Number.isFinite(nextDeck.el.duration) && nextDeck.el.duration > 1.5) {
        nextDeck.el.currentTime = Math.min(offset, Math.max(0, nextDeck.el.duration - 0.8));
      } else {
        nextDeck.el.currentTime = offset;
      }
    } else {
      nextDeck.el.currentTime = 0;
    }
  } catch {}

  if (audioCtx && audioCtx.state === "suspended") {
    try {
      await audioCtx.resume();
    } catch {}
  }

  setDeckFade(nextDeck, 0, 0);
  try {
    await nextDeck.el.play();
    if (gen !== loadGeneration || !store.audio.listening) return;
    setDeckFade(nextDeck, 1, 0.55);
    store.audio.loading = false;
    emit("audio");
  } catch (err) {
    if (gen !== loadGeneration || !store.audio.listening) return;
    if (err?.name === "AbortError") return;
    loadAndSyncCurrentTrack({ fadeInSec: QUICK_FADE_SEC });
  }
}

async function loadAndSyncCurrentTrack({ isRetry = false, fadeInSec = 0 } = {}) {
  const cur = store.radio.current;
  if (!cur || !cur.audioUrl) {
    stopListening();
    return;
  }

  clearPendingLoad();
  const key = buildStreamKey(cur);
  if (!isRetry) retryCount = 0;
  activeStreamKey = key;
  const gen = ++loadGeneration;

  store.audio.loading = true;
  emit("audio");

  ensureAudioGraph();
  applyAudioVolume();

  // If switching tracks directly (e.g. admin skip), smoothly fade out old deck on standby
  if (!isRetry && !activeDeck.el.paused && activeDeck.trackId && activeDeck.trackId !== cur.id) {
    const oldDeck = activeDeck;
    activeDeck = standbyDeck;
    standbyDeck = oldDeck;
    fadeOutAndStopDeck(oldDeck, QUICK_FADE_SEC);
  } else if (!isRetry) {
    resetDeck(standbyDeck);
  }

  const deck = activeDeck;
  clearTimeout(deck.fadeOutTimer);
  deck.fadeOutTimer = null;
  clearDeckPreload(deck);
  deck.trackId = cur.id;
  deck.recording = "";
  deck.ready = false;
  deck.crossfading = false;

  const srcUrl = buildTrackAudioUrl(cur, { isRetry, retryNum: retryCount });

  let started = false;
  const seekAndPlay = async () => {
    if (started || gen !== loadGeneration || !store.audio.listening || activeStreamKey !== key) return;
    started = true;
    clearPendingLoad();
    deck.ready = true;

    const offset = computeLiveElapsedSec();
    try {
      if (offset > 0.8) {
        if (Number.isFinite(deck.el.duration) && deck.el.duration > 1.5) {
          deck.el.currentTime = Math.min(offset, Math.max(0, deck.el.duration - 0.8));
        } else {
          deck.el.currentTime = offset;
        }
      }
    } catch {}

    if (audioCtx && audioCtx.state === "suspended") {
      try {
        await audioCtx.resume();
      } catch {}
    }

    const useFadeIn = fadeInSec > 0.02;
    setDeckFade(deck, useFadeIn ? 0 : 1, 0);

    try {
      await deck.el.play();
      if (gen !== loadGeneration) return;
      if (useFadeIn) {
        setDeckFade(deck, 1, fadeInSec);
      } else {
        setDeckFade(deck, 1, 0);
      }
      retryCount = 0;
      store.audio.loading = false;
      emit("audio");
    } catch (err) {
      if (gen !== loadGeneration || !store.audio.listening) return;
      if (err?.name === "AbortError") {
        // Interrupted by a newer load — do NOT turn off listening!
        return;
      }
      if (err?.name === "NotAllowedError") {
        store.audio.loading = false;
        store.audio.listening = false;
        emit("audio");
        showToast("Браузер заблокував автозапуск — натисніть Play ще раз.", "err");
        return;
      }
      scheduleStreamRetry(key);
    }
  };

  const onReady = () => {
    seekAndPlay();
  };
  const onLoadError = () => {
    if (gen !== loadGeneration || !store.audio.listening) return;
    clearPendingLoad();
    scheduleStreamRetry(key);
  };

  deck.el.addEventListener("loadedmetadata", onReady, { once: true });
  deck.el.addEventListener("canplay", onReady, { once: true });
  deck.el.addEventListener("error", onLoadError, { once: true });

  activeCleanup = () => {
    deck.el.removeEventListener("loadedmetadata", onReady);
    deck.el.removeEventListener("canplay", onReady);
    deck.el.removeEventListener("error", onLoadError);
  };

  // Always pause & force a fresh load() so previous track's readyState never races play()
  try {
    deck.el.pause();
  } catch {}
  deck.el.src = srcUrl;
  deck.el.load();
}

function handleTransitionTick() {
  if (isPersonalStreamActive()) return;
  if (!store.audio.listening || store.audio.loading || !store.radio.current) return;
  if (activeDeck.el.paused) return;

  const upcoming = resolveUpcomingTrack(store.radio);
  if (standbyDeck.recording && !matchesPreload(standbyDeck, upcoming)) resetDeck(standbyDeck);
  const step = evaluateTransitionTick({
    current: store.radio.current,
    upcoming,
    elapsedSec: store.audio.elapsed,
    standbyTrackId: standbyDeck.trackId,
    standbyReady: standbyDeck.ready,
    standbyCrossfading: standbyDeck.crossfading,
  });

  if (step.shouldCancelStandby) {
    resetDeck(standbyDeck);
  }
  if (step.shouldPreload && step.preloadTrack) {
    preloadStandbyTrack(step.preloadTrack);
  }
  if (step.shouldFadeOut) {
    setDeckFade(activeDeck, step.activeTargetGain, TICK_INTERVAL_MS / 1000);
  } else if (activeDeck.fadeGain < 0.99 && !store.audio.loading) {
    setDeckFade(activeDeck, 1, 0.2);
  }
  if (step.shouldStartOverlap) {
    startOverlapCrossfade();
  }
}

function syncPersonalProgressFromDeck() {
  const tr = getCurrentPersonalTrack();
  if (!tr) {
    store.personal.elapsed = 0;
    store.personal.duration = 0;
    store.audio.elapsed = 0;
    store.audio.duration = 0;
    return;
  }
  const el = activeDeck.el;
  const deckDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
  const dur = deckDur || Number(tr.duration || 0);
  const curTime =
    activeDeck.trackId === tr.id && Number.isFinite(el.currentTime) && el.currentTime >= 0
      ? el.currentTime
      : Number(store.personal.elapsed || 0);
  store.personal.duration = dur;
  store.personal.elapsed = dur > 0 ? Math.min(dur, curTime) : curTime;
  store.audio.duration = store.personal.duration;
  store.audio.elapsed = store.personal.elapsed;
}

async function loadAndPlayPersonalTrack(track, { startAt = 0, autoplay = true, fadeInSec = 0.15 } = {}) {
  if (!track || !track.audioUrl) return;
  clearPendingLoad();
  activeStreamKey = `personal:${track.id}`;
  retryCount = 0;
  const gen = ++loadGeneration;

  store.personal.loading = autoplay;
  store.personal.playing = autoplay;
  store.personal.elapsed = startAt;
  store.personal.duration = Number(track.duration || 0);
  store.audio.loading = autoplay;
  store.audio.listening = autoplay;
  store.audio.elapsed = startAt;
  store.audio.duration = store.personal.duration;
  emit("personal");
  emit("audio");
  emit("progress");

  ensureAudioGraph();
  applyAudioVolume();

  // Fast-path replay (e.g. repeat-one) without re-fetching audio over the network
  if (activeDeck.trackId === track.id && activeDeck.el.readyState >= 1 && activeDeck.el.getAttribute("src")) {
    try {
      activeDeck.el.currentTime = startAt;
      if (autoplay) {
        if (audioCtx && audioCtx.state === "suspended") {
          await audioCtx.resume().catch(() => {});
        }
        setDeckFade(activeDeck, 1, 0.08);
        await activeDeck.el.play();
      }
      store.personal.loading = false;
      store.personal.playing = autoplay;
      store.audio.loading = false;
      store.audio.listening = autoplay;
      syncPersonalProgressFromDeck();
      emit("personal");
      emit("audio");
      emit("progress");
      return;
    } catch {
      // Fall through to full reload if instant replay fails
    }
  }

  if (!activeDeck.el.paused && activeDeck.trackId && activeDeck.trackId !== track.id) {
    const oldDeck = activeDeck;
    activeDeck = standbyDeck;
    standbyDeck = oldDeck;
    fadeOutAndStopDeck(oldDeck, QUICK_FADE_SEC);
  } else {
    resetDeck(standbyDeck);
  }

  const deck = activeDeck;
  clearTimeout(deck.fadeOutTimer);
  deck.fadeOutTimer = null;
  clearDeckPreload(deck);
  deck.trackId = track.id;
  deck.recording = "";
  deck.ready = false;
  deck.crossfading = false;

  const srcUrl = buildTrackAudioUrl(track, { personal: true });
  let started = false;

  const onReady = async () => {
    if (started || gen !== loadGeneration || !isPersonalStreamActive()) return;
    started = true;
    clearPendingLoad();
    deck.ready = true;
    try {
      if (startAt > 0.2) {
        deck.el.currentTime = startAt;
      }
    } catch {}

    if (!autoplay) {
      store.personal.loading = false;
      store.audio.loading = false;
      syncPersonalProgressFromDeck();
      emit("personal");
      emit("audio");
      emit("progress");
      return;
    }

    if (audioCtx && audioCtx.state === "suspended") {
      try {
        await audioCtx.resume();
      } catch {}
    }

    const useFade = fadeInSec > 0.02;
    setDeckFade(deck, useFade ? 0 : 1, 0);
    try {
      await deck.el.play();
      if (gen !== loadGeneration || !isPersonalStreamActive()) return;
      setDeckFade(deck, 1, useFade ? fadeInSec : 0);
      store.personal.loading = false;
      store.personal.playing = true;
      store.audio.loading = false;
      store.audio.listening = true;
      syncPersonalProgressFromDeck();
      emit("personal");
      emit("audio");
      emit("progress");
    } catch (err) {
      if (gen !== loadGeneration || !isPersonalStreamActive()) return;
      if (err?.name === "AbortError") return;
      store.personal.loading = false;
      store.personal.playing = false;
      store.audio.loading = false;
      store.audio.listening = false;
      emit("personal");
      emit("audio");
      if (err?.name === "NotAllowedError") {
        showToast("Браузер заблокував автозапуск — натисніть Play ще раз.", "err");
      } else {
        showToast(t.radio.audioLoadError, "err");
      }
    }
  };

  const onError = () => {
    if (gen !== loadGeneration || !isPersonalStreamActive()) return;
    clearPendingLoad();
    store.personal.loading = false;
    store.personal.playing = false;
    store.audio.loading = false;
    store.audio.listening = false;
    emit("personal");
    emit("audio");
    showToast(`Не вдалося завантажити «${track.title}»`, "err");
  };

  deck.el.addEventListener("loadedmetadata", onReady, { once: true });
  deck.el.addEventListener("canplay", onReady, { once: true });
  deck.el.addEventListener("error", onError, { once: true });
  activeCleanup = () => {
    deck.el.removeEventListener("loadedmetadata", onReady);
    deck.el.removeEventListener("canplay", onReady);
    deck.el.removeEventListener("error", onError);
  };

  try {
    deck.el.pause();
  } catch {}
  deck.el.src = srcUrl;
  deck.el.load();
}

const LS_ACTIVE_STREAM = "sakuradio:active-stream";
const LS_PERSONAL_AUTO_REMOVE = "sakuradio:personal-auto-remove";

function loadSavedAutoRemovePlayed() {
  try {
    return localStorage.getItem(LS_PERSONAL_AUTO_REMOVE) === "1";
  } catch {
    return false;
  }
}

function saveAutoRemovePlayed(enabled) {
  try {
    localStorage.setItem(LS_PERSONAL_AUTO_REMOVE, enabled ? "1" : "0");
  } catch {}
}

function loadSavedStreamId() {
  try {
    return localStorage.getItem(LS_ACTIVE_STREAM) === "personal" ? "personal" : "live";
  } catch {
    return "live";
  }
}

function saveStreamId(streamId) {
  try {
    localStorage.setItem(LS_ACTIVE_STREAM, streamId === "personal" ? "personal" : "live");
  } catch {}
}

export function switchStream(streamId, { persist = true } = {}) {
  const nextId = streamId === "personal" ? "personal" : "live";
  if (nextId === "personal" && !hasPersonalStreamAccess()) {
    return false;
  }
  if (persist) saveStreamId(nextId);
  if (store.stream.activeId === nextId) return true;

  const wasPlaying = store.audio.listening;
  loadGeneration += 1;
  clearPendingLoad();
  activeStreamKey = "";
  retryCount = 0;

  if (nextId === "personal") {
    resetDeck(deckA);
    resetDeck(deckB);
    store.stream.activeId = "personal";
    store.audio.listening = false;
    store.audio.loading = false;
    store.personal.playing = false;
    store.personal.loading = false;
    syncPersonalProgressFromDeck();
    emit("stream");
    emit("personal");
    emit("audio");
    emit("progress");
    return true;
  }

  // Switching back to live broadcast
  resetDeck(deckA);
  resetDeck(deckB);
  store.stream.activeId = "live";
  store.personal.playing = false;
  store.personal.loading = false;
  store.audio.listening = false;
  store.audio.loading = false;
  const cur = store.radio.current;
  store.audio.duration = Number(cur?.duration || 0);
  store.audio.elapsed = computeLiveElapsedSec();
  emit("stream");
  emit("personal");
  emit("audio");
  emit("progress");

  if (wasPlaying && cur) {
    startListening();
  }
  return true;
}

export function playPersonalTrack(track, { contextTracks = null, source = null } = {}) {
  if (!hasPersonalStreamAccess()) {
    showToast("Особистий потік доступний на рівні Blossom Lotus", "info");
    return false;
  }
  const hasContext = Array.isArray(contextTracks) && contextTracks.length > 0;
  const built = hasContext
    ? buildPersonalQueueFromTrack(track, contextTracks)
    : promoteTrackToFrontOfPersonalQueue(store.personal.tracks, track);
  if (!built.tracks.length || built.currentIndex < 0) {
    showToast("Для цього треку немає доступного аудіо", "err");
    return false;
  }
  if (!isPersonalStreamActive()) {
    switchStream("personal");
  }
  store.personal.tracks = built.tracks;
  store.personal.currentIndex = built.currentIndex;
  store.personal.source =
    source ||
    (built.tracks.length > 1
      ? { type: "queue", id: null, title: "Особиста черга" }
      : { type: "track", id: built.tracks[0].id, title: built.tracks[0].title });
  loadAndPlayPersonalTrack(built.tracks[built.currentIndex]);
  return true;
}

export function playPersonalPlaylist(playlist, { shuffle = false, startTrackId = null } = {}) {
  if (!hasPersonalStreamAccess()) {
    showToast("Особистий потік доступний на рівні Blossom Lotus", "info");
    return false;
  }
  const built = buildPersonalQueueFromPlaylist(playlist, { shuffle, startTrackId });
  if (!built.tracks.length) {
    showToast("У цьому плейлисті немає доступних для відтворення треків", "info");
    return false;
  }
  if (!isPersonalStreamActive()) {
    switchStream("personal");
  }
  store.personal.tracks = built.tracks;
  store.personal.currentIndex = built.currentIndex;
  store.personal.shuffle = Boolean(shuffle);
  store.personal.source = {
    type: "playlist",
    id: playlist?.id || null,
    title: playlist?.title || "Плейлист",
  };
  loadAndPlayPersonalTrack(built.tracks[built.currentIndex]);
  return true;
}

export function appendToPersonalQueue(track) {
  if (!hasPersonalStreamAccess()) {
    showToast("Особистий потік доступний на рівні Blossom Lotus", "info");
    return false;
  }
  const norm = normalizePersonalTrack(track);
  if (!norm) {
    showToast("Для цього треку немає доступного аудіо", "err");
    return false;
  }
  if (!store.personal.tracks.length) {
    store.personal.tracks = [norm];
    store.personal.currentIndex = 0;
    store.personal.source = { type: "queue", id: null, title: "Особиста черга" };
    emit("personal");
    showToast(`Додано в чергу особистого потоку: «${norm.title}»`, "ok");
    return true;
  }
  if (store.personal.tracks.some((tr) => tr.id === norm.id)) {
    showToast(`«${norm.title}» вже є в черзі особистого потоку`, "info");
    return false;
  }
  store.personal.tracks = [...store.personal.tracks, norm];
  emit("personal");
  showToast(`Додано в чергу особистого потоку: «${norm.title}»`, "ok");
  return true;
}

export async function togglePersonalPlayPause() {
  if (!isPersonalStreamActive()) return;
  const tr = getCurrentPersonalTrack();
  if (!tr) return;

  if (store.personal.playing && !activeDeck.el.paused) {
    try {
      activeDeck.el.pause();
    } catch {}
    store.personal.playing = false;
    store.personal.loading = false;
    store.audio.listening = false;
    store.audio.loading = false;
    syncPersonalProgressFromDeck();
    emit("personal");
    emit("audio");
    emit("progress");
    return;
  }

  ensureAudioGraph();
  if (activeDeck.trackId === tr.id && activeDeck.el.getAttribute("src")) {
    if (audioCtx && audioCtx.state === "suspended") {
      try {
        await audioCtx.resume();
      } catch {}
    }
    setDeckFade(activeDeck, 1, 0.1);
    try {
      await activeDeck.el.play();
      store.personal.playing = true;
      store.personal.loading = false;
      store.audio.listening = true;
      store.audio.loading = false;
      emit("personal");
      emit("audio");
    } catch {
      loadAndPlayPersonalTrack(tr, { startAt: store.personal.elapsed || 0 });
    }
    return;
  }
  loadAndPlayPersonalTrack(tr, { startAt: store.personal.elapsed || 0 });
}

export function personalNext({ manual = true } = {}) {
  if (!isPersonalStreamActive()) return;
  const oldTracks = store.personal.tracks || [];
  const oldIdx = store.personal.currentIndex;

  if (!manual && store.personal.autoRemovePlayed && store.personal.repeat !== "one" && oldIdx >= 0 && oldIdx < oldTracks.length) {
    const rawNextIdx = resolveNextPersonalIndex(oldTracks, oldIdx, {
      shuffle: store.personal.shuffle,
      repeat: store.personal.repeat,
      manual: false,
    });
    const nextTrackId = rawNextIdx >= 0 && rawNextIdx !== oldIdx ? oldTracks[rawNextIdx]?.id : null;
    const { tracks } = removePersonalTrackAt(oldTracks, oldIdx, oldIdx);
    store.personal.tracks = tracks;
    if (!tracks.length || !nextTrackId) {
      store.personal.currentIndex = tracks.length ? 0 : -1;
      if (!tracks.length) store.personal.source = null;
      loadGeneration += 1;
      clearPendingLoad();
      resetDeck(deckA);
      resetDeck(deckB);
      store.personal.playing = false;
      store.personal.loading = false;
      store.audio.listening = false;
      store.audio.loading = false;
      syncPersonalProgressFromDeck();
      emit("personal");
      emit("audio");
      emit("progress");
      return;
    }
    const newIdx = Math.max(0, tracks.findIndex((tr) => tr.id === nextTrackId));
    store.personal.currentIndex = newIdx;
    loadAndPlayPersonalTrack(tracks[newIdx]);
    return;
  }

  const nextIdx = resolveNextPersonalIndex(oldTracks, oldIdx, {
    shuffle: store.personal.shuffle,
    repeat: store.personal.repeat,
    manual,
  });
  if (nextIdx < 0) {
    store.personal.playing = false;
    store.personal.loading = false;
    store.audio.listening = false;
    store.audio.loading = false;
    emit("personal");
    emit("audio");
    return;
  }
  store.personal.currentIndex = nextIdx;
  loadAndPlayPersonalTrack(oldTracks[nextIdx]);
}

export function personalPrev() {
  if (!isPersonalStreamActive()) return;
  if (store.personal.elapsed > 3 && activeDeck.el.getAttribute("src")) {
    seekPersonal(0);
    return;
  }
  const prevIdx = resolvePrevPersonalIndex(store.personal.tracks, store.personal.currentIndex, {
    repeat: store.personal.repeat,
  });
  if (prevIdx < 0) return;
  store.personal.currentIndex = prevIdx;
  loadAndPlayPersonalTrack(store.personal.tracks[prevIdx]);
}

export function seekPersonal(seconds) {
  if (!isPersonalStreamActive()) return;
  const tr = getCurrentPersonalTrack();
  if (!tr) return;
  const dur = store.personal.duration || Number(tr.duration || 0);
  const clamped = Math.max(0, dur > 0 ? Math.min(dur, Number(seconds) || 0) : Math.max(0, Number(seconds) || 0));
  if (activeDeck.trackId === tr.id && activeDeck.el.readyState >= 1) {
    try {
      activeDeck.el.currentTime = clamped;
    } catch {}
  }
  store.personal.elapsed = clamped;
  store.audio.elapsed = clamped;
  emit("progress");
}

/**
 * Attach pointer click & drag scrubbing to a seekable progress bar element.
 * Returns `{ isScrubbing: () => boolean, destroy: () => void }`.
 */
export function attachSeekScrub(barEl, { canSeek, getDuration, onPreview, onCommit, onCancel } = {}) {
  let activePointerId = null;
  let lastRatio = 0;
  let activeDur = 0;
  let cachedRect = null;

  const ratioFromClientX = (clientX) => {
    const rect = cachedRect || barEl.getBoundingClientRect();
    if (rect.width <= 0) return lastRatio;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const finish = (commit) => {
    if (activePointerId === null) return;
    const pid = activePointerId;
    activePointerId = null;
    cachedRect = null;
    barEl.classList.remove("is-scrubbing");
    try {
      if (barEl.hasPointerCapture(pid)) barEl.releasePointerCapture(pid);
    } catch {}
    if (commit) {
      onCommit?.(lastRatio, activeDur);
    } else {
      onCancel?.();
    }
  };

  const onPointerDown = (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if (!canSeek?.()) return;
    const dur = Number(getDuration?.() || 0);
    if (dur <= 0) return;
    e.preventDefault();
    activePointerId = e.pointerId;
    activeDur = dur;
    cachedRect = barEl.getBoundingClientRect();
    lastRatio = ratioFromClientX(e.clientX);
    barEl.classList.add("is-scrubbing");
    try {
      barEl.setPointerCapture(e.pointerId);
    } catch {}
    onPreview?.(lastRatio, activeDur);
  };

  const onPointerMove = (e) => {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    lastRatio = ratioFromClientX(e.clientX);
    onPreview?.(lastRatio, activeDur);
  };

  const onPointerUp = (e) => {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    lastRatio = ratioFromClientX(e.clientX);
    finish(true);
  };

  const onPointerCancel = (e) => {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    finish(false);
  };

  const onLostCapture = (e) => {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    finish(false);
  };

  barEl.addEventListener("pointerdown", onPointerDown);
  barEl.addEventListener("pointermove", onPointerMove);
  barEl.addEventListener("pointerup", onPointerUp);
  barEl.addEventListener("pointercancel", onPointerCancel);
  barEl.addEventListener("lostpointercapture", onLostCapture);

  return {
    isScrubbing: () => activePointerId !== null,
    destroy: () => {
      finish(false);
      barEl.removeEventListener("pointerdown", onPointerDown);
      barEl.removeEventListener("pointermove", onPointerMove);
      barEl.removeEventListener("pointerup", onPointerUp);
      barEl.removeEventListener("pointercancel", onPointerCancel);
      barEl.removeEventListener("lostpointercapture", onLostCapture);
    },
  };
}

export function jumpToPersonalIndex(index) {
  if (!isPersonalStreamActive()) return;
  if (index < 0 || index >= store.personal.tracks.length) return;
  store.personal.currentIndex = index;
  loadAndPlayPersonalTrack(store.personal.tracks[index]);
}

export function removeFromPersonalQueue(index) {
  const { tracks, currentIndex, removedCurrent } = removePersonalTrackAt(
    store.personal.tracks,
    store.personal.currentIndex,
    index,
  );
  store.personal.tracks = tracks;
  store.personal.currentIndex = currentIndex;
  if (!tracks.length) {
    store.personal.source = null;
    if (isPersonalStreamActive()) {
      loadGeneration += 1;
      clearPendingLoad();
      resetDeck(deckA);
      resetDeck(deckB);
      store.personal.playing = false;
      store.personal.loading = false;
      store.audio.listening = false;
      store.audio.loading = false;
      syncPersonalProgressFromDeck();
      emit("audio");
      emit("progress");
    }
    emit("personal");
    return;
  }
  if (removedCurrent && isPersonalStreamActive()) {
    loadAndPlayPersonalTrack(tracks[currentIndex], { autoplay: store.personal.playing });
    return;
  }
  emit("personal");
}

export function clearPersonalQueue() {
  store.personal.tracks = [];
  store.personal.currentIndex = -1;
  store.personal.source = null;
  if (isPersonalStreamActive()) {
    loadGeneration += 1;
    clearPendingLoad();
    resetDeck(deckA);
    resetDeck(deckB);
    store.personal.playing = false;
    store.personal.loading = false;
    store.audio.listening = false;
    store.audio.loading = false;
    syncPersonalProgressFromDeck();
    emit("audio");
    emit("progress");
  }
  emit("personal");
}

export function togglePersonalShuffle() {
  store.personal.shuffle = !store.personal.shuffle;
  emit("personal");
}

export function cyclePersonalRepeat() {
  store.personal.repeat = cycleRepeatMode(store.personal.repeat);
  emit("personal");
}

export function togglePersonalAutoRemove() {
  store.personal.autoRemovePlayed = !store.personal.autoRemovePlayed;
  saveAutoRemovePlayed(store.personal.autoRemovePlayed);
  emit("personal");
  return store.personal.autoRemovePlayed;
}

export function startListening() {
  if (isPersonalStreamActive()) {
    togglePersonalPlayPause();
    return;
  }
  if (!store.radio.current) return;
  ensureAudioGraph(); // Must run inside click gesture to unlock AudioContext immediately
  store.audio.listening = true;
  emit("audio");
  loadAndSyncCurrentTrack({ fadeInSec: 0.15 });
}

export function stopListening() {
  loadGeneration += 1;
  clearPendingLoad();
  store.audio.listening = false;
  store.audio.loading = false;
  store.personal.playing = false;
  store.personal.loading = false;
  activeStreamKey = "";
  retryCount = 0;
  resetDeck(deckA);
  resetDeck(deckB);
  emit("audio");
  if (isPersonalStreamActive()) emit("personal");
}

export function toggleListening() {
  if (isPersonalStreamActive()) {
    togglePersonalPlayPause();
    return;
  }
  if (store.audio.listening) {
    stopListening();
  } else {
    startListening();
  }
}

export function setVolume(vol01) {
  const clamped = clampVolume(vol01, store.audio.volume);
  store.audio.volume = clamped;
  if (clamped > 0 && store.audio.muted) {
    store.audio.muted = false;
  }
  applyAudioVolume();
  emit("audio");
}

export function toggleMute() {
  store.audio.muted = !store.audio.muted;
  applyAudioVolume();
  emit("audio");
}

export function initAudioPlayer() {
  store.audio.volume = getDefaultVolume();
  store.audio.muted = false;
  applyAudioVolume();

  // Mid-track network error recovery & personal stream track-ended auto-advance
  for (const deck of [deckA, deckB]) {
    deck.el.addEventListener("error", () => {
      if (isPersonalStreamActive()) return;
      if (deck !== activeDeck || !store.audio.listening || activeCleanup) return;
      scheduleStreamRetry(activeStreamKey);
    });
    deck.el.addEventListener("ended", () => {
      if (!isPersonalStreamActive() || deck !== activeDeck) return;
      if (typeof beforePersonalAutoAdvance === "function" && beforePersonalAutoAdvance()) {
        return;
      }
      personalNext({ manual: false });
    });
  }

  // If browser resumes from background tab & AudioContext paused, keep it alive
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && store.audio.listening) {
      if (audioCtx && audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }
      if (isPersonalStreamActive()) return;
      if (store.radio.current && activeDeck.el.paused && !store.audio.loading) {
        const curKey = buildStreamKey(store.radio.current);
        if (curKey !== activeStreamKey) {
          loadAndSyncCurrentTrack({ fadeInSec: QUICK_FADE_SEC });
        } else {
          const offset = computeLiveElapsedSec();
          const dur = Number(store.radio.current.duration || 0);
          if (!dur || offset < dur - 1.5) {
            activeDeck.el.play().catch(() => {});
          }
        }
      }
    }
  });

  let restoredSavedStream = false;

  const syncSavedStreamWithSession = () => {
    if (isPersonalStreamActive() && !hasPersonalStreamAccess()) {
      switchStream("live", { persist: false });
      return;
    }
    if (!restoredSavedStream && loadSavedStreamId() === "personal" && hasPersonalStreamAccess()) {
      restoredSavedStream = true;
      if (!isPersonalStreamActive()) {
        switchStream("personal", { persist: false });
      }
    }
  };

  subscribe("session", syncSavedStreamWithSession);
  store.personal.autoRemovePlayed = loadSavedAutoRemovePlayed();
  syncSavedStreamWithSession();

  subscribe("radio", () => {
    if (isPersonalStreamActive()) return;
    const cur = store.radio.current;
    store.audio.duration = Number(cur?.duration || 0);
    store.audio.elapsed = computeLiveElapsedSec();
    emit("progress");

    if (!cur) {
      if (store.audio.listening) stopListening();
      return;
    }

    const newKey = buildStreamKey(cur);
    if (store.audio.listening && newKey !== activeStreamKey) {
      if (matchesPreload(standbyDeck, cur) && (standbyDeck.crossfading || standbyDeck.ready)) {
        promoteStandbyToActive(cur);
      } else {
        loadAndSyncCurrentTrack({ fadeInSec: QUICK_FADE_SEC });
      }
      return;
    }

    // Even when current track hasn't changed, queue/upcoming may have updated during the preload window
    if (store.audio.listening) {
      handleTransitionTick();
    }
  });

  clearInterval(progressInterval);
  progressInterval = setInterval(() => {
    if (isPersonalStreamActive()) {
      syncPersonalProgressFromDeck();
      emit("progress");
      return;
    }
    const cur = store.radio.current;
    store.audio.duration = Number(cur?.duration || 0);
    store.audio.elapsed = computeLiveElapsedSec();
    emit("progress");
    handleTransitionTick();
  }, TICK_INTERVAL_MS);
}
