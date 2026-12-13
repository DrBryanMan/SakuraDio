/** Radio view (/): Ambient Stage Hero Player (Song/Video switch) + Queue/Recent + Stats + History. */

import { mediaUrl } from "../core/config.js";
import { getAnimeOriginalTitle } from "../core/catalog-logic.js";
import { getAnimeTitleLang, onThemeChange } from "../core/theme.js";
import { createPosterEl, fmtDuration, fmtRelativeTime, h, icon, syncSliderFill } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { getDisplayNick, store, subscribe } from "../core/store.js";
import { apiRequest, setBroadcastPausedApi } from "../core/api.js";
import {
  computeLiveElapsedSec,
  getAudioElement,
  getAudioElements,
  setAudioDucking,
  setVolume,
  toggleListening,
  toggleMute,
} from "../core/audio.js";
import { wsRequestTrack, wsUnvote } from "../core/ws.js";
import { navigate, playlistRoute } from "../core/router.js";
import { createFavoriteButton, createUserMentionEl } from "../components/auth-dialog.js";
import { createPlaylistAddButton } from "../components/playlist-picker.js";
import {
  hasTrackTvVideo,
  loadPreferredTvQuality,
  pickAvailableTvQuality,
  resolveTvVideoUrl,
  savePreferredTvQuality,
} from "../components/tv-video-modal.js";
import { openSearchModal } from "../components/search-modal.js";
import { openChatModal } from "../components/chat-modal.js";
import { chooseQueueVote, openOrderDialog } from "../components/order-dialog.js";
import { openYtmVersionModal } from "../components/ytm-version-modal.js";
import { renderAnimeLink, renderArtistLinks, renderMetaLinks } from "../components/anime-cards.js";
import { showToast } from "../components/toast.js";

const LS_HERO_MODE = "sakuradio:hero-mode";
const LS_HERO_TV_AUDIO = "sakuradio:hero-tv-audio";
const HERO_TV_DUCK_TOKEN = "hero-tv-video";

function loadHeroMode() {
  try {
    const saved = localStorage.getItem(LS_HERO_MODE);
    return saved === "video" || saved === "tv" ? saved : "song";
  } catch {
    return "song";
  }
}

function saveHeroMode(mode) {
  try {
    localStorage.setItem(LS_HERO_MODE, mode);
  } catch {}
}

function loadHeroTvAudioMode() {
  try {
    return localStorage.getItem(LS_HERO_TV_AUDIO) === "radio" ? "radio" : "tv";
  } catch {
    return "tv";
  }
}

function saveHeroTvAudioMode(mode) {
  try {
    localStorage.setItem(LS_HERO_TV_AUDIO, mode === "radio" ? "radio" : "tv");
  } catch {}
}

function typeChipClass(type) {
  if (type === "OP") return "type-chip op";
  if (type === "ED") return "type-chip ed";
  if (type === "OST") return "type-chip ost";
  return "type-chip";
}

function getTrackYtmHref(track) {
  if (!track) return null;
  if (track.links?.youtubeMusic) return track.links.youtubeMusic;
  if (track.ytmVideoId) return `https://music.youtube.com/watch?v=${track.ytmVideoId}`;
  if (track.ytmClipVideoId) return `https://www.youtube.com/watch?v=${track.ytmClipVideoId}`;
  return null;
}

function hasTrackVideo(track) {
  return Boolean(track && (track.videoUrl || track.ytmClipVideoId || track.ytmVideoId || track.links?.youtubeMusic));
}

function buildTrackVideoKey(track) {
  if (!track) return "";
  return `${track.id}:${track.streamRevision || track.startedAt || 0}:${track.ytmClipVideoId || ""}:${track.ytmVideoId || ""}`;
}

function resolveTrackVideoSrc(track) {
  const path = track.videoUrl || `/video/track/${encodeURIComponent(track.id)}`;
  const sep = path.includes("?") ? "&" : "?";
  const rev = encodeURIComponent(track.streamRevision || track.startedAt || 1);
  const clipTag = track.ytmClipVideoId ? `&clip=${encodeURIComponent(track.ytmClipVideoId)}` : "";
  return mediaUrl(`${path}${sep}rev=${rev}${clipTag}`);
}

function volumeIconName() {
  if (store.audio.muted || store.audio.volume <= 0.001) return "vol0";
  if (store.audio.volume < 0.5) return "vol1";
  return "vol2";
}

export function mountRadioView(container) {
  let queueTab = "queue"; // queue | recent
  let heroMode = loadHeroMode(); // song | video | tv
  let heroTvAudioMode = loadHeroTvAudioMode(); // tv (original OP/ED sound, ducks radio) | radio (muted loop under radio)
  let heroTvQuality = loadPreferredTvQuality(); // hq | mq
  let destroyed = false;

  // Persistent <video> element for frame-accurate muted YTM video synced to live radio audio
  const videoEl = h("video", {
    class: "hero-video-stage",
    muted: true,
    playsinline: true,
    width: "1280",
    height: "720",
    preload: "auto",
  });
  videoEl.muted = true;
  videoEl.playsInline = true;

  // Persistent <video> element for TV-size OP/ED WebM playback
  const tvVideoEl = h("video", {
    class: "hero-video-stage hero-tv-video",
    playsinline: true,
    width: "1280",
    height: "720",
    preload: "auto",
  });
  tvVideoEl.playsInline = true;

  const videoState = {
    streamKey: "",
    loading: false,
    error: "",
  };

  const tvState = {
    streamKey: "",
    quality: heroTvQuality,
    loading: false,
    error: "",
    resumeAt: 0,
  };

  // Persistent DOM section hosts so audio/progress updates never tear down <video> or unrelated panels
  const headerHost = h("div");
  const heroHost = h("div");
  const queueHost = h("div");
  const statsHost = h("div");
  const recentHost = h("div");
  const latestAnimesHost = h("div");

  container.replaceChildren(
    headerHost,
    h(
      "div",
      { class: "radio-grid" },
      h("div", { class: "radio-main" }, heroHost, queueHost),
      h("div", { class: "radio-side" }, statsHost, recentHost),
    ),
    latestAnimesHost,
  );

  // Active hero player refs (mounted once while a track is live, updated in place)
  let heroMounted = false;
  let heroPosterKey = "";
  let heroMetaSignature = "";
  let heroRefs = null;

  const getTargetPlaybackTime = () => {
    const audioEl = getAudioElement();
    if (store.audio.listening && audioEl && audioEl.readyState >= 1 && Number.isFinite(audioEl.currentTime)) {
      return Math.max(0, audioEl.currentTime);
    }
    return computeLiveElapsedSec();
  };

  const syncVideoClock = (force = false) => {
    if (destroyed) return;
    const cur = store.radio.current;
    if (heroMode !== "video" || !hasTrackVideo(cur) || !videoEl.getAttribute("src")) return;
    if (videoEl.readyState < 1) return;

    const target = getTargetPlaybackTime();
    const dur = Number.isFinite(videoEl.duration) && videoEl.duration > 1 ? videoEl.duration : 0;
    const clamped = dur > 0 ? Math.min(target, Math.max(0, dur - 0.5)) : target;
    const diff = Math.abs((videoEl.currentTime || 0) - clamped);
    const threshold = force ? 0.35 : 0.75;
    if (!videoEl.seeking && diff > threshold) {
      try {
        videoEl.currentTime = clamped;
      } catch {}
    }

    const audioEl = getAudioElement();
    const shouldPlay = store.audio.listening
      ? Boolean(audioEl && !audioEl.paused && !store.audio.loading)
      : Boolean(cur && !store.radio.broadcastPaused);

    if (shouldPlay && videoEl.paused && !videoState.error) {
      videoEl.play().catch(() => {});
    } else if (!shouldPlay && !videoEl.paused) {
      videoEl.pause();
    }
  };

  const stopVideoStream = () => {
    videoState.streamKey = "";
    videoState.loading = false;
    videoState.error = "";
    try {
      videoEl.pause();
      if (videoEl.getAttribute("src")) {
        videoEl.removeAttribute("src");
        videoEl.load();
      }
    } catch {}
  };

  const stopTvStream = () => {
    tvState.streamKey = "";
    tvState.loading = false;
    tvState.error = "";
    tvState.resumeAt = 0;
    setAudioDucking(HERO_TV_DUCK_TOKEN, false);
    try {
      tvVideoEl.pause();
      if (tvVideoEl.getAttribute("src")) {
        tvVideoEl.removeAttribute("src");
        tvVideoEl.load();
      }
    } catch {}
  };

  const applyTvAudioSettings = () => {
    const useTvAudio = heroTvAudioMode === "tv";
    const cur = store.radio.current;
    const isTvActive = heroMode === "tv" && hasTrackTvVideo(cur);
    if (!isTvActive) {
      setAudioDucking(HERO_TV_DUCK_TOKEN, false);
      return;
    }
    setAudioDucking(HERO_TV_DUCK_TOKEN, useTvAudio, 0);
    tvVideoEl.muted = !useTvAudio || Boolean(store.audio.muted);
    tvVideoEl.loop = !useTvAudio;
    tvVideoEl.controls = useTvAudio;
    tvVideoEl.volume = store.audio.muted ? 0 : Math.min(1, Math.max(0, Number(store.audio.volume ?? 0.8)));
  };

  const renderVideoOverlayState = () => {
    if (!heroRefs) return;
    const { videoOverlayEl } = heroRefs;
    if (videoState.error) {
      videoOverlayEl.hidden = false;
      videoOverlayEl.replaceChildren(
        h(
          "div",
          { class: "hero-video-message" },
          icon("video", "sm"),
          h("span", null, videoState.error),
          h(
            "button",
            {
              type: "button",
              class: "btn sm",
              onclick: () => setHeroMode("song"),
            },
            t.radio.modeSong,
          ),
        ),
      );
      return;
    }
    if (videoState.loading) {
      videoOverlayEl.hidden = false;
      videoOverlayEl.replaceChildren(
        h("div", { class: "hero-video-message is-loading" }, icon("sync", "sm"), h("span", null, t.radio.videoLoading)),
      );
      return;
    }
    videoOverlayEl.hidden = true;
    videoOverlayEl.replaceChildren();
  };

  const renderTvOverlayState = () => {
    if (!heroRefs) return;
    const { tvOverlayEl } = heroRefs;
    const cur = store.radio.current;
    if (tvState.error) {
      const hasBoth = Boolean(cur?.tvVideo?.hq && cur?.tvVideo?.mq);
      const altQ = tvState.quality === "hq" ? "mq" : "hq";
      tvOverlayEl.hidden = false;
      tvOverlayEl.replaceChildren(
        h(
          "div",
          { class: "hero-video-message is-error" },
          icon("tv", "sm"),
          h("span", null, tvState.error),
          hasBoth
            ? h(
                "button",
                {
                  type: "button",
                  class: "btn sm accent",
                  onclick: () => switchHeroTvQuality(altQ),
                },
                altQ === "hq" ? "720p" : "480p",
              )
            : null,
          h(
            "button",
            {
              type: "button",
              class: "btn sm",
              onclick: () => setHeroMode("song"),
            },
            t.radio.modeSong,
          ),
        ),
      );
      return;
    }
    if (tvState.loading) {
      tvOverlayEl.hidden = false;
      tvOverlayEl.replaceChildren(
        h(
          "div",
          { class: "hero-video-message is-loading" },
          icon("sync", "sm"),
          h("span", null, t.radio.tvVideoLoading),
        ),
      );
      return;
    }
    tvOverlayEl.hidden = true;
    tvOverlayEl.replaceChildren();
  };

  const ensureVideoStream = () => {
    const cur = store.radio.current;
    if (heroMode !== "video" || !hasTrackVideo(cur)) {
      stopVideoStream();
      renderVideoOverlayState();
      return;
    }

    const nextKey = buildTrackVideoKey(cur);
    if (videoState.streamKey === nextKey && videoEl.getAttribute("src")) {
      syncVideoClock(false);
      renderVideoOverlayState();
      return;
    }

    videoState.streamKey = nextKey;
    videoState.loading = true;
    videoState.error = "";
    renderVideoOverlayState();

    try {
      videoEl.pause();
    } catch {}
    videoEl.src = resolveTrackVideoSrc(cur);
    videoEl.load();
  };

  const ensureTvStream = ({ forceReload = false, resumeAt = 0 } = {}) => {
    const cur = store.radio.current;
    if (heroMode !== "tv" || !hasTrackTvVideo(cur)) {
      stopTvStream();
      renderTvOverlayState();
      return;
    }

    applyTvAudioSettings();
    const effectiveQ = pickAvailableTvQuality(cur, heroTvQuality);
    const nextKey = `${cur.id}:${effectiveQ}`;
    if (!forceReload && tvState.streamKey === nextKey && tvVideoEl.getAttribute("src")) {
      renderTvOverlayState();
      return;
    }

    tvState.streamKey = nextKey;
    tvState.quality = effectiveQ;
    tvState.loading = true;
    tvState.error = "";
    tvState.resumeAt = resumeAt > 0 ? resumeAt : 0;
    renderTvOverlayState();

    try {
      tvVideoEl.pause();
    } catch {}
    tvVideoEl.src = resolveTvVideoUrl(cur, effectiveQ);
    tvVideoEl.load();
  };

  const switchHeroTvQuality = (nextQ) => {
    const normalized = nextQ === "mq" ? "mq" : "hq";
    heroTvQuality = normalized;
    savePreferredTvQuality(normalized);
    const curTime = Number.isFinite(tvVideoEl.currentTime) ? tvVideoEl.currentTime : 0;
    ensureTvStream({ forceReload: true, resumeAt: curTime });
    syncHeroControls();
  };

  const toggleHeroTvAudioMode = () => {
    heroTvAudioMode = heroTvAudioMode === "tv" ? "radio" : "tv";
    saveHeroTvAudioMode(heroTvAudioMode);
    applyTvAudioSettings();
    if (tvVideoEl.paused && tvVideoEl.readyState >= 1 && !tvState.error) {
      tvVideoEl.play().catch(() => {});
    }
    syncHeroControls();
  };

  const onVideoMetadata = () => {
    if (destroyed || heroMode !== "video") return;
    syncVideoClock(true);
  };

  const onVideoCanPlay = () => {
    if (destroyed || heroMode !== "video") return;
    videoState.loading = false;
    videoState.error = "";
    syncVideoClock(false);
    renderVideoOverlayState();
  };

  const onVideoWaiting = () => {
    if (destroyed || heroMode !== "video") return;
    videoState.loading = true;
    renderVideoOverlayState();
  };

  const onVideoPlaying = () => {
    if (destroyed || heroMode !== "video") return;
    videoState.loading = false;
    videoState.error = "";
    renderVideoOverlayState();
  };

  const onVideoError = () => {
    if (destroyed || heroMode !== "video" || !videoEl.getAttribute("src")) return;
    videoState.loading = false;
    videoState.error = t.radio.videoError;
    renderVideoOverlayState();
  };

  const onTvReady = () => {
    if (destroyed || heroMode !== "tv") return;
    tvState.loading = false;
    tvState.error = "";
    applyTvAudioSettings();
    if (tvState.resumeAt > 0.3 && Number.isFinite(tvVideoEl.duration) && tvState.resumeAt < tvVideoEl.duration) {
      try {
        tvVideoEl.currentTime = tvState.resumeAt;
      } catch {}
    }
    tvState.resumeAt = 0;
    renderTvOverlayState();
    tvVideoEl.play().catch(() => {});
  };

  const onTvWaiting = () => {
    if (destroyed || heroMode !== "tv") return;
    tvState.loading = true;
    renderTvOverlayState();
  };

  const onTvPlaying = () => {
    if (destroyed || heroMode !== "tv") return;
    tvState.loading = false;
    tvState.error = "";
    applyTvAudioSettings();
    renderTvOverlayState();
  };

  const onTvEnded = () => {
    if (destroyed || heroMode !== "tv") return;
    if (heroTvAudioMode === "tv") {
      setAudioDucking(HERO_TV_DUCK_TOKEN, false);
    }
  };

  const onTvError = () => {
    if (destroyed || heroMode !== "tv" || !tvVideoEl.getAttribute("src")) return;
    tvState.loading = false;
    tvState.error = t.radio.tvVideoError;
    setAudioDucking(HERO_TV_DUCK_TOKEN, false);
    renderTvOverlayState();
  };

  const audioEls = getAudioElements();
  const onAudioSyncEvent = (e) => {
    if (!e || e.target === getAudioElement()) syncVideoClock(true);
  };

  videoEl.addEventListener("loadedmetadata", onVideoMetadata);
  videoEl.addEventListener("canplay", onVideoCanPlay);
  videoEl.addEventListener("waiting", onVideoWaiting);
  videoEl.addEventListener("playing", onVideoPlaying);
  videoEl.addEventListener("error", onVideoError);
  tvVideoEl.addEventListener("loadedmetadata", onTvReady);
  tvVideoEl.addEventListener("canplay", onTvReady);
  tvVideoEl.addEventListener("waiting", onTvWaiting);
  tvVideoEl.addEventListener("playing", onTvPlaying);
  tvVideoEl.addEventListener("ended", onTvEnded);
  tvVideoEl.addEventListener("error", onTvError);
  audioEls.forEach((el) => {
    el.addEventListener("playing", onAudioSyncEvent);
    el.addEventListener("seeked", onAudioSyncEvent);
  });

  const setHeroMode = (nextMode) => {
    const cur = store.radio.current;
    if (nextMode === "video" && !hasTrackVideo(cur)) {
      showToast(t.radio.videoUnavailable, "info");
      return;
    }
    if (nextMode === "tv" && !hasTrackTvVideo(cur)) {
      showToast(t.radio.tvUnavailable, "info");
      return;
    }
    const normalized = nextMode === "video" || nextMode === "tv" ? nextMode : "song";
    if (heroMode === normalized) return;
    heroMode = normalized;
    saveHeroMode(heroMode);
    syncHeroView();
  };

  const updateProgressOnly = () => {
    const cur = store.radio.current;
    if (heroRefs) {
      const pct =
        cur && store.audio.duration > 0
          ? Math.min(100, Math.max(0, (store.audio.elapsed / store.audio.duration) * 100))
          : 0;
      heroRefs.progressFillEl.style.width = `${pct.toFixed(2)}%`;
      heroRefs.progressKnobEl.style.left = `${pct.toFixed(2)}%`;
      heroRefs.elapsedEl.textContent = cur ? fmtDuration(store.audio.elapsed) : "0:00";
      heroRefs.durationEl.textContent = cur ? fmtDuration(store.audio.duration) : "0:00";
    }
    syncVideoClock(false);
  };

  const handleSupportVote = (item) => {
    const nick = getDisplayNick().trim();
    if (!nick || nick === t.common.anonymous) {
      openOrderDialog(item);
      return;
    }
    chooseQueueVote(item, { support: true });
  };

  const toggleBroadcast = async (currentlyPaused) => {
    try {
      await setBroadcastPausedApi(!currentlyPaused);
    } catch (err) {
      showToast(err.message, "err");
    }
  };

  const createHeroShell = () => {
    const stageBgEl = h("div", { class: "hero-stage-bg", "aria-hidden": "true" });
    const songModeBtn = h(
      "button",
      {
        type: "button",
        role: "tab",
        class: "hero-mode-btn",
        onclick: () => setHeroMode("song"),
      },
      icon("music", "sm"),
      h("span", null, t.radio.modeSong),
    );
    const videoModeBtn = h(
      "button",
      {
        type: "button",
        role: "tab",
        class: "hero-mode-btn",
        onclick: () => setHeroMode("video"),
      },
      icon("video", "sm"),
      h("span", null, t.radio.modeVideo),
    );
    const tvModeBtn = h(
      "button",
      {
        type: "button",
        role: "tab",
        class: "hero-mode-btn",
        onclick: () => setHeroMode("tv"),
      },
      icon("tv", "sm"),
      h("span", null, t.radio.modeTv),
    );
    const tvAudioToggleBtn = h("button", {
      type: "button",
      class: "hero-ext-pill hero-tv-ctrl-btn",
      hidden: true,
      onclick: () => toggleHeroTvAudioMode(),
    });
    const tvQualityToggleBtn = h("button", {
      type: "button",
      class: "hero-ext-pill hero-tv-ctrl-btn",
      hidden: true,
      onclick: () => switchHeroTvQuality(tvState.quality === "hq" ? "mq" : "hq"),
    });
    const topRightLinksEl = h("div", { class: "hero-stage-links" });

    const coverWrapEl = h("div", { class: "hero-cover-wrap" });
    const titleEl = h("h2", { class: "hero-stage-title" });
    const artistWrapEl = h("div", { class: "hero-stage-artist" });
    const animeWrapEl = h("div", { class: "hero-stage-anime" });
    const dedicationHostEl = h("div", { class: "hero-stage-dedication-host" });

    const audioStageEl = h(
      "div",
      { class: "hero-audio-stage" },
      h(
        "div",
        { class: "hero-audio-stage-inner" },
        coverWrapEl,
        h("div", { class: "hero-stage-meta" }, titleEl, artistWrapEl, animeWrapEl),
        dedicationHostEl,
      ),
    );

    const videoOverlayEl = h("div", { class: "hero-video-overlay", hidden: true });
    const videoCaptionTitleEl = h("strong");
    const videoCaptionSubEl = h("span");
    const videoCaptionEl = h(
      "div",
      { class: "hero-video-caption" },
      videoCaptionTitleEl,
      videoCaptionSubEl,
    );
    const videoWrapEl = h(
      "div",
      { class: "hero-video-wrap", hidden: true },
      videoEl,
      videoOverlayEl,
      videoCaptionEl,
    );

    const tvOverlayEl = h("div", { class: "hero-video-overlay", hidden: true });
    const tvWrapEl = h("div", { class: "hero-video-wrap hero-tv-wrap", hidden: true }, tvVideoEl, tvOverlayEl);

    const stageEl = h(
      "div",
      { class: "hero-stage" },
      stageBgEl,
      h("div", { class: "hero-stage-scrim", "aria-hidden": "true" }),
      h(
        "div",
        { class: "hero-stage-top" },
        h(
          "div",
          { class: "hero-mode-switch", role: "tablist", "aria-label": "Режим плеєра" },
          songModeBtn,
          videoModeBtn,
          tvModeBtn,
        ),
        h("div", { class: "hero-stage-top-right" }, tvAudioToggleBtn, tvQualityToggleBtn, topRightLinksEl),
      ),
      audioStageEl,
      videoWrapEl,
      tvWrapEl,
    );

    const elapsedEl = h("span", { class: "hero-time" }, "0:00");
    const durationEl = h("span", { class: "hero-time right" }, "0:00");
    const progressFillEl = h("span", { class: "hero-progress-fill" });
    const progressKnobEl = h("span", { class: "hero-progress-knob", "aria-hidden": "true" });
    const progressBarEl = h(
      "div",
      { class: "hero-progress-bar", "aria-hidden": "true" },
      progressFillEl,
      progressKnobEl,
    );

    const playBtnEl = h("button", {
      type: "button",
      class: "btn accent hero-play-btn",
      onclick: () => toggleListening(),
    });
    const statusTextEl = h("div", { class: "hero-status-text" });
    const actionsRightEl = h("div", { class: "hero-controls-actions" });

    const muteBtnEl = h("button", {
      type: "button",
      class: "btn subtle icon-only",
      title: "Вимкнути / увімкнути звук",
      "aria-label": "Вимкнути або увімкнути звук",
      onclick: () => toggleMute(),
    });
    const volSliderEl = h("input", {
      type: "range",
      class: "slider hero-vol-slider",
      min: "0",
      max: "100",
      value: String(Math.round((store.audio.muted ? 0 : store.audio.volume) * 100)),
      "aria-label": "Гучність етеру",
      oninput: (e) => {
        setVolume(Number(e.target.value) / 100);
        syncSliderFill(e.target);
      },
    });
    const volWrapEl = h("div", { class: "hero-vol-wrap" }, muteBtnEl, volSliderEl);

    const cardEl = h(
      "section",
      { class: "card hero-card hero-player-card" },
      stageEl,
      h(
        "div",
        { class: "hero-controls" },
        h("div", { class: "hero-seek-row" }, elapsedEl, progressBarEl, durationEl),
        h(
          "div",
          { class: "hero-controls-row" },
          playBtnEl,
          statusTextEl,
          actionsRightEl,
          volWrapEl,
        ),
      ),
    );

    return {
      cardEl,
      stageBgEl,
      songModeBtn,
      videoModeBtn,
      tvModeBtn,
      tvAudioToggleBtn,
      tvQualityToggleBtn,
      topRightLinksEl,
      coverWrapEl,
      titleEl,
      artistWrapEl,
      animeWrapEl,
      dedicationHostEl,
      audioStageEl,
      videoWrapEl,
      videoOverlayEl,
      videoCaptionTitleEl,
      videoCaptionSubEl,
      tvWrapEl,
      tvOverlayEl,
      elapsedEl,
      durationEl,
      progressFillEl,
      progressKnobEl,
      playBtnEl,
      statusTextEl,
      actionsRightEl,
      muteBtnEl,
      volSliderEl,
    };
  };

  const renderEmptyHero = () => {
    heroMounted = false;
    heroRefs = null;
    heroPosterKey = "";
    heroMetaSignature = "";
    stopVideoStream();
    stopTvStream();

    const isPaused = Boolean(store.radio.broadcastPaused);
    if (isPaused) {
      heroHost.replaceChildren(
        h(
          "section",
          { class: "card hero-card hero-empty-card" },
          h(
            "div",
            { class: "empty" },
            icon("pause"),
            h("h2", null, t.radio.broadcastPausedTitle),
            h("p", null, t.radio.broadcastPausedSub),
            h(
              "div",
              { class: "row-actions" },
              store.session.isAdmin
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "btn accent",
                      onclick: () => toggleBroadcast(true),
                    },
                    icon("play", "sm"),
                    t.radio.resumeBroadcast,
                  )
                : null,
              h(
                "button",
                {
                  type: "button",
                  class: `btn ${store.session.isAdmin ? "" : "accent cta"}`,
                  onclick: () => openSearchModal(),
                },
                icon("musicPlus", "sm"),
                "Замовити трек",
              ),
              h(
                "button",
                { type: "button", class: "btn", onclick: () => navigate("/catalog") },
                icon("library", "sm"),
                "Відкрити каталог",
              ),
            ),
          ),
        ),
      );
      return;
    }

    heroHost.replaceChildren(
      h(
        "section",
        { class: "card hero-card hero-empty-card" },
        h(
          "div",
          { class: "empty" },
          icon("radio"),
          h("h2", null, t.silence),
          h("p", null, t.silenceSub),
          h(
            "button",
            { type: "button", class: "btn accent", onclick: () => navigate("/catalog") },
            icon("library", "sm"),
            "Відкрити каталог",
          ),
        ),
      ),
    );
  };

  const syncHeroControls = () => {
    if (!heroMounted || !heroRefs) return;
    const cur = store.radio.current;
    if (!cur) return;

    const listening = Boolean(store.audio.listening);
    const loading = Boolean(store.audio.loading);
    const canVideo = hasTrackVideo(cur);
    const canTv = hasTrackTvVideo(cur);
    const effectiveMode =
      heroMode === "tv" && canTv ? "tv" : heroMode === "video" && canVideo ? "video" : "song";

    heroRefs.cardEl.classList.toggle("is-listening", listening);
    heroRefs.cardEl.classList.toggle("is-loading", loading);
    heroRefs.cardEl.classList.toggle("is-video-mode", effectiveMode !== "song");

    heroRefs.songModeBtn.classList.toggle("active", effectiveMode === "song");
    heroRefs.songModeBtn.setAttribute("aria-selected", String(effectiveMode === "song"));
    heroRefs.videoModeBtn.classList.toggle("active", effectiveMode === "video");
    heroRefs.videoModeBtn.setAttribute("aria-selected", String(effectiveMode === "video"));
    heroRefs.videoModeBtn.disabled = !canVideo;
    heroRefs.videoModeBtn.title = canVideo ? "Перемкнутись на кліп (YouTube Music)" : t.radio.videoUnavailable;

    heroRefs.tvModeBtn.classList.toggle("active", effectiveMode === "tv");
    heroRefs.tvModeBtn.setAttribute("aria-selected", String(effectiveMode === "tv"));
    heroRefs.tvModeBtn.disabled = !canTv;
    heroRefs.tvModeBtn.title = canTv ? t.radio.watchTvVideo : t.radio.tvUnavailable;

    heroRefs.audioStageEl.hidden = effectiveMode !== "song";
    heroRefs.videoWrapEl.hidden = effectiveMode !== "video";
    heroRefs.tvWrapEl.hidden = effectiveMode !== "tv";

    // TV-size specific controls in top-right bar
    if (effectiveMode === "tv") {
      const useTvAudio = heroTvAudioMode === "tv";
      heroRefs.tvAudioToggleBtn.hidden = false;
      heroRefs.tvAudioToggleBtn.classList.toggle("is-active", useTvAudio);
      heroRefs.tvAudioToggleBtn.title = useTvAudio
        ? "Зараз грає звук OP/ED — натисніть, щоб дивитись під звук етеру"
        : "Зараз грає звук етеру — натисніть, щоб увімкнути оригінальний звук OP/ED";
      heroRefs.tvAudioToggleBtn.replaceChildren(
        icon(useTvAudio ? "vol2" : "radio", "sm"),
        h("span", null, useTvAudio ? t.radio.tvAudioOwn : t.radio.tvAudioRadio),
      );

      const hasBothQ = Boolean(cur.tvVideo?.hq && cur.tvVideo?.mq);
      heroRefs.tvQualityToggleBtn.hidden = !hasBothQ;
      if (hasBothQ) {
        const activeQ = pickAvailableTvQuality(cur, heroTvQuality);
        heroRefs.tvQualityToggleBtn.textContent = activeQ === "hq" ? "720p" : "480p";
        heroRefs.tvQualityToggleBtn.title =
          activeQ === "hq" ? "Перемкнути якість на 480p" : "Перемкнути якість на 720p";
      }
    } else {
      heroRefs.tvAudioToggleBtn.hidden = true;
      heroRefs.tvQualityToggleBtn.hidden = true;
    }

    heroRefs.playBtnEl.title = listening ? t.radio.stop : t.radio.play;
    heroRefs.playBtnEl.setAttribute("aria-label", listening ? t.radio.stop : t.radio.play);
    heroRefs.playBtnEl.replaceChildren(
      icon(listening ? "stop" : "play", "sm"),
      h("span", { class: "hero-play-label" }, loading ? "Завантаження…" : listening ? t.radio.stop : t.radio.play),
    );

    const statusLabel =
      effectiveMode === "tv"
        ? heroTvAudioMode === "tv"
          ? t.radio.tvDuckedStatus
          : t.radio.tvBgLoopStatus
        : loading
        ? "Буферизація потоку…"
        : listening
        ? cur.audioSource === "local"
          ? "Прямий етер · Локальний файл"
          : "Прямий етер · YouTube Music"
        : effectiveMode === "video"
        ? t.radio.videoMutedHint
        : "Натисніть Play, щоб слухати етер";
    heroRefs.statusTextEl.textContent = statusLabel;

    heroRefs.muteBtnEl.replaceChildren(icon(volumeIconName(), "sm"));
    const volPct = Math.round((store.audio.muted ? 0 : store.audio.volume) * 100);
    if (document.activeElement !== heroRefs.volSliderEl) {
      heroRefs.volSliderEl.value = String(volPct);
    }
    syncSliderFill(heroRefs.volSliderEl);

    ensureVideoStream();
    ensureTvStream();
    updateProgressOnly();
  };

  const syncHeroView = () => {
    const cur = store.radio.current;
    if (!cur) {
      renderEmptyHero();
      return;
    }

    if (!heroMounted || !heroRefs) {
      heroRefs = createHeroShell();
      heroHost.replaceChildren(heroRefs.cardEl);
      heroMounted = true;
      heroPosterKey = "";
      heroMetaSignature = "";
    }

    const resolvedPoster = mediaUrl(cur.animePoster) || "";
    if (heroPosterKey !== resolvedPoster) {
      heroPosterKey = resolvedPoster;
      const safeCssUrl = resolvedPoster.replace(/["\\]/g, "\\$&");
      heroRefs.stageBgEl.style.backgroundImage = resolvedPoster ? `url("${safeCssUrl}")` : "none";
      const coverEl = createPosterEl(cur.animePoster, cur.animeTitle, "hero-cover-img");
      if (coverEl.tagName === "IMG") {
        coverEl.removeAttribute("loading");
        coverEl.setAttribute("fetchpriority", "high");
      }
      heroRefs.coverWrapEl.replaceChildren(coverEl);
    }

    const favOn = store.session.favoriteTrackIds?.has(cur.id) ? "1" : "0";
    const plOn = store.session.playlistTrackIds?.has(cur.id) ? "1" : "0";
    const metaSig = [
      cur.id,
      cur.title,
      cur.artistDisplay,
      cur.animeTitle,
      cur.typeLabel || "",
      cur.partTitle || "",
      cur.episode || "",
      cur.audioSource || "",
      cur.ytmVideoId || "",
      cur.ytmClipVideoId || "",
      cur.tvVideo?.hq ? "1" : "0",
      cur.tvVideo?.mq ? "1" : "0",
      cur.links?.youtubeMusic || "",
      cur.links?.spotify || "",
      cur.requestedBy || "",
      cur.target || "",
      cur.message || "",
      store.session.isAdmin ? "1" : "0",
      favOn,
      plOn,
    ].join("|");

    if (heroMetaSignature !== metaSig) {
      heroMetaSignature = metaSig;

      const ytmHref = getTrackYtmHref(cur);
      const topBadges = [];
      if (cur.typeLabel) {
        topBadges.push(h("span", { class: `hero-glass-chip ${typeChipClass(cur.type)}` }, cur.typeLabel));
      }
      if (cur.partTitle) {
        topBadges.push(h("span", { class: "hero-glass-chip" }, cur.partTitle));
      }
      if (cur.episode) {
        topBadges.push(h("span", { class: "hero-glass-chip" }, `Еп. ${cur.episode}`));
      }
      if (cur.audioSource === "local") {
        topBadges.push(h("span", { class: "hero-glass-chip" }, icon("fileMusic", "sm"), "Локальний"));
      }
      if (cur.links?.spotify) {
        topBadges.push(
          h(
            "a",
            {
              href: cur.links.spotify,
              target: "_blank",
              rel: "noopener noreferrer",
              class: "hero-ext-pill icon-only-pill",
              title: "Відкрити у Spotify",
              "aria-label": "Відкрити у Spotify",
            },
            icon("spotify", "sm"),
          ),
        );
      }
      if (ytmHref) {
        topBadges.push(
          h(
            "a",
            {
              href: ytmHref,
              target: "_blank",
              rel: "noopener noreferrer",
              class: "hero-ext-pill",
              title: "Відкрити у YouTube Music",
            },
            h("span", null, "YTM"),
            icon("open", "sm"),
          ),
        );
      }
      heroRefs.topRightLinksEl.replaceChildren(...topBadges);

      heroRefs.titleEl.textContent = cur.title || "";
      heroRefs.titleEl.title = cur.title || "";
      const artistNodes = renderArtistLinks(cur);
      heroRefs.artistWrapEl.replaceChildren(...(Array.isArray(artistNodes) ? artistNodes : [artistNodes]));
      if (cur.animeTitle) {
        heroRefs.animeWrapEl.hidden = false;
        heroRefs.animeWrapEl.replaceChildren(icon("library", "sm"), renderAnimeLink(cur.animeTitle));
      } else {
        heroRefs.animeWrapEl.hidden = true;
        heroRefs.animeWrapEl.replaceChildren();
      }

      heroRefs.videoCaptionTitleEl.textContent = cur.title || "";
      heroRefs.videoCaptionSubEl.textContent = [cur.artistDisplay, cur.animeTitle].filter(Boolean).join(" · ");

      const dedicationParts = [];
      if (cur.target) dedicationParts.push(`Для ${cur.target}`);
      if (cur.message) dedicationParts.push(cur.message);
      if (cur.requestedBy) {
        heroRefs.dedicationHostEl.hidden = false;
        heroRefs.dedicationHostEl.replaceChildren(
          h(
            "div",
            { class: "hero-dedication-pill" },
            icon("mail", "sm"),
            h("span", null, "Замовив "),
            createUserMentionEl(cur.requestedBy, cur.requestedByUsername),
            dedicationParts.length
              ? h("span", { class: "hero-dedication-note" }, ` — ${dedicationParts.join(" — ")}`)
              : null,
          ),
        );
      } else {
        heroRefs.dedicationHostEl.hidden = true;
        heroRefs.dedicationHostEl.replaceChildren();
      }

      const rightBtns = [
        h(
          "button",
          {
            type: "button",
            class: "btn",
            title: "Замовити трек у чергу",
            onclick: () => openSearchModal(),
          },
          icon("musicPlus", "sm"),
          h("span", { class: "hero-action-label" }, "Замовити"),
        ),
        createFavoriteButton(cur, { size: "md", withLabel: false, subtle: false }),
        createPlaylistAddButton(cur, { size: "md", withLabel: false, subtle: false }),
      ];
      if (store.session.isAdmin) {
        rightBtns.push(
          h(
            "button",
            {
              type: "button",
              class: "btn icon-only",
              title: t.radio.changeVersion,
              "aria-label": t.radio.changeVersion,
              onclick: () => openYtmVersionModal(cur, { initialTarget: heroMode === "video" ? "clip" : "audio" }),
            },
            icon("swap", "sm"),
          ),
        );
      }
      heroRefs.actionsRightEl.replaceChildren(...rightBtns);
    }

    syncHeroControls();
  };

  const renderHeader = () => {
    const cur = store.radio.current;
    const headActions = [
      h(
        "button",
        { type: "button", class: "btn", onclick: () => openChatModal() },
        icon("chat", "sm"),
        t.chat.openModal,
      ),
      h(
        "button",
        { type: "button", class: "btn accent cta", onclick: () => openSearchModal() },
        icon("musicPlus", "sm"),
        "Замовити трек",
      ),
    ];
    if (store.session.isAdmin) {
      const isPaused = Boolean(store.radio.broadcastPaused);
      if (isPaused) {
        headActions.push(
          h(
            "button",
            {
              type: "button",
              class: "btn accent",
              onclick: () => toggleBroadcast(true),
            },
            icon("play", "sm"),
            t.radio.resumeBroadcast,
          ),
        );
      } else {
        headActions.push(
          h(
            "button",
            {
              type: "button",
              class: "btn danger",
              onclick: () => toggleBroadcast(false),
            },
            icon("pause", "sm"),
            t.radio.pauseBroadcast,
          ),
        );
      }
      if (cur && !isPaused) {
        headActions.push(
          h(
            "button",
            {
              type: "button",
              class: "btn",
              onclick: async () => {
                try {
                  await apiRequest("/api/admin/radio/skip", { method: "POST" });
                } catch (err) {
                  showToast(err.message, "err");
                }
              },
            },
            icon("next", "sm"),
            t.radio.skipTrack,
          ),
        );
      }
    }

    headerHost.replaceChildren(
      h(
        "header",
        { class: "page-head" },
        h(
          "div",
          { class: "grow" },
          h("h1", null, "Прямий етер"),
          h("p", null, "Синхронізоване аніме-радіо з чергою замовлень та YouTube Music"),
        ),
        h("div", { class: "row-actions" }, ...headActions),
      ),
    );
  };

  const renderQueuePanel = () => {
    const queue = store.radio.queue || [];
    const recentReqs = store.radio.stats?.recentRequests || [];
    const clientHasVote = queue.some((item) => (item.votes || []).some((v) => v.isMine));

    let bodyEl;
    if (queueTab === "queue") {
      if (!queue.length) {
        const activePl = store.radio.activePlaylist;
        bodyEl = h(
          "div",
          { class: "empty" },
          icon(activePl?.id ? "playlist" : "queue"),
          store.radio.broadcastPaused
            ? h("p", null, t.radio.broadcastPausedQueueEmpty)
            : activePl?.id
            ? h(
                "p",
                null,
                "Черга порожня — грає плейлист ",
                h(
                  "a",
                  {
                    href: playlistRoute(activePl.id),
                    class: "anime-link",
                    onclick: (e) => {
                      e.preventDefault();
                      navigate(playlistRoute(activePl.id));
                    },
                  },
                  `«${activePl.title}»`,
                ),
                activePl.mode === "sequential" ? " (по порядку)" : " (випадково)",
              )
            : h("p", null, t.radio.queueEmpty),
        );
      } else {
        bodyEl = h(
          "div",
          { class: "queue-list" },
          ...queue.map((item) => {
            const isMine = (item.votes || []).some((v) => v.isMine);
            const voterNames = (item.votes || []).map((v) => `@${v.nick}`).join(", ");
            const dedParts = [];
            if (item.target) dedParts.push(`Для ${item.target}`);
            if (item.message) dedParts.push(item.message);

            let voteBtn = null;
            if (isMine) {
              voteBtn = h(
                "button",
                {
                  type: "button",
                  class: "btn sm voted",
                  title: "Зняти голос",
                  "aria-label": "Зняти голос",
                  onclick: () => wsUnvote(),
                },
                icon("minus", "sm"),
              );
            } else if (!clientHasVote) {
              voteBtn = h(
                "button",
                {
                  type: "button",
                  class: "btn sm",
                  title: "Підтримати в черзі",
                  "aria-label": "Підтримати в черзі",
                  onclick: () => handleSupportVote(item),
                },
                icon("add", "sm"),
              );
            }

            return h(
              "div",
              { class: "list-row" },
              createPosterEl(item.animePoster, item.animeTitle, "thumb poster"),
              h(
                "div",
                { class: "row-main" },
                h("strong", null, item.title),
                h("small", null, renderMetaLinks(item)),
                dedParts.length
                  ? h("div", { class: "queue-note" }, dedParts.join(" — "))
                  : h(
                      "small",
                      { title: `Голосували: ${voterNames}` },
                      createUserMentionEl(item.requestedBy, item.requestedByUsername),
                    ),
              ),
              h(
                "div",
                { class: "vote", title: `Голосували: ${voterNames}` },
                h("span", { class: "num mono" }, String(item.votesCount)),
                voteBtn,
              ),
            );
          }),
        );
      }
    } else {
      if (!recentReqs.length) {
        bodyEl = h("div", { class: "empty" }, icon("history"), h("p", null, t.radio.recentEmpty));
      } else {
        bodyEl = h(
          "div",
          { class: "queue-list" },
          ...recentReqs.map((r) => {
            const dedParts = [];
            if (r.target) dedParts.push(`Для ${r.target}`);
            if (r.message) dedParts.push(r.message);
            return h(
              "div",
              { class: "list-row" },
              h(
                "div",
                { class: "row-main" },
                h("strong", null, r.title),
                h("small", null, renderMetaLinks(r)),
                dedParts.length ? h("div", { class: "queue-note" }, dedParts.join(" — ")) : null,
              ),
              h(
                "div",
                { class: "side-meta" },
                createUserMentionEl(r.requestedBy, r.requestedByUsername),
                h("span", { class: "time" }, fmtRelativeTime(r.requestedAt)),
              ),
            );
          }),
        );
      }
    }

    queueHost.replaceChildren(
      h(
        "section",
        { class: "card" },
        h(
          "div",
          { class: "card-head" },
          h("h2", null, icon("queue"), "Черга етеру"),
          h(
            "div",
            { class: "selector-bar", role: "tablist" },
            h(
              "button",
              {
                type: "button",
                role: "tab",
                "aria-selected": String(queueTab === "queue"),
                onclick: () => {
                  queueTab = "queue";
                  renderQueuePanel();
                },
              },
              t.radio.tabQueue,
              h("span", { class: "count" }, String(queue.length)),
            ),
            h(
              "button",
              {
                type: "button",
                role: "tab",
                "aria-selected": String(queueTab === "recent"),
                onclick: () => {
                  queueTab = "recent";
                  renderQueuePanel();
                },
              },
              t.radio.tabRecent,
            ),
          ),
        ),
        bodyEl,
      ),
    );
  };

  const renderStatsStrip = () => {
    const animesCount = (store.catalog.animes || []).length;
    const tracksCount = (store.catalog.animes || []).reduce((sum, a) => sum + (a.tracks || []).length, 0);
    const totalReqs = Object.values(store.radio.stats?.trackRequestCounts || {}).reduce(
      (s, n) => s + Number(n || 0),
      0,
    );

    statsHost.replaceChildren(
      h(
        "div",
        { class: "stats-strip" },
        h(
          "div",
          { class: "card stat-tile" },
          h("span", { class: "stat-val" }, String(tracksCount)),
          h("span", { class: "stat-lbl" }, "Треків у каталозі"),
        ),
        h(
          "div",
          { class: "card stat-tile" },
          h("span", { class: "stat-val" }, String(animesCount)),
          h("span", { class: "stat-lbl" }, "Аніме у базі"),
        ),
        h(
          "div",
          { class: "card stat-tile", title: "Замовлення та підтримки голосами в черзі" },
          h("span", { class: "stat-val" }, String(totalReqs)),
          h("span", { class: "stat-lbl" }, "Голосів слухачів"),
        ),
      ),
    );
  };

  const renderLatestAnimes = () => {
    const animes = [...(store.catalog.animes || [])]
      .filter((anime) => anime.createdAt && Number.isFinite(Date.parse(anime.createdAt)))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || String(a.id).localeCompare(String(b.id)))
      .slice(0, 6);

    latestAnimesHost.replaceChildren(
      h("section", { class: "latest-animes" },
        h("div", { class: "latest-animes-head" }, h("h2", null, icon("library"), t.radio.latestAnimes)),
        animes.length
          ? h("div", { class: "latest-animes-grid" }, ...animes.map((anime) => {
              const title = anime.displayTitle || anime.title;
              const origTitle = getAnimeOriginalTitle(anime, getAnimeTitleLang());
              return renderAnimeLink(title, {
                className: "card latest-anime-card",
                label: [
                  createPosterEl(anime.poster, "", "latest-anime-poster"),
                  h("span", { class: "latest-anime-info" },
                    h("strong", { class: "latest-anime-title" }, title),
                    origTitle && origTitle !== title
                      ? h("span", { class: "latest-anime-original" }, origTitle) : null,
                    h("span", { class: "latest-anime-meta" },
                      [anime.year, `Треків: ${(anime.tracks || []).length}`].filter(Boolean).join(" · ")),
                    h("span", { class: "latest-anime-action" }, "Відкрити в каталозі →"),
                  ),
                ],
              });
            }))
          : h("div", { class: "empty" }, h("p", null,
              store.catalog.loaded ? t.radio.latestAnimesEmpty : t.radio.latestAnimesLoading)),
      ),
    );
  };

  const renderRecentPlays = () => {
    const curId = store.radio.current?.id;
    const plays = (store.radio.stats?.recentPlays || [])
      .filter((p, idx) => !(idx === 0 && curId && p.trackId === curId))
      .slice(0, 8);

    recentHost.replaceChildren(
      h(
        "section",
        { class: "card" },
        h("div", { class: "card-head" }, h("h2", null, icon("history"), t.radio.recentlyPlayed)),
        plays.length
          ? h(
              "div",
              { class: "activity-list" },
              ...plays.map((p) =>
                h(
                  "div",
                  { class: "list-row" },
                  createPosterEl(p.animePoster, p.animeTitle, "thumb poster"),
                  h(
                    "div",
                    { class: "row-main" },
                    h("strong", { title: p.title }, p.title),
                    h("small", { title: `${p.artist} · ${p.animeTitle}` }, renderMetaLinks(p)),
                  ),
                  h(
                    "div",
                    { class: "side-meta" },
                    p.requestedBy
                      ? createUserMentionEl(p.requestedBy, p.requestedByUsername)
                      : h("span", null, t.radio.randomTag),
                    h("span", { class: "time" }, fmtRelativeTime(p.playedAt)),
                  ),
                ),
              ),
            )
          : h("div", { class: "empty" }, icon("history"), h("p", null, "Історія відтворень поки порожня")),
      ),
    );
  };

  const renderAll = () => {
    renderHeader();
    syncHeroView();
    renderQueuePanel();
    renderStatsStrip();
    renderLatestAnimes();
    renderRecentPlays();
  };

  const onRadioChange = () => {
    renderHeader();
    syncHeroView();
    renderQueuePanel();
    renderStatsStrip();
    renderRecentPlays();
  };

  const onSessionChange = () => {
    renderHeader();
    syncHeroView();
    renderRecentPlays();
  };

  const unsubs = [
    subscribe("radio", onRadioChange),
    subscribe("audio", syncHeroControls),
    subscribe("catalog", () => { renderStatsStrip(); renderLatestAnimes(); }),
    subscribe("session", onSessionChange),
    subscribe("favorites", syncHeroView),
    subscribe("playlists", () => {
      syncHeroView();
      renderRecentPlays();
    }),
    subscribe("progress", updateProgressOnly),
    onThemeChange((info) => {
      if (info?.changed === "animeTitleLang") renderLatestAnimes();
    }),
  ];

  renderAll();

  return () => {
    destroyed = true;
    unsubs.forEach((fn) => fn());
    videoEl.removeEventListener("loadedmetadata", onVideoMetadata);
    videoEl.removeEventListener("canplay", onVideoCanPlay);
    videoEl.removeEventListener("waiting", onVideoWaiting);
    videoEl.removeEventListener("playing", onVideoPlaying);
    videoEl.removeEventListener("error", onVideoError);
    tvVideoEl.removeEventListener("loadedmetadata", onTvReady);
    tvVideoEl.removeEventListener("canplay", onTvReady);
    tvVideoEl.removeEventListener("waiting", onTvWaiting);
    tvVideoEl.removeEventListener("playing", onTvPlaying);
    tvVideoEl.removeEventListener("ended", onTvEnded);
    tvVideoEl.removeEventListener("error", onTvError);
    audioEls.forEach((el) => {
      el.removeEventListener("playing", onAudioSyncEvent);
      el.removeEventListener("seeked", onAudioSyncEvent);
    });
    stopVideoStream();
    stopTvStream();
  };
}
