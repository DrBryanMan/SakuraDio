/**
 * Pure domain logic for catalog grouping, search scoring, and track availability.
 * Kept DOM-free so it can be unit-tested directly with Node.js (`node --test`).
 */

export const compareUk = (a, b) =>
  String(a ?? "").localeCompare(String(b ?? ""), "uk", { sensitivity: "base", numeric: true });

export const TYPE_ORDER = { OP: 0, ED: 1, OST: 2 };
export const TYPE_SECTION_LABELS = {
  OP: "Опенінги (OP)",
  ED: "Ендінги (ED)",
  OST: "OST / Insert",
  OTHER: "Інше",
};

export function normalizeAnimeTitleLang(lang) {
  return lang === "ja" ? "ja" : "en";
}

export function getAnimeOriginalTitle(anime, lang = "en") {
  if (!anime) return "";
  const mode = normalizeAnimeTitleLang(lang);
  if (mode === "ja") {
    return String(anime.titleJa || anime.title || "").trim();
  }
  return String(anime.title || anime.titleJa || "").trim();
}

export function getTrackAnimeOriginalTitle(track, lang = "en") {
  if (!track) return "";
  const mode = normalizeAnimeTitleLang(lang);
  if (mode === "ja") {
    return String(track.animeTitleJa || track.animeOriginalTitle || "").trim();
  }
  return String(track.animeOriginalTitle || track.animeTitleJa || "").trim();
}

export const ANIME_SORT_OPTIONS = Object.freeze([
  { id: "alpha", label: "За укр. назвою", icon: "sortAlpha", defaultDir: "asc" },
  { id: "alphaOrig", label: "За ориг. назвою", icon: "sortAlpha", defaultDir: "asc" },
  { id: "score", label: "За рейтингом (MAL / Hikka)", icon: "trophy", defaultDir: "desc" },
  { id: "created", label: "За датою додавання", icon: "calendar", defaultDir: "desc" },
  { id: "tracks", label: "За кількістю треків", icon: "music", defaultDir: "desc" },
  { id: "popular", label: "За популярністю", icon: "star", defaultDir: "desc" },
]);

export const ADMIN_ANIME_SORT_OPTIONS = Object.freeze([
  { id: "created", label: "За датою додавання", icon: "calendar", defaultDir: "desc" },
  { id: "alpha", label: "За укр. назвою", icon: "sortAlpha", defaultDir: "asc" },
  { id: "alphaOrig", label: "За ориг. назвою", icon: "sortAlpha", defaultDir: "asc" },
  { id: "tracks", label: "За кількістю треків", icon: "music", defaultDir: "desc" },
]);

export const ARTIST_SORT_OPTIONS = Object.freeze([
  { id: "alpha", label: "За іменем", icon: "sortAlpha", defaultDir: "asc" },
  { id: "tracks", label: "За кількістю треків", icon: "music", defaultDir: "desc" },
  { id: "animes", label: "За кількістю тайтлів", icon: "tv", defaultDir: "desc" },
  { id: "popular", label: "За популярністю", icon: "star", defaultDir: "desc" },
  { id: "created", label: "За датою додавання", icon: "calendar", defaultDir: "desc" },
]);

export function resolveSortSpec(sortBy, sortDir, options = ANIME_SORT_OPTIONS) {
  let field = String(sortBy || "alpha");
  let dir = sortDir === "asc" || sortDir === "desc" ? sortDir : null;

  if (field === "alpha-asc") {
    field = "alpha";
    dir = dir || "asc";
  } else if (field === "alpha-desc") {
    field = "alpha";
    dir = dir || "desc";
  } else if (field === "newest") {
    field = "created";
    dir = dir || "desc";
  } else if (field === "oldest") {
    field = "created";
    dir = dir || "asc";
  }

  const matched = options.find((opt) => opt.id === field) || options[0];
  return {
    field: matched.id,
    dir: dir || matched.defaultDir || "asc",
  };
}

export function parseTimestampMs(value) {
  if (value == null || value === "") return 0;
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function normalizeQuery(q) {
  return String(q ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function sortTracksWithinGroup(tracks) {
  return [...tracks].sort((a, b) => {
    const ta = a.type in TYPE_ORDER ? TYPE_ORDER[a.type] : 3;
    const tb = b.type in TYPE_ORDER ? TYPE_ORDER[b.type] : 3;
    if (ta !== tb) return ta - tb;
    const na = Number(a.typeNumber || 0);
    const nb = Number(b.typeNumber || 0);
    if (na !== nb) return na - nb;
    const titleCmp = compareUk(a.title, b.title);
    if (titleCmp !== 0) return titleCmp;
    return compareUk(a.artistDisplay, b.artistDisplay);
  });
}

export function splitByType(tracks) {
  const sorted = sortTracksWithinGroup(tracks);
  const buckets = new Map();
  for (const tr of sorted) {
    const key = tr.type && tr.type in TYPE_ORDER ? tr.type : "OTHER";
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(tr);
  }
  return Array.from(buckets.entries()).map(([typeKey, list]) => ({
    typeKey,
    label: TYPE_SECTION_LABELS[typeKey] || TYPE_SECTION_LABELS.OTHER,
    tracks: list,
  }));
}

/**
 * Group tracks of an anime for /catalog (PROMPT.md section 6.3):
 * 1. Parts (sorted by part number ASC, then partLabel):
 *    - Tracks in part without album
 *    - Albums in part (alphabetical)
 * 2. Albums without part (alphabetical)
 * 3. Uncategorized tracks
 */
export function groupAnimeTracksForCatalog(tracks) {
  const partsMap = new Map();
  const albumsOnlyMap = new Map();
  const uncategorized = [];

  for (const tr of tracks || []) {
    const hasPart = tr.part != null || Boolean(tr.partLabel);
    const albumName = (tr.album || "").trim();
    if (hasPart) {
      const partKey = `${tr.part ?? 999999}::${(tr.partLabel || "").trim().toLowerCase()}`;
      if (!partsMap.has(partKey)) {
        partsMap.set(partKey, {
          part: tr.part ?? null,
          partLabel: tr.partLabel || null,
          title: tr.partTitle || (tr.part ? `Частина ${tr.part}` : tr.partLabel || ""),
          noAlbum: [],
          albums: new Map(),
        });
      }
      const bucket = partsMap.get(partKey);
      if (albumName) {
        if (!bucket.albums.has(albumName)) bucket.albums.set(albumName, []);
        bucket.albums.get(albumName).push(tr);
      } else {
        bucket.noAlbum.push(tr);
      }
    } else if (albumName) {
      if (!albumsOnlyMap.has(albumName)) albumsOnlyMap.set(albumName, []);
      albumsOnlyMap.get(albumName).push(tr);
    } else {
      uncategorized.push(tr);
    }
  }

  const parts = Array.from(partsMap.values())
    .sort((a, b) => {
      const pa = a.part ?? Number.MAX_SAFE_INTEGER;
      const pb = b.part ?? Number.MAX_SAFE_INTEGER;
      if (pa !== pb) return pa - pb;
      return compareUk(a.title, b.title);
    })
    .map((p) => ({
      title: p.title,
      noAlbumSections: splitByType(p.noAlbum),
      albums: Array.from(p.albums.entries())
        .sort(([a], [b]) => compareUk(a, b))
        .map(([albumTitle, list]) => ({
          albumTitle,
          sections: splitByType(list),
        })),
    }));

  const albumsWithoutPart = Array.from(albumsOnlyMap.entries())
    .sort(([a], [b]) => compareUk(a, b))
    .map(([albumTitle, list]) => ({
      albumTitle,
      sections: splitByType(list),
    }));

  const uncategorizedSections = splitByType(uncategorized);

  return { parts, albumsWithoutPart, uncategorizedSections };
}

/**
 * Group tracks of an anime for /admin (PROMPT.md section 6.7):
 * «Частина / Альбом», «Частина», «Альбом», «Інше» (last); inside by type with dividers.
 */
export function groupAnimeTracksForAdmin(tracks) {
  const buckets = new Map();
  for (const tr of tracks || []) {
    const pt = (tr.partTitle || "").trim();
    const alb = (tr.album || "").trim();
    let label = "Інше";
    let rank = 3;
    if (pt && alb) {
      label = `${pt} / ${alb}`;
      rank = 0;
    } else if (pt) {
      label = pt;
      rank = 1;
    } else if (alb) {
      label = alb;
      rank = 2;
    }
    const key = `${rank}::${label.toLowerCase()}`;
    if (!buckets.has(key)) {
      buckets.set(key, { rank, part: tr.part ?? Number.MAX_SAFE_INTEGER, label, tracks: [] });
    }
    buckets.get(key).tracks.push(tr);
  }

  return Array.from(buckets.values())
    .sort((a, b) => a.rank - b.rank || a.part - b.part || compareUk(a.label, b.label))
    .map((g) => ({
      label: g.label,
      sections: splitByType(g.tracks),
    }));
}

function matchScore(haystack, query, startsScore, containsScore) {
  const norm = normalizeQuery(haystack);
  if (!norm || !query) return 0;
  if (norm.startsWith(query)) return startsScore;
  if (norm.includes(query)) return containsScore;
  return 0;
}

/**
 * Exact search match scoring per PROMPT.md section 6.4.
 */
export function scoreTrack(track, normalizedQuery, artistsById) {
  if (!normalizedQuery) return 0;
  let best = 0;

  // Title: starts 120 / contains 100
  best = Math.max(best, matchScore(track.title, normalizedQuery, 120, 100));

  // Artist display string: 90 / 80
  best = Math.max(best, matchScore(track.artistDisplay, normalizedQuery, 90, 80));

  // Individual artists & aliases: 88 / 78 and 76 / 70
  for (const name of track.artists || []) {
    best = Math.max(best, matchScore(name, normalizedQuery, 88, 78));
  }
  for (const aid of track.artistIds || []) {
    const artist = artistsById.get(aid);
    if (!artist) continue;
    best = Math.max(best, matchScore(artist.name, normalizedQuery, 88, 78));
    if (artist.alias) {
      best = Math.max(best, matchScore(artist.alias, normalizedQuery, 76, 70));
    }
  }

  // Anime UA or original titles (EN / JA): 68 / 60
  best = Math.max(best, matchScore(track.animeTitle, normalizedQuery, 68, 60));
  best = Math.max(best, matchScore(track.animeOriginalTitle, normalizedQuery, 68, 60));
  best = Math.max(best, matchScore(track.animeTitleJa, normalizedQuery, 68, 60));

  return best;
}

/**
 * Build structured search results with 3 deduplicated sections (PROMPT.md section 6.4).
 */
export function searchCatalog(query, animes, artists, trackRequestCounts = {}) {
  const allTracks = [];
  for (const anime of animes || []) {
    for (const tr of anime.tracks || []) {
      if (tr?.isBanned) continue;
      allTracks.push(tr);
    }
  }
  const artistsById = new Map((artists || []).map((a) => [a.id, a]));
  const reqCount = (tr) => Number(trackRequestCounts?.[tr.id] || 0);
  const normQ = normalizeQuery(query);

  if (!normQ) {
    const popular = allTracks
      .filter((tr) => reqCount(tr) > 0)
      .sort((a, b) => reqCount(b) - reqCount(a) || compareUk(a.title, b.title))
      .slice(0, 12);
    return { mode: "popular", popular, matches: [], sameArtist: [], sameAnime: [], totalMatches: 0 };
  }

  const scored = [];
  for (const tr of allTracks) {
    const score = scoreTrack(tr, normQ, artistsById);
    if (score > 0) scored.push({ track: tr, score });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      reqCount(b.track) - reqCount(a.track) ||
      compareUk(a.track.title, b.track.title) ||
      compareUk(a.track.artistDisplay, b.track.artistDisplay),
  );

  const matches = scored.slice(0, 16).map((x) => x.track);
  const usedIds = new Set(matches.map((tr) => tr.id));

  const matchedArtistIds = new Set();
  const matchedAnimeIds = new Set();
  for (const tr of matches) {
    for (const aid of tr.artistIds || []) matchedArtistIds.add(aid);
    if (tr.animeId) matchedAnimeIds.add(tr.animeId);
  }

  const sameArtist = allTracks
    .filter((tr) => !usedIds.has(tr.id) && (tr.artistIds || []).some((aid) => matchedArtistIds.has(aid)))
    .sort((a, b) => reqCount(b) - reqCount(a) || compareUk(a.title, b.title))
    .slice(0, 8);
  for (const tr of sameArtist) usedIds.add(tr.id);

  const sameAnime = allTracks
    .filter((tr) => !usedIds.has(tr.id) && tr.animeId && matchedAnimeIds.has(tr.animeId))
    .sort((a, b) => reqCount(b) - reqCount(a) || compareUk(a.title, b.title))
    .slice(0, 8);

  return {
    mode: "results",
    popular: [],
    matches,
    sameArtist,
    sameAnime,
    totalMatches: scored.length,
  };
}

/**
 * Return remaining cooldown seconds for a track (0 if not on cooldown, null if legacy list without expiry).
 */
export function getTrackCooldownRemainingSec(trackId, radioState, nowMs = Date.now()) {
  if (!trackId) return 0;
  const map = radioState?.cooldowns;
  if (map && typeof map === "object" && Object.prototype.hasOwnProperty.call(map, trackId)) {
    const exp = Number(map[trackId]);
    if (!Number.isFinite(exp)) return 0;
    return Math.max(0, Math.ceil((exp - nowMs) / 1000));
  }
  const hasMap = map && typeof map === "object" && Object.keys(map).length > 0;
  if (!hasMap && Array.isArray(radioState?.cooldownTrackIds) && radioState.cooldownTrackIds.includes(trackId)) {
    return null;
  }
  return 0;
}

export function formatCooldownRemaining(sec) {
  const n = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const s = n % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function getAnimeCooldownRemainingSec(animeId, radioState, nowMs = Date.now()) {
  if (!animeId) return 0;
  const map = radioState?.animeCooldowns;
  if (map && typeof map === "object" && Object.prototype.hasOwnProperty.call(map, animeId)) {
    const exp = Number(map[animeId]);
    if (!Number.isFinite(exp)) return 0;
    return Math.max(0, Math.ceil((exp - nowMs) / 1000));
  }
  return 0;
}

/**
 * Determine whether an anime title is currently active in broadcast, queued, or on title cooldown.
 */
export function getAnimeOrderState(animeId, radioState, nowMs = Date.now()) {
  if (!animeId) return { ordered: false, reason: null, cooldownRemainingSec: 0 };
  if (radioState?.current?.animeId === animeId) {
    return { ordered: true, reason: "playing", cooldownRemainingSec: 0 };
  }
  if ((radioState?.queue || []).some((item) => item.animeId === animeId)) {
    return { ordered: true, reason: "queued", cooldownRemainingSec: 0 };
  }
  const rem = getAnimeCooldownRemainingSec(animeId, radioState, nowMs);
  if (rem > 0) {
    return { ordered: true, reason: "animeCooldown", cooldownRemainingSec: rem };
  }
  return { ordered: false, reason: null, cooldownRemainingSec: 0 };
}

/**
 * Evaluate whether a track can be ordered right now by the current client.
 */
export const MOOD_META = {
  calm: { label: "Спокійний", shortLabel: "Спокійний", iconName: "moon", cls: "mood-calm" },
  balanced: { label: "Помірний", shortLabel: "Помірний", iconName: "sakura", cls: "mood-balanced" },
  energetic: { label: "Енергійний", shortLabel: "Драйв", iconName: "bolt", cls: "mood-energetic" },
  intense: { label: "Хардкор", shortLabel: "Хардкор", iconName: "flame", cls: "mood-intense" },
};

export const DEEP_NIGHT_JOKES = [
  "Тссс… люди вже сплять! Цей трек розбудить половину чату — давай щось спокійніше до {until}",
  "Гей, ти розбудиш усіх сусідів по етеру! Вночі хардкор під замком — обери щось м'якше",
  "Занадто гучно для нічного етеру! Слухачі вже вкрилися пледиком — збережи цей бенгер на ранок",
  "Навіть нічні сови попросили прикрутити гучність. До {until} граємо лише спокійні треки",
  "Тссс! Сакура вже спить, а цей трек підніме на ноги весь Токіо. Обери щось затишніше до ранку",
  "Шонен-бійка серед ночі?! Люди сплять — розбудиш! Повертайся з цим треком після {until}",
  "Гітари вже відпочивають у чохлах. Вночі в етері лише спокійні вайби, щоб нікого не розбудити",
  "Зараз час для теплого чаю і тихих ендінгів, а не для слему під вікнами. Спробуй щось спокійніше!",
];

export function formatMoodMeta(mood) {
  if (!mood) return null;
  return MOOD_META[String(mood).toLowerCase()] || null;
}

export function pickDeepNightJoke(seed = "", until = "06:00") {
  let hash = 0;
  const str = String(seed || "");
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  const idx = Math.abs(hash + Math.floor(Date.now() / 60000)) % DEEP_NIGHT_JOKES.length;
  return DEEP_NIGHT_JOKES[idx].replace("{until}", until || "06:00");
}

export function getTrackNightStatus(track, nightMode) {
  if (!nightMode?.enabled || !nightMode?.isNight || !track?.mood) {
    return { status: "ok", phase: nightMode?.phase || "day", message: "" };
  }
  const restricted = Array.isArray(nightMode.restrictedMoods)
    ? nightMode.restrictedMoods
    : ["energetic", "intense"];
  if (!restricted.includes(track.mood)) {
    return { status: "ok", phase: nightMode.phase || "day", message: "" };
  }
  const until = nightMode.deepNightUntil || "06:00";
  if (nightMode.phase === "deep_night") {
    return {
      status: "blocked",
      phase: "deep_night",
      until,
      message: pickDeepNightJoke(track.id || track.title || "", until),
    };
  }
  if (nightMode.phase === "transition_start") {
    return {
      status: "warn",
      phase: "transition_start",
      until,
      message:
        "Починається нічний етер — цей трек досить гучний. Після перехідної години подібні треки будуть заблоковані до ранку. Ти точно хочеш розкачати чат перед сном?",
    };
  }
  if (nightMode.phase === "transition_end") {
    return {
      status: "warn",
      phase: "transition_end",
      until: nightMode.nightEnd || "07:00",
      message:
        "Етер ще прокидається — дехто ще досипає під спокійну музику, а цей трек доволі гучний. Точно влаштовуємо ранковий будильник?",
    };
  }
  return { status: "ok", phase: nightMode.phase || "day", message: "" };
}

export function getTrackAvailability(track, radioState, nowMs = Date.now()) {
  if (track?.isBanned) {
    return { status: "banned", canOrder: false, bannedReason: track.bannedReason || "" };
  }
  if (!track || track.playable === false) {
    return { status: "unavailable", canOrder: false };
  }
  if (radioState?.current?.id === track.id) {
    return { status: "playing", canOrder: false };
  }
  const queue = radioState?.queue || [];
  if (queue.some((item) => item.id === track.id)) {
    return { status: "queued", canOrder: false };
  }
  const cooldownRemainingSec = getTrackCooldownRemainingSec(track.id, radioState, nowMs);
  if (cooldownRemainingSec === null || cooldownRemainingSec > 0) {
    return { status: "cooldown", canOrder: false, cooldownRemainingSec };
  }
  const animeCooldownRemainingSec = getAnimeCooldownRemainingSec(track.animeId, radioState, nowMs);
  if (animeCooldownRemainingSec > 0) {
    return { status: "animeCooldown", canOrder: false, cooldownRemainingSec: animeCooldownRemainingSec };
  }
  const hasActiveVote = queue.some((item) => (item.votes || []).some((v) => v.isMine));
  if (hasActiveVote) {
    return { status: "busy", canOrder: false };
  }
  const night = getTrackNightStatus(track, radioState?.nightMode);
  if (night.status === "blocked") {
    return {
      status: "nightBlocked",
      canOrder: false,
      nightPhase: night.phase,
      nightMessage: night.message,
      nightUntil: night.until,
    };
  }
  if (night.status === "warn") {
    return {
      status: "available",
      canOrder: true,
      nightWarn: true,
      nightPhase: night.phase,
      nightMessage: night.message,
    };
  }
  return { status: "available", canOrder: true };
}

/**
 * Group tracks by anime title and sort by date added, popularity, or alphabetically.
 */
export function groupTracksByAnime(tracks, sortBy = "alpha", trackRequestCounts = {}) {
  const byAnime = new Map();
  const reqCount = (tr) => Number(trackRequestCounts?.[tr.id] || 0);
  for (const tr of tracks || []) {
    if (!tr) continue;
    const releaseId = tr.animeId ? null : tr.releaseId;
    const animeTitle = ((releaseId && tr.releaseTitle) || tr.animeTitle || tr.animeOriginalTitle || "Без тайтлу").trim();
    const key = releaseId ? `release:${releaseId}` : tr.animeId ? `id:${tr.animeId}` : `t:${animeTitle.toLowerCase()}`;
    const favAt = Number(tr.favoritedAt || 0);
    if (!byAnime.has(key)) {
      byAnime.set(key, {
        releaseId,
        animeId: tr.animeId || null,
        animeTitle,
        animeOriginalTitle: (tr.animeOriginalTitle || "").trim(),
        animeTitleJa: (tr.animeTitleJa || "").trim(),
        animePoster: tr.animePoster || null,
        latestFavoritedAt: favAt,
        totalRequests: 0,
        tracks: [],
      });
    }
    const group = byAnime.get(key);
    if (favAt > group.latestFavoritedAt) group.latestFavoritedAt = favAt;
    group.totalRequests += reqCount(tr);
    if (!group.animePoster && tr.animePoster) group.animePoster = tr.animePoster;
    group.tracks.push(tr);
  }

  const groups = Array.from(byAnime.values());
  if (sortBy === "date") {
    groups.sort(
      (a, b) =>
        b.latestFavoritedAt - a.latestFavoritedAt || compareUk(a.animeTitle, b.animeTitle),
    );
    for (const g of groups) {
      g.tracks.sort(
        (a, b) => Number(b.favoritedAt || 0) - Number(a.favoritedAt || 0) || compareUk(a.title, b.title),
      );
    }
  } else if (sortBy === "popular") {
    groups.sort((a, b) => b.totalRequests - a.totalRequests || compareUk(a.animeTitle, b.animeTitle));
    for (const g of groups) {
      g.tracks.sort((a, b) => reqCount(b) - reqCount(a) || compareUk(a.title, b.title));
    }
  } else {
    groups.sort((a, b) => compareUk(a.animeTitle, b.animeTitle));
    for (const g of groups) {
      g.tracks = sortTracksWithinGroup(g.tracks);
    }
  }
  return groups;
}

/**
 * Group favorited tracks by anime title and sort by date added (newest first) or alphabetically.
 */
export function groupAndSortFavorites(favorites, sortBy = "date") {
  return groupTracksByAnime(favorites, sortBy);
}

/**
 * Stable identity key for an item in the Admin OST Overview list.
 */
export function getOverviewItemKey(item) {
  if (!item) return "";
  if (item.malId) return `mal:${item.malId}`;
  if (item.hikkaSlug) return `slug:${String(item.hikkaSlug).trim().toLowerCase()}`;
  if (item.animethemesId) return `at:${item.animethemesId}`;
  if (item.existingAnimeId) return `anime:${item.existingAnimeId}`;
  if (item.ignoredId) return `ign:${item.ignoredId}`;
  return `title:${normalizeQuery(item.title || item.displayTitle)}`;
}

/**
 * Stable identity key for an individual OST theme row inside an Admin OST Overview card.
 */
export function getOverviewThemeKey(item, theme) {
  if (!theme) return "";
  if (theme.trackId) return `tr:${theme.trackId}`;
  if (theme.ignoredTrackId) return `igtr:${theme.ignoredTrackId}`;
  const parentKey = getOverviewItemKey(item);
  const slugPart = String(theme.slug || theme.type || "").trim().toLowerCase();
  const titlePart = normalizeQuery(theme.title || "");
  return `${parentKey}::${slugPart}::${titlePart}`;
}

/**
 * Format compact OP/ED/OST breakdown label for an anime overview card.
 */
export function formatOstBreakdown(item) {
  const op = Number(item?.opCount || 0);
  const ed = Number(item?.edCount || 0);
  const ost = Number(item?.ostCount || 0);
  const total = Number(item?.themesCount ?? (Array.isArray(item?.themes) ? item.themes.length : 0));
  const parts = [];
  if (op > 0) parts.push(`OP: ${op}`);
  if (ed > 0) parts.push(`ED: ${ed}`);
  if (ost > 0) parts.push(`OST: ${ost}`);
  if (parts.length) return parts.join(" · ");
  return total > 0 ? `OST: ${total}` : "Без OST";
}

/**
 * Compute status and OST counts for a franchise entries list.
 */
export function summarizeFranchiseItems(items) {
  let total = 0;
  let withOst = 0;
  let notAdded = 0;
  let added = 0;
  let ignored = 0;
  for (const it of items || []) {
    if (!it) continue;
    total += 1;
    const themesCount = Number(it.themesCount ?? (Array.isArray(it.themes) ? it.themes.length : 0));
    if (themesCount > 0) withOst += 1;
    if (it.status === "added") added += 1;
    else if (it.status === "ignored") ignored += 1;
    else notAdded += 1;
  }
  return { total, withOst, notAdded, added, ignored };
}

/**
 * Filter franchise entries by OST presence, local status, media type, and text query.
 */
export function filterFranchiseItems(
  items,
  { onlyWithOst = false, status = "all", mediaType = "", query = "" } = {},
) {
  const normStatus = String(status || "all").trim().toLowerCase();
  const normMedia = String(mediaType || "").trim().toLowerCase();
  const normQ = normalizeQuery(query);

  return (items || []).filter((it) => {
    if (!it) return false;
    if (onlyWithOst) {
      const themesCount = Number(it.themesCount ?? (Array.isArray(it.themes) ? it.themes.length : 0));
      if (themesCount <= 0) return false;
    }
    if (normStatus && normStatus !== "all" && it.status !== normStatus) {
      return false;
    }
    if (normMedia && String(it.mediaType || "").trim().toLowerCase() !== normMedia) {
      return false;
    }
    if (normQ) {
      const matched =
        normalizeQuery(it.displayTitle).includes(normQ) ||
        normalizeQuery(it.title).includes(normQ) ||
        normalizeQuery(it.titleUa).includes(normQ) ||
        (it.malId != null && String(it.malId) === normQ);
      if (!matched) return false;
    }
    return true;
  });
}

export function getArtistOptions(artists, query, selected = []) {
  const needle = normalizeQuery(query);
  const excluded = new Set(selected.map(normalizeQuery).filter(Boolean));
  const options = [];
  for (const artist of artists || []) {
    if (!artist?.name) continue;
    const name = normalizeQuery(artist.name);
    const alias = normalizeQuery(artist.alias);
    if (needle && !name.includes(needle) && !alias.includes(needle)) continue;
    if (excluded.has(name) || (alias && alias.split(/[,;/]/).some(part => excluded.has(part.trim())))) continue;
    options.push({
      label: artist.alias ? `${artist.name} (${artist.alias})` : artist.name,
      value: artist.name,
    });
  }
  return options;
}

/**
 * Clean a comma-separated YouTube Music artist string (strip "- Topic", skip placeholders)
 * and map known artist names/aliases back to their canonical catalog Artist.name.
 */
export function normalizeYtmArtistsInput(rawArtist, catalogArtists = []) {
  if (!rawArtist) return "";
  const canonicalByKey = new Map();
  for (const art of catalogArtists || []) {
    if (!art?.name) continue;
    const nameKey = normalizeQuery(art.name);
    if (nameKey && !canonicalByKey.has(nameKey)) {
      canonicalByKey.set(nameKey, art.name);
    }
    if (art.alias) {
      const fullAliasKey = normalizeQuery(art.alias);
      if (fullAliasKey && !canonicalByKey.has(fullAliasKey)) {
        canonicalByKey.set(fullAliasKey, art.name);
      }
      for (const piece of String(art.alias).split(/[,;/]/)) {
        const pieceKey = normalizeQuery(piece);
        if (pieceKey && !canonicalByKey.has(pieceKey)) {
          canonicalByKey.set(pieceKey, art.name);
        }
      }
    }
  }

  const out = [];
  const seen = new Set();
  for (const part of String(rawArtist).split(",")) {
    const cleaned = part.trim().replace(/\s*-\s*topic$/i, "").trim();
    if (!cleaned || cleaned.toLowerCase() === "невідомий") continue;
    const key = normalizeQuery(cleaned);
    if (!key) continue;
    const resolved = canonicalByKey.get(key) || cleaned;
    const resolvedKey = normalizeQuery(resolved);
    if (resolvedKey && !seen.has(resolvedKey)) {
      seen.add(resolvedKey);
      out.push(resolved);
    }
  }
  return out.join(", ");
}

const ANIME_MEDIA_TYPE_ORDER = ["tv", "movie", "ova", "ona", "special", "tv_short", "music"];
const ANIME_STATUS_ORDER = ["finished", "ongoing", "announced"];
const ANIME_SEASON_ORDER = ["winter", "spring", "summer", "fall"];

/**
 * Collect available metadata facets from catalog animes for filter controls.
 */
export function collectCatalogAnimeFacets(animes) {
  const mediaCounts = new Map();
  const statusCounts = new Map();
  const seasonCounts = new Map();
  const yearSet = new Set();
  const studioCounts = new Map();
  const genreCounts = new Map();
  let hasScore = false;

  for (const anime of animes || []) {
    if (!anime) continue;
    const mt = String(anime.mediaType || "").trim().toLowerCase();
    if (mt) mediaCounts.set(mt, (mediaCounts.get(mt) || 0) + 1);

    const st = String(anime.status || "").trim().toLowerCase();
    if (st) statusCounts.set(st, (statusCounts.get(st) || 0) + 1);

    const se = String(anime.season || "").trim().toLowerCase();
    if (se) seasonCounts.set(se, (seasonCounts.get(se) || 0) + 1);

    const yr = Number(anime.year);
    if (Number.isInteger(yr) && yr > 1900 && yr < 2200) yearSet.add(yr);

    const sc = Number(anime.score);
    if (Number.isFinite(sc) && sc > 0) hasScore = true;

    const studio = String(anime.studio || "").trim();
    if (studio) studioCounts.set(studio, (studioCounts.get(studio) || 0) + 1);

    if (Array.isArray(anime.genres)) {
      const seenInAnime = new Set();
      for (const rawGenre of anime.genres) {
        const g = String(rawGenre || "").trim();
        if (!g) continue;
        const key = g.toLowerCase();
        if (seenInAnime.has(key)) continue;
        seenInAnime.add(key);
        const existing = genreCounts.get(key);
        if (existing) existing.count += 1;
        else genreCounts.set(key, { value: g, count: 1 });
      }
    }
  }

  const orderRank = (orderList, value) => {
    const idx = orderList.indexOf(value);
    return idx === -1 ? orderList.length : idx;
  };

  const mediaTypes = Array.from(mediaCounts.entries())
    .sort(([a], [b]) => orderRank(ANIME_MEDIA_TYPE_ORDER, a) - orderRank(ANIME_MEDIA_TYPE_ORDER, b) || compareUk(a, b))
    .map(([value, count]) => ({ value, label: formatMediaTypeLabel(value) || value.toUpperCase(), count }));

  const statuses = Array.from(statusCounts.entries())
    .sort(([a], [b]) => orderRank(ANIME_STATUS_ORDER, a) - orderRank(ANIME_STATUS_ORDER, b) || compareUk(a, b))
    .map(([value, count]) => ({ value, label: formatAnimeStatusLabel(value) || value, count }));

  const seasons = Array.from(seasonCounts.entries())
    .sort(([a], [b]) => orderRank(ANIME_SEASON_ORDER, a) - orderRank(ANIME_SEASON_ORDER, b) || compareUk(a, b))
    .map(([value, count]) => ({ value, label: formatAnimeSeasonLabel(value, null) || value, count }));

  const years = Array.from(yearSet).sort((a, b) => b - a);

  const studios = Array.from(studioCounts.entries())
    .sort(([a], [b]) => compareUk(a, b))
    .map(([value, count]) => ({ value, count }));

  const genres = Array.from(genreCounts.values())
    .sort((a, b) => b.count - a.count || compareUk(a.value, b.value));

  return { mediaTypes, statuses, seasons, years, studios, genres, hasScore };
}

/**
 * Count active metadata filter criteria for the /catalog Animes filter panel badge.
 */
export function countActiveAnimeFilters(filters) {
  if (!filters || typeof filters !== "object") return 0;
  let count = 0;
  if (String(filters.mediaType || "").trim()) count += 1;
  if (String(filters.status || "").trim()) count += 1;
  if (String(filters.season || "").trim()) count += 1;
  if (Number.isFinite(Number(filters.yearFrom)) && Number(filters.yearFrom) > 0) count += 1;
  if (Number.isFinite(Number(filters.yearTo)) && Number(filters.yearTo) > 0) count += 1;
  if (Number.isFinite(Number(filters.minScore)) && Number(filters.minScore) > 0) count += 1;
  if (String(filters.studio || "").trim()) count += 1;
  const genreCount = filters.genres instanceof Set
    ? filters.genres.size
    : Array.isArray(filters.genres)
    ? filters.genres.filter(Boolean).length
    : 0;
  count += genreCount;
  return count;
}

/**
 * Filter and sort anime titles for the /catalog Animes tab.
 */
export function filterAndSortCatalogAnimes(
  animes,
  {
    filterType = "ALL",
    query = "",
    sortBy = "alpha",
    sortDir = null,
    titleLang = "en",
    trackRequestCounts = {},
    franchiseIds = null,
    useFranchiseOrder = false,
    filters = null,
  } = {},
) {
  const normFilter = normalizeQuery(query);
  const reqCount = (tr) => Number(trackRequestCounts?.[tr.id] || 0);
  const { field, dir } = resolveSortSpec(sortBy, sortDir, ANIME_SORT_OPTIONS);
  const sign = dir === "desc" ? -1 : 1;
  const franchiseOrder = Array.isArray(franchiseIds)
    ? new Map(franchiseIds.map((id, idx) => [id, idx]))
    : null;

  const fMedia = String(filters?.mediaType || "").trim().toLowerCase();
  const fStatus = String(filters?.status || "").trim().toLowerCase();
  const fSeason = String(filters?.season || "").trim().toLowerCase();
  const fYearFromRaw = Number(filters?.yearFrom);
  const fYearFrom = Number.isFinite(fYearFromRaw) && fYearFromRaw > 0 ? fYearFromRaw : null;
  const fYearToRaw = Number(filters?.yearTo);
  const fYearTo = Number.isFinite(fYearToRaw) && fYearToRaw > 0 ? fYearToRaw : null;
  const fMinScoreRaw = Number(filters?.minScore);
  const fMinScore = Number.isFinite(fMinScoreRaw) && fMinScoreRaw > 0 ? fMinScoreRaw : null;
  const fStudio = normalizeQuery(filters?.studio);
  const rawGenres = filters?.genres instanceof Set
    ? Array.from(filters.genres)
    : Array.isArray(filters?.genres)
    ? filters.genres
    : [];
  const fGenres = rawGenres.map((g) => String(g || "").trim().toLowerCase()).filter(Boolean);

  const items = [];
  for (const anime of animes || []) {
    if (!anime) continue;
    if (franchiseOrder && !franchiseOrder.has(anime.id)) continue;
    const filteredTracks = (anime.tracks || []).filter((tr) =>
      filterType === "ALL" ? true : tr.type === filterType,
    );
    if (filterType !== "ALL" && filteredTracks.length === 0) continue;

    if (fMedia && String(anime.mediaType || "").trim().toLowerCase() !== fMedia) continue;
    if (fStatus && String(anime.status || "").trim().toLowerCase() !== fStatus) continue;
    if (fSeason && String(anime.season || "").trim().toLowerCase() !== fSeason) continue;
    if (fYearFrom !== null || fYearTo !== null) {
      const yr = Number(anime.year);
      if (!Number.isFinite(yr) || yr <= 0) continue;
      if (fYearFrom !== null && yr < fYearFrom) continue;
      if (fYearTo !== null && yr > fYearTo) continue;
    }
    const scoreVal = Number(anime.score);
    const score = Number.isFinite(scoreVal) && scoreVal > 0 ? scoreVal : null;
    if (fMinScore !== null && (score === null || score < fMinScore)) continue;
    if (fStudio && normalizeQuery(anime.studio) !== fStudio) continue;
    if (fGenres.length) {
      const animeGenres = new Set(
        (Array.isArray(anime.genres) ? anime.genres : []).map((g) => String(g || "").trim().toLowerCase()),
      );
      if (!fGenres.every((g) => animeGenres.has(g))) continue;
    }

    if (normFilter) {
      const matched =
        normalizeQuery(anime.titleUa).includes(normFilter) ||
        normalizeQuery(anime.title).includes(normFilter) ||
        normalizeQuery(anime.titleJa).includes(normFilter) ||
        normalizeQuery(anime.displayTitle).includes(normFilter);
      if (!matched) continue;
    }

    let totalRequests = 0;
    for (const tr of filteredTracks) totalRequests += reqCount(tr);

    items.push({
      anime,
      filteredTracks,
      totalRequests,
      score,
      createdAtMs: parseTimestampMs(anime.createdAt),
    });
  }

  const labelOf = (x) => x.anime.displayTitle || x.anime.title || "";
  const origLabelOf = (x) => getAnimeOriginalTitle(x.anime, titleLang) || labelOf(x);
  if (franchiseOrder && useFranchiseOrder) {
    items.sort((a, b) => {
      const diff = (franchiseOrder.get(a.anime.id) ?? 999999) - (franchiseOrder.get(b.anime.id) ?? 999999);
      return diff !== 0 ? diff : compareUk(labelOf(a), labelOf(b));
    });
    return items;
  }

  items.sort((a, b) => {
    switch (field) {
      case "score": {
        const hasA = a.score !== null;
        const hasB = b.score !== null;
        if (hasA !== hasB) return hasA ? -1 : 1;
        const diff = (a.score ?? 0) - (b.score ?? 0);
        return (diff !== 0 ? diff * sign : 0) || compareUk(labelOf(a), labelOf(b));
      }
      case "created": {
        const hasA = a.createdAtMs > 0;
        const hasB = b.createdAtMs > 0;
        if (hasA !== hasB) return hasA ? -1 : 1;
        const diff = a.createdAtMs - b.createdAtMs;
        return (diff !== 0 ? diff * sign : 0) || compareUk(labelOf(a), labelOf(b));
      }
      case "tracks": {
        const diff = a.filteredTracks.length - b.filteredTracks.length;
        return (diff !== 0 ? diff * sign : 0) || compareUk(labelOf(a), labelOf(b));
      }
      case "popular": {
        const diff = a.totalRequests - b.totalRequests;
        if (diff !== 0) return diff * sign;
        const trDiff = a.filteredTracks.length - b.filteredTracks.length;
        return (trDiff !== 0 ? trDiff * sign : 0) || compareUk(labelOf(a), labelOf(b));
      }
      case "alphaOrig":
        return compareUk(origLabelOf(a), origLabelOf(b)) * sign || compareUk(labelOf(a), labelOf(b));
      case "alpha":
      default:
        return compareUk(labelOf(a), labelOf(b)) * sign;
    }
  });

  return items;
}

/**
 * Filter, aggregate tracks/animes, and sort artists for the /catalog Artists tab.
 */
export function buildArtistCatalogItems(
  animes,
  artists,
  { filterType = "ALL", query = "", sortBy = "alpha", sortDir = null, trackRequestCounts = {} } = {},
) {
  const normFilter = normalizeQuery(query);
  const reqCount = (tr) => Number(trackRequestCounts?.[tr.id] || 0);
  const { field, dir } = resolveSortSpec(sortBy, sortDir, ARTIST_SORT_OPTIONS);
  const sign = dir === "desc" ? -1 : 1;

  const artistIdByName = new Map();
  const tracksByArtistId = new Map();
  const seenTrackIdsByArtist = new Map();

  for (const art of artists || []) {
    if (!art?.id) continue;
    tracksByArtistId.set(art.id, []);
    seenTrackIdsByArtist.set(art.id, new Set());
    const normName = normalizeQuery(art.name);
    if (normName && !artistIdByName.has(normName)) {
      artistIdByName.set(normName, art.id);
    }
  }

  const attachTrack = (artistId, tr) => {
    const seen = seenTrackIdsByArtist.get(artistId);
    if (!seen || seen.has(tr.id)) return;
    seen.add(tr.id);
    tracksByArtistId.get(artistId).push(tr);
  };

  for (const anime of animes || []) {
    for (const tr of anime?.tracks || []) {
      if (!tr?.id) continue;
      if (filterType !== "ALL" && tr.type !== filterType) continue;
      for (const aid of tr.artistIds || []) {
        if (tracksByArtistId.has(aid)) attachTrack(aid, tr);
      }
      for (const name of tr.artists || []) {
        const mappedId = artistIdByName.get(normalizeQuery(name));
        if (mappedId) attachTrack(mappedId, tr);
      }
    }
  }

  const items = [];
  for (const artist of artists || []) {
    if (!artist?.id) continue;
    const filteredTracks = tracksByArtistId.get(artist.id) || [];
    if (filterType !== "ALL" && filteredTracks.length === 0) continue;
    if (normFilter) {
      const matched =
        normalizeQuery(artist.name).includes(normFilter) ||
        normalizeQuery(artist.alias).includes(normFilter);
      if (!matched) continue;
    }

    const animeKeys = new Set();
    let totalRequests = 0;
    for (const tr of filteredTracks) {
      if (tr.animeId) animeKeys.add(`id:${tr.animeId}`);
      else if (tr.animeTitle) animeKeys.add(`t:${normalizeQuery(tr.animeTitle)}`);
      totalRequests += reqCount(tr);
    }

    items.push({
      artist,
      filteredTracks,
      animeCount: animeKeys.size,
      totalRequests,
      createdAtMs: parseTimestampMs(artist.createdAt),
    });
  }

  const nameOf = (x) => x.artist.name || x.artist.alias || "";
  items.sort((a, b) => {
    switch (field) {
      case "tracks": {
        const diff = a.filteredTracks.length - b.filteredTracks.length;
        if (diff !== 0) return diff * sign;
        const anDiff = a.animeCount - b.animeCount;
        return (anDiff !== 0 ? anDiff * sign : 0) || compareUk(nameOf(a), nameOf(b));
      }
      case "animes": {
        const diff = a.animeCount - b.animeCount;
        if (diff !== 0) return diff * sign;
        const trDiff = a.filteredTracks.length - b.filteredTracks.length;
        return (trDiff !== 0 ? trDiff * sign : 0) || compareUk(nameOf(a), nameOf(b));
      }
      case "popular": {
        const diff = a.totalRequests - b.totalRequests;
        if (diff !== 0) return diff * sign;
        const trDiff = a.filteredTracks.length - b.filteredTracks.length;
        return (trDiff !== 0 ? trDiff * sign : 0) || compareUk(nameOf(a), nameOf(b));
      }
      case "created": {
        const hasA = a.createdAtMs > 0;
        const hasB = b.createdAtMs > 0;
        if (hasA !== hasB) return hasA ? -1 : 1;
        const diff = a.createdAtMs - b.createdAtMs;
        return (diff !== 0 ? diff * sign : 0) || compareUk(nameOf(a), nameOf(b));
      }
      case "alpha":
      default:
        return compareUk(nameOf(a), nameOf(b)) * sign;
    }
  });

  return items;
}

/**
 * Paginate any array safely, clamping page into [1, totalPages].
 */
export function paginateItems(items, page = 1, pageSize = 12) {
  const list = Array.isArray(items) ? items : [];
  const safeSize = Math.max(1, Math.floor(Number(pageSize) || 12));
  const totalItems = list.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const rawPage = Math.floor(Number(page) || 1);
  const safePage = Math.min(totalPages, Math.max(1, rawPage));
  const start = (safePage - 1) * safeSize;
  const slice = list.slice(start, start + safeSize);
  return {
    items: slice,
    page: safePage,
    pageSize: safeSize,
    totalItems,
    totalPages,
    startIndex: totalItems ? start + 1 : 0,
    endIndex: totalItems ? start + slice.length : 0,
  };
}

/**
 * Compact page number sequence with "ellipsis" markers for accessible pagination controls.
 */
export function buildPaginationSequence(page, totalPages) {
  const total = Math.max(1, Math.floor(Number(totalPages) || 1));
  const current = Math.min(total, Math.max(1, Math.floor(Number(page) || 1)));
  if (total <= 7) {
    return Array.from({ length: total }, (_, idx) => idx + 1);
  }
  const pages = new Set([1, total, current - 1, current, current + 1]);
  if (current <= 3) {
    pages.add(2);
    pages.add(3);
    pages.add(4);
  }
  if (current >= total - 2) {
    pages.add(total - 1);
    pages.add(total - 2);
    pages.add(total - 3);
  }
  const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length; i += 1) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) {
      out.push("ellipsis");
    }
    out.push(sorted[i]);
  }
  return out;
}

/**
 * Live-search & sort filter for Admin -> Animes list. Matches anime titles (UA/EN/JA), MAL ID, or any nested track metadata.
 */
export function matchesAdminVerificationFilter(
  track,
  { trackVerified = "all", moodVerified = "all" } = {},
) {
  if (!track || track.isBanned) return false;
  if (trackVerified === "verified" && !track.verified) return false;
  if (trackVerified === "unverified" && track.verified) return false;

  const hasMood = Boolean(track.mood);
  const isMoodVerified = Boolean(hasMood && track.moodLocked);
  if (moodVerified === "verified" && !isMoodVerified) return false;
  if (moodVerified === "unverified" && isMoodVerified) return false;
  if (moodVerified === "auto" && (!hasMood || isMoodVerified)) return false;
  if (moodVerified === "missing" && hasMood) return false;

  return true;
}

/**
 * Filter and sort admin anime cards by title, MAL ID, track title/artist, and verification state.
 */
export function filterAdminAnimes(
  animes,
  query = "",
  { sortBy = "created", sortDir = null, titleLang = "en", trackVerified = "all", moodVerified = "all" } = {},
) {
  const q = normalizeQuery(query);
  const hasVerifyFilter = trackVerified !== "all" || moodVerified !== "all";
  const { field, dir } = resolveSortSpec(sortBy, sortDir, ADMIN_ANIME_SORT_OPTIONS);
  const sign = dir === "desc" ? -1 : 1;
  const labelOf = (a) => a.displayTitle || a.title || "";
  const origLabelOf = (a) => getAnimeOriginalTitle(a, titleLang) || labelOf(a);

  const matched = [];
  for (const anime of animes || []) {
    if (!anime) continue;
    let matchedVerificationCount = 0;
    if (hasVerifyFilter) {
      for (const tr of anime.tracks || []) {
        if (matchesAdminVerificationFilter(tr, { trackVerified, moodVerified })) {
          matchedVerificationCount += 1;
        }
      }
      if (matchedVerificationCount === 0) continue;
    }

    if (!q) {
      matched.push({
        anime,
        matchedTrackCount: 0,
        matchedVerificationCount,
        titleMatched: true,
        createdAtMs: parseTimestampMs(anime.createdAt),
      });
      continue;
    }

    const titleMatched =
      normalizeQuery(anime.displayTitle).includes(q) ||
      normalizeQuery(anime.title).includes(q) ||
      normalizeQuery(anime.titleJa).includes(q) ||
      normalizeQuery(anime.titleUa).includes(q) ||
      (anime.malId != null && String(anime.malId).includes(q.replace(/^#/, "")));

    let matchedTrackCount = 0;
    for (const tr of anime.tracks || []) {
      if (hasVerifyFilter && !matchesAdminVerificationFilter(tr, { trackVerified, moodVerified })) {
        continue;
      }
      const hit =
        normalizeQuery(tr.title).includes(q) ||
        normalizeQuery(tr.artistDisplay).includes(q) ||
        (Array.isArray(tr.artists) && tr.artists.some((a) => normalizeQuery(a).includes(q))) ||
        normalizeQuery(tr.album).includes(q) ||
        normalizeQuery(tr.partTitle).includes(q) ||
        normalizeQuery(tr.typeLabel).includes(q);
      if (hit) matchedTrackCount += 1;
    }

    if (titleMatched || matchedTrackCount > 0) {
      matched.push({
        anime,
        matchedTrackCount,
        matchedVerificationCount,
        titleMatched,
        createdAtMs: parseTimestampMs(anime.createdAt),
      });
    }
  }

  matched.sort((a, b) => {
    switch (field) {
      case "created": {
        const hasA = a.createdAtMs > 0;
        const hasB = b.createdAtMs > 0;
        if (hasA !== hasB) return hasA ? -1 : 1;
        const diff = a.createdAtMs - b.createdAtMs;
        return (diff !== 0 ? diff * sign : 0) || compareUk(labelOf(a.anime), labelOf(b.anime));
      }
      case "tracks": {
        const diff = (a.anime.tracks || []).length - (b.anime.tracks || []).length;
        return (diff !== 0 ? diff * sign : 0) || compareUk(labelOf(a.anime), labelOf(b.anime));
      }
      case "alphaOrig":
        return (
          compareUk(origLabelOf(a.anime), origLabelOf(b.anime)) * sign ||
          compareUk(labelOf(a.anime), labelOf(b.anime))
        );
      case "alpha":
      default:
        return compareUk(labelOf(a.anime), labelOf(b.anime)) * sign;
    }
  });

  return matched.map(({ anime, matchedTrackCount, matchedVerificationCount, titleMatched }) => ({
    anime,
    matchedTrackCount,
    matchedVerificationCount,
    titleMatched,
  }));
}

/**
 * Live-search filter for Admin -> Artists list. Matches artist name, alias, or any linked track / anime title.
 */
export function filterAdminArtists(artists, tracksById, query = "") {
  const q = normalizeQuery(query);
  const sorted = [...(artists || [])].sort((a, b) =>
    compareUk(a.alias || a.name, b.alias || b.name),
  );
  const map = tracksById instanceof Map ? tracksById : new Map();

  const out = [];
  for (const artist of sorted) {
    const tracks = (artist.trackIds || []).map((id) => map.get(id)).filter(Boolean);
    if (!q) {
      out.push({ artist, tracks, matchedTrackCount: 0, nameMatched: true });
      continue;
    }
    const nameMatched =
      normalizeQuery(artist.name).includes(q) ||
      normalizeQuery(artist.alias).includes(q);
    let matchedTrackCount = 0;
    for (const tr of tracks) {
      const hit =
        normalizeQuery(tr.title).includes(q) ||
        normalizeQuery(tr.animeTitle).includes(q) ||
        normalizeQuery(tr.animeOriginalTitle).includes(q) ||
        normalizeQuery(tr.animeTitleJa).includes(q);
      if (hit) matchedTrackCount += 1;
    }
    if (nameMatched || matchedTrackCount > 0) {
      out.push({ artist, tracks, matchedTrackCount, nameMatched });
    }
  }
  return out;
}

/**
 * Live-search filter for Admin -> Unbound tab (files, YTM-not-found tracks, artistless tracks).
 */
export function filterAdminUnbound(unboundData, query = "") {
  const data = unboundData || {};
  const files = data.files || [];
  const notFound = data.tracksNotFoundOnYtm || [];
  const noArtist = data.tracksWithoutArtist || [];
  const q = normalizeQuery(query);
  if (!q) {
    return { files, tracksNotFoundOnYtm: notFound, tracksWithoutArtist: noArtist };
  }
  const matchTrack = (tr) =>
    normalizeQuery(tr.title).includes(q) ||
    normalizeQuery(tr.artistDisplay).includes(q) ||
    normalizeQuery(tr.animeTitle).includes(q) ||
    normalizeQuery(tr.animeOriginalTitle).includes(q) ||
    normalizeQuery(tr.animeTitleJa).includes(q);

  return {
    files: files.filter((f) => normalizeQuery(f.filename).includes(q)),
    tracksNotFoundOnYtm: notFound.filter(matchTrack),
    tracksWithoutArtist: noArtist.filter(matchTrack),
  };
}

const ANIME_SEASON_LABELS = Object.freeze({
  winter: "Зима",
  spring: "Весна",
  summer: "Літо",
  fall: "Осінь",
});

const ANIME_STATUS_LABELS = Object.freeze({
  finished: "Завершено",
  ongoing: "Виходить",
  announced: "Анонс",
});

const ANIME_MEDIA_TYPE_LABELS = Object.freeze({
  tv: "TV",
  tv_short: "TV Short",
  movie: "Фільм",
  ova: "OVA",
  ona: "ONA",
  special: "Спешл",
  music: "Музика",
});

export function formatAnimeSeasonLabel(season, year) {
  const s = ANIME_SEASON_LABELS[String(season || "").trim().toLowerCase()] || "";
  const y = year != null && Number.isFinite(Number(year)) && Number(year) > 0 ? String(Number(year)) : "";
  if (s && y) return `${s} ${y}`;
  return s || y || "";
}

export function formatAnimeStatusLabel(status) {
  return ANIME_STATUS_LABELS[String(status || "").trim().toLowerCase()] || "";
}

export function formatMediaTypeLabel(mediaType) {
  const key = String(mediaType || "").trim().toLowerCase();
  if (!key) return "";
  return ANIME_MEDIA_TYPE_LABELS[key] || key.toUpperCase();
}

export function computeAnimeSummaryStats(tracks, trackRequestCounts = {}) {
  let opCount = 0;
  let edCount = 0;
  let ostCount = 0;
  let otherCount = 0;
  let totalDurationSec = 0;
  let totalVotes = 0;
  const list = tracks || [];
  for (const tr of list) {
    const t = String(tr?.type || "").toUpperCase();
    if (t === "OP") opCount += 1;
    else if (t === "ED") edCount += 1;
    else if (t === "OST") ostCount += 1;
    else otherCount += 1;
    if (!tr?.isBanned) {
      const dur = Number(tr?.duration || 0);
      if (Number.isFinite(dur) && dur > 0) totalDurationSec += dur;
    }
    const votes = Number(trackRequestCounts?.[tr?.id] || 0);
    if (Number.isFinite(votes) && votes > 0) totalVotes += votes;
  }
  return {
    totalTracks: list.length,
    opCount,
    edCount,
    ostCount,
    otherCount,
    totalDurationSec,
    totalVotes,
  };
}

export function computeArtistPageStats(artist, tracks, allArtists = [], trackRequestCounts = {}) {
  const base = computeAnimeSummaryStats(tracks, trackRequestCounts);
  const animeIds = new Set();
  const releaseIds = new Set();
  let releaseTracksCount = 0;
  const collabCounts = new Map();
  const votedCandidates = [];

  for (const tr of tracks || []) {
    if (tr?.animeId) animeIds.add(tr.animeId);
    if (tr?.releaseId) {
      releaseIds.add(tr.releaseId);
      releaseTracksCount += 1;
    }
    const votes = Number(trackRequestCounts?.[tr?.id] || 0);
    if (votes > 0) {
      votedCandidates.push({ track: tr, votes });
    }
    for (const aid of tr?.artistIds || []) {
      if (aid && aid !== artist?.id) {
        collabCounts.set(aid, (collabCounts.get(aid) || 0) + 1);
      }
    }
  }

  votedCandidates.sort((a, b) => {
    if (b.votes !== a.votes) return b.votes - a.votes;
    return compareUk(a.track?.title, b.track?.title);
  });

  const artistsById = new Map((allArtists || []).map((a) => [a.id, a]));
  const collaborators = Array.from(collabCounts.entries())
    .map(([id, sharedCount]) => {
      const peer = artistsById.get(id);
      if (!peer) return null;
      return {
        id: peer.id,
        name: peer.name,
        alias: peer.alias || null,
        photo: peer.photo || null,
        sharedCount,
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      if (b.sharedCount !== a.sharedCount) return b.sharedCount - a.sharedCount;
      return compareUk(a.alias || a.name, b.alias || b.name);
    });

  return {
    ...base,
    animeCount: animeIds.size,
    releasesCount: releaseIds.size,
    releaseTracksCount,
    topTracks: votedCandidates.slice(0, 3),
    collaborators,
  };
}

export function groupTracksByRelease(tracks, releases = []) {
  const byId = new Map();
  const releaseMeta = new Map((releases || []).map((r) => [r.id, r]));
  for (const tr of tracks || []) {
    if (!tr?.releaseId) continue;
    let group = byId.get(tr.releaseId);
    if (!group) {
      const meta = releaseMeta.get(tr.releaseId);
      group = {
        id: tr.releaseId,
        title: meta?.title || tr.releaseTitle || tr.album || "Реліз",
        releaseType: meta?.releaseType || tr.releaseType || "single",
        year: meta?.year ?? tr.releaseYear ?? null,
        cover: meta?.cover || tr.animePoster || null,
        tracks: [],
      };
      byId.set(tr.releaseId, group);
    }
    group.tracks.push(tr);
  }
  const out = Array.from(byId.values());
  for (const g of out) {
    g.tracks.sort((a, b) => (a.trackNumber || 999) - (b.trackNumber || 999) || compareUk(a.title, b.title));
  }
  out.sort((a, b) => (b.year || 0) - (a.year || 0) || compareUk(a.title, b.title));
  return out;
}
