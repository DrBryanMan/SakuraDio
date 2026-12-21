/** History API SPA router supporting root paths, GitHub Pages subpaths, /profile, /u/:username, and /auth/hikka. */

import { emit, hasPremiumAccess, store } from "./store.js";
import { t } from "../i18n/uk.js";
import { showToast } from "../components/toast.js";

const STATIC_ROUTES = new Set(["/", "/catalog", "/artists", "/playlists", "/chat", "/requests", "/users", "/admin", "/settings", "/settings/visualizer", "/settings/timer", "/profile", "/profile/edit", "/profile/history", "/premium", "/share", "/share/hikka", "/partners", "/auth/hikka"]);
const TOP_SEGMENTS = new Set(["catalog", "artists", "playlists", "chat", "requests", "users", "admin", "settings", "profile", "premium", "share", "partners", "u", "artist", "auth"]);
let basePath = "";

function detectBasePath() {
  const segments = window.location.pathname.split("/").filter(Boolean);
  const prefix = [];
  for (const seg of segments) {
    if (TOP_SEGMENTS.has(seg)) break;
    prefix.push(seg);
  }
  return prefix.length ? `/${prefix.join("/")}` : "";
}

export function isValidRoute(route) {
  if (STATIC_ROUTES.has(route)) return true;
  if (route.startsWith("/u/") && route.length > 3) return true;
  if (route.startsWith("/artist/") && route.length > 8) return true;
  if (route.startsWith("/playlists/") && route.length > 11) return true;
  return false;
}

export function parsePlaylistId(route) {
  if (!route || !route.startsWith("/playlists/")) return null;
  try {
    return decodeURIComponent(route.slice(11)).trim() || null;
  } catch {
    return route.slice(11).trim() || null;
  }
}

export function playlistRoute(playlistId) {
  return `/playlists/${encodeURIComponent(playlistId)}`;
}

export function parseArtistId(route) {
  if (!route || !route.startsWith("/artist/")) return null;
  try {
    return decodeURIComponent(route.slice(8)).trim() || null;
  } catch {
    return route.slice(8).trim() || null;
  }
}

export function artistRoute(artistId) {
  return `/artist/${encodeURIComponent(artistId)}`;
}

export function adminRoute({ animeId = "", artistId = "" } = {}) {
  const params = new URLSearchParams();
  const an = String(animeId || "").trim();
  const ar = String(artistId || "").trim();
  if (an) params.set("anime", an);
  else if (ar) params.set("artist", ar);
  const qs = params.toString();
  return qs ? `/admin?${qs}` : "/admin";
}

export function catalogRoute(title = "", { tab = "animes", animeId = "" } = {}) {
  const params = new URLSearchParams();
  if (tab === "artists") params.set("tab", "artists");
  const q = String(title || "").trim();
  if (q) params.set("q", q);
  const aid = String(animeId || "").trim();
  if (aid && tab !== "artists") params.set("anime", aid);
  const qs = params.toString();
  return qs ? `/catalog?${qs}` : "/catalog";
}

export function catalogArtistsRoute(query = "") {
  return catalogRoute(query, { tab: "artists" });
}

export function parseCatalogQuery(search = typeof window !== "undefined" ? window.location.search : "") {
  if (!search) return "";
  try {
    return new URLSearchParams(search).get("q") || "";
  } catch {
    return "";
  }
}

export function parseCatalogAnimeId(search = typeof window !== "undefined" ? window.location.search : "") {
  if (!search) return "";
  try {
    return (new URLSearchParams(search).get("anime") || "").trim();
  } catch {
    return "";
  }
}

export function parseCatalogTab(
  search = typeof window !== "undefined" ? window.location.search : "",
  route = store.route,
) {
  if (route === "/artists") return "artists";
  if (!search) return "animes";
  try {
    return new URLSearchParams(search).get("tab") === "artists" ? "artists" : "animes";
  } catch {
    return "animes";
  }
}

export function parseProfileUsername(route) {
  if (!route || !route.startsWith("/u/")) return null;
  const rest = route.slice(3);
  const slashIdx = rest.indexOf("/");
  const rawUser = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
  try {
    return decodeURIComponent(rawUser).trim() || null;
  } catch {
    return rawUser.trim() || null;
  }
}

export function isProfileHistoryRoute(route) {
  if (!route) return false;
  if (route === "/profile/history") return true;
  if (route.startsWith("/u/") && route.endsWith("/history")) {
    const mid = route.slice(3, -8);
    return mid.length > 0 && !mid.includes("/");
  }
  return false;
}

export function parseProfileHistoryUsername(route) {
  if (route === "/profile/history") return null;
  if (!isProfileHistoryRoute(route)) return null;
  return parseProfileUsername(route);
}

export function profileRoute(username) {
  return `/u/${encodeURIComponent(username)}`;
}

export function profileHistoryRoute(username = null) {
  if (!username) return "/profile/history";
  return `/u/${encodeURIComponent(username)}/history`;
}

export function getLogicalRoute(pathname = window.location.pathname) {
  let clean = pathname;
  if (basePath && clean.startsWith(basePath)) {
    clean = clean.slice(basePath.length) || "/";
  }
  clean = clean.replace(/\/+$/, "") || "/";
  return isValidRoute(clean) ? clean : "/";
}

export function routeHref(route) {
  const normalized = route.startsWith("/") ? route : `/${route}`;
  if (normalized === "/") return basePath ? `${basePath}/` : "/";
  return `${basePath}${normalized}`;
}

export function navigate(route, { replace = false } = {}) {
  const raw = String(route || "/");
  const hashIdx = raw.indexOf("#");
  const withoutHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const hashPart = hashIdx >= 0 ? raw.slice(hashIdx) : "";
  const qIdx = withoutHash.indexOf("?");
  const pathPart = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
  let searchPart = qIdx >= 0 ? withoutHash.slice(qIdx) : "";

  let target = isValidRoute(pathPart) ? pathPart : "/";
  if ((target === "/admin" || target === "/settings/timer") && !store.session.isAdmin) {
    showToast(t.admin.denied, "err");
    target = target === "/settings/timer" ? "/settings" : "/";
    searchPart = "";
    replace = true;
  }

  const fullPath = routeHref(target);
  const fullUrl = `${fullPath}${searchPart}${hashPart}`;
  if (window.location.pathname !== fullPath || window.location.search !== searchPart || window.location.hash !== hashPart) {
    if (replace) {
      window.history.replaceState({ route: target }, "", fullUrl);
    } else {
      window.history.pushState({ route: target }, "", fullUrl);
    }
  }
  const isCatalogTarget = target === "/catalog" || target === "/artists";
  store.catalogQuery = isCatalogTarget ? parseCatalogQuery(searchPart) : "";
  if (isCatalogTarget) {
    store.catalogTab = parseCatalogTab(searchPart, target);
  }
  store.route = target;
  emit("route", target);
}

export function initRouter() {
  basePath = detectBasePath();
  let initial = getLogicalRoute();
  if ((initial === "/admin" || initial === "/settings/timer") && !store.session.isAdmin) {
    showToast(t.admin.denied, "err");
    initial = initial === "/settings/timer" ? "/settings" : "/";
    window.history.replaceState({ route: initial }, "", routeHref(initial));
  }
  store.route = initial;
  const isInitialCatalog = initial === "/catalog" || initial === "/artists";
  store.catalogQuery = isInitialCatalog ? parseCatalogQuery(window.location.search) : "";
  if (isInitialCatalog) {
    store.catalogTab = parseCatalogTab(window.location.search, initial);
  }

  window.addEventListener("popstate", () => {
    let next = getLogicalRoute();
    if ((next === "/admin" || next === "/settings/timer") && !store.session.isAdmin) {
      showToast(t.admin.denied, "err");
      next = next === "/settings/timer" ? "/settings" : "/";
      window.history.replaceState({ route: next }, "", routeHref(next));
    }
    store.route = next;
    const isNextCatalog = next === "/catalog" || next === "/artists";
    store.catalogQuery = isNextCatalog ? parseCatalogQuery(window.location.search) : "";
    if (isNextCatalog) {
      store.catalogTab = parseCatalogTab(window.location.search, next);
    }
    emit("route", next);
  });
}
