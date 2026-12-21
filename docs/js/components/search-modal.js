/** Global Search Modal (Ctrl/Cmd+K or /, Esc to close, keyboard arrows + Enter) styled to sakuradio-next. */

import { createPosterEl, debounce, h, icon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import {
  getCurrentPersonalTrack,
  getServerNowMs,
  isPersonalStreamActive,
  store,
  subscribe,
} from "../core/store.js";
import { playPersonalTrack } from "../core/audio.js";
import { isTrackPlayableForPersonal } from "../core/personal-player-logic.js";
import {
  formatCooldownRemaining,
  getTrackAvailability,
  searchCatalog,
} from "../core/catalog-logic.js";
import { createFavoriteButton } from "./auth-dialog.js";
import { createPlaylistAddButton } from "./playlist-picker.js";
import { createPreviewButton, stopTrackPreview } from "../core/preview.js";
import { openOrderDialog, quickOrderTrack } from "./order-dialog.js";
import {
  createPersonalQueueButton,
  createPersonalTrackActions,
  renderMetaLinks,
  tickCooldownBadges,
} from "./anime-cards.js";
import { createRandomFavoriteButton } from "./random-favorite.js";
import { showToast } from "./toast.js";

const VIEW_MODE_KEY = "sakuradio.searchViewMode";

let openModalRef = null;

function loadSearchViewMode() {
  try {
    const raw = localStorage.getItem(VIEW_MODE_KEY);
    if (raw === "list" || raw === "grid") return raw;
  } catch {}
  return "grid";
}

function saveSearchViewMode(mode) {
  try {
    localStorage.setItem(VIEW_MODE_KEY, mode);
  } catch {}
}

function availabilityLabel(avail) {
  switch (avail.status) {
    case "playing":
      return t.availability.playing;
    case "queued":
      return t.availability.queued;
    case "cooldown":
      return typeof avail.cooldownRemainingSec === "number"
        ? formatCooldownRemaining(avail.cooldownRemainingSec)
        : t.availability.cooldown;
    case "animeCooldown":
      return typeof avail.cooldownRemainingSec === "number"
        ? formatCooldownRemaining(avail.cooldownRemainingSec)
        : t.availability.animeCooldown;
    case "busy":
      return t.availability.busy;
    case "unavailable":
      return t.availability.unavailable;
    default:
      return t.availability.order;
  }
}

function availabilityErrorText(avail) {
  switch (avail.status) {
    case "playing":
      return t.availability.playing;
    case "queued":
      return t.availability.queued;
    case "cooldown":
      return t.availability.errCooldown;
    case "animeCooldown":
      return t.availability.errAnimeCooldown;
    case "busy":
      return t.availability.busy;
    default:
      return t.availability.unavailable;
  }
}

function typeChipClass(type) {
  if (type === "OP") return "type-chip op";
  if (type === "ED") return "type-chip ed";
  if (type === "OST") return "type-chip ost";
  return "type-chip";
}

export function openSearchModal() {
  if (openModalRef) return;

  let viewMode = loadSearchViewMode(); // "grid" | "list"
  let typeFilter = "ALL"; // "ALL" | "OP" | "ED" | "OST"
  let onlyAvailable = false;

  const dialog = h("dialog", {
    class: "content-dialog wide search-modal-dialog",
    closedby: "any",
    "aria-label": "Пошук по каталогу",
  });

  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const isOutside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let downOut = false;
    dialog.addEventListener("pointerdown", (e) => {
      downOut = isOutside(e);
    });
    dialog.addEventListener("pointerup", (e) => {
      if (downOut && isOutside(e)) dialog.close();
    });
  }

  const input = h("input", {
    type: "search",
    class: "search-input",
    placeholder: t.search.placeholder,
    "aria-label": t.search.placeholder,
    autofocus: true,
  });

  const filtersEl = h("div", { class: "search-filters" });
  const anchorsEl = h("nav", {
    class: "search-anchors",
    "aria-label": "Швидкий перехід по розділах",
    hidden: true,
  });
  const resultsEl = h("div", { class: "search-results" });
  const footerEl = h("div", { class: "search-footer" });
  const viewSwitchEl = h("div", {
    class: "search-view-switch",
    role: "group",
    "aria-label": "Режим відображення",
  });

  let flatTracks = [];
  let selectedIdx = -1;
  let renderedSections = [];

  const close = () => dialog.close();

  const isTwoColGrid = () =>
    viewMode === "grid" && (typeof window === "undefined" || window.innerWidth > 720);

  const renderViewSwitch = () => {
    viewSwitchEl.replaceChildren(
      h(
        "button",
        {
          type: "button",
          class: `search-view-btn${viewMode === "list" ? " is-active" : ""}`,
          "aria-pressed": String(viewMode === "list"),
          title: "Компактний список",
          onclick: () => {
            if (viewMode === "list") return;
            viewMode = "list";
            saveSearchViewMode(viewMode);
            renderViewSwitch();
            renderFooter();
            renderResults();
          },
        },
        icon("viewList", "sm"),
        h("span", { class: "search-view-label" }, "Список"),
      ),
      h(
        "button",
        {
          type: "button",
          class: `search-view-btn${viewMode === "grid" ? " is-active" : ""}`,
          "aria-pressed": String(viewMode === "grid"),
          title: "Сітка карток",
          onclick: () => {
            if (viewMode === "grid") return;
            viewMode = "grid";
            saveSearchViewMode(viewMode);
            renderViewSwitch();
            renderFooter();
            renderResults();
          },
        },
        icon("viewCompact", "sm"),
        h("span", { class: "search-view-label" }, "Сітка"),
      ),
    );
  };

  const renderFooter = () => {
    const keys =
      viewMode === "grid"
        ? [h("kbd", { class: "search-kbd" }, "↑"), h("kbd", { class: "search-kbd" }, "↓"), h("kbd", { class: "search-kbd" }, "←"), h("kbd", { class: "search-kbd" }, "→")]
        : [h("kbd", { class: "search-kbd" }, "↑"), h("kbd", { class: "search-kbd" }, "↓")];
    footerEl.replaceChildren(
      h(
        "div",
        { class: "search-footer-keys" },
        h("span", { class: "search-footer-group" }, ...keys, viewMode === "grid" ? " сітка" : " навігація"),
        h("span", { class: "search-footer-group" }, h("kbd", { class: "search-kbd" }, "Enter"), isPersonalStreamActive() ? " відтворити" : " замовити"),
        h("span", { class: "search-footer-group search-footer-esc" }, h("kbd", { class: "search-kbd" }, "Esc"), " закрити"),
      ),
    );
  };

  const renderFilters = () => {
    const typeOptions = [
      ["ALL", "Усі"],
      ["OP", "OP"],
      ["ED", "ED"],
      ["OST", "OST"],
    ];
    filtersEl.replaceChildren(
      h(
        "div",
        { class: "search-filter-pills" },
        ...typeOptions.map(([val, label]) =>
          h(
            "button",
            {
              type: "button",
              class: `search-filter-pill${typeFilter === val ? " is-on" : ""}`,
              "aria-pressed": String(typeFilter === val),
              onclick: () => {
                if (typeFilter === val) return;
                typeFilter = val;
                selectedIdx = 0;
                resultsEl.scrollTop = 0;
                renderResults();
              },
            },
            label,
          ),
        ),
        h("span", { class: "search-filter-sep", "aria-hidden": "true" }),
        h(
          "button",
          {
            type: "button",
            class: `search-filter-pill${onlyAvailable ? " is-on" : ""}`,
            "aria-pressed": String(onlyAvailable),
            onclick: () => {
              onlyAvailable = !onlyAvailable;
              selectedIdx = 0;
              resultsEl.scrollTop = 0;
              renderResults();
            },
          },
          "Тільки доступні",
        ),
      ),
      viewSwitchEl,
    );
  };

  const setActiveAnchor = (secId) => {
    anchorsEl.querySelectorAll(".search-anchor-btn").forEach((btn) => {
      btn.setAttribute("aria-current", btn.dataset.sectionId === secId ? "true" : "false");
    });
  };

  resultsEl.addEventListener(
    "scroll",
    () => {
      if (renderedSections.length <= 1) return;
      const top = resultsEl.scrollTop + 24;
      let activeId = renderedSections[0].id;
      for (const sec of renderedSections) {
        if (sec.el.offsetTop - resultsEl.offsetTop <= top) {
          activeId = sec.id;
        }
      }
      setActiveAnchor(activeId);
    },
    { passive: true },
  );

  const buildOrderButton = (track, avail, { full = false } = {}) => {
    if (isPersonalStreamActive()) {
      const canPlay = isTrackPlayableForPersonal(track);
      const isCurrentPersonal = canPlay && getCurrentPersonalTrack()?.id === track.id;
      const statusClass = !canPlay
        ? ""
        : isCurrentPersonal
        ? "search-btn-playing"
        : "is-orderable";
      const labelText = !canPlay
        ? t.availability.unavailable
        : isCurrentPersonal
        ? t.availability.playing
        : "Грати";
      return h(
        "button",
        {
          type: "button",
          class: `btn sm search-order-btn ${statusClass}${full ? " is-full" : ""}`.trim(),
          disabled: !canPlay,
          title: canPlay ? "Відтворити в особистому потоці" : t.availability.unavailable,
          onclick: (e) => {
            e.stopPropagation();
            if (!canPlay) return;
            close();
            playPersonalTrack(track);
          },
        },
        canPlay ? icon("play", "sm") : null,
        labelText,
      );
    }

    const labelText = availabilityLabel(avail);
    const isTrackCd = avail.status === "cooldown";
    const isAnimeCd = avail.status === "animeCooldown";
    const isCooldown = isTrackCd || isAnimeCd;
    const isPlaying = avail.status === "playing";
    const isQueued = avail.status === "queued";
    const cdDataset = isTrackCd
      ? { trackCd: track.id }
      : isAnimeCd
      ? { animeCd: track.animeId || "" }
      : undefined;
    const cdTitle = isTrackCd
      ? t.availability.errCooldown
      : isAnimeCd
      ? t.availability.errAnimeCooldown
      : !avail.canOrder
      ? availabilityErrorText(avail)
      : undefined;

    const statusClass = avail.canOrder
      ? "is-orderable"
      : isCooldown
      ? "search-btn-cd num"
      : isPlaying
      ? "search-btn-playing"
      : isQueued
      ? "search-btn-queued"
      : "";

    return h(
      "button",
      {
        type: "button",
        class: `btn sm search-order-btn ${statusClass}${full ? " is-full" : ""}`.trim(),
        disabled: !avail.canOrder,
        dataset: cdDataset,
        title: cdTitle,
        onclick: (e) => {
          e.stopPropagation();
          close();
          quickOrderTrack(track);
        },
      },
      avail.canOrder
        ? icon("add", "sm")
        : isCooldown
        ? icon("history", "sm")
        : isPlaying
        ? icon("radio", "sm")
        : null,
      isCooldown ? h("span", { class: "cd-val" }, labelText) : labelText,
    );
  };

  const buildDedicationButton = (track, avail, { subtle = false } = {}) =>
    !isPersonalStreamActive() && avail.canOrder
      ? h(
          "button",
          {
            type: "button",
            class: `btn sm ${subtle ? "subtle " : ""}icon-only`,
            title: t.availability.orderWithDedication,
            "aria-label": t.availability.orderWithDedication,
            onclick: (e) => {
              e.stopPropagation();
              close();
              openOrderDialog(track);
            },
          },
          icon("mail", "sm"),
        )
      : null;

  const renderTrackCard = (track, flatIdx, nowMs) => {
    const personalMode = isPersonalStreamActive();
    const avail = getTrackAvailability(track, store.radio, nowMs);
    const canAct = personalMode ? isTrackPlayableForPersonal(track) : avail.canOrder;
    const reqCount = Number(store.radio.stats?.trackRequestCounts?.[track.id] || 0);
    const isTrackCd = !personalMode && avail.status === "cooldown";
    const personalBtns = personalMode
      ? [createPersonalQueueButton(track, { size: "sm" })].filter(Boolean)
      : createPersonalTrackActions(track, { size: "sm" });
    const dedBtn = buildDedicationButton(track, avail);
    const orderBtn = buildOrderButton(track, avail, { full: false });
    const hasMetaTags = Boolean(track.typeLabel || reqCount > 0);

    return h(
      "article",
      {
        class: `search-card${flatIdx === selectedIdx ? " is-active" : ""}${isTrackCd ? " is-played-cooldown" : ""}${
          !canAct ? " is-disabled" : ""
        }`,
        dataset: { flatIdx: String(flatIdx) },
        onmouseenter: () => {
          if (selectedIdx === flatIdx) return;
          selectedIdx = flatIdx;
          updateActiveHighlight({ scroll: false });
        },
      },
      h(
        "div",
        { class: "search-card-top" },
        createPosterEl(track.animePoster, track.animeTitle, "thumb poster"),
        h(
          "div",
          { class: "row-main" },
          h(
            "div",
            { class: "search-card-head" },
            h("strong", { title: track.title }, track.title),
            h(
              "div",
              { class: "search-card-util" },
              createFavoriteButton(track, { size: "sm" }),
              createPlaylistAddButton(track, { size: "sm" }),
            ),
          ),
          h(
            "small",
            { title: `${track.artistDisplay} · ${track.animeTitle}` },
            renderMetaLinks(track, { onNavigate: close }),
          ),
        ),
      ),
      h(
        "div",
        { class: "search-card-actions" },
        hasMetaTags
          ? h(
              "div",
              { class: "search-card-tags" },
              track.typeLabel ? h("span", { class: typeChipClass(track.type) }, track.typeLabel) : null,
              reqCount > 0 ? h("span", { class: "badge num" }, `${reqCount}×`) : null,
            )
          : null,
        hasMetaTags ? h("span", { class: "search-actions-sep", "aria-hidden": "true" }) : null,
        h(
          "div",
          { class: "search-card-controls" },
          createPreviewButton(track, { size: "sm" }),
          orderBtn,
          dedBtn,
          personalBtns.length ? h("span", { class: "search-actions-sep", "aria-hidden": "true" }) : null,
          ...personalBtns,
        ),
      ),
    );
  };

  const renderTrackRow = (track, flatIdx, nowMs) => {
    const personalMode = isPersonalStreamActive();
    const avail = getTrackAvailability(track, store.radio, nowMs);
    const canAct = personalMode ? isTrackPlayableForPersonal(track) : avail.canOrder;
    const reqCount = Number(store.radio.stats?.trackRequestCounts?.[track.id] || 0);
    const isTrackCd = !personalMode && avail.status === "cooldown";
    const personalBtns = personalMode
      ? [createPersonalQueueButton(track, { size: "sm" })].filter(Boolean)
      : createPersonalTrackActions(track, { size: "sm" });
    const dedBtn = buildDedicationButton(track, avail, { subtle: true });
    const orderBtn = buildOrderButton(track, avail, { full: false });

    return h(
      "article",
      {
        class: `search-row${flatIdx === selectedIdx ? " is-active" : ""}${isTrackCd ? " is-played-cooldown" : ""}${
          !canAct ? " is-disabled" : ""
        }`,
        dataset: { flatIdx: String(flatIdx) },
        onmouseenter: () => {
          if (selectedIdx === flatIdx) return;
          selectedIdx = flatIdx;
          updateActiveHighlight({ scroll: false });
        },
      },
      createPosterEl(track.animePoster, track.animeTitle, "thumb poster"),
      h(
        "div",
        { class: "row-main" },
        h(
          "div",
          { class: "search-row-title" },
          h("strong", { title: track.title }, track.title),
          track.typeLabel ? h("span", { class: typeChipClass(track.type) }, track.typeLabel) : null,
          reqCount > 0 ? h("span", { class: "badge num" }, `${reqCount}×`) : null,
        ),
        h(
          "small",
          { title: `${track.artistDisplay} · ${track.animeTitle}` },
          renderMetaLinks(track, { onNavigate: close }),
        ),
      ),
      h(
        "div",
        { class: "search-row-actions" },
        h(
          "div",
          { class: "search-row-secondary" },
          ...personalBtns,
          createFavoriteButton(track, { size: "sm" }),
          createPlaylistAddButton(track, { size: "sm" }),
          dedBtn,
        ),
        createPreviewButton(track, { size: "sm" }),
        orderBtn,
      ),
    );
  };

  const updateActiveHighlight = ({ scroll = true } = {}) => {
    resultsEl.querySelectorAll("[data-flat-idx]").forEach((item) => {
      const idx = Number(item.dataset.flatIdx);
      item.classList.toggle("is-active", idx === selectedIdx);
    });
    if (scroll) {
      const active = resultsEl.querySelector("[data-flat-idx].is-active");
      active?.scrollIntoView({ block: "nearest" });
    }
  };

  const applyFilters = (tracks, nowMs) => {
    if (!tracks?.length) return [];
    if (typeFilter === "ALL" && !onlyAvailable) return tracks;
    return tracks.filter((tr) => {
      if (typeFilter !== "ALL" && tr.type !== typeFilter) return false;
      if (onlyAvailable) {
        const ok = isPersonalStreamActive()
          ? isTrackPlayableForPersonal(tr)
          : getTrackAvailability(tr, store.radio, nowMs).canOrder;
        if (!ok) return false;
      }
      return true;
    });
  };

  const renderResults = () => {
    const nowMs = getServerNowMs();
    const res = searchCatalog(
      input.value,
      store.catalog.animes,
      store.catalog.artists,
      store.radio.stats?.trackRequestCounts || {},
    );
    flatTracks = [];
    renderedSections = [];
    resultsEl.replaceChildren();

    const addSection = (id, title, rawList) => {
      const list = applyFilters(rawList, nowMs);
      if (!list.length) return;
      const container = h("div", { class: viewMode === "list" ? "search-list" : "search-grid" });
      for (const tr of list) {
        const idx = flatTracks.length;
        flatTracks.push(tr);
        container.appendChild(
          viewMode === "list" ? renderTrackRow(tr, idx, nowMs) : renderTrackCard(tr, idx, nowMs),
        );
      }
      const sectionEl = h(
        "section",
        { class: "search-section", id: `search-sec-${id}` },
        h(
          "div",
          { class: "search-section-head" },
          h("h2", null, title),
          h("small", { class: "num" }, String(list.length)),
        ),
        container,
      );
      resultsEl.appendChild(sectionEl);
      renderedSections.push({ id, title, count: list.length, el: sectionEl });
    };

    const hasActiveFilters = typeFilter !== "ALL" || onlyAvailable;
    renderFilters();

    if (res.mode === "popular") {
      addSection("popular", t.search.popularTitle, res.popular);
      if (!flatTracks.length) {
        resultsEl.appendChild(
          h(
            "div",
            { class: "empty" },
            icon(hasActiveFilters ? "search" : "music"),
            h("p", null, hasActiveFilters ? t.search.nothingFound : t.search.noPopular),
          ),
        );
      }
    } else {
      addSection("matches", t.search.sectionMatches, res.matches);
      addSection("artist", t.search.sectionSameArtist, res.sameArtist);
      addSection("anime", t.search.sectionSameAnime, res.sameAnime);
      if (!flatTracks.length) {
        resultsEl.appendChild(
          h("div", { class: "empty" }, icon("search"), h("p", null, t.search.nothingFound)),
        );
      }
    }

    if (renderedSections.length > 1) {
      anchorsEl.hidden = false;
      anchorsEl.replaceChildren(
        ...renderedSections.map((sec, idx) =>
          h(
            "button",
            {
              type: "button",
              class: "search-anchor-btn",
              dataset: { sectionId: sec.id },
              "aria-current": idx === 0 ? "true" : "false",
              onclick: () => {
                setActiveAnchor(sec.id);
                const targetTop = Math.max(0, sec.el.offsetTop - resultsEl.offsetTop);
                resultsEl.scrollTo({ top: targetTop, behavior: "smooth" });
              },
            },
            h("span", null, sec.title),
            h("span", { class: "search-anchor-count num" }, String(sec.count)),
          ),
        ),
      );
    } else {
      anchorsEl.hidden = true;
      anchorsEl.replaceChildren();
    }

    if (selectedIdx >= flatTracks.length) selectedIdx = flatTracks.length ? 0 : -1;
    if (selectedIdx >= 0) updateActiveHighlight({ scroll: false });
  };

  const debouncedRender = debounce(() => {
    selectedIdx = 0;
    resultsEl.scrollTop = 0;
    renderResults();
  }, 140);

  input.addEventListener("input", debouncedRender);
  input.addEventListener("keydown", (e) => {
    if (!flatTracks.length) return;
    const cols = isTwoColGrid() ? 2 : 1;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (selectedIdx < 0) selectedIdx = 0;
      else if (selectedIdx + cols < flatTracks.length) selectedIdx += cols;
      else selectedIdx = selectedIdx % cols;
      updateActiveHighlight();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (selectedIdx < 0) selectedIdx = flatTracks.length - 1;
      else if (selectedIdx - cols >= 0) selectedIdx -= cols;
      else {
        const col = selectedIdx % cols;
        const lastInCol = flatTracks.length - 1 - ((flatTracks.length - 1 - col + cols) % cols);
        selectedIdx = Math.max(0, lastInCol);
      }
      updateActiveHighlight();
    } else if (cols > 1 && input.value.length === 0 && e.key === "ArrowRight") {
      e.preventDefault();
      selectedIdx = selectedIdx < 0 ? 0 : (selectedIdx + 1) % flatTracks.length;
      updateActiveHighlight();
    } else if (cols > 1 && input.value.length === 0 && e.key === "ArrowLeft") {
      e.preventDefault();
      selectedIdx = selectedIdx < 0 ? flatTracks.length - 1 : (selectedIdx - 1 + flatTracks.length) % flatTracks.length;
      updateActiveHighlight();
    } else if (e.key === "Enter" && selectedIdx >= 0 && flatTracks[selectedIdx]) {
      e.preventDefault();
      const target = flatTracks[selectedIdx];
      if (isPersonalStreamActive()) {
        if (!isTrackPlayableForPersonal(target)) {
          showToast(t.availability.unavailable, "info");
          return;
        }
        close();
        playPersonalTrack(target);
        return;
      }
      const avail = getTrackAvailability(target, store.radio, getServerNowMs());
      if (!avail.canOrder) {
        showToast(availabilityErrorText(avail), "info");
        return;
      }
      close();
      quickOrderTrack(target);
    }
  });

  renderViewSwitch();
  renderFooter();

  dialog.append(
    h(
      "div",
      { class: "dialog-body search-modal-body" },
      h(
        "div",
        { class: "dialog-head search-modal-head" },
        h("h1", null, isPersonalStreamActive() ? "Увімкнути трек" : "Замовити трек"),
        createRandomFavoriteButton(close),
        h(
          "button",
          {
            type: "button",
            class: "btn subtle icon-only",
            "aria-label": t.common.close,
            onclick: close,
          },
          icon("dismiss"),
        ),
      ),
      h(
        "div",
        { class: "search-input-wrap" },
        icon("search", "sm"),
        input,
        h("kbd", { class: "search-kbd search-input-esc", "aria-hidden": "true" }, "Esc"),
      ),
      filtersEl,
      anchorsEl,
      resultsEl,
      footerEl,
    ),
  );

  const cdTimer = setInterval(() => tickCooldownBadges(resultsEl, renderResults), 1000);

  const unsubRadio = subscribe("radio", renderResults);
  const unsubCatalog = subscribe("catalog", renderResults);
  const unsubFavs = subscribe("favorites", renderResults);
  const unsubPl = subscribe("playlists", renderResults);
  const unsubPersonal = subscribe("personal", renderResults);
  const unsubStream = subscribe("stream", () => {
    renderFooter();
    renderResults();
  });

  dialog.addEventListener(
    "close",
    () => {
      stopTrackPreview();
      clearInterval(cdTimer);
      unsubRadio();
      unsubCatalog();
      unsubFavs();
      unsubPl();
      unsubPersonal();
      unsubStream();
      openModalRef = null;
      dialog.remove();
    },
    { once: true },
  );

  openModalRef = dialog;
  document.body.appendChild(dialog);
  dialog.showModal();
  renderResults();
}
