/** Fetch API wrapper supporting clientId, CSRF, user/admin sessions, Hikka OAuth, and Favorites. */

import { mergeCatalogChanges } from "./catalog-sync.js";
import { apiUrl, getAdminBearer, isCrossOriginBackend, setAdminBearer } from "./config.js";
import { applyGuestState, emit, rebuildPlaylistTrackIdsSet, store } from "./store.js";
import { applyHolidayTimerConfig, applyHolidayTimerStyle } from "./theme.js";

export class ApiError extends Error {
  constructor(message, status = 0, data = null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function apiRequest(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const headers = new Headers(options.headers || {});
  headers.set("X-Client-Id", store.clientId);
  headers.set("ngrok-skip-browser-warning", "1");

  if (store.session.csrfToken && method !== "GET" && method !== "HEAD") {
    headers.set("X-CSRF-Token", store.session.csrfToken);
  }

  const bearer = getAdminBearer();
  if (bearer && (isCrossOriginBackend() || !store.session.csrfToken)) {
    headers.set("Authorization", `Bearer ${bearer}`);
  }

  let body = options.body;
  if (body && !(body instanceof FormData) && typeof body === "object") {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(body);
  }

  let resp;
  try {
    resp = await fetch(apiUrl(path), {
      ...options,
      method,
      headers,
      body,
      credentials: "include",
    });
  } catch (err) {
    throw new ApiError("Немає зв'язку із сервером. Перевірте тунель або URL у Налаштуваннях.", 0);
  }

  const contentType = resp.headers.get("content-type") || "";
  let data = null;
  if (contentType.includes("application/json")) {
    try {
      data = await resp.json();
    } catch {
      data = null;
    }
  }

  if (!resp.ok) {
    const msg =
      (data && (data.detail || data.error || data.message)) ||
      `Помилка сервера (${resp.status})`;
    throw new ApiError(typeof msg === "string" ? msg : JSON.stringify(msg), resp.status, data);
  }

  return data;
}

function applySessionPayload(data) {
  if (data?.bearerToken) {
    setAdminBearer(data.bearerToken);
  }
  const hasAuth = Boolean(data?.isAdmin || data?.user);
  if (!hasAuth && !data?.bearerToken) {
    setAdminBearer("");
  }
  const myPls = Array.isArray(data?.myPlaylists) ? data.myPlaylists : [];
  const isAdmin = Boolean(data?.isAdmin);
  const isPremium = Boolean(
    isAdmin || data?.isPremium || data?.user?.isPremium,
  );
  const betaFreeBlossom =
    typeof data?.betaFreeBlossom === "boolean"
      ? data.betaFreeBlossom
      : Boolean(store.session.betaFreeBlossom);
  store.session = {
    ...store.session,
    isAdmin,
    isPremium,
    betaFreeBlossom,
    user: data?.user || null,
    favoriteTrackIds: new Set(Array.isArray(data?.favoriteTrackIds) ? data.favoriteTrackIds : []),
    favoriteArtistIds: new Set(Array.isArray(data?.favoriteArtistIds) ? data.favoriteArtistIds : []),
    myPlaylists: myPls,
    playlistTrackIds: rebuildPlaylistTrackIdsSet(myPls),
    likedPlaylistIds: new Set(Array.isArray(data?.likedPlaylistIds) ? data.likedPlaylistIds : []),
    hikkaOAuthEnabled:
      typeof data?.hikkaOAuthEnabled === "boolean"
        ? data.hikkaOAuthEnabled
        : store.session.hikkaOAuthEnabled,
    telegramBotEnabled:
      typeof data?.telegramBotEnabled === "boolean"
        ? data.telegramBotEnabled
        : store.session.telegramBotEnabled,
    telegramBotUsername:
      typeof data?.telegramBotUsername === "string"
        ? data.telegramBotUsername
        : data?.telegramBotUsername === null
        ? null
        : store.session.telegramBotUsername,
    csrfToken: data?.csrfToken || null,
    requiresUsername:
      typeof data?.requiresUsername === "boolean"
        ? data.requiresUsername
        : store.session.requiresUsername,
  };
  if (data?.holidayTimer && typeof data.holidayTimer === "object") {
    applyHolidayTimerConfig(data.holidayTimer);
  } else if (typeof data?.holidayTimerStyle === "string") {
    applyHolidayTimerStyle(data.holidayTimerStyle);
  }
  if (data?.guest && !store.session.user) {
    applyGuestState(data.guest, { syncNick: true });
  }
  emit("session");
  emit("favorites");
  emit("favoriteArtists");
  emit("playlists");
  return store.session;
}

export async function updateGuestNick(nick) {
  const data = await apiRequest("/api/guest/nick", {
    method: "PUT",
    body: { nick: String(nick ?? "").trim().slice(0, 30) },
  });
  if (data?.guest) {
    applyGuestState(data.guest, { syncNick: true });
  }
  return data;
}

export async function fetchSession() {
  try {
    const data = await apiRequest("/api/session");
    return applySessionPayload(data);
  } catch {
    return store.session;
  }
}

// The save response and WebSocket state can announce the same revision in either order.
const pendingCatalogVersions = new Map();

export function fetchCatalog(version = 0) {
  if (!version) return loadCatalog();
  if (store.catalog.loaded && store.catalog.catalogVersion === version) return Promise.resolve(store.catalog);
  if (!pendingCatalogVersions.has(version)) {
    pendingCatalogVersions.set(version, loadCatalog().finally(() => pendingCatalogVersions.delete(version)));
  }
  return pendingCatalogVersions.get(version);
}

async function loadCatalog() {
  const prev = store.catalog;
  const since = prev.loaded ? prev.catalogVersion : 0;
  let data;
  try {
    data = await apiRequest(since ? `/api/catalog/changes?since=${since}` : "/api/catalog");
    if (data.changes) data = mergeCatalogChanges(prev, data);
  } catch (err) {
    if (!since || (err instanceof ApiError && err.status !== 404)) throw err;
    data = await apiRequest("/api/catalog");
  }
  if (prev !== store.catalog && data.catalogVersion <= store.catalog.catalogVersion) return store.catalog;
  store.catalog = {
    catalogVersion: Number(data?.catalogVersion || 0),
    animes: Array.isArray(data?.animes) ? data.animes : [],
    releases: Array.isArray(data?.releases) ? data.releases : [],
    artists: Array.isArray(data?.artists) ? data.artists : [],
    loaded: true,
  };
  emit("catalog");
  return store.catalog;
}

export async function registerUser({ username, password, referralCode = null }) {
  const data = await apiRequest("/api/auth/register", {
    method: "POST",
    body: { username, password, referralCode },
  });
  applySessionPayload(data);
  return data;
}

export async function redeemPromoApi(code) {
  const data = await apiRequest("/api/me/promo", { method: "POST", body: { code } });
  if (data?.user) applySessionPayload({ ...store.session, user: data.user, isPremium: Boolean(data.user.premiumTier || data.user.isAdmin) });
  return data;
}

export async function exchangePremiumApi() {
  const data = await apiRequest("/api/me/premium/exchange", { method: "POST" });
  if (data?.user) {
    store.session.user = data.user;
    store.session.isPremium = Boolean(data.user.isPremium || store.session.isAdmin);
    emit("session");
  }
  return data;
}

export async function fetchMyPetalTransactions({
  direction = "all",
  offset = 0,
  limit = 20,
  signal,
} = {}) {
  const params = new URLSearchParams({
    direction: String(direction || "all"),
    offset: String(Math.max(0, Number(offset) || 0)),
    limit: String(Math.max(1, Math.min(100, Number(limit) || 20))),
  });
  return apiRequest(`/api/me/petals/transactions?${params.toString()}`, { signal });
}

export async function fetchUserPetalTransactions(
  username,
  { direction = "all", offset = 0, limit = 20, signal } = {},
) {
  const params = new URLSearchParams({
    direction: String(direction || "all"),
    offset: String(Math.max(0, Number(offset) || 0)),
    limit: String(Math.max(1, Math.min(100, Number(limit) || 20))),
  });
  return apiRequest(
    `/api/users/${encodeURIComponent(username)}/petals/transactions?${params.toString()}`,
    { signal },
  );
}

export async function adminLogin({ username = "", password = "", token = "" }) {
  const data = await apiRequest("/api/auth/login", {
    method: "POST",
    body: { username, password, token },
  });
  applySessionPayload(data);
  return data;
}

export const loginAccount = adminLogin;

export async function adminLogout() {
  try {
    await apiRequest("/api/auth/logout", { method: "POST" });
  } finally {
    setAdminBearer("");
    store.session = {
      ...store.session,
      isAdmin: false,
      isPremium: false,
      user: null,
      favoriteTrackIds: new Set(),
      favoriteArtistIds: new Set(),
      myPlaylists: [],
      playlistTrackIds: new Set(),
      likedPlaylistIds: new Set(),
      csrfToken: null,
    };
    emit("session");
    emit("favorites");
    emit("favoriteArtists");
    emit("playlists");
  }
}

export const logoutAccount = adminLogout;

export async function fetchHikkaOAuthConfig() {
  return apiRequest("/api/auth/hikka/config");
}

export async function exchangeHikkaOAuth(requestReference, referralCode = null) {
  const data = await apiRequest("/api/auth/hikka/exchange", {
    method: "POST",
    body: { requestReference, referralCode },
  });
  applySessionPayload(data);
  return data;
}

function applyUpdatedSessionUser(userObj) {
  if (!userObj || !store.session.user) return;
  store.session.user = userObj;
  store.session.isPremium = Boolean(userObj.isPremium || store.session.isAdmin);
  emit("session");
}

export async function checkHikkaWatchlistOnFavoriteApi(trackId) {
  const data = await apiRequest(`/api/me/hikka/watchlist/on-favorite/${encodeURIComponent(trackId)}`, {
    method: "POST",
  });
  if (data?.user) applyUpdatedSessionUser(data.user);
  return data;
}

export async function updateHikkaWatchlistAnimeApi(slug, { status = "planned", watchlistMode = null } = {}) {
  const body = { status };
  if (watchlistMode) body.watchlistMode = watchlistMode;
  const data = await apiRequest(`/api/me/hikka/watchlist/anime/${encodeURIComponent(slug)}`, {
    method: "PUT",
    body,
  });
  if (data?.user) applyUpdatedSessionUser(data.user);
  return data;
}

export async function updateHikkaWatchlistSettingsApi(mode) {
  const data = await apiRequest("/api/me/hikka/watchlist/settings", {
    method: "PUT",
    body: { mode },
  });
  if (data?.user) applyUpdatedSessionUser(data.user);
  return data;
}

export async function fetchMyHikkaWatchlistApi({ watchStatus = null, page = 1, size = 50 } = {}) {
  const params = new URLSearchParams();
  if (watchStatus) params.set("watchStatus", watchStatus);
  if (page) params.set("page", String(page));
  if (size) params.set("size", String(size));
  const qs = params.toString();
  return apiRequest(`/api/me/hikka/watchlist${qs ? `?${qs}` : ""}`);
}

export async function setBroadcastPausedApi(paused) {
  const data = await apiRequest(paused ? "/api/admin/radio/pause" : "/api/admin/radio/resume", {
    method: "POST",
  });
  if (typeof data?.broadcastPaused === "boolean" && store.radio.broadcastPaused !== data.broadcastPaused) {
    store.radio.broadcastPaused = data.broadcastPaused;
    emit("radio");
  }
  return data;
}

export async function setBetaFreeBlossomApi(enabled) {
  const data = await apiRequest("/api/admin/settings/beta-blossom", {
    method: "PUT",
    body: { enabled: Boolean(enabled) },
  });
  if (typeof data?.betaFreeBlossom === "boolean" && store.session.betaFreeBlossom !== data.betaFreeBlossom) {
    store.session.betaFreeBlossom = data.betaFreeBlossom;
    emit("session");
  }
  return data;
}

export async function setHolidayTimerConfigApi(payload) {
  const data = await apiRequest("/api/admin/settings/holiday-timer", {
    method: "PUT",
    body: payload,
  });
  if (data?.holidayTimer && typeof data.holidayTimer === "object") {
    applyHolidayTimerConfig(data.holidayTimer);
  } else if (typeof data?.holidayTimerStyle === "string") {
    applyHolidayTimerStyle(data.holidayTimerStyle);
  }
  return data;
}

export async function setHolidayTimerStyleApi(style) {
  return setHolidayTimerConfigApi({ style });
}

export async function toggleFavoriteTrackApi(trackId) {
  const already = store.session.favoriteTrackIds.has(trackId);
  if (already) store.session.favoriteTrackIds.delete(trackId);
  else store.session.favoriteTrackIds.add(trackId);
  emit("favorites");

  try {
    const data = await apiRequest(`/api/me/favorites/${encodeURIComponent(trackId)}`, {
      method: already ? "DELETE" : "POST",
    });
    if (Array.isArray(data?.favoriteTrackIds)) {
      store.session.favoriteTrackIds = new Set(data.favoriteTrackIds);
      emit("favorites");
    }
    return !already;
  } catch (err) {
    // Rollback optimistic update
    if (already) store.session.favoriteTrackIds.add(trackId);
    else store.session.favoriteTrackIds.delete(trackId);
    emit("favorites");
    throw err;
  }
}

export async function toggleFavoriteArtistApi(artistId) {
  const already = store.session.favoriteArtistIds.has(artistId);
  if (already) store.session.favoriteArtistIds.delete(artistId);
  else store.session.favoriteArtistIds.add(artistId);
  emit("favoriteArtists");

  try {
    const data = await apiRequest(`/api/me/favorite-artists/${encodeURIComponent(artistId)}`, {
      method: already ? "DELETE" : "POST",
    });
    if (Array.isArray(data?.favoriteArtistIds)) {
      store.session.favoriteArtistIds = new Set(data.favoriteArtistIds);
      emit("favoriteArtists");
    }
    return !already;
  } catch (err) {
    if (already) store.session.favoriteArtistIds.add(artistId);
    else store.session.favoriteArtistIds.delete(artistId);
    emit("favoriteArtists");
    throw err;
  }
}

export function applyMyPlaylistsSummary(list) {
  if (Array.isArray(list)) {
    store.session.myPlaylists = list;
    store.session.playlistTrackIds = rebuildPlaylistTrackIdsSet(list);
    emit("playlists");
  }
}

export async function fetchPlaylistsApi({ scope = "all", q = "", sort = "updated" } = {}) {
  const params = new URLSearchParams();
  if (scope) params.set("scope", scope);
  if (q) params.set("q", q);
  if (sort) params.set("sort", sort);
  const qs = params.toString();
  return apiRequest(`/api/playlists${qs ? `?${qs}` : ""}`);
}

export async function fetchPlaylistDetailApi(playlistId) {
  return apiRequest(`/api/playlists/${encodeURIComponent(playlistId)}`);
}

export async function createPlaylistApi(bodyOrFormData) {
  const data = await apiRequest("/api/playlists", {
    method: "POST",
    body: bodyOrFormData,
  });
  applyMyPlaylistsSummary(data?.myPlaylists);
  return data;
}

export async function updatePlaylistApi(playlistId, bodyOrFormData) {
  const data = await apiRequest(`/api/playlists/${encodeURIComponent(playlistId)}`, {
    method: "PUT",
    body: bodyOrFormData,
  });
  applyMyPlaylistsSummary(data?.myPlaylists);
  return data;
}

export async function deletePlaylistApi(playlistId) {
  const data = await apiRequest(`/api/playlists/${encodeURIComponent(playlistId)}`, {
    method: "DELETE",
  });
  applyMyPlaylistsSummary(data?.myPlaylists);
  return data;
}

export async function addTracksToPlaylistApi(playlistId, trackIds) {
  const ids = Array.isArray(trackIds) ? trackIds : [trackIds];
  const data = await apiRequest(`/api/playlists/${encodeURIComponent(playlistId)}/tracks`, {
    method: "POST",
    body: { trackIds: ids },
  });
  applyMyPlaylistsSummary(data?.myPlaylists);
  return data;
}

export async function removeTrackFromPlaylistApi(playlistId, trackId) {
  const data = await apiRequest(
    `/api/playlists/${encodeURIComponent(playlistId)}/tracks/${encodeURIComponent(trackId)}`,
    { method: "DELETE" },
  );
  applyMyPlaylistsSummary(data?.myPlaylists);
  return data;
}

export async function reorderPlaylistTracksApi(playlistId, trackIds) {
  const data = await apiRequest(`/api/playlists/${encodeURIComponent(playlistId)}/tracks/reorder`, {
    method: "PUT",
    body: { trackIds },
  });
  applyMyPlaylistsSummary(data?.myPlaylists);
  return data;
}

export async function clonePlaylistApi(playlistId) {
  const data = await apiRequest(`/api/playlists/${encodeURIComponent(playlistId)}/clone`, {
    method: "POST",
  });
  applyMyPlaylistsSummary(data?.myPlaylists);
  return data;
}

export async function togglePlaylistLikeApi(playlistId) {
  const already = store.session.likedPlaylistIds.has(playlistId);
  if (already) store.session.likedPlaylistIds.delete(playlistId);
  else store.session.likedPlaylistIds.add(playlistId);
  emit("playlists");
  try {
    const data = await apiRequest(`/api/playlists/${encodeURIComponent(playlistId)}/like`, {
      method: already ? "DELETE" : "POST",
    });
    if (Array.isArray(data?.likedPlaylistIds)) {
      store.session.likedPlaylistIds = new Set(data.likedPlaylistIds);
      emit("playlists");
    }
    return data;
  } catch (err) {
    if (already) store.session.likedPlaylistIds.add(playlistId);
    else store.session.likedPlaylistIds.delete(playlistId);
    emit("playlists");
    throw err;
  }
}

export async function sharePlaylistToChatApi(playlistId, { comment = "", nick = "" } = {}) {
  return apiRequest(`/api/playlists/${encodeURIComponent(playlistId)}/share-chat`, {
    method: "POST",
    body: { comment, nick },
  });
}

export async function setActiveBroadcastPlaylistApi(playlistId, mode = "shuffle") {
  const data = await apiRequest("/api/admin/radio/active-playlist", {
    method: "PUT",
    body: { playlistId: playlistId || null, mode },
  });
  if (data && "activePlaylist" in data) {
    store.radio.activePlaylist = data.activePlaylist || null;
    emit("radio");
  }
  return data;
}
