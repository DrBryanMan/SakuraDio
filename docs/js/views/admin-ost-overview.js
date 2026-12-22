/** Admin OST Overview tab: browse all anime titles with OSTs, filter added/not-added/ignored, import or ignore. */

import { createPosterEl, h, icon } from "../core/dom.js";
import { apiRequest, fetchCatalog } from "../core/api.js";
import {
  filterFranchiseItems,
  formatOstBreakdown,
  getAnimeOriginalTitle,
  getOverviewItemKey,
  getOverviewThemeKey,
  summarizeFranchiseItems,
} from "../core/catalog-logic.js";
import { getAnimeTitleLang } from "../core/theme.js";
import { openConfirmDialog, openFluentDialog } from "../components/dialog.js";
import { showToast } from "../components/toast.js";
import { pollImportJob, submitImport } from "./admin-status.js";
import { createPager } from "../components/pager.js";

const PAGE_SIZE = 24;

const SEASON_LABELS = {
  Winter: "Зима",
  Spring: "Весна",
  Summer: "Літо",
  Fall: "Осінь",
};

const MEDIA_LABELS = {
  tv: "TV",
  movie: "Фільм",
  ova: "OVA",
  ona: "ONA",
  special: "Спешл",
  music: "Музика",
};

function themeChipClass(type) {
  if (type === "OP") return "type-chip op";
  if (type === "ED") return "type-chip ed";
  if (type === "OST") return "type-chip ost";
  return "type-chip";
}

function formatThemeLabel(theme) {
  const tp = String(theme?.type || "").toUpperCase();
  if (!tp) return "OST";
  if ((tp === "OP" || tp === "ED") && theme?.typeNumber) return `${tp} ${theme.typeNumber}`;
  return tp;
}

function renderStatusBadge(status) {
  if (status === "added") {
    return h("span", { class: "badge success" }, icon("check", "sm"), "Вже додано");
  }
  if (status === "ignored") {
    return h("span", { class: "badge caution" }, icon("prohibited", "sm"), "Ігноровано");
  }
  if (status === "importing") {
    return h("span", { class: "badge info" }, icon("sync", "sm"), "Імпортується…");
  }
  return h("span", { class: "badge accent" }, "Ще не додано");
}

function renderThemesPanel(item, isLoadingThemes, { busyThemeKeys = null, onToggleIgnore = null } = {}) {
  const themes = Array.isArray(item.themes) ? item.themes : [];
  return h(
    "div",
    { class: "ost-card-themes" },
    isLoadingThemes
      ? h("div", { class: "ost-themes-empty" }, "Завантаження списку OST…")
      : themes.length
      ? themes.map((th) => {
          const isIgnored = Boolean(th.isBanned);
          const tKey = getOverviewThemeKey(item, th);
          const isThemeBusy = Boolean(busyThemeKeys && busyThemeKeys.has(tKey));
          const subText = th.artists?.length
            ? th.artists.join(", ")
            : "Виконавець не вказаний";

          return h(
            "div",
            { class: `ost-theme-row${isIgnored ? " is-ignored" : ""}` },
            h("span", { class: themeChipClass(th.type) }, formatThemeLabel(th)),
            h(
              "div",
              { class: "row-main" },
              h(
                "div",
                { class: "ost-theme-title-line" },
                h("strong", { title: th.title }, th.title),
                isIgnored
                  ? h(
                      "span",
                      {
                        class: "badge caution",
                        title:
                          th.banSource === "track"
                            ? "Трек забанено (прихований від слухачів, метадані збережено в БД)"
                            : "Трек буде пропущено при імпорті та синхронізації OST",
                      },
                      icon("prohibited", "sm"),
                      th.banSource === "track" ? "Забанено" : "Ігноровано",
                    )
                  : null,
              ),
              h(
                "small",
                { title: th.bannedReason ? `${subText} · ${th.bannedReason}` : subText },
                th.bannedReason ? `${subText} · Причина: ${th.bannedReason}` : subText,
              ),
            ),
            h(
              "div",
              { class: "ost-theme-actions" },
              th.spotify
                ? h(
                    "a",
                    {
                      href: th.spotify,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      class: "badge icon-badge spotify",
                      title: "Відкрити у Spotify",
                      "aria-label": "Spotify",
                    },
                    icon("spotify", "sm"),
                  )
                : null,
              typeof onToggleIgnore === "function"
                ? h(
                    "button",
                    {
                      type: "button",
                      class: isIgnored ? "btn sm ost-theme-ignore-btn" : "btn sm subtle ost-theme-ignore-btn",
                      disabled: isThemeBusy,
                      title: isIgnored
                        ? th.banSource === "track"
                          ? "Повернути трек у каталог та етер"
                          : "Прибрати трек зі списку ігнорування"
                        : item.status === "added" && th.trackId
                        ? "Забанити трек (приховати від слухачів і прибрати з етеру зі збереженням даних)"
                        : "Заігнорити трек, щоб не імпортувати його",
                      onclick: () => onToggleIgnore(item, th),
                    },
                    icon(isIgnored ? "refresh" : "prohibited", "sm"),
                    isThemeBusy
                      ? "…"
                      : isIgnored
                      ? th.banSource === "track"
                        ? "Повернути"
                        : "Прибрати"
                      : "Ігнорувати",
                  )
                : null,
            ),
          );
        })
      : h("div", { class: "ost-themes-empty" }, "Список OST порожній"),
  );
}

async function fetchItemThemesOnDemand(item) {
  const qs = new URLSearchParams();
  if (item.hikkaSlug) qs.set("slug", item.hikkaSlug);
  if (item.malId) qs.set("malId", String(item.malId));
  const res = await apiRequest(`/api/admin/ost-overview/themes?${qs.toString()}`);
  item.themes = Array.isArray(res?.themes) ? res.themes : [];
  item.themesCount = item.themes.filter((x) => !x.isBanned).length || item.themes.length;
  item.opCount = item.themes.filter((x) => !x.isBanned && x.type === "OP").length;
  item.edCount = item.themes.filter((x) => !x.isBanned && x.type === "ED").length;
  item.ostCount = item.themes.filter((x) => !x.isBanned && x.type === "OST").length;
  item.ignoredTracksCount = item.themes.filter((x) => x.isBanned).length;
  item._themesLoaded = true;
}

export function createOstOverviewController({ onCountsChanged } = {}) {
  const state = {
    status: "not_added", // not_added | added | ignored | ignored_tracks | all
    q: "",
    sort: "popular",
    year: "",
    season: "",
    mediaType: "",
    page: 1,
    hasNext: false,
    total: 0,
    totalExact: true,
    totalPages: 1,
    items: [],
    counts: { added: 0, ignored: 0, ignoredTracks: 0 },
    batchCount: 100,
    indexStatus: null,
    reindexing: false,
    loading: false,
    loadedOnce: false,
    error: null,
  };

  let requestSeq = 0;
  let searchTimer = null;
  let indexPollTimer = null;
  let hostEl = null;
  const selectedKeys = new Set();
  const expandedKeys = new Set();
  const loadingThemesKeys = new Set();
  const busyKeys = new Set();
  const busyThemeKeys = new Set();

  // ── Live terminal progress console for single / batch / franchise imports ──
  const termState = {
    visible: false,
    running: false,
    stopRequested: false,
    total: 0,
    done: 0,
    okCount: 0,
    errCount: 0,
    tracksAdded: 0,
    lines: [], // capped at 400 entries
  };
  const termLinesHost = h("div", { class: "ost-term-body", role: "log", "aria-live": "polite" });
  const termStatusEl = h("span", { class: "ost-term-status" }, "Готово");
  const termProgressFill = h("div", { class: "ost-term-bar-fill" });
  const termStopBtn = h(
    "button",
    {
      type: "button",
      class: "btn danger sm",
      hidden: true,
      onclick: () => {
        if (!termState.running) return;
        termState.stopRequested = true;
        termStopBtn.disabled = true;
        termLog("Зупинка після завершення поточного тайтлу…", "warn");
      },
    },
    "Зупинити",
  );
  const termCopyBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle sm",
      title: "Скопіювати лог термінала",
      onclick: async () => {
        const text = termState.lines.map((ln) => `[${ln.ts}] ${ln.text}`).join("\n");
        try {
          await navigator.clipboard.writeText(text);
          showToast("Лог імпорту скопійовано", "ok");
        } catch {
          showToast("Не вдалося скопіювати лог", "err");
        }
      },
    },
    "Копіювати",
  );
  const termClearBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle sm",
      title: "Очистити термінал",
      onclick: () => {
        termState.lines = [];
        termLinesHost.replaceChildren();
        termSyncHeader();
      },
    },
    "Очистити",
  );
  const termHideBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle sm",
      title: "Сховати вікно термінала",
      onclick: () => {
        termState.visible = false;
        terminalEl.hidden = true;
      },
    },
    "Сховати",
  );
  const termDotEl = h("span", { class: "ost-term-dot" });
  const terminalEl = h(
    "section",
    { class: "ost-terminal", hidden: true },
    h(
      "div",
      { class: "ost-term-head" },
      h(
        "div",
        { class: "ost-term-title-group" },
        termDotEl,
        h("strong", null, "Термінал імпорту"),
        termStatusEl,
      ),
      h("div", { class: "row-actions" }, termStopBtn, termCopyBtn, termClearBtn, termHideBtn),
    ),
    h("div", { class: "ost-term-bar" }, termProgressFill),
    termLinesHost,
  );

  function termNowStr() {
    try {
      return new Date().toLocaleTimeString("uk-UA", { hour12: false });
    } catch {
      return "";
    }
  }

  function termSyncHeader() {
    terminalEl.hidden = !termState.visible;
    termDotEl.className = `ost-term-dot${termState.running ? " is-running" : termState.errCount > 0 ? " is-err" : " is-ok"}`;
    termStopBtn.hidden = !termState.running;
    if (!termState.running) termStopBtn.disabled = false;
    const pct = termState.total > 0 ? Math.round((termState.done / termState.total) * 100) : 0;
    termProgressFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    if (termState.running) {
      termStatusEl.textContent = `${termState.done}/${termState.total} (${pct}%) · +${termState.tracksAdded} треків${termState.errCount ? ` · помилок: ${termState.errCount}` : ""}`;
    } else if (termState.total > 0) {
      termStatusEl.textContent = `Завершено: ${termState.okCount}/${termState.total} тайтлів · +${termState.tracksAdded} треків${termState.errCount ? ` · помилок: ${termState.errCount}` : ""}`;
    } else {
      termStatusEl.textContent = "Готово";
    }
  }

  function termLog(text, kind = "info") {
    const ts = termNowStr();
    const entry = { ts, text: String(text || ""), kind };
    termState.lines.push(entry);
    if (termState.lines.length > 400) {
      termState.lines.shift();
      if (termLinesHost.firstChild) termLinesHost.firstChild.remove();
    }
    const row = h(
      "div",
      { class: `ost-term-line is-${kind}` },
      h("span", { class: "ost-term-ts" }, ts),
      h("span", { class: "ost-term-txt" }, entry.text),
    );
    termLinesHost.appendChild(row);
    termLinesHost.scrollTop = termLinesHost.scrollHeight;
  }

  function termBegin(total, label) {
    termState.visible = true;
    termState.running = true;
    termState.stopRequested = false;
    termState.total = Math.max(0, Number(total) || 0);
    termState.done = 0;
    termState.okCount = 0;
    termState.errCount = 0;
    termState.tracksAdded = 0;
    if (termState.lines.length > 0) {
      termLog("────────────────────────────────────────", "dim");
    }
    termLog(label, "head");
    termSyncHeader();
  }

  function termLogImportedEntry(imp) {
    const added = Number(imp?.tracksAdded || 0);
    const updated = Number(imp?.tracksUpdated || 0);
    const skipped = Number(imp?.tracksSkippedIgnored || 0);
    const parts = [];
    parts.push(imp?.animeCreated ? "створено тайтл" : "оновлено тайтл");
    parts.push(`треків +${added}`);
    if (updated) parts.push(`оновлено: ${updated}`);
    if (skipped) parts.push(`пропущено ігнор.: ${skipped}`);
    termLog(`  ✓ ${parts.join(" · ")}`, "ok");
    const titles = Array.isArray(imp?.addedTrackTitles) ? imp.addedTrackTitles : [];
    for (const trLabel of titles) {
      termLog(`    + ${trLabel}`, "track");
    }
  }

  function termFinish(extraMsg = null) {
    termState.running = false;
    if (extraMsg) termLog(extraMsg, termState.errCount > 0 ? "warn" : "head");
    termSyncHeader();
  }

  // Persistent DOM nodes inside host so search input keeps focus seamlessly
  const statusTabsEl = h("div", { class: "segmented ost-status-tabs", role: "tablist", "aria-label": "Фільтр статусу тайтлів" });
  const searchInput = h("input", {
    type: "search",
    class: "textbox",
    placeholder: "Пошук за назвою (EN / UA) або MAL ID…",
    "aria-label": "Пошук тайтлів",
  });
  const sortSelect = h(
    "select",
    { class: "select ost-filter-select", "aria-label": "Сортування" },
    h("option", { value: "popular" }, "За популярністю"),
    h("option", { value: "score" }, "За рейтингом"),
    h("option", { value: "newest" }, "Новіші спочатку"),
    h("option", { value: "title" }, "За назвою (А–Я)"),
  );
  const yearInput = h("input", {
    type: "number",
    class: "textbox ost-year-input",
    min: "1960",
    max: "2035",
    placeholder: "Рік",
    "aria-label": "Рік виходу",
  });
  const seasonSelect = h(
    "select",
    { class: "select ost-filter-select", "aria-label": "Сезон" },
    h("option", { value: "" }, "Усі сезони"),
    h("option", { value: "winter" }, "Зима"),
    h("option", { value: "spring" }, "Весна"),
    h("option", { value: "summer" }, "Літо"),
    h("option", { value: "fall" }, "Осінь"),
  );
  const mediaSelect = h(
    "select",
    { class: "select ost-filter-select", "aria-label": "Формат" },
    h("option", { value: "" }, "Усі формати"),
    h("option", { value: "tv" }, "TV"),
    h("option", { value: "movie" }, "Фільм"),
    h("option", { value: "ova" }, "OVA"),
    h("option", { value: "ona" }, "ONA"),
    h("option", { value: "special" }, "Спешл"),
    h("option", { value: "music" }, "Музика"),
  );
  const resetFiltersBtn = h(
    "button",
    {
      type: "button",
      class: "btn sm",
      onclick: () => {
        clearTimeout(searchTimer);
        state.q = "";
        state.year = "";
        state.season = "";
        state.mediaType = "";
        searchInput.value = "";
        yearInput.value = "";
        seasonSelect.value = "";
        mediaSelect.value = "";
        resetAndLoad();
      },
    },
    icon("x", "sm"),
    "Скинути",
  );
  const refreshBtn = h(
    "button",
    {
      type: "button",
      class: "btn sm",
      title: "Оновити список",
      onclick: () => loadPage(state.page),
    },
    icon("refresh", "sm"),
    "Оновити",
  );
  const indexDotEl = h("span", { class: "ost-index-dot", "aria-hidden": "true" });
  const indexTextEl = h("span", { class: "ost-index-text" });
  const indexPillEl = h("span", { class: "ost-index-pill", hidden: true }, indexDotEl, indexTextEl);
  const reindexBtn = h(
    "button",
    {
      type: "button",
      class: "btn sm subtle",
      title: "Оновити індекс Hikka та свіжі релізи (Shift+клік — повний перескан кешу OST)",
      onclick: (ev) => triggerReindex(Boolean(ev?.shiftKey)),
    },
    icon("sync", "sm"),
    "Оновити індекс",
  );
  const indexBarEl = h("div", { class: "ost-index-bar" }, indexPillEl, reindexBtn);

  const bulkBarEl = h("div", { class: "ost-bulk-bar" });
  const listHostEl = h("div", { class: "ost-overview-body" });
  const paginationEl = h("div", { class: "pager-host" });

  searchInput.addEventListener("input", () => {
    state.q = searchInput.value.trim();
    syncFilterControls();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.q = searchInput.value.trim();
      resetAndLoad();
    }, 380);
  });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      clearTimeout(searchTimer);
      state.q = searchInput.value.trim();
      resetAndLoad();
    }
  });
  sortSelect.addEventListener("change", () => {
    state.sort = sortSelect.value;
    resetAndLoad();
  });
  yearInput.addEventListener("change", () => {
    state.year = yearInput.value.trim();
    resetAndLoad();
  });
  seasonSelect.addEventListener("change", () => {
    state.season = seasonSelect.value;
    resetAndLoad();
  });
  mediaSelect.addEventListener("change", () => {
    state.mediaType = mediaSelect.value;
    resetAndLoad();
  });

  function syncFilterControls() {
    const isLocalAdded = state.status === "added";
    const isLocalIgnored = state.status === "ignored";
    const isIgnoredTracks = state.status === "ignored_tracks";
    yearInput.disabled = isLocalAdded || isIgnoredTracks;
    seasonSelect.disabled = isLocalAdded || isIgnoredTracks;
    mediaSelect.disabled = isLocalAdded || isLocalIgnored || isIgnoredTracks;
    searchInput.placeholder = isIgnoredTracks
      ? "Пошук за назвою треку, виконавцем або тайтлом…"
      : "Пошук за назвою (EN / UA) або MAL ID…";

    const hasActiveFilter = Boolean(state.q || state.year || state.season || state.mediaType);
    resetFiltersBtn.hidden = !hasActiveFilter;
    refreshBtn.disabled = state.loading;
    reindexBtn.disabled = state.loading || state.reindexing;
  }

  function fmtInt(val) {
    return Number(val || 0).toLocaleString("uk-UA");
  }

  function renderIndexStatusBar() {
    const st = state.indexStatus;
    reindexBtn.disabled = state.loading || state.reindexing;
    if (!st) {
      indexPillEl.hidden = true;
      return;
    }
    if (st.scanning) {
      indexPillEl.hidden = false;
      indexDotEl.className = "ost-index-dot is-scanning";
      if (st.phase === "list" && st.rawPagesTotal > 0) {
        const pct = Math.round((st.rawPagesDone / st.rawPagesTotal) * 100);
        indexTextEl.textContent = `Індекс Hikka: ${st.rawPagesDone}/${st.rawPagesTotal} стор. (${pct}%)`;
      } else if (st.phase === "ost" && st.ostScanTotal > 0) {
        const pct = Math.round((st.ostScanDone / st.ostScanTotal) * 100);
        indexTextEl.textContent = `Фоновий скан OST: ${fmtInt(st.ostScanDone)}/${fmtInt(st.ostScanTotal)} (${pct}%)`;
      } else {
        indexTextEl.textContent = "Фонове оновлення індексу…";
      }
      indexPillEl.title = "Фонова індексація виконується автоматично й зберігається на диску";
      return;
    }
    if (Number(st.totalChecked || 0) > 0) {
      indexPillEl.hidden = false;
      indexDotEl.className = "ost-index-dot is-ready";
      indexTextEl.textContent = `Кеш OST: ${fmtInt(st.withOst)} з OST · ${fmtInt(st.withoutOst)} без OST`;
      indexPillEl.title = "Збережено на диску (storage/ost_overview_cache.json.gz) — порожні тайтли пропускаються миттєво";
    } else {
      indexPillEl.hidden = true;
    }
  }

  function scheduleIndexStatusPoll() {
    clearTimeout(indexPollTimer);
    indexPollTimer = null;
    if (!state.indexStatus?.scanning || !hostEl || !hostEl.isConnected) return;
    indexPollTimer = setTimeout(async () => {
      if (!hostEl || !hostEl.isConnected) return;
      try {
        const qs = new URLSearchParams({ sort: state.sort });
        if (state.q) qs.set("q", state.q);
        if (state.year) qs.set("year", state.year);
        if (state.season) qs.set("season", state.season);
        if (state.mediaType) qs.set("mediaType", state.mediaType);
        const nextSt = await apiRequest(`/api/admin/ost-overview/index-status?${qs.toString()}`);
        const wasScanning = Boolean(state.indexStatus?.scanning);
        state.indexStatus = nextSt || null;
        renderIndexStatusBar();
        if (nextSt?.scanning) {
          scheduleIndexStatusPoll();
        } else if (
          wasScanning &&
          state.status === "not_added" &&
          !state.loading &&
          busyKeys.size === 0 &&
          !termState.running &&
          state.items.length === 0
        ) {
          loadPage(1);
        }
      } catch {
        // Silent retry pause on transient error
      }
    }, 2500);
  }

  async function triggerReindex(full = false) {
    if (state.reindexing || state.loading) return;
    state.reindexing = true;
    renderIndexStatusBar();
    try {
      await apiRequest(`/api/admin/ost-overview/reindex?full=${full ? "true" : "false"}`, {
        method: "POST",
      });
      showToast(
        full
          ? "Увесь дисковий кеш OST очищено — запускаємо повний перескан…"
          : "Індекс Hikka та свіжі релізи оновлено — перезавантажуємо…",
        "info",
      );
      await loadPage(1);
    } catch (err) {
      showToast(err.message || "Не вдалося оновити індекс OST", "err");
    } finally {
      state.reindexing = false;
      renderIndexStatusBar();
    }
  }

  function renderStatusTabs() {
    const defs = [
      { id: "not_added", label: "Ще не додані", count: null },
      { id: "added", label: "Вже додані", count: state.counts.added },
      { id: "ignored", label: "Ігноровані", count: state.counts.ignored },
      { id: "ignored_tracks", label: "Ігноровані треки", count: state.counts.ignoredTracks },
      { id: "all", label: "Усі", count: null },
    ];
    statusTabsEl.replaceChildren(
      ...defs.map((d) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(state.status === d.id),
            onclick: () => {
              if (state.status === d.id) return;
              state.status = d.id;
              selectedKeys.clear();
              syncFilterControls();
              resetAndLoad();
            },
          },
          d.label,
          d.count !== null ? h("span", { class: "ost-tab-count num" }, String(d.count)) : null,
        ),
      ),
    );
  }

  function buildIgnorePayload(item) {
    return {
      malId: item.malId ?? null,
      hikkaSlug: item.hikkaSlug || null,
      animethemesId: item.animethemesId ?? null,
      title: item.title || item.displayTitle || "Unknown",
      titleUa: item.titleUa || null,
      poster: item.poster || null,
      year: item.year ?? null,
      season: item.season || null,
      themesCount: Number(item.themesCount || (item.themes || []).length || 0),
    };
  }

  function buildImportEntry(item) {
    return {
      animethemesId: item.animethemesId ?? null,
      malId: item.malId ?? null,
      hikkaSlug: item.hikkaSlug || null,
      title: item.title || item.displayTitle,
      titleJa: item.titleJa || null,
      titleUa: item.titleUa || null,
      poster: item.poster || null,
      year: item.year ?? null,
      season: item.season || null,
      mediaType: item.mediaType || null,
      animeStatus: item.animeStatus || null,
      episodes: item.episodes ?? null,
      score: item.score ?? null,
      studio: item.studio || null,
      genres: Array.isArray(item.genres) && item.genres.length ? item.genres : null,
      hasFranchise: typeof item.hasFranchise === "boolean" ? item.hasFranchise : null,
      source: item.source || null,
      themes: Array.isArray(item.themes) ? item.themes : [],
    };
  }

  async function importSingleItem(item) {
    const key = getOverviewItemKey(item);
    if (busyKeys.has(key)) return;
    busyKeys.add(key);
    renderContent();
    const label = item.displayTitle || item.title;
    const standalone = !termState.running;
    if (standalone) {
      termBegin(1, `$ імпорт: «${label}»${item.malId ? ` (MAL #${item.malId})` : ""}`);
    }
    try {
      const res = await apiRequest("/api/admin/animethemes/import-batch", {
        method: "POST",
        body: { entries: [buildImportEntry(item)], enrichHikka: !item.hikkaSlug },
      });
      const imp = res.imported?.[0];
      const errItem = res.errors?.[0];
      if (!imp && errItem) {
        throw new Error(errItem.error || "Помилка додавання аніме");
      }
      const addedTracks = imp?.tracksAdded || 0;
      const skippedIgnored = imp?.tracksSkippedIgnored || 0;
      const wasIgnored = item.status === "ignored";
      const trackBits = [];
      if (addedTracks) trackBits.push(`+${addedTracks} OST`);
      if (skippedIgnored) trackBits.push(`пропущено ігнорованих: ${skippedIgnored}`);
      if (standalone) {
        termState.done = 1;
        termState.okCount = 1;
        termState.tracksAdded = addedTracks;
        termLogImportedEntry(imp);
        termFinish("Готово.");
      }
      showToast(
        `Додано «${label}»${trackBits.length ? ` (${trackBits.join(", ")})` : ""}`,
        "ok",
      );
      selectedKeys.delete(key);
      state.counts.added = (state.counts.added || 0) + (imp?.animeCreated ? 1 : 0);
      if (wasIgnored) {
        state.counts.ignored = Math.max(0, (state.counts.ignored || 0) - 1);
      }

      if (state.status === "not_added" || state.status === "ignored") {
        state.items = state.items.filter((x) => getOverviewItemKey(x) !== key);
        state.total = Math.max(0, state.total - 1);
      } else {
        item.status = "added";
        item.existingAnimeId = imp?.animeId || item.existingAnimeId;
        item.existingTracksCount = (item.existingTracksCount || 0) + addedTracks;
        item.ignoredId = null;
      }

      await fetchCatalog();
      if (typeof onCountsChanged === "function") onCountsChanged(state.counts);
      renderStatusTabs();
      renderContent();
    } catch (err) {
      if (standalone) {
        termState.done = 1;
        termState.errCount = 1;
        termLog(`  ✕ Помилка: ${err.message || "Помилка додавання аніме"}`, "err");
        termFinish("Завершено з помилкою.");
      }
      showToast(err.message || "Помилка додавання аніме", "err");
    } finally {
      busyKeys.delete(key);
      renderContent();
    }
  }

  async function ignoreSingleItem(item) {
    const key = getOverviewItemKey(item);
    if (busyKeys.has(key)) return;
    busyKeys.add(key);
    renderContent();
    try {
      const res = await apiRequest("/api/admin/ignored-animes", {
        method: "POST",
        body: buildIgnorePayload(item),
      });
      showToast(`«${item.displayTitle || item.title}» додано в ігнор`, "info");
      selectedKeys.delete(key);
      if (res?.created) {
        state.counts.ignored = (state.counts.ignored || 0) + 1;
      }

      if (state.status === "not_added") {
        state.items = state.items.filter((x) => getOverviewItemKey(x) !== key);
        state.total = Math.max(0, state.total - 1);
      } else {
        item.status = "ignored";
        item.ignoredId = res?.item?.ignoredId || res?.item?.id || null;
      }

      if (typeof onCountsChanged === "function") onCountsChanged(state.counts);
      renderStatusTabs();
      renderContent();
    } catch (err) {
      showToast(err.message || "Не вдалося заігнорити тайтл", "err");
    } finally {
      busyKeys.delete(key);
      renderContent();
    }
  }

  async function unignoreSingleItem(item) {
    const key = getOverviewItemKey(item);
    if (!item.ignoredId || busyKeys.has(key)) return;
    busyKeys.add(key);
    renderContent();
    try {
      await apiRequest(`/api/admin/ignored-animes/${encodeURIComponent(item.ignoredId)}`, {
        method: "DELETE",
      });
      showToast(`«${item.displayTitle || item.title}» прибрано з ігнору`, "ok");
      state.counts.ignored = Math.max(0, (state.counts.ignored || 0) - 1);

      if (state.status === "ignored") {
        state.items = state.items.filter((x) => getOverviewItemKey(x) !== key);
        state.total = Math.max(0, state.total - 1);
      } else {
        item.status = "not_added";
        item.ignoredId = null;
        item.reason = null;
      }

      if (typeof onCountsChanged === "function") onCountsChanged(state.counts);
      renderStatusTabs();
      renderContent();
    } catch (err) {
      showToast(err.message || "Не вдалося прибрати з ігнору", "err");
    } finally {
      busyKeys.delete(key);
      renderContent();
    }
  }

  async function syncAddedItem(item) {
    const key = getOverviewItemKey(item);
    if (!item.existingAnimeId || busyKeys.has(key)) return;
    busyKeys.add(key);
    renderContent();
    try {
      const res = await apiRequest(
        `/api/animes/${encodeURIComponent(item.existingAnimeId)}/sync-animethemes`,
        { method: "POST" },
      );
      const skippedTxt = res.tracksSkippedIgnored ? `, пропущено ігнорованих: ${res.tracksSkippedIgnored}` : "";
      showToast(
        `Оновлено OST: +${res.tracksAdded || 0} нових, оновлено ${res.tracksUpdated || 0}${skippedTxt}`,
        "ok",
      );
      await fetchCatalog();
      await loadPage(state.page);
    } catch (err) {
      showToast(err.message || "Помилка оновлення OST", "err");
    } finally {
      busyKeys.delete(key);
      renderContent();
    }
  }

  function recomputeItemThemeCounts(item) {
    const themes = Array.isArray(item.themes) ? item.themes : [];
    const ignoredCnt = themes.filter((x) => x.isBanned).length;
    item.ignoredTracksCount = ignoredCnt;
    if (item.status === "added") {
      const active = themes.filter((x) => !x.isBanned);
      item.themesCount = active.length;
      item.existingTracksCount = active.length;
      item.opCount = active.filter((x) => x.type === "OP").length;
      item.edCount = active.filter((x) => x.type === "ED").length;
      item.ostCount = active.filter((x) => x.type === "OST").length;
    }
  }

  async function toggleThemeIgnore(item, theme, { onChanged } = {}) {
    const tKey = getOverviewThemeKey(item, theme);
    if (!tKey || busyThemeKeys.has(tKey)) return;
    busyThemeKeys.add(tKey);
    if (typeof onChanged === "function") onChanged();
    else renderContent();

    try {
      if (theme.isBanned) {
        const entryId = theme.ignoredTrackId || theme.trackId;
        if (!entryId) return;
        const res = await apiRequest(`/api/admin/ignored-tracks/${encodeURIComponent(entryId)}`, {
          method: "DELETE",
        });
        const wasPreImport = res?.kind === "pre_import" || theme.banSource === "pre_import";
        theme.isBanned = false;
        theme.banSource = null;
        theme.ignoredTrackId = null;
        theme.bannedReason = null;
        if (wasPreImport && item.status === "added" && !theme.trackId) {
          item.themes = (item.themes || []).filter((x) => x !== theme);
        }
        recomputeItemThemeCounts(item);
        state.counts.ignoredTracks = Math.max(0, (state.counts.ignoredTracks || 0) - 1);
        if (res?.kind === "track") {
          showToast(`«${theme.title}» повернуто в каталог та етер`, "ok");
          await fetchCatalog();
        } else {
          showToast(
            item.status === "added"
              ? `«${theme.title}» прибрано з ігнору (натисніть «Оновити OST», щоб додати)`
              : `«${theme.title}» прибрано з ігнору`,
            "ok",
          );
        }
      } else {
        const res = await apiRequest("/api/admin/ignored-tracks", {
          method: "POST",
          body: {
            trackId: theme.trackId || null,
            animeId: item.existingAnimeId || null,
            malId: item.malId ?? null,
            hikkaSlug: item.hikkaSlug || null,
            animethemesId: item.animethemesId ?? null,
            animeTitle: item.title || item.displayTitle || null,
            animeTitleUa: item.titleUa || null,
            animePoster: item.poster || null,
            slug: theme.slug || null,
            type: theme.type || null,
            typeNumber: theme.typeNumber ?? null,
            title: theme.title || null,
            artists: Array.isArray(theme.artists) ? theme.artists : null,
          },
        });
        const saved = res?.item || {};
        theme.isBanned = true;
        theme.banSource = res?.kind || saved.kind || "pre_import";
        theme.ignoredTrackId = saved.id || theme.trackId || null;
        if (saved.trackId) theme.trackId = saved.trackId;
        theme.bannedReason = saved.reason || null;
        recomputeItemThemeCounts(item);
        if (res?.created) {
          state.counts.ignoredTracks = (state.counts.ignoredTracks || 0) + 1;
        }
        if (theme.banSource === "track") {
          showToast(`«${theme.title}» забанено та приховано з етеру й каталогу`, "info");
          await fetchCatalog();
        } else {
          showToast(`«${theme.title}» додано в ігнор (пропускатиметься при імпорті)`, "info");
        }
      }

      if (typeof onCountsChanged === "function") onCountsChanged(state.counts);
      renderStatusTabs();
    } catch (err) {
      showToast(err.message || "Не вдалося оновити статус ігнору треку", "err");
    } finally {
      busyThemeKeys.delete(tKey);
      if (typeof onChanged === "function") onChanged();
      else renderContent();
    }
  }

  async function unignoreTrackEntry(entry) {
    const entryId = entry?.id || entry?.trackId || entry?.ignoredId;
    if (!entryId || busyKeys.has(`tr:${entryId}`)) return;
    const bKey = `tr:${entryId}`;
    busyKeys.add(bKey);
    renderContent();
    try {
      const res = await apiRequest(`/api/admin/ignored-tracks/${encodeURIComponent(entryId)}`, {
        method: "DELETE",
      });
      state.items = state.items.filter((x) => (x.id || x.trackId || x.ignoredId) !== entryId);
      state.total = Math.max(0, state.total - 1);
      state.counts.ignoredTracks = Math.max(0, (state.counts.ignoredTracks || 0) - 1);
      if (res?.kind === "track" || entry.kind === "track") {
        showToast(`«${entry.title}» повернуто в каталог та етер`, "ok");
        await fetchCatalog();
      } else {
        showToast(`«${entry.title}» прибрано з ігнору`, "ok");
      }
      if (typeof onCountsChanged === "function") onCountsChanged(state.counts);
      renderStatusTabs();
    } catch (err) {
      showToast(err.message || "Не вдалося прибрати трек з ігнору", "err");
    } finally {
      busyKeys.delete(bKey);
      renderContent();
    }
  }

  async function toggleExpandThemes(item) {
    const key = getOverviewItemKey(item);
    if (expandedKeys.has(key)) {
      expandedKeys.delete(key);
      renderContent();
      return;
    }
    expandedKeys.add(key);

    // Lazy-load OST list for ignored items (which store metadata only in DB)
    if (
      item.status === "ignored" &&
      (!Array.isArray(item.themes) || item.themes.length === 0) &&
      (item.hikkaSlug || item.malId) &&
      !item._themesLoaded
    ) {
      loadingThemesKeys.add(key);
      renderContent();
      try {
        await fetchItemThemesOnDemand(item);
      } catch (err) {
        showToast(err.message || "Не вдалося завантажити список OST", "err");
      } finally {
        loadingThemesKeys.delete(key);
      }
    }
    renderContent();
  }

  function applyItemChangeToMainList(updatedItem) {
    const key = getOverviewItemKey(updatedItem);
    if (!key) return;
    if (updatedItem.status !== "not_added") {
      selectedKeys.delete(key);
    }

    const idx = state.items.findIndex((x) => getOverviewItemKey(x) === key);
    if (idx === -1) return;

    if (
      (state.status === "not_added" && updatedItem.status !== "not_added") ||
      (state.status === "ignored" && updatedItem.status !== "ignored") ||
      (state.status === "added" && updatedItem.status !== "added")
    ) {
      state.items.splice(idx, 1);
      if (state.status === "ignored" || state.status === "added") {
        state.total = Math.max(0, state.total - 1);
      }
      return;
    }

    const target = state.items[idx];
    target.status = updatedItem.status;
    target.existingAnimeId = updatedItem.existingAnimeId ?? target.existingAnimeId ?? null;
    target.existingTracksCount = updatedItem.existingTracksCount ?? target.existingTracksCount ?? 0;
    target.ignoredId = updatedItem.ignoredId ?? null;
    target.reason = updatedItem.reason ?? null;
  }

  function openFranchiseDialog(seedItem) {
    const fState = {
      loading: true,
      error: null,
      hasFranchise: true,
      items: [],
      onlyWithOst: true,
      statusFilter: "all",
      query: "",
    };
    const fSelected = new Set();
    const fExpanded = new Set();
    const fLoadingThemes = new Set();
    const fBusy = new Set();
    let closed = false;
    let shouldRefreshMainOnClose = false;
    let reqId = 0;

    const controlsEl = h("div", { class: "ost-franchise-controls" });
    const listEl = h("div", { class: "ost-franchise-list" });
    const footerBulkEl = h("div", { class: "ost-franchise-footer-bulk" });
    const closeBtn = h(
      "button",
      {
        type: "button",
        class: "btn",
        autofocus: true,
        onclick: () => dlg.close(""),
      },
      "Закрити",
    );

    const searchBox = h("input", {
      type: "search",
      class: "textbox",
      placeholder: "Пошук частин франшизи за назвою або MAL ID…",
      "aria-label": "Пошук частин франшизи",
    });
    searchBox.addEventListener("input", () => {
      fState.query = searchBox.value.trim();
      renderDialogListAndBars();
    });

    function getSelectedTargets() {
      return fState.items.filter(
        (it) => it.status === "not_added" && fSelected.has(getOverviewItemKey(it)),
      );
    }

    function updateMainOverview(changedItems, { deltaAdded = 0, deltaIgnored = 0, markRefresh = false } = {}) {
      if (deltaAdded) {
        state.counts.added = Math.max(0, (state.counts.added || 0) + deltaAdded);
      }
      if (deltaIgnored) {
        state.counts.ignored = Math.max(0, (state.counts.ignored || 0) + deltaIgnored);
      }
      for (const ch of changedItems) {
        applyItemChangeToMainList(ch);
      }
      if (markRefresh) {
        shouldRefreshMainOnClose = true;
      }
      if (typeof onCountsChanged === "function") onCountsChanged(state.counts);
      renderStatusTabs();
      renderContent();
    }

    async function importFranchiseItems(targets) {
      if (!targets.length) return;
      const keys = targets.map(getOverviewItemKey);
      if (keys.some((k) => fBusy.has(k))) return;
      keys.forEach((k) => fBusy.add(k));
      renderDialog();
      termBegin(targets.length, `$ імпорт франшизи: ${targets.length} частин(и)`);
      let deltaAdded = 0;
      let deltaIgnored = 0;
      let totalTracks = 0;
      let totalSkippedIgnored = 0;
      const succeededItems = [];
      const errorsList = [];
      let printedCount = 0;
      const flushFranchiseRows = (results) => {
        if (!Array.isArray(results)) return;
        let changed = false;
        while (printedCount < results.length && printedCount < targets.length) {
          const i = printedCount;
          printedCount += 1;
          changed = true;
          const it = targets[i];
          const itKey = getOverviewItemKey(it);
          const label = it.displayTitle || it.title;
          termLog(`[${i + 1}/${targets.length}] ${label}${it.malId ? ` (MAL #${it.malId})` : ""}…`, "info");
          try {
            const { result: imp, error } = results[i] || {};
            if (!imp && error) {
              throw new Error(error || "Помилка додавання");
            }
            if (!imp) {
              termState.errCount += 1;
              errorsList.push({ title: label, error: "Порожня відповідь сервера" });
              termLog("  ✕ Помилка: порожня відповідь сервера", "err");
            } else {
              const wasIgnored = it.status === "ignored";
              const addedTracks = Number(imp.tracksAdded || 0);
              totalTracks += addedTracks;
              totalSkippedIgnored += Number(imp.tracksSkippedIgnored || 0);
              if (imp.animeCreated) deltaAdded += 1;
              if (wasIgnored) deltaIgnored -= 1;

              it.status = "added";
              it.existingAnimeId = imp.animeId || it.existingAnimeId || null;
              it.existingTracksCount = (it.existingTracksCount || 0) + addedTracks;
              it.ignoredId = null;
              it.reason = null;
              fSelected.delete(itKey);
              succeededItems.push(it);
              termState.okCount += 1;
              termState.tracksAdded += addedTracks;
              termLogImportedEntry(imp);
            }
          } catch (err) {
            termState.errCount += 1;
            errorsList.push({ title: label, error: err.message || "Помилка" });
            termLog(`  ✕ Помилка: ${err.message || "Не вдалося додати"}`, "err");
          } finally {
            termState.done = printedCount;
            fBusy.delete(itKey);
          }
        }
        if (changed) {
          termSyncHeader();
          if (!closed) renderDialog();
        }
      };

      try {
        const batch = await submitImport(
          {
            entries: targets.map(buildImportEntry),
            enrichHikka: targets.some((it) => !it.hikkaSlug),
          },
          () => termState.stopRequested,
          (job) => {
            flushFranchiseRows(job?.results);
            if (typeof job?.done === "number" && job.done > termState.done) {
              termState.done = job.done;
              termSyncHeader();
            }
          },
        );
        flushFranchiseRows(batch?.results);
        if (printedCount < targets.length) {
          termLog("Імпорт франшизи зупинено користувачем.", "warn");
        }

        const skipSuffix = totalSkippedIgnored ? `, пропущено ігнорованих: ${totalSkippedIgnored}` : "";
        if (succeededItems.length === 1 && !errorsList.length) {
          const single = succeededItems[0];
          showToast(
            `Додано «${single.displayTitle || single.title}»${
              totalTracks || totalSkippedIgnored ? ` (+${totalTracks} OST${skipSuffix})` : ""
            }`,
            "ok",
          );
        } else if (succeededItems.length > 0) {
          const errSuffix = errorsList.length ? ` (помилок: ${errorsList.length})` : "";
          showToast(
            `Додано частин франшизи: ${succeededItems.length}, треків: +${totalTracks}${skipSuffix}${errSuffix}`,
            errorsList.length ? "info" : "ok",
            4500,
          );
        } else if (errorsList.length) {
          showToast(errorsList[0]?.error || "Помилка додавання частин франшизи", "err");
        }

        if (succeededItems.length) {
          updateMainOverview(succeededItems, {
            deltaAdded,
            deltaIgnored,
            markRefresh: state.status === "added",
          });
          await fetchCatalog();
        }
        termFinish(`Готово: ${succeededItems.length}/${targets.length} частин · треків +${totalTracks}${skipSuffix}.`);
      } catch (err) {
        termLog(`✕ Критична помилка: ${err.message || "Невідома помилка"}`, "err");
        termFinish("Завершено з помилкою.");
        showToast(err.message || "Помилка додавання частин франшизи", "err");
      } finally {
        keys.forEach((k) => fBusy.delete(k));
        if (!closed) renderDialog();
      }
    }

    async function ignoreFranchiseItems(targets) {
      if (!targets.length) return;
      const keys = targets.map(getOverviewItemKey);
      if (keys.some((k) => fBusy.has(k))) return;
      keys.forEach((k) => fBusy.add(k));
      renderDialog();
      try {
        let deltaIgnored = 0;
        if (targets.length === 1) {
          const single = targets[0];
          const res = await apiRequest("/api/admin/ignored-animes", {
            method: "POST",
            body: buildIgnorePayload(single),
          });
          if (res?.created) deltaIgnored += 1;
          single.status = "ignored";
          single.ignoredId = res?.item?.ignoredId || res?.item?.id || null;
          fSelected.delete(getOverviewItemKey(single));
          showToast(`«${single.displayTitle || single.title}» додано в ігнор`, "info");
        } else {
          const res = await apiRequest("/api/admin/ignored-animes/batch", {
            method: "POST",
            body: { entries: targets.map(buildIgnorePayload) },
          });
          const ignoredList = Array.isArray(res?.ignored) ? res.ignored : [];
          const byMal = new Map(
            ignoredList.filter((x) => x?.malId != null).map((x) => [Number(x.malId), x]),
          );
          targets.forEach((it, idx) => {
            const ign =
              (it.malId != null ? byMal.get(Number(it.malId)) : null) || ignoredList[idx] || null;
            if (it.status !== "ignored") deltaIgnored += 1;
            it.status = "ignored";
            it.ignoredId = ign?.ignoredId || ign?.id || null;
            fSelected.delete(getOverviewItemKey(it));
          });
          showToast(`Додано в ігнор: ${res?.count || targets.length}`, "info");
        }

        updateMainOverview(targets, {
          deltaIgnored,
          markRefresh: state.status === "ignored",
        });
      } catch (err) {
        showToast(err.message || "Не вдалося заігнорити частини франшизи", "err");
      } finally {
        keys.forEach((k) => fBusy.delete(k));
        if (!closed) renderDialog();
      }
    }

    async function unignoreFranchiseItem(item) {
      const key = getOverviewItemKey(item);
      if (!item.ignoredId || fBusy.has(key)) return;
      fBusy.add(key);
      renderDialog();
      try {
        await apiRequest(`/api/admin/ignored-animes/${encodeURIComponent(item.ignoredId)}`, {
          method: "DELETE",
        });
        item.status = "not_added";
        item.ignoredId = null;
        item.reason = null;
        showToast(`«${item.displayTitle || item.title}» прибрано з ігнору`, "ok");
        updateMainOverview([item], {
          deltaIgnored: -1,
          markRefresh: state.status === "not_added",
        });
      } catch (err) {
        showToast(err.message || "Не вдалося прибрати з ігнору", "err");
      } finally {
        fBusy.delete(key);
        if (!closed) renderDialog();
      }
    }

    async function syncFranchiseItem(item) {
      const key = getOverviewItemKey(item);
      if (!item.existingAnimeId || fBusy.has(key)) return;
      fBusy.add(key);
      renderDialog();
      try {
        const res = await apiRequest(
          `/api/animes/${encodeURIComponent(item.existingAnimeId)}/sync-animethemes`,
          { method: "POST" },
        );
        const addedTracks = Number(res.tracksAdded || 0);
        const skippedTxt = res.tracksSkippedIgnored ? `, пропущено ігнорованих: ${res.tracksSkippedIgnored}` : "";
        item.existingTracksCount = (item.existingTracksCount || 0) + addedTracks;
        showToast(`Оновлено OST: +${addedTracks} нових, оновлено ${res.tracksUpdated || 0}${skippedTxt}`, "ok");
        updateMainOverview([item], { markRefresh: state.status === "added" });
        await fetchCatalog();
      } catch (err) {
        showToast(err.message || "Помилка оновлення OST", "err");
      } finally {
        fBusy.delete(key);
        if (!closed) renderDialog();
      }
    }

    async function toggleFranchiseThemes(item) {
      const key = getOverviewItemKey(item);
      if (fExpanded.has(key)) {
        fExpanded.delete(key);
        renderDialogListAndBars();
        return;
      }
      fExpanded.add(key);
      if (
        (!Array.isArray(item.themes) || item.themes.length === 0) &&
        (item.malId || item.hikkaSlug) &&
        !item._themesLoaded
      ) {
        fLoadingThemes.add(key);
        renderDialogListAndBars();
        try {
          await fetchItemThemesOnDemand(item);
        } catch (err) {
          showToast(err.message || "Не вдалося завантажити список OST", "err");
        } finally {
          fLoadingThemes.delete(key);
        }
      }
      if (!closed) renderDialog();
    }

    function renderFooterBulk() {
      const selectedTargets = getSelectedTargets();
      const anyBusy = fBusy.size > 0;
      if (!selectedTargets.length) {
        footerBulkEl.hidden = true;
        footerBulkEl.replaceChildren();
        return;
      }
      footerBulkEl.hidden = false;
      footerBulkEl.replaceChildren(
        h(
          "button",
          {
            type: "button",
            class: "btn accent",
            disabled: anyBusy,
            onclick: () => importFranchiseItems(selectedTargets),
          },
          icon("add", "sm"),
          `Додати обрані (${selectedTargets.length})`,
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn",
            disabled: anyBusy,
            onclick: () => ignoreFranchiseItems(selectedTargets),
          },
          icon("prohibited", "sm"),
          `Ігнорувати обрані (${selectedTargets.length})`,
        ),
      );
    }

    function renderFranchiseRow(item, idx) {
      const key = getOverviewItemKey(item);
      const isBusy = fBusy.has(key);
      const isOpen = fExpanded.has(key);
      const isLoadingThemes = fLoadingThemes.has(key);
      const isSelectable = item.status === "not_added";
      const isSelected = fSelected.has(key);
      const themes = Array.isArray(item.themes) ? item.themes : [];

      const seasonText = [
        item.season ? SEASON_LABELS[item.season] || item.season : "",
        item.year || "",
      ]
        .filter(Boolean)
        .join(" ");

      const rowActions = [];
      if (item.status === "not_added") {
        rowActions.push(
          h(
            "button",
            {
              type: "button",
              class: "btn sm accent",
              disabled: isBusy,
              onclick: () => importFranchiseItems([item]),
            },
            icon("add", "sm"),
            isBusy ? "Додавання…" : "Додати",
          ),
          h(
            "button",
            {
              type: "button",
              class: "btn sm",
              disabled: isBusy,
              title: "Заігнорити цю частину",
              onclick: () => ignoreFranchiseItems([item]),
            },
            icon("prohibited", "sm"),
            "Ігнорувати",
          ),
        );
      } else if (item.status === "added") {
        rowActions.push(
          h(
            "button",
            {
              type: "button",
              class: "btn sm",
              disabled: isBusy || !item.existingAnimeId,
              title: "Допарсити нові OP/ED з AnimeThemes / Hikka",
              onclick: () => syncFranchiseItem(item),
            },
            icon("refresh", "sm"),
            isBusy ? "Оновлення…" : "Оновити OST",
          ),
        );
      } else if (item.status === "ignored") {
        rowActions.push(
          h(
            "button",
            {
              type: "button",
              class: "btn sm",
              disabled: isBusy || !item.ignoredId,
              onclick: () => unignoreFranchiseItem(item),
            },
            icon("refresh", "sm"),
            "Прибрати з ігнору",
          ),
          h(
            "button",
            {
              type: "button",
              class: "btn sm accent",
              disabled: isBusy,
              onclick: () => importFranchiseItems([item]),
            },
            icon("add", "sm"),
            "Додати",
          ),
        );
      }

      rowActions.push(
        h(
          "button",
          {
            type: "button",
            class: `btn subtle sm ost-expand-btn${isOpen ? " is-open" : ""}`,
            "aria-expanded": String(isOpen),
            onclick: () => toggleFranchiseThemes(item),
          },
          icon("note", "sm"),
          `OST (${item.themesCount ?? themes.length})`,
          h("span", { class: "ost-expand-chev", "aria-hidden": "true" }, icon("chevronDown", "sm")),
        ),
      );

      const statusClass =
        item.status === "added" ? " is-added" : item.status === "ignored" ? " is-ignored" : "";
      const deferClass = idx >= 6 && !isOpen ? " ost-franchise-deferred" : "";

      return h(
        "article",
        { class: `card ost-franchise-item${statusClass}${item.isSeed ? " is-seed" : ""}${deferClass}` },
        h(
          "div",
          { class: "ost-franchise-main" },
          isSelectable
            ? h("input", {
                type: "checkbox",
                class: "ost-select-cb",
                checked: isSelected,
                disabled: isBusy,
                "aria-label": `Обрати ${item.displayTitle || item.title}`,
                onchange: (e) => {
                  if (e.target.checked) fSelected.add(key);
                  else fSelected.delete(key);
                  renderDialogSelectionAndFooter();
                },
              })
            : null,
          createPosterEl(item.poster, item.displayTitle || item.title, "thumb poster"),
          h(
            "div",
            { class: "ost-card-info" },
            h(
              "div",
              { class: "ost-franchise-title-row" },
              h("h3", { title: item.displayTitle || item.title }, item.displayTitle || item.title),
              item.isSeed ? h("span", { class: "badge" }, "Поточний") : null,
            ),
            (() => {
              const orig = getAnimeOriginalTitle(item, getAnimeTitleLang());
              return item.titleUa && orig && item.titleUa !== orig
                ? h("p", { class: "ost-card-orig", title: orig }, orig)
                : null;
            })(),
            h(
              "div",
              { class: "anime-card-badges" },
              renderStatusBadge(item.status),
              h("span", { class: "badge" }, formatOstBreakdown(item)),
              item.ignoredTracksCount > 0
                ? h(
                    "span",
                    { class: "badge caution", title: "Кількість ігнорованих або забанених треків у цьому тайтлі" },
                    icon("prohibited", "sm"),
                    `Ігнор. треків: ${item.ignoredTracksCount}`,
                  )
                : null,
              seasonText ? h("span", { class: "badge" }, seasonText) : null,
              item.mediaType
                ? h("span", { class: "badge" }, MEDIA_LABELS[item.mediaType] || item.mediaType.toUpperCase())
                : null,
              item.score ? h("span", { class: "badge" }, `★ ${item.score}`) : null,
              item.malId ? h("span", { class: "badge" }, `MAL #${item.malId}`) : null,
            ),
          ),
        ),
        h("div", { class: "ost-card-actions" }, ...rowActions),
        isOpen
          ? renderThemesPanel(item, isLoadingThemes, {
              busyThemeKeys,
              onToggleIgnore: (it, th) =>
                toggleThemeIgnore(it, th, {
                  onChanged: () => {
                    shouldRefreshMainOnClose = true;
                    if (!closed) renderDialog();
                  },
                }),
            })
          : null,
      );
    }

    const selectionBarEl = h("div", { class: "ost-franchise-sel-bar" });

    function getVisibleItems() {
      return filterFranchiseItems(fState.items, {
        onlyWithOst: fState.onlyWithOst,
        status: fState.statusFilter,
        query: fState.query,
      });
    }

    function renderDialogSelectionAndFooter(visibleItems = getVisibleItems()) {
      const visibleSelectable = visibleItems.filter((it) => it.status === "not_added");
      const visibleSelectableKeys = visibleSelectable.map(getOverviewItemKey);
      const selectedVisibleCount = visibleSelectableKeys.filter((k) => fSelected.has(k)).length;
      const allVisibleSelected =
        visibleSelectableKeys.length > 0 && selectedVisibleCount === visibleSelectableKeys.length;
      const totalSelectedCount = getSelectedTargets().length;
      const anyBusy = fBusy.size > 0;

      if (fState.loading || fState.error || (!visibleSelectableKeys.length && !totalSelectedCount)) {
        selectionBarEl.hidden = true;
        selectionBarEl.replaceChildren();
      } else {
        selectionBarEl.hidden = false;
        selectionBarEl.replaceChildren(
          ...[
            visibleSelectableKeys.length
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm",
                    disabled: anyBusy,
                    onclick: () => {
                      if (allVisibleSelected) visibleSelectableKeys.forEach((k) => fSelected.delete(k));
                      else visibleSelectableKeys.forEach((k) => fSelected.add(k));
                      renderDialogListAndBars();
                    },
                  },
                  allVisibleSelected ? "Зняти вибір" : `Обрати всі (${visibleSelectableKeys.length})`,
                )
              : null,
            totalSelectedCount > 0 && !allVisibleSelected
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm subtle",
                    disabled: anyBusy,
                    onclick: () => {
                      fSelected.clear();
                      renderDialogListAndBars();
                    },
                  },
                  `Очистити вибір (${totalSelectedCount})`,
                )
              : null,
            h(
              "span",
              { class: "field-hint" },
              totalSelectedCount > 0
                ? `Обрано: ${totalSelectedCount} · Показано: ${visibleItems.length} з ${fState.items.length}`
                : `Показано: ${visibleItems.length} з ${fState.items.length}`,
            ),
          ].filter(Boolean),
        );
      }

      renderFooterBulk();
    }

    function renderDialogListAndBars() {
      if (fState.loading) {
        renderDialogSelectionAndFooter([]);
        listEl.replaceChildren(
          h(
            "div",
            { class: "card empty" },
            icon("sync"),
            h("p", null, "Завантаження частин франшизи…"),
            h("span", { class: "field-hint" }, "Підтягуємо пов'язані сезони, фільми та OST із Hikka"),
          ),
        );
        return;
      }

      if (fState.error) {
        renderDialogSelectionAndFooter([]);
        listEl.replaceChildren(
          h(
            "div",
            { class: "card empty" },
            icon("error"),
            h("p", null, fState.error),
            h(
              "button",
              { type: "button", class: "btn sm accent", onclick: loadFranchise },
              icon("refresh", "sm"),
              "Спробувати ще раз",
            ),
          ),
        );
        return;
      }

      if (!fState.items.length) {
        renderDialogSelectionAndFooter([]);
        listEl.replaceChildren(
          h(
            "div",
            { class: "card empty" },
            icon("layers"),
            h("p", null, "Для цього тайтлу на Hikka немає пов'язаної франшизи"),
            h(
              "span",
              { class: "field-hint" },
              "Схоже, це самостійний тайтл або франшиза ще не згрупована на Hikka.",
            ),
          ),
        );
        return;
      }

      const visibleItems = getVisibleItems();
      renderDialogSelectionAndFooter(visibleItems);

      if (!visibleItems.length) {
        listEl.replaceChildren(
          h(
            "div",
            { class: "card empty" },
            icon("search"),
            h("p", null, "За цими фільтрами частин франшизи не знайдено"),
            h(
              "button",
              {
                type: "button",
                class: "btn sm accent",
                onclick: () => {
                  fState.onlyWithOst = false;
                  fState.statusFilter = "all";
                  fState.query = "";
                  searchBox.value = "";
                  renderDialog();
                },
              },
              "Показати всі частини",
            ),
          ),
        );
        return;
      }

      listEl.replaceChildren(...visibleItems.map((it, idx) => renderFranchiseRow(it, idx)));
    }

    function renderDialog() {
      if (fState.loading || fState.error || !fState.items.length) {
        controlsEl.hidden = true;
        controlsEl.replaceChildren();
        renderDialogListAndBars();
        return;
      }

      const summary = summarizeFranchiseItems(fState.items);
      if (fState.statusFilter === "ignored" && summary.ignored === 0) {
        fState.statusFilter = "all";
      }
      const statusDefs = [
        { id: "all", label: `Усі (${summary.total})` },
        { id: "not_added", label: `Не додані (${summary.notAdded})` },
        { id: "added", label: `Додані (${summary.added})` },
      ];
      if (summary.ignored > 0) {
        statusDefs.push({ id: "ignored", label: `Ігноровані (${summary.ignored})` });
      }

      const ostToggle = h("input", {
        type: "checkbox",
        class: "ost-select-cb",
        checked: fState.onlyWithOst,
        onchange: (e) => {
          fState.onlyWithOst = e.target.checked;
          renderDialogListAndBars();
        },
      });

      controlsEl.hidden = false;
      controlsEl.replaceChildren(
        ...[
          h(
            "div",
            { class: "ost-franchise-filter-row" },
            h(
              "div",
              { class: "segmented ost-franchise-tabs", role: "tablist", "aria-label": "Статус частин франшизи" },
              ...statusDefs.map((d) =>
                h(
                  "button",
                  {
                    type: "button",
                    role: "tab",
                    "aria-selected": String(fState.statusFilter === d.id),
                    onclick: () => {
                      if (fState.statusFilter === d.id) return;
                      fState.statusFilter = d.id;
                      renderDialog();
                    },
                  },
                  d.label,
                ),
              ),
            ),
            h(
              "label",
              { class: "ost-franchise-ost-toggle" },
              ostToggle,
              h("span", null, `Лише з OST (${summary.withOst})`),
            ),
          ),
          fState.items.length > 8
            ? h("div", { class: "textbox-wrap ost-franchise-search" }, searchBox, icon("search", "sm"))
            : null,
          selectionBarEl,
        ].filter(Boolean),
      );

      renderDialogListAndBars();
    }

    async function loadFranchise() {
      const curReq = ++reqId;
      fState.loading = true;
      fState.error = null;
      renderDialog();
      try {
        const qs = new URLSearchParams();
        if (seedItem.hikkaSlug) qs.set("slug", seedItem.hikkaSlug);
        if (seedItem.malId) qs.set("malId", String(seedItem.malId));
        const res = await apiRequest(`/api/admin/ost-overview/franchise?${qs.toString()}`);
        if (closed || curReq !== reqId) return;
        fState.items = Array.isArray(res?.items) ? res.items : [];
        fState.hasFranchise = Boolean(res?.hasFranchise) && fState.items.length > 0;
        if (!fState.hasFranchise) {
          seedItem.hasFranchise = false;
          renderContent();
        }
        const withOstCount = fState.items.filter((it) => Number(it.themesCount || 0) > 0).length;
        fState.onlyWithOst = withOstCount > 0;
        if (res?.counts) {
          state.counts = {
            added: Number(res.counts.added || 0),
            ignored: Number(res.counts.ignored || 0),
            ignoredTracks: Number(res.counts.ignoredTracks || 0),
          };
          if (typeof onCountsChanged === "function") onCountsChanged(state.counts);
          renderStatusTabs();
        }
      } catch (err) {
        if (closed || curReq !== reqId) return;
        fState.error = err.message || "Не вдалося завантажити франшизу";
      } finally {
        if (closed || curReq !== reqId) return;
        fState.loading = false;
        renderDialog();
      }
    }

    const dlg = openFluentDialog({
      title: `Франшиза: ${seedItem.displayTitle || seedItem.title}`,
      subtitle: "Пов'язані сезони, фільми та OVA з Hikka — оберіть потрібні частини для додавання або ігнору",
      wide: true,
      closedby: "any",
      body: [controlsEl, listEl],
      footer: [footerBulkEl, closeBtn],
      onClose: () => {
        closed = true;
        if (shouldRefreshMainOnClose && !state.loading) {
          loadPage(state.page);
        }
      },
    });

    loadFranchise();
  }

  async function runBulkImport() {
    const targets = state.items.filter(
      (it) => it.status === "not_added" && selectedKeys.has(getOverviewItemKey(it)),
    );
    if (!targets.length || termState.running) return;
    const keys = targets.map(getOverviewItemKey);
    keys.forEach((k) => busyKeys.add(k));
    termBegin(targets.length, `$ масовий імпорт: ${targets.length} тайтлів`);
    renderContent();

    let importedCount = 0;
    let createdAnimesCount = 0;
    let tracksAdded = 0;
    let tracksSkipped = 0;
    let stopped = false;
    let printedCount = 0;
    let earlyLoaded = false;

    const flushProgressRows = (results) => {
      if (!Array.isArray(results)) return;
      let changed = false;
      while (printedCount < results.length && printedCount < targets.length) {
        const i = printedCount;
        printedCount += 1;
        changed = true;
        const it = targets[i];
        const key = getOverviewItemKey(it);
        const label = it.displayTitle || it.title;
        termLog(`[${i + 1}/${targets.length}] ${label}${it.malId ? ` (MAL #${it.malId})` : ""}…`, "info");
        try {
          const { result: imp, error } = results[i] || {};
          if (!imp && error) {
            throw new Error(error || "Помилка додавання");
          }
          if (!imp) {
            termState.errCount += 1;
            termLog("  ✕ Помилка: порожня відповідь сервера", "err");
          } else {
            const added = Number(imp.tracksAdded || 0);
            const skipped = Number(imp.tracksSkippedIgnored || 0);
            importedCount += 1;
            if (imp.animeCreated) createdAnimesCount += 1;
            tracksAdded += added;
            tracksSkipped += skipped;
            termState.okCount += 1;
            termState.tracksAdded += added;
            if (!earlyLoaded) selectedKeys.delete(key);
            termLogImportedEntry(imp);
          }
        } catch (err) {
          termState.errCount += 1;
          termLog(`  ✕ Помилка: ${err.message || "Помилка додавання"}`, "err");
        } finally {
          termState.done = printedCount;
          busyKeys.delete(key);
        }
      }
      if (changed) {
        termSyncHeader();
        if (!earlyLoaded) renderContent();
      }
    };

    try {
      const batch = await submitImport(
        {
          entries: targets.map(buildImportEntry),
          enrichHikka: targets.some((it) => !it.hikkaSlug),
        },
        () => termState.stopRequested,
        (job) => {
          flushProgressRows(job?.results);
          if (typeof job?.done === "number" && job.done > termState.done) {
            termState.done = job.done;
            termSyncHeader();
          }
        },
        () => {
          keys.forEach((k) => {
            selectedKeys.delete(k);
            busyKeys.delete(k);
          });
          if (state.status === "not_added") {
            earlyLoaded = true;
            loadPage(state.page).catch(() => {});
          }
        },
      );
      flushProgressRows(batch?.results);
      if (printedCount < targets.length) {
        stopped = true;
        termLog(`Зупинено користувачем на ${printedCount}/${targets.length}.`, "warn");
      }

      const skipNote = tracksSkipped ? ` (пропущено ігнорованих: ${tracksSkipped})` : "";
      const stopNote = stopped ? " [зупинено]" : "";
      termFinish(`Готово${stopNote}: ${importedCount}/${targets.length} тайтлів · треків +${tracksAdded}${skipNote}${termState.errCount ? ` · помилок: ${termState.errCount}` : ""}.`);
      showToast(
        `Імпортовано тайтлів: ${importedCount}, треків: +${tracksAdded}${skipNote}${stopNote}`,
        termState.errCount ? "info" : "ok",
        4500,
      );
      if (earlyLoaded) {
        if (createdAnimesCount > 0) {
          state.counts.added = (state.counts.added || 0) + createdAnimesCount;
          if (typeof onCountsChanged === "function") onCountsChanged(state.counts);
          renderStatusTabs();
        }
        if (importedCount > 0) {
          fetchCatalog().catch(() => {});
        }
      } else if (importedCount > 0) {
        await Promise.all([fetchCatalog(), loadPage(state.page)]);
      }
    } catch (err) {
      termLog(`✕ Критична помилка: ${err.message || "Помилка масового імпорту"}`, "err");
      termFinish("Завершено з помилкою.");
      showToast(err.message || "Помилка масового імпорту", "err");
    } finally {
      keys.forEach((k) => busyKeys.delete(k));
      if (earlyLoaded) renderBulkBar();
      else renderContent();
    }
  }

  async function runOverviewBulkImport(limit) {
    if (termState.running) return;
    const safeLimit =
      limit === null ? null : Math.max(1, Math.min(20000, Math.floor(Number(limit) || 100)));

    if (safeLimit === null || safeLimit > 200) {
      const approx = state.totalExact ? "" : "≈";
      const targetDesc =
        safeLimit === null
          ? `усі недодані тайтли з OST за поточними фільтрами (${approx}${fmtInt(state.total)})`
          : `${fmtInt(safeLimit)} недоданих тайтлів з OST за поточними фільтрами`;
      const filterBits = [];
      if (state.q) filterBits.push(`пошук: «${state.q}»`);
      if (state.year) filterBits.push(`рік: ${state.year}`);
      if (state.season) filterBits.push(`сезон: ${SEASON_LABELS[state.season] || state.season}`);
      if (state.mediaType) filterBits.push(`формат: ${MEDIA_LABELS[state.mediaType] || state.mediaType}`);
      const filterNote = filterBits.length ? `\nФільтри: ${filterBits.join(", ")}.` : "";
      const confirmed = await openConfirmDialog({
        title: safeLimit === null ? "Спарсити всі тайтли?" : `Спарсити ${fmtInt(safeLimit)} тайтлів?`,
        message: `У фонову чергу імпорту буде додано ${targetDesc}.${filterNote}\nПроцес можна зупинити кнопкою «Зупинити» у терміналі або у вкладці «Сервер».`,
        confirmLabel: safeLimit === null ? "Запустити все" : `Спарсити ${fmtInt(safeLimit)}`,
        cancelLabel: "Скасувати",
        danger: false,
      });
      if (!confirmed || termState.running) return;
    }

    const headLabel =
      safeLimit === null
        ? "$ масовий імпорт: усі недодані тайтли за фільтрами"
        : `$ масовий імпорт: наступні ${fmtInt(safeLimit)} тайтлів`;
    termBegin(safeLimit || state.total || 0, headLabel);
    renderBulkBar();

    let importedCount = 0;
    let createdAnimesCount = 0;
    let tracksAdded = 0;
    let tracksSkipped = 0;
    let processedCount = 0;
    let jobTotal = 0;
    let compactMode = false;
    let stopped = false;

    const handleDeltaProgress = (job) => {
      if (!job) return;
      if (Number(job.total || 0) > 0 && job.total !== jobTotal) {
        jobTotal = Number(job.total);
        termState.total = jobTotal;
        compactMode = jobTotal > 200;
      }
      if (Array.isArray(job.results) && job.results.length > 0) {
        const base = Number(job.resultsOffset ?? processedCount);
        for (let idx = 0; idx < job.results.length; idx += 1) {
          const itemNum = base + idx + 1;
          if (itemNum <= processedCount) continue;
          processedCount = itemNum;
          const row = job.results[idx] || {};
          const imp = row.result;
          const errMsg = row.error;
          if (!imp && errMsg) {
            termState.errCount += 1;
            termLog(`[${itemNum}/${jobTotal || "?"}] ✕ ${row.title || "?"}: ${errMsg}`, "err");
          } else if (!imp) {
            termState.errCount += 1;
            termLog(`[${itemNum}/${jobTotal || "?"}] ✕ Порожня відповідь сервера`, "err");
          } else {
            const added = Number(imp.tracksAdded || 0);
            const skipped = Number(imp.tracksSkippedIgnored || 0);
            importedCount += 1;
            if (imp.animeCreated) createdAnimesCount += 1;
            tracksAdded += added;
            tracksSkipped += skipped;
            termState.okCount += 1;
            termState.tracksAdded += added;
            if (compactMode) {
              const label = imp.title || (imp.malId ? `MAL #${imp.malId}` : "Тайтл");
              const skipBit = skipped ? ` · проп.: ${skipped}` : "";
              termLog(
                `[${itemNum}/${jobTotal}] ✓ ${label}${imp.malId ? ` (MAL #${imp.malId})` : ""} · треків +${added}${skipBit}`,
                "ok",
              );
            } else {
              termLog(
                `[${itemNum}/${jobTotal || "?"}] ${imp.title || "?"}${imp.malId ? ` (MAL #${imp.malId})` : ""}…`,
                "info",
              );
              termLogImportedEntry(imp);
            }
          }
        }
      }
      const nextDone = Math.max(processedCount, Number(job.done || 0));
      if (nextDone > termState.done) termState.done = nextDone;
      termSyncHeader();
    };

    try {
      const job = await apiRequest("/api/admin/ost-overview/import-bulk", {
        method: "POST",
        body: {
          q: state.q || "",
          sort: state.sort || "popular",
          year: state.year ? Number(state.year) : null,
          season: state.season || null,
          mediaType: state.mediaType || null,
          onlyWithOst: true,
          limit: safeLimit,
        },
      });
      jobTotal = Number(job?.total || 0);
      termState.total = jobTotal;
      compactMode = jobTotal > 200;
      termLog(`Поставлено в чергу: ${fmtInt(jobTotal)} тайтлів…`, "head");
      termSyncHeader();
      showToast("Імпорт у фоні. Керування у вкладці «Сервер»", "info");

      if (state.status === "not_added") {
        loadPage(state.page).catch(() => {});
      }

      const finalJob = await pollImportJob(
        job.id,
        () => termState.stopRequested,
        handleDeltaProgress,
        { incremental: true },
      );
      if (finalJob?.state === "cancelled" || processedCount < jobTotal) {
        stopped = true;
        termLog(`Зупинено користувачем на ${fmtInt(processedCount)}/${fmtInt(jobTotal)}.`, "warn");
      }

      const skipNote = tracksSkipped ? ` (пропущено ігнорованих: ${tracksSkipped})` : "";
      const stopNote = stopped ? " [зупинено]" : "";
      termFinish(
        `Готово${stopNote}: ${fmtInt(importedCount)}/${fmtInt(jobTotal)} тайтлів · треків +${fmtInt(tracksAdded)}${skipNote}${termState.errCount ? ` · помилок: ${termState.errCount}` : ""}.`,
      );
      showToast(
        `Імпортовано тайтлів: ${fmtInt(importedCount)}, треків: +${fmtInt(tracksAdded)}${skipNote}${stopNote}`,
        termState.errCount ? "info" : "ok",
        4500,
      );
      if (createdAnimesCount > 0) {
        state.counts.added = (state.counts.added || 0) + createdAnimesCount;
        if (typeof onCountsChanged === "function") onCountsChanged(state.counts);
        renderStatusTabs();
      }
      if (importedCount > 0) {
        fetchCatalog().catch(() => {});
      }
      if ((stopped || state.items.length === 0) && !state.loading && selectedKeys.size === 0) {
        loadPage(1).catch(() => {});
      }
    } catch (err) {
      termLog(`✕ Критична помилка: ${err.message || "Помилка масового імпорту"}`, "err");
      termFinish("Завершено з помилкою.");
      showToast(err.message || "Помилка масового імпорту", "err");
    } finally {
      renderBulkBar();
    }
  }

  async function runBulkIgnore() {
    const targets = state.items.filter(
      (it) => it.status === "not_added" && selectedKeys.has(getOverviewItemKey(it)),
    );
    if (!targets.length) return;
    const keys = targets.map(getOverviewItemKey);
    keys.forEach((k) => busyKeys.add(k));
    renderContent();
    try {
      const res = await apiRequest("/api/admin/ignored-animes/batch", {
        method: "POST",
        body: { entries: targets.map(buildIgnorePayload) },
      });
      showToast(`Додано в ігнор: ${res.count || targets.length}`, "info");
      selectedKeys.clear();
      await loadPage(state.page);
    } catch (err) {
      showToast(err.message || "Помилка масового ігнорування", "err");
    } finally {
      keys.forEach((k) => busyKeys.delete(k));
      renderContent();
    }
  }

  function renderBulkBar() {
    const selectable = state.items.filter((it) => it.status === "not_added");
    if (!selectable.length || state.loading) {
      bulkBarEl.hidden = true;
      bulkBarEl.replaceChildren();
      return;
    }

    const selectableKeys = selectable.map(getOverviewItemKey);
    const selectedOnPage = selectableKeys.filter((k) => selectedKeys.has(k));
    const allSelected = selectedOnPage.length === selectableKeys.length;
    const anyBusy = busyKeys.size > 0;

    bulkBarEl.hidden = false;
    const bulkChildren = [
      h(
        "div",
        { class: "ost-bulk-left" },
        h(
          "button",
          {
            type: "button",
            class: "btn sm",
            disabled: anyBusy,
            onclick: () => {
              if (allSelected) selectableKeys.forEach((k) => selectedKeys.delete(k));
              else selectableKeys.forEach((k) => selectedKeys.add(k));
              renderContent();
            },
          },
          allSelected ? "Зняти вибір" : `Обрати всі (${selectableKeys.length})`,
        ),
        selectedOnPage.length > 0
          ? h("span", { class: "field-hint" }, `Обрано: ${selectedOnPage.length}`)
          : h("span", { class: "field-hint" }, `На сторінці: ${state.items.length} тайтлів із OST`),
      ),
    ];

    if (selectedOnPage.length > 0) {
      bulkChildren.push(
        h(
          "div",
          { class: "row-actions" },
          h(
            "button",
            {
              type: "button",
              class: "btn sm accent",
              disabled: anyBusy || termState.running,
              title: termState.running ? "Дочекайтесь завершення поточного імпорту у терміналі вище" : null,
              onclick: runBulkImport,
            },
            icon("add", "sm"),
            termState.running
              ? `Триває імпорт… (${selectedOnPage.length})`
              : `Додати обрані (${selectedOnPage.length})`,
          ),
          h(
            "button",
            {
              type: "button",
              class: "btn sm",
              disabled: anyBusy,
              onclick: runBulkIgnore,
            },
            icon("prohibited", "sm"),
            `Ігнорувати обрані (${selectedOnPage.length})`,
          ),
        ),
      );
    } else if (state.status === "not_added") {
      const approxPrefix = state.totalExact ? "" : "≈";
      const runNLabel = h(
        "span",
        null,
        termState.running ? "Триває імпорт…" : `Спарсити ${fmtInt(state.batchCount)}`,
      );
      const countInput = h("input", {
        type: "number",
        class: "textbox ost-batch-count-input",
        min: "1",
        max: "20000",
        value: String(state.batchCount),
        "aria-label": "Кількість тайтлів для масового імпорту",
        oninput: () => {
          const parsed = Math.floor(Number(countInput.value));
          if (Number.isFinite(parsed) && parsed >= 1) {
            state.batchCount = Math.min(20000, parsed);
            if (!termState.running) runNLabel.textContent = `Спарсити ${fmtInt(state.batchCount)}`;
          }
        },
        onchange: () => {
          const parsed = Math.max(1, Math.min(20000, Math.floor(Number(countInput.value) || 100)));
          state.batchCount = parsed;
          countInput.value = String(parsed);
          if (!termState.running) runNLabel.textContent = `Спарсити ${fmtInt(state.batchCount)}`;
        },
      });
      bulkChildren.push(
        h(
          "div",
          { class: "ost-batch-runner" },
          countInput,
          h(
            "button",
            {
              type: "button",
              class: "btn sm accent",
              disabled: anyBusy || termState.running,
              title: "Поставити в чергу імпорту вказану кількість недоданих тайтлів з OST",
              onclick: () => runOverviewBulkImport(state.batchCount),
            },
            icon("add", "sm"),
            runNLabel,
          ),
          h(
            "button",
            {
              type: "button",
              class: "btn sm",
              disabled: anyBusy || termState.running || state.total <= 0,
              title: "Поставити в чергу імпорту всі недодані тайтли з OST за поточними фільтрами",
              onclick: () => runOverviewBulkImport(null),
            },
            icon("sync", "sm"),
            `Спарсити всі (${approxPrefix}${fmtInt(state.total)})`,
          ),
        ),
      );
    }

    bulkBarEl.replaceChildren(...bulkChildren);
  }

  function renderCard(item, idx) {
    const key = getOverviewItemKey(item);
    const isBusy = busyKeys.has(key);
    const isOpen = expandedKeys.has(key);
    const isLoadingThemes = loadingThemesKeys.has(key);
    const isSelectable = item.status === "not_added";
    const isSelected = selectedKeys.has(key);
    const themes = Array.isArray(item.themes) ? item.themes : [];

    const statusBadge = renderStatusBadge(item.status);

    const seasonText = [item.season ? SEASON_LABELS[item.season] || item.season : "", item.year || ""]
      .filter(Boolean)
      .join(" ");

    const ostCountLabel =
      item.status === "ignored" && !item._themesLoaded && !item.themesCount
        ? "OST"
        : `OST (${item.themesCount ?? themes.length})`;

    const actionButtons = [];
    if (item.status === "not_added") {
      actionButtons.push(
        h(
          "button",
          {
            type: "button",
            class: "btn sm accent",
            disabled: isBusy,
            onclick: () => importSingleItem(item),
          },
          icon("add", "sm"),
          isBusy ? "Додавання…" : "Додати",
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn sm",
            disabled: isBusy,
            title: "Заігнорити тайтл, щоб не додавати його",
            onclick: () => ignoreSingleItem(item),
          },
          icon("prohibited", "sm"),
          "Ігнорувати",
        ),
      );
    } else if (item.status === "added") {
      actionButtons.push(
        h(
          "button",
          {
            type: "button",
            class: "btn sm",
            disabled: isBusy || !item.existingAnimeId,
            title: "Допарсити нові OP/ED з AnimeThemes / Hikka",
            onclick: () => syncAddedItem(item),
          },
          icon("refresh", "sm"),
          isBusy ? "Оновлення…" : "Оновити OST",
        ),
      );
    } else if (item.status === "ignored") {
      actionButtons.push(
        h(
          "button",
          {
            type: "button",
            class: "btn sm",
            disabled: isBusy || !item.ignoredId,
            onclick: () => unignoreSingleItem(item),
          },
          icon("refresh", "sm"),
          "Прибрати з ігнору",
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn sm accent",
            disabled: isBusy,
            onclick: () => importSingleItem(item),
          },
          icon("add", "sm"),
          "Додати",
        ),
      );
    }

    if ((item.hikkaSlug || item.malId) && item.hasFranchise !== false) {
      actionButtons.push(
        h(
          "button",
          {
            type: "button",
            class: "btn sm",
            disabled: isBusy,
            title: "Підтягнути всі частини франшизи цього тайтлу з Hikka",
            onclick: () => openFranchiseDialog(item),
          },
          icon("layers", "sm"),
          "Франшиза",
        ),
      );
    }

    actionButtons.push(
      h(
        "button",
        {
          type: "button",
          class: `btn subtle sm ost-expand-btn${isOpen ? " is-open" : ""}`,
          "aria-expanded": String(isOpen),
          onclick: () => toggleExpandThemes(item),
        },
        icon("note", "sm"),
        ostCountLabel,
        h("span", { class: "ost-expand-chev", "aria-hidden": "true" }, icon("chevronDown", "sm")),
      ),
    );

    const ostPanel = isOpen
      ? renderThemesPanel(item, isLoadingThemes, {
          busyThemeKeys,
          onToggleIgnore: (it, th) => toggleThemeIgnore(it, th),
        })
      : null;

    // Defer rendering only for below-the-fold cards (Modern Web Guidance: content-visibility: auto)
    const deferClass = idx >= 4 ? " ost-card-deferred" : "";
    const statusClass =
      item.status === "added" ? " is-added" : item.status === "ignored" ? " is-ignored" : "";

    return h(
      "article",
      { class: `card ost-card${statusClass}${isOpen ? " is-open" : ""}${deferClass}` },
      h(
        "div",
        { class: "ost-card-main" },
        isSelectable
          ? h("input", {
              type: "checkbox",
              class: "ost-select-cb",
              checked: isSelected,
              disabled: isBusy,
              "aria-label": `Обрати ${item.displayTitle || item.title}`,
              onchange: (e) => {
                if (e.target.checked) selectedKeys.add(key);
                else selectedKeys.delete(key);
                renderBulkBar();
              },
            })
          : null,
        createPosterEl(item.poster, item.displayTitle || item.title, "thumb poster lg"),
        h(
          "div",
          { class: "ost-card-info" },
          h("h3", { title: item.displayTitle || item.title }, item.displayTitle || item.title),
          (() => {
            const orig = getAnimeOriginalTitle(item, getAnimeTitleLang());
            return item.titleUa && orig && item.titleUa !== orig
              ? h("p", { class: "ost-card-orig", title: orig }, orig)
              : null;
          })(),
          h(
            "div",
            { class: "anime-card-badges" },
            statusBadge,
            h("span", { class: "badge" }, formatOstBreakdown(item)),
            item.ignoredTracksCount > 0
              ? h(
                  "span",
                  { class: "badge caution", title: "Кількість ігнорованих або забанених треків у цьому тайтлі" },
                  icon("prohibited", "sm"),
                  `Ігнор. треків: ${item.ignoredTracksCount}`,
                )
              : null,
            seasonText ? h("span", { class: "badge" }, seasonText) : null,
            item.mediaType ? h("span", { class: "badge" }, MEDIA_LABELS[item.mediaType] || item.mediaType.toUpperCase()) : null,
            item.score ? h("span", { class: "badge" }, `★ ${item.score}`) : null,
            item.malId ? h("span", { class: "badge" }, `MAL #${item.malId}`) : null,
          ),
          item.reason ? h("p", { class: "ost-card-reason" }, `Причина: ${item.reason}`) : null,
        ),
      ),
      h("div", { class: "ost-card-actions" }, ...actionButtons),
      ostPanel,
    );
  }

  function renderIgnoredTrackCard(entry) {
    const entryId = entry.id || entry.trackId || entry.ignoredId;
    const isBusy = busyKeys.has(`tr:${entryId}`);
    const isSoftBanned = entry.kind === "track";

    return h(
      "article",
      { class: "card ost-ignored-track-card" },
      h(
        "div",
        { class: "ost-ignored-track-main" },
        createPosterEl(entry.animePoster, entry.animeDisplayTitle || entry.animeTitle, "thumb poster"),
        h(
          "div",
          { class: "ost-ignored-track-info" },
          h(
            "div",
            { class: "ost-ignored-track-head" },
            h("span", { class: themeChipClass(entry.type) }, formatThemeLabel(entry)),
            h("h3", { title: entry.title }, entry.title),
          ),
          h("p", { class: "ost-card-orig", title: entry.artistDisplay }, entry.artistDisplay || "Виконавець не вказаний"),
          h(
            "div",
            { class: "anime-card-badges" },
            h(
              "span",
              {
                class: "badge caution",
                title: isSoftBanned
                  ? "Метадані, YTM та файл збережено в БД для миттєвого повернення"
                  : "Трек буде пропущено при імпорті або синхронізації OST",
              },
              icon("prohibited", "sm"),
              isSoftBanned ? "У базі (прихований)" : "До імпорту",
            ),
            h("span", { class: "badge", title: entry.animeTitle }, entry.animeDisplayTitle || entry.animeTitle),
            entry.malId ? h("span", { class: "badge" }, `MAL #${entry.malId}`) : null,
          ),
          entry.reason ? h("p", { class: "ost-card-reason" }, `Причина: ${entry.reason}`) : null,
        ),
      ),
      h(
        "div",
        { class: "ost-ignored-track-actions" },
        h(
          "button",
          {
            type: "button",
            class: isSoftBanned ? "btn sm accent" : "btn sm",
            disabled: isBusy,
            onclick: () => unignoreTrackEntry(entry),
          },
          icon("refresh", "sm"),
          isBusy ? "Оновлення…" : isSoftBanned ? "Повернути в каталог" : "Прибрати з ігнору",
        ),
      ),
    );
  }

  function renderPagination() {
    const totalPages = Math.max(1, state.totalPages);
    if (state.total <= 0 && state.items.length === 0) {
      paginationEl.replaceChildren();
      return;
    }

    const from = state.items.length ? (state.page - 1) * PAGE_SIZE + 1 : 0;
    paginationEl.replaceChildren(
      createPager({
        page: state.page,
        totalPages,
        total: state.total,
        from,
        to: state.items.length ? from + state.items.length - 1 : 0,
        approx: !state.totalExact,
        disabled: state.loading,
        onChange: (n) => loadPage(n),
        ariaLabel: "Сторінки огляду OST",
      }),
    );
  }
  function renderContent() {
    renderBulkBar();

    if (state.loading) {
      listHostEl.replaceChildren(
        h(
          "div",
          { class: "card empty" },
          icon("sync"),
          h("p", null, "Завантаження каталогу аніме з OST…"),
          h("span", { class: "field-hint" }, "Перевіряємо доступні опенінги, ендінги та статус у базі"),
        ),
      );
      renderPagination();
      return;
    }

    if (state.error) {
      listHostEl.replaceChildren(
        h(
          "div",
          { class: "card empty" },
          icon("error"),
          h("p", null, state.error),
          h(
            "button",
            { type: "button", class: "btn sm accent", onclick: () => loadPage(state.page) },
            icon("refresh", "sm"),
            "Спробувати ще раз",
          ),
        ),
      );
      renderPagination();
      return;
    }

    if (!state.items.length) {
      const emptyMsg =
        state.status === "ignored_tracks"
          ? "Список ігнорованих треків порожній"
          : state.status === "ignored"
          ? "Список ігнорованих тайтлів порожній"
          : state.status === "added"
          ? "Доданих тайтлів за цим запитом не знайдено"
          : state.status === "not_added"
          ? "Усі тайтли за цими фільтрами вже додані або проігноровані"
          : "Тайтлів із OST за цими фільтрами не знайдено";

      listHostEl.replaceChildren(
        h("div", { class: "card empty" }, icon("library"), h("p", null, emptyMsg)),
      );
      renderPagination();
      return;
    }

    if (state.status === "ignored_tracks") {
      listHostEl.replaceChildren(
        h("div", { class: "ost-ignored-tracks-list" }, ...state.items.map((entry) => renderIgnoredTrackCard(entry))),
      );
      renderPagination();
      return;
    }

    listHostEl.replaceChildren(
      h("div", { class: "ost-overview-grid" }, ...state.items.map((item, idx) => renderCard(item, idx))),
    );
    renderPagination();
  }

  async function loadPage(targetPage = 1) {
    const seq = ++requestSeq;
    state.page = Math.max(1, Number(targetPage) || 1);
    state.loading = true;
    state.error = null;
    syncFilterControls();
    renderContent();

    const params = new URLSearchParams({
      status: state.status,
      sort: state.sort,
      page: String(state.page),
      pageSize: String(PAGE_SIZE),
    });
    if (state.q) params.set("q", state.q);
    if (state.year) params.set("year", state.year);
    if (state.season) params.set("season", state.season);
    if (state.mediaType) params.set("mediaType", state.mediaType);

    try {
      const res = await apiRequest(`/api/admin/ost-overview?${params.toString()}`);
      if (seq !== requestSeq) return;
      state.items = Array.isArray(res?.items) ? res.items : [];
      state.page = Math.max(1, Number(res?.page || state.page));
      state.hasNext = Boolean(res?.hasNext);
      state.total = Number(res?.total || 0);
      state.totalExact = res?.totalExact !== false;
      state.totalPages = Math.max(1, Number(res?.totalPages || 1));
      if (res?.counts) {
        state.counts = {
          added: Number(res.counts.added || 0),
          ignored: Number(res.counts.ignored || 0),
          ignoredTracks: Number(res.counts.ignoredTracks || 0),
        };
        if (typeof onCountsChanged === "function") onCountsChanged(state.counts);
      }
      if (res?.indexStatus) {
        state.indexStatus = res.indexStatus;
      }
      state.loadedOnce = true;
      selectedKeys.clear();
    } catch (err) {
      if (seq !== requestSeq) return;
      state.error = err.message || "Не вдалося завантажити огляд тайтлів";
    } finally {
      if (seq !== requestSeq) return;
      state.loading = false;
      syncFilterControls();
      renderStatusTabs();
      renderIndexStatusBar();
      scheduleIndexStatusPoll();
      renderContent();
    }
  }

  function resetAndLoad() {
    loadPage(1);
  }

  function mount(targetEl) {
    hostEl = targetEl;
    searchInput.value = state.q;
    sortSelect.value = state.sort;
    yearInput.value = state.year;
    seasonSelect.value = state.season;
    mediaSelect.value = state.mediaType;

    const toolbarCard = h(
      "section",
      { class: "card ost-toolbar-card" },
      h(
        "div",
        { class: "card-head" },
        h(
          "div",
          null,
          h("h2", null, icon("tv"), "Огляд усіх аніме-тайтлів з OST"),
          h(
            "p",
            { class: "field-hint" },
            "Переглядайте тайтли з опенінгами, ендінгами та OST, фільтруйте додані й недодані та ігноруйте зайві.",
          ),
        ),
        h("div", { class: "ost-tabs-bar" }, statusTabsEl, indexBarEl),
      ),
      h(
        "div",
        { class: "ost-filters-row" },
        h("div", { class: "textbox-wrap ost-search-wrap" }, searchInput, icon("search", "sm")),
        sortSelect,
        yearInput,
        seasonSelect,
        mediaSelect,
        resetFiltersBtn,
        refreshBtn,
      ),
      bulkBarEl,
    );

    hostEl.replaceChildren(toolbarCard, terminalEl, listHostEl, paginationEl);
    termSyncHeader();
    syncFilterControls();
    renderStatusTabs();
    renderIndexStatusBar();
    scheduleIndexStatusPoll();
    renderContent();

    if (!state.loadedOnce && !state.loading) {
      loadPage(1);
    }
  }

  function getCounts() {
    return { ...state.counts };
  }

  function refreshIfLoaded() {
    if (state.loadedOnce && !state.loading) {
      loadPage(state.page);
    }
  }

  function destroy() {
    clearTimeout(searchTimer);
    clearTimeout(indexPollTimer);
    indexPollTimer = null;
    requestSeq += 1;
  }

  return {
    mount,
    loadPage,
    getCounts,
    refreshIfLoaded,
    destroy,
  };
}
