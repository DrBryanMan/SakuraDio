/** Theme (system/light/dark), WinUI 3 --hue Accent color, and Player layout management. */

const LS_SCHEME = "sakuradio:color-scheme";
const LS_HUE = "sakuradio:hue";
const LS_PLAYER_LAYOUT = "sakuradio:player-layout";
const LS_ANIME_TITLE_LANG = "sakuradio:anime-title-lang";
const LS_PERF_MODE = "sakuradio:perf-mode";
const LS_HOLIDAY_MODE = "sakuradio:holiday-mode";
const LS_HOLIDAY_GARLAND = "sakuradio:holiday-garland";
const LS_HOLIDAY_TIMER_STYLE = "sakuradio:holiday-timer-style";
const LS_HOLIDAY_TIMER_CONFIG = "sakuradio:holiday-timer-config";
const MIN_HOLIDAY_TARGET_MS = 946_684_800_000;
const MAX_HOLIDAY_TARGET_MS = 4_102_444_800_000;

export const PLAYER_LAYOUTS = Object.freeze(["floating", "docked"]);
export const ANIME_TITLE_LANGS = Object.freeze(["en", "ja"]);
export const PERF_MODES = Object.freeze(["standard", "lite"]);
export const HOLIDAY_MODES = Object.freeze(["on", "off"]);
export const HOLIDAY_GARLANDS = Object.freeze([
  { id: "drops", label: "Хвоя та краплі" },
  { id: "pine", label: "Суцільна хвоя" },
  { id: "aurora", label: "Хвоя та роса" },
  { id: "icicles", label: "Хвоя та зірки" },
]);
const HOLIDAY_GARLAND_SET = new Set(HOLIDAY_GARLANDS.map((g) => g.id));
export const HOLIDAY_TIMER_STYLES = Object.freeze([
  { id: "bridge", label: "Міст років", desc: "Безрамковий Mica-міст із прогрес-рейкою та світловою точкою" },
  { id: "classic", label: "Стандартний", desc: "Акрилова Fluent-панель із чотирма моноширинними комірками" },
  { id: "divergence", label: "Врата Штейна", desc: "Газорозрядні Nixie-лампи ІН-14 із пасхалкою Reading Steiner" },
]);
const HOLIDAY_TIMER_STYLE_SET = new Set(HOLIDAY_TIMER_STYLES.map((s) => s.id));

export const HOLIDAY_TIMER_PRESETS = Object.freeze([
  {
    id: "new_year",
    iconName: "star",
    label: "Новий рік",
    desc: "1 січня 00:00 · прогрес усього року, привітання 1–7 січня",
    kind: "annual",
    month: 0,
    day: 1,
    celebrateDays: 7,
    defaultLabel: null,
    eyebrow: null,
    goalPhrase: null,
    defaultGreeting: null,
  },
  {
    id: "christmas",
    iconName: "gift",
    label: "Різдво",
    desc: "25 грудня 00:00 · святкове привітання 25–26 грудня",
    kind: "annual",
    month: 11,
    day: 25,
    celebrateDays: 2,
    defaultLabel: "Різдво",
    eyebrow: "ДО РІЗДВА",
    goalPhrase: "Різдва",
    defaultGreeting: "З Різдвом Христовим!",
  },
  {
    id: "st_nicholas",
    iconName: "winter",
    label: "Святого Миколая",
    desc: "6 грудня 00:00 · зимове привітання до дня Миколая",
    kind: "annual",
    month: 11,
    day: 6,
    celebrateDays: 1,
    defaultLabel: "Миколая",
    eyebrow: "ДО МИКОЛАЯ",
    goalPhrase: "Дня Святого Миколая",
    defaultGreeting: "З Днем Святого Миколая!",
  },
  {
    id: "spring_sakura",
    iconName: "sakura",
    label: "Весна і Сакура",
    desc: "1 березня 00:00 · відлік до початку весни та цвітіння сакури",
    kind: "annual",
    month: 2,
    day: 1,
    celebrateDays: 3,
    defaultLabel: "Весна",
    eyebrow: "ДО ВЕСНИ",
    goalPhrase: "Весни",
    defaultGreeting: "З весною та цвітінням сакури!",
  },
  {
    id: "halloween",
    iconName: "flame",
    label: "Гелловін",
    desc: "31 жовтня 00:00 · тематичний осінній відлік",
    kind: "annual",
    month: 9,
    day: 31,
    celebrateDays: 1,
    defaultLabel: "Гелловін",
    eyebrow: "ДО ГЕЛЛОВІНУ",
    goalPhrase: "Гелловіну",
    defaultGreeting: "Щасливого Гелловіну!",
  },
  {
    id: "custom",
    iconName: "target",
    label: "Власна подія",
    desc: "Довільна дата, час, назва цілі та текст привітання",
    kind: "custom",
    defaultLabel: null,
    eyebrow: null,
    goalPhrase: null,
    defaultGreeting: null,
  },
]);
const HOLIDAY_TIMER_PRESET_MAP = new Map(HOLIDAY_TIMER_PRESETS.map((p) => [p.id, p]));
export const HOLIDAY_TIMER_ANNUAL_PRESET_IDS = Object.freeze(
  HOLIDAY_TIMER_PRESETS.filter((p) => p.kind === "annual").map((p) => p.id),
);
const HOLIDAY_TIMER_ANNUAL_SET = new Set(HOLIDAY_TIMER_ANNUAL_PRESET_IDS);
export const HOLIDAY_TIMER_LEAD_OPTIONS = Object.freeze([3, 7, 14, 30]);

export const DEFAULT_HOLIDAY_TIMER_CONFIG = Object.freeze({
  enabled: true,
  style: "bridge",
  preset: "new_year",
  targetAt: null,
  startedAt: null,
  targetLabel: null,
  celebrationText: null,
  autoSchedule: true,
  autoLeadDays: 7,
  autoPresets: HOLIDAY_TIMER_ANNUAL_PRESET_IDS,
});

export const DEFAULT_ACCENT_HUE = "355";

export const ACCENT_PRESETS = [
  { hue: "355", label: "Сакура" },
  { hue: "245", label: "Windows Blue" },
  { hue: "290", label: "Ірис" },
  { hue: "160", label: "Нефрит" },
  { hue: "50", label: "Бурштин" },
];

const PRESET_HUE_SET = new Set(ACCENT_PRESETS.map((p) => p.hue));
let customAccentAllowed = true;

export function normalizeAccentHue(hue) {
  const num = Number(hue);
  if (!Number.isFinite(num)) return DEFAULT_ACCENT_HUE;
  return String(((Math.round(num) % 360) + 360) % 360);
}

export function isPresetAccentHue(hue) {
  return PRESET_HUE_SET.has(normalizeAccentHue(hue));
}

function srgbChannelToLinear(c) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToSrgbChannel(v) {
  const clamped = Math.min(1, Math.max(0, v));
  const s = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

/**
 * Convert a #rrggbb hex color to an OKLCH hue angle (0-359 string).
 * Returns null for achromatic (gray/white/black) colors where hue is undefined.
 */
export function hexToOklchHue(hex) {
  const clean = String(hex || "").trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  const r = srgbChannelToLinear(parseInt(clean.slice(0, 2), 16));
  const g = srgbChannelToLinear(parseInt(clean.slice(2, 4), 16));
  const b = srgbChannelToLinear(parseInt(clean.slice(4, 6), 16));

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const bLab = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const chroma = Math.hypot(a, bLab);
  if (chroma < 0.004) return null;

  const deg = (Math.atan2(bLab, a) * 180) / Math.PI;
  return normalizeAccentHue(deg);
}

/**
 * Convert an OKLCH hue angle (0-359) to a representative vivid #rrggbb sRGB hex color
 * for syncing native color inputs and previews.
 */
export function oklchHueToHex(hue, L = 0.62, C = 0.16) {
  const rad = (Number(normalizeAccentHue(hue)) * Math.PI) / 180;
  const a = C * Math.cos(rad);
  const b = C * Math.sin(rad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;

  const toHex = (n) => linearToSrgbChannel(n).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(bl)}`;
}

const listeners = new Set();

function notify(changed = null) {
  const info = {
    scheme: getColorScheme(),
    hue: getAccentHue(),
    playerLayout: getPlayerLayout(),
    animeTitleLang: getAnimeTitleLang(),
    perfMode: getPerfMode(),
    holidayMode: getHolidayMode(),
    holidayGarland: getHolidayGarland(),
    holidayTimerStyle: getHolidayTimerStyle(),
    changed,
  };
  listeners.forEach((fn) => fn(info));
}

export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function normalizePlayerLayout(layout) {
  return layout === "docked" ? "docked" : "floating";
}

export function getPlayerLayout() {
  try {
    return normalizePlayerLayout(localStorage.getItem(LS_PLAYER_LAYOUT));
  } catch {
    return "floating";
  }
}

export function applyPlayerLayout(layout, { silent = false } = {}) {
  const safe = normalizePlayerLayout(layout);
  const prev = getPlayerLayout();
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.dataset.playerLayout = safe;
  }
  try {
    if (safe === "docked") {
      localStorage.setItem(LS_PLAYER_LAYOUT, safe);
    } else {
      localStorage.removeItem(LS_PLAYER_LAYOUT);
    }
  } catch {}
  if (!silent && prev !== safe) notify("playerLayout");
  return safe;
}

export function normalizeAnimeTitleLang(lang) {
  return lang === "ja" ? "ja" : "en";
}

export function getAnimeTitleLang() {
  try {
    return normalizeAnimeTitleLang(localStorage.getItem(LS_ANIME_TITLE_LANG));
  } catch {
    return "en";
  }
}

export function applyAnimeTitleLang(lang, { silent = false } = {}) {
  const safe = normalizeAnimeTitleLang(lang);
  const prev = getAnimeTitleLang();
  try {
    if (safe === "ja") {
      localStorage.setItem(LS_ANIME_TITLE_LANG, safe);
    } else {
      localStorage.removeItem(LS_ANIME_TITLE_LANG);
    }
  } catch {}
  if (!silent && prev !== safe) notify("animeTitleLang");
  return safe;
}

export function normalizePerfMode(mode) {
  return mode === "lite" ? "lite" : "standard";
}

/**
 * Heuristic for weak hardware (old Pentium/Celeron, <= 2 logical cores or <= 2 GB RAM).
 * Used only as the default when the user has never picked a performance mode.
 */
export function detectLowEndDevice(nav = typeof navigator !== "undefined" ? navigator : null) {
  try {
    if (!nav) return false;
    const cores = Number(nav.hardwareConcurrency) || 0;
    const mem = Number(nav.deviceMemory) || 0;
    return (cores > 0 && cores <= 2) || (mem > 0 && mem <= 2);
  } catch {
    return false;
  }
}

/** Explicit choice ("lite" | "standard") wins; with no stored choice, weak devices default to "lite". */
export function getPerfPreference() {
  try {
    const stored = localStorage.getItem(LS_PERF_MODE);
    if (stored === "lite" || stored === "standard") return stored;
  } catch {}
  return "auto";
}

export function getPerfMode() {
  const pref = getPerfPreference();
  return pref === "auto" ? (detectLowEndDevice() ? "lite" : "standard") : pref;
}

export function reduceBlur(nav = typeof navigator !== "undefined" ? navigator : null) {
  const cores = Number(nav?.hardwareConcurrency);
  const memory = Number(nav?.deviceMemory);
  return (cores > 0 && cores <= 4) || (memory > 0 && memory <= 4);
}

export function applyPerfMode(mode, { silent = false, persist = true } = {}) {
  const prev = getPerfPreference();
  const pref = mode === "auto" ? "auto" : normalizePerfMode(mode);
  if (persist) {
    try {
      if (pref === "auto") localStorage.removeItem(LS_PERF_MODE);
      else localStorage.setItem(LS_PERF_MODE, pref);
    } catch {}
  }
  const safe = pref === "auto" ? (detectLowEndDevice() ? "lite" : "standard") : pref;
  if (typeof document !== "undefined" && document.documentElement) {
    const data = document.documentElement.dataset;
    if (pref === "auto" && safe !== "lite" && reduceBlur()) data.blur = "reduced";
    else delete data.blur;
    if (safe === "lite") {
      document.documentElement.dataset.perf = "lite";
    } else {
      delete document.documentElement.dataset.perf;
    }
  }
  if (!silent && prev !== pref) notify("perfMode");
  return safe;
}

export function normalizeHolidayMode(mode) {
  return mode === "off" ? "off" : "on";
}

export function getHolidayMode() {
  try {
    return normalizeHolidayMode(localStorage.getItem(LS_HOLIDAY_MODE));
  } catch {
    return "on";
  }
}

export function applyHolidayMode(mode, { silent = false } = {}) {
  const safe = normalizeHolidayMode(mode);
  const prev = getHolidayMode();
  if (typeof document !== "undefined" && document.documentElement) {
    if (safe === "on") {
      document.documentElement.dataset.holiday = "on";
    } else {
      delete document.documentElement.dataset.holiday;
    }
  }
  try {
    if (safe === "off") {
      localStorage.setItem(LS_HOLIDAY_MODE, "off");
    } else {
      localStorage.removeItem(LS_HOLIDAY_MODE);
    }
  } catch {}
  if (!silent && prev !== safe) notify("holidayMode");
  return safe;
}

export function toggleQuickHolidayMode() {
  const next = getHolidayMode() === "on" ? "off" : "on";
  return applyHolidayMode(next);
}

export function normalizeHolidayGarland(style) {
  return HOLIDAY_GARLAND_SET.has(style) ? style : "drops";
}

export function getHolidayGarland() {
  try {
    return normalizeHolidayGarland(localStorage.getItem(LS_HOLIDAY_GARLAND));
  } catch {
    return "drops";
  }
}

export function applyHolidayGarland(style, { silent = false } = {}) {
  const safe = normalizeHolidayGarland(style);
  const prev = getHolidayGarland();
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.dataset.holidayGarland = safe;
  }
  try {
    if (safe !== "drops") {
      localStorage.setItem(LS_HOLIDAY_GARLAND, safe);
    } else {
      localStorage.removeItem(LS_HOLIDAY_GARLAND);
    }
  } catch {}
  if (!silent && prev !== safe) notify("holidayGarland");
  return safe;
}

export function normalizeHolidayTimerStyle(style) {
  return HOLIDAY_TIMER_STYLE_SET.has(style) ? style : "bridge";
}

export function getHolidayTimerStyleMeta(style) {
  const safe = normalizeHolidayTimerStyle(style);
  return HOLIDAY_TIMER_STYLES.find((s) => s.id === safe) || HOLIDAY_TIMER_STYLES[0];
}

export function normalizeHolidayTimerPreset(preset) {
  return HOLIDAY_TIMER_PRESET_MAP.has(preset) ? preset : "new_year";
}

export function getHolidayTimerPresetMeta(preset) {
  return HOLIDAY_TIMER_PRESET_MAP.get(normalizeHolidayTimerPreset(preset)) || HOLIDAY_TIMER_PRESETS[0];
}

function normalizeEpochMs(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return null;
  const ms = Math.trunc(num);
  return ms >= MIN_HOLIDAY_TARGET_MS && ms <= MAX_HOLIDAY_TARGET_MS ? ms : null;
}

function normalizeOptionalText(val, maxLen) {
  if (typeof val !== "string") return null;
  const cleaned = val.trim().slice(0, maxLen);
  return cleaned || null;
}

function normalizeAutoLeadDays(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 7;
  return Math.max(1, Math.min(30, Math.round(num)));
}

function normalizeAutoPresets(val) {
  if (!Array.isArray(val)) return [...HOLIDAY_TIMER_ANNUAL_PRESET_IDS];
  const out = [];
  for (const item of val) {
    if (HOLIDAY_TIMER_ANNUAL_SET.has(item) && !out.includes(item)) out.push(item);
  }
  return out;
}

function sameStringList(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function normalizeHolidayTimerConfig(raw, fallbackStyle = "bridge") {
  const obj = raw && typeof raw === "object" ? raw : {};
  const enabled = typeof obj.enabled === "boolean" ? obj.enabled : true;
  const style = normalizeHolidayTimerStyle(obj.style ?? fallbackStyle);
  const targetAt = normalizeEpochMs(obj.targetAt);
  const startedAt = targetAt !== null ? normalizeEpochMs(obj.startedAt) : null;
  const inferredPreset = targetAt !== null ? "custom" : "new_year";
  const preset = normalizeHolidayTimerPreset(obj.preset ?? inferredPreset);
  const targetLabel = normalizeOptionalText(obj.targetLabel, 32);
  const celebrationText = normalizeOptionalText(obj.celebrationText, 48);
  const autoSchedule = typeof obj.autoSchedule === "boolean" ? obj.autoSchedule : true;
  const autoLeadDays = normalizeAutoLeadDays(obj.autoLeadDays);
  const autoPresets = normalizeAutoPresets(obj.autoPresets);
  return {
    enabled,
    style,
    preset,
    targetAt,
    startedAt,
    targetLabel,
    celebrationText,
    autoSchedule,
    autoLeadDays,
    autoPresets,
  };
}

export function getHolidayTimerStyle() {
  try {
    return normalizeHolidayTimerStyle(localStorage.getItem(LS_HOLIDAY_TIMER_STYLE));
  } catch {
    return "bridge";
  }
}

export function getHolidayTimerConfig() {
  const style = getHolidayTimerStyle();
  try {
    const raw = localStorage.getItem(LS_HOLIDAY_TIMER_CONFIG);
    if (!raw) {
      return { ...DEFAULT_HOLIDAY_TIMER_CONFIG, autoPresets: [...HOLIDAY_TIMER_ANNUAL_PRESET_IDS], style };
    }
    const parsed = JSON.parse(raw);
    return normalizeHolidayTimerConfig({ ...parsed, style }, style);
  } catch {
    return { ...DEFAULT_HOLIDAY_TIMER_CONFIG, autoPresets: [...HOLIDAY_TIMER_ANNUAL_PRESET_IDS], style };
  }
}

export function applyHolidayTimerStyle(style, { silent = false } = {}) {
  const safe = normalizeHolidayTimerStyle(style);
  const prev = getHolidayTimerStyle();
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.dataset.holidayTimer = safe;
  }
  try {
    if (safe !== "bridge") {
      localStorage.setItem(LS_HOLIDAY_TIMER_STYLE, safe);
    } else {
      localStorage.removeItem(LS_HOLIDAY_TIMER_STYLE);
    }
  } catch {}
  if (!silent && prev !== safe) notify("holidayTimerStyle");
  return safe;
}

export function applyHolidayTimerConfig(cfg, { silent = false } = {}) {
  const prev = getHolidayTimerConfig();
  const next = normalizeHolidayTimerConfig(cfg, prev.style);
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.dataset.holidayTimer = next.style;
    document.documentElement.dataset.holidayTimerEnabled = !next.enabled && !next.autoSchedule ? "off" : "on";
  }
  try {
    if (next.style !== "bridge") {
      localStorage.setItem(LS_HOLIDAY_TIMER_STYLE, next.style);
    } else {
      localStorage.removeItem(LS_HOLIDAY_TIMER_STYLE);
    }
    const isDefaultAutoPresets = sameStringList(next.autoPresets, HOLIDAY_TIMER_ANNUAL_PRESET_IDS);
    const hasCustom =
      next.enabled !== true ||
      next.preset !== "new_year" ||
      next.targetAt !== null ||
      next.startedAt !== null ||
      next.targetLabel !== null ||
      next.celebrationText !== null ||
      next.autoSchedule !== true ||
      next.autoLeadDays !== 7 ||
      !isDefaultAutoPresets;
    if (hasCustom) {
      localStorage.setItem(
        LS_HOLIDAY_TIMER_CONFIG,
        JSON.stringify({
          enabled: next.enabled,
          preset: next.preset,
          targetAt: next.targetAt,
          startedAt: next.startedAt,
          targetLabel: next.targetLabel,
          celebrationText: next.celebrationText,
          autoSchedule: next.autoSchedule,
          autoLeadDays: next.autoLeadDays,
          autoPresets: next.autoPresets,
        }),
      );
    } else {
      localStorage.removeItem(LS_HOLIDAY_TIMER_CONFIG);
    }
  } catch {}
  const changed =
    prev.enabled !== next.enabled ||
    prev.style !== next.style ||
    prev.preset !== next.preset ||
    prev.targetAt !== next.targetAt ||
    prev.startedAt !== next.startedAt ||
    prev.targetLabel !== next.targetLabel ||
    prev.celebrationText !== next.celebrationText ||
    prev.autoSchedule !== next.autoSchedule ||
    prev.autoLeadDays !== next.autoLeadDays ||
    !sameStringList(prev.autoPresets, next.autoPresets);
  if (!silent && changed) notify("holidayTimerStyle");
  return next;
}

export function getColorScheme() {
  try {
    const val = localStorage.getItem(LS_SCHEME);
    if (val === "light" || val === "dark") return val;
  } catch {}
  return "system";
}

export function getEffectiveScheme() {
  const stored = getColorScheme();
  if (stored === "light" || stored === "dark") return stored;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyColorScheme(scheme, { silent = false } = {}) {
  const next = scheme === "light" || scheme === "dark" ? scheme : "system";
  const prev = getColorScheme();
  const meta = typeof document !== "undefined" ? document.querySelector('meta[name="color-scheme"]') : null;
  if (meta) meta.content = next === "system" ? "light dark" : next;
  try {
    if (next === "light" || next === "dark") {
      localStorage.setItem(LS_SCHEME, next);
    } else {
      localStorage.removeItem(LS_SCHEME);
    }
  } catch {}
  if (!silent && prev !== next) notify("scheme");
}

export function toggleQuickColorScheme() {
  const currentRendered = getEffectiveScheme();
  const target = currentRendered === "dark" ? "light" : "dark";
  const systemScheme = window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  if (target === systemScheme) {
    applyColorScheme("system");
  } else {
    applyColorScheme(target);
  }
}

export function getAccentHue({ allowCustom = customAccentAllowed } = {}) {
  try {
    const val = localStorage.getItem(LS_HUE);
    if (val !== null && val !== "" && /^\d{1,3}$/.test(val)) {
      const normalized = normalizeAccentHue(val);
      if (allowCustom || isPresetAccentHue(normalized)) {
        return normalized;
      }
      return DEFAULT_ACCENT_HUE;
    }
  } catch {}
  return DEFAULT_ACCENT_HUE;
}

export function applyAccentHue(hue, { silent = false, allowCustom = customAccentAllowed } = {}) {
  const normalized = normalizeAccentHue(hue);
  if (!allowCustom && !isPresetAccentHue(normalized)) {
    return false;
  }
  const prev = getAccentHue({ allowCustom });
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.style.setProperty("--hue", normalized);
  }
  try {
    localStorage.setItem(LS_HUE, normalized);
  } catch {}
  if (!silent && prev !== normalized) notify("hue");
  return true;
}

export function enforceAccentHueAccess(allowCustom) {
  const nextAllowed = Boolean(allowCustom);
  const prevEffective = getAccentHue({ allowCustom: customAccentAllowed });
  customAccentAllowed = nextAllowed;
  const nextEffective = getAccentHue({ allowCustom: nextAllowed });
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.style.setProperty("--hue", nextEffective);
  }
  if (prevEffective !== nextEffective) {
    notify("hue");
  }
  return nextEffective;
}

export function initThemeSync() {
  applyColorScheme(getColorScheme(), { silent: true });
  applyAccentHue(getAccentHue(), { silent: true });
  applyPlayerLayout(getPlayerLayout(), { silent: true });
  applyPerfMode(getPerfPreference(), { silent: true, persist: false });
  applyHolidayMode(getHolidayMode(), { silent: true });
  applyHolidayGarland(getHolidayGarland(), { silent: true });
  applyHolidayTimerConfig(getHolidayTimerConfig(), { silent: true });

  window.addEventListener("storage", (e) => {
    if (e.key === LS_SCHEME) {
      const meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.content = e.newValue === "light" || e.newValue === "dark" ? e.newValue : "light dark";
      notify("scheme");
    } else if (e.key === LS_HUE) {
      document.documentElement.style.setProperty("--hue", getAccentHue());
      notify("hue");
    } else if (e.key === LS_PLAYER_LAYOUT) {
      document.documentElement.dataset.playerLayout = normalizePlayerLayout(e.newValue);
      notify("playerLayout");
    } else if (e.key === LS_ANIME_TITLE_LANG) {
      notify("animeTitleLang");
    } else if (e.key === LS_PERF_MODE) {
      applyPerfMode(getPerfPreference(), { silent: true, persist: false });
      notify("perfMode");
    } else if (e.key === LS_HOLIDAY_MODE) {
      const next = normalizeHolidayMode(e.newValue);
      if (next === "on") document.documentElement.dataset.holiday = "on";
      else delete document.documentElement.dataset.holiday;
      notify("holidayMode");
    } else if (e.key === LS_HOLIDAY_GARLAND) {
      document.documentElement.dataset.holidayGarland = normalizeHolidayGarland(e.newValue);
      notify("holidayGarland");
    } else if (e.key === LS_HOLIDAY_TIMER_STYLE) {
      document.documentElement.dataset.holidayTimer = normalizeHolidayTimerStyle(e.newValue);
      notify("holidayTimerStyle");
    } else if (e.key === LS_HOLIDAY_TIMER_CONFIG) {
      const cfg = getHolidayTimerConfig();
      document.documentElement.dataset.holidayTimerEnabled = !cfg.enabled && !cfg.autoSchedule ? "off" : "on";
      notify("holidayTimerStyle");
    }
  });
}
