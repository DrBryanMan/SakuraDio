/** Global Shell: sakuradio-next TitleBar + NavigationView + LastMusic Floating Player w/ AudioMotionAnalyzer. */

import { createPosterEl, fmtDuration, h, icon, syncSliderFill, tierBadge, tierIcon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { mediaUrl } from "../core/config.js";
import {
  getActivePlaybackTrack,
  getActualBlossomTier,
  getAllTracksFlat,
  getCurrentPersonalTrack,
  getDisplayNick,
  hasPersonalStreamAccess,
  hasPremiumAccess,
  isPersonalStreamActive,
  store,
  subscribe,
} from "../core/store.js";
import { diffQueueDeck, MAX_DECK_CARDS } from "../core/queue-deck-logic.js";
import { apiRequest, setBroadcastPausedApi } from "../core/api.js";
import { catalogRoute, navigate, playlistRoute, routeHref } from "../core/router.js";
import {
  getEffectiveScheme,
  getHolidayMode,
  getPlayerLayout,
  onThemeChange,
  toggleQuickColorScheme,
  toggleQuickHolidayMode,
} from "../core/theme.js";
import {
  attachSeekScrub,
  clearPersonalQueue,
  cyclePersonalRepeat,
  jumpToPersonalIndex,
  personalNext,
  personalPrev,
  removeFromPersonalQueue,
  seekPersonal,
  setVolume,
  switchStream,
  toggleListening,
  toggleMute,
  togglePersonalAutoRemove,
  togglePersonalShuffle,
} from "../core/audio.js";
import { STREAM_CHANNELS } from "../core/personal-player-logic.js";
import { wsRequestTrack, wsUnvote } from "../core/ws.js";
import { createFavoriteButton, openAuthDialog } from "./auth-dialog.js";
import { createPlaylistAddButton } from "./playlist-picker.js";
import { createTrackReviewButtons, unverifyTrackMood, verifyTrackMood } from "./track-review.js";
import { openOrderDialog } from "./order-dialog.js";
import { openSearchModal } from "./search-modal.js";
import { openChatModal } from "./chat-modal.js";
import { openYtmVersionModal } from "./ytm-version-modal.js";
import { mountPlayerVisualizer } from "./visualizer.js";
import { createHolidayCountdownEl, createSnowcapEl } from "./holiday.js";
import { createNotificationBellButton } from "./notification-center.js";
import { createLiveReactionsButton, LIVE_REACTION_EMOJIS, sendLiveReaction } from "./live-reactions.js";
import { isDocumentPiPSupported, isPiPOpen, onPiPStateChange, togglePiPPlayer } from "./pip-player.js";
import { openSleepTimerDialog } from "./sleep-timer-dialog.js";
import { formatSleepRemaining, isSleepTimerActive } from "../core/sleep-timer-logic.js";
import { getSleepTimerRemainingNowMs } from "../core/sleep-timer.js";
import {
  getMobileNavIds,
  getPinnedPlayerActions,
  MOBILE_NAV_OPTION_MAP,
} from "../core/ui-prefs.js";
import { renderMetaLinks } from "./anime-cards.js";
import { showToast } from "./toast.js";
import { attachDioMenacing } from "./menacing.js";

const NAV_STORAGE_KEY = "sakuradio:nav";

function loadSavedNavState() {
  try {
    const saved = localStorage.getItem(NAV_STORAGE_KEY);
    return saved === "compact" || saved === "expanded" ? saved : null;
  } catch {
    return null;
  }
}

function saveNavState(state) {
  try {
    localStorage.setItem(NAV_STORAGE_KEY, state);
  } catch {}
}

function getActiveUserOrder() {
  const queue = store.radio.queue || [];
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    if ((item.votes || []).some((v) => v.isMine)) {
      return {
        kind: "queue",
        position: i + 1,
        title: item.title,
        artist: item.artistDisplay || "",
      };
    }
  }
  const cur = store.radio.current;
  const signedUser = store.session.user;
  if (cur && signedUser && cur.requestedByUserId && cur.requestedByUserId === signedUser.id) {
    return {
      kind: "playing",
      position: 0,
      title: cur.title,
      artist: cur.artistDisplay || "",
    };
  }
  return null;
}

function createBrandLogoEl() {
  const appBase = typeof window !== "undefined" ? window.__SAKURADIO_BASE__ || "" : "";
  return h("img", {
    src: `${appBase}/assets/icon.svg`,
    alt: t.appName,
    class: "brand-logo",
  });
}

function volumeIconName() {
  if (store.audio.muted || store.audio.volume <= 0.001) return "vol0";
  if (store.audio.volume < 0.5) return "vol1";
  return "vol2";
}

function renderTitleBar() {
  const el = document.getElementById("titlebar");
  if (!el) return;

  const cur = store.radio.current;
  const activePl = store.radio.activePlaylist;
  const isLive = Boolean(cur);
  const isQueue = Boolean(cur?.requestedBy);
  const isPlaylistMode = Boolean(!isQueue && activePl?.id);
  const isPaused = !isLive && Boolean(store.radio.broadcastPaused);

  const isPersonal = isPersonalStreamActive();
  const canPersonal = hasPersonalStreamAccess();

  const streamSwitcher = h(
    "div",
    { class: "stream-switcher", role: "tablist", "aria-label": "Потоки відтворення" },
    ...STREAM_CHANNELS.map((ch) => {
      const isActive = store.stream.activeId === ch.id;
      const locked = ch.minTierRank >= 3 && !canPersonal;
      const soon = Boolean(ch.comingSoon);
      return h(
        "button",
        {
          type: "button",
          role: "tab",
          class: `stream-switch-btn${isActive ? " is-active" : ""}${locked ? " is-locked" : ""}${soon ? " is-soon" : ""}`,
          "aria-selected": String(isActive),
          "aria-label": ch.label,
          title: soon
            ? `${ch.label} — незабаром`
            : locked
            ? `${ch.label} — доступно на рівні Blossom Lotus`
            : ch.description,
          onclick: () => {
            if (soon) {
              showToast("Потік «Кавери» готується до запуску! Незабаром тут звучатимуть кавер-пісні окремо від загального етеру.", "info", 4200);
              return;
            }
            if (locked) {
              showToast("Особистий потік доступний на рівні Blossom Lotus", "info");
              navigate("/premium");
              return;
            }
            switchStream(ch.id);
          },
        },
        icon(locked ? "lock" : ch.icon, "sm"),
        ch.tierId && !isActive ? h("span", { class: "stream-switch-tier", "aria-hidden": "true" }, tierIcon(ch.tierId, "sm")) : null,
        isActive ? h("span", { class: "stream-switch-label" }, ch.shortLabel) : null,
      );
    }),
  );

  const livePill = isPersonal
    ? h(
        "span",
        {
          class: "live-pill is-personal",
          title: store.personal.source?.title
            ? `Особистий потік · ${store.personal.source.title}`
            : "Особистий потік · Вільне прослуховування",
          "aria-label": "Особистий потік",
        },
        "ОСОБИСТИЙ",
      )
    : isLive
    ? isPlaylistMode
      ? h(
          "button",
          {
            type: "button",
            class: "live-pill is-playlist",
            title: `Тематичний етер • Плейлист «${activePl.title}» (${activePl.mode === "sequential" ? "по порядку" : "випадково"})`,
            "aria-label": `Прямий етер: плейлист ${activePl.title}`,
            onclick: () => navigate(playlistRoute(activePl.id)),
          },
          t.live,
          h("span", { class: "live-sep", "aria-hidden": "true" }, "·"),
          h("span", { class: "live-mode" }, "ПЛЕЙЛИСТ"),
        )
      : h(
          "span",
          {
            class: `live-pill${isQueue ? " is-queue" : ""}`,
            title: isQueue
              ? "Прямий етер • Грає замовлення з черги"
              : "Прямий етер • Грає випадковий трек (рандом)",
            "aria-label": isQueue ? "Прямий етер: черга" : "Прямий етер: рандом",
          },
          t.live,
          h("span", { class: "live-sep", "aria-hidden": "true" }, "·"),
          h("span", { class: "live-mode" }, isQueue ? "ЧЕРГА" : "РАНДОМ"),
        )
    : isPaused
    ? h(
        "span",
        {
          class: "live-pill is-idle",
          title: "Етер зупинено адміністратором — черга замовлень відкрита",
          "aria-label": "Етер: пауза",
        },
        "ПАУЗА",
      )
    : h(
        "span",
        {
          class: "live-pill is-idle",
          title: "Етер на паузі — додайте треки в базу",
          "aria-label": "Етер: тиша",
        },
        "ТИША",
      );

  const appEl = document.getElementById("app");
  const isCompact = appEl?.dataset.nav === "compact";
  const navToggleBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle icon-only nav-toggle",
      title: isCompact ? "Розгорнути панель" : "Згорнути панель",
      "aria-label": "Перемкнути панель навігації",
      "aria-expanded": String(!isCompact),
      onclick: () => {
        if (!appEl) return;
        const next = appEl.dataset.nav === "compact" ? "expanded" : "compact";
        appEl.dataset.nav = next;
        saveNavState(next);
        const expanded = next !== "compact";
        navToggleBtn.title = expanded ? "Згорнути панель" : "Розгорнути панель";
        navToggleBtn.setAttribute("aria-expanded", String(expanded));
      },
    },
    icon("nav"),
  );

  const chatUnread = Number(store.chat.unreadCount || 0);
  const chatMentions = Number(store.chat.unreadMentions || 0);

  el.replaceChildren(
    h(
      "div",
      { class: "titlebar-left" },
      navToggleBtn,
      h(
        "div",
        { class: "brand" },
        h("button", { type: "button", class: "brand-home", onclick: () => navigate("/"), "aria-label": t.appName }, createBrandLogoEl()),
        h("span", { class: "brand-name" },
          h("button", { type: "button", class: "brand-name-part", onclick: () => navigate("/") }, "sakura"),
          attachDioMenacing(
            h("a", {
              class: "brand-name-part brand-dio",
              href: "https://www.youtube.com/watch?v=uFqjIOWs8Cg",
              target: "_blank",
              rel: "noopener noreferrer",
              title: "DIO!",
            }, "dio"),
          ),
          h("span", { class: "brand-dot", "aria-hidden": "true" }, "."),
        ),
      ),
      streamSwitcher,
      livePill,
    ),
    h(
      "div",
      { class: "titlebar-center" },
      createHolidayCountdownEl(),
    ),
    h(
      "div",
      { class: "titlebar-right" },
      h(
        "button",
        {
          type: "button",
          class: "btn titlebar-search-btn",
          onclick: () => openSearchModal(),
          title: `${t.search.placeholder} (Ctrl+K)`,
          "aria-label": "Пошук треків",
        },
        icon("search", "sm"),
        h("span", { class: "titlebar-search-label" }, "Пошук"),
        h("span", { class: "kbds", "aria-hidden": "true" }, h("kbd", { class: "kbd" }, "Ctrl"), h("kbd", { class: "kbd" }, "K")),
      ),
      h(
        "button",
        {
          type: "button",
          class: `btn titlebar-chat-btn${store.route === "/share" ? " accent" : ""}`,
          title: "Віджети для сайтів та зовнішній стрім",
          "aria-label": "Віджети та стрім",
          onclick: () => navigate("/share"),
        },
        icon("widget", "sm"),
        h("span", { class: "titlebar-chat-label" }, "Віджети"),
      ),
      h(
        "button",
        {
          type: "button",
          class: `btn titlebar-chat-btn is-chat${chatUnread > 0 ? " has-unread" : ""}${chatMentions > 0 ? " has-mentions" : ""}`,
          title: `${t.chat.openModal} (Alt+C)`,
          "aria-label": chatUnread > 0 ? `${t.chat.openModal} (${chatUnread} нових)` : t.chat.openModal,
          onclick: () => openChatModal(),
        },
        icon("chat", "sm"),
        h("span", { class: "titlebar-chat-label" }, t.chat.openModal),
        chatUnread > 0
          ? h(
              "span",
              { class: `badge ${chatMentions > 0 ? "solid" : "accent"} num titlebar-chat-badge` },
              chatUnread > 99 ? "99+" : String(chatUnread),
            )
          : null,
      ),
      createNotificationBellButton(),
    ),
  );
}

let mobileMoreSheet = null;
const mobileMediaQuery =
  typeof window !== "undefined" ? window.matchMedia?.("(width < 760px)") : null;

function supportsPopover() {
  return typeof HTMLElement !== "undefined" && "popover" in HTMLElement.prototype;
}

function isMobileMoreOpen() {
  if (!mobileMoreSheet) return false;
  return supportsPopover()
    ? mobileMoreSheet.matches(":popover-open")
    : mobileMoreSheet.classList.contains("is-open");
}

function syncMobileMoreExpanded() {
  const btn = document.querySelector("#nav .nav-mobile-more-btn");
  if (btn) btn.setAttribute("aria-expanded", String(isMobileMoreOpen()));
}

function closeMobileMoreSheet() {
  if (!mobileMoreSheet || !isMobileMoreOpen()) return;
  if (supportsPopover()) {
    try {
      mobileMoreSheet.hidePopover();
    } catch {}
  } else {
    mobileMoreSheet.classList.remove("is-open");
  }
  syncMobileMoreExpanded();
}

function ensureMobileMoreSheet() {
  if (mobileMoreSheet) return mobileMoreSheet;
  mobileMoreSheet = h("div", {
    id: "mobile-nav-more",
    popover: "auto",
    class: "mobile-more-sheet",
    role: "region",
    "aria-label": "Додаткове меню",
  });
  mobileMoreSheet.addEventListener("toggle", syncMobileMoreExpanded);
  document.body.appendChild(mobileMoreSheet);
  return mobileMoreSheet;
}

function createProfileCardEl({ onAction = null } = {}) {
  const signedUser = store.session.user;
  const favCount = store.session.favoriteTrackIds?.size || 0;
  const displayNick = signedUser ? signedUser.username : store.nick || t.common.anonymous;
  const initial = displayNick.slice(0, 1).toUpperCase() || "А";
  const activeOrder = getActiveUserOrder();

  const profileSub = signedUser
    ? favCount > 0
      ? `Обране: ${favCount}`
      : "Відкрити профіль"
    : "Увійти в профіль";

  const orderTooltip = activeOrder
    ? activeOrder.kind === "playing"
      ? ` • Зараз грає ваше замовлення: ${activeOrder.title}`
      : ` • Ваше замовлення #${activeOrder.position}: ${activeOrder.title}`
    : "";

  return h(
    "button",
    {
      type: "button",
      class: `card nav-profile${signedUser ? "" : " is-guest"}`,
      dataset: { hasOrder: activeOrder ? "true" : "false" },
      "aria-current": signedUser && store.route === "/profile" ? "page" : undefined,
      title: `${signedUser ? `Профіль ${signedUser.username} • Пелюстки: ${signedUser.blossomBalance ?? 0}` : `${displayNick} — увійти`}${orderTooltip}`,
      onclick: () => {
        onAction?.();
        if (signedUser) navigate("/profile");
        else openAuthDialog({ initialTab: "login" });
      },
    },
    h(
      "span",
      { class: "nav-profile-main" },
      h(
        "span",
        { class: "nav-profile-avatar-wrap" },
        signedUser?.avatar
          ? h("span", { class: "persona sm" }, h("img", { src: mediaUrl(signedUser.avatar), alt: signedUser.username }))
          : !signedUser && typeof store.guest?.avatarHue === "number"
            ? h(
                "span",
                {
                  class: "persona sm has-guest-hue",
                  style: { "--guest-hue": String(store.guest.avatarHue) },
                },
                initial,
              )
            : h("span", { class: "persona sm" }, initial),
        activeOrder ? h("span", { class: "nav-profile-order-dot", "aria-hidden": "true" }) : null,
      ),
      h(
        "span",
        { class: "nav-profile-meta" },
        h("span", { class: "nav-profile-name truncate" }, displayNick),
        h("span", { class: "nav-profile-sub truncate" }, profileSub),
        signedUser ? h("span", { class: "nav-profile-petals truncate" }, tierIcon("petal", "sm"), ` Пелюстки: ${signedUser.blossomBalance ?? 0}`) : null,
      ),
      h("span", { class: "nav-profile-chev", "aria-hidden": "true" }, icon("chevronRight", "sm")),
    ),
    activeOrder
      ? h(
          "span",
          {
            class: `nav-profile-order${activeOrder.kind === "playing" ? " is-playing" : ""}`,
            title: `${activeOrder.title}${activeOrder.artist ? ` — ${activeOrder.artist}` : ""}`,
          },
          h(
            "span",
            { class: "nav-profile-order-tag num" },
            activeOrder.kind === "playing" ? "LIVE" : `#${activeOrder.position}`,
          ),
          h("span", { class: "nav-profile-order-title truncate" }, activeOrder.title),
        )
      : null,
  );
}

function createPremiumLink({ onAction = null } = {}) {
  const tierMeta = getActualBlossomTier();
  const label = tierMeta ? `Blossom · ${tierMeta.name}` : "Blossom";
  return h("a", {
    href: routeHref("/premium"),
    class: "nav-premium",
    title: label,
    "aria-label": tierMeta ? `Blossom, рівень ${tierMeta.name}` : "Сторінка Blossom",
    "aria-current": store.route === "/premium" ? "page" : undefined,
    onclick: (event) => {
      event.preventDefault();
      onAction?.();
      navigate("/premium");
    },
  },
    tierMeta ? tierIcon(tierMeta.id, "sm") : icon("star", "sm"),
    h("span", { class: "nav-premium-label truncate" }, label),
    icon("chevronRight", "sm"),
  );
}

function createLiveStatusEl({ connState, syncText, listeners }) {
  return h(
    "div",
    {
      class: "card nav-now",
      dataset: { state: connState },
      title: `Слухачів онлайн: ${listeners} • ${syncText}`,
    },
    h(
      "div",
      { class: "nav-now-top" },
      h("span", { class: "nav-now-label t-caption" }, "СЛУХАЧІВ ОНЛАЙН"),
      h("span", { class: "badge success num nav-now-count" }, String(listeners)),
    ),
    h(
      "div",
      { class: "nav-now-sync" },
      h("span", { class: "conn-dot", "aria-hidden": "true" }),
      h("span", { class: "nav-now-status t-caption" }, syncText),
    ),
  );
}

function isRouteActive(route) {
  return (
    store.route === route ||
    (route === "/catalog" && (store.route === "/artists" || store.route.startsWith("/artist/"))) ||
    (route === "/playlists" && store.route.startsWith("/playlists/")) ||
    (route === "/settings" && store.route.startsWith("/settings/"))
  );
}

function renderMobileMoreSheet({ effDark, connState, syncText, listeners, pinnedMobileSet }) {
  const sheet = ensureMobileMoreSheet();
  const moreLink = (id, route, label, ic) => {
    if (pinnedMobileSet?.has(id)) return null;
    return h(
      "a",
      {
        href: routeHref(route),
        class: "mobile-more-item",
        "aria-current": isRouteActive(route) ? "page" : undefined,
        onclick: (e) => {
          e.preventDefault();
          closeMobileMoreSheet();
          navigate(route);
        },
      },
      icon(ic),
      h("span", { class: "truncate" }, label),
    );
  };

  const listItems = [
    moreLink("radio", "/", t.nav.radio, "live"),
    moreLink("catalog", "/catalog", t.nav.catalog, "library"),
    moreLink("playlists", "/playlists", t.nav.playlists, "playlist"),
    moreLink("chat", "/chat", t.nav.chat, "chat"),
    moreLink("requests", "/requests", t.nav.requests, "requests"),
    moreLink("users", "/users", t.nav.users, "trophy"),
    moreLink("share", "/share", "Віджети", "widget"),
    moreLink("partners", "/partners", "Партнери", "globe"),
    store.session.isAdmin ? moreLink("admin", "/admin", t.nav.admin, "database") : null,
    moreLink("settings", "/settings", t.nav.settings, "settings"),
  ].filter(Boolean);
  const holidayOn = getHolidayMode() === "on";
  listItems.push(
    h(
      "button",
      {
        type: "button",
        class: "mobile-more-item",
        "aria-pressed": String(holidayOn),
        onclick: () => toggleQuickHolidayMode(),
      },
      icon("snowflake"),
      h("span", { class: "truncate" }, holidayOn ? "Вимкнути святковий режим" : "Увімкнути святковий режим"),
    ),
  );
  listItems.push(
    h(
      "button",
      {
        type: "button",
        class: "mobile-more-item",
        onclick: () => toggleQuickColorScheme(),
      },
      icon(effDark ? "sun" : "moon"),
      h("span", { class: "truncate" }, effDark ? "Світла тема" : "Темна тема"),
    ),
  );

  sheet.replaceChildren(
    createProfileCardEl({ onAction: closeMobileMoreSheet }),
    createPremiumLink({ onAction: closeMobileMoreSheet }),
    h(
      "div",
      { class: "mobile-more-status", dataset: { state: connState } },
      h(
        "span",
        { class: "mobile-more-status-sync" },
        h("span", { class: "conn-dot", "aria-hidden": "true" }),
        h("span", { class: "truncate" }, syncText),
      ),
      h("span", { class: "badge success num" }, `${listeners} онлайн`),
    ),
    h("div", { class: "nav-sep" }),
    h("div", { class: "mobile-more-list" }, ...listItems),
  );
}

function renderNavPane() {
  const nav = document.getElementById("nav");
  const appEl = document.getElementById("app");
  if (!nav || !appEl) return;

  const queueLen = store.radio.queue?.length || 0;
  const catalogCount = getAllTracksFlat().length;
  const listeners = Math.max(1, Number(store.radio.listenersCount || 0));
  const effDark = getEffectiveScheme() === "dark";

  const navLink = (route, label, ic, badgeVal = null, badgeClass = "", { dataset = undefined, extraClass = "", onClickOverride = null } = {}) =>
    h(
      "a",
      {
        href: routeHref(route),
        class: `nav-item${extraClass ? ` ${extraClass}` : ""}`,
        title: label,
        dataset,
        "aria-current": isRouteActive(route) ? "page" : undefined,
        onclick: (e) => {
          e.preventDefault();
          if (onClickOverride) onClickOverride();
          else navigate(route);
        },
      },
      icon(ic),
      h("span", { class: "nav-label" }, label),
      badgeVal ? h("span", { class: `badge ${badgeClass} nav-badge num`.trim() }, String(badgeVal)) : null,
    );

  const adminSection = store.session.isAdmin
    ? [
        h("div", { class: "nav-sep" }),
        h("div", { class: "nav-header" }, "Керування"),
        navLink("/admin", t.nav.admin, "database", null, "", { dataset: { desktopNav: "true" } }),
      ]
    : [];

  const connState = store.wsStatus === "connected" ? "ok" : store.wsStatus;
  const syncText =
    store.wsStatus === "connected"
      ? "Етер синхронізовано"
      : store.wsStatus === "reconnecting"
      ? t.ws.reconnecting
      : t.ws.connecting;

  const activeOrder = getActiveUserOrder();
  const profileCard = createProfileCardEl();

  const holidayOn = getHolidayMode() === "on";
  const holidayBtn = h(
    "button",
    {
      type: "button",
      class: `btn subtle icon-only nav-holiday-btn${holidayOn ? " is-active" : ""}`,
      title: holidayOn ? "Вимкнути святкове оформлення" : "Увімкнути святкове оформлення",
      "aria-label": holidayOn ? "Вимкнути святкове оформлення" : "Увімкнути святкове оформлення",
      "aria-pressed": String(holidayOn),
      onclick: () => toggleQuickHolidayMode(),
    },
    icon("snowflake"),
  );

  const themeBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle icon-only nav-theme-btn",
      title: effDark ? "Увімкнути світлу тему" : "Увімкнути темну тему",
      "aria-label": effDark ? "Увімкнути світлу тему" : "Увімкнути темну тему",
      onclick: () => toggleQuickColorScheme(),
    },
    icon(effDark ? "sun" : "moon"),
  );

  const chatUnread = Number(store.chat.unreadCount || 0);
  const chatMentions = Number(store.chat.unreadMentions || 0);

  const pinnedMobileIds = getMobileNavIds({ isAdmin: store.session.isAdmin });
  const pinnedMobileSet = new Set(pinnedMobileIds);
  nav.style.setProperty("--mobile-nav-cols", String(pinnedMobileIds.length + 1));

  const mobilePinnedItems = pinnedMobileIds
    .map((id) => {
      const opt = MOBILE_NAV_OPTION_MAP.get(id);
      if (!opt) return null;
      let badgeVal = null;
      let badgeClass = "";
      const dataset = {};
      let onClickOverride = null;
      if (id === "chat") {
        if (chatUnread > 0) {
          badgeVal = chatUnread > 99 ? "99+" : chatUnread;
          badgeClass = chatMentions > 0 ? "solid" : "accent";
          dataset.mobileBadge = "true";
        }
        dataset.mobileChatHighlight = "true";
      } else if (id === "playlists" && store.radio.activePlaylist?.id) {
        badgeVal = "LIVE";
        badgeClass = "accent";
        dataset.mobileBadge = "true";
      } else if (id === "profile" && !store.session.user) {
        onClickOverride = () => openAuthDialog({ initialTab: "login" });
      }
      return navLink(opt.route, opt.label, opt.icon, badgeVal, badgeClass, {
        dataset,
        extraClass: "nav-mobile-pin",
        onClickOverride,
      });
    })
    .filter(Boolean);

  const isCurrentInMobilePins = pinnedMobileIds.some((id) => {
    const opt = MOBILE_NAV_OPTION_MAP.get(id);
    return opt ? isRouteActive(opt.route) : false;
  });

  const mobileMoreBtn = h(
    "button",
    {
      type: "button",
      class: "nav-item nav-mobile-more-btn",
      popovertarget: "mobile-nav-more",
      popovertargetaction: "toggle",
      "aria-controls": "mobile-nav-more",
      "aria-expanded": String(isMobileMoreOpen()),
      "aria-current": !isCurrentInMobilePins ? "page" : undefined,
      title: t.nav.more,
      "aria-label": t.nav.more,
      onclick: () => {
        if (supportsPopover()) return;
        const sheet = ensureMobileMoreSheet();
        sheet.classList.toggle("is-open");
        syncMobileMoreExpanded();
      },
    },
    icon("nav"),
    h("span", { class: "nav-label" }, t.nav.more),
    activeOrder ? h("span", { class: "nav-mobile-more-dot", "aria-hidden": "true" }) : null,
  );

  nav.replaceChildren(
    navLink("/", t.nav.radio, "live", queueLen > 0 ? queueLen : null, "accent", { dataset: { desktopNav: "true" } }),
    navLink("/catalog", t.nav.catalog, "library", catalogCount > 0 ? catalogCount : null, "", { dataset: { desktopNav: "true" } }),
    navLink(
      "/playlists",
      t.nav.playlists,
      "playlist",
      store.radio.activePlaylist?.id ? "LIVE" : null,
      "accent",
      { dataset: { desktopNav: "true" } },
    ),
    navLink(
      "/chat",
      t.nav.chat,
      "chat",
      chatUnread > 0 ? (chatUnread > 99 ? "99+" : chatUnread) : null,
      chatMentions > 0 ? "solid" : "accent",
      { dataset: { desktopNav: "true" } },
    ),
    navLink("/requests", t.nav.requests, "requests", null, "", { dataset: { desktopNav: "true" } }),
    navLink("/users", t.nav.users, "trophy", null, "", { dataset: { desktopNav: "true" } }),
    ...adminSection,
    h("div", { class: "nav-spacer" }),
    profileCard,
    createPremiumLink(),
    createLiveStatusEl({ connState, syncText, listeners }),
    h("div", { class: "nav-sep" }),
    h("div", { class: "nav-footer" }, navLink("/settings", t.nav.settings, "settings"), holidayBtn, themeBtn),
    ...mobilePinnedItems,
    mobileMoreBtn,
  );

  renderMobileMoreSheet({ effDark, connState, syncText, listeners, pinnedMobileSet });
}

/* ── Persistent Floating Player Bar (Mounted ONCE so AudioMotionAnalyzer canvas stays alive!) ── */
let fpStage = null;
let fpSurface = null;
let fpProgressWrap = null;
let fpProgressFill = null;
let fpProgressKnob = null;
let fpProgressScrub = null;
let fpTrackWrap = null;
let fpTimeEl = null;
let fpVolBtn = null;
let fpVolSlider = null;
let fpFavSlot = null;
let fpLiveReactSlot = null;
let fpPersonalSlot = null;
let fpAdminSlot = null;
let fpPlayBtn = null;
let fpSleepBtn = null;
let fpPipBtn = null;
let fpMoreBtn = null;
let fpMorePopover = null;
let fpQueueDock = null;
let fpQueueTrigger = null;
let fpQueueLayers = null;
let fpQueueCountEl = null;
let fpQueueNextEl = null;
let fpQueuePanel = null;
let fpQueueHeadTitleText = null;
let fpQueueHeadBadge = null;
let fpQueueAutoRemoveBtn = null;
let fpQueueHeadActionBtn = null;
let fpQueueCollapseBtn = null;
let fpQueueList = null;
let fpQueueOpen = false;
let fpDeckCards = new Map();
let fpDeckOrder = [];
let fpDeckDrainToken = 0;
let fpLastNextTrackId = "";
let lastRenderedTrackId = "";
let lastRenderedTrackKey = "";
let lastRenderedQueueKey = "";

const reducedMotionQuery =
  typeof window !== "undefined" ? window.matchMedia?.("(prefers-reduced-motion: reduce)") : null;

function prefersReducedMotion() {
  return Boolean(reducedMotionQuery?.matches);
}

function clearQueueTriggerLabels() {
  if (fpQueueCountEl) fpQueueCountEl.textContent = "";
  if (fpQueueNextEl) {
    fpQueueNextEl.textContent = "";
    fpQueueNextEl.title = "";
  }
}

async function waitAnimationsAndRemove(el, fallbackMs) {
  const animations = el.getAnimations?.() || [];
  if (animations.length) {
    await Promise.race([
      Promise.allSettled(animations.map((a) => a.finished)),
      new Promise((resolve) => setTimeout(resolve, fallbackMs)),
    ]);
  }
  el.remove();
}

async function spawnFallingPlayerGhost() {
  if (!fpSurface || !fpStage) return;
  for (const prev of fpStage.querySelectorAll?.(".fp-surface-falling") || []) {
    prev.remove();
  }

  const ghost = fpSurface.cloneNode(true);
  if (ghost.id) ghost.removeAttribute("id");
  for (const el of ghost.querySelectorAll?.("[id]") || []) {
    el.removeAttribute("id");
  }
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  ghost.classList.add("fp-surface-falling");

  const srcCanvases = fpSurface.querySelectorAll?.("canvas") || [];
  const dstCanvases = ghost.querySelectorAll?.("canvas") || [];
  for (let i = 0; i < Math.min(srcCanvases.length, dstCanvases.length); i++) {
    const srcCanvas = srcCanvases[i];
    const dstCanvas = dstCanvases[i];
    if (!srcCanvas.width || !srcCanvas.height) continue;
    try {
      dstCanvas.width = srcCanvas.width;
      dstCanvas.height = srcCanvas.height;
      dstCanvas.getContext("2d")?.drawImage(srcCanvas, 0, 0);
    } catch {}
  }

  const dstSlider = ghost.querySelector?.('input[type="range"]');
  if (dstSlider && fpVolSlider) {
    dstSlider.value = fpVolSlider.value;
    syncSliderFill(dstSlider);
  }

  fpStage.appendChild(ghost);
  await waitAnimationsAndRemove(ghost, 520);
}

function animatePlayerCardAdvance({ promotedFromDeck }) {
  if (!fpSurface || typeof fpSurface.animate !== "function") return;
  for (const anim of fpSurface.getAnimations?.() || []) anim.cancel();
  const isDocked = getPlayerLayout() === "docked";
  const keyframes = isDocked
    ? [
        { transform: promotedFromDeck ? "translateY(-10px)" : "translateY(-6px)", opacity: promotedFromDeck ? 0.78 : 0.35 },
        { transform: "translateY(0)", opacity: 1 },
      ]
    : promotedFromDeck
    ? [
        { transform: "translateY(-11px) scale(0.968)", opacity: 0.78 },
        { transform: "translateY(0) scale(1)", opacity: 1 },
      ]
    : [
        { transform: "translateY(-8px) scale(0.978)", opacity: 0.35 },
        { transform: "translateY(0) scale(1)", opacity: 1 },
      ];
  fpSurface.animate(keyframes, {
    duration: promotedFromDeck ? 420 : 400,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
  });
}

async function animateDeckCardExit(card, state) {
  delete card.dataset.slot;
  card.dataset.state = state;
  await waitAnimationsAndRemove(card, 480);
}

function syncFloatingQueueDeck(queue, { wasQueueOpen, promotedTrackId = "" }) {
  if (!fpQueueLayers || !fpQueueDock) return false;
  const { nextIds, promotedIds, exitingIds } = diffQueueDeck(fpDeckOrder, queue, MAX_DECK_CARDS, {
    promotedTrackId,
  });

  const unchanged =
    nextIds.length === fpDeckOrder.length &&
    nextIds.every((id, idx) => id === fpDeckOrder[idx]);
  if (unchanged) return false;

  const shouldAnimate = !wasQueueOpen && !prefersReducedMotion();

  // Mark draining before flushing styles via getAnimations() so .fp-queue-trigger stays open during exit.
  if (nextIds.length > 0) {
    fpDeckDrainToken += 1;
    fpQueueDock.dataset.draining = "false";
  } else if (shouldAnimate && exitingIds.length > 0) {
    fpQueueDock.dataset.draining = "true";
  }

  for (const id of promotedIds) {
    const card = fpDeckCards.get(id);
    fpDeckCards.delete(id);
    card?.remove();
  }

  const exitPromises = [];
  for (const id of exitingIds) {
    const card = fpDeckCards.get(id);
    fpDeckCards.delete(id);
    if (!card) continue;
    if (shouldAnimate) {
      exitPromises.push(animateDeckCardExit(card, "exiting"));
    } else {
      card.remove();
    }
  }

  for (let slot = 0; slot < nextIds.length; slot++) {
    const id = nextIds[slot];
    let card = fpDeckCards.get(id);
    if (card) {
      card.dataset.slot = String(slot);
    } else {
      card = h("span", {
        class: "fp-queue-card",
        dataset: { trackId: id, slot: String(slot) },
      });
      fpDeckCards.set(id, card);
      fpQueueLayers.appendChild(card);
    }
  }

  fpDeckOrder = nextIds;

  if (nextIds.length === 0 && exitPromises.length > 0) {
    const token = ++fpDeckDrainToken;
    Promise.allSettled(exitPromises).then(() => {
      if (token !== fpDeckDrainToken || (store.radio.queue?.length || 0) > 0) return;
      if (fpQueueDock) fpQueueDock.dataset.draining = "false";
      clearQueueTriggerLabels();
    });
    return true;
  }

  return false;
}

function handleQueueSupportVote(item) {
  const nick = getDisplayNick().trim();
  if (!nick || nick === t.common.anonymous) {
    openOrderDialog(item);
    return;
  }
  wsRequestTrack({ trackId: item.id, nick });
}

function setFloatingQueueOpen(nextOpen, { restoreFocus = false } = {}) {
  const hasQueue = isPersonalStreamActive()
    ? (store.personal.tracks?.length || 0) > 0
    : (store.radio.queue?.length || 0) > 0;
  const open = Boolean(nextOpen && hasQueue);
  const changed = fpQueueOpen !== open;
  fpQueueOpen = open;

  if (fpQueueDock) {
    fpQueueDock.dataset.open = open ? "true" : "false";
  }
  if (fpQueueTrigger) {
    fpQueueTrigger.setAttribute("aria-expanded", open ? "true" : "false");
    fpQueueTrigger.tabIndex = !hasQueue || open ? -1 : 0;
  }
  if (fpQueuePanel) {
    fpQueuePanel.setAttribute("aria-hidden", open ? "false" : "true");
    fpQueuePanel.inert = !open;
  }

  if (changed && open) {
    if (!isPersonalStreamActive() && fpQueueList) {
      requestAnimationFrame(() => {
        if (fpQueueList) fpQueueList.scrollTop = fpQueueList.scrollHeight;
      });
    }
    fpQueueCollapseBtn?.focus({ preventScroll: true });
  } else if (changed && !open && restoreFocus && hasQueue) {
    fpQueueTrigger?.focus({ preventScroll: true });
  }
}

function updateFloatingPlayerQueue() {
  if (!fpQueueDock || !fpQueueList) return;
  const isPersonal = isPersonalStreamActive();

  if (isPersonal) {
    const tracks = store.personal.tracks || [];
    const curIdx = store.personal.currentIndex;
    const count = tracks.length;
    const hasQueue = count > 0;
    const wasQueueOpen = fpQueueOpen;

    fpQueueDock.dataset.hasQueue = hasQueue ? "true" : "false";
    fpQueueDock.dataset.depth = String(Math.min(count, MAX_DECK_CARDS));
    fpQueueDock.dataset.mode = "personal";

    if (!hasQueue && fpQueueOpen) {
      setFloatingQueueOpen(false);
    }

    syncFloatingQueueDeck(tracks, { wasQueueOpen, promotedTrackId: "" });

    if (fpQueueHeadTitleText) {
      fpQueueHeadTitleText.textContent = store.personal.source?.title
        ? `Особистий потік · ${store.personal.source.title}`
        : "Особистий потік";
    }
    if (fpQueueAutoRemoveBtn) {
      const autoRm = Boolean(store.personal.autoRemovePlayed);
      fpQueueAutoRemoveBtn.hidden = false;
      fpQueueAutoRemoveBtn.classList.toggle("is-active", autoRm);
      fpQueueAutoRemoveBtn.setAttribute("aria-pressed", String(autoRm));
      fpQueueAutoRemoveBtn.title = autoRm
        ? "Прибирати прослухані треки з черги (увімкнено)"
        : "Прибирати прослухані треки з черги (вимкнено)";
    }
    if (fpQueueHeadActionBtn) {
      fpQueueHeadActionBtn.replaceChildren(icon("trash", "sm"), "Очистити");
      fpQueueHeadActionBtn.onclick = () => {
        clearPersonalQueue();
        setFloatingQueueOpen(false);
      };
    }
    if (fpQueueTrigger) {
      fpQueueTrigger.disabled = !hasQueue;
      fpQueueTrigger.tabIndex = !hasQueue || fpQueueOpen ? -1 : 0;
      fpQueueTrigger.setAttribute("aria-label", hasQueue ? `Особистий потік (${count})` : "Особистий потік");
    }
    if (hasQueue) {
      if (fpQueueCountEl) {
        fpQueueCountEl.textContent = `${curIdx + 1}/${count} · Особистий`;
      }
      const nextTrack = tracks[curIdx + 1] || (store.personal.repeat === "all" && count > 1 ? tracks[0] : null);
      if (fpQueueNextEl) {
        fpQueueNextEl.textContent = nextTrack ? `${t.radio.queueNext}: ${nextTrack.title}` : store.personal.source?.title || "";
        fpQueueNextEl.title = nextTrack ? `${nextTrack.title} — ${nextTrack.artistDisplay}` : "";
      }
    } else {
      clearQueueTriggerLabels();
    }
    if (fpQueueHeadBadge) {
      fpQueueHeadBadge.textContent = String(count);
    }

    const sig = `personal:${curIdx}:${store.personal.playing ? 1 : 0}:${store.personal.source?.title || ""}:${tracks.map((tr) => tr.id).join("|")}`;
    if (sig === lastRenderedQueueKey) return;
    lastRenderedQueueKey = sig;

    const prevScrollTop = fpQueueList.scrollTop;
    fpQueueList.replaceChildren(
      ...tracks.map((item, idx) => {
        const isCurrent = idx === curIdx;
        return h(
          "div",
          {
            class: `list-row fp-queue-row fp-personal-row${isCurrent ? " is-next is-current" : ""}`,
            onclick: (e) => {
              if (e.target instanceof Element && e.target.closest("a, button")) return;
              jumpToPersonalIndex(idx);
            },
          },
          h(
            "span",
            { class: `fp-queue-pos num${isCurrent ? " is-next" : ""}` },
            isCurrent ? icon("play", "sm") : String(idx + 1),
          ),
          createPosterEl(item.animePoster, item.animeTitle, "thumb fp-queue-thumb"),
          h(
            "div",
            { class: "row-main" },
            h("strong", { title: item.title }, item.title),
            h(
              "small",
              { title: `${item.artistDisplay} · ${item.animeTitle}` },
              renderMetaLinks(item, { onNavigate: () => setFloatingQueueOpen(false) }),
            ),
          ),
          h(
            "div",
            { class: "row-actions" },
            h("span", { class: "duration" }, fmtDuration(item.duration)),
            h(
              "button",
              {
                type: "button",
                class: "btn subtle sm icon-only",
                title: "Прибрати з особистого потоку",
                "aria-label": "Прибрати з особистого потоку",
                onclick: (e) => {
                  e.stopPropagation();
                  removeFromPersonalQueue(idx);
                },
              },
              icon("x", "sm"),
            ),
          ),
        );
      }),
    );
    fpQueueList.scrollTop = prevScrollTop;
    return;
  }

  fpQueueDock.dataset.mode = "live";
  if (fpQueueAutoRemoveBtn) {
    fpQueueAutoRemoveBtn.hidden = true;
  }
  if (fpQueueHeadTitleText) {
    fpQueueHeadTitleText.textContent = t.radio.queueDockTitle;
  }
  if (fpQueueHeadActionBtn) {
    fpQueueHeadActionBtn.replaceChildren(icon("musicPlus", "sm"), t.radio.queueOrderAction);
    fpQueueHeadActionBtn.onclick = () => openSearchModal();
  }

  const queue = store.radio.queue || [];
  const count = queue.length;
  const hasQueue = count > 0;
  const wasQueueOpen = fpQueueOpen;

  fpQueueDock.dataset.hasQueue = hasQueue ? "true" : "false";
  fpQueueDock.dataset.depth = String(Math.min(count, MAX_DECK_CARDS));

  if (!hasQueue && fpQueueOpen) {
    setFloatingQueueOpen(false);
  }

  const promotedTrackId = store.radio.current?.id ? String(store.radio.current.id) : "";
  const isDraining = syncFloatingQueueDeck(queue, { wasQueueOpen, promotedTrackId });
  const isDrainActive = isDraining || fpQueueDock.dataset.draining === "true";

  if (fpQueueTrigger) {
    fpQueueTrigger.disabled = !hasQueue;
    fpQueueTrigger.tabIndex = !hasQueue || fpQueueOpen ? -1 : 0;
    fpQueueTrigger.setAttribute("aria-label", hasQueue ? t.radio.queueExpandAria(count) : t.radio.queueDockTitle);
  }

  if (hasQueue) {
    if (fpQueueCountEl) {
      fpQueueCountEl.textContent = t.radio.queueCount(count);
    }
    const nextTrack = queue[0];
    if (fpQueueNextEl) {
      fpQueueNextEl.textContent = nextTrack ? `${t.radio.queueNext}: ${nextTrack.title}` : "";
      fpQueueNextEl.title = nextTrack ? `${nextTrack.title} — ${nextTrack.artistDisplay}` : "";
      const nextId = nextTrack?.id ? String(nextTrack.id) : "";
      if (
        nextId &&
        fpLastNextTrackId &&
        nextId !== fpLastNextTrackId &&
        !wasQueueOpen &&
        !prefersReducedMotion() &&
        typeof fpQueueNextEl.animate === "function"
      ) {
        for (const anim of fpQueueNextEl.getAnimations?.() || []) anim.cancel();
        fpQueueNextEl.animate(
          [
            { opacity: 0, transform: "translateY(4px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        );
      }
      fpLastNextTrackId = nextId;
    }
  } else {
    fpLastNextTrackId = "";
    if (!isDrainActive) {
      clearQueueTriggerLabels();
    }
  }
  if (fpQueueHeadBadge) {
    fpQueueHeadBadge.textContent = String(count);
  }

  const sig = queue
    .map(
      (item) =>
        `${item.id}:${item.votesCount}:${(item.votes || [])
          .map((v) => `${v.nick}:${v.isMine ? 1 : 0}`)
          .join(",")}:${item.target || ""}:${item.message || ""}`,
    )
    .join("|");

  if (sig === lastRenderedQueueKey) return;
  lastRenderedQueueKey = sig;

  const prevScrollTop = fpQueueList.scrollTop;
  const wasAtBottom = fpQueueList.scrollHeight - prevScrollTop - fpQueueList.clientHeight < 24;
  const clientHasVote = queue.some((item) => (item.votes || []).some((v) => v.isMine));

  // Reverse visual order so #1 (next up) sits at the bottom right above the player bar, and #2, #3... stack upward
  fpQueueList.replaceChildren(
    ...queue
      .map((item, idx) => ({ item, idx }))
      .reverse()
      .map(({ item, idx }) => {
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
            onclick: () => handleQueueSupportVote(item),
          },
          icon("add", "sm"),
        );
      }

      return h(
        "div",
        { class: `list-row fp-queue-row${idx === 0 ? " is-next" : ""}` },
        h(
          "span",
          {
            class: `fp-queue-pos num${idx === 0 ? " is-next" : ""}`,
            title: idx === 0 ? "Гратиме наступною" : `Позиція в черзі: ${idx + 1}`,
          },
          String(idx + 1),
        ),
        createPosterEl(item.animePoster, item.animeTitle, "thumb fp-queue-thumb"),
        h(
          "div",
          { class: "row-main" },
          h("strong", { title: item.title }, item.title),
          h(
            "small",
            { title: `${item.artistDisplay} · ${item.animeTitle}` },
            renderMetaLinks(item, { onNavigate: () => setFloatingQueueOpen(false) }),
          ),
          dedParts.length
            ? h("div", { class: "queue-note", title: dedParts.join(" — ") }, dedParts.join(" — "))
            : h("small", { title: `Голосували: ${voterNames}` }, `@${item.requestedBy}`),
        ),
        h(
          "div",
          { class: "vote fp-queue-vote", title: `Голосували: ${voterNames}` },
          voteBtn,
          h("span", { class: "num mono" }, String(item.votesCount)),
        ),
      );
    }),
  );

  fpQueueList.scrollTop = wasAtBottom ? fpQueueList.scrollHeight : prevScrollTop;
}

function mountFloatingPlayerBar() {
  const bar = document.getElementById("player-bar");
  if (!bar) return;

  fpQueueHeadTitleText = h("span", null, t.radio.queueDockTitle);
  fpQueueHeadBadge = h("span", { class: "badge accent num" }, "0");
  fpQueueAutoRemoveBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle sm fp-queue-autoremove",
      hidden: true,
      "aria-pressed": String(Boolean(store.personal.autoRemovePlayed)),
      title: "Прибирати прослухані треки з черги (вимкнено)",
      onclick: () => {
        const next = togglePersonalAutoRemove();
        showToast(
          next
            ? "Прослухані треки автоматично видалятимуться з черги"
            : "Прослухані треки залишатимуться в черзі",
          "info",
        );
      },
    },
    icon("check", "sm"),
    "Прибирати",
  );
  fpQueueHeadActionBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle sm",
      onclick: () => openSearchModal(),
    },
    icon("musicPlus", "sm"),
    t.radio.queueOrderAction,
  );
  fpQueueCollapseBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle icon-only sm fp-queue-close",
      title: t.radio.queueCollapseAria,
      "aria-label": t.radio.queueCollapseAria,
      onclick: () => setFloatingQueueOpen(false, { restoreFocus: true }),
    },
    icon("chevronDown", "sm"),
  );
  fpQueueList = h("div", { class: "fp-queue-list" });

  fpQueuePanel = h(
    "section",
    {
      id: "fp-queue-panel",
      class: "fp-queue-panel",
      role: "region",
      "aria-label": t.radio.queueDockTitle,
      "aria-hidden": "true",
    },
    h(
      "div",
      { class: "fp-queue-panel-clip" },
      h(
        "div",
        { class: "fp-queue-sheet" },
        h(
          "div",
          { class: "fp-queue-head" },
          h(
            "div",
            { class: "fp-queue-head-title" },
            icon("queue", "sm"),
            fpQueueHeadTitleText,
            fpQueueHeadBadge,
          ),
          h(
            "div",
            { class: "fp-queue-head-actions" },
            fpQueueAutoRemoveBtn,
            fpQueueHeadActionBtn,
            fpQueueCollapseBtn,
          ),
        ),
        fpQueueList,
      ),
    ),
  );
  fpQueuePanel.inert = true;

  fpQueueCountEl = h("span", { class: "fp-queue-count num" });
  fpQueueNextEl = h("span", { class: "fp-queue-next truncate" });
  fpDeckCards.clear();
  fpDeckOrder = [];
  fpDeckDrainToken += 1;
  fpLastNextTrackId = "";
  fpQueueLayers = h("span", { class: "fp-queue-layers", "aria-hidden": "true" });

  fpQueueTrigger = h(
    "button",
    {
      type: "button",
      class: "fp-queue-trigger",
      "aria-expanded": "false",
      "aria-controls": "fp-queue-panel",
      onclick: () => setFloatingQueueOpen(!fpQueueOpen),
    },
    fpQueueLayers,
    h(
      "span",
      { class: "fp-queue-pill" },
      h("span", { class: "fp-queue-dot", "aria-hidden": "true" }),
      icon("queue", "sm"),
      fpQueueCountEl,
      fpQueueNextEl,
      h(
        "span",
        { class: "fp-queue-cta", "aria-hidden": "true" },
        h("span", { class: "fp-queue-cta-inner" }, t.radio.queueExpand),
      ),
      h("span", { class: "fp-queue-chev", "aria-hidden": "true" }, icon("chevronDown", "sm")),
    ),
  );

  fpQueueDock = h(
    "div",
    {
      class: "fp-queue-dock",
      dataset: { hasQueue: "false", open: "false", depth: "0", draining: "false" },
    },
    fpQueuePanel,
    fpQueueTrigger,
  );

  fpProgressFill = h("div", { class: "fp-progress-fill" });
  fpProgressKnob = h("span", { class: "fp-progress-knob", "aria-hidden": "true" });
  fpProgressWrap = h(
    "div",
    { class: "fp-progress" },
    fpProgressFill,
    fpProgressKnob,
  );
  fpProgressScrub = attachSeekScrub(fpProgressWrap, {
    canSeek: () => isPersonalStreamActive() && Boolean(getActivePlaybackTrack()),
    getDuration: () => Number(store.audio.duration || 0),
    onPreview: (ratio, dur) => {
      fpProgressWrap.style.setProperty("--fp-progress", ratio.toFixed(4));
      if (fpTimeEl) {
        const nextText = `${fmtDuration(ratio * dur)} / ${fmtDuration(dur)}`;
        lastProgressText = nextText;
        fpTimeEl.textContent = nextText;
      }
    },
    onCommit: (ratio, dur) => seekPersonal(ratio * dur),
    onCancel: () => updateFloatingPlayerProgress(),
  });
  fpTrackWrap = h("button", {
    type: "button",
    class: "fp-track",
    onclick: () => {
      const cur = getActivePlaybackTrack();
      const animeTitle = cur?.animeTitle?.trim();
      if (animeTitle) navigate(catalogRoute(animeTitle));
    },
  });

  const vizHost = h(
    "div",
    { class: "fp-visualizer", title: "Аудіо-реактивна візуалізація спектру" },
    h("div", { class: "fp-visualizer-idle", "aria-hidden": "true" }),
  );

  fpTimeEl = h("span", { class: "fp-time" }, "0:00 / 0:00");

  fpVolBtn = h("button", {
    type: "button",
    class: "btn subtle icon-only sm",
    "aria-label": "Вимкнути або увімкнути звук",
    onclick: () => toggleMute(),
  });

  fpVolSlider = h("input", {
    type: "range",
    class: "slider",
    min: "0",
    max: "100",
    value: String(Math.round((store.audio.muted ? 0 : store.audio.volume) * 100)),
    "aria-label": "Гучність",
    oninput: (e) => {
      setVolume(Number(e.target.value) / 100);
      syncSliderFill(e.target);
    },
  });
  syncSliderFill(fpVolSlider);

  fpFavSlot = h("div", { class: "fp-fav-slot" });
  fpLiveReactSlot = h("div", { class: "fp-live-react-slot" }, createLiveReactionsButton());
  fpPersonalSlot = h("div", { class: "fp-personal-controls" });
  fpAdminSlot = h("div", { class: "fp-admin-extra" });

  fpPlayBtn = h("button", {
    type: "button",
    class: "fp-play-btn",
    "aria-label": t.radio.play,
    onclick: () => toggleListening(),
  });

  fpSleepBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle icon-only sm fp-sleep-btn",
      title: "Таймер сну",
      "aria-label": "Таймер сну",
      onclick: () => openSleepTimerDialog(),
    },
    icon("moon", "sm"),
  );
  syncFloatingSleepButton();

  fpPipBtn = null;
  if (isDocumentPiPSupported()) {
    fpPipBtn = h(
      "button",
      {
        type: "button",
        class: `btn subtle icon-only sm fp-pip-btn${isPiPOpen() ? " is-active" : ""}`,
        title: "Відкріпити міні-плеєр поверх вікон (Picture-in-Picture)",
        "aria-label": "Плаваюче вікно плеєра",
        "aria-pressed": String(isPiPOpen()),
        onclick: () => togglePiPPlayer(),
      },
      icon("pip", "sm"),
    );
    onPiPStateChange((open) => {
      if (fpPipBtn) {
        fpPipBtn.classList.toggle("is-active", open);
        fpPipBtn.setAttribute("aria-pressed", String(open));
        fpPipBtn.title = open ? "Закрити плаваюче вікно плеєра" : "Відкріпити міні-плеєр поверх вікон (Picture-in-Picture)";
      }
      syncPlayerMoreIndicator();
      if (isPlayerMoreOpen()) renderPlayerMorePopover();
    });
  }

  ensurePlayerMorePopover();
  fpMoreBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle icon-only sm fp-more-btn",
      popovertarget: "fp-more-popover",
      popovertargetaction: "toggle",
      "aria-controls": "fp-more-popover",
      "aria-expanded": "false",
      title: "Більше дій плеєра",
      "aria-label": "Більше дій плеєра",
      onclick: () => {
        if (supportsPopover()) return;
        const pop = ensurePlayerMorePopover();
        const nextOpen = !pop.classList.contains("is-open");
        if (nextOpen) {
          renderPlayerMorePopover();
          positionPlayerMoreFallback();
        }
        pop.classList.toggle("is-open", nextOpen);
        syncPlayerMoreExpanded();
      },
    },
    icon("more", "sm"),
  );

  const vizCrownSlot = h("div", { class: "fp-viz-crown", "aria-hidden": "true" });
  const vizBgSlot = h("div", { class: "fp-viz-bg", "aria-hidden": "true" });
  const vizScrim = h("div", { class: "fp-viz-scrim", "aria-hidden": "true" });

  fpSurface = h(
    "div",
    { class: "fp-surface" },
    fpProgressWrap,
    vizBgSlot,
    vizScrim,
    fpTrackWrap,
    vizHost,
    h(
      "div",
      { class: "fp-right" },
      fpTimeEl,
      h("div", { class: "fp-vol" }, fpVolBtn, fpVolSlider),
      fpFavSlot,
      fpPersonalSlot,
      fpLiveReactSlot,
      fpSleepBtn,
      fpPipBtn,
      fpMoreBtn,
      fpPlayBtn,
      fpAdminSlot,
    ),
  );
  fpStage = h("div", { class: "fp-stage" }, vizCrownSlot, createSnowcapEl("player"), fpSurface);
  lastRenderedTrackId = "";

  bar.replaceChildren(fpQueueDock, fpStage);

  // Mount real FFT/TimeDomain visualizer supporting all 6 placements & 8 styles
  mountPlayerVisualizer({
    barEl: bar,
    surfaceEl: fpSurface,
    centerSlot: vizHost,
    bgSlot: vizBgSlot,
    crownSlot: vizCrownSlot,
  });

  updateFloatingPlayerTrack();
  updateFloatingPlayerControls();
  updateFloatingPlayerProgress();
  updateFloatingPlayerQueue();
}

function updateFloatingPlayerTrack() {
  if (!fpTrackWrap) return;
  const isPersonal = isPersonalStreamActive();
  const cur = getActivePlaybackTrack();
  const isPaused = !isPersonal && !cur && Boolean(store.radio.broadcastPaused);
  fpTrackWrap.disabled = !cur?.animeTitle?.trim();
  fpTrackWrap.title = fpTrackWrap.disabled ? "" : `Знайти «${cur.animeTitle}» у каталозі`;
  const nextTrackId = cur?.id ? String(cur.id) : "";
  const key = cur
    ? `${isPersonal ? "P" : "L"}:${cur.id}:${cur.title}:${cur.artistDisplay}:${cur.animePoster || ""}`
    : isPersonal
    ? "PERSONAL_EMPTY"
    : isPaused
    ? "PAUSED"
    : "SILENCE";
  if (key === lastRenderedTrackKey) return;
  lastRenderedTrackKey = key;

  const trackChanged = Boolean(lastRenderedTrackId && nextTrackId !== lastRenderedTrackId);
  const shouldAnimate = trackChanged && fpSurface && fpStage && !prefersReducedMotion() && !document.hidden;
  const promotedFromDeck = Boolean(!isPersonal && nextTrackId && fpDeckOrder[0] === nextTrackId);

  if (shouldAnimate) {
    spawnFallingPlayerGhost();
  }

  fpTrackWrap.replaceChildren(
    createPosterEl(cur?.animePoster, cur?.animeTitle || "", "fp-thumb"),
    h(
      "div",
      { class: "fp-meta" },
      h(
        "div",
        { class: "fp-title" },
        cur
          ? cur.title
          : isPersonal
          ? "Особистий потік порожній"
          : isPaused
          ? t.radio.broadcastPausedTitle
          : t.silence,
      ),
      h(
        "div",
        { class: "fp-sub" },
        cur
          ? cur.artistDisplay
          : isPersonal
          ? "Запустіть плейлист або трек у каталозі"
          : isPaused
          ? "Черга замовлень відкрита"
          : t.silenceSub,
      ),
    ),
  );

  if (shouldAnimate && nextTrackId) {
    animatePlayerCardAdvance({ promotedFromDeck });
  }

  lastRenderedTrackId = nextTrackId;
}

let lastControlsVolSig = "";
let lastControlsPlaySig = "";
let lastControlsFavSig = "";
let lastControlsPersonalSig = "";
let lastControlsAdminSig = "";
let lastSleepBtnSig = "";

function isPlayerMoreOpen() {
  if (!fpMorePopover) return false;
  return supportsPopover()
    ? fpMorePopover.matches(":popover-open")
    : fpMorePopover.classList.contains("is-open");
}

function syncPlayerMoreExpanded() {
  if (fpMoreBtn) {
    fpMoreBtn.setAttribute("aria-expanded", String(isPlayerMoreOpen()));
  }
}

function closePlayerMorePopover() {
  if (!fpMorePopover || !isPlayerMoreOpen()) return;
  if (supportsPopover()) {
    try {
      fpMorePopover.hidePopover();
    } catch {}
  } else {
    fpMorePopover.classList.remove("is-open");
  }
  syncPlayerMoreExpanded();
}

function positionPlayerMoreFallback() {
  if (!fpMorePopover || !fpMoreBtn) return;
  if (typeof CSS !== "undefined" && CSS.supports?.("position-area: block-start")) return;
  const rect = fpMoreBtn.getBoundingClientRect();
  const popW = Math.min(276, window.innerWidth - 16);
  const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.right - popW));
  const bottom = Math.max(12, window.innerHeight - rect.top + 8);
  fpMorePopover.style.left = `${Math.round(left)}px`;
  fpMorePopover.style.right = "auto";
  fpMorePopover.style.top = "auto";
  fpMorePopover.style.bottom = `${Math.round(bottom)}px`;
}

function ensurePlayerMorePopover() {
  if (fpMorePopover && fpMorePopover.isConnected) return fpMorePopover;
  fpMorePopover = h("div", {
    id: "fp-more-popover",
    popover: "auto",
    class: "fp-more-popover",
    "aria-label": "Додаткові дії плеєра",
  });
  fpMorePopover.addEventListener("beforetoggle", (e) => {
    if (e.newState === "open") {
      renderPlayerMorePopover();
      requestAnimationFrame(positionPlayerMoreFallback);
    }
  });
  fpMorePopover.addEventListener("toggle", syncPlayerMoreExpanded);
  document.body.appendChild(fpMorePopover);
  return fpMorePopover;
}

function syncPlayerMoreIndicator() {
  if (!fpMoreBtn) return;
  const pinnedSet = new Set(getPinnedPlayerActions());
  const hasActiveHidden =
    (!pinnedSet.has("sleepTimer") && isSleepTimerActive(store.sleepTimer)) ||
    (isDocumentPiPSupported() && !pinnedSet.has("pip") && isPiPOpen());
  fpMoreBtn.classList.toggle("has-active-hidden", hasActiveHidden);
}

function renderPlayerMorePopover() {
  const pop = ensurePlayerMorePopover();
  const pinnedSet = new Set(getPinnedPlayerActions());
  const isPersonal = isPersonalStreamActive();
  const cur = getActivePlaybackTrack();
  const sections = [];

  if (!isPersonal && cur && !pinnedSet.has("reactions")) {
    const mineSet = new Set(Array.isArray(store.radio.liveReactions?.mine) ? store.radio.liveReactions.mine : []);
    sections.push(
      h(
        "div",
        { class: "fp-more-reactions", role: "group", "aria-label": "Живі реакції в етер" },
        ...LIVE_REACTION_EMOJIS.map((em) => {
          const isMine = mineSet.has(em);
          return h(
            "button",
            {
              type: "button",
              class: `fp-more-react-btn${isMine ? " is-mine" : ""}`,
              "aria-pressed": String(isMine),
              title: `Реакція ${em} на трек`,
              onclick: (e) => {
                e.stopPropagation();
                sendLiveReaction(em);
              },
            },
            em,
          );
        }),
      ),
    );
  }

  const actionItems = [];
  if (cur) {
    if (!pinnedSet.has("favorite")) {
      const btn = createFavoriteButton(cur, { size: "sm", withLabel: true, subtle: true });
      btn.classList.add("fp-more-item");
      actionItems.push(btn);
    }
    if (!pinnedSet.has("playlistAdd")) {
      const btn = createPlaylistAddButton(cur, { size: "sm", withLabel: true, subtle: true });
      btn.classList.add("fp-more-item");
      btn.addEventListener("click", () => closePlayerMorePopover());
      actionItems.push(btn);
    }
    if (!pinnedSet.has("verify") || !pinnedSet.has("report")) {
      const [verifyBtn, reportBtn] = createTrackReviewButtons(cur, true, { withLabel: true });
      if (!pinnedSet.has("verify")) {
        verifyBtn.classList.add("fp-more-item");
        verifyBtn.addEventListener("click", () => closePlayerMorePopover());
        actionItems.push(verifyBtn);
      }
      if (!pinnedSet.has("report")) {
        reportBtn.classList.add("fp-more-item");
        reportBtn.addEventListener("click", () => closePlayerMorePopover());
        actionItems.push(reportBtn);
      }
    }
  }

  if (!pinnedSet.has("sleepTimer")) {
    const st = store.sleepTimer;
    const sleepActive = isSleepTimerActive(st);
    const sleepBadge = sleepActive
      ? st.mode === "end_of_track"
        ? "До кінця"
        : formatSleepRemaining(getSleepTimerRemainingNowMs())
      : null;
    actionItems.push(
      h(
        "button",
        {
          type: "button",
          class: `btn subtle sm fp-more-item${sleepActive ? " is-active" : ""}`,
          "aria-pressed": String(sleepActive),
          onclick: () => {
            closePlayerMorePopover();
            openSleepTimerDialog();
          },
        },
        icon("moon", "sm"),
        h("span", { class: "fp-more-item-label" }, "Таймер сну"),
        sleepBadge ? h("span", { class: "badge accent num fp-more-item-badge" }, sleepBadge) : null,
      ),
    );
  }

  if (isDocumentPiPSupported() && !pinnedSet.has("pip")) {
    const pipActive = isPiPOpen();
    actionItems.push(
      h(
        "button",
        {
          type: "button",
          class: `btn subtle sm fp-more-item${pipActive ? " is-active" : ""}`,
          "aria-pressed": String(pipActive),
          onclick: () => {
            closePlayerMorePopover();
            togglePiPPlayer();
          },
        },
        icon("pip", "sm"),
        h("span", { class: "fp-more-item-label" }, pipActive ? "Закрити міні-плеєр" : "Міні-плеєр (PiP)"),
      ),
    );
  }

  if (actionItems.length) {
    sections.push(h("div", { class: "fp-more-group" }, ...actionItems));
  }

  if (store.session.isAdmin && !isPersonal && !pinnedSet.has("admin")) {
    const toggleBroadcast = async (pauseNext) => {
      closePlayerMorePopover();
      try {
        await setBroadcastPausedApi(pauseNext);
      } catch (err) {
        showToast(err.message, "err");
      }
    };
    const adminItems = [];
    if (store.radio.broadcastPaused) {
      adminItems.push(
        h(
          "button",
          {
            type: "button",
            class: "btn subtle sm fp-more-item is-active",
            onclick: () => toggleBroadcast(false),
          },
          icon("radio", "sm"),
          h("span", { class: "fp-more-item-label" }, t.radio.resumeBroadcast),
        ),
      );
    } else if (cur) {
      if (cur.mood) {
        const moodVerified = Boolean(cur.moodLocked);
        adminItems.push(
          h(
            "button",
            {
              type: "button",
              class: `btn subtle sm fp-more-item${moodVerified ? " is-active" : ""}`,
              onclick: async () => {
                closePlayerMorePopover();
                try {
                  if (moodVerified) await unverifyTrackMood(cur);
                  else await verifyTrackMood(cur);
                } catch (err) {
                  showToast(err.message, "err");
                }
              },
            },
            icon("verified", "sm"),
            h("span", { class: "fp-more-item-label" }, moodVerified ? "Зняти верифікацію настрою" : "Верифікувати настрій"),
          ),
        );
      }
      adminItems.push(
        h(
          "button",
          {
            type: "button",
            class: "btn subtle sm fp-more-item",
            onclick: () => {
              closePlayerMorePopover();
              openYtmVersionModal(cur);
            },
          },
          icon("sync", "sm"),
          h("span", { class: "fp-more-item-label" }, t.radio.changeVersion),
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn subtle sm fp-more-item",
            onclick: async () => {
              closePlayerMorePopover();
              try {
                await apiRequest("/api/admin/radio/skip", { method: "POST" });
              } catch (err) {
                showToast(err.message, "err");
              }
            },
          },
          icon("skip", "sm"),
          h("span", { class: "fp-more-item-label" }, t.radio.skipTrack),
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn subtle sm fp-more-item",
            onclick: () => toggleBroadcast(true),
          },
          icon("pause", "sm"),
          h("span", { class: "fp-more-item-label" }, t.radio.pauseBroadcast),
        ),
      );
    }
    if (adminItems.length) {
      sections.push(
        h("div", { class: "fp-more-sep" }),
        h("div", { class: "fp-more-section-label" }, "Етер (адмін)"),
        h("div", { class: "fp-more-group" }, ...adminItems),
      );
    }
  }

  sections.push(
    h("div", { class: "fp-more-sep" }),
    h(
      "button",
      {
        type: "button",
        class: "btn subtle sm fp-more-item fp-more-customize",
        onclick: () => {
          closePlayerMorePopover();
          navigate("/settings#settings-ui");
        },
      },
      icon("settings", "sm"),
      h("span", { class: "fp-more-item-label" }, "Налаштувати кнопки"),
    ),
  );

  pop.replaceChildren(...sections);
}

function syncFloatingSleepButton() {
  if (!fpSleepBtn) return;
  const st = store.sleepTimer;
  const active = isSleepTimerActive(st);
  const label =
    st.mode === "end_of_track"
      ? "До кінця"
      : st.mode === "duration"
      ? formatSleepRemaining(getSleepTimerRemainingNowMs())
      : "";
  const sig = `${active ? 1 : 0}:${st.mode}:${label}:${st.fading ? 1 : 0}`;
  if (sig === lastSleepBtnSig) return;
  lastSleepBtnSig = sig;
  fpSleepBtn.classList.toggle("is-active", active);
  fpSleepBtn.classList.toggle("is-fading", Boolean(st.fading));
  fpSleepBtn.classList.toggle("icon-only", !active);
  fpSleepBtn.setAttribute("aria-pressed", String(active));
  fpSleepBtn.title = active
    ? st.mode === "end_of_track"
      ? "Таймер сну: зупинка наприкінці треку"
      : `Таймер сну: залишилось ${label}`
    : "Таймер сну";
  fpSleepBtn.setAttribute("aria-label", fpSleepBtn.title);
  if (active) {
    fpSleepBtn.replaceChildren(
      icon("moon", "sm"),
      h("span", { class: "fp-sleep-label num" }, label),
    );
  } else {
    fpSleepBtn.replaceChildren(icon("moon", "sm"));
  }
  syncPlayerMoreIndicator();
  if (isPlayerMoreOpen()) renderPlayerMorePopover();
}
let lastProgressText = "";
let lastRadioTitlebarSig = "";
let lastPersonalTitlebarSig = "";
let lastRadioNavSig = "";

function updateFloatingPlayerControls() {
  const isPersonal = isPersonalStreamActive();
  const cur = getActivePlaybackTrack();
  const listening = isPersonal ? Boolean(store.personal.playing) : store.audio.listening;

  if (fpProgressWrap) {
    fpProgressWrap.classList.toggle("is-seekable", Boolean(isPersonal && cur));
    fpProgressWrap.title = isPersonal && cur ? "Натисніть або перетягніть, щоб перемотати трек" : "";
  }

  if (fpVolBtn) {
    const iconName = volumeIconName();
    const volSig = `${iconName}:${store.audio.muted ? 1 : 0}`;
    if (volSig !== lastControlsVolSig) {
      lastControlsVolSig = volSig;
      fpVolBtn.replaceChildren(icon(iconName, "sm"));
      fpVolBtn.title = store.audio.muted ? "Увімкнути звук" : "Вимкнути звук";
    }
  }
  if (fpVolSlider) {
    const val = Math.round((store.audio.muted ? 0 : store.audio.volume) * 100);
    if (Number(fpVolSlider.value) !== val) {
      fpVolSlider.value = String(val);
      syncSliderFill(fpVolSlider);
    }
  }
  if (fpPlayBtn) {
    const playSig = `${isPersonal ? 1 : 0}:${cur ? 1 : 0}:${listening ? 1 : 0}`;
    if (playSig !== lastControlsPlaySig) {
      lastControlsPlaySig = playSig;
      fpPlayBtn.disabled = !cur;
      const playLabel = isPersonal
        ? listening
          ? "Пауза"
          : "Відтворити"
        : listening
        ? t.radio.stop
        : t.radio.play;
      fpPlayBtn.setAttribute("aria-label", playLabel);
      fpPlayBtn.title = playLabel;
      fpPlayBtn.replaceChildren(icon(listening ? (isPersonal ? "pause" : "stop") : "play"));
    }
  }
  const pinnedActions = getPinnedPlayerActions();
  const pinnedSet = new Set(pinnedActions);
  const pinnedKey = pinnedActions.join(",");

  if (fpLiveReactSlot) {
    fpLiveReactSlot.hidden = !pinnedSet.has("reactions");
  }
  if (fpSleepBtn) {
    fpSleepBtn.hidden = !pinnedSet.has("sleepTimer");
  }
  if (fpPipBtn) {
    fpPipBtn.hidden = !pinnedSet.has("pip");
  }
  syncPlayerMoreIndicator();

  if (fpFavSlot) {
    const favSig = cur
      ? [pinnedKey, cur.id, cur.reviewVersion, cur.verified, cur.alternatePlayback, cur.ytmVideoId,
          store.session.user?.id, store.session.isAdmin, store.session.favoriteTrackIds?.has(cur.id),
          store.session.playlistTrackIds?.has(cur.id), store.session.myPlaylists?.length].join(":")
      : "";
    if (favSig !== lastControlsFavSig) {
      lastControlsFavSig = favSig;
      if (cur) {
        const slotBtns = [];
        if (pinnedSet.has("favorite")) slotBtns.push(createFavoriteButton(cur, { size: "sm" }));
        if (pinnedSet.has("playlistAdd")) slotBtns.push(createPlaylistAddButton(cur, { size: "sm" }));
        if (pinnedSet.has("verify") || pinnedSet.has("report")) {
          const [verifyBtn, reportBtn] = createTrackReviewButtons(cur, true);
          if (pinnedSet.has("verify")) slotBtns.push(verifyBtn);
          if (pinnedSet.has("report")) slotBtns.push(reportBtn);
        }
        fpFavSlot.replaceChildren(...slotBtns);
      } else {
        fpFavSlot.replaceChildren();
      }
    }
  }
  if (fpPersonalSlot) {
    const pTracksLen = store.personal.tracks?.length || 0;
    const personalSig = isPersonal
      ? `1:${pTracksLen}:${store.personal.shuffle ? 1 : 0}:${store.personal.repeat}`
      : "0";
    if (personalSig !== lastControlsPersonalSig) {
      lastControlsPersonalSig = personalSig;
      if (isPersonal) {
        const repeatLabel =
          store.personal.repeat === "one"
            ? "Повтор: один трек"
            : store.personal.repeat === "all"
            ? "Повтор: увесь список"
            : "Повтор вимкнено";
        fpPersonalSlot.replaceChildren(
          h(
            "button",
            {
              type: "button",
              class: `btn subtle icon-only sm${store.personal.shuffle ? " is-active" : ""}`,
              "aria-pressed": String(store.personal.shuffle),
              title: store.personal.shuffle ? "Перемішування увімкнено" : "Увімкнути перемішування",
              "aria-label": "Перемішування",
              disabled: pTracksLen < 2,
              onclick: () => togglePersonalShuffle(),
            },
            icon("shuffle", "sm"),
          ),
          h(
            "button",
            {
              type: "button",
              class: "btn subtle icon-only sm",
              title: "Попередній трек",
              "aria-label": "Попередній трек",
              disabled: pTracksLen === 0,
              onclick: () => personalPrev(),
            },
            icon("prev", "sm"),
          ),
          h(
            "button",
            {
              type: "button",
              class: "btn subtle icon-only sm",
              title: "Наступний трек",
              "aria-label": "Наступний трек",
              disabled: pTracksLen === 0,
              onclick: () => personalNext({ manual: true }),
            },
            icon("next", "sm"),
          ),
          h(
            "button",
            {
              type: "button",
              class: `btn subtle icon-only sm${store.personal.repeat !== "off" ? " is-active" : ""}`,
              "aria-pressed": String(store.personal.repeat !== "off"),
              title: repeatLabel,
              "aria-label": repeatLabel,
              disabled: pTracksLen === 0,
              onclick: () => cyclePersonalRepeat(),
            },
            icon(store.personal.repeat === "one" ? "repeatOne" : "repeat", "sm"),
          ),
        );
      } else {
        fpPersonalSlot.replaceChildren();
      }
    }
  }
  if (fpAdminSlot) {
    const showAdminBar = pinnedSet.has("admin") && !isPersonal && store.session.isAdmin;
    const adminSig = `${showAdminBar ? 1 : 0}:${store.radio.broadcastPaused ? 1 : 0}:${cur?.id || ""}`;
    if (adminSig !== lastControlsAdminSig) {
      lastControlsAdminSig = adminSig;
      if (!showAdminBar) {
        fpAdminSlot.replaceChildren();
      } else {
        const toggleBroadcastFromBar = async (pauseNext) => {
          try {
            await setBroadcastPausedApi(pauseNext);
          } catch (err) {
            showToast(err.message, "err");
          }
        };
        if (store.radio.broadcastPaused) {
          fpAdminSlot.replaceChildren(
            h(
              "button",
              {
                type: "button",
                class: "btn accent icon-only sm",
                title: t.radio.resumeBroadcast,
                "aria-label": t.radio.resumeBroadcast,
                onclick: () => toggleBroadcastFromBar(false),
              },
              icon("radio", "sm"),
            ),
          );
        } else if (cur) {
          fpAdminSlot.replaceChildren(
            h(
              "button",
              {
                type: "button",
                class: "btn subtle icon-only sm",
                title: t.radio.changeVersion,
                "aria-label": t.radio.changeVersion,
                onclick: () => openYtmVersionModal(cur),
              },
              icon("sync", "sm"),
            ),
            h(
              "button",
              {
                type: "button",
                class: "btn subtle icon-only sm",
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
              icon("skip", "sm"),
            ),
            h(
              "button",
              {
                type: "button",
                class: "btn subtle icon-only sm",
                title: t.radio.pauseBroadcast,
                "aria-label": t.radio.pauseBroadcast,
                onclick: () => toggleBroadcastFromBar(true),
              },
              icon("pause", "sm"),
            ),
          );
        } else {
          fpAdminSlot.replaceChildren();
        }
      }
    }
  }
  if (isPlayerMoreOpen()) {
    renderPlayerMorePopover();
  }
}

function updateFloatingPlayerProgress() {
  if (fpProgressScrub?.isScrubbing()) return;
  const cur = getActivePlaybackTrack();
  if (fpProgressWrap) {
    const ratio =
      cur && store.audio.duration > 0
        ? Math.max(0, Math.min(1, store.audio.elapsed / store.audio.duration))
        : 0;
    fpProgressWrap.style.setProperty("--fp-progress", ratio.toFixed(4));
  }
  if (fpTimeEl) {
    const nextText = cur
      ? `${fmtDuration(store.audio.elapsed)} / ${fmtDuration(store.audio.duration)}`
      : "0:00 / 0:00";
    if (nextText !== lastProgressText) {
      lastProgressText = nextText;
      fpTimeEl.textContent = nextText;
    }
  }
}

export function initShell() {
  const appEl = document.getElementById("app");
  const savedNav = loadSavedNavState();
  if (appEl && savedNav) {
    appEl.dataset.nav = savedNav;
  }

  renderTitleBar();
  renderNavPane();
  mountFloatingPlayerBar();

  subscribe("route", () => {
    closeMobileMoreSheet();
    closePlayerMorePopover();
    renderTitleBar();
    renderNavPane();
  });
  subscribe("session", () => {
    renderTitleBar();
    renderNavPane();
    updateFloatingPlayerControls();
  });
  subscribe("stream", () => {
    lastPersonalTitlebarSig = `${store.stream.activeId}:${store.personal.source?.title || ""}`;
    renderTitleBar();
    updateFloatingPlayerTrack();
    updateFloatingPlayerControls();
    updateFloatingPlayerProgress();
    updateFloatingPlayerQueue();
  });
  subscribe("personal", () => {
    const nextSig = `${store.stream.activeId}:${store.personal.source?.title || ""}`;
    if (nextSig !== lastPersonalTitlebarSig) {
      lastPersonalTitlebarSig = nextSig;
      renderTitleBar();
    }
    updateFloatingPlayerTrack();
    updateFloatingPlayerControls();
    updateFloatingPlayerProgress();
    updateFloatingPlayerQueue();
  });
  subscribe("favorites", () => {
    renderNavPane();
    updateFloatingPlayerControls();
  });
  subscribe("playlists", () => {
    updateFloatingPlayerControls();
  });
  subscribe("catalog", renderNavPane);
  subscribe("wsStatus", renderNavPane);
  subscribe("nick", renderNavPane);
  subscribe("guest", renderNavPane);
  subscribe("radio", () => {
    const r = store.radio;
    const tbSig = `${r.current ? 1 : 0}:${r.current?.isRequested ? 1 : 0}:${r.broadcastPaused ? 1 : 0}:${r.activePlaylist?.id || ""}:${r.activePlaylist?.title || ""}`;
    if (tbSig !== lastRadioTitlebarSig) {
      lastRadioTitlebarSig = tbSig;
      renderTitleBar();
    }
    const navSig = `${r.queue?.length || 0}:${r.listenersCount || 0}:${r.activePlaylist?.id || ""}`;
    if (navSig !== lastRadioNavSig) {
      lastRadioNavSig = navSig;
      renderNavPane();
    }
    updateFloatingPlayerTrack();
    updateFloatingPlayerControls();
    updateFloatingPlayerProgress();
    updateFloatingPlayerQueue();
  });
  subscribe("audio", updateFloatingPlayerControls);
  subscribe("trackReview", updateFloatingPlayerControls);
  subscribe("sleepTimer", syncFloatingSleepButton);
  subscribe("progress", updateFloatingPlayerProgress);
  subscribe("chatUnread", () => {
    renderTitleBar();
    renderNavPane();
  });
  subscribe("notifications", () => {
    renderTitleBar();
  });
  subscribe("uiPrefs", (info) => {
    if (!info?.changed || info.changed === "mobileNav") renderNavPane();
    if (!info?.changed || info.changed === "playerActions") updateFloatingPlayerControls();
  });
  subscribe("liveReaction", () => {
    if (isPlayerMoreOpen()) renderPlayerMorePopover();
  });
  onThemeChange((info) => {
    if (!info?.changed || info.changed === "scheme" || info.changed === "holidayMode") renderNavPane();
  });

  mobileMediaQuery?.addEventListener?.("change", (e) => {
    if (!e.matches) closeMobileMoreSheet();
  });

  document.addEventListener("pointerdown", (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (fpQueueOpen && !target.closest("#player-bar") && !target.closest("dialog")) {
      setFloatingQueueOpen(false);
    }
    if (!supportsPopover() && isMobileMoreOpen() && !target.closest("#mobile-nav-more") && !target.closest(".nav-mobile-more-btn")) {
      closeMobileMoreSheet();
    }
    if (!supportsPopover() && isPlayerMoreOpen() && !target.closest("#fp-more-popover") && !target.closest(".fp-more-btn")) {
      closePlayerMorePopover();
    }
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && fpQueueOpen && !document.querySelector("dialog[open]")) {
      e.preventDefault();
      setFloatingQueueOpen(false, { restoreFocus: true });
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      openSearchModal();
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      openChatModal();
      return;
    }
    if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const tag = document.activeElement?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || document.activeElement?.isContentEditable) {
        return;
      }
      e.preventDefault();
      openSearchModal();
    }
  });
}
