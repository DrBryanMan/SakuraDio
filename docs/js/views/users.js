/** Users Leaderboard & Top Orders Statistics view (/users). */

import { createPosterEl, debounce, fmtRelativeTime, h, icon, tierBadge } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { mediaUrl } from "../core/config.js";
import { getAllTracksFlat, getBlossomTierMeta, getServerNowMs, store, subscribe } from "../core/store.js";
import { apiRequest } from "../core/api.js";
import { mountLeaderboard } from "../components/virtual-list.js";
import { noteAction } from "../core/diagnostics.js";
import { getTrackAvailability } from "../core/catalog-logic.js";
import { formatLastSeenVerb } from "../core/profile-logic.js";
import { filterAndSortUsers, filterTopStatsItems } from "../core/stats-logic.js";
import { navigate, profileRoute } from "../core/router.js";
import { createFavoriteButton, createUserMentionEl } from "../components/auth-dialog.js";
import { hikkaIcon } from "../components/hikka-icon.js";
import { quickOrderTrack } from "../components/order-dialog.js";
import { renderAnimeLink, renderMetaLinks, tickCooldownBadges } from "../components/anime-cards.js";

function rankBadgeEl(index, isRanked) {
  const rank = index + 1;
  let tier = "";
  if (isRanked) {
    if (rank === 1) tier = " is-gold";
    else if (rank === 2) tier = " is-silver";
    else if (rank === 3) tier = " is-bronze";
  }
  return h("span", { class: `rank-badge num${tier}` }, `#${rank}`);
}

function presencePillEl(user) {
  if (user.presence === "hidden") {
    return h(
      "span",
      { class: "presence-pill is-offline" },
      h("span", { class: "presence-dot" }),
      "Приховано",
    );
  }
  if (user.presence === "listening") {
    return h(
      "span",
      { class: "presence-pill is-listening" },
      h("span", { class: "presence-dot" }),
      "Слухає",
    );
  }
  if (user.presence === "online") {
    return h(
      "span",
      { class: "presence-pill is-online" },
      h("span", { class: "presence-dot" }),
      "Онлайн",
    );
  }
  const seen = user.lastSeenAt ? ` · ${formatLastSeenVerb(user.gender)} ${fmtRelativeTime(user.lastSeenAt)}` : "";
  return h(
    "span",
    { class: "presence-pill is-offline" },
    h("span", { class: "presence-dot" }),
    `Офлайн${seen}`,
  );
}

function renderTopRequestersRow(requesters) {
  const list = Array.isArray(requesters) ? requesters.slice(0, 5) : [];
  if (!list.length) return null;
  const nodes = [];
  list.forEach((req, idx) => {
    if (idx > 0) nodes.push(" · ");
    nodes.push(createUserMentionEl(req.nick, req.username));
    nodes.push(h("span", { class: "req-mini-count num" }, ` (${req.count}×)`));
  });
  return h("div", { class: "top-requesters-row" }, "Голосували: ", ...nodes);
}

export function mountUsersView(container) {
  let activeTab = "users"; // users | top
  let topKind = "tracks"; // tracks | animes
  let userSort = "orders"; // orders | listens | online | alpha
  let onlyFollowing = false;
  let userQuery = "";
  let topQuery = "";
  let usersData = null;
  let statsData = null;
  let statsRequest = null;
  let statsError = "";
  let usersRequest = null;
  let loading = true;
  let loadError = "";
  let disposed = false;

  let summaryHost = null;
  let tabsHost = null;
  let bodyHost = null;
  let listHost = null;
  let kindBtns = [];

  const getRadioStatsSig = () => {
    const st = store.radio.stats || {};
    const reqs = Object.entries(st.trackRequestCounts || {})
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${k}:${v}`)
      .join(",");
    const plays = Object.entries(st.trackPlayCounts || {})
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${k}:${v}`)
      .join(",");
    const recent = (st.recentRequests || []).map((r) => `${r.trackId}:${r.requestedAt}`).join(",");
    return `${reqs}|${plays}|${recent}`;
  };
  let lastStatsSig = getRadioStatsSig();

  const updateInPlace = () => {
    if (summaryHost) {
      summaryHost.replaceWith((summaryHost = renderSummaryStrip()));
    }
    renderTabsHeader();
    if (activeTab === "users") renderUsersListOnly();
  };

  const loadTop = async () => {
    if (disposed || statsRequest) return;
    const request = new AbortController();
    statsRequest = request;
    statsError = "";
    if (!statsData) renderTopListOnly();
    try {
      const data = await apiRequest("/api/stats", { signal: request.signal });
      if (!request.signal.aborted) statsData = data || { tracks: [], animes: [] };
    } catch (err) {
      if (!request.signal.aborted) statsError = err.message || "Не вдалося завантажити топ";
    } finally {
      if (!disposed && statsRequest === request) {
        statsRequest = null;
        if (activeTab === "top") {
          renderTabsHeader();
          if (statsData && !kindBtns.length) renderTabBody();
          else {
            kindBtns.forEach((btn, i) => {
              const count = btn.querySelector(".count");
              if (count) count.textContent = String(statsData?.[i ? "animes" : "tracks"]?.length ?? 0);
            });
            renderTopListOnly();
          }
        }
      }
    }
  };

  const loadActiveData = async ({ silent = false } = {}) => {
    if (disposed) return;
    usersRequest?.abort();
    const request = new AbortController();
    usersRequest = request;
    statsRequest?.abort();
    statsRequest = null;
    if (activeTab === "top") loadTop();
    else statsData = null;
    const hadData = Boolean(usersData);
    if (!silent && !hadData) {
      loading = true;
      loadError = "";
      render();
    }
    try {
      const uRes = await apiRequest("/api/users", { signal: request.signal });
      if (disposed || request.signal.aborted) return;
      usersData = uRes || { items: [], summary: {} };
      loadError = "";
    } catch (err) {
      if (disposed || request.signal.aborted) return;
      if (!usersData && !statsData) {
        loadError = err.message || "Не вдалося завантажити статистику";
      }
    } finally {
      if (!disposed && usersRequest === request) {
        usersRequest = null;
        loading = false;
        if (silent && summaryHost && bodyHost && listHost && !loadError) {
          updateInPlace();
        } else {
          render();
        }
      }
    }
  };

  const renderSummaryStrip = () => {
    const sum = usersData?.summary || {};
    const usersCount = Number(sum.usersCount ?? (usersData?.items || []).length ?? 0);
    const totalOrders = Number(sum.totalOrders ?? statsData?.totalOrders ?? 0);
    const totalPlayedOrders = Number(sum.totalPlayedOrders ?? statsData?.totalPlayedOrders ?? 0);
    const totalListens = Number(sum.totalListens ?? statsData?.totalListens ?? 0);

    return h(
      "div",
      { class: "users-summary-strip" },
      h(
        "div",
        { class: "card stat-tile" },
        h("span", { class: "stat-val num" }, String(usersCount)),
        h("span", { class: "stat-lbl" }, "Учасників"),
      ),
      h(
        "div",
        { class: "card stat-tile", title: "Усі замовлення та підтримки голосами в черзі" },
        h("span", { class: "stat-val num" }, String(totalOrders)),
        h("span", { class: "stat-lbl" }, "Голосів у черзі"),
      ),
      h(
        "div",
        { class: "card stat-tile", title: "Скільки разів замовлені треки реально запустилися в етері (без рандому)" },
        h("span", { class: "stat-val num" }, String(totalPlayedOrders)),
        h("span", { class: "stat-lbl" }, "Прозвучало в етері"),
      ),
      h(
        "div",
        { class: "card stat-tile", title: "Унікальні прослуховування замовлених треків авторизованими слухачами" },
        h("span", { class: "stat-val num" }, String(totalListens)),
        h("span", { class: "stat-lbl" }, "Прослуховувань"),
      ),
    );
  };

  let releaseList = () => {};
  const renderUsersListOnly = () => {
    if (!listHost) return;
    releaseList();
    noteAction("Оновлення списку учасників");
    const allUsers = usersData?.items || [];
    const followingSet = new Set(usersData?.myFollowingIds || []);
    const followerSet = new Set(usersData?.myFollowerIds || []);
    const items = filterAndSortUsers(allUsers, {
      query: userQuery,
      sortBy: userSort,
      onlyFollowing,
      followingIds: followingSet,
    });

    if (!items.length) {
      listHost.replaceChildren(
        h(
          "div",
          { class: "empty" },
          icon("person"),
          h("p", null, allUsers.length ? t.users.emptyFilter : t.users.emptyUsers),
        ),
      );
      return;
    }

    const canHighlightTier = userSort === "orders" || userSort === "listens";

    releaseList = mountLeaderboard(listHost, items, (u, idx) => {
      const metricVal = userSort === "listens" ? Number(u.listensCount || 0) : Number(u.ordersCount || 0);
      const isRanked = canHighlightTier && metricVal > 0;
      const initial = (u.username || "?").slice(0, 1).toUpperCase();
      const avatarEl = u.avatar
        ? h("div", { class: "persona" }, h("img", {
            src: mediaUrl(u.avatar), alt: u.username, loading: "lazy", decoding: "async",
          }))
        : h("div", { class: "persona" }, initial);

      const openProfile = () => navigate(profileRoute(u.username));
      const presenceRow = h("div", { class: "leaderboard-sub-row" }, presencePillEl(u));
      presenceRow.dataset.presenceId = u.id;

      return h(
        "div",
        {
          class: "list-row leaderboard-row",
          role: "button",
          tabindex: "0",
          title: `Відкрити профіль ${u.username}`,
          onclick: (e) => {
            if (e.target instanceof Element && e.target.closest("a, button")) return;
            openProfile();
          },
          onkeydown: (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              openProfile();
            }
          },
        },
        rankBadgeEl(idx, isRanked),
        avatarEl,
        h(
          "div",
          { class: "row-main" },
          h(
            "div",
            { class: "leaderboard-name-row" },
            h(
              "a",
              {
                href: profileRoute(u.username),
                class: "leaderboard-user-link truncate",
                onclick: (e) => {
                  e.preventDefault();
                  openProfile();
                },
              },
              u.username,
            ),
            u.isAdmin ? h("span", { class: "badge accent" }, icon("shield", "sm"), "Адмін") : null,
            (() => {
              const tm = getBlossomTierMeta(u.premiumTier);
              return tierBadge(tm);
            })(),
            u.hasHikka
              ? h("span", { class: "badge hikka-badge", title: `Hikka: @${u.hikkaUsername || ""}` }, hikkaIcon("sm"), "Hikka")
              : null,
            followingSet.has(u.id)
              ? h(
                  "span",
                  { class: "badge accent" },
                  followerSet.has(u.id) ? [icon("mutual", "sm"), " Взаємно"] : [icon("check", "sm"), " Ви підписані"],
                )
              : null,
          ),
          presenceRow,
        ),
        h(
          "div",
          { class: "user-metrics" },
          h(
            "div",
            { class: `metric-pill${userSort === "orders" ? " is-primary" : ""}`, title: "Замовлення треків та підтримка голосами в черзі" },
            h("span", { class: "metric-val num" }, String(u.ordersCount ?? 0)),
            h("span", { class: "metric-lbl" }, "Голосів"),
          ),
          h(
            "div",
            { class: "metric-pill", title: "Скільки разів замовлення учасника прозвучали в етері" },
            h("span", { class: "metric-val num" }, String(u.playedOrdersCount ?? 0)),
            h("span", { class: "metric-lbl" }, "В етері"),
          ),
          h(
            "div",
            { class: `metric-pill${userSort === "listens" ? " is-primary" : ""}`, title: "Прослухано замовлених треків із увімкненим плеєром" },
            h("span", { class: "metric-val num" }, String(u.listensCount ?? 0)),
            h("span", { class: "metric-lbl" }, "Прослух."),
          ),
          h(
            "div",
            { class: "metric-pill metric-fav", title: "Треків в обраному" },
            h("span", { class: "metric-val num" }, String(u.favoritesCount ?? 0)),
            h("span", { class: "metric-lbl" }, "Обране"),
          ),
        ),
      );
    });
  };

  const renderTopListOnly = () => {
    if (!listHost || activeTab !== "top") return;
    releaseList();
    noteAction("Оновлення топу замовлень");
    if (!statsData) {
      listHost.replaceChildren(h("div", { class: "empty" },
        h("p", null, statsError || "Завантаження статистики…"),
        statsError ? h("button", { type: "button", class: "btn accent", onclick: loadTop }, "Спробувати знову") : null,
      ));
      return;
    }

    if (topKind === "tracks") {
      const allTracks = statsData?.tracks || [];
      const items = filterTopStatsItems(allTracks, topQuery, { kind: "tracks" });
      if (!items.length) {
        listHost.replaceChildren(
          h(
            "div",
            { class: "empty" },
            icon("music"),
            h("p", null, allTracks.length ? t.users.emptyFilter : t.users.emptyTopTracks),
          ),
        );
        return;
      }

      const catalogMap = new Map(getAllTracksFlat().map((tr) => [tr.id, tr]));

      releaseList = mountLeaderboard(listHost, items, (item, idx) => {
        const catTrack = item.trackId ? catalogMap.get(item.trackId) : null;
        const avail = catTrack ? getTrackAvailability(catTrack, store.radio, getServerNowMs()) : null;
        const orderBtn = catTrack
          ? h(
              "button",
              {
                type: "button",
                class: `btn sm ${avail?.canOrder ? "accent" : ""}`,
                disabled: !avail?.canOrder,
                title: avail?.canOrder ? "Замовити трек" : "Трек зараз недоступний для замовлення",
                onclick: (e) => {
                  e.stopPropagation();
                  quickOrderTrack(catTrack);
                },
              },
              avail?.canOrder ? icon("add", "sm") : null,
              avail?.canOrder ? "Замовити" : avail?.status === "playing" ? "Грає" : "Черга/КД",
            )
          : null;

        return h(
          "div",
          { class: "list-row leaderboard-row is-static" },
          rankBadgeEl(idx, idx < 3),
          createPosterEl(item.animePoster || catTrack?.animePoster, item.animeTitle, "thumb poster"),
          h(
            "div",
            { class: "row-main" },
            h("strong", { title: item.title }, item.title),
            h("small", null, renderMetaLinks(catTrack || item)),
            renderTopRequestersRow(item.requesters),
          ),
          h(
            "div",
            { class: "user-metrics" },
            h(
              "div",
              { class: "metric-pill is-primary", title: "Замовлення та підтримки голосами в черзі" },
              h("span", { class: "metric-val num" }, String(item.totalRequests ?? 0)),
              h("span", { class: "metric-lbl" }, "Голосів"),
            ),
            h(
              "div",
              { class: "metric-pill", title: "Прозвучало в етері (без рандому)" },
              h("span", { class: "metric-val num" }, String(item.totalPlays ?? 0)),
              h("span", { class: "metric-lbl" }, "В етері"),
            ),
          ),
          catTrack
            ? h(
                "div",
                { class: "row-actions" },
                orderBtn,
                createFavoriteButton(catTrack, { size: "sm" }),
              )
            : null,
        );
      });
      return;
    }

    const allAnimes = statsData?.animes || [];
    const items = filterTopStatsItems(allAnimes, topQuery, { kind: "animes" });
    if (!items.length) {
      listHost.replaceChildren(
        h(
          "div",
          { class: "empty" },
          icon("tv"),
          h("p", null, allAnimes.length ? t.users.emptyFilter : t.users.emptyTopAnimes),
        ),
      );
      return;
    }

    releaseList = mountLeaderboard(listHost, items, (item, idx) =>
      h(
        "div",
        { class: "list-row leaderboard-row is-static" },
        rankBadgeEl(idx, idx < 3),
        createPosterEl(item.animePoster, item.animeTitle, "thumb poster"),
        h(
          "div",
          { class: "row-main" },
          h("strong", null, renderAnimeLink(item.animeTitle || "Без тайтлу")),
          renderTopRequestersRow(item.requesters),
        ),
        h(
          "div",
          { class: "user-metrics" },
          h(
            "div",
            { class: "metric-pill is-primary", title: "Замовлення та підтримки голосами за треки цього аніме" },
            h("span", { class: "metric-val num" }, String(item.totalRequests ?? 0)),
            h("span", { class: "metric-lbl" }, "Голосів"),
          ),
          h(
            "div",
            { class: "metric-pill", title: "Прозвучало в етері (без рандому)" },
            h("span", { class: "metric-val num" }, String(item.totalPlays ?? 0)),
            h("span", { class: "metric-lbl" }, "В етері"),
          ),
        ),
      )
    );
  };

  const renderTabBody = () => {
    if (!bodyHost) return;
    releaseList();
    listHost = h("div", { class: "leaderboard-host" });

    if (activeTab === "users") {
      const sortOpts = [
        { id: "orders", label: t.users.sortOrders },
        { id: "listens", label: t.users.sortListens },
        { id: "online", label: t.users.sortOnline },
        { id: "alpha", label: t.users.sortAlpha },
      ];
      const sortBtns = sortOpts.map((opt) =>
        h(
          "button",
          {
            type: "button",
            role: "radio",
            "aria-checked": String(userSort === opt.id),
            onclick: () => {
              userSort = opt.id;
              sortBtns.forEach((b, i) => b.setAttribute("aria-checked", String(sortOpts[i].id === userSort)));
              renderUsersListOnly();
            },
          },
          opt.label,
        ),
      );

      const searchIn = h("input", {
        type: "search",
        class: "textbox",
        value: userQuery,
        placeholder: t.users.searchUsersPlaceholder,
        "aria-label": t.users.searchUsersPlaceholder,
        oninput: (e) => {
          userQuery = e.target.value;
          renderUsersListOnly();
        },
      });

      const myFollowingCount = (usersData?.myFollowingIds || []).length;
      const followingBtn = store.session.user
        ? h(
            "button",
            {
              type: "button",
              class: `btn sm${onlyFollowing ? " accent" : ""}`,
              onclick: () => {
                onlyFollowing = !onlyFollowing;
                followingBtn.classList.toggle("accent", onlyFollowing);
                renderUsersListOnly();
              },
            },
            `Мої підписки · ${myFollowingCount}`,
          )
        : null;

      bodyHost.replaceChildren(
        h(
          "section",
          { class: "card" },
          h(
            "div",
            { class: "card-head fav-card-head" },
            h("div", { class: "textbox-wrap search-inline" }, searchIn, icon("search")),
            h(
              "div",
              { class: "row-actions" },
              followingBtn,
              h("div", { class: "segmented", role: "radiogroup", "aria-label": "Сортування учасників" }, ...sortBtns),
            ),
          ),
          listHost,
        ),
      );
      renderUsersListOnly();
      return;
    }

    if (!statsData) {
      kindBtns = [];
      bodyHost.replaceChildren(listHost);
      renderTopListOnly();
      return;
    }
    const kindOpts = [
      { id: "tracks", label: t.users.subTracks, count: (statsData?.tracks || []).length },
      { id: "animes", label: t.users.subAnimes, count: (statsData?.animes || []).length },
    ];
    kindBtns = kindOpts.map((opt) =>
      h(
        "button",
        {
          type: "button",
          role: "radio",
          "aria-checked": String(topKind === opt.id),
          onclick: () => {
            topKind = opt.id;
            kindBtns.forEach((b, i) => b.setAttribute("aria-checked", String(kindOpts[i].id === topKind)));
            renderTopListOnly();
          },
        },
        opt.label,
        h("span", { class: "count" }, String(opt.count)),
      ),
    );

    const searchIn = h("input", {
      type: "search",
      class: "textbox",
      value: topQuery,
      placeholder: t.users.searchTopPlaceholder,
      "aria-label": t.users.searchTopPlaceholder,
      oninput: (e) => {
        topQuery = e.target.value;
        renderTopListOnly();
      },
    });

    bodyHost.replaceChildren(
      h(
        "section",
        { class: "card" },
        h(
          "div",
          { class: "card-head fav-card-head" },
          h("div", { class: "segmented", role: "radiogroup", "aria-label": "Розділ топу" }, ...kindBtns),
          h("div", { class: "textbox-wrap search-inline" }, searchIn, icon("search")),
        ),
        listHost,
      ),
    );
    renderTopListOnly();
  };

  const renderTabsHeader = () => {
    if (!tabsHost) return;
    const tabs = [
      { id: "users", label: t.users.tabUsers, count: (usersData?.items || []).length },
      { id: "top", label: t.users.tabTopOrders, count: statsData?.tracks?.length ??
        (store.wsStatus === "connected" ? Object.keys(store.radio.stats?.trackRequestCounts || {}).length : null) },
    ];
    tabsHost.replaceChildren(
      ...tabs.map((tb) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(activeTab === tb.id),
            onclick: () => {
              activeTab = tb.id;
              renderTabsHeader();
              renderTabBody();
              if (activeTab === "top" && !statsData) loadTop();
            },
          },
          tb.label,
          tb.count === null ? null : h("span", { class: "count" }, String(tb.count)),
        ),
      ),
    );
  };

  const render = () => {
    summaryHost = null;
    tabsHost = null;
    bodyHost = null;
    listHost = null;
    kindBtns = [];

    const head = h(
      "header",
      { class: "page-head" },
      h(
        "div",
        { class: "grow" },
        h("h1", null, t.users.title),
        h("p", null, t.users.subtitle),
      ),
      h(
        "div",
        { class: "row-actions" },
        h(
          "button",
          {
            type: "button",
            class: "btn",
            onclick: () => loadActiveData(),
          },
          icon("refresh", "sm"),
          "Оновити",
        ),
      ),
    );

    if (loading && !usersData && !statsData) {
      container.replaceChildren(
        head,
        h("section", { class: "card empty" }, icon("trophy"), h("p", null, "Завантаження статистики…")),
      );
      return;
    }

    if (loadError && !usersData && !statsData) {
      container.replaceChildren(
        head,
        h(
          "section",
          { class: "card empty" },
          icon("error"),
          h("p", null, loadError),
          h("button", { type: "button", class: "btn accent", onclick: () => loadActiveData() }, "Спробувати знову"),
        ),
      );
      return;
    }

    summaryHost = renderSummaryStrip();
    tabsHost = h("div", { class: "selector-bar", role: "tablist" });
    bodyHost = h("div", { class: "users-tab-stack" });

    container.replaceChildren(head, summaryHost, tabsHost, bodyHost);
    renderTabsHeader();
    renderTabBody();
  };

  const debouncedRefresh = debounce(() => {
    if (!disposed) loadActiveData({ silent: true });
  }, 250);

  const unsubs = [
    subscribe("presence", (msg) => {
      if (!usersData?.items || !msg?.userId) return;
      const target = usersData.items.find((u) => u.id === msg.userId);
      if (target) {
        const previous = target.presence;
        target.presence = msg.presence || target.presence;
        if (msg.lastSeenAt) target.lastSeenAt = msg.lastSeenAt;
        if (activeTab !== "users") return;
        if (userSort === "online" && previous !== target.presence) renderUsersListOnly();
        else listHost?.querySelector(`[data-presence-id="${CSS.escape(target.id)}"]`)?.replaceChildren(presencePillEl(target));
      }
    }),
    subscribe("radio", () => {
      const nextSig = getRadioStatsSig();
      if (nextSig !== lastStatsSig) {
        lastStatsSig = nextSig;
        debouncedRefresh();
      } else if (activeTab === "top" && listHost) {
        renderTopListOnly();
      }
    }),
    subscribe("favorites", debouncedRefresh),
    subscribe("catalog", () => {
      if (activeTab === "top") renderTopListOnly();
    }),
  ];

  const cdTimer = setInterval(() => {
    if (activeTab === "top" && listHost) {
      tickCooldownBadges(listHost, renderTopListOnly);
    }
  }, 1000);

  loadActiveData();

  return () => {
    disposed = true;
    releaseList();
    usersRequest?.abort();
    statsRequest?.abort();
    clearInterval(cdTimer);
    unsubs.forEach((fn) => fn());
  };
}
