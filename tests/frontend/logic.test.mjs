import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getCommaSeparatedEntry } from "../../docs/js/components/autocomplete.js";

import {
  ACHIEVEMENT_RARITIES,
  ACHIEVEMENT_TIER_MATERIALS,
  computeAchievementProgress,
  filterAndSortAchievements,
  formatOwnersPct,
  formatUnlockedDate,
  getTierMaterial,
  isImageIconUrl,
  normalizeAchievementItem,
  normalizeRarity,
  resolveAchievementStatus,
  resolveAchievementTierInfo,
  summarizeAchievements,
  toRomanTier,
} from "../../docs/js/core/achievement-logic.js";
import {
  FADE_IN_SEC,
  FADE_OUT_SEC,
  OVERLAP_START_SEC,
  PRELOAD_LEAD_SEC,
  computeFadeInGain,
  computeFadeOutGain,
  evaluateTransitionTick,
  matchesPreload,
  recordingKey,
  resolveUpcomingTrack,
} from "../../docs/js/core/audio-transition-logic.js";

import {
  ADMIN_ANIME_SORT_OPTIONS,
  ANIME_SORT_OPTIONS,
  ARTIST_SORT_OPTIONS,
  buildArtistCatalogItems,
  buildPaginationSequence,
  collectCatalogAnimeFacets,
  computeAnimeSummaryStats,
  computeArtistPageStats,
  countActiveAnimeFilters,
  filterAdminAnimes,
  filterAdminArtists,
  filterAdminUnbound,
  filterAndSortCatalogAnimes,
  filterFranchiseItems,
  formatAnimeSeasonLabel,
  formatAnimeStatusLabel,
  formatCooldownRemaining,
  formatMediaTypeLabel,
  formatMoodMeta,
  getTrackNightStatus,
  formatOstBreakdown,
  getAnimeCooldownRemainingSec,
  getAnimeOrderState,
  getAnimeOriginalTitle,
  getArtistOptions,
  getOverviewItemKey,
  getOverviewThemeKey,
  getTrackAnimeOriginalTitle,
  getTrackAvailability,
  getTrackCooldownRemainingSec,
  groupAndSortFavorites,
  groupAnimeTracksForCatalog,
  groupTracksByAnime,
  normalizeYtmArtistsInput,
  paginateItems,
  resolveSortSpec,
  scoreTrack,
  searchCatalog,
  summarizeFranchiseItems,
} from "../../docs/js/core/catalog-logic.js";
import {
  applyGuestNickUpdateToMessages,
  applyMentionReplacement,
  canGroupChatMessages,
  diffChatMessageIds,
  filterRoomUsersForMention,
  findMentionContext,
  formatGuestCooldownRemaining,
  isMessageMentioningUser,
  pruneFinishedOrderMessages,
  resolveOrderMessageLiveState,
  shouldCountMessageAsUnread,
  shouldShowEmptyMentionState,
  splitTextWithMentions,
} from "../../docs/js/core/chat-logic.js";

test("chat grouping joins consecutive messages by the same identifiable author", () => {
  const msg = { kind: "text", username: "Sakura", nick: "Sakura", isMine: false };
  assert.equal(canGroupChatMessages(msg, { ...msg, username: "sakura" }), true);
  assert.equal(canGroupChatMessages(msg, { ...msg, username: "other" }), false);
  assert.equal(canGroupChatMessages(msg, { ...msg, kind: "order" }), false);
  assert.equal(canGroupChatMessages(null, msg), false);
  const guest = { kind: "text", username: null, nick: "Guest", avatarHue: 42, isMine: false };
  assert.equal(canGroupChatMessages(guest, { ...guest }), true);
  assert.equal(canGroupChatMessages(guest, { ...guest, avatarHue: 43 }), false);
  assert.equal(canGroupChatMessages({ ...guest, nick: "Анонім" }, { ...guest, nick: "Анонім" }), false);
});
import {
  buildHikkaWatchlistPromptCopy,
  formatHikkaEpisodesProgress,
  formatHikkaWatchStatusLabel,
  getHikkaWatchlistModeMeta,
  normalizeHikkaPromptStyle,
  normalizeHikkaWatchlistMode,
  resolveHikkaRuleOnSubmit,
  shouldRunHikkaFavoriteHook,
} from "../../docs/js/core/hikka-watchlist-logic.js";
import { diffQueueDeck, MAX_DECK_CARDS } from "../../docs/js/core/queue-deck-logic.js";
import { filterAndSortUsers, filterTopStatsItems } from "../../docs/js/core/stats-logic.js";
import {
  buildPlaylistCoverSpec,
  filterPlaylistTracks,
  formatTotalDuration,
  getPlaylistIdsForTrack,
  moveArrayItem,
  pickRandomAvailablePlaylistTrack,
} from "../../docs/js/core/playlist-logic.js";
import {
  applyAccentHue,
  applyHolidayGarland,
  applyHolidayMode,
  applyHolidayTimerConfig,
  applyHolidayTimerStyle,
  applyPlayerLayout,
  DEFAULT_ACCENT_HUE,
  DEFAULT_HOLIDAY_TIMER_CONFIG,
  enforceAccentHueAccess,
  getAccentHue,
  getHolidayGarland,
  getHolidayMode,
  getHolidayTimerConfig,
  getHolidayTimerPresetMeta,
  getHolidayTimerStyle,
  getPlayerLayout,
  hexToOklchHue,
  HOLIDAY_GARLANDS,
  HOLIDAY_TIMER_PRESETS,
  HOLIDAY_TIMER_STYLES,
  isPresetAccentHue,
  normalizeAccentHue,
  normalizeHolidayGarland,
  normalizeHolidayMode,
  normalizeHolidayTimerConfig,
  normalizeHolidayTimerPreset,
  normalizeHolidayTimerStyle,
  normalizePlayerLayout,
  oklchHueToHex,
  onThemeChange,
  toggleQuickHolidayMode,
} from "../../docs/js/core/theme.js";
import {
  createHolidayCountdownEl,
  formatHolidayCountdown,
  resolveEffectiveHolidayTimer,
} from "../../docs/js/components/holiday.js";
import {
  buildPersonalQueueFromPlaylist,
  buildPersonalQueueFromTrack,
  cycleRepeatMode,
  isTrackPlayableForPersonal,
  promoteTrackToFrontOfPersonalQueue,
  removePersonalTrackAt,
  resolveNextPersonalIndex,
  resolvePrevPersonalIndex,
  STREAM_CHANNELS,
} from "../../docs/js/core/personal-player-logic.js";
import {
  getActualBlossomTier,
  getBlossomTierMeta,
  getPremiumTierRank,
  hasPersonalStreamAccess,
  hasPremiumAccess,
  hasTier2Access,
} from "../../docs/js/core/store.js";
import {
  applyVisualizerConfig,
  buildVisualizerPalette,
  canUseVisualizerStyle,
  clearVisualizerFavorites,
  createAudioFrameState,
  DEFAULT_VISUALIZER_CONFIG,
  drawVisualizerFrame,
  formatVisualizerComboLabel,
  getEffectiveVisualizerConfig,
  getVisualizerConfig,
  getVisualizerFavorites,
  getVisualizerStyleTier,
  normalizeVisualizerConfig,
  onVisualizerChange,
  resetVisualizerConfig,
  SEASONAL_VISUALIZER_STYLES,
  toggleVisualizerFavorite,
  updateFrameFromAnalyser,
  updateFrameFromSimulator,
  VISUALIZER_CURATED_PRESETS,
  VISUALIZER_PLACEMENTS,
  VISUALIZER_STYLES,
} from "../../docs/js/core/visualizer-engine.js";

const ARTISTS = [
  { id: "art1", name: "Kazusou Oda", alias: "Coda" },
  { id: "art2", name: "Hiroaki Tominaga", alias: "TOMMY" },
  { id: "art3", name: "Yes", alias: null },
];

const ANIMES = [
  {
    id: "an1",
    title: "JoJo's Bizarre Adventure (2012)",
    titleUa: "Химерні пригоди ДжоДжо",
    tracks: [
      {
        id: "tr1",
        animeId: "an1",
        animeTitle: "Химерні пригоди ДжоДжо",
        animeOriginalTitle: "JoJo's Bizarre Adventure (2012)",
        title: "BLOODY STREAM",
        artistIds: ["art1"],
        artists: ["Kazusou Oda"],
        artistDisplay: "Kazusou Oda",
        type: "OP",
        typeNumber: 2,
        part: 2,
        partLabel: "Battle Tendency",
        partTitle: "Частина 2: Battle Tendency",
        album: null,
        playable: true,
      },
      {
        id: "tr2",
        animeId: "an1",
        animeTitle: "Химерні пригоди ДжоДжо",
        animeOriginalTitle: "JoJo's Bizarre Adventure (2012)",
        title: "Sono Chi no Sadame",
        artistIds: ["art2"],
        artists: ["Hiroaki Tominaga"],
        artistDisplay: "Hiroaki Tominaga",
        type: "OP",
        typeNumber: 1,
        part: 1,
        partLabel: "Phantom Blood",
        partTitle: "Частина 1: Phantom Blood",
        album: null,
        playable: true,
      },
      {
        id: "tr3",
        animeId: "an1",
        animeTitle: "Химерні пригоди ДжоДжо",
        animeOriginalTitle: "JoJo's Bizarre Adventure (2012)",
        title: "Roundabout",
        artistIds: ["art3"],
        artists: ["Yes"],
        artistDisplay: "Yes",
        type: "ED",
        typeNumber: 1,
        part: 1,
        partLabel: "Phantom Blood",
        partTitle: "Частина 1: Phantom Blood",
        album: "Fragile",
        playable: true,
      },
    ],
  },
  {
    id: "an2",
    title: "Another Anime",
    titleUa: "Інше аніме",
    tracks: [
      {
        id: "tr4",
        animeId: "an2",
        animeTitle: "Інше аніме",
        animeOriginalTitle: "Another Anime",
        title: "Fighting Gold",
        artistIds: ["art1"],
        artists: ["Kazusou Oda"],
        artistDisplay: "Kazusou Oda",
        type: "OP",
        typeNumber: 1,
        part: null,
        partLabel: null,
        partTitle: "",
        album: null,
        playable: true,
      },
    ],
  },
];

test("search scoring matches title, artist alias, and original anime title accurately", () => {
  const map = new Map(ARTISTS.map((a) => [a.id, a]));
  const bloody = ANIMES[0].tracks[0];

  assert.equal(scoreTrack(bloody, "bloody", map), 120);
  assert.equal(scoreTrack(bloody, "stream", map), 100);
  assert.equal(scoreTrack(bloody, "kazusou", map), 90);
  assert.equal(scoreTrack(bloody, "coda", map), 76);
  assert.equal(scoreTrack(bloody, "jojo", map), 68);
  assert.equal(scoreTrack(bloody, "джоджо", map), 60);
});

test("searchCatalog returns 3 deduplicated sections and popular fallback on empty query", () => {
  const counts = { tr1: 5, tr4: 2 };
  const emptyRes = searchCatalog("   ", ANIMES, ARTISTS, counts);
  assert.equal(emptyRes.mode, "popular");
  assert.deepEqual(emptyRes.popular.map((x) => x.id), ["tr1", "tr4"]);

  const res = searchCatalog("BLOODY", ANIMES, ARTISTS, counts);
  assert.equal(res.mode, "results");
  assert.deepEqual(res.matches.map((x) => x.id), ["tr1"]);
  // Same artist (Coda / art1) -> Fighting Gold from an2
  assert.deepEqual(res.sameArtist.map((x) => x.id), ["tr4"]);
  // Same anime (an1) -> Sono Chi no Sadame & Roundabout, without tr1 duplicate
  assert.deepEqual(res.sameAnime.map((x) => x.id).sort(), ["tr2", "tr3"]);
});

test("groupAnimeTracksForCatalog orders parts numerically and albums cleanly", () => {
  const grouped = groupAnimeTracksForCatalog(ANIMES[0].tracks);
  assert.equal(grouped.parts.length, 2);
  assert.equal(grouped.parts[0].title, "Частина 1: Phantom Blood");
  assert.equal(grouped.parts[1].title, "Частина 2: Battle Tendency");
  // Part 1 has OP without album first, then album "Fragile" with ED
  assert.equal(grouped.parts[0].noAlbumSections[0].tracks[0].id, "tr2");
  assert.equal(grouped.parts[0].albums[0].albumTitle, "Fragile");
  assert.equal(grouped.parts[0].albums[0].sections[0].tracks[0].id, "tr3");
});

test("getTrackAvailability reflects playing, queued, cooldown, busy, and unavailable states", () => {
  const tr = ANIMES[0].tracks[0];
  assert.equal(getTrackAvailability(tr, { current: { id: "tr1" }, queue: [], cooldownTrackIds: [] }).status, "playing");
  assert.equal(getTrackAvailability(tr, { current: null, queue: [{ id: "tr1", votes: [] }], cooldownTrackIds: [] }).status, "queued");
  assert.equal(getTrackAvailability(tr, { current: null, queue: [], cooldownTrackIds: ["tr1"] }).status, "cooldown");
  assert.equal(
    getTrackAvailability(tr, { current: null, queue: [{ id: "tr2", votes: [{ isMine: true }] }], cooldownTrackIds: [] }).status,
    "busy",
  );
  assert.equal(getTrackAvailability({ ...tr, playable: false }, { current: null, queue: [], cooldownTrackIds: [] }).status, "unavailable");
  const bannedAvail = getTrackAvailability(
    { ...tr, isBanned: true, bannedReason: "Трек містить російську мову" },
    { current: null, queue: [], cooldownTrackIds: [] },
  );
  assert.equal(bannedAvail.status, "banned");
  assert.equal(bannedAvail.canOrder, false);
  assert.equal(bannedAvail.bannedReason, "Трек містить російську мову");
  // Banned tracks are excluded from quick-order searchCatalog results
  const animesWithBanned = [
    {
      ...ANIMES[0],
      tracks: [
        { ...ANIMES[0].tracks[0], isBanned: true, bannedReason: "Трек містить російську мову" },
        ...ANIMES[0].tracks.slice(1),
      ],
    },
  ];
  assert.deepEqual(searchCatalog("BLOODY", animesWithBanned, ARTISTS, {}).matches, []);
  assert.equal(getTrackAvailability(tr, { current: null, queue: [], cooldownTrackIds: [] }).canOrder, true);

  const nowMs = 1_700_000_000_000;
  const liveCd = getTrackAvailability(
    tr,
    { current: null, queue: [], cooldownTrackIds: ["tr1"], cooldowns: { tr1: nowMs + 125_000 } },
    nowMs,
  );
  assert.equal(liveCd.status, "cooldown");
  assert.equal(liveCd.cooldownRemainingSec, 125);
  assert.equal(formatCooldownRemaining(125), "2:05");
  assert.equal(formatCooldownRemaining(3665), "1:01:05");

  const expiredCd = getTrackAvailability(
    tr,
    { current: null, queue: [], cooldownTrackIds: ["tr1"], cooldowns: { tr1: nowMs - 1000 } },
    nowMs,
  );
  assert.equal(expiredCd.status, "available");
  assert.equal(getTrackCooldownRemainingSec("tr1", { cooldowns: { tr1: nowMs - 500 } }, nowMs), 0);
});

test("favorites keep same-named releases separate from each other and from OSTs", async () => {
  const { filterFavoritesEnhanced } = await import("../../docs/js/core/profile-logic.js");
  const tracks = [
    { id: "a", animeId: "1", animeTitle: "Echo", type: "OST" },
    { id: "b", releaseId: "1", animeTitle: "Echo", type: "OST", mood: "calm" },
    { id: "c", releaseId: "2", animeTitle: "Echo", type: "OST" },
    { id: "d", releaseId: "1", animeTitle: "Echo", type: "OST" },
  ];
  assert.equal(groupAndSortFavorites(tracks).length, 3);
  assert.deepEqual(filterFavoritesEnhanced(tracks, { type: "OST" }), [tracks[0]]);
  assert.deepEqual(filterFavoritesEnhanced(tracks, { type: "RELEASE" }), tracks.slice(1));
  assert.deepEqual(filterFavoritesEnhanced(tracks, { type: "RELEASE", mood: "calm" }), [tracks[1]]);
});

test("groupAndSortFavorites groups by anime title and sorts by date or alphabetically", () => {
  const favs = [
    { id: "t1", animeId: "a2", animeTitle: "Янгольські ритми", title: "My Soul", type: "OP", typeNumber: 1, favoritedAt: 1000 },
    { id: "t2", animeId: "a1", animeTitle: "Атака титанів", title: "Shinzou", type: "OP", typeNumber: 3, favoritedAt: 3000 },
    { id: "t3", animeId: "a1", animeTitle: "Атака титанів", title: "Guren", type: "OP", typeNumber: 1, favoritedAt: 2000 },
    { id: "t4", animeId: "a2", animeTitle: "Янгольські ритми", title: "Brave Song", type: "ED", typeNumber: 1, favoritedAt: 5000 },
  ];

  const byDate = groupAndSortFavorites(favs, "date");
  assert.deepEqual(byDate.map((g) => g.animeId), ["a2", "a1"]);
  assert.deepEqual(byDate[0].tracks.map((x) => x.id), ["t4", "t1"]);
  assert.deepEqual(byDate[1].tracks.map((x) => x.id), ["t2", "t3"]);

  const byAlpha = groupAndSortFavorites(favs, "alpha");
  assert.deepEqual(byAlpha.map((g) => g.animeId), ["a1", "a2"]);
  assert.deepEqual(byAlpha[0].tracks.map((x) => x.id), ["t3", "t2"]);
  assert.deepEqual(byAlpha[1].tracks.map((x) => x.id), ["t1", "t4"]);

  const byPopular = groupTracksByAnime(favs, "popular", { t1: 1, t2: 10, t3: 2, t4: 1 });
  assert.deepEqual(byPopular.map((g) => g.animeId), ["a1", "a2"]);
  assert.deepEqual(byPopular[0].tracks.map((x) => x.id), ["t2", "t3"]);
});

test("anime title cooldown and getAnimeOrderState track playing, queued, and cooldown states", () => {
  const tr = ANIMES[0].tracks[0];
  const nowMs = 1_700_000_000_000;

  assert.equal(getAnimeCooldownRemainingSec("an1", { animeCooldowns: { an1: nowMs + 65_000 } }, nowMs), 65);
  const availAnimeCd = getTrackAvailability(
    tr,
    { current: null, queue: [], cooldownTrackIds: [], cooldowns: {}, animeCooldowns: { an1: nowMs + 65_000 } },
    nowMs,
  );
  assert.equal(availAnimeCd.status, "animeCooldown");
  assert.equal(availAnimeCd.canOrder, false);
  assert.equal(availAnimeCd.cooldownRemainingSec, 65);

  assert.equal(getAnimeOrderState("an1", { current: { animeId: "an1" }, queue: [] }, nowMs).reason, "playing");
  assert.equal(getAnimeOrderState("an1", { current: null, queue: [{ animeId: "an1" }] }, nowMs).reason, "queued");
  assert.equal(
    getAnimeOrderState("an1", { current: null, queue: [], animeCooldowns: { an1: nowMs + 10_000 } }, nowMs).reason,
    "animeCooldown",
  );
  assert.equal(
    getAnimeOrderState("an1", { current: null, queue: [], animeCooldowns: { an1: nowMs - 1000 } }, nowMs).ordered,
    false,
  );
});

test("OST overview helpers compute stable keys and OP/ED/OST breakdown labels", () => {
  assert.equal(getOverviewItemKey({ malId: 52991, hikkaSlug: "frieren" }), "mal:52991");
  assert.equal(getOverviewItemKey({ hikkaSlug: "Frieren-Slug" }), "slug:frieren-slug");
  assert.equal(getOverviewItemKey({ animethemesId: 42 }), "at:42");
  assert.equal(getOverviewItemKey({ existingAnimeId: "an1" }), "anime:an1");
  assert.equal(getOverviewItemKey({ ignoredId: "ig1" }), "ign:ig1");
  assert.equal(getOverviewItemKey({ title: "  Frieren " }), "title:frieren");

  assert.equal(formatOstBreakdown({ opCount: 2, edCount: 1, ostCount: 0, themesCount: 3 }), "OP: 2 · ED: 1");
  assert.equal(formatOstBreakdown({ opCount: 1, edCount: 1, ostCount: 2, themesCount: 4 }), "OP: 1 · ED: 1 · OST: 2");
  assert.equal(formatOstBreakdown({ themesCount: 5 }), "OST: 5");
  assert.equal(formatOstBreakdown({ themesCount: 0 }), "Без OST");

  const franchiseItems = [
    { malId: 16498, title: "Attack on Titan", titleUa: "Атака титанів", displayTitle: "Атака титанів", status: "added", mediaType: "tv", themesCount: 4 },
    { malId: 25777, title: "Attack on Titan Season 2", titleUa: "Атака титанів - 2 сезон", displayTitle: "Атака титанів - 2 сезон", status: "not_added", mediaType: "tv", themesCount: 2 },
    { malId: 19391, title: "AoT Chibi", titleUa: "Атака титанів Чібі", displayTitle: "Атака титанів Чібі", status: "ignored", mediaType: "special", themesCount: 0 },
    { malId: 59571, title: "Attack on Titan Movie", titleUa: "Атака титанів: Остання атака", displayTitle: "Атака титанів: Остання атака", status: "not_added", mediaType: "movie", themesCount: 0 },
  ];
  assert.deepEqual(summarizeFranchiseItems(franchiseItems), {
    total: 4,
    withOst: 2,
    notAdded: 2,
    added: 1,
    ignored: 1,
  });
  assert.deepEqual(
    filterFranchiseItems(franchiseItems, { onlyWithOst: true }).map((x) => x.malId),
    [16498, 25777],
  );
  assert.deepEqual(
    filterFranchiseItems(franchiseItems, { status: "not_added", onlyWithOst: false }).map((x) => x.malId),
    [25777, 59571],
  );
  assert.deepEqual(
    filterFranchiseItems(franchiseItems, { mediaType: "movie" }).map((x) => x.malId),
    [59571],
  );
  assert.deepEqual(
    filterFranchiseItems(franchiseItems, { query: "2 сезон" }).map((x) => x.malId),
    [25777],
  );
  assert.deepEqual(
    filterFranchiseItems(franchiseItems, { query: "19391" }).map((x) => x.malId),
    [19391],
  );
});

test("chat mention context detection, room filtering, replacement, and segmentation work accurately", () => {
  assert.deepEqual(findMentionContext("@Sa", 3), { start: 0, end: 3, query: "Sa" });
  assert.deepEqual(findMentionContext("Привіт @Sakura F", 16), { start: 7, end: 16, query: "Sakura F" });
  assert.equal(findMentionContext("email@domain.com", 10), null);
  assert.equal(findMentionContext("@hello\nworld", 12), null);
  assert.equal(findMentionContext("@Sakura  text", 13), null);
  assert.equal(shouldShowEmptyMentionState(""), true);
  assert.equal(shouldShowEmptyMentionState("nonexistent"), true);
  assert.equal(shouldShowEmptyMentionState("Jomolungma "), false);
  assert.equal(shouldShowEmptyMentionState("Jomolungma Вже працюю над"), false);
  assert.equal(shouldShowEmptyMentionState("Jomolungma,"), false);

  const roomUsers = [
    { key: "u:1", nick: "Sakura", username: "Sakura", listening: false, isSelf: true },
    { key: "u:2", nick: "Sakura Fan", username: "Sakura Fan", listening: true, isSelf: false },
    { key: "g:3", nick: "Анонім", username: null, listening: true, isSelf: false },
    { key: "g:4", nick: "Андрій", username: null, listening: true, isSelf: false },
  ];

  const filtered = filterRoomUsersForMention(roomUsers, "sak");
  // Non-self listening user ranked before self, anonymous excluded
  assert.deepEqual(filtered.map((u) => u.nick), ["Sakura Fan", "Sakura"]);

  // Offline registered users are included, deduplicated against online room users, and ranked after online
  const registeredUsers = [
    { nick: "Sakura", username: "Sakura", role: "user", avatar: null },
    { nick: "Sakura Offline", username: "Sakura Offline", role: "user", avatar: null },
    { nick: "Jomolungma", username: "Jomolungma", role: "user", avatar: null },
  ];
  const filteredWithOffline = filterRoomUsersForMention(roomUsers, "sak", {
    registeredUsers,
    selfUsername: "Sakura",
  });
  assert.deepEqual(
    filteredWithOffline.map((u) => ({ nick: u.nick, online: u.online, isSelf: Boolean(u.isSelf) })),
    [
      { nick: "Sakura Fan", online: true, isSelf: false },
      { nick: "Sakura Offline", online: false, isSelf: false },
      { nick: "Sakura", online: true, isSelf: true },
    ],
  );
  const offlineMatch = filterRoomUsersForMention(roomUsers, "jom", {
    registeredUsers,
    selfUsername: "Sakura",
  });
  assert.deepEqual(
    offlineMatch.map((u) => ({ nick: u.nick, username: u.username, online: u.online })),
    [{ nick: "Jomolungma", username: "Jomolungma", online: false }],
  );
  // Trailing space narrows to multi-word nicknames only; regular text after a mention yields no matches
  assert.deepEqual(
    filterRoomUsersForMention(roomUsers, "Jomolungma ", { registeredUsers }),
    [],
  );
  assert.deepEqual(
    filterRoomUsersForMention(roomUsers, "Jomolungma Вже працюю над", { registeredUsers }),
    [],
  );
  assert.deepEqual(
    filterRoomUsersForMention(roomUsers, "Sakura ", { registeredUsers }).map((u) => u.nick),
    ["Sakura Fan", "Sakura Offline"],
  );

  const replaced = applyMentionReplacement("Привіт @sak!", { start: 7, end: 11, query: "sak" }, "Sakura Fan");
  assert.equal(replaced.text, "Привіт @Sakura Fan !");
  assert.equal(replaced.cursor, 19);

  const segs = splitTextWithMentions("Привіт @Sakura Fan і @Андрій!", [
    { nick: "Sakura", username: "Sakura" },
    { nick: "Sakura Fan", username: "Sakura Fan" },
    { nick: "Андрій", username: null },
  ]);
  assert.deepEqual(segs, [
    { type: "text", value: "Привіт " },
    { type: "mention", nick: "Sakura Fan", username: "Sakura Fan", raw: "@Sakura Fan" },
    { type: "text", value: " і " },
    { type: "mention", nick: "Андрій", username: null, raw: "@Андрій" },
    { type: "text", value: "!" },
  ]);

  assert.equal(
    isMessageMentioningUser(
      { mentions: [{ nick: "Sakura Fan", username: "Sakura Fan" }] },
      { nick: "sakura fan", username: "" },
    ),
    true,
  );
  assert.equal(
    isMessageMentioningUser(
      { mentions: [{ nick: "Sakura Fan", username: "Sakura Fan" }] },
      { nick: "Анонім", username: "" },
    ),
    false,
  );
});

test("resolveOrderMessageLiveState tracks queue position, boost ability, playing, and finished states", () => {
  const orderMsg = { id: "m1", kind: "order", trackId: "tr2", order: { trackId: "tr2", initialVotesCount: 1 } };

  const queuedCanBoost = resolveOrderMessageLiveState(orderMsg, {
    current: { id: "tr1" },
    queue: [
      { id: "tr3", votesCount: 2, votes: [{ nick: "Bob", isMine: false }] },
      { id: "tr2", votesCount: 1, votes: [{ nick: "Alice", isMine: false }] },
    ],
  });
  assert.equal(queuedCanBoost.status, "queued");
  assert.equal(queuedCanBoost.position, 2);
  assert.equal(queuedCanBoost.votesCount, 1);
  assert.equal(queuedCanBoost.canBoost, true);
  assert.equal(queuedCanBoost.isMine, false);

  const queuedMine = resolveOrderMessageLiveState(orderMsg, {
    current: { id: "tr1" },
    queue: [{ id: "tr2", votesCount: 3, votes: [{ nick: "Me", isMine: true }] }],
  });
  assert.equal(queuedMine.status, "queued");
  assert.equal(queuedMine.position, 1);
  assert.equal(queuedMine.isMine, true);
  assert.equal(queuedMine.canBoost, false);

  const playing = resolveOrderMessageLiveState(orderMsg, {
    current: { id: "tr2" },
    queue: [],
  });
  assert.equal(playing.status, "playing");
  assert.equal(playing.canBoost, false);

  const finished = resolveOrderMessageLiveState(orderMsg, {
    current: { id: "tr4" },
    queue: [],
  });
  assert.equal(finished.status, "finished");
  assert.equal(finished.position, null);
});

test("diffQueueDeck tracks initial entries, promoted player hand-offs, vote reorders, and background exits", () => {
  assert.equal(MAX_DECK_CARDS, 3);

  // Initial population caps at MAX_DECK_CARDS
  const init = diffQueueDeck([], [{ id: "A" }, { id: "B" }, { id: "C" }, { id: "D" }]);
  assert.deepEqual(init, {
    nextIds: ["A", "B", "C"],
    promotedIds: [],
    exitingIds: [],
    enteringIds: ["A", "B", "C"],
    moved: [],
  });

  // Queue advance: B becomes the active track in .fp-surface while C shifts 1->0 and D enters slot 2
  const advance = diffQueueDeck(
    ["B", "C"],
    [{ id: "C" }, { id: "D" }, { id: "E" }],
    MAX_DECK_CARDS,
    { promotedTrackId: "B" },
  );
  assert.deepEqual(advance, {
    nextIds: ["C", "D", "E"],
    promotedIds: ["B"],
    exitingIds: [],
    enteringIds: ["D", "E"],
    moved: [{ id: "C", fromSlot: 1, toSlot: 0 }],
  });

  // Draining last queued card into the active player bar promotes it without exiting
  const drainIntoPlayer = diffQueueDeck(["B"], [], MAX_DECK_CARDS, { promotedTrackId: "B" });
  assert.deepEqual(drainIntoPlayer, {
    nextIds: [],
    promotedIds: ["B"],
    exitingIds: [],
    enteringIds: [],
    moved: [],
  });

  // Unvoting front card while current track does NOT change exits it in background
  const unvoteFront = diffQueueDeck(
    ["A", "B"],
    [{ id: "B" }],
    MAX_DECK_CARDS,
    { promotedTrackId: "CURRENT" },
  );
  assert.deepEqual(unvoteFront, {
    nextIds: ["B"],
    promotedIds: [],
    exitingIds: ["A"],
    enteringIds: [],
    moved: [{ id: "B", fromSlot: 1, toSlot: 0 }],
  });

  // Vote reorder swaps slots smoothly without exiting
  const reorder = diffQueueDeck(["A", "B", "C"], [{ id: "B" }, { id: "A" }, { id: "C" }]);
  assert.deepEqual(reorder, {
    nextIds: ["B", "A", "C"],
    promotedIds: [],
    exitingIds: [],
    enteringIds: [],
    moved: [
      { id: "B", fromSlot: 1, toSlot: 0 },
      { id: "A", fromSlot: 0, toSlot: 1 },
      { id: "C", fromSlot: 2, toSlot: 2 },
    ],
  });

  // Non-front removal (e.g. unvote) exits in background
  const unvoteMiddle = diffQueueDeck(["A", "B", "C"], [{ id: "A" }, { id: "C" }]);
  assert.deepEqual(unvoteMiddle, {
    nextIds: ["A", "C"],
    promotedIds: [],
    exitingIds: ["B"],
    enteringIds: [],
    moved: [
      { id: "A", fromSlot: 0, toSlot: 0 },
      { id: "C", fromSlot: 2, toSlot: 1 },
    ],
  });

  // High-vote insertion at front pushes out back card C via exitingIds
  const pushOut = diffQueueDeck(["A", "B", "C"], [{ id: "X" }, { id: "A" }, { id: "B" }, { id: "C" }]);
  assert.deepEqual(pushOut, {
    nextIds: ["X", "A", "B"],
    promotedIds: [],
    exitingIds: ["C"],
    enteringIds: ["X"],
    moved: [
      { id: "A", fromSlot: 0, toSlot: 1 },
      { id: "B", fromSlot: 1, toSlot: 2 },
    ],
  });

  // Deduplicates and skips empty/invalid IDs
  const resilient = diffQueueDeck(["A", "", "A", "B"], [{ id: "" }, { id: "B" }, { id: "B" }, { id: "C" }], MAX_DECK_CARDS, {
    promotedTrackId: "A",
  });
  assert.deepEqual(resilient, {
    nextIds: ["B", "C"],
    promotedIds: ["A"],
    exitingIds: [],
    enteringIds: ["C"],
    moved: [{ id: "B", fromSlot: 1, toSlot: 0 }],
  });
});

test("diffChatMessageIds classifies noop, appends, removals, and replacements", () => {
  assert.deepEqual(diffChatMessageIds(["m1", "m2"], ["m1", "m2"]), {
    kind: "noop",
    removedIds: [],
    appendedIds: [],
  });

  assert.deepEqual(diffChatMessageIds(["m1", "m2"], ["m1", "m2", "m3"]), {
    kind: "append",
    removedIds: [],
    appendedIds: ["m3"],
  });
  assert.deepEqual(diffChatMessageIds(["m1"], ["m1", "m2", "m3"]), {
    kind: "append",
    removedIds: [],
    appendedIds: ["m2", "m3"],
  });

  assert.deepEqual(diffChatMessageIds(["m1", "m2", "m3"], ["m1", "m3"]), {
    kind: "remove",
    removedIds: ["m2"],
    appendedIds: [],
  });
  assert.deepEqual(diffChatMessageIds(["m1", "m2"], []), {
    kind: "remove",
    removedIds: ["m1", "m2"],
    appendedIds: [],
  });

  // Initial population, reordering, or combined add+remove falls back to replace
  assert.equal(diffChatMessageIds([], ["m1"]).kind, "replace");
  assert.equal(diffChatMessageIds(["m1", "m2"], ["m2", "m1"]).kind, "replace");
  assert.equal(diffChatMessageIds(["m1", "m2"], ["m2", "m3"]).kind, "replace");
});

test("pruneFinishedOrderMessages keeps text and active orders while removing finished orders", () => {
  const txtMsg = { id: "m1", kind: "text", text: "Привіт" };
  const playingOrder = { id: "m2", kind: "order", trackId: "tr1", order: { trackId: "tr1" } };
  const queuedOrder = { id: "m3", kind: "order", trackId: "tr2", order: { trackId: "tr2" } };
  const finishedOrder = { id: "m4", kind: "order", trackId: "tr9", order: { trackId: "tr9" } };

  const activeRadio = { current: { id: "tr1" }, queue: [{ id: "tr2", votes: [] }] };

  const activeOnly = [txtMsg, playingOrder, queuedOrder];
  assert.equal(pruneFinishedOrderMessages(activeOnly, activeRadio), activeOnly);

  const mixed = [txtMsg, finishedOrder, playingOrder, queuedOrder];
  const pruned = pruneFinishedOrderMessages(mixed, activeRadio);
  assert.deepEqual(pruned.map((m) => m.id), ["m1", "m2", "m3"]);
});

test("filterAndSortUsers filters by username/hikkaUsername and sorts by orders, listens, online, and alpha", () => {
  const users = [
    { id: "u1", username: "Борис", hikkaUsername: "boris_h", ordersCount: 2, playedOrdersCount: 2, listensCount: 10, presence: "offline" },
    { id: "u2", username: "Аліса", hikkaUsername: "alice_san", ordersCount: 5, playedOrdersCount: 4, listensCount: 3, presence: "online" },
    { id: "u3", username: "Віктор", hikkaUsername: null, ordersCount: 5, playedOrdersCount: 4, listensCount: 8, presence: "listening" },
  ];

  assert.deepEqual(
    filterAndSortUsers(users, { sortBy: "orders" }).map((u) => u.username),
    ["Віктор", "Аліса", "Борис"],
  );
  assert.deepEqual(
    filterAndSortUsers(users, { sortBy: "listens" }).map((u) => u.username),
    ["Борис", "Віктор", "Аліса"],
  );
  assert.deepEqual(
    filterAndSortUsers(users, { sortBy: "online" }).map((u) => u.username),
    ["Віктор", "Аліса", "Борис"],
  );
  assert.deepEqual(
    filterAndSortUsers(users, { sortBy: "alpha" }).map((u) => u.username),
    ["Аліса", "Борис", "Віктор"],
  );
  assert.deepEqual(
    filterAndSortUsers(users, { query: "alice_san" }).map((u) => u.username),
    ["Аліса"],
  );
});

test("filterTopStatsItems filters top tracks and top animes cleanly", () => {
  const tracks = [
    { title: "Tank!", artist: "Seatbelts", animeTitle: "Ковбой Бібоп", totalRequests: 9 },
    { title: "Unravel", artist: "TK", animeTitle: "Токійський гуль", totalRequests: 5 },
  ];
  const animes = [
    { animeTitle: "Ковбой Бібоп", totalRequests: 9 },
    { animeTitle: "Токійський гуль", totalRequests: 5 },
  ];

  assert.equal(filterTopStatsItems(tracks, "", { kind: "tracks" }).length, 2);
  assert.deepEqual(
    filterTopStatsItems(tracks, "seatbelts", { kind: "tracks" }).map((x) => x.title),
    ["Tank!"],
  );
  assert.deepEqual(
    filterTopStatsItems(animes, "гуль", { kind: "animes" }).map((x) => x.animeTitle),
    ["Токійський гуль"],
  );
});

test("pickRandomAvailablePlaylistTrack skips playing, queued, cooldown, and unplayable tracks", () => {
  const nowMs = 1_700_000_000_000;
  const tracks = [
    { id: "t1", animeId: "a1", title: "Playing", playable: true },
    { id: "t2", animeId: "a2", title: "Cooldown", playable: true },
    { id: "t3", animeId: "a3", title: "AnimeCD", playable: true },
    { id: "t4", animeId: "a4", title: "Unplayable", playable: false },
    { id: "t5", animeId: "a5", title: "Available", playable: true },
  ];
  const radioState = {
    current: { id: "t1", animeId: "a1" },
    queue: [],
    cooldowns: { t2: nowMs + 60_000 },
    animeCooldowns: { a3: nowMs + 60_000 },
  };
  const picked = pickRandomAvailablePlaylistTrack(tracks, radioState, nowMs, () => 0.5);
  assert.equal(picked.availableCount, 1);
  assert.equal(picked.totalCount, 5);
  assert.equal(picked.track?.id, "t5");

  const none = pickRandomAvailablePlaylistTrack(tracks.slice(0, 4), radioState, nowMs);
  assert.equal(none.track, null);
  assert.equal(none.availableCount, 0);
});

test("playlist helpers format duration, cover spec, membership, reorder, and filter", () => {
  assert.equal(formatTotalDuration(0), "0 хв");
  assert.equal(formatTotalDuration(20), "< 1 хв");
  assert.equal(formatTotalDuration(180), "3 хв");
  assert.equal(formatTotalDuration(3600), "1 год");
  assert.equal(formatTotalDuration(5040), "1 год 24 хв");

  assert.deepEqual(buildPlaylistCoverSpec({ cover: "/media/c1", previewPosters: ["a", "b"] }), {
    kind: "image",
    src: "/media/c1",
  });
  assert.deepEqual(buildPlaylistCoverSpec({ cover: null, previewPosters: ["a", "b", "c"] }), {
    kind: "collage",
    posters: ["a", "b", "c"],
  });
  assert.deepEqual(buildPlaylistCoverSpec({ cover: null, previewPosters: ["a"] }), {
    kind: "image",
    src: "a",
  });
  assert.deepEqual(buildPlaylistCoverSpec({ cover: null, previewPosters: [] }), {
    kind: "placeholder",
  });

  const myPls = [
    { id: "p1", trackIds: ["t1", "t2"] },
    { id: "p2", trackIds: ["t2", "t3"] },
  ];
  assert.deepEqual(getPlaylistIdsForTrack(myPls, "t2"), ["p1", "p2"]);
  assert.deepEqual(getPlaylistIdsForTrack(myPls, "t9"), []);

  assert.deepEqual(moveArrayItem(["a", "b", "c"], 2, 0), ["c", "a", "b"]);
  assert.deepEqual(moveArrayItem(["a", "b", "c"], 0, 1), ["b", "a", "c"]);

  const plTracks = [
    { title: "Idol", artistDisplay: "YOASOBI", animeTitle: "Дитя зірки", animeOriginalTitle: "Oshi no Ko" },
    { title: "Unravel", artistDisplay: "TK", animeTitle: "Токійський гуль", animeOriginalTitle: "Tokyo Ghoul" },
  ];
  assert.deepEqual(
    filterPlaylistTracks(plTracks, "yoasobi").map((x) => x.title),
    ["Idol"],
  );
  assert.deepEqual(
    filterPlaylistTracks(plTracks, "oshi").map((x) => x.title),
    ["Idol"],
  );
});

test("player layout helpers normalize, persist, and notify only on actual changes", () => {
  assert.equal(normalizePlayerLayout("docked"), "docked");
  assert.equal(normalizePlayerLayout("floating"), "floating");
  assert.equal(normalizePlayerLayout("unknown"), "floating");
  assert.equal(normalizePlayerLayout(null), "floating");

  const mem = new Map();
  const prevStorage = globalThis.localStorage;
  const prevDocument = globalThis.document;
  const fakeDoc = { documentElement: { dataset: {} } };
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  globalThis.document = fakeDoc;

  const events = [];
  const unsub = onThemeChange((info) => events.push(info));
  try {
    assert.equal(getPlayerLayout(), "floating");

    // Re-applying current default updates dataset without firing redundant listener notifications
    assert.equal(applyPlayerLayout("floating"), "floating");
    assert.equal(fakeDoc.documentElement.dataset.playerLayout, "floating");
    assert.equal(events.length, 0);

    // Switching to docked persists and notifies listeners with changed="playerLayout"
    assert.equal(applyPlayerLayout("docked"), "docked");
    assert.equal(getPlayerLayout(), "docked");
    assert.equal(fakeDoc.documentElement.dataset.playerLayout, "docked");
    assert.equal(mem.get("sakuradio:player-layout"), "docked");
    assert.equal(events.length, 1);
    assert.equal(events[0].playerLayout, "docked");
    assert.equal(events[0].changed, "playerLayout");

    // Switching back to floating clears storage key and notifies once
    assert.equal(applyPlayerLayout("floating"), "floating");
    assert.equal(getPlayerLayout(), "floating");
    assert.equal(fakeDoc.documentElement.dataset.playerLayout, "floating");
    assert.equal(mem.has("sakuradio:player-layout"), false);
    assert.equal(events.length, 2);
    assert.equal(events[1].playerLayout, "floating");
  } finally {
    unsub();
    globalThis.localStorage = prevStorage;
    globalThis.document = prevDocument;
  }
});

test("additional artist suggestions match aliases and omit the primary and other listed artists", () => {
  const artists = [
    { name: "LiSA", alias: "リサ, Risa Oribe" },
    { name: "Ado" },
    { name: "YOASOBI", alias: "ヨアソビ" },
  ];
  const raw = "Ado, ";
  const { query, others } = getCommaSeparatedEntry(raw, raw.length);
  assert.equal(query, "");
  assert.deepEqual(getArtistOptions(artists, query, ["yoasobi", ...others]), [
    { label: "LiSA (リサ, Risa Oribe)", value: "LiSA" },
  ]);
  assert.equal(getArtistOptions(artists, "rIsA")[0].value, "LiSA");
  assert.deepEqual(getArtistOptions(artists, "lis", ["Risa Oribe"]), []);
});

test("editing a middle artist targets only that name and keeps both neighbors", () => {
  const raw = "Ado, リサ, YOASOBI";
  const { query, others, start, end } = getCommaSeparatedEntry(raw, raw.indexOf("サ"));
  assert.equal(query, "リサ");
  assert.deepEqual(others, ["Ado", "YOASOBI"]);
  assert.equal(raw.slice(0, start) + " LiSA" + raw.slice(end), "Ado, LiSA, YOASOBI");
});

test("normalizeYtmArtistsInput strips Topic suffix, skips placeholders, and matches catalog aliases", () => {
  const catalogArtists = [
    { id: "a1", name: "LiSA", alias: "リサ, Risa Oribe" },
    { id: "a2", name: "YOASOBI", alias: "ヨアソビ" },
  ];

  assert.equal(normalizeYtmArtistsInput("LiSA - Topic", catalogArtists), "LiSA");
  assert.equal(normalizeYtmArtistsInput("リサ - Topic, ヨアソビ, Невідомий", catalogArtists), "LiSA, YOASOBI");
  assert.equal(normalizeYtmArtistsInput("risa oribe, LiSA, Ado - Topic", catalogArtists), "LiSA, Ado");
  assert.equal(normalizeYtmArtistsInput("Невідомий", catalogArtists), "");
  assert.equal(normalizeYtmArtistsInput("", catalogArtists), "");
});

test("filterAndSortCatalogAnimes filters by type/query and sorts by alpha, date, tracks, and popularity", () => {
  const animes = [
    {
      id: "a1",
      title: "Zeta Show",
      titleUa: "Бета аніме",
      displayTitle: "Бета аніме",
      createdAt: "2026-01-10T10:00:00Z",
      tracks: [
        { id: "t1", type: "OP", title: "Opening 1" },
        { id: "t2", type: "ED", title: "Ending 1" },
        { id: "t3", type: "OST", title: "Theme" },
      ],
    },
    {
      id: "a2",
      title: "Alpha Show",
      titleUa: "Альфа аніме",
      displayTitle: "Альфа аніме",
      createdAt: "2026-03-01T10:00:00Z",
      tracks: [{ id: "t4", type: "OP", title: "Hero" }],
    },
    {
      id: "a3",
      title: "Gamma Show",
      titleUa: "Гамма аніме",
      displayTitle: "Гамма аніме",
      createdAt: "2026-02-15T10:00:00Z",
      tracks: [
        { id: "t5", type: "ED", title: "Outro 1" },
        { id: "t6", type: "ED", title: "Outro 2" },
      ],
    },
  ];
  const counts = { t4: 12, t5: 3, t6: 2, t1: 1 };

  assert.deepEqual(resolveSortSpec("alpha", null, ANIME_SORT_OPTIONS), { field: "alpha", dir: "asc" });
  assert.deepEqual(resolveSortSpec("created", null, ANIME_SORT_OPTIONS), { field: "created", dir: "desc" });
  assert.deepEqual(resolveSortSpec("newest", null, ANIME_SORT_OPTIONS), { field: "created", dir: "desc" });
  assert.deepEqual(resolveSortSpec("oldest", null, ANIME_SORT_OPTIONS), { field: "created", dir: "asc" });
  assert.deepEqual(resolveSortSpec("animes", "asc", ARTIST_SORT_OPTIONS), { field: "animes", dir: "asc" });

  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { sortBy: "alpha", sortDir: "asc" }).map((x) => x.anime.id),
    ["a2", "a1", "a3"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { sortBy: "alpha", sortDir: "desc" }).map((x) => x.anime.id),
    ["a3", "a1", "a2"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { sortBy: "created", sortDir: "desc" }).map((x) => x.anime.id),
    ["a2", "a3", "a1"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { sortBy: "created", sortDir: "asc" }).map((x) => x.anime.id),
    ["a1", "a3", "a2"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { sortBy: "tracks", sortDir: "desc" }).map((x) => x.anime.id),
    ["a1", "a3", "a2"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { sortBy: "tracks", sortDir: "asc" }).map((x) => x.anime.id),
    ["a2", "a3", "a1"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { sortBy: "popular", sortDir: "desc", trackRequestCounts: counts }).map((x) => x.anime.id),
    ["a2", "a3", "a1"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, {
      franchiseIds: ["a3", "a1"],
      useFranchiseOrder: true,
      sortBy: "alpha",
      sortDir: "asc",
    }).map((x) => x.anime.id),
    ["a3", "a1"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, {
      franchiseIds: ["a3", "a1"],
      useFranchiseOrder: false,
      sortBy: "alpha",
      sortDir: "asc",
    }).map((x) => x.anime.id),
    ["a1", "a3"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { sortBy: "popular", sortDir: "asc", trackRequestCounts: counts }).map((x) => x.anime.id),
    ["a1", "a3", "a2"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { filterType: "OP" }).map((x) => x.anime.id),
    ["a2", "a1"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { query: "zeta" }).map((x) => x.anime.id),
    ["a1"],
  );
});

test("filterAndSortCatalogAnimes supports MAL/Hikka score sorting and metadata facets/filters", () => {
  const animes = [
    {
      id: "s1",
      title: "Frieren",
      displayTitle: "Фрірен",
      mediaType: "tv",
      status: "finished",
      season: "fall",
      year: 2023,
      score: 9.31,
      studio: "Madhouse",
      genres: ["Adventure", "Drama", "Fantasy"],
      tracks: [{ id: "t1", type: "OP", title: "Yuusha" }],
    },
    {
      id: "s2",
      title: "Your Name",
      displayTitle: "Твоє ім'я",
      mediaType: "movie",
      status: "finished",
      season: "summer",
      year: 2016,
      score: 8.83,
      studio: "CoMix Wave Films",
      genres: ["Drama", "Romance"],
      tracks: [{ id: "t2", type: "OST", title: "Sparkle" }],
    },
    {
      id: "s3",
      title: "Ongoing Action",
      displayTitle: "Екшн онгоінг",
      mediaType: "tv",
      status: "ongoing",
      season: "spring",
      year: 2025,
      score: 7.45,
      studio: "MAPPA",
      genres: ["Action", "Fantasy"],
      tracks: [{ id: "t3", type: "OP", title: "Go" }],
    },
    {
      id: "s4",
      title: "Unrated OVA",
      displayTitle: "Без рейтингу",
      mediaType: "ova",
      status: "announced",
      season: null,
      year: null,
      score: null,
      studio: "Madhouse",
      genres: ["Action"],
      tracks: [{ id: "t4", type: "ED", title: "End" }],
    },
  ];

  // Score sort option exists and defaults to desc
  assert.deepEqual(resolveSortSpec("score", null, ANIME_SORT_OPTIONS), { field: "score", dir: "desc" });
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { sortBy: "score", sortDir: "desc" }).map((x) => x.anime.id),
    ["s1", "s2", "s3", "s4"],
  );
  // Unrated stays last even in ascending order
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { sortBy: "score", sortDir: "asc" }).map((x) => x.anime.id),
    ["s3", "s2", "s1", "s4"],
  );

  // Facets collection
  const facets = collectCatalogAnimeFacets(animes);
  assert.equal(facets.hasScore, true);
  assert.deepEqual(facets.mediaTypes.map((x) => x.value), ["tv", "movie", "ova"]);
  assert.deepEqual(facets.statuses.map((x) => x.value), ["finished", "ongoing", "announced"]);
  assert.deepEqual(facets.seasons.map((x) => x.value), ["spring", "summer", "fall"]);
  assert.deepEqual(facets.years, [2025, 2023, 2016]);
  assert.deepEqual(facets.studios.map((x) => x.value), ["CoMix Wave Films", "Madhouse", "MAPPA"]);
  assert.deepEqual(facets.genres.slice(0, 3).map((x) => x.value), ["Action", "Drama", "Fantasy"]);

  // Active filter count
  assert.equal(countActiveAnimeFilters({}), 0);
  assert.equal(
    countActiveAnimeFilters({ mediaType: "tv", minScore: "8", genres: new Set(["Drama", "Fantasy"]) }),
    4,
  );

  // Combined metadata filters
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { filters: { mediaType: "tv", status: "finished" } }).map((x) => x.anime.id),
    ["s1"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { filters: { yearFrom: 2020, yearTo: 2025 } }).map((x) => x.anime.id),
    ["s3", "s1"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { filters: { minScore: 8.5 } }).map((x) => x.anime.id),
    ["s2", "s1"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { filters: { studio: "madhouse" } }).map((x) => x.anime.id),
    ["s4", "s1"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { filters: { genres: new Set(["Drama", "Fantasy"]) } }).map((x) => x.anime.id),
    ["s1"],
  );
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { filters: { season: "summer" } }).map((x) => x.anime.id),
    ["s2"],
  );
});

test("buildArtistCatalogItems aggregates tracks/animes, matches alias, and sorts cleanly", () => {
  const artists = [
    { id: "art1", name: "Kazusou Oda", alias: "Coda", createdAt: "2026-01-01T00:00:00Z" },
    { id: "art2", name: "Hiroaki Tominaga", alias: "TOMMY", createdAt: "2026-03-01T00:00:00Z" },
    { id: "art3", name: "Yes", alias: null, createdAt: "2026-02-01T00:00:00Z" },
  ];
  const counts = { tr1: 4, tr2: 9, tr3: 1, tr4: 2 };

  const byTracks = buildArtistCatalogItems(ANIMES, artists, { sortBy: "tracks", sortDir: "desc", trackRequestCounts: counts });
  assert.deepEqual(byTracks.map((x) => x.artist.id), ["art1", "art2", "art3"]);
  assert.equal(byTracks[0].filteredTracks.length, 2);
  assert.equal(byTracks[0].animeCount, 2);

  const byTracksAsc = buildArtistCatalogItems(ANIMES, artists, { sortBy: "tracks", sortDir: "asc" });
  assert.deepEqual(byTracksAsc.map((x) => x.artist.id), ["art2", "art3", "art1"]);

  const byAnimes = buildArtistCatalogItems(ANIMES, artists, { sortBy: "animes", sortDir: "desc" });
  assert.deepEqual(byAnimes.map((x) => x.artist.id), ["art1", "art2", "art3"]);

  const byPopular = buildArtistCatalogItems(ANIMES, artists, { sortBy: "popular", sortDir: "desc", trackRequestCounts: counts });
  assert.deepEqual(byPopular.map((x) => x.artist.id), ["art2", "art1", "art3"]);

  const byCreatedDesc = buildArtistCatalogItems(ANIMES, artists, { sortBy: "created", sortDir: "desc" });
  assert.deepEqual(byCreatedDesc.map((x) => x.artist.id), ["art2", "art3", "art1"]);

  const byCreatedAsc = buildArtistCatalogItems(ANIMES, artists, { sortBy: "created", sortDir: "asc" });
  assert.deepEqual(byCreatedAsc.map((x) => x.artist.id), ["art1", "art3", "art2"]);

  const byAlias = buildArtistCatalogItems(ANIMES, artists, { query: "coda" });
  assert.deepEqual(byAlias.map((x) => x.artist.id), ["art1"]);

  const edOnly = buildArtistCatalogItems(ANIMES, artists, { filterType: "ED" });
  assert.deepEqual(edOnly.map((x) => x.artist.id), ["art3"]);
});

test("visualizer config normalizes, persists, gates by premium access, and manages favorites", () => {
  const storageMap = new Map();
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };

  try {
    assert.deepEqual(normalizeVisualizerConfig(null), DEFAULT_VISUALIZER_CONFIG);
    assert.deepEqual(
      normalizeVisualizerConfig({ placement: "invalid", style: "unknown", intensity: 9 }),
      { placement: "center", style: "bars", intensity: 1.35 },
    );
    assert.deepEqual(
      normalizeVisualizerConfig({ placement: "backdrop", style: "silk", intensity: 0.1 }),
      { placement: "backdrop", style: "silk", intensity: 0.35 },
    );

    const events = [];
    const unsub = onVisualizerChange((cfg) => events.push(cfg));
    try {
      const saved = applyVisualizerConfig({ placement: "crown", style: "horizon", intensity: 1.1 });
      assert.deepEqual(saved, { placement: "crown", style: "horizon", intensity: 1.1 });
      assert.deepEqual(getVisualizerConfig(), saved);
      assert.equal(events.length, 1);

      // No duplicate notification on identical patch
      applyVisualizerConfig({ placement: "crown" });
      assert.equal(events.length, 1);

      // Non-premium users always fall back to default; premium/admin get saved config
      assert.deepEqual(getEffectiveVisualizerConfig(false), DEFAULT_VISUALIZER_CONFIG);
      assert.deepEqual(getEffectiveVisualizerConfig(true), saved);

      // Reset restores default
      const reset = resetVisualizerConfig();
      assert.deepEqual(reset, DEFAULT_VISUALIZER_CONFIG);
      assert.equal(events.length, 2);
    } finally {
      unsub();
    }

    // Favorites persistence & validation
    assert.deepEqual(getVisualizerFavorites(), []);
    assert.deepEqual(toggleVisualizerFavorite("backdrop:silk"), ["backdrop:silk"]);
    assert.deepEqual(toggleVisualizerFavorite("invalid:combo"), ["backdrop:silk"]);
    assert.deepEqual(toggleVisualizerFavorite("backdrop:silk"), []);
    toggleVisualizerFavorite("crown:horizon");
    assert.deepEqual(clearVisualizerFavorites(), []);
    assert.equal(formatVisualizerComboLabel("backdrop", "silk"), "Шовкові хвилі · На весь задній фон");
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test("hasPremiumAccess grants access only to premium users and admins", () => {
  assert.equal(hasPremiumAccess(null), false);
  assert.equal(hasPremiumAccess({ isAdmin: false, isPremium: false, user: null }), false);
  assert.equal(hasPremiumAccess({ isAdmin: false, isPremium: false, user: { role: "user" } }), false);
  assert.equal(hasPremiumAccess({ isAdmin: false, isPremium: true, user: { role: "premium" } }), true);
  assert.equal(hasPremiumAccess({ isAdmin: false, isPremium: false, user: { role: "premium" } }), false);
  assert.equal(hasPremiumAccess({ isAdmin: false, isPremium: false, user: { role: "user", isPremium: true } }), true);
  assert.equal(hasPremiumAccess({ isAdmin: true, isPremium: false, user: null }), true);
});

test("visualizer audio frame updates cleanly from simulator and AnalyserNode", () => {
  const sim = createAudioFrameState();
  updateFrameFromSimulator(sim, "op", 0.016);
  assert.ok(sim.bass > 0 && sim.mid > 0);

  updateFrameFromSimulator(sim, "idle", 1.0);
  assert.ok(sim.bass < 0.01);

  const live = createAudioFrameState();
  const freqBuf = new Uint8Array(128).fill(180);
  const timeBuf = new Uint8Array(256).fill(190);
  const mockAnalyser = {
    context: { sampleRate: 48000 },
    getByteFrequencyData: (buf) => buf.set(freqBuf),
    getByteTimeDomainData: (buf) => buf.set(timeBuf),
  };
  updateFrameFromAnalyser(live, mockAnalyser, new Uint8Array(128), new Uint8Array(256), 0.016, true);
  assert.ok(live.bass > 0.3);
  assert.ok(live.wave[48] > 0.3);
});

test("all 17 visualizer styles (incl. 3 seasonal) render cleanly across all 6 placements (102 combos) without errors", () => {
  assert.equal(VISUALIZER_PLACEMENTS.length, 6);
  assert.equal(VISUALIZER_STYLES.length, 17);
  assert.equal(SEASONAL_VISUALIZER_STYLES.size, 3);
  assert.ok(VISUALIZER_CURATED_PRESETS.length >= 15);

  // Verify every curated preset references valid placement & style IDs
  const pIds = new Set(VISUALIZER_PLACEMENTS.map((p) => p.id));
  const sIds = new Set(VISUALIZER_STYLES.map((s) => s.id));
  for (const preset of VISUALIZER_CURATED_PRESETS) {
    assert.ok(pIds.has(preset.placement), `Unknown placement ${preset.placement}`);
    assert.ok(sIds.has(preset.style), `Unknown style ${preset.style}`);
  }

  // Lightweight Canvas 2D mock verifying zero NaN coordinates or thrown exceptions
  const gradStub = { addColorStop: () => {} };
  const checkFinite = (...nums) => {
    for (const n of nums) {
      if (typeof n === "number") assert.ok(Number.isFinite(n), `Non-finite canvas coordinate: ${n}`);
    }
  };
  const mockCtx = {
    setTransform: () => {},
    clearRect: (...a) => checkFinite(...a),
    fillRect: (...a) => checkFinite(...a),
    rect: (...a) => checkFinite(...a),
    clip: () => {},
    save: () => {},
    restore: () => {},
    translate: (...a) => checkFinite(...a),
    rotate: (a) => checkFinite(a),
    beginPath: () => {},
    closePath: () => {},
    moveTo: (...a) => checkFinite(...a),
    lineTo: (...a) => checkFinite(...a),
    quadraticCurveTo: (...a) => checkFinite(...a),
    bezierCurveTo: (...a) => checkFinite(...a),
    arc: (...a) => checkFinite(...a.slice(0, 5)),
    arcTo: (...a) => checkFinite(...a),
    fill: () => {},
    stroke: () => {},
    fillText: (_txt, x, y) => checkFinite(x, y),
    createLinearGradient: (...a) => { checkFinite(...a); return gradStub; },
    createRadialGradient: (...a) => { checkFinite(...a); return gradStub; },
  };

  const frame = createAudioFrameState();
  updateFrameFromSimulator(frame, "op", 0.032);
  updateFrameFromSimulator(frame, "op", 0.032);
  const darkPal = buildVisualizerPalette(355, false);
  const lightPal = buildVisualizerPalette(245, true);

  for (const p of VISUALIZER_PLACEMENTS) {
    for (const s of VISUALIZER_STYLES) {
      const keyObj = {};
      drawVisualizerFrame(mockCtx, 360, 56, 2, {
        placement: p.id,
        style: s.id,
        intensity: 0.95,
        progress: 0.52,
        isIdle: false,
        palette: darkPal,
        frame,
        dt: 0.032,
        canvas: keyObj,
      });
      drawVisualizerFrame(mockCtx, 140, 34, 1, {
        placement: p.id,
        style: s.id,
        intensity: 0.85,
        progress: 0.25,
        isIdle: true,
        isCompact: true,
        palette: lightPal,
        frame,
        dt: 0.016,
        canvas: keyObj,
      });
    }
  }
});

test("SPA top-level routes stay in sync across router.js, index.html, and 404.html", () => {
  const routerSrc = readFileSync(new URL("../../docs/js/core/router.js", import.meta.url), "utf8");
  const indexSrc = readFileSync(new URL("../../docs/index.html", import.meta.url), "utf8");
  const fallbackSrc = readFileSync(new URL("../../docs/404.html", import.meta.url), "utf8");

  const routerMatch = routerSrc.match(/TOP_SEGMENTS\s*=\s*new Set\(\[([^\]]+)\]\)/);
  const indexMatch = indexSrc.match(/var\s+topRoutes\s*=\s*\{([\s\S]*?)\};/);
  const fallbackMatch = fallbackSrc.match(/var\s+knownRoutes\s*=\s*\[([^\]]+)\]/);

  assert.ok(routerMatch, "TOP_SEGMENTS should be defined in router.js");
  assert.ok(indexMatch, "topRoutes should be defined in index.html");
  assert.ok(fallbackMatch, "knownRoutes should be defined in 404.html");

  const parseStringList = (raw) => [...raw.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
  const parseKeyList = (raw) => [...raw.matchAll(/\b([a-zA-Z0-9_-]+)\s*:\s*1\b/g)].map((m) => m[1]).sort();

  const routerRoutes = parseStringList(routerMatch[1]);
  const indexRoutes = parseKeyList(indexMatch[1]);
  const fallbackRoutes = parseStringList(fallbackMatch[1]);

  assert.deepEqual(indexRoutes, routerRoutes);
  assert.deepEqual(fallbackRoutes, routerRoutes);
  assert.ok(indexRoutes.includes("playlists"));
  assert.ok(indexRoutes.includes("artists"));
  assert.ok(indexRoutes.includes("users"));
});

test("admin pagination and live search helpers filter animes, artists, and unbound items cleanly", () => {
  const items = Array.from({ length: 25 }, (_, i) => i + 1);
  const p1 = paginateItems(items, 1, 10);
  assert.equal(p1.page, 1);
  assert.equal(p1.totalPages, 3);
  assert.equal(p1.startIndex, 1);
  assert.equal(p1.endIndex, 10);
  assert.deepEqual(p1.items, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  const pOverflow = paginateItems(items, 99, 10);
  assert.equal(pOverflow.page, 3);
  assert.equal(pOverflow.startIndex, 21);
  assert.equal(pOverflow.endIndex, 25);

  const pEmpty = paginateItems([], 2, 10);
  assert.equal(pEmpty.page, 1);
  assert.equal(pEmpty.totalPages, 1);
  assert.equal(pEmpty.startIndex, 0);
  assert.equal(pEmpty.endIndex, 0);

  assert.deepEqual(buildPaginationSequence(1, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(buildPaginationSequence(6, 12), [1, "ellipsis", 5, 6, 7, "ellipsis", 12]);
  assert.deepEqual(buildPaginationSequence(1, 12), [1, 2, 3, 4, "ellipsis", 12]);

  const animes = [
    {
      id: "a1",
      title: "Death Note",
      titleUa: "Зошит смерті",
      displayTitle: "Зошит смерті",
      malId: 1535,
      tracks: [{ id: "t1", title: "the WORLD", artistDisplay: "Nightmare", artists: ["Nightmare"], typeLabel: "OP 1" }],
    },
    {
      id: "a2",
      title: "Naruto",
      titleUa: "Наруто",
      displayTitle: "Наруто",
      malId: 20,
      tracks: [{ id: "t2", title: "Haruka Kanata", artistDisplay: "ASIAN KUNG-FU GENERATION", artists: ["ASIAN KUNG-FU GENERATION"], typeLabel: "OP 2" }],
    },
  ];
  assert.equal(filterAdminAnimes(animes, "").length, 2);
  assert.equal(filterAdminAnimes(animes, "1535")[0].anime.id, "a1");
  const byTrack = filterAdminAnimes(animes, "haruka");
  assert.equal(byTrack.length, 1);
  assert.equal(byTrack[0].anime.id, "a2");
  assert.equal(byTrack[0].matchedTrackCount, 1);
  assert.equal(byTrack[0].titleMatched, false);

  const tracksById = new Map([
    ["t1", { id: "t1", title: "the WORLD", animeTitle: "Зошит смерті", animeOriginalTitle: "Death Note" }],
    ["t2", { id: "t2", title: "Great Days", animeTitle: "ДжоДжо", animeOriginalTitle: "JoJo" }],
  ]);
  const artists = [
    { id: "ar1", name: "Nightmare", alias: null, trackIds: ["t1"] },
    { id: "ar2", name: "Daisuke Hasegawa", alias: "Coda", trackIds: ["t2"] },
  ];
  assert.equal(filterAdminArtists(artists, tracksById, "coda")[0].artist.id, "ar2");
  assert.equal(filterAdminArtists(artists, tracksById, "death note")[0].artist.id, "ar1");

  const unbound = filterAdminUnbound(
    {
      files: [{ id: "f1", filename: "naruto_op2.mp3" }, { id: "f2", filename: "bleach.flac" }],
      tracksNotFoundOnYtm: [{ id: "t9", title: "Rare OP", artistDisplay: "Band", animeTitle: "Наруто" }],
      tracksWithoutArtist: [{ id: "t8", title: "Mystery ED", animeTitle: "Бліч" }],
    },
    "наруто",
  );
  assert.equal(unbound.files.length, 0);
  assert.equal(unbound.tracksNotFoundOnYtm.length, 1);
  assert.equal(unbound.tracksWithoutArtist.length, 0);
});

test("anime & artist rich metadata formatting and statistics helpers", () => {
  assert.equal(formatAnimeSeasonLabel("fall", 2023), "Осінь 2023");
  assert.equal(formatAnimeSeasonLabel("winter", null), "Зима");
  assert.equal(formatAnimeSeasonLabel(null, 2024), "2024");
  assert.equal(formatAnimeSeasonLabel("", ""), "");

  assert.equal(formatAnimeStatusLabel("finished"), "Завершено");
  assert.equal(formatAnimeStatusLabel("ONGOING"), "Виходить");
  assert.equal(formatAnimeStatusLabel("announced"), "Анонс");
  assert.equal(formatAnimeStatusLabel("unknown"), "");

  assert.equal(formatMediaTypeLabel("tv"), "TV");
  assert.equal(formatMediaTypeLabel("tv_short"), "TV Short");
  assert.equal(formatMediaTypeLabel("movie"), "Фільм");
  assert.equal(formatMediaTypeLabel("ova"), "OVA");

  const counts = { t1: 5, t2: 12, t3: 0, t4: 8, t5: 2 };
  const animeTracks = [
    { id: "t1", animeId: "a1", title: "Yuusha", type: "OP", duration: 180, artistIds: ["ar1"] },
    { id: "t2", animeId: "a1", title: "Haru", type: "OP", duration: 240, artistIds: ["ar1", "ar2"] },
    { id: "t3", animeId: "a1", title: "Anytime", type: "ED", duration: 200, artistIds: ["ar2"] },
    { id: "t4", animeId: "a2", title: "Collab", type: "OST", duration: 150, artistIds: ["ar1", "ar3"] },
    { id: "t5", animeId: "a2", title: "Extra", type: "OP", duration: 120, artistIds: ["ar1", "ar2"] },
  ];
  const aStats = computeAnimeSummaryStats(animeTracks, counts);
  assert.equal(aStats.totalTracks, 5);
  assert.equal(aStats.opCount, 3);
  assert.equal(aStats.edCount, 1);
  assert.equal(aStats.ostCount, 1);
  assert.equal(aStats.totalDurationSec, 890);
  assert.equal(aStats.totalVotes, 27);

  const allArtists = [
    { id: "ar1", name: "YOASOBI", alias: null, photo: null },
    { id: "ar2", name: "milet", alias: null, photo: "https://example/milet.jpg" },
    { id: "ar3", name: "Yorushika", alias: null, photo: null },
  ];
  const artistTracks = animeTracks.filter((tr) => tr.artistIds.includes("ar1"));
  const artStats = computeArtistPageStats(allArtists[0], artistTracks, allArtists, counts);
  assert.equal(artStats.totalTracks, 4);
  assert.equal(artStats.animeCount, 2);
  assert.equal(artStats.totalVotes, 27);
  assert.deepEqual(artStats.topTracks.map((x) => x.track.id), ["t2", "t4", "t1"]);
  assert.equal(artStats.collaborators.length, 2);
  assert.equal(artStats.collaborators[0].id, "ar2");
  assert.equal(artStats.collaborators[0].sharedCount, 2);
  assert.equal(artStats.collaborators[1].id, "ar3");
  assert.equal(artStats.collaborators[1].sharedCount, 1);
});

test("getOverviewThemeKey produces stable keys for DB tracks, pre-import ignored rules, and raw themes", () => {
  const anime = { malId: 16498, title: "Attack on Titan" };
  assert.equal(getOverviewThemeKey(anime, { trackId: "tr-1", title: "Guren no Yumiya" }), "tr:tr-1");
  assert.equal(
    getOverviewThemeKey(anime, { ignoredTrackId: "ig-9", title: "Utsukushiki Zankoku na Sekai" }),
    "igtr:ig-9",
  );
  assert.equal(
    getOverviewThemeKey(anime, { slug: "OP1", type: "OP", title: "Guren no Yumiya" }),
    "mal:16498::op1::guren no yumiya",
  );
  assert.equal(getOverviewThemeKey(anime, null), "");
});

test("applyGuestNickUpdateToMessages updates only targeted guest messages and formats cooldowns", () => {
  const msgs = [
    { id: "m1", nick: "Анонім", username: null, avatarHue: 120 },
    { id: "m2", nick: "Alice", username: "Alice", avatarHue: null },
    { id: "m3", nick: "SakuraFan", username: null, avatarHue: 120 },
    { id: "m4", nick: "Анонім", username: null, avatarHue: 300 },
  ];

  const res = applyGuestNickUpdateToMessages(msgs, ["m1", "m2", "m3"], "NarutoFan", 120);
  assert.deepEqual(res.updatedIds, ["m1", "m3"]);
  assert.equal(msgs[0].nick, "NarutoFan");
  assert.equal(msgs[0].avatarHue, 120);
  assert.equal(msgs[1].nick, "Alice"); // registered user untouched
  assert.equal(msgs[2].nick, "NarutoFan");
  assert.equal(msgs[3].nick, "Анонім"); // another guest untouched

  const nowMs = 1_700_000_000_000;
  assert.equal(formatGuestCooldownRemaining(nowMs - 1000, nowMs), "");
  assert.equal(formatGuestCooldownRemaining(nowMs + 45 * 60_000, nowMs), "45 хв");
  assert.equal(formatGuestCooldownRemaining(nowMs + (3 * 3600 + 15 * 60) * 1000, nowMs), "3 год 15 хв");
  assert.equal(formatGuestCooldownRemaining(nowMs + 4 * 3600 * 1000, nowMs), "4 год");
});

test("radio only promotes a preload of the actual broadcast recording", () => {
  const full = { id: "same", audioSource: "ytm", ytmVideoId: "full" };
  const tv = { id: full.id, audioSource: "anisongdb" };
  const deck = { trackId: full.id, recording: recordingKey(tv) };
  assert.equal(matchesPreload(deck, full), false);
  deck.recording = recordingKey(full);
  assert.equal(matchesPreload(deck, tv), false);
  assert.equal(matchesPreload(deck, { ...full, ytmVideoId: "backup" }), false);
  assert.equal(matchesPreload(deck, { ...full, streamRevision: 42 }), true);
  assert.equal(matchesPreload(deck, { ...full, id: "other" }), false);
});

test("audio crossfade transition logic preloads ahead, fades out in last 3s, and overlaps on last 1s", () => {
  // Equal-power fade curves
  assert.equal(computeFadeOutGain(FADE_OUT_SEC), 1);
  assert.equal(computeFadeOutGain(0), 0);
  assert.ok(computeFadeOutGain(FADE_OUT_SEC / 2) > 0.65 && computeFadeOutGain(FADE_OUT_SEC / 2) < 0.75);
  assert.equal(computeFadeInGain(0), 0);
  assert.equal(computeFadeInGain(FADE_IN_SEC), 1);

  const cur = { id: "t1", duration: 180, audioUrl: "/audio/t1" };
  const qNext = { id: "t2", duration: 200, audioUrl: "/audio/t2" };
  const autoNext = { id: "t3", duration: 190, audioUrl: "/audio/t3" };

  // Queue head takes priority over auto upcoming
  assert.equal(resolveUpcomingTrack({ current: cur, queue: [qNext], upcoming: autoNext })?.id, "t2");
  assert.equal(resolveUpcomingTrack({ current: cur, queue: [], upcoming: autoNext })?.id, "t3");
  assert.equal(resolveUpcomingTrack({ broadcastPaused: true, current: cur, queue: [qNext], upcoming: autoNext }), null);
  assert.equal(resolveUpcomingTrack({ current: cur, queue: [], upcoming: { ...cur } }), null);

  // Mid-track: no preload, no fade, no overlap
  const mid = evaluateTransitionTick({ current: cur, upcoming: qNext, elapsedSec: 120 });
  assert.equal(mid.shouldPreload, false);
  assert.equal(mid.shouldFadeOut, false);
  assert.equal(mid.activeTargetGain, 1);
  assert.equal(mid.shouldStartOverlap, false);

  // Preload window (<= 5s remaining)
  const preload = evaluateTransitionTick({
    current: cur,
    upcoming: qNext,
    elapsedSec: 180 - PRELOAD_LEAD_SEC + 0.5,
  });
  assert.equal(preload.shouldPreload, true);
  assert.equal(preload.preloadTrack?.id, "t2");
  assert.equal(preload.shouldFadeOut, false);

  // Fade-out window (last 3s), standby preloaded & ready, >1s left -> fade out only
  const fadeOut = evaluateTransitionTick({
    current: cur,
    upcoming: qNext,
    elapsedSec: 180 - 2.0,
    standbyTrackId: "t2",
    standbyReady: true,
  });
  assert.equal(fadeOut.shouldPreload, false);
  assert.equal(fadeOut.shouldFadeOut, true);
  assert.ok(fadeOut.activeTargetGain < 1 && fadeOut.activeTargetGain > 0);
  assert.equal(fadeOut.shouldStartOverlap, false);

  // Last second (<= 1s left), standby ready -> trigger overlap crossfade
  const overlap = evaluateTransitionTick({
    current: cur,
    upcoming: qNext,
    elapsedSec: 180 - OVERLAP_START_SEC + 0.1,
    standbyTrackId: "t2",
    standbyReady: true,
  });
  assert.equal(overlap.shouldFadeOut, true);
  assert.equal(overlap.shouldStartOverlap, true);

  // Queue head changed before overlap started -> cancel old standby and preload new track
  const switched = evaluateTransitionTick({
    current: cur,
    upcoming: autoNext,
    elapsedSec: 180 - 2.5,
    standbyTrackId: "t2",
    standbyReady: true,
  });
  assert.equal(switched.shouldCancelStandby, true);
  assert.equal(switched.shouldPreload, true);
  assert.equal(switched.preloadTrack?.id, "t3");
  assert.equal(switched.shouldStartOverlap, false);
});

test("original title language selection and sorting work in catalog and admin lists", async () => {
  const { applyAnimeTitleLang, getAnimeTitleLang, normalizeAnimeTitleLang, onThemeChange } = await import(
    "../../docs/js/core/theme.js"
  );

  // Preference normalization & persistence
  assert.equal(normalizeAnimeTitleLang("ja"), "ja");
  assert.equal(normalizeAnimeTitleLang("en"), "en");
  assert.equal(normalizeAnimeTitleLang("other"), "en");

  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  let notified = 0;
  const unsub = onThemeChange((info) => {
    if (info?.changed === "animeTitleLang") notified += 1;
  });
  assert.equal(getAnimeTitleLang(), "en");
  applyAnimeTitleLang("ja");
  assert.equal(getAnimeTitleLang(), "ja");
  assert.equal(notified, 1);
  applyAnimeTitleLang("ja");
  assert.equal(notified, 1);
  applyAnimeTitleLang("en");
  assert.equal(getAnimeTitleLang(), "en");
  assert.equal(notified, 2);
  unsub();

  const animes = [
    {
      id: "a1",
      title: "Frieren: Beyond Journey's End",
      titleJa: "Sousou no Frieren",
      titleUa: "Проводжальниця Фрірен",
      displayTitle: "Проводжальниця Фрірен",
      createdAt: "2026-01-10T10:00:00Z",
      tracks: [{ id: "t1", title: "Yuusha", type: "OP" }],
    },
    {
      id: "a2",
      title: "Attack on Titan",
      titleJa: "Shingeki no Kyojin",
      titleUa: "Атака титанів",
      displayTitle: "Атака титанів",
      createdAt: "2026-03-10T10:00:00Z",
      tracks: [
        { id: "t2", title: "Guren no Yumiya", type: "OP" },
        { id: "t3", title: "Akuma no Ko", type: "ED" },
      ],
    },
    {
      id: "a3",
      title: "Demon Slayer",
      titleJa: "Kimetsu no Yaiba",
      titleUa: "Клинок, який знищує демонів",
      displayTitle: "Клинок, який знищує демонів",
      createdAt: "2026-02-10T10:00:00Z",
      tracks: [],
    },
  ];

  assert.equal(getAnimeOriginalTitle(animes[0], "en"), "Frieren: Beyond Journey's End");
  assert.equal(getAnimeOriginalTitle(animes[0], "ja"), "Sousou no Frieren");
  assert.equal(getAnimeOriginalTitle({ title: "Only EN", titleJa: null }, "ja"), "Only EN");
  assert.equal(
    getTrackAnimeOriginalTitle({ animeOriginalTitle: "Demon Slayer", animeTitleJa: "Kimetsu no Yaiba" }, "ja"),
    "Kimetsu no Yaiba",
  );

  // Catalog sort by original title: EN -> Attack on Titan, Demon Slayer, Frieren
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { sortBy: "alphaOrig", sortDir: "asc", titleLang: "en" }).map(
      (x) => x.anime.id,
    ),
    ["a2", "a3", "a1"],
  );
  // Catalog sort by original title: JA -> Kimetsu no Yaiba, Shingeki no Kyojin, Sousou no Frieren
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { sortBy: "alphaOrig", sortDir: "asc", titleLang: "ja" }).map(
      (x) => x.anime.id,
    ),
    ["a3", "a2", "a1"],
  );
  // Catalog search matches Japanese Romaji title
  assert.deepEqual(
    filterAndSortCatalogAnimes(animes, { query: "sousou" }).map((x) => x.anime.id),
    ["a1"],
  );

  // Admin default sort is newest first (created desc)
  assert.deepEqual(resolveSortSpec("created", null, ADMIN_ANIME_SORT_OPTIONS), {
    field: "created",
    dir: "desc",
  });
  assert.deepEqual(
    filterAdminAnimes(animes, "").map((x) => x.anime.id),
    ["a2", "a3", "a1"],
  );
  // Admin sort by oldest (created asc)
  assert.deepEqual(
    filterAdminAnimes(animes, "", { sortBy: "created", sortDir: "asc" }).map((x) => x.anime.id),
    ["a1", "a3", "a2"],
  );
  // Admin sort by original JA title
  assert.deepEqual(
    filterAdminAnimes(animes, "", { sortBy: "alphaOrig", sortDir: "asc", titleLang: "ja" }).map(
      (x) => x.anime.id,
    ),
    ["a3", "a2", "a1"],
  );
  // Admin sort by tracks count
  assert.deepEqual(
    filterAdminAnimes(animes, "", { sortBy: "tracks", sortDir: "desc" }).map((x) => x.anime.id),
    ["a2", "a1", "a3"],
  );
  // Admin search matches titleJa
  assert.deepEqual(
    filterAdminAnimes(animes, "kimetsu").map((x) => x.anime.id),
    ["a3"],
  );
});

test("premium tier rank and personal stream access gate Tier 1+ and Tier 3 Lotus cleanly", () => {
  assert.equal(getPremiumTierRank(null), 0);
  assert.equal(getPremiumTierRank({ isAdmin: false, isPremium: false, user: null }), 0);
  assert.equal(getPremiumTierRank({ isAdmin: false, isPremium: true, user: { premiumTier: "sakura" } }), 1);
  assert.equal(getPremiumTierRank({ isAdmin: false, isPremium: true, user: { premiumTier: "peony" } }), 2);
  assert.equal(getPremiumTierRank({ isAdmin: false, isPremium: true, user: { premiumTier: "lotus" } }), 3);
  assert.equal(getPremiumTierRank({ isAdmin: true, isPremium: false, user: null }), 3);

  // Beta free Blossom unlocks rank 3 for guests/users without forging actual badge tier
  const betaGuest = { isAdmin: false, isPremium: false, betaFreeBlossom: true, user: null };
  assert.equal(getPremiumTierRank(betaGuest), 3);
  assert.equal(hasPersonalStreamAccess(betaGuest), true);
  assert.equal(getActualBlossomTier(betaGuest), null);
  assert.equal(getBlossomTierMeta("sakura")?.icon, "🌸");
  assert.equal(getBlossomTierMeta("peony")?.icon, "🪻");
  assert.equal(getBlossomTierMeta("lotus")?.icon, "🪷");

  assert.equal(hasTier2Access({ isAdmin: false, isPremium: true, user: { premiumTier: "sakura" } }), false);
  assert.equal(hasTier2Access({ isAdmin: false, isPremium: true, user: { premiumTier: "peony" } }), true);
  assert.equal(hasPersonalStreamAccess({ isAdmin: false, isPremium: true, user: { premiumTier: "sakura" } }), false);
  assert.equal(hasPersonalStreamAccess({ isAdmin: false, isPremium: true, user: { premiumTier: "peony" } }), false);
  assert.equal(hasPersonalStreamAccess({ isAdmin: false, isPremium: true, user: { premiumTier: "lotus" } }), true);
  assert.equal(hasPersonalStreamAccess({ isAdmin: true, isPremium: false, user: null }), true);
});

test("seasonal visualizers are Tier 0 (free for everyone in default placement) and holiday theme persists cleanly", (t) => {
  for (const id of ["winterSakura", "garlandLights", "frostAurora"]) {
    assert.equal(getVisualizerStyleTier(id), 0);
    assert.equal(canUseVisualizerStyle(id, 0), true);
  }

  const storageMap = new Map();
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };

  try {
    applyVisualizerConfig({ placement: "backdrop", style: "winterSakura", intensity: 1.05 });
    // Free users get seasonal style in center placement; Blossom Tier 1+ gets full chosen placement
    assert.deepEqual(getEffectiveVisualizerConfig(0), { placement: "center", style: "winterSakura", intensity: 1.05 });
    assert.deepEqual(getEffectiveVisualizerConfig(1), { placement: "backdrop", style: "winterSakura", intensity: 1.05 });

    // Holiday mode, garland & timer style normalization + persistence
    assert.equal(normalizeHolidayMode(null), "on");
    assert.equal(normalizeHolidayMode("off"), "off");
    assert.equal(normalizeHolidayGarland("invalid"), "drops");
    assert.equal(normalizeHolidayGarland("pine"), "pine");
    assert.equal(HOLIDAY_GARLANDS.length, 4);
    assert.equal(getHolidayMode(), "on");
    assert.equal(getHolidayGarland(), "drops");

    assert.equal(HOLIDAY_TIMER_STYLES.length, 3);
    assert.deepEqual(HOLIDAY_TIMER_STYLES.map((s) => s.id), ["bridge", "classic", "divergence"]);
    assert.equal(normalizeHolidayTimerStyle("invalid"), "bridge");
    assert.equal(normalizeHolidayTimerStyle("classic"), "classic");
    assert.equal(normalizeHolidayTimerStyle("divergence"), "divergence");
    assert.equal(getHolidayTimerStyle(), "bridge");

    const events = [];
    const unsub = onThemeChange((info) => events.push(info));
    try {
      assert.equal(toggleQuickHolidayMode(), "off");
      assert.equal(getHolidayMode(), "off");
      assert.equal(toggleQuickHolidayMode(), "on");
      assert.equal(applyHolidayGarland("pine"), "pine");
      assert.equal(getHolidayGarland(), "pine");
      assert.equal(applyHolidayGarland("pine"), "pine"); // no duplicate event
      assert.equal(applyHolidayTimerStyle("divergence"), "divergence");
      assert.equal(getHolidayTimerStyle(), "divergence");
      assert.equal(applyHolidayTimerStyle("divergence"), "divergence"); // no duplicate event
      assert.equal(applyHolidayTimerStyle("bridge"), "bridge");
      assert.deepEqual(
        events.map((e) => e.changed),
        ["holidayMode", "holidayMode", "holidayGarland", "holidayTimerStyle", "holidayTimerStyle"],
      );
    } finally {
      unsub();
    }

    // Countdown formatting: full-year progress before New Year vs Jan 1–7 celebration
    const dec = formatHolidayCountdown(new Date(2026, 11, 14, 22, 50, 5));
    assert.equal(dec.isCelebration, false);
    assert.equal(dec.year, 2026);
    assert.equal(dec.targetYear, 2027);
    assert.equal(dec.days, "17");
    assert.equal(dec.hours, "01");
    assert.equal(dec.minutes, "09");
    assert.equal(dec.seconds, "55");
    assert.ok(dec.progress01 > 0.94 && dec.progress01 < 0.97, `Expected full-year progress ~95.3%, got ${dec.progress01}`);
    assert.match(dec.pctText, /^95\.\d%$/);

    const midYear = formatHolidayCountdown(new Date(2026, 6, 2, 12, 0, 0));
    assert.equal(midYear.isCelebration, false);
    assert.ok(midYear.progress01 > 0.49 && midYear.progress01 < 0.51);
    assert.equal(midYear.days.length, 3);

    const jan = formatHolidayCountdown(new Date(2027, 0, 2, 12, 0, 0));
    assert.equal(jan.isCelebration, true);
    assert.equal(jan.progress01, 1);
    assert.equal(jan.fullText, "З Новим 2027 роком!");

    // Custom target date, presets, enabled toggle, and celebration preview formatting
    assert.equal(HOLIDAY_TIMER_PRESETS.length, 6);
    assert.equal(normalizeHolidayTimerPreset("christmas"), "christmas");
    assert.equal(normalizeHolidayTimerPreset("bad"), "new_year");
    assert.equal(getHolidayTimerPresetMeta("new_year").label, "Новий рік");

    // Annual Christmas preset: Dec 15 counts down 10 days to Dec 25; Dec 25 celebrates
    const xmasWait = formatHolidayCountdown(new Date(2026, 11, 15, 0, 0, 0), { preset: "christmas" });
    assert.equal(xmasWait.isCelebration, false);
    assert.equal(xmasWait.days, "10");
    assert.equal(xmasWait.bridgeRight, "Різдво");
    assert.equal(xmasWait.eyebrow, "ДО РІЗДВА");

    const xmasDay = formatHolidayCountdown(new Date(2026, 11, 25, 12, 0, 0), { preset: "christmas" });
    assert.equal(xmasDay.isCelebration, true);
    assert.equal(xmasDay.celebrationHeading, "З Різдвом Христовим!");

    // Forced celebration preview for Spring Sakura preset works on any date
    const springPreview = formatHolidayCountdown(
      new Date(2026, 11, 15, 0, 0, 0),
      { preset: "spring_sakura" },
      { forceCelebration: true },
    );
    assert.equal(springPreview.isCelebration, true);
    assert.equal(springPreview.celebrationHeading, "З весною та цвітінням сакури!");

    const customTarget = new Date(2026, 11, 25, 0, 0, 0).getTime();
    const customStart = new Date(2026, 11, 15, 0, 0, 0).getTime();
    const normCfg = normalizeHolidayTimerConfig({
      enabled: false,
      style: "divergence",
      preset: "custom",
      targetAt: customTarget,
      startedAt: customStart,
      targetLabel: "  Різдво  ",
      celebrationText: "  З Різдвом Христовим! ",
      autoSchedule: true,
      autoLeadDays: 14,
      autoPresets: ["christmas", "new_year", "christmas"],
    });
    assert.deepEqual(normCfg, {
      enabled: false,
      style: "divergence",
      preset: "custom",
      targetAt: customTarget,
      startedAt: customStart,
      targetLabel: "Різдво",
      celebrationText: "З Різдвом Христовим!",
      autoSchedule: true,
      autoLeadDays: 14,
      autoPresets: ["christmas", "new_year"],
    });
    applyHolidayTimerConfig(normCfg);
    assert.deepEqual(getHolidayTimerConfig(), normCfg);
    // Changing style alone preserves enabled, preset, custom target date, labels, and auto-schedule
    applyHolidayTimerStyle("classic");
    assert.equal(getHolidayTimerConfig().style, "classic");
    assert.equal(getHolidayTimerConfig().enabled, false);
    assert.equal(getHolidayTimerConfig().preset, "custom");
    assert.equal(getHolidayTimerConfig().targetLabel, "Різдво");
    assert.equal(getHolidayTimerConfig().autoLeadDays, 14);
    assert.deepEqual(getHolidayTimerConfig().autoPresets, ["christmas", "new_year"]);

    // Auto-schedule resolution:
    // 1) Dormant 10 days before Dec 25 when leadDays=7 -> hidden, nextScheduled = Christmas waking Dec 18
    const autoDormant = resolveEffectiveHolidayTimer(new Date(2026, 11, 15, 12, 0, 0), {
      enabled: false,
      autoSchedule: true,
      autoLeadDays: 7,
      autoPresets: ["christmas", "new_year"],
    });
    assert.equal(autoDormant.visible, false);
    assert.equal(autoDormant.autoActivated, false);
    assert.equal(autoDormant.nextScheduled?.presetId, "christmas");
    assert.equal(autoDormant.nextScheduled?.startsAtMs, new Date(2026, 11, 18, 0, 0, 0).getTime());

    // 2) Auto-activates Dec 19 (6 days before Christmas) even though enabled=false
    const autoWait = resolveEffectiveHolidayTimer(new Date(2026, 11, 19, 12, 0, 0), {
      enabled: false,
      autoSchedule: true,
      autoLeadDays: 7,
      autoPresets: ["christmas", "new_year"],
    });
    assert.equal(autoWait.visible, true);
    assert.equal(autoWait.autoActivated, true);
    assert.equal(autoWait.activePreset, "christmas");
    assert.equal(autoWait.effectiveConfig.preset, "christmas");

    // 3) Dec 25 prioritizes Christmas celebration over New Year countdown
    const autoXmasDay = resolveEffectiveHolidayTimer(new Date(2026, 11, 25, 10, 0, 0), {
      enabled: false,
      autoSchedule: true,
      autoLeadDays: 7,
      autoPresets: ["new_year", "christmas"],
    });
    assert.equal(autoXmasDay.visible, true);
    assert.equal(autoXmasDay.activePreset, "christmas");

    // 4) Explicitly enabled custom event is never hijacked by auto-schedule
    const autoCustomKeep = resolveEffectiveHolidayTimer(new Date(2026, 11, 20, 12, 0, 0), {
      enabled: true,
      preset: "custom",
      targetAt: customTarget,
      autoSchedule: true,
      autoLeadDays: 7,
      autoPresets: ["christmas", "new_year"],
    });
    assert.equal(autoCustomKeep.autoActivated, false);
    assert.equal(autoCustomKeep.activePreset, "custom");

    // 5) With autoSchedule=false and enabled=false, timer stays off even inside holiday window
    const autoDisabled = resolveEffectiveHolidayTimer(new Date(2026, 11, 20, 12, 0, 0), {
      enabled: false,
      autoSchedule: false,
      autoLeadDays: 7,
      autoPresets: ["christmas", "new_year"],
    });
    assert.equal(autoDisabled.visible, false);
    assert.equal(autoDisabled.nextScheduled, null);

    const customHalfway = formatHolidayCountdown(new Date(2026, 11, 20, 0, 0, 0), normCfg);
    assert.equal(customHalfway.isCelebration, false);
    assert.equal(customHalfway.days, "05");
    assert.equal(customHalfway.bridgeLeft, "15.12");
    assert.equal(customHalfway.bridgeRight, "Різдво");
    assert.equal(customHalfway.eyebrow, "Різдво");
    assert.ok(Math.abs(customHalfway.progress01 - 0.5) < 0.01);

    const customReached = formatHolidayCountdown(new Date(2026, 11, 25, 0, 0, 5), normCfg);
    assert.equal(customReached.isCelebration, true);
    assert.equal(customReached.progress01, 1);
    assert.equal(customReached.celebrationHeading, "З Різдвом Христовим!");

    // Reset back to default auto New Year config
    applyHolidayTimerConfig(DEFAULT_HOLIDAY_TIMER_CONFIG);
    assert.deepEqual(getHolidayTimerConfig(), DEFAULT_HOLIDAY_TIMER_CONFIG);

    // createHolidayCountdownEl sets --ht-progress synchronously and reuses the live element across titlebar re-renders
    const prevDoc = globalThis.document;
    const styleProps = new Map();
    const attrs = new Map();
    const fakeEl = {
      className: "",
      dataset: {},
      hidden: false,
      title: "",
      innerHTML: "",
      isConnected: false,
      classList: { add() {}, remove() {}, toggle() {} },
      style: {
        setProperty: (k, v) => styleProps.set(k, String(v)),
        getPropertyValue: (k) => styleProps.get(k) || "",
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      addEventListener() {},
      querySelectorAll: () => [],
    };
    globalThis.document = {
      hidden: true,
      documentElement: { dataset: {} },
      createElement: () => fakeEl,
    };
    try {
      // On Dec 20 the automatic Christmas countdown overrides the default New Year preset.
      const now = new Date(2026, 11, 20, 12);
      t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
      const { effectiveConfig } = resolveEffectiveHolidayTimer(now);
      assert.equal(effectiveConfig.preset, "christmas");
      const expectedProgress = formatHolidayCountdown(now, effectiveConfig).progress01.toFixed(4);
      const first = createHolidayCountdownEl();
      assert.equal(styleProps.get("--ht-progress"), expectedProgress);
      // Simulate repeated renderTitleBar() call
      const second = createHolidayCountdownEl();
      assert.equal(second, first);
      assert.equal(styleProps.get("--ht-progress"), expectedProgress);
    } finally {
      globalThis.document = prevDoc;
    }
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test("visualizer 2-tier split gates styles between Tier 1 (Sakura) and Tier 2 (Peony)", () => {
  assert.equal(getVisualizerStyleTier("bars"), 1);
  assert.equal(getVisualizerStyleTier("horizon"), 1);
  assert.equal(getVisualizerStyleTier("prisms"), 1);
  assert.equal(getVisualizerStyleTier("silk"), 2);
  assert.equal(getVisualizerStyleTier("sakura"), 2);
  assert.equal(getVisualizerStyleTier("constellation"), 2);

  assert.equal(canUseVisualizerStyle("prisms", 1), true);
  assert.equal(canUseVisualizerStyle("silk", 1), false);
  assert.equal(canUseVisualizerStyle("silk", 2), true);

  const mem = new Map();
  const prevLS = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  try {
    applyVisualizerConfig({ placement: "backdrop", style: "silk", intensity: 0.75 });
    // Tier 0 gets full default
    assert.deepEqual(getEffectiveVisualizerConfig(0), DEFAULT_VISUALIZER_CONFIG);
    // Tier 1 keeps custom placement & intensity, falls back Tier-2 style to bars
    assert.deepEqual(getEffectiveVisualizerConfig(1), { placement: "backdrop", style: "bars", intensity: 0.75 });
    // Tier 2 gets full config
    assert.deepEqual(getEffectiveVisualizerConfig(2), { placement: "backdrop", style: "silk", intensity: 0.75 });
  } finally {
    globalThis.localStorage = prevLS;
  }
});

test("custom accent hue normalization, hex/OKLCH conversion, and premium access gating", () => {
  assert.equal(normalizeAccentHue(355), "355");
  assert.equal(normalizeAccentHue(360), "0");
  assert.equal(normalizeAccentHue(-10), "350");
  assert.equal(normalizeAccentHue("not-a-number"), DEFAULT_ACCENT_HUE);

  assert.equal(isPresetAccentHue("355"), true);
  assert.equal(isPresetAccentHue("245"), true);
  assert.equal(isPresetAccentHue("123"), false);

  assert.equal(hexToOklchHue("#808080"), null);
  assert.equal(hexToOklchHue("#ffffff"), null);
  const sampleHex = oklchHueToHex(123);
  assert.match(sampleHex, /^#[0-9a-f]{6}$/);
  const roundTripped = Number(hexToOklchHue(sampleHex));
  assert.ok(Math.abs(roundTripped - 123) <= 3, `Expected hue ~123, got ${roundTripped}`);

  const mem = new Map();
  const prevLS = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  try {
    // Non-premium cannot set custom hue, only presets
    assert.equal(applyAccentHue("123", { allowCustom: false }), false);
    assert.equal(applyAccentHue("245", { allowCustom: false }), true);
    assert.equal(getAccentHue({ allowCustom: false }), "245");

    // Premium (Tier 1+) can set any custom hue
    assert.equal(applyAccentHue("123", { allowCustom: true }), true);
    assert.equal(getAccentHue({ allowCustom: true }), "123");

    // If premium expires, effective hue falls back to default Sakura, and restores when premium returns
    assert.equal(enforceAccentHueAccess(false), DEFAULT_ACCENT_HUE);
    assert.equal(getAccentHue({ allowCustom: false }), DEFAULT_ACCENT_HUE);
    assert.equal(enforceAccentHueAccess(true), "123");
    assert.equal(getAccentHue({ allowCustom: true }), "123");
  } finally {
    globalThis.localStorage = prevLS;
  }
});

test("personal stream channel registry, playlist queue building, and navigation helpers", () => {
  assert.ok(STREAM_CHANNELS.some((ch) => ch.id === "live" && ch.minTierRank === 0));
  assert.ok(STREAM_CHANNELS.some((ch) => ch.id === "covers" && ch.comingSoon === true));
  assert.ok(STREAM_CHANNELS.some((ch) => ch.id === "personal" && ch.minTierRank === 3 && ch.icon === "headphones"));

  const tracks = [
    { id: "t1", title: "One", playable: true, audioUrl: "/audio/track/t1" },
    { id: "t2", title: "Banned", playable: true, audioUrl: "/audio/track/t2", isBanned: true },
    { id: "t3", title: "NoAudio", playable: false, audioUrl: null },
    { id: "t4", title: "Two", playable: true, audioUrl: "/audio/track/t4" },
    { id: "t5", title: "Three", playable: true, audioUrl: "/audio/track/t5" },
  ];

  assert.equal(isTrackPlayableForPersonal(tracks[0]), true);
  assert.equal(isTrackPlayableForPersonal(tracks[1]), false);
  assert.equal(isTrackPlayableForPersonal(tracks[2]), false);

  const seq = buildPersonalQueueFromPlaylist({ tracks }, { startTrackId: "t4", shuffle: false });
  assert.deepEqual(seq.tracks.map((tr) => tr.id), ["t1", "t4", "t5"]);
  assert.equal(seq.currentIndex, 1);

  const shuf = buildPersonalQueueFromPlaylist({ tracks }, { startTrackId: "t5", shuffle: true, rng: () => 0 });
  assert.equal(shuf.tracks[0].id, "t5");
  assert.equal(shuf.currentIndex, 0);
  assert.equal(shuf.tracks.length, 3);

  const single = buildPersonalQueueFromTrack(tracks[3], tracks);
  assert.deepEqual(single.tracks.map((tr) => tr.id), ["t1", "t4", "t5"]);
  assert.equal(single.currentIndex, 1);

  const singleOnly = buildPersonalQueueFromTrack(tracks[3]);
  assert.deepEqual(singleOnly.tracks.map((tr) => tr.id), ["t4"]);
  assert.equal(singleOnly.currentIndex, 0);

  // Promote-to-front preserves existing queue and deduplicates
  const promotedNew = promoteTrackToFrontOfPersonalQueue([tracks[0], tracks[3]], tracks[4]);
  assert.deepEqual(promotedNew.tracks.map((tr) => tr.id), ["t5", "t1", "t4"]);
  assert.equal(promotedNew.currentIndex, 0);

  const promotedExisting = promoteTrackToFrontOfPersonalQueue([tracks[0], tracks[3], tracks[4]], tracks[3]);
  assert.deepEqual(promotedExisting.tracks.map((tr) => tr.id), ["t4", "t1", "t5"]);
  assert.equal(promotedExisting.currentIndex, 0);

  const promotedEmpty = promoteTrackToFrontOfPersonalQueue([], tracks[0]);
  assert.deepEqual(promotedEmpty.tracks.map((tr) => tr.id), ["t1"]);
  assert.equal(promotedEmpty.currentIndex, 0);

  const promotedInvalid = promoteTrackToFrontOfPersonalQueue([tracks[0]], tracks[1]);
  assert.equal(promotedInvalid.currentIndex, -1);
  assert.deepEqual(promotedInvalid.tracks.map((tr) => tr.id), ["t1"]);

  // Next / prev / repeat / remove
  assert.equal(resolveNextPersonalIndex(seq.tracks, 2, { repeat: "all" }), 0);
  assert.equal(resolveNextPersonalIndex(seq.tracks, 2, { repeat: "off", manual: false }), -1);
  assert.equal(resolveNextPersonalIndex(seq.tracks, 1, { repeat: "one", manual: false }), 1);
  assert.equal(resolveNextPersonalIndex(seq.tracks, 1, { repeat: "one", manual: true }), 2);
  assert.equal(resolvePrevPersonalIndex(seq.tracks, 0, { repeat: "all" }), 2);
  assert.equal(resolvePrevPersonalIndex(seq.tracks, 0, { repeat: "off" }), 0);

  assert.equal(cycleRepeatMode("all"), "one");
  assert.equal(cycleRepeatMode("one"), "off");
  assert.equal(cycleRepeatMode("off"), "all");

  const removedBefore = removePersonalTrackAt(seq.tracks, 1, 0);
  assert.deepEqual(removedBefore.tracks.map((tr) => tr.id), ["t4", "t5"]);
  assert.equal(removedBefore.currentIndex, 0);
  assert.equal(removedBefore.removedCurrent, false);

  const removedCurrent = removePersonalTrackAt(seq.tracks, 1, 1);
  assert.deepEqual(removedCurrent.tracks.map((tr) => tr.id), ["t1", "t5"]);
  assert.equal(removedCurrent.currentIndex, 1);
  assert.equal(removedCurrent.removedCurrent, true);
});

test("achievement-logic: status, progress, tiers, formatting, filtering, and summary", () => {
  assert.deepEqual(ACHIEVEMENT_RARITIES, ["common", "rare", "epic", "legendary"]);
  assert.equal(normalizeRarity("EPIC"), "epic");
  assert.equal(normalizeRarity("unknown"), "common");
  assert.equal(toRomanTier(0), "0");
  assert.equal(toRomanTier(1), "I");
  assert.equal(toRomanTier(3), "III");
  assert.equal(toRomanTier(12), "12");

  // Status resolution across unlocked, in_progress, locked, secret
  assert.equal(resolveAchievementStatus({ unlockedAt: 1700000000000, progress: 0, target: 10 }), "unlocked");
  assert.equal(resolveAchievementStatus({ progress: 50, target: 50, maxTier: 1 }), "unlocked");
  assert.equal(resolveAchievementStatus({ progress: 64, target: 100, tier: 2, maxTier: 3 }), "in_progress");
  assert.equal(resolveAchievementStatus({ progress: 0, target: 5, maxTier: 1 }), "locked");
  assert.equal(resolveAchievementStatus({ isSecret: true, progress: 0, target: 1 }), "secret");
  assert.equal(resolveAchievementStatus({ isSecret: true, unlockedAt: 1700000000000 }), "unlocked");

  // Progress clamping & edge cases
  assert.deepEqual(computeAchievementProgress({ progress: 64, target: 100 }), { current: 64, target: 100, pct: 64 });
  assert.deepEqual(computeAchievementProgress({ progress: -5, target: 10 }), { current: 0, target: 10, pct: 0 });
  assert.deepEqual(computeAchievementProgress({ progress: 150, target: 100, status: "in_progress" }), { current: 100, target: 100, pct: 100 });
  assert.deepEqual(computeAchievementProgress({ progress: 0, target: 0, unlockedAt: 1700000000000 }), { current: 1, target: 1, pct: 100 });
  assert.deepEqual(computeAchievementProgress({ progress: 5, target: 10, isSecret: true }), { current: 0, target: 10, pct: 0 });

  // Tier info, 5-tier materials (Bronze -> Silver -> Gold -> Ruby -> Diamond), and SVG URL detection
  assert.deepEqual(ACHIEVEMENT_TIER_MATERIALS, ["none", "bronze", "silver", "gold", "ruby", "diamond"]);
  assert.equal(getTierMaterial(0), "none");
  assert.equal(getTierMaterial(1), "bronze");
  assert.equal(getTierMaterial(2), "silver");
  assert.equal(getTierMaterial(3), "gold");
  assert.equal(getTierMaterial(4), "ruby");
  assert.equal(getTierMaterial(5), "diamond");
  assert.equal(getTierMaterial(9), "diamond");

  assert.equal(isImageIconUrl("/media/abc-123"), true);
  assert.equal(isImageIconUrl("data:image/svg+xml;base64,PHN2Zz4="), true);
  assert.equal(isImageIconUrl("icon:trophy"), false);
  assert.equal(isImageIconUrl("🏆"), false);

  assert.deepEqual(resolveAchievementTierInfo({ tier: 4, maxTier: 5, progress: 50, target: 100 }), {
    isTiered: true,
    tier: 4,
    maxTier: 5,
    tierMaterial: "ruby",
    cornerBadge: "IV",
    isMaxTier: false,
  });
  assert.deepEqual(resolveAchievementTierInfo({ tier: 5, maxTier: 5, unlockedAt: 1700000000000 }), {
    isTiered: true,
    tier: 5,
    maxTier: 5,
    tierMaterial: "diamond",
    cornerBadge: "V",
    isMaxTier: true,
  });
  assert.deepEqual(resolveAchievementTierInfo({ tier: 0, maxTier: 3, progress: 0, target: 10 }), {
    isTiered: true,
    tier: 0,
    maxTier: 3,
    tierMaterial: "none",
    cornerBadge: "0",
    isMaxTier: false,
  });
  assert.deepEqual(resolveAchievementTierInfo({ maxTier: 1, unlockedAt: 1700000000000 }), {
    isTiered: false,
    tier: 1,
    maxTier: 1,
    tierMaterial: "onetime",
    cornerBadge: "★",
    isMaxTier: true,
  });
  assert.equal(resolveAchievementTierInfo({ isSecret: true, maxTier: 1 }).cornerBadge, "?");

  // Owners % and date formatting
  assert.equal(formatOwnersPct(null), "");
  assert.equal(formatOwnersPct(0.04), "<0.1%");
  assert.equal(formatOwnersPct(12.44), "12.4%");
  assert.equal(formatOwnersPct(48.0), "48%");
  assert.equal(formatUnlockedDate(null), "");
  assert.ok(formatUnlockedDate(Date.UTC(2026, 11, 12)).includes("2026"));

  // Filtering, sorting, and summary
  const sample = [
    { id: "sec", title: "", rarity: "legendary", isSecret: true, progress: 0, target: 1, rewardPetals: 50 },
    { id: "lck", title: "Locked", rarity: "rare", progress: 0, target: 5, rewardPetals: 20 },
    { id: "prog-lo", title: "Low", rarity: "common", progress: 20, target: 100, tier: 1, maxTier: 3, rewardPetals: 10 },
    { id: "prog-hi", title: "High", rarity: "epic", progress: 80, target: 100, tier: 2, maxTier: 3, rewardPetals: 40 },
    { id: "un-old", title: "Old", rarity: "common", unlockedAt: 1700000000000, progress: 1, target: 1, rewardPetals: 15 },
    { id: "un-new", title: "New", rarity: "epic", unlockedAt: 1710000000000, progress: 50, target: 50, tier: 3, maxTier: 3, rewardPetals: 25 },
  ];

  const sortedAll = filterAndSortAchievements(sample);
  assert.deepEqual(
    sortedAll.map((a) => a.id),
    ["un-new", "un-old", "prog-hi", "prog-lo", "lck", "sec"],
  );
  assert.deepEqual(
    filterAndSortAchievements(sample, { status: "locked" }).map((a) => a.id),
    ["lck", "sec"],
  );
  assert.deepEqual(
    filterAndSortAchievements(sample, { status: "unlocked" }).map((a) => a.id),
    ["un-new", "un-old"],
  );

  // Idempotency of normalization
  const once = normalizeAchievementItem(sample[5]);
  assert.deepEqual(normalizeAchievementItem(once), once);

  const summary = summarizeAchievements(sample);
  assert.deepEqual(summary, {
    total: 6,
    unlocked: 2,
    inProgress: 2,
    locked: 1,
    secret: 1,
    pct: 33,
    earnedPetals: 40,
    totalPetals: 160,
  });
});

test("night mode 3-phase availability warns in transition hours and blocks loud tracks in deep night", () => {
  const calmTrack = { id: "t-calm", title: "Homura", playable: true, mood: "calm", energy: 0.25 };
  const metalTrack = { id: "t-metal", title: "Gurenge", playable: true, mood: "intense", energy: 0.92 };
  const baseRadio = { current: null, queue: [], cooldowns: {}, animeCooldowns: {} };

  assert.equal(formatMoodMeta("calm").label, "Спокійний");
  assert.equal(formatMoodMeta("intense").label, "Хардкор");

  // Day: no restrictions
  const dayNight = { enabled: true, isNight: false, phase: "day", restrictedMoods: ["energetic", "intense"] };
  assert.equal(getTrackNightStatus(metalTrack, dayNight).status, "ok");
  assert.equal(getTrackAvailability(metalTrack, { ...baseRadio, nightMode: dayNight }).canOrder, true);

  // Transition start (23:00-00:00): calm ok, intense allowed with soft warning
  const transStart = { enabled: true, isNight: true, phase: "transition_start", restrictedMoods: ["energetic", "intense"], deepNightUntil: "06:00" };
  assert.equal(getTrackNightStatus(calmTrack, transStart).status, "ok");
  const warnAvail = getTrackAvailability(metalTrack, { ...baseRadio, nightMode: transStart });
  assert.equal(warnAvail.canOrder, true);
  assert.equal(warnAvail.nightWarn, true);
  assert.equal(warnAvail.nightPhase, "transition_start");

  // Deep night (00:00-06:00): calm ok, intense blocked with humorous message
  const deepNight = { enabled: true, isNight: true, phase: "deep_night", restrictedMoods: ["energetic", "intense"], deepNightUntil: "06:00" };
  assert.equal(getTrackAvailability(calmTrack, { ...baseRadio, nightMode: deepNight }).canOrder, true);
  const blockedAvail = getTrackAvailability(metalTrack, { ...baseRadio, nightMode: deepNight });
  assert.equal(blockedAvail.canOrder, false);
  assert.equal(blockedAvail.status, "nightBlocked");
  assert.ok(blockedAvail.nightMessage.length > 10);

  // Transition end (06:00-07:00): intense allowed with morning warning
  const transEnd = { enabled: true, isNight: true, phase: "transition_end", restrictedMoods: ["energetic", "intense"], nightEnd: "07:00" };
  const morningWarn = getTrackAvailability(metalTrack, { ...baseRadio, nightMode: transEnd });
  assert.equal(morningWarn.canOrder, true);
  assert.equal(morningWarn.nightWarn, true);
  assert.equal(morningWarn.nightPhase, "transition_end");
});

test("hikka watchlist logic formats modes, statuses, resume copy, and explicit rule submission", () => {
  assert.equal(normalizeHikkaWatchlistMode("ALWAYS"), "always");
  assert.equal(normalizeHikkaWatchlistMode("never"), "never");
  assert.equal(normalizeHikkaWatchlistMode("unknown"), "ask");
  assert.equal(normalizeHikkaPromptStyle("FULL"), "full");
  assert.equal(normalizeHikkaPromptStyle("compact"), "compact");
  assert.equal(normalizeHikkaPromptStyle("other"), "compact");
  assert.equal(getHikkaWatchlistModeMeta("always").label, "Завжди додавати");
  assert.equal(formatHikkaWatchStatusLabel("completed"), "Переглянуто");
  assert.equal(formatHikkaWatchStatusLabel("on_hold"), "Відкладено");
  assert.equal(formatHikkaWatchStatusLabel("dropped"), "Кинуто");

  assert.equal(formatHikkaEpisodesProgress({ episodes: 4 }, { episodes: 28 }), "4 / 28 еп.");
  assert.equal(formatHikkaEpisodesProgress({ episodes: 3 }, {}), "3 еп.");
  assert.equal(formatHikkaEpisodesProgress({ episodes: 0 }, { episodes: 12 }), "0 / 12 еп.");

  assert.equal(shouldRunHikkaFavoriteHook(null), false);
  assert.equal(shouldRunHikkaFavoriteHook({ hasHikka: false, hikkaWatchlistMode: "ask" }), false);
  assert.equal(shouldRunHikkaFavoriteHook({ hasHikka: true, hikkaWatchlistMode: "never" }), false);
  assert.equal(shouldRunHikkaFavoriteHook({ hasHikka: true, hikkaWatchlistMode: "ask" }), true);
  assert.equal(shouldRunHikkaFavoriteHook({ hasHikka: true, hikkaWatchlistMode: "always" }), true);

  assert.equal(resolveHikkaRuleOnSubmit({ dontAskChecked: false, selectedRule: "always" }), null);
  assert.equal(resolveHikkaRuleOnSubmit({ dontAskChecked: true, selectedRule: "always" }), "always");
  assert.equal(resolveHikkaRuleOnSubmit({ dontAskChecked: true, selectedRule: "never" }), "never");

  const planCopy = buildHikkaWatchlistPromptCopy(
    { action: "prompt_plan", hikkaUsername: "mugiwara", anime: { displayTitle: "Фрірен" } },
    { title: "Yuusha" },
  );
  assert.equal(planCopy.targetStatus, "planned");
  assert.equal(planCopy.primaryLabel, "Запланувати на Hikka");
  assert.equal(planCopy.compactPrimaryLabel, "Запланувати");
  assert.equal(planCopy.compactHeading, "Додати тайтл у «Заплановано»?");
  assert.match(planCopy.promptText, /Заплановано/);

  const resumeDropCopy = buildHikkaWatchlistPromptCopy(
    {
      action: "prompt_resume",
      watchStatus: "dropped",
      watchEntry: { episodes: 5 },
      hikkaUsername: "mugiwara",
      anime: { displayTitle: "Фрірен", episodes: 28 },
    },
    { title: "Yuusha" },
  );
  assert.equal(resumeDropCopy.targetStatus, "watching");
  assert.equal(resumeDropCopy.primaryLabel, "Відновити перегляд");
  assert.equal(resumeDropCopy.compactPrimaryLabel, "Відновити");
  assert.equal(resumeDropCopy.compactHeading, "Відновити кинутий тайтл?");
  assert.equal(resumeDropCopy.statusBadge, "Кинуто · 5 / 28 еп.");
  assert.equal(resumeDropCopy.statusTone, "critical");

  const reauthCopy = buildHikkaWatchlistPromptCopy(
    { action: "reauth", hikkaUsername: "mugiwara" },
    { title: "Yuusha" },
  );
  assert.equal(reauthCopy.mode, "reauth");
  assert.equal(reauthCopy.targetStatus, null);
});


test("profile-logic: banner presets tiering, hue resolution, gender verb, social buttons, heatmap months, and favorites filtering", async () => {
  const {
    COVER_LAYOUT_OPTIONS,
    PROFILE_BANNER_COLLECTIONS,
    PROFILE_BANNER_PRESETS,
    buildProfileSocialButtons,
    filterFavoritesEnhanced,
    formatBannerPosition,
    formatHistoryDayLabel,
    formatLastSeenVerb,
    formatListenDuration,
    formatMemberSince,
    groupBannerPresetsByCollection,
    groupHeatmapByMonths,
    normalizeCoverLayout,
    parseBannerPosition,
    pickRandomAvailableTrack,
    resolveBannerObjectPosition,
    resolveBannerPresetAssetUrl,
    resolveEffectiveProfileHue,
    searchPinnedTrackCandidates,
  } = await import("../../docs/js/core/profile-logic.js");

  assert.equal(PROFILE_BANNER_PRESETS.length, 18);
  assert.equal(PROFILE_BANNER_PRESETS.filter((p) => p.minTierRank === 1).length, 2);
  assert.equal(PROFILE_BANNER_PRESETS.filter((p) => p.minTierRank === 2).length, 3);
  assert.equal(PROFILE_BANNER_PRESETS.filter((p) => p.minTierRank === 3).length, 13);
  for (const preset of PROFILE_BANNER_PRESETS.filter((p) => p.kind === "image")) {
    assert.match(preset.asset, /\.webp$/);
  }
  assert.equal(
    resolveBannerPresetAssetUrl(PROFILE_BANNER_PRESETS.find((p) => p.id === "araki-frieren"), "/SakuraDio"),
    "/SakuraDio/assets/banners/araki-frieren.webp",
  );
  assert.equal(PROFILE_BANNER_COLLECTIONS.length, 3);
  const grouped = groupBannerPresetsByCollection();
  assert.equal(grouped.length, 3);
  const arakiGroup = grouped.find((g) => g.id === "araki-louvre");
  assert.ok(arakiGroup);
  assert.equal(arakiGroup.featured, true);
  assert.equal(arakiGroup.presets.length, 11);

  assert.equal(COVER_LAYOUT_OPTIONS.length, 3);
  assert.equal(normalizeCoverLayout("full"), "full");
  assert.equal(normalizeCoverLayout("classic"), "classic");
  assert.equal(normalizeCoverLayout("weird"), "tall");
  assert.equal(formatBannerPosition(120, -4), "100% 0%");
  assert.deepEqual(parseBannerPosition("center 26%"), { x: 50, y: 26 });
  assert.deepEqual(parseBannerPosition("right top"), { x: 100, y: 0 });
  assert.equal(parseBannerPosition("101% 50%"), null);
  assert.equal(
    resolveBannerObjectPosition({ coverPreset: "araki-frieren", coverPosition: null }),
    "50% 26%",
  );
  assert.equal(
    resolveBannerObjectPosition({ coverPreset: "araki-frieren", coverPosition: "72% 14%" }),
    "72% 14%",
  );
  assert.equal(
    resolveBannerObjectPosition({ cover: "https://example/custom.webp", coverPreset: "araki-frieren", coverPosition: null }),
    "50% 50%",
  );

  assert.equal(resolveEffectiveProfileHue({ isPremium: false, profileAccentHue: 200 }), null);
  assert.equal(resolveEffectiveProfileHue({ premiumTier: "sakura", profileAccentHue: 200 }), 200);
  assert.equal(resolveEffectiveProfileHue({ isAdmin: true, profileAccentHue: 0 }), 0);

  assert.equal(formatLastSeenVerb("male"), "був");
  assert.equal(formatLastSeenVerb("female"), "була");
  assert.equal(formatLastSeenVerb(null), "був(ла)");

  assert.equal(formatListenDuration(45), "");
  assert.equal(formatListenDuration(1500), "25 хв");
  assert.equal(formatListenDuration(7380), "2 год 3 хв");
  assert.match(formatMemberSince(Date.UTC(2025, 2, 15)), /2025$/);

  const nowMs = new Date(2026, 11, 16, 12, 0, 0).getTime();
  assert.match(formatHistoryDayLabel(nowMs, nowMs), /^Сьогодні/);
  assert.match(formatHistoryDayLabel(nowMs - 86_400_000, nowMs), /^Вчора/);

  const socialBtns = buildProfileSocialButtons({
    hasHikka: true,
    hikkaUsername: "sakura_fan",
    socialLinks: { telegram: "@test_tg", discord: "my.discord", anilist: "al_user", mal: "mal_user" },
  });
  assert.deepEqual(
    socialBtns.map((b) => b.id),
    ["hikka", "telegram", "discord", "anilist", "mal"],
  );
  assert.equal(socialBtns[2].action, "copy");
  assert.equal(socialBtns[2].copyValue, "my.discord");

  const months = groupHeatmapByMonths([
    { date: "2026-01-30", total: 1, level: 1 },
    { date: "2026-01-31", total: 2, level: 2 },
    { date: "2026-02-01", total: 0, level: 0 },
  ]);
  assert.equal(months.length, 2);
  assert.equal(months[0].label, "Січ");
  assert.equal(months[0].days.length, 2);
  assert.equal(months[1].label, "Лют");

  const sampleTracks = [
    { id: "t1", title: "Yuusha", artistDisplay: "YOASOBI", animeTitle: "Frieren", type: "OP", mood: "energetic" },
    { id: "t2", title: "Anytime Anywhere", artistDisplay: "milet", animeTitle: "Frieren", type: "ED", mood: "calm" },
  ];
  assert.equal(searchPinnedTrackCandidates(sampleTracks, "milet").length, 1);
  assert.equal(
    filterFavoritesEnhanced(sampleTracks, { type: "ED", mood: "calm", onlyShared: true, myFavoriteIds: new Set(["t2"]) }).length,
    1,
  );
  const picked = pickRandomAvailableTrack(sampleTracks, { queue: [], cooldowns: {} }, nowMs, () => 0.1);
  assert.equal(picked?.id, "t1");

  const { filterAndSortUsers } = await import("../../docs/js/core/stats-logic.js");
  const filteredUsers = filterAndSortUsers(
    [
      { id: "u1", username: "Alpha", ordersCount: 10 },
      { id: "u2", username: "Beta", ordersCount: 5 },
    ],
    { onlyFollowing: true, followingIds: ["u2"] },
  );
  assert.deepEqual(filteredUsers.map((u) => u.id), ["u2"]);
});

test("toast deduplication helpers normalize keys, find active duplicates, and format repeat counts", async () => {
  const { buildToastKey, findDuplicateToastIndex, formatToastRepeatCount } = await import(
    "../../docs/js/components/toast.js"
  );

  assert.equal(buildToastKey("  Ви вже віддали голос.  ", "err"), "err::Ви вже віддали голос.");
  assert.equal(buildToastKey("   ", "err"), "");
  assert.equal(buildToastKey("Готово"), "info::Готово");

  const active = [
    { key: "err::Ви вже віддали голос." },
    { key: "ok::Трек додано" },
  ];
  assert.equal(findDuplicateToastIndex(active, "err::Ви вже віддали голос."), 0);
  assert.equal(findDuplicateToastIndex(active, "info::Ви вже віддали голос."), -1);
  assert.equal(findDuplicateToastIndex(active, ""), -1);

  assert.equal(formatToastRepeatCount(1), "");
  assert.equal(formatToastRepeatCount(2), "×2");
  assert.equal(formatToastRepeatCount(99), "×99");
  assert.equal(formatToastRepeatCount(100), "×99+");
});

test("vote preferences are account-specific and fall back when petals run out", async () => {
  const { resolveBlossomVote, saveVoteMode } = await import("../../docs/js/core/vote-preference.js");
  const previous = globalThis.localStorage;
  const values = new Map();
  globalThis.localStorage = {
    getItem: (key) => values.get(key),
    setItem: (key, value) => values.set(key, value),
  };
  try {
    const user = { id: 1, blossomBalance: 1 };
    assert.equal(resolveBlossomVote(null), false);
    for (const [mode, expected] of [["regular", false], ["blossom", true], ["ask", null], ["unknown", null]]) {
      saveVoteMode(user.id, mode);
      assert.equal(resolveBlossomVote(user), expected);
      assert.equal(resolveBlossomVote({ ...user, blossomBalance: 0 }), false);
      assert.equal(resolveBlossomVote({ ...user, id: 2 }), null);
    }
  } finally {
    globalThis.localStorage = previous;
  }
});

test("order dialog guards rapid double-click confirmations", async () => {
  const { isOrderConfirmGuarded } = await import("../../docs/js/components/order-dialog.js");

  assert.equal(isOrderConfirmGuarded(1000, 1000, 350), true);
  assert.equal(isOrderConfirmGuarded(1000, 1200, 350), true);
  assert.equal(isOrderConfirmGuarded(1000, 1349, 350), true);
  assert.equal(isOrderConfirmGuarded(1000, 1350, 350), false);
  assert.equal(isOrderConfirmGuarded(1000, 2000, 350), false);
});

test("unread chat counter ignores automatic order messages and own messages", () => {
  assert.equal(shouldCountMessageAsUnread({ kind: "text", isMine: false }), true);
  assert.equal(shouldCountMessageAsUnread({ kind: "text", isMine: true }), false);
  assert.equal(shouldCountMessageAsUnread({ kind: "order", isMine: false }), false);
  assert.equal(shouldCountMessageAsUnread({ kind: "order", isMine: true }), false);
  assert.equal(shouldCountMessageAsUnread(null), false);
});

test("notification kind preferences default to enabled and respect per-kind disables", async () => {
  const {
    NOTIFICATION_KIND_OPTIONS,
    filterEnabledNotifications,
    isNotificationKindEnabled,
    normalizeNotificationKindPrefs,
  } = await import("../../docs/js/core/notifications.js");

  const defaults = normalizeNotificationKindPrefs(null);
  assert.equal(Object.keys(defaults).length, NOTIFICATION_KIND_OPTIONS.length);
  for (const opt of NOTIFICATION_KIND_OPTIONS) {
    assert.equal(isNotificationKindEnabled(opt.id, defaults), true);
  }

  const custom = normalizeNotificationKindPrefs({ order_next: false, follow: false });
  assert.equal(isNotificationKindEnabled("order_next", custom), false);
  assert.equal(isNotificationKindEnabled("follow", custom), false);
  assert.equal(isNotificationKindEnabled("order_playing", custom), true);
  assert.equal(isNotificationKindEnabled("unknown_kind", custom), true);

  const filtered = filterEnabledNotifications(
    [
      { id: "1", kind: "order_next", isRead: false },
      { id: "2", kind: "order_playing", isRead: false },
      { id: "3", kind: "follow", isRead: false },
    ],
    custom,
  );
  assert.deepEqual(
    filtered.map((it) => it.id),
    ["2"],
  );
});

test("notification channel preferences normalize legacy flat maps and control local/browser/telegram independently", async () => {
  const {
    NOTIFICATION_KIND_OPTIONS,
    isNotificationKindChannelEnabled,
    isTelegramNotificationsEnabled,
    normalizeNotificationChannelPrefs,
  } = await import("../../docs/js/core/notifications.js");

  const defaults = normalizeNotificationChannelPrefs(null);
  assert.equal(defaults.localEnabled, true);
  assert.equal(defaults.telegramEnabled, true);
  assert.equal(isTelegramNotificationsEnabled(defaults), true);
  for (const opt of NOTIFICATION_KIND_OPTIONS) {
    assert.equal(isNotificationKindChannelEnabled(opt.id, "local", defaults), true);
    assert.equal(isNotificationKindChannelEnabled(opt.id, "browser", defaults), true);
    assert.equal(isNotificationKindChannelEnabled(opt.id, "telegram", defaults), true);
  }

  const legacy = normalizeNotificationChannelPrefs({ order_next: false });
  assert.equal(isNotificationKindChannelEnabled("order_next", "local", legacy), false);
  assert.equal(isNotificationKindChannelEnabled("order_next", "browser", legacy), false);
  assert.equal(isNotificationKindChannelEnabled("order_next", "telegram", legacy), false);
  assert.equal(isNotificationKindChannelEnabled("order_playing", "telegram", legacy), true);

  const custom = normalizeNotificationChannelPrefs({
    localEnabled: true,
    telegramEnabled: false,
    channels: {
      dedication: { local: false, browser: true, telegram: false },
    },
  });
  assert.equal(isTelegramNotificationsEnabled(custom), false);
  assert.equal(isNotificationKindChannelEnabled("dedication", "local", custom), false);
  assert.equal(isNotificationKindChannelEnabled("dedication", "browser", custom), true);
  assert.equal(isNotificationKindChannelEnabled("dedication", "telegram", custom), false);
  assert.equal(isNotificationKindChannelEnabled("follow", "telegram", custom), true);
});

test("notification center helpers deduplicate, cap, count unread, and resolve kind metadata", async () => {
  const {
    countUnreadNotifications,
    getNotificationKindMeta,
    mergeIncomingNotification,
  } = await import("../../docs/js/core/notifications.js");

  assert.equal(getNotificationKindMeta("dedication").emoji, "💌");
  assert.equal(getNotificationKindMeta("order_playing").tone, "accent");
  assert.equal(getNotificationKindMeta("unknown_kind").emoji, "🔔");

  const initial = [
    { id: "n1", isRead: false },
    { id: "n2", isRead: true },
  ];
  assert.equal(countUnreadNotifications(initial), 1);

  const merged = mergeIncomingNotification(initial, { id: "n3", isRead: false }, 2);
  assert.deepEqual(merged.map((x) => x.id), ["n3", "n1"]);

  const deduped = mergeIncomingNotification(initial, { id: "n2", isRead: false }, 5);
  assert.deepEqual(deduped.map((x) => x.id), ["n2", "n1"]);
  assert.equal(countUnreadNotifications(deduped), 2);
});

test("diagnostics only retain page categories, never profile names, identifiers or queries", async () => {
  const { diagnosticPage } = await import("../../docs/js/core/diagnostics.js");
  assert.equal(diagnosticPage("/u/private-name/history?secret=value"), "profile");
  assert.equal(diagnosticPage("/playlists/secret#token"), "playlists");
  assert.equal(diagnosticPage("/catalog?q=anything"), "catalog");
  assert.equal(diagnosticPage("/custom-path"), "radio");
});

test("perf mode defaults to lite on weak hardware but never overrides an explicit choice", async () => {
  const { applyPerfMode, detectLowEndDevice, getPerfMode, getPerfPreference, reduceBlur } = await import("../../docs/js/core/theme.js");
  assert.equal(reduceBlur({ hardwareConcurrency: 4 }), true);
  assert.equal(reduceBlur({ deviceMemory: 4 }), true);
  assert.equal(reduceBlur({ deviceMemory: 8, hardwareConcurrency: 8 }), false);
  assert.equal(reduceBlur({}), false);

  assert.equal(detectLowEndDevice({ hardwareConcurrency: 2 }), true);
  assert.equal(detectLowEndDevice({ hardwareConcurrency: 1, deviceMemory: 8 }), true);
  assert.equal(detectLowEndDevice({ hardwareConcurrency: 8, deviceMemory: 2 }), true);
  assert.equal(detectLowEndDevice({ hardwareConcurrency: 8, deviceMemory: 8 }), false);
  assert.equal(detectLowEndDevice({}), false);
  assert.equal(detectLowEndDevice(null), false);

  const storage = new Map();
  const prevStorage = globalThis.localStorage;
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const setNavigator = (value) =>
    Object.defineProperty(globalThis, "navigator", { value, configurable: true, writable: true });
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  try {
    // Never chosen: auto-detect
    setNavigator({ hardwareConcurrency: 2 });
    assert.equal(getPerfMode(), "lite");
    setNavigator({ hardwareConcurrency: 8, deviceMemory: 8 });
    assert.equal(getPerfMode(), "standard");

    // Startup sync of an auto-detected value must not be persisted as a user choice
    setNavigator({ hardwareConcurrency: 2 });
    applyPerfMode(getPerfMode(), { silent: true, persist: false });
    assert.equal(storage.has("sakuradio:perf-mode"), false);

    // Explicit "standard" on a weak device sticks
    applyPerfMode("standard");
    assert.equal(storage.get("sakuradio:perf-mode"), "standard");
    assert.equal(getPerfMode(), "standard");

    // Explicit "lite" on a strong device sticks
    setNavigator({ hardwareConcurrency: 16, deviceMemory: 16 });
    applyPerfMode("lite");
    assert.equal(getPerfMode(), "lite");
    applyPerfMode("auto");
    assert.equal(getPerfPreference(), "auto");
    assert.equal(getPerfMode(), "standard");
    assert.equal(storage.has("sakuradio:perf-mode"), false);
  } finally {
    globalThis.localStorage = prevStorage;
    if (navDesc) Object.defineProperty(globalThis, "navigator", navDesc);
  }
});

test("sleep timer helpers clamp duration, format time, and ease fade-out", async () => {
  const {
    clampSleepMinutes,
    computeSleepFadeMultiplier,
    formatSleepRemaining,
    getSleepTimerRemainingMs,
    isSleepTimerActive,
  } = await import("../../docs/js/core/sleep-timer-logic.js");

  assert.equal(clampSleepMinutes(15), 15);
  assert.equal(clampSleepMinutes(240), 240);
  assert.equal(clampSleepMinutes(0), null);
  assert.equal(clampSleepMinutes(241), null);
  assert.equal(clampSleepMinutes("abc"), null);
  assert.equal(clampSleepMinutes(12.6), 13);

  assert.equal(isSleepTimerActive({ mode: "off" }), false);
  assert.equal(isSleepTimerActive({ mode: "duration", endsAt: 1000 }), true);
  assert.equal(isSleepTimerActive({ mode: "end_of_track" }), true);

  assert.equal(getSleepTimerRemainingMs({ mode: "duration", endsAt: 5000 }, 2000), 3000);
  assert.equal(getSleepTimerRemainingMs({ mode: "duration", endsAt: 1000 }, 2000), 0);
  assert.equal(getSleepTimerRemainingMs({ mode: "end_of_track", endsAt: 5000 }, 2000), 0);

  assert.equal(computeSleepFadeMultiplier(12_000, 10_000), 1);
  assert.equal(computeSleepFadeMultiplier(10_000, 10_000), 1);
  assert.equal(computeSleepFadeMultiplier(5_000, 10_000), 0.25);
  assert.equal(computeSleepFadeMultiplier(0, 10_000), 0);

  assert.equal(formatSleepRemaining(0), "00:00");
  assert.equal(formatSleepRemaining(61_000), "01:01");
  assert.equal(formatSleepRemaining(3_661_000), "1:01:01");
});

test("chat reactions palette has 18 unique emojis and formats tooltips cleanly", async () => {
  const { CHAT_REACTION_EMOJIS, formatReactionTooltip } = await import("../../docs/js/core/chat-logic.js");

  assert.equal(CHAT_REACTION_EMOJIS.length, 18);
  assert.equal(new Set(CHAT_REACTION_EMOJIS).size, 18);
  assert.equal(
    formatReactionTooltip({ emoji: "🌸", count: 2, isMine: true, nicks: ["Aoi", "Kuro"] }),
    "🌸 Aoi, Kuro",
  );
  assert.equal(
    formatReactionTooltip({ emoji: "🔥", count: 5, isMine: false, nicks: ["Aoi", "Kuro"] }),
    "🔥 Aoi, Kuro та ще 3",
  );
});


test("catalog changes preserve order, nested tracks and untouched groups", async () => {
  const { mergeCatalogChanges } = await import("../../docs/js/core/catalog-sync.js");
  const base = { catalogVersion: 1, animes: [{ id: 1 }, { id: 2 }], artists: [{ id: 9 }], releases: [] };
  const patch = { updated: [{ id: 2, tracks: [{ id: 8 }] }, { id: 3 }], deleted: [1], order: [3, 2] };
  const delta = { base: 1, catalogVersion: 3, changes: { animes: patch } };
  const next = mergeCatalogChanges(base, delta);
  assert.deepEqual(next.animes, [{ id: 3 }, { id: 2, tracks: [{ id: 8 }] }]);
  assert.equal(next.artists, base.artists);
  assert.equal(base.animes[0].id, 1);
  assert.throws(() => mergeCatalogChanges(next, delta));
  patch.order = [3, 4];
  assert.throws(() => mergeCatalogChanges(base, delta));
});

test("profile-logic: showcase picker aggregation, pluralization, stale pruning, toggle, reorder, and filter/sort", async () => {
  const {
    MAX_SHOWCASE_SLOTS,
    buildShowcaseAnimeChoices,
    filterAndSortShowcaseChoices,
    formatShowcaseTracksCount,
    moveShowcaseSlot,
    normalizeShowcaseSelection,
    toggleShowcaseAnime,
  } = await import("../../docs/js/core/profile-logic.js");

  assert.equal(MAX_SHOWCASE_SLOTS, 3);
  assert.equal(formatShowcaseTracksCount(0), "0 треків");
  assert.equal(formatShowcaseTracksCount(1), "1 трек");
  assert.equal(formatShowcaseTracksCount(2), "2 треки");
  assert.equal(formatShowcaseTracksCount(4), "4 треки");
  assert.equal(formatShowcaseTracksCount(5), "5 треків");
  assert.equal(formatShowcaseTracksCount(11), "11 треків");
  assert.equal(formatShowcaseTracksCount(12), "12 треків");
  assert.equal(formatShowcaseTracksCount(14), "14 треків");
  assert.equal(formatShowcaseTracksCount(20), "20 треків");
  assert.equal(formatShowcaseTracksCount(21), "21 трек");
  assert.equal(formatShowcaseTracksCount(22), "22 треки");

  const favorites = [
    { id: "t1", animeId: "a1", animeTitle: "Пожирач душ", animeOriginalTitle: "Soul Eater", animeTitleJa: "ソウルイーター", animePoster: null, title: "Resonance" },
    { id: "t2", animeId: "a1", animeTitle: "Пожирач душ", animeOriginalTitle: "Soul Eater", animePoster: "poster-se.webp", title: "Paper Moon" },
    { id: "t3", animeId: "a1", animeTitle: "Пожирач душ", animeOriginalTitle: "Soul Eater", animePoster: "poster-se-2.webp", title: "Resonance" },
    { id: "t4", animeId: "a2", animeTitle: "Алдноа.Зеро", animeOriginalTitle: "Aldnoah.Zero", animePoster: "poster-az.webp", title: "heavenly blue" },
    { id: "t5", animeId: "a3", animeTitle: "Безвладдя школи Сенґоку", animeOriginalTitle: "Sengoku Youko", animePoster: null, title: "HIBANA" },
    { id: "t6", animeId: "a4", animeTitle: "91 день", animeOriginalTitle: "91 Days", animePoster: "poster-91.webp", title: "Signal" },
    { id: "t7", animeId: null, animeTitle: "Реліз без аніме", title: "Single" },
    { id: "t8", animeId: "a5", animeTitle: "Заблоковане", title: "Banned", isBanned: true },
  ];

  const choices = buildShowcaseAnimeChoices(favorites);
  assert.equal(choices.length, 4);
  const se = choices.find((c) => c.animeId === "a1");
  assert.equal(se.tracksCount, 3);
  assert.equal(se.animePoster, "poster-se.webp");
  assert.deepEqual(se.trackTitles, ["Resonance", "Paper Moon"]);
  assert.match(se.searchText, /soul eater/);
  assert.match(se.searchText, /ソウルイーター/);
  assert.match(se.searchText, /paper moon/);

  assert.deepEqual(
    normalizeShowcaseSelection(["stale", "a2", "a1", "a2", "a3", "a4"], choices),
    ["a2", "a1", "a3"],
  );
  assert.deepEqual(normalizeShowcaseSelection([" a1 ", "", "a2", "a2"], null, 3), ["a1", "a2"]);

  const base = ["a1", "a2"];
  const added = toggleShowcaseAnime(base, "a3");
  assert.deepEqual(added, { nextIds: ["a1", "a2", "a3"], changed: true, action: "added" });
  assert.deepEqual(base, ["a1", "a2"]);
  const limit = toggleShowcaseAnime(added.nextIds, "a4");
  assert.deepEqual(limit, { nextIds: ["a1", "a2", "a3"], changed: false, action: "limit" });
  const removed = toggleShowcaseAnime(added.nextIds, "a2");
  assert.deepEqual(removed, { nextIds: ["a1", "a3"], changed: true, action: "removed" });

  assert.deepEqual(moveShowcaseSlot(["a1", "a2", "a3"], 0, 2), ["a2", "a3", "a1"]);
  assert.deepEqual(moveShowcaseSlot(["a1", "a2", "a3"], 2, 0), ["a3", "a1", "a2"]);
  assert.deepEqual(moveShowcaseSlot(["a1", "a2"], 1, 1), ["a1", "a2"]);
  assert.deepEqual(moveShowcaseSlot(["a1", "a2"], -1, 1), ["a1", "a2"]);
  assert.deepEqual(moveShowcaseSlot(["a1", "a2"], 0, 5), ["a1", "a2"]);

  assert.deepEqual(
    filterAndSortShowcaseChoices(choices, { query: "пожирач" }).map((c) => c.animeId),
    ["a1"],
  );
  assert.deepEqual(
    filterAndSortShowcaseChoices(choices, { query: "aldnoah" }).map((c) => c.animeId),
    ["a2"],
  );
  assert.deepEqual(
    filterAndSortShowcaseChoices(choices, { query: "ソウルイーター" }).map((c) => c.animeId),
    ["a1"],
  );
  assert.deepEqual(
    filterAndSortShowcaseChoices(choices, { query: "hibana" }).map((c) => c.animeId),
    ["a3"],
  );
  assert.deepEqual(
    filterAndSortShowcaseChoices(choices, { sort: "tracks" }).map((c) => c.animeId),
    ["a1", "a4", "a2", "a3"],
  );
  assert.deepEqual(
    filterAndSortShowcaseChoices(choices, { sort: "title" }).map((c) => c.animeId),
    ["a4", "a2", "a3", "a1"],
  );
  assert.deepEqual(
    filterAndSortShowcaseChoices(choices, { sort: "selected", selectedIds: ["a3", "a2"] }).map((c) => c.animeId),
    ["a3", "a2", "a1", "a4"],
  );
  assert.deepEqual(
    filterAndSortShowcaseChoices([{ animeId: "x", animeTitle: "Custom Title", animeOriginalTitle: "Orig", tracksCount: 1 }], { query: "orig" }).map((c) => c.animeId),
    ["x"],
  );
});

test("router: catalogRoute, parseCatalogAnimeId, artistRoute, and adminRoute handle focus links cleanly", async () => {
  const { adminRoute, artistRoute, catalogRoute, parseCatalogAnimeId } = await import("../../docs/js/core/router.js");

  assert.equal(catalogRoute("Наруто", { animeId: "a1" }), "/catalog?q=%D0%9D%D0%B0%D1%80%D1%83%D1%82%D0%BE&anime=a1");
  assert.equal(catalogRoute("", { animeId: "a1" }), "/catalog?anime=a1");
  assert.equal(catalogRoute("LiSA", { tab: "artists", animeId: "ignored" }), "/catalog?tab=artists&q=LiSA");
  assert.equal(parseCatalogAnimeId("?q=test&anime=a1"), "a1");
  assert.equal(parseCatalogAnimeId("?q=test&anime=%20a2%20"), "a2");
  assert.equal(parseCatalogAnimeId("?q=test"), "");
  assert.equal(parseCatalogAnimeId(""), "");
  assert.equal(artistRoute("art-1"), "/artist/art-1");
  assert.equal(adminRoute(), "/admin");
  assert.equal(adminRoute({ animeId: " a1 " }), "/admin?anime=a1");
  assert.equal(adminRoute({ artistId: " art-1 " }), "/admin?artist=art-1");
  assert.equal(adminRoute({ animeId: "a1", artistId: "art-1" }), "/admin?anime=a1");
});

test("ui-prefs: player actions and mobile nav normalization, defaults, and reordering", async () => {
  const {
    DEFAULT_MOBILE_NAV_IDS,
    DEFAULT_PLAYER_ACTIONS,
    MAX_MOBILE_NAV_ITEMS,
    normalizeMobileNavIds,
    normalizePlayerActions,
    reorderListItems,
  } = await import("../../docs/js/core/ui-prefs.js");

  assert.deepEqual(DEFAULT_PLAYER_ACTIONS, ["favorite"]);
  assert.deepEqual(normalizePlayerActions(null), ["favorite"]);
  assert.deepEqual(normalizePlayerActions([]), []);
  assert.deepEqual(normalizePlayerActions(["favorite", "sleepTimer", "favorite", "unknown", 123]), ["favorite", "sleepTimer"]);

  assert.deepEqual(DEFAULT_MOBILE_NAV_IDS, ["radio", "catalog", "chat", "requests"]);
  assert.deepEqual(normalizeMobileNavIds(null), DEFAULT_MOBILE_NAV_IDS);
  assert.deepEqual(normalizeMobileNavIds([]), DEFAULT_MOBILE_NAV_IDS);
  assert.deepEqual(
    normalizeMobileNavIds(["chat", "playlists", "admin", "users", "settings"], { isAdmin: false }),
    ["chat", "playlists", "users", "settings"],
  );
  assert.deepEqual(
    normalizeMobileNavIds(["chat", "playlists", "admin", "users", "settings"], { isAdmin: true }),
    ["chat", "playlists", "admin", "users"],
  );
  assert.equal(normalizeMobileNavIds(["radio", "catalog", "chat", "requests", "users"]).length, MAX_MOBILE_NAV_ITEMS);

  assert.deepEqual(reorderListItems(["a", "b", "c", "d"], 0, 2), ["b", "c", "a", "d"]);
  assert.deepEqual(reorderListItems(["a", "b", "c", "d"], 3, 1), ["a", "d", "b", "c"]);
  assert.deepEqual(reorderListItems(["a", "b"], 1, 1), ["a", "b"]);
  assert.deepEqual(reorderListItems(["a", "b"], -1, 0), ["a", "b"]);
  assert.deepEqual(reorderListItems(["a", "b"], 0, 5), ["a", "b"]);
});

test("catalog-logic: matchesAdminVerificationFilter and filterAdminAnimes filter by track and mood verification", async () => {
  const { filterAdminAnimes, matchesAdminVerificationFilter } = await import("../../docs/js/core/catalog-logic.js");
  const tAuto = { id: "t1", title: "A", verified: false, mood: "calm", moodLocked: false };
  const tVerifiedBoth = { id: "t2", title: "B", verified: true, mood: "energetic", moodLocked: true };
  const tMissingMood = { id: "t3", title: "C", verified: true, mood: null, moodLocked: false };
  const tBanned = { id: "t4", title: "D", verified: false, mood: null, moodLocked: false, isBanned: true };

  assert.equal(matchesAdminVerificationFilter(tBanned, { trackVerified: "unverified" }), false);
  assert.equal(matchesAdminVerificationFilter(tAuto, { trackVerified: "unverified", moodVerified: "auto" }), true);
  assert.equal(matchesAdminVerificationFilter(tAuto, { moodVerified: "verified" }), false);
  assert.equal(matchesAdminVerificationFilter(tVerifiedBoth, { trackVerified: "verified", moodVerified: "verified" }), true);
  assert.equal(matchesAdminVerificationFilter(tMissingMood, { moodVerified: "missing" }), true);
  assert.equal(matchesAdminVerificationFilter(tMissingMood, { moodVerified: "unverified" }), true);

  const animes = [
    { id: "a1", title: "Alpha", tracks: [tAuto] },
    { id: "a2", title: "Beta", tracks: [tVerifiedBoth] },
    { id: "a3", title: "Gamma", tracks: [tMissingMood, tBanned] },
  ];
  assert.deepEqual(
    filterAdminAnimes(animes, "", { trackVerified: "unverified" }).map((x) => x.anime.id),
    ["a1"],
  );
  assert.deepEqual(
    filterAdminAnimes(animes, "", { moodVerified: "unverified" }).map((x) => x.anime.id),
    ["a1", "a3"],
  );
  assert.deepEqual(
    filterAdminAnimes(animes, "", { trackVerified: "verified", moodVerified: "verified" }).map((x) => x.anime.id),
    ["a2"],
  );
});

test("profile-logic: formatPetalTransaction formats all ledger kinds cleanly", async () => {
  const { formatPetalTransaction } = await import("../../docs/js/core/profile-logic.js");

  const hikka = formatPetalTransaction({ kind: "hikka_bonus", delta: 10, note: "Hikka bonus" });
  assert.equal(hikka.title, "Вхід через Hikka");
  assert.equal(hikka.iconKey, "hikka");
  assert.equal(hikka.tone, "earn");
  assert.equal(hikka.deltaLabel, "+10");
  assert.match(hikka.detail, /Hikka/);

  const refNew = formatPetalTransaction({ kind: "referral_newcomer", delta: 10, note: "Referral by SakuraFan" });
  assert.equal(refNew.title, "Реферальний бонус");
  assert.equal(refNew.detail, "За запрошенням від @SakuraFan");

  const refHost = formatPetalTransaction({ kind: "referral_referrer", delta: 10, note: "Referral: NewFriend" });
  assert.equal(refHost.title, "Запрошений друг");
  assert.match(refHost.detail, /@NewFriend/);

  const spend = formatPetalTransaction({ kind: "blossom_spend", delta: -1, note: "Idol" });
  assert.equal(spend.title, "Підсилення голосу (+99)");
  assert.equal(spend.detail, "Трек «Idol»");
  assert.equal(spend.tone, "spend");
  assert.equal(spend.deltaLabel, "−1");

  const refund = formatPetalTransaction({ kind: "blossom_refund", delta: 1, note: "Відкликано заявку" });
  assert.equal(refund.tone, "refund");
  assert.equal(refund.deltaLabel, "+1");

  const ex = formatPetalTransaction({ kind: "premium_exchange", delta: -10, premiumTier: "sakura", premiumDays: 7 });
  assert.equal(ex.title, "Обмін на Blossom");
  assert.equal(ex.detail, "Blossom Sakura · 7 дн.");
  assert.equal(ex.deltaLabel, "−10");

  const corr = formatPetalTransaction({ kind: "track_correction", delta: 1, note: "Виправлення треку «Unravel»" });
  assert.equal(corr.iconKey, "check");
  assert.equal(corr.deltaLabel, "+1");

  const ach = formatPetalTransaction({ kind: "achievement_reward", delta: 4, note: "Досягнення: Меломан" });
  assert.equal(ach.iconKey, "trophy");
  assert.equal(ach.deltaLabel, "+4");

  const promo = formatPetalTransaction({ kind: "promo", delta: 5, note: "SAKURA2026" });
  assert.equal(promo.detail, "Код SAKURA2026");

  const admNeg = formatPetalTransaction({ kind: "admin_blossom", delta: -3, note: "Коригування" });
  assert.equal(admNeg.tone, "spend");
  assert.equal(admNeg.deltaLabel, "−3");
});
