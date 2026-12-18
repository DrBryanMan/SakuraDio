/** Notification Center state manager, pure helpers, and Browser Notification bridge. */

import { apiRequest } from "./api.js";
import { emit, store, subscribe } from "./store.js";
import { navigate } from "./router.js";
import { showToast } from "../components/toast.js";

const LS_BROWSER_NOTIFS = "sakuradio:browser-notifs";
const LS_INAPP_NOTIFS = "sakuradio:inapp-notifs";
const LS_NOTIF_KINDS = "sakuradio:notif-kinds";
const MAX_LOCAL_NOTIFICATIONS = 60;

export const NOTIFICATION_KIND_META = Object.freeze({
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

export function normalizeNotificationKindPrefs(raw) {
  const out = {};
  const src = raw && typeof raw === "object" ? raw : {};
  for (const opt of NOTIFICATION_KIND_OPTIONS) {
    out[opt.id] = src[opt.id] !== false;
  }
  return out;
}

export function getNotificationKindPrefs() {
  try {
    const raw = localStorage.getItem(LS_NOTIF_KINDS);
    return normalizeNotificationKindPrefs(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizeNotificationKindPrefs(null);
  }
}

export function isNotificationKindEnabled(kind, prefs = null) {
  const map = prefs || getNotificationKindPrefs();
  const key = kind && Object.hasOwn(NOTIFICATION_KIND_META, kind) ? kind : "system";
  return map[key] !== false;
}

export function filterEnabledNotifications(items, prefs = null) {
  if (!Array.isArray(items)) return [];
  const map = prefs || getNotificationKindPrefs();
  return items.filter((it) => it && isNotificationKindEnabled(it.kind, map));
}

export function setNotificationKindEnabled(kind, enabled) {
  if (!kind || !Object.hasOwn(NOTIFICATION_KIND_META, kind)) return;
  const next = getNotificationKindPrefs();
  next[kind] = Boolean(enabled);
  try {
    localStorage.setItem(LS_NOTIF_KINDS, JSON.stringify(next));
  } catch {}
  if (!next[kind]) {
    const filtered = filterEnabledNotifications(store.notifications.items, next);
    if (filtered.length !== store.notifications.items.length) {
      store.notifications.items = filtered;
      store.notifications.unreadCount = countUnreadNotifications(filtered);
    }
  } else if (store.session.user) {
    fetchNotifications({ silent: true });
  }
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
  try {
    localStorage.setItem(LS_INAPP_NOTIFS, enabled ? "on" : "off");
  } catch {}
  emit("notifications");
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
  if (!force && !isNotificationKindEnabled(notif.kind)) return false;
  // Show OS notification when tab is in background or unfocused (unless forced by test button)
  if (!force && typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus?.()) {
    return false;
  }
  const appBase = typeof window !== "undefined" ? window.__SAKURADIO_BASE__ || "" : "";
  const meta = getNotificationKindMeta(notif.kind);
  const title = notif.title || `${meta.emoji} SakuraDio`;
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
      title: "SakuraDio — Тестове сповіщення",
      body: "Якщо ви бачите це вікно, системні сповіщення браузера на ПК працюють!",
      link: "/settings#settings-app",
    },
    { force: true },
  );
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
  if (!isNotificationKindEnabled(notif.kind)) return;

  const alreadyExists = store.notifications.items.some((it) => it && it.id === notif.id);
  store.notifications.items = mergeIncomingNotification(store.notifications.items, notif, MAX_LOCAL_NOTIFICATIONS);
  if (!alreadyExists && !notif.isRead) {
    store.notifications.unreadCount = Number(store.notifications.unreadCount || 0) + 1;
  }
  store.notifications.loaded = true;
  emit("notifications", notif);

  const shownOs = await maybeShowBrowserNotification(notif);
  if (!shownOs && isInAppNotificationToastsEnabled()) {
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
    const uid = store.session.user?.id || null;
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
      fetchNotifications({ silent: true });
    }
  };

  subscribe("session", syncWithSession);
  syncWithSession();
}
