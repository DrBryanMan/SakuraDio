/** Notification Center state manager, multi-channel prefs, Browser Notification bridge, and Telegram helpers. */

import { apiRequest } from "./api.js";
import { emit, store, subscribe } from "./store.js";
import { navigate } from "./router.js";
import { showToast } from "../components/toast.js";

const LS_BROWSER_NOTIFS = "sakuradio:browser-notifs";
const LS_INAPP_NOTIFS = "sakuradio:inapp-notifs";
const LS_NOTIF_KINDS = "sakuradio:notif-kinds";
const LS_NOTIF_CHANNEL_PREFS = "sakuradio:notif-channel-prefs";
const MAX_LOCAL_NOTIFICATIONS = 60;

export const NOTIFICATION_CHANNELS = Object.freeze(["local", "browser", "telegram"]);

export const NOTIFICATION_KIND_META = Object.freeze({
  discovery: { emoji: "🌱", label: "Музичне відкриття", tone: "accent" },
  order_playing: { emoji: "🎵", label: "Зараз в етері", tone: "accent" },
  order_next: { emoji: "⏳", label: "Наступний трек", tone: "info" },
  dedication: { emoji: "💌", label: "Присвята", tone: "pink" },
  follow: { emoji: "👤", label: "Підписка", tone: "violet" },
  wall_post: { emoji: "💬", label: "Стіна", tone: "sky" },
  chat_mention: { emoji: "@", label: "Згадка в чаті", tone: "amber" },
  achievement: { emoji: "🏆", label: "Досягнення", tone: "gold" },
  system: { emoji: "🔔", label: "Система", tone: "neutral" },
});

export const NOTIFICATION_KIND_OPTIONS = Object.freeze([
  {
    id: "discovery",
    group: "Етер і замовлення",
    emoji: "🌱",
    label: "Музичні відкриття",
    desc: "Коли хтось додає твій трек до обраного під час етеру",
  },
  {
    id: "order_playing",
    group: "Етер і замовлення",
    emoji: "🎵",
    label: "Замовлення в етері",
    desc: "Сповіщення, коли ваш замовлений трек починає грати в етері",
  },
  {
    id: "order_next",
    group: "Етер і замовлення",
    emoji: "⏳",
    label: "Наступний трек",
    desc: "Сповіщення, коли ваше замовлення стає наступним у черзі",
  },
  {
    id: "dedication",
    group: "Етер і замовлення",
    emoji: "💌",
    label: "Присвяти",
    desc: "Сповіщення, коли хтось присвячує вам пісню в етері",
  },
  {
    id: "chat_mention",
    group: "Спільнота",
    emoji: "@",
    label: "Згадки в чаті",
    desc: "Сповіщення, коли вас згадують через @нік у чаті",
  },
  {
    id: "follow",
    group: "Спільнота",
    emoji: "👤",
    label: "Підписки",
    desc: "Сповіщення, коли на ваш профіль підписується новий учасник",
  },
  {
    id: "wall_post",
    group: "Спільнота",
    emoji: "💬",
    label: "Записи на стіні",
    desc: "Сповіщення, коли хтось залишає запис на стіні вашого профілю",
  },
  {
    id: "achievement",
    group: "Профіль і система",
    emoji: "🏆",
    label: "Досягнення",
    desc: "Сповіщення про отримання нових досягнень",
  },
  {
    id: "system",
    group: "Профіль і система",
    emoji: "🔔",
    label: "Системні",
    desc: "Службові та важливі оголошення радіо",
  },
]);

function resolveKindKey(kind) {
  return kind && Object.hasOwn(NOTIFICATION_KIND_META, kind) ? kind : "system";
}

function readLegacyFlatKinds() {
  try {
    const raw = localStorage.getItem(LS_NOTIF_KINDS);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function normalizeNotificationChannelPrefs(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const rawChannels = src.channels && typeof src.channels === "object" ? src.channels : null;
  const channels = {};
  for (const opt of NOTIFICATION_KIND_OPTIONS) {
    const entry = rawChannels && rawChannels[opt.id] && typeof rawChannels[opt.id] === "object"
      ? rawChannels[opt.id]
      : null;
    if (entry) {
      channels[opt.id] = {
        local: entry.local !== false,
        browser: entry.browser !== false,
        telegram: entry.telegram !== false,
      };
    } else if (typeof src[opt.id] === "boolean") {
      // Legacy flat kind -> bool migration
      const val = src[opt.id];
      channels[opt.id] = { local: val, browser: val, telegram: val };
    } else {
      channels[opt.id] = { local: true, browser: true, telegram: true };
    }
  }
  return {
    localEnabled: src.localEnabled !== false,
    telegramEnabled: src.telegramEnabled !== false,
    channels,
  };
}

function writeChannelPrefsLocal(prefs) {
  try {
    localStorage.setItem(LS_NOTIF_CHANNEL_PREFS, JSON.stringify(prefs));
    // Keep legacy key mirrored for local channel compatibility
    const flat = {};
    for (const opt of NOTIFICATION_KIND_OPTIONS) {
      flat[opt.id] = prefs.channels?.[opt.id]?.local !== false;
    }
    localStorage.setItem(LS_NOTIF_KINDS, JSON.stringify(flat));
  } catch {}
}

export function getNotificationChannelPrefs() {
  try {
    const raw = localStorage.getItem(LS_NOTIF_CHANNEL_PREFS);
    if (raw) {
      return normalizeNotificationChannelPrefs(JSON.parse(raw));
    }
  } catch {}
  return normalizeNotificationChannelPrefs(readLegacyFlatKinds());
}

export function normalizeNotificationKindPrefs(raw) {
  const out = {};
  const src = raw && typeof raw === "object" ? raw : {};
  for (const opt of NOTIFICATION_KIND_OPTIONS) {
    if (src.channels && typeof src.channels[opt.id] === "object") {
      out[opt.id] = src.channels[opt.id].local !== false;
    } else {
      out[opt.id] = src[opt.id] !== false;
    }
  }
  return out;
}

export function getNotificationKindPrefs() {
  return normalizeNotificationKindPrefs(getNotificationChannelPrefs());
}

export function isNotificationKindChannelEnabled(kind, channel = "local", prefs = null) {
  const normalized = prefs?.channels ? prefs : normalizeNotificationChannelPrefs(prefs || getNotificationChannelPrefs());
  const key = resolveKindKey(kind);
  const ch = NOTIFICATION_CHANNELS.includes(channel) ? channel : "local";
  return normalized.channels?.[key]?.[ch] !== false;
}

export function isNotificationKindEnabled(kind, prefs = null) {
  const key = resolveKindKey(kind);
  if (prefs && typeof prefs === "object" && !prefs.channels) {
    return prefs[key] !== false;
  }
  return isNotificationKindChannelEnabled(key, "local", prefs);
}

export function filterEnabledNotifications(items, prefs = null) {
  if (!Array.isArray(items)) return [];
  const src = prefs || getNotificationChannelPrefs();
  return items.filter((it) => it && isNotificationKindEnabled(it.kind, src));
}

export function isTelegramNotificationsEnabled(prefs = null) {
  const src = prefs?.channels ? prefs : getNotificationChannelPrefs();
  return src.telegramEnabled !== false;
}

let pendingServerPrefsTimer = null;
let pendingServerPrefsPatch = null;

function scheduleSaveNotificationPrefs(patch) {
  if (!store.session.user) return;
  const current = pendingServerPrefsPatch || { channels: {} };
  if (typeof patch.localEnabled === "boolean") current.localEnabled = patch.localEnabled;
  if (typeof patch.telegramEnabled === "boolean") current.telegramEnabled = patch.telegramEnabled;
  if (patch.channels && typeof patch.channels === "object") {
    current.channels = current.channels || {};
    for (const [kind, map] of Object.entries(patch.channels)) {
      current.channels[kind] = { ...(current.channels[kind] || {}), ...map };
    }
  }
  pendingServerPrefsPatch = current;

  if (pendingServerPrefsTimer) clearTimeout(pendingServerPrefsTimer);
  pendingServerPrefsTimer = setTimeout(async () => {
    const body = pendingServerPrefsPatch;
    pendingServerPrefsPatch = null;
    pendingServerPrefsTimer = null;
    if (!body || !store.session.user) return;
    try {
      const res = await apiRequest("/api/me/notifications/prefs", {
        method: "PUT",
        body,
      });
      if (res?.prefs && store.session.user) {
        store.session.user = { ...store.session.user, notificationPrefs: res.prefs };
      }
    } catch {
      // non-fatal; local cache remains intact
    }
  }, 180);
}

export function setNotificationKindChannelEnabled(kind, channel, enabled) {
  if (!kind || !Object.hasOwn(NOTIFICATION_KIND_META, kind)) return;
  if (!NOTIFICATION_CHANNELS.includes(channel)) return;
  const next = getNotificationChannelPrefs();
  const flag = Boolean(enabled);
  next.channels[kind] = {
    ...(next.channels[kind] || { local: true, browser: true, telegram: true }),
    [channel]: flag,
  };
  writeChannelPrefsLocal(next);
  if (store.session.user) {
    store.session.user = { ...store.session.user, notificationPrefs: next };
  }

  if (channel === "local") {
    if (!flag) {
      const filtered = filterEnabledNotifications(store.notifications.items, next);
      if (filtered.length !== store.notifications.items.length) {
        store.notifications.items = filtered;
        store.notifications.unreadCount = countUnreadNotifications(filtered);
      }
    } else if (store.session.user) {
      fetchNotifications({ silent: true });
    }
  }

  emit("notifications");
  scheduleSaveNotificationPrefs({ channels: { [kind]: { [channel]: flag } } });
}

export function setNotificationKindEnabled(kind, enabled) {
  setNotificationKindChannelEnabled(kind, "local", enabled);
}

export function setTelegramNotificationsEnabled(enabled) {
  const next = getNotificationChannelPrefs();
  const flag = Boolean(enabled);
  next.telegramEnabled = flag;
  writeChannelPrefsLocal(next);
  if (store.session.user) {
    store.session.user = { ...store.session.user, notificationPrefs: next };
  }
  emit("notifications");
  scheduleSaveNotificationPrefs({ telegramEnabled: flag });
}

export function syncNotificationPrefsFromServer(rawPrefs) {
  if (!rawPrefs || typeof rawPrefs !== "object") return;
  const normalized = normalizeNotificationChannelPrefs(rawPrefs);
  writeChannelPrefsLocal(normalized);
  try {
    localStorage.setItem(LS_INAPP_NOTIFS, normalized.localEnabled ? "on" : "off");
  } catch {}
  emit("notifications");
}

export function getNotificationKindMeta(kind) {
  return NOTIFICATION_KIND_META[kind] || NOTIFICATION_KIND_META.system;
}

export function mergeIncomingNotification(items, notif, maxItems = MAX_LOCAL_NOTIFICATIONS) {
  if (!notif || typeof notif !== "object" || !notif.id) return Array.isArray(items) ? items : [];
  const filtered = (Array.isArray(items) ? items : []).filter((it) => it && it.id !== notif.id);
  return [notif, ...filtered].slice(0, maxItems);
}

export function countUnreadNotifications(items) {
  if (!Array.isArray(items)) return 0;
  let count = 0;
  for (const it of items) {
    if (it && !it.isRead) count += 1;
  }
  return count;
}

export function isBrowserNotificationsSupported() {
  return typeof window !== "undefined" && typeof Notification !== "undefined";
}

export function getBrowserNotificationPermission() {
  if (!isBrowserNotificationsSupported()) return "unsupported";
  return Notification.permission || "default";
}

export function isBrowserNotificationsEnabled() {
  if (!isBrowserNotificationsSupported() || Notification.permission !== "granted") return false;
  try {
    return localStorage.getItem(LS_BROWSER_NOTIFS) === "on";
  } catch {
    return false;
  }
}

export function setBrowserNotificationsEnabled(enabled) {
  try {
    localStorage.setItem(LS_BROWSER_NOTIFS, enabled ? "on" : "off");
  } catch {}
  emit("notifications");
}

export function isInAppNotificationToastsEnabled() {
  try {
    return localStorage.getItem(LS_INAPP_NOTIFS) !== "off";
  } catch {
    return true;
  }
}

export function setInAppNotificationToastsEnabled(enabled) {
  const flag = Boolean(enabled);
  try {
    localStorage.setItem(LS_INAPP_NOTIFS, flag ? "on" : "off");
  } catch {}
  const next = getNotificationChannelPrefs();
  next.localEnabled = flag;
  writeChannelPrefsLocal(next);
  if (store.session.user) {
    store.session.user = { ...store.session.user, notificationPrefs: next };
  }
  emit("notifications");
  scheduleSaveNotificationPrefs({ localEnabled: flag });
}

export async function requestBrowserNotificationPermission() {
  if (!isBrowserNotificationsSupported()) return "unsupported";
  try {
    const res = await Notification.requestPermission();
    if (res === "granted") {
      setBrowserNotificationsEnabled(true);
    } else {
      setBrowserNotificationsEnabled(false);
    }
    return res;
  } catch {
    return "denied";
  }
}

export async function maybeShowBrowserNotification(notif, { force = false } = {}) {
  if (!notif || !isBrowserNotificationsEnabled()) return false;
  if (!force && !isNotificationKindChannelEnabled(notif.kind, "browser")) return false;
  // Show OS notification when tab is in background or unfocused (unless forced by test button)
  if (!force && typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus?.()) {
    return false;
  }
  const appBase = typeof window !== "undefined" ? window.__SAKURADIO_BASE__ || "" : "";
  const meta = getNotificationKindMeta(notif.kind);
  const title = notif.title || `${meta.emoji} sakuradio.`;
  const options = {
    body: notif.body || "",
    icon: `${appBase}/assets/logo.png`,
    badge: `${appBase}/assets/logo.png`,
    tag: `sakuradio:${notif.kind}:${notif.id}`,
    data: { link: notif.link || null },
    silent: false,
  };

  // Prefer ServiceWorkerRegistration.showNotification (more reliable in background tabs, PWA, and Windows 11)
  try {
    if (typeof navigator !== "undefined" && navigator.serviceWorker?.getRegistration) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === "function") {
        await reg.showNotification(title, options);
        return true;
      }
    }
  } catch {
    // Fall back to window.Notification below
  }

  try {
    const n = new Notification(title, options);
    n.onclick = () => {
      try {
        window.focus();
      } catch {}
      if (notif.link) navigate(notif.link);
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}

export async function sendTestBrowserNotification() {
  return maybeShowBrowserNotification(
    {
      id: `test-${Date.now()}`,
      kind: "system",
      title: "sakuradio. — Тестове сповіщення",
      body: "Якщо ви бачите це вікно, системні сповіщення браузера на ПК працюють!",
      link: "/settings#settings-app",
    },
    { force: true },
  );
}

export async function fetchTelegramStatus() {
  return apiRequest("/api/me/telegram/status");
}

export async function createTelegramLink() {
  return apiRequest("/api/me/telegram/link", { method: "POST" });
}

export async function unlinkTelegram() {
  const res = await apiRequest("/api/me/telegram", { method: "DELETE" });
  if (store.session.user) {
    store.session.user = {
      ...store.session.user,
      hasTelegram: false,
      telegramUsername: null,
      telegramLinkedAt: null,
    };
    emit("session");
  }
  return res;
}

export async function sendTestTelegramNotification() {
  return apiRequest("/api/me/telegram/test", { method: "POST" });
}

let loadedForUserId = null;
let initialized = false;

export async function fetchNotifications({ silent = false } = {}) {
  const uid = store.session.user?.id || null;
  if (!uid) {
    store.notifications.items = [];
    store.notifications.unreadCount = 0;
    store.notifications.loaded = false;
    store.notifications.loading = false;
    loadedForUserId = null;
    emit("notifications");
    return;
  }
  if (!silent) {
    store.notifications.loading = true;
    emit("notifications");
  }
  try {
    const res = await apiRequest("/api/me/notifications?limit=40");
    if ((store.session.user?.id || null) !== uid) return;
    const enabledItems = filterEnabledNotifications(Array.isArray(res.items) ? res.items : []);
    store.notifications.items = enabledItems;
    store.notifications.unreadCount = countUnreadNotifications(enabledItems);
    store.notifications.loaded = true;
    loadedForUserId = uid;
  } catch {
    // non-fatal
  } finally {
    store.notifications.loading = false;
    emit("notifications");
  }
}

export async function handleIncomingWsNotification(notif) {
  if (!notif || typeof notif !== "object" || !notif.id) return;
  const prefs = getNotificationChannelPrefs();
  const localOn = isNotificationKindChannelEnabled(notif.kind, "local", prefs);
  const browserOn = isNotificationKindChannelEnabled(notif.kind, "browser", prefs);

  if (localOn) {
    const alreadyExists = store.notifications.items.some((it) => it && it.id === notif.id);
    store.notifications.items = mergeIncomingNotification(store.notifications.items, notif, MAX_LOCAL_NOTIFICATIONS);
    if (!alreadyExists && !notif.isRead) {
      store.notifications.unreadCount = Number(store.notifications.unreadCount || 0) + 1;
    }
    store.notifications.loaded = true;
    emit("notifications", notif);
  }

  const shownOs = browserOn ? await maybeShowBrowserNotification(notif) : false;
  if (!shownOs && localOn && isInAppNotificationToastsEnabled()) {
    const meta = getNotificationKindMeta(notif.kind);
    const toastText = notif.body ? `${meta.emoji} ${notif.title} — ${notif.body}` : `${meta.emoji} ${notif.title}`;
    showToast(toastText, "info", 4200);
  }
}

export async function markNotificationRead(id) {
  if (!id || !store.session.user) return;
  const target = store.notifications.items.find((it) => it && it.id === id);
  if (target && !target.isRead) {
    target.isRead = true;
    store.notifications.unreadCount = Math.max(0, Number(store.notifications.unreadCount || 0) - 1);
    emit("notifications");
  }
  try {
    const res = await apiRequest("/api/me/notifications/read", {
      method: "POST",
      body: { id },
    });
    if (typeof res?.unreadCount === "number") {
      store.notifications.unreadCount = res.unreadCount;
      emit("notifications");
    }
  } catch {}
}

export async function markAllNotificationsRead() {
  if (!store.session.user) return;
  store.notifications.items.forEach((it) => {
    if (it) it.isRead = true;
  });
  store.notifications.unreadCount = 0;
  emit("notifications");
  try {
    await apiRequest("/api/me/notifications/read", { method: "POST" });
  } catch {}
}

export async function clearReadNotifications() {
  if (!store.session.user) return;
  store.notifications.items = store.notifications.items.filter((it) => it && !it.isRead);
  emit("notifications");
  try {
    await apiRequest("/api/me/notifications", { method: "DELETE" });
  } catch {}
}

export function initNotifications() {
  if (initialized) return;
  initialized = true;

  const syncWithSession = () => {
    const user = store.session.user;
    const uid = user?.id || null;
    if (!uid) {
      if (loadedForUserId !== null || store.notifications.items.length) {
        store.notifications.items = [];
        store.notifications.unreadCount = 0;
        store.notifications.loaded = false;
        loadedForUserId = null;
        emit("notifications");
      }
      return;
    }
    if (uid !== loadedForUserId) {
      if (user.notificationPrefs) {
        syncNotificationPrefsFromServer(user.notificationPrefs);
      }
      fetchNotifications({ silent: true });
    }
  };

  subscribe("session", syncWithSession);
  syncWithSession();
}
