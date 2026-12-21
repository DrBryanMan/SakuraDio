/** Admin Logs tab (/admin -> Логи): live server log viewer, Telegram error alert status, export & clear. */

import { h, icon } from "../core/dom.js";
import { apiRequest } from "../core/api.js";
import { apiUrl, getAdminBearer, isCrossOriginBackend } from "../core/config.js";
import { store } from "../core/store.js";
import { openConfirmDialog } from "../components/dialog.js";
import { showToast } from "../components/toast.js";

function fmtLogTime(tsMs) {
  if (!tsMs) return "—";
  try {
    return new Date(tsMs).toLocaleString("uk-UA", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "—";
  }
}

function fmtUptime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const d = Math.floor(s / 86400);
  const hNum = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}д ${hNum}г ${m}хв`;
  if (hNum > 0) return `${hNum}г ${m}хв`;
  return `${m}хв ${s % 60}с`;
}

function levelBadgeClass(level) {
  if (level === "CRITICAL" || level === "ERROR") return "badge critical";
  if (level === "WARNING") return "badge caution";
  if (level === "INFO") return "badge accent";
  return "badge";
}

export function createAdminLogsController({ onErrorCountChanged } = {}) {
  const PLAYBACK_PREF_KEY = "sakuradio.adminLogs.showPlayback";
  let levelFilter = "ALL";
  let searchQuery = "";
  let showPlaybackLogs = false;
  try {
    showPlaybackLogs = window.localStorage?.getItem(PLAYBACK_PREF_KEY) === "1";
  } catch {
    showPlaybackLogs = false;
  }
  let autoRefresh = true;
  let pollTimer = null;
  let destroyed = false;
  let loading = false;
  const expandedIds = new Set();

  const kpisHost = h("div", { class: "admin-logs-kpis" });
  const tgHintEl = h("div", { class: "admin-logs-tg-meta" });
  const listHost = h("div", { class: "admin-logs-list" });
  const countEl = h("span", { class: "field-hint" }, "—");

  const levelSelect = h(
    "select",
    {
      class: "select",
      "aria-label": "Фільтр рівня логів",
      style: { minWidth: "170px", flex: "none" },
      onchange: () => {
        levelFilter = levelSelect.value;
        refresh();
      },
    },
    h("option", { value: "ALL" }, "Усі рівні"),
    h("option", { value: "ERRORS" }, "Тільки помилки (ERROR+)"),
    h("option", { value: "WARNINGS" }, "Попередження+ (WARN+)"),
    h("option", { value: "ERROR" }, "ERROR"),
    h("option", { value: "CRITICAL" }, "CRITICAL"),
    h("option", { value: "WARNING" }, "WARNING"),
    h("option", { value: "INFO" }, "INFO"),
  );

  const searchInput = h("input", {
    type: "search",
    class: "textbox admin-search-input",
    placeholder: "Пошук за повідомленням, модулем, traceback…",
    autocomplete: "off",
    spellcheck: "false",
  });
  let searchDebounce = null;
  searchInput.addEventListener("input", () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      searchQuery = searchInput.value.trim();
      refresh();
    }, 220);
  });

  const playbackCheck = h("input", {
    type: "checkbox",
    checked: showPlaybackLogs,
    onchange: () => {
      showPlaybackLogs = playbackCheck.checked;
      try {
        window.localStorage?.setItem(PLAYBACK_PREF_KEY, showPlaybackLogs ? "1" : "0");
      } catch {
        // ignore storage restrictions
      }
      refresh();
    },
  });

  const autoCheck = h("input", {
    type: "checkbox",
    checked: true,
    onchange: () => {
      autoRefresh = autoCheck.checked;
      syncPolling();
    },
  });

  const refreshBtn = h(
    "button",
    {
      type: "button",
      class: "btn sm",
      title: "Оновити логи зараз",
      onclick: () => refresh(),
    },
    icon("sync", "sm"),
    "Оновити",
  );

  const testTgBtn = h(
    "button",
    {
      type: "button",
      class: "btn sm",
      title: "Надіслати тестове повідомлення у налаштований Telegram-бот",
      onclick: async () => {
        testTgBtn.disabled = true;
        try {
          await apiRequest("/api/admin/logs/test-telegram", { method: "POST" });
          showToast("Тестове сповіщення надіслано у Telegram!", "ok");
          refresh();
        } catch (err) {
          showToast(err.message || "Не вдалося надіслати у Telegram", "err");
        } finally {
          testTgBtn.disabled = false;
        }
      },
    },
    "Тест у Telegram",
  );

  const exportBtn = h(
    "button",
    {
      type: "button",
      class: "btn sm",
      title: "Завантажити відфільтровані логи як .log файл",
      onclick: async () => {
        exportBtn.disabled = true;
        try {
          const qs = new URLSearchParams({
            level: levelFilter,
            q: searchQuery,
            includePlayback: showPlaybackLogs ? "true" : "false",
          });
          const headers = new Headers({
            "X-Client-Id": store.clientId,
            "ngrok-skip-browser-warning": "1",
          });
          const bearer = getAdminBearer();
          if (bearer && (isCrossOriginBackend() || !store.session.csrfToken)) {
            headers.set("Authorization", `Bearer ${bearer}`);
          }
          const resp = await fetch(apiUrl(`/api/admin/logs/export?${qs.toString()}`), {
            headers,
            credentials: "include",
          });
          if (!resp.ok) throw new Error(`Помилка сервера (${resp.status})`);
          const blob = await resp.blob();
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = "sakuradio.log";
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (err) {
          showToast(err.message || "Не вдалося завантажити файл логів", "err");
        } finally {
          exportBtn.disabled = false;
        }
      },
    },
    "Завантажити .log",
  );

  const clearBtn = h(
    "button",
    {
      type: "button",
      class: "btn danger sm",
      title: "Очистити буфер логів і файл на сервері",
      onclick: async () => {
        const ok = await openConfirmDialog({
          title: "Очистити логи сервера?",
          message: "Усі записи з буфера пам'яті та файлу логів будуть видалені.",
          confirmLabel: "Очистити",
          danger: true,
        });
        if (!ok) return;
        try {
          await apiRequest("/api/admin/logs", { method: "DELETE" });
          expandedIds.clear();
          showToast("Логи очищено", "ok");
          refresh();
        } catch (err) {
          showToast(err.message || "Не вдалося очистити логи", "err");
        }
      },
    },
    icon("delete", "sm"),
    "Очистити",
  );

  const renderKpis = (data) => {
    const stats = data?.stats || {};
    const counts = stats.counts || {};
    const tg = stats.telegram || {};
    const sys = data?.system || {};
    const errTotal = (counts.ERROR || 0) + (counts.CRITICAL || 0);
    const warnTotal = counts.WARNING || 0;

    if (typeof onErrorCountChanged === "function") {
      onErrorCountChanged(errTotal);
    }

    const tgStatusText = !tg.configured
      ? "Не налаштовано"
      : tg.enabled
        ? `Активний (${tg.minLevel}+)`
        : "Вимкнено";
    const tgStatusClass = !tg.configured
      ? "ach-forge-kpi-val text-3"
      : tg.enabled
        ? "ach-forge-kpi-val admin-logs-kpi-val is-ok"
        : "ach-forge-kpi-val text-3";

    kpisHost.replaceChildren(
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Помилки"),
        h("strong", { class: `ach-forge-kpi-val ${errTotal > 0 ? "is-err" : ""}` }, String(errTotal)),
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Попередження"),
        h("strong", { class: `ach-forge-kpi-val ${warnTotal > 0 ? "is-warn" : ""}` }, String(warnTotal)),
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "У буфері"),
        h("strong", { class: "ach-forge-kpi-val" }, `${stats.total || 0}/${stats.maxBuffer || 1000}`),
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Telegram-бот"),
        h("strong", { class: tgStatusClass }, tgStatusText),
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Аптайм / ffmpeg"),
        h(
          "strong",
          { class: "ach-forge-kpi-val" },
          `${fmtUptime(stats.uptimeSec)} · ${sys.liveStreamEnabled ? "стрім ON" : "стрім OFF"}`,
        ),
      ),
    );

    const metaParts = [];
    if (tg.configured) {
      metaParts.push(`Надіслано: ${tg.sentCount || 0}`);
      if (tg.suppressedCount) metaParts.push(`дублів приховано: ${tg.suppressedCount}`);
      if (tg.failedCount) metaParts.push(`помилок відправки: ${tg.failedCount}`);
      metaParts.push(`cooldown: ${tg.cooldownSeconds ?? 60}с`);
      if (tg.lastError) metaParts.push(`остання помилка бота: ${tg.lastError}`);
    } else {
      metaParts.push("Задайте BACKUP_TELEGRAM_BOT_TOKEN/CHAT_ID або ERROR_TELEGRAM_BOT_TOKEN/CHAT_ID у .env");
    }
    if (sys.dbDialect) metaParts.push(`БД: ${sys.dbDialect}`);
    metaParts.push(`ffmpeg: ${sys.ffmpegAvailable ? "є (ручний аналіз)" : "немає"}`);
    tgHintEl.textContent = metaParts.join(" · ");
    testTgBtn.disabled = !tg.configured;
  };

  const renderEntries = (items, matched, hiddenPlayback = 0) => {
    countEl.textContent = `Показано: ${items.length} з ${matched}${hiddenPlayback > 0 ? ` (приховано етеру: ${hiddenPlayback})` : ""}`;
    if (!items.length) {
      listHost.replaceChildren(
        h(
          "div",
          { class: "admin-logs-empty" },
          icon("info", "md"),
          h("p", null, "За вибраними фільтрами логів поки немає."),
        ),
      );
      return;
    }

    listHost.replaceChildren(
      ...items.map((item) => {
        const hasTb = Boolean(item.traceback);
        const isOpen = expandedIds.has(item.id);
        const tbEl = hasTb
          ? h(
              "pre",
              { class: "admin-logs-tb", hidden: !isOpen },
              item.traceback,
            )
          : null;
        const copyBtn = hasTb
          ? h(
              "button",
              {
                type: "button",
                class: "btn subtle sm",
                onclick: async (e) => {
                  e.stopPropagation();
                  const full = `${item.ts} ${item.level} [${item.logger}] ${item.message}\n${item.traceback || ""}`;
                  try {
                    await navigator.clipboard.writeText(full);
                    showToast("Скопійовано у буфер обміну", "ok");
                  } catch {
                    showToast("Не вдалося скопіювати", "err");
                  }
                },
              },
              "Копіювати",
            )
          : null;

        const row = h(
          "article",
          {
            class: `admin-logs-row is-${String(item.level || "INFO").toLowerCase()}${hasTb ? " has-tb" : ""}`,
          },
          h(
            "div",
            {
              class: "admin-logs-row-head",
              onclick: hasTb
                ? () => {
                    if (expandedIds.has(item.id)) expandedIds.delete(item.id);
                    else expandedIds.add(item.id);
                    if (tbEl) tbEl.hidden = !expandedIds.has(item.id);
                  }
                : null,
            },
            h("span", { class: "admin-logs-time" }, fmtLogTime(item.tsMs)),
            h("span", { class: levelBadgeClass(item.level) }, item.level),
            h("span", { class: "admin-logs-logger", title: item.logger }, item.logger),
            h("span", { class: "admin-logs-msg" }, item.message),
            hasTb
              ? h(
                  "div",
                  { class: "admin-logs-row-actions" },
                  copyBtn,
                  h("span", { class: "badge" }, "Traceback"),
                )
              : null,
          ),
          tbEl,
        );
        return row;
      }),
    );
  };

  const refresh = async () => {
    if (destroyed || loading) return;
    loading = true;
    try {
      const qs = new URLSearchParams({
        level: levelFilter,
        q: searchQuery,
        limit: "250",
        includePlayback: showPlaybackLogs ? "true" : "false",
      });
      const data = await apiRequest(`/api/admin/logs?${qs.toString()}`);
      if (destroyed) return;
      renderKpis(data);
      renderEntries(
        Array.isArray(data?.items) ? data.items : [],
        Number(data?.matched || 0),
        Number(data?.stats?.hiddenPlayback || 0),
      );
    } catch (err) {
      if (destroyed) return;
      listHost.replaceChildren(
        h("div", { class: "admin-logs-empty" }, h("p", null, err.message || "Не вдалося завантажити логи")),
      );
    } finally {
      loading = false;
    }
  };

  const syncPolling = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (!destroyed && autoRefresh) {
      pollTimer = setInterval(refresh, 5000);
    }
  };

  const el = h(
    "section",
    { class: "card admin-logs-card" },
    h(
      "div",
      { class: "admin-logs-header" },
      h(
        "div",
        { class: "grow" },
        h("h2", { class: "t-subtitle" }, "Логи сервера та сповіщення"),
        tgHintEl,
      ),
      h(
        "div",
        { class: "row-actions" },
        h("label", { class: "check-row" }, autoCheck, "Авто (5с)"),
        refreshBtn,
        testTgBtn,
        exportBtn,
        clearBtn,
      ),
    ),
    kpisHost,
    h(
      "div",
      { class: "admin-logs-toolbar" },
      levelSelect,
      searchInput,
      h("label", { class: "check-row", title: "Показувати звичайні INFO-записи «Now playing» і автопідбору YTM (вони все одно пишуться в буфер і файл)" }, playbackCheck, "Показувати етер"),
      countEl,
    ),
    listHost,
  );

  refresh();
  syncPolling();

  return {
    el,
    refresh,
    destroy: () => {
      destroyed = true;
      clearTimeout(searchDebounce);
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    },
  };
}
