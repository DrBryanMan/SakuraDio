/** JoJo "menacing" (ゴゴゴ) hover/focus/tap effect for the "dio" part of sakuradio.
 *  Plays local Pillar Men ("Awaken" / AYAYAYA) clip from /assets/audio/awaken.mp3 when present,
 *  ducking live radio audio smoothly and falling back to a synthesized sting if the file is missing.
 */

import { setAudioDucking } from "../core/audio.js";
import { store } from "../core/store.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const DUCK_TOKEN = "dio-menacing";
const COOLDOWN_MS = 1200;
const FADE_OUT_MS = 280;

let audioCtx = null;
let lastPlayedAt = 0;
let clipAudio = null;
let clipStatus = "unknown"; // "unknown" | "ready" | "missing"
let fadeTimer = null;
let hoverActive = false;

function resolveClipUrl() {
  const appBase = typeof window !== "undefined" ? String(window.__SAKURADIO_BASE__ || "").replace(/\/+$/, "") : "";
  return `${appBase}/assets/audio/awaken.mp3`;
}

function isReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
}

function isHoverCapable() {
  return typeof window !== "undefined" && window.matchMedia?.("(hover: hover)")?.matches;
}

function clearFadeTimer() {
  if (fadeTimer !== null) {
    clearInterval(fadeTimer);
    fadeTimer = null;
  }
}

function stopClipImmediately() {
  clearFadeTimer();
  setAudioDucking(DUCK_TOKEN, false);
  if (!clipAudio) return;
  try {
    clipAudio.pause();
    clipAudio.currentTime = 0;
  } catch {}
}

function fadeOutMenacingSound() {
  if (!clipAudio || clipAudio.paused) {
    setAudioDucking(DUCK_TOKEN, false);
    return;
  }
  clearFadeTimer();
  const startVol = clipAudio.volume;
  const startedAt = Date.now();
  fadeTimer = window.setInterval(() => {
    const progress = Math.min(1, (Date.now() - startedAt) / FADE_OUT_MS);
    if (progress >= 1 || !clipAudio || clipAudio.paused) {
      stopClipImmediately();
      return;
    }
    clipAudio.volume = Math.max(0, startVol * (1 - progress));
  }, 24);
}

function playSynthMenacingSound() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;

  try {
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    if (audioCtx.state !== "running") return;

    const t0 = audioCtx.currentTime;

    const master = audioCtx.createGain();
    master.gain.setValueAtTime(0.0001, t0);
    master.gain.exponentialRampToValueAtTime(0.14, t0 + 0.035);
    master.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.62);
    master.connect(audioCtx.destination);

    // Low dramatic bass drop (sawtooth -> lowpass)
    const subOsc = audioCtx.createOscillator();
    const subFilter = audioCtx.createBiquadFilter();
    subOsc.type = "sawtooth";
    subOsc.frequency.setValueAtTime(98, t0);
    subOsc.frequency.exponentialRampToValueAtTime(41, t0 + 0.52);
    subFilter.type = "lowpass";
    subFilter.frequency.setValueAtTime(260, t0);
    subFilter.frequency.exponentialRampToValueAtTime(90, t0 + 0.55);
    subOsc.connect(subFilter);
    subFilter.connect(master);
    subOsc.start(t0);
    subOsc.stop(t0 + 0.65);

    // Subtle tense tritone/fifth shimmer
    const shimmer = audioCtx.createOscillator();
    const shimmerGain = audioCtx.createGain();
    shimmer.type = "triangle";
    shimmer.frequency.setValueAtTime(146.8, t0);
    shimmer.frequency.exponentialRampToValueAtTime(138.6, t0 + 0.45);
    shimmerGain.gain.setValueAtTime(0.28, t0);
    shimmer.connect(shimmerGain);
    shimmerGain.connect(master);
    shimmer.start(t0);
    shimmer.stop(t0 + 0.55);
  } catch {
    // Ignore autoplay or audio context errors
  }
}

function ensureClipAudio() {
  if (clipAudio) return clipAudio;
  const el = new Audio(resolveClipUrl());
  el.preload = "auto";
  el.addEventListener("canplay", () => {
    clipStatus = "ready";
  });
  el.addEventListener("ended", () => {
    clearFadeTimer();
    setAudioDucking(DUCK_TOKEN, false);
  });
  el.addEventListener("error", () => {
    const wasUnknown = clipStatus !== "missing";
    clipStatus = "missing";
    clearFadeTimer();
    setAudioDucking(DUCK_TOKEN, false);
    if (wasUnknown && hoverActive && !store.audio?.muted && !isReducedMotion()) {
      playSynthMenacingSound();
    }
  });
  clipAudio = el;
  return el;
}

function playMenacingSound() {
  if (store.audio?.muted || isReducedMotion()) return;
  const nowMs = Date.now();
  if (nowMs - lastPlayedAt < COOLDOWN_MS) return;
  lastPlayedAt = nowMs;

  if (clipStatus === "missing") {
    playSynthMenacingSound();
    return;
  }

  const el = ensureClipAudio();
  clearFadeTimer();
  const baseVol = Number(store.audio?.volume ?? 0.8);
  el.volume = Math.min(0.65, Math.max(0.08, (Number.isFinite(baseVol) ? baseVol : 0.8) * 0.72));
  try {
    el.currentTime = 0;
  } catch {}

  const p = el.play();
  if (p && typeof p.then === "function") {
    p.then(() => {
      if (!hoverActive) {
        stopClipImmediately();
        return;
      }
      setAudioDucking(DUCK_TOKEN, true, 0.2);
    }).catch((err) => {
      setAudioDucking(DUCK_TOKEN, false);
      // Do not fall back to synth on browser autoplay block; only on real load failure
      if (err?.name !== "NotAllowedError" && err?.name !== "AbortError") {
        const wasUnknown = clipStatus !== "missing";
        clipStatus = "missing";
        if (wasUnknown && hoverActive) playSynthMenacingSound();
      }
    });
  } else if (hoverActive) {
    setAudioDucking(DUCK_TOKEN, true, 0.2);
  }
}

function createGoSvg(fillColor, cls) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 36 36");
  svg.setAttribute("class", `menacing-go ${cls}`);
  svg.setAttribute("aria-hidden", "true");

  // Katakana ゴ (go) with crisp manga stroke
  const body = document.createElementNS(SVG_NS, "path");
  body.setAttribute(
    "d",
    "M6 8h18l-3 18H7v-4.5h10.2l1.6-9H6V8zm19.5-3.5 3.2-2 1.8 3.2-3.2 2-1.8-3.2zm4.2 3.2 3.2-2 1.8 3.2-3.2 2-1.8-3.2z",
  );
  body.setAttribute("fill", fillColor);
  body.setAttribute("stroke", "#1d0f2b");
  body.setAttribute("stroke-width", "2.4");
  body.setAttribute("stroke-linejoin", "round");
  svg.appendChild(body);
  return svg;
}

/**
 * Attach JoJo menacing glyphs and synthesized sound to the "dio" wordmark link.
 */
export function attachDioMenacing(linkEl) {
  if (!linkEl) return linkEl;

  const burst = document.createElement("span");
  burst.className = "menacing-burst";
  burst.setAttribute("aria-hidden", "true");
  burst.appendChild(createGoSvg("#b845c7", "go-1"));
  burst.appendChild(createGoSvg("#7c4dff", "go-2"));
  burst.appendChild(createGoSvg("#f06fae", "go-3"));
  linkEl.appendChild(burst);

  const trigger = () => {
    hoverActive = true;
    linkEl.classList.add("is-menacing");
    playMenacingSound();
  };
  const settle = () => {
    hoverActive = false;
    linkEl.classList.remove("is-menacing");
    fadeOutMenacingSound();
  };

  linkEl.addEventListener("pointerenter", (e) => {
    if (!isHoverCapable() || e.pointerType === "touch") return;
    trigger();
  });
  linkEl.addEventListener("pointerleave", settle);
  linkEl.addEventListener("focus", () => {
    if (linkEl.matches(":focus-visible")) trigger();
  });
  linkEl.addEventListener("blur", settle);
  linkEl.addEventListener("click", () => {
    if (!isHoverCapable()) {
      trigger();
      setTimeout(settle, 900);
    }
  });

  return linkEl;
}
