/** Shared 30-second quick audio preview player for Catalog, Favorites, Artist page, and Search Modal. */

import { mediaUrl } from "./config.js";
import { h, icon } from "./dom.js";
import { setAudioDucking } from "./audio.js";
import { store } from "./store.js";
import { showToast } from "../components/toast.js";

const DUCK_TOKEN = "track-preview";
const PREVIEW_MAX_SEC = 30;
const FADE_OUT_SEC = 1.6;

const previewAudio = new Audio();
previewAudio.preload = "auto";

let activeTrackId = "";
let activeTitle = "";
let state = "idle"; // idle | loading | playing
let progressPct = 0;
let playGen = 0;

function basePreviewVolume() {
  const v = Number(store.audio.volume);
  if (!Number.isFinite(v) || v <= 0.05) return 0.7;
  return Math.min(1, Math.max(0.1, v));
}

function updateButtonEl(btn) {
  const tid = btn.dataset.previewTrackId || "";
  const isMe = Boolean(tid && tid === activeTrackId && state !== "idle");
  const isLoading = isMe && state === "loading";
  const isPlaying = isMe && state === "playing";

  btn.classList.toggle("is-loading", isLoading);
  btn.classList.toggle("is-playing", isPlaying);
  btn.setAttribute("aria-pressed", String(isMe));
  btn.style.setProperty("--_preview-pct", isPlaying ? `${progressPct.toFixed(1)}%` : "0%");

  const label = isLoading
    ? "Завантаження прев'ю…"
    : isPlaying
    ? "Зупинити прев'ю"
    : "Прослухати коротке прев'ю (30с)";
  btn.title = label;
  btn.setAttribute("aria-label", label);

  const wantedIcon = isLoading ? "sync" : isPlaying ? "stop" : "play";
  if (btn.dataset.previewIcon !== wantedIcon) {
    btn.dataset.previewIcon = wantedIcon;
    btn.replaceChildren(icon(wantedIcon, "sm"));
  }
}

function syncAllPreviewButtons() {
  if (typeof document === "undefined") return;
  document.querySelectorAll(".track-preview-btn").forEach(updateButtonEl);
}

export function stopTrackPreview() {
  playGen += 1;
  activeTrackId = "";
  activeTitle = "";
  state = "idle";
  progressPct = 0;
  setAudioDucking(DUCK_TOKEN, false);
  try {
    previewAudio.pause();
    if (previewAudio.getAttribute("src")) {
      previewAudio.removeAttribute("src");
      previewAudio.load();
    }
  } catch {}
  syncAllPreviewButtons();
}

export function toggleTrackPreview(track) {
  if (!track?.id) return;
  if (activeTrackId === track.id && state !== "idle") {
    stopTrackPreview();
    return;
  }

  const gen = ++playGen;
  activeTrackId = track.id;
  activeTitle = track.title || "";
  state = "loading";
  progressPct = 0;

  setAudioDucking(DUCK_TOKEN, true, 0);
  syncAllPreviewButtons();

  const previewPath = track.previewUrl || `/audio/preview/${encodeURIComponent(track.id)}`;
  const src = mediaUrl(previewPath);

  try {
    previewAudio.pause();
  } catch {}
  previewAudio.volume = basePreviewVolume();
  previewAudio.src = src;
  previewAudio.load();

  previewAudio.play().catch((err) => {
    if (gen !== playGen) return;
    if (err?.name === "AbortError") return;
    stopTrackPreview();
    showToast("Не вдалося відтворити прев'ю", "err");
  });
}

previewAudio.addEventListener("playing", () => {
  if (!activeTrackId) return;
  state = "playing";
  syncAllPreviewButtons();
});

previewAudio.addEventListener("waiting", () => {
  if (!activeTrackId || state === "idle") return;
  state = "loading";
  syncAllPreviewButtons();
});

previewAudio.addEventListener("timeupdate", () => {
  if (!activeTrackId || state !== "playing") return;
  const cur = previewAudio.currentTime || 0;
  const rawDur = Number.isFinite(previewAudio.duration) && previewAudio.duration > 0 ? previewAudio.duration : PREVIEW_MAX_SEC;
  const cap = Math.min(rawDur, PREVIEW_MAX_SEC);

  if (cur >= cap) {
    stopTrackPreview();
    return;
  }

  const remaining = cap - cur;
  const targetVol = basePreviewVolume();
  if (remaining < FADE_OUT_SEC) {
    previewAudio.volume = Math.max(0, targetVol * (remaining / FADE_OUT_SEC));
  } else {
    previewAudio.volume = targetVol;
  }

  progressPct = cap > 0 ? Math.min(100, Math.max(0, (cur / cap) * 100)) : 0;
  if (typeof document !== "undefined") {
    const escapedId = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(activeTrackId) : activeTrackId;
    document
      .querySelectorAll(`.track-preview-btn[data-preview-track-id="${escapedId}"]`)
      .forEach((btn) => btn.style.setProperty("--_preview-pct", `${progressPct.toFixed(1)}%`));
  }
});

previewAudio.addEventListener("ended", () => {
  if (activeTrackId) stopTrackPreview();
});

previewAudio.addEventListener("error", () => {
  if (!activeTrackId || !previewAudio.getAttribute("src")) return;
  const title = activeTitle;
  stopTrackPreview();
  showToast(title ? `Прев'ю для «${title}» недоступне` : "Прев'ю недоступне", "info");
});

export function createPreviewButton(track, { size = "sm" } = {}) {
  if (!track?.id) return null;
  const btn = h("button", {
    type: "button",
    class: `btn subtle ${size} icon-only track-preview-btn`,
    dataset: { previewTrackId: track.id },
    onclick: (e) => {
      e.stopPropagation();
      toggleTrackPreview(track);
    },
  });
  updateButtonEl(btn);
  return btn;
}
