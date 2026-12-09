/** History API SPA router supporting root paths, GitHub Pages subpaths, /profile, /u/:username, and /auth/hikka. */

import { emit, hasPremiumAccess, store } from "./store.js";
import { t } from "../i18n/uk.js";
import { showToast } from "../components/toast.js";

const STATIC_ROUTES = new Set(["/", "/catalog", "/artists", "/playlists", "/chat", "/requests", "/users", "/admin", "/settings", "/settings/visualizer", "/profile", "/auth/hikka"]);
const TOP_SEGMENTS = new Set(["catalog", "artists", "playlists", "chat", "requests", "users", "admin", "settings", "profile", "u", "artist", "auth"]);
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

export function catalogRoute(title = "", { tab = "animes" } = {}) {
  const params = new URLSearchParams();
  if (tab === "artists") params.set("tab", "artists");
  const q = String(title || "").trim();
  if (q) params.set("q", q);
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
  try {
    return decodeURIComponent(route.slice(3)).trim() || null;
  } catch {
    return route.slice(3).trim() || null;
  }
}

export function profileRoute(username) {
  return `/u/${encodeURIComponent(username)}`;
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
  const qIdx = raw.indexOf("?");
  const pathPart = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
  let searchPart = qIdx >= 0 ? raw.slice(qIdx) : "";

  let target = isValidRoute(pathPart) ? pathPart : "/";
  if (target === "/admin" && !store.session.isAdmin) {
    showToast(t.admin.denied, "err");
    target = "/";
    searchPart = "";
    replace = true;
  } else if (target === "/settings/visualizer" && !hasPremiumAccess()) {
    showToast(t.visualizer.premiumRequired, "info");
    target = "/settings";
    searchPart = "";
    replace = true;
  }

  const fullPath = routeHref(target);
  const fullUrl = `${fullPath}${searchPart}`;
  if (window.location.pathname !== fullPath || window.location.search !== searchPart) {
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
  if (initial === "/admin" && !store.session.isAdmin) {
    showToast(t.admin.denied, "err");
    initial = "/";
    window.history.replaceState({ route: "/" }, "", routeHref("/"));
  } else if (initial === "/settings/visualizer" && !hasPremiumAccess()) {
    showToast(t.visualizer.premiumRequired, "info");
    initial = "/settings";
    window.history.replaceState({ route: "/settings" }, "", routeHref("/settings"));
  }
  store.route = initial;
  const isInitialCatalog = initial === "/catalog" || initial === "/artists";
  store.catalogQuery = isInitialCatalog ? parseCatalogQuery(window.location.search) : "";
  if (isInitialCatalog) {
    store.catalogTab = parseCatalogTab(window.location.search, initial);
  }

  window.addEventListener("popstate", () => {
    let next = getLogicalRoute();
    if (next === "/admin" && !store.session.isAdmin) {
      showToast(t.admin.denied, "err");
      next = "/";
      window.history.replaceState({ route: "/" }, "", routeHref("/"));
    } else if (next === "/settings/visualizer" && !hasPremiumAccess()) {
      showToast(t.visualizer.premiumRequired, "info");
      next = "/settings";
      window.history.replaceState({ route: "/settings" }, "", routeHref("/settings"));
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
