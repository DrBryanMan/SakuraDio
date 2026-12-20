/**
 * Holiday (Christmas / New Year) Seasonal Layer for sakuradio.
 * - 4 sleek 1:1 pixel-accurate SVG header garlands ("drops", "pine", "aurora", "icicles")
 *   with layered spruce/pine branches + dedicated all-pine variant
 * - Lightweight "Winter Sakura" ambient canvas (snow crystals + tumbling notched petals)
 * - Full-center Fluent WinUI 3 New Year horology countdown bar for the Titlebar
 * - Refined pillowy snowcaps (global pure-CSS on all .page .card + player bar cap)
 * - Hero "Snowglobe + Bokeh Stage" (branchless) overlay
 * Respects holidayMode, perf="lite", prefers-reduced-motion, and document.hidden.
 */

import { sampleDraw } from "../core/diagnostics.js";
import {
  DEFAULT_HOLIDAY_TIMER_CONFIG,
  getEffectiveScheme,
  getHolidayGarland,
  getHolidayMode,
  getHolidayTimerConfig,
  getHolidayTimerPresetMeta,
  getPerfMode,
  normalizeHolidayTimerConfig,
  onThemeChange,
} from "../core/theme.js";

const reducedMotionQuery =
  typeof window !== "undefined" ? window.matchMedia?.("(prefers-reduced-motion: reduce)") : null;
const colorSchemeQuery =
  typeof window !== "undefined" ? window.matchMedia?.("(prefers-color-scheme: dark)") : null;

const SQRT3_HALF = 0.8660254037844386;
const AMBIENT_FRAME_MS = 27; // ~37 FPS cap: silky smooth for slow snow/petals, avoids 120-144Hz GPU burn

let initialized = false;
let cachedHolidayActive = true;
let cachedPerfLite = false;
let cachedTimerConfig = { ...DEFAULT_HOLIDAY_TIMER_CONFIG };
let cachedReducedMotion = false;
let cachedIsLight = false;
let ambientPalette = {
  petalFill: "#ffc0dd",
  petalHighlight: "#ffe3f0",
  snowFill: "#ffffff",
  themeAlphaMul: 0.88,
};

function syncCachedThemeState() {
  cachedHolidayActive = getHolidayMode() === "on";
  cachedPerfLite = getPerfMode() === "lite";
  cachedTimerConfig = getHolidayTimerConfig();
  cachedReducedMotion = Boolean(reducedMotionQuery?.matches);
  cachedIsLight = getEffectiveScheme() === "light";
  ambientPalette = cachedIsLight
    ? { petalFill: "#e65e98", petalHighlight: "#f48bb6", snowFill: "#7bb3e6", themeAlphaMul: 0.82 }
    : { petalFill: "#ffc0dd", petalHighlight: "#ffe3f0", snowFill: "#ffffff", themeAlphaMul: 0.88 };
}

function isReducedMotion() {
  return initialized ? cachedReducedMotion : Boolean(reducedMotionQuery?.matches);
}

function isHolidayActive() {
  return initialized ? cachedHolidayActive : getHolidayMode() === "on";
}

function isPerfLite() {
  return initialized ? cachedPerfLite : getPerfMode() === "lite";
}

function activeTimerConfig() {
  return initialized ? cachedTimerConfig : getHolidayTimerConfig();
}

function activeTimerStyle() {
  return activeTimerConfig().style;
}

export function resolveEffectiveHolidayTimer(now = new Date(), config = null) {
  const cfg = normalizeHolidayTimerConfig(config ?? activeTimerConfig());
  const nowMs = now.getTime();
  const leadMs = cfg.autoLeadDays * 86_400_000;

  // Never hijack an explicitly enabled custom event countdown
  const canAutoTrigger =
    cfg.autoSchedule &&
    cfg.autoPresets.length > 0 &&
    !(cfg.enabled && cfg.preset === "custom" && cfg.targetAt !== null);

  let matched = null;
  let nextScheduled = null;

  if (cfg.autoSchedule && cfg.autoPresets.length > 0) {
    const year = now.getFullYear();
    for (const pid of cfg.autoPresets) {
      const meta = getHolidayTimerPresetMeta(pid);
      if (meta.kind !== "annual") continue;
      for (const y of [year, year + 1]) {
        const occStart = new Date(y, meta.month, meta.day, 0, 0, 0, 0).getTime();
        const occEnd = new Date(y, meta.month, meta.day + meta.celebrateDays, 0, 0, 0, 0).getTime();
        const wakeAt = occStart - leadMs;

        if (nowMs >= occStart && nowMs < occEnd) {
          const cand = {
            presetId: pid,
            isCelebration: true,
            remainingMs: 0,
            targetMs: occStart,
            startsAtMs: wakeAt,
            endsAtMs: occEnd,
          };
          if (!matched || !matched.isCelebration || occStart > matched.targetMs) {
            matched = cand;
          }
          break;
        }
        if (nowMs >= wakeAt && nowMs < occStart) {
          const rem = occStart - nowMs;
          const cand = {
            presetId: pid,
            isCelebration: false,
            remainingMs: rem,
            targetMs: occStart,
            startsAtMs: wakeAt,
            endsAtMs: occEnd,
          };
          if (!matched || (!matched.isCelebration && rem < matched.remainingMs)) {
            matched = cand;
          }
          break;
        }
        if (wakeAt > nowMs) {
          if (!nextScheduled || wakeAt < nextScheduled.startsAtMs) {
            nextScheduled = {
              presetId: pid,
              targetMs: occStart,
              startsAtMs: wakeAt,
              endsAtMs: occEnd,
            };
          }
          break;
        }
      }
    }
  }

  if (canAutoTrigger && matched) {
    const samePreset = cfg.preset === matched.presetId;
    return {
      visible: true,
      autoActivated: true,
      activePreset: matched.presetId,
      matched,
      nextScheduled,
      effectiveConfig: {
        ...cfg,
        enabled: true,
        preset: matched.presetId,
        targetAt: null,
        startedAt: null,
        targetLabel: samePreset ? cfg.targetLabel : null,
        celebrationText: samePreset ? cfg.celebrationText : null,
      },
    };
  }

  return {
    visible: Boolean(cfg.enabled),
    autoActivated: false,
    activePreset: cfg.preset,
    matched: null,
    nextScheduled,
    effectiveConfig: cfg,
  };
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ── 1. Header New Year Countdown (3 Admin Styles: bridge | classic | divergence) ──

const SNOWFLAKE_MARK_SVG =
  '<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M10 2v16M3.07 6l13.86 8M16.93 6 3.07 14M8.1 3.9 10 5.5l1.9-1.6M8.1 16.1 10 14.5l1.9 1.6M3.7 8.4l2.3.4-.9 2.1M16.3 11.6l-2.3-.4.9-2.1M16.3 8.4l-2.3.4.9 2.1M3.7 11.6l-2.3-.4-.9-2.1"/>' +
  "</svg>";

export function formatHolidayCountdown(now = new Date(), config = null, { forceCelebration = false } = {}) {
  const pad = (n) => String(n).padStart(2, "0");
  const year = now.getFullYear();

  const cfg = config && typeof config === "object" ? config : null;
  const customTargetAt = typeof cfg?.targetAt === "number" && Number.isFinite(cfg.targetAt) ? cfg.targetAt : null;
  const customStartedAt = typeof cfg?.startedAt === "number" && Number.isFinite(cfg.startedAt) ? cfg.startedAt : null;
  const customLabel = typeof cfg?.targetLabel === "string" && cfg.targetLabel.trim() ? cfg.targetLabel.trim() : null;
  const customCelebration =
    typeof cfg?.celebrationText === "string" && cfg.celebrationText.trim() ? cfg.celebrationText.trim() : null;
  const presetId = cfg?.preset || (customTargetAt !== null ? "custom" : "new_year");
  const presetMeta = getHolidayTimerPresetMeta(presetId);

  // Custom date mode (explicit preset === "custom" with valid targetAt, or legacy config with targetAt)
  if (customTargetAt !== null && (presetMeta.kind === "custom" || !cfg?.preset)) {
    const target = new Date(customTargetAt);
    const targetYear = target.getFullYear();
    const isMidnightJan1 =
      target.getMonth() === 0 && target.getDate() === 1 && target.getHours() === 0 && target.getMinutes() === 0;
    const defaultShort = isMidnightJan1
      ? String(targetYear)
      : targetYear === year
      ? `${pad(target.getDate())}.${pad(target.getMonth() + 1)}`
      : `${pad(target.getDate())}.${pad(target.getMonth() + 1)}.${String(targetYear).slice(-2)}`;
    const bridgeRight = customLabel || defaultShort;
    const eyebrow = customLabel || `ДО ${defaultShort}`;
    const celebrationHeading = customCelebration || (customLabel ? `${customLabel}!` : "Подія настала!");

    if (forceCelebration || now.getTime() >= customTargetAt) {
      return {
        isCelebration: true,
        isCustom: true,
        preset: "custom",
        year,
        targetYear,
        days: "00",
        hours: "00",
        minutes: "00",
        seconds: "00",
        progress01: 1,
        pctText: "100%",
        bridgeLeft: String(year),
        bridgeRight,
        eyebrow,
        celebrationHeading,
        prefix: bridgeRight,
        main: celebrationHeading,
        fullText: celebrationHeading,
        ariaLabel: celebrationHeading,
      };
    }

    const diffMs = Math.max(0, customTargetAt - now.getTime());
    const totalSec = Math.floor(diffMs / 1000);
    const d = Math.floor(totalSec / 86400);
    const h = Math.floor((totalSec % 86400) / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;

    let startMs;
    let bridgeLeft;
    if (customStartedAt !== null && customStartedAt < customTargetAt) {
      startMs = customStartedAt;
      const startDate = new Date(customStartedAt);
      bridgeLeft =
        startDate.getFullYear() !== targetYear
          ? String(startDate.getFullYear())
          : `${pad(startDate.getDate())}.${pad(startDate.getMonth() + 1)}`;
    } else {
      const yearStart = new Date(year, 0, 1, 0, 0, 0, 0).getTime();
      startMs = Math.min(yearStart, customTargetAt - 86_400_000);
      bridgeLeft = String(year);
    }
    const span = Math.max(1, customTargetAt - startMs);
    const progress01 = Math.max(0.01, Math.min(1, (now.getTime() - startMs) / span));

    const days = pad(d);
    const hours = pad(h);
    const minutes = pad(m);
    const seconds = pad(s);
    const pctText = `${(progress01 * 100).toFixed(1)}%`;
    const main = `${d}д ${hours}г ${minutes}хв`;
    const goalPhrase = customLabel ? `«${customLabel}»` : defaultShort;

    return {
      isCelebration: false,
      isCustom: true,
      preset: "custom",
      year,
      targetYear,
      days,
      hours,
      minutes,
      seconds,
      progress01,
      pctText,
      bridgeLeft,
      bridgeRight,
      eyebrow,
      celebrationHeading,
      prefix: bridgeRight,
      main,
      fullText: `До ${goalPhrase}: ${d} дн ${hours} год ${minutes} хв ${seconds} сек (${pctText})`,
      ariaLabel: `До ${goalPhrase} залишилось ${d} днів ${h} годин ${m} хвилин ${s} секунд`,
    };
  }

  // Recurring annual presets (New Year, Christmas, St. Nicholas, Spring Sakura, Halloween)
  const annualPreset = presetMeta.kind === "annual" ? presetMeta : getHolidayTimerPresetMeta("new_year");
  const isNewYear = annualPreset.id === "new_year";
  const thisYearOcc = new Date(year, annualPreset.month, annualPreset.day, 0, 0, 0, 0);
  const celebrateEnd = new Date(year, annualPreset.month, annualPreset.day + annualPreset.celebrateDays, 0, 0, 0, 0);
  const inCelebrationWindow = now.getTime() >= thisYearOcc.getTime() && now.getTime() < celebrateEnd.getTime();

  let target;
  let prevOcc;
  if (now.getTime() < thisYearOcc.getTime()) {
    target = thisYearOcc;
    prevOcc = new Date(year - 1, annualPreset.month, annualPreset.day, 0, 0, 0, 0);
  } else {
    target = new Date(year + 1, annualPreset.month, annualPreset.day, 0, 0, 0, 0);
    prevOcc = thisYearOcc;
  }

  const targetYear = target.getFullYear();

  if (forceCelebration || inCelebrationWindow) {
    const celebYear = inCelebrationWindow ? year : targetYear;
    const defaultGreet = annualPreset.defaultGreeting || `З Новим ${celebYear} роком`;
    const celebrationHeading = customCelebration || defaultGreet;
    const fullText = customCelebration || (isNewYear ? `З Новим ${celebYear} роком!` : defaultGreet);
    return {
      isCelebration: true,
      isCustom: Boolean(customLabel || customCelebration),
      preset: annualPreset.id,
      year,
      targetYear: celebYear,
      days: "00",
      hours: "00",
      minutes: "00",
      seconds: "00",
      progress01: 1,
      pctText: "100%",
      bridgeLeft: String(celebYear - 1),
      bridgeRight: customLabel || annualPreset.defaultLabel || String(celebYear),
      eyebrow: customLabel || annualPreset.eyebrow || `ДО ${celebYear}`,
      celebrationHeading,
      prefix: customLabel || annualPreset.defaultLabel || `Новий ${celebYear}`,
      main: celebrationHeading,
      fullText,
      ariaLabel: fullText,
    };
  }

  const diffMs = Math.max(0, target.getTime() - now.getTime());
  const totalSec = Math.floor(diffMs / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;

  const span = Math.max(1, target.getTime() - prevOcc.getTime());
  const progress01 = Math.max(0.01, Math.min(1, (now.getTime() - prevOcc.getTime()) / span));

  const days = pad(d);
  const hours = pad(h);
  const minutes = pad(m);
  const seconds = pad(s);
  const pctText = `${(progress01 * 100).toFixed(1)}%`;
  const main = `${d}д ${hours}г ${minutes}хв`;
  const bridgeLeft = String(isNewYear ? year : prevOcc.getFullYear());
  const bridgeRight = customLabel || annualPreset.defaultLabel || String(targetYear);
  const eyebrow = customLabel || annualPreset.eyebrow || `ДО ${targetYear}`;
  const celebrationHeading = customCelebration || annualPreset.defaultGreeting || `З Новим ${targetYear} роком`;
  const goalPhrase = customLabel
    ? `«${customLabel}»`
    : annualPreset.goalPhrase || `Нового ${targetYear} року`;
  const fullText = isNewYear && !customLabel
    ? `До Нового ${targetYear} року: ${d} дн ${hours} год ${minutes} хв ${seconds} сек (${year} рік пройдено на ${pctText})`
    : `До ${goalPhrase}: ${d} дн ${hours} год ${minutes} хв ${seconds} сек (${pctText})`;
  const ariaLabel = `До ${goalPhrase} залишилось ${d} днів ${h} годин ${m} хвилин ${s} секунд`;

  return {
    isCelebration: false,
    isCustom: Boolean(customLabel || customCelebration),
    preset: annualPreset.id,
    year,
    targetYear,
    days,
    hours,
    minutes,
    seconds,
    progress01,
    pctText,
    bridgeLeft,
    bridgeRight,
    eyebrow,
    celebrationHeading,
    prefix: customLabel || annualPreset.defaultLabel || `Новий ${targetYear}`,
    main,
    fullText,
    ariaLabel,
  };
}

const STEINS_GATE_DIGITS = ["1", "0", "4", "8", "5", "9", "6"];

export function renderHolidayCountdownEl(
  el,
  fieldEls,
  style,
  data,
  { shifting = false, titleText = data.fullText } = {},
) {
  const dayLenKey = style === "divergence" && !data.isCelebration ? `:${data.days.length}` : "";
  const labelKey = data.isCelebration
    ? data.celebrationHeading
    : `${data.bridgeLeft}|${data.bridgeRight}|${data.eyebrow}`;
  const structKey = `${style}:${data.isCelebration ? "C" : "T"}:${labelKey}${dayLenKey}`;

  if (el.dataset.structKey !== structKey) {
    el.dataset.structKey = structKey;
    el.dataset.timerStyle = style;
    el.className = `holiday-timer-bar is-style-${style}${data.isCelebration ? " is-celebration" : ""}`;
    el.innerHTML = buildHolidayCountdownMarkup(style, data);
    fieldEls.clear();
    el.querySelectorAll("[data-f]").forEach((node) => {
      fieldEls.set(node.dataset.f, node);
    });
  } else {
    el.classList.toggle("is-celebration", data.isCelebration);
  }

  if (el.title !== titleText) el.title = titleText;
  if (el.getAttribute("aria-label") !== data.ariaLabel) {
    el.setAttribute("aria-label", data.ariaLabel);
  }
  const nextProgress = data.progress01.toFixed(4);
  if (el.style.getPropertyValue("--ht-progress") !== nextProgress) {
    el.style.setProperty("--ht-progress", nextProgress);
  }

  if (shifting) return structKey;

  const setField = (key, val) => {
    const node = fieldEls.get(key);
    if (node && node.textContent !== val) node.textContent = val;
  };

  if (data.isCelebration) {
    if (style === "divergence") {
      for (let i = 0; i < STEINS_GATE_DIGITS.length; i++) {
        setField(`sg${i}`, STEINS_GATE_DIGITS[i]);
      }
    }
    return structKey;
  }

  if (style === "divergence") {
    for (let i = 0; i < data.days.length; i++) {
      setField(`d${i}`, data.days[i] || "0");
    }
    setField("h0", data.hours[0] || "0");
    setField("h1", data.hours[1] || "0");
    setField("m0", data.minutes[0] || "0");
    setField("m1", data.minutes[1] || "0");
    setField("s0", data.seconds[0] || "0");
    setField("s1", data.seconds[1] || "0");
  } else {
    setField("d", data.days);
    setField("h", data.hours);
    setField("m", data.minutes);
    setField("s", data.seconds);
  }
  return structKey;
}

let activeCountdownEl = null;
let countdownFieldEls = new Map();
let countdownTimerId = null;
let autoWakeTimeoutId = null;
let nixieShiftIntervalId = null;
let nixieShifting = false;

function clearAutoWakeTimeout() {
  if (autoWakeTimeoutId !== null) {
    clearTimeout(autoWakeTimeoutId);
    autoWakeTimeoutId = null;
  }
}

function stopNixieShift() {
  if (nixieShiftIntervalId !== null) {
    clearInterval(nixieShiftIntervalId);
    nixieShiftIntervalId = null;
  }
  nixieShifting = false;
  activeCountdownEl?.classList.remove("is-shifting");
}

function buildNixieTubeMarkup(fieldKey, initialChar = "0", extraClass = "") {
  return `<span class="ht-nixie-tube ${extraClass}"><span class="ht-nixie-ghost" aria-hidden="true">8</span><span class="ht-nixie-digit num" data-f="${fieldKey}">${initialChar}</span></span>`;
}

export function buildHolidayCountdownMarkup(style, data) {
  const safeGreeting = escapeHtml(data.celebrationHeading);
  if (data.isCelebration) {
    if (style === "divergence") {
      const tubes =
        buildNixieTubeMarkup("sg0", STEINS_GATE_DIGITS[0]) +
        '<span class="ht-nixie-dot is-decimal" aria-hidden="true"></span>' +
        STEINS_GATE_DIGITS.slice(1)
          .map((ch, idx) => buildNixieTubeMarkup(`sg${idx + 1}`, ch))
          .join("");
      return (
        `<div class="ht-nixie-celebrate">` +
        `<span class="ht-nixie-tubes is-mini">${tubes}</span>` +
        `<span class="ht-nixie-greet">${safeGreeting}</span>` +
        `</div>` +
        `<span class="ht-progress is-nixie" aria-hidden="true"></span>`
      );
    }

    if (style === "bridge") {
      return (
        `<div class="ht-celebrate-center">` +
        `<span class="ht-mark" aria-hidden="true">${SNOWFLAKE_MARK_SVG}</span>` +
        `<span class="ht-celebrate-text">${safeGreeting}</span>` +
        `<span class="ht-celebrate-star" aria-hidden="true">✦</span>` +
        `</div>` +
        `<div class="ht-bridge-rail" aria-hidden="true"><span class="ht-bridge-fill"></span><span class="ht-bridge-dot"></span></div>`
      );
    }

    return (
      `<div class="ht-celebrate-center">` +
      `<span class="ht-mark" aria-hidden="true">${SNOWFLAKE_MARK_SVG}</span>` +
      `<span class="ht-celebrate-text">${safeGreeting}</span>` +
      `<span class="ht-celebrate-star" aria-hidden="true">✦</span>` +
      `</div>` +
      `<span class="ht-progress" aria-hidden="true"></span>`
    );
  }

  if (style === "divergence") {
    const dayTubes = Array.from(data.days, (ch, idx) => buildNixieTubeMarkup(`d${idx}`, ch)).join("");
    return (
      `<div class="ht-nixie-row">` +
      `<span class="ht-nixie-pair" title="Дні">${dayTubes}<span class="ht-nixie-unit" aria-hidden="true">Д</span></span>` +
      `<span class="ht-nixie-dot" aria-hidden="true"></span>` +
      `<span class="ht-nixie-pair" title="Години">${buildNixieTubeMarkup("h0", data.hours[0])}${buildNixieTubeMarkup("h1", data.hours[1])}<span class="ht-nixie-unit" aria-hidden="true">Г</span></span>` +
      `<span class="ht-nixie-dot" aria-hidden="true"></span>` +
      `<span class="ht-nixie-pair" title="Хвилини">${buildNixieTubeMarkup("m0", data.minutes[0])}${buildNixieTubeMarkup("m1", data.minutes[1])}<span class="ht-nixie-unit" aria-hidden="true">Х</span></span>` +
      `<span class="ht-nixie-dot is-secs-sep" aria-hidden="true"></span>` +
      `<span class="ht-nixie-pair is-secs" title="Секунди">${buildNixieTubeMarkup("s0", data.seconds[0], "is-sec")}${buildNixieTubeMarkup("s1", data.seconds[1], "is-sec")}<span class="ht-nixie-unit" aria-hidden="true">С</span></span>` +
      `</div>` +
      `<span class="ht-progress is-nixie" aria-hidden="true"></span>`
    );
  }

  if (style === "classic") {
    return (
      `<span class="ht-head"><span class="ht-mark" aria-hidden="true">${SNOWFLAKE_MARK_SVG}</span><span class="ht-eyebrow">${escapeHtml(data.eyebrow)}</span></span>` +
      `<span class="ht-divider" aria-hidden="true"></span>` +
      `<span class="ht-units">` +
      `<span class="ht-unit is-days"><span class="ht-val num" data-f="d">${data.days}</span><span class="ht-lbl">дн</span></span>` +
      `<span class="ht-colon" aria-hidden="true">:</span>` +
      `<span class="ht-unit is-hours"><span class="ht-val num" data-f="h">${data.hours}</span><span class="ht-lbl">год</span></span>` +
      `<span class="ht-colon" aria-hidden="true">:</span>` +
      `<span class="ht-unit is-mins"><span class="ht-val num" data-f="m">${data.minutes}</span><span class="ht-lbl">хв</span></span>` +
      `<span class="ht-colon is-secs-colon" aria-hidden="true">:</span>` +
      `<span class="ht-unit is-secs"><span class="ht-val num" data-f="s">${data.seconds}</span><span class="ht-lbl">сек</span></span>` +
      `</span>` +
      `<span class="ht-progress" aria-hidden="true"></span>`
    );
  }

  // Default: "bridge" — Borderless Mica Bridge with full-year or custom event rail
  return (
    `<div class="ht-bridge-row">` +
    `<span class="ht-bridge-year num">${escapeHtml(data.bridgeLeft)}</span>` +
    `<span class="ht-bridge-clock">` +
    `<span class="ht-mark" aria-hidden="true">${SNOWFLAKE_MARK_SVG}</span>` +
    `<span class="ht-bseg num"><span data-f="d">${data.days}</span><span class="ht-bu">д</span></span>` +
    `<span class="ht-bseg num"><span data-f="h">${data.hours}</span><span class="ht-bu">г</span></span>` +
    `<span class="ht-bseg num"><span data-f="m">${data.minutes}</span><span class="ht-bu">хв</span></span>` +
    `<span class="ht-bseg is-secs num"><span data-f="s">${data.seconds}</span><span class="ht-bu">с</span></span>` +
    `</span>` +
    `<span class="ht-bridge-year is-target num">${escapeHtml(data.bridgeRight)}</span>` +
    `</div>` +
    `<div class="ht-bridge-rail" aria-hidden="true"><span class="ht-bridge-fill"></span><span class="ht-bridge-dot"></span></div>`
  );
}

function triggerNixieWorldlineShift() {
  if (!activeCountdownEl || !activeCountdownEl.isConnected) return;
  if (activeTimerStyle() !== "divergence" || isReducedMotion() || isPerfLite()) return;
  const digitEls = Array.from(activeCountdownEl.querySelectorAll(".ht-nixie-digit"));
  if (!digitEls.length) return;

  stopNixieShift();
  nixieShifting = true;
  activeCountdownEl.classList.add("is-shifting");

  let step = 0;
  const totalSteps = 10;
  nixieShiftIntervalId = window.setInterval(() => {
    step += 1;
    if (step >= totalSteps || !activeCountdownEl?.isConnected) {
      stopNixieShift();
      updateActiveCountdown();
      return;
    }
    for (let i = 0; i < digitEls.length; i++) {
      digitEls[i].textContent = String(Math.floor(Math.random() * 10));
    }
  }, 58);
}

function updateActiveCountdown({ allowDisconnected = false } = {}) {
  if (!activeCountdownEl || (!allowDisconnected && !activeCountdownEl.isConnected)) return;
  const now = new Date();
  const resolved = resolveEffectiveHolidayTimer(now, activeTimerConfig());
  const visible = isHolidayActive() && resolved.visible;
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.dataset.holidayTimerEnabled = resolved.visible ? "on" : "off";
  }
  if (!visible) {
    stopNixieShift();
    activeCountdownEl.hidden = true;
    // Dormant: stop the 1s ticker and arm a single wake-up timeout for the next scheduled preset
    if (countdownTimerId !== null) syncCountdownTimer();
    return;
  }
  activeCountdownEl.hidden = false;
  const cfg = resolved.effectiveConfig;
  const style = cfg.style;
  const data = formatHolidayCountdown(now, cfg);
  const titleText =
    style === "divergence"
      ? `${data.fullText} · Клікніть для зсуву світової лінії (Steins;Gate)`
      : data.fullText;
  const dayLenKey = style === "divergence" && !data.isCelebration ? `:${data.days.length}` : "";
  const labelKey = data.isCelebration
    ? data.celebrationHeading
    : `${data.bridgeLeft}|${data.bridgeRight}|${data.eyebrow}`;
  const nextStructKey = `${style}:${data.isCelebration ? "C" : "T"}:${labelKey}${dayLenKey}`;
  if (activeCountdownEl.dataset.structKey !== nextStructKey) {
    stopNixieShift();
  }
  renderHolidayCountdownEl(activeCountdownEl, countdownFieldEls, style, data, {
    shifting: nixieShifting,
    titleText,
  });
}

function syncCountdownTimer() {
  const now = new Date();
  const resolved = resolveEffectiveHolidayTimer(now, activeTimerConfig());
  const visible = isHolidayActive() && resolved.visible;
  const shouldTick = Boolean(activeCountdownEl && activeCountdownEl.isConnected && visible && !document.hidden);
  if (shouldTick) {
    clearAutoWakeTimeout();
    if (countdownTimerId === null) {
      updateActiveCountdown();
      countdownTimerId = window.setInterval(() => updateActiveCountdown(), 1000);
    }
  } else {
    stopNixieShift();
    if (countdownTimerId !== null) {
      clearInterval(countdownTimerId);
      countdownTimerId = null;
    }
    clearAutoWakeTimeout();
    // If dormant waiting for an upcoming auto-scheduled holiday, arm a zero-polling wake-up timeout
    if (
      activeCountdownEl &&
      activeCountdownEl.isConnected &&
      isHolidayActive() &&
      !document.hidden &&
      resolved.nextScheduled
    ) {
      const waitMs = Math.max(1000, Math.min(3_600_000, resolved.nextScheduled.startsAtMs - now.getTime() + 150));
      autoWakeTimeoutId = window.setTimeout(() => {
        autoWakeTimeoutId = null;
        updateActiveCountdown();
        syncCountdownTimer();
      }, waitMs);
    }
  }
}

export function createHolidayCountdownEl() {
  if (!activeCountdownEl) {
    const el = document.createElement("div");
    el.className = "holiday-timer-bar";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "off");
    el.addEventListener("click", () => {
      if (activeTimerStyle() === "divergence") {
        triggerNixieWorldlineShift();
      }
    });
    activeCountdownEl = el;
    countdownFieldEls = new Map();
  }

  updateActiveCountdown({ allowDisconnected: true });
  queueMicrotask(syncCountdownTimer);
  return activeCountdownEl;
}

// ── 2. Refined 1:1 Pixel-Ratio Header Garlands + Layered Spruce Branches ──

/**
 * Generates an organic multi-layered pine sprig tuft anchored at (cx, cy).
 * Used at scallop crests and accents so garlands combine evergreen foliage with glowing drops.
 */
function buildPineClusterMarkup(cx, cy, scale = 1, frosted = false) {
  const s = scale;
  const darkSegs = [];
  const midSegs = [];
  const lightSegs = [];
  const frostSegs = [];

  for (const dir of [-1, 1]) {
    const len = 24 * s;
    const endX = cx + dir * len;
    const endY = cy + 6.5 * s;
    darkSegs.push(
      `M${cx.toFixed(1)} ${cy.toFixed(1)}Q${(cx + dir * len * 0.5).toFixed(1)} ${(cy + 2.2 * s).toFixed(1)} ${endX.toFixed(1)} ${endY.toFixed(1)}`,
    );
    for (let k = 1; k <= 6; k++) {
      const t = k / 6.3;
      const bx = cx + dir * len * t;
      const by = cy + (2.2 * t + 4.3 * t * t) * s;
      const nLen = (6.6 - k * 0.48) * s;
      const lx = bx + dir * nLen * 0.42;
      const ly = by + nLen * 0.92;
      const ux = bx + dir * nLen * 0.88;
      const uy = by - nLen * 0.22;
      const pair = `M${bx.toFixed(1)} ${by.toFixed(1)}L${lx.toFixed(1)} ${ly.toFixed(1)}M${bx.toFixed(1)} ${by.toFixed(1)}L${ux.toFixed(1)} ${uy.toFixed(1)}`;
      if (k % 3 === 0) lightSegs.push(pair);
      else if (k % 2 === 0) midSegs.push(pair);
      else darkSegs.push(pair);

      if (frosted && k % 2 === 1) {
        frostSegs.push(
          `M${(bx + (lx - bx) * 0.45).toFixed(1)} ${(by + (ly - by) * 0.45).toFixed(1)}L${lx.toFixed(1)} ${ly.toFixed(1)}`,
        );
      }
    }
  }

  const nw = (1.15 * s).toFixed(2);
  return (
    `<g class="hg-pine-tuft">` +
    `<path d="${darkSegs.join("")}" fill="none" stroke="var(--hg-pine-dark)" stroke-width="${nw}" stroke-linecap="round"/>` +
    `<path d="${midSegs.join("")}" fill="none" stroke="var(--hg-pine-mid)" stroke-width="${nw}" stroke-linecap="round"/>` +
    `<path d="${lightSegs.join("")}" fill="none" stroke="var(--hg-pine-light)" stroke-width="${nw}" stroke-linecap="round"/>` +
    (frostSegs.length
      ? `<path d="${frostSegs.join("")}" fill="none" stroke="var(--hg-frost-tip)" stroke-width="${(0.85 * s).toFixed(2)}" stroke-linecap="round" opacity="0.72"/>`
      : "") +
    `<circle cx="${(cx - 1.7 * s).toFixed(1)}" cy="${(cy + 3.2 * s).toFixed(1)}" r="${(1.75 * s).toFixed(2)}" fill="var(--hg-berry)"/>` +
    `<circle cx="${(cx + 1.8 * s).toFixed(1)}" cy="${(cy + 3.6 * s).toFixed(1)}" r="${(1.6 * s).toFixed(2)}" fill="var(--hg-berry-alt)"/>` +
    `<circle cx="${(cx - 2.1 * s).toFixed(1)}" cy="${(cy + 2.7 * s).toFixed(1)}" r="${(0.5 * s).toFixed(2)}" fill="#fff" opacity="0.7"/>` +
    `</g>`
  );
}

/**
 * Generates a continuous lush evergreen pine garland draping along the catenary curve.
 */
function buildContinuousPineBoughs(w, evalWireY, evalSlope) {
  const darkPaths = [];
  const midPaths = [];
  const lightPaths = [];
  const frostPaths = [];

  const step = 6.5;
  for (let x = 2; x < w - 2; x += step) {
    const y = evalWireY(x);
    const slope = evalSlope(x);
    const tangent = Math.atan(slope);
    const idx = Math.round(x / step);

    // 3 feathered needle rays per step fanning downward & forward/backward organically
    const angles = [
      tangent + 0.62 + (idx % 3) * 0.08,
      tangent + 1.52 + ((idx + 1) % 3 - 1) * 0.14,
      tangent + 2.48 - (idx % 3) * 0.08,
    ];
    const lens = [8.2 + (idx % 3) * 1.4, 9.6 + ((idx + 2) % 3) * 1.3, 7.6 + ((idx + 1) % 3) * 1.2];

    for (let j = 0; j < 3; j++) {
      const a = angles[j];
      const len = lens[j];
      const ex = x + Math.cos(a) * len;
      const ey = y + Math.sin(a) * len;
      const seg = `M${x.toFixed(1)} ${y.toFixed(1)}L${ex.toFixed(1)} ${ey.toFixed(1)}`;
      if (j === 1 && idx % 2 === 0) lightPaths.push(seg);
      else if (j === 0) darkPaths.push(seg);
      else midPaths.push(seg);

      // Soft frosted tips on every 4th outer needle
      if (j === 1 && idx % 4 === 0) {
        const fx = x + Math.cos(a) * (len * 0.56);
        const fy = y + Math.sin(a) * (len * 0.56);
        frostPaths.push(`M${fx.toFixed(1)} ${fy.toFixed(1)}L${ex.toFixed(1)} ${ey.toFixed(1)}`);
      }
    }
  }

  return (
    `<path d="${darkPaths.join("")}" fill="none" stroke="var(--hg-pine-dark)" stroke-width="1.65" stroke-linecap="round"/>` +
    `<path d="${midPaths.join("")}" fill="none" stroke="var(--hg-pine-mid)" stroke-width="1.35" stroke-linecap="round"/>` +
    `<path d="${lightPaths.join("")}" fill="none" stroke="var(--hg-pine-light)" stroke-width="1.1" stroke-linecap="round"/>` +
    `<path d="${frostPaths.join("")}" fill="none" stroke="var(--hg-frost-tip)" stroke-width="0.95" stroke-linecap="round" opacity="0.65"/>`
  );
}

function buildGarlandSvgMarkup(style, width) {
  const w = Math.max(320, Math.round(width));
  const h = style === "pine" ? 34 : style === "icicles" ? 32 : style === "aurora" ? 26 : 30;
  const scallopTarget = style === "aurora" ? 136 : style === "pine" ? 156 : 148;
  const scallops = Math.max(2, Math.round(w / scallopTarget));
  const segW = w / scallops;
  const wireTop = style === "pine" ? 3.5 : 2;
  const sag = style === "pine" ? 9.5 : style === "aurora" ? 7.5 : 8.5;

  let wirePath = `M 0 ${wireTop}`;
  for (let i = 0; i < scallops; i++) {
    const x1 = i * segW;
    const x2 = (i + 1) * segW;
    const cx = (x1 + x2) * 0.5;
    wirePath += ` Q ${cx.toFixed(1)} ${(wireTop + sag * 2).toFixed(1)} ${x2.toFixed(1)} ${wireTop}`;
  }

  const evalWireY = (x) => {
    const idx = Math.min(scallops - 1, Math.max(0, Math.floor(x / segW)));
    const t = (x - idx * segW) / segW;
    return (1 - t) * (1 - t) * wireTop + 2 * (1 - t) * t * (wireTop + sag * 2) + t * t * wireTop;
  };

  const evalWireSlope = (x) => {
    const idx = Math.min(scallops - 1, Math.max(0, Math.floor(x / segW)));
    const t = (x - idx * segW) / segW;
    // dy/dx of quadratic Bezier with p0=wireTop, p1=wireTop+2*sag, p2=wireTop
    return ((4 * sag) * (1 - 2 * t)) / segW;
  };

  const defs = `<defs>
    <radialGradient id="hg-glow-gold" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="var(--hg-gold)" stop-opacity="0.72"/>
      <stop offset="42%" stop-color="var(--hg-gold)" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="var(--hg-gold)" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="hg-glow-sakura" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="var(--hg-sakura)" stop-opacity="0.72"/>
      <stop offset="42%" stop-color="var(--hg-sakura)" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="var(--hg-sakura)" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="hg-glow-ice" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="var(--hg-ice)" stop-opacity="0.68"/>
      <stop offset="42%" stop-color="var(--hg-ice)" stop-opacity="0.2"/>
      <stop offset="100%" stop-color="var(--hg-ice)" stop-opacity="0"/>
    </radialGradient>
  </defs>`;

  const tones = [
    { fill: "var(--hg-gold)", glow: "url(#hg-glow-gold)" },
    { fill: "var(--hg-sakura)", glow: "url(#hg-glow-sakura)" },
    { fill: "var(--hg-ice)", glow: "url(#hg-glow-ice)" },
    { fill: "var(--hg-gold)", glow: "url(#hg-glow-gold)" },
  ];

  // ── Variant: "pine" — Full lush evergreen spruce bough garland ──
  if (style === "pine") {
    const boughs = buildContinuousPineBoughs(w, evalWireY, evalWireSlope);
    let accents = "";
    const accentStep = 38;
    const count = Math.max(8, Math.floor(w / accentStep));
    for (let i = 0; i < count; i++) {
      const x = ((i + 0.5) / count) * w;
      const y = evalWireY(x) + 4.8 + (i % 3) * 1.4;
      if (i % 3 === 1) {
        // Holly berry cluster nestled inside pine boughs
        accents += `<g class="hg-berry-group">
          <circle cx="${(x - 2).toFixed(1)}" cy="${y.toFixed(1)}" r="2.0" fill="var(--hg-berry)"/>
          <circle cx="${(x + 1.8).toFixed(1)}" cy="${(y + 1.1).toFixed(1)}" r="1.85" fill="var(--hg-berry-alt)"/>
          <circle cx="${(x - 0.1).toFixed(1)}" cy="${(y - 1.5).toFixed(1)}" r="1.65" fill="var(--hg-berry)"/>
          <circle cx="${(x - 2.4).toFixed(1)}" cy="${(y - 0.5).toFixed(1)}" r="0.55" fill="#fff" opacity="0.72"/>
        </g>`;
      } else {
        // Warm tucked-in fairy lights glowing softly through the spruce needles
        const tone = i % 4 === 0 ? tones[1] : tones[0];
        const dur = (3.0 + (i % 5) * 0.52).toFixed(2);
        const delay = ((i * 0.43) % 3.2).toFixed(2);
        accents += `<g class="hg-bulb" style="--hg-dur:${dur}s;--hg-delay:${delay}s">
          <circle class="hg-halo" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="9.5" fill="${tone.glow}"/>
          <circle class="hg-core" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.35" fill="${tone.fill}"/>
          <circle cx="${(x - 0.6).toFixed(1)}" cy="${(y - 0.6).toFixed(1)}" r="0.7" fill="#fff" opacity="0.82"/>
        </g>`;
      }
    }

    return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" class="hg-svg" aria-hidden="true">
      ${defs}
      <path d="${wirePath}" fill="none" stroke="var(--hg-pine-dark)" stroke-width="2.6" stroke-linecap="round"/>
      ${boughs}
      ${accents}
    </svg>`;
  }

  // Pine sprig clusters gracefully placed at every scallop crest for drops, aurora & icicles
  let pineTufts = "";
  const frostedTufts = style === "icicles";
  const tuftScale = style === "aurora" ? 0.82 : 0.96;
  for (let i = 1; i < scallops; i++) {
    pineTufts += buildPineClusterMarkup(i * segW, wireTop + 0.5, tuftScale, frostedTufts);
  }
  // Subtle half-tufts near the left & right edges
  pineTufts += buildPineClusterMarkup(14, wireTop + 1.5, tuftScale * 0.78, frostedTufts);
  pineTufts += buildPineClusterMarkup(w - 14, wireTop + 1.5, tuftScale * 0.78, frostedTufts);

  let items = "";

  if (style === "aurora") {
    let wire2 = `M 0 ${wireTop + 1}`;
    for (let i = 0; i < scallops; i++) {
      const x1 = i * segW;
      const x2 = (i + 1) * segW;
      const cx = (x1 + x2) * 0.5;
      wire2 += ` Q ${cx.toFixed(1)} ${(wireTop + sag * 1.55).toFixed(1)} ${x2.toFixed(1)} ${wireTop + 1}`;
    }

    const step = 34;
    const count = Math.max(8, Math.floor(w / step));
    for (let i = 0; i < count; i++) {
      const x = ((i + 0.5) / count) * w;
      const y = evalWireY(x);
      const drop = 2.8 + ((i * 7) % 4) * 2.1;
      const tone = tones[i % tones.length];
      const dur = (3.0 + (i % 5) * 0.55).toFixed(2);
      const delay = ((i * 0.41) % 3.2).toFixed(2);
      const by = y + drop;
      items += `<g class="hg-bulb" style="--hg-dur:${dur}s;--hg-delay:${delay}s">
        <line x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${x.toFixed(1)}" y2="${by.toFixed(1)}" stroke="var(--hg-wire-soft)" stroke-width="0.75"/>
        <circle class="hg-halo" cx="${x.toFixed(1)}" cy="${(by + 1).toFixed(1)}" r="7.5" fill="${tone.glow}"/>
        <circle class="hg-core" cx="${x.toFixed(1)}" cy="${(by + 1).toFixed(1)}" r="1.95" fill="${tone.fill}"/>
        <circle cx="${(x - 0.55).toFixed(1)}" cy="${(by + 0.45).toFixed(1)}" r="0.65" fill="#fff" opacity="0.82"/>
      </g>`;
    }

    return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" class="hg-svg" aria-hidden="true">
      ${defs}
      <path d="${wirePath}" fill="none" stroke="var(--hg-wire)" stroke-width="0.9"/>
      <path d="${wire2}" fill="none" stroke="var(--hg-wire-soft)" stroke-width="0.65"/>
      ${pineTufts}
      ${items}
    </svg>`;
  }

  if (style === "icicles") {
    const step = 46;
    const count = Math.max(7, Math.floor(w / step));
    for (let i = 0; i < count; i++) {
      const x = ((i + 0.5) / count) * w;
      const y = evalWireY(x);
      const isTall = i % 2 === 0;
      const drop = isTall ? 11.5 : 6.5;
      const by = y + drop;
      const tone = tones[i % tones.length];
      const dur = (3.2 + (i % 5) * 0.5).toFixed(2);
      const delay = ((i * 0.37) % 3.4).toFixed(2);
      const sr = isTall ? 4.2 : 2.9;
      const si = sr * 0.28;
      const starPath =
        `M ${x.toFixed(1)} ${(by - sr).toFixed(1)} ` +
        `Q ${(x + si).toFixed(1)} ${(by - si).toFixed(1)} ${(x + sr).toFixed(1)} ${by.toFixed(1)} ` +
        `Q ${(x + si).toFixed(1)} ${(by + si).toFixed(1)} ${x.toFixed(1)} ${(by + sr).toFixed(1)} ` +
        `Q ${(x - si).toFixed(1)} ${(by + si).toFixed(1)} ${(x - sr).toFixed(1)} ${by.toFixed(1)} ` +
        `Q ${(x - si).toFixed(1)} ${(by - si).toFixed(1)} ${x.toFixed(1)} ${(by - sr).toFixed(1)} Z`;

      items += `<g class="hg-bulb" style="--hg-dur:${dur}s;--hg-delay:${delay}s">
        <line x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${x.toFixed(1)}" y2="${(by - sr * 0.65).toFixed(1)}" stroke="var(--hg-wire-soft)" stroke-width="0.8"/>
        <circle cx="${x.toFixed(1)}" cy="${(y + drop * 0.42).toFixed(1)}" r="1.05" fill="var(--hg-ice)" opacity="0.72"/>
        <circle class="hg-halo" cx="${x.toFixed(1)}" cy="${by.toFixed(1)}" r="${isTall ? 9 : 6.5}" fill="${tone.glow}"/>
        <path class="hg-core" d="${starPath}" fill="${tone.fill}"/>
      </g>`;
    }

    return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" class="hg-svg" aria-hidden="true">
      ${defs}
      <path d="${wirePath}" fill="none" stroke="var(--hg-wire)" stroke-width="0.95"/>
      ${pineTufts}
      ${items}
    </svg>`;
  }

  // Default: "drops" — Refined silk glow teardrops accented with pine sprigs at crests + light pine sprigs along swags
  const step = 44;
  const count = Math.max(7, Math.floor(w / step));
  for (let i = 0; i < count; i++) {
    const x = ((i + 0.5) / count) * w;
    const y = evalWireY(x);
    const tone = tones[i % tones.length];
    const dur = (3.1 + (i % 5) * 0.48).toFixed(2);
    const delay = ((i * 0.39) % 3.1).toFixed(2);
    const cy = y + 7.2;

    const dropPath =
      `M ${(x - 1.5).toFixed(1)} ${(y + 3.2).toFixed(1)} ` +
      `C ${(x - 2.6).toFixed(1)} ${(y + 6.4).toFixed(1)} ${(x - 2.3).toFixed(1)} ${(y + 10.2).toFixed(1)} ${x.toFixed(1)} ${(y + 10.9).toFixed(1)} ` +
      `C ${(x + 2.3).toFixed(1)} ${(y + 10.2).toFixed(1)} ${(x + 2.6).toFixed(1)} ${(y + 6.4).toFixed(1)} ${(x + 1.5).toFixed(1)} ${(y + 3.2).toFixed(1)} Z`;

    items += `<g class="hg-bulb" style="--hg-dur:${dur}s;--hg-delay:${delay}s">
      <path d="M ${x.toFixed(1)} ${(y + 1).toFixed(1)} l -4.2 3.2 M ${x.toFixed(1)} ${(y + 1).toFixed(1)} l 4.2 3.2" stroke="var(--hg-pine-mid)" stroke-width="1.05" stroke-linecap="round" opacity="0.88"/>
      <rect x="${(x - 1.35).toFixed(1)}" y="${(y + 0.2).toFixed(1)}" width="2.7" height="3.1" rx="0.8" fill="var(--hg-socket)"/>
      <circle class="hg-halo" cx="${x.toFixed(1)}" cy="${cy.toFixed(1)}" r="10.5" fill="${tone.glow}"/>
      <path class="hg-core" d="${dropPath}" fill="${tone.fill}"/>
      <ellipse cx="${(x - 0.7).toFixed(1)}" cy="${(y + 6.2).toFixed(1)}" rx="0.6" ry="1.55" fill="#fff" opacity="0.72"/>
    </g>`;
  }

  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" class="hg-svg" aria-hidden="true">
    ${defs}
    <path d="${wirePath}" fill="none" stroke="var(--hg-wire)" stroke-width="1.05"/>
    ${pineTufts}
    ${items}
  </svg>`;
}

// ── 3. Floating Player Snowcap Helper (Reuses cached CSS SVG data-URIs) ─

export function createSnowcapEl(variant = "player") {
  const wrap = document.createElement("div");
  wrap.className = `holiday-snowcap is-${variant}`;
  wrap.setAttribute("aria-hidden", "true");
  return wrap;
}

// ── 4. Hero "Snowglobe + Bokeh Stage" (Branchless) Overlay ──────────────

export function createHeroHolidayStageEl() {
  const host = document.createElement("div");
  host.className = "hero-holiday-fx";
  host.setAttribute("aria-hidden", "true");

  const frostCorner = (cls) => `<svg class="hero-holiday-frost ${cls}" viewBox="0 0 112 112" width="112" height="112" aria-hidden="true">
    <defs>
      <radialGradient id="hf-${cls}" cx="0%" cy="0%" r="100%">
        <stop offset="0%" stop-color="#dcf4ff" stop-opacity="0.22"/>
        <stop offset="55%" stop-color="#bae6fd" stop-opacity="0.06"/>
        <stop offset="100%" stop-color="#bae6fd" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <path d="M 0 0 L 106 0 C 70 14, 24 54, 0 106 Z" fill="url(#hf-${cls})"/>
    <g stroke="#e0f5ff" stroke-linecap="round" fill="none" opacity="0.48">
      <g stroke-width="0.95" transform="translate(26 24)">
        <path d="M 0 -10 V 10 M -8.7 -5 L 8.7 5 M 8.7 -5 L -8.7 5"/>
        <path d="M -2.2 -7.4 L 0 -5.2 L 2.2 -7.4 M -2.2 7.4 L 0 5.2 L 2.2 7.4"/>
      </g>
      <g stroke-width="0.85" transform="translate(56 15) scale(0.68)">
        <path d="M 0 -9 V 9 M -7.8 -4.5 L 7.8 4.5 M 7.8 -4.5 L -7.8 4.5"/>
      </g>
      <g stroke-width="0.8" transform="translate(16 56) scale(0.6)">
        <path d="M 0 -9 V 9 M -7.8 -4.5 L 7.8 4.5 M 7.8 -4.5 L -7.8 4.5"/>
      </g>
    </g>
  </svg>`;

  const bokehs = [
    { cls: "is-gold", x: "9%", y: "20%", sz: 96, dur: 7.4, delay: 0 },
    { cls: "is-sakura", x: "82%", y: "18%", sz: 110, dur: 8.6, delay: 1.6 },
    { cls: "is-ice", x: "18%", y: "74%", sz: 82, dur: 6.8, delay: 0.9 },
    { cls: "is-gold", x: "78%", y: "72%", sz: 88, dur: 7.9, delay: 2.2 },
    { cls: "is-sakura", x: "52%", y: "14%", sz: 74, dur: 9.2, delay: 3.1 },
  ]
    .map(
      (b) =>
        `<span class="hero-holiday-bokeh ${b.cls}" style="left:${b.x};top:${b.y};width:${b.sz}px;height:${b.sz}px;--b-dur:${b.dur}s;--b-delay:${b.delay}s"></span>`,
    )
    .join("");

  const flakes = [
    [11, 6.2, 0.2, 3.0, false],
    [23, 7.6, 2.1, 3.8, true],
    [35, 6.8, 4.0, 2.6, false],
    [47, 8.2, 1.3, 3.2, false],
    [59, 6.5, 3.2, 4.0, true],
    [71, 7.9, 0.8, 2.8, false],
    [83, 6.9, 2.7, 3.6, true],
    [91, 8.4, 4.6, 2.4, false],
  ]
    .map(
      ([left, dur, delay, sz, isPetal]) =>
        `<span class="hero-holiday-flake${isPetal ? " is-petal" : ""}" style="left:${left}%;--f-sz:${sz}px;--f-dur:${dur}s;--f-delay:-${delay}s"></span>`,
    )
    .join("");

  host.innerHTML = frostCorner("is-left") + frostCorner("is-right") + bokehs + flakes;
  return host;
}

// ── 5. Global Ambient "Winter Sakura" Canvas + Header Garland Mount ─────

let garlandHost = null;
let garlandRestoreBtn = null;
let poppedBulbCount = 0;
let totalBulbCount = 0;
let lastGarlandKey = "";
let ambientCanvas = null;
let ambientCtx = null;
let ambientW = 0;
let ambientH = 0;
let ambientParticles = [];
let ambientRafId = null;
let ambientLastTs = 0;
let garlandResizeTimer = null;

function canRunAmbientAnimation() {
  return (
    isHolidayActive() &&
    !isPerfLite() &&
    !isReducedMotion() &&
    !document.hidden &&
    Boolean(ambientCanvas && ambientCtx && ambientW > 0 && ambientH > 0)
  );
}

function syncAmbientCanvasSize() {
  if (!ambientCanvas || !ambientCtx) return;
  const w = Math.max(1, window.innerWidth || 0);
  const h = Math.max(1, window.innerHeight || 0);
  ambientW = w;
  ambientH = h;
  // 1x CSS pixel backing store: soft ambient snow/petals stay crisp while cutting HiDPI fill-rate up to 55%
  if (ambientCanvas.width !== w || ambientCanvas.height !== h) {
    ambientCanvas.width = w;
    ambientCanvas.height = h;
  }
  ambientCtx.setTransform(1, 0, 0, 1, 0, 0);
}

function seedAmbientParticles() {
  ambientParticles = [];
  if (!isHolidayActive() || !ambientW || !ambientH) return;
  const count = ambientW < 760 ? 22 : 38;
  for (let i = 0; i < count; i++) {
    const isPetal = i % 3 === 0;
    const depth = 0.55 + Math.random() * 0.75;
    ambientParticles.push({
      x: Math.random() * ambientW,
      y: Math.random() * ambientH,
      r: (isPetal ? 3.2 + Math.random() * 2.4 : 1.4 + Math.random() * 2.1) * depth,
      vx: (0.14 + Math.random() * 0.32) * depth,
      vy: (isPetal ? 0.36 + Math.random() * 0.42 : 0.42 + Math.random() * 0.58) * depth,
      phase: Math.random() * Math.PI * 2,
      tilt: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 1.35,
      alpha: (isPetal ? 0.46 : 0.38) + Math.random() * 0.34,
      near: depth > 0.92,
      isPetal,
      isCrystal: !isPetal && i % 5 === 0,
      altTone: i % 2 === 0,
    });
  }
}

function drawNotchedSakuraPetal(ctx, r) {
  ctx.beginPath();
  ctx.moveTo(0, r * 0.9);
  ctx.bezierCurveTo(-r * 0.95, r * 0.3, -r * 0.85, -r * 0.65, -r * 0.24, -r * 0.92);
  ctx.lineTo(0, -r * 0.62);
  ctx.lineTo(r * 0.24, -r * 0.92);
  ctx.bezierCurveTo(r * 0.85, -r * 0.65, r * 0.95, r * 0.3, 0, r * 0.9);
  ctx.closePath();
  ctx.fill();
}

function drawAmbientFrame(dt) {
  if (!ambientCtx || !ambientW || !ambientH) return;
  ambientCtx.clearRect(0, 0, ambientW, ambientH);
  if (!isHolidayActive() || isPerfLite() || isReducedMotion()) return;

  const { petalFill, petalHighlight, snowFill, themeAlphaMul } = ambientPalette;
  const stepMul = dt * 60;
  const maxX = ambientW + 14;
  const maxY = ambientH + 14;

  // Step all particles first
  for (let i = 0; i < ambientParticles.length; i++) {
    const p = ambientParticles[i];
    if (dt > 0) {
      p.phase += dt * 1.15;
      p.tilt += dt * p.spin;
      p.x += (p.vx + Math.sin(p.phase) * 0.32) * stepMul;
      p.y += p.vy * stepMul;
      if (p.y > maxY) {
        p.y = -12;
        p.x = Math.random() * ambientW;
      }
      if (p.x > maxX) p.x = -12;
      else if (p.x < -14) p.x = ambientW + 12;
    }
  }

  // Pass 1: Batch round snow dots in 2 depth/alpha buckets (2 fill() calls total instead of ~22)
  ambientCtx.fillStyle = snowFill;
  for (let bucket = 0; bucket < 2; bucket++) {
    const wantNear = bucket === 1;
    ambientCtx.globalAlpha = (wantNear ? 0.64 : 0.42) * themeAlphaMul;
    ambientCtx.beginPath();
    for (let i = 0; i < ambientParticles.length; i++) {
      const p = ambientParticles[i];
      if (p.isPetal || p.isCrystal || p.near !== wantNear) continue;
      ambientCtx.moveTo(p.x + p.r, p.y);
      ambientCtx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    }
    ambientCtx.fill();
  }

  // Pass 2: Batch all 6-point snow crystals into 1 single stroke() call (zero save/restore)
  ambientCtx.globalAlpha = 0.62 * themeAlphaMul;
  ambientCtx.strokeStyle = snowFill;
  ambientCtx.lineWidth = 0.95;
  ambientCtx.beginPath();
  for (let i = 0; i < ambientParticles.length; i++) {
    const p = ambientParticles[i];
    if (!p.isCrystal) continue;
    const cr = p.r * 1.15;
    const ang = p.tilt * 0.4;
    const c0 = Math.cos(ang) * cr;
    const s0 = Math.sin(ang) * cr;
    const c1 = 0.5 * c0 - SQRT3_HALF * s0;
    const s1 = SQRT3_HALF * c0 + 0.5 * s0;
    const c2 = -0.5 * c0 - SQRT3_HALF * s0;
    const s2 = SQRT3_HALF * c0 - 0.5 * s0;
    ambientCtx.moveTo(p.x - c0, p.y - s0);
    ambientCtx.lineTo(p.x + c0, p.y + s0);
    ambientCtx.moveTo(p.x - c1, p.y - s1);
    ambientCtx.lineTo(p.x + c1, p.y + s1);
    ambientCtx.moveTo(p.x - c2, p.y - s2);
    ambientCtx.lineTo(p.x + c2, p.y + s2);
  }
  ambientCtx.stroke();

  // Pass 3: Tumbling notched sakura petals using direct setTransform (no save/restore stack push)
  for (let i = 0; i < ambientParticles.length; i++) {
    const p = ambientParticles[i];
    if (!p.isPetal) continue;
    const cos = Math.cos(p.tilt);
    const sin = Math.sin(p.tilt);
    const sy = 0.42 + 0.58 * Math.abs(Math.cos(p.phase * 0.85));
    ambientCtx.globalAlpha = p.alpha * themeAlphaMul;
    ambientCtx.fillStyle = p.altTone ? petalFill : petalHighlight;
    ambientCtx.setTransform(cos, sin, -sin * sy, cos * sy, p.x, p.y);
    drawNotchedSakuraPetal(ambientCtx, p.r);
  }
  ambientCtx.setTransform(1, 0, 0, 1, 0, 0);
  ambientCtx.globalAlpha = 1;
}

function stopAmbientLoop() {
  if (ambientRafId !== null) {
    cancelAnimationFrame(ambientRafId);
    ambientRafId = null;
  }
}

function tickAmbient(ts) {
  if (!canRunAmbientAnimation()) {
    ambientRafId = null;
    return;
  }
  const elapsedMs = ts - ambientLastTs;
  if (elapsedMs >= AMBIENT_FRAME_MS) {
    const dt = Math.min(0.06, Math.max(0.001, elapsedMs / 1000));
    ambientLastTs = ts;
    const start = performance.now();
    drawAmbientFrame(dt);
    sampleDraw("Сезонні ефекти", start);
  }
  ambientRafId = requestAnimationFrame(tickAmbient);
}

function syncAmbientState() {
  if (!ambientCanvas) return;
  const active = canRunAmbientAnimation();
  ambientCanvas.hidden = !active;
  if (active) {
    if (!ambientParticles.length) seedAmbientParticles();
    if (ambientRafId === null) {
      ambientLastTs = performance.now();
      ambientRafId = requestAnimationFrame(tickAmbient);
    }
  } else {
    stopAmbientLoop();
    if (ambientCtx && ambientW > 0 && ambientH > 0) {
      ambientCtx.clearRect(0, 0, ambientW, ambientH);
    }
  }
}

function syncGarlandRestoreBtn() {
  if (!garlandRestoreBtn) return;
  const allPopped = totalBulbCount > 0 && poppedBulbCount >= totalBulbCount;
  const show = isHolidayActive() && allPopped;
  garlandRestoreBtn.hidden = !show;
  if (show) {
    garlandRestoreBtn.title = `Усі лампочки лопнули (${poppedBulbCount}) — оновити гірлянду`;
    garlandRestoreBtn.setAttribute("aria-label", `Оновити гірлянду, усі ${poppedBulbCount} лампочок лопнуто`);
    const countEl = garlandRestoreBtn.querySelector(".hg-restore-count");
    if (countEl) countEl.textContent = String(poppedBulbCount);
  }
}

function resolveBulbColor(bulbEl) {
  const core = bulbEl.querySelector?.(".hg-core");
  const fill = core?.getAttribute?.("fill") || "";
  if (fill.includes("sakura")) return "var(--hg-sakura)";
  if (fill.includes("ice")) return "var(--hg-ice)";
  return "var(--hg-gold)";
}

function spawnBulbBurst(clientX, clientY, color) {
  if (isPerfLite() || isReducedMotion() || typeof document === "undefined") return;
  const burst = document.createElement("div");
  burst.className = "hg-burst";
  burst.setAttribute("aria-hidden", "true");
  burst.style.left = `${clientX}px`;
  burst.style.top = `${clientY}px`;
  burst.style.setProperty("--hg-spark-color", color);

  const count = 7;
  for (let i = 0; i < count; i++) {
    const spark = document.createElement("span");
    spark.className = "hg-spark";
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45;
    const dist = 14 + Math.random() * 14;
    const size = 2.6 + Math.random() * 2.2;
    spark.style.setProperty("--dx", `${(Math.cos(angle) * dist).toFixed(1)}px`);
    spark.style.setProperty("--dy", `${(Math.sin(angle) * dist + 4).toFixed(1)}px`);
    spark.style.setProperty("--sz", `${size.toFixed(1)}px`);
    burst.appendChild(spark);
  }

  document.body.appendChild(burst);
  window.setTimeout(() => burst.remove(), 460);
}

function restoreGarlandBulbs() {
  if (!garlandHost) return;
  const shattered = garlandHost.querySelectorAll(".hg-bulb.is-shattered, .hg-bulb.is-popped");
  shattered.forEach((bulb) => {
    bulb.classList.remove("is-shattered", "is-popped");
    bulb.classList.add("is-regrowing");
    window.setTimeout(() => bulb.classList.remove("is-regrowing"), 360);
  });
  poppedBulbCount = 0;
  syncGarlandRestoreBtn();
}

function renderHeaderGarland(force = false) {
  if (!garlandHost) return;
  if (!isHolidayActive()) {
    if (lastGarlandKey !== "off") {
      lastGarlandKey = "off";
      garlandHost.hidden = true;
      garlandHost.replaceChildren();
      poppedBulbCount = 0;
      totalBulbCount = 0;
      syncGarlandRestoreBtn();
    }
    return;
  }
  garlandHost.hidden = false;
  const style = getHolidayGarland();
  const width = Math.max(320, Math.round(garlandHost.getBoundingClientRect().width || window.innerWidth || 1024));
  const bucketW = Math.round(width / 16) * 16;
  const key = `${style}:${bucketW}`;
  if (!force && key === lastGarlandKey) return;
  lastGarlandKey = key;
  garlandHost.dataset.style = style;
  garlandHost.innerHTML = buildGarlandSvgMarkup(style, width);
  totalBulbCount = garlandHost.querySelectorAll(".hg-bulb").length;
  poppedBulbCount = 0;
  syncGarlandRestoreBtn();
}

export function initHolidayDecor() {
  if (initialized || typeof document === "undefined") return;
  initialized = true;
  syncCachedThemeState();

  const appEl = document.getElementById("app") || document.body;
  garlandHost = document.createElement("div");
  garlandHost.id = "holiday-garland";
  garlandHost.className = "holiday-garland-bar";
  garlandHost.setAttribute("aria-hidden", "true");
  garlandHost.addEventListener("click", (e) => {
    const bulb = e.target.closest?.(".hg-bulb");
    if (!bulb || bulb.classList.contains("is-popped") || bulb.classList.contains("is-shattered")) return;
    bulb.classList.remove("is-regrowing");
    bulb.classList.add("is-popped");
    poppedBulbCount += 1;
    syncGarlandRestoreBtn();

    const rect = bulb.querySelector?.(".hg-core")?.getBoundingClientRect?.();
    const bx = rect ? rect.left + rect.width * 0.5 : e.clientX;
    const by = rect ? rect.top + rect.height * 0.5 : e.clientY;
    spawnBulbBurst(bx, by, resolveBulbColor(bulb));

    window.setTimeout(() => {
      if (!bulb.isConnected || !bulb.classList.contains("is-popped")) return;
      bulb.classList.remove("is-popped");
      bulb.classList.add("is-shattered");
    }, 200);
  });
  appEl.appendChild(garlandHost);

  garlandRestoreBtn = document.createElement("button");
  garlandRestoreBtn.type = "button";
  garlandRestoreBtn.className = "holiday-garland-restore";
  garlandRestoreBtn.hidden = true;
  garlandRestoreBtn.innerHTML =
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 2.5v3h-3"/></svg>' +
    '<span>Оновити гірлянду</span>' +
    '<span class="hg-restore-count num">0</span>';
  garlandRestoreBtn.addEventListener("click", restoreGarlandBulbs);
  appEl.appendChild(garlandRestoreBtn);

  ambientCanvas = document.createElement("canvas");
  ambientCanvas.id = "holiday-ambient-canvas";
  ambientCanvas.className = "holiday-ambient-canvas";
  ambientCanvas.setAttribute("aria-hidden", "true");
  document.body.appendChild(ambientCanvas);
  ambientCtx = ambientCanvas.getContext("2d");

  syncAmbientCanvasSize();
  seedAmbientParticles();
  renderHeaderGarland(true);
  syncAmbientState();
  syncCountdownTimer();

  const onResize = () => {
    const prevW = ambientW;
    const prevH = ambientH;
    syncAmbientCanvasSize();
    if (isHolidayActive() && (!ambientParticles.length || Math.abs(ambientW - prevW) > 48 || Math.abs(ambientH - prevH) > 140)) {
      seedAmbientParticles();
    }
    if (garlandResizeTimer) clearTimeout(garlandResizeTimer);
    garlandResizeTimer = window.setTimeout(() => renderHeaderGarland(false), 120);
  };
  window.addEventListener("resize", onResize, { passive: true });

  document.addEventListener("visibilitychange", () => {
    syncAmbientState();
    syncCountdownTimer();
  });

  reducedMotionQuery?.addEventListener?.("change", () => {
    syncCachedThemeState();
    syncAmbientState();
  });

  colorSchemeQuery?.addEventListener?.("change", () => {
    syncCachedThemeState();
  });

  onThemeChange((info) => {
    syncCachedThemeState();
    const ch = info?.changed;
    if (!ch || ch === "holidayMode" || ch === "holidayGarland") {
      renderHeaderGarland(true);
      updateActiveCountdown();
      syncCountdownTimer();
      syncAmbientState();
    } else if (ch === "holidayTimerStyle") {
      updateActiveCountdown();
      syncCountdownTimer();
    } else if (ch === "perfMode" || ch === "scheme") {
      syncAmbientState();
    }
  });
}
