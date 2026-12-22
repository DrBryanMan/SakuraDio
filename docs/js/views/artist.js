/** Artist Page view (/artist/:id): Rich hero with banner/bio, stats strip, top tracks, collaborators, and anime-title cards. */

import { fmtDuration, h, icon } from "../core/dom.js";
import { apiRequest, fetchCatalog } from "../core/api.js";
import { mediaUrl } from "../core/config.js";
import { getAllTracksFlat, getServerNowMs, store, subscribe } from "../core/store.js";
import {
  computeArtistPageStats,
  getTrackAvailability,
  groupTracksByAnime,
  groupTracksByRelease,
  normalizeQuery,
} from "../core/catalog-logic.js";
import { adminRoute, artistRoute, catalogArtistsRoute, navigate, routeHref } from "../core/router.js";
import { showToast } from "../components/toast.js";
import { createSortControl } from "../components/sort-control.js";
import { renderStatsStrip } from "../components/stats-strip.js";
import { quickOrderTrack } from "../components/order-dialog.js";
import { createPreviewButton } from "../core/preview.js";
import { createFavoriteArtistButton, createFavoriteButton } from "../components/auth-dialog.js";
import {
  availabilityReason,
  renderAnimeLink,
  renderAnimeTrackCards,
  tickCooldownBadges,
  typeChipClass,
} from "../components/anime-cards.js";
import { openEditArtistModal } from "./admin-modals.js";
import { openYtmArtistModal } from "../components/ytm-artist-modal.js";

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
  let sortControl = null;
  let filterType = "ALL"; // ALL | OP | ED | OST
  let filterText = "";
  let bioExpanded = false;
  let syncingMeta = false;
  let listHost = null;
  let metaEl = null;
  let topHost = null;
  let favArtistSlot = null;

  const syncFavArtistButton = () => {
    if (!favArtistSlot) return;
    const artist = findArtist();
    if (!artist) return;
    favArtistSlot.replaceChildren(
      createFavoriteArtistButton(artist, { size: "sm", withLabel: true, subtle: false }),
    );
  };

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
        h("h2", null, icon("trophy"), "Топ треків на sakuradio."),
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
              h(
                "small",
                null,
                track.releaseId
                  ? (track.releaseTitle || "Власний реліз")
                  : renderAnimeLink(track.animeTitle, { query: track.animeTitle }),
              ),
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
      if (filterType === "RELEASES") {
        if (!tr.releaseId) return false;
      } else if (filterType !== "ALL" && String(tr.type || "").toUpperCase() !== filterType) {
        return false;
      }
      if (!needle) return true;
      return (
        normalizeQuery(tr.title).includes(needle) ||
        normalizeQuery(tr.animeTitle).includes(needle) ||
        normalizeQuery(tr.animeOriginalTitle).includes(needle) ||
        normalizeQuery(tr.animeTitleJa).includes(needle) ||
        normalizeQuery(tr.releaseTitle).includes(needle)
      );
    });

    const releaseGroups = groupTracksByRelease(
      filtered.filter((tr) => tr.releaseId),
      store.catalog.releases || [],
    );
    const animeGroups = groupTracksByAnime(
      filtered.filter((tr) => tr.animeId),
      sortBy,
      store.radio.stats?.trackRequestCounts || {},
    );

    if (metaEl) {
      const pills = [];
      const addPill = (label, val, accent = false) =>
        pills.push(
          h(
            "span",
            { class: `badge fav-stat-pill num${accent ? " accent" : ""}` },
            h("span", { class: "fav-stat-label" }, `${label}:`),
            h("strong", null, String(val)),
          ),
        );
      if (releaseGroups.length) addPill("Релізів", releaseGroups.length);
      if (animeGroups.length || !releaseGroups.length) addPill("Тайтлів", animeGroups.length);
      addPill("Треків", filtered.length, true);
      metaEl.replaceChildren(...pills);
    }

    if (!releaseGroups.length && !animeGroups.length) {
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

    const nowMs = getServerNowMs();
    const sections = [];

    if (releaseGroups.length) {
      const typeLabel = (t) => (t === "album" ? "Альбом" : t === "ep" ? "EP" : "Сингл");
      sections.push(
        h(
          "div",
          { class: "artist-releases-section" },
          animeGroups.length ? h("h3", { class: "artist-section-kicker" }, "Сингли та альбоми") : null,
          h(
            "div",
            { class: "artist-releases-grid" },
            ...releaseGroups.map((rel) => {
              const coverSrc = mediaUrl(rel.cover);
              const coverEl = coverSrc
                ? h("img", { class: "artist-release-cover", src: coverSrc, alt: rel.title, loading: "lazy" })
                : h("div", { class: "artist-release-cover is-placeholder" }, rel.releaseType === "album" ? "ALB" : "SGL");
              return h(
                "article",
                { class: "card artist-release-card" },
                h(
                  "div",
                  { class: "artist-release-head" },
                  coverEl,
                  h(
                    "div",
                    { class: "artist-release-meta" },
                    h("strong", { title: rel.title }, rel.title),
                    h(
                      "div",
                      { class: "anime-card-badges" },
                      h("span", { class: "badge" }, typeLabel(rel.releaseType)),
                      rel.year ? h("span", { class: "badge num" }, String(rel.year)) : null,
                      h("span", { class: "field-hint num" }, `${rel.tracks.length} трек.`),
                    ),
                  ),
                ),
                h(
                  "div",
                  { class: "artist-release-tracks" },
                  ...rel.tracks.map((tr, i) => {
                    const avail = getTrackAvailability(tr, store.radio, nowMs);
                    return h(
                      "div",
                      {
                        class: `list-row artist-release-track${avail.status === "playing" ? " is-current" : ""}`,
                        onclick: (e) => {
                          if (!avail.canOrder) return;
                          if (e.target instanceof Element && e.target.closest("a, button")) return;
                          quickOrderTrack(tr);
                        },
                      },
                      h("span", { class: "field-hint num artist-release-num" }, String(tr.trackNumber || i + 1)),
                      h(
                        "div",
                        { class: "row-main" },
                        h("strong", { title: tr.title }, tr.title),
                        h(
                          "small",
                          null,
                          tr.duration ? fmtDuration(tr.duration) : "",
                          !avail.canOrder && availabilityReason(avail.status)
                            ? ` · ${availabilityReason(avail.status)}`
                            : "",
                        ),
                      ),
                      h(
                        "div",
                        { class: "row-side" },
                        createPreviewButton(tr),
                        createFavoriteButton(tr, { size: "sm" }),
                        avail.canOrder
                          ? h(
                              "button",
                              {
                                type: "button",
                                class: "btn sm subtle icon-only",
                                title: availabilityReason(avail.status),
                                "aria-label": `Замовити ${tr.title}`,
                                onclick: () => quickOrderTrack(tr),
                              },
                              icon("orderTrack", "sm"),
                            )
                          : null,
                      ),
                    );
                  }),
                ),
              );
            }),
          ),
        ),
      );
    }

    if (animeGroups.length) {
      const gridEl = renderAnimeTrackCards(animeGroups, {
        nowMs,
        showArtist: false,
        excludeArtistId: artist.id,
      });
      const cards = Array.from(gridEl.children);
      let animeLayout = gridEl;
      if (cards.length > 1) {
        const cols = [[], []];
        const heights = [0, 0];
        cards.forEach((card, idx) => {
          const target = heights[0] <= heights[1] ? 0 : 1;
          cols[target].push(card);
          heights[target] += 1.5 + (animeGroups[idx]?.tracks?.length || 1);
        });
        animeLayout = h(
          "div",
          { class: "artist-masonry" },
          h("div", { class: "artist-masonry-col" }, ...cols[0]),
          h("div", { class: "artist-masonry-col" }, ...cols[1]),
        );
      }
      sections.push(
        h(
          "div",
          { class: "artist-anime-section" },
          releaseGroups.length ? h("h3", { class: "artist-section-kicker" }, "Саундтреки до аніме") : null,
          animeLayout,
        ),
      );
    }

    listHost.replaceChildren(...sections);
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
    sortControl?.destroy();
    sortControl = null;
    listHost = null;
    metaEl = null;
    topHost = null;
    favArtistSlot = null;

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

    const typeBadgeItems = [
      stats.opCount ? { label: "OP", count: stats.opCount } : null,
      stats.edCount ? { label: "ED", count: stats.edCount } : null,
      stats.ostCount ? { label: "OST", count: stats.ostCount } : null,
      stats.releaseTracksCount ? { label: "Релізи", count: stats.releaseTracksCount } : null,
    ].filter(Boolean);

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

    const hasReleases = allTracks.some((tr) => Boolean(tr.releaseId));
    const availableTypes = ["OP", "ED", "OST"].filter((tp) =>
      allTracks.some((tr) => String(tr.type || "").toUpperCase() === tp),
    );
    if (hasReleases) availableTypes.unshift("RELEASES");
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
        code === "ALL" ? "Усі" : code === "RELEASES" ? "Власні релізи" : code,
      ),
    );

    sortControl = createSortControl({
      options: [
        { id: "alpha", label: "За алфавітом", icon: "sortAlpha" },
        { id: "popular", label: "За популярністю", icon: "star" },
      ],
      value: sortBy,
      ariaLabel: "Сортування треків виконавця",
      showDirection: false,
      onChange: ({ sortBy: field }) => {
        sortBy = field;
        renderListOnly();
      },
    });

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
    metaEl = h("div", { class: "fav-summary-meta" });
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
                      class: "artist-ext-link is-ytm",
                      title: "Відкрити канал виконавця на YouTube Music",
                    },
                    icon("ytm", "sm"),
                    h("span", null, "YouTube Music"),
                    icon("open", "sm"),
                  )
                : null,
              artist.subscribers
                ? h(
                    "span",
                    {
                      class: "artist-subs-pill",
                      title: "Підписники на YouTube Music",
                    },
                    icon("person", "sm"),
                    h("strong", { class: "num" }, artist.subscribers),
                    h("span", { class: "artist-subs-label" }, "підписників"),
                  )
                : null,
              spotifyUrl
                ? h(
                    "a",
                    {
                      href: spotifyUrl,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      class: "artist-ext-link is-spotify",
                      title: "Відкрити виконавця на Spotify",
                    },
                    icon("spotify", "sm"),
                    h("span", null, "Spotify"),
                    icon("open", "sm"),
                  )
                : null,
            ),
          ),
          h(
            "div",
            { class: "row-actions artist-hero-actions" },
            (favArtistSlot = h(
              "span",
              { class: "artist-fav-slot" },
              createFavoriteArtistButton(artist, { size: "sm", withLabel: true, subtle: false }),
            )),
          ),
        ),
        bioBox,
        renderStatsStrip([
          {
            label: "Треків у каталозі",
            value: stats.totalTracks,
            chips: typeBadgeItems.map((it) => `${it.label} ${it.count}`),
          },
          { label: "Тайтлів", value: stats.animeCount },
          stats.releasesCount > 0 && {
            label: "Власних релізів",
            value: stats.releasesCount,
            chips: [`${stats.releaseTracksCount} трек.`],
          },
          { label: "Голосів слухачів", value: stats.totalVotes },
        ]),
        store.session.isAdmin
          ? h(
              "div",
              { class: "artist-admin-bar", role: "region", "aria-label": "Керування виконавцем (адмін)" },
              h("span", { class: "artist-admin-label" }, icon("shield", "sm"), "Адмін"),
              h(
                "div",
                { class: "row-actions artist-admin-actions" },
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn subtle sm",
                    disabled: syncingMeta,
                    title: "Підтягнути фото, банер і біографію з YTM / Hikka / AniList",
                    onclick: () => syncArtistMeta(artist),
                  },
                  icon("sync", "sm"),
                  syncingMeta ? "Оновлення…" : "Оновити інфу",
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn subtle sm",
                    title: "Замінити канал YouTube Music і підтягнути нову інфу виконавця",
                    onclick: () => openYtmArtistModal(artist, { onUpdated: () => render() }),
                  },
                  icon("ytm", "sm"),
                  "Замінити YTM",
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn subtle sm",
                    title: "Редагувати виконавця",
                    onclick: () => openEditArtistModal(artist),
                  },
                  icon("edit", "sm"),
                  "Редагувати",
                ),
                h(
                  "a",
                  {
                    href: routeHref(adminRoute({ artistId: artist.id })),
                    class: "btn subtle sm",
                    title: "Відкрити цього виконавця в адмінці",
                    onclick: (e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                      e.preventDefault();
                      navigate(adminRoute({ artistId: artist.id }));
                    },
                  },
                  icon("admin", "sm"),
                  "В адмінці",
                ),
              ),
            )
          : null,
      ),
      (topHost || stats.collaborators.length)
        ? h(
            "div",
            { class: "artist-summary-grid" },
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
          )
        : null,
      h(
        "section",
        { class: "card" },
        h(
          "div",
          { class: "artist-tracks-head" },
          h(
            "div",
            { class: "artist-tracks-head-top" },
            h("h2", null, icon("mic"), "Тайтли та треки"),
            allTracks.length > 0
              ? h(
                  "div",
                  { class: "artist-tracks-tools" },
                  h("div", { class: "textbox-wrap fav-search-wrap" }, searchIn, icon("search")),
                  sortControl.el,
                )
              : null,
          ),
          allTracks.length > 0
            ? h(
                "div",
                { class: "artist-tracks-head-bottom" },
                typeBtns.length
                  ? h("div", { class: "segmented", role: "tablist", "aria-label": "Тип треку" }, ...typeBtns)
                  : h("span"),
                metaEl,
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
    subscribe("favoriteArtists", syncFavArtistButton),
    subscribe("playlists", renderListOnly),
    subscribe("session", render),
  ];

  const cdTimer = setInterval(() => tickCooldownBadges(listHost, renderListOnly), 1000);

  render();
  return () => {
    sortControl?.destroy();
    clearInterval(cdTimer);
    unsubs.forEach((fn) => fn());
  };
}
