/**
 * Visualizer Studio Settings subpage (/settings/visualizer).
 * Preview is available to everyone; saving requires Premium or admin access.
 */

import { fmtDuration, h, icon, syncSliderFill, tierIcon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { mediaUrl } from "../core/config.js";
import { getPremiumTierRank, store, subscribe } from "../core/store.js";
import { navigate } from "../core/router.js";
import { toggleListening } from "../core/audio.js";
import {
  ACCENT_PRESETS,
  applyPlayerLayout,
  getAccentHue,
  getEffectiveScheme,
  getPlayerLayout,
  onThemeChange,
} from "../core/theme.js";
import {
  applyVisualizerConfig,
  buildVisualizerPalette,
  clearVisualizerFavorites,
  createAudioFrameState,
  DEFAULT_VISUALIZER_CONFIG,
  drawVisualizerFrame,
  formatVisualizerComboLabel,
  getPlacementMeta,
  getStyleMeta,
  getVisualizerConfig,
  getVisualizerFavorites,
  getVisualizerStyleTier,
  onVisualizerChange,
  PREVIEW_MOODS,
  toggleVisualizerFavorite,
  updateFrameFromSimulator,
  VISUALIZER_CURATED_PRESETS,
  VISUALIZER_PLACEMENTS,
  VISUALIZER_STYLES,
} from "../core/visualizer-engine.js";
import { isLiveAudioPlaying, sampleSharedLiveFrame } from "../components/visualizer.js";
import { showToast } from "../components/toast.js";

function createCoverArtMarkup(hue, seed = 0) {
  const h1 = ((Number(hue) + seed * 32) % 360 + 360) % 360;
  const h2 = (h1 + 52) % 360;
  const gid = `vs-art-${seed}-${h1}`;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 44 44");
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML =
    `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0%" stop-color="hsl(${h1}, 82%, 62%)"/>` +
    `<stop offset="100%" stop-color="hsl(${h2}, 75%, 38%)"/>` +
    `</linearGradient></defs>` +
    `<rect width="44" height="44" fill="url(#${gid})"/>` +
    `<circle cx="31" cy="13" r="10" fill="rgba(255,255,255,0.22)"/>` +
    `<path d="M0 33 Q14 23 26 30 T44 26 L44 44 L0 44 Z" fill="rgba(0,0,0,0.26)"/>` +
    `<path d="M18 15 L18 28.5 A3.5 3.5 0 1 1 15 25.2 L15 17 L29 14 L29 26.5 A3.5 3.5 0 1 1 26 23.2 L26 16.8 Z" fill="rgba(255,255,255,0.92)"/>`;
  return svg;
}

export function mountVisualizerSettingsView(container) {
  let config = getVisualizerConfig();
  const applyDraft = (patch) => ({ ...config, ...patch });
  let favorites = getVisualizerFavorites();
  let previewMood = isLiveAudioPlaying() ? "live" : "op";
  let lastActiveSimMood = "op";
  let previewSurface = "auto"; // auto | dark | light
  let previewHue = Number(getAccentHue()) || 355;
  let simProgress = 0.46;

  const simFrame = createAudioFrameState();
  const activeTargets = [];
  const targetByCanvas = new Map();
  let rafId = null;
  let lastTs = performance.now();
  let lastRenderedSec = -1;
  let lastProgressPct = "";
  let lastArtKey = "";
  let lastGalleryHue = -1;
  let currentMoodObj = PREVIEW_MOODS.find((m) => m.id === previewMood) || PREVIEW_MOODS[1];
  let isIntensityDragging = false;

  const getEffSurface = () => {
    if (previewSurface === "dark" || previewSurface === "light") return previewSurface;
    return getEffectiveScheme();
  };

  let palette = buildVisualizerPalette(previewHue, getEffSurface() === "light");

  // ── Header ──
  const resetBtn = h(
    "button",
    {
      type: "button",
      class: "btn",
      onclick: () => {
        config = { ...DEFAULT_VISUALIZER_CONFIG };
        syncUI();
        showToast("Візуалізатор скинуто до стандарту", "info");
      },
    },
    icon("sync", "sm"),
    "Скинути до стандарту",
  );

  const saveLock = icon("lock", "sm");
  const saveLabel = h("span", null, "Зберегти");
  const saveNote = h("small", { class: "vs-save-note" }, "Дізнатися більше про Blossom");
  const saveBtn = h("button", {
    class: "btn accent",
    type: "button",
    onclick: () => {
      const rank = getPremiumTierRank();
      const styleTier = getVisualizerStyleTier(config.style);
      const placementTier = config.placement === DEFAULT_VISUALIZER_CONFIG.placement ? 0 : 1;
      const requiredTier = Math.max(styleTier, placementTier);
      if (rank < requiredTier) {
        navigate("/premium");
        return;
      }
      applyVisualizerConfig(config);
      showToast("Налаштування збережено", "ok");
    },
  }, saveLock, saveLabel);
  const syncSaveAccess = () => {
    const rank = getPremiumTierRank();
    const styleTier = getVisualizerStyleTier(config.style);
    const placementTier = config.placement === DEFAULT_VISUALIZER_CONFIG.placement ? 0 : 1;
    const requiredTier = Math.max(styleTier, placementTier);
    const canSave = rank >= requiredTier;
    const tierName = requiredTier === 2 ? "Peony" : "Sakura";
    saveBtn.classList.toggle("vs-save-premium", !canSave);
    saveBtn.title = canSave ? "Зберегти налаштування" : `Потрібен рівень Blossom ${tierName}`;
    saveLabel.textContent = canSave ? "Зберегти" : `Зберегти з ${tierName}`;
    saveLock.style.display = canSave ? "none" : "";
    saveNote.hidden = canSave;
    saveNote.textContent = `Потрібен рівень Blossom ${tierName}`;
  };
  syncSaveAccess();

  const pageHead = h(
    "header",
    { class: "page-head vs-page-head" },
    h(
      "div",
      { class: "grow" },
      h(
        "div",
        { class: "vs-breadcrumb-row" },
        h(
          "button",
          {
            type: "button",
            class: "btn subtle sm vs-back-btn",
            onclick: () => navigate("/settings"),
          },
          icon("chevronRight", "sm"),
          t.visualizer.backToSettings,
        ),
        h("span", { class: "badge accent vs-premium-badge" }, tierIcon("sakura", "sm"), tierIcon("peony", "sm"), t.visualizer.premiumBadge),
      ),
      h("h1", null, t.visualizer.title),
      h("p", null, t.visualizer.subtitle),
    ),
    h("div", { class: "vs-save-actions" },
      h("div", { class: "row-actions" }, resetBtn, saveBtn),
      saveNote,
    ),
  );

  // ── Global Studio Controls Card ──
  const favRow = h("div", { class: "vs-fav-bar", hidden: true });
  const moodSegmented = h("div", { class: "segmented", role: "radiogroup", "aria-label": "Джерело звуку прев'ю" });
  const layoutSegmented = h("div", { class: "segmented", role: "radiogroup", "aria-label": "Вигляд плеєра" });
  const surfaceSegmented = h("div", { class: "segmented", role: "radiogroup", "aria-label": "Тема прев'ю" });
  const hueRow = h("div", { class: "swatch-row vs-hue-row" });

  const intensityValEl = h("span", { class: "mono num vs-intensity-val" }, `${Math.round(config.intensity * 100)}%`);
  const intensitySlider = h("input", {
    type: "range",
    class: "slider vs-intensity-slider",
    min: "35",
    max: "135",
    value: String(Math.round(config.intensity * 100)),
    "aria-label": "Яскравість візуалізації",
    oninput: (e) => {
      const pct = Number(e.target.value);
      syncSliderFill(e.target);
      intensityValEl.textContent = `${pct}%`;
      isIntensityDragging = true;
      config = applyDraft({ intensity: pct / 100 });
      isIntensityDragging = false;
      resetBtn.disabled =
        config.placement === DEFAULT_VISUALIZER_CONFIG.placement &&
        config.style === DEFAULT_VISUALIZER_CONFIG.style &&
        Math.abs(config.intensity - DEFAULT_VISUALIZER_CONFIG.intensity) < 0.01;
    },
  });
  syncSliderFill(intensitySlider);

  const controlsCard = h(
    "section",
    { class: "card vs-controls-card" },
    h(
      "div",
      { class: "vs-controls-grid" },
      h("div", { class: "vs-ctrl-item" }, h("span", { class: "vs-ctrl-label" }, "Звук прев'ю"), moodSegmented),
      h("div", { class: "vs-ctrl-item" }, h("span", { class: "vs-ctrl-label" }, "Плеєр"), layoutSegmented),
      h("div", { class: "vs-ctrl-item" }, h("span", { class: "vs-ctrl-label" }, "Тема прев'ю"), surfaceSegmented),
      h("div", { class: "vs-ctrl-item" }, h("span", { class: "vs-ctrl-label" }, "Акцент прев'ю"), hueRow),
      h(
        "label",
        { class: "vs-ctrl-item vs-ctrl-intensity" },
        h("span", { class: "vs-ctrl-label" }, "Яскравість"),
        h("span", { class: "vs-intensity-wrap" }, intensitySlider, intensityValEl),
      ),
    ),
    favRow,
  );

  // ── Hero Live Interactive Playground ──
  const activeSummaryEl = h("p", { class: "vs-section-sub" });
  const starCurrentBtn = h(
    "button",
    {
      type: "button",
      class: "btn sm",
      onclick: () => {
        favorites = toggleVisualizerFavorite(`${config.placement}:${config.style}`);
        syncUI();
      },
    },
  );

  const heroCrownCanvas = h("canvas", { class: "vs-canvas", "aria-hidden": "true" });
  const heroBgCanvas = h("canvas", { class: "vs-canvas", "aria-hidden": "true" });
  const heroCenterCanvas = h("canvas", { class: "vs-canvas", "aria-hidden": "true" });
  const heroProgressFill = h("div", { class: "vs-fp-progress-fill" });
  const heroThumb = h("div", { class: "vs-fp-thumb" });
  const heroTitle = h("div", { class: "vs-fp-title" });
  const heroSub = h("div", { class: "vs-fp-sub" });
  const heroTime = h("span", { class: "vs-fp-time vs-hide-sm" }, "1:42 / 3:33");
  const heroPlayBtn = h(
    "button",
    {
      type: "button",
      class: "vs-play-btn",
      title: "Пауза / Відтворення",
      "aria-label": "Пауза або відтворення",
      onclick: () => {
        if (previewMood === "live") {
          if (store.radio.current) {
            toggleListening();
          } else {
            previewMood = lastActiveSimMood;
          }
        } else if (previewMood === "idle") {
          previewMood = lastActiveSimMood;
        } else {
          lastActiveSimMood = previewMood;
          previewMood = "idle";
        }
        syncUI();
      },
    },
    icon("stop", "sm"),
  );

  const heroPlayerWrap = h(
    "div",
    { class: "vs-player-wrap", dataset: { placement: config.placement } },
    h("div", { class: "vs-crown-slot" }, heroCrownCanvas),
    h(
      "div",
      { class: "vs-fp-surface" },
      h("div", { class: "vs-fp-progress" }, heroProgressFill),
      h("div", { class: "vs-bg-slot" }, heroBgCanvas),
      h("div", { class: "vs-readability-scrim" }),
      h(
        "div",
        { class: "vs-fp-track" },
        heroThumb,
        h("div", { class: "vs-fp-meta" }, heroTitle, heroSub),
      ),
      h("div", { class: "vs-center-slot" }, heroCenterCanvas),
      h(
        "div",
        { class: "vs-fp-right" },
        heroTime,
        h("span", { class: "vs-icon-ghost vs-hide-sm", "aria-hidden": "true" }, icon("vol2", "sm")),
        h("div", { class: "vs-vol-track vs-hide-sm", "aria-hidden": "true" }, h("div", { class: "vs-vol-fill" })),
        h("span", { class: "vs-icon-ghost", "aria-hidden": "true" }, icon("heart", "sm")),
        heroPlayBtn,
      ),
    ),
  );

  const heroStage = h(
    "div",
    { class: "vs-stage", dataset: { layout: getPlayerLayout(), surface: getEffSurface() } },
    h(
      "div",
      { class: "vs-backdrop-ui", "aria-hidden": "true" },
      ...[0, 1, 2].map(() =>
        h(
          "div",
          { class: "vs-sk-card" },
          h("div", { class: "vs-sk-art" }),
          h("div", { class: "vs-sk-lines" }, h("div", { class: "vs-sk-l1" }), h("div", { class: "vs-sk-l2" })),
        ),
      ),
    ),
    heroPlayerWrap,
  );

  const placementNoteEl = h("span", { class: "vs-meta-note" });
  const styleNoteEl = h("span", { class: "vs-meta-note" });
  const placementGrid = h("div", { class: "vs-placement-grid" });
  const styleGrid = h("div", { class: "vs-style-grid" });
  const insightsGrid = h("div", { class: "vs-insights-grid" });

  for (const p of VISUALIZER_PLACEMENTS) {
    placementGrid.appendChild(
      h(
        "button",
        {
          type: "button",
          class: "vs-choice-card",
          dataset: { placementId: p.id },
          onclick: () => {
            config = applyDraft({ placement: p.id });
            syncUI();
          },
        },
        h(
          "div",
          { class: "vs-choice-head" },
          h("strong", null, p.name),
          h("span", { class: "vs-choice-badge" }, p.badge),
        ),
        h("small", null, p.short),
      ),
    );
  }

  for (const s of VISUALIZER_STYLES) {
    const styleTier = getVisualizerStyleTier(s.id);
    const tierId = styleTier === 0 ? "winter" : styleTier === 1 ? "sakura" : "peony";
    const tierTitle =
      styleTier === 0
        ? "Безкоштовний сезонний стиль для всіх"
        : styleTier === 1
        ? "Доступно з Blossom Sakura"
        : "Доступно з Blossom Peony";
    styleGrid.appendChild(
      h(
        "button",
        {
          type: "button",
          class: `vs-choice-card${s.seasonal ? " is-seasonal" : ""}`,
          dataset: { styleId: s.id, tier: String(styleTier) },
          title: tierTitle,
          onclick: () => {
            config = applyDraft({ style: s.id });
            syncUI();
          },
        },
        h(
          "div",
          { class: "vs-choice-head" },
          h("strong", null, s.name),
          h("span", { class: "vs-choice-tag", title: tierTitle }, tierIcon(tierId, "sm"), s.tag),
        ),
        h("small", null, s.desc),
      ),
    );
  }

  const playgroundSection = h(
    "section",
    { class: "card vs-playground" },
    h(
      "div",
      { class: "vs-section-head" },
      h("div", null, h("h2", null, "1. Інтерактивний конструктор"), activeSummaryEl),
      h(
        "div",
        { class: "vs-section-actions" },
        h("span", { class: "badge success vs-live-applied" }, icon("check", "sm"), "Застосовано в плеєрі"),
        starCurrentBtn,
      ),
    ),
    heroStage,
    h(
      "div",
      { class: "vs-picker-block" },
      h("div", { class: "vs-picker-head" }, h("span", null, tierIcon("sakura", "sm"), ` Розташування у плеєрі (${VISUALIZER_PLACEMENTS.length} варіантів)`), placementNoteEl),
      placementGrid,
    ),
    h(
      "div",
      { class: "vs-picker-block" },
      h("div", { class: "vs-picker-head" }, h("span", null, tierIcon("winter", "sm"), tierIcon("sakura", "sm"), tierIcon("peony", "sm"), ` Стиль візуалізації (${VISUALIZER_STYLES.length} варіантів, 3 сезонні безкоштовно)`), styleNoteEl),
      styleGrid,
    ),
    insightsGrid,
  );

  // ── Curated Comparison Gallery (8 Live Cards) ──
  const galleryGrid = h("div", { class: "vs-gallery-grid" });
  const galleryItems = [];

  const resizeObserver = new ResizeObserver((entries) => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const entry of entries) {
      const target = targetByCanvas.get(entry.target);
      if (!target) continue;
      const w = entry.contentRect.width;
      const hVal = entry.contentRect.height;
      target.w = w;
      target.h = hVal;
      target.dpr = dpr;
      const bw = Math.max(1, Math.round(w * dpr));
      const bh = Math.max(1, Math.round(hVal * dpr));
      if (target.canvas.width !== bw || target.canvas.height !== bh) {
        target.canvas.width = bw;
        target.canvas.height = bh;
      }
    }
  });

  const registerCanvas = (canvas, getPlacement, getStyle, containerEl, isCompact = false) => {
    const item = {
      canvas,
      ctx: canvas.getContext("2d"),
      w: 0,
      h: 0,
      dpr: Math.min(window.devicePixelRatio || 1, 2),
      isCompact,
      getPlacement,
      getStyle,
      containerEl,
      visible: true,
    };
    activeTargets.push(item);
    targetByCanvas.set(canvas, item);
    resizeObserver.observe(canvas);
    return item;
  };

  registerCanvas(heroCrownCanvas, () => (config.placement === "crown" ? "crown" : null), () => config.style, heroStage, false);
  registerCanvas(
    heroBgCanvas,
    () => (config.placement !== "center" && config.placement !== "crown" ? config.placement : null),
    () => config.style,
    heroStage,
    false,
  );
  registerCanvas(heroCenterCanvas, () => (config.placement === "center" ? "center" : null), () => config.style, heroStage, false);

  VISUALIZER_CURATED_PRESETS.forEach((preset, idx) => {
    const comboKey = `${preset.placement}:${preset.style}`;
    const pMeta = getPlacementMeta(preset.placement);
    const sMeta = getStyleMeta(preset.style);

    const role = preset.placement === "crown" ? "crown" : preset.placement === "center" ? "center" : "bg";
    const canvas = h("canvas", { class: "vs-canvas", "aria-hidden": "true" });
    const progressFill = h("div", { class: "vs-fp-progress-fill" });
    const thumbEl = h("div", { class: "vs-fp-thumb" });
    const activeBadge = h("span", { class: "badge accent vs-card-active-badge", hidden: true }, "Активно");

    const favBtn = h(
      "button",
      {
        type: "button",
        class: "btn subtle icon-only sm vs-fav-icon-btn",
        title: "Додати до обраних",
        "aria-label": "Додати комбінацію до обраних",
        onclick: (e) => {
          e.stopPropagation();
          favorites = toggleVisualizerFavorite(comboKey);
          syncUI();
        },
      },
      "☆",
    );

    const applyPreset = () => {
      config = applyDraft({ placement: preset.placement, style: preset.style });
      syncUI();
      showToast(`Увімкнено: ${preset.title}`, "ok", 2200);
    };

    const stageEl = h(
      "div",
      {
        class: "vs-stage is-clickable",
        dataset: { layout: getPlayerLayout(), surface: getEffSurface() },
        title: "Натисніть, щоб застосувати цю комбінацію",
        onclick: applyPreset,
      },
      h(
        "div",
        { class: "vs-player-wrap is-compact", dataset: { placement: preset.placement } },
        h("div", { class: "vs-crown-slot" }, role === "crown" ? canvas : null),
        h(
          "div",
          { class: "vs-fp-surface" },
          h("div", { class: "vs-fp-progress" }, progressFill),
          h("div", { class: "vs-bg-slot" }, role === "bg" ? canvas : null),
          h("div", { class: "vs-readability-scrim" }),
          h(
            "div",
            { class: "vs-fp-track" },
            thumbEl,
            h(
              "div",
              { class: "vs-fp-meta" },
              h("div", { class: "vs-fp-title" }, "KICK BACK (Chainsaw Man)"),
              h("div", { class: "vs-fp-sub" }, "Kenshi Yonezu · OST"),
            ),
          ),
          h("div", { class: "vs-center-slot" }, role === "center" ? canvas : null),
          h(
            "div",
            { class: "vs-fp-right" },
            h("span", { class: "vs-fp-time vs-hide-sm" }, "1:18"),
            h("div", { class: "vs-play-btn is-static", "aria-hidden": "true" }, icon("stop", "sm")),
          ),
        ),
      ),
    );

    const cardEl = h(
      "article",
      { class: "card vs-gallery-card" },
      h(
        "div",
        { class: "vs-gallery-card-head" },
        h(
          "div",
          { class: "vs-gallery-card-meta" },
          h(
            "div",
            { class: "vs-gallery-card-title-row" },
            h("h3", null, `${idx + 1}. ${preset.title}`),
            h("span", { class: "badge" }, preset.tag),
            activeBadge,
          ),
          h("small", null, preset.subtitle),
        ),
        favBtn,
      ),
      stageEl,
      h(
        "div",
        { class: "vs-gallery-card-foot" },
        h(
          "span",
          null,
          "Розташування: ",
          h("strong", null, pMeta.name),
          " · Стиль: ",
          h("strong", null, sMeta.name),
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn subtle sm",
            onclick: () => {
              applyPreset();
              heroStage.scrollIntoView({ behavior: "smooth", block: "center" });
            },
          },
          "Застосувати",
        ),
      ),
    );

    registerCanvas(canvas, () => preset.placement, () => preset.style, stageEl, true);
    galleryGrid.appendChild(cardEl);
    galleryItems.push({ cardEl, stageEl, favBtn, activeBadge, comboKey, preset, thumbEl, progressFill, idx });
  });

  const gallerySection = h(
    "section",
    { class: "vs-gallery-section" },
    h(
      "div",
      { class: "vs-section-head" },
      h(
        "div",
        null,
        h("h2", null, `2. Готові комбінації (${VISUALIZER_CURATED_PRESETS.length} живих пресетів)`),
        h("p", { class: "vs-section-sub" }, "Найвдаліші поєднання поруч — клікніть на будь-яку картку, щоб одразу застосувати її в плеєрі."),
      ),
    ),
    galleryGrid,
  );

  // Build Segmented & Swatch controls
  for (const m of PREVIEW_MOODS) {
    moodSegmented.appendChild(
      h(
        "button",
        {
          type: "button",
          role: "radio",
          dataset: { moodId: m.id },
          onclick: () => {
            previewMood = m.id;
            if (m.id !== "idle" && m.id !== "live") lastActiveSimMood = m.id;
            if (m.id === "live" && !isLiveAudioPlaying() && store.radio.current) {
              toggleListening();
            }
            syncUI();
          },
        },
        m.label,
      ),
    );
  }

  for (const opt of [
    { id: "floating", label: "Плаваючий" },
    { id: "docked", label: "На всю ширину" },
  ]) {
    layoutSegmented.appendChild(
      h(
        "button",
        {
          type: "button",
          role: "radio",
          dataset: { layoutId: opt.id },
          onclick: () => {
            applyPlayerLayout(opt.id);
            syncUI();
          },
        },
        opt.label,
      ),
    );
  }

  for (const opt of [
    { id: "auto", label: "Авто" },
    { id: "dark", label: "Темна" },
    { id: "light", label: "Світла" },
  ]) {
    surfaceSegmented.appendChild(
      h(
        "button",
        {
          type: "button",
          role: "radio",
          dataset: { surfaceId: opt.id },
          onclick: () => {
            previewSurface = opt.id;
            syncUI();
          },
        },
        opt.label,
      ),
    );
  }

  for (const preset of ACCENT_PRESETS) {
    hueRow.appendChild(
      h("button", {
        type: "button",
        class: "swatch vs-swatch",
        title: preset.label,
        "aria-label": preset.label,
        dataset: { hue: preset.hue },
        style: { "--swatch-hue": preset.hue },
        onclick: () => {
          previewHue = Number(preset.hue);
          syncUI();
        },
      }),
    );
  }

  // Mount full view
  container.replaceChildren(pageHead, controlsCard, playgroundSection, gallerySection);

  // IntersectionObserver to pause off-screen gallery canvases
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        for (const target of activeTargets) {
          if (target.containerEl === entry.target) {
            target.visible = entry.isIntersecting;
          }
        }
      }
    },
    { rootMargin: "100px" },
  );
  io.observe(heroStage);
  for (const g of galleryItems) io.observe(g.stageEl);

  const syncUI = () => {
    syncSaveAccess();
    const effSurface = getEffSurface();
    const layout = getPlayerLayout();
    palette = buildVisualizerPalette(previewHue, effSurface === "light");

    const pMeta = getPlacementMeta(config.placement);
    const sMeta = getStyleMeta(config.style);
    const currentKey = `${config.placement}:${config.style}`;
    const isDefault =
      config.placement === DEFAULT_VISUALIZER_CONFIG.placement &&
      config.style === DEFAULT_VISUALIZER_CONFIG.style &&
      Math.abs(config.intensity - DEFAULT_VISUALIZER_CONFIG.intensity) < 0.01;
    resetBtn.disabled = isDefault;

    // Sync controls
    for (const btn of moodSegmented.children) {
      btn.setAttribute("aria-checked", String(btn.dataset.moodId === previewMood));
    }
    for (const btn of layoutSegmented.children) {
      btn.setAttribute("aria-checked", String(btn.dataset.layoutId === layout));
    }
    for (const btn of surfaceSegmented.children) {
      btn.setAttribute("aria-checked", String(btn.dataset.surfaceId === previewSurface));
    }
    for (const btn of hueRow.children) {
      btn.setAttribute("aria-pressed", String(Number(btn.dataset.hue) === previewHue));
    }
    const pctInt = Math.round(config.intensity * 100);
    if (Number(intensitySlider.value) !== pctInt) {
      intensitySlider.value = String(pctInt);
      syncSliderFill(intensitySlider);
    }
    intensityValEl.textContent = `${pctInt}%`;

    // Sync Hero Stage metadata
    heroStage.dataset.layout = layout;
    heroStage.dataset.surface = effSurface;
    heroStage.style.setProperty("--vs-hue", String(previewHue));
    heroPlayerWrap.dataset.placement = config.placement;

    const curRadio = store.radio.current;
    const useLiveTrack = previewMood === "live" && curRadio;
    currentMoodObj = PREVIEW_MOODS.find((m) => m.id === previewMood) || PREVIEW_MOODS[1];
    heroTitle.textContent = useLiveTrack
      ? curRadio.title
      : previewMood === "live"
      ? "Етер не запущено — увімкніть Play"
      : currentMoodObj.title;
    heroSub.textContent = useLiveTrack
      ? `${curRadio.artistDisplay}${curRadio.animeTitle ? ` · ${curRadio.animeTitle}` : ""}`
      : previewMood === "live"
      ? "Або оберіть тестовий трек у панелі зверху"
      : currentMoodObj.sub;

    const artKey = useLiveTrack && curRadio.animePoster ? `img:${curRadio.animePoster}` : `svg:${previewHue}`;
    if (artKey !== lastArtKey) {
      lastArtKey = artKey;
      if (useLiveTrack && curRadio.animePoster) {
        heroThumb.replaceChildren(
          h("img", { src: mediaUrl(curRadio.animePoster), alt: curRadio.animeTitle || curRadio.title }),
        );
      } else {
        heroThumb.replaceChildren(createCoverArtMarkup(previewHue, 0));
      }
    }

    const heroPlaying = previewMood === "live" ? isLiveAudioPlaying() : previewMood !== "idle";
    heroPlayBtn.replaceChildren(icon(heroPlaying ? "stop" : "play", "sm"));

    // Sync pickers
    for (const btn of placementGrid.children) {
      btn.dataset.active = String(btn.dataset.placementId === config.placement);
    }
    for (const btn of styleGrid.children) {
      btn.dataset.active = String(btn.dataset.styleId === config.style);
    }

    activeSummaryEl.textContent = `Активна комбінація: ${sMeta.name} + ${pMeta.name} (${layout === "floating" ? "Плаваючий" : "На всю ширину"})`;
    placementNoteEl.textContent = pMeta.mobile;
    styleNoteEl.textContent = sMeta.tech;

    insightsGrid.replaceChildren(
      h("div", { class: "vs-insight" }, h("strong", null, "Плюси розташування"), h("small", null, pMeta.pros)),
      h("div", { class: "vs-insight" }, h("strong", null, "Нюанси"), h("small", null, pMeta.cons)),
      h("div", { class: "vs-insight" }, h("strong", null, "Мобільна версія та рушій"), h("small", null, `${pMeta.mobile} · ${sMeta.tech}`)),
    );

    // Sync Star button & Favorites bar
    const isStarred = favorites.includes(currentKey);
    starCurrentBtn.classList.toggle("accent", isStarred);
    starCurrentBtn.replaceChildren(h("span", null, isStarred ? "★" : "☆"), isStarred ? "В обраних" : "В обране");

    if (favorites.length > 0) {
      favRow.hidden = false;
      favRow.replaceChildren(
        h("span", { class: "vs-fav-label" }, "★ Обрані комбінації:"),
        ...favorites.map((key) => {
          const [pId, sId] = key.split(":");
          return h(
            "button",
            {
              type: "button",
              class: `btn sm vs-fav-chip${key === currentKey ? " accent" : ""}`,
              onclick: () => {
                config = applyDraft({ placement: pId, style: sId });
                syncUI();
              },
            },
            formatVisualizerComboLabel(pId, sId),
          );
        }),
        h(
          "button",
          {
            type: "button",
            class: "btn subtle sm",
            title: "Очистити обрані",
            onclick: () => {
              favorites = clearVisualizerFavorites();
              syncUI();
            },
          },
          "Очистити",
        ),
      );
    } else {
      favRow.hidden = true;
      favRow.replaceChildren();
    }

    // Sync gallery cards
    const galleryHueChanged = lastGalleryHue !== previewHue;
    lastGalleryHue = previewHue;
    for (const g of galleryItems) {
      g.stageEl.dataset.layout = layout;
      g.stageEl.dataset.surface = effSurface;
      g.stageEl.style.setProperty("--vs-hue", String(previewHue));
      if (galleryHueChanged) g.thumbEl.replaceChildren(createCoverArtMarkup(previewHue, g.idx + 1));
      const starred = favorites.includes(g.comboKey);
      g.favBtn.textContent = starred ? "★" : "☆";
      g.favBtn.classList.toggle("is-starred", starred);
      const isCurrent = g.comboKey === currentKey;
      g.cardEl.dataset.selected = String(isCurrent);
      g.activeBadge.hidden = !isCurrent;
    }
    lastRenderedSec = -1;
  };

  // Animation loop
  const haloGalleryItem = galleryItems.find((g) => g.preset.placement === "cover-halo");

  const tick = (ts) => {
    rafId = requestAnimationFrame(tick);
    if (document.hidden) {
      lastTs = ts;
      return;
    }
    const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;

    let activeFrame;
    let isIdle = false;
    let progress01 = simProgress;

    if (previewMood === "live") {
      activeFrame = sampleSharedLiveFrame(dt);
      isIdle = !isLiveAudioPlaying();
      progress01 =
        store.radio.current && store.audio.duration > 0
          ? Math.max(0, Math.min(1, store.audio.elapsed / store.audio.duration))
          : 0;
    } else {
      updateFrameFromSimulator(simFrame, previewMood, dt);
      activeFrame = simFrame;
      isIdle = previewMood === "idle";
      if (!isIdle) simProgress = (simProgress + dt * 0.0045) % 1;
      progress01 = simProgress;
    }

    // Subtle cover bass pulse
    const pulseScale = !isIdle && activeFrame.bass > 0.015 ? `scale(${(1 + activeFrame.bass * 0.055).toFixed(3)})` : "";
    heroThumb.style.transform = config.placement === "cover-halo" ? pulseScale : "";
    if (haloGalleryItem) haloGalleryItem.thumbEl.style.transform = pulseScale;

    // Progress bars (mutated only when rounded width changes)
    const pctStr = `${(progress01 * 100).toFixed(1)}%`;
    if (pctStr !== lastProgressPct) {
      lastProgressPct = pctStr;
      heroProgressFill.style.width = pctStr;
      for (const g of galleryItems) {
        g.progressFill.style.width = pctStr;
      }
    }

    // Time readout (mutated only when second changes)
    const totalSec =
      previewMood === "live"
        ? Number(store.audio.duration || store.radio.current?.duration || 0)
        : currentMoodObj.durationSec;
    const curSec = previewMood === "live" ? Math.floor(store.audio.elapsed || 0) : Math.floor(totalSec * progress01);
    if (curSec !== lastRenderedSec) {
      lastRenderedSec = curSec;
      heroTime.textContent = totalSec > 0 ? `${fmtDuration(curSec)} / ${fmtDuration(totalSec)}` : "0:00 / 0:00";
    }

    for (const target of activeTargets) {
      if (!target.visible) continue;
      const p = target.getPlacement();
      if (!p) continue;
      drawVisualizerFrame(target.ctx, target.w, target.h, target.dpr, {
        placement: p,
        style: target.getStyle(),
        intensity: config.intensity,
        progress: progress01,
        isIdle,
        isCompact: target.isCompact,
        palette,
        frame: activeFrame,
        dt,
        canvas: target.canvas,
      });
    }
  };

  const unsubs = [
    onVisualizerChange((next) => {
      config = next;
      if (!isIntensityDragging) syncUI();
    }),
    onThemeChange((info) => {
      if (info?.changed === "hue") {
        previewHue = Number(getAccentHue()) || 355;
      }
      syncUI();
    }),
    subscribe("audio", syncUI),
    subscribe("radio", syncUI),
    subscribe("session", syncSaveAccess),
  ];

  const systemSchemeQuery = window.matchMedia?.("(prefers-color-scheme: dark)");
  const onSystemScheme = () => {
    if (previewSurface === "auto") syncUI();
  };
  systemSchemeQuery?.addEventListener?.("change", onSystemScheme);

  syncUI();
  rafId = requestAnimationFrame(tick);

  return () => {
    if (rafId !== null) cancelAnimationFrame(rafId);
    resizeObserver.disconnect();
    io.disconnect();
    systemSchemeQuery?.removeEventListener?.("change", onSystemScheme);
    unsubs.forEach((fn) => fn());
  };
}
