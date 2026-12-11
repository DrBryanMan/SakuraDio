/** SakuraDio SPA Entrypoint. */

import { initConfig } from "./core/config.js";
import { injectIconSprite } from "./core/icons.js";
import { initThemeSync } from "./core/theme.js";
import { exchangeHikkaOAuth, fetchCatalog, fetchSession } from "./core/api.js";
import { initRouter, navigate, parseArtistId, parsePlaylistId, parseProfileUsername } from "./core/router.js";
import { initAudioPlayer } from "./core/audio.js";
import { connectWs } from "./core/ws.js";
import { hasPremiumAccess, store, subscribe } from "./core/store.js";
import { h, icon } from "./core/dom.js";
import { initShell } from "./components/shell.js";
import { openAuthDialog } from "./components/auth-dialog.js";
import { hikkaIcon } from "./components/hikka-icon.js";
import { showToast } from "./components/toast.js";
import { mountRadioView } from "./views/radio.js";
import { mountCatalogView } from "./views/catalog.js";
import { mountChatView } from "./views/chat.js";
import { mountRequestsView } from "./views/requests.js";
import { mountAdminView } from "./views/admin.js";
import { mountSettingsView } from "./views/settings.js";
import { mountVisualizerSettingsView } from "./views/visualizer-settings.js";
import { mountProfileView } from "./views/profile.js";
import { mountArtistView } from "./views/artist.js";
import { mountUsersView } from "./views/users.js";
import { mountPlaylistsView } from "./views/playlists.js";
import { mountPlaylistDetailView } from "./views/playlist-detail.js";
import { mountPremiumView } from "./views/premium.js";

let activeUnmount = null;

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
    showToast(
      res?.linked
        ? `Акаунт Hikka (@${res.user?.hikkaUsername || ""}) успішно прив'язано!`
        : `Вітаємо, ${res.user?.username || "учаснику"}!`,
      "ok",
    );
    navigate("/profile", { replace: true });
  } catch (err) {
    showToast(err.message || "Помилка авторизації через Hikka", "err");
    navigate("/", { replace: true });
  }
}

function mountActiveRoute() {
  const root = document.getElementById("view-root");
  if (!root) return;

  if (typeof activeUnmount === "function") {
    try {
      activeUnmount();
    } catch {}
    activeUnmount = null;
  }

  root.replaceChildren();
  document.getElementById("frame")?.scrollTo(0, 0);

  if (store.route === "/auth/hikka") {
    handleHikkaCallbackView(root);
    return;
  }
  if (store.route === "/profile") {
    activeUnmount = mountProfileView(root, null);
    return;
  }
  if (store.route.startsWith("/u/")) {
    activeUnmount = mountProfileView(root, parseProfileUsername(store.route));
    return;
  }
  if (store.route.startsWith("/artist/")) {
    activeUnmount = mountArtistView(root, parseArtistId(store.route));
    return;
  }
  if (store.route.startsWith("/playlists/")) {
    activeUnmount = mountPlaylistDetailView(root, parsePlaylistId(store.route));
    return;
  }

  switch (store.route) {
    case "/catalog":
    case "/artists":
      activeUnmount = mountCatalogView(root);
      break;
    case "/playlists":
      activeUnmount = mountPlaylistsView(root);
      break;
    case "/chat":
      activeUnmount = mountChatView(root);
      break;
    case "/requests":
      activeUnmount = mountRequestsView(root);
      break;
    case "/users":
      activeUnmount = mountUsersView(root);
      break;
    case "/admin":
      if (!store.session.isAdmin) {
        navigate("/", { replace: true });
        return;
      }
      activeUnmount = mountAdminView(root);
      break;
    case "/settings":
      activeUnmount = mountSettingsView(root);
      break;
    case "/settings/visualizer":
      activeUnmount = mountVisualizerSettingsView(root);
      break;
    case "/premium":
      activeUnmount = mountPremiumView(root);
      break;
    case "/":
    default:
      activeUnmount = mountRadioView(root);
      break;
  }
}

async function bootstrap() {
  injectIconSprite();
  initThemeSync();
  await initConfig();
  const referralCode = (new URLSearchParams(window.location.search).get("ref") || "").trim().slice(0, 24);
  await fetchSession();
  initRouter();
  const showReferralRegistration = Boolean(referralCode && !store.session.user && !store.session.isAdmin && store.route !== "/auth/hikka");
  if (showReferralRegistration) localStorage.setItem("sakuradio:referral-code", referralCode);
  initAudioPlayer();
  initShell();

  const authErr = new URLSearchParams(window.location.search).get("auth_error");
  if (authErr) {
    showToast(authErr, "err");
  }

  subscribe("route", mountActiveRoute);
  subscribe("session", () => {
    if (store.route === "/admin" && !store.session.isAdmin) {
      navigate("/", { replace: true });
    }
  });

  mountActiveRoute();
  if (showReferralRegistration) {
    openAuthDialog({ initialTab: "register", reason: "Вас запросили до SakuraDio! Зареєструйтеся, щоб приєднатися." });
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
