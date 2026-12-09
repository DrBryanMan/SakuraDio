/** Playlists Directory view (/playlists): Official, Community, My, and Liked playlists + Active Broadcast banner. */

import { debounce, h, icon } from "../core/dom.js";
import { fetchPlaylistsApi, togglePlaylistLikeApi } from "../core/api.js";
import { formatTotalDuration } from "../core/playlist-logic.js";
import { isPlaylistLiked, store, subscribe } from "../core/store.js";
import { navigate, playlistRoute, routeHref } from "../core/router.js";
import { createUserMentionEl, openAuthDialog } from "../components/auth-dialog.js";
import {
  createPlaylistCoverEl,
  openPlaylistFormDialog,
} from "../components/playlist-picker.js";
import { showToast } from "../components/toast.js";

/**
 * Reusable Fluent Playlist Card (shared by /playlists and /profile).
 */
export function createPlaylistCardEl(pl, { onChanged = null } = {}) {
  const isParticipant = Boolean(store.session.user);
  const liked = isParticipant && (isPlaylistLiked(pl.id) || Boolean(pl.isLiked));
  const likesCount = Number(pl.likesCount || 0);
  const isActiveLive = Boolean(pl.isActiveBroadcast || store.radio.activePlaylist?.id === pl.id);

  const likeBtn = h(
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
  );

  const authorEl = pl.ownerUsername
    ? createUserMentionEl(pl.ownerUsername, pl.ownerUsername)
    : pl.isOfficial
    ? h("span", { class: "pl-official-author" }, "SakuraDio")
    : null;

  return h(
    "article",
    {
      class: `card pl-card${isActiveLive ? " is-live-broadcast" : ""}`,
      onclick: (e) => {
        if (e.target instanceof Element && e.target.closest("a, button")) return;
        navigate(playlistRoute(pl.id));
      },
    },
    h(
      "a",
      {
        href: routeHref(playlistRoute(pl.id)),
        class: "pl-card-cover-link",
        onclick: (e) => {
          e.preventDefault();
          navigate(playlistRoute(pl.id));
        },
      },
      createPlaylistCoverEl(pl, "card-cover"),
      isActiveLive
        ? h("span", { class: "live-pill pl-card-live" }, icon("radio", "sm"), "В ЕФІРІ")
        : null,
    ),
    h(
      "div",
      { class: "pl-card-body" },
      h(
        "div",
        { class: "pl-card-badges" },
        pl.isOfficial ? h("span", { class: "badge accent" }, icon("star", "sm"), "Офіційний") : null,
        !pl.isPublic ? h("span", { class: "badge" }, icon("lock", "sm"), "Приватний") : null,
      ),
      h(
        "a",
        {
          href: routeHref(playlistRoute(pl.id)),
          class: "pl-card-title",
          title: pl.title,
          onclick: (e) => {
            e.preventDefault();
            navigate(playlistRoute(pl.id));
          },
        },
        pl.title,
      ),
      pl.description ? h("p", { class: "pl-card-desc" }, pl.description) : null,
      h(
        "div",
        { class: "pl-card-foot" },
        h(
          "div",
          { class: "pl-card-meta" },
          authorEl ? h("span", { class: "pl-card-author truncate" }, authorEl) : null,
          h(
            "span",
            { class: "pl-card-stats num" },
            `${pl.tracksCount || 0} трек. · ${formatTotalDuration(pl.totalDuration)}`,
          ),
        ),
        pl.isPublic ? likeBtn : null,
      ),
    ),
  );
}

export function mountPlaylistsView(container) {
  let scope = "all"; // all | official | mine | liked
  let sortBy = "updated"; // updated | popular | tracks | title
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
            h("span", { class: "live-pill" }, icon("radio", "sm"), "ТЕМАТИЧНИЙ ЕФІР"),
            h("span", { class: "badge" }, active.mode === "sequential" ? "По порядку" : "Випадково"),
          ),
          h("strong", null, active.title),
          h(
            "small",
            null,
            `Зараз автопідбір ефіру грає треки з цього плейлиста (${active.tracksCount || 0} трек.)`,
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
      { id: "official", label: "Від SakuraDio" },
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
        ? "Офіційних добірок від SakuraDio ще немає"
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
        { class: "pl-grid" },
        ...items.map((pl) => createPlaylistCardEl(pl, { onChanged: () => renderGrid() })),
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
