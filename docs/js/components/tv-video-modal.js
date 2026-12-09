/** TV-size OP/ED WebM video preview modal with HQ/MQ quality switch and live radio auto-ducking. */

import { mediaUrl } from "../core/config.js";
import { fmtDuration, h, icon } from "../core/dom.js";
import { setAudioDucking } from "../core/audio.js";
import { stopTrackPreview } from "../core/preview.js";
import { store } from "../core/store.js";
import { t } from "../i18n/uk.js";
import { openFluentDialog } from "./dialog.js";

const DUCK_TOKEN = "tv-video-modal";
const LS_TV_QUALITY = "sakuradio:tv-quality";

export function loadPreferredTvQuality() {
  try {
    return localStorage.getItem(LS_TV_QUALITY) === "mq" ? "mq" : "hq";
  } catch {
    return "hq";
  }
}

export function savePreferredTvQuality(q) {
  try {
    localStorage.setItem(LS_TV_QUALITY, q === "mq" ? "mq" : "hq");
  } catch {}
}

export function hasTrackTvVideo(track) {
  return Boolean(track?.tvVideo && (track.tvVideo.hq || track.tvVideo.mq || track.tvVideo.url));
}

export function pickAvailableTvQuality(track, preferred = loadPreferredTvQuality()) {
  const tv = track?.tvVideo;
  if (!tv) return "hq";
  if (preferred === "mq") return tv.mq ? "mq" : "hq";
  return tv.hq ? "hq" : "mq";
}

export function resolveTvVideoUrl(track, quality = "hq") {
  const basePath = track?.tvVideo?.url || `/video/tv/${encodeURIComponent(track.id)}`;
  const sep = basePath.includes("?") ? "&" : "?";
  const q = quality === "mq" ? "mq" : "hq";
  return mediaUrl(`${basePath}${sep}q=${q}`);
}

export function createTvVideoButton(track, { size = "sm", label = "" } = {}) {
  if (!hasTrackTvVideo(track)) return null;
  const durHint = track.tvVideo?.duration ? ` (${fmtDuration(track.tvVideo.duration)})` : "";
  const tooltip = `${t.radio.watchTvVideo}${durHint}`;
  return h(
    "button",
    {
      type: "button",
      class: `btn subtle ${size}${label ? "" : " icon-only"} tv-video-trigger`,
      title: tooltip,
      "aria-label": tooltip,
      onclick: (e) => {
        e.stopPropagation();
        openTvVideoModal(track);
      },
    },
    icon("tv", "sm"),
    label ? h("span", null, label) : null,
  );
}

export function openTvVideoModal(track) {
  if (!hasTrackTvVideo(track)) return null;

  const tv = track.tvVideo;
  const hasBoth = Boolean(tv.hq && tv.mq);
  let quality = pickAvailableTvQuality(track);
  let closed = false;
  let resumeTimeAfterSwitch = 0;

  // Stop any active audio preview and mute live radio while watching TV-size OP/ED
  stopTrackPreview();
  setAudioDucking(DUCK_TOKEN, true, 0);

  const videoEl = h("video", {
    class: "tv-modal-video",
    controls: true,
    autoplay: true,
    playsinline: true,
    width: "1280",
    height: "720",
    preload: "auto",
  });
  videoEl.playsInline = true;
  videoEl.volume = store.audio.muted ? 0 : Math.min(1, Math.max(0, Number(store.audio.volume ?? 0.8)));

  const overlayEl = h("div", { class: "tv-modal-overlay" });
  const hqBtn = h(
    "button",
    {
      type: "button",
      class: "tv-quality-btn",
      onclick: () => switchQuality("hq"),
    },
    "720p HQ",
  );
  const mqBtn = h(
    "button",
    {
      type: "button",
      class: "tv-quality-btn",
      onclick: () => switchQuality("mq"),
    },
    "480p MQ",
  );

  const syncQualityButtons = () => {
    hqBtn.classList.toggle("active", quality === "hq");
    hqBtn.setAttribute("aria-pressed", String(quality === "hq"));
    mqBtn.classList.toggle("active", quality === "mq");
    mqBtn.setAttribute("aria-pressed", String(quality === "mq"));
  };

  const showOverlay = (kind, msg) => {
    if (kind === "none") {
      overlayEl.hidden = true;
      overlayEl.replaceChildren();
      return;
    }
    overlayEl.hidden = false;
    if (kind === "loading") {
      overlayEl.replaceChildren(
        h("div", { class: "hero-video-message is-loading" }, icon("sync", "sm"), h("span", null, msg)),
      );
      return;
    }
    const retryBtns = [
      h(
        "button",
        {
          type: "button",
          class: "btn sm",
          onclick: () => loadQuality(quality),
        },
        "Спробувати ще",
      ),
    ];
    if (hasBoth) {
      const alt = quality === "hq" ? "mq" : "hq";
      retryBtns.push(
        h(
          "button",
          {
            type: "button",
            class: "btn sm accent",
            onclick: () => switchQuality(alt),
          },
          alt === "hq" ? "Спробувати 720p" : "Спробувати 480p",
        ),
      );
    }
    overlayEl.replaceChildren(
      h("div", { class: "hero-video-message is-error" }, icon("tv", "sm"), h("span", null, msg), ...retryBtns),
    );
  };

  const loadQuality = (targetQ, seekSec = 0) => {
    if (closed) return;
    quality = pickAvailableTvQuality(track, targetQ);
    resumeTimeAfterSwitch = seekSec > 0 ? seekSec : 0;
    syncQualityButtons();
    showOverlay("loading", t.radio.tvVideoLoading);
    try {
      videoEl.pause();
    } catch {}
    videoEl.src = resolveTvVideoUrl(track, quality);
    videoEl.load();
  };

  const switchQuality = (targetQ) => {
    if (targetQ === quality && videoEl.getAttribute("src") && !videoEl.error) return;
    savePreferredTvQuality(targetQ);
    const curTime = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0;
    loadQuality(targetQ, curTime);
  };

  const onReady = () => {
    if (closed) return;
    if (resumeTimeAfterSwitch > 0.3 && Number.isFinite(videoEl.duration) && resumeTimeAfterSwitch < videoEl.duration) {
      try {
        videoEl.currentTime = resumeTimeAfterSwitch;
      } catch {}
    }
    resumeTimeAfterSwitch = 0;
    showOverlay("none", "");
    videoEl.play().catch(() => {});
  };

  const onWaiting = () => {
    if (!closed) showOverlay("loading", t.radio.tvVideoLoading);
  };

  const onPlaying = () => {
    if (!closed) showOverlay("none", "");
  };

  const onError = () => {
    if (closed || !videoEl.getAttribute("src")) return;
    showOverlay("error", t.radio.tvVideoError);
  };

  videoEl.addEventListener("loadedmetadata", onReady);
  videoEl.addEventListener("canplay", onReady);
  videoEl.addEventListener("waiting", onWaiting);
  videoEl.addEventListener("playing", onPlaying);
  videoEl.addEventListener("error", onError);

  const metaBits = [
    track.typeLabel ? h("span", { class: `type-chip ${String(track.type || "").toLowerCase()}` }, track.typeLabel) : null,
    tv.duration ? h("span", { class: "badge num" }, `TV-size · ${fmtDuration(tv.duration)}`) : h("span", { class: "badge" }, "TV-size"),
    store.audio.listening ? h("span", { class: "badge accent" }, t.radio.radioDuckedHint) : null,
  ].filter(Boolean);

  const qualityBar = hasBoth
    ? h("div", { class: "tv-quality-switch", role: "group", "aria-label": "Якість відео" }, hqBtn, mqBtn)
    : h("span", { class: "badge" }, quality === "hq" ? "720p HQ" : "480p MQ");

  const subtitle = [track.artistDisplay || track.artist, track.animeTitle].filter(Boolean).join(" · ");

  const dlg = openFluentDialog({
    title: track.title || "TV-size OP/ED",
    subtitle,
    wide: true,
    closedby: "any",
    body: [
      h(
        "div",
        { class: "tv-modal-toolbar" },
        h("div", { class: "tv-modal-badges" }, ...metaBits),
        qualityBar,
      ),
      h("div", { class: "tv-modal-stage" }, videoEl, overlayEl),
    ],
    footer: [
      h(
        "button",
        {
          type: "button",
          class: "btn",
          onclick: () => dlg.close("close"),
        },
        t.common.close,
      ),
    ],
    onClose: () => {
      closed = true;
      videoEl.removeEventListener("loadedmetadata", onReady);
      videoEl.removeEventListener("canplay", onReady);
      videoEl.removeEventListener("waiting", onWaiting);
      videoEl.removeEventListener("playing", onPlaying);
      videoEl.removeEventListener("error", onError);
      try {
        videoEl.pause();
        videoEl.removeAttribute("src");
        videoEl.load();
      } catch {}
      setAudioDucking(DUCK_TOKEN, false);
    },
  });

  loadQuality(quality);
  return dlg;
}
