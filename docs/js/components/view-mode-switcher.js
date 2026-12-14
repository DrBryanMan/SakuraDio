/** Reusable 3-mode card view switcher (compact horizontal tiles, wide list, large vertical cards). */

import { h, icon } from "../core/dom.js";

export const VIEW_MODES = ["compact", "list", "cards"];

export function loadViewMode(storageKey, fallback = "compact") {
  try {
    const saved = localStorage.getItem(storageKey);
    return VIEW_MODES.includes(saved) ? saved : fallback;
  } catch {
    return fallback;
  }
}

export function saveViewMode(storageKey, mode) {
  if (!VIEW_MODES.includes(mode)) return;
  try {
    localStorage.setItem(storageKey, mode);
  } catch {}
}

const MODE_DEFS = [
  { id: "compact", icon: "viewCompact", label: "Компактні картки" },
  { id: "list", icon: "viewList", label: "Список" },
  { id: "cards", icon: "viewGrid", label: "Великі картки" },
];

/**
 * Create a Fluent segmented 3-mode view switcher.
 * Returns { el, setValue(nextMode) }.
 */
export function createViewModeSwitcher({
  value = "compact",
  onChange = null,
  ariaLabel = "Вигляд карток",
} = {}) {
  let current = VIEW_MODES.includes(value) ? value : "compact";

  const buttons = MODE_DEFS.map((def) =>
    h(
      "button",
      {
        type: "button",
        role: "radio",
        class: "view-mode-btn",
        "aria-checked": String(current === def.id),
        "aria-label": def.label,
        title: def.label,
        dataset: { mode: def.id },
        onclick: () => {
          if (current === def.id) return;
          setValue(def.id);
          if (typeof onChange === "function") onChange(def.id);
        },
      },
      icon(def.icon, "sm"),
    ),
  );

  const el = h(
    "div",
    {
      class: "segmented view-mode-switcher",
      role: "radiogroup",
      "aria-label": ariaLabel,
    },
    ...buttons,
  );

  function setValue(next) {
    if (!VIEW_MODES.includes(next)) return;
    current = next;
    buttons.forEach((btn) => {
      btn.setAttribute("aria-checked", String(btn.dataset.mode === current));
    });
  }

  return { el, setValue };
}
