/** Synchronized server-time dual-deck radio audio player with smooth crossfade & shared Web Audio API graph. */

import { mediaUrl } from "./config.js";
import { emit, store, subscribe } from "./store.js";
import { t } from "../i18n/uk.js";
import { showToast } from "../components/toast.js";
import {
  FADE_IN_SEC,
  QUICK_FADE_SEC,
  evaluateTransitionTick,
  resolveUpcomingTrack,
} from "./audio-transition-logic.js";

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
const duckTokens = new Map();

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
  return `${cur.id}:${cur.streamRevision || cur.startedAt || 0}`;
}

function buildTrackAudioUrl(track, { isRetry = false, retryNum = 0 } = {}) {
  const sep = track.audioUrl.includes("?") ? "&" : "?";
  const rev = encodeURIComponent(track.streamRevision || track.startedAt || track.id || 1);
  const retryTag = isRetry ? `&r=${retryNum}` : "";
  return mediaUrl(`${track.audioUrl}${sep}rev=${rev}${retryTag}`);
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
  if (standbyDeck.trackId === track.id && (standbyDeck.ready || standbyDeck.preloadCleanup)) return;

  resetDeck(standbyDeck);
  const targetDeck = standbyDeck;
  const trackId = track.id;
  targetDeck.trackId = trackId;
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
    resetDeck(targetDeck);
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
  if (!store.audio.listening || store.audio.loading || !store.radio.current) return;
  if (activeDeck.el.paused) return;

  const upcoming = resolveUpcomingTrack(store.radio);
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

export function startListening() {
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
  activeStreamKey = "";
  retryCount = 0;
  resetDeck(deckA);
  resetDeck(deckB);
  emit("audio");
}

export function toggleListening() {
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

  // Mid-track network error recovery while actively listening
  for (const deck of [deckA, deckB]) {
    deck.el.addEventListener("error", () => {
      if (deck !== activeDeck || !store.audio.listening || activeCleanup) return;
      scheduleStreamRetry(activeStreamKey);
    });
  }

  // If browser resumes from background tab & AudioContext paused, keep it alive
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && store.audio.listening && store.radio.current) {
      if (audioCtx && audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }
      if (activeDeck.el.paused && !store.audio.loading) {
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

  subscribe("radio", () => {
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
      if (standbyDeck.trackId === cur.id && (standbyDeck.crossfading || standbyDeck.ready)) {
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
    const cur = store.radio.current;
    store.audio.duration = Number(cur?.duration || 0);
    store.audio.elapsed = computeLiveElapsedSec();
    emit("progress");
    handleTransitionTick();
  }, TICK_INTERVAL_MS);
}
