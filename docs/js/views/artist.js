/** Artist Page view (/artist/:id): Rich hero with banner/bio, stats strip, top tracks, collaborators, and anime-title cards. */

import { fmtDuration, h, icon } from "../core/dom.js";
import { apiRequest, fetchCatalog } from "../core/api.js";
import { mediaUrl } from "../core/config.js";
import { getAllTracksFlat, getServerNowMs, store, subscribe } from "../core/store.js";
import {
  computeArtistPageStats,
  getTrackAvailability,
  groupTracksByAnime,
  normalizeQuery,
} from "../core/catalog-logic.js";
import { artistRoute, catalogArtistsRoute, navigate, routeHref } from "../core/router.js";
import { showToast } from "../components/toast.js";
import { quickOrderTrack } from "../components/order-dialog.js";
import { createPreviewButton } from "../core/preview.js";
import {
  availabilityReason,
  renderAnimeLink,
  renderAnimeTrackCards,
  tickCooldownBadges,
  typeChipClass,
} from "../components/anime-cards.js";
import { openEditArtistModal } from "./admin-modals.js";

function createArtistCover(artist) {
  const banner = mediaUrl(artist?.banner);
  const fallback = !banner ? mediaUrl(artist?.photo) : "";
  const coverSrc = banner || fallback;
  if (!coverSrc) {
    return h("div", { class: "artist-cover" });
  }
  const cover = h("div", {
    class: `artist-cover has-img${banner ? "" : " is-photo-fallback"}`,
  });
  const img = h("img", {
    src: coverSrc,
    alt: "",
    loading: "lazy",
    decoding: "async",
    referrerpolicy: "no-referrer",
  });
  img.addEventListener("error", () => {
    cover.className = "artist-cover";
    cover.replaceChildren();
  });
  cover.appendChild(img);
  return cover;
}

function createSmallAvatar(person, className = "artist-collab-avatar") {
  const initial = (person?.alias || person?.name || "?").slice(0, 1).toUpperCase();
  const src = mediaUrl(person?.photo);
  if (!src) return h("span", { class: className, "aria-hidden": "true" }, initial);
  const wrap = h("span", { class: className });
  const img = h("img", { src, alt: "", loading: "lazy", decoding: "async", referrerpolicy: "no-referrer" });
  img.addEventListener("error", () => wrap.replaceChildren(document.createTextNode(initial)));
  wrap.appendChild(img);
  return wrap;
}

export function mountArtistView(container, artistKey) {
  let sortBy = "alpha"; // alpha | popular
  let filterType = "ALL"; // ALL | OP | ED | OST
  let filterText = "";
  let bioExpanded = false;
  let syncingMeta = false;
  let listHost = null;
  let metaEl = null;
  let topHost = null;

  const findArtist = () => {
    const artists = store.catalog.artists || [];
    const byId = artists.find((a) => a.id === artistKey);
    if (byId) return byId;
    const norm = normalizeQuery(artistKey);
    return artists.find((a) => normalizeQuery(a.name) === norm || (a.alias && normalizeQuery(a.alias) === norm)) || null;
  };

  const getArtistTracks = (artist) => {
    if (!artist) return [];
    const all = getAllTracksFlat();
    const normArtist = normalizeQuery(artist.name);
    return all.filter(
      (tr) =>
        (tr.artistIds || []).includes(artist.id) ||
        (tr.artists || []).some((n) => normalizeQuery(n) === normArtist),
    );
  };

  const renderTopTracks = (artist) => {
    if (!topHost) return;
    const allTracks = getArtistTracks(artist);
    const stats = computeArtistPageStats(
      artist,
      allTracks,
      store.catalog.artists || [],
      store.radio.stats?.trackRequestCounts || {},
    );
    if (!stats.topTracks.length) {
      topHost.hidden = true;
      topHost.replaceChildren();
      return;
    }

    const nowMs = getServerNowMs();
    topHost.hidden = false;
    topHost.replaceChildren(
      h(
        "div",
        { class: "card-head" },
        h("h2", null, icon("trophy"), "Топ треків на SakuraDio"),
        h("span", { class: "badge num" }, `Усього голосів: ${stats.totalVotes}`),
      ),
      h(
        "div",
        { class: "artist-top-tracks-list" },
        ...stats.topTracks.map(({ track, votes }, idx) => {
          const avail = getTrackAvailability(track, store.radio, nowMs);
          return h(
            "div",
            {
              class: `list-row artist-top-track-row${avail.status === "playing" ? " is-current" : ""}`,
              onclick: (e) => {
                if (!avail.canOrder) return;
                if (e.target instanceof Element && e.target.closest("a, button")) return;
                quickOrderTrack(track);
              },
            },
            h("span", { class: `artist-rank-pill rank-${idx + 1} num` }, `#${idx + 1}`),
            track.typeLabel
              ? h("span", { class: typeChipClass(track.type) }, track.typeLabel)
              : null,
            h(
              "div",
              { class: "row-main" },
              h("strong", { title: track.title }, track.title),
              h("small", null, renderAnimeLink(track.animeTitle, { query: track.animeTitle })),
            ),
            h(
              "div",
              { class: "row-side" },
              h("span", { class: "badge accent num" }, `${votes} гол.`),
              createPreviewButton(track),
              avail.canOrder
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "btn sm subtle icon-only",
                      title: availabilityReason(avail.status),
                      "aria-label": `Замовити ${track.title}`,
                      onclick: () => quickOrderTrack(track),
                    },
                    icon("orderTrack", "sm"),
                  )
                : null,
            ),
          );
        }),
      ),
    );
  };

  const renderListOnly = () => {
    const artist = findArtist();
    if (!artist) return;
    renderTopTracks(artist);
    if (!listHost) return;

    const allTracks = getArtistTracks(artist);
    const needle = normalizeQuery(filterText);
    const filtered = allTracks.filter((tr) => {
      if (filterType !== "ALL" && String(tr.type || "").toUpperCase() !== filterType) {
        return false;
      }
      if (!needle) return true;
      return (
        normalizeQuery(tr.title).includes(needle) ||
        normalizeQuery(tr.animeTitle).includes(needle) ||
        normalizeQuery(tr.animeOriginalTitle).includes(needle) ||
        normalizeQuery(tr.animeTitleJa).includes(needle)
      );
    });

    const groups = groupTracksByAnime(
      filtered,
      sortBy,
      store.radio.stats?.trackRequestCounts || {},
    );

    if (metaEl) {
      metaEl.textContent = `Тайтлів: ${groups.length} · Треків: ${filtered.length}`;
    }

    if (!groups.length) {
      listHost.replaceChildren(
        h(
          "div",
          { class: "empty" },
          icon("mic"),
          h("p", null, allTracks.length ? "Нічого не знайдено за фільтром" : "У цього виконавця ще немає треків у каталозі"),
        ),
      );
      return;
    }

    listHost.replaceChildren(
      renderAnimeTrackCards(groups, {
        nowMs: getServerNowMs(),
        showArtist: false,
        excludeArtistId: artist.id,
      }),
    );
  };

  const syncArtistMeta = async (artist) => {
    if (!artist?.id || syncingMeta) return;
    syncingMeta = true;
    render();
    try {
      const res = await apiRequest(`/api/artists/${encodeURIComponent(artist.id)}/sync-metadata`, {
        method: "POST",
      });
      await fetchCatalog();
      showToast(
        res?.updated ? "Фото, банер та біографію виконавця оновлено!" : "Нових даних не знайдено",
        res?.updated ? "ok" : "info",
      );
    } catch (err) {
      showToast(err.message || "Не вдалося оновити метадані виконавця", "err");
    } finally {
      syncingMeta = false;
      render();
    }
  };

  const render = () => {
    listHost = null;
    metaEl = null;
    topHost = null;

    if (!store.catalog.loaded) {
      container.replaceChildren(
        h("section", { class: "card empty" }, icon("mic"), h("p", null, "Завантаження даних виконавця…")),
      );
      return;
    }

    const artist = findArtist();
    if (!artist) {
      container.replaceChildren(
        h(
          "section",
          { class: "card empty", style: { padding: "48px 20px" } },
          icon("mic"),
          h("h2", null, "Виконавця не знайдено"),
          h(
            "div",
            { class: "row-actions" },
            h(
              "button",
              { type: "button", class: "btn accent", onclick: () => navigate(catalogArtistsRoute()) },
              icon("mic", "sm"),
              "Усі виконавці",
            ),
            h(
              "button",
              { type: "button", class: "btn", onclick: () => navigate("/catalog") },
              icon("library", "sm"),
              "До каталогу",
            ),
          ),
        ),
      );
      return;
    }

    const allTracks = getArtistTracks(artist);
    const counts = store.radio.stats?.trackRequestCounts || {};
    const stats = computeArtistPageStats(artist, allTracks, store.catalog.artists || [], counts);

    const initial = (artist.alias || artist.name || "?").slice(0, 1).toUpperCase();
    const avatarEl = h("div", { class: "artist-avatar" });
    const photoSrc = mediaUrl(artist.photo);
    if (photoSrc) {
      const img = h("img", { src: photoSrc, alt: artist.name, referrerpolicy: "no-referrer" });
      img.addEventListener("error", () => avatarEl.replaceChildren(document.createTextNode(initial)));
      avatarEl.appendChild(img);
    } else {
      avatarEl.textContent = initial;
    }

    const typeBreakdown = [
      stats.opCount ? `OP: ${stats.opCount}` : null,
      stats.edCount ? `ED: ${stats.edCount}` : null,
      stats.ostCount ? `OST: ${stats.ostCount}` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    const bioText = String(artist.bio || "").trim();
    const bioIsLong = bioText.length > 220 || bioText.split("\n").length > 3;
    const bioParagraph = h(
      "p",
      { class: `artist-bio-text${!bioExpanded && bioIsLong ? " is-clamped" : ""}` },
      bioText,
    );
    let bioBox = null;
    if (bioText) {
      const toggleBtn = bioIsLong
        ? h(
            "button",
            {
              type: "button",
              class: "btn subtle sm artist-bio-toggle",
              onclick: () => {
                bioExpanded = !bioExpanded;
                bioParagraph.classList.toggle("is-clamped", !bioExpanded && bioIsLong);
                toggleBtn.textContent = bioExpanded ? "Згорнути" : "Читати далі";
              },
            },
            bioExpanded ? "Згорнути" : "Читати далі",
          )
        : null;
      bioBox = h("div", { class: "artist-bio-box" }, bioParagraph, toggleBtn);
    }

    const availableTypes = ["OP", "ED", "OST"].filter((tp) =>
      allTracks.some((tr) => String(tr.type || "").toUpperCase() === tp),
    );
    if (filterType !== "ALL" && !availableTypes.includes(filterType)) {
      filterType = "ALL";
    }
    const typeFilterCodes = availableTypes.length >= 2 ? ["ALL", ...availableTypes] : [];
    const typeBtns = typeFilterCodes.map((code) =>
      h(
        "button",
        {
          type: "button",
          role: "tab",
          "aria-selected": String(filterType === code),
          onclick: () => {
            filterType = code;
            typeBtns.forEach((btn, idx) =>
              btn.setAttribute("aria-selected", String(typeFilterCodes[idx] === filterType)),
            );
            renderListOnly();
          },
        },
        code === "ALL" ? "Усі" : code,
      ),
    );

    const sortOptions = [
      { id: "alpha", label: "За алфавітом" },
      { id: "popular", label: "За популярністю" },
    ];
    const sortBtns = sortOptions.map((opt) =>
      h(
        "button",
        {
          type: "button",
          role: "radio",
          "aria-checked": String(sortBy === opt.id),
          onclick: () => {
            sortBy = opt.id;
            sortBtns.forEach((btn, idx) =>
              btn.setAttribute("aria-checked", String(sortOptions[idx].id === sortBy)),
            );
            renderListOnly();
          },
        },
        opt.label,
      ),
    );

    const searchIn = h("input", {
      type: "search",
      class: "textbox",
      value: filterText,
      placeholder: "Фільтр треків або тайтлів…",
      "aria-label": "Фільтр треків виконавця",
      oninput: (e) => {
        filterText = e.target.value;
        renderListOnly();
      },
    });

    const ytmUrl = artist.links?.youtubeMusic || null;
    const spotifyUrl = artist.links?.spotify || null;

    topHost = h("section", { class: "card artist-top-tracks", hidden: true });
    metaEl = h("span", { class: "fav-summary-meta num" });
    listHost = h("div", { class: "fav-list-host" });

    const pageSections = [
      h(
        "section",
        { class: "card artist-hero" },
        createArtistCover(artist),
        h(
          "div",
          { class: "artist-hero-body" },
          avatarEl,
          h(
            "div",
            { class: "artist-hero-info" },
            h(
              "div",
              { class: "profile-name-row" },
              h("h1", null, artist.alias || artist.name),
              artist.alias && artist.alias !== artist.name
                ? h("span", { class: "badge" }, artist.name)
                : null,
            ),
            h(
              "div",
              { class: "artist-links-row" },
              ytmUrl
                ? h(
                    "a",
                    {
                      href: ytmUrl,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      class: "badge anime-badge-link ytm",
                    },
                    icon("ytm", "sm"),
                    "YouTube Music",
                  )
                : null,
              spotifyUrl
                ? h(
                    "a",
                    {
                      href: spotifyUrl,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      class: "badge anime-badge-link spotify",
                    },
                    icon("spotify", "sm"),
                    "Spotify",
                  )
                : null,
              h("span", { class: "field-hint" }, "Натисніть на трек, щоб замовити"),
            ),
          ),
          h(
            "div",
            { class: "row-actions artist-hero-actions" },
            store.isAdmin
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm",
                    disabled: syncingMeta,
                    title: "Підтягнути фото, банер і біографію з YTM / Hikka / AniList",
                    onclick: () => syncArtistMeta(artist),
                  },
                  icon("sync", "sm"),
                  syncingMeta ? "Оновлення…" : "Оновити інфу",
                )
              : null,
            store.isAdmin
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm icon-only",
                    title: "Редагувати виконавця",
                    "aria-label": "Редагувати виконавця",
                    onclick: () => openEditArtistModal(artist),
                  },
                  icon("edit", "sm"),
                )
              : null,
            h(
              "button",
              { type: "button", class: "btn sm", onclick: () => navigate(catalogArtistsRoute()) },
              icon("mic", "sm"),
              "Усі виконавці",
            ),
            h(
              "button",
              { type: "button", class: "btn sm", onclick: () => navigate("/catalog") },
              icon("library", "sm"),
              "До каталогу",
            ),
          ),
        ),
        bioBox,
        h(
          "div",
          { class: "profile-stats-strip" },
          h(
            "div",
            { class: "profile-stat-item is-primary" },
            h("span", { class: "profile-stat-label" }, "Треків у каталозі"),
            h("strong", { class: "profile-stat-value num" }, String(stats.totalTracks)),
            typeBreakdown ? h("span", { class: "profile-stat-sub" }, typeBreakdown) : null,
          ),
          h(
            "div",
            { class: "profile-stat-item" },
            h("span", { class: "profile-stat-label" }, "Тайтлів"),
            h("strong", { class: "profile-stat-value num" }, String(stats.animeCount)),
          ),
          h(
            "div",
            { class: "profile-stat-item" },
            h("span", { class: "profile-stat-label" }, "Голосів слухачів"),
            h("strong", { class: "profile-stat-value num" }, String(stats.totalVotes)),
          ),
          artist.subscribers
            ? h(
                "div",
                { class: "profile-stat-item" },
                h("span", { class: "profile-stat-label" }, "Підписників YTM"),
                h("strong", { class: "profile-stat-value num" }, artist.subscribers),
              )
            : h(
                "div",
                { class: "profile-stat-item" },
                h("span", { class: "profile-stat-label" }, "Загальна тривалість"),
                h("strong", { class: "profile-stat-value num" }, fmtDuration(stats.totalDurationSec)),
              ),
        ),
      ),
      topHost,
      stats.collaborators.length
        ? h(
            "section",
            { class: "card artist-collabs-card" },
            h("div", { class: "card-head" }, h("h2", null, icon("queue"), "Спільні роботи")),
            h(
              "div",
              { class: "artist-collab-row" },
              ...stats.collaborators.map((c) =>
                h(
                  "a",
                  {
                    href: routeHref(artistRoute(c.id)),
                    class: "artist-collab-chip",
                    onclick: (e) => {
                      e.preventDefault();
                      navigate(artistRoute(c.id));
                    },
                  },
                  createSmallAvatar(c),
                  h("span", { class: "artist-collab-name" }, c.alias || c.name),
                  h("span", { class: "badge num" }, String(c.sharedCount)),
                ),
              ),
            ),
          )
        : null,
      h(
        "section",
        { class: "card" },
        h(
          "div",
          { class: "card-head fav-card-head" },
          h(
            "div",
            { class: "fav-head-title" },
            h("h2", null, icon("mic"), "Тайтли та треки"),
            metaEl,
          ),
          allTracks.length > 0
            ? h(
                "div",
                { class: "fav-controls" },
                typeBtns.length
                  ? h("div", { class: "selector-bar artist-type-tabs", role: "tablist", "aria-label": "Тип треку" }, ...typeBtns)
                  : null,
                h("div", { class: "segmented", role: "radiogroup", "aria-label": "Сортування треків виконавця" }, ...sortBtns),
                h("div", { class: "textbox-wrap fav-search-wrap" }, searchIn, icon("search")),
              )
            : null,
        ),
        listHost,
      ),
    ].filter(Boolean);

    container.replaceChildren(...pageSections);

    renderListOnly();
  };

  const unsubs = [
    subscribe("catalog", render),
    subscribe("radio", renderListOnly),
    subscribe("favorites", renderListOnly),
    subscribe("playlists", renderListOnly),
    subscribe("session", render),
  ];

  const cdTimer = setInterval(() => tickCooldownBadges(listHost, renderListOnly), 1000);

  render();
  return () => {
    clearInterval(cdTimer);
    unsubs.forEach((fn) => fn());
  };
}
