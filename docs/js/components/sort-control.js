/** Fluent Split Sort Control: custom popover listbox with icons/checkmark + direction toggle button. */

import { h, icon } from "../core/dom.js";

let sortControlSeq = 0;

function supportsPopoverApi() {
  return typeof HTMLElement !== "undefined" && "popover" in HTMLElement.prototype;
}

function supportsAnchorPositioning() {
  return typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("position-area", "block-end");
}

function dirTooltip(dir) {
  return dir === "desc"
    ? "За спаданням — натисніть, щоб сортувати за зростанням"
    : "За зростанням — натисніть, щоб сортувати за спаданням";
}

function dirAriaLabel(dir) {
  return dir === "desc"
    ? "Напрямок сортування: за спаданням. Змінити на зростання"
    : "Напрямок сортування: за зростанням. Змінити на спадання";
}

/**
 * Create a joined split sort control:
 *  - Left trigger opens a styled Fluent popover listbox (`role="listbox"`).
 *  - Right button toggles ascending / descending direction for the active sort field.
 */
export function createSortControl({
  options = [],
  value = "",
  dir = "asc",
  showDirection = true,
  ariaLabel = "Сортування",
  onChange = null,
} = {}) {
  const uid = ++sortControlSeq;
  const menuId = `sort-menu-${uid}`;
  const anchorName = `--sort-anchor-${uid}`;
  const hasPopover = supportsPopoverApi();
  const hasAnchor = supportsAnchorPositioning();

  let currentOptions = Array.isArray(options) ? options : [];
  let currentValue = value;
  let currentDir = dir === "desc" ? "desc" : "asc";
  let currentAriaLabel = ariaLabel;
  let fallbackListenersBound = false;

  const triggerIconEl = h("span", { class: "sort-trigger-icon", "aria-hidden": "true" });
  const triggerLabelEl = h("span", { class: "sort-trigger-label truncate" });
  const triggerChevEl = h("span", { class: "sort-trigger-chev", "aria-hidden": "true" }, icon("chevronDown", "sm"));

  const triggerBtn = h(
    "button",
    {
      type: "button",
      class: "sort-trigger",
      "aria-haspopup": "listbox",
      "aria-expanded": "false",
      "aria-controls": menuId,
      popovertarget: hasPopover ? menuId : undefined,
      popovertargetaction: hasPopover ? "toggle" : undefined,
    },
    triggerIconEl,
    triggerLabelEl,
    triggerChevEl,
  );

  const dirBtn = showDirection && h("button", {
    type: "button",
    class: "sort-dir-btn",
    onclick: () => {
      closeMenu();
      currentDir = currentDir === "desc" ? "asc" : "desc";
      syncDirButton();
      onChange?.({ sortBy: currentValue, sortDir: currentDir });
    },
  });

  const menuEl = h("div", {
    id: menuId,
    class: "sort-menu",
    popover: hasPopover ? "auto" : undefined,
    role: "listbox",
    tabindex: "-1",
  });

  const root = h("div", { class: "sort-split" }, triggerBtn, dirBtn, menuEl);

  if (hasAnchor) {
    root.style.setProperty("anchor-name", anchorName);
    menuEl.style.setProperty("position-anchor", anchorName);
  }

  const isMenuOpen = () =>
    hasPopover ? menuEl.matches(":popover-open") : menuEl.classList.contains("is-open");

  const getOptionButtons = () => Array.from(menuEl.querySelectorAll('[role="option"]'));

  const positionFallbackMenu = () => {
    if (hasAnchor) return;
    const rect = root.getBoundingClientRect();
    const gap = 6;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const minW = Math.max(Math.round(rect.width), 210);

    menuEl.style.position = "fixed";
    menuEl.style.margin = "0";
    menuEl.style.minWidth = `${minW}px`;
    menuEl.style.inset = "auto";

    const menuRect = menuEl.getBoundingClientRect();
    const menuW = Math.max(menuRect.width || minW, minW);
    const menuH = menuRect.height || 180;

    let left = rect.right - menuW;
    left = Math.max(8, Math.min(left, vw - menuW - 8));

    let top = rect.bottom + gap;
    if (top + menuH > vh - 8 && rect.top - gap - menuH >= 8) {
      top = rect.top - gap - menuH;
    }

    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top = `${Math.round(top)}px`;
  };

  const onFallbackRepositionOrClose = () => {
    if (!isMenuOpen()) return;
    closeMenu();
  };

  const onFallbackOutsideClick = (e) => {
    if (!isMenuOpen()) return;
    if (root.contains(e.target)) return;
    closeMenu();
  };

  const bindOpenListeners = () => {
    if (fallbackListenersBound) return;
    fallbackListenersBound = true;
    if (!hasAnchor) {
      window.addEventListener("resize", onFallbackRepositionOrClose, { passive: true });
      document.getElementById("frame")?.addEventListener("scroll", onFallbackRepositionOrClose, { passive: true });
    }
    if (!hasPopover) {
      document.addEventListener("pointerdown", onFallbackOutsideClick);
    }
  };

  const unbindOpenListeners = () => {
    if (!fallbackListenersBound) return;
    fallbackListenersBound = false;
    window.removeEventListener("resize", onFallbackRepositionOrClose);
    document.getElementById("frame")?.removeEventListener("scroll", onFallbackRepositionOrClose);
    document.removeEventListener("pointerdown", onFallbackOutsideClick);
  };

  const syncOpenState = () => {
    const open = isMenuOpen();
    root.dataset.open = open ? "true" : "false";
    triggerBtn.setAttribute("aria-expanded", String(open));
    if (open) {
      positionFallbackMenu();
      bindOpenListeners();
    } else {
      unbindOpenListeners();
    }
  };

  const focusOption = (index = null) => {
    const btns = getOptionButtons();
    if (!btns.length) return;
    const target =
      typeof index === "number"
        ? btns[Math.max(0, Math.min(index, btns.length - 1))]
        : btns.find((b) => b.getAttribute("aria-selected") === "true") || btns[0];
    target?.focus({ preventScroll: true });
  };

  const openMenu = ({ focusSelected = false } = {}) => {
    if (!isMenuOpen()) {
      if (hasPopover) {
        try {
          menuEl.showPopover();
        } catch {}
      } else {
        menuEl.classList.add("is-open");
        syncOpenState();
      }
    }
    if (focusSelected) {
      focusOption();
    }
  };

  const closeMenu = ({ restoreFocus = false } = {}) => {
    if (!isMenuOpen()) return;
    if (hasPopover) {
      try {
        menuEl.hidePopover();
      } catch {}
    } else {
      menuEl.classList.remove("is-open");
      syncOpenState();
    }
    if (restoreFocus) {
      triggerBtn.focus({ preventScroll: true });
    }
  };

  const selectOption = (opt) => {
    if (!opt) return;
    const changed = opt.id !== currentValue;
    closeMenu({ restoreFocus: true });
    if (!changed) return;
    currentValue = opt.id;
    currentDir = opt.defaultDir === "desc" ? "desc" : "asc";
    syncTrigger();
    syncDirButton();
    renderOptions();
    onChange?.({ sortBy: currentValue, sortDir: currentDir });
  };

  const syncTrigger = () => {
    const active = currentOptions.find((o) => o.id === currentValue) || currentOptions[0];
    triggerBtn.setAttribute("aria-label", `${currentAriaLabel}: ${active?.label || ""}`);
    triggerIconEl.replaceChildren(icon(active?.icon || "sortAlpha", "sm"));
    triggerLabelEl.textContent = active?.label || "";
  };

  const syncDirButton = () => {
    if (!dirBtn) return;
    const isDesc = currentDir === "desc";
    dirBtn.dataset.dir = currentDir;
    dirBtn.setAttribute("aria-pressed", String(isDesc));
    dirBtn.setAttribute("aria-label", dirAriaLabel(currentDir));
    dirBtn.title = dirTooltip(currentDir);
    dirBtn.replaceChildren(icon(isDesc ? "sortDesc" : "sortAsc", "sm"));
  };

  const renderOptions = () => {
    menuEl.setAttribute("aria-label", currentAriaLabel);
    menuEl.replaceChildren(
      ...currentOptions.map((opt) => {
        const selected = opt.id === currentValue;
        return h(
          "button",
          {
            type: "button",
            class: "sort-option",
            role: "option",
            "aria-selected": String(selected),
            dataset: { value: opt.id },
            onclick: () => selectOption(opt),
          },
          h("span", { class: "sort-option-icon", "aria-hidden": "true" }, icon(opt.icon || "sortAlpha", "sm")),
          h("span", { class: "sort-option-label" }, opt.label),
          selected
            ? h("span", { class: "sort-option-check", "aria-hidden": "true" }, icon("check", "sm"))
            : null,
        );
      }),
    );
  };

  if (hasPopover) {
    menuEl.addEventListener("toggle", () => {
      syncOpenState();
    });
  } else {
    triggerBtn.addEventListener("click", () => {
      if (isMenuOpen()) closeMenu();
      else openMenu({ focusSelected: true });
    });
  }

  triggerBtn.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openMenu({ focusSelected: true });
    }
  });

  menuEl.addEventListener("keydown", (e) => {
    const btns = getOptionButtons();
    if (!btns.length) return;
    const idx = btns.indexOf(document.activeElement);

    if (e.key === "ArrowDown") {
      e.preventDefault();
      btns[(idx + 1 + btns.length) % btns.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      btns[(idx - 1 + btns.length) % btns.length]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      btns[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      btns[btns.length - 1]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeMenu({ restoreFocus: true });
    } else if (e.key === "Tab") {
      closeMenu();
    }
  });

  const setState = ({ options: nextOptions, value: nextValue, dir: nextDir, ariaLabel: nextLabel } = {}) => {
    closeMenu();
    if (Array.isArray(nextOptions)) currentOptions = nextOptions;
    if (nextLabel !== undefined) currentAriaLabel = nextLabel;
    if (nextValue !== undefined) currentValue = nextValue;
    if (nextDir === "asc" || nextDir === "desc") currentDir = nextDir;
    syncTrigger();
    syncDirButton();
    renderOptions();
  };

  syncTrigger();
  syncDirButton();
  renderOptions();

  return {
    el: root,
    setState,
    destroy: () => {
      closeMenu();
      unbindOpenListeners();
    },
  };
}
