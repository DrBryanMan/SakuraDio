/** Central reactive pub/sub store for sakuradio. SPA. */

import { getOrCreateClientId, getSavedNick, saveNick } from "./config.js";

const listeners = new Map();

export const store = {
  clientId: getOrCreateClientId(),
  nick: getSavedNick(),
  guest: {
    avatarHue: null,
    lastNickChangedAt: null,
    nextNickChangeAt: null,
  },
  route: "/",
  catalogQuery: "",
  catalogTab: "animes",
  catalogAnimeSort: "alpha",
  catalogAnimeSortDir: "asc",
  catalogArtistSort: "alpha",
  catalogArtistSortDir: "asc",
  adminAnimeSort: "created",
  adminAnimeSortDir: "desc",
  wsStatus: "connecting", // connecting | connected | reconnecting
  clockOffsetMs: 0,
  session: {
    isAdmin: false,
    isPremium: false,
    betaFreeBlossom: false,
    user: null,
    favoriteTrackIds: new Set(),
    favoriteArtistIds: new Set(),
    myPlaylists: [],
    playlistTrackIds: new Set(),
    likedPlaylistIds: new Set(),
    hikkaOAuthEnabled: false,
    telegramBotEnabled: false,
    telegramBotUsername: null,
    csrfToken: null,
    requiresUsername: false,
  },
  radio: {
    broadcastPaused: false,
    current: null,
    upcoming: null,
    queue: [],
    activePlaylist: null,
    nightMode: null,
    smartMix: null,
    voteSkip: null,
    cooldownTrackIds: [],
    cooldowns: {},
    cooldownSeconds: 600,
    animeCooldowns: {},
    animeCooldownSeconds: 300,
    stats: {
      recentRequests: [],
      recentPlays: [],
      trackRequestCounts: {},
      registeredUsersCount: 0,
      topListener: null,
      trackPlayCounts: {},
    },
    catalogVersion: 0,
    listenersCount: 0,
    liveReactions: { trackId: "", counts: {}, mine: [] },
  },
  catalog: {
    catalogVersion: 0,
    animes: [],
    releases: [],
    artists: [],
    loaded: false,
  },
  audio: {
    listening: false,
    loading: false,
    volume: 0.8,
    muted: false,
    elapsed: 0,
    duration: 0,
  },
  stream: {
    activeId: "live", // "live" | "personal" (extensible for future streams like "covers")
  },
  personal: {
    tracks: [],
    currentIndex: -1,
    playing: false,
    loading: false,
    shuffle: false,
    repeat: "all", // "off" | "all" | "one"
    autoRemovePlayed: false,
    source: null, // { type: "playlist" | "track" | "favorites" | "anime", id, title }
    elapsed: 0,
    duration: 0,
  },
  chat: {
    messages: [],
    pinnedMessage: null,
    roomUsers: [],
    registeredUsers: [],
    registeredUsersLoadedAt: 0,
    anonymousCount: 0,
    loaded: false,
    unreadCount: 0,
    unreadMentions: 0,
    activeViewCount: 0,
  },
  notifications: {
    items: [],
    unreadCount: 0,
    loaded: false,
    loading: false,
  },
  sleepTimer: {
    mode: "off", // "off" | "duration" | "end_of_track"
    endsAt: null,
    startedAt: null,
    durationMin: 0,
    fading: false,
  },
};

export function markChatActive(isActive) {
  if (isActive) {
    store.chat.activeViewCount += 1;
    if (store.chat.unreadCount > 0 || store.chat.unreadMentions > 0) {
      store.chat.unreadCount = 0;
      store.chat.unreadMentions = 0;
      emit("chatUnread");
    }
  } else {
    store.chat.activeViewCount = Math.max(0, store.chat.activeViewCount - 1);
  }
}

export function subscribe(topic, fn) {
  if (!listeners.has(topic)) listeners.set(topic, new Set());
  listeners.get(topic).add(fn);
  return () => listeners.get(topic)?.delete(fn);
}

export function emit(topic, payload) {
  const subs = listeners.get(topic);
  if (!subs) return;
  for (const fn of subs) {
    try {
      fn(payload ?? store);
    } catch (err) {
      console.error(`Store listener error (${topic}):`, err);
    }
  }
}

export function isTrackFavorited(trackId) {
  return Boolean(trackId && store.session.favoriteTrackIds?.has(trackId));
}

export function isArtistFavorited(artistId) {
  return Boolean(artistId && store.session.favoriteArtistIds?.has(artistId));
}

export function rebuildPlaylistTrackIdsSet(myPlaylists) {
  const set = new Set();
  if (Array.isArray(myPlaylists)) {
    for (const pl of myPlaylists) {
      if (Array.isArray(pl?.trackIds)) {
        for (const tid of pl.trackIds) set.add(tid);
      }
    }
  }
  return set;
}

export function isTrackInAnyPlaylist(trackId) {
  return Boolean(trackId && store.session.playlistTrackIds?.has(trackId));
}

export function isPlaylistLiked(playlistId) {
  return Boolean(playlistId && store.session.likedPlaylistIds?.has(playlistId));
}

export const BLOSSOM_TIERS = Object.freeze({
  sakura: Object.freeze({ id: "sakura", rank: 1, name: "Sakura", icon: "🌸", label: "🌸 Sakura" }),
  peony: Object.freeze({ id: "peony", rank: 2, name: "Peony", icon: "🪻", label: "🪻 Peony" }),
  lotus: Object.freeze({ id: "lotus", rank: 3, name: "Lotus", icon: "🪷", label: "🪷 Lotus" }),
});

export function getBlossomTierMeta(tierId) {
  const key = String(tierId || "").toLowerCase();
  return Object.prototype.hasOwnProperty.call(BLOSSOM_TIERS, key) ? BLOSSOM_TIERS[key] : null;
}

export function getActualBlossomTier(session = store.session) {
  if (!session) return null;
  return getBlossomTierMeta(session.user?.premiumTier);
}

export function getPremiumTierRank(session = store.session) {
  if (!session) return 0;
  if (session.betaFreeBlossom) return 3;
  if (session.isAdmin || session.user?.isAdmin || session.user?.role === "admin") return 3;
  const meta = getActualBlossomTier(session);
  if (meta) return meta.rank;
  if (session.isPremium || session.user?.isPremium) return 1;
  return 0;
}

export function hasPremiumAccess(session = store.session) {
  return getPremiumTierRank(session) >= 1;
}

export function hasTier2Access(session = store.session) {
  return getPremiumTierRank(session) >= 2;
}

export function hasPersonalStreamAccess(session = store.session) {
  return getPremiumTierRank(session) >= 3;
}

export function isPersonalStreamActive() {
  return store.stream?.activeId === "personal";
}

export function getCurrentPersonalTrack() {
  const { tracks, currentIndex } = store.personal || {};
  if (!Array.isArray(tracks) || currentIndex < 0 || currentIndex >= tracks.length) return null;
  return tracks[currentIndex] || null;
}

export function getActivePlaybackTrack() {
  return isPersonalStreamActive() ? getCurrentPersonalTrack() : store.radio.current;
}

export function getDisplayNick() {
  return store.session.user?.username || store.nick || "";
}

export function applyGuestState(guestData, { syncNick = true } = {}) {
  if (!guestData || typeof guestData !== "object") return store.guest;
  const nextHue =
    typeof guestData.avatarHue === "number" && Number.isFinite(guestData.avatarHue)
      ? ((Math.round(guestData.avatarHue) % 360) + 360) % 360
      : store.guest.avatarHue;
  const nextLast =
    guestData.lastNickChangedAt === null || typeof guestData.lastNickChangedAt === "number"
      ? guestData.lastNickChangedAt
      : store.guest.lastNickChangedAt;
  const nextAllowed =
    guestData.nextNickChangeAt === null || typeof guestData.nextNickChangeAt === "number"
      ? guestData.nextNickChangeAt
      : store.guest.nextNickChangeAt;

  const guestChanged =
    store.guest.avatarHue !== nextHue ||
    store.guest.lastNickChangedAt !== nextLast ||
    store.guest.nextNickChangeAt !== nextAllowed;

  store.guest = {
    avatarHue: nextHue,
    lastNickChangedAt: nextLast,
    nextNickChangeAt: nextAllowed,
  };

  if (syncNick && typeof guestData.nick === "string" && !store.session.user) {
    const serverNick = guestData.nick.trim().slice(0, 30);
    if (serverNick !== store.nick) {
      store.nick = saveNick(serverNick);
      emit("nick", { fromServer: true });
    }
  }
  if (guestChanged) {
    emit("guest", store.guest);
  }
  return store.guest;
}

export function getServerNowMs() {
  return Date.now() + Number(store.clockOffsetMs || 0);
}

export function getAllTracksFlat() {
  const out = [];
  for (const anime of store.catalog.animes || []) {
    for (const tr of anime.tracks || []) out.push(tr);
  }
  for (const rel of store.catalog.releases || []) {
    for (const tr of rel.tracks || []) out.push(tr);
  }
  return out;
}
