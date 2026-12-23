/** Participant Profile view (/profile and /u/:username):
 *  Hero (classic/tall artistic banners, Blossom avatar rings, bare gender icon, Pinned Track, Level/XP, unified social links, Share Card PNG),
 *  Overview (Annual Monthly Heatmap + Daily Streak, Top-3 Favorite Animes Showcase, Top Tracks/Animes/Artists, Recent Orders + Full History),
 *  Favorites (type/mood/shared filters, total duration, random order),
 *  Playlists (Created / Liked),
 *  Wall & Dedications, Achievements.
 */

import { createPosterEl, fmtRelativeTime, h, icon, tierIcon } from "../core/dom.js";
import { noteAction } from "../core/diagnostics.js";
import { mediaUrl } from "../core/config.js";
import { getBlossomTierMeta, getServerNowMs, store, subscribe } from "../core/store.js";
import { apiRequest, fetchUserPetalTransactions, logoutAccount } from "../core/api.js";
import {
  getTrackAnimeOriginalTitle,
  getTrackAvailability,
  groupAndSortFavorites,
} from "../core/catalog-logic.js";
import {
  buildProfileSocialButtons,
  filterFavoritesEnhanced,
  formatFavoritesDuration,
  formatLastSeenVerb,
  formatListenDuration,
  formatMemberSince,
  formatPetalTransaction,
  formatPetalTransactionDate,
  groupHeatmapByMonths,
  pickRandomAvailableTrack,
  resolveEffectiveProfileHue,
} from "../core/profile-logic.js";
import { getAnimeTitleLang } from "../core/theme.js";
import {
  artistRoute,
  catalogRoute,
  navigate,
  playlistRoute,
  profileHistoryRoute,
  profileRoute,
  routeHref,
} from "../core/router.js";
import {
  createFavoriteArtistButton,
  createFavoriteButton,
  openAuthDialog,
  startHikkaOAuthRedirect,
} from "../components/auth-dialog.js";
import {
  renderAnimeLink,
  renderAnimeTrackCards,
  renderTrackStatusBadge,
  availabilityReason,
  renderMetaLinks,
  tickCooldownBadges,
  typeChipClass,
} from "../components/anime-cards.js";
import { createPreviewButton } from "../core/preview.js";
import { quickOrderTrack } from "../components/order-dialog.js";
import { hikkaIcon } from "../components/hikka-icon.js";
import { openPlaylistFormDialog } from "../components/playlist-picker.js";
import {
  renderAchievementsComingSoon,
  renderAchievementsSection,
} from "../components/achievement-card.js";
import {
  createBannerArtEl,
  createProfileAvatarEl,
  openBannerLightbox,
} from "../components/profile-banners.js";
import { openFluentDialog } from "../components/dialog.js";
import { openFollowsDialog } from "../components/profile-dialogs.js";
import { openShareCardDialog } from "../components/profile-share-card.js";
import { invalidateHovercardCache } from "../components/profile-hovercard.js";
import { showToast } from "../components/toast.js";
import { createSortControl } from "../components/sort-control.js";
import { renderStatsStrip } from "../components/stats-strip.js";
import {
  createPlaylistCardEl,
  LS_PLAYLISTS_VIEW_MODE,
} from "./playlists.js";
import {
  createViewModeSwitcher,
  loadViewMode,
  saveViewMode,
} from "../components/view-mode-switcher.js";

function presenceInfo(user) {
  if (user.presence === "hidden") {
    return { cls: "is-offline", label: "Статус приховано" };
  }
  if (user.presence === "listening") {
    return { cls: "is-listening", label: "Слухає етер" };
  }
  if (user.presence === "online") {
    return { cls: "is-online", label: "Онлайн" };
  }
  const verb = formatLastSeenVerb(user.gender);
  const seen = user.lastSeenAt ? ` · ${verb} ${fmtRelativeTime(user.lastSeenAt)}` : "";
  return { cls: "is-offline", label: `Офлайн${seen}` };
}

function renderSocialBtnGlyph(id) {
  if (id === "hikka") return hikkaIcon("sm");
  if (id === "telegram") return h("span", { class: "social-glyph is-tg", "aria-hidden": "true" }, "✈");
  if (id === "discord") return h("span", { class: "social-glyph is-dc", "aria-hidden": "true" }, "💬");
  if (id === "anilist") return h("span", { class: "social-glyph is-al", "aria-hidden": "true" }, "AL");
  if (id === "mal") return h("span", { class: "social-glyph is-mal", "aria-hidden": "true" }, "MAL");
  return icon("link", "sm");
}

const DEFAULT_XP_WEIGHTS = Object.freeze({
  order: 15,
  vote: 5,
  played: 10,
  listen: 3,
  proposalApproved: 40,
  playlistLikeReceived: 10,
});

function openXpInfoDialog(levelInfo, username = "") {
  const lvl = levelInfo || {};
  const weights = { ...DEFAULT_XP_WEIGHTS, ...(lvl.weights || {}) };
  const breakdown = lvl.breakdown || {};
  const rows = [
    { label: "Замовлення треку в чергу", weight: weights.order, earned: Number(breakdown.orders || 0), ic: "queueAdd" },
    { label: "Голос підтримки за трек", weight: weights.vote, earned: Number(breakdown.votes || 0), ic: "plus" },
    { label: "Замовлення прозвучало в етері", weight: weights.played, earned: Number(breakdown.played || 0), ic: "radio" },
    { label: "Прослуханий трек (плеєр увімкнено)", weight: weights.listen, earned: Number(breakdown.listens || 0), ic: "headphones" },
    { label: "Схвалена заявка на пісню або аніме", weight: weights.proposalApproved, earned: Number(breakdown.proposals || 0), ic: "check" },
    { label: "Лайк іншого слухача на твій плейлист", weight: weights.playlistLikeReceived, earned: Number(breakdown.playlistLikes || 0), ic: "heartFilled" },
  ];
  const curLevel = Number(lvl.level || 1);
  const nextStepXp = 100 + Math.max(0, curLevel - 1) * 60;

  let dlg;
  dlg = openFluentDialog({
    title: "Як нараховується досвід (XP)",
    subtitle: username
      ? `Рівень ${curLevel} · ${lvl.title || "Новачок етеру"} · Усього ${lvl.xp || 0} XP (${username})`
      : "Кожна корисна дія на радіо автоматично додає досвід і піднімає рівень.",
    body: [
      h(
        "div",
        { class: "xp-info-list" },
        ...rows.map((row) =>
          h(
            "div",
            { class: "xp-info-row" },
            h("span", { class: "xp-info-icon", "aria-hidden": "true" }, icon(row.ic, "sm")),
            h("span", { class: "xp-info-label" }, row.label),
            h("span", { class: "badge accent num xp-info-weight" }, `+${row.weight} XP`),
            h("span", { class: "xp-info-earned num", title: "Набрано в цій категорії" }, `${row.earned} XP`),
          ),
        ),
      ),
      h(
        "p",
        { class: "xp-info-formula muted" },
        lvl.isMaxLevel
          ? `Досягнуто максимального рівня (${lvl.maxLevel || curLevel}).`
          : `Для переходу з рівня ${curLevel} на ${curLevel + 1} потрібно ${nextStepXp} XP (формула: 100 + (рівень − 1) × 60 XP).`,
      ),
    ],
    footer: [
      h("button", { type: "button", class: "btn accent", onclick: () => dlg.close() }, "Зрозуміло"),
    ],
  });
}

function renderLevelCard(levelInfo, { onDark = false, username = "" } = {}) {
  const lvl = levelInfo || { level: 1, title: "Новачок етеру", xp: 0, currentLevelXp: 0, nextLevelXp: 100, remainingXp: 100, progressPct: 0, isMaxLevel: false };
  const pct = Math.max(0, Math.min(100, Number(lvl.progressPct || 0)));
  const infoBtn = h(
    "button",
    {
      type: "button",
      class: "profile-level-info-btn",
      title: "За що нараховується досвід (XP)?",
      "aria-label": "За що нараховується досвід (XP)?",
      onclick: (e) => {
        e.stopPropagation();
        openXpInfoDialog(lvl, username);
      },
    },
    icon("info", "sm"),
  );
  return h(
    "div",
    { class: `profile-level-card${onDark ? " is-on-dark" : ""}` },
    h(
      "div",
      { class: "profile-level-top" },
      h(
        "div",
        { class: "profile-level-title-wrap" },
        h("span", { class: "profile-level-pill num" }, `LVL ${lvl.level || 1}`),
        h("strong", { class: "truncate" }, lvl.title || "Новачок етеру"),
      ),
      h(
        "div",
        { class: "profile-level-top-right" },
        h("span", { class: "profile-level-pct num" }, lvl.isMaxLevel ? "MAX" : `${pct}%`),
        infoBtn,
      ),
    ),
    h(
      "div",
      { class: "profile-level-bar", role: "progressbar", "aria-valuenow": String(pct), "aria-valuemin": "0", "aria-valuemax": "100" },
      h("div", { class: "profile-level-bar-fill", style: { width: `${pct}%` } }),
    ),
    h(
      "div",
      { class: "profile-level-foot num" },
      h("span", null, lvl.isMaxLevel ? `Усього: ${lvl.xp || 0} XP` : `${lvl.currentLevelXp || 0} / ${lvl.nextLevelXp || 100} XP`),
      !lvl.isMaxLevel ? h("span", null, `до рів. ${(lvl.level || 1) + 1}: ${lvl.remainingXp || 0} XP`) : h("span", null, "Макс. рівень"),
    ),
  );
}

export function mountProfileView(container, routeUsername = null) {
  let activeTab = "overview"; // overview | favorites | playlists | wall | achievements | petals
  let achievementsFilter = "all";
  let topStatsTab = "tracks"; // tracks | animes | artists
  let recentActivityTab = "orders"; // orders | votes
  let playlistsSubTab = "created"; // created | liked
  let favoritesSubTab = "tracks"; // tracks | artists
  let favArtistFilter = "";
  let favFilter = "";
  let favType = "ALL";
  let favMood = "ALL"; // ALL | calm | balanced | energetic | intense
  let favSharedOnly = false;
  let favSort = "date"; // date | alpha
  let favListHost = null;
  const favMenus = [];
  const destroyFavMenus = () => {
    for (const menu of favMenus) menu.destroy();
    favMenus.length = 0;
  };
  let favMetaEl = null;

  // Wall tab state
  let wallFilter = "all"; // all | dedication | post
  let wallItems = [];
  let wallCounts = { all: 0, post: 0, dedication: 0 };
  let wallHasMore = false;
  let wallError = "";
  let wallRequest = null;
  let wallLoading = false;
  let wallPosting = false;

  // Own profile petal transactions state
  let txDirection = "all"; // all | earned | spent
  let txItems = [];
  let txCounts = { all: 0, earned: 0, spent: 0 };
  let txSummary = { balance: 0, totalEarned: 0, totalSpent: 0 };
  let txHasMore = false;
  let txLoaded = false;
  let txLoading = false;
  let txError = "";
  let txRequest = null;
  let txOwnerId = null;
  let txLastBalance = null;

  const isViewerAdmin = () =>
    Boolean(store.session.isAdmin || store.session.user?.isAdmin || store.session.user?.role === "admin");
  const canViewProfilePetals = (targetUser = profileData?.user) =>
    Boolean(targetUser?.id && (store.session.user?.id === targetUser.id || isViewerAdmin()));
  const resetPetalTransactions = () => {
    txRequest?.abort();
    txRequest = null;
    txDirection = "all";
    txItems = [];
    txCounts = { all: 0, earned: 0, spent: 0 };
    txSummary = { balance: 0, totalEarned: 0, totalSpent: 0 };
    txHasMore = false;
    txLoaded = false;
    txLoading = false;
    txError = "";
    txOwnerId = null;
    txLastBalance = null;
  };

  let profileData = null;
  let loadError = "";
  let loading = true;
  let disposed = false;

  const resolveUsername = () => routeUsername || store.session.user?.username || null;
  let profileRequest = null;
  let refreshPending = false;
  let refreshTimer = null;
  const scheduleRefresh = () => {
    if (disposed || refreshTimer !== null) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      fetchProfile({ silent: true });
    }, 250);
  };

  const fetchProfile = async ({ silent = false } = {}) => {
    if (disposed) return;
    if (silent && profileRequest) {
      refreshPending = true;
      return;
    }
    clearTimeout(refreshTimer);
    refreshTimer = null;
    refreshPending = false;
    profileRequest?.abort();
    profileRequest = null;
    const uname = resolveUsername();
    if (!uname) {
      loading = false;
      profileData = null;
      render();
      return;
    }
    if (!silent) {
      loading = true;
      loadError = "";
      render();
    }
    const request = profileRequest = new AbortController();
    try {
      const data = await apiRequest(`/api/users/${encodeURIComponent(uname)}`, { signal: request.signal });
      if (disposed || request.signal.aborted) return;
      const switchedUser = profileData?.user?.id !== data?.user?.id;
      if (switchedUser) {
        if (activeTab === "wall") {
          wallRequest?.abort();
          wallItems = [];
          activeTab = "overview";
        }
        resetPetalTransactions();
        if (activeTab === "petals") activeTab = "overview";
      }
      profileData = data;
      loadError = "";
      const canView = canViewProfilePetals(data?.user);
      if (!canView && activeTab === "petals") {
        activeTab = "overview";
      } else if (canView && activeTab === "petals" && (!txLoaded || txOwnerId !== data.user.id) && !txRequest) {
        fetchPetalTransactions({ silent: false });
      }
    } catch (err) {
      if (disposed || request.signal.aborted || (silent && profileData)) return;
      loadError = err.message || "Не вдалося завантажити профіль";
      profileData = null;
    } finally {
      if (!disposed && profileRequest === request) {
        profileRequest = null;
        loading = false;
        render();
        if (refreshPending) scheduleRefresh();
      }
    }
  };

  const fetchPetalTransactions = async ({ append = false, silent = false } = {}) => {
    const targetUser = profileData?.user;
    if (!targetUser?.username || !canViewProfilePetals(targetUser) || disposed) return;
    const isOwnTarget = Boolean(store.session.user && store.session.user.id === targetUser.id);
    txRequest?.abort();
    const request = txRequest = new AbortController();
    txOwnerId = targetUser.id;
    txLastBalance = isOwnTarget ? Number(store.session.user?.blossomBalance ?? 0) : null;
    txError = "";
    txLoading = true;
    if (!append && !silent) render();
    try {
      const offset = append ? txItems.length : 0;
      const res = await fetchUserPetalTransactions(targetUser.username, {
        direction: txDirection,
        offset,
        limit: 15,
        signal: request.signal,
      });
      if (disposed || request.signal.aborted) return;
      txCounts = res.counts || txCounts;
      txSummary = {
        balance: Number(res.balance ?? (isOwnTarget ? store.session.user?.blossomBalance : 0) ?? 0),
        totalEarned: Number(res.totalEarned ?? 0),
        totalSpent: Number(res.totalSpent ?? 0),
      };
      txHasMore = Boolean(res.hasMore);
      const incoming = res.items || [];
      if (append) {
        const seen = new Set(txItems.map((x) => x.id));
        txItems = [...txItems, ...incoming.filter((x) => !seen.has(x.id))];
      } else {
        txItems = [...incoming];
      }
      txLoaded = true;
    } catch (err) {
      if (disposed || request.signal.aborted) return;
      txError = err.message || "Не вдалося завантажити історію пелюсток";
      if (txItems.length) showToast(txError, "err");
    } finally {
      if (!disposed && txRequest === request) {
        txRequest = null;
        txLoading = false;
        render();
      }
    }
  };

  const renderPetalTxIcon = (iconKey) => {
    if (iconKey === "hikka") return hikkaIcon("sm");
    if (iconKey === "sakura") return tierIcon("petal", "sm");
    if (iconKey === "referral") return icon("mutual", "sm");
    if (iconKey === "refund") return icon("history", "sm");
    if (iconKey === "star") return icon("sparkle", "sm");
    if (iconKey === "gift") return icon("gift", "sm");
    if (iconKey === "check") return icon("check", "sm");
    if (iconKey === "trophy") return icon("trophy", "sm");
    if (iconKey === "shield") return icon("shield", "sm");
    return tierIcon("petal", "sm");
  };

  const fetchWall = async ({ append = false } = {}) => {
    const uname = profileData?.user?.username;
    if (!uname) return;
    wallRequest?.abort();
    const request = wallRequest = new AbortController();
    wallError = "";
    wallLoading = true;
    render();
    try {
      const offset = append ? wallItems.length : 0;
      const res = await apiRequest(
        `/api/users/${encodeURIComponent(uname)}/wall?kind=${encodeURIComponent(wallFilter)}&offset=${offset}&limit=20`,
        { signal: request.signal },
      );
      if (disposed || request.signal.aborted) return;
      wallCounts = res.counts || wallCounts;
      wallHasMore = Boolean(res.hasMore);
      wallItems = append ? [...wallItems, ...(res.items || [])] : [...(res.items || [])];
      if (profileData?.stats) {
        profileData.stats.wallItemsCount = wallCounts.all ?? wallItems.length;
      }
    } catch (err) {
      if (disposed || request.signal.aborted) return;
      wallError = err.message || "Не вдалося завантажити стіну";
      if (wallItems.length) showToast(wallError, "err");
    } finally {
      if (!disposed && wallRequest === request) {
        wallRequest = null;
        wallLoading = false;
        render();
      }
    }
  };

  const renderActiveOrderBanner = (order) => {
    if (!order) return null;
    const isPlaying = order.status === "playing";
    const statusText = isPlaying
      ? "Зараз грає в етері"
      : `У черзі #${order.position} · голосів: ${order.votesCount}`;
    const dedParts = [];
    if (order.target) dedParts.push(`Для ${order.target}`);
    if (order.message) dedParts.push(order.message);

    return h(
      "section",
      { class: `card active-order-banner${isPlaying ? " is-playing" : ""}` },
      h(
        "div",
        { class: "active-order-head" },
        h(
          "span",
          { class: `badge ${isPlaying ? "solid" : "accent"}` },
          icon(isPlaying ? "radio" : "queue", "sm"),
          statusText,
        ),
        order.typeLabel ? h("span", { class: "type-chip op" }, order.typeLabel) : null,
      ),
      h(
        "div",
        { class: "active-order-body" },
        createPosterEl(order.animePoster, order.animeTitle, "thumb poster"),
        h(
          "div",
          { class: "row-main" },
          h("strong", null, order.title),
          h("small", null, renderMetaLinks(order)),
          dedParts.length ? h("div", { class: "queue-note" }, dedParts.join(" — ")) : null,
        ),
        h("button", { type: "button", class: "btn sm", onclick: () => navigate("/") }, "До етеру"),
      ),
    );
  };

  const renderOrderAction = (track, avail, compact = false) => {
    if (avail.canOrder) {
      return h(
        "button",
        {
          type: "button",
          class: compact ? "btn sm icon-only profile-showcase-order" : "btn sm accent",
          title: "Замовити в етер",
          "aria-label": `Замовити в етер: ${track.title}`,
          onclick: () => quickOrderTrack(track),
        },
        icon("queueAdd", "sm"),
        compact ? null : "Замовити",
      );
    }
    const reason = avail.nightMessage || availabilityReason(avail.status);
    const badge = renderTrackStatusBadge(track, avail) ?? h(
      "span",
      { class: "badge" },
      icon("lock", "sm"),
      avail.status === "busy" ? "Є замовлення" : "Заблоковано",
    );
    badge.title = reason;
    badge.setAttribute("aria-description", reason);
    return badge;
  };

  const renderPinnedTrackCard = (track) => {
    if (!track) return null;
    const nowMs = getServerNowMs();
    const avail = getTrackAvailability(track, store.radio, nowMs);
    return h(
      "section",
      { class: "card profile-pinned-card" },
      h(
        "div",
        { class: "profile-pinned-head" },
        h("span", { class: "badge accent" }, icon("pin", "sm"), "Трек-візитівка"),
        track.typeLabel ? h("span", { class: typeChipClass(track.type) }, track.typeLabel) : null,
      ),
      h(
        "div",
        { class: "profile-pinned-body" },
        createPosterEl(track.animePoster, track.animeTitle, "thumb poster"),
        h(
          "div",
          { class: "row-main" },
          h("strong", { title: track.title }, track.title),
          h("small", null, renderMetaLinks(track)),
        ),
        h(
          "div",
          { class: "row-actions" },
          createPreviewButton(track, { size: "sm" }),
          renderOrderAction(track, avail, true),
          createFavoriteButton(track, { size: "sm" }),
        ),
      ),
    );
  };

  const renderActivityAndStreakRow = () => {
    const heatmap = profileData.activityHeatmap || { totalEvents: 0, days: [] };
    const streak = profileData.orderStreak || { current: 0, best: 0, activeToday: false, totalActiveDays: 0 };
    const months = groupHeatmapByMonths(heatmap.days || []);

    const heatmapCard = h(
      "section",
      { class: "card profile-heatmap-card" },
      h(
        "div",
        { class: "profile-card-subhead" },
        h("h2", null, "Активність за рік"),
        h("span", { class: "muted num" }, `${heatmap.totalEvents || 0} подій`),
      ),
      h(
        "div",
        { class: "profile-heatmap-months" },
        ...months.map((m) =>
          h(
            "div",
            { class: "profile-hm-month" },
            h("span", { class: "profile-hm-month-lbl" }, m.label),
            h(
              "div",
              { class: "profile-hm-grid" },
              ...m.days.map((d) =>
                h("span", {
                  class: `profile-hm-cell is-l${d.level || 0}`,
                  title: `${d.date} · замовлень: ${d.orders || 0}, прослуховувань: ${d.listens || 0}`,
                }),
              ),
            ),
          ),
        ),
      ),
      h(
        "div",
        { class: "profile-hm-legend" },
        h("span", null, "12 місяців"),
        h(
          "div",
          { class: "profile-hm-legend-scale" },
          h("span", null, "Менше"),
          ...[0, 1, 2, 3, 4].map((l) => h("span", { class: `profile-hm-cell is-l${l}` })),
          h("span", null, "Більше"),
        ),
      ),
    );

    const streakCard = h(
      "section",
      { class: "card profile-streak-card" },
      h(
        "div",
        { class: "profile-card-subhead" },
        h("h2", null, "Стрік"),
        h(
          "span",
          { class: `badge ${streak.activeToday ? "is-streak-ok" : ""}` },
          streak.activeToday ? "✓ Сьогодні є" : "Ще немає сьогодні",
        ),
      ),
      h(
        "div",
        { class: "profile-streak-main" },
        h("div", { class: "profile-streak-val num" }, icon("flame", "sm"), `${streak.current || 0} дн.`),
        h("div", { class: "muted", style: { fontSize: "0.78rem" } }, "замовлень поспіль"),
      ),
      renderStatsStrip([
        { label: "Рекорд", value: `${streak.best || 0} дн.` },
        { label: "Усього", value: `${streak.totalActiveDays || 0} дн.` },
      ]),
    );

    return h("div", { class: "profile-activity-streak-row" }, heatmapCard, streakCard);
  };

  const renderShowcaseAnimesCard = () => {
    const items = profileData.showcaseAnimes || [];
    if (!items.length) return null;
    const isOwn = Boolean(store.session.user && profileData.user?.id === store.session.user.id);
    const nowMs = getServerNowMs();

    return h(
      "section",
      { class: "card profile-showcase-card" },
      h(
        "div",
        { class: "card-head" },
        h("h2", null, icon("star"), "Вітрина улюблених тайтлів"),
        isOwn
          ? h(
              "button",
              {
                type: "button",
                class: "btn sm",
                onclick: () => navigate("/profile/edit#edit-showcase"),
              },
              `Налаштувати (${items.length}/3)`,
            )
          : null,
      ),
      h(
        "div",
        { class: "profile-showcase-grid" },
        ...items.map((an) => {
          const orig = getTrackAnimeOriginalTitle(an, getAnimeTitleLang());
          return h(
            "article",
            { class: "profile-showcase-item" },
            h(
              "div",
              { class: "profile-showcase-head" },
              createPosterEl(an.animePoster, an.animeTitle, "thumb poster"),
              h(
                "div",
                { class: "row-main" },
                h("strong", { title: an.animeTitle }, renderAnimeLink(an.animeTitle)),
                orig && orig !== an.animeTitle ? h("small", { class: "truncate muted" }, orig) : null,
                h(
                  "a",
                  {
                    href: routeHref(catalogRoute(an.animeTitle)),
                    class: "profile-showcase-cat-link",
                    onclick: (e) => {
                      e.preventDefault();
                      navigate(catalogRoute(an.animeTitle));
                    },
                  },
                  "У каталог",
                  icon("chevronRight", "sm"),
                ),
              ),
            ),
            h(
              "div",
              { class: "profile-showcase-tracks" },
              ...(an.likedTracks || []).map((tr) => {
                const avail = getTrackAvailability(tr, store.radio, nowMs);
                return h(
                  "div",
                  { class: "profile-showcase-track-row" },
                  tr.type ? h("span", { class: typeChipClass(tr.type) }, tr.type) : null,
                  h("span", { class: "truncate profile-showcase-track-title", title: `${tr.title} — ${tr.artistDisplay || ""}` }, tr.title),
                  h(
                    "div",
                    { class: "profile-showcase-track-btns" },
                    createPreviewButton(tr, { size: "sm" }),
                    renderOrderAction(tr, avail, true),
                  ),
                );
              }),
            ),
          );
        }),
      ),
    );
  };

  const renderOverviewTab = () => {
    const orders = (profileData.recentOrders || []).slice(0, 10);
    const votes = (profileData.recentVotes || []).slice(0, 10);
    const directOrdersCount = profileData.stats?.directOrdersCount ?? orders.length;
    const votesCount = profileData.stats?.votesCount ?? votes.length;
    const topTracks = profileData.topOrderedTracks || [];
    const topAnimes = profileData.topOrderedAnimes || [];
    const topArtists = profileData.topOrderedArtists || [];
    const uniqueTracksCount = profileData.stats?.uniqueTracksCount ?? topTracks.length;
    const uniqueAnimesCount = profileData.stats?.uniqueAnimesCount ?? topAnimes.length;
    const uniqueArtistsCount = profileData.stats?.uniqueArtistsCount ?? topArtists.length;
    const activeBanner = renderActiveOrderBanner(profileData.activeOrder);
    const activityStreakRow = renderActivityAndStreakRow();
    const showcaseCard = renderShowcaseAnimesCard();

    let topTracksCard = null;
    if (topTracks.length || topAnimes.length || topArtists.length) {
      const topListHost = h("div", { role: "tabpanel" });
      const renderTopStatsList = () => {
        const items =
          topStatsTab === "tracks" ? topTracks : topStatsTab === "animes" ? topAnimes : topArtists;
        if (!items.length) {
          topListHost.replaceChildren(
            h(
              "div",
              { class: "empty" },
              icon("trophy"),
              h("p", null, "Цей список поки порожній"),
            ),
          );
          return;
        }
        topListHost.replaceChildren(
          h(
            "div",
            { class: "activity-list" },
            ...items.map((item, idx) => {
              const rankCls = `rank-badge num${idx === 0 ? " is-gold" : idx === 1 ? " is-silver" : idx === 2 ? " is-bronze" : ""}`;
              if (topStatsTab === "tracks") {
                return h(
                  "div",
                  { class: "list-row" },
                  h("span", { class: rankCls }, `#${idx + 1}`),
                  createPosterEl(item.animePoster, item.animeTitle, "thumb poster"),
                  h(
                    "div",
                    { class: "row-main" },
                    h("strong", { title: item.title }, item.title),
                    h("small", null, renderMetaLinks(item)),
                  ),
                  h("div", { class: "side-meta" }, h("span", { class: "badge accent num" }, `${item.ordersCount}×`)),
                );
              }
              if (topStatsTab === "animes") {
                const subParts = [];
                const origTitle = getTrackAnimeOriginalTitle(item, getAnimeTitleLang());
                if (origTitle && origTitle !== item.animeTitle) subParts.push(origTitle);
                if (item.uniqueTracksCount > 0) subParts.push(`Треків: ${item.uniqueTracksCount}`);
                return h(
                  "div",
                  { class: "list-row" },
                  h("span", { class: rankCls }, `#${idx + 1}`),
                  createPosterEl(item.animePoster, item.animeTitle, "thumb poster"),
                  h(
                    "div",
                    { class: "row-main" },
                    h("strong", { title: item.animeTitle }, renderAnimeLink(item.animeTitle || "Без тайтлу")),
                    subParts.length ? h("small", { title: subParts.join(" · ") }, subParts.join(" · ")) : null,
                  ),
                  h("div", { class: "side-meta" }, h("span", { class: "badge accent num" }, `${item.ordersCount}×`)),
                );
              }
              // Artists tab
              const artistPhoto = item.photo
                ? h("div", { class: "persona" }, h("img", { src: mediaUrl(item.photo), alt: item.name }))
                : h("div", { class: "persona" }, (item.name || "?").slice(0, 1).toUpperCase());
              return h(
                "div",
                { class: "list-row" },
                h("span", { class: rankCls }, `#${idx + 1}`),
                artistPhoto,
                h(
                  "div",
                  { class: "row-main" },
                  h(
                    "strong",
                    null,
                    h(
                      "a",
                      {
                        href: routeHref(artistRoute(item.artistId)),
                        class: "meta-link",
                        onclick: (e) => {
                          e.preventDefault();
                          navigate(artistRoute(item.artistId));
                        },
                      },
                      item.name,
                    ),
                  ),
                  h("small", null, `Унікальних треків: ${item.uniqueTracksCount || 0}`),
                ),
                h("div", { class: "side-meta" }, h("span", { class: "badge accent num" }, `${item.ordersCount}×`)),
              );
            }),
          ),
        );
      };

      const topTabs = [
        { id: "tracks", label: "Треки", count: uniqueTracksCount },
        { id: "animes", label: "Тайтли", count: uniqueAnimesCount },
        { id: "artists", label: "Виконавці", count: uniqueArtistsCount },
      ];
      const topTabBtns = topTabs.map((tb) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(topStatsTab === tb.id),
            onclick: () => {
              if (topStatsTab === tb.id) return;
              topStatsTab = tb.id;
              topTabBtns.forEach((btn, idx) =>
                btn.setAttribute("aria-selected", String(topTabs[idx].id === topStatsTab)),
              );
              renderTopStatsList();
            },
          },
          tb.label,
          h("span", { class: "count" }, String(tb.count)),
        ),
      );
      renderTopStatsList();

      topTracksCard = h(
        "section",
        { class: "card" },
        h(
          "div",
          { class: "card-head" },
          h("h2", null, icon("trophy"), "Найчастіше"),
          h("div", { class: "segmented", role: "tablist", "aria-label": "Найчастіше замовлені" }, ...topTabBtns),
        ),
        topListHost,
      );
    }

    let recentCard;
    if (profileData.historyHidden) {
      recentCard = h(
        "section",
        { class: "card" },
        h("div", { class: "card-head" }, h("h2", null, icon("history"), "Останні голоси та замовлення")),
        h("div", { class: "empty", style: { padding: "32px 16px" } }, icon("lock"), h("p", null, "Учасник приховав історію замовлень")),
      );
    } else {
      const recentListHost = h("div", { role: "tabpanel" });
      const renderRecentActivityList = () => {
        const isOrders = recentActivityTab === "orders";
        const items = isOrders ? orders : votes;
        if (!items.length) {
          recentListHost.replaceChildren(
            h("div", { class: "empty" }, icon("history"), h("p", null, isOrders ? "Замовлень ще немає" : "Голосів підтримки ще немає")),
          );
          return;
        }
        recentListHost.replaceChildren(
          h(
            "div",
            { class: "activity-list" },
            ...items.map((ord) => {
              const dedParts = [];
              if (ord.target) dedParts.push(`Для ${ord.target}`);
              if (ord.message) dedParts.push(ord.message);
              return h(
                "div",
                { class: "list-row" },
                createPosterEl(ord.animePoster, ord.animeTitle, "thumb poster"),
                h(
                  "div",
                  { class: "row-main" },
                  h("strong", null, ord.title),
                  h("small", null, renderMetaLinks(ord)),
                  dedParts.length ? h("div", { class: "queue-note" }, `💌 ${dedParts.join(" — ")}`) : null,
                ),
                h("div", { class: "side-meta" }, h("span", { class: "time" }, fmtRelativeTime(ord.requestedAt))),
              );
            }),
          ),
        );
      };

      const activityTabs = [
        { id: "orders", label: "Замовлення", count: directOrdersCount },
        { id: "votes", label: "Голоси", count: votesCount },
      ];
      const activityTabBtns = activityTabs.map((tb) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(recentActivityTab === tb.id),
            onclick: () => {
              if (recentActivityTab === tb.id) return;
              recentActivityTab = tb.id;
              activityTabBtns.forEach((btn, idx) =>
                btn.setAttribute("aria-selected", String(activityTabs[idx].id === recentActivityTab)),
              );
              renderRecentActivityList();
            },
          },
          tb.label,
          h("span", { class: "count" }, String(tb.count)),
        ),
      );
      renderRecentActivityList();

      const totalHistoryCnt = Number(profileData.stats?.ordersCount || 0);
      recentCard = h(
        "section",
        { class: "card profile-recent-card" },
        h(
          "div",
          { class: "card-head" },
          h("h2", null, icon("history"), "Останні"),
          h("div", { class: "segmented", role: "tablist", "aria-label": "Останні голоси та замовлення" }, ...activityTabBtns),
        ),
        recentListHost,
        totalHistoryCnt > 0
          ? h(
              "div",
              { class: "profile-recent-foot" },
              h(
                "button",
                {
                  type: "button",
                  class: "btn profile-full-history-btn",
                  onclick: () => navigate(profileHistoryRoute(profileData.user.username)),
                },
                `Уся історія замовлень і голосів (${totalHistoryCnt}) →`,
              ),
            )
          : null,
      );
    }

    const d = profileData.discoveries;
    const discoveries = d && (d.received || d.additions)
      ? h("section", { class: "card profile-discoveries" },
          h("div", { class: "profile-card-subhead" },
            h("h2", null, icon("music"), "Музичні відкриття"),
            h("small", { class: "muted" }, "Видно тільки тобі")),
          renderStatsStrip([
            { label: "Додано завдяки тобі", value: d.additions, title: "Перші додавання до обраного під час твоїх замовлень" },
            { label: "Різних треків", value: d.songs },
            { label: "Слухачів", value: d.people },
            { label: "Твої відкриття", value: d.received },
          ]),
          d.topSong ? h("p", null, "Найчастіше зберігали ", h("strong", null, "«" + d.topSong.title + "»"), " · " + d.topSong.count) : null,
          d.topAuthor ? h("p", null, "Найбільше відкриттів завдяки ",
            h("a", { href: routeHref(profileRoute(d.topAuthor.username)),
              onclick: e => { e.preventDefault(); navigate(profileRoute(d.topAuthor.username)); } },
              "@" + d.topAuthor.username), " · " + d.topAuthor.count) : null)
      : null;

    const overviewContent = topTracksCard
      ? h("div", { class: "profile-overview-grid" }, topTracksCard, recentCard)
      : recentCard;

    const ownUser = store.session.user && profileData.user?.id === store.session.user.id;
    const signedUser = store.session.user;
    const expiresAt = Number(signedUser?.premiumExpiresAt || 0);
    const activeTierMeta = expiresAt > getServerNowMs() ? getBlossomTierMeta(signedUser?.premiumTier) : null;
    const adminAccess = Boolean(store.session.isAdmin || signedUser?.isAdmin || signedUser?.role === "admin");
    const rewardsCards = ownUser
      ? h(
          "div",
          { class: "profile-rewards-grid" },
          h(
            "section",
            { class: "card profile-blossom-card" },
            h("div", { class: "profile-blossom-icon", "aria-hidden": "true" }, tierIcon("petal", "lg")),
            h(
              "div",
              { class: "profile-blossom-copy" },
              h("h2", null, "Пелюстки"),
              h("p", null, "Запрошуйте друзів і отримуйте пелюстки разом."),
              h(
                "div",
                { class: "profile-blossom-actions" },
                h("button", { type: "button", class: "btn sm", onclick: () => navigate("/premium") }, "Запросити друзів"),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn subtle sm",
                    onclick: () => {
                      activeTab = "petals";
                      if (txLoaded) render();
                      fetchPetalTransactions({ append: false, silent: txLoaded });
                    },
                  },
                  "Історія",
                ),
              ),
            ),
            h(
              "div",
              { class: "profile-blossom-balance" },
              h("strong", null, String(signedUser.blossomBalance ?? 0)),
              h("span", null, "доступно"),
            ),
          ),
          h(
            "section",
            { class: "card profile-blossom-card profile-premium-card" },
            h("div", { class: "profile-blossom-icon profile-premium-icon", "aria-hidden": "true" }, activeTierMeta ? tierIcon(activeTierMeta.id, "lg") : icon("star")),
            h(
              "div",
              { class: "profile-blossom-copy" },
              h("h2", null, activeTierMeta ? `Blossom · ${activeTierMeta.name}` : "Blossom"),
              h(
                "p",
                null,
                activeTierMeta
                  ? `Активний до ${new Date(expiresAt).toLocaleDateString("uk-UA")}`
                  : adminAccess
                  ? "Доступ адміністратора активний"
                  : "Розквітни на повну — активуйте Blossom за пелюстки.",
              ),
              h("button", { type: "button", class: "btn sm", onclick: () => navigate("/premium") }, activeTierMeta || adminAccess ? "Про Blossom" : "Переглянути Blossom"),
            ),
          ),
        )
      : null;

    return h(
      "div",
      { class: "profile-tab-stack" },
      rewardsCards,
      activeBanner,
      discoveries,
      activityStreakRow,
      showcaseCard,
      overviewContent,
    );
  };

  const renderPetalsTab = () => {
    const targetUser = profileData?.user;
    if (!canViewProfilePetals(targetUser)) {
      return renderOverviewTab();
    }
    const isOwnTarget = Boolean(store.session.user && store.session.user.id === targetUser.id);

    const filterDefs = [
      { id: "all", label: "Усі", count: txCounts.all },
      { id: "earned", label: "Нарахування", count: txCounts.earned },
      { id: "spent", label: "Витрати", count: txCounts.spent },
    ];
    const filterBtns = filterDefs.map((f) =>
      h(
        "button",
        {
          type: "button",
          role: "tab",
          "aria-selected": String(txDirection === f.id),
          onclick: () => {
            if (txDirection === f.id) return;
            txDirection = f.id;
            fetchPetalTransactions({ append: false });
          },
        },
        f.label,
        txLoaded ? h("span", { class: "count num" }, String(f.count ?? 0)) : null,
      ),
    );

    let bodyEl;
    if (!txLoaded && txLoading) {
      bodyEl = h(
        "div",
        { class: "empty petal-tx-empty" },
        tierIcon("petal", "sm"),
        h("p", null, "Завантаження історії транзакцій…"),
      );
    } else if (txError && !txItems.length) {
      bodyEl = h(
        "div",
        { class: "empty petal-tx-empty" },
        icon("error"),
        h("p", null, txError),
        h(
          "button",
          {
            type: "button",
            class: "btn sm",
            onclick: () => fetchPetalTransactions({ append: false }),
          },
          "Спробувати ще раз",
        ),
      );
    } else if (!txItems.length) {
      const emptyMsg =
        txDirection === "earned"
          ? "Нарахувань пелюсток ще немає"
          : txDirection === "spent"
          ? "Витрат пелюсток ще немає"
          : "Транзакцій із пелюстками ще немає";
      bodyEl = h(
        "div",
        { class: "empty petal-tx-empty" },
        tierIcon("petal", "sm"),
        h("p", null, emptyMsg),
      );
    } else {
      bodyEl = h(
        "div",
        { class: "petal-tx-body" },
        h(
          "ul",
          { class: "petal-tx-list", role: "list" },
          ...txItems.map((tx) => {
            const meta = formatPetalTransaction(tx);
            const fullDate = formatPetalTransactionDate(tx.createdAt);
            const relTime = tx.createdAt ? fmtRelativeTime(tx.createdAt) : "";
            const isPositive = Number(tx.delta) > 0;
            return h(
              "li",
              { class: "petal-tx-row" },
              h(
                "span",
                { class: `petal-tx-ico is-${meta.tone}`, "aria-hidden": "true" },
                renderPetalTxIcon(meta.iconKey),
              ),
              h(
                "div",
                { class: "petal-tx-main" },
                h("strong", { class: "petal-tx-title" }, meta.title),
                meta.detail ? h("span", { class: "petal-tx-detail" }, meta.detail) : null,
              ),
              h(
                "div",
                { class: "petal-tx-right" },
                h(
                  "span",
                  {
                    class: `petal-tx-delta num ${isPositive ? "is-pos" : "is-neg"}`,
                    title: `${meta.deltaLabel} пелюсток`,
                  },
                  meta.deltaLabel,
                  tierIcon("petal", "sm"),
                ),
                relTime
                  ? h("time", { class: "petal-tx-time", title: fullDate || undefined }, relTime)
                  : null,
              ),
            );
          }),
        ),
        txHasMore
          ? h(
              "div",
              { class: "petal-tx-more" },
              h(
                "button",
                {
                  type: "button",
                  class: "btn subtle sm",
                  disabled: txLoading,
                  onclick: () => fetchPetalTransactions({ append: true }),
                },
                txLoading ? "Завантаження…" : "Показати ще",
              ),
            )
          : null,
      );
    }

    const currentBalance = isOwnTarget
      ? Number(store.session.user?.blossomBalance ?? txSummary.balance ?? 0)
      : txLoaded
      ? txSummary.balance
      : "—";
    const spentLabel = txSummary.totalSpent > 0 ? `−${txSummary.totalSpent}` : "0";
    const earnedLabel = txSummary.totalEarned > 0 ? `+${txSummary.totalEarned}` : "0";

    return h(
      "div",
      { class: "profile-tab-stack" },
      h(
        "section",
        { class: "card profile-petals-history-card" },
        h(
          "div",
          { class: "petal-tx-head" },
          h(
            "div",
            { class: "petal-tx-heading" },
            h("h2", null, tierIcon("petal", "sm"), "Історія транзакцій пелюсток"),
            h("small", { class: "muted" }, isOwnTarget ? "Видно тобі та адміністраторам" : "Перегляд адміністратора"),
          ),
          h(
            "div",
            { class: "petal-tx-summary" },
            isOwnTarget
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn subtle sm",
                    onclick: () => navigate("/premium"),
                  },
                  "Обміняти / Запросити",
                )
              : null,
            h(
              "button",
              {
                type: "button",
                class: "btn subtle sm icon-only",
                title: "Оновити історію транзакцій",
                "aria-label": "Оновити історію транзакцій",
                disabled: txLoading,
                onclick: () => fetchPetalTransactions({ append: false, silent: true }),
              },
              icon("refresh", "sm"),
            ),
          ),
        ),
        renderStatsStrip([
          { label: "Доступно зараз", value: currentBalance },
          { label: "Усього нараховано", value: txLoaded ? earnedLabel : "—" },
          { label: "Усього витрачено", value: txLoaded ? spentLabel : "—" },
        ]),
        h(
          "div",
          { class: "petal-tx-controls" },
          h(
            "div",
            { class: "segmented", role: "tablist", "aria-label": "Фільтр транзакцій пелюсток" },
            ...filterBtns,
          ),
        ),
        bodyEl,
      ),
    );
  };

  const renderFavoritesListOnly = () => {
    noteAction("Оновлення обраного");
    if (!favListHost || !profileData) return;
    const allFavs = profileData.favorites || [];
    const isOwn = Boolean(store.session.user && profileData?.user?.id === store.session.user.id);
    const filtered = filterFavoritesEnhanced(allFavs, {
      query: favFilter,
      type: favType,
      mood: favMood,
      onlyShared: !isOwn && favSharedOnly,
      myFavoriteIds: store.session.favoriteTrackIds,
    });

    const groups = groupAndSortFavorites(filtered, favSort);
    const anime = groups.filter((group) => !group.releaseId);
    const releases = groups.filter((group) => group.releaseId);
    if (favMetaEl) {
      const durStr = formatFavoritesDuration(filtered);
      const statPills = [
        anime.length > 0 && h(
          "span",
          { class: "badge fav-stat-pill num", title: "Кількість аніме-тайтлів" },
          icon("tv", "sm"),
          h("span", { class: "fav-stat-label" }, "Тайтлів"),
          h("strong", null, String(anime.length)),
        ),
        releases.length > 0 && h(
          "span",
          { class: "badge fav-stat-pill num", title: "Кількість релізів виконавців" },
          icon("mic", "sm"),
          h("span", { class: "fav-stat-label" }, "Релізів"),
          h("strong", null, String(releases.length)),
        ),
        h(
          "span",
          { class: "badge accent fav-stat-pill num", title: "Кількість треків" },
          icon("music", "sm"),
          h("span", { class: "fav-stat-label" }, "Треків"),
          h("strong", null, String(filtered.length)),
        ),
      ];
      if (durStr) {
        statPills.push(
          h(
            "span",
            { class: "badge fav-stat-pill num", title: "Загальна тривалість" },
            icon("history", "sm"),
            durStr,
          ),
        );
      }
      favMetaEl.replaceChildren(...statPills.filter(Boolean));
    }

    if (!groups.length) {
      favListHost.replaceChildren(
        h(
          "div",
          { class: "empty" },
          icon("heart"),
          h("p", null, allFavs.length ? "Нічого не знайдено за обраними фільтрами" : "У списку «Обране» ще немає треків"),
        ),
      );
      return;
    }

    const nowMs = getServerNowMs();
    const sections = [];
    for (const [label, items] of [["Саундтреки аніме", anime], ["Релізи виконавців", releases]]) {
      if (!items.length) continue;
      if (anime.length && releases.length) sections.push(h("h3", { class: "fav-section-title" }, label));
      sections.push(renderAnimeTrackCards(items, { nowMs, showArtist: true }));
    }
    favListHost.replaceChildren(...sections);
  };

  const renderFavoritesTab = () => {
    if (profileData.favoritesHidden) {
      return h(
        "section",
        { class: "card empty", style: { padding: "48px 20px" } },
        icon("lock"),
        h("h2", null, "Вкладка «Обране» прихована"),
        h("p", { class: "muted" }, "Учасник приховав список обраних треків у налаштуваннях приватності."),
      );
    }

    const allFavs = profileData.favorites || [];
    const allFavArtists = profileData.favoriteArtists || [];
    const isOwnProfile = Boolean(store.session.user && profileData?.user?.id === store.session.user.id);

    const favSubTabs = [
      { id: "tracks", label: "Треки", count: allFavs.length },
      { id: "artists", label: "Виконавці", count: allFavArtists.length },
    ];
    const renderFavSubTabs = () =>
      h(
        "div",
        { class: "selector-bar", role: "tablist", "aria-label": "Розділи обраного" },
        ...favSubTabs.map((tb) =>
          h(
            "button",
            {
              type: "button",
              role: "tab",
              "aria-selected": String(favoritesSubTab === tb.id),
              onclick: () => {
                if (favoritesSubTab === tb.id) return;
                favoritesSubTab = tb.id;
                render();
              },
            },
            tb.label,
            h("span", { class: "count num" }, String(tb.count)),
          ),
        ),
      );

    if (favoritesSubTab === "artists") {
      const artistsGridHost = h("div", { class: "fav-artists-host" });
      const artistsMetaEl = h("div", { class: "fav-summary-meta" });

      const renderFavArtistsList = () => {
        const needle = favArtistFilter.trim().toLowerCase();
        const filteredArtists = allFavArtists.filter((a) => {
          if (!needle) return true;
          return (
            String(a.name || "").toLowerCase().includes(needle) ||
            String(a.alias || "").toLowerCase().includes(needle)
          );
        });
        artistsMetaEl.replaceChildren(
          h(
            "span",
            { class: "badge accent fav-stat-pill num", title: "Улюблених виконавців" },
            icon("mic", "sm"),
            h("span", { class: "fav-stat-label" }, "Виконавців"),
            h("strong", null, String(filteredArtists.length)),
          ),
        );
        if (!filteredArtists.length) {
          artistsGridHost.replaceChildren(
            h(
              "div",
              { class: "empty", style: { padding: "40px 20px" } },
              icon("mic"),
              h(
                "p",
                null,
                allFavArtists.length
                  ? "Нічого не знайдено за пошуком"
                  : isOwnProfile
                  ? "У вас ще немає улюблених виконавців. Додайте виконавця з каталогу або його сторінки!"
                  : "Цей учасник ще не додав улюблених виконавців",
              ),
              !allFavArtists.length && isOwnProfile
                ? h(
                    "button",
                    { type: "button", class: "btn sm accent", onclick: () => navigate("/artists") },
                    icon("mic", "sm"),
                    "Переглянути виконавців",
                  )
                : null,
            ),
          );
          return;
        }
        artistsGridHost.replaceChildren(
          h(
            "div",
            { class: "fav-artists-grid" },
            ...filteredArtists.map((artist) => {
              const displayName = artist.alias || artist.name || "Виконавець";
              const photoSrc = mediaUrl(artist.photo);
              const initial = displayName.slice(0, 1).toUpperCase();
              const avatarEl = h("div", { class: "fav-artist-avatar" });
              if (photoSrc) {
                const img = h("img", { src: photoSrc, alt: displayName, loading: "lazy", referrerpolicy: "no-referrer" });
                img.addEventListener("error", () => avatarEl.replaceChildren(document.createTextNode(initial)));
                avatarEl.appendChild(img);
              } else {
                avatarEl.textContent = initial;
              }
              const subParts = [];
              if (artist.alias && artist.alias !== artist.name) subParts.push(artist.name);
              if (artist.tracksCount > 0) subParts.push(`${artist.tracksCount} трек.`);
              if (artist.releasesCount > 0) subParts.push(`${artist.releasesCount} реліз.`);
              return h(
                "article",
                { class: "fav-artist-card" },
                h(
                  "a",
                  {
                    href: routeHref(artistRoute(artist.id)),
                    class: "fav-artist-link",
                    onclick: (e) => {
                      e.preventDefault();
                      navigate(artistRoute(artist.id));
                    },
                  },
                  avatarEl,
                  h(
                    "div",
                    { class: "fav-artist-meta" },
                    h("strong", { class: "truncate", title: displayName }, displayName),
                    subParts.length
                      ? h("small", { class: "truncate muted" }, subParts.join(" · "))
                      : null,
                  ),
                ),
                createFavoriteArtistButton(artist, { size: "sm" }),
              );
            }),
          ),
        );
      };

      const artistSearchIn = h("input", {
        type: "search",
        class: "textbox",
        value: favArtistFilter,
        placeholder: "Пошук виконавця…",
        "aria-label": "Пошук серед улюблених виконавців",
        oninput: (e) => {
          favArtistFilter = e.target.value;
          renderFavArtistsList();
        },
      });

      renderFavArtistsList();
      return h(
        "section",
        { class: "card" },
        h(
          "div",
          { class: "artist-tracks-head profile-fav-head" },
          h(
            "div",
            { class: "artist-tracks-head-top" },
            h("div", { class: "fav-head-title" }, h("h2", null, icon("heartFilled"), "Обране"), renderFavSubTabs()),
            allFavArtists.length
              ? h(
                  "div",
                  { class: "artist-tracks-tools" },
                  h("div", { class: "textbox-wrap fav-search-wrap" }, artistSearchIn, icon("search")),
                )
              : null,
          ),
          allFavArtists.length
            ? h("div", { class: "artist-tracks-head-bottom" }, h("span"), artistsMetaEl)
            : null,
        ),
        artistsGridHost,
      );
    }

    const sharedCount =
      !isOwnProfile && store.session.user
        ? allFavs.filter((tr) => store.session.favoriteTrackIds.has(tr.id)).length
        : 0;

    favMetaEl = h("div", { class: "fav-summary-meta" });
    favListHost = h("div", { class: "fav-list-host" });

    const sortOptions = [
      { id: "date", label: "За датою", icon: "calendar" },
      { id: "alpha", label: "За алфавітом", icon: "sortAlpha" },
    ];
    const filterSelect = (ariaLabel, options, value, onChange) => {
      const menu = createSortControl({
        ariaLabel,
        options,
        value,
        showDirection: false,
        onChange: ({ sortBy }) => {
          onChange(sortBy);
          renderFavoritesListOnly();
        },
      });
      favMenus.push(menu);
      return menu.el;
    };
    const sortSelect = filterSelect("Сортування обраного", sortOptions, favSort, (value) => {
      favSort = value;
    });

    const typeOpts = ["ALL", "RELEASE", "OP", "ED", "OST"];
    const typeBtns = typeOpts.map((tp) =>
      h(
        "button",
        {
          type: "button",
          role: "tab",
          "aria-selected": String(favType === tp),
          onclick: () => {
            favType = tp;
            typeBtns.forEach((b, i) => b.setAttribute("aria-selected", String(typeOpts[i] === favType)));
            renderFavoritesListOnly();
          },
        },
        tp === "ALL" ? "Усі" : tp === "RELEASE" ? "Релізи виконавців" : tp,
      ),
    );

    const moodOpts = [
      { id: "ALL", label: "Будь-який настрій", icon: "music" },
      { id: "calm", label: "Спокій", icon: "moon" },
      { id: "balanced", label: "Баланс", icon: "heart" },
      { id: "energetic", label: "Енергія", icon: "bolt" },
      { id: "intense", label: "Драйв", icon: "flame" },
    ];
    const moodSelect = filterSelect("Настрій", moodOpts, favMood, (value) => {
      favMood = value;
    });

    const sharedBtn =
      !isOwnProfile && store.session.user && sharedCount > 0
        ? h(
            "button",
            {
              type: "button",
              class: `btn sm${favSharedOnly ? " accent" : ""}`,
              onclick: () => {
                favSharedOnly = !favSharedOnly;
                sharedBtn.classList.toggle("accent", favSharedOnly);
                renderFavoritesListOnly();
              },
            },
            `Лише спільні · ${sharedCount}`,
          )
        : null;

    const searchIn = h("input", {
      type: "search",
      class: "textbox",
      value: favFilter,
      placeholder: "Фільтр в обраному…",
      "aria-label": "Фільтр в обраному",
      oninput: (e) => {
        favFilter = e.target.value;
        renderFavoritesListOnly();
      },
    });

    const randomBtn =
      allFavs.length > 0
        ? h(
            "button",
            {
              type: "button",
              class: "btn sm accent icon-only",
              "aria-label": "Замовити випадковий трек із поточної вибірки",
              title: "Обрати випадковий доступний трек із поточної вибірки та замовити в етер",
              onclick: () => {
                const currentFiltered = filterFavoritesEnhanced(allFavs, {
                  query: favFilter,
                  type: favType,
                  mood: favMood,
                  onlyShared: !isOwnProfile && favSharedOnly,
                  myFavoriteIds: store.session.favoriteTrackIds,
                });
                const picked = pickRandomAvailableTrack(currentFiltered, store.radio, getServerNowMs());
                if (!picked) {
                  showToast("Серед відфільтрованих треків зараз немає доступних для замовлення (КД/черга)", "info");
                  return;
                }
                quickOrderTrack(picked);
              },
            },
            icon("dice", "sm"),
          )
        : null;

    const playlistBtn =
      allFavs.length && isOwnProfile
        ? h(
            "button",
            {
              type: "button",
              class: "btn sm",
              title: "Створити новий плейлист з усіх треків в «Обраному»",
              onclick: () =>
                openPlaylistFormDialog({
                  fromFavorites: true,
                  onSaved: (created) => {
                    if (created?.id) navigate(playlistRoute(created.id));
                  },
                }),
            },
            icon("playlistAdd", "sm"),
            "У плейлист",
          )
        : null;

    const sectionEl = h(
      "section",
      { class: "card" },
      h(
        "div",
        { class: "artist-tracks-head profile-fav-head" },
        h(
          "div",
          { class: "artist-tracks-head-top" },
          h(
            "div",
            { class: "fav-head-title" },
            h("h2", null, icon("heartFilled"), "Обране"),
            renderFavSubTabs(),
            randomBtn,
            playlistBtn,
            sharedBtn,
          ),
          allFavs.length
            ? h(
                "div",
                { class: "artist-tracks-tools" },
                h("div", { class: "textbox-wrap fav-search-wrap" }, searchIn, icon("search")),
                moodSelect,
                sortSelect,
              )
            : null,
        ),
        allFavs.length
          ? h(
              "div",
              { class: "artist-tracks-head-bottom" },
              h("div", { class: "segmented", role: "tablist", "aria-label": "Тип треку" }, ...typeBtns),
              favMetaEl,
            )
          : null,
      ),
      favListHost,
    );

    renderFavoritesListOnly();
    return sectionEl;
  };

  const renderPlaylistsTab = () => {
    const createdPls = profileData.playlists || [];
    const likedPls = profileData.likedPlaylists || [];
    const pls = playlistsSubTab === "created" ? createdPls : likedPls;
    const isOwnProfile = Boolean(store.session.user && profileData?.user?.id === store.session.user.id);
    const hasFavs = (profileData.favorites || []).length > 0;

    const subTabs = [
      { id: "created", label: "Створені", count: createdPls.length },
      { id: "liked", label: "Вподобані", count: likedPls.length },
    ];

    return h(
      "section",
      { class: "card" },
      h(
        "div",
        { class: "card-head fav-card-head" },
        h(
          "div",
          { class: "fav-head-title" },
          h("h2", null, icon("playlist"), "Плейлисти"),
          h(
            "div",
            { class: "selector-bar", role: "tablist" },
            ...subTabs.map((tb) =>
              h(
                "button",
                {
                  type: "button",
                  role: "tab",
                  "aria-selected": String(playlistsSubTab === tb.id),
                  onclick: () => {
                    if (playlistsSubTab === tb.id) return;
                    playlistsSubTab = tb.id;
                    render();
                  },
                },
                tb.label,
                h("span", { class: "count num" }, String(tb.count)),
              ),
            ),
          ),
        ),
        isOwnProfile && playlistsSubTab === "created"
          ? h(
              "div",
              { class: "row-actions" },
              hasFavs
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "btn sm",
                      onclick: () =>
                        openPlaylistFormDialog({
                          fromFavorites: true,
                          onSaved: (created) => {
                            if (created?.id) navigate(playlistRoute(created.id));
                            else fetchProfile({ silent: true });
                          },
                        }),
                    },
                    icon("heartFilled", "sm"),
                    "З «Обраного»",
                  )
                : null,
              h(
                "button",
                {
                  type: "button",
                  class: "btn accent cta sm",
                  onclick: () =>
                    openPlaylistFormDialog({
                      onSaved: (created) => {
                        if (created?.id) navigate(playlistRoute(created.id));
                        else fetchProfile({ silent: true });
                      },
                    }),
                },
                icon("playlistCreate", "sm"),
                "Створити плейлист",
              ),
            )
          : null,
      ),
      pls.length
        ? (() => {
            let plViewMode = loadViewMode(LS_PLAYLISTS_VIEW_MODE, "compact");
            const gridHost = h("div");
            const renderProfilePlaylistsGrid = () => {
              gridHost.replaceChildren(
                h(
                  "div",
                  { class: `pl-grid is-view-${plViewMode}` },
                  ...pls.map((pl) =>
                    createPlaylistCardEl(pl, {
                      viewMode: plViewMode,
                      onChanged: () => fetchProfile({ silent: true }),
                    }),
                  ),
                ),
              );
            };
            const switcher = createViewModeSwitcher({
              value: plViewMode,
              ariaLabel: "Вигляд плейлистів",
              onChange: (nextMode) => {
                plViewMode = nextMode;
                saveViewMode(LS_PLAYLISTS_VIEW_MODE, nextMode);
                renderProfilePlaylistsGrid();
              },
            });
            renderProfilePlaylistsGrid();
            return h(
              "div",
              { class: "profile-pl-wrap" },
              h("div", { class: "profile-pl-bar" }, switcher.el),
              gridHost,
            );
          })()
        : h(
            "div",
            { class: "empty", style: { padding: "40px 20px" } },
            icon("playlist"),
            h(
              "p",
              null,
              playlistsSubTab === "liked"
                ? "Вподобаних публічних плейлистів ще немає"
                : isOwnProfile
                ? "У вас ще немає плейлистів. Створіть добірку улюблених треків!"
                : "У цього учасника ще немає публічних плейлистів",
            ),
          ),
    );
  };

  const renderWallTab = () => {
    const user = profileData.user;
    const isOwn = Boolean(store.session.user && store.session.user.id === user.id);
    const isAdmin = Boolean(store.session.isAdmin);
    const canPost = Boolean(store.session.user && (user.wallEnabled || isOwn || isAdmin));
    const nowMs = getServerNowMs();

    const filterDefs = [
      { id: "all", label: "Усі", count: wallCounts.all },
      { id: "dedication", label: "Присвяти", iconName: "mail", count: wallCounts.dedication },
      { id: "post", label: "Дописи", count: wallCounts.post },
    ];

    const textArea = h("textarea", {
      class: "textbox",
      rows: 2,
      maxlength: 300,
      placeholder: `Напишіть привіт на стіні ${user.username} (до 300 символів)…`,
    });
    const counterEl = h("span", { class: "muted num", style: { fontSize: "0.75rem" } }, "0 / 300");
    textArea.addEventListener("input", () => {
      counterEl.textContent = `${textArea.value.length} / 300`;
    });

    const submitPost = async () => {
      const txt = textArea.value.trim();
      if (!txt || wallPosting) return;
      wallPosting = true;
      try {
        await apiRequest(`/api/users/${encodeURIComponent(user.username)}/wall`, {
          method: "POST",
          body: { text: txt },
        });
        textArea.value = "";
        showToast("Допис опубліковано на стіні!", "ok");
        await fetchWall({ append: false });
      } catch (err) {
        showToast(err.message || "Не вдалося опублікувати допис", "err");
      } finally {
        wallPosting = false;
      }
    };

    const formBlock = canPost
      ? h(
          "div",
          { class: "profile-wall-form" },
          textArea,
          h(
            "div",
            { class: "profile-wall-form-foot" },
            counterEl,
            h("button", { type: "button", class: "btn sm accent", disabled: wallPosting, onclick: submitPost }, "Опублікувати"),
          ),
        )
      : !store.session.user
      ? h("p", { class: "muted profile-wall-notice" }, "Увійдіть у профіль, щоб залишати дописи на стіні.")
      : h("p", { class: "muted profile-wall-notice" }, icon("lock", "sm"), " Власник закрив стіну для нових дописів.");

    const feedNodes = wallLoading && !wallItems.length
      ? [h("div", { class: "empty", style: { padding: "32px 16px" } }, h("p", null, "Завантаження стіни…"))]
      : wallError && !wallItems.length
      ? [h("div", { class: "empty" }, h("p", null, wallError),
          h("button", { type: "button", class: "btn sm", onclick: () => fetchWall() }, "Спробувати знову"))]
      : !wallItems.length
      ? [h("div", { class: "empty", style: { padding: "36px 16px" } }, icon("chat"), h("p", null, "На стіні ще немає дописів або присвят"))]
      : wallItems.map((it) => {
          const author = it.author || {};
          const avEl = author.avatar
            ? h("div", { class: "persona is-sm" }, h("img", { src: mediaUrl(author.avatar), alt: author.username || "" }))
            : h("div", { class: "persona is-sm" }, (author.username || "?").slice(0, 1).toUpperCase());

          const authorLink = author.id
            ? h(
                "a",
                {
                  href: routeHref(profileRoute(author.username)),
                  class: "meta-link",
                  onclick: (e) => {
                    e.preventDefault();
                    navigate(profileRoute(author.username));
                  },
                },
                author.username,
              )
            : h("strong", null, author.username || "Слухач");

          if (it.kind === "dedication") {
            const tr = it.track || {};
            const avail = tr.id ? getTrackAvailability(tr, store.radio, nowMs) : null;
            return h(
              "article",
              { class: "profile-wall-item is-dedication" },
              h(
                "div",
                { class: "profile-wall-item-head" },
                avEl,
                authorLink,
                h("span", { class: "badge accent" }, icon("mail", "sm"), "Присвятив(ла) трек"),
                h("span", { class: "muted time" }, fmtRelativeTime(it.createdAt)),
              ),
              it.text ? h("p", { class: "profile-wall-text" }, `«${it.text}»`) : null,
              h(
                "div",
                { class: "profile-wall-track-card" },
                createPosterEl(tr.animePoster, tr.animeTitle, "thumb poster"),
                h(
                  "div",
                  { class: "row-main" },
                  h("strong", null, tr.title || "Трек"),
                  h("small", null, renderMetaLinks(tr)),
                ),
                tr.id
                  ? h(
                      "div",
                      { class: "row-actions" },
                      createPreviewButton(tr, { size: "sm" }),
                      h(
                        "button",
                        {
                          type: "button",
                          class: `btn sm${avail?.canOrder ? " accent" : ""}`,
                          disabled: !avail?.canOrder,
                          onclick: () => quickOrderTrack(tr),
                        },
                        avail?.canOrder ? "+ В етер" : "Черга/КД",
                      ),
                    )
                  : null,
              ),
            );
          }

          return h(
            "article",
            { class: "profile-wall-item" },
            h(
              "div",
              { class: "profile-wall-item-head" },
              avEl,
              authorLink,
              h("span", { class: "muted time" }, fmtRelativeTime(it.createdAt)),
              it.canDelete
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "btn subtle sm icon-only profile-wall-del",
                      title: "Видалити допис",
                      onclick: async () => {
                        try {
                          await apiRequest(`/api/users/${encodeURIComponent(user.username)}/wall/${encodeURIComponent(it.id)}`, {
                            method: "DELETE",
                          });
                          showToast("Допис видалено", "info");
                          fetchWall({ append: false });
                        } catch (err) {
                          showToast(err.message || "Не вдалося видалити допис", "err");
                        }
                      },
                    },
                    icon("x", "sm"),
                  )
                : null,
            ),
            h("p", { class: "profile-wall-text" }, it.text),
          );
        });

    return h(
      "section",
      { class: "card profile-wall-card" },
      h(
        "div",
        { class: "card-head fav-card-head" },
        h("h2", null, icon("chat"), "Стіна та присвяти"),
        h(
          "div",
          { class: "selector-bar", role: "tablist" },
          ...filterDefs.map((f) =>
            h(
              "button",
              {
                type: "button",
                role: "tab",
                "aria-selected": String(wallFilter === f.id),
                onclick: () => {
                  if (wallFilter === f.id) return;
                  wallFilter = f.id;
                  wallItems = [];
                  wallHasMore = false;
                  fetchWall({ append: false });
                },
              },
              f.iconName ? icon(f.iconName, "sm") : null,
              f.label,
              h("span", { class: "count num" }, String(f.count ?? 0)),
            ),
          ),
        ),
      ),
      formBlock,
      h("div", { class: "profile-wall-feed" }, ...feedNodes),
      wallHasMore
        ? h(
            "div",
            { class: "history-load-more" },
            h("button", { type: "button", class: "btn sm", disabled: wallLoading, onclick: () => fetchWall({ append: true }) }, "Завантажити ще"),
          )
        : null,
    );
  };

  const renderAchievementsTab = () => {
    const achievements = Array.isArray(profileData?.achievements) ? profileData.achievements : [];
    if (achievements.length > 0) {
      return renderAchievementsSection(achievements, {
        initialFilter: achievementsFilter,
        onFilterChange: (next) => {
          achievementsFilter = next;
        },
      });
    }
    return renderAchievementsComingSoon();
  };

  const render = () => {
    noteAction("Оновлення профілю");
    destroyFavMenus();
    favListHost = null;
    favMetaEl = null;
    const uname = resolveUsername();
    if (!uname) {
      container.replaceChildren(
        h(
          "section",
          { class: "card empty", style: { padding: "48px 20px" } },
          icon("person"),
          h("h1", { style: { font: "var(--t-subtitle)", color: "var(--text-1)" } }, "Увійдіть у профіль учасника"),
          h(
            "p",
            { style: { maxWidth: "440px" } },
            "Створіть локальний профіль або увійдіть через Hikka, щоб зберігати «Обране», закріпити свій нікнейм та бачити історію замовлень.",
          ),
          h(
            "div",
            { class: "row-actions", style: { marginTop: "8px" } },
            h(
              "button",
              {
                type: "button",
                class: "btn accent",
                onclick: () => openAuthDialog({ initialTab: "login", onSuccess: () => fetchProfile() }),
              },
              icon("person", "sm"),
              "Увійти / Реєстрація",
            ),
            h(
              "button",
              { type: "button", class: "btn", onclick: () => startHikkaOAuthRedirect() },
              hikkaIcon("sm"),
              "Увійти через Hikka",
            ),
          ),
        ),
      );
      return;
    }

    if (loading && !profileData) {
      container.replaceChildren(h("div", { class: "card empty" }, h("p", null, "Завантаження профілю…")));
      return;
    }

    if (loadError || !profileData) {
      container.replaceChildren(
        h(
          "section",
          { class: "card empty" },
          icon("person"),
          h("h2", null, loadError || "Профіль не знайдено"),
          h("button", { type: "button", class: "btn", onclick: () => navigate("/") }, "На головну"),
        ),
      );
      return;
    }

    const user = profileData.user;
    const stats = profileData.stats || {};
    const social = profileData.social || { followersCount: 0, followingCount: 0, isFollowing: false, isMutual: false };
    const isOwn = Boolean(store.session.user && store.session.user.id === user.id);
    const pres = presenceInfo(user);
    const memberSince = formatMemberSince(user.createdAt);
    const coverLayout = user.coverLayout === "classic" || user.coverLayout === "full" ? user.coverLayout : "tall";
    const isTallOrFull = coverLayout !== "classic";
    const isFull = coverLayout === "full";
    const profileHue = resolveEffectiveProfileHue(user);
    const bannerArt = createBannerArtEl({
      cover: user.cover,
      coverPreset: user.coverPreset,
      coverPosition: user.coverPosition,
    });
    const tierMeta = getBlossomTierMeta(user.premiumTier);

    const openEditor = () => navigate("/profile/edit");
    const bannerActions =
      bannerArt || isOwn
        ? h(
            "div",
            { class: "profile-banner-actions" },
            bannerArt
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "profile-banner-edit-btn is-icon",
                    title: "Показати банер повністю",
                    "aria-label": "Показати банер повністю",
                    onclick: () =>
                      openBannerLightbox({
                        cover: user.cover,
                        coverPreset: user.coverPreset,
                        title: user.cover ? `Банер · ${user.username}` : "",
                      }),
                  },
                  icon("expand", "sm"),
                )
              : null,
            isOwn
              ? h("button", { type: "button", class: "profile-banner-edit-btn", onclick: openEditor }, icon("edit", "sm"), "Змінити банер")
              : null,
          )
        : null;

    const shareProfileLink = async () => {
      const url = `${window.location.origin}${routeHref(profileRoute(user.username))}`;
      try {
        await navigator.clipboard.writeText(url);
        showToast("Посилання на профіль скопійовано!", "ok");
      } catch {
        showToast(url, "info");
      }
    };

    const toggleFollow = async () => {
      if (!store.session.user) {
        openAuthDialog({ initialTab: "login", reason: "Увійдіть, щоб підписатися на учасника" });
        return;
      }
      try {
        const method = social.isFollowing ? "DELETE" : "POST";
        const res = await apiRequest(`/api/users/${encodeURIComponent(user.username)}/follow`, { method });
        profileData.social = { ...social, ...res };
        invalidateHovercardCache(user.username);
        showToast(res.isFollowing ? `Ви підписалися на ${user.username}!` : `Ви відписалися від ${user.username}`, "ok");
        render();
      } catch (err) {
        showToast(err.message || "Помилка оновлення підписки", "err");
      }
    };

    const badgesNodes = [
      user.isAdmin ? h("span", { class: "badge accent" }, icon("shield", "sm"), "Адмін") : !tierMeta ? h("span", { class: "badge" }, "Учасник") : null,
      tierMeta ? h("span", { class: "badge accent blossom-tier-badge", title: `Blossom · ${tierMeta.name}` }, tierMeta.label) : null,
      stats.rank ? h("span", { class: "badge profile-rank-badge num", title: `Місце в загальному рейтингу з ${stats.totalUsers || 0}` }, `#${stats.rank}`) : null,
    ];

    const presenceMetaRow = h(
      "div",
      { class: "profile-presence-row" },
      h("span", { class: `presence-pill ${pres.cls}` }, h("span", { class: "presence-dot" }), pres.label),
      memberSince ? h("span", { class: "profile-member-since" }, `· На радіо з ${memberSince}`) : null,
    );

    const pinnedCard = renderPinnedTrackCard(profileData.pinnedTrack);
    const heroTopBlock = isTallOrFull
      ? h(
          "div",
          { class: `profile-cover-tall${isFull ? " is-full" : ""}` },
          bannerArt,
          h("div", { class: "profile-cover-tall-scrim", "aria-hidden": "true" }),
          bannerActions,
          h(
            "div",
            { class: "profile-tall-content" },
            h(
              "div",
              { class: "profile-tall-identity" },
              createProfileAvatarEl(user, { size: "lg", showGender: true }),
              h(
                "div",
                { class: "profile-tall-info" },
                h("div", { class: "profile-name-row" }, h("h1", null, user.username), ...badgesNodes),
                presenceMetaRow,
              ),
            ),
            pinnedCard,
            renderLevelCard(profileData.levelInfo, { onDark: true, username: user.username }),
          ),
        )
      : h(
          "div",
          { class: "profile-cover-classic-wrap" },
          h(
            "div",
            { class: `profile-cover${bannerArt ? " has-img" : ""}` },
            bannerArt,
            bannerActions,
          ),
          h(
            "div",
            { class: "profile-classic-body" },
            h(
              "div",
              { class: "profile-classic-identity" },
              createProfileAvatarEl(user, { size: "lg", showGender: true }),
              h(
                "div",
                { class: "profile-classic-info" },
                h("div", { class: "profile-name-row" }, h("h1", null, user.username), ...badgesNodes),
                presenceMetaRow,
              ),
            ),
            pinnedCard,
            renderLevelCard(profileData.levelInfo, { onDark: false, username: user.username }),
          ),
        );

    const socialButtons = buildProfileSocialButtons(user);
    const socialLinksRow = socialButtons.length
      ? h(
          "div",
          { class: "profile-links-row" },
          ...socialButtons.map((sb) => {
            if (sb.action === "copy") {
              return h(
                "button",
                {
                  type: "button",
                  class: `profile-social-btn is-${sb.id}`,
                  title: sb.title,
                  onclick: async () => {
                    try {
                      await navigator.clipboard.writeText(sb.copyValue);
                      showToast(`Discord нік ${sb.copyValue} скопійовано!`, "ok");
                    } catch {
                      showToast(sb.copyValue, "info");
                    }
                  },
                },
                renderSocialBtnGlyph(sb.id),
                h("span", null, sb.label),
              );
            }
            return h(
              "a",
              {
                href: sb.href,
                target: "_blank",
                rel: "noopener noreferrer",
                class: `profile-social-btn is-${sb.id}`,
                title: sb.title,
              },
              renderSocialBtnGlyph(sb.id),
              h("span", null, sb.label),
            );
          }),
        )
      : null;

    const followsAndActionsBar = h(
      "div",
      { class: "profile-hero-utility" },
      h(
        "div",
        { class: "profile-hero-left-actions" },
        h(
          "button",
          {
            type: "button",
            class: "profile-follow-pill",
            onclick: () => openFollowsDialog(user.username, "followers", { onChanged: () => fetchProfile({ silent: true }) }),
          },
          h("strong", { class: "num" }, String(social.followersCount ?? 0)),
          h("span", null, "Підписників"),
        ),
        h(
          "button",
          {
            type: "button",
            class: "profile-follow-pill",
            onclick: () => openFollowsDialog(user.username, "following", { onChanged: () => fetchProfile({ silent: true }) }),
          },
          h("strong", { class: "num" }, String(social.followingCount ?? 0)),
          h("span", null, "Підписок"),
        ),
        !isOwn
          ? h(
              "button",
              { type: "button", class: "hero-action-btn", onclick: toggleFollow },
              social.isMutual
                ? [icon("mutual", "sm"), " Взаємно"]
                : social.isFollowing
                ? [icon("check", "sm"), " Ви підписані"]
                : [h("span", { class: "hero-action-plus" }, "+"), "Підписатися"],
            )
          : h("button", { type: "button", class: "hero-action-btn", onclick: openEditor }, icon("edit", "sm"), "Редагувати"),
        h(
          "button",
          { type: "button", class: "hero-action-btn is-icon", title: "Поділитися профілем", "aria-label": "Поділитися профілем", onclick: shareProfileLink },
          icon("share", "sm"),
        ),
        h(
          "button",
          {
            type: "button",
            class: "hero-action-btn is-icon",
            title: "Картка слухача (PNG)",
            "aria-label": "Картка слухача (PNG)",
            onclick: () => openShareCardDialog(profileData),
          },
          icon("download", "sm"),
        ),
        isOwn && !user.hasHikka
          ? h(
              "button",
              { type: "button", class: "hero-action-btn", onclick: () => startHikkaOAuthRedirect() },
              hikkaIcon("sm"),
              "Hikka",
            )
          : null,
        isOwn
          ? h(
              "button",
              {
                type: "button",
                class: "hero-action-btn is-danger",
                onclick: async () => {
                  await logoutAccount();
                  showToast("Ви вийшли з профілю", "info");
                  navigate("/");
                },
              },
              "Вийти",
            )
          : null,
      ),
      socialLinksRow ? h("div", { class: "profile-utility-divider", "aria-hidden": "true" }) : null,
      socialLinksRow,
    );

    const listenDurStr = formatListenDuration(stats.totalListenSeconds);
    const statsStrip = renderStatsStrip([
      {
        label: "Голосів у черзі",
        value: stats.ordersCount,
        title: "Усі замовлення та голоси підтримки в черзі",
        chips: [
          stats.directOrdersCount != null && `Замовлень ${stats.directOrdersCount}`,
          stats.votesCount != null && `Підтримок ${stats.votesCount}`,
        ].filter(Boolean),
      },
      {
        label: "Прозвучало в етері",
        value: stats.playedOrdersCount,
        title: "Скільки разів замовлення реально запустилися в етері",
      },
      {
        label: "Прослуховувань",
        value: stats.listensCount,
        title: "Замовлення з увімкненим плеєром. Час охоплює також автоетер. Для давніх записів час приблизний. Зараховано після 30 с або половини треку.",
        chips: [listenDurStr, stats.listeningStarts && `Зараховано ${stats.qualifiedListens} із ${stats.listeningStarts}`].filter(Boolean),
      },
      {
        label: "В обраному",
        value: stats.favoritesCount,
        chips: stats.favoriteArtistsCount > 0 ? [`Виконавців ${stats.favoriteArtistsCount}`] : [],
      },
    ]);

    const achievementsCount = Number(stats.achievementsCount ?? 0);
    const wallCnt = Number(stats.wallItemsCount ?? 0);
    const canViewPetals = canViewProfilePetals(user);
    const tabs = [
      { id: "overview", label: "Огляд", count: null },
      { id: "favorites", label: "Обране", count: profileData.favoritesHidden ? null : ((stats.favoritesCount ?? 0) + (stats.favoriteArtistsCount ?? 0)) },
      { id: "playlists", label: "Плейлисти", count: (profileData.playlists || []).length + (profileData.likedPlaylists || []).length },
      { id: "wall", label: "Стіна", count: wallCnt > 0 ? wallCnt : null },
      { id: "achievements", label: "Досягнення", count: achievementsCount > 0 ? achievementsCount : null },
      ...(canViewPetals
        ? [{ id: "petals", label: "Пелюстки", count: txLoaded && txCounts.all > 0 ? txCounts.all : null }]
        : []),
    ];

    if (!canViewPetals && activeTab === "petals") activeTab = "overview";

    const bodyContent =
      activeTab === "overview"
        ? renderOverviewTab()
        : activeTab === "favorites"
        ? renderFavoritesTab()
        : activeTab === "playlists"
        ? renderPlaylistsTab()
        : activeTab === "wall"
        ? renderWallTab()
        : activeTab === "petals"
        ? renderPetalsTab()
        : renderAchievementsTab();

    const scopeEl = h(
      "div",
      {
        class: `profile-scope${profileHue !== null ? " has-profile-hue" : ""}`,
        style: profileHue !== null ? { "--profile-hue": String(profileHue) } : undefined,
      },
      h(
        "section",
        { class: "card profile-hero" },
        heroTopBlock,
        h(
          "div",
          { class: "profile-hero-lower" },
          user.bio ? h("p", { class: "profile-bio" }, user.bio) : null,
          followsAndActionsBar,
        ),
        statsStrip,
        h(
          "div",
          { class: "profile-tabs-bar" },
          h(
            "div",
            { class: "selector-bar", role: "tablist" },
            ...tabs.map((tb) =>
              h(
                "button",
                {
                  type: "button",
                  role: "tab",
                  "aria-selected": String(activeTab === tb.id),
                  onclick: () => {
                    activeTab = tb.id;
                    if (tb.id === "wall") return fetchWall();
                    if (tb.id === "petals") {
                      if (txLoaded) render();
                      return fetchPetalTransactions({ append: false, silent: txLoaded });
                    }
                    render();
                    if (tb.id === "overview") fetchProfile({ silent: true });
                  },
                },
                tb.label,
                tb.count !== null ? h("span", { class: "count" }, String(tb.count)) : null,
              ),
            ),
          ),
        ),
      ),
      bodyContent,
    );

    container.replaceChildren(scopeEl);
  };

  const refreshPinnedCard = () => {
    const card = container.querySelector(".profile-pinned-card");
    if (card && profileData?.pinnedTrack) card.replaceWith(renderPinnedTrackCard(profileData.pinnedTrack));
  };

  // Listener count updates also emit "radio", but don't change profile actions.
  const radioSignature = () => {
    const { current, queue, cooldowns, animeCooldowns, nightMode, stats, catalogVersion } = store.radio;
    return JSON.stringify([
      current?.id, current?.startedAt, queue?.map(({ id, votes }) => [id, votes]),
      cooldowns, animeCooldowns, nightMode, stats?.recentRequests?.[0], catalogVersion,
    ]);
  };
  let lastRadioSignature = radioSignature();
  const unsubs = [
    subscribe("presence", (msg) => {
      if (profileData?.user && msg?.userId === profileData.user.id && profileData.user.presence !== "hidden") {
        profileData.user.presence = msg.presence;
        if (msg.lastSeenAt) profileData.user.lastSeenAt = msg.lastSeenAt;
        const pill = container.querySelector(".profile-presence-row .presence-pill");
        if (pill) {
          const pres = presenceInfo(profileData.user);
          pill.className = `presence-pill ${pres.cls}`;
          pill.replaceChildren(h("span", { class: "presence-dot" }), pres.label);
        }
      }
    }),
    subscribe("radio", () => {
      const next = radioSignature();
      if (next === lastRadioSignature) return;
      lastRadioSignature = next;
      if (!profileData) return;
      if (activeTab === "favorites" && favListHost) {
        refreshPinnedCard();
        renderFavoritesListOnly();
      } else {
        scheduleRefresh();
      }
    }),
    subscribe("favorites", () => {
      if (profileData) scheduleRefresh();
    }),
    subscribe("favoriteArtists", () => {
      if (profileData) scheduleRefresh();
    }),
    subscribe("playlists", () => {
      if (profileData) scheduleRefresh();
    }),
    subscribe("session", () => {
      const targetUser = profileData?.user;
      if (!canViewProfilePetals(targetUser)) {
        resetPetalTransactions();
        if (activeTab === "petals") activeTab = "overview";
      } else if (txLoaded || activeTab === "petals") {
        const isOwnTarget = Boolean(store.session.user && store.session.user.id === targetUser.id);
        const curBal = isOwnTarget ? Number(store.session.user?.blossomBalance ?? 0) : null;
        if (!txLoaded || txOwnerId !== targetUser.id || (isOwnTarget && txLastBalance !== curBal)) {
          fetchPetalTransactions({ append: false, silent: txLoaded });
        }
      }
      if (!routeUsername) fetchProfile();
      else render();
    }),
  ];

  const cdTimer = setInterval(() => {
    if (activeTab === "overview") {
      tickCooldownBadges(container, render);
      return;
    }
    if (profileData?.pinnedTrack) tickCooldownBadges(container.querySelector(".profile-pinned-card"), refreshPinnedCard);
    if (activeTab !== "favorites" || !favListHost) return;
    tickCooldownBadges(favListHost, renderFavoritesListOnly);
  }, 1000);

  fetchProfile();
  return () => {
    disposed = true;
    clearTimeout(refreshTimer);
    profileRequest?.abort();
    wallRequest?.abort();
    txRequest?.abort();
    destroyFavMenus();
    clearInterval(cdTimer);
    unsubs.forEach((fn) => fn());
  };
}
