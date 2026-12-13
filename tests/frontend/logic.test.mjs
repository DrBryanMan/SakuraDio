import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  FADE_IN_SEC,
  FADE_OUT_SEC,
  OVERLAP_START_SEC,
  PRELOAD_LEAD_SEC,
  computeFadeInGain,
  computeFadeOutGain,
  evaluateTransitionTick,
  resolveUpcomingTrack,
} from "../../docs/js/core/audio-transition-logic.js";

import {
  ADMIN_ANIME_SORT_OPTIONS,
  ANIME_SORT_OPTIONS,
  ARTIST_SORT_OPTIONS,
  buildArtistCatalogItems,
  buildPaginationSequence,
  computeAnimeSummaryStats,
  computeArtistPageStats,
  filterAdminAnimes,
  filterAdminArtists,
  filterAdminUnbound,
  filterAndSortCatalogAnimes,
  filterFranchiseItems,
  formatAnimeSeasonLabel,
  formatAnimeStatusLabel,
  formatCooldownRemaining,
  formatMediaTypeLabel,
  formatOstBreakdown,
  getAnimeCooldownRemainingSec,
  getAnimeOrderState,
  getAnimeOriginalTitle,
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
  applyPlayerLayout,
  getPlayerLayout,
  normalizePlayerLayout,
  onThemeChange,
} from "../../docs/js/core/theme.js";
import { hasPremiumAccess } from "../../docs/js/core/store.js";
import {
  applyVisualizerConfig,
  buildVisualizerPalette,
  clearVisualizerFavorites,
  createAudioFrameState,
  DEFAULT_VISUALIZER_CONFIG,
  drawVisualizerFrame,
  formatVisualizerComboLabel,
  getEffectiveVisualizerConfig,
  getVisualizerConfig,
  getVisualizerFavorites,
  normalizeVisualizerConfig,
  onVisualizerChange,
  resetVisualizerConfig,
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

test("all 14 visualizer styles render cleanly across all 6 placements (84 combos) without errors", () => {
  assert.equal(VISUALIZER_PLACEMENTS.length, 6);
  assert.equal(VISUALIZER_STYLES.length, 14);
  assert.ok(VISUALIZER_CURATED_PRESETS.length >= 12);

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
