/** Dedicated Share / Widgets & External Stream view (/share). */

import { h, icon } from "../core/dom.js";
import { getApiBaseUrl } from "../core/config.js";
import { ACCENT_PRESETS, getAccentHue, getEffectiveScheme } from "../core/theme.js";
import { showToast } from "../components/toast.js";

function createSvgNode(svgMarkup, className = "") {
  const wrap = document.createElement("span");
  wrap.className = className;
  wrap.setAttribute("aria-hidden", "true");
  wrap.innerHTML = svgMarkup;
  return wrap;
}

const WIDGET_SCHEMATICS = {
  compact: `<svg viewBox="0 0 180 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="6" y="14" width="168" height="36" rx="8" fill="currentColor" fill-opacity="0.06" stroke="currentColor" stroke-opacity="0.16"/>
    <rect x="14" y="21" width="20" height="20" rx="5" fill="var(--accent)" fill-opacity="0.35"/>
    <rect x="40" y="21" width="18" height="5" rx="2.5" fill="var(--accent)" fill-opacity="0.8"/>
    <rect x="40" y="29" width="66" height="5" rx="2.5" fill="currentColor" fill-opacity="0.55"/>
    <rect x="40" y="37" width="46" height="3.5" rx="1.75" fill="currentColor" fill-opacity="0.25"/>
    <circle cx="157" cy="31" r="8.5" fill="var(--accent)"/>
    <path d="M155 27.8 L160.2 31 L155 34.2 Z" fill="var(--on-accent)"/>
    <rect x="7" y="47" width="166" height="2.5" rx="1.25" fill="currentColor" fill-opacity="0.12"/>
    <rect x="7" y="47" width="84" height="2.5" rx="1.25" fill="var(--accent)"/>
  </svg>`,
  card: `<svg viewBox="0 0 180 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="18" y="4" width="144" height="56" rx="9" fill="currentColor" fill-opacity="0.06" stroke="currentColor" stroke-opacity="0.16"/>
    <rect x="27" y="10" width="22" height="5" rx="2.5" fill="var(--accent)" fill-opacity="0.75"/>
    <rect x="128" y="10.5" width="24" height="4" rx="2" fill="var(--accent)" fill-opacity="0.45"/>
    <rect x="27" y="20" width="24" height="24" rx="6" fill="var(--accent)" fill-opacity="0.35"/>
    <rect x="57" y="22" width="54" height="5.5" rx="2.75" fill="currentColor" fill-opacity="0.6"/>
    <rect x="57" y="30.5" width="38" height="4" rx="2" fill="currentColor" fill-opacity="0.32"/>
    <rect x="57" y="37.5" width="46" height="3.5" rx="1.75" fill="currentColor" fill-opacity="0.2"/>
    <circle cx="143" cy="32" r="9.5" fill="var(--accent)"/>
    <path d="M140.8 28.4 L146.6 32 L140.8 35.6 Z" fill="var(--on-accent)"/>
    <rect x="27" y="51" width="126" height="3" rx="1.5" fill="currentColor" fill-opacity="0.14"/>
    <rect x="27" y="51" width="66" height="3" rx="1.5" fill="var(--accent)"/>
  </svg>`,
  full: `<svg viewBox="0 0 180 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="22" y="2" width="136" height="60" rx="8" fill="currentColor" fill-opacity="0.06" stroke="currentColor" stroke-opacity="0.16"/>
    <rect x="30" y="8" width="18" height="18" rx="4.5" fill="var(--accent)" fill-opacity="0.38"/>
    <rect x="53" y="9" width="18" height="4" rx="2" fill="var(--accent)" fill-opacity="0.75"/>
    <rect x="53" y="15.5" width="54" height="4.5" rx="2" fill="currentColor" fill-opacity="0.58"/>
    <rect x="53" y="22" width="38" height="3" rx="1.5" fill="currentColor" fill-opacity="0.26"/>
    <circle cx="141" cy="17" r="7.5" fill="var(--accent)"/>
    <path d="M139.2 14.3 L143.8 17 L139.2 19.7 Z" fill="var(--on-accent)"/>
    <rect x="30" y="30" width="120" height="2" rx="1" fill="currentColor" fill-opacity="0.14"/>
    <rect x="30" y="30" width="52" height="2" rx="1" fill="var(--accent)"/>
    <rect x="30" y="36" width="120" height="9" rx="3.5" fill="currentColor" fill-opacity="0.08"/>
    <rect x="35" y="39" width="56" height="3" rx="1.5" fill="currentColor" fill-opacity="0.45"/>
    <rect x="132" y="38.5" width="13" height="4" rx="2" fill="var(--accent)" fill-opacity="0.45"/>
    <rect x="30" y="48" width="120" height="9" rx="3.5" fill="currentColor" fill-opacity="0.06"/>
    <rect x="35" y="51" width="46" height="3" rx="1.5" fill="currentColor" fill-opacity="0.35"/>
    <rect x="132" y="50.5" width="13" height="4" rx="2" fill="var(--accent)" fill-opacity="0.35"/>
  </svg>`,
  badge: `<svg viewBox="0 0 180 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="14" y="17" width="152" height="30" rx="15" fill="currentColor" fill-opacity="0.07" stroke="currentColor" stroke-opacity="0.18"/>
    <circle cx="29" cy="32" r="10" fill="var(--accent)" fill-opacity="0.35" stroke="var(--accent)" stroke-width="1.5"/>
    <rect x="46" y="25.5" width="68" height="5" rx="2.5" fill="currentColor" fill-opacity="0.6"/>
    <rect x="46" y="33.5" width="48" height="3.5" rx="1.75" fill="currentColor" fill-opacity="0.28"/>
    <rect x="136" y="30" width="3" height="9" rx="1.5" fill="var(--accent)"/>
    <rect x="141.5" y="24" width="3" height="15" rx="1.5" fill="var(--accent)"/>
    <rect x="147" y="27" width="3" height="12" rx="1.5" fill="var(--accent)"/>
    <rect x="152.5" y="32" width="3" height="7" rx="1.5" fill="var(--accent)"/>
  </svg>`,
  poster: `<svg viewBox="0 0 180 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="64" y="2" width="52" height="60" rx="7" fill="currentColor" fill-opacity="0.06" stroke="currentColor" stroke-opacity="0.18"/>
    <rect x="65" y="3" width="50" height="35" rx="6" fill="var(--accent)" fill-opacity="0.28"/>
    <rect x="69" y="7" width="16" height="4.5" rx="2.25" fill="currentColor" fill-opacity="0.55"/>
    <circle cx="107" cy="30" r="6" fill="var(--accent)"/>
    <path d="M105.6 27.8 L109.2 30 L105.6 32.2 Z" fill="var(--on-accent)"/>
    <rect x="69" y="42" width="34" height="4" rx="2" fill="currentColor" fill-opacity="0.6"/>
    <rect x="69" y="48.5" width="24" height="3" rx="1.5" fill="currentColor" fill-opacity="0.28"/>
    <rect x="69" y="55" width="42" height="2" rx="1" fill="currentColor" fill-opacity="0.14"/>
    <rect x="69" y="55" width="22" height="2" rx="1" fill="var(--accent)"/>
  </svg>`,
  vinyl: `<svg viewBox="0 0 180 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="38" y="13" width="128" height="38" rx="9" fill="currentColor" fill-opacity="0.06" stroke="currentColor" stroke-opacity="0.18"/>
    <circle cx="38" cy="32" r="20" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-opacity="0.3" stroke-width="1.5"/>
    <circle cx="38" cy="32" r="9" fill="var(--accent)" fill-opacity="0.55"/>
    <circle cx="38" cy="32" r="2.5" fill="currentColor" fill-opacity="0.8"/>
    <rect x="66" y="19" width="24" height="4.5" rx="2.25" fill="var(--accent)" fill-opacity="0.75"/>
    <rect x="66" y="27" width="66" height="5" rx="2.5" fill="currentColor" fill-opacity="0.6"/>
    <rect x="66" y="35" width="46" height="3.5" rx="1.75" fill="currentColor" fill-opacity="0.28"/>
    <rect x="66" y="43" width="90" height="2.5" rx="1.25" fill="currentColor" fill-opacity="0.14"/>
    <rect x="66" y="43" width="48" height="2.5" rx="1.25" fill="var(--accent)"/>
  </svg>`,
  banner: `<svg viewBox="0 0 180 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="4" y="12" width="172" height="40" rx="8" fill="currentColor" fill-opacity="0.06" stroke="currentColor" stroke-opacity="0.18"/>
    <rect x="11" y="18" width="24" height="24" rx="5" fill="var(--accent)" fill-opacity="0.35"/>
    <rect x="41" y="19" width="24" height="4.5" rx="2.25" fill="var(--accent)" fill-opacity="0.78"/>
    <rect x="41" y="26.5" width="48" height="5" rx="2.5" fill="currentColor" fill-opacity="0.6"/>
    <rect x="41" y="34.5" width="36" height="3.5" rx="1.75" fill="currentColor" fill-opacity="0.26"/>
    <rect x="96" y="18" width="38" height="24" rx="5" fill="currentColor" fill-opacity="0.08"/>
    <rect x="101" y="23" width="22" height="3.5" rx="1.75" fill="currentColor" fill-opacity="0.48"/>
    <rect x="101" y="30" width="26" height="3" rx="1.5" fill="currentColor" fill-opacity="0.24"/>
    <circle cx="148" cy="30" r="8" fill="var(--accent)"/>
    <path d="M146.2 27.2 L150.8 30 L146.2 32.8 Z" fill="var(--on-accent)"/>
    <rect x="160" y="24" width="11" height="12" rx="3" fill="currentColor" fill-opacity="0.14"/>
    <rect x="5" y="49" width="170" height="2.5" rx="1.25" fill="currentColor" fill-opacity="0.12"/>
    <rect x="5" y="49" width="90" height="2.5" rx="1.25" fill="var(--accent)"/>
  </svg>`,
  ticker: `<svg viewBox="0 0 180 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="4" y="22" width="172" height="20" rx="6" fill="currentColor" fill-opacity="0.06" stroke="currentColor" stroke-opacity="0.18"/>
    <circle cx="15" cy="32" r="5.5" fill="var(--accent)"/>
    <path d="M13.8 29.9 L17.2 32 L13.8 34.1 Z" fill="var(--on-accent)"/>
    <rect x="25" y="29.5" width="15" height="5" rx="2.5" fill="var(--accent)" fill-opacity="0.75"/>
    <rect x="45" y="29.5" width="44" height="5" rx="2.5" fill="currentColor" fill-opacity="0.58"/>
    <rect x="94" y="30" width="38" height="4" rx="2" fill="currentColor" fill-opacity="0.26"/>
    <rect x="142" y="29" width="2.2" height="6" rx="1" fill="var(--accent)"/>
    <rect x="146" y="27" width="2.2" height="8" rx="1" fill="var(--accent)"/>
    <rect x="150" y="30" width="2.2" height="5" rx="1" fill="var(--accent)"/>
    <rect x="157" y="30" width="14" height="4" rx="2" fill="var(--accent)" fill-opacity="0.55"/>
  </svg>`,
};

const PLAYER_ICONS = {
  vlc: {
    tint: "rgb(255 136 0 / 0.16)",
    color: "#ff8800",
    svg: `<svg viewBox="0 0 24 24" fill="none"><path d="M10.4 3.5c.35-1 1.85-1 2.2 0l4.3 12.5H7.1L10.4 3.5Z" fill="currentColor"/><path d="M8.8 8.2h6.4l.9 2.6H7.9l.9-2.6Z" fill="#fff" fill-opacity="0.9"/><path d="M5.5 16h13l1.5 3.4c.3.7-.2 1.6-1 1.6H5c-.8 0-1.3-.9-1-1.6L5.5 16Z" fill="currentColor"/></svg>`,
  },
  aimp: {
    tint: "rgb(245 158 11 / 0.16)",
    color: "#f59e0b",
    svg: `<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9.5" stroke="currentColor" stroke-width="2"/><path d="M10 8.2 16.5 12 10 15.8V8.2Z" fill="currentColor"/></svg>`,
  },
  foobar: {
    tint: "rgb(148 163 184 / 0.18)",
    color: "#94a3b8",
    svg: `<svg viewBox="0 0 24 24" fill="none"><rect x="4" y="4" width="16" height="16" rx="4" stroke="currentColor" stroke-width="1.8"/><circle cx="9.2" cy="10.2" r="1.4" fill="currentColor"/><circle cx="14.8" cy="10.2" r="1.4" fill="currentColor"/><path d="M8.5 15.2c1.2 1 5.8 1 7 0" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  },
  radiodroid: {
    tint: "rgb(34 197 94 / 0.16)",
    color: "#22c55e",
    svg: `<svg viewBox="0 0 24 24" fill="none"><path d="M6.5 8.5a7.8 7.8 0 0 1 11 0M9 11a4.3 4.3 0 0 1 6 0" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><circle cx="12" cy="14" r="1.8" fill="currentColor"/><rect x="5" y="16.5" width="14" height="4" rx="2" fill="currentColor" fill-opacity="0.28" stroke="currentColor" stroke-width="1.5"/></svg>`,
  },
  obs: {
    tint: "rgb(139 92 246 / 0.18)",
    color: "#a78bfa",
    svg: `<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9.2" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="8.2" r="2.8" fill="currentColor" fill-opacity="0.85"/><circle cx="8.7" cy="14" r="2.8" fill="currentColor" fill-opacity="0.85"/><circle cx="15.3" cy="14" r="2.8" fill="currentColor" fill-opacity="0.85"/></svg>`,
  },
};

const WIDGET_STYLES = [
  {
    id: "compact",
    title: "Compact Bar",
    desc: "Компактна смужка для шапки, футера чи сайдбару",
    width: 380,
    height: 78,
  },
  {
    id: "card",
    title: "Now Playing Card",
    desc: "Скляна картка етеру для блогів та аніме-сайтів",
    width: 380,
    height: 188,
  },
  {
    id: "full",
    title: "Full + Черга",
    desc: "Картка етеру, найближчі треки черги та кнопка замовлення",
    width: 380,
    height: 310,
  },
  {
    id: "badge",
    title: "OBS / Stream Badge",
    desc: "Мінімалістична плашка для OBS Browser Source (Twitch / YouTube)",
    width: 320,
    height: 60,
  },
  {
    id: "poster",
    title: "Poster / Bento Card",
    desc: "Вертикальна картка з великою обкладинкою для Bento та сайдбарів",
    width: 240,
    height: 310,
  },
  {
    id: "vinyl",
    title: "OBS Vinyl Disc",
    desc: "Обертова вінілова платівка для VTuber / аніме-стрімів у OBS",
    width: 340,
    height: 96,
  },
  {
    id: "banner",
    title: "Wide Hero Banner",
    desc: "Широкий банер з анонсом наступного треку для порталів і форумів",
    width: 640,
    height: 112,
  },
  {
    id: "ticker",
    title: "Ultra-Slim Ticker",
    desc: "Тонкий 40px рядок етеру для прикріпленої шапки або футера сайту",
    width: 560,
    height: 40,
  },
];

const PLAYER_GUIDES = [
  {
    id: "vlc",
    name: "VLC Media Player",
    tag: "Windows / macOS / Linux",
    renderSteps: () => [
      "Медіа → Відкрити мережевий потік (",
      h("kbd", { class: "kbd" }, "Ctrl+N"),
      ") → встав ",
      h("code", { class: "share-code-inline" }, "/stream.mp3"),
      ", або відкрий файл ",
      h("code", { class: "share-code-inline" }, ".m3u"),
      " / ",
      h("code", { class: "share-code-inline" }, ".xspf"),
      ".",
    ],
  },
  {
    id: "aimp",
    name: "AIMP / Winamp",
    tag: "Windows / Android",
    renderSteps: () => [
      "Натисни ",
      h("kbd", { class: "kbd" }, "Ctrl+U"),
      " → встав ",
      h("code", { class: "share-code-inline" }, "/stream.mp3"),
      ", або двічі клікни по файлу ",
      h("code", { class: "share-code-inline" }, ".pls"),
      " / ",
      h("code", { class: "share-code-inline" }, ".m3u"),
      ".",
    ],
  },
  {
    id: "foobar",
    name: "foobar2000",
    tag: "Desktop",
    renderSteps: () => [
      "File → Add location… (",
      h("kbd", { class: "kbd" }, "Ctrl+U"),
      ") → встав ",
      h("code", { class: "share-code-inline" }, "/stream.mp3"),
      ", або перетягни ",
      h("code", { class: "share-code-inline" }, ".m3u"),
      " у плейлист.",
    ],
  },
  {
    id: "radiodroid",
    name: "RadioDroid",
    tag: "Android",
    renderSteps: () => [
      "Меню → Додати нову станцію → вкажи назву SakuraDio та URL потоку ",
      h("code", { class: "share-code-inline" }, "/stream.mp3"),
      ".",
    ],
  },
  {
    id: "obs",
    name: "OBS Studio",
    tag: "Twitch / YouTube",
    renderSteps: () => [
      "Додай джерело «Браузер» (Browser Source) і встав «Пряме посилання віджета» зі стилем OBS Badge та прозорим фоном.",
    ],
  },
];

async function copyText(text, successMsg = "Скопійовано!") {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    showToast(successMsg, "ok");
  } catch {
    showToast("Не вдалося скопіювати автоматично — виділи текст вручну", "err");
  }
}

function getBackendOrigin() {
  const configured = getApiBaseUrl();
  if (configured) return configured.replace(/\/+$/, "");
  return window.location.origin.replace(/\/+$/, "");
}

function getEmbedBaseUrl() {
  const appBase = (typeof window !== "undefined" && window.__SAKURADIO_BASE__) || "";
  const origin = window.location.origin.replace(/\/+$/, "");
  return appBase ? `${origin}${appBase}/embed.html` : `${origin}/embed`;
}

function createFluentToggle(label, checked, onChange) {
  return h(
    "button",
    {
      type: "button",
      role: "switch",
      "aria-checked": String(Boolean(checked)),
      class: `share-toggle${checked ? " is-on" : ""}`,
      onclick: () => onChange(!checked),
    },
    h("span", { class: "share-toggle-track", "aria-hidden": "true" }, h("span", { class: "share-toggle-thumb" })),
    h("span", { class: "share-toggle-label" }, label),
  );
}

export function mountShareView(container) {
  let destroyed = false;

  const state = {
    style: "card",
    theme: getEffectiveScheme() === "light" ? "light" : "dark",
    hue: getAccentHue(),
    transparent: false,
    controls: true,
    streamInfo: null,
  };

  const backendOrigin = getBackendOrigin();
  const embedBase = getEmbedBaseUrl();

  const buildEmbedUrl = () => {
    const params = new URLSearchParams();
    params.set("style", state.style);
    params.set("theme", state.theme);
    params.set("hue", String(state.hue));
    if (state.transparent) params.set("transparent", "1");
    const defaultControls = state.style !== "badge" && state.style !== "vinyl";
    if (state.controls !== defaultControls) {
      params.set("controls", state.controls ? "1" : "0");
    }
    const configuredApi = getApiBaseUrl();
    if (configuredApi && configuredApi.replace(/\/+$/, "") !== window.location.origin.replace(/\/+$/, "")) {
      params.set("server", configuredApi.replace(/\/+$/, ""));
    }
    return `${embedBase}?${params.toString()}`;
  };

  const getActivePreset = () => WIDGET_STYLES.find((s) => s.id === state.style) || WIDGET_STYLES[1];

  const buildIframeSnippet = () => {
    const preset = getActivePreset();
    const radius = state.style === "badge" ? 999 : state.style === "ticker" ? 10 : 14;
    const radiusCss = state.style === "vinyl" ? "" : `border-radius:${radius}px;`;
    return [
      `<iframe`,
      `  src="${buildEmbedUrl()}"`,
      `  width="${preset.width}"`,
      `  height="${preset.height}"`,
      `  frameborder="0"`,
      `  allow="autoplay"`,
      `  style="border:0;${radiusCss}overflow:hidden;"`,
      `></iframe>`,
    ].join("\n");
  };

  let streamBadgeEl = null;
  let streamUrlInputEl = null;

  const loadStreamMeta = async () => {
    try {
      const res = await fetch(`${backendOrigin}/api/now-playing`, { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (!destroyed && data?.stream) {
          state.streamInfo = data.stream;
          if (streamBadgeEl) {
            const enabled = Boolean(data.stream.enabled);
            const br = data.stream.bitrate || 192;
            streamBadgeEl.className = `badge ${enabled ? "accent" : ""}`;
            streamBadgeEl.textContent = enabled ? `MP3 • ${br} kbps • ICY` : "FFmpeg недоступний";
          }
          if (streamUrlInputEl && data.stream.mp3Url) {
            streamUrlInputEl.value = data.stream.mp3Url;
          }
        }
      }
    } catch {}
  };

  const render = () => {
    if (destroyed) return;
    const preset = getActivePreset();
    const embedUrl = buildEmbedUrl();
    const iframeCode = buildIframeSnippet();

    const mp3Url = state.streamInfo?.mp3Url || `${backendOrigin}/stream.mp3`;
    const m3uUrl = state.streamInfo?.m3uUrl || `${backendOrigin}/stream.m3u`;
    const plsUrl = state.streamInfo?.plsUrl || `${backendOrigin}/stream.pls`;
    const xspfUrl = state.streamInfo?.xspfUrl || `${backendOrigin}/stream.xspf`;
    const nowPlayingUrl = `${backendOrigin}/api/now-playing`;
    const bitrate = state.streamInfo?.bitrate || 192;
    const streamEnabled = state.streamInfo ? Boolean(state.streamInfo.enabled) : true;

    const previewFrame = h("iframe", {
      src: embedUrl,
      width: String(preset.width),
      height: String(preset.height),
      title: `Прев'ю віджета SakuraDio (${preset.title})`,
      allow: "autoplay",
      class: "share-preview-iframe",
      style: {
        width: `${preset.width}px`,
        height: `${preset.height}px`,
        borderRadius: state.style === "badge" ? "999px" : state.style === "vinyl" ? "0" : state.style === "ticker" ? "10px" : "14px",
        boxShadow: state.style === "vinyl" ? "none" : undefined,
      },
    });

    const page = h(
      "div",
      { class: "share-view" },
      // Standard SakuraDio page header
      h(
        "header",
        { class: "page-head" },
        h(
          "div",
          { class: "grow" },
          h("h1", null, "Віджети та зовнішній стрім"),
          h(
            "p",
            null,
            "Вбудуй живий плеєр SakuraDio на свій сайт чи в OBS, або підключи радіопотік у VLC, AIMP, foobar2000 та інші програвачі.",
          ),
        ),
      ),

      // ── SECTION 1: WIDGET BUILDER ──
      h(
        "section",
        { class: "card share-section" },
        h(
          "div",
          { class: "card-head share-card-head" },
          h(
            "div",
            { class: "share-head-copy" },
            h("h2", null, icon("widget"), "Віджети для сайтів та OBS"),
            h(
              "p",
              { class: "share-hint" },
              "Налаштуй вигляд віджета, перевір живе прев'ю та скопіюй HTML-код вставки.",
            ),
          ),
          h("span", { class: "badge accent num" }, `${preset.width} × ${preset.height} px`),
        ),

        // Style cards picker with mini SVG schematics
        h(
          "div",
          { class: "share-style-grid" },
          ...WIDGET_STYLES.map((item) =>
            h(
              "button",
              {
                type: "button",
                class: `share-style-card${state.style === item.id ? " is-active" : ""}`,
                "aria-pressed": String(state.style === item.id),
                onclick: () => {
                  state.style = item.id;
                  const isObs = item.id === "badge" || item.id === "vinyl";
                  state.controls = !isObs;
                  if (isObs) state.transparent = true;
                  render();
                },
              },
              createSvgNode(WIDGET_SCHEMATICS[item.id] || "", "share-style-schematic"),
              h(
                "div",
                { class: "share-style-meta" },
                h("div", { class: "share-style-title" }, item.title),
                h("span", { class: "share-style-dim num" }, `${item.width}×${item.height}`),
              ),
              h("div", { class: "share-style-desc" }, item.desc),
            ),
          ),
        ),

        // Controls bar (native Fluent segmented + swatch-row + toggle switches)
        h(
          "div",
          { class: "share-controls-bar" },
          h(
            "div",
            { class: "share-ctrl-group" },
            h("span", { class: "share-ctrl-label" }, "Тема"),
            h(
              "div",
              { class: "segmented", role: "radiogroup", "aria-label": "Тема віджета" },
              ...[
                { id: "dark", label: "Темна" },
                { id: "light", label: "Світла" },
                { id: "auto", label: "Авто" },
              ].map((opt) =>
                h(
                  "button",
                  {
                    type: "button",
                    role: "radio",
                    "aria-checked": String(state.theme === opt.id),
                    onclick: () => {
                      state.theme = opt.id;
                      render();
                    },
                  },
                  opt.label,
                ),
              ),
            ),
          ),

          h(
            "div",
            { class: "share-ctrl-group" },
            h("span", { class: "share-ctrl-label" }, "Акцент"),
            h(
              "div",
              { class: "swatch-row share-swatch-row" },
              ...ACCENT_PRESETS.map((sw) =>
                h("button", {
                  type: "button",
                  class: "swatch share-swatch-sm",
                  title: sw.name,
                  "aria-label": sw.name,
                  "aria-pressed": String(Number(state.hue) === Number(sw.hue)),
                  style: { background: `oklch(0.68 0.16 ${sw.hue})` },
                  onclick: () => {
                    state.hue = Number(sw.hue);
                    render();
                  },
                }),
              ),
            ),
          ),

          h(
            "div",
            { class: "share-toggles-group" },
            createFluentToggle("Прозорий фон (OBS)", state.transparent, (val) => {
              state.transparent = val;
              render();
            }),
            createFluentToggle("Кнопки плеєра", state.controls, (val) => {
              state.controls = val;
              render();
            }),
          ),
        ),

        // Live preview stage
        h(
          "div",
          { class: `share-preview-stage${state.transparent ? " is-checker" : ""}` },
          previewFrame,
        ),

        // Embed code & direct URL
        h(
          "div",
          { class: "share-code-grid" },
          h(
            "div",
            { class: "share-code-block" },
            h(
              "div",
              { class: "share-code-head" },
              h("span", null, "HTML-код для вставки на сайт"),
              h(
                "button",
                {
                  type: "button",
                  class: "btn accent sm",
                  onclick: () => copyText(iframeCode, "HTML-код віджета скопійовано!"),
                },
                icon("copy", "sm"),
                "Копіювати код",
              ),
            ),
            h("pre", { class: "share-pre" }, iframeCode),
          ),
          h(
            "div",
            { class: "share-code-block" },
            h(
              "div",
              { class: "share-code-head" },
              h("span", null, "Пряме посилання (для OBS Browser Source)"),
              h(
                "div",
                { class: "share-inline-actions" },
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm",
                    onclick: () => copyText(embedUrl, "Посилання на віджет скопійовано!"),
                  },
                  icon("copy", "sm"),
                  "Копіювати URL",
                ),
                h(
                  "a",
                  {
                    href: embedUrl,
                    target: "_blank",
                    rel: "noopener noreferrer",
                    class: "btn subtle sm",
                  },
                  icon("open", "sm"),
                  "Відкрити",
                ),
              ),
            ),
            h("input", {
              type: "text",
              class: "textbox share-url-input",
              value: embedUrl,
              readOnly: true,
              onclick: (e) => e.target.select(),
            }),
            h(
              "p",
              { class: "share-obs-tip" },
              "Для OBS Studio: Джерела → + → «Браузер», встав це посилання та вкажи розмір ",
              h("strong", { class: "num" }, `${preset.width} × ${preset.height}`),
              " px.",
            ),
          ),
        ),
      ),

      // ── SECTION 2: EXTERNAL STREAM & PLAYLISTS ──
      h(
        "section",
        { class: "card share-section" },
        h(
          "div",
          { class: "card-head share-card-head" },
          h(
            "div",
            { class: "share-head-copy" },
            h("h2", null, icon("live"), "Слухати у зовнішніх програвачах (Стрім)"),
            h(
              "p",
              { class: "share-hint" },
              "Безперервний MP3-потік із автоматичним оновленням назви треку (ICY Metadata). Підходить для VLC, AIMP, foobar2000, Winamp, RadioDroid та автомобільних плеєрів.",
            ),
          ),
          (streamBadgeEl = h(
            "span",
            { class: `badge ${streamEnabled ? "accent" : ""}` },
            streamEnabled ? `MP3 • ${bitrate} kbps • ICY` : "FFmpeg недоступний",
          )),
        ),

        // Direct stream URL row
        h(
          "div",
          { class: "share-stream-url-box" },
          h("label", { class: "share-ctrl-label" }, "Пряме посилання на радіопотік:"),
          h(
            "div",
            { class: "share-url-row" },
            (streamUrlInputEl = h("input", {
              type: "text",
              class: "textbox share-url-input",
              value: mp3Url,
              readOnly: true,
              onclick: (e) => e.target.select(),
            })),
            h(
              "button",
              {
                type: "button",
                class: "btn accent",
                onclick: () => copyText(mp3Url, "Посилання на стрім скопійовано!"),
              },
              icon("copy", "sm"),
              "Копіювати",
            ),
          ),
        ),

        // Playlist download buttons
        h(
          "div",
          { class: "share-playlists-bar" },
          h(
            "a",
            { href: m3uUrl, download: "sakuradio.m3u", class: "btn" },
            icon("download", "sm"),
            "Завантажити .M3U (VLC / універсальний)",
          ),
          h(
            "a",
            { href: plsUrl, download: "sakuradio.pls", class: "btn" },
            icon("download", "sm"),
            "Завантажити .PLS (AIMP / Winamp / foobar2000)",
          ),
          h(
            "a",
            { href: xspfUrl, download: "sakuradio.xspf", class: "btn" },
            icon("download", "sm"),
            "Завантажити .XSPF (VLC XML)",
          ),
          h(
            "button",
            {
              type: "button",
              class: "btn subtle",
              onclick: () => copyText(nowPlayingUrl, "Посилання на JSON API скопійовано!"),
            },
            icon("link", "sm"),
            "API /api/now-playing",
          ),
        ),

        // Quick guides with brand icons & kbd shortcuts
        h(
          "div",
          { class: "share-guides-grid" },
          ...PLAYER_GUIDES.map((g) => {
            const pIcon = PLAYER_ICONS[g.id];
            const iconBox = pIcon
              ? createSvgNode(pIcon.svg, "share-guide-icon")
              : null;
            if (iconBox && pIcon) {
              iconBox.style.background = pIcon.tint;
              iconBox.style.color = pIcon.color;
            }
            return h(
              "div",
              { class: "share-guide-card" },
              h(
                "div",
                { class: "share-guide-head" },
                iconBox,
                h(
                  "div",
                  { class: "share-guide-title-wrap" },
                  h("div", { class: "share-guide-name" }, g.name),
                  h("div", { class: "share-guide-tag" }, g.tag),
                ),
              ),
              h("p", { class: "share-guide-text" }, ...g.renderSteps()),
            );
          }),
        ),
      ),
    );

    container.replaceChildren(page);
  };

  render();
  loadStreamMeta();

  return () => {
    destroyed = true;
  };
}
