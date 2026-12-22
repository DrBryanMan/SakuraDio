/** Settings section for Player Bar Buttons & Draggable Mobile Bottom Navigation. */

import { h, icon } from "../core/dom.js";
import { store } from "../core/store.js";
import { isDocumentPiPSupported } from "./pip-player.js";
import { showToast } from "./toast.js";
import {
  DEFAULT_MOBILE_NAV_IDS,
  DEFAULT_PLAYER_ACTIONS,
  getMobileNavIds,
  getPinnedPlayerActions,
  MAX_MOBILE_NAV_ITEMS,
  MIN_MOBILE_NAV_ITEMS,
  MOBILE_NAV_OPTION_MAP,
  MOBILE_NAV_OPTIONS,
  PLAYER_ACTION_OPTIONS,
  reorderListItems,
  resetMobileNavIds,
  resetPinnedPlayerActions,
  setMobileNavIds,
  togglePinnedPlayerAction,
} from "../core/ui-prefs.js";

function prefersReducedMotion() {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

function moveNodeAtomic(container, node, refNode) {
  if ("moveBefore" in Element.prototype && typeof container.moveBefore === "function") {
    container.moveBefore(node, refNode);
  } else if (refNode) {
    refNode.before(node);
  } else {
    container.append(node);
  }
}

function flipAnimateList(listEl, beforeRects, movedItem = null, movedStartRect = null) {
  if (prefersReducedMotion()) return;
  const items = Array.from(listEl.children);
  for (const el of items) {
    const startRect = el === movedItem && movedStartRect ? movedStartRect : beforeRects.get(el);
    if (!startRect) continue;
    const endRect = el.getBoundingClientRect();
    const dx = startRect.left - endRect.left;
    const dy = startRect.top - endRect.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    if (typeof el.animate !== "function") continue;
    el.animate(
      [
        { translate: `${dx}px ${dy}px` },
        { translate: "0px 0px" },
      ],
      { duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }
}

let sharedLiveRegion = null;
let sharedAnnounceTimer = null;

function announceReorder(text) {
  if (typeof document === "undefined") return;
  if (!sharedLiveRegion || !sharedLiveRegion.isConnected) {
    sharedLiveRegion = h("div", { class: "sr-only", "aria-live": "polite", "aria-atomic": "true" });
    document.body.appendChild(sharedLiveRegion);
  }
  clearTimeout(sharedAnnounceTimer);
  sharedLiveRegion.textContent = "";
  sharedAnnounceTimer = setTimeout(() => {
    if (sharedLiveRegion) sharedLiveRegion.textContent = text;
  }, 60);
}

export function createUiPrefsSettingsSection() {
  const isAdmin = Boolean(store.session.isAdmin);
  const pipSupported = isDocumentPiPSupported();
  const pinnedActions = getPinnedPlayerActions();
  const pinnedActionSet = new Set(pinnedActions);

  const visibleActionOptions = PLAYER_ACTION_OPTIONS.filter(
    (opt) => (!opt.requiresPiP || pipSupported) && (!opt.adminOnly || isAdmin),
  );

  const isDefaultActions =
    pinnedActions.length === DEFAULT_PLAYER_ACTIONS.length &&
    DEFAULT_PLAYER_ACTIONS.every((id) => pinnedActionSet.has(id));

  const playerActionsGrid = h(
    "div",
    { class: "ui-prefs-chips", role: "group", "aria-label": "Кнопки на панелі плеєра" },
    ...visibleActionOptions.map((opt) => {
      const checked = pinnedActionSet.has(opt.id);
      return h(
        "button",
        {
          type: "button",
          class: `ui-pref-chip${checked ? " is-active" : ""}`,
          "aria-pressed": String(checked),
          title: opt.desc,
          onclick: () => togglePinnedPlayerAction(opt.id),
        },
        icon(opt.icon, "sm"),
        h("span", { class: "ui-pref-chip-label" }, opt.label),
        h("span", { class: "ui-pref-chip-check", "aria-hidden": "true" }, checked ? icon("check", "sm") : null),
      );
    }),
  );

  // ── Mobile Bottom Navigation Customization ──
  const pinnedMobileIds = getMobileNavIds({ isAdmin });
  const pinnedMobileSet = new Set(pinnedMobileIds);
  const availableMobileOptions = MOBILE_NAV_OPTIONS.filter((opt) => !opt.adminOnly || isAdmin);
  const unpinnedMobileOptions = availableMobileOptions.filter((opt) => !pinnedMobileSet.has(opt.id));
  const isDefaultMobileNav =
    pinnedMobileIds.length === DEFAULT_MOBILE_NAV_IDS.length &&
    pinnedMobileIds.every((id, idx) => id === DEFAULT_MOBILE_NAV_IDS[idx]);

  const previewBar = h(
    "div",
    {
      class: "mnav-preview-bar",
      style: { "--mnav-preview-cols": String(pinnedMobileIds.length + 1) },
      "aria-hidden": "true",
    },
    ...pinnedMobileIds.map((id) => {
      const opt = MOBILE_NAV_OPTION_MAP.get(id);
      if (!opt) return null;
      return h(
        "span",
        { class: `mnav-preview-item${id === "chat" ? " is-highlight" : ""}` },
        icon(opt.icon, "sm"),
        h("span", { class: "truncate" }, opt.label),
      );
    }),
    h(
      "span",
      { class: "mnav-preview-item is-fixed" },
      icon("nav", "sm"),
      h("span", { class: "truncate" }, "Меню"),
    ),
  );

  const dragListEl = h("div", {
    class: "mnav-drag-list",
    role: "list",
    "aria-label": "Закріплені пункти мобільного меню (перетягніть для зміни порядку)",
  });

  // Pointer drag state (Modern Web Guidance: pointer capture + layout midpoints + drop marker + moveBefore + FLIP)
  let dragState = null;

  const clearDropMarker = () => {
    delete dragListEl.dataset.drop;
    dragListEl.style.removeProperty("--drop-x");
    dragListEl.style.removeProperty("--drop-y");
    dragListEl.style.removeProperty("--drop-w");
    dragListEl.style.removeProperty("--drop-h");
  };

  const updateDropMarker = (item, refNode) => {
    const isNoOp = refNode === item || refNode === item.nextElementSibling;
    if (isNoOp) {
      clearDropMarker();
      return;
    }
    const listRect = dragListEl.getBoundingClientRect();
    let y;
    if (refNode) {
      const nextRect = refNode.getBoundingClientRect();
      const prevEl = refNode.previousElementSibling === item ? item.previousElementSibling : refNode.previousElementSibling;
      if (prevEl) {
        const prevRect = prevEl.getBoundingClientRect();
        y = (prevRect.bottom + nextRect.top) / 2;
      } else {
        y = nextRect.top - 2;
      }
    } else {
      const lastEl = dragListEl.lastElementChild === item ? item.previousElementSibling : dragListEl.lastElementChild;
      y = lastEl ? lastEl.getBoundingClientRect().bottom + 2 : listRect.bottom;
    }
    dragListEl.dataset.drop = "true";
    dragListEl.style.setProperty("--drop-x", `${Math.round(listRect.left + 8)}px`);
    dragListEl.style.setProperty("--drop-y", `${Math.round(y)}px`);
    dragListEl.style.setProperty("--drop-w", `${Math.round(Math.max(40, listRect.width - 16))}px`);
    dragListEl.style.setProperty("--drop-h", "2px");
  };

  const findDropRefNode = (clientY, draggedItem) => {
    const listRect = dragListEl.getBoundingClientRect();
    const clampedY = Math.max(listRect.top, Math.min(listRect.bottom, clientY));
    const localY = clampedY - listRect.top - dragListEl.clientTop + dragListEl.scrollTop;
    const children = Array.from(dragListEl.children);
    for (const child of children) {
      if (child === draggedItem) continue;
      const midY = child.offsetTop + child.offsetHeight / 2;
      if (localY < midY) {
        return child;
      }
    }
    return null;
  };

  const endDrag = ({ commit = false, cancelled = false } = {}) => {
    if (!dragState) return;
    const state = dragState;
    dragState = null;

    document.removeEventListener("pointermove", onDocPointerMove);
    document.removeEventListener("pointerup", onDocPointerUp);
    document.removeEventListener("pointercancel", onDocPointerCancel);
    window.removeEventListener("keydown", onDragKeyDown);
    document.documentElement.classList.remove("is-mnav-dragging");
    clearDropMarker();

    const { item, handle, pointerId, refNode, itemLabel } = state;
    const releasedRect = item.getBoundingClientRect();
    try {
      if (handle.hasPointerCapture?.(pointerId)) {
        handle.releasePointerCapture(pointerId);
      }
    } catch {}

    item.classList.remove("is-dragging");
    item.style.translate = "";

    const isNoOp = !commit || refNode === item || refNode === item.nextElementSibling;
    if (isNoOp) {
      if (cancelled) {
        flipAnimateList(dragListEl, new Map(), item, releasedRect);
        announceReorder(`Переміщення «${itemLabel}» скасовано`);
      }
      return;
    }

    const beforeRects = new Map();
    for (const child of dragListEl.children) {
      beforeRects.set(child, child.getBoundingClientRect());
    }

    moveNodeAtomic(dragListEl, item, refNode);
    flipAnimateList(dragListEl, beforeRects, item, releasedRect);

    const nextIds = Array.from(dragListEl.children)
      .map((el) => el.dataset.navId)
      .filter(Boolean);
    const newPos = nextIds.indexOf(item.dataset.navId) + 1;
    announceReorder(`«${itemLabel}» переміщено на позицію ${newPos}`);
    if (prefersReducedMotion()) {
      setMobileNavIds(nextIds, { isAdmin });
    } else {
      setTimeout(() => setMobileNavIds(nextIds, { isAdmin }), 190);
    }
  };

  const onDocPointerMove = (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    const dy = e.clientY - dragState.startY;
    dragState.item.style.translate = `0px ${Math.round(dy)}px`;
    dragState.refNode = findDropRefNode(e.clientY, dragState.item);
    updateDropMarker(dragState.item, dragState.refNode);
  };

  const onDocPointerUp = (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    endDrag({ commit: true });
  };

  const onDocPointerCancel = (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    endDrag({ commit: false, cancelled: true });
  };

  const onDragKeyDown = (e) => {
    if (e.key === "Escape" && dragState) {
      e.preventDefault();
      endDrag({ commit: false, cancelled: true });
    }
  };

  const commitReorderByIndex = (fromIdx, toIdx, label) => {
    const nextIds = reorderListItems(pinnedMobileIds, fromIdx, toIdx);
    announceReorder(`«${label}» переміщено на позицію ${toIdx + 1}`);
    setMobileNavIds(nextIds, { isAdmin });
  };

  const pinnedRows = pinnedMobileIds.map((id, idx) => {
    const opt = MOBILE_NAV_OPTION_MAP.get(id);
    if (!opt) return null;

    const handleBtn = h(
      "button",
      {
        type: "button",
        class: "mnav-drag-handle",
        "aria-label": `Перетягнути «${opt.label}» для зміни порядку`,
        title: "Потягніть для зміни порядку",
      },
      h("span", { class: "mnav-grip-dots", "aria-hidden": "true" }, "⋮⋮"),
    );

    const rowEl = h(
      "div",
      {
        class: "mnav-drag-item",
        role: "listitem",
        dataset: { navId: id },
      },
      handleBtn,
      icon(opt.icon, "sm"),
      h("span", { class: "mnav-item-label truncate" }, opt.label),
      h("span", { class: "badge num mnav-item-pos" }, String(idx + 1)),
      h(
        "div",
        { class: "mnav-item-actions" },
        h(
          "button",
          {
            type: "button",
            class: "btn subtle icon-only sm",
            disabled: idx === 0,
            title: "Перемістити вище",
            "aria-label": `Перемістити «${opt.label}» вище`,
            onclick: () => commitReorderByIndex(idx, idx - 1, opt.label),
          },
          icon("arrowUp", "sm"),
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn subtle icon-only sm",
            disabled: idx === pinnedMobileIds.length - 1,
            title: "Перемістити нижче",
            "aria-label": `Перемістити «${opt.label}» нижче`,
            onclick: () => commitReorderByIndex(idx, idx + 1, opt.label),
          },
          icon("arrowDown", "sm"),
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn subtle icon-only sm",
            disabled: pinnedMobileIds.length <= MIN_MOBILE_NAV_ITEMS,
            title: pinnedMobileIds.length <= MIN_MOBILE_NAV_ITEMS
              ? "Має залишитися щонайменше 1 пункт"
              : "Прибрати в «Меню»",
            "aria-label": `Прибрати «${opt.label}» з нижньої панелі`,
            onclick: () => {
              if (pinnedMobileIds.length <= MIN_MOBILE_NAV_ITEMS) return;
              setMobileNavIds(pinnedMobileIds.filter((item) => item !== id), { isAdmin });
            },
          },
          icon("x", "sm"),
        ),
      ),
    );

    handleBtn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || dragState || pinnedMobileIds.length < 2) return;
      e.preventDefault();
      try {
        handleBtn.setPointerCapture(e.pointerId);
      } catch {}
      dragState = {
        pointerId: e.pointerId,
        item: rowEl,
        handle: handleBtn,
        itemLabel: opt.label,
        startY: e.clientY,
        refNode: rowEl.nextElementSibling,
      };
      rowEl.classList.add("is-dragging");
      document.documentElement.classList.add("is-mnav-dragging");
      document.addEventListener("pointermove", onDocPointerMove);
      document.addEventListener("pointerup", onDocPointerUp);
      document.addEventListener("pointercancel", onDocPointerCancel);
      window.addEventListener("keydown", onDragKeyDown);
    });

    handleBtn.addEventListener("lostpointercapture", () => {
      if (dragState && dragState.handle === handleBtn) {
        endDrag({ commit: false, cancelled: true });
      }
    });

    return rowEl;
  }).filter(Boolean);

  dragListEl.replaceChildren(...pinnedRows);

  const canAddMore = pinnedMobileIds.length < MAX_MOBILE_NAV_ITEMS;
  const availablePoolEl = h(
    "div",
    { class: "mnav-pool" },
    h(
      "div",
      { class: "mnav-pool-head" },
      h("span", { class: "mnav-pool-title" }, "Доступні для закріплення (зараз у «Меню»)"),
      h("span", { class: "badge num" }, `${pinnedMobileIds.length} / ${MAX_MOBILE_NAV_ITEMS}`),
    ),
    h(
      "div",
      { class: "ui-prefs-chips" },
      ...unpinnedMobileOptions.map((opt) =>
        h(
          "button",
          {
            type: "button",
            class: "ui-pref-chip",
            title: canAddMore
              ? `Додати «${opt.label}» у нижнє меню`
              : `Максимум ${MAX_MOBILE_NAV_ITEMS} пункти — спочатку приберіть один вище`,
            onclick: () => {
              if (!canAddMore) {
                showToast(`У нижньому меню максимум ${MAX_MOBILE_NAV_ITEMS} кнопки (+ «Меню»). Приберіть одну зі списку вище.`, "info");
                return;
              }
              setMobileNavIds([...pinnedMobileIds, opt.id], { isAdmin });
            },
          },
          icon("add", "sm"),
          icon(opt.icon, "sm"),
          h("span", { class: "ui-pref-chip-label" }, opt.label),
        ),
      ),
    ),
  );

  return h(
    "section",
    { id: "settings-ui", class: "settings-group" },
    h("h2", null, "Кнопки плеєра та мобільне меню"),
    h(
      "div",
      { class: "card" },
      h(
        "div",
        { class: "setting setting-stack" },
        h(
          "div",
          { class: "setting-head-row" },
          icon("more"),
          h(
            "div",
            { class: "setting-text" },
            h("strong", null, "Кнопки на панелі плеєра"),
            h(
              "small",
              null,
              "Кнопки «Відтворити» та «Гучність» завжди на панелі. За замовчуванням також показано «Обране» (лайк), а решта згорнуті в кнопку «•••».",
            ),
          ),
          h(
            "div",
            { class: "setting-control" },
            h(
              "button",
              {
                type: "button",
                class: "btn subtle sm",
                disabled: isDefaultActions,
                onclick: () => {
                  resetPinnedPlayerActions();
                  showToast("Кнопки плеєра скинуто за замовчуванням", "info");
                },
              },
              "Скинути",
            ),
          ),
        ),
        playerActionsGrid,
      ),
      h(
        "div",
        { class: "setting setting-stack" },
        h(
          "div",
          { class: "setting-head-row" },
          icon("nav"),
          h(
            "div",
            { class: "setting-text" },
            h("strong", null, "Нижнє меню на мобільних"),
            h(
              "small",
              null,
              `Оберіть від ${MIN_MOBILE_NAV_ITEMS} до ${MAX_MOBILE_NAV_ITEMS} швидких вкладок і перетягуйте їх для зміни порядку. Кнопка «Меню» завжди закріплена справа.`,
            ),
          ),
          h(
            "div",
            { class: "setting-control" },
            h(
              "button",
              {
                type: "button",
                class: "btn subtle sm",
                disabled: isDefaultMobileNav,
                onclick: () => {
                  resetMobileNavIds();
                  showToast("Мобільне меню скинуто за замовчуванням", "info");
                },
              },
              "Скинути",
            ),
          ),
        ),
        previewBar,
        dragListEl,
        availablePoolEl,
      ),
    ),
  );
}
