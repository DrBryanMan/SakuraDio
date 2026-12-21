/** Playlists Directory view (/playlists): Official, Community, My, and Liked playlists + Active Broadcast banner. */

import { debounce, h, icon } from "../core/dom.js";
import { fetchPlaylistDetailApi, fetchPlaylistsApi, togglePlaylistLikeApi } from "../core/api.js";
import { playPersonalPlaylist } from "../core/audio.js";
import { formatTotalDuration, pickRandomAvailablePlaylistTrack } from "../core/playlist-logic.js";
import { getServerNowMs, hasPersonalStreamAccess, isPlaylistLiked, store, subscribe } from "../core/store.js";
import { navigate, playlistRoute, routeHref } from "../core/router.js";
import { createUserMentionEl, openAuthDialog } from "../components/auth-dialog.js";
import { quickOrderTrack } from "../components/order-dialog.js";
import {
  createPlaylistCoverEl,
  openPlaylistFormDialog,
} from "../components/playlist-picker.js";
import {
  createViewModeSwitcher,
  loadViewMode,
  saveViewMode,
} from "../components/view-mode-switcher.js";
import { showToast } from "../components/toast.js";

export const LS_PLAYLISTS_VIEW_MODE = "sakuradio:playlists-view-mode";

/**
 * Reusable Fluent Playlist Card (shared by /playlists and /profile).
 * Supports 3 view modes: "compact" (Variant A), "list" (Variant C), "cards" (Variant V4).
 */
export function createPlaylistCardEl(pl, { onChanged = null, viewMode = "compact" } = {}) {
  const mode = viewMode === "list" || viewMode === "cards" ? viewMode : "compact";
  const isParticipant = Boolean(store.session.user);
  const liked = isParticipant && (isPlaylistLiked(pl.id) || Boolean(pl.isLiked));
  const likesCount = Number(pl.likesCount || 0);
  const isActiveLive = Boolean(pl.isActiveBroadcast || store.radio.activePlaylist?.id === pl.id);
  const tracksCount = Number(pl.tracksCount || 0);
  const durationText = formatTotalDuration(pl.totalDuration);
  const statsText = `${tracksCount} трек. · ${durationText}`;

  const likeBtn = pl.isPublic
    ? h(
        "button",
        {
          type: "button",
          class: `btn subtle sm pl-like-btn${liked ? " is-liked" : ""}${!isParticipant ? " is-guest" : ""}`,
          "aria-pressed": String(liked),
          title: !isParticipant
            ? "Увійдіть, щоб вподобати плейлист"
            : liked
            ? "Прибрати вподобання"
            : "Вподобати плейлист",
          onclick: async (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!store.session.user) {
              openAuthDialog({
                initialTab: "login",
                reason: "Увійдіть у профіль учасника, щоб вподобувати й зберігати плейлисти.",
              });
              return;
            }
            try {
              const res = await togglePlaylistLikeApi(pl.id);
              pl.isLiked = Boolean(res?.isLiked);
              if (typeof res?.likesCount === "number") pl.likesCount = res.likesCount;
              if (typeof onChanged === "function") onChanged();
            } catch (err) {
              showToast(err.message || "Не вдалося оновити вподобання", "err");
            }
          },
        },
        icon(liked ? "heartFilled" : "heart", "sm"),
        h("span", { class: "num" }, String(likesCount)),
      )
    : null;

  const authorEl = pl.ownerUsername
    ? createUserMentionEl(pl.ownerUsername, pl.ownerUsername)
    : pl.isOfficial
    ? h("span", { class: "pl-official-author" }, "sakuradio.")
    : null;

  const canPersonalPlay = hasPersonalStreamAccess() && tracksCount > 0;
  const triggerPersonalPlay = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await fetchPlaylistDetailApi(pl.id);
      if (res?.item) {
        playPersonalPlaylist(res.item, { shuffle: false });
      }
    } catch (err) {
      showToast(err.message || "Не вдалося запустити плейлист", "err");
    } finally {
      if (btn.isConnected) btn.disabled = false;
    }
  };

  const personalPlayBtn = canPersonalPlay
    ? h(
        "button",
        {
          type: "button",
          class: "btn subtle sm icon-only personal-play-btn",
          title: "Слухати плейлист в особистому потоці (Blossom Lotus)",
          "aria-label": `Слухати «${pl.title}» в особистому потоці`,
          onclick: triggerPersonalPlay,
        },
        icon("play", "sm"),
      )
    : null;

  const triggerRandomOrder = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await fetchPlaylistDetailApi(pl.id);
      const tracks = res?.item?.tracks || [];
      if (!tracks.length) {
        showToast("У цьому плейлисті ще немає треків", "info");
        return;
      }
      const { track } = pickRandomAvailablePlaylistTrack(tracks, store.radio, getServerNowMs());
      if (!track) {
        showToast("Зараз немає доступних для замовлення треків у цьому плейлисті (кулдаун, черга або у вас вже є голос)", "info", 4200);
        return;
      }
      quickOrderTrack(track);
    } catch (err) {
      showToast(err.message || "Не вдалося замовити трек із плейлиста", "err");
    } finally {
      if (btn.isConnected) btn.disabled = false;
    }
  };

  const randomOrderBtn =
    tracksCount > 0
      ? h(
          "button",
          {
            type: "button",
            class: "btn subtle sm icon-only pl-random-order-btn",
            title: "Замовити випадковий трек із плейлиста",
            "aria-label": `Замовити випадковий трек із «${pl.title}»`,
            onclick: triggerRandomOrder,
          },
          icon("musicPlus", "sm"),
        )
      : null;

  const openPlaylist = (e) => {
    e.preventDefault();
    navigate(playlistRoute(pl.id));
  };

  const titleLink = h(
    "a",
    {
      href: routeHref(playlistRoute(pl.id)),
      class: "pl-card-title",
      title: pl.title,
      onclick: openPlaylist,
    },
    pl.title,
  );

  const officialBadge = pl.isOfficial
    ? h("span", { class: "badge accent" }, icon("star", "sm"), "Офіційний")
    : null;
  const privateBadge = !pl.isPublic
    ? h("span", { class: "badge" }, icon("lock", "sm"), "Приватний")
    : null;
  const livePill = isActiveLive
    ? h("span", { class: "live-pill pl-card-live" }, icon("radio", "sm"), "В ЕТЕРІ")
    : null;

  const cardAttrs = {
    class: `card pl-card is-view-${mode}${isActiveLive ? " is-live-broadcast" : ""}`,
    onclick: (e) => {
      if (e.target instanceof Element && e.target.closest("a, button")) return;
      navigate(playlistRoute(pl.id));
    },
  };

  if (mode === "list") {
    return h(
      "article",
      cardAttrs,
      h(
        "a",
        {
          href: routeHref(playlistRoute(pl.id)),
          class: "pl-card-cover-link pl-cover-stack",
          tabindex: "-1",
          "aria-hidden": "true",
          onclick: openPlaylist,
        },
        createPlaylistCoverEl(pl, "list-cover"),
      ),
      h(
        "div",
        { class: "pl-card-body" },
        h(
          "div",
          { class: "pl-card-top" },
          titleLink,
          isActiveLive
            ? h("span", { class: "live-pill pl-card-live-inline" }, icon("radio", "sm"), "В ЕТЕРІ")
            : null,
          officialBadge,
          privateBadge,
        ),
        pl.description ? h("p", { class: "pl-card-desc" }, pl.description) : null,
        h(
          "div",
          { class: "pl-card-sub-row" },
          authorEl ? h("span", { class: "pl-card-author truncate" }, authorEl) : null,
          h("span", { class: "pl-card-stats-mobile num" }, statsText),
        ),
      ),
      h(
        "div",
        { class: "pl-card-list-stats num" },
        h("strong", null, `${tracksCount} трек.`),
        h("span", null, durationText),
      ),
      h(
        "div",
        { class: "pl-card-list-actions" },
        personalPlayBtn,
        randomOrderBtn,
        likeBtn,
        h("span", { class: "pl-card-chev", "aria-hidden": "true" }, icon("chevronRight", "sm")),
      ),
    );
  }

  if (mode === "cards") {
    const playFab = canPersonalPlay
      ? h(
          "button",
          {
            type: "button",
            class: "pl-card-play-fab",
            title: "Слухати плейлист в особистому потоці (Blossom Lotus)",
            "aria-label": `Слухати «${pl.title}» в особистому потоці`,
            onclick: triggerPersonalPlay,
          },
          icon("play", "sm"),
        )
      : h("span", { class: "pl-card-play-fab", "aria-hidden": "true" }, icon("play", "sm"));

    return h(
      "article",
      cardAttrs,
      h(
        "div",
        { class: "pl-card-sleeve" },
        h(
          "a",
          {
            href: routeHref(playlistRoute(pl.id)),
            class: "pl-card-cover-link",
            onclick: openPlaylist,
          },
          createPlaylistCoverEl(pl, "album-cover"),
          livePill,
          playFab,
        ),
      ),
      h(
        "div",
        { class: "pl-card-body" },
        h(
          "div",
          { class: "pl-card-eyebrow" },
          officialBadge,
          privateBadge,
          h("span", { class: "pl-card-stats num" }, statsText),
        ),
        titleLink,
        pl.description ? h("p", { class: "pl-card-desc" }, pl.description) : null,
        h(
          "div",
          { class: "pl-card-foot" },
          authorEl ? h("span", { class: "pl-card-author truncate" }, authorEl) : h("span"),
          h("div", { class: "row-actions" }, randomOrderBtn, likeBtn),
        ),
      ),
    );
  }

  // Default: "compact" (Variant A — compact horizontal Fluent tile)
  return h(
    "article",
    cardAttrs,
    h(
      "a",
      {
        href: routeHref(playlistRoute(pl.id)),
        class: "pl-card-cover-link",
        onclick: openPlaylist,
      },
      createPlaylistCoverEl(pl, "compact-cover"),
      livePill,
    ),
    h(
      "div",
      { class: "pl-card-body" },
      h(
        "div",
        { class: "pl-card-top" },
        titleLink,
        officialBadge || privateBadge
          ? h("div", { class: "pl-card-badges" }, officialBadge, privateBadge)
          : null,
      ),
      pl.description ? h("p", { class: "pl-card-desc" }, pl.description) : null,
      h(
        "div",
        { class: "pl-card-foot" },
        h(
          "div",
          { class: "pl-card-meta truncate" },
          authorEl ? h("span", { class: "pl-card-author" }, authorEl) : null,
          authorEl ? h("span", { class: "pl-card-dot", "aria-hidden": "true" }, " · ") : null,
          h("span", { class: "pl-card-stats num" }, statsText),
        ),
        h("div", { class: "row-actions" }, personalPlayBtn, randomOrderBtn, likeBtn),
      ),
    ),
  );
}

export function mountPlaylistsView(container) {
  let scope = "all"; // all | official | mine | liked
  let sortBy = "updated"; // updated | popular | tracks | title
  let viewMode = loadViewMode(LS_PLAYLISTS_VIEW_MODE, "compact");
  let filterText = "";
  let items = [];
  let loading = true;
  let disposed = false;
  let loadSeq = 0;

  const listHost = h("div", { class: "pl-grid-host" });
  const liveBannerHost = h("div", { hidden: true });
  const countEl = h("p");
  const scopeTabsHost = h("div", { class: "segmented", role: "tablist", "aria-label": "Категорії плейлистів" });

  const canCreate = () => Boolean(store.session.user || store.session.isAdmin);

  const loadPlaylists = async ({ silent = false } = {}) => {
    const seq = ++loadSeq;
    if (!silent) {
      loading = true;
      renderGrid();
    }
    try {
      const data = await fetchPlaylistsApi({ scope, q: filterText, sort: sortBy });
      if (disposed || seq !== loadSeq) return;
      items = Array.isArray(data?.items) ? data.items : [];
    } catch (err) {
      if (disposed || seq !== loadSeq) return;
      showToast(err.message || "Не вдалося завантажити плейлисти", "err");
      items = [];
    } finally {
      if (!disposed && seq === loadSeq) {
        loading = false;
        renderGrid();
      }
    }
  };

  const renderLiveBanner = () => {
    const active = store.radio.activePlaylist;
    if (!active?.id) {
      liveBannerHost.hidden = true;
      liveBannerHost.replaceChildren();
      return;
    }
    liveBannerHost.hidden = false;
    liveBannerHost.replaceChildren(
      h(
        "section",
        { class: "card pl-live-banner" },
        createPlaylistCoverEl(active, "sm"),
        h(
          "div",
          { class: "row-main" },
          h(
            "div",
            { class: "pl-live-banner-eyebrow" },
            h("span", { class: "live-pill" }, icon("radio", "sm"), "ТЕМАТИЧНИЙ ЕТЕР"),
            h("span", { class: "badge" }, active.mode === "sequential" ? "По порядку" : "Випадково"),
          ),
          h("strong", null, active.title),
          h(
            "small",
            null,
            `Зараз автопідбір етеру грає треки з цього плейлиста (${active.tracksCount || 0} трек.)`,
          ),
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn accent sm",
            onclick: () => navigate(playlistRoute(active.id)),
          },
          "Відкрити",
          icon("chevronRight", "sm"),
        ),
      ),
    );
  };

  const renderScopeTabs = () => {
    const signedIn = canCreate();
    const hasUser = Boolean(store.session.user);
    if (scope === "mine" && !signedIn) scope = "all";
    if (scope === "liked" && !hasUser) scope = "all";

    const defs = [
      { id: "all", label: "Усі" },
      { id: "official", label: "Від sakuradio." },
      ...(signedIn ? [{ id: "mine", label: "Мої" }] : []),
      ...(hasUser ? [{ id: "liked", label: "Вподобані" }] : []),
    ];

    scopeTabsHost.replaceChildren(
      ...defs.map((d) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(scope === d.id),
            onclick: () => {
              if (scope === d.id) return;
              scope = d.id;
              renderScopeTabs();
              loadPlaylists();
            },
          },
          d.label,
        ),
      ),
    );
  };

  const renderGrid = () => {
    countEl.textContent = loading ? "Завантаження…" : `Плейлистів: ${items.length}`;
    if (loading && !items.length) {
      listHost.replaceChildren(h("div", { class: "card empty" }, icon("playlist"), h("p", null, "Завантаження плейлистів…")));
      return;
    }
    if (!items.length) {
      const emptyMsg = filterText.trim()
        ? "За вашим запитом нічого не знайдено"
        : scope === "mine"
        ? "У вас ще немає власних плейлистів. Створіть перший!"
        : scope === "liked"
        ? "Ви ще не вподобали жодного плейлиста"
        : scope === "official"
        ? "Офіційних добірок від sakuradio. ще немає"
        : "Плейлистів ще немає — станьте першим, хто створить добірку!";

      listHost.replaceChildren(
        h(
          "div",
          { class: "card empty", style: { padding: "48px 20px" } },
          icon("playlist"),
          h("p", null, emptyMsg),
          scope !== "liked"
            ? h(
                "button",
                {
                  type: "button",
                  class: "btn accent cta",
                  onclick: handleCreateClick,
                },
                icon("playlistCreate", "sm"),
                "Створити плейлист",
              )
            : null,
        ),
      );
      return;
    }

    listHost.replaceChildren(
      h(
        "div",
        { class: `pl-grid is-view-${viewMode}` },
        ...items.map((pl) => createPlaylistCardEl(pl, { viewMode, onChanged: () => renderGrid() })),
      ),
    );
  };

  const handleCreateClick = () => {
    if (!canCreate()) {
      openAuthDialog({
        initialTab: "login",
        reason: "Увійдіть або створіть профіль учасника, щоб створювати власні плейлисти.",
        onSuccess: () => {
          renderScopeTabs();
          openPlaylistFormDialog({
            onSaved: (created) => {
              if (created?.id) navigate(playlistRoute(created.id));
              else loadPlaylists();
            },
          });
        },
      });
      return;
    }
    openPlaylistFormDialog({
      onSaved: (created) => {
        if (created?.id) navigate(playlistRoute(created.id));
        else loadPlaylists();
      },
    });
  };

  const searchInput = h("input", {
    type: "search",
    class: "textbox",
    placeholder: "Пошук за назвою, описом або автором…",
    "aria-label": "Пошук плейлистів",
    oninput: debounce((e) => {
      filterText = e.target.value;
      loadPlaylists();
    }, 180),
  });

  const sortSelect = h(
    "select",
    {
      class: "select pl-sort-select",
      "aria-label": "Сортування плейлистів",
      onchange: (e) => {
        sortBy = e.target.value;
        loadPlaylists();
      },
    },
    h("option", { value: "updated" }, "Нещодавно оновлені"),
    h("option", { value: "popular" }, "Найпопулярніші"),
    h("option", { value: "tracks" }, "Більше треків"),
    h("option", { value: "title" }, "За алфавітом"),
  );

  const viewSwitcher = createViewModeSwitcher({
    value: viewMode,
    ariaLabel: "Вигляд списку плейлистів",
    onChange: (nextMode) => {
      viewMode = nextMode;
      saveViewMode(LS_PLAYLISTS_VIEW_MODE, nextMode);
      renderGrid();
    },
  });

  const createBtn = h(
    "button",
    {
      type: "button",
      class: "btn accent cta",
      onclick: handleCreateClick,
    },
    icon("playlistCreate", "sm"),
    "Створити плейлист",
  );

  renderScopeTabs();
  renderLiveBanner();

  container.replaceChildren(
    h(
      "header",
      { class: "page-head" },
      h("div", { class: "grow" }, h("h1", null, "Плейлисти"), countEl),
      createBtn,
    ),
    liveBannerHost,
    h(
      "div",
      { class: "pl-toolbar-wrap" },
      h(
        "div",
        { class: "pl-toolbar" },
        scopeTabsHost,
        h(
          "div",
          { class: "pl-toolbar-right" },
          h("div", { class: "textbox-wrap pl-search-wrap" }, searchInput, icon("search")),
          sortSelect,
          viewSwitcher.el,
        ),
      ),
    ),
    listHost,
  );

  loadPlaylists();

  const getActivePlSig = () => {
    const a = store.radio.activePlaylist;
    return a?.id ? `${a.id}:${a.mode}:${a.tracksCount}` : "";
  };
  let prevActivePlSig = getActivePlSig();

  const unsubSession = subscribe("session", () => {
    renderScopeTabs();
    loadPlaylists({ silent: true });
  });
  const unsubRadio = subscribe("radio", () => {
    const nextSig = getActivePlSig();
    if (nextSig === prevActivePlSig) return;
    prevActivePlSig = nextSig;
    renderLiveBanner();
    renderGrid();
  });

  return () => {
    disposed = true;
    unsubSession();
    unsubRadio();
  };
}
