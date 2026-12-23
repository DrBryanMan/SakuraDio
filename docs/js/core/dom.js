/** XSS-safe DOM builder, Microsoft Fluent icon helper, and formatting utilities. */

import { t } from "../i18n/uk.js";
import { mediaUrl } from "./config.js";
import { fluentIcon, tierIcon as buildTierIcon } from "./icons.js";

/**
 * Create a DOM element safely. All string children are inserted as TextNodes (zero XSS).
 */
export function h(tag, attrs = null, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [key, val] of Object.entries(attrs)) {
      if (val === undefined || val === null || val === false) continue;
      if (key === "class" || key === "className") {
        el.className = String(val);
      } else if (key === "dataset" && typeof val === "object") {
        for (const [dk, dv] of Object.entries(val)) {
          if (dv !== undefined && dv !== null) el.dataset[dk] = String(dv);
        }
      } else if (key === "style" && typeof val === "object") {
        for (const [sk, sv] of Object.entries(val)) {
          if (sv === undefined || sv === null) continue;
          if (sk.startsWith("--")) el.style.setProperty(sk, String(sv));
          else el.style[sk] = sv;
        }
      } else if (key.startsWith("on") && typeof val === "function") {
        el.addEventListener(key.slice(2).toLowerCase(), val);
      } else if (key === "value" && ("value" in el)) {
        el.value = String(val);
      } else if (key === "checked" && ("checked" in el)) {
        el.checked = Boolean(val);
      } else if (val === true) {
        el.setAttribute(key, "");
      } else {
        el.setAttribute(key, String(val));
      }
    }
  }
  const appendChild = (child) => {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(appendChild);
    } else if (child instanceof Node) {
      el.appendChild(child);
    } else {
      el.appendChild(document.createTextNode(String(child)));
    }
  };
  children.forEach(appendChild);
  return el;
}

export function icon(name, sizeClass = "") {
  return fluentIcon(name, sizeClass);
}

export function tierIcon(name, sizeClass = "sm") {
  return buildTierIcon(name, sizeClass);
}

const CUSTOM_TIER_SET = new Set(["sakura", "peony", "lotus", "winter", "petal"]);

export function uiIcon(name, sizeClass = "sm") {
  return CUSTOM_TIER_SET.has(name) ? buildTierIcon(name, sizeClass) : fluentIcon(name, sizeClass);
}

export function tierBadge(tierMeta, { compact = false, className = "" } = {}) {
  if (!tierMeta) return null;
  const cls = `badge accent blossom-tier-badge ${className}`.trim();
  const title = `Blossom · ${tierMeta.name}`;
  return compact
    ? h("span", { class: cls, title, "aria-label": title }, tierIcon(tierMeta.id, "sm"))
    : h("span", { class: cls, title }, tierIcon(tierMeta.id, "sm"), tierMeta.name);
}

export function syncSliderFill(sliderEl) {
  if (!sliderEl) return;
  const min = Number(sliderEl.min || 0);
  const max = Number(sliderEl.max || 100);
  const val = Number(sliderEl.value || 0);
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  sliderEl.style.setProperty("--_val", `${Math.max(0, Math.min(100, pct))}%`);
}

export function fmtDuration(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n < 0) return "0:00";
  const total = Math.floor(n);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function fmtRelativeTime(tsMs, nowMs = Date.now()) {
  const parsed = typeof tsMs === "string" && !/^\d+$/.test(tsMs.trim()) ? Date.parse(tsMs) : Number(tsMs || 0);
  if (!Number.isFinite(parsed) || parsed <= 0) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 60) return t.common.justNow;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return t.common.minutesAgo(mins);
  const dt = new Date(parsed);
  return `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`;
}

export function fmtBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КБ`;
  return `${(n / (1024 * 1024)).toFixed(1)} МБ`;
}

export function debounce(fn, delayMs = 200) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delayMs);
  };
}

export function createPosterEl(src, alt, className = "thumb poster") {
  const resolved = mediaUrl(src);
  if (!resolved) {
    return h("div", { class: className, "aria-hidden": "true" }, icon("note"));
  }
  const img = h("img", {
    src: resolved,
    alt: alt || "",
    class: className,
    loading: "lazy",
    decoding: "async",
    referrerpolicy: "no-referrer",
  });
  img.addEventListener("error", () => {
    img.replaceWith(h("div", { class: className, "aria-hidden": "true" }, icon("note")));
  });
  return img;
}
