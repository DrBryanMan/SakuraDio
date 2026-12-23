/** Catalog view (/catalog & /artists): Anime and Artists catalogs with 2-row header, 3-zone toolbar, and 2-column track grid. */

import { createPosterEl, debounce, fmtDuration, h, icon, uiIcon } from "../core/dom.js";
import { apiRequest, fetchCatalog } from "../core/api.js";
import { mediaUrl } from "../core/config.js";
import { t } from "../i18n/uk.js";
import { getServerNowMs, hasPersonalStreamAccess, store, subscribe } from "../core/store.js";
import { appendToPersonalQueue } from "../core/audio.js";
import { isTrackPlayableForPersonal } from "../core/personal-player-logic.js";
import { showToast } from "../components/toast.js";
import { hikkaIcon } from "../components/hikka-icon.js";
import { adminRoute, artistRoute, catalogRoute, navigate, parseCatalogAnimeId, parseCatalogTab, routeHref } from "../core/router.js";
import {
  ANIME_SORT_OPTIONS,
  ARTIST_SORT_OPTIONS,
  buildArtistCatalogItems,
  collectCatalogAnimeFacets,
  computeAnimeSummaryStats,
  countActiveAnimeFilters,
  filterAndSortCatalogAnimes,
  formatAnimeSeasonLabel,
  formatAnimeStatusLabel,
  formatMediaTypeLabel,
  formatMoodMeta,
  getAnimeOrderState,
  getAnimeOriginalTitle,
  getTrackAnimeOriginalTitle,
  getTrackAvailability,
  groupAnimeTracksForCatalog,
  groupTracksByAnime,
  normalizeQuery,
  resolveSortSpec,
} from "../core/catalog-logic.js";
import { getAnimeTitleLang, onThemeChange } from "../core/theme.js";
import { createFavoriteArtistButton, createFavoriteButton } from "../components/auth-dialog.js";
import { openActionSheetDialog } from "../components/dialog.js";
import { createPlaylistAddButton, openPlaylistPickerDialog } from "../components/playlist-picker.js";
import { createVerifiedTrackBadge } from "../components/track-review.js";
import { createTvVideoButton, hasTrackTvVideo, openTvVideoModal } from "../components/tv-video-modal.js";
import { createPreviewButton, toggleTrackPreview } from "../core/preview.js";
import { openOrderDialog, quickOrderTrack } from "../components/order-dialog.js";
import { createSortControl } from "../components/sort-control.js";
import {
  availabilityReason,
  createPersonalPlayButton,
  createPersonalQueueButton,
  getTrackYtmUrl,
  renderAnimeLink,
  renderAnimeOrderBadge,
  renderArtistLinks,
  renderBannedTrackCard,
  renderTrackExternalLinks,
  renderTrackStatusBadge,
  tickCooldownBadges,
  typeChipClass,
  typeDividerClass,
} from "../components/anime-cards.js";

const VIEW_TRANSITION_MAX_ITEMS = 120;

function prefersReducedMotion() {
  return Boolean(typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

function reorderExistingNodes(container, orderedNodes) {
  const useMoveBefore = typeof Element !== "undefined" && Object.hasOwn(Element.prototype, "moveBefore");
  for (const node of orderedNodes) {
    if (useMoveBefore) container.moveBefore(node, null);
    else container.append(node);
  }
}

function applySortReorder(container, orderedNodes) {
  const update = () => reorderExistingNodes(container, orderedNodes);
  if (prefersReducedMotion() || orderedNodes.length > VIEW_TRANSITION_MAX_ITEMS) {
    update();
    return;
  }
  const runTransition = (starter) => {
    container.classList.add("is-sorting");
    try {
      const vt = starter(update);
      Promise.resolve(vt?.finished)
        .catch(() => {})
        .finally(() => container.classList.remove("is-sorting"));
    } catch {
      container.classList.remove("is-sorting");
      update();
    }
  };
  if (typeof container.startViewTransition === "function") {
    runTransition((cb) => container.startViewTransition(cb));
  } else if (typeof document !== "undefined" && typeof document.startViewTransition === "function") {
    runTransition((cb) => document.startViewTransition(cb));
  } else {
    update();
  }
}

function countAnimeCategories(tracks) {
  const parts = new Set();
  const albumsOnly = new Set();
  let hasUncategorized = false;
  for (const tr of tracks || []) {
    if (tr.part != null || tr.partLabel) {
      parts.add(`${tr.part ?? 999999}::${(tr.partLabel || "").trim().toLowerCase()}`);
    } else if ((tr.album || "").trim()) {
      albumsOnly.add((tr.album || "").trim().toLowerCase());
    } else {
      hasUncategorized = true;
    }
  }
  return parts.size + albumsOnly.size + (hasUncategorized ? 1 : 0);
}

function createHeroBackgroundEl(bannerUrl, fallbackImgUrl) {
  const banner = mediaUrl(bannerUrl);
  const fallback = mediaUrl(fallbackImgUrl);
  const imgSrc = banner || fallback;
  if (!imgSrc) {
    return [
      h("div", { class: "catalog-hero-bg is-gradient-only", "aria-hidden": "true" }),
      h("div", { class: "catalog-hero-scrim", "aria-hidden": "true" }),
    ];
  }
  const wrap = h("div", {
    class: `catalog-hero-bg${banner ? "" : " is-poster-fallback"}`,
    "aria-hidden": "true",
  });
  const img = h("img", {
    src: imgSrc,
    alt: "",
    loading: "lazy",
    decoding: "async",
    referrerpolicy: "no-referrer",
  });
  img.addEventListener("error", () => {
    if (banner && fallback && img.dataset.fallbackTried !== "1") {
      img.dataset.fallbackTried = "1";
      wrap.className = "catalog-hero-bg is-poster-fallback";
      img.src = fallback;
      return;
    }
    wrap.className = "catalog-hero-bg is-gradient-only";
    wrap.replaceChildren();
  });
  wrap.appendChild(img);
  return [wrap, h("div", { class: "catalog-hero-scrim", "aria-hidden": "true" })];
}

function createArtistAvatarEl(artist, className = "artist-catalog-avatar") {
  const initial = (artist?.name || artist?.alias || "?").slice(0, 1).toUpperCase();
  const resolved = mediaUrl(artist?.photo);
  if (!resolved) {
    return h("div", { class: className, "aria-hidden": "true" }, initial);
  }
  const wrap = h("div", { class: className });
  const img = h("img", {
    src: resolved,
    alt: artist?.name || "",
    loading: "lazy",
    decoding: "async",
    referrerpolicy: "no-referrer",
  });
  img.addEventListener("error", () => {
    wrap.replaceChildren(document.createTextNode(initial));
  });
  wrap.appendChild(img);
  return wrap;
}

export function mountCatalogView(container) {
  let pendingFocusAnimeId = parseCatalogAnimeId();
  let scrollFocusAnimeId = "";
  let activeTab = pendingFocusAnimeId
    ? "animes"
    : store.route === "/artists"
    ? "artists"
    : store.catalogTab === "artists" || parseCatalogTab() === "artists"
    ? "artists"
    : "animes";
  let filterText = store.catalogQuery || "";
  let filterType = "ALL"; // ALL | OP | ED | OST
  const initAnimeSort = resolveSortSpec(store.catalogAnimeSort, store.catalogAnimeSortDir, ANIME_SORT_OPTIONS);
  const initArtistSort = resolveSortSpec(store.catalogArtistSort, store.catalogArtistSortDir, ARTIST_SORT_OPTIONS);
  let animeSort = initAnimeSort.field;
  let animeSortDir = initAnimeSort.dir;
  let artistSort = initArtistSort.field;
  let artistSortDir = initArtistSort.dir;
  const expandedAnimeIds = new Set();
  const expandedArtistIds = new Set();
  const syncingAnimeMetaIds = new Set();
  const franchiseCache = new Map();
  let franchiseCacheVersion = store.catalog.catalogVersion;
  let activeFranchise = null; // { seedAnimeId, seedTitle, matchedAnimeIds, matchedSet, totalInFranchise, customSort }
  let loadingFranchiseAnimeId = null;
  let franchiseReqSeq = 0;
  let lastCardToggleAt = 0;
  const CARD_EXPAND_CLICK_GUARD_MS = 280;
  let filtersOpen = false;
  let showAllGenres = false;
  const animeFilters = {
    mediaType: "",
    status: "",
    season: "",
    yearFrom: "",
    yearTo: "",
    minScore: "",
    studio: "",
    genres: new Set(),
  };
  let lastFacetsSig = "";
  let cachedFacets = null;
  let lastMatchedAnimeCount = 0;

  const listWrap = h("div", { class: "catalog-list" });
  const headBadgesEl = h("div", { class: "catalog-head-badges" });
  const franchiseBannerEl = h("div", { class: "catalog-franchise-banner", hidden: true });
  const sortStatusEl = h("p", { class: "visually-hidden", role: "status" });
  const filterBadgeDot = h("span", { class: "catalog-filter-dot num", hidden: true });
  const filterToggleBtn = h(
    "button",
    {
      type: "button",
      class: "catalog-filter-toggle",
      "aria-expanded": "false",
      "aria-controls": "catalog-filters-panel",
      "aria-label": "Фільтри тайтлів",
      title: "Фільтри тайтлів",
    },
    icon("filter", "sm"),
    filterBadgeDot,
  );
  const filtersCardEl = h("div", { class: "card catalog-filters-card" });
  const filtersPanelEl = h(
    "div",
    {
      id: "catalog-filters-panel",
      class: "catalog-filters-panel",
      "aria-hidden": "true",
    },
    h("div", { class: "catalog-filters-collapse" }, filtersCardEl),
  );
  filtersPanelEl.inert = true;
  const filtersCountEl = h("span", { class: "field-hint catalog-filters-count" });

  const getAnimeFacets = () => {
    const animes = store.catalog.animes || [];
    const sig = `${store.catalog.catalogVersion}:${animes.length}`;
    if (sig !== lastFacetsSig || !cachedFacets) {
      cachedFacets = collectCatalogAnimeFacets(animes);
      lastFacetsSig = sig;
    }
    return cachedFacets;
  };

  const resetAnimeFilters = ({ rerender = true } = {}) => {
    animeFilters.mediaType = "";
    animeFilters.status = "";
    animeFilters.season = "";
    animeFilters.yearFrom = "";
    animeFilters.yearTo = "";
    animeFilters.minScore = "";
    animeFilters.studio = "";
    animeFilters.genres.clear();
    syncFilterControls();
    if (rerender) renderListOnly();
  };

  const syncFiltersCountText = () => {
    const activeCount = countActiveAnimeFilters(animeFilters);
    filtersCountEl.textContent = activeCount > 0
      ? `Активних фільтрів: ${activeCount} · Знайдено тайтлів: ${lastMatchedAnimeCount}`
      : `Знайдено тайтлів: ${lastMatchedAnimeCount}`;
  };

  const renderFiltersPanel = () => {
    const activeFilterKey = filtersCardEl.contains(document.activeElement)
      ? document.activeElement?.dataset?.filterKey || ""
      : "";
    const facets = getAnimeFacets();
    const activeCount = countActiveAnimeFilters(animeFilters);

    const makeSelectField = (key, label, ariaLabel, value, optionsList, onChange) =>
      h(
        "label",
        { class: "catalog-filter-field" },
        h("span", { class: "catalog-filter-label" }, label),
        h(
          "select",
          {
            class: "select catalog-filter-select",
            "aria-label": ariaLabel,
            dataset: { filterKey: key },
            value,
            onchange: (e) => {
              onChange(e.target.value);
              syncFilterControls();
              renderListOnly();
            },
          },
          ...optionsList.map((opt) =>
            h("option", { value: opt.value, selected: String(opt.value) === String(value) }, opt.label),
          ),
        ),
      );

    const gridFields = [];
    if (facets.mediaTypes.length) {
      gridFields.push(
        makeSelectField(
          "mediaType",
          "Формат",
          "Фільтр за форматом",
          animeFilters.mediaType,
          [{ value: "", label: "Усі формати" }, ...facets.mediaTypes.map((x) => ({ value: x.value, label: `${x.label} (${x.count})` }))],
          (v) => { animeFilters.mediaType = v; },
        ),
      );
    }
    if (facets.statuses.length) {
      gridFields.push(
        makeSelectField(
          "status",
          "Статус",
          "Фільтр за статусом",
          animeFilters.status,
          [{ value: "", label: "Усі статуси" }, ...facets.statuses.map((x) => ({ value: x.value, label: `${x.label} (${x.count})` }))],
          (v) => { animeFilters.status = v; },
        ),
      );
    }
    if (facets.seasons.length) {
      gridFields.push(
        makeSelectField(
          "season",
          "Сезон",
          "Фільтр за сезоном",
          animeFilters.season,
          [{ value: "", label: "Усі сезони" }, ...facets.seasons.map((x) => ({ value: x.value, label: `${x.label} (${x.count})` }))],
          (v) => { animeFilters.season = v; },
        ),
      );
    }
    if (facets.hasScore) {
      const scoreOptions = [
        { value: "", label: "Будь-який" },
        { value: "9", label: "9.0+" },
        { value: "8.5", label: "8.5+" },
        { value: "8", label: "8.0+" },
        { value: "7.5", label: "7.5+" },
        { value: "7", label: "7.0+" },
        { value: "6", label: "6.0+" },
      ];
      gridFields.push(
        makeSelectField(
          "minScore",
          "Рейтинг MAL / Hikka",
          "Мінімальний рейтинг",
          animeFilters.minScore,
          scoreOptions,
          (v) => { animeFilters.minScore = v; },
        ),
      );
    }
    if (facets.years.length) {
      const yearFromSelect = h(
        "select",
        {
          class: "select catalog-filter-select",
          "aria-label": "Рік від",
          dataset: { filterKey: "yearFrom" },
          onchange: (e) => {
            animeFilters.yearFrom = e.target.value;
            if (animeFilters.yearFrom && animeFilters.yearTo && Number(animeFilters.yearFrom) > Number(animeFilters.yearTo)) {
              animeFilters.yearTo = animeFilters.yearFrom;
            }
            syncFilterControls();
            renderListOnly();
          },
        },
        h("option", { value: "", selected: !animeFilters.yearFrom }, "Від"),
        ...facets.years.map((yr) =>
          h("option", { value: String(yr), selected: String(yr) === String(animeFilters.yearFrom) }, String(yr)),
        ),
      );
      const yearToSelect = h(
        "select",
        {
          class: "select catalog-filter-select",
          "aria-label": "Рік до",
          dataset: { filterKey: "yearTo" },
          onchange: (e) => {
            animeFilters.yearTo = e.target.value;
            if (animeFilters.yearFrom && animeFilters.yearTo && Number(animeFilters.yearTo) < Number(animeFilters.yearFrom)) {
              animeFilters.yearFrom = animeFilters.yearTo;
            }
            syncFilterControls();
            renderListOnly();
          },
        },
        h("option", { value: "", selected: !animeFilters.yearTo }, "До"),
        ...facets.years.map((yr) =>
          h("option", { value: String(yr), selected: String(yr) === String(animeFilters.yearTo) }, String(yr)),
        ),
      );
      gridFields.push(
        h(
          "div",
          { class: "catalog-filter-field catalog-filter-years" },
          h("span", { class: "catalog-filter-label" }, "Рік виходу"),
          h("div", { class: "catalog-filter-year-pair" }, yearFromSelect, h("span", { class: "catalog-filter-dash", "aria-hidden": "true" }, "—"), yearToSelect),
        ),
      );
    }
    if (facets.studios.length) {
      gridFields.push(
        makeSelectField(
          "studio",
          "Студія",
          "Фільтр за студією",
          animeFilters.studio,
          [{ value: "", label: "Усі студії" }, ...facets.studios.map((x) => ({ value: x.value, label: `${x.value} (${x.count})` }))],
          (v) => { animeFilters.studio = v; },
        ),
      );
    }

    let genresSection = null;
    if (facets.genres.length) {
      const GENRE_LIMIT = 16;
      const visibleGenres = showAllGenres
        ? facets.genres
        : facets.genres.filter((g, idx) => idx < GENRE_LIMIT || animeFilters.genres.has(g.value));
      const hiddenCount = Math.max(0, facets.genres.length - visibleGenres.length);
      genresSection = h(
        "div",
        { class: "catalog-filters-genres" },
        h(
          "div",
          { class: "catalog-filters-genres-head" },
          h("span", { class: "catalog-filter-label" }, animeFilters.genres.size ? `Жанри (${animeFilters.genres.size})` : "Жанри"),
        ),
        h(
          "div",
          { class: "catalog-genre-chips", role: "group", "aria-label": "Фільтр за жанрами" },
          ...visibleGenres.map((g) => {
            const active = animeFilters.genres.has(g.value);
            return h(
              "button",
              {
                type: "button",
                class: `catalog-genre-chip${active ? " is-active" : ""}`,
                "aria-pressed": String(active),
                onclick: () => {
                  if (animeFilters.genres.has(g.value)) animeFilters.genres.delete(g.value);
                  else animeFilters.genres.add(g.value);
                  syncFilterControls();
                  renderListOnly();
                },
              },
              g.value,
              h("span", { class: "catalog-genre-count num" }, String(g.count)),
            );
          }),
          hiddenCount > 0 || (showAllGenres && facets.genres.length > GENRE_LIMIT)
            ? h(
                "button",
                {
                  type: "button",
                  class: "catalog-genre-chip is-more",
                  onclick: () => {
                    showAllGenres = !showAllGenres;
                    renderFiltersPanel();
                  },
                },
                showAllGenres ? "Згорнути" : `+ ще ${hiddenCount}`,
              )
            : null,
        ),
      );
    }

    syncFiltersCountText();

    filtersCardEl.replaceChildren(
      gridFields.length
        ? h("div", { class: "catalog-filters-grid" }, ...gridFields)
        : h("p", { class: "field-hint" }, "Метадані тайтлів ще не заповнені — оновіть інформацію в адмінці."),
      genresSection,
      h(
        "div",
        { class: "catalog-filters-foot" },
        filtersCountEl,
        activeCount > 0
          ? h(
              "button",
              {
                type: "button",
                class: "btn subtle sm",
                onclick: () => resetAnimeFilters(),
              },
              icon("x", "sm"),
              "Скинути фільтри",
            )
          : null,
      ),
    );
    if (activeFilterKey) {
      filtersCardEl.querySelector(`[data-filter-key="${activeFilterKey}"]`)?.focus({ preventScroll: true });
    }
  };

  const syncFilterControls = () => {
    const isAnimes = activeTab === "animes";
    const activeCount = countActiveAnimeFilters(animeFilters);
    const open = isAnimes && filtersOpen;

    filterToggleBtn.hidden = !isAnimes;
    filterToggleBtn.classList.toggle("is-open", open);
    filterToggleBtn.classList.toggle("has-active", activeCount > 0);
    filterToggleBtn.setAttribute("aria-expanded", String(open));
    filterToggleBtn.title = activeCount > 0 ? `Фільтри тайтлів (активних: ${activeCount})` : "Фільтри тайтлів";
    filterToggleBtn.setAttribute(
      "aria-label",
      activeCount > 0 ? `Фільтри тайтлів, активних: ${activeCount}` : "Фільтри тайтлів",
    );
    filterBadgeDot.hidden = activeCount === 0;
    filterBadgeDot.textContent = activeCount > 0 ? String(activeCount) : "";

    filtersPanelEl.hidden = !isAnimes;
    filtersPanelEl.classList.toggle("is-open", open);
    filtersPanelEl.setAttribute("aria-hidden", String(!open));
    filtersPanelEl.inert = !open;

    if (open) renderFiltersPanel();
  };

  filterToggleBtn.onclick = () => {
    if (activeTab !== "animes") return;
    filtersOpen = !filtersOpen;
    syncFilterControls();
  };

  const renderFranchiseBanner = () => {
    if (!activeFranchise || activeTab !== "animes") {
      franchiseBannerEl.hidden = true;
      franchiseBannerEl.replaceChildren();
      return;
    }
    const matchedCount = activeFranchise.matchedAnimeIds.length;
    const totalInFr = Number(activeFranchise.totalInFranchise || 0);
    const metaText =
      totalInFr > matchedCount
        ? `У каталозі ${matchedCount} з ${totalInFr} частин франшизи`
        : `${matchedCount} частин франшизи у каталозі`;

    franchiseBannerEl.hidden = false;
    franchiseBannerEl.replaceChildren(
      h(
        "div",
        { class: "catalog-franchise-banner-info" },
        icon("layers", "sm"),
        h(
          "div",
          { class: "catalog-franchise-banner-text" },
          h("strong", null, `Франшиза: ${activeFranchise.seedTitle}`),
          h("span", { class: "field-hint" }, metaText),
        ),
        !activeFranchise.customSort
          ? h("span", { class: "badge accent" }, "Хронологічно")
          : h(
              "button",
              {
                type: "button",
                class: "btn subtle sm",
                title: "Повернути хронологічний порядок франшизи",
                onclick: () => {
                  activeFranchise.customSort = false;
                  renderFranchiseBanner();
                  renderListOnly({ sortOnly: true });
                },
              },
              "Хронологічно",
            ),
      ),
      h(
        "button",
        {
          type: "button",
          class: "btn sm",
          onclick: () => clearFranchiseFilter(),
        },
        icon("x", "sm"),
        "Усі тайтли",
      ),
    );
  };

  const clearFranchiseFilter = ({ rerender = true } = {}) => {
    if (!activeFranchise) return;
    activeFranchise = null;
    renderFranchiseBanner();
    if (rerender) renderListOnly();
  };

  const toggleAnimeFranchise = async (anime) => {
    if (!anime?.id) return;
    if (activeFranchise && activeFranchise.matchedSet.has(anime.id)) {
      clearFranchiseFilter();
      return;
    }
    if (loadingFranchiseAnimeId === anime.id) return;

    const ver = store.catalog.catalogVersion;
    if (ver !== franchiseCacheVersion) {
      franchiseCache.clear();
      franchiseCacheVersion = ver;
    }

    const title = anime.displayTitle || anime.title || "Тайтл";
    const applyData = (res, { forceRerender = false } = {}) => {
      const matchedIds = Array.isArray(res?.matchedAnimeIds) ? res.matchedAnimeIds : [];
      const totalInFr = Number(res?.totalInFranchise || 0);
      if (!res?.hasFranchise) {
        const changed = anime.hasFranchise !== false;
        anime.hasFranchise = false;
        showToast(`Для «${title}» на Hikka немає пов'язаної франшизи`, "info");
        if (forceRerender || changed) renderListOnly();
        return;
      }
      anime.hasFranchise = true;
      if (matchedIds.length <= 1) {
        const suffix = totalInFr > 1 ? ` (1 з ${totalInFr} на Hikka)` : "";
        showToast(`Інших частин франшизи «${title}» ще немає в каталозі${suffix}`, "info");
        if (forceRerender) renderListOnly();
        return;
      }
      activeFranchise = {
        seedAnimeId: anime.id,
        seedTitle: title,
        matchedAnimeIds: matchedIds,
        matchedSet: new Set(matchedIds),
        totalInFranchise: totalInFr,
        customSort: false,
      };
      if (filterText) {
        filterText = "";
        store.catalogQuery = "";
        searchInput.value = "";
        syncUrl();
      }
      renderFranchiseBanner();
      renderListOnly();
    };

    const cached = franchiseCache.get(anime.id);
    if (cached) {
      applyData(cached);
      return;
    }

    const seq = ++franchiseReqSeq;
    loadingFranchiseAnimeId = anime.id;
    renderListOnly();
    try {
      const res = await apiRequest(`/api/catalog/animes/${encodeURIComponent(anime.id)}/franchise`);
      if (seq !== franchiseReqSeq) return;
      franchiseCache.set(anime.id, res);
      // Cache the same lookup for every matched catalog anime so switching is instant
      for (const matchedId of res?.matchedAnimeIds || []) {
        if (!franchiseCache.has(matchedId)) {
          franchiseCache.set(matchedId, res);
        }
      }
      loadingFranchiseAnimeId = null;
      applyData(res, { forceRerender: true });
    } catch (err) {
      if (seq !== franchiseReqSeq) return;
      loadingFranchiseAnimeId = null;
      showToast(err.message || "Не вдалося завантажити франшизу", "err");
      renderListOnly();
    }
  };

  const syncUrl = () => {
    const nextRoute = catalogRoute(filterText, { tab: activeTab });
    const targetUrl = routeHref(nextRoute);
    const curUrl = `${window.location.pathname}${window.location.search}`;
    if (curUrl !== targetUrl) {
      window.history.replaceState({ route: "/catalog" }, "", targetUrl);
    }
  };

  const renderTrackRow = (
    track,
    nowMs,
    { excludeArtistId = null, mutedTypeChip = false } = {},
  ) => {
    if (track.isBanned) {
      const subParts = [];
      if (!excludeArtistId && track.artistDisplay) subParts.push(track.artistDisplay);
      if (track.episode) subParts.push(`Епізод ${track.episode}`);
      else if (excludeArtistId && track.partTitle) subParts.push(track.partTitle);
      return renderBannedTrackCard(track, {
        extraClass: "catalog-track-row",
        subText: subParts.join(" · "),
      });
    }

    const avail = getTrackAvailability(track, store.radio, nowMs);
    const isPlaying = avail.status === "playing";
    const isPlayed = avail.status === "cooldown";
    const isNightBlocked = avail.status === "nightBlocked";
    const isNightWarn = Boolean(avail.nightWarn);
    const moodMeta = formatMoodMeta(track.mood);
    const reasonText =
      (isNightBlocked || isNightWarn) && avail.nightMessage
        ? avail.nightMessage
        : availabilityReason(avail.status);
    const artistLinks = renderArtistLinks(track, { excludeArtistId });

    const subBits = [];
    if (artistLinks) {
      if (excludeArtistId) subBits.push("feat. ", artistLinks);
      else subBits.push(artistLinks);
    }
    if (track.episode) {
      if (subBits.length) subBits.push(" · ");
      subBits.push(`Епізод ${track.episode}`);
    } else if (excludeArtistId && !artistLinks && track.partTitle) {
      subBits.push(track.partTitle);
    }

    const markDesktopAction = (el) => {
      if (el) el.classList.add("catalog-track-desktop-action");
      return el;
    };

    const canPersonal = hasPersonalStreamAccess() && isTrackPlayableForPersonal(track);
    const hasTvVideo = hasTrackTvVideo(track);
    const ytmUrl = getTrackYtmUrl(track);
    const spotifyUrl = track?.links?.spotify || null;

    const openCatalogTrackSheet = () => {
      const subtitleParts = [
        track.artistDisplay || track.artist,
        moodMeta?.shortLabel,
        fmtDuration(track.duration),
      ].filter(Boolean);
      openActionSheetDialog({
        title: track.title,
        subtitle: subtitleParts.join(" · "),
        items: [
          canPersonal
            ? {
                icon: "queueAdd",
                label: "Додати в чергу особистого потоку",
                onClick: () => appendToPersonalQueue(track),
              }
            : null,
          {
            icon: "play",
            label: "Прослухати прев'ю",
            onClick: () => toggleTrackPreview(track),
          },
          hasTvVideo
            ? {
                icon: "video",
                label: "Дивитись ТВ-відео",
                onClick: () => openTvVideoModal(track),
              }
            : null,
          {
            icon: "mail",
            label: "Замовити в етер з повідомленням",
            hint: avail.canOrder ? "" : reasonText,
            disabled: !avail.canOrder,
            onClick: () => openOrderDialog(track),
          },
          {
            icon: "playlistAdd",
            label: "Додати в плейлист",
            onClick: () => openPlaylistPickerDialog(track),
          },
          ytmUrl
            ? {
                icon: "ytm",
                label: "Відкрити у YouTube Music",
                href: ytmUrl,
              }
            : null,
          spotifyUrl
            ? {
                icon: "spotify",
                label: "Відкрити у Spotify",
                href: spotifyUrl,
              }
            : null,
        ],
      });
    };

    const personalGroup = [
      createPersonalPlayButton(track, { size: "sm" }),
      markDesktopAction(createPersonalQueueButton(track, { size: "sm" })),
    ].filter(Boolean);
    const mediaGroup = [
      markDesktopAction(createPreviewButton(track, { size: "sm" })),
      markDesktopAction(createTvVideoButton(track, { size: "sm" })),
    ].filter(Boolean);
    const orderGroup = [
      h(
        "button",
        {
          type: "button",
          class: "btn subtle sm icon-only catalog-track-desktop-action",
          disabled: !avail.canOrder,
          title: avail.canOrder ? "Замовити з повідомленням" : reasonText,
          "aria-label": "Замовити з повідомленням",
          onclick: () => openOrderDialog(track),
        },
        icon("mail", "sm"),
      ),
    ];
    const actionGroups = [personalGroup, mediaGroup, orderGroup].filter((g) => g.length > 0);
    const groupedActionNodes = [];
    actionGroups.forEach((group, idx) => {
      if (idx > 0) {
        groupedActionNodes.push(
          h("span", { class: "catalog-track-sep catalog-track-desktop-action", "aria-hidden": "true" }),
        );
      }
      groupedActionNodes.push(...group);
    });

    return h(
      "div",
      {
        class: `list-row catalog-track-row${isPlaying ? " is-current" : ""}${isPlayed ? " is-played-cooldown" : ""}${
          isNightBlocked ? " is-night-blocked" : isNightWarn ? " is-night-warn" : ""
        }${!avail.canOrder && !isPlaying ? " is-dim" : ""}`,
        onclick: (e) => {
          if (e.target instanceof Element && e.target.closest("a, button")) return;
          if (performance.now() - lastCardToggleAt < CARD_EXPAND_CLICK_GUARD_MS) return;
          if (!avail.canOrder && !isNightBlocked) return;
          quickOrderTrack(track);
        },
      },
      h(
        "div",
        { class: "catalog-track-top" },
        track.typeLabel
          ? h("span", { class: typeChipClass(track.type, { muted: mutedTypeChip }) }, track.typeLabel)
          : h("span", { class: mutedTypeChip ? "type-chip is-muted" : "type-chip" }, "—"),
        h(
          "div",
          { class: "catalog-track-main-wrap" },
          h(
            "button",
            {
              type: "button",
              class: "catalog-track-trigger",
              disabled: !avail.canOrder && !isNightBlocked,
              title: reasonText,
              onclick: () => {
                if (performance.now() - lastCardToggleAt < CARD_EXPAND_CLICK_GUARD_MS) return;
                quickOrderTrack(track);
              },
            },
            h(
              "span",
              { class: "row-main track-title-line" },
              h("strong", { title: track.title }, track.title),
              createVerifiedTrackBadge(track),
            ),
          ),
          subBits.length
            ? h("div", { class: "catalog-track-sub truncate" }, ...subBits)
            : null,
        ),
        h(
          "div",
          { class: "catalog-track-top-right" },
          renderTrackStatusBadge(track, avail, { showAnimeCooldown: false }),
          h("span", { class: "duration" }, fmtDuration(track.duration)),
          h("span", { class: "catalog-track-sep", "aria-hidden": "true" }),
          h(
            "div",
            { class: "catalog-track-util" },
            createFavoriteButton(track, { size: "sm" }),
            markDesktopAction(createPlaylistAddButton(track, { size: "sm" })),
          ),
        ),
      ),
      h(
        "div",
        { class: "catalog-track-bottom" },
        h(
          "div",
          { class: "catalog-track-bottom-meta" },
          renderTrackExternalLinks(track),
          moodMeta
            ? h(
                "span",
                {
                  class: `badge mood-chip ${moodMeta.cls}${track.moodLocked ? "" : " is-unverified"}`,
                  title: `Настрій: ${moodMeta.label}${track.energy != null ? ` (енергія ${Math.round(track.energy * 100)}%)` : ""}${track.bpm ? ` · ~${Math.round(track.bpm)} BPM` : ""}${track.moodLocked ? " · верифіковано" : " · автовизначення"}`,
                },
                uiIcon(moodMeta.iconName, "sm"),
                moodMeta.shortLabel,
              )
            : null,
        ),
        h(
          "div",
          { class: "row-actions catalog-track-actions" },
          ...groupedActionNodes,
          h(
            "button",
            {
              type: "button",
              class: "btn subtle sm icon-only catalog-track-more-btn",
              title: "Ще дії з треком",
              "aria-label": `Ще дії для «${track.title}»`,
              onclick: (e) => {
                e.stopPropagation();
                openCatalogTrackSheet();
              },
            },
            icon("more", "sm"),
          ),
        ),
      ),
    );
  };

  const renderTypeSections = (sections, nowMs) =>
    sections.map((sec) =>
      h(
        "div",
        { class: "catalog-group" },
        h("div", { class: typeDividerClass(sec.typeKey) }, sec.label),
        h(
          "div",
          { class: "catalog-tracks-grid" },
          ...sec.tracks.map((tr) => renderTrackRow(tr, nowMs, { mutedTypeChip: true })),
        ),
      ),
    );

  const renderAnimeBody = (tracks, nowMs, preGrouped = null) => {
    if (!tracks.length) {
      return h(
        "div",
        { class: "expander-body" },
        h("div", { class: "empty" }, h("p", null, "У цьому аніме ще немає треків за обраним фільтром")),
      );
    }
    const grouped = preGrouped || groupAnimeTracksForCatalog(tracks);
    const blocks = [];

    for (const part of grouped.parts) {
      blocks.push(
        h(
          "div",
          { class: "catalog-group" },
          h("div", { class: "catalog-group-head" }, part.title),
          ...renderTypeSections(part.noAlbumSections, nowMs),
          ...part.albums.map((alb) =>
            h(
              "div",
              { class: "catalog-group" },
              h("div", { class: "catalog-subgroup-head" }, `Альбом: ${alb.albumTitle}`),
              ...renderTypeSections(alb.sections, nowMs),
            ),
          ),
        ),
      );
    }

    for (const alb of grouped.albumsWithoutPart) {
      blocks.push(
        h(
          "div",
          { class: "catalog-group" },
          h("div", { class: "catalog-group-head" }, alb.albumTitle),
          ...renderTypeSections(alb.sections, nowMs),
        ),
      );
    }

    if (grouped.uncategorizedSections.length) {
      const needsHeader = grouped.parts.length > 0 || grouped.albumsWithoutPart.length > 0;
      blocks.push(
        h(
          "div",
          { class: "catalog-group" },
          needsHeader ? h("div", { class: "catalog-group-head" }, "Інші треки") : null,
          ...renderTypeSections(grouped.uncategorizedSections, nowMs),
        ),
      );
    }

    return h("div", { class: "expander-body" }, ...blocks);
  };

  const renderArtistBody = (artist, tracks, nowMs) => {
    if (!tracks.length) {
      return h(
        "div",
        { class: "expander-body" },
        h("div", { class: "empty" }, h("p", null, "У цього виконавця ще немає треків за обраним фільтром")),
      );
    }

    const animeGroups = groupTracksByAnime(tracks, "alpha");
    return h(
      "div",
      { class: "expander-body" },
      ...animeGroups.map((group) => {
        const animeState = getAnimeOrderState(group.animeId, store.radio, nowMs);
        return h(
          "div",
          { class: "catalog-group catalog-artist-anime-group" },
          h(
            "div",
            { class: "catalog-artist-anime-head" },
            renderAnimeLink(group.animeTitle, {
              className: "anime-poster-link",
              tabindex: "-1",
              ariaHidden: "true",
              label: createPosterEl(group.animePoster, group.animeTitle, "thumb poster catalog-mini-poster"),
            }),
            (() => {
              const origTitle = getTrackAnimeOriginalTitle(group, getAnimeTitleLang());
              return h(
                "div",
                { class: "catalog-artist-anime-meta" },
                h("strong", { class: "truncate", title: group.animeTitle }, renderAnimeLink(group.animeTitle)),
                origTitle && origTitle !== group.animeTitle
                  ? h("small", { class: "truncate", title: origTitle }, origTitle)
                  : null,
              );
            })(),
            h(
              "div",
              { class: "anime-card-badges" },
              h("span", { class: "badge num" }, `${group.tracks.length} трек.`),
              renderAnimeOrderBadge(group.animeId, animeState),
            ),
          ),
          h(
            "div",
            { class: "catalog-tracks-grid" },
            ...group.tracks.map((tr) =>
              renderTrackRow(tr, nowMs, {
                excludeArtistId: artist.id,
              }),
            ),
          ),
        );
      }),
    );
  };

  const updateHeadBadges = ({ primaryIcon, primaryLabel, primaryCount, tracksCount }) => {
    headBadgesEl.replaceChildren(
      h("span", { class: "badge catalog-stat-badge num" }, icon(primaryIcon, "sm"), `${primaryLabel}: ${primaryCount}`),
      h("span", { class: "badge accent catalog-stat-badge num" }, icon("music", "sm"), `Треків: ${tracksCount}`),
    );
  };

  const tryReorderInPlace = (orderedIds, prefix) => {
    const existing = Array.from(listWrap.children);
    if (!existing.length || existing.length !== orderedIds.length) return false;
    const nodeById = new Map();
    for (const el of existing) {
      const cardId = el.dataset?.cardId;
      if (!cardId || !cardId.startsWith(prefix)) return false;
      nodeById.set(cardId, el);
    }
    const orderedNodes = [];
    for (const id of orderedIds) {
      const node = nodeById.get(`${prefix}${id}`);
      if (!node) return false;
      orderedNodes.push(node);
    }
    applySortReorder(listWrap, orderedNodes);
    return true;
  };

  const renderAnimesList = ({ sortOnly = false } = {}) => {
    renderFranchiseBanner();
    const normFilter = normalizeQuery(filterText);
    const titleLang = getAnimeTitleLang();
    const items = filterAndSortCatalogAnimes(store.catalog.animes || [], {
      filterType,
      query: filterText,
      sortBy: animeSort,
      sortDir: animeSortDir,
      titleLang,
      trackRequestCounts: store.radio.stats?.trackRequestCounts || {},
      franchiseIds: activeFranchise ? activeFranchise.matchedAnimeIds : null,
      useFranchiseOrder: Boolean(activeFranchise && !activeFranchise.customSort),
      filters: animeFilters,
    });
    lastMatchedAnimeCount = items.length;
    if (filtersOpen) syncFiltersCountText();

    const totalTracks = items.reduce((acc, x) => acc + x.filteredTracks.length, 0);
    updateHeadBadges({
      primaryIcon: "tv",
      primaryLabel: "Тайтлів",
      primaryCount: items.length,
      tracksCount: totalTracks,
    });

    if (sortOnly && tryReorderInPlace(items.map((x) => x.anime.id), "anime:")) {
      return items.length;
    }

    if (!items.length) {
      const hasMetaFilters = countActiveAnimeFilters(animeFilters) > 0;
      listWrap.replaceChildren(
        h(
          "div",
          { class: "card empty" },
          icon(activeFranchise ? "layers" : hasMetaFilters ? "filter" : "library"),
          h(
            "p",
            null,
            activeFranchise
              ? "У цій франшизі немає тайтлів за обраним фільтром."
              : hasMetaFilters
              ? "За обраними фільтрами тайтлів не знайдено."
              : store.catalog.loaded
              ? "Нічого не знайдено. Додайте аніме в адмінці або змініть фільтр."
              : "Завантаження каталогу…",
          ),
          activeFranchise || hasMetaFilters
            ? h(
                "div",
                { class: "row-actions" },
                hasMetaFilters
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "btn sm accent",
                        onclick: () => resetAnimeFilters(),
                      },
                      "Скинути фільтри",
                    )
                  : null,
                activeFranchise
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "btn sm",
                        onclick: () => clearFranchiseFilter(),
                      },
                      "Показати весь каталог",
                    )
                  : null,
              )
            : null,
        ),
      );
      return 0;
    }

    if (items.length <= 3 && expandedAnimeIds.size === 0 && !normFilter) {
      expandedAnimeIds.add(items[0].anime.id);
    }

    const autoExpand = Boolean(normFilter) && items.length <= 6;
    const nowMs = getServerNowMs();

    listWrap.replaceChildren(
      ...items.map(({ anime, filteredTracks }) => {
        const isOpen = expandedAnimeIds.has(anime.id) || autoExpand;
        const grouped = isOpen ? groupAnimeTracksForCatalog(filteredTracks) : null;
        const animeState = getAnimeOrderState(anime.id, store.radio, nowMs);
        const categoriesCount = grouped
          ? grouped.parts.length +
            grouped.albumsWithoutPart.length +
            (grouped.uncategorizedSections.length ? 1 : 0)
          : countAnimeCategories(filteredTracks);

        const canLoadFranchise = Boolean(
          (anime.hikkaSlug || anime.malId) && anime.hasFranchise !== false,
        );
        const isFranchiseLoading = loadingFranchiseAnimeId === anime.id;
        const isFranchiseActive = Boolean(activeFranchise && activeFranchise.matchedSet.has(anime.id));
        const isMetaSyncing = syncingAnimeMetaIds.has(anime.id);

        const seasonLabel = formatAnimeSeasonLabel(anime.season, anime.year);
        const typeLabel = formatMediaTypeLabel(anime.mediaType);
        const statusLabel = formatAnimeStatusLabel(anime.status);
        const animeSummary = isOpen
          ? computeAnimeSummaryStats(anime.tracks || filteredTracks, store.radio.stats?.trackRequestCounts || {})
          : null;

        const formatSeason = [typeLabel, seasonLabel].filter(Boolean).join(" · ");
        let catalogSpecContent = null;
        if (isOpen) {
          const catalogSpecNodes = [
            h(
              "span",
              { class: "anime-spec-pill is-tracks num", title: "Кількість треків у каталозі" },
              icon("music", "sm"),
              `${filteredTracks.length} трек.`,
              categoriesCount > 1 ? h("span", { class: "anime-spec-sub" }, `· ${categoriesCount} кат.`) : null,
            ),
          ];
          if (animeSummary) {
            const typeItems = [
              animeSummary.opCount ? { key: "op", label: "OP", count: animeSummary.opCount } : null,
              animeSummary.edCount ? { key: "ed", label: "ED", count: animeSummary.edCount } : null,
              animeSummary.ostCount ? { key: "ost", label: "OST", count: animeSummary.ostCount } : null,
            ].filter(Boolean);
            for (const it of typeItems) {
              catalogSpecNodes.push(
                h(
                  "span",
                  { class: `anime-spec-pill is-type-${it.key} num` },
                  h("span", { class: "anime-spec-type-k" }, it.label),
                  String(it.count),
                ),
              );
            }
            if (animeSummary.totalDurationSec > 0) {
              catalogSpecNodes.push(
                h(
                  "span",
                  { class: "anime-spec-pill is-duration num", title: "Загальна тривалість треків" },
                  icon("history", "sm"),
                  fmtDuration(animeSummary.totalDurationSec),
                ),
              );
            }
            if (animeSummary.totalVotes > 0) {
              catalogSpecNodes.push(
                h(
                  "span",
                  { class: "anime-spec-pill is-votes num", title: "Загалом голосів / замовлень" },
                  icon("requests", "sm"),
                  `Голосів: ${animeSummary.totalVotes}`,
                ),
              );
            }
          }
          catalogSpecContent = h("span", { class: "anime-spec-pills" }, ...catalogSpecNodes);
        }

        const toggleAnime = () => {
          lastCardToggleAt = performance.now();
          if (expandedAnimeIds.has(anime.id)) expandedAnimeIds.delete(anime.id);
          else expandedAnimeIds.add(anime.id);
          renderListOnly();
        };

        const openHeroActions = isOpen
          ? h(
              "div",
              { class: "anime-hero-actions" },
              anime.hikkaSlug
                ? h(
                    "a",
                    {
                      href: `https://hikka.io/anime/${encodeURIComponent(anime.hikkaSlug)}`,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      class: "btn subtle sm anime-ext-btn",
                      title: "Відкрити сторінку тайтлу на Hikka",
                    },
                    hikkaIcon("sm"),
                    "Hikka",
                  )
                : null,
              anime.malId
                ? h(
                    "a",
                    {
                      href: `https://myanimelist.net/anime/${encodeURIComponent(anime.malId)}`,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      class: "btn subtle sm anime-ext-btn",
                      title: "Відкрити сторінку тайтлу на MyAnimeList",
                    },
                    icon("open", "sm"),
                    "MAL",
                  )
                : null,
              canLoadFranchise
                ? h(
                    "button",
                    {
                      type: "button",
                      class: `btn subtle sm catalog-franchise-btn has-label${isFranchiseActive ? " is-active" : ""}`,
                      disabled: isFranchiseLoading,
                      "aria-pressed": String(isFranchiseActive),
                      title: isFranchiseActive
                        ? "Показати всі тайтли каталогу"
                        : `Показати всі тайтли франшизи «${anime.displayTitle || anime.title}»`,
                      onclick: () => toggleAnimeFranchise(anime),
                    },
                    icon(isFranchiseLoading ? "sync" : "layers", "sm"),
                    h(
                      "span",
                      { class: "catalog-franchise-label" },
                      isFranchiseLoading ? "Завантаження…" : isFranchiseActive ? "Усі тайтли" : "Франшиза",
                    ),
                  )
                : null,
              store.session.isAdmin
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "btn subtle sm",
                      disabled: isMetaSyncing,
                      title: "Підтягнути інформацію з Hikka / AniList",
                      onclick: () => syncAnimeMetadata(anime),
                    },
                    icon("sync", "sm"),
                    isMetaSyncing ? "Оновлення…" : "Оновити інфу",
                  )
                : null,
              store.session.isAdmin
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "btn subtle sm icon-only",
                      title: "Редагувати аніме",
                      "aria-label": "Редагувати аніме",
                      onclick: async () => {
                        const { openEditAnimeModal } = await import("./admin-modals.js");
                        openEditAnimeModal(anime, () => renderListOnly());
                      },
                    },
                    icon("edit", "sm"),
                  )
                : null,
              store.session.isAdmin
                ? h(
                    "a",
                    {
                      href: routeHref(adminRoute({ animeId: anime.id })),
                      class: "btn subtle sm",
                      title: "Відкрити цей тайтл в адмінці",
                      onclick: (e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                        e.preventDefault();
                        navigate(adminRoute({ animeId: anime.id }));
                      },
                    },
                    icon("admin", "sm"),
                    "В адмінці",
                  )
                : null,
            )
          : null;

        const collapsedFranchiseBtn =
          !isOpen && canLoadFranchise
            ? h(
                "button",
                {
                  type: "button",
                  class: `btn subtle sm catalog-franchise-btn icon-only${isFranchiseActive ? " is-active" : ""}`,
                  disabled: isFranchiseLoading,
                  "aria-pressed": String(isFranchiseActive),
                  title: isFranchiseActive
                    ? "Показати всі тайтли каталогу"
                    : `Показати всі тайтли франшизи «${anime.displayTitle || anime.title}»`,
                  "aria-label": isFranchiseActive
                    ? "Скинути фільтр франшизи"
                    : `Показати франшизу ${anime.displayTitle || anime.title}`,
                  onclick: () => toggleAnimeFranchise(anime),
                },
                icon(isFranchiseLoading ? "sync" : "layers", "sm"),
              )
            : null;

        const animeTitleLabel = anime.displayTitle || anime.title;
        const animeOrigTitle = getAnimeOriginalTitle(anime, titleLang);
        const orderBadge = renderAnimeOrderBadge(anime.id, animeState);
        const metaSpecs = [];
        if (isOpen) {
          if (formatSeason) metaSpecs.push({ label: "Формат і сезон", value: formatSeason });
          if (anime.episodes) metaSpecs.push({ label: "Епізоди", value: `${anime.episodes} еп.`, num: true });
          if (anime.studio) metaSpecs.push({ label: "Студія", value: anime.studio });
        }
        const hasGenres = isOpen && Array.isArray(anime.genres) && anime.genres.length > 0;
        const hasHeroTopMeta = isOpen && Boolean(anime.score || statusLabel || orderBadge);
        const hasHeroActions = Boolean(
          openHeroActions && openHeroActions.childNodes && openHeroActions.childNodes.length > 0,
        );

        return h(
          "article",
          {
            class: `card expander catalog-card${isOpen ? " is-open" : ""}${animeState.ordered ? " is-anime-ordered" : ""}`,
            dataset: { cardId: `anime:${anime.id}` },
          },
          h(
            "div",
            { class: `catalog-anime-top${isOpen ? " is-hero" : ""}` },
            isOpen ? createHeroBackgroundEl(null, anime.poster) : null,
            h("button", {
              type: "button",
              class: "catalog-card-hitarea",
              "aria-expanded": String(isOpen),
              "aria-label": `${isOpen ? "Згорнути" : "Розгорнути"} ${animeTitleLabel}`,
              onclick: toggleAnime,
            }),
            h(
              "div",
              { class: "catalog-anime-summary" },
              createPosterEl(anime.poster, anime.displayTitle, isOpen ? "thumb poster xl" : "thumb poster lg"),
              isOpen
                ? h(
                    "div",
                    { class: "catalog-anime-info is-hero-layout" },
                    h(
                      "div",
                      { class: "anime-hero-head" },
                      h(
                        "div",
                        { class: "anime-hero-titles" },
                        h("h2", null, animeTitleLabel),
                        animeOrigTitle && animeOrigTitle !== animeTitleLabel
                          ? h("p", null, animeOrigTitle)
                          : null,
                      ),
                      hasHeroTopMeta
                        ? h(
                            "div",
                            { class: "anime-hero-top-meta" },
                            anime.score
                              ? h(
                                  "span",
                                  { class: "badge anime-score-badge num" },
                                  icon("star", "sm"),
                                  String(anime.score),
                                )
                              : null,
                            statusLabel ? h("span", { class: "badge subtle-meta" }, statusLabel) : null,
                            orderBadge,
                          )
                        : null,
                    ),
                    h(
                      "div",
                      { class: `anime-hero-specs${metaSpecs.length ? " has-meta" : ""}` },
                      metaSpecs.length
                        ? h(
                            "div",
                            { class: "anime-hero-meta-specs" },
                            ...metaSpecs.map((spec) =>
                              h(
                                "div",
                                { class: "anime-hero-spec" },
                                h("span", { class: "anime-hero-spec-label" }, spec.label),
                                h(
                                  "span",
                                  {
                                    class: `anime-hero-spec-val${spec.num ? " num" : ""}`,
                                    title: spec.value,
                                  },
                                  spec.value,
                                ),
                              ),
                            ),
                          )
                        : null,
                      h(
                        "div",
                        { class: "anime-hero-spec anime-hero-catalog-spec" },
                        h("span", { class: "anime-hero-spec-label" }, "У каталозі"),
                        h("span", { class: "anime-hero-spec-val num" }, catalogSpecContent),
                      ),
                    ),
                    hasGenres || hasHeroActions
                      ? h(
                          "div",
                          { class: "anime-hero-footer" },
                          hasGenres
                            ? h(
                                "div",
                                { class: "anime-genres" },
                                ...anime.genres.slice(0, 8).map((g) => h("span", { class: "anime-genre-chip" }, g)),
                              )
                            : null,
                          hasHeroActions ? openHeroActions : null,
                        )
                      : null,
                  )
                : h(
                    "div",
                    { class: "catalog-anime-info" },
                    h("h2", null, animeTitleLabel),
                    animeOrigTitle && animeOrigTitle !== animeTitleLabel
                      ? h("p", null, animeOrigTitle)
                      : null,
                    h(
                      "div",
                      { class: "anime-card-badges" },
                      h("span", { class: "badge num" }, `${filteredTracks.length} трек.`),
                      categoriesCount > 1 ? h("span", { class: "badge num" }, `${categoriesCount} кат.`) : null,
                      anime.year ? h("span", { class: "badge num" }, String(anime.year)) : null,
                      anime.score
                        ? h("span", { class: "badge anime-score-badge num" }, icon("star", "sm"), String(anime.score))
                        : null,
                      orderBadge,
                    ),
                  ),
            ),
            collapsedFranchiseBtn,
            h("span", { class: "chev", "aria-hidden": "true" }, icon("chevron-down")),
          ),
          isOpen ? renderAnimeBody(filteredTracks, nowMs, grouped, anime) : null,
        );
      }),
    );

    return items.length;
  };

  const renderArtistsList = ({ sortOnly = false } = {}) => {
    renderFranchiseBanner();
    const normFilter = normalizeQuery(filterText);
    const items = buildArtistCatalogItems(store.catalog.animes || [], store.catalog.artists || [], {
      filterType,
      query: filterText,
      sortBy: artistSort,
      sortDir: artistSortDir,
      trackRequestCounts: store.radio.stats?.trackRequestCounts || {},
    });

    const uniqueTrackIds = new Set();
    for (const item of items) {
      for (const tr of item.filteredTracks) uniqueTrackIds.add(tr.id);
    }

    updateHeadBadges({
      primaryIcon: "mic",
      primaryLabel: "Виконавців",
      primaryCount: items.length,
      tracksCount: uniqueTrackIds.size,
    });

    if (sortOnly && tryReorderInPlace(items.map((x) => x.artist.id), "artist:")) {
      return items.length;
    }

    if (!items.length) {
      listWrap.replaceChildren(
        h(
          "div",
          { class: "card empty" },
          icon("mic"),
          h(
            "p",
            null,
            store.catalog.loaded
              ? "Виконавців за обраним фільтром не знайдено."
              : "Завантаження каталогу…",
          ),
        ),
      );
      return 0;
    }

    const autoExpand = Boolean(normFilter) && items.length <= 4;
    const nowMs = getServerNowMs();

    listWrap.replaceChildren(
      ...items.map(({ artist, filteredTracks, animeCount }) => {
        const isOpen = expandedArtistIds.has(artist.id) || autoExpand;
        const pageHref = routeHref(artistRoute(artist.id));

        const toggleArtist = () => {
          lastCardToggleAt = performance.now();
          if (expandedArtistIds.has(artist.id)) expandedArtistIds.delete(artist.id);
          else expandedArtistIds.add(artist.id);
          renderListOnly();
        };

        const openPageLink = h(
          "a",
          {
            href: pageHref,
            class: isOpen ? "btn subtle sm catalog-artist-open has-label" : "btn subtle sm icon-only catalog-artist-open",
            title: `Відкрити сторінку виконавця «${artist.name}»`,
            "aria-label": `Відкрити сторінку виконавця ${artist.name}`,
            onclick: (e) => {
              e.preventDefault();
              navigate(artistRoute(artist.id));
            },
          },
          icon("open", "sm"),
          isOpen ? h("span", { class: "catalog-artist-open-label" }, "Сторінка виконавця") : null,
        );

        return h(
          "article",
          {
            class: `card expander catalog-card catalog-artist-card${isOpen ? " is-open" : ""}`,
            dataset: { cardId: `artist:${artist.id}` },
          },
          h(
            "div",
            { class: `catalog-artist-top${isOpen ? " is-hero" : ""}` },
            isOpen ? createHeroBackgroundEl(artist.banner, artist.photo) : null,
            h("button", {
              type: "button",
              class: "catalog-card-hitarea",
              "aria-expanded": String(isOpen),
              "aria-label": `${isOpen ? "Згорнути" : "Розгорнути"} ${artist.name}`,
              onclick: toggleArtist,
            }),
            h(
              "div",
              { class: "catalog-artist-summary" },
              createArtistAvatarEl(artist, isOpen ? "artist-catalog-avatar is-xl" : "artist-catalog-avatar"),
              h(
                "div",
                { class: "catalog-anime-info" },
                h(
                  "div",
                  { class: "catalog-artist-name-row" },
                  h("h2", { title: artist.name }, artist.name),
                  artist.alias ? h("span", { class: "badge accent" }, artist.alias) : null,
                ),
                isOpen && artist.bio
                  ? h("p", { class: "catalog-artist-bio-snippet" }, artist.bio)
                  : null,
                h(
                  "div",
                  { class: "anime-card-badges" },
                  h("span", { class: "badge num" }, `${filteredTracks.length} трек.`),
                  animeCount > 0 ? h("span", { class: "badge num" }, `${animeCount} тайтл.`) : null,
                  isOpen && artist.subscribers
                    ? h("span", { class: "badge num" }, `${artist.subscribers} підп.`)
                    : null,
                ),
                isOpen
                  ? h(
                      "div",
                      { class: "anime-hero-actions" },
                      openPageLink,
                      createFavoriteArtistButton(artist, { size: "sm", withLabel: true, subtle: false }),
                      store.session.isAdmin
                        ? h(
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
                          )
                        : null,
                    )
                  : null,
              ),
            ),
            !isOpen
              ? h(
                  "div",
                  { class: "catalog-artist-quick-actions" },
                  createFavoriteArtistButton(artist, { size: "sm" }),
                  openPageLink,
                )
              : null,
            h("span", { class: "chev", "aria-hidden": "true" }, icon("chevron-down")),
          ),
          isOpen ? renderArtistBody(artist, filteredTracks, nowMs) : null,
        );
      }),
    );

    return items.length;
  };

  const syncAnimeMetadata = async (anime) => {
    if (!anime?.id || syncingAnimeMetaIds.has(anime.id)) return;
    syncingAnimeMetaIds.add(anime.id);
    renderListOnly();
    try {
      const res = await apiRequest(`/api/animes/${encodeURIComponent(anime.id)}/sync-metadata`, {
        method: "POST",
      });
      await fetchCatalog();
      showToast(
        res?.updated ? "Інформацію тайтлу оновлено!" : "Нових даних не знайдено",
        res?.updated ? "ok" : "info",
      );
    } catch (err) {
      showToast(err.message || "Не вдалося оновити метадані", "err");
    } finally {
      syncingAnimeMetaIds.delete(anime.id);
      renderListOnly();
    }
  };

  const renderListOnly = ({ sortOnly = false } = {}) => {
    if (activeTab === "artists") return renderArtistsList({ sortOnly });
    return renderAnimesList({ sortOnly });
  };

  const debouncedSearchRender = debounce(() => renderListOnly(), 120);
  const searchInput = h("input", {
    type: "search",
    class: "textbox",
    value: filterText,
    oninput: (e) => {
      filterText = e.target.value;
      store.catalogQuery = filterText;
      if (!filterText && window.location.search) {
        syncUrl();
      }
      debouncedSearchRender();
    },
  });

  const syncSearchMeta = () => {
    const isArtists = activeTab === "artists";
    const label = isArtists ? "Пошук виконавця або псевдоніма" : "Фільтр за назвою аніме";
    searchInput.placeholder = `${label}…`;
    searchInput.setAttribute("aria-label", label);
  };

  const typeCodes = ["ALL", "OP", "ED", "OST"];
  const typeTabs = typeCodes.map((code) =>
    h(
      "button",
      {
        type: "button",
        role: "tab",
        "aria-selected": String(filterType === code),
        onclick: () => {
          filterType = code;
          typeTabs.forEach((b, idx) =>
            b.setAttribute("aria-selected", String(typeCodes[idx] === filterType)),
          );
          renderListOnly();
        },
      },
      code === "ALL" ? "Усі" : code,
    ),
  );

  const sortControl = createSortControl({
    options: activeTab === "artists" ? ARTIST_SORT_OPTIONS : ANIME_SORT_OPTIONS,
    value: activeTab === "artists" ? artistSort : animeSort,
    dir: activeTab === "artists" ? artistSortDir : animeSortDir,
    ariaLabel: activeTab === "artists" ? "Сортування виконавців" : "Сортування тайтлів",
    onChange: ({ sortBy, sortDir }) => {
      const options = activeTab === "artists" ? ARTIST_SORT_OPTIONS : ANIME_SORT_OPTIONS;
      if (activeTab === "artists") {
        artistSort = sortBy;
        artistSortDir = sortDir;
        store.catalogArtistSort = sortBy;
        store.catalogArtistSortDir = sortDir;
      } else {
        animeSort = sortBy;
        animeSortDir = sortDir;
        store.catalogAnimeSort = sortBy;
        store.catalogAnimeSortDir = sortDir;
        if (activeFranchise) {
          activeFranchise.customSort = true;
          renderFranchiseBanner();
        }
      }
      const count = renderListOnly({ sortOnly: true });
      const selectedLabel = options.find((opt) => opt.id === sortBy)?.label || sortBy;
      const dirLabel = sortDir === "desc" ? "за спаданням" : "за зростанням";
      const noun = activeTab === "artists" ? "виконавців" : "тайтлів";
      sortStatusEl.textContent = `Відсортовано: ${selectedLabel} (${dirLabel}), ${count} ${noun}`;
    },
  });

  const syncSortControl = () => {
    const isArtists = activeTab === "artists";
    sortControl.setState({
      options: isArtists ? ARTIST_SORT_OPTIONS : ANIME_SORT_OPTIONS,
      value: isArtists ? artistSort : animeSort,
      dir: isArtists ? artistSortDir : animeSortDir,
      ariaLabel: isArtists ? "Сортування виконавців" : "Сортування тайтлів",
    });
  };

  const modeDefs = [
    { id: "animes", label: "Аніме", ic: "tv" },
    { id: "artists", label: "Виконавці", ic: "mic" },
  ];
  const modeTabs = modeDefs.map((def) =>
    h(
      "button",
      {
        type: "button",
        role: "tab",
        "aria-selected": String(activeTab === def.id),
        onclick: () => {
          if (activeTab === def.id) return;
          activeTab = def.id;
          store.catalogTab = activeTab;
          if (activeTab !== "animes" && activeFranchise) {
            clearFranchiseFilter({ rerender: false });
          }
          filterText = "";
          store.catalogQuery = "";
          searchInput.value = "";
          modeTabs.forEach((b, idx) =>
            b.setAttribute("aria-selected", String(modeDefs[idx].id === activeTab)),
          );
          syncSearchMeta();
          syncSortControl();
          syncFilterControls();
          syncUrl();
          renderListOnly();
        },
      },
      icon(def.ic, "sm"),
      def.label,
    ),
  );

  syncSearchMeta();
  syncSortControl();
  syncFilterControls();

  container.replaceChildren(
    h(
      "header",
      { class: "page-head catalog-page-head" },
      h(
        "div",
        { class: "catalog-head-left" },
        h("h1", null, t.nav.catalog),
        h("div", { class: "segmented catalog-mode-tabs", role: "tablist", "aria-label": "Розділ каталогу" }, ...modeTabs),
      ),
      headBadgesEl,
    ),
    h(
      "div",
      { class: "catalog-toolbar-wrap" },
      h(
        "div",
        { class: "catalog-toolbar" },
        h(
          "div",
          { class: "catalog-toolbar-left" },
          h("div", { class: "segmented", role: "tablist", "aria-label": "Фільтр за типом" }, ...typeTabs),
        ),
        h(
          "div",
          { class: "catalog-toolbar-center" },
          h("div", { class: "textbox-wrap catalog-search-wrap" }, searchInput, icon("search")),
        ),
        h(
          "div",
          { class: "catalog-toolbar-right" },
          sortControl.el,
          filterToggleBtn,
        ),
      ),
      filtersPanelEl,
    ),
    sortStatusEl,
    franchiseBannerEl,
    listWrap,
  );

  const getRadioSig = () => {
    const r = store.radio;
    const cur = r.current ? `${r.current.id}:${r.current.animeId || ""}` : "";
    const q = (r.queue || [])
      .map((item) => `${item.id}:${(item.votes || []).some((v) => v.isMine) ? 1 : 0}`)
      .join(",");
    const cds = Object.entries(r.cooldowns || {})
      .map(([k, v]) => `${k}:${v}`)
      .join(",");
    const acds = Object.entries(r.animeCooldowns || {})
      .map(([k, v]) => `${k}:${v}`)
      .join(",");
    const activeSort = activeTab === "artists" ? artistSort : animeSort;
    const reqs =
      activeSort === "popular"
        ? Object.entries(r.stats?.trackRequestCounts || {})
            .map(([k, v]) => `${k}:${v}`)
            .join(",")
        : "";
    return `${cur}|${q}|${cds}|${acds}|${reqs}`;
  };
  let lastRadioSig = getRadioSig();

  const tryFocusPendingAnime = () => {
    if (!pendingFocusAnimeId) return false;
    const target = (store.catalog.animes || []).find((a) => a.id === pendingFocusAnimeId);
    if (!target) return false;
    activeTab = "animes";
    store.catalogTab = "animes";
    if (!filterText.trim()) {
      filterText = target.displayTitle || target.title || "";
      store.catalogQuery = filterText;
      if (searchInput.value !== filterText) searchInput.value = filterText;
    }
    if (countActiveAnimeFilters(animeFilters) > 0) {
      resetAnimeFilters({ rerender: false });
    }
    expandedAnimeIds.add(target.id);
    scrollFocusAnimeId = target.id;
    pendingFocusAnimeId = "";
    return true;
  };

  const flushScrollFocusAnime = () => {
    if (!scrollFocusAnimeId) return;
    const idToScroll = scrollFocusAnimeId;
    scrollFocusAnimeId = "";
    queueMicrotask(() => {
      const cardEl = [...listWrap.querySelectorAll("[data-card-id]")].find(
        (el) => el.dataset.cardId === `anime:${idToScroll}`,
      );
      cardEl?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    });
  };

  const unsubs = [
    subscribe("catalog", () => {
      if (store.catalog.catalogVersion !== franchiseCacheVersion) {
        franchiseCache.clear();
        franchiseCacheVersion = store.catalog.catalogVersion;
      }
      const focused = tryFocusPendingAnime();
      if (filtersOpen && activeTab === "animes") renderFiltersPanel();
      renderListOnly();
      if (focused) flushScrollFocusAnime();
    }),
    subscribe("radio", () => {
      const nextSig = getRadioSig();
      if (nextSig === lastRadioSig) return;
      lastRadioSig = nextSig;
      renderListOnly();
    }),
    subscribe("favorites", () => renderListOnly()),
    subscribe("favoriteArtists", () => {
      if (activeTab === "artists") renderListOnly();
    }),
    subscribe("playlists", () => renderListOnly()),
    subscribe("session", () => renderListOnly()),
    onThemeChange((info) => {
      if (info?.changed === "animeTitleLang") renderListOnly();
    }),
  ];
  const cdTimer = setInterval(() => tickCooldownBadges(listWrap, () => renderListOnly()), 1000);
  tryFocusPendingAnime();
  renderListOnly();
  flushScrollFocusAnime();

  return () => {
    franchiseReqSeq += 1;
    clearInterval(cdTimer);
    sortControl.destroy();
    unsubs.forEach((fn) => fn());
  };
}
