/** Client-side Sleep Timer controller with smooth fade-out and end-of-track stop. */

import { emit, isPersonalStreamActive, store, subscribe } from "./store.js";
import { setAudioDucking, setBeforePersonalAutoAdvance, stopListening } from "./audio.js";
import {
  clampSleepMinutes,
  computeSleepFadeMultiplier,
  getSleepTimerRemainingMs,
  isSleepTimerActive,
  SLEEP_TIMER_FADE_MS,
} from "./sleep-timer-logic.js";
import { showToast } from "../components/toast.js";

const DUCK_TOKEN = "sleep-timer";

let tickIntervalId = null;
let initialized = false;
let lastLiveTrackId = null;
let lastFadingFlag = false;
let lastRemainingSec = -1;

function stopTicker() {
  if (tickIntervalId !== null) {
    clearInterval(tickIntervalId);
    tickIntervalId = null;
  }
}

function resetState({ emitEvent = true } = {}) {
  stopTicker();
  setAudioDucking(DUCK_TOKEN, false);
  lastLiveTrackId = null;
  lastFadingFlag = false;
  lastRemainingSec = -1;
  store.sleepTimer = {
    mode: "off",
    endsAt: null,
    startedAt: null,
    durationMin: 0,
    fading: false,
  };
  if (emitEvent) emit("sleepTimer");
}

function triggerSleepStop() {
  const wasPlaying = isPersonalStreamActive()
    ? Boolean(store.personal.playing || store.audio.listening)
    : Boolean(store.audio.listening);
  resetState({ emitEvent: true });
  if (wasPlaying) {
    stopListening();
  }
  showToast("Таймер сну спрацював — відтворення зупинено. Добраніч!", "info", 4500);
}

function evaluateDurationTick() {
  if (store.sleepTimer.mode !== "duration") {
    stopTicker();
    return;
  }
  const remMs = getSleepTimerRemainingMs(store.sleepTimer, Date.now());
  if (remMs <= 0) {
    triggerSleepStop();
    return;
  }

  const fading = remMs <= SLEEP_TIMER_FADE_MS;
  if (fading) {
    const mult = computeSleepFadeMultiplier(remMs, SLEEP_TIMER_FADE_MS);
    setAudioDucking(DUCK_TOKEN, true, mult);
  } else if (lastFadingFlag) {
    setAudioDucking(DUCK_TOKEN, false);
  }

  const remSec = Math.ceil(remMs / 1000);
  if (fading !== lastFadingFlag || remSec !== lastRemainingSec) {
    lastFadingFlag = fading;
    lastRemainingSec = remSec;
    store.sleepTimer.fading = fading;
    emit("sleepTimer");
  }
}

function ensureTicker() {
  if (tickIntervalId !== null) return;
  tickIntervalId = window.setInterval(evaluateDurationTick, 250);
}

export function startSleepTimerMinutes(minutes) {
  const clamped = clampSleepMinutes(minutes);
  if (clamped === null) return false;
  stopTicker();
  setAudioDucking(DUCK_TOKEN, false);
  const now = Date.now();
  lastLiveTrackId = null;
  lastFadingFlag = false;
  lastRemainingSec = clamped * 60;
  store.sleepTimer = {
    mode: "duration",
    endsAt: now + clamped * 60_000,
    startedAt: now,
    durationMin: clamped,
    fading: false,
  };
  emit("sleepTimer");
  ensureTicker();
  showToast(`Таймер сну увімкнено на ${clamped} хв`, "ok", 2800);
  return true;
}

export function startSleepTimerEndOfTrack() {
  stopTicker();
  setAudioDucking(DUCK_TOKEN, false);
  lastFadingFlag = false;
  lastRemainingSec = -1;
  lastLiveTrackId = store.radio.current?.id || null;
  store.sleepTimer = {
    mode: "end_of_track",
    endsAt: null,
    startedAt: Date.now(),
    durationMin: 0,
    fading: false,
  };
  emit("sleepTimer");
  showToast("Таймер сну: зупинка наприкінці поточного треку", "ok", 3000);
  return true;
}

export function cancelSleepTimer({ silent = false } = {}) {
  if (!isSleepTimerActive(store.sleepTimer)) {
    setAudioDucking(DUCK_TOKEN, false);
    return;
  }
  resetState({ emitEvent: true });
  if (!silent) {
    showToast("Таймер сну вимкнено", "info", 2200);
  }
}

export function getSleepTimerRemainingNowMs() {
  return getSleepTimerRemainingMs(store.sleepTimer, Date.now());
}

export function initSleepTimer() {
  if (initialized) return;
  initialized = true;

  // Hook personal stream track end BEFORE personalNext() starts the next song
  setBeforePersonalAutoAdvance(() => {
    if (store.sleepTimer.mode !== "end_of_track" || !isPersonalStreamActive()) {
      return false;
    }
    triggerSleepStop();
    return true;
  });

  // Live radio: stop as soon as the current track changes
  subscribe("radio", () => {
    if (store.sleepTimer.mode !== "end_of_track" || isPersonalStreamActive()) return;
    const curId = store.radio.current?.id || null;
    if (lastLiveTrackId && curId && curId !== lastLiveTrackId) {
      triggerSleepStop();
      return;
    }
    if (!lastLiveTrackId && curId) {
      lastLiveTrackId = curId;
    }
  });

  // Ensure fade-out ducking never lingers if playback stops during fade window
  subscribe("audio", () => {
    if (!store.audio.listening && store.sleepTimer.mode === "duration" && store.sleepTimer.fading) {
      setAudioDucking(DUCK_TOKEN, false);
    }
  });

  // Immediately resync after tab wake or computer sleep
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && store.sleepTimer.mode === "duration") {
      evaluateDurationTick();
    }
  });
}
