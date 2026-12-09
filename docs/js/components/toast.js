/** Popover="manual" stackable toast notifications with ARIA announcement (Modern Web Guidance). */

import { h, icon } from "../core/dom.js";

const activeToasts = [];
const SUPPORTS_POPOVER = typeof HTMLElement !== "undefined" && Object.hasOwn(HTMLElement.prototype, "popover");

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

  const toastEl = h(
    "div",
    {
      class: `toast-item ${variant}`,
      popover: "manual",
      role: "status",
    },
    h("span", { class: "toast-msg" }, text),
  );

  let timer = null;
  let paused = false;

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

  const scheduleDismiss = () => {
    clearTimeout(timer);
    if (durationMs > 0 && !paused) {
      timer = setTimeout(dismiss, durationMs);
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

  region.appendChild(toastEl);
  if (SUPPORTS_POPOVER) {
    try {
      toastEl.showPopover();
    } catch {}
  } else {
    toastEl.style.display = "flex";
    toastEl.style.opacity = "1";
  }

  activeToasts.push({ el: toastEl, dismiss });
  while (activeToasts.length > 4) {
    activeToasts[0].dismiss();
  }
  reflowToasts();
  announceSR(text);
  scheduleDismiss();
}
