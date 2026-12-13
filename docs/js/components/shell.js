/** Global Shell: sakuradio-next TitleBar + NavigationView + LastMusic Floating Player w/ AudioMotionAnalyzer. */

import { createPosterEl, fmtDuration, h, icon, syncSliderFill } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { mediaUrl } from "../core/config.js";
import { getAllTracksFlat, getDisplayNick, hasPremiumAccess, store, subscribe } from "../core/store.js";
import { diffQueueDeck, MAX_DECK_CARDS } from "../core/queue-deck-logic.js";
import { apiRequest, setBroadcastPausedApi } from "../core/api.js";
import { catalogRoute, navigate, playlistRoute, routeHref } from "../core/router.js";
import { getEffectiveScheme, getPlayerLayout, onThemeChange, toggleQuickColorScheme } from "../core/theme.js";
import { setVolume, toggleListening, toggleMute } from "../core/audio.js";
import { wsRequestTrack, wsUnvote } from "../core/ws.js";
import { createFavoriteButton, openAuthDialog } from "./auth-dialog.js";
import { createPlaylistAddButton } from "./playlist-picker.js";
import { openOrderDialog } from "./order-dialog.js";
import { openSearchModal } from "./search-modal.js";
import { openChatModal } from "./chat-modal.js";
import { openYtmVersionModal } from "./ytm-version-modal.js";
import { mountPlayerVisualizer } from "./visualizer.js";
import { renderMetaLinks } from "./anime-cards.js";
import { showToast } from "./toast.js";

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
    src: `${appBase}/assets/logo.png`,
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

  const livePill = isLive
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

  const chatUnread = Number(store.chat.unreadCount || 0);
  const chatMentions = Number(store.chat.unreadMentions || 0);

  el.replaceChildren(
    h(
      "div",
      { class: "titlebar-left" },
      h(
        "div",
        { class: "brand" },
        h("button", { type: "button", class: "brand-home", onclick: () => navigate("/"), "aria-label": t.appName }, createBrandLogoEl()),
        h("span", { class: "brand-name" },
          h("button", { type: "button", class: "brand-name-part", onclick: () => navigate("/") }, t.appName.slice(0, -3)),
          h("a", { class: "brand-name-part", href: "https://www.youtube.com/watch?v=uFqjIOWs8Cg", target: "_blank", rel: "noopener noreferrer" }, t.appName.slice(-3)),
        ),
      ),
      livePill,
    ),
    h(
      "div",
      { class: "titlebar-center" },
      h(
        "button",
        {
          type: "button",
          class: "search-box",
          onclick: () => openSearchModal(),
          "aria-label": "Пошук треків",
        },
        icon("search", "sm"),
        h("span", { class: "search-box-text truncate" }, t.search.placeholder),
        h("span", { class: "search-box-text-short truncate" }, t.search.placeholderShort),
        h("span", { class: "kbds", "aria-hidden": "true" }, h("kbd", { class: "kbd" }, "Ctrl"), h("kbd", { class: "kbd" }, "K")),
      ),
    ),
    h(
      "div",
      { class: "titlebar-right" },
      h(
        "button",
        {
          type: "button",
          class: `btn titlebar-chat-btn${store.route === "/share" ? " accent" : ""}`,
          title: "Віджети для сайтів та зовнішній стрім",
          "aria-label": "Віджети та стрім",
          onclick: () => navigate("/share"),
        },
        icon("share", "sm"),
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
        signedUser ? h("span", { class: "nav-profile-petals truncate" }, `🌸 Пелюстки: ${signedUser.blossomBalance ?? 0}`) : null,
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
  const tier = hasPremiumAccess() ? store.session.user?.premiumTier : null;
  const tierName = { sakura: "Sakura", peony: "Peony", lotus: "Lotus" }[tier];
  const label = tierName ? `Premium · ${tierName}` : "Premium";
  return h("a", {
    href: routeHref("/premium"),
    class: "nav-premium",
    title: label,
    "aria-label": tierName ? `Premium, рівень ${tierName}` : "Сторінка Premium",
    "aria-current": store.route === "/premium" ? "page" : undefined,
    onclick: (event) => {
      event.preventDefault();
      onAction?.();
      navigate("/premium");
    },
  }, icon("star", "sm"), h("span", { class: "nav-premium-label truncate" }, label), icon("chevronRight", "sm"));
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

function renderMobileMoreSheet({ effDark, connState, syncText, listeners }) {
  const sheet = ensureMobileMoreSheet();
  const moreLink = (route, label, ic) =>
    h(
      "a",
      {
        href: routeHref(route),
        class: "mobile-more-item",
        "aria-current":
          store.route === route ||
          (route === "/catalog" && (store.route === "/artists" || store.route.startsWith("/artist/"))) ||
          (route === "/playlists" && store.route.startsWith("/playlists/")) ||
          (route === "/settings" && store.route.startsWith("/settings/"))
            ? "page"
            : undefined,
        onclick: (e) => {
          e.preventDefault();
          closeMobileMoreSheet();
          navigate(route);
        },
      },
      icon(ic),
      h("span", { class: "truncate" }, label),
    );

  const listItems = [
    moreLink("/playlists", t.nav.playlists, "playlist"),
    moreLink("/users", t.nav.users, "trophy"),
  ];
  if (store.session.isAdmin) {
    listItems.push(moreLink("/admin", t.nav.admin, "database"));
  }
  listItems.push(moreLink("/settings", t.nav.settings, "settings"));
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
  const isCompact = appEl.dataset.nav === "compact";

  const navLink = (route, label, ic, badgeVal = null, badgeClass = "", { dataset = undefined } = {}) =>
    h(
      "a",
      {
        href: routeHref(route),
        class: "nav-item",
        title: label,
        dataset,
        "aria-current":
          store.route === route ||
          (route === "/catalog" && (store.route === "/artists" || store.route.startsWith("/artist/"))) ||
          (route === "/playlists" && store.route.startsWith("/playlists/")) ||
          (route === "/settings" && store.route.startsWith("/settings/"))
            ? "page"
            : undefined,
        onclick: (e) => {
          e.preventDefault();
          navigate(route);
        },
      },
      icon(ic),
      h("span", { class: "nav-label" }, label),
      badgeVal ? h("span", { class: `badge ${badgeClass} nav-badge num`.trim() }, String(badgeVal)) : null,
    );

  const toggleBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle icon-only nav-toggle",
      title: isCompact ? "Розгорнути панель" : "Згорнути панель",
      "aria-label": "Перемкнути панель навігації",
      "aria-expanded": String(!isCompact),
      onclick: () => {
        const next = appEl.dataset.nav === "compact" ? "expanded" : "compact";
        appEl.dataset.nav = next;
        saveNavState(next);
        renderNavPane();
      },
    },
    icon("nav"),
  );

  const adminSection = store.session.isAdmin
    ? [
        h("div", { class: "nav-sep" }),
        h("div", { class: "nav-header" }, "Керування"),
        navLink("/admin", t.nav.admin, "database", null, "", { dataset: { mobileSecondary: "true" } }),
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

  const mobileMoreBtn = h(
    "button",
    {
      type: "button",
      class: "nav-item nav-mobile-more-btn",
      popovertarget: "mobile-nav-more",
      popovertargetaction: "toggle",
      "aria-controls": "mobile-nav-more",
      "aria-expanded": String(isMobileMoreOpen()),
      "aria-current":
        ["/profile", "/premium", "/settings", "/admin", "/users", "/playlists"].includes(store.route) ||
        store.route.startsWith("/playlists/") ||
        store.route.startsWith("/settings/")
          ? "page"
          : undefined,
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
    toggleBtn,
    navLink("/", t.nav.radio, "live", queueLen > 0 ? queueLen : null, "accent"),
    navLink("/catalog", t.nav.catalog, "library", catalogCount > 0 ? catalogCount : null),
    navLink(
      "/playlists",
      t.nav.playlists,
      "playlist",
      store.radio.activePlaylist?.id ? "LIVE" : null,
      "accent",
      { dataset: { mobileSecondary: "true" } },
    ),
    navLink(
      "/chat",
      t.nav.chat,
      "chat",
      chatUnread > 0 ? (chatUnread > 99 ? "99+" : chatUnread) : null,
      chatMentions > 0 ? "solid" : "accent",
      { dataset: { mobileBadge: "true" } },
    ),
    navLink("/requests", t.nav.requests, "requests"),
    navLink("/users", t.nav.users, "trophy", null, "", { dataset: { mobileSecondary: "true" } }),
    ...adminSection,
    h("div", { class: "nav-spacer" }),
    profileCard,
    createPremiumLink(),
    createLiveStatusEl({ connState, syncText, listeners }),
    h("div", { class: "nav-sep" }),
    h("div", { class: "nav-footer" }, navLink("/settings", t.nav.settings, "settings"), themeBtn),
    mobileMoreBtn,
  );

  renderMobileMoreSheet({ effDark, connState, syncText, listeners });
}

/* ── Persistent Floating Player Bar (Mounted ONCE so AudioMotionAnalyzer canvas stays alive!) ── */
let fpStage = null;
let fpSurface = null;
let fpProgressFill = null;
let fpTrackWrap = null;
let fpTimeEl = null;
let fpVolBtn = null;
let fpVolSlider = null;
let fpFavSlot = null;
let fpAdminSlot = null;
let fpPlayBtn = null;
let fpQueueDock = null;
let fpQueueTrigger = null;
let fpQueueLayers = null;
let fpQueueCountEl = null;
let fpQueueNextEl = null;
let fpQueuePanel = null;
let fpQueueHeadBadge = null;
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
  const hasQueue = (store.radio.queue?.length || 0) > 0;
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
    fpQueueCollapseBtn?.focus({ preventScroll: true });
  } else if (changed && !open && restoreFocus && hasQueue) {
    fpQueueTrigger?.focus({ preventScroll: true });
  }
}

function updateFloatingPlayerQueue() {
  if (!fpQueueDock || !fpQueueList) return;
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
  const clientHasVote = queue.some((item) => (item.votes || []).some((v) => v.isMine));

  fpQueueList.replaceChildren(
    ...queue.map((item, idx) => {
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
          h("span", { class: "num mono" }, String(item.votesCount)),
          voteBtn,
        ),
      );
    }),
  );

  fpQueueList.scrollTop = prevScrollTop;
}

function mountFloatingPlayerBar() {
  const bar = document.getElementById("player-bar");
  if (!bar) return;

  fpQueueHeadBadge = h("span", { class: "badge accent num" }, "0");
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
            h("span", null, t.radio.queueDockTitle),
            fpQueueHeadBadge,
          ),
          h(
            "div",
            { class: "fp-queue-head-actions" },
            h(
              "button",
              {
                type: "button",
                class: "btn subtle sm",
                onclick: () => openSearchModal(),
              },
              icon("musicPlus", "sm"),
              t.radio.queueOrderAction,
            ),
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
  fpTrackWrap = h("button", {
    type: "button",
    class: "fp-track",
    onclick: () => {
      const animeTitle = store.radio.current?.animeTitle?.trim();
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
  fpAdminSlot = h("div", { class: "fp-admin-extra" });

  fpPlayBtn = h("button", {
    type: "button",
    class: "fp-play-btn",
    "aria-label": t.radio.play,
    onclick: () => toggleListening(),
  });

  const vizCrownSlot = h("div", { class: "fp-viz-crown", "aria-hidden": "true" });
  const vizBgSlot = h("div", { class: "fp-viz-bg", "aria-hidden": "true" });
  const vizScrim = h("div", { class: "fp-viz-scrim", "aria-hidden": "true" });

  fpSurface = h(
    "div",
    { class: "fp-surface" },
    h("div", { class: "fp-progress" }, fpProgressFill),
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
      fpPlayBtn,
      fpAdminSlot,
    ),
  );
  fpStage = h("div", { class: "fp-stage" }, vizCrownSlot, fpSurface);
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
  const cur = store.radio.current;
  const isPaused = !cur && Boolean(store.radio.broadcastPaused);
  fpTrackWrap.disabled = !cur?.animeTitle?.trim();
  fpTrackWrap.title = fpTrackWrap.disabled ? "" : `Знайти «${cur.animeTitle}» у каталозі`;
  const nextTrackId = cur?.id ? String(cur.id) : "";
  const key = cur
    ? `${cur.id}:${cur.title}:${cur.artistDisplay}:${cur.animePoster || ""}`
    : isPaused
    ? "PAUSED"
    : "SILENCE";
  if (key === lastRenderedTrackKey) return;
  lastRenderedTrackKey = key;

  const trackChanged = Boolean(lastRenderedTrackId && nextTrackId !== lastRenderedTrackId);
  const shouldAnimate = trackChanged && fpSurface && fpStage && !prefersReducedMotion() && !document.hidden;
  const promotedFromDeck = Boolean(nextTrackId && fpDeckOrder[0] === nextTrackId);

  if (shouldAnimate) {
    spawnFallingPlayerGhost();
  }

  fpTrackWrap.replaceChildren(
    createPosterEl(cur?.animePoster, cur?.animeTitle || "", "fp-thumb"),
    h(
      "div",
      { class: "fp-meta" },
      h("div", { class: "fp-title" }, cur ? cur.title : isPaused ? t.radio.broadcastPausedTitle : t.silence),
      h("div", { class: "fp-sub" }, cur ? cur.artistDisplay : isPaused ? "Черга замовлень відкрита" : t.silenceSub),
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
let lastControlsAdminSig = "";
let lastProgressText = "";
let lastRadioTitlebarSig = "";
let lastRadioNavSig = "";

function updateFloatingPlayerControls() {
  const cur = store.radio.current;
  const listening = store.audio.listening;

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
    const playSig = `${cur ? 1 : 0}:${listening ? 1 : 0}`;
    if (playSig !== lastControlsPlaySig) {
      lastControlsPlaySig = playSig;
      fpPlayBtn.disabled = !cur;
      fpPlayBtn.setAttribute("aria-label", listening ? t.radio.stop : t.radio.play);
      fpPlayBtn.title = listening ? t.radio.stop : t.radio.play;
      fpPlayBtn.replaceChildren(icon(listening ? "stop" : "play"));
    }
  }
  if (fpFavSlot) {
    const favSig = cur
      ? `${cur.id}:${store.session.user?.id || ""}:${store.session.isAdmin ? 1 : 0}:${store.session.favoriteTrackIds?.has(cur.id) ? 1 : 0}:${store.session.playlistTrackIds?.has(cur.id) ? 1 : 0}:${(store.session.myPlaylists || []).length}`
      : "";
    if (favSig !== lastControlsFavSig) {
      lastControlsFavSig = favSig;
      if (cur) {
        fpFavSlot.replaceChildren(
          createFavoriteButton(cur, { size: "sm" }),
          createPlaylistAddButton(cur, { size: "sm" }),
        );
      } else {
        fpFavSlot.replaceChildren();
      }
    }
  }
  if (fpAdminSlot) {
    const adminSig = `${store.session.isAdmin ? 1 : 0}:${store.radio.broadcastPaused ? 1 : 0}:${cur?.id || ""}`;
    if (adminSig !== lastControlsAdminSig) {
      lastControlsAdminSig = adminSig;
      const toggleBroadcastFromBar = async (pauseNext) => {
        try {
          await setBroadcastPausedApi(pauseNext);
        } catch (err) {
          showToast(err.message, "err");
        }
      };
      if (store.session.isAdmin && store.radio.broadcastPaused) {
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
      } else if (store.session.isAdmin && cur) {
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

function updateFloatingPlayerProgress() {
  const cur = store.radio.current;
  if (fpProgressFill) {
    const ratio =
      cur && store.audio.duration > 0
        ? Math.max(0, Math.min(1, store.audio.elapsed / store.audio.duration))
        : 0;
    fpProgressFill.style.setProperty("--fp-progress", ratio.toFixed(4));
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
    renderTitleBar();
    renderNavPane();
  });
  subscribe("session", () => {
    renderNavPane();
    updateFloatingPlayerControls();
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
  subscribe("progress", updateFloatingPlayerProgress);
  subscribe("chatUnread", () => {
    renderTitleBar();
    renderNavPane();
  });
  onThemeChange((info) => {
    if (!info?.changed || info.changed === "scheme") renderNavPane();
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
