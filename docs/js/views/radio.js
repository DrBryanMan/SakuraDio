/** Radio view (/): Ambient Stage Hero Player (Song/Video switch) + Queue/Recent + Stats + History. */

import { mediaUrl } from "../core/config.js";
import { getAnimeOriginalTitle } from "../core/catalog-logic.js";
import { getAnimeTitleLang, getAccentHue, getEffectiveScheme, onThemeChange } from "../core/theme.js";
import { createPosterEl, fmtDuration, fmtRelativeTime, h, icon, syncSliderFill } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import {
  getActivePlaybackTrack,
  getDisplayNick,
  isPersonalStreamActive,
  store,
  subscribe,
} from "../core/store.js";
import { apiRequest, setBroadcastPausedApi } from "../core/api.js";
import {
  attachSeekScrub,
  computeLiveElapsedSec,
  cyclePersonalRepeat,
  getAudioElement,
  getAudioElements,
  personalNext,
  personalPrev,
  seekPersonal,
  setAudioDucking,
  setVolume,
  switchStream,
  toggleListening,
  toggleMute,
  togglePersonalShuffle,
} from "../core/audio.js";
import { wsRequestTrack, wsToggleVoteSkip, wsUnvote } from "../core/ws.js";
import { navigate, playlistRoute, profileRoute, routeHref } from "../core/router.js";
import { PARTNERS_LIST, TELEGRAM_CHANNEL_URL } from "../core/partners-data.js";
import { hikkaIcon } from "../components/hikka-icon.js";
import { createFavoriteButton, createUserMentionEl, openAuthDialog } from "../components/auth-dialog.js";
import { createPlaylistAddButton } from "../components/playlist-picker.js";
import { createTrackReviewButtons, reportRoute } from "../components/track-review.js";
import {
  hasTrackTvVideo,
  loadPreferredTvQuality,
  pickAvailableTvQuality,
  resolveTvVideoUrl,
  savePreferredTvQuality,
} from "../components/tv-video-modal.js";
import { createRandomFavoriteButton } from "../components/random-favorite.js";
import { openSearchModal } from "../components/search-modal.js";
import { openChatModal } from "../components/chat-modal.js";
import { chooseQueueVote, openOrderDialog } from "../components/order-dialog.js";
import { openYtmVersionModal } from "../components/ytm-version-modal.js";
import { renderAnimeLink, renderArtistLinks, renderMetaLinks } from "../components/anime-cards.js";
import {
  createViewModeSwitcher,
  loadViewMode,
  saveViewMode,
} from "../components/view-mode-switcher.js";
import { showToast } from "../components/toast.js";
import { createHeroHolidayStageEl } from "../components/holiday.js";

const LS_HERO_MODE = "sakuradio:hero-mode";
const LS_HERO_TV_AUDIO = "sakuradio:hero-tv-audio";
const LS_LATEST_ANIMES_VIEW_MODE = "sakuradio:latest-animes-view-mode";
const LS_HOME_FEATURES_MODE = "sakuradio:home-features-mode";
const LS_DISMISS_BROKEN_NOTICE = "sakuradio:dismiss-broken-notice:v1";
const HERO_TV_DUCK_TOKEN = "hero-tv-video";

function isBrokenNoticeDismissed() {
  try {
    return localStorage.getItem(LS_DISMISS_BROKEN_NOTICE) === "1";
  } catch {
    return false;
  }
}

function dismissBrokenNotice() {
  try {
    localStorage.setItem(LS_DISMISS_BROKEN_NOTICE, "1");
  } catch {}
}

function loadHomeFeaturesMode() {
  try {
    return localStorage.getItem(LS_HOME_FEATURES_MODE) === "compact" ? "compact" : "cards";
  } catch {
    return "cards";
  }
}

function saveHomeFeaturesMode(mode) {
  try {
    localStorage.setItem(LS_HOME_FEATURES_MODE, mode === "compact" ? "compact" : "cards");
  } catch {}
}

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
  let activityTab = "queue"; // queue | requests | history
  let heroMode = loadHeroMode(); // song | video | tv
  let heroTvAudioMode = loadHeroTvAudioMode(); // tv (original OP/ED sound, ducks radio) | radio (muted loop under radio)
  let heroTvQuality = loadPreferredTvQuality(); // hq | mq
  let latestAnimesViewMode = loadViewMode(LS_LATEST_ANIMES_VIEW_MODE, "compact");
  let featuresViewMode = loadHomeFeaturesMode(); // cards (F1) | compact (F4)
  let featuresExpanded = false;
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
  const featuresHost = h("div");
  const chatCommunityHost = h("div");
  const activityHost = h("div");
  const latestAnimesHost = h("div");
  const partnersHost = h("div");
  const statsHost = h("div");

  container.replaceChildren(
    headerHost,
    h(
      "div",
      { class: "radio-grid" },
      h("div", { class: "radio-main" }, heroHost, featuresHost),
      h("div", { class: "radio-side" }, chatCommunityHost, activityHost),
    ),
    latestAnimesHost,
    partnersHost,
    statsHost,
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
    const cur = getActivePlaybackTrack();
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
    const cur = getActivePlaybackTrack();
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
    const cur = getActivePlaybackTrack();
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
    const cur = getActivePlaybackTrack();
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
    const cur = getActivePlaybackTrack();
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
    const cur = getActivePlaybackTrack();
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
    const cur = getActivePlaybackTrack();
    if (heroRefs && !heroRefs.progressScrub?.isScrubbing()) {
      const pct =
        cur && store.audio.duration > 0
          ? Math.min(100, Math.max(0, (store.audio.elapsed / store.audio.duration) * 100))
          : 0;
      heroRefs.progressFillEl.style.width = `${pct.toFixed(2)}%`;
      heroRefs.progressKnobEl.style.left = `${pct.toFixed(2)}%`;
      heroRefs.elapsedEl.textContent = cur ? fmtDuration(store.audio.elapsed) : "0:00";
      heroRefs.durationEl.textContent = cur ? fmtDuration(store.audio.duration) : "0:00";
      syncVoteSkipCountdown();
    }
    syncVideoClock(false);
  };

  const syncVoteSkipCountdown = () => {
    const btn = heroRefs?.voteSkipBtnEl;
    const vs = store.radio.voteSkip;
    if (!btn || !vs || !vs._receivedAt) return;
    if (vs.reason !== "too_early" && vs.reason !== "cooldown" && vs.reason !== "solo_cooldown") return;
    const baseRem = vs.reason === "solo_cooldown" ? Number(vs.soloCooldownRemaining || 0) : Number(vs.cooldownRemaining || 0);
    const rem = Math.max(0, Math.ceil(baseRem - (Date.now() - vs._receivedAt) / 1000));
    const lbl = heroRefs.voteSkipLabelEl;
    if (rem <= 0) {
      btn.disabled = false;
      btn.classList.toggle("icon-only", !vs.isSolo && !(vs.votesCount > 0));
      if (lbl) {
        if (vs.isSolo && vs.soloRemaining != null) {
          lbl.textContent = `${vs.soloRemaining}/${vs.soloMaxPerHour || 3}`;
        } else {
          lbl.textContent = vs.votesCount > 0 ? `${vs.votesCount}/${vs.required}` : "";
        }
      }
      btn.title = vs.isSolo && vs.soloRemaining != null
        ? `Соло-пропуск (залишилось ${vs.soloRemaining} з ${vs.soloMaxPerHour || 3} за годину)`
        : `Проголосувати за пропуск (${vs.votesCount}/${vs.required} голосів)`;
      btn.setAttribute("aria-label", btn.title);
      return;
    }
    btn.disabled = true;
    if (lbl) {
      if (vs.reason === "too_early") {
        lbl.textContent = `${rem}с`;
      } else {
        const m = Math.floor(rem / 60);
        const s = String(rem % 60).padStart(2, "0");
        lbl.textContent = `${m}:${s}`;
      }
    }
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
      createHeroHolidayStageEl(),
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
      {
        class: "hero-progress-bar",
        "aria-hidden": "true",
      },
      progressFillEl,
      progressKnobEl,
    );
    const progressScrub = attachSeekScrub(progressBarEl, {
      canSeek: () => isPersonalStreamActive() && Boolean(getActivePlaybackTrack()),
      getDuration: () => Number(store.audio.duration || 0),
      onPreview: (ratio, dur) => {
        const pct = (ratio * 100).toFixed(2);
        progressFillEl.style.width = `${pct}%`;
        progressKnobEl.style.left = `${pct}%`;
        elapsedEl.textContent = fmtDuration(ratio * dur);
        durationEl.textContent = fmtDuration(dur);
      },
      onCommit: (ratio, dur) => seekPersonal(ratio * dur),
      onCancel: () => updateProgressOnly(),
    });

    const personalTransportEl = h("div", { class: "hero-personal-transport", hidden: true });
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
          personalTransportEl,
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
      progressBarEl,
      progressFillEl,
      progressKnobEl,
      progressScrub,
      playBtnEl,
      personalTransportEl,
      statusTextEl,
      actionsRightEl,
      muteBtnEl,
      volSliderEl,
    };
  };

  const renderEmptyHero = () => {
    heroRefs?.progressScrub?.destroy();
    heroMounted = false;
    heroRefs = null;
    heroPosterKey = "";
    heroMetaSignature = "";
    stopVideoStream();
    stopTvStream();

    if (isPersonalStreamActive()) {
      heroHost.replaceChildren(
        h(
          "section",
          { class: "card hero-card hero-empty-card" },
          h(
            "div",
            { class: "empty" },
            icon("music"),
            h("h2", null, "Особистий потік порожній"),
            h("p", null, "Запустіть будь-який плейлист або оберіть OST у каталозі — слухайте свій вайб без черг і кулдаунів."),
            h(
              "div",
              { class: "row-actions" },
              h(
                "button",
                { type: "button", class: "btn accent", onclick: () => navigate("/playlists") },
                icon("playlist", "sm"),
                "Відкрити плейлисти",
              ),
              h(
                "button",
                { type: "button", class: "btn", onclick: () => navigate("/catalog") },
                icon("library", "sm"),
                "Відкрити каталог",
              ),
              h(
                "button",
                { type: "button", class: "btn subtle", onclick: () => switchStream("live") },
                icon("radio", "sm"),
                "Повернутись до етеру",
              ),
            ),
          ),
        ),
      );
      return;
    }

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
    const isPersonal = isPersonalStreamActive();
    const cur = getActivePlaybackTrack();
    if (!cur) return;

    const listening = isPersonal ? Boolean(store.personal.playing) : Boolean(store.audio.listening);
    const loading = isPersonal ? Boolean(store.personal.loading) : Boolean(store.audio.loading);
    const canVideo = hasTrackVideo(cur);
    const canTv = hasTrackTvVideo(cur);
    const effectiveMode =
      heroMode === "tv" && canTv ? "tv" : heroMode === "video" && canVideo ? "video" : "song";

    heroRefs.cardEl.classList.toggle("is-listening", listening);
    heroRefs.cardEl.classList.toggle("is-loading", loading);
    heroRefs.cardEl.classList.toggle("is-video-mode", effectiveMode !== "song");
    heroRefs.cardEl.classList.toggle("is-personal-mode", isPersonal);
    heroRefs.progressBarEl.classList.toggle("is-seekable", isPersonal);
    heroRefs.progressBarEl.title = isPersonal ? "Натисніть або перетягніть, щоб перемотати трек" : "";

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

    const playActionLabel = isPersonal
      ? listening
        ? "Пауза"
        : "Відтворити"
      : listening
      ? t.radio.stop
      : t.radio.play;
    heroRefs.playBtnEl.title = playActionLabel;
    heroRefs.playBtnEl.setAttribute("aria-label", playActionLabel);
    heroRefs.playBtnEl.replaceChildren(
      icon(listening ? (isPersonal ? "pause" : "stop") : "play", "sm"),
      h("span", { class: "hero-play-label" }, loading ? "Завантаження…" : playActionLabel),
    );

    if (isPersonal) {
      const pLen = store.personal.tracks?.length || 0;
      const repeatLabel =
        store.personal.repeat === "one"
          ? "Повтор: один трек"
          : store.personal.repeat === "all"
          ? "Повтор: увесь список"
          : "Повтор вимкнено";
      heroRefs.personalTransportEl.hidden = false;
      heroRefs.personalTransportEl.replaceChildren(
        h(
          "button",
          {
            type: "button",
            class: "btn subtle icon-only",
            title: "Попередній трек",
            "aria-label": "Попередній трек",
            disabled: pLen === 0,
            onclick: () => personalPrev(),
          },
          icon("prev", "sm"),
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn subtle icon-only",
            title: "Наступний трек",
            "aria-label": "Наступний трек",
            disabled: pLen === 0,
            onclick: () => personalNext({ manual: true }),
          },
          icon("next", "sm"),
        ),
        h(
          "button",
          {
            type: "button",
            class: `btn subtle icon-only${store.personal.shuffle ? " is-active" : ""}`,
            "aria-pressed": String(store.personal.shuffle),
            title: store.personal.shuffle ? "Перемішування увімкнено" : "Увімкнути перемішування",
            "aria-label": "Перемішування",
            disabled: pLen < 2,
            onclick: () => togglePersonalShuffle(),
          },
          icon("shuffle", "sm"),
        ),
        h(
          "button",
          {
            type: "button",
            class: `btn subtle icon-only${store.personal.repeat !== "off" ? " is-active" : ""}`,
            "aria-pressed": String(store.personal.repeat !== "off"),
            title: repeatLabel,
            "aria-label": repeatLabel,
            disabled: pLen === 0,
            onclick: () => cyclePersonalRepeat(),
          },
          icon(store.personal.repeat === "one" ? "repeatOne" : "repeat", "sm"),
        ),
      );
    } else {
      heroRefs.personalTransportEl.hidden = true;
      heroRefs.personalTransportEl.replaceChildren();
    }

    const statusLabel =
      effectiveMode === "tv"
        ? heroTvAudioMode === "tv"
          ? t.radio.tvDuckedStatus
          : t.radio.tvBgLoopStatus
        : loading
        ? "Буферизація потоку…"
        : isPersonal
        ? store.personal.source?.title
          ? `Особистий потік · ${store.personal.source.title} (${store.personal.currentIndex + 1}/${store.personal.tracks.length})`
          : `Особистий потік (${store.personal.currentIndex + 1}/${store.personal.tracks.length})`
        : listening
        ? cur.audioSource === "local"
          ? "Прямий етер · Локальний файл"
          : cur.audioSource === "anisongdb"
          ? "Прямий етер · TV-size (AniSongDB)"
          : cur.audioSource === "ytm"
          ? "Прямий етер · YouTube Music"
          : "Прямий етер"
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
    const isPersonal = isPersonalStreamActive();
    const cur = getActivePlaybackTrack();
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
      isPersonal ? "P" : "L",
      store.personal.source?.id || "",
      store.personal.source?.title || "",
      cur.id,
      cur.title,
      cur.artistDisplay,
      cur.animeTitle,
      cur.typeLabel || "",
      cur.partTitle || "",
      cur.episode || "",
      cur.audioSource || "",
      cur.reviewVersion || "",
      cur.verified,
      cur.alternatePlayback,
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
      } else if (cur.audioSource === "anisongdb") {
        topBadges.push(h("span", { class: "hero-glass-chip" }, "TV-size"));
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
              class: "hero-ext-pill is-ytm",
              title: "Відкрити у YouTube Music",
              "aria-label": "Відкрити у YouTube Music",
            },
            icon("ytm", "sm"),
            h("span", { class: "hero-ext-label" }, "YTM"),
            h("span", { class: "hero-ext-open", "aria-hidden": "true" }, icon("open", "sm")),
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
      if (isPersonal) {
        const src = store.personal.source;
        heroRefs.dedicationHostEl.hidden = false;
        heroRefs.dedicationHostEl.replaceChildren(
          h(
            "div",
            { class: "hero-dedication-pill" },
            icon("music", "sm"),
            h("span", null, "Особистий потік"),
            src?.type === "playlist" && src?.id
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn subtle sm",
                    style: { padding: "2px 8px", minHeight: "22px" },
                    onclick: () => navigate(playlistRoute(src.id)),
                  },
                  src.title,
                )
              : null,
          ),
        );
      } else if (cur.requestedBy) {
        heroRefs.dedicationHostEl.hidden = false;
        heroRefs.dedicationHostEl.replaceChildren(
          h(
            "div",
            { class: "hero-dedication-pill is-order" },
            icon("mail", "sm"),
            h("span", null, "Замовив "),
            createUserMentionEl(cur.requestedBy, cur.requestedByUsername),
            dedicationParts.length
              ? h("span", { class: "hero-dedication-note" }, ` — ${dedicationParts.join(" — ")}`)
              : null,
          ),
        );
      } else if (cur.pickReason?.label && store.radio.smartMix?.showReason !== false) {
        heroRefs.dedicationHostEl.hidden = false;
        heroRefs.dedicationHostEl.replaceChildren(
          h(
            "div",
            {
              class: `hero-dedication-pill is-smart-mix${cur.pickReason.night ? " is-night" : ""}`,
              title: "Трек підібрано автоматично на основі вподобань слухачів онлайн",
            },
            icon(cur.pickReason.night ? "moon" : "sparkle", "sm"),
            h("span", null, cur.pickReason.label),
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
        ...createTrackReviewButtons(cur),
      ];
      const vs = store.radio.voteSkip;
      if (
        !store.radio.broadcastPaused &&
        vs?.enabled &&
        !vs.isOrderProtected &&
        vs.trackId === cur.id &&
        vs.reason !== "too_late"
      ) {
        const isGuest = vs.reason === "auth_required";
        const isVoted = Boolean(vs.isMine);
        let vsLabel = "";
        let vsTitle = "Проголосувати за пропуск треку";
        let vsDisabled = false;
        if (isVoted) {
          vsLabel = vs.required > 0 ? `${vs.votesCount}/${vs.required}` : "Зняти";
          vsTitle = `Ви проголосували за пропуск (${vs.votesCount}/${vs.required}). Натисніть, щоб скасувати.`;
        } else if (isGuest) {
          vsLabel = vs.votesCount > 0 ? `${vs.votesCount}/${vs.required}` : "";
          vsTitle = "Увійдіть в акаунт, щоб голосувати за пропуск треку";
        } else if (vs.reason === "too_early") {
          vsLabel = vs.cooldownRemaining > 0 ? `${vs.cooldownRemaining}с` : "";
          vsTitle = `Дайте треку пограти ще ${vs.cooldownRemaining} с перед голосуванням за пропуск`;
          vsDisabled = true;
        } else if (vs.reason === "cooldown") {
          const m = Math.floor((vs.cooldownRemaining || 0) / 60);
          const s = String((vs.cooldownRemaining || 0) % 60).padStart(2, "0");
          vsLabel = `${m}:${s}`;
          vsTitle = `Наступне голосування за пропуск доступне через ${m}:${s}`;
          vsDisabled = true;
        } else if (vs.reason === "solo_limit") {
          vsLabel = `0/${vs.soloMaxPerHour || 3}`;
          vsTitle = `Вичерпано ліміт соло-пропусків (${vs.soloMaxPerHour || 3} на годину)`;
          vsDisabled = true;
        } else if (vs.reason === "solo_cooldown") {
          const m = Math.floor((vs.soloCooldownRemaining || 0) / 60);
          const s = String((vs.soloCooldownRemaining || 0) % 60).padStart(2, "0");
          vsLabel = `${m}:${s}`;
          vsTitle = `Наступний соло-пропуск буде доступний через ${m}:${s}`;
          vsDisabled = true;
        } else if (vs.reason === "solo_disabled") {
          vsTitle = "Для пропуску потрібно щонайменше 2 слухачі онлайн";
          vsDisabled = true;
        } else if (vs.reason === "not_listening") {
          vsTitle = "Увімкніть відтворення етеру, щоб голосувати за пропуск";
          vsDisabled = true;
        } else if (vs.isSolo && vs.soloRemaining != null) {
          vsLabel = `${vs.soloRemaining}/${vs.soloMaxPerHour || 3}`;
          vsTitle = `Соло-пропуск (залишилось ${vs.soloRemaining} з ${vs.soloMaxPerHour || 3} за годину)`;
        } else if (vs.required > 0) {
          vsLabel = vs.votesCount > 0 ? `${vs.votesCount}/${vs.required}` : "";
          vsTitle = `Проголосувати за пропуск (${vs.votesCount}/${vs.required} голосів)`;
        }
        const vsLabelEl = vsLabel ? h("span", { class: "voteskip-label" }, vsLabel) : h("span", { class: "voteskip-label" });
        const vsBtnEl = h(
          "button",
          {
            type: "button",
            class: `btn voteskip-btn${isVoted ? " voted" : ""}${vsLabel ? "" : " icon-only"}`,
            title: vsTitle,
            "aria-label": vsTitle,
            "aria-pressed": isVoted ? "true" : "false",
            disabled: vsDisabled,
            onclick: () => {
              if (isGuest) {
                openAuthDialog({
                  initialTab: "login",
                  reason: "Увійдіть в акаунт, щоб голосувати за пропуск треку в авто-етері.",
                });
                return;
              }
              wsToggleVoteSkip();
            },
          },
          icon("next", "sm"),
          vsLabelEl,
        );
        heroRefs.voteSkipBtnEl = vsBtnEl;
        heroRefs.voteSkipLabelEl = vsLabelEl;
        rightBtns.push(vsBtnEl);
      } else {
        heroRefs.voteSkipBtnEl = null;
        heroRefs.voteSkipLabelEl = null;
      }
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
        { type: "button", class: "btn accent cta", onclick: () => openSearchModal() },
        icon("musicPlus", "sm"),
        "Замовити трек",
      ),
      createRandomFavoriteButton(),
    ];
    if (store.session.isAdmin) {
      const isPaused = Boolean(store.radio.broadcastPaused);
      if (isPaused) {
        headActions.push(
          h(
            "button",
            {
              type: "button",
              class: "btn accent icon-only",
              title: t.radio.resumeBroadcast,
              "aria-label": t.radio.resumeBroadcast,
              onclick: () => toggleBroadcast(true),
            },
            icon("play", "sm"),
          ),
        );
      } else {
        headActions.push(
          h(
            "button",
            {
              type: "button",
              class: "btn danger icon-only",
              title: t.radio.pauseBroadcast,
              "aria-label": t.radio.pauseBroadcast,
              onclick: () => toggleBroadcast(false),
            },
            icon("pause", "sm"),
          ),
        );
      }
      if (cur && !isPaused) {
        headActions.push(
          h(
            "button",
            {
              type: "button",
              class: "btn icon-only",
              title: t.radio.skipTrack,
              "aria-label": t.radio.skipTrack,
              onclick: async () => {
                try {
                  await apiRequest("/api/admin/radio/skip", { method: "POST" });
                } catch (err) {
                  showToast(err.message, "err");
                }
              },
            },
            icon("next", "sm"),
          ),
        );
      }
    }

    const nm = store.radio.nightMode;
    let nightBanner = null;
    if (nm?.enabled && nm?.isNight) {
      const startStr = `${String(nm.startHour ?? 23).padStart(2, "0")}:00`;
      const endStr = `${String(nm.endHour ?? 7).padStart(2, "0")}:00`;
      let phaseDesc = "";
      if (nm.phase === "deep_night") {
        phaseDesc = `Тиха ніч — хардкор і драйв на паузі до ${nm.deepNightUntil || "06:00"}, щоб не розбудити слухачів`;
      } else if (nm.phase === "transition_start") {
        phaseDesc = `Сутінки — Авто-DJ уже грає спокійні треки, гучні замовлення ще дозволені з попередженням`;
      } else if (nm.phase === "transition_end") {
        phaseDesc = `Світанок — етер поступово прокидається, гучні замовлення з ранковим попередженням`;
      }
      nightBanner = h(
        "div",
        { class: `night-mode-banner is-${nm.phase}` },
        h("span", { class: "night-mode-banner-title" }, icon(nm.phase === "transition_end" ? "sunrise" : "moon", "sm"), ` Нічний етер (${startStr}–${endStr})`),
        h("span", { class: "night-mode-banner-sub" }, phaseDesc),
      );
    }

    const brokenNotice = isBrokenNoticeDismissed()
      ? null
      : h(
          "div",
          { class: "home-broken-notice", role: "note" },
          h("span", { class: "home-broken-notice-icon", "aria-hidden": "true" }, icon("info", "sm")),
          h(
            "div",
            { class: "home-broken-notice-text" },
            h("strong", null, "Обережно: іноді в етері трапляється музична рулетка"),
            h(
              "span",
              null,
              "Якщо замість потрібного OST грає інша пісня, натисніть кнопку скарги в плеєрі. Можна описати помилку або додати посилання на правильний трек.",
            ),
          ),
          h(
            "div",
            { class: "home-broken-notice-actions" },
            h(
              "button",
              {
                type: "button",
                class: "btn sm accent",
                onclick: () => navigate(reportRoute(getActivePlaybackTrack())),
              },
              icon("requests", "sm"),
              "Поскаржитися на трек",
            ),
            h(
              "button",
              {
                type: "button",
                class: "btn subtle sm icon-only",
                title: "Приховати підказку",
                "aria-label": "Приховати підказку",
                onclick: () => {
                  dismissBrokenNotice();
                  renderHeader();
                },
              },
              icon("x", "sm"),
            ),
          ),
        );

    headerHost.replaceChildren(
      ...[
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
        nightBanner,
        brokenNotice,
      ].filter(Boolean),
    );
  };

  const HOME_FEATURES = [
    {
      id: "premium",
      title: "Підписка sakuradio. Premium",
      compactTitle: "Premium & Візуалізатори",
      subtitle: "3 рівні · Сакура, Півонія, Лотос",
      compactDesc: "14 візуалізаторів, свій колір та особистий потік",
      desc: "Відкрий 14 аудіо-візуалізаторів, власний акцент-колір інтерфейсу та особистий аудіопотік для плейлистів незалежно від етеру.",
      chips: ["14 візуалізаторів", "Особистий потік", "Свій колір"],
      badge: "Premium",
      badgeAccent: true,
      hint: "Доступно за бали активності",
      cta: "Детальніше",
      ctaAccent: true,
      route: "/premium",
      iconClass: "is-accent",
      renderIcon: () => icon("star"),
    },
    {
      id: "widgets",
      title: "Віджети для сайтів та OBS",
      compactTitle: "Віджети для сайтів & OBS",
      subtitle: "Вбудовуваний плеєр за 1 хвилину",
      compactDesc: "8 стилів iframe-плеєра та прозорий OBS-оверлей",
      desc: "Додай живий плеєр sakuradio. на свій аніме-сайт, форум чи стрім в OBS. 8 стилів, світла/темна тема та прозорий фон.",
      chips: ["iframe код", "OBS Browser Source", "Безкоштовно"],
      badge: "Embed",
      badgeAccent: false,
      hint: "Конструктор у розділі «Віджети»",
      cta: "Налаштувати",
      ctaAccent: false,
      route: "/share",
      iconClass: "is-cyan",
      renderIcon: () => icon("widget"),
    },
    {
      id: "playlists",
      title: "Плейлисти спільноти",
      compactTitle: "Плейлисти спільноти",
      subtitle: "Офіційні та користувацькі добірки",
      compactDesc: "Збирай улюблені OP/ED та ділись добірками в чаті",
      desc: "Створюй власні тематичні плейлисти, зберігай добірки інших слухачів, вподобуй найкращі та слухай їх в особистому потоці.",
      chips: ["Свої добірки", "Тематичний етер", "Колажі"],
      badge: "Музика",
      badgeAccent: false,
      hint: "Синхронізується з профілем",
      cta: "До плейлистів",
      ctaAccent: false,
      route: "/playlists",
      iconClass: "is-gold",
      renderIcon: () => icon("playlist"),
    },
    {
      id: "hikka",
      title: "Hikka & Таблиця лідерів",
      compactTitle: "Hikka & Таблиця лідерів",
      subtitle: "Швидкий вхід і система пелюсток",
      compactDesc: "Авторизація Hikka, бали за етер і топ слухачів",
      desc: "Прив’язуй акаунт Hikka в один клік, отримуй пелюстки за прослуховування й замовлення та змагайся за місце у рейтингу.",
      chips: ["Hikka OAuth", "Пелюстки", "Рейтинг"],
      badge: "Спільнота",
      badgeAccent: false,
      hint: "Бонус за прив’язку Hikka",
      cta: "Учасники",
      ctaAccent: false,
      route: "/users",
      iconClass: "is-favicon",
      renderIcon: () => hikkaIcon(),
    },
    {
      id: "orders",
      title: "Замовлення та бусти в черзі",
      compactTitle: "Замовлення та бусти черги",
      subtitle: "Керуй етером разом зі спільнотою",
      compactDesc: "Замовляй OP/ED/OST із присвятою та піднімай у черзі",
      desc: "Обирай треки з каталогу аніме, додавай персональні присвяти в етер та голосуй за треки інших слухачів у спільній черзі.",
      chips: ["Присвяти", "Голосування", "Каталог"],
      badge: "Етер",
      badgeAccent: false,
      hint: "Миттєво потрапляє в чергу",
      cta: "Відкрити каталог",
      ctaAccent: false,
      route: "/catalog",
      iconClass: "is-accent",
      renderIcon: () => icon("orderTrack"),
    },
    {
      id: "chat-tv",
      title: "Живий чат та TV-size відео",
      compactTitle: "Живий чат та TV-відео",
      subtitle: "Спілкування й перегляд опенінгів",
      compactDesc: "Чат зі згадками @user та перегляд TV OP/ED у плеєрі",
      desc: "Обговорюй треки наживо у чаті з підтримкою @згадок та перемикай плеєр у режим TV-size відео опенінгів і ендінгів.",
      chips: ["Живий чат", "TV OP/ED", "Синхронізація"],
      badge: "Live",
      badgeAccent: false,
      hint: "Працює на ПК і мобільних",
      cta: "Відкрити чат",
      ctaAccent: false,
      route: "/chat",
      iconClass: "is-neutral",
      renderIcon: () => icon("chat"),
    },
  ];

  const renderFeaturesPanel = () => {
    const modeSwitcher = h(
      "div",
      { class: "segmented view-mode-switcher", role: "radiogroup", "aria-label": "Вигляд блоку можливостей" },
      h(
        "button",
        {
          type: "button",
          role: "radio",
          class: "view-mode-btn",
          "aria-checked": String(featuresViewMode === "cards"),
          "aria-label": "Детальний огляд",
          title: "Детальний огляд",
          onclick: () => {
            if (featuresViewMode === "cards") return;
            featuresViewMode = "cards";
            saveHomeFeaturesMode("cards");
            renderFeaturesPanel();
          },
        },
        icon("viewGrid", "sm"),
      ),
      h(
        "button",
        {
          type: "button",
          role: "radio",
          class: "view-mode-btn",
          "aria-checked": String(featuresViewMode === "compact"),
          "aria-label": "Компактна сітка",
          title: "Компактна сітка",
          onclick: () => {
            if (featuresViewMode === "compact") return;
            featuresViewMode = "compact";
            saveHomeFeaturesMode("compact");
            renderFeaturesPanel();
          },
        },
        icon("viewCompact", "sm"),
      ),
    );

    const openRoute = (path) => (e) => {
      e.preventDefault();
      navigate(path);
    };

    const collapsedLimit = featuresViewMode === "compact" ? 4 : 2;
    const visibleItems = featuresExpanded ? HOME_FEATURES : HOME_FEATURES.slice(0, collapsedLimit);
    const hasMore = HOME_FEATURES.length > collapsedLimit;

    const gridEl =
      featuresViewMode === "compact"
        ? h(
            "div",
            { class: "home-features-grid is-compact" },
            ...visibleItems.map((item) =>
              h(
                "a",
                { href: routeHref(item.route), class: "card home-feat-tile", onclick: openRoute(item.route) },
                h("span", { class: `home-feat-icon ${item.iconClass}`, "aria-hidden": "true" }, item.renderIcon()),
                h(
                  "span",
                  { class: "home-feat-tile-main" },
                  h("strong", null, item.compactTitle),
                  h("small", null, item.compactDesc),
                ),
                h("span", { class: "home-feat-chev", "aria-hidden": "true" }, icon("chevronRight", "sm")),
              ),
            ),
          )
        : h(
            "div",
            { class: "home-features-grid is-cards" },
            ...visibleItems.map((item) =>
              h(
                "article",
                { class: "card home-feat-card" },
                h(
                  "div",
                  { class: "home-feat-head" },
                  h("span", { class: `home-feat-icon ${item.iconClass}`, "aria-hidden": "true" }, item.renderIcon()),
                  h(
                    "div",
                    { class: "home-feat-titles" },
                    h("h3", null, item.title),
                    h("p", null, item.subtitle),
                  ),
                  h("span", { class: item.badgeAccent ? "badge accent" : "badge" }, item.badge),
                ),
                h("p", { class: "home-feat-desc" }, item.desc),
                h(
                  "div",
                  { class: "home-feat-chips" },
                  ...item.chips.map((c) => h("span", { class: "badge" }, c)),
                ),
                h(
                  "div",
                  { class: "home-feat-foot" },
                  h("span", { class: "home-feat-hint" }, item.hint),
                  h(
                    "a",
                    {
                      href: routeHref(item.route),
                      class: item.ctaAccent ? "btn accent sm" : "btn sm",
                      onclick: openRoute(item.route),
                    },
                    item.cta,
                    icon("chevronRight", "sm"),
                  ),
                ),
              ),
            ),
          );

    const expandBtn = hasMore
      ? h(
          "button",
          {
            type: "button",
            class: `btn subtle sm home-feat-expand-btn${featuresExpanded ? " is-expanded" : ""}`,
            "aria-expanded": String(featuresExpanded),
            onclick: () => {
              featuresExpanded = !featuresExpanded;
              renderFeaturesPanel();
            },
          },
          featuresExpanded ? "Згорнути" : `Показати всі (${HOME_FEATURES.length})`,
          icon("chevronDown", "sm"),
        )
      : null;

    featuresHost.replaceChildren(
      h(
        "section",
        { class: "home-features" },
        h(
          "div",
          { class: "home-section-head" },
          h("h2", null, icon("layers"), "Можливості sakuradio."),
          h("div", { class: "home-feat-controls" }, expandBtn, modeSwitcher),
        ),
        gridEl,
      ),
    );
  };

  const renderChatCommunityPanel = () => {
    const roomUsers = Array.isArray(store.chat.roomUsers) ? store.chat.roomUsers : [];
    const anonCount = Number(store.chat.anonymousCount || 0);
    const totalOnline = Math.max(Number(store.radio.listeners || 0), roomUsers.length + anonCount);
    const visibleUsers = roomUsers.slice(0, 6);
    const extraCount = Math.max(0, totalOnline - visibleUsers.length);
    const topListener = store.radio.stats?.topListener || null;

    const leaderEl = topListener?.username
      ? h(
          "a",
          {
            href: routeHref(profileRoute(topListener.username)),
            class: "home-leader-card",
            dataset: { noHovercard: "true" },
            onclick: (e) => {
              e.preventDefault();
              navigate(profileRoute(topListener.username));
            },
          },
          h("span", { class: "home-leader-icon", "aria-hidden": "true" }, icon("trophy", "sm")),
          h(
            "span",
            { class: "home-leader-main" },
            h("span", { class: "home-leader-lbl" }, "Лідер тижня"),
            h(
              "strong",
              { class: "truncate" },
              `@${topListener.username}`,
              h("span", { class: "home-leader-count num" }, ` · ${topListener.tracksListened} трек.`),
            ),
          ),
          h("span", { class: "badge caution home-leader-rank num" }, "#1"),
        )
      : h(
          "a",
          {
            href: routeHref("/users"),
            class: "home-leader-card",
            onclick: (e) => {
              e.preventDefault();
              navigate("/users");
            },
          },
          h("span", { class: "home-leader-icon", "aria-hidden": "true" }, icon("trophy", "sm")),
          h(
            "span",
            { class: "home-leader-main" },
            h("span", { class: "home-leader-lbl" }, "Таблиця лідерів"),
            h("strong", null, "Топ слухачів спільноти"),
          ),
          icon("chevronRight", "sm"),
        );

    chatCommunityHost.replaceChildren(
      h(
        "section",
        { class: "card home-chat-card" },
        h(
          "div",
          { class: "home-chat-head" },
          h("h2", null, icon("chat"), "Спільнота онлайн"),
          h(
            "span",
            { class: "badge accent home-online-pill num", title: "Зараз на хвилі sakuradio." },
            h("span", { class: "home-online-dot", "aria-hidden": "true" }),
            String(totalOnline),
          ),
        ),
        visibleUsers.length
          ? h(
              "div",
              { class: "home-online-chips" },
              ...visibleUsers.map((u) => {
                const label = u.username || u.nick || "Слухач";
                return h(
                  "span",
                  { class: "home-online-chip" },
                  h("span", { class: "home-online-dot", "aria-hidden": "true" }),
                  u.username ? createUserMentionEl(label, u.username) : h("span", null, label),
                );
              }),
              extraCount > 0 ? h("span", { class: "badge num" }, `+${extraCount}`) : null,
            )
          : h(
              "p",
              { class: "home-chat-empty-note" },
              totalOnline > 0
                ? `Зараз на хвилі ${totalOnline} слухач. — заходь у чат, щоб обговорити етер!`
                : "Чат спільноти відкритий — приєднуйтесь до обговорення треків!",
            ),
        leaderEl,
        h(
          "div",
          { class: "home-chat-actions" },
          h(
            "a",
            {
              href: routeHref("/chat"),
              class: "btn accent sm home-chat-enter-btn",
              onclick: (e) => {
                e.preventDefault();
                navigate("/chat");
              },
            },
            icon("chat", "sm"),
            "Перейти в чат",
          ),
          h(
            "button",
            {
              type: "button",
              class: "btn subtle sm icon-only",
              title: "Відкрити чат у модалці",
              "aria-label": "Відкрити чат у модалці",
              onclick: () => openChatModal(),
            },
            icon("open", "sm"),
          ),
        ),
      ),
    );
  };

  const renderActivityPanel = () => {
    const queue = store.radio.queue || [];
    const recentReqs = (store.radio.stats?.recentRequests || []).slice(0, 5);
    const curId = store.radio.current?.id;
    const recentPlays = (store.radio.stats?.recentPlays || [])
      .filter((p, idx) => !(idx === 0 && curId && p.trackId === curId))
      .slice(0, 5);
    const clientHasVote = queue.some((item) => (item.votes || []).some((v) => v.isMine));

    let bodyEl;
    if (activityTab === "queue") {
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
          ...queue.slice(0, 5).map((item) => {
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
                h("strong", { title: item.title }, item.title),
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
    } else if (activityTab === "requests") {
      if (!recentReqs.length) {
        bodyEl = h("div", { class: "empty" }, icon("requests"), h("p", null, t.radio.recentEmpty));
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
                h("strong", { title: r.title }, r.title),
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
    } else {
      if (!recentPlays.length) {
        bodyEl = h("div", { class: "empty" }, icon("history"), h("p", null, "Історія відтворень поки порожня"));
      } else {
        bodyEl = h(
          "div",
          { class: "activity-list" },
          ...recentPlays.map((p) =>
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
        );
      }
    }

    activityHost.replaceChildren(
      h(
        "section",
        { class: "card home-activity-card" },
        h(
          "div",
          { class: "home-activity-tabs segmented", role: "tablist", "aria-label": "Етер: черга, замовлення, історія" },
          h(
            "button",
            {
              type: "button",
              role: "tab",
              "aria-selected": String(activityTab === "queue"),
              onclick: () => {
                activityTab = "queue";
                renderActivityPanel();
              },
            },
            icon("queue", "sm"),
            h("span", null, "Черга"),
            queue.length ? h("span", { class: "home-tab-count num" }, String(queue.length)) : null,
          ),
          h(
            "button",
            {
              type: "button",
              role: "tab",
              "aria-selected": String(activityTab === "requests"),
              onclick: () => {
                activityTab = "requests";
                renderActivityPanel();
              },
            },
            icon("requests", "sm"),
            h("span", null, "Замовляли"),
          ),
          h(
            "button",
            {
              type: "button",
              role: "tab",
              "aria-selected": String(activityTab === "history"),
              onclick: () => {
                activityTab = "history";
                renderActivityPanel();
              },
            },
            icon("history", "sm"),
            h("span", null, "Грали"),
          ),
        ),
        bodyEl,
      ),
    );
  };

  const buildPartnerWidgetEmbedUrl = () => {
    const origin = window.location.origin;
    const appBase = String(window.__SAKURADIO_BASE__ || "").replace(/\/+$/, "");
    const base = appBase ? `${origin}${appBase}/embed.html` : `${origin}/embed`;
    const params = new URLSearchParams();
    params.set("style", "compact");
    params.set("theme", getEffectiveScheme());
    params.set("hue", String(getAccentHue()));
    return `${base}?${params.toString()}`;
  };

  let partnerWidgetIframeEl = null;

  const renderPartnersSection = () => {
    const visiblePartners = PARTNERS_LIST.slice(0, 4);
    const showBecomeCard = visiblePartners.length < 4;

    const partnerTiles = visiblePartners.map((p) =>
      h(
        "a",
        {
          href: p.url,
          target: "_blank",
          rel: "noopener noreferrer",
          class: "partner-tile",
        },
        h(
          "div",
          { class: "partner-tile-head" },
          p.useHikkaFavicon
            ? h("span", { class: "partner-emblem sm is-favicon", "aria-hidden": "true" }, hikkaIcon())
            : h(
                "span",
                {
                  class: "partner-emblem sm",
                  style: p.accent ? { "--partner-accent": p.accent } : undefined,
                  "aria-hidden": "true",
                },
                p.iconName ? icon(p.iconName, "sm") : p.name.slice(0, 1).toUpperCase(),
              ),
          p.badge ? h("span", { class: "badge accent" }, p.badge) : null,
        ),
        h("strong", { class: "partner-tile-name" }, p.name),
        h("p", { class: "partner-tile-desc" }, p.shortDesc),
        p.tags?.length
          ? h(
              "div",
              { class: "partner-tile-tags" },
              ...p.tags.slice(0, 3).map((tag) => h("span", { class: "badge" }, tag)),
            )
          : null,
        h(
          "div",
          { class: "partner-tile-foot" },
          h("span", { class: "partner-tile-link" }, p.domain || p.url.replace(/^https?:\/\//, "")),
          icon("open", "sm"),
        ),
      ),
    );

    if (showBecomeCard) {
      partnerTiles.push(
        h(
          "div",
          { class: "partner-tile is-become" },
          h(
            "div",
            { class: "partner-tile-head" },
            h("span", { class: "partner-emblem sm is-accent", "aria-hidden": "true" }, icon("plus", "sm")),
            h("span", { class: "badge accent" }, "Співпраця"),
          ),
          h("strong", { class: "partner-tile-name" }, "Стати партнером"),
          h(
            "p",
            { class: "partner-tile-desc" },
            "Маєш аніме-сайт, спільноту чи стрім? Вбудуй наш віджет плеєра та напиши нам — додамо твій проєкт сюди!",
          ),
          h(
            "div",
            { class: "partner-tile-tags" },
            h("span", { class: "badge" }, "iframe"),
            h("span", { class: "badge" }, "OBS"),
            h("span", { class: "badge" }, "Безкоштовно"),
          ),
          h(
            "div",
            { class: "partner-tile-become-actions" },
            h(
              "a",
              {
                href: TELEGRAM_CHANNEL_URL,
                target: "_blank",
                rel: "noopener noreferrer",
                class: "btn accent sm",
              },
              icon("send", "sm"),
              "Telegram",
            ),
            h(
              "a",
              {
                href: routeHref("/chat"),
                class: "btn subtle sm",
                onclick: (e) => {
                  e.preventDefault();
                  navigate("/chat");
                },
              },
              icon("chat", "sm"),
              "Чат",
            ),
          ),
        ),
      );
    }

    partnerWidgetIframeEl = h("iframe", {
      src: buildPartnerWidgetEmbedUrl(),
      title: "Приклад живого віджета плеєра sakuradio.",
      class: "partners-widget-iframe",
      loading: "lazy",
      allow: "autoplay",
    });

    partnersHost.replaceChildren(
      h(
        "section",
        { class: "home-partners" },
        h(
          "div",
          { class: "home-section-head" },
          h("h2", null, icon("globe"), "Партнери та віджети для сайтів"),
          h(
            "a",
            {
              href: routeHref("/partners"),
              class: "btn subtle sm",
              onclick: (e) => {
                e.preventDefault();
                navigate("/partners");
              },
            },
            "Усі партнери",
            icon("chevronRight", "sm"),
          ),
        ),
        h(
          "div",
          { class: "partners-split" },
          h(
            "div",
            { class: "card partners-home-box" },
            h("span", { class: "partners-eyebrow" }, "Наші партнери"),
            h("div", { class: "partners-home-grid" }, ...partnerTiles),
          ),
          h(
            "div",
            { class: "card partners-widget-box" },
            h(
              "div",
              { class: "partners-widget-top" },
              h("span", { class: "badge accent" }, icon("widget", "sm"), "Віджет для партнерів"),
              h("h3", null, "Додайте аніме-радіо на свій сайт або стрім"),
              h(
                "p",
                null,
                "Легкий вбудовуваний плеєр (iframe) із живою обкладинкою, назвою треку, світлою/темною темою та підтримкою OBS. Нижче — живий приклад віджета:",
              ),
            ),
            h("div", { class: "partners-widget-frame-wrap" }, partnerWidgetIframeEl),
            h(
              "div",
              { class: "partners-widget-actions" },
              h(
                "a",
                {
                  href: routeHref("/share"),
                  class: "btn accent sm",
                  onclick: (e) => {
                    e.preventDefault();
                    navigate("/share");
                  },
                },
                icon("widget", "sm"),
                "Конструктор віджета",
              ),
              h(
                "a",
                {
                  href: TELEGRAM_CHANNEL_URL,
                  target: "_blank",
                  rel: "noopener noreferrer",
                  class: "btn sm",
                },
                icon("send", "sm"),
                "Telegram-канал",
              ),
              h(
                "a",
                {
                  href: routeHref("/chat"),
                  class: "btn subtle sm",
                  onclick: (e) => {
                    e.preventDefault();
                    navigate("/chat");
                  },
                },
                icon("chat", "sm"),
                "Чат",
              ),
            ),
          ),
        ),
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
    const registeredUsers = Number(store.radio.stats?.registeredUsersCount || 0);

    statsHost.replaceChildren(
      h(
        "section",
        { class: "home-stats" },
        h(
          "div",
          { class: "home-section-head" },
          h("h2", null, icon("trophy"), "Статистика sakuradio."),
        ),
        h(
          "div",
          { class: "home-stats-grid" },
          h(
            "div",
            { class: "card home-stat-tile" },
            h("span", { class: "home-stat-icon", "aria-hidden": "true" }, icon("music")),
            h(
              "div",
              { class: "home-stat-body" },
              h("span", { class: "stat-val num" }, String(tracksCount)),
              h("span", { class: "stat-lbl" }, "Треків у каталозі"),
            ),
          ),
          h(
            "div",
            { class: "card home-stat-tile" },
            h("span", { class: "home-stat-icon", "aria-hidden": "true" }, icon("library")),
            h(
              "div",
              { class: "home-stat-body" },
              h("span", { class: "stat-val num" }, String(animesCount)),
              h("span", { class: "stat-lbl" }, "Аніме у базі"),
            ),
          ),
          h(
            "div",
            { class: "card home-stat-tile", title: "Замовлення та підтримки голосами в черзі" },
            h("span", { class: "home-stat-icon", "aria-hidden": "true" }, icon("requests")),
            h(
              "div",
              { class: "home-stat-body" },
              h("span", { class: "stat-val num" }, String(totalReqs)),
              h("span", { class: "stat-lbl" }, "Голосів слухачів"),
            ),
          ),
          h(
            "div",
            { class: "card home-stat-tile is-highlight" },
            h("span", { class: "home-stat-icon is-accent", "aria-hidden": "true" }, icon("user")),
            h(
              "div",
              { class: "home-stat-body" },
              h("span", { class: "stat-val num" }, String(registeredUsers)),
              h("span", { class: "stat-lbl" }, "Зареєстрованих користувачів"),
            ),
          ),
        ),
      ),
    );
  };

  const TRACK_TYPE_ORDER = ["OP", "ED", "OST"];

  const formatAddedAgo = (isoOrMs) => {
    const ms = typeof isoOrMs === "string" ? Date.parse(isoOrMs) : Number(isoOrMs);
    if (!Number.isFinite(ms) || ms <= 0) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 3600) return fmtRelativeTime(ms);
    const hours = Math.floor(diffSec / 3600);
    if (hours < 24) return `${hours} год тому`;
    const days = Math.floor(hours / 24);
    if (days === 1) return "Вчора";
    if (days < 7) return `${days} дн. тому`;
    return new Date(ms).toLocaleDateString("uk-UA", { day: "2-digit", month: "short" });
  };

  const renderLatestAnimeCard = (anime, mode) => {
    const title = anime.displayTitle || anime.title;
    const origTitle = getAnimeOriginalTitle(anime, getAnimeTitleLang());
    const tracksCount = (anime.tracks || []).length;
    const trackTypes = TRACK_TYPE_ORDER.filter((tp) => (anime.tracks || []).some((tr) => tr.type === tp));
    const addedAgo = anime.createdAt ? formatAddedAgo(anime.createdAt) : "";

    if (mode === "list") {
      return renderAnimeLink(title, {
        className: "card latest-anime-card is-view-list",
        label: [
          createPosterEl(anime.poster, "", "latest-anime-poster"),
          h(
            "span",
            { class: "latest-anime-info" },
            h("strong", { class: "latest-anime-title" }, title),
            origTitle && origTitle !== title
              ? h("span", { class: "latest-anime-original" }, origTitle)
              : null,
            h(
              "span",
              { class: "latest-anime-chips" },
              anime.year ? h("span", { class: "badge num" }, String(anime.year)) : null,
              ...trackTypes.map((tp) => h("span", { class: typeChipClass(tp) }, tp)),
            ),
          ),
          h(
            "span",
            { class: "latest-anime-list-right" },
            h(
              "span",
              { class: "latest-anime-list-stats num" },
              h("strong", null, `${tracksCount} трек.`),
              addedAgo ? h("span", null, addedAgo) : null,
            ),
            h("span", { class: "latest-anime-arrow-btn", "aria-hidden": "true" }, icon("chevronRight", "sm")),
          ),
        ],
      });
    }

    if (mode === "cards") {
      return renderAnimeLink(title, {
        className: "card latest-anime-card is-view-cards",
        label: [
          h(
            "span",
            { class: "latest-anime-media" },
            createPosterEl(anime.poster, "", "latest-anime-poster"),
            h("span", { class: "latest-anime-scrim", "aria-hidden": "true" }),
            h(
              "span",
              { class: "latest-anime-media-foot" },
              h("span", { class: "latest-anime-media-count num" }, `${tracksCount} трек.`),
              trackTypes.length
                ? h(
                    "span",
                    { class: "latest-anime-media-types" },
                    ...trackTypes.map((tp) => h("span", { class: "latest-anime-glass-pill" }, tp)),
                  )
                : null,
            ),
          ),
          h(
            "span",
            { class: "latest-anime-info" },
            h("strong", { class: "latest-anime-title" }, title),
            origTitle && origTitle !== title
              ? h("span", { class: "latest-anime-original" }, origTitle)
              : null,
            anime.year || addedAgo
              ? h(
                  "span",
                  { class: "latest-anime-foot" },
                  anime.year ? h("span", { class: "badge num" }, String(anime.year)) : h("span"),
                  addedAgo ? h("span", { class: "latest-anime-meta" }, addedAgo) : null,
                )
              : null,
          ),
        ],
      });
    }

    // Default: "compact" (Variant A — compact horizontal Fluent tile)
    return renderAnimeLink(title, {
      className: "card latest-anime-card is-view-compact",
      label: [
        createPosterEl(anime.poster, "", "latest-anime-poster"),
        h(
          "span",
          { class: "latest-anime-info" },
          h("strong", { class: "latest-anime-title" }, title),
          origTitle && origTitle !== title
            ? h("span", { class: "latest-anime-original" }, origTitle)
            : null,
          h(
            "span",
            { class: "latest-anime-foot" },
            h(
              "span",
              { class: "latest-anime-chips" },
              anime.year ? h("span", { class: "badge num" }, String(anime.year)) : null,
              h("span", { class: "badge accent num" }, icon("music", "sm"), `${tracksCount} трек.`),
            ),
            h("span", { class: "latest-anime-chev", "aria-hidden": "true" }, icon("chevronRight", "sm")),
          ),
        ),
      ],
    });
  };

  const renderLatestAnimes = () => {
    const animes = [...(store.catalog.animes || [])]
      .filter((anime) => anime.createdAt && Number.isFinite(Date.parse(anime.createdAt)))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || String(a.id).localeCompare(String(b.id)))
      .slice(0, 6);

    const viewSwitcher = createViewModeSwitcher({
      value: latestAnimesViewMode,
      ariaLabel: "Вигляд останніх доданих тайтлів",
      onChange: (nextMode) => {
        latestAnimesViewMode = nextMode;
        saveViewMode(LS_LATEST_ANIMES_VIEW_MODE, nextMode);
        renderLatestAnimes();
      },
    });

    latestAnimesHost.replaceChildren(
      h("section", { class: "latest-animes" },
        h(
          "div",
          { class: "latest-animes-head" },
          h("h2", null, icon("library"), t.radio.latestAnimes),
          animes.length ? viewSwitcher.el : null,
        ),
        animes.length
          ? h(
              "div",
              { class: `latest-animes-grid is-view-${latestAnimesViewMode}` },
              ...animes.map((anime) => renderLatestAnimeCard(anime, latestAnimesViewMode)),
            )
          : h("div", { class: "empty" }, h("p", null,
              store.catalog.loaded ? t.radio.latestAnimesEmpty : t.radio.latestAnimesLoading)),
      ),
    );
  };

  const renderAll = () => {
    renderHeader();
    syncHeroView();
    renderFeaturesPanel();
    renderChatCommunityPanel();
    renderActivityPanel();
    renderLatestAnimes();
    renderPartnersSection();
    renderStatsStrip();
  };

  const onRadioChange = () => {
    renderHeader();
    syncHeroView();
    renderChatCommunityPanel();
    renderActivityPanel();
    renderStatsStrip();
  };

  const onSessionChange = () => {
    renderHeader();
    syncHeroView();
    renderChatCommunityPanel();
    renderActivityPanel();
  };

  const unsubs = [
    subscribe("radio", onRadioChange),
    subscribe("roomUsers", renderChatCommunityPanel),
    subscribe("stream", () => {
      syncHeroView();
      syncHeroControls();
    }),
    subscribe("personal", () => {
      if (isPersonalStreamActive()) {
        syncHeroView();
        syncHeroControls();
      }
    }),
    subscribe("audio", syncHeroControls),
    subscribe("catalog", () => { renderStatsStrip(); renderLatestAnimes(); }),
    subscribe("session", onSessionChange),
    subscribe("favorites", syncHeroView),
    subscribe("trackReview", syncHeroView),
    subscribe("playlists", () => {
      syncHeroView();
      renderActivityPanel();
    }),
    subscribe("progress", updateProgressOnly),
    onThemeChange((info) => {
      if (info?.changed === "animeTitleLang") renderLatestAnimes();
      if (partnerWidgetIframeEl && (info?.changed === "scheme" || info?.changed === "hue")) {
        partnerWidgetIframeEl.src = buildPartnerWidgetEmbedUrl();
      }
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
