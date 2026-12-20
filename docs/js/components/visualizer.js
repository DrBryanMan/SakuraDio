/**
 * Real Web Audio FFT & Time-Domain Visualizer mounted in sakuradio.'s persistent player bar.
 * Supports all 6 placements (center, backdrop, bottom-edge, progress-edge, cover-halo, crown)
 * and 8 styles via the shared Canvas 2D engine, gated to Premium & Admin users (default center+bars for others).
 */

import { getAudioGraph } from "../core/audio.js";
import { sampleDraw } from "../core/diagnostics.js";
import { getAccentHue, getEffectiveScheme, onThemeChange } from "../core/theme.js";
import { getPremiumTierRank, store, subscribe } from "../core/store.js";
import {
  buildVisualizerPalette,
  createAudioFrameState,
  drawVisualizerFrame,
  getEffectiveVisualizerConfig,
  onVisualizerChange,
  updateFrameFromAnalyser,
} from "../core/visualizer-engine.js";

let sharedAnalyser = null;
let sharedFreqBuf = null;
let sharedTimeBuf = null;
const liveFrame = createAudioFrameState();
let liveFrameUpdatedAt = 0;

function ensureAnalyser(graph) {
  if (!graph?.audioCtx || !graph?.sourceNode) return null;
  if (sharedAnalyser && sharedAnalyser.context === graph.audioCtx) {
    return sharedAnalyser;
  }
  try {
    const analyser = graph.audioCtx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;
    analyser.minDecibels = -88;
    analyser.maxDecibels = -18;
    // Tap sourceNode without re-connecting to destination (audio.js already connects speakers once)
    graph.sourceNode.connect(analyser);
    sharedAnalyser = analyser;
    sharedFreqBuf = new Uint8Array(analyser.frequencyBinCount);
    sharedTimeBuf = new Uint8Array(analyser.fftSize);
    return sharedAnalyser;
  } catch (err) {
    console.warn("Web Audio AnalyserNode init failed:", err);
    return null;
  }
}

/**
 * Sample (or reuse within the same animation frame) the live radio FFT frame.
 * Used by both the persistent player bar and the Visualizer Studio "Live" preview mode.
 */
export function sampleSharedLiveFrame(dt) {
  const now = performance.now();
  if (now - liveFrameUpdatedAt < 8) return liveFrame;
  liveFrameUpdatedAt = now;

  const existing = getAudioGraph();
  if (existing && !sharedAnalyser) {
    ensureAnalyser(existing);
  }
  const playing = Boolean(store.audio.listening && store.radio.current && sharedAnalyser);
  updateFrameFromAnalyser(liveFrame, sharedAnalyser, sharedFreqBuf, sharedTimeBuf, dt, playing);
  return liveFrame;
}

export function isLiveAudioPlaying() {
  return Boolean(store.audio.listening && store.radio.current);
}

function createManagedCanvas(slotEl) {
  const canvas = document.createElement("canvas");
  canvas.className = "fp-viz-canvas";
  canvas.setAttribute("aria-hidden", "true");
  slotEl.appendChild(canvas);
  return {
    slot: slotEl,
    canvas,
    ctx: canvas.getContext("2d"),
    w: 0,
    h: 0,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
  };
}

export function mountPlayerVisualizer({ barEl, surfaceEl, centerSlot, bgSlot, crownSlot }) {
  const slots = {
    center: createManagedCanvas(centerSlot),
    bg: createManagedCanvas(bgSlot),
    crown: createManagedCanvas(crownSlot),
  };
  const slotByCanvas = new Map([
    [slots.center.canvas, slots.center],
    [slots.bg.canvas, slots.bg],
    [slots.crown.canvas, slots.crown],
  ]);

  let config = getEffectiveVisualizerConfig(getPremiumTierRank());
  let palette = buildVisualizerPalette(getAccentHue(), getEffectiveScheme() === "light");
  let rafId = null;
  let lastTs = performance.now();
  let coverCenterX = 36;
  let coverRadius = 23;
  let cachedThumb = null;
  let lastDrawTs = 0;

  const isLitePerf = () => document.documentElement.dataset.perf === "lite";
  const getTargetDpr = () => (isLitePerf() ? 1 : Math.min(window.devicePixelRatio || 1, 2));

  const getThumbEl = () => {
    if (!cachedThumb || !cachedThumb.isConnected) {
      cachedThumb = surfaceEl?.querySelector?.(".fp-thumb") || null;
    }
    return cachedThumb;
  };

  const measureCoverAnchor = () => {
    const thumb = getThumbEl();
    if (!thumb || !surfaceEl) return;
    const sRect = surfaceEl.getBoundingClientRect();
    const tRect = thumb.getBoundingClientRect();
    if (tRect.width > 0 && sRect.width > 0) {
      coverCenterX = tRect.left - sRect.left + tRect.width / 2;
      coverRadius = tRect.width / 2 + 1;
    }
  };

  const syncCanvasBufferSize = (target) => {
    const dpr = getTargetDpr();
    target.dpr = dpr;
    const bw = Math.max(1, Math.round(target.w * dpr));
    const bh = Math.max(1, Math.round(target.h * dpr));
    if (target.canvas.width !== bw || target.canvas.height !== bh) {
      target.canvas.width = bw;
      target.canvas.height = bh;
    }
  };

  const resizeObserver = new ResizeObserver((entries) => {
    const active = getActiveTarget();
    for (const entry of entries) {
      const target = slotByCanvas.get(entry.target);
      if (!target) continue;
      target.w = entry.contentRect.width;
      target.h = entry.contentRect.height;
      if (target === active) {
        syncCanvasBufferSize(target);
      }
      if (target === slots.bg && config.placement === "cover-halo") {
        measureCoverAnchor();
      }
    }
    drawIdleOrCurrentOnce();
  });

  Object.values(slots).forEach((s) => resizeObserver.observe(s.canvas));

  const getActiveTarget = () => {
    if (config.placement === "center") return slots.center;
    if (config.placement === "crown") return slots.crown;
    return slots.bg;
  };

  const getProgress01 = () => {
    const cur = store.radio.current;
    if (!cur || !store.audio.duration) return 0;
    return Math.max(0, Math.min(1, store.audio.elapsed / store.audio.duration));
  };

  const clearInactiveCanvases = () => {
    const active = getActiveTarget();
    for (const s of Object.values(slots)) {
      if (s !== active) {
        if (s.canvas.width !== 0 || s.canvas.height !== 0) {
          s.canvas.width = 0;
          s.canvas.height = 0;
        }
      } else if (s.w > 0 && s.h > 0) {
        syncCanvasBufferSize(s);
      }
    }
  };

  const syncCoverPulse = (active) => {
    const thumb = getThumbEl();
    if (!thumb) return;
    if (active && config.placement === "cover-halo" && liveFrame.bass > 0.015) {
      thumb.style.transform = `scale(${(1 + liveFrame.bass * 0.055).toFixed(3)})`;
    } else if (thumb.style.transform) {
      thumb.style.transform = "";
    }
  };

  const drawIdleOrCurrentOnce = (dt = 0.016) => {
    const target = getActiveTarget();
    if (!target.ctx || target.w <= 0 || target.h <= 0) return;
    const playing = isLiveAudioPlaying();
    const start = performance.now();
    drawVisualizerFrame(target.ctx, target.w, target.h, target.dpr, {
      placement: config.placement,
      style: config.style,
      intensity: config.intensity,
      progress: getProgress01(),
      isIdle: !playing,
      isCompact: target.h < 38,
      coverCenterX,
      coverRadius,
      palette,
      frame: liveFrame,
      dt,
      canvas: target.canvas,
    });
    syncCoverPulse(playing);
    sampleDraw("Візуалізатор", start);
  };

  const stopLoop = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const tick = (ts) => {
    if (document.hidden) {
      rafId = null;
      return;
    }
    // Cap to ~30fps in Lite performance mode to reduce CPU/GPU usage
    if (isLitePerf() && ts - lastDrawTs < 32) {
      rafId = requestAnimationFrame(tick);
      return;
    }
    lastDrawTs = ts;
    const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;

    sampleSharedLiveFrame(dt);
    drawIdleOrCurrentOnce(dt);

    const playing = isLiveAudioPlaying();
    const stillSettling = liveFrame.bass > 0.006 || liveFrame.mid > 0.006 || liveFrame.high > 0.006;
    if (playing || stillSettling) {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = null;
      syncCoverPulse(false);
    }
  };

  const onVisibilityChange = () => {
    if (document.hidden) {
      stopLoop();
    } else if (isLiveAudioPlaying()) {
      ensureLoop();
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange);

  const ensureLoop = () => {
    if (rafId === null) {
      lastTs = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  };

  const syncDomAndState = () => {
    config = getEffectiveVisualizerConfig(getPremiumTierRank());
    const playing = isLiveAudioPlaying();
    if (barEl) {
      barEl.dataset.vizPlacement = config.placement;
      barEl.dataset.vizStyle = config.style;
    }
    centerSlot.classList.toggle("is-active", playing);
    clearInactiveCanvases();
    if (config.placement === "cover-halo") {
      requestAnimationFrame(measureCoverAnchor);
    }
    if (playing) {
      ensureLoop();
    } else {
      drawIdleOrCurrentOnce();
    }
  };

  const refreshPalette = () => {
    palette = buildVisualizerPalette(getAccentHue(), getEffectiveScheme() === "light");
    drawIdleOrCurrentOnce();
  };

  const existing = getAudioGraph();
  if (existing) ensureAnalyser(existing);

  const unsubs = [
    subscribe("audioGraphReady", (graph) => {
      ensureAnalyser(graph);
      syncDomAndState();
    }),
    subscribe("audio", syncDomAndState),
    subscribe("radio", syncDomAndState),
    subscribe("session", syncDomAndState),
    subscribe("progress", () => {
      if (config.placement === "progress-edge" && !isLiveAudioPlaying()) {
        drawIdleOrCurrentOnce();
      }
    }),
    onVisualizerChange(syncDomAndState),
    onThemeChange((info) => {
      if (info?.changed === "playerLayout") {
        if (config.placement === "cover-halo") requestAnimationFrame(measureCoverAnchor);
        return;
      }
      if (info?.changed === "perfMode") {
        clearInactiveCanvases();
        drawIdleOrCurrentOnce();
        return;
      }
      requestAnimationFrame(refreshPalette);
    }),
  ];

  const systemSchemeQuery = window.matchMedia?.("(prefers-color-scheme: dark)");
  const onSystemScheme = () => refreshPalette();
  systemSchemeQuery?.addEventListener?.("change", onSystemScheme);

  syncDomAndState();

  return () => {
    stopLoop();
    document.removeEventListener("visibilitychange", onVisibilityChange);
    resizeObserver.disconnect();
    systemSchemeQuery?.removeEventListener?.("change", onSystemScheme);
    unsubs.forEach((fn) => fn());
    Object.values(slots).forEach((s) => s.canvas.remove());
  };
}

// Backwards-compatible alias
export const mountAudioMotionVisualizer = mountPlayerVisualizer;
