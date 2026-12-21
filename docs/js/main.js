/** sakuradio. SPA Entrypoint. */

import { initConfig } from "./core/config.js";
import { startDiagnostics, noteRoute, noteAction } from "./core/diagnostics.js";
import { injectIconSprite } from "./core/icons.js";
import { enforceAccentHueAccess, initThemeSync } from "./core/theme.js";
import { exchangeHikkaOAuth, fetchCatalog, fetchSession } from "./core/api.js";
import {
  initRouter,
  isProfileHistoryRoute,
  navigate,
  parseArtistId,
  parsePlaylistId,
  parseProfileHistoryUsername,
  parseProfileUsername,
} from "./core/router.js";
import { initAudioPlayer } from "./core/audio.js";
import { initSleepTimer } from "./core/sleep-timer.js";
import { initNotifications } from "./core/notifications.js";
import { initPwaAndMediaSession } from "./core/pwa.js";
import { connectWs } from "./core/ws.js";
import { hasPremiumAccess, store, subscribe } from "./core/store.js";
import { h, icon } from "./core/dom.js";
import { initShell } from "./components/shell.js";
import { initHolidayDecor } from "./components/holiday.js";
import { initProfileHovercard } from "./components/profile-hovercard.js";
import { openAuthDialog } from "./components/auth-dialog.js";
import { hikkaIcon } from "./components/hikka-icon.js";
import { showToast } from "./components/toast.js";

const viewLoaders = {
  radio: () => import("./views/radio.js").then((m) => m.mountRadioView),
  catalog: () => import("./views/catalog.js").then((m) => m.mountCatalogView),
  chat: () => import("./views/chat.js").then((m) => m.mountChatView),
  requests: () => import("./views/requests.js").then((m) => m.mountRequestsView),
  admin: () => import("./views/admin.js").then((m) => m.mountAdminView),
  settings: () => import("./views/settings.js").then((m) => m.mountSettingsView),
  visualizerSettings: () => import("./views/visualizer-settings.js").then((m) => m.mountVisualizerSettingsView),
  timerSettings: () => import("./views/timer-settings.js").then((m) => m.mountTimerSettingsView),
  profile: () => import("./views/profile.js").then((m) => m.mountProfileView),
  profileEdit: () => import("./views/profile-edit.js").then((m) => m.mountProfileEditView),
  profileHistory: () => import("./views/profile-history.js").then((m) => m.mountProfileHistoryView),
  artist: () => import("./views/artist.js").then((m) => m.mountArtistView),
  users: () => import("./views/users.js").then((m) => m.mountUsersView),
  playlists: () => import("./views/playlists.js").then((m) => m.mountPlaylistsView),
  playlistDetail: () => import("./views/playlist-detail.js").then((m) => m.mountPlaylistDetailView),
  premium: () => import("./views/premium.js").then((m) => m.mountPremiumView),
  share: () => import("./views/share.js").then((m) => m.mountShareView),
  partners: () => import("./views/partners.js").then((m) => m.mountPartnersView),
};

let activeUnmount = null;
let routeMountSeq = 0;

async function handleHikkaCallbackView(root) {
  const params = new URLSearchParams(window.location.search);
  const ref = (params.get("reference") || "").trim();
  root.replaceChildren(
    h(
      "section",
      { class: "card empty", style: { padding: "48px 20px" } },
      hikkaIcon(),
      h("h2", null, "Авторизація через Hikka…"),
      h("p", null, "Підтверджуємо токен і завантажуємо ваш профіль"),
    ),
  );
  if (!ref) {
    showToast("Посилання Hikka OAuth не містить параметра reference", "err");
    navigate("/", { replace: true });
    return;
  }
  try {
    const res = await exchangeHikkaOAuth(ref, localStorage.getItem("sakuradio:referral-code"));
    localStorage.removeItem("sakuradio:referral-code");
    let returnRoute = "/profile";
    try {
      const saved = sessionStorage.getItem("sakuradio:hikka-return-route");
      sessionStorage.removeItem("sakuradio:hikka-return-route");
      if (saved && saved.startsWith("/") && saved !== "/auth/hikka") {
        returnRoute = saved;
      }
    } catch {}
    showToast(
      res?.reauthorized
        ? `Доступ до списків Hikka (@${res.user?.hikkaUsername || ""}) оновлено!`
        : res?.linked
        ? `Акаунт Hikka (@${res.user?.hikkaUsername || ""}) успішно прив'язано!`
        : `Вітаємо, ${res.user?.username || "учаснику"}!`,
      "ok",
    );
    navigate(returnRoute, { replace: true });
  } catch (err) {
    showToast(err.message || "Помилка авторизації через Hikka", "err");
    navigate("/", { replace: true });
  }
}

async function mountActiveRoute() {
  const root = document.getElementById("view-root");
  if (!root) return;

  const seq = ++routeMountSeq;

  if (typeof activeUnmount === "function") {
    try {
      activeUnmount();
    } catch {}
    activeUnmount = null;
  }

  root.replaceChildren();
  document.getElementById("frame")?.scrollTo(0, 0);

  const route = store.route;
  if (route === "/auth/hikka") {
    handleHikkaCallbackView(root);
    return;
  }

  let loader;
  let extraArg;
  if (isProfileHistoryRoute(route)) {
    loader = viewLoaders.profileHistory;
    extraArg = parseProfileHistoryUsername(route);
  } else if (route === "/profile/edit") {
    loader = viewLoaders.profileEdit;
  } else if (route === "/profile") {
    loader = viewLoaders.profile;
    extraArg = null;
  } else if (route.startsWith("/u/")) {
    loader = viewLoaders.profile;
    extraArg = parseProfileUsername(route);
  } else if (route.startsWith("/artist/")) {
    loader = viewLoaders.artist;
    extraArg = parseArtistId(route);
  } else if (route.startsWith("/playlists/")) {
    loader = viewLoaders.playlistDetail;
    extraArg = parsePlaylistId(route);
  } else {
    switch (route) {
      case "/catalog":
      case "/artists":
        loader = viewLoaders.catalog;
        break;
      case "/playlists":
        loader = viewLoaders.playlists;
        break;
      case "/chat":
        loader = viewLoaders.chat;
        break;
      case "/requests":
        loader = viewLoaders.requests;
        break;
      case "/users":
        loader = viewLoaders.users;
        break;
      case "/admin":
        if (!store.session.isAdmin) {
          navigate("/", { replace: true });
          return;
        }
        loader = viewLoaders.admin;
        break;
      case "/settings":
        loader = viewLoaders.settings;
        break;
      case "/settings/visualizer":
        loader = viewLoaders.visualizerSettings;
        break;
      case "/settings/timer":
        if (!store.session.isAdmin) {
          navigate("/settings", { replace: true });
          return;
        }
        loader = viewLoaders.timerSettings;
        break;
      case "/premium":
        loader = viewLoaders.premium;
        break;
      case "/share":
      case "/share/hikka":
        loader = viewLoaders.share;
        break;
      case "/partners":
        loader = viewLoaders.partners;
        break;
      case "/":
      default:
        loader = viewLoaders.radio;
        break;
    }
  }

  try {
    const mountFn = await loader();
    if (seq !== routeMountSeq) return;
    noteAction("Побудова сторінки");
    activeUnmount = extraArg !== undefined ? mountFn(root, extraArg) : mountFn(root);
  } catch (err) {
    if (seq !== routeMountSeq) return;
    console.error("Failed to load view module:", route, err);
    showToast("Не вдалося завантажити сторінку. Спробуйте оновити.", "err");
  }
}

async function bootstrap() {
  startDiagnostics();
  injectIconSprite();
  initThemeSync();
  await initConfig();
  const referralCode = (new URLSearchParams(window.location.search).get("ref") || "").trim().slice(0, 24);
  await fetchSession();
  enforceAccentHueAccess(hasPremiumAccess());
  initRouter();
  noteRoute(store.route);
  // Capture navigation before shell listeners rebuild the header and menu.
  subscribe("route", noteRoute);
  const showReferralRegistration = Boolean(referralCode && !store.session.user && !store.session.isAdmin && store.route !== "/auth/hikka");
  if (showReferralRegistration) localStorage.setItem("sakuradio:referral-code", referralCode);
  initAudioPlayer();
  initSleepTimer();
  initNotifications();
  initPwaAndMediaSession();
  initShell();
  initHolidayDecor();
  initProfileHovercard();

  const authErr = new URLSearchParams(window.location.search).get("auth_error");
  if (authErr) {
    showToast(authErr, "err");
  }

  subscribe("route", mountActiveRoute);
  subscribe("session", () => {
    enforceAccentHueAccess(hasPremiumAccess());
    if ((store.route === "/admin" || store.route === "/settings/timer") && !store.session.isAdmin) {
      navigate(store.route === "/settings/timer" ? "/settings" : "/", { replace: true });
    }
  });

  mountActiveRoute();
  if (showReferralRegistration) {
    openAuthDialog({ initialTab: "register", reason: "Вас запросили на sakuradio. Зареєструйтеся, щоб приєднатися." });
  }

  // Load initial catalog & open real-time WebSocket stream
  fetchCatalog().catch(() => {});
  connectWs();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => bootstrap(), { once: true });
} else {
  bootstrap();
}
