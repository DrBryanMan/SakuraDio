/** Theme (system/light/dark), WinUI 3 --hue Accent color, and Player layout management. */

const LS_SCHEME = "sakuradio:color-scheme";
const LS_HUE = "sakuradio:hue";
const LS_PLAYER_LAYOUT = "sakuradio:player-layout";
const LS_ANIME_TITLE_LANG = "sakuradio:anime-title-lang";
const LS_PERF_MODE = "sakuradio:perf-mode";

export const PLAYER_LAYOUTS = Object.freeze(["floating", "docked"]);
export const ANIME_TITLE_LANGS = Object.freeze(["en", "ja"]);
export const PERF_MODES = Object.freeze(["standard", "lite"]);

export const ACCENT_PRESETS = [
  { hue: "355", label: "Сакура" },
  { hue: "245", label: "Windows Blue" },
  { hue: "290", label: "Ірис" },
  { hue: "160", label: "Нефрит" },
  { hue: "50", label: "Бурштин" },
];

const listeners = new Set();

function notify(changed = null) {
  const info = {
    scheme: getColorScheme(),
    hue: getAccentHue(),
    playerLayout: getPlayerLayout(),
    animeTitleLang: getAnimeTitleLang(),
    perfMode: getPerfMode(),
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

export function getPerfMode() {
  try {
    return normalizePerfMode(localStorage.getItem(LS_PERF_MODE));
  } catch {
    return "standard";
  }
}

export function applyPerfMode(mode, { silent = false } = {}) {
  const safe = normalizePerfMode(mode);
  const prev = getPerfMode();
  if (typeof document !== "undefined" && document.documentElement) {
    if (safe === "lite") {
      document.documentElement.dataset.perf = "lite";
    } else {
      delete document.documentElement.dataset.perf;
    }
  }
  try {
    if (safe === "lite") {
      localStorage.setItem(LS_PERF_MODE, safe);
    } else {
      localStorage.removeItem(LS_PERF_MODE);
    }
  } catch {}
  if (!silent && prev !== safe) notify("perfMode");
  return safe;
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

export function getAccentHue() {
  try {
    const val = localStorage.getItem(LS_HUE);
    if (val && /^\d{1,3}$/.test(val)) return val;
  } catch {}
  return "355";
}

export function applyAccentHue(hue, { silent = false } = {}) {
  const safe = /^\d{1,3}$/.test(String(hue)) ? String(hue) : "355";
  const prev = getAccentHue();
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.style.setProperty("--hue", safe);
  }
  try {
    localStorage.setItem(LS_HUE, safe);
  } catch {}
  if (!silent && prev !== safe) notify("hue");
}

export function initThemeSync() {
  applyColorScheme(getColorScheme(), { silent: true });
  applyAccentHue(getAccentHue(), { silent: true });
  applyPlayerLayout(getPlayerLayout(), { silent: true });
  applyPerfMode(getPerfMode(), { silent: true });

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
      const next = normalizePerfMode(e.newValue);
      if (next === "lite") document.documentElement.dataset.perf = "lite";
      else delete document.documentElement.dataset.perf;
      notify("perfMode");
    }
  });
}
