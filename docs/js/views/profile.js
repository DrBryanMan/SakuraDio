/** Participant Profile view (/profile and /u/:username):
 *  Hero (classic/tall artistic banners, Blossom avatar rings, bare gender icon, Level/XP, unified social links, Share Card PNG),
 *  Overview (Pinned Track, Annual Monthly Heatmap + Daily Streak, Top-3 Favorite Animes Showcase, Top Tracks/Animes/Artists, Recent Orders + Full History),
 *  Favorites (type/mood/shared filters, total duration, random order),
 *  Playlists (Created / Liked),
 *  Wall & Dedications, Achievements.
 */

import { createPosterEl, fmtRelativeTime, h, icon } from "../core/dom.js";
import { mediaUrl } from "../core/config.js";
import { getBlossomTierMeta, getServerNowMs, store, subscribe } from "../core/store.js";
import { apiRequest, logoutAccount } from "../core/api.js";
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
  createFavoriteButton,
  openAuthDialog,
  startHikkaOAuthRedirect,
} from "../components/auth-dialog.js";
import {
  renderAnimeLink,
  renderAnimeTrackCards,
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
} from "../components/profile-banners.js";
import {
  openEditProfileDialog,
  openFollowsDialog,
} from "../components/profile-dialogs.js";
import { openShareCardDialog } from "../components/profile-share-card.js";
import { invalidateHovercardCache } from "../components/profile-hovercard.js";
import { showToast } from "../components/toast.js";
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

function renderLevelCard(levelInfo, { onDark = false } = {}) {
  const lvl = levelInfo || { level: 1, title: "Новачок етеру", xp: 0, currentLevelXp: 0, nextLevelXp: 100, remainingXp: 100, progressPct: 0, isMaxLevel: false };
  const pct = Math.max(0, Math.min(100, Number(lvl.progressPct || 0)));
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
      h("span", { class: "profile-level-pct num" }, lvl.isMaxLevel ? "MAX" : `${pct}%`),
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
  let activeTab = "overview"; // overview | favorites | playlists | wall | achievements
  let achievementsFilter = "all";
  let topStatsTab = "tracks"; // tracks | animes | artists
  let recentActivityTab = "orders"; // orders | votes
  let playlistsSubTab = "created"; // created | liked
  let favFilter = "";
  let favType = "ALL"; // ALL | OP | ED | OST
  let favMood = "ALL"; // ALL | calm | balanced | energetic | intense
  let favSharedOnly = false;
  let favSort = "date"; // date | alpha
  let favListHost = null;
  let favMetaEl = null;

  // Wall tab state
  let wallFilter = "all"; // all | dedication | post
  let wallItems = [];
  let wallCounts = { all: 0, post: 0, dedication: 0 };
  let wallHasMore = false;
  let wallLoadedForUser = null;
  let wallLoading = false;
  let wallPosting = false;

  let profileData = null;
  let loadError = "";
  let loading = true;
  let disposed = false;

  const resolveUsername = () => routeUsername || store.session.user?.username || null;

  const fetchProfile = async ({ silent = false } = {}) => {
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
    try {
      const data = await apiRequest(`/api/users/${encodeURIComponent(uname)}`);
      if (disposed) return;
      profileData = data;
      loadError = "";
    } catch (err) {
      if (disposed) return;
      loadError = err.message || "Не вдалося завантажити профіль";
      profileData = null;
    } finally {
      if (!disposed) {
        loading = false;
        render();
      }
    }
  };

  const fetchWall = async ({ append = false } = {}) => {
    const uname = profileData?.user?.username;
    if (!uname) return;
    wallLoading = true;
    render();
    try {
      const offset = append ? wallItems.length : 0;
      const res = await apiRequest(
        `/api/users/${encodeURIComponent(uname)}/wall?kind=${encodeURIComponent(wallFilter)}&offset=${offset}&limit=20`,
      );
      if (disposed) return;
      wallLoadedForUser = uname;
      wallCounts = res.counts || wallCounts;
      wallHasMore = Boolean(res.hasMore);
      wallItems = append ? [...wallItems, ...(res.items || [])] : [...(res.items || [])];
      if (profileData?.stats) {
        profileData.stats.wallItemsCount = wallCounts.all ?? wallItems.length;
      }
    } catch (err) {
      if (!disposed) showToast(err.message || "Не вдалося завантажити стіну", "err");
    } finally {
      if (!disposed) {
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
        h("span", { class: "badge accent" }, "📌 Трек-візитівка"),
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
          h(
            "button",
            {
              type: "button",
              class: `btn sm${avail?.canOrder ? " accent" : ""}`,
              disabled: !avail?.canOrder,
              onclick: () => quickOrderTrack(track),
            },
            avail?.canOrder ? icon("add", "sm") : null,
            avail?.canOrder ? "Замовити" : avail?.status === "playing" ? "Грає" : "Черга/КД",
          ),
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
        h("div", { class: "profile-streak-val num" }, `🔥 ${streak.current || 0} дн.`),
        h("div", { class: "muted", style: { fontSize: "0.78rem" } }, "замовлень поспіль"),
      ),
      h(
        "div",
        { class: "profile-streak-stats" },
        h(
          "div",
          { class: "profile-streak-mini" },
          h("span", { class: "muted" }, "Рекорд"),
          h("strong", { class: "num" }, `${streak.best || 0} дн.`),
        ),
        h(
          "div",
          { class: "profile-streak-mini" },
          h("span", { class: "muted" }, "Усього"),
          h("strong", { class: "num" }, `${streak.totalActiveDays || 0} дн.`),
        ),
      ),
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
                onclick: () =>
                  openEditProfileDialog(profileData.user, {
                    favorites: profileData.favorites || [],
                    pinnedTrack: profileData.pinnedTrack || null,
                    onSaved: () => {
                      invalidateHovercardCache(profileData.user.username);
                      fetchProfile();
                    },
                  }),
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
                  "У каталог →",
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
                    h(
                      "button",
                      {
                        type: "button",
                        class: `btn subtle sm icon-only${avail?.canOrder ? " accent" : ""}`,
                        disabled: !avail?.canOrder,
                        title: avail?.canOrder ? "Замовити в етер" : "Зараз недоступний",
                        onclick: () => quickOrderTrack(tr),
                      },
                      icon("add", "sm"),
                    ),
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
    const pinnedCard = renderPinnedTrackCard(profileData.pinnedTrack);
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
          h("h2", null, icon("trophy"), "Найчастіше замовлені"),
          h("div", { class: "selector-bar profile-pill-tabs", role: "tablist" }, ...topTabBtns),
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
          h("h2", null, icon("history"), "Останні голоси та замовлення"),
          h("div", { class: "selector-bar profile-pill-tabs", role: "tablist" }, ...activityTabBtns),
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
            h("div", { class: "profile-blossom-icon", "aria-hidden": "true" }, "🌸"),
            h(
              "div",
              { class: "profile-blossom-copy" },
              h("h2", null, "Пелюстки"),
              h("p", null, "Запрошуйте друзів і отримуйте пелюстки разом."),
              h("button", { type: "button", class: "btn sm", onclick: () => navigate("/premium") }, "Запросити друзів"),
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
            h("div", { class: "profile-blossom-icon profile-premium-icon", "aria-hidden": "true" }, activeTierMeta ? activeTierMeta.icon : icon("star")),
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
      pinnedCard,
      activityStreakRow,
      showcaseCard,
      overviewContent,
    );
  };

  const renderFavoritesListOnly = () => {
    if (!favListHost || !profileData) return;
    const allFavs = profileData.favorites || [];
    const isOwn = Boolean(store.session.user && profileData?.user?.id === store.session.user.id);
    const filtered = filterFavoritesEnhanced(allFavs, {
      query: favFilter,
      type: favType,
      mood: favMood,
      onlyShared: !isOwn && favSharedOnly,
      myFavoriteIds: store.favoriteTrackIds,
    });

    const groups = groupAndSortFavorites(filtered, favSort);
    if (favMetaEl) {
      const durStr = formatFavoritesDuration(filtered);
      const statPills = [
        h(
          "span",
          { class: "badge fav-stat-pill num", title: "Кількість аніме-тайтлів" },
          icon("tv", "sm"),
          h("span", { class: "fav-stat-label" }, "Тайтлів"),
          h("strong", null, String(groups.length)),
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
      favMetaEl.replaceChildren(...statPills);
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

    favListHost.replaceChildren(
      renderAnimeTrackCards(groups, { nowMs: getServerNowMs(), showArtist: true }),
    );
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
    const isOwnProfile = Boolean(store.session.user && profileData?.user?.id === store.session.user.id);
    const sharedCount =
      !isOwnProfile && store.session.user
        ? allFavs.filter((tr) => store.favoriteTrackIds.has(tr.id)).length
        : 0;

    favMetaEl = h("div", { class: "fav-summary-meta" });
    favListHost = h("div", { class: "fav-list-host" });

    const sortOptions = [
      { id: "date", label: "За датою" },
      { id: "alpha", label: "За алфавітом" },
    ];
    const sortBtns = sortOptions.map((opt) =>
      h(
        "button",
        {
          type: "button",
          role: "radio",
          "aria-checked": String(favSort === opt.id),
          onclick: () => {
            favSort = opt.id;
            sortBtns.forEach((btn, idx) => btn.setAttribute("aria-checked", String(sortOptions[idx].id === favSort)));
            renderFavoritesListOnly();
          },
        },
        opt.label,
      ),
    );

    const typeOpts = ["ALL", "OP", "ED", "OST"];
    const typeBtns = typeOpts.map((tp) =>
      h(
        "button",
        {
          type: "button",
          role: "radio",
          "aria-checked": String(favType === tp),
          onclick: () => {
            favType = tp;
            typeBtns.forEach((b, i) => b.setAttribute("aria-checked", String(typeOpts[i] === favType)));
            renderFavoritesListOnly();
          },
        },
        tp === "ALL" ? "Усі" : tp,
      ),
    );

    const moodOpts = [
      { id: "ALL", label: "Будь-який настрій" },
      { id: "calm", label: "🌙 Спокій" },
      { id: "balanced", label: "⚖ Баланс" },
      { id: "energetic", label: "⚡ Енергія" },
      { id: "intense", label: "🔥 Драйв" },
    ];
    const moodBtns = moodOpts.map((m) =>
      h(
        "button",
        {
          type: "button",
          role: "radio",
          "aria-checked": String(favMood === m.id),
          onclick: () => {
            favMood = m.id;
            moodBtns.forEach((b, i) => b.setAttribute("aria-checked", String(moodOpts[i].id === favMood)));
            renderFavoritesListOnly();
          },
        },
        m.label,
      ),
    );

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
            `✨ Лише спільні · ${sharedCount}`,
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
              class: "btn sm accent",
              title: "Обрати випадковий доступний трек із поточної вибірки та замовити в етер",
              onclick: () => {
                const currentFiltered = filterFavoritesEnhanced(allFavs, {
                  query: favFilter,
                  type: favType,
                  mood: favMood,
                  onlyShared: !isOwnProfile && favSharedOnly,
                  myFavoriteIds: store.favoriteTrackIds,
                });
                const picked = pickRandomAvailableTrack(currentFiltered, store.radio, getServerNowMs());
                if (!picked) {
                  showToast("Серед відфільтрованих треків зараз немає доступних для замовлення (КД/черга)", "info");
                  return;
                }
                quickOrderTrack(picked);
              },
            },
            "🎲 Випадковий трек",
          )
        : null;

    const sectionEl = h(
      "section",
      { class: "card" },
      h(
        "div",
        { class: "card-head fav-card-head" },
        h("div", { class: "fav-head-title" }, h("h2", null, icon("heartFilled"), "Обране"), favMetaEl),
        allFavs.length > 0
          ? h(
              "div",
              { class: "fav-controls" },
              randomBtn,
              isOwnProfile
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
                : null,
              h("div", { class: "segmented", role: "radiogroup" }, ...sortBtns),
              h("div", { class: "textbox-wrap fav-search-wrap" }, searchIn, icon("search")),
            )
          : null,
      ),
      allFavs.length > 0
        ? h(
            "div",
            { class: "profile-fav-filterbar" },
            h("div", { class: "segmented", role: "radiogroup", "aria-label": "Тип треку" }, ...typeBtns),
            h("div", { class: "segmented", role: "radiogroup", "aria-label": "Настрій" }, ...moodBtns),
            sharedBtn,
          )
        : null,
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

    if (wallLoadedForUser !== user.username && !wallLoading) {
      fetchWall({ append: false });
    }

    const filterDefs = [
      { id: "all", label: "Усі", count: wallCounts.all },
      { id: "dedication", label: "💌 Присвяти", count: wallCounts.dedication },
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
      : h("p", { class: "muted profile-wall-notice" }, "🔒 Власник закрив стіну для нових дописів.");

    const feedNodes = wallLoading && !wallItems.length
      ? [h("div", { class: "empty", style: { padding: "32px 16px" } }, h("p", null, "Завантаження стіни…"))]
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
                h("span", { class: "badge accent" }, "💌 Присвятив(ла) трек"),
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
                  fetchWall({ append: false });
                },
              },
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
    const isTall = (user.coverLayout || "tall") === "tall";
    const profileHue = resolveEffectiveProfileHue(user);
    const bannerArt = createBannerArtEl({ cover: user.cover, coverPreset: user.coverPreset });
    const tierMeta = getBlossomTierMeta(user.premiumTier);

    const openEditor = () =>
      openEditProfileDialog(user, {
        favorites: profileData.favorites || [],
        pinnedTrack: profileData.pinnedTrack || null,
        onSaved: (updated) => {
          invalidateHovercardCache(user.username);
          if (routeUsername && updated?.username && updated.username !== routeUsername) {
            navigate(profileRoute(updated.username), { replace: true });
          } else {
            fetchProfile();
          }
        },
      });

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

    const heroTopBlock = isTall
      ? h(
          "div",
          { class: "profile-cover-tall" },
          bannerArt,
          h("div", { class: "profile-cover-tall-scrim", "aria-hidden": "true" }),
          isOwn
            ? h("button", { type: "button", class: "profile-banner-edit-btn", onclick: openEditor }, icon("edit", "sm"), "Змінити банер")
            : null,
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
            renderLevelCard(profileData.levelInfo, { onDark: true }),
          ),
        )
      : h(
          "div",
          { class: "profile-cover-classic-wrap" },
          h(
            "div",
            { class: `profile-cover${bannerArt ? " has-img" : ""}` },
            bannerArt,
            isOwn
              ? h("button", { type: "button", class: "profile-banner-edit-btn", onclick: openEditor }, icon("edit", "sm"), "Змінити банер")
              : null,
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
            renderLevelCard(profileData.levelInfo, { onDark: false }),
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
                ? "🤝 Взаємно"
                : social.isFollowing
                ? "✓ Ви підписані"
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
    const statsStrip = h(
      "div",
      { class: "profile-stats-strip" },
      h(
        "div",
        { class: "profile-stat-item", title: "Усі замовлення та голоси підтримки в черзі" },
        h("span", { class: "profile-stat-val num" }, String(stats.ordersCount ?? 0)),
        h("span", { class: "profile-stat-lbl" }, "Голосів у черзі"),
      ),
      h(
        "div",
        { class: "profile-stat-item", title: "Скільки разів замовлення реально запустилися в етері" },
        h("span", { class: "profile-stat-val num" }, String(stats.playedOrdersCount ?? 0)),
        h("span", { class: "profile-stat-lbl" }, "Прозвучало в етері"),
      ),
      h(
        "div",
        { class: "profile-stat-item", title: "Прослухано замовлених треків із увімкненим плеєром" },
        h(
          "div",
          { class: "profile-stat-val-row" },
          h("span", { class: "profile-stat-val num" }, String(stats.listensCount ?? 0)),
          listenDurStr ? h("span", { class: "profile-stat-sub num" }, listenDurStr) : null,
        ),
        h("span", { class: "profile-stat-lbl" }, "Прослуховувань"),
      ),
      h(
        "div",
        { class: "profile-stat-item" },
        h("span", { class: "profile-stat-val num" }, String(stats.favoritesCount ?? 0)),
        h("span", { class: "profile-stat-lbl" }, "В обраному"),
      ),
    );

    const achievementsCount = Number(stats.achievementsCount ?? 0);
    const wallCnt = Number(stats.wallItemsCount ?? 0);
    const tabs = [
      { id: "overview", label: "Огляд", count: null },
      { id: "favorites", label: "Обране", count: profileData.favoritesHidden ? null : (stats.favoritesCount ?? 0) },
      { id: "playlists", label: "Плейлисти", count: (profileData.playlists || []).length + (profileData.likedPlaylists || []).length },
      { id: "wall", label: "Стіна", count: wallCnt > 0 ? wallCnt : null },
      { id: "achievements", label: "Досягнення", count: achievementsCount > 0 ? achievementsCount : null },
    ];

    const bodyContent =
      activeTab === "overview"
        ? renderOverviewTab()
        : activeTab === "favorites"
        ? renderFavoritesTab()
        : activeTab === "playlists"
        ? renderPlaylistsTab()
        : activeTab === "wall"
        ? renderWallTab()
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
                    render();
                    if (tb.id === "overview") fetchProfile({ silent: true });
                    if (tb.id === "wall") fetchWall({ append: false });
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

  const unsubs = [
    subscribe("presence", (msg) => {
      if (profileData?.user && msg?.userId === profileData.user.id && profileData.user.presence !== "hidden") {
        profileData.user.presence = msg.presence;
        if (msg.lastSeenAt) profileData.user.lastSeenAt = msg.lastSeenAt;
        render();
      }
    }),
    subscribe("radio", () => {
      if (!profileData) return;
      if (activeTab === "favorites" && favListHost) {
        renderFavoritesListOnly();
      } else {
        fetchProfile({ silent: true });
      }
    }),
    subscribe("favorites", () => {
      if (profileData) fetchProfile({ silent: true });
    }),
    subscribe("playlists", () => {
      if (profileData) fetchProfile({ silent: true });
    }),
    subscribe("session", () => {
      if (!routeUsername) fetchProfile();
      else render();
    }),
  ];

  const cdTimer = setInterval(() => {
    if (activeTab !== "favorites" || !favListHost) return;
    tickCooldownBadges(favListHost, renderFavoritesListOnly);
  }, 1000);

  fetchProfile();
  return () => {
    disposed = true;
    clearInterval(cdTimer);
    unsubs.forEach((fn) => fn());
  };
}
