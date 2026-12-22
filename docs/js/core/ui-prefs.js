/** User UI Preferences: Floating Player pinned buttons & Mobile Bottom Nav customization. */

import { emit } from "./store.js";

export const LS_PLAYER_ACTIONS = "sakuradio:player-actions-v1";
export const LS_MOBILE_NAV = "sakuradio:mobile-nav-v1";

export const DEFAULT_PLAYER_ACTIONS = Object.freeze(["favorite"]);

export const PLAYER_ACTION_OPTIONS = Object.freeze([
  {
    id: "favorite",
    label: "Обране (лайк)",
    desc: "Сердечко для додавання поточного треку в «Обране»",
    icon: "heart",
  },
  {
    id: "playlistAdd",
    label: "Додати в плейлист",
    desc: "Швидке додавання поточного треку у ваші плейлисти",
    icon: "playlistAdd",
  },
  {
    id: "verify",
    label: "Перевірка треку",
    desc: "Підтвердження або верифікація відповідності аудіо",
    icon: "verified",
  },
  {
    id: "report",
    label: "Скарга на трек",
    desc: "Повідомити про помилку або неправильний трек",
    icon: "error",
  },
  {
    id: "reactions",
    label: "Живі реакції",
    desc: "Швидкі емоджі-реакції поверх плеєра в прямому етері",
    icon: "emojiAdd",
  },
  {
    id: "sleepTimer",
    label: "Таймер сну",
    desc: "Автоматична зупинка відтворення через заданий час",
    icon: "moon",
  },
  {
    id: "pip",
    label: "Міні-плеєр (PiP)",
    desc: "Плаваюче вікно плеєра поверх інших вікон",
    icon: "pip",
    requiresPiP: true,
  },
  {
    id: "admin",
    label: "Керування етером (адмін)",
    desc: "Заміна версії YTM, пропуск треку та пауза етеру",
    icon: "skip",
    adminOnly: true,
  },
]);

const VALID_PLAYER_ACTION_IDS = new Set(PLAYER_ACTION_OPTIONS.map((item) => item.id));

export const MAX_MOBILE_NAV_ITEMS = 4;
export const MIN_MOBILE_NAV_ITEMS = 1;
export const DEFAULT_MOBILE_NAV_IDS = Object.freeze(["radio", "catalog", "chat", "requests"]);

export const MOBILE_NAV_OPTIONS = Object.freeze([
  { id: "radio", route: "/", label: "Радіо", icon: "live" },
  { id: "catalog", route: "/catalog", label: "Каталог", icon: "library" },
  { id: "chat", route: "/chat", label: "Чат", icon: "chat" },
  { id: "requests", route: "/requests", label: "Запити", icon: "requests" },
  { id: "playlists", route: "/playlists", label: "Плейлисти", icon: "playlist" },
  { id: "users", route: "/users", label: "Учасники", icon: "trophy" },
  { id: "profile", route: "/profile", label: "Профіль", icon: "person" },
  { id: "premium", route: "/premium", label: "Blossom", icon: "star" },
  { id: "share", route: "/share", label: "Віджети", icon: "widget" },
  { id: "partners", route: "/partners", label: "Партнери", icon: "globe" },
  { id: "settings", route: "/settings", label: "Налаштування", icon: "settings" },
  { id: "admin", route: "/admin", label: "Адмінка", icon: "database", adminOnly: true },
]);

const VALID_MOBILE_NAV_IDS = new Set(MOBILE_NAV_OPTIONS.map((item) => item.id));
export const MOBILE_NAV_OPTION_MAP = new Map(MOBILE_NAV_OPTIONS.map((item) => [item.id, item]));

export function normalizePlayerActions(raw) {
  if (!Array.isArray(raw)) return [...DEFAULT_PLAYER_ACTIONS];
  const seen = new Set();
  const out = [];
  for (const id of raw) {
    if (typeof id === "string" && VALID_PLAYER_ACTION_IDS.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function getPinnedPlayerActions() {
  try {
    const raw = localStorage.getItem(LS_PLAYER_ACTIONS);
    if (raw === null) return [...DEFAULT_PLAYER_ACTIONS];
    return normalizePlayerActions(JSON.parse(raw));
  } catch {
    return [...DEFAULT_PLAYER_ACTIONS];
  }
}

export function setPinnedPlayerActions(ids) {
  const normalized = normalizePlayerActions(ids);
  try {
    localStorage.setItem(LS_PLAYER_ACTIONS, JSON.stringify(normalized));
  } catch {}
  emit("uiPrefs", { changed: "playerActions", value: normalized });
  return normalized;
}

export function togglePinnedPlayerAction(actionId) {
  if (!VALID_PLAYER_ACTION_IDS.has(actionId)) return getPinnedPlayerActions();
  const current = getPinnedPlayerActions();
  const next = current.includes(actionId)
    ? current.filter((id) => id !== actionId)
    : [...current, actionId];
  return setPinnedPlayerActions(next);
}

export function resetPinnedPlayerActions() {
  return setPinnedPlayerActions([...DEFAULT_PLAYER_ACTIONS]);
}

export function normalizeMobileNavIds(raw, { isAdmin = true } = {}) {
  if (!Array.isArray(raw)) return [...DEFAULT_MOBILE_NAV_IDS];
  const seen = new Set();
  const out = [];
  for (const id of raw) {
    if (typeof id !== "string" || !VALID_MOBILE_NAV_IDS.has(id) || seen.has(id)) continue;
    const meta = MOBILE_NAV_OPTION_MAP.get(id);
    if (meta?.adminOnly && !isAdmin) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_MOBILE_NAV_ITEMS) break;
  }
  if (out.length < MIN_MOBILE_NAV_ITEMS) {
    return [...DEFAULT_MOBILE_NAV_IDS];
  }
  return out;
}

export function getMobileNavIds({ isAdmin = true } = {}) {
  try {
    const raw = localStorage.getItem(LS_MOBILE_NAV);
    if (raw === null) return [...DEFAULT_MOBILE_NAV_IDS];
    return normalizeMobileNavIds(JSON.parse(raw), { isAdmin });
  } catch {
    return [...DEFAULT_MOBILE_NAV_IDS];
  }
}

export function setMobileNavIds(ids, { isAdmin = true } = {}) {
  const normalized = normalizeMobileNavIds(ids, { isAdmin });
  try {
    localStorage.setItem(LS_MOBILE_NAV, JSON.stringify(normalized));
  } catch {}
  emit("uiPrefs", { changed: "mobileNav", value: normalized });
  return normalized;
}

export function reorderListItems(list, fromIndex, toIndex) {
  if (!Array.isArray(list)) return [];
  const len = list.length;
  if (fromIndex < 0 || fromIndex >= len || toIndex < 0 || toIndex >= len || fromIndex === toIndex) {
    return [...list];
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function resetMobileNavIds() {
  return setMobileNavIds([...DEFAULT_MOBILE_NAV_IDS]);
}
