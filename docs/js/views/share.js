/** Dedicated Share / Widgets, External Stream & Hikka User Integration view (/share, /share/hikka). */

import { h, icon } from "../core/dom.js";
import { getApiBaseUrl } from "../core/config.js";
import { navigate } from "../core/router.js";
import { store, subscribe } from "../core/store.js";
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
  pill: `<svg viewBox="0 0 180 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="16" y="18" width="148" height="28" rx="14" fill="currentColor" fill-opacity="0.07" stroke="currentColor" stroke-opacity="0.18"/>
    <circle cx="31" cy="32" r="9" fill="var(--accent)" fill-opacity="0.45"/>
    <circle cx="38" cy="38" r="3" fill="#22c55e"/>
    <rect x="46" y="26" width="60" height="5" rx="2.5" fill="currentColor" fill-opacity="0.6"/>
    <rect x="46" y="34" width="48" height="3.5" rx="1.75" fill="var(--accent)" fill-opacity="0.8"/>
    <rect x="136" y="28" width="18" height="8" rx="4" fill="var(--accent)" fill-opacity="0.28"/>
  </svg>`,
  order: `<svg viewBox="0 0 180 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="18" y="8" width="144" height="48" rx="9" fill="currentColor" fill-opacity="0.06" stroke="currentColor" stroke-opacity="0.16"/>
    <rect x="27" y="14" width="52" height="4" rx="2" fill="currentColor" fill-opacity="0.45"/>
    <rect x="124" y="13.5" width="29" height="5" rx="2.5" fill="var(--accent)" fill-opacity="0.7"/>
    <rect x="27" y="24" width="126" height="24" rx="6" fill="currentColor" fill-opacity="0.08"/>
    <rect x="33" y="29" width="14" height="14" rx="3.5" fill="var(--accent)" fill-opacity="0.4"/>
    <rect x="53" y="30" width="58" height="4.5" rx="2" fill="currentColor" fill-opacity="0.6"/>
    <rect x="53" y="37" width="42" height="3" rx="1.5" fill="currentColor" fill-opacity="0.28"/>
    <rect x="115" y="42" width="32" height="2" rx="1" fill="var(--accent)"/>
  </svg>`,
  mini: `<svg viewBox="0 0 180 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="18" y="5" width="144" height="54" rx="9" fill="currentColor" fill-opacity="0.06" stroke="currentColor" stroke-opacity="0.16"/>
    <circle cx="35" cy="18" r="8" fill="var(--accent)" fill-opacity="0.45"/>
    <rect x="49" y="13" width="48" height="4.5" rx="2" fill="currentColor" fill-opacity="0.62"/>
    <rect x="49" y="20" width="38" height="3" rx="1.5" fill="currentColor" fill-opacity="0.28"/>
    <rect x="126" y="13" width="26" height="10" rx="5" fill="var(--accent)"/>
    <rect x="27" y="31" width="126" height="21" rx="6" fill="currentColor" fill-opacity="0.08"/>
    <rect x="33" y="35.5" width="12" height="12" rx="3" fill="var(--accent)" fill-opacity="0.4"/>
    <rect x="51" y="36.5" width="54" height="4" rx="2" fill="currentColor" fill-opacity="0.56"/>
    <rect x="51" y="43" width="40" height="3" rx="1.5" fill="currentColor" fill-opacity="0.26"/>
  </svg>`,
  bento: `<svg viewBox="0 0 180 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="60" y="3" width="60" height="58" rx="8" fill="currentColor" fill-opacity="0.06" stroke="currentColor" stroke-opacity="0.18"/>
    <rect x="66" y="8" width="18" height="3.5" rx="1.75" fill="var(--accent)" fill-opacity="0.7"/>
    <rect x="66" y="15" width="48" height="20" rx="4" fill="var(--accent)" fill-opacity="0.32"/>
    <rect x="66" y="39" width="14" height="9" rx="2.5" fill="currentColor" fill-opacity="0.1"/>
    <rect x="83" y="39" width="14" height="9" rx="2.5" fill="currentColor" fill-opacity="0.1"/>
    <rect x="100" y="39" width="14" height="9" rx="2.5" fill="currentColor" fill-opacity="0.1"/>
    <rect x="66" y="51" width="48" height="6" rx="3" fill="currentColor" fill-opacity="0.12"/>
  </svg>`,
  profile: `<svg viewBox="0 0 180 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="44" y="2" width="92" height="60" rx="8" fill="currentColor" fill-opacity="0.06" stroke="currentColor" stroke-opacity="0.18"/>
    <circle cx="57" cy="12" r="5.5" fill="var(--accent)" fill-opacity="0.48"/>
    <rect x="66" y="9" width="38" height="3.5" rx="1.75" fill="currentColor" fill-opacity="0.6"/>
    <rect x="66" y="14" width="26" height="2.5" rx="1.25" fill="currentColor" fill-opacity="0.28"/>
    <rect x="51" y="21" width="78" height="12" rx="3.5" fill="currentColor" fill-opacity="0.08"/>
    <rect x="51" y="36" width="18" height="7" rx="2" fill="currentColor" fill-opacity="0.08"/>
    <rect x="71" y="36" width="18" height="7" rx="2" fill="currentColor" fill-opacity="0.08"/>
    <rect x="91" y="36" width="18" height="7" rx="2" fill="currentColor" fill-opacity="0.08"/>
    <rect x="111" y="36" width="18" height="7" rx="2" fill="currentColor" fill-opacity="0.08"/>
    <rect x="51" y="46" width="78" height="4" rx="2" fill="currentColor" fill-opacity="0.12"/>
    <rect x="51" y="52" width="24" height="6" rx="2" fill="var(--accent)" fill-opacity="0.28"/>
    <rect x="78" y="52" width="24" height="6" rx="2" fill="var(--accent)" fill-opacity="0.22"/>
    <rect x="105" y="52" width="24" height="6" rx="2" fill="var(--accent)" fill-opacity="0.18"/>
  </svg>`,
};

const HIKKA_WIDGET_STYLES = [
  {
    id: "pill",
    title: "Status Pill",
    desc: "Ультракомпактна плашка біля ніку у шапці профілю Hikka",
    width: 300,
    height: 52,
  },
  {
    id: "order",
    title: "Active Order Card",
    desc: "Фокус на поточному замовленні користувача (в етері або в черзі)",
    width: 380,
    height: 132,
  },
  {
    id: "mini",
    title: "Mini Profile + Order",
    desc: "Аватар, рівень, серія днів + поточне замовлення та кнопка етеру",
    width: 380,
    height: 152,
  },
  {
    id: "bento",
    title: "Compact Bento Tile",
    desc: "Вертикальна плитка для сайдбару: обкладинка та ключові цифри",
    width: 260,
    height: 246,
  },
  {
    id: "banner",
    title: "Wide Profile Banner",
    desc: "Широкий горизонтальний банер для вкладки або шапки профілю",
    width: 680,
    height: 94,
  },
  {
    id: "profile",
    title: "Full Hikka Profile Block",
    desc: "Повна картка: замовлення, статистика, останні треки та топ-3 аніме",
    width: 430,
    height: 492,
  },
];

const HIKKA_SAMPLE_JSON = {
  linked: true,
  user: {
    username: "SakuraListener",
    avatar: "https://...",
    profileUrl: "https://.../u/SakuraListener",
    presence: "listening",
    lastSeenAt: 1766335000000,
    isPremium: true,
    blossomRank: 1,
    profileAccentHue: 355,
    level: { level: 10, title: "Хранитель OST", xp: 1420 },
  },
  activeOrder: {
    status: "queued",
    position: 2,
    votesCount: 3,
    isRequester: true,
    trackId: "trk_...",
    title: "Yuusha",
    artistDisplay: "YOASOBI",
    animeId: "an_...",
    animeTitle: "Фрірен, яка проводжає в останню путь",
    animePoster: "https://...",
    hikkaSlug: "sousou-no-frieren",
    malId: 52991,
    typeLabel: "OP1",
    target: null,
    message: "Топ опенинг!",
    duration: 195,
  },
  recentOrders: [],
  pinnedTrack: null,
  topOrderedAnimes: [],
  stats: {
    ordersCount: 42,
    playedOrdersCount: 37,
    listensCount: 128,
    totalListenSeconds: 24120,
    uniqueAnimesCount: 19,
    uniqueTracksCount: 31,
    orderStreak: 5,
  },
  historyHidden: false,
  favoritesHidden: false,
  radio: { broadcastPaused: false, listenersCount: 18, listenUrl: "https://..." },
};

const NOW_PLAYING_SAMPLE_JSON = {
  serverTime: 1766335000000,
  broadcastPaused: false,
  listenersCount: 18,
  current: {
    id: "trk_...",
    title: "Yuusha",
    artistDisplay: "YOASOBI",
    animeTitle: "Фрірен, яка проводжає в останню путь",
    animePoster: "https://...",
    typeLabel: "OP1",
    duration: 195,
    elapsed: 72.4,
    startedAt: 1766334928000,
    requestedBy: "SakuraListener",
    target: null,
    message: null,
  },
  upcoming: null,
  queue: [],
  activePlaylist: null,
  stream: {
    enabled: true,
    bitrate: 192,
    listenersCount: 3,
    mp3Url: "https://.../stream.mp3",
    m3uUrl: "https://.../stream.m3u",
    plsUrl: "https://.../stream.pls",
    xspfUrl: "https://.../stream.xspf",
  },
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
      "Меню → Додати нову станцію → вкажи назву sakuradio. та URL потоку ",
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
  const activeTab = store.route === "/share/hikka" ? "hikka" : "radio";
  const initialRef = String(store.session?.user?.hikkaReference || "").trim();

  const state = {
    style: "card",
    hikkaStyle: "order",
    hikkaRef: initialRef,
    hikkaRefDraft: initialRef,
    hikkaSampleJson: null,
    hikkaSampleStatus: "",
    theme: getEffectiveScheme() === "light" ? "light" : "dark",
    hue: getAccentHue(),
    transparent: false,
    controls: true,
    streamInfo: null,
    nowPlayingData: null,
    nowPlayingStatus: "",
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

  const buildHikkaEmbedUrl = (refValue = state.hikkaRef) => {
    const params = new URLSearchParams();
    params.set("mode", "hikka");
    params.set("ref", refValue || "{hikka_reference}");
    params.set("style", state.hikkaStyle);
    params.set("theme", state.theme);
    params.set("hue", String(state.hue));
    if (state.transparent) params.set("transparent", "1");
    const configuredApi = getApiBaseUrl();
    if (configuredApi && configuredApi.replace(/\/+$/, "") !== window.location.origin.replace(/\/+$/, "")) {
      params.set("server", configuredApi.replace(/\/+$/, ""));
    }
    return `${embedBase}?${params.toString()}`;
  };

  const getActivePreset = () => WIDGET_STYLES.find((s) => s.id === state.style) || WIDGET_STYLES[1];
  const getActiveHikkaPreset = () =>
    HIKKA_WIDGET_STYLES.find((s) => s.id === state.hikkaStyle) || HIKKA_WIDGET_STYLES[1];

  const buildIframeSnippet = (src, preset, styleId) => {
    const radius = styleId === "badge" || styleId === "pill" ? 999 : styleId === "ticker" ? 10 : 14;
    const radiusCss = styleId === "vinyl" ? "" : `border-radius:${radius}px;`;
    return [
      `<iframe`,
      `  src="${src}"`,
      `  width="${preset.width}"`,
      `  height="${preset.height}"`,
      `  frameborder="0"`,
      styleId === "vinyl" || activeTab === "radio" ? `  allow="autoplay"` : null,
      `  style="border:0;${radiusCss}overflow:hidden;"`,
      `></iframe>`,
    ]
      .filter(Boolean)
      .join("\n");
  };

  const fetchHikkaJsonSample = async (ref) => {
    const clean = String(ref || "").trim();
    if (!clean) {
      state.hikkaSampleJson = null;
      state.hikkaSampleStatus = "";
      render();
      return;
    }
    state.hikkaSampleStatus = "Завантаження…";
    render();
    try {
      const res = await fetch(
        `${backendOrigin}/api/integrations/hikka/users/${encodeURIComponent(clean)}?recentLimit=5`,
        { cache: "no-store" },
      );
      if (destroyed) return;
      if (res.status === 404) {
        state.hikkaSampleJson = { error: "Користувача з таким hikka_reference не знайдено" };
        state.hikkaSampleStatus = "HTTP 404";
      } else if (!res.ok) {
        state.hikkaSampleJson = { error: `Помилка запиту (${res.status})` };
        state.hikkaSampleStatus = `HTTP ${res.status}`;
      } else {
        state.hikkaSampleJson = await res.json();
        state.hikkaSampleStatus = "HTTP 200";
      }
    } catch {
      if (destroyed) return;
      state.hikkaSampleJson = { error: "Не вдалося підключитися до API" };
      state.hikkaSampleStatus = "Помилка";
    }
    render();
  };

  let streamBadgeEl = null;
  let streamUrlInputEl = null;
  let nowPlayingPreEl = null;
  let nowPlayingHeadEl = null;

  const updateNowPlayingDom = () => {
    if (nowPlayingPreEl) {
      nowPlayingPreEl.textContent = JSON.stringify(state.nowPlayingData || NOW_PLAYING_SAMPLE_JSON, null, 2);
    }
    if (nowPlayingHeadEl) {
      nowPlayingHeadEl.textContent = state.nowPlayingData
        ? `Відповідь API (${state.nowPlayingStatus || "жива"})`
        : state.nowPlayingStatus || "Приклад структури JSON";
    }
  };

  const loadStreamMeta = async () => {
    if (nowPlayingHeadEl && !state.nowPlayingData) {
      nowPlayingHeadEl.textContent = "Завантаження…";
    }
    try {
      const res = await fetch(`${backendOrigin}/api/now-playing`, { cache: "no-store" });
      if (destroyed) return;
      if (res.ok) {
        const data = await res.json();
        if (destroyed) return;
        state.nowPlayingData = data;
        state.nowPlayingStatus = "HTTP 200";
        if (data?.stream) {
          state.streamInfo = data.stream;
          if (streamBadgeEl) {
            const enabled = Boolean(data.stream.enabled);
            const br = data.stream.bitrate || 192;
            streamBadgeEl.className = `badge ${enabled ? "accent" : ""}`;
            streamBadgeEl.textContent = enabled ? `MP3 ${br} kbps (ICY)` : "FFmpeg недоступний";
          }
          if (streamUrlInputEl && data.stream.mp3Url) {
            streamUrlInputEl.value = data.stream.mp3Url;
          }
        }
        updateNowPlayingDom();
      } else {
        state.nowPlayingStatus = `HTTP ${res.status}`;
        updateNowPlayingDom();
      }
    } catch {
      if (!destroyed) {
        state.nowPlayingStatus = "Приклад структури JSON";
        updateNowPlayingDom();
      }
    }
  };

  const renderApiDocSection = ({
    id,
    title,
    hint,
    cacheBadge,
    endpoint,
    rows,
    noteNodes,
    jsonLabel,
    jsonText,
    onRefresh,
    onMountRefs,
  }) => {
    const headSpan = h("span", null, jsonLabel);
    const preEl = h("pre", { class: "share-pre share-json-pre" }, jsonText);
    if (onMountRefs) onMountRefs({ headSpan, preEl });

    return h(
      "section",
      { id, class: "card share-section" },
      h(
        "div",
        { class: "card-head share-card-head" },
        h(
          "div",
          { class: "share-head-copy" },
          h("h2", null, icon("link"), title),
          h("p", { class: "share-hint" }, hint),
        ),
        h("span", { class: "badge accent num" }, cacheBadge),
      ),
      h(
        "div",
        { class: "share-endpoint-bar" },
        h("span", { class: "share-http-method" }, "GET"),
        h("span", null, endpoint),
        h(
          "button",
          {
            type: "button",
            class: "btn sm",
            style: { marginLeft: "auto" },
            onclick: () => copyText(endpoint, "Посилання на API скопійовано!"),
          },
          icon("copy", "sm"),
          "Копіювати",
        ),
      ),
      h(
        "div",
        { class: "share-api-grid" },
        h(
          "div",
          { class: "share-api-col" },
          h(
            "table",
            { class: "share-api-table" },
            h(
              "thead",
              null,
              h("tr", null, h("th", null, "Поле / Код"), h("th", null, "Опис")),
            ),
            h(
              "tbody",
              null,
              ...rows.map(([code, desc]) =>
                h(
                  "tr",
                  null,
                  h("td", null, h("code", { class: "share-code-inline" }, code)),
                  h("td", null, desc),
                ),
              ),
            ),
          ),
          noteNodes ? h("p", { class: "share-obs-tip" }, ...noteNodes) : null,
        ),
        h(
          "div",
          { class: "share-code-block" },
          h(
            "div",
            { class: "share-code-head" },
            headSpan,
            h(
              "div",
              { class: "share-inline-actions" },
              onRefresh
                ? h("button", { type: "button", class: "btn sm", onclick: onRefresh }, "Оновити")
                : null,
              h(
                "button",
                {
                  type: "button",
                  class: "btn subtle sm",
                  onclick: () => copyText(preEl.textContent || jsonText, "JSON скопійовано!"),
                },
                icon("copy", "sm"),
                "Копіювати",
              ),
            ),
          ),
          preEl,
        ),
      ),
    );
  };

  const renderPageHeader = () =>
    h(
      "header",
      { class: "page-head share-page-head" },
      h(
        "div",
        { class: "grow" },
        h(
          "h1",
          null,
          activeTab === "hikka" ? "Інтеграція з Hikka" : "Віджети та зовнішній стрім",
        ),
        h(
          "p",
          null,
          activeTab === "hikka"
            ? "Публічний JSON API та готові віджети профілю користувача, прив'язаного через hikka_reference."
            : "Вбудуй живий плеєр sakuradio. на свій сайт чи в OBS, або підключи радіопотік у VLC, AIMP, foobar2000 та інші програвачі.",
        ),
      ),
      h(
        "nav",
        { class: "share-subtabs", "aria-label": "Підрозділи сторінки віджетів" },
        h(
          "button",
          {
            type: "button",
            class: `share-subtab${activeTab === "radio" ? " is-active" : ""}`,
            "aria-current": activeTab === "radio" ? "page" : undefined,
            onclick: () => {
              if (activeTab !== "radio") navigate("/share");
            },
          },
          "Віджети етеру",
        ),
        h(
          "button",
          {
            type: "button",
            class: `share-subtab${activeTab === "hikka" ? " is-active" : ""}`,
            "aria-current": activeTab === "hikka" ? "page" : undefined,
            onclick: () => {
              if (activeTab !== "hikka") navigate("/share/hikka");
            },
          },
          "Інтеграція з Hikka",
        ),
      ),
    );

  const renderHikkaTab = () => {
    const preset = getActiveHikkaPreset();
    const embedUrl = buildHikkaEmbedUrl();
    const iframeCode = buildIframeSnippet(embedUrl, preset, state.hikkaStyle);
    const endpointTemplate = `${backendOrigin}/api/integrations/hikka/users/{hikka_reference}?recentLimit=5`;
    const activeEndpoint = state.hikkaRef
      ? `${backendOrigin}/api/integrations/hikka/users/${encodeURIComponent(state.hikkaRef)}?recentLimit=5`
      : endpointTemplate;
    const userObj = store.session?.user || null;
    const isLinkedSelf = Boolean(userObj?.hikkaReference);
    const hasLinkedHikka = Boolean(userObj?.hasHikka || userObj?.hikkaUsername || isLinkedSelf);
    const linkedHikkaHandle = userObj?.hikkaUsername ? `@${userObj.hikkaUsername}` : "";
    const jsonText = JSON.stringify(state.hikkaSampleJson || HIKKA_SAMPLE_JSON, null, 2);

    const previewFrame = state.hikkaRef
      ? h("iframe", {
          src: embedUrl,
          width: String(preset.width),
          height: String(preset.height),
          title: `Прев'ю Hikka-віджета (${preset.title})`,
          class: "share-preview-iframe",
          style: {
            width: `${preset.width}px`,
            height: `${preset.height}px`,
            borderRadius: state.hikkaStyle === "pill" ? "999px" : "14px",
          },
        })
      : h(
          "p",
          { class: "share-obs-tip" },
          hasLinkedHikka
            ? `Акаунт Hikka${linkedHikkaHandle ? ` (${linkedHikkaHandle})` : ""} прив'язано, але /api/session не повернув hikka_reference — перезапусти бекенд і онови сторінку, або введи reference вручну.`
            : [
                "Введи свій ",
                h("code", { class: "share-code-inline" }, "hikka_reference"),
                " вище (або прив'яжи Hikka у профілі), щоб побачити живе прев'ю віджета.",
              ],
        );

    return [
      // ── SECTION 1: HIKKA USER WIDGET BUILDER ──
      h(
        "section",
        { class: "card share-section" },
        h(
          "div",
          { class: "card-head share-card-head" },
          h(
            "div",
            { class: "share-head-copy" },
            h("h2", null, icon("widget"), "Віджети профілю Hikka"),
            h(
              "p",
              { class: "share-hint" },
              "Відображають поточне замовлення (в етері або в черзі), статистику та останні треки користувача.",
            ),
          ),
          h("span", { class: "badge accent num" }, `${preset.width} × ${preset.height} px`),
        ),

        // hikka_reference input bar
        h(
          "div",
          { class: "share-hikka-ref-bar" },
          h("label", { class: "share-ctrl-label" }, "Ідентифікатор користувача (hikka_reference):"),
          h(
            "div",
            { class: "share-url-row" },
            h("input", {
              type: "text",
              class: "textbox share-url-input",
              placeholder: "Наприклад: c4b9a8d2-... (із профілю Hikka)",
              value: state.hikkaRefDraft,
              oninput: (e) => {
                state.hikkaRefDraft = e.target.value;
              },
              onkeydown: (e) => {
                if (e.key === "Enter") {
                  state.hikkaRef = state.hikkaRefDraft.trim();
                  fetchHikkaJsonSample(state.hikkaRef);
                }
              },
            }),
            h(
              "button",
              {
                type: "button",
                class: "btn accent",
                onclick: () => {
                  state.hikkaRef = state.hikkaRefDraft.trim();
                  fetchHikkaJsonSample(state.hikkaRef);
                },
              },
              "Застосувати",
            ),
          ),
          h(
            "p",
            { class: "share-hikka-ref-hint" },
            isLinkedSelf
              ? "Підставлено твій прив'язаний hikka_reference — можна одразу копіювати код або тестувати будь-який інший."
              : hasLinkedHikka
                ? `Акаунт Hikka${linkedHikkaHandle ? ` (${linkedHikkaHandle})` : ""} уже прив'язано, але сервер не повернув hikka_reference — перезапусти бекенд (без --reload зміни в backend/ ще не застосовані) та онови сторінку.`
                : "Прив'яжи Hikka у своєму профілі, щоб hikka_reference підставлявся автоматично.",
          ),
        ),

        // 6 Hikka style cards
        h(
          "div",
          { class: "share-style-grid" },
          ...HIKKA_WIDGET_STYLES.map((item) =>
            h(
              "button",
              {
                type: "button",
                class: `share-style-card${state.hikkaStyle === item.id ? " is-active" : ""}`,
                "aria-pressed": String(state.hikkaStyle === item.id),
                onclick: () => {
                  state.hikkaStyle = item.id;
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

        // Controls bar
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
            createFluentToggle("Прозорий фон", state.transparent, (val) => {
              state.transparent = val;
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

        // Embed snippet + direct link
        h(
          "div",
          { class: "share-code-grid" },
          h(
            "div",
            { class: "share-code-block" },
            h(
              "div",
              { class: "share-code-head" },
              h("span", null, "HTML-код для вставки"),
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
              h("span", null, "Пряме посилання віджета"),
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
                state.hikkaRef
                  ? h(
                      "a",
                      {
                        href: embedUrl,
                        target: "_blank",
                        rel: "noopener noreferrer",
                        class: "btn subtle sm",
                      },
                      icon("open", "sm"),
                      "Відкрити",
                    )
                  : null,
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
              "Віджет автоматично оновлюється кожні 15 с, плавно рухає прогрес-бар і поважає налаштування приватності профілю.",
            ),
          ),
        ),
      ),

      // ── SECTION 2: HIKKA JSON API DOCUMENTATION ──
      renderApiDocSection({
        id: "hikka-api-doc",
        title: "API для інтеграції профілю Hikka",
        hint: "Легкий публічний JSON для підтягування поточних і останніх замовлень користувача без авторизації.",
        cacheBadge: "Cache-Control: 5s",
        endpoint: activeEndpoint,
        rows: [
          ["hikka_reference", "Унікальний ідентифікатор користувача в Hikka (проіндексований у БД)."],
          ["recentLimit", "Опційно: 0–10 останніх замовлень (типово 5)."],
          ["200 OK", "Повертає activeOrder, recentOrders, pinnedTrack, topOrderedAnimes, stats і radio."],
          ["404 Not Found", "Користувача з таким hikka_reference немає або акаунт не прив'язаний."],
          ["429 Too Many", "Ліміт 60 запитів/хв на IP."],
        ],
        noteNodes: [
          h("strong", null, "Приватні поля не віддаються: "),
          "login, hikka_reference, user.id, blossomBalance, Telegram та токени виключені. Треки й аніме містять ",
          h("code", { class: "share-code-inline" }, "hikkaSlug"),
          " і ",
          h("code", { class: "share-code-inline" }, "malId"),
          " для прямих посилань на Hikka.",
        ],
        jsonLabel: state.hikkaSampleJson
          ? `Відповідь API (${state.hikkaSampleStatus || "жива"})`
          : "Приклад структури JSON",
        jsonText,
        onRefresh: state.hikkaRef ? () => fetchHikkaJsonSample(state.hikkaRef) : null,
      }),
    ];
  };

  const render = () => {
    if (destroyed) return;
    if (activeTab === "hikka") {
      container.replaceChildren(h("div", { class: "share-view" }, renderPageHeader(), ...renderHikkaTab()));
      return;
    }

    const preset = getActivePreset();
    const embedUrl = buildEmbedUrl();
    const iframeCode = buildIframeSnippet(embedUrl, preset, state.style);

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
      title: `Прев'ю віджета sakuradio. (${preset.title})`,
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
      renderPageHeader(),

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
            streamEnabled ? `MP3 ${bitrate} kbps (ICY)` : "FFmpeg недоступний",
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
              onclick: () => {
                document.getElementById("now-playing-api")?.scrollIntoView({ behavior: "smooth", block: "start" });
              },
            },
            icon("link", "sm"),
            "Документація /api/now-playing",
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

      // ── SECTION 3: NOW PLAYING JSON API DOCUMENTATION ──
      renderApiDocSection({
        id: "now-playing-api",
        title: "JSON API стану етеру (/api/now-playing)",
        hint: "Публічний ендпоінт для власних віджетів, Discord-ботів, OBS-скриптів та зовнішніх інтеграцій.",
        cacheBadge: "Cache-Control: 2s",
        endpoint: nowPlayingUrl,
        rows: [
          ["current", "Поточний трек: title, artistDisplay, animeTitle, animePoster, elapsed, duration, requestedBy, target, message."],
          ["upcoming", "Наступний трек (перший із черги або автодобірки, якщо етер не на паузі)."],
          ["queue", "Перші 5 треків у черзі зі зваженим votesCount і ніком замовника."],
          ["listenersCount", "Кількість активних слухачів (сайт + зовнішній MP3-стрім)."],
          ["broadcastPaused", "Чи поставлено етер на паузу (boolean)."],
          ["activePlaylist", "Активний тематичний плейлист або null."],
          ["stream", "Статус MP3-потоку, бітрейт і прямі URL (.mp3, .m3u, .pls, .xspf)."],
        ],
        noteNodes: [
          h("strong", null, "Потрібні дані конкретного користувача? "),
          "Цей ендпоінт віддає лише стан етеру (без внутрішніх UUID на кшталт requestedByUserId). Для замовлень, статистики та профілю прив'язаного користувача використовуй підрозділ ",
          h(
            "button",
            {
              type: "button",
              class: "btn subtle sm",
              style: { display: "inline-flex", verticalAlign: "baseline", padding: "1px 6px" },
              onclick: () => navigate("/share/hikka"),
            },
            "Інтеграція з Hikka →",
          ),
        ],
        jsonLabel: state.nowPlayingData
          ? `Відповідь API (${state.nowPlayingStatus || "жива"})`
          : state.nowPlayingStatus || "Приклад структури JSON",
        jsonText: JSON.stringify(state.nowPlayingData || NOW_PLAYING_SAMPLE_JSON, null, 2),
        onRefresh: () => loadStreamMeta(),
        onMountRefs: ({ headSpan, preEl }) => {
          nowPlayingHeadEl = headSpan;
          nowPlayingPreEl = preEl;
        },
      }),
    );

    container.replaceChildren(page);
  };

  const unsubSession = subscribe("session", () => {
    if (destroyed || activeTab !== "hikka") return;
    const nextRef = String(store.session?.user?.hikkaReference || "").trim();
    if (nextRef && !state.hikkaRef && !state.hikkaRefDraft) {
      state.hikkaRef = nextRef;
      state.hikkaRefDraft = nextRef;
      fetchHikkaJsonSample(nextRef);
    } else {
      render();
    }
  });

  render();
  if (activeTab === "radio") {
    loadStreamMeta();
  } else if (state.hikkaRef) {
    fetchHikkaJsonSample(state.hikkaRef);
  }

  return () => {
    destroyed = true;
    unsubSession();
  };
}
