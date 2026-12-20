/** Shared Profile Banner Art Renderer, Bare Gender Icon, and Blossom Animated Avatar Ring. */

import { h, icon, tierIcon } from "../core/dom.js";
import { mediaUrl } from "../core/config.js";
import {
  formatBannerPosition,
  getBannerPresetById,
  groupBannerPresetsByCollection,
  parseBannerPosition,
  resolveBannerObjectPosition,
  resolveBannerPresetAssetUrl,
} from "../core/profile-logic.js";

const VECTOR_BANNER_SVGS = {
  "sakura-tree": `<svg class="profile-banner-art" viewBox="0 0 1200 320" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="skSky" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1f1535"/><stop offset="45%" stop-color="#4a2158"/><stop offset="80%" stop-color="#a84673"/><stop offset="100%" stop-color="#f29cb8"/></linearGradient><radialGradient id="skMoon" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#fff7ed" stop-opacity="0.95"/><stop offset="55%" stop-color="#fecdd3" stop-opacity="0.55"/><stop offset="100%" stop-color="#f472b6" stop-opacity="0"/></radialGradient><linearGradient id="skHill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#2d173d"/><stop offset="100%" stop-color="#140a1f"/></linearGradient></defs><rect width="1200" height="320" fill="url(#skSky)"/><circle cx="290" cy="115" r="105" fill="url(#skMoon)"/><circle cx="290" cy="115" r="46" fill="#fff5f7" opacity="0.92"/><path d="M0 285 Q180 215 360 250 T780 230 T1200 260 L1200 320 L0 320 Z" fill="#2a1638" opacity="0.65"/><path d="M120 275 L235 168 L265 168 L385 275 Z" fill="#3a1c4b" opacity="0.7"/><path d="M214 188 L235 168 L265 168 L286 188 L268 184 L250 194 L232 183 Z" fill="#ffe4e6" opacity="0.6"/><g fill="#1c0d29" opacity="0.82" transform="translate(465, 195)"><path d="M-4 6 Q42 -4 88 6 L84 13 Q42 5 0 13 Z"/><rect x="8" y="21" width="68" height="6" rx="2"/><rect x="17" y="12" width="8" height="70"/><rect x="59" y="12" width="8" height="70"/><rect x="38" y="11" width="8" height="12"/></g><path d="M0 265 Q300 245 640 272 T1200 250 L1200 320 L0 320 Z" fill="url(#skHill)"/><g><path d="M985 320 C970 255 980 200 1015 140 C1038 102 1085 65 1150 38" stroke="#241023" stroke-width="26" fill="none" stroke-linecap="round"/><path d="M998 182 C940 150 865 128 770 120" stroke="#241023" stroke-width="14" fill="none" stroke-linecap="round"/><path d="M1018 145 C960 95 900 62 820 45" stroke="#241023" stroke-width="10" fill="none" stroke-linecap="round"/><path d="M915 138 C875 162 840 170 795 168" stroke="#241023" stroke-width="6" fill="none" stroke-linecap="round"/><path d="M1050 105 C1095 122 1140 125 1195 112" stroke="#241023" stroke-width="9" fill="none" stroke-linecap="round"/><g opacity="0.92"><circle cx="1115" cy="52" r="78" fill="#f472b6"/><circle cx="1015" cy="48" r="72" fill="#f9a8d4"/><circle cx="920" cy="68" r="64" fill="#ec4899"/><circle cx="835" cy="88" r="54" fill="#f9a8d4"/><circle cx="765" cy="118" r="44" fill="#fbcfe8"/><circle cx="1055" cy="108" r="58" fill="#fbcfe8"/><circle cx="1155" cy="110" r="60" fill="#f9a8d4"/><circle cx="955" cy="122" r="48" fill="#f472b6"/><circle cx="870" cy="142" r="38" fill="#fbcfe8"/><circle cx="1010" cy="75" r="45" fill="#ffe4e6" opacity="0.8"/><circle cx="890" cy="95" r="34" fill="#ffe4e6" opacity="0.7"/></g></g><g fill="#ffe4e6"><ellipse cx="705" cy="145" rx="6" ry="3" transform="rotate(-25 705 145)" opacity="0.9"/><ellipse cx="640" cy="108" rx="5" ry="2.5" transform="rotate(18 640 108)" opacity="0.8"/><ellipse cx="570" cy="168" rx="6" ry="3" transform="rotate(-40 570 168)" opacity="0.85"/><ellipse cx="510" cy="95" rx="4.5" ry="2.2" transform="rotate(30 510 95)" opacity="0.7"/><ellipse cx="420" cy="152" rx="5.5" ry="2.8" transform="rotate(-15 420 152)" opacity="0.75"/><ellipse cx="355" cy="210" rx="5" ry="2.5" transform="rotate(22 355 210)" opacity="0.8"/><ellipse cx="195" cy="130" rx="5" ry="2.5" transform="rotate(-30 195 130)" opacity="0.65"/><ellipse cx="115" cy="195" rx="6" ry="3" transform="rotate(15 115 195)" opacity="0.75"/><ellipse cx="745" cy="205" rx="5" ry="2.5" transform="rotate(42 745 205)" opacity="0.85"/><ellipse cx="620" cy="225" rx="4.5" ry="2" transform="rotate(-20 620 225)" opacity="0.7"/></g></svg>`,
  "sumie-ink": `<svg class="profile-banner-art" viewBox="0 0 1200 320" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="smPaper" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#e7e5e4"/><stop offset="100%" stop-color="#d6d3d1"/></linearGradient></defs><rect width="1200" height="320" fill="url(#smPaper)"/><circle cx="885" cy="112" r="52" fill="#dc2626" opacity="0.85"/><path d="M0 240 Q180 120 380 205 T780 165 T1200 225 L1200 320 L0 320 Z" fill="#57534e" opacity="0.38"/><path d="M0 275 Q260 170 520 245 T1040 195 L1200 230 L1200 320 L0 320 Z" fill="#292524" opacity="0.62"/><path d="M0 295 Q420 250 840 292 T1200 270 L1200 320 L0 320 Z" fill="#1c1917" opacity="0.85"/><g stroke="#1c1917" stroke-linecap="round" opacity="0.85"><line x1="1030" y1="320" x2="1055" y2="0" stroke-width="9"/><line x1="1095" y1="320" x2="1080" y2="0" stroke-width="6"/><path d="M1046 115 Q990 95 955 112" stroke-width="3" fill="none"/><path d="M1042 175 Q985 162 945 182" stroke-width="3" fill="none"/></g></svg>`,
};

export function getAppBasePath() {
  return typeof window !== "undefined" ? window.__SAKURADIO_BASE__ || "" : "";
}

export function getVectorBannerDataUrl(presetId) {
  const svg = VECTOR_BANNER_SVGS[presetId];
  if (!svg) return "";
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Create the background artwork node (`<img>` or inline SVG wrapper) for a user's cover or banner preset.
 * Priority: custom `cover` URL/file -> `coverPreset` -> null (CSS default accent gradient).
 */
export function createBannerArtEl({ cover = null, coverPreset = null, coverPosition = null, lazy = false } = {}) {
  const cov = String(cover || "").trim();
  const objectPosition = resolveBannerObjectPosition({ cover: cov, coverPreset, coverPosition });
  if (cov) {
    return h("img", {
      src: mediaUrl(cov),
      alt: "",
      class: "profile-banner-art",
      style: { objectPosition },
      decoding: "async",
      loading: lazy ? "lazy" : undefined,
      draggable: "false",
    });
  }
  const preset = getBannerPresetById(coverPreset);
  if (!preset) return null;
  if (preset.kind === "vector" && VECTOR_BANNER_SVGS[preset.id]) {
    const wrap = h("div", { class: "profile-banner-art-wrap", "aria-hidden": "true" });
    wrap.innerHTML = VECTOR_BANNER_SVGS[preset.id];
    return wrap;
  }
  if (preset.kind === "image") {
    return h("img", {
      src: resolveBannerPresetAssetUrl(preset, getAppBasePath()),
      alt: preset.label,
      class: "profile-banner-art",
      style: { objectPosition },
      decoding: "async",
      loading: lazy ? "lazy" : undefined,
      draggable: "false",
    });
  }
  return null;
}

/**
 * Enable smooth pointer-capture drag-to-reposition on a banner preview container.
 * Maps pointer delta 1:1 to `object-fit: cover` overflow when image dimensions are known.
 */
export function attachBannerPreviewDrag(coverEl, { getPosition, onChange, onCommit } = {}) {
  const img = coverEl?.querySelector("img.profile-banner-art");
  if (!img) return;
  coverEl.classList.add("is-draggable");
  let dragState = null;

  const clampPct = (v) => Math.max(0, Math.min(100, Math.round(v)));

  coverEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startPos = parseBannerPosition(getPosition?.()) || { x: 50, y: 50 };
    const rect = coverEl.getBoundingClientRect();
    const nw = img.naturalWidth || 0;
    const nh = img.naturalHeight || 0;
    let overflowY = rect.height;
    if (nw > 0 && nh > 0 && rect.width > 0 && rect.height > 0) {
      const scale = Math.max(rect.width / nw, rect.height / nh);
      overflowY = Math.max(0, nh * scale - rect.height);
    }
    dragState = {
      pointerId: e.pointerId,
      startY: e.clientY,
      posX: 50,
      posY: startPos.y,
      overflowY,
      lastPos: formatBannerPosition(50, startPos.y),
    };
    coverEl.classList.add("is-dragging");
    try {
      coverEl.setPointerCapture(e.pointerId);
    } catch {}
  });

  coverEl.addEventListener("pointermove", (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    const dy = e.clientY - dragState.startY;
    const nextY =
      dragState.overflowY > 1
        ? clampPct(dragState.posY - (dy / dragState.overflowY) * 100)
        : dragState.posY;
    const formatted = formatBannerPosition(dragState.posX, nextY);
    if (formatted === dragState.lastPos) return;
    dragState.lastPos = formatted;
    img.style.objectPosition = formatted;
    onChange?.(formatted, { x: dragState.posX, y: nextY });
  });

  const finishDrag = (e) => {
    if (!dragState || (e.pointerId !== undefined && e.pointerId !== dragState.pointerId)) return;
    const finalPos = dragState.lastPos;
    try {
      coverEl.releasePointerCapture(dragState.pointerId);
    } catch {}
    dragState = null;
    coverEl.classList.remove("is-dragging");
    onCommit?.(finalPos);
  };
  coverEl.addEventListener("pointerup", finishDrag);
  coverEl.addEventListener("pointercancel", finishDrag);
}

/**
 * Persistent DOM control for manual vertical banner positioning (no rebuild while dragging).
 */
export function createBannerPositionControl({ getState, onChange, onReset } = {}) {
  const readout = h("span", { class: "profile-banner-pos-readout num muted" });
  const resetBtn = h(
    "button",
    {
      type: "button",
      class: "btn sm",
      onclick: () => onReset?.(),
    },
    "Авто",
  );

  const ySlider = h("input", {
    type: "range",
    min: "0",
    max: "100",
    value: "50",
    class: "profile-banner-pos-slider",
    "aria-label": "Позиція банера по вертикалі",
    oninput: () => {
      const y = Number(ySlider.value);
      onChange?.(formatBannerPosition(50, y), { x: 50, y });
      sync();
    },
  });

  const hint = h("span", { class: "profile-banner-pos-hint muted" });

  const el = h(
    "div",
    { class: "profile-banner-pos-control" },
    h("div", { class: "profile-banner-pos-row" }, ySlider, readout, resetBtn),
    hint,
  );

  const sync = () => {
    const { isActive = false, effectivePosition = "50% 50%", hasCustom = false } = getState?.() || {};
    const parsed = parseBannerPosition(effectivePosition) || { x: 50, y: 50 };
    ySlider.value = String(parsed.y);
    ySlider.disabled = !isActive;
    resetBtn.disabled = !isActive || !hasCustom;
    el.classList.toggle("is-disabled", !isActive);
    readout.textContent = isActive ? `Y ${parsed.y}%` : "—";
    hint.textContent = isActive
      ? hasCustom
        ? "Можна також перетягувати банер вгору/вниз на прев'ю вище."
        : "Автоматичний фокус. Перетягни прев'ю або підсунь повзунок."
      : "Доступно для растрових банерів (пресетів або власного фото).";
  };

  sync();
  return { el, sync };
}

/**
 * Fullscreen gallery lightbox to view the profile banner uncropped.
 */
export function openBannerLightbox({ cover = null, coverPreset = null, title = "" } = {}) {
  const cov = String(cover || "").trim();
  const preset = !cov ? getBannerPresetById(coverPreset) : null;
  let mediaEl = null;
  let caption = title;

  if (cov) {
    mediaEl = h("img", {
      src: mediaUrl(cov),
      alt: caption || "Банер профілю",
      class: "banner-lightbox-img",
      decoding: "async",
    });
  } else if (preset?.kind === "image") {
    mediaEl = h("img", {
      src: resolveBannerPresetAssetUrl(preset, getAppBasePath()),
      alt: preset.label,
      class: "banner-lightbox-img",
      decoding: "async",
    });
    if (!caption) caption = preset.label;
  } else if (preset?.kind === "vector" && VECTOR_BANNER_SVGS[preset.id]) {
    const wrap = h("div", { class: "banner-lightbox-svg" });
    wrap.innerHTML = VECTOR_BANNER_SVGS[preset.id];
    mediaEl = wrap;
    if (!caption) caption = preset.label;
  }
  if (!mediaEl) return;

  const dialog = h(
    "dialog",
    { class: "banner-lightbox", "aria-label": caption || "Перегляд банера" },
    h(
      "div",
      { class: "banner-lightbox-head" },
      caption ? h("span", { class: "banner-lightbox-title" }, caption) : h("span", null),
      h(
        "button",
        {
          type: "button",
          class: "banner-lightbox-close",
          "aria-label": "Закрити",
          onclick: () => dialog.close(),
        },
        icon("dismiss", "sm"),
      ),
    ),
    h("div", { class: "banner-lightbox-stage" }, mediaEl),
  );

  dialog.addEventListener("click", (e) => {
    if (e.target === dialog || e.target.classList.contains("banner-lightbox-stage")) {
      dialog.close();
    }
  });
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.appendChild(dialog);
  dialog.showModal();
}

/**
 * Render grouped profile banner presets into `host` (shared by modal and dedicated editor).
 */
export function renderBannerPresetPicker(
  host,
  { selectedPresetId = "", blossomRank = 0, onSelect, onLockedClick } = {},
) {
  // Fast path: if picker DOM is already mounted for the same Blossom rank, toggle selection in place.
  const rankKey = String(blossomRank);
  if (host.dataset.presetPickerRank === rankKey && host.children.length > 0) {
    const activeId = selectedPresetId || "";
    host.querySelectorAll("[data-preset-id]").forEach((btn) => {
      btn.classList.toggle("is-selected", btn.dataset.presetId === activeId);
    });
    return;
  }

  const groups = groupBannerPresetsByCollection();

  const defaultBtn = h(
    "button",
    {
      type: "button",
      "data-preset-id": "",
      class: `profile-preset-chip${!selectedPresetId ? " is-selected" : ""}`,
      onclick: () => onSelect?.(""),
    },
    h("span", { class: "profile-preset-thumb is-default" }),
    h("span", { class: "profile-preset-name" }, "Стандартний"),
  );

  const sections = groups.map((group, idx) => {
    const chips = group.presets.map((p) => {
      const unlocked = blossomRank >= p.minTierRank;
      const selected = selectedPresetId === p.id;
      return h(
        "button",
        {
          type: "button",
          "data-preset-id": p.id,
          class: `profile-preset-chip${selected ? " is-selected" : ""}${!unlocked ? " is-locked" : ""}`,
          title: unlocked ? p.label : `Потрібен Blossom ${p.tierName}`,
          onclick: () => {
            if (!unlocked) {
              onLockedClick?.(p);
              return;
            }
            onSelect?.(p.id);
          },
        },
        h(
          "span",
          { class: "profile-preset-thumb" },
          createBannerArtEl({ coverPreset: p.id, lazy: true }),
          !unlocked ? h("span", { class: "profile-preset-lock" }, tierIcon(p.tierId, "sm"), p.tierName) : null,
        ),
        h("span", { class: "profile-preset-name" }, p.label),
      );
    });

    const gridItems = idx === 0 ? [defaultBtn, ...chips] : chips;
    return h(
      "section",
      { class: `profile-preset-group${group.featured ? " is-featured" : ""}` },
      h(
        "div",
        { class: "profile-preset-group-head" },
        h(
          "div",
          { class: "profile-preset-group-title-row" },
          h("span", { class: "profile-preset-group-title" }, group.label),
          h("span", { class: "profile-preset-group-count num" }, String(group.presets.length)),
          group.featured ? h("span", { class: "profile-preset-group-badge" }, "Колекція") : null,
        ),
        group.description ? h("span", { class: "profile-preset-group-desc muted" }, group.description) : null,
      ),
      h("div", { class: "profile-preset-grid" }, ...gridItems),
    );
  });

  host.dataset.presetPickerRank = rankKey;
  host.replaceChildren(...sections);
}

/**
 * Bare SVG gender icon (no circle, no background — crisp icon with drop-shadow).
 */
export function createGenderIconEl(gender, { size = 22 } = {}) {
  const g = String(gender || "").toLowerCase();
  if (g !== "male" && g !== "female") return null;
  const wrap = h("span", {
    class: `profile-gender-icon is-${g}`,
    title: g === "male" ? "Стать: Чоловік" : "Стать: Жінка",
    "aria-label": g === "male" ? "Чоловік" : "Жінка",
  });
  wrap.innerHTML =
    g === "male"
      ? `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="14" r="5.5"/><path d="M19 5l-5 5"/><path d="M15 5h4v4"/></svg>`
      : `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="9.5" r="5.5"/><path d="M12 15v6"/><path d="M9 18.5h6"/></svg>`;
  return wrap;
}

/**
 * Create avatar with refined Blossom animated ring + optional bare gender icon.
 */
export function createProfileAvatarEl(user, { size = "lg", showGender = true } = {}) {
  const tier = String(user?.premiumTier || "").toLowerCase();
  const ringCls =
    tier === "lotus"
      ? " is-tier-lotus"
      : tier === "peony"
      ? " is-tier-peony"
      : tier === "sakura"
      ? " is-tier-sakura"
      : "";
  const initial = (user?.username || "?").slice(0, 1).toUpperCase();
  const inner = user?.avatar
    ? h("div", { class: "profile-avatar-inner" }, h("img", { src: mediaUrl(user.avatar), alt: user.username }))
    : h("div", { class: "profile-avatar-inner" }, initial);

  return h(
    "div",
    { class: `profile-avatar-wrap is-${size}` },
    h("div", { class: `profile-avatar-ring${ringCls}` }, inner),
    showGender ? createGenderIconEl(user?.gender, { size: size === "sm" ? 18 : 22 }) : null,
  );
}
