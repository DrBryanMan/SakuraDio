/** Global Search Modal (Ctrl/Cmd+K or /, Esc to close, keyboard arrows + Enter) styled to sakuradio-next. */

import { createPosterEl, debounce, h, icon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { getServerNowMs, store, subscribe } from "../core/store.js";
import {
  formatCooldownRemaining,
  getTrackAvailability,
  searchCatalog,
} from "../core/catalog-logic.js";
import { createFavoriteButton } from "./auth-dialog.js";
import { createPlaylistAddButton } from "./playlist-picker.js";
import { createPreviewButton, stopTrackPreview } from "../core/preview.js";
import { openOrderDialog, quickOrderTrack } from "./order-dialog.js";
import { createPersonalTrackActions, renderMetaLinks, tickCooldownBadges } from "./anime-cards.js";

let openModalRef = null;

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

function typeChipClass(type) {
  if (type === "OP") return "type-chip op";
  if (type === "ED") return "type-chip ed";
  if (type === "OST") return "type-chip ost";
  return "type-chip";
}

export function openSearchModal() {
  if (openModalRef) return;

  const dialog = h("dialog", {
    class: "content-dialog wide",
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
    class: "textbox",
    placeholder: t.search.placeholder,
    "aria-label": t.search.placeholder,
    autofocus: true,
  });

  const counterEl = h("p", null, "↑↓ навігація · Enter — швидке замовлення");
  const anchorsEl = h("nav", {
    class: "search-anchors",
    "aria-label": "Швидкий перехід по розділах",
    hidden: true,
  });
  const resultsEl = h("div", { class: "search-results" });

  let flatTracks = [];
  let selectedIdx = -1;
  let renderedSections = [];

  const close = () => dialog.close();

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

  const renderTrackCard = (track, flatIdx, nowMs) => {
    const avail = getTrackAvailability(track, store.radio, nowMs);
    const reqCount = Number(store.radio.stats?.trackRequestCounts?.[track.id] || 0);
    const labelText = availabilityLabel(avail);
    const isTrackCd = avail.status === "cooldown";
    const isAnimeCd = avail.status === "animeCooldown";
    const isCooldown = isTrackCd || isAnimeCd;
    const cdDataset = isTrackCd
      ? { trackCd: track.id }
      : isAnimeCd
      ? { animeCd: track.animeId || "" }
      : undefined;
    const cdTitle = isTrackCd
      ? t.availability.errCooldown
      : isAnimeCd
      ? t.availability.errAnimeCooldown
      : undefined;

    let statusBadge = null;
    if (isCooldown) {
      statusBadge = h(
        "span",
        {
          class: "badge caution num",
          dataset: cdDataset,
          title: cdTitle,
        },
        icon("history", "sm"),
        h("span", { class: "cd-val" }, labelText),
      );
    } else if (avail.status !== "available") {
      statusBadge = h(
        "span",
        {
          class: `badge ${
            avail.status === "playing"
              ? "accent"
              : avail.status === "unavailable"
              ? "critical"
              : "caution"
          }`,
        },
        labelText,
      );
    }

    const posterEl = createPosterEl(track.animePoster, track.animeTitle, "thumb poster");

    const orderBtn = h(
      "button",
      {
        type: "button",
        class: `btn sm ${avail.canOrder ? "accent" : ""}${isCooldown ? " num" : ""}`,
        disabled: !avail.canOrder,
        dataset: cdDataset,
        title: cdTitle,
        onclick: (e) => {
          e.stopPropagation();
          close();
          quickOrderTrack(track);
        },
      },
      avail.canOrder ? icon("add", "sm") : isCooldown ? icon("history", "sm") : null,
      isCooldown ? h("span", { class: "cd-val" }, labelText) : labelText,
    );

    const dedBtn = avail.canOrder
      ? h(
          "button",
          {
            type: "button",
            class: "btn sm icon-only",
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

    return h(
      "article",
      {
        class: `search-card${flatIdx === selectedIdx ? " is-active" : ""}${isTrackCd ? " is-played-cooldown" : ""}${
          !avail.canOrder ? " is-disabled" : ""
        }`,
        dataset: { flatIdx: String(flatIdx) },
        onmouseenter: () => {
          selectedIdx = flatIdx;
          updateActiveHighlight();
        },
      },
      h(
        "div",
        { class: "search-card-top" },
        posterEl,
        h(
          "div",
          { class: "row-main" },
          h("strong", { title: track.title }, track.title),
          h(
            "small",
            { title: `${track.artistDisplay} · ${track.animeTitle}` },
            renderMetaLinks(track, { onNavigate: close }),
          ),
        ),
      ),
      h(
        "div",
        { class: "search-card-tags" },
        track.typeLabel ? h("span", { class: typeChipClass(track.type) }, track.typeLabel) : null,
        statusBadge,
        reqCount > 0 ? h("span", { class: "badge" }, `${reqCount}×`) : null,
      ),
      h(
        "div",
        { class: "search-card-actions" },
        ...createPersonalTrackActions(track, { size: "sm" }),
        orderBtn,
        createPreviewButton(track, { size: "sm" }),
        dedBtn,
        createFavoriteButton(track, { size: "sm" }),
        createPlaylistAddButton(track, { size: "sm" }),
      ),
    );
  };

  const updateActiveHighlight = () => {
    resultsEl.querySelectorAll(".search-card").forEach((card) => {
      const idx = Number(card.dataset.flatIdx);
      card.classList.toggle("is-active", idx === selectedIdx);
    });
    const active = resultsEl.querySelector(".search-card.is-active");
    active?.scrollIntoView({ block: "nearest" });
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

    const addSection = (id, title, list) => {
      if (!list.length) return;
      const grid = h("div", { class: "search-grid" });
      for (const tr of list) {
        const idx = flatTracks.length;
        flatTracks.push(tr);
        grid.appendChild(renderTrackCard(tr, idx, nowMs));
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
        grid,
      );
      resultsEl.appendChild(sectionEl);
      renderedSections.push({ id, title, count: list.length, el: sectionEl });
    };

    if (res.mode === "popular") {
      counterEl.textContent = `${t.search.popularTitle} · ↑↓ навігація · Enter замовити`;
      if (!res.popular.length) {
        resultsEl.appendChild(
          h("div", { class: "empty" }, icon("music"), h("p", null, t.search.noPopular)),
        );
      } else {
        addSection("popular", t.search.popularTitle, res.popular);
      }
    } else {
      const label = res.totalMatches > 0 ? t.search.matchesCount(res.totalMatches) : t.search.nothingFound;
      counterEl.textContent = `${label} · ↑↓ навігація · Enter замовити`;
      if (!res.matches.length) {
        resultsEl.appendChild(
          h("div", { class: "empty" }, icon("search"), h("p", null, t.search.nothingFound)),
        );
      } else {
        addSection("matches", t.search.sectionMatches, res.matches);
        addSection("artist", t.search.sectionSameArtist, res.sameArtist);
        addSection("anime", t.search.sectionSameAnime, res.sameAnime);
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
  };

  const debouncedRender = debounce(() => {
    selectedIdx = 0;
    resultsEl.scrollTop = 0;
    renderResults();
  }, 140);

  input.addEventListener("input", debouncedRender);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && flatTracks.length) {
      e.preventDefault();
      selectedIdx = (selectedIdx + 1) % flatTracks.length;
      updateActiveHighlight();
    } else if (e.key === "ArrowUp" && flatTracks.length) {
      e.preventDefault();
      selectedIdx = (selectedIdx - 1 + flatTracks.length) % flatTracks.length;
      updateActiveHighlight();
    } else if (e.key === "Enter" && selectedIdx >= 0 && flatTracks[selectedIdx]) {
      e.preventDefault();
      const target = flatTracks[selectedIdx];
      close();
      quickOrderTrack(target);
    }
  });

  dialog.append(
    h(
      "div",
      { class: "dialog-body" },
      h(
        "div",
        { class: "dialog-head" },
        h("div", { style: { flex: "1" } }, h("h1", null, "Замовити трек"), counterEl),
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
      h("div", { class: "textbox-wrap" }, input, icon("search")),
      anchorsEl,
      resultsEl,
    ),
  );

  const cdTimer = setInterval(() => tickCooldownBadges(resultsEl, renderResults), 1000);

  const unsubRadio = subscribe("radio", renderResults);
  const unsubCatalog = subscribe("catalog", renderResults);
  const unsubFavs = subscribe("favorites", renderResults);
  const unsubPl = subscribe("playlists", renderResults);

  dialog.addEventListener(
    "close",
    () => {
      stopTrackPreview();
      clearInterval(cdTimer);
      unsubRadio();
      unsubCatalog();
      unsubFavs();
      unsubPl();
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
