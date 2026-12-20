/** PWA install prompt, Service Worker registration, and full Media Session API sync. */

import { mediaUrl } from "./config.js";
import {
  getActivePlaybackTrack,
  isPersonalStreamActive,
  store,
  subscribe,
} from "./store.js";
import {
  personalNext,
  personalPrev,
  seekPersonal,
  startListening,
  stopListening,
  toggleListening,
} from "./audio.js";

let deferredInstallPrompt = null;
let pwaInitialized = false;
const pwaListeners = new Set();

function notifyPwaListeners() {
  for (const fn of pwaListeners) {
    try {
      fn();
    } catch {}
  }
}

export function onPwaStateChange(fn) {
  pwaListeners.add(fn);
  return () => pwaListeners.delete(fn);
}

export function isPwaInstalled() {
  if (typeof window === "undefined") return false;
  return Boolean(
    window.matchMedia?.("(display-mode: standalone)").matches ||
      window.navigator?.standalone === true,
  );
}

export function canInstallPwa() {
  return Boolean(deferredInstallPrompt) && !isPwaInstalled();
}

export async function promptPwaInstall() {
  if (!deferredInstallPrompt) return "unavailable";
  try {
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    notifyPwaListeners();
    return choice?.outcome || "dismissed";
  } catch {
    return "error";
  }
}

function registerServiceWorker() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const proto = window.location?.protocol || "";
  if (proto !== "https:" && window.location?.hostname !== "localhost" && window.location?.hostname !== "127.0.0.1") {
    return;
  }
  const appBase = typeof window !== "undefined" ? window.__SAKURADIO_BASE__ || "" : "";
  navigator.serviceWorker.register(`${appBase}/sw.js`).catch(() => {});
}

let lastMediaMetaSig = "";
let lastPosUpdateMs = 0;

function syncMediaSessionMetadata() {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
  const ms = navigator.mediaSession;
  const isPersonal = isPersonalStreamActive();
  const cur = getActivePlaybackTrack();
  const listening = isPersonal ? Boolean(store.personal.playing) : Boolean(store.audio.listening);

  try {
    ms.playbackState = cur ? (listening ? "playing" : "paused") : "none";
  } catch {}

  const appBase = typeof window !== "undefined" ? window.__SAKURADIO_BASE__ || "" : "";
  const rawPosterUrl = cur?.animePoster ? mediaUrl(cur.animePoster) : `${appBase}/assets/logo.png`;
  let posterUrl = rawPosterUrl;
  try {
    posterUrl = new URL(rawPosterUrl, window.location.href).href;
  } catch {}
  const title = cur?.title || "sakuradio.";
  const artist = cur?.artistDisplay || (isPersonal ? "Особистий потік" : "Аніме онлайн-радіо");
  const album = cur?.animeTitle
    ? `${cur.animeTitle} · sakuradio.`
    : isPersonal
    ? "sakuradio. · Особистий потік"
    : "sakuradio. · Прямий етер";

  const sig = `${title}|${artist}|${album}|${posterUrl}`;
  if (sig !== lastMediaMetaSig && typeof MediaMetadata !== "undefined") {
    lastMediaMetaSig = sig;
    try {
      ms.metadata = new MediaMetadata({
        title,
        artist,
        album,
        artwork: [
          { src: posterUrl, sizes: "192x192", type: "image/png" },
          { src: posterUrl, sizes: "512x512", type: "image/png" },
        ],
      });
    } catch {}
  }

  try {
    ms.setActionHandler("play", () => {
      if (isPersonalStreamActive()) {
        if (!store.personal.playing) toggleListening();
      } else {
        startListening();
      }
    });
    ms.setActionHandler("pause", () => {
      if (isPersonalStreamActive()) {
        if (store.personal.playing) toggleListening();
      } else {
        stopListening();
      }
    });
    ms.setActionHandler("stop", () => {
      stopListening();
    });
    ms.setActionHandler("previoustrack", isPersonal ? () => personalPrev() : null);
    ms.setActionHandler("nexttrack", isPersonal ? () => personalNext({ manual: true }) : null);
    ms.setActionHandler(
      "seekto",
      isPersonal
        ? (details) => {
            if (typeof details?.seekTime === "number" && Number.isFinite(details.seekTime)) {
              seekPersonal(details.seekTime);
            }
          }
        : null,
    );
  } catch {}
}

function syncMediaSessionPosition() {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
  const ms = navigator.mediaSession;
  if (typeof ms.setPositionState !== "function") return;
  const now = Date.now();
  if (now - lastPosUpdateMs < 1000) return;
  lastPosUpdateMs = now;

  const cur = getActivePlaybackTrack();
  const dur = Number(store.audio.duration || 0);
  const el = Number(store.audio.elapsed || 0);
  if (!cur || !Number.isFinite(dur) || dur <= 0) return;
  try {
    ms.setPositionState({
      duration: dur,
      playbackRate: 1,
      position: Math.max(0, Math.min(dur, el)),
    });
  } catch {}
}

export function initPwaAndMediaSession() {
  if (pwaInitialized || typeof window === "undefined") return;
  pwaInitialized = true;

  registerServiceWorker();

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    notifyPwaListeners();
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    notifyPwaListeners();
  });

  subscribe("radio", syncMediaSessionMetadata);
  subscribe("personal", syncMediaSessionMetadata);
  subscribe("stream", syncMediaSessionMetadata);
  subscribe("audio", syncMediaSessionMetadata);
  subscribe("progress", syncMediaSessionPosition);
  syncMediaSessionMetadata();
}
