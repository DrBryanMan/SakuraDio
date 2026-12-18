/** JoJo "menacing" (ゴゴゴ) hover/focus/tap effect for the "dio" part of sakuradio. */

import { store } from "../core/store.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const COOLDOWN_MS = 3000;

let audioCtx = null;
let lastPlayedAt = 0;

function isReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
}

function isHoverCapable() {
  return typeof window !== "undefined" && window.matchMedia?.("(hover: hover)")?.matches;
}

function playMenacingSound() {
  if (store.audio?.muted || isReducedMotion()) return;
  const nowMs = Date.now();
  if (nowMs - lastPlayedAt < COOLDOWN_MS) return;

  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;

  try {
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    if (audioCtx.state !== "running") return;

    lastPlayedAt = nowMs;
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
    linkEl.classList.add("is-menacing");
    playMenacingSound();
  };
  const settle = () => {
    linkEl.classList.remove("is-menacing");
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
