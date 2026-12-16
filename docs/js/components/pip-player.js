/** Floating Mini-Player (Document Picture-in-Picture) with Blurred Art & Compact Mini Bar modes + Fluent SVG icons. */

import { fmtDuration } from "../core/dom.js";
import { mediaUrl } from "../core/config.js";
import { toggleFavoriteTrackApi } from "../core/api.js";
import {
  getActivePlaybackTrack,
  isPersonalStreamActive,
  store,
  subscribe,
} from "../core/store.js";
import {
  personalNext,
  personalPrev,
  setVolume,
  toggleListening,
  toggleMute,
} from "../core/audio.js";
import { getAccentHue, getEffectiveScheme, onThemeChange } from "../core/theme.js";
import { showToast } from "./toast.js";

const LS_PIP_COMPACT = "sakuradio:pip-compact";
const SIZE_EXPANDED = { width: 378, height: 152 };
const SIZE_COMPACT = { width: 362, height: 86 };

// Crisp Fluent UI SVG icon paths (viewBox 0 0 20 20)
const SVG_ICONS = Object.freeze({
  play: '<path d="M17.22 8.68a1.5 1.5 0 0 1 0 2.63l-10 5.5A1.5 1.5 0 0 1 5 15.5v-11A1.5 1.5 0 0 1 7.22 3.2z"/>',
  pause: '<path d="M5.5 3A1.5 1.5 0 0 0 4 4.5v11A1.5 1.5 0 0 0 5.5 17h2A1.5 1.5 0 0 0 9 15.5v-11A1.5 1.5 0 0 0 7.5 3zm7 0A1.5 1.5 0 0 0 11 4.5v11a1.5 1.5 0 0 0 1.5 1.5h2a1.5 1.5 0 0 0 1.5-1.5v-11A1.5 1.5 0 0 0 14.5 3z"/>',
  stop: '<rect x="4" y="4" width="12" height="12" rx="2.4"/>',
  heart: '<path d="m10.5 16.8 6.24-6.3a4.4 4.4 0 0 0-.02-6.19 4.3 4.3 0 0 0-6.13-.01l-.6.6-.6-.61-.1-.1a4.3 4.3 0 0 0-6.03.08 4.4 4.4 0 0 0 .02 6.2l6.27 6.33c.26.27.69.27.95 0M11.3 5a3.3 3.3 0 0 1 4.71.02 3.4 3.4 0 0 1 .02 4.78l-6 6.06-6.04-6.1a3.4 3.4 0 0 1-.02-4.78 3.3 3.3 0 0 1 4.7.01l.97.97c.2.2.51.2.7 0z"/>',
  heartFilled: '<path d="M10.5 16.8 16.74 10.5a4.4 4.4 0 0 0-.02-6.19 4.3 4.3 0 0 0-6.13-.01l-.6.6-.6-.61-.1-.1a4.3 4.3 0 0 0-6.03.08 4.4 4.4 0 0 0 .02 6.2l6.27 6.33c.26.27.69.27.95 0Z"/>',
  vol2: '<path d="M12 3a1 1 0 0 0-1.68-.73l-3.88 3.6A.5.5 0 0 1 6.1 6H3.5C2.67 6 2 6.67 2 7.5v5c0 .83.67 1.5 1.5 1.5h2.6a.5.5 0 0 1 .34.13l3.88 3.6a1 1 0 0 0 1.68-.74zM7.12 6.6 11 3v14l-3.88-3.6A1.5 1.5 0 0 0 6.1 13H3.5a.5.5 0 0 1-.5-.5v-5c0-.28.22-.5.5-.5h2.6c.38 0 .75-.14 1.02-.4m8.14-1.97a.5.5 0 0 1 .7.04 8 8 0 0 1 0 10.66.5.5 0 0 1-.74-.66 7 7 0 0 0 0-9.34.5.5 0 0 1 .04-.7m-1.18 8.3a.5.5 0 0 1-.18-.68 4.5 4.5 0 0 0 0-4.5.5.5 0 1 1 .86-.5 5.5 5.5 0 0 1 0 5.5.5.5 0 0 1-.68.18"/>',
  vol1: '<path d="M12 3a1 1 0 0 0-1.68-.73l-3.88 3.6A.5.5 0 0 1 6.1 6H3.5C2.67 6 2 6.67 2 7.5v5c0 .83.67 1.5 1.5 1.5h2.6a.5.5 0 0 1 .34.13l3.88 3.6a1 1 0 0 0 1.68-.74zM7.12 6.6 11 3v14l-3.88-3.6A1.5 1.5 0 0 0 6.1 13H3.5a.5.5 0 0 1-.5-.5v-5c0-.28.22-.5.5-.5h2.6c.38 0 .75-.14 1.02-.4m6.96 6.33a.5.5 0 0 1-.18-.68 4.5 4.5 0 0 0 0-4.5.5.5 0 1 1 .86-.5 5.5 5.5 0 0 1 0 5.5.5.5 0 0 1-.68.18"/>',
  vol0: '<path d="M12 3a1 1 0 0 0-1.68-.73l-3.88 3.6A.5.5 0 0 1 6.1 6H3.5C2.67 6 2 6.67 2 7.5v5c0 .83.67 1.5 1.5 1.5h2.6a.5.5 0 0 1 .34.13l3.88 3.6a1 1 0 0 0 1.68-.74zM7.12 6.6 11 3v14l-3.88-3.6A1.5 1.5 0 0 0 6.1 13H3.5a.5.5 0 0 1-.5-.5v-5c0-.28.22-.5.5-.5h2.6c.38 0 .75-.14 1.02-.4m6.02 1.05c.2-.2.51-.2.71 0l1.65 1.64 1.64-1.64a.5.5 0 1 1 .71.7L16.2 10l1.65 1.65a.5.5 0 1 1-.7.7l-1.65-1.64-1.65 1.64a.5.5 0 1 1-.7-.7L14.78 10l-1.65-1.65a.5.5 0 0 1 0-.7"/>',
  prev: '<path d="M15.78 3.3a1.25 1.25 0 0 0-1.88.14L7.5 8.71V4a.75.75 0 0 0-1.5 0v12a.75.75 0 0 0 1.5 0v-4.71l6.4 5.27A1.25 1.25 0 0 0 16 15.6V4.4c0-.46-.2-.88-.22-1.1Z"/>',
  next: '<path d="M4.22 3.3a1.25 1.25 0 0 1 1.88.14l6.4 5.27V4a.75.75 0 0 1 1.5 0v12a.75.75 0 0 1-1.5 0v-4.71l-6.4 5.27A1.25 1.25 0 0 1 4 15.6V4.4c0-.46.2-.88.22-1.1Z"/>',
  expand: '<path fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" d="M12.25 3.75h4v4M16.25 3.75l-4.75 4.75M7.75 16.25h-4v-4M3.75 16.25l4.75-4.75"/>',
  collapse: '<path fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" d="M15.75 8.25h-4v-4M11.75 8.25l4.5-4.5M4.25 11.75h4v4M8.25 11.75l-4.5 4.5"/>',
  open: '<path d="M6 4a2 2 0 0 0-2 2v8c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2v-2.5a.5.5 0 0 1 1 0V14a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h2.5a.5.5 0 0 1 0 1zm5-.5c0-.28.22-.5.5-.5h5c.28 0 .5.22.5.5v5a.5.5 0 0 1-1 0V4.7l-4.15 4.15a.5.5 0 0 1-.7-.7L15.29 4H11.5a.5.5 0 0 1-.5-.5"/>',
  note: '<path d="M14.7 2.23a1 1 0 0 1 1.3.95V13.5a2.5 2.5 0 1 1-1-2V6.18L8 8.37v7.13a2.5 2.5 0 1 1-1-2V5.37a1 1 0 0 1 .7-.96zM8 7.32l7-2.19V3.18L8 5.37zM5.5 14a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3m6.5-.5a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0"/>',
});

function setSvgIcon(el, name, size = 16) {
  const path = SVG_ICONS[name] || SVG_ICONS.note;
  el.innerHTML = `<svg viewBox="0 0 20 20" width="${size}" height="${size}" fill="currentColor" aria-hidden="true">${path}</svg>`;
}

function loadCompactPref() {
  try {
    return localStorage.getItem(LS_PIP_COMPACT) === "1";
  } catch {
    return false;
  }
}

function saveCompactPref(compact) {
  try {
    localStorage.setItem(LS_PIP_COMPACT, compact ? "1" : "0");
  } catch {}
}

let pipWin = null;
let pipCleanups = [];
const stateListeners = new Set();

export function isDocumentPiPSupported() {
  return (
    typeof window !== "undefined" &&
    "documentPictureInPicture" in window &&
    typeof window.documentPictureInPicture?.requestWindow === "function"
  );
}

export function isPiPOpen() {
  return Boolean(pipWin && !pipWin.closed);
}

export function onPiPStateChange(fn) {
  stateListeners.add(fn);
  return () => stateListeners.delete(fn);
}

function notifyPiPState() {
  const open = isPiPOpen();
  for (const fn of stateListeners) {
    try {
      fn(open);
    } catch {}
  }
}

function cleanupPiP() {
  for (const fn of pipCleanups) {
    try {
      fn();
    } catch {}
  }
  pipCleanups = [];
  pipWin = null;
  notifyPiPState();
}

export function closePiPPlayer() {
  if (pipWin && !pipWin.closed) {
    try {
      pipWin.close();
    } catch {}
  }
  cleanupPiP();
}

function buildPiPStyles(scheme, hue) {
  const isDark = scheme === "dark";
  const bg = isDark ? "#151620" : "#f7f8fc";
  const card = isDark ? "#1f2230" : "#ffffff";
  const border = isDark ? "rgba(255,255,255,0.11)" : "rgba(15,23,42,0.11)";
  const text1 = isDark ? "#f5f6fa" : "#151722";
  const text2 = isDark ? "#9fa6bc" : "#5c6278";
  const accent = isDark ? `oklch(0.78 0.14 ${hue})` : `oklch(0.54 0.19 ${hue})`;
  const accentSoft = isDark ? `oklch(0.78 0.14 ${hue} / 0.18)` : `oklch(0.54 0.19 ${hue} / 0.13)`;
  const onAccent = isDark ? "#14151e" : "#ffffff";

  return `
    :root { color-scheme: ${scheme}; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    [hidden] { display: none !important; }
    html, body {
      width: 100%; height: 100%; overflow: hidden;
      background: ${bg}; color: ${text1};
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      user-select: none;
    }
    svg { display: block; flex: none; }

    .pip-root {
      position: relative;
      width: 100%; height: 100%;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      padding: 11px 14px 11px;
      gap: 8px;
      background: #14151e;
      color: #ffffff;
    }

    /* Blurred Art Background (Expanded Variant 1) */
    .pip-bg-wrap {
      position: absolute;
      inset: -18px;
      z-index: 0;
      pointer-events: none;
      background:
        radial-gradient(circle at 22% 30%, ${accent}, transparent 58%),
        linear-gradient(135deg, #1b1d30, #231426 60%, #10131e);
    }
    .pip-bg-img {
      width: 100%; height: 100%;
      object-fit: cover;
      filter: blur(22px) saturate(1.45) brightness(0.78);
      transform: scale(1.12);
      opacity: 0.92;
    }
    .pip-scrim {
      position: absolute;
      inset: 0;
      z-index: 1;
      pointer-events: none;
      background: linear-gradient(180deg, rgba(10, 12, 20, 0.42) 0%, rgba(10, 12, 20, 0.80) 100%);
    }
    .pip-root > *:not(.pip-bg-wrap):not(.pip-scrim):not(.pip-edge-bar) {
      position: relative;
      z-index: 2;
    }

    /* Top bar (Expanded only) */
    .pip-top {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
    }
    .pip-pill {
      display: inline-flex; align-items: center; gap: 5px;
      padding: 2px 8px; border-radius: 999px;
      background: rgba(255, 255, 255, 0.14);
      backdrop-filter: blur(8px);
      font-size: 10px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase;
      color: #ffffff;
    }
    .pip-pill-dot {
      width: 6px; height: 6px; border-radius: 50%;
      background: #4ade80; box-shadow: 0 0 8px #4ade80;
    }
    .pip-pill.is-personal .pip-pill-dot {
      background: ${accent}; box-shadow: 0 0 8px ${accent};
    }
    .pip-top-actions {
      display: inline-flex; align-items: center; gap: 5px;
    }
    .pip-top-btn {
      height: 24px; padding: 0 7px; border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.2);
      background: rgba(0, 0, 0, 0.32);
      color: rgba(255, 255, 255, 0.9);
      display: inline-flex; align-items: center; gap: 4px;
      font-size: 11px; font-weight: 500; cursor: pointer;
      transition: background 120ms ease, border-color 120ms ease;
    }
    .pip-top-btn.is-icon { width: 24px; padding: 0; justify-content: center; }
    .pip-top-btn:hover { background: rgba(255, 255, 255, 0.18); border-color: rgba(255, 255, 255, 0.38); }

    /* Middle row */
    .pip-main {
      display: flex; align-items: center; gap: 11px; min-width: 0;
    }
    .pip-poster {
      position: relative;
      width: 54px; height: 54px; border-radius: 9px; overflow: hidden; flex: none;
      background: rgba(255, 255, 255, 0.08);
      border: 1px solid rgba(255, 255, 255, 0.16);
      box-shadow: 0 6px 16px rgba(0, 0, 0, 0.42);
      display: grid; place-items: center; color: rgba(255, 255, 255, 0.72);
    }
    .pip-poster img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .pip-poster-dot {
      display: none;
      position: absolute; bottom: 3px; right: 3px;
      width: 9px; height: 9px; border-radius: 50%;
      background: #22c55e; border: 2px solid ${card};
    }
    .pip-poster-dot.is-personal { background: ${accent}; }

    .pip-meta { flex: 1; min-width: 0; display: grid; gap: 2px; }
    .pip-title {
      font-size: 14px; font-weight: 700; line-height: 1.25;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .pip-sub {
      font-size: 11.5px; color: rgba(255, 255, 255, 0.76); line-height: 1.25;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }

    .pip-actions {
      display: inline-flex; align-items: center; gap: 6px; flex: none;
    }
    .pip-ctl {
      width: 32px; height: 32px; border-radius: 9px;
      border: 1px solid rgba(255, 255, 255, 0.18);
      background: rgba(255, 255, 255, 0.12);
      color: #ffffff;
      display: inline-grid; place-items: center;
      cursor: pointer;
      transition: transform 110ms ease, background 120ms ease, border-color 120ms ease;
    }
    .pip-ctl:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.22);
      border-color: rgba(255, 255, 255, 0.36);
    }
    .pip-ctl:active:not(:disabled) { transform: scale(0.94); }
    .pip-ctl:disabled { opacity: 0.38; cursor: default; }
    .pip-ctl.is-play {
      width: 36px; height: 36px; border-radius: 50%;
      background: #ffffff; color: #14151e; border: 0;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.32);
    }
    .pip-ctl.is-play:hover:not(:disabled) { background: #f0f2f8; }
    .pip-ctl.is-fav {
      color: #f472b6;
      border-color: rgba(244, 114, 182, 0.52);
      background: rgba(244, 114, 182, 0.22);
    }

    /* Footer row (Expanded only) */
    .pip-foot {
      display: flex; align-items: center; gap: 8px;
    }
    .pip-time {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 10.5px; color: rgba(255, 255, 255, 0.8);
      flex: none;
    }
    .pip-bar {
      flex: 1; height: 4px; border-radius: 999px;
      background: rgba(255, 255, 255, 0.22); overflow: hidden;
    }
    .pip-bar-fill {
      height: 100%; width: 0%;
      background: ${accent}; border-radius: 999px;
      transition: width 180ms linear;
    }
    .pip-vol-wrap {
      display: inline-flex; align-items: center; gap: 5px; flex: none;
    }
    .pip-vol-btn {
      width: 24px; height: 24px; border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: rgba(255, 255, 255, 0.1);
      color: rgba(255, 255, 255, 0.92);
      display: inline-grid; place-items: center; cursor: pointer;
    }
    .pip-vol-btn:hover { background: rgba(255, 255, 255, 0.2); }
    .pip-vol-slider {
      width: 58px; accent-color: ${accent}; cursor: pointer;
    }

    /* Edge Progress Bar (Compact Variant 2 only) */
    .pip-edge-bar {
      display: none;
      position: absolute; left: 0; right: 0; bottom: 0; z-index: 3;
      height: 3px; background: ${border};
    }
    .pip-edge-fill {
      height: 100%; width: 0%; background: ${accent};
      transition: width 180ms linear;
    }

    /* Compact-only controls (hidden in Expanded) */
    .pip-compact-only { display: none !important; }

    /* ── Compact Mode Overrides (Variant 2: Ultra-Compact Mini Bar) ── */
    .pip-root.is-compact {
      background: ${card};
      color: ${text1};
      justify-content: center;
      padding: 10px 12px 13px;
      gap: 0;
    }
    .pip-root.is-compact .pip-bg-wrap,
    .pip-root.is-compact .pip-scrim,
    .pip-root.is-compact .pip-top,
    .pip-root.is-compact .pip-foot {
      display: none !important;
    }
    .pip-root.is-compact .pip-edge-bar { display: block; }
    .pip-root.is-compact .pip-compact-only { display: inline-grid !important; }
    .pip-root.is-compact .pip-poster {
      width: 48px; height: 48px;
      background: ${bg}; border-color: ${border}; box-shadow: none; color: ${text2};
    }
    .pip-root.is-compact .pip-poster-dot { display: block; }
    .pip-root.is-compact .pip-sub { color: ${text2}; }
    .pip-root.is-compact .pip-ctl {
      border-color: ${border}; background: ${bg}; color: ${text1};
    }
    .pip-root.is-compact .pip-ctl:hover:not(:disabled) { border-color: ${accent}; background: ${accentSoft}; }
    .pip-root.is-compact .pip-ctl.is-play {
      width: 34px; height: 34px;
      background: ${accent}; color: ${onAccent}; box-shadow: none;
    }
    .pip-root.is-compact .pip-ctl.is-fav {
      color: ${accent}; background: ${accentSoft}; border-color: ${accent};
    }
  `;
}

export async function openPiPPlayer() {
  if (!isDocumentPiPSupported()) {
    showToast("Плаваюче вікно плеєра підтримується у Chrome, Edge та інших Chromium-браузерах", "info", 4200);
    return;
  }
  if (isPiPOpen()) {
    try {
      pipWin.focus();
    } catch {}
    return;
  }

  let isCompact = loadCompactPref();
  const initSize = isCompact ? SIZE_COMPACT : SIZE_EXPANDED;

  let win;
  try {
    win = await window.documentPictureInPicture.requestWindow({
      width: initSize.width,
      height: initSize.height,
    });
  } catch (err) {
    showToast(err?.message || "Не вдалося відкрити плаваюче вікно плеєра", "err");
    return;
  }

  pipWin = win;
  const doc = win.document;
  doc.title = "SakuraDio — Міні-плеєр";

  const styleEl = doc.createElement("style");
  const applyStyle = () => {
    styleEl.textContent = buildPiPStyles(getEffectiveScheme(), getAccentHue());
  };
  applyStyle();
  doc.head.appendChild(styleEl);

  const root = doc.createElement("div");
  root.className = `pip-root${isCompact ? " is-compact" : ""}`;

  // Blurred background layer
  const bgWrap = doc.createElement("div");
  bgWrap.className = "pip-bg-wrap";
  const bgImg = doc.createElement("img");
  bgImg.className = "pip-bg-img";
  bgImg.alt = "";
  bgImg.hidden = true;
  bgWrap.appendChild(bgImg);

  const scrim = doc.createElement("div");
  scrim.className = "pip-scrim";

  // Top bar (Expanded)
  const pillEl = doc.createElement("span");
  pillEl.className = "pip-pill";
  const pillDot = doc.createElement("span");
  pillDot.className = "pip-pill-dot";
  const pillText = doc.createTextNode("LIVE");
  pillEl.append(pillDot, pillText);

  const setCompactMode = (next) => {
    isCompact = Boolean(next);
    saveCompactPref(isCompact);
    root.classList.toggle("is-compact", isCompact);
    const sz = isCompact ? SIZE_COMPACT : SIZE_EXPANDED;
    try {
      const chromeW = Math.max(0, win.outerWidth - win.innerWidth);
      const chromeH = Math.max(0, win.outerHeight - win.innerHeight);
      win.resizeTo(sz.width + chromeW, sz.height + chromeH);
    } catch {}
  };

  const collapseBtn = doc.createElement("button");
  collapseBtn.type = "button";
  collapseBtn.className = "pip-top-btn is-icon";
  collapseBtn.title = "Компактний режим";
  collapseBtn.setAttribute("aria-label", "Компактний режим");
  setSvgIcon(collapseBtn, "collapse", 13);
  collapseBtn.onclick = () => setCompactMode(true);

  const returnBtn = doc.createElement("button");
  returnBtn.type = "button";
  returnBtn.className = "pip-top-btn";
  returnBtn.title = "Повернутися у вкладку SakuraDio";
  const returnIcon = doc.createElement("span");
  setSvgIcon(returnIcon, "open", 12);
  returnBtn.append(doc.createTextNode("У вкладку"), returnIcon);
  returnBtn.onclick = () => {
    try {
      window.focus();
    } catch {}
  };

  const topActions = doc.createElement("div");
  topActions.className = "pip-top-actions";
  topActions.append(collapseBtn, returnBtn);

  const topRow = doc.createElement("div");
  topRow.className = "pip-top";
  topRow.append(pillEl, topActions);

  // Main row
  const posterBox = doc.createElement("div");
  posterBox.className = "pip-poster";
  const posterContent = doc.createElement("div");
  posterContent.style.cssText = "width:100%;height:100%;display:grid;place-items:center;";
  const posterDot = doc.createElement("span");
  posterDot.className = "pip-poster-dot";
  posterBox.append(posterContent, posterDot);

  const titleEl = doc.createElement("div");
  titleEl.className = "pip-title";
  const subEl = doc.createElement("div");
  subEl.className = "pip-sub";
  const metaWrap = doc.createElement("div");
  metaWrap.className = "pip-meta";
  metaWrap.append(titleEl, subEl);

  const prevBtn = doc.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "pip-ctl";
  prevBtn.title = "Попередній трек";
  setSvgIcon(prevBtn, "prev", 14);
  prevBtn.onclick = () => personalPrev();

  const playBtn = doc.createElement("button");
  playBtn.type = "button";
  playBtn.className = "pip-ctl is-play";
  playBtn.onclick = () => toggleListening();

  const nextBtn = doc.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "pip-ctl";
  nextBtn.title = "Наступний трек";
  setSvgIcon(nextBtn, "next", 14);
  nextBtn.onclick = () => personalNext({ manual: true });

  const favBtn = doc.createElement("button");
  favBtn.type = "button";
  favBtn.className = "pip-ctl";
  favBtn.onclick = async () => {
    const cur = getActivePlaybackTrack();
    if (!cur?.id || !store.session.user) return;
    try {
      await toggleFavoriteTrackApi(cur.id);
    } catch {}
  };

  const compactMuteBtn = doc.createElement("button");
  compactMuteBtn.type = "button";
  compactMuteBtn.className = "pip-ctl pip-compact-only";
  compactMuteBtn.onclick = () => toggleMute();

  const expandBtn = doc.createElement("button");
  expandBtn.type = "button";
  expandBtn.className = "pip-ctl pip-compact-only";
  expandBtn.title = "Розгорнути вікно";
  expandBtn.setAttribute("aria-label", "Розгорнути вікно");
  setSvgIcon(expandBtn, "expand", 14);
  expandBtn.onclick = () => setCompactMode(false);

  const actionsWrap = doc.createElement("div");
  actionsWrap.className = "pip-actions";
  actionsWrap.append(prevBtn, playBtn, nextBtn, favBtn, compactMuteBtn, expandBtn);

  const mainRow = doc.createElement("div");
  mainRow.className = "pip-main";
  mainRow.append(posterBox, metaWrap, actionsWrap);

  // Footer row (Expanded)
  const elapsedEl = doc.createElement("span");
  elapsedEl.className = "pip-time";
  const barTrack = doc.createElement("div");
  barTrack.className = "pip-bar";
  const barFill = doc.createElement("div");
  barFill.className = "pip-bar-fill";
  barTrack.append(barFill);
  const durEl = doc.createElement("span");
  durEl.className = "pip-time";

  const volBtn = doc.createElement("button");
  volBtn.type = "button";
  volBtn.className = "pip-vol-btn";
  volBtn.onclick = () => toggleMute();

  const volSlider = doc.createElement("input");
  volSlider.type = "range";
  volSlider.className = "pip-vol-slider";
  volSlider.min = "0";
  volSlider.max = "100";
  volSlider.setAttribute("aria-label", "Гучність");
  volSlider.oninput = (e) => setVolume(Number(e.target.value) / 100);

  const volWrap = doc.createElement("div");
  volWrap.className = "pip-vol-wrap";
  volWrap.append(volBtn, volSlider);

  const footRow = doc.createElement("div");
  footRow.className = "pip-foot";
  footRow.append(elapsedEl, barTrack, durEl, volWrap);

  // Edge progress bar (Compact)
  const edgeBar = doc.createElement("div");
  edgeBar.className = "pip-edge-bar";
  const edgeFill = doc.createElement("div");
  edgeFill.className = "pip-edge-fill";
  edgeBar.append(edgeFill);

  root.append(bgWrap, scrim, topRow, mainRow, footRow, edgeBar);
  doc.body.appendChild(root);

  let lastPosterSrc = "__init__";
  let lastPlayIcon = "";
  let lastFavState = "";
  let lastVolIcon = "";

  const syncTrackAndControls = () => {
    if (!isPiPOpen()) return;
    const isPersonal = isPersonalStreamActive();
    const cur = getActivePlaybackTrack();
    const listening = isPersonal ? Boolean(store.personal.playing) : Boolean(store.audio.listening);
    const isQueue = Boolean(!isPersonal && cur?.requestedBy);

    pillEl.classList.toggle("is-personal", isPersonal);
    pillText.nodeValue = isPersonal
      ? "Особистий потік"
      : isQueue
      ? "LIVE · Черга"
      : cur
      ? "LIVE · Етер"
      : "Етер · Пауза";
    posterDot.classList.toggle("is-personal", isPersonal);

    titleEl.textContent = cur?.title || (isPersonal ? "Особистий потік порожній" : "Етер на паузі");
    subEl.textContent = cur
      ? [cur.artistDisplay, cur.animeTitle].filter(Boolean).join(" · ")
      : "SakuraDio";

    const nextPoster = cur?.animePoster ? mediaUrl(cur.animePoster) : "";
    if (nextPoster !== lastPosterSrc) {
      lastPosterSrc = nextPoster;
      if (nextPoster) {
        const img = doc.createElement("img");
        img.src = nextPoster;
        img.alt = cur?.animeTitle || "";
        posterContent.replaceChildren(img);
        bgImg.src = nextPoster;
        bgImg.hidden = false;
      } else {
        setSvgIcon(posterContent, "note", 22);
        bgImg.hidden = true;
      }
    }

    const canFav = Boolean(cur?.id && store.session.user);
    favBtn.hidden = !canFav;
    if (canFav) {
      const isFav = Boolean(store.session.favoriteTrackIds?.has(cur.id));
      const favKey = isFav ? "1" : "0";
      if (favKey !== lastFavState) {
        lastFavState = favKey;
        favBtn.classList.toggle("is-fav", isFav);
        setSvgIcon(favBtn, isFav ? "heartFilled" : "heart", 15);
        favBtn.title = isFav ? "Прибрати з Обраного" : "Додати в Обране";
      }
    }

    prevBtn.hidden = !isPersonal;
    nextBtn.hidden = !isPersonal;
    playBtn.disabled = !cur;
    const playIconName = listening ? (isPersonal ? "pause" : "stop") : "play";
    if (playIconName !== lastPlayIcon) {
      lastPlayIcon = playIconName;
      setSvgIcon(playBtn, playIconName, playIconName === "stop" ? 13 : 15);
      playBtn.title = listening ? (isPersonal ? "Пауза" : "Зупинити етер") : "Слухати";
    }

    const volPct = Math.round((store.audio.muted ? 0 : store.audio.volume) * 100);
    const volIconName = volPct === 0 ? "vol0" : volPct < 50 ? "vol1" : "vol2";
    if (volIconName !== lastVolIcon) {
      lastVolIcon = volIconName;
      setSvgIcon(volBtn, volIconName, 14);
      setSvgIcon(compactMuteBtn, volIconName, 15);
      const volTitle = volPct === 0 ? "Увімкнути звук" : "Вимкнути звук";
      volBtn.title = volTitle;
      compactMuteBtn.title = volTitle;
    }
    if (Number(volSlider.value) !== volPct) volSlider.value = String(volPct);
  };

  const syncProgress = () => {
    if (!isPiPOpen()) return;
    const cur = getActivePlaybackTrack();
    const dur = Number(store.audio.duration || 0);
    const el = Number(store.audio.elapsed || 0);
    const pct = cur && dur > 0 ? Math.max(0, Math.min(100, (el / dur) * 100)) : 0;
    const pctStr = `${pct.toFixed(2)}%`;
    barFill.style.width = pctStr;
    edgeFill.style.width = pctStr;
    elapsedEl.textContent = cur ? fmtDuration(el) : "0:00";
    durEl.textContent = cur ? fmtDuration(dur) : "0:00";
  };

  syncTrackAndControls();
  syncProgress();

  pipCleanups.push(
    subscribe("radio", syncTrackAndControls),
    subscribe("personal", syncTrackAndControls),
    subscribe("stream", syncTrackAndControls),
    subscribe("audio", syncTrackAndControls),
    subscribe("favorites", syncTrackAndControls),
    subscribe("session", syncTrackAndControls),
    subscribe("progress", syncProgress),
    onThemeChange(applyStyle),
  );

  win.addEventListener("pagehide", cleanupPiP, { once: true });
  notifyPiPState();
}

export async function togglePiPPlayer() {
  if (isPiPOpen()) {
    closePiPPlayer();
  } else {
    await openPiPPlayer();
  }
}
