/** Reusable Top-3 Favorite Animes Showcase Picker (3 ordered slots + compact searchable/sortable poster list). */

import { createPosterEl, h, icon } from "../core/dom.js";
import {
  MAX_SHOWCASE_SLOTS,
  buildShowcaseAnimeChoices,
  filterAndSortShowcaseChoices,
  formatShowcaseTracksCount,
  moveShowcaseSlot,
  normalizeShowcaseSelection,
  toggleShowcaseAnime,
} from "../core/profile-logic.js";

const SORT_OPTIONS = Object.freeze([
  { id: "tracks", label: "За треками" },
  { id: "title", label: "А–Я" },
  { id: "selected", label: "Обрані" },
]);

export function createShowcasePicker({
  favorites = [],
  initialSelectedIds = [],
  maxSlots = MAX_SHOWCASE_SLOTS,
  onLimitReached = null,
  onChange = null,
} = {}) {
  const choices = buildShowcaseAnimeChoices(favorites);
  const choiceById = new Map(choices.map((c) => [c.animeId, c]));

  let selectedIds = normalizeShowcaseSelection(initialSelectedIds, choices, maxSlots);
  let query = "";
  let sort = "tracks";
  let dragSlotIndex = null;

  const host = h("div", { class: "profile-showcase-picker" });

  if (!choices.length) {
    host.appendChild(
      h(
        "p",
        { class: "muted profile-showcase-empty" },
        `Додайте треки в «Обране», щоб обирати їхні тайтли на вітрину (до ${maxSlots}).`,
      ),
    );
    return {
      el: host,
      getSelectedIds: () => [],
    };
  }

  // Persistent poster caches keep <img> nodes intact across reorders/toggles (zero flicker)
  const slotPosterCache = new Map();
  const getSlotPoster = (anime) => {
    let el = slotPosterCache.get(anime.animeId);
    if (!el) {
      el = createPosterEl(anime.animePoster, anime.animeTitle, "thumb poster profile-showcase-slot-poster");
      slotPosterCache.set(anime.animeId, el);
    }
    return el;
  };

  const counterEl = h("span", { class: "badge num profile-showcase-counter" });
  const headEl = h(
    "div",
    { class: "profile-showcase-picker-head" },
    h(
      "small",
      { class: "muted" },
      "Лише аніме з вашого «Обраного». Порядок слотів визначає порядок карток у профілі.",
    ),
    counterEl,
  );

  const slotsEl = h("div", { class: "profile-showcase-slots" });
  const statusEl = h("span", { class: "profile-showcase-status" });
  const listEl = h("div", { class: "profile-showcase-list" });
  const emptySearchEl = h(
    "div",
    { class: "profile-showcase-list-empty muted" },
    "Нічого не знайдено за вашим запитом.",
  );

  let searchInput = null;
  let sortBtns = [];

  const rowMap = new Map();
  const emitChange = () => {
    if (typeof onChange === "function") onChange([...selectedIds]);
  };

  const syncRowStates = () => {
    const rankById = new Map();
    selectedIds.forEach((id, idx) => rankById.set(id, idx));
    const isFull = selectedIds.length >= maxSlots;

    for (const [id, entry] of rowMap) {
      const idx = rankById.get(id);
      const isSelected = idx !== undefined;
      entry.el.classList.toggle("is-selected", isSelected);
      entry.el.classList.toggle("is-dimmed", isFull && !isSelected);
      entry.el.setAttribute("aria-pressed", String(isSelected));
      entry.badgeEl.textContent = isSelected ? `#${idx + 1}` : "+";
    }
  };

  const syncListOrder = () => {
    const filtered = filterAndSortShowcaseChoices(choices, { query, sort, selectedIds });
    if (!filtered.length) {
      listEl.replaceChildren(emptySearchEl);
      return;
    }
    listEl.replaceChildren(...filtered.map((an) => rowMap.get(an.animeId).el));
  };

  const syncHeaderAndStatus = () => {
    counterEl.textContent = `${selectedIds.length} / ${maxSlots}`;
    counterEl.classList.toggle("accent", selectedIds.length > 0);
    const isFull = selectedIds.length >= maxSlots;
    statusEl.classList.toggle("is-limit", isFull);
    statusEl.textContent = isFull
      ? "Обрано максимум — приберіть один слот, щоб замінити"
      : `Вільно слотів: ${maxSlots - selectedIds.length}`;
  };

  const focusPickerList = () => {
    if (searchInput) {
      searchInput.focus();
      searchInput.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      listEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  };

  const renderSlots = () => {
    const slotNodes = [];
    for (let i = 0; i < maxSlots; i += 1) {
      const id = selectedIds[i];
      const an = id ? choiceById.get(id) : null;
      if (!an) {
        slotNodes.push(
          h(
            "button",
            {
              type: "button",
              class: "profile-showcase-slot is-empty",
              onclick: focusPickerList,
            },
            h("span", { class: "profile-showcase-slot-plus", "aria-hidden": "true" }, icon("plus", "sm")),
            h(
              "span",
              { class: "profile-showcase-slot-body" },
              h("strong", { class: "profile-showcase-slot-title" }, `Слот #${i + 1}`),
              h("span", { class: "profile-showcase-slot-meta" }, "Оберіть нижче"),
            ),
          ),
        );
        continue;
      }

      const canLeft = i > 0;
      const canRight = i < selectedIds.length - 1;
      const slotEl = h(
        "div",
        {
          class: "profile-showcase-slot",
          draggable: "true",
          ondragstart: (e) => {
            dragSlotIndex = i;
            slotEl.classList.add("is-dragging");
            if (e.dataTransfer) {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", String(i));
            }
          },
          ondragend: () => {
            dragSlotIndex = null;
            slotEl.classList.remove("is-dragging");
            slotsEl.querySelectorAll(".is-drop-target").forEach((el) => el.classList.remove("is-drop-target"));
          },
          ondragover: (e) => {
            if (dragSlotIndex === null || dragSlotIndex === i) return;
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
            slotEl.classList.add("is-drop-target");
          },
          ondragleave: () => {
            slotEl.classList.remove("is-drop-target");
          },
          ondrop: (e) => {
            e.preventDefault();
            slotEl.classList.remove("is-drop-target");
            if (dragSlotIndex === null || dragSlotIndex === i) return;
            selectedIds = moveShowcaseSlot(selectedIds, dragSlotIndex, i);
            dragSlotIndex = null;
            syncAll({ reorderList: sort === "selected" });
            emitChange();
          },
        },
        h(
          "div",
          { class: "profile-showcase-slot-poster-wrap" },
          getSlotPoster(an),
          h("span", { class: "profile-showcase-slot-num num" }, String(i + 1)),
        ),
        h(
          "div",
          { class: "profile-showcase-slot-body" },
          h("div", { class: "profile-showcase-slot-title", title: an.animeTitle }, an.animeTitle),
          h(
            "div",
            { class: "profile-showcase-slot-meta" },
            icon("note", "sm"),
            h("span", null, formatShowcaseTracksCount(an.tracksCount)),
          ),
        ),
        h(
          "div",
          { class: "profile-showcase-slot-actions" },
          h(
            "button",
            {
              type: "button",
              class: "profile-showcase-slot-remove",
              title: "Прибрати",
              "aria-label": `Прибрати ${an.animeTitle}`,
              onclick: () => {
                selectedIds = toggleShowcaseAnime(selectedIds, an.animeId, maxSlots).nextIds;
                syncAll({ reorderList: sort === "selected" });
                emitChange();
              },
            },
            icon("x", "sm"),
          ),
          h(
            "div",
            { class: "profile-showcase-slot-move" },
            h(
              "button",
              {
                type: "button",
                disabled: !canLeft,
                title: "Зсунути вліво",
                "aria-label": "Зсунути вліво",
                onclick: () => {
                  selectedIds = moveShowcaseSlot(selectedIds, i, i - 1);
                  syncAll({ reorderList: sort === "selected" });
                  emitChange();
                },
              },
              "‹",
            ),
            h(
              "button",
              {
                type: "button",
                disabled: !canRight,
                title: "Зсунути вправо",
                "aria-label": "Зсунути вправо",
                onclick: () => {
                  selectedIds = moveShowcaseSlot(selectedIds, i, i + 1);
                  syncAll({ reorderList: sort === "selected" });
                  emitChange();
                },
              },
              "›",
            ),
          ),
        ),
      );
      slotNodes.push(slotEl);
    }
    slotsEl.replaceChildren(...slotNodes);
  };

  const syncAll = ({ reorderList = false } = {}) => {
    syncHeaderAndStatus();
    renderSlots();
    syncRowStates();
    if (reorderList) syncListOrder();
  };

  // Build each anime row once for zero-flicker updates
  for (const an of choices) {
    const badgeEl = h("span", { class: "profile-showcase-row-badge num", "aria-hidden": "true" }, "+");
    const rowEl = h(
      "button",
      {
        type: "button",
        class: "profile-showcase-row",
        "aria-pressed": "false",
        onclick: () => {
          const res = toggleShowcaseAnime(selectedIds, an.animeId, maxSlots);
          if (res.action === "limit") {
            if (typeof onLimitReached === "function") onLimitReached();
            return;
          }
          if (!res.changed) return;
          selectedIds = res.nextIds;
          syncAll({ reorderList: sort === "selected" });
          emitChange();
        },
      },
      createPosterEl(an.animePoster, an.animeTitle, "thumb poster profile-showcase-row-poster"),
      h(
        "div",
        { class: "profile-showcase-row-body" },
        h("div", { class: "profile-showcase-row-title", title: an.animeTitle }, an.animeTitle),
        h("div", { class: "profile-showcase-row-meta" }, `${formatShowcaseTracksCount(an.tracksCount)} в обраному`),
      ),
      badgeEl,
    );
    rowMap.set(an.animeId, { el: rowEl, badgeEl });
  }

  let toolbarEl = null;
  if (choices.length > maxSlots) {
    searchInput = h("input", {
      type: "search",
      class: "textbox",
      placeholder: "Пошук за назвою або треком…",
      "aria-label": "Пошук тайтлів з Обраного",
      oninput: () => {
        query = searchInput.value;
        syncListOrder();
      },
    });
    sortBtns = SORT_OPTIONS.map((opt) =>
      h(
        "button",
        {
          type: "button",
          "aria-pressed": String(sort === opt.id),
          onclick: () => {
            if (sort === opt.id) return;
            sort = opt.id;
            sortBtns.forEach((btn, idx) => btn.setAttribute("aria-pressed", String(SORT_OPTIONS[idx].id === sort)));
            syncListOrder();
          },
        },
        opt.label,
      ),
    );
    toolbarEl = h(
      "div",
      { class: "profile-showcase-toolbar" },
      h("div", { class: "textbox-wrap profile-showcase-search" }, icon("search", "sm"), searchInput),
      h("div", { class: "segmented profile-showcase-sort", role: "group", "aria-label": "Сортування тайтлів" }, ...sortBtns),
    );
  }

  const catalogEl = h(
    "div",
    { class: "profile-showcase-catalog" },
    h(
      "div",
      { class: "profile-showcase-list-head" },
      h("span", { class: "muted" }, `Усі тайтли з «Обраного» (${choices.length})`),
      statusEl,
    ),
    toolbarEl,
    listEl,
  );

  host.append(headEl, slotsEl, catalogEl);
  syncAll({ reorderList: true });

  return {
    el: host,
    getSelectedIds: () => [...selectedIds],
  };
}
