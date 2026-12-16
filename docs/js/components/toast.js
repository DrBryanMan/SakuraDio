/** Popover="manual" stackable toast notifications with ARIA announcement & deduplication (Modern Web Guidance). */

import { h, icon } from "../core/dom.js";

const activeToasts = [];
const SUPPORTS_POPOVER = typeof HTMLElement !== "undefined" && Object.hasOwn(HTMLElement.prototype, "popover");
const TOAST_BUMP_COOLDOWN_MS = 180;
const TOAST_SR_THROTTLE_MS = 2000;

export function buildToastKey(message, variant = "info") {
  const text = String(message || "").trim();
  if (!text) return "";
  return `${String(variant || "info")}::${text}`;
}

export function formatToastRepeatCount(count) {
  const n = Math.floor(Number(count) || 0);
  if (n <= 1) return "";
  return n > 99 ? "×99+" : `×${n}`;
}

export function findDuplicateToastIndex(entries, key) {
  if (!key || !Array.isArray(entries)) return -1;
  return entries.findIndex((entry) => entry && entry.key === key);
}

function reflowToasts() {
  let offsetY = 0;
  for (let i = activeToasts.length - 1; i >= 0; i--) {
    const entry = activeToasts[i];
    entry.el.style.transform = `translateY(${-offsetY}px)`;
    const height = entry.el.offsetHeight || 44;
    offsetY += height + 8;
  }
}

function announceSR(message) {
  if (typeof document.ariaNotify === "function") {
    try {
      document.ariaNotify(message);
      return;
    } catch {}
  }
  const live = document.getElementById("sr-live");
  if (live) {
    live.textContent = "";
    requestAnimationFrame(() => {
      live.textContent = message;
    });
  }
}

export function showToast(message, variant = "info", durationMs = 3200) {
  const text = String(message || "").trim();
  if (!text) return;

  const region = document.getElementById("toast-region");
  if (!region) return;

  const key = buildToastKey(text, variant);
  const now = Date.now();
  const dupIdx = findDuplicateToastIndex(activeToasts, key);
  if (dupIdx !== -1) {
    const existing = activeToasts[dupIdx];
    const wasSingle = existing.count === 1;
    existing.count += 1;
    existing.countEl.textContent = formatToastRepeatCount(existing.count);
    existing.countEl.hidden = false;
    if (wasSingle) reflowToasts();
    existing.resetTimer(durationMs);
    if (now - existing.lastBumpAt >= TOAST_BUMP_COOLDOWN_MS) {
      existing.lastBumpAt = now;
      existing.el.classList.remove("is-bumped");
      void existing.el.offsetWidth;
      existing.el.classList.add("is-bumped");
    }
    if (now - existing.lastAnnouncedAt >= TOAST_SR_THROTTLE_MS) {
      existing.lastAnnouncedAt = now;
      announceSR(text);
    }
    return;
  }

  const countEl = h("span", { class: "toast-count num", hidden: true, "aria-hidden": "true" });

  const toastEl = h(
    "div",
    {
      class: `toast-item ${variant}`,
      popover: "manual",
      role: "status",
    },
    h("span", { class: "toast-msg" }, text),
    countEl,
  );

  let timer = null;
  let paused = false;
  let currentDurationMs = durationMs;

  const dismiss = () => {
    clearTimeout(timer);
    const idx = activeToasts.findIndex((x) => x.el === toastEl);
    if (idx !== -1) activeToasts.splice(idx, 1);
    if (SUPPORTS_POPOVER) {
      try {
        toastEl.hidePopover();
      } catch {}
    }
    toastEl.remove();
    reflowToasts();
  };

  const closeBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle icon-only sm",
      "aria-label": "Закрити сповіщення",
      onclick: dismiss,
    },
    icon("dismiss", "sm"),
  );
  toastEl.appendChild(closeBtn);

  const scheduleDismiss = (nextDurationMs = currentDurationMs) => {
    currentDurationMs = nextDurationMs;
    clearTimeout(timer);
    if (currentDurationMs > 0 && !paused) {
      timer = setTimeout(dismiss, currentDurationMs);
    }
  };

  toastEl.addEventListener("mouseenter", () => {
    paused = true;
    clearTimeout(timer);
  });
  toastEl.addEventListener("mouseleave", () => {
    paused = false;
    scheduleDismiss();
  });
  toastEl.addEventListener("focusin", () => {
    paused = true;
    clearTimeout(timer);
  });
  toastEl.addEventListener("focusout", () => {
    paused = false;
    scheduleDismiss();
  });
  toastEl.addEventListener("animationend", () => {
    toastEl.classList.remove("is-bumped");
  });

  region.appendChild(toastEl);
  if (SUPPORTS_POPOVER) {
    try {
      toastEl.showPopover();
    } catch {}
  } else {
    toastEl.style.display = "flex";
    toastEl.style.opacity = "1";
  }

  activeToasts.push({
    key,
    el: toastEl,
    countEl,
    count: 1,
    lastBumpAt: now,
    lastAnnouncedAt: now,
    dismiss,
    resetTimer: (nextMs) => scheduleDismiss(Math.max(currentDurationMs, nextMs)),
  });
  while (activeToasts.length > 4) {
    activeToasts[0].dismiss();
  }
  reflowToasts();
  announceSR(text);
  scheduleDismiss();
}
