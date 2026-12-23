/** Admin Backups & Sync tab (/admin -> Бекапи): on-demand DB backups + safe JSON catalog sync (Local <-> Prod). */

import { fmtBytes, h, icon } from "../core/dom.js";
import { apiRequest, fetchCatalog } from "../core/api.js";
import { apiUrl, getAdminBearer, isCrossOriginBackend } from "../core/config.js";
import { store } from "../core/store.js";
import { openConfirmDialog } from "../components/dialog.js";
import { showToast } from "../components/toast.js";

function fmtDate(ms) {
  if (!ms) return "—";
  try {
    return new Date(ms).toLocaleString("uk-UA", {
      year: "numeric",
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

async function authenticatedDownload(path, fallbackFilename) {
  const headers = new Headers({
    "X-Client-Id": store.clientId,
    "ngrok-skip-browser-warning": "1",
  });
  const bearer = getAdminBearer();
  if (bearer && (isCrossOriginBackend() || !store.session.csrfToken)) {
    headers.set("Authorization", `Bearer ${bearer}`);
  }
  const resp = await fetch(apiUrl(path), { headers, credentials: "include" });
  if (!resp.ok) {
    let msg = `Помилка сервера (${resp.status})`;
    try {
      const err = await resp.json();
      if (err?.detail) msg = err.detail;
    } catch {
      // ignore non-json error body
    }
    throw new Error(msg);
  }
  const disp = resp.headers.get("content-disposition") || "";
  const match = disp.match(/filename="([^"]+)"/i);
  const filename = match ? match[1] : fallbackFilename;
  const blob = await resp.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function isLocalHostEnv() {
  const host = String(window.location?.hostname || "").toLowerCase();
  if (!host) return false;
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local")) return true;
  if (/^192\.168\.\d+\.\d+$/.test(host) || /^10\.\d+\.\d+\.\d+$/.test(host)) return true;
  return false;
}

export function createAdminBackupsController() {
  let destroyed = false;
  let loadedSyncData = null;
  let loadedSyncName = "";

  const capsEl = h("p", { class: "field-hint" }, "Завантаження…");
  const sendTgCheck = h("input", { type: "checkbox", checked: true });
  const runBtn = h("button", { type: "button", class: "btn accent sm" }, icon("sync", "sm"), "Зробити бекап зараз");
  const refreshBtn = h("button", { type: "button", class: "btn sm" }, icon("refresh", "sm"), "Оновити");
  const listHost = h("div", { class: "admin-logs-list" });

  // ── Direct Remote Sync (shown locally only, or when REMOTE_SYNC_* is configured) ──
  const remoteUrlInput = h("input", {
    type: "text",
    name: "sakuradio-sync-url",
    class: "textbox admin-search-input",
    placeholder: "https://sakuradio.okashi.ceo",
    autocomplete: "off",
    inputmode: "url",
    spellcheck: "false",
    "data-lpignore": "true",
    "data-1p-ignore": "true",
    "aria-label": "URL віддаленого сервера",
  });
  const remoteTokenInput = h("input", {
    type: "password",
    name: "sakuradio-sync-token",
    class: "textbox",
    placeholder: "Admin Token сервера (або REMOTE_SYNC_ADMIN_TOKEN у .env)",
    autocomplete: "new-password",
    "data-lpignore": "true",
    "data-1p-ignore": "true",
    style: { minWidth: "240px", flex: "1 1 240px" },
    "aria-label": "Admin Token віддаленого сервера",
  });
  const remoteHintEl = h("p", { class: "field-hint" }, "Прямий обмін даними сервер ↔ сервер без скачування JSON-файлів.");
  const remoteWarnEl = h("div", { class: "sync-remote-bar", hidden: true });
  const remotePreviewPullBtn = h("button", { type: "button", class: "btn sm" }, "Перевірити ←");
  const remotePullBtn = h("button", { type: "button", class: "btn accent sm" }, "Тягнути з сервера ←");
  const remotePreviewPushBtn = h("button", { type: "button", class: "btn sm" }, "Перевірити →");
  const remotePushBtn = h("button", { type: "button", class: "btn accent sm" }, "Відправити на сервер →");
  const remoteProgressDotEl = h("span", { class: "sync-progress-dot", "aria-hidden": "true" });
  const remoteProgressTextEl = h("span", { class: "sync-progress-text" }, "");
  const remoteProgressTimeEl = h("span", { class: "sync-progress-time num" }, "");
  const remoteProgressBarEl = h("progress", { class: "sync-progress-bar", max: "100", "aria-label": "Прогрес синхронізації" });
  const remoteProgressEl = h(
    "div",
    { class: "sync-progress-box", hidden: true, role: "status", "aria-live": "polite" },
    h("div", { class: "sync-progress-head" }, remoteProgressDotEl, remoteProgressTextEl, remoteProgressTimeEl),
    remoteProgressBarEl,
  );
  const remoteSummaryEl = h("div", { class: "admin-logs-kpis", hidden: true });
  const remoteResultHost = h("div", { class: "admin-logs-list", hidden: true });
  const remoteSyncSection = h("section", { class: "card admin-logs-card", hidden: !isLocalHostEnv() });

  // ── Selective Catalog Sync (JSON) ──
  const exportSyncBtn = h("button", { type: "button", class: "btn accent sm" }, "Експортувати каталог (JSON)");
  const fileInput = h("input", { type: "file", accept: ".json,application/json", hidden: true });
  const pickFileBtn = h("button", { type: "button", class: "btn sm" }, "Вибрати JSON-файл");
  const fileNameEl = h("span", { class: "field-hint" }, "Файл не вибрано");
  const applyYtmCheck = h("input", { type: "checkbox", checked: true });
  const applyMoodCheck = h("input", { type: "checkbox", checked: true });
  const applyVerifiedCheck = h("input", { type: "checkbox", checked: true });
  const applyVerificationCheck = h("input", { type: "checkbox", checked: true });
  const createMissingCheck = h("input", { type: "checkbox", checked: true });
  const previewBtn = h("button", { type: "button", class: "btn sm", disabled: true }, "Перевірити зміни");
  const applySyncBtn = h("button", { type: "button", class: "btn accent sm", disabled: true }, "Застосувати на сервері");
  const syncResultHost = h("div", { class: "admin-logs-list", hidden: true });
  const syncSummaryEl = h("div", { class: "admin-logs-kpis", hidden: true });

  const renderBackupsList = (items) => {
    if (!items.length) {
      listHost.replaceChildren(
        h("div", { class: "admin-logs-empty" }, icon("info", "md"), h("p", null, "Бекапів поки немає. Натисніть «Зробити бекап зараз».")),
      );
      return;
    }
    listHost.replaceChildren(
      ...items.map((item) => {
        const dlBtn = h(
          "button",
          {
            type: "button",
            class: "btn sm",
            onclick: async () => {
              dlBtn.disabled = true;
              try {
                await authenticatedDownload(
                  `/api/admin/backups/${encodeURIComponent(item.filename)}`,
                  item.filename,
                );
              } catch (err) {
                showToast(err.message || "Не вдалося завантажити бекап", "err");
              } finally {
                dlBtn.disabled = false;
              }
            },
          },
          "Завантажити",
        );
        return h(
          "article",
          { class: "admin-logs-row" },
          h(
            "div",
            { class: "admin-logs-row-head" },
            h("span", { class: "admin-logs-time" }, fmtDate(item.createdAtMs)),
            h("span", { class: "badge" }, fmtBytes(item.sizeBytes)),
            h("span", { class: "admin-logs-logger", title: item.filename }, item.filename),
            h("span", { class: "admin-logs-msg" }, ""),
            h("div", { class: "admin-logs-row-actions" }, dlBtn),
          ),
        );
      }),
    );
  };

  const refresh = async () => {
    if (destroyed) return;
    try {
      const data = await apiRequest("/api/admin/backups");
      if (destroyed) return;
      const caps = data?.capabilities || {};
      const parts = [
        `БД: SQLite`,
        `Telegram: ${caps.telegramConfigured ? "налаштовано" : "не налаштовано"}`,
      ];
      capsEl.textContent = parts.join(" · ");
      if (!remoteUrlInput.value && caps.remoteSyncUrl) {
        remoteUrlInput.value = caps.remoteSyncUrl;
      }
      const showRemoteSync = isLocalHostEnv() || Boolean(caps.remoteSyncUrl || caps.remoteSyncTokenConfigured);
      remoteSyncSection.hidden = !showRemoteSync;
      remoteHintEl.textContent = caps.remoteSyncTokenConfigured
        ? "REMOTE_SYNC_ADMIN_TOKEN налаштовано в .env — поле токена можна залишати порожнім."
        : "Вкажіть URL і ADMIN_TOKEN прод-сервера (або задайте REMOTE_SYNC_URL / REMOTE_SYNC_ADMIN_TOKEN у локальному .env).";
      runBtn.disabled = false;
      sendTgCheck.disabled = !caps.telegramConfigured;
      if (!caps.telegramConfigured) sendTgCheck.checked = false;
      renderBackupsList(Array.isArray(data?.items) ? data.items : []);
    } catch (err) {
      if (destroyed) return;
      listHost.replaceChildren(
        h("div", { class: "admin-logs-empty" }, h("p", null, err.message || "Не вдалося отримати список бекапів")),
      );
    }
  };

  runBtn.onclick = async () => {
    runBtn.disabled = true;
    runBtn.textContent = "Створення…";
    try {
      const res = await apiRequest("/api/admin/backups/run", {
        method: "POST",
        body: { sendTelegram: sendTgCheck.checked },
      });
      const b = res?.backup;
      showToast(
        `Бекап створено: ${b?.filename || ""}${b?.telegramSent ? " (надіслано у Telegram)" : ""}`,
        "ok",
        4500,
      );
      await refresh();
    } catch (err) {
      showToast(err.message || "Не вдалося створити бекап", "err");
    } finally {
      runBtn.disabled = false;
      runBtn.replaceChildren(icon("sync", "sm"), "Зробити бекап зараз");
    }
  };

  refreshBtn.onclick = () => refresh();

  exportSyncBtn.onclick = async () => {
    exportSyncBtn.disabled = true;
    try {
      await authenticatedDownload("/api/admin/sync/export-catalog", "sakuradio-catalog-sync.json");
      showToast("Експорт каталогу завантажено", "ok");
    } catch (err) {
      showToast(err.message || "Не вдалося експортувати каталог", "err");
    } finally {
      exportSyncBtn.disabled = false;
    }
  };

  pickFileBtn.onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.tracks)) {
        throw new Error("Некоректний файл: відсутній список tracks");
      }
      loadedSyncData = parsed;
      loadedSyncName = file.name;
      fileNameEl.textContent = `${file.name} (${parsed.tracks.length} треків)`;
      previewBtn.disabled = false;
      applySyncBtn.disabled = false;
      syncSummaryEl.hidden = true;
      syncResultHost.hidden = true;
    } catch (err) {
      loadedSyncData = null;
      fileNameEl.textContent = "Помилка читання файлу";
      previewBtn.disabled = true;
      applySyncBtn.disabled = true;
      showToast(err.message || "Не вдалося прочитати JSON", "err");
    }
  };

  let remotePollTimer = null;
  let remoteClockTimer = null;

  const fmtElapsed = (ms) => `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(1)} с`;

  const stopRemoteTimers = () => {
    clearTimeout(remotePollTimer);
    clearInterval(remoteClockTimer);
    remotePollTimer = null;
    remoteClockTimer = null;
  };

  const updateRemoteProgress = ({ state = "running", message = "", percent = null, elapsedMs = 0 }) => {
    remoteProgressEl.hidden = false;
    remoteProgressEl.className = `sync-progress-box${state === "done" ? " is-done" : state === "error" ? " is-err" : ""}`;
    remoteProgressDotEl.className = `sync-progress-dot${state === "running" ? " is-running" : state === "done" ? " is-done" : " is-err"}`;
    remoteProgressTextEl.textContent = message;
    remoteProgressTimeEl.textContent = fmtElapsed(elapsedMs);
    if (percent === null || percent === undefined) {
      remoteProgressBarEl.removeAttribute("value");
    } else {
      remoteProgressBarEl.value = Math.max(0, Math.min(100, Number(percent)));
    }
  };

  const renderSyncDiff = (summaryEl, hostEl, res, labelPrefix) => {
    const matched = Number(res.matched || 0);
    const unmatched = Number(res.unmatched || 0);
    const animesCreated = Number(res.animesCreated || 0);
    const artistsCreated = Number(res.artistsCreated || 0);
    const releasesCreated = Number(res.releasesCreated || 0);
    const tracksCreated = Number(res.tracksCreated || 0);
    const ytmChanged = Number(res.ytmChanged || 0);
    const moodChanged = Number(res.moodChanged || 0);
    const verificationChanged = Number(res.verificationChanged || 0);
    const verifiedMerged = Number(res.verifiedMerged || 0);
    const preview = Array.isArray(res.preview) ? res.preview : [];
    const totalCreated = animesCreated + artistsCreated + releasesCreated + tracksCreated;
    const totalDiffItems = totalCreated + ytmChanged + moodChanged + verificationChanged;

    summaryEl.hidden = false;
    summaryEl.replaceChildren(
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, labelPrefix),
        h("strong", { class: "ach-forge-kpi-val admin-logs-kpi-val is-ok" }, String(matched)),
        h("span", { class: "sync-kpi-sub" }, "збіглося треків"),
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Нові аніме"),
        h(
          "strong",
          { class: `ach-forge-kpi-val num${animesCreated ? " admin-logs-kpi-val is-ok" : ""}` },
          `+${animesCreated.toLocaleString("uk-UA")}`,
        ),
        h(
          "span",
          { class: "sync-kpi-sub num" },
          `артистів: +${artistsCreated.toLocaleString("uk-UA")}${releasesCreated ? ` · релізів: +${releasesCreated.toLocaleString("uk-UA")}` : ""}`,
        ),
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Нові треки"),
        h(
          "strong",
          { class: `ach-forge-kpi-val num${tracksCreated ? " admin-logs-kpi-val is-ok" : ""}` },
          `+${tracksCreated.toLocaleString("uk-UA")}`,
        ),
        unmatched ? h("span", { class: "sync-kpi-sub num" }, `пропущено: ${unmatched.toLocaleString("uk-UA")}`) : null,
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "YTM-посилання"),
        h("strong", { class: `ach-forge-kpi-val${ytmChanged ? " admin-logs-kpi-val is-warn" : ""}` }, String(ytmChanged)),
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Настрій / BPM"),
        h("strong", { class: `ach-forge-kpi-val${moodChanged ? " admin-logs-kpi-val is-warn" : ""}` }, String(moodChanged)),
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Верифікація"),
        h("strong", { class: `ach-forge-kpi-val num${verificationChanged ? " admin-logs-kpi-val is-ok" : ""}` }, String(verificationChanged)),
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Кеш перевірених"),
        h("strong", { class: "ach-forge-kpi-val" }, String(verifiedMerged)),
      ),
    );

    hostEl.hidden = false;
    if (!preview.length) {
      hostEl.replaceChildren(
        h("div", { class: "admin-logs-empty" }, h("p", null, "Змін не виявлено — каталог уже синхронізовано.")),
      );
      return;
    }

    const noteEl = h(
      "div",
      { class: "sync-diff-note" },
      h(
        "span",
        { class: "sync-diff-note-label" },
        icon("viewList", "sm"),
        totalDiffItems > preview.length
          ? `Показано перші ${preview.length} змін`
          : "Знайдені зміни",
      ),
      h(
        "span",
        { class: "badge accent num" },
        totalDiffItems > preview.length
          ? `Усього: ${totalDiffItems.toLocaleString("uk-UA")}`
          : String(preview.length.toLocaleString("uk-UA")),
      ),
    );

    hostEl.replaceChildren(
      noteEl,
      ...preview.map((row) => {
        const changes = Array.isArray(row.changes) ? row.changes : [];
        return h(
          "article",
          { class: "sync-diff-row" },
          h(
            "div",
            { class: "sync-diff-head" },
            h("strong", { class: "sync-diff-title" }, row.title),
            row.anime ? h("span", { class: "sync-diff-anime" }, row.anime) : null,
          ),
          h(
            "div",
            { class: "sync-diff-changes" },
            ...changes.map((chg) => {
              const raw = String(chg);
              const isCreate = raw.startsWith("create:");
              const isMood = raw.startsWith("mood:");
              const isVerified = raw.startsWith("verified:");
              const badgeCls = isCreate || isVerified ? "badge success" : isMood ? "badge accent" : "badge caution";
              const badgeLbl = isCreate ? "Нове" : isVerified ? "Верифікація" : isMood ? "Настрій" : "YTM";
              const clean = raw.replace(/^(?:create|mood|verified|YTM):\s*/i, "").trim();
              return h(
                "div",
                { class: "sync-diff-change" },
                h("span", { class: badgeCls }, badgeLbl),
                h("code", { class: "sync-diff-code" }, clean),
              );
            }),
          ),
        );
      }),
    );
  };

  const setRemoteButtonsDisabled = (flag) => {
    remotePreviewPullBtn.disabled = flag;
    remotePullBtn.disabled = flag;
    remotePreviewPushBtn.disabled = flag;
    remotePushBtn.disabled = flag;
  };

  const restoreRemoteBtnLabels = () => {
    remotePreviewPullBtn.textContent = "Перевірити ←";
    remotePullBtn.textContent = "Тягнути з сервера ←";
    remotePreviewPushBtn.textContent = "Перевірити →";
    remotePushBtn.textContent = "Відправити на сервер →";
  };

  const runRemoteSync = async (direction, dryRun) => {
    const remoteUrl = remoteUrlInput.value.trim();
    const adminToken = remoteTokenInput.value.trim();
    if (!dryRun) {
      const ok = await openConfirmDialog({
        title: direction === "pull" ? "Затягнути дані з віддаленого сервера?" : "Відправити зміни на віддалений сервер?",
        message:
          direction === "pull"
            ? "Вибрані поля каталогу (YTM / настрій / верифікація / кеш) будуть оновлені у ЛОКАЛЬНІЙ БД."
            : "Вибрані поля каталогу (YTM / настрій / верифікація / кеш) будуть оновлені на ВІДДАЛЕНОМУ сервері. Користувачі, чат, плейлісти та пелюстки НЕ змінюються.",
        confirmLabel: direction === "pull" ? "Тягнути ←" : "Відправити →",
        danger: false,
      });
      if (!ok) return;
    }

    stopRemoteTimers();
    setRemoteButtonsDisabled(true);
    const activeBtn =
      direction === "pull"
        ? (dryRun ? remotePreviewPullBtn : remotePullBtn)
        : (dryRun ? remotePreviewPushBtn : remotePushBtn);
    activeBtn.textContent = dryRun
      ? "Перевірка…"
      : (direction === "pull" ? "Завантаження…" : "Відправка…");

    const startedAt = performance.now();
    updateRemoteProgress({
      state: "running",
      message: direction === "pull" ? "Підключення до віддаленого сервера…" : "Підготовка та експорт каталогу…",
      percent: 5,
      elapsedMs: 0,
    });
    remoteClockTimer = setInterval(() => {
      if (destroyed) return;
      remoteProgressTimeEl.textContent = fmtElapsed(performance.now() - startedAt);
    }, 250);

    try {
      const started = await apiRequest("/api/admin/sync/remote/start", {
        method: "POST",
        body: {
          direction,
          remoteUrl: remoteUrl || undefined,
          adminToken: adminToken || undefined,
          dryRun,
          applyYtm: applyYtmCheck.checked,
          applyMood: applyMoodCheck.checked,
          applyVerified: applyVerifiedCheck.checked,
          applyVerification: applyVerificationCheck.checked,
          createMissing: createMissingCheck.checked,
        },
      });
      const jobId = started?.id;
      if (!jobId) throw new Error("Сервер не повернув ідентифікатор завдання синхронізації");

      let finalJob = started;
      while (!destroyed) {
        await new Promise((resolve) => {
          remotePollTimer = setTimeout(resolve, 350);
        });
        if (destroyed) return;
        const st = await apiRequest(`/api/admin/sync/remote/status/${encodeURIComponent(jobId)}`);
        updateRemoteProgress({
          state: st.state,
          message: st.message || "Обробка…",
          percent: st.percent,
          elapsedMs: st.elapsedMs ?? (performance.now() - startedAt),
        });
        if (st.state === "done" || st.state === "error") {
          finalJob = st;
          break;
        }
      }

      if (finalJob.state === "error") {
        throw new Error(finalJob.error || finalJob.message || "Помилка прямої синхронізації");
      }

      const res = finalJob.result || {};
      const elapsedStr = fmtElapsed(finalJob.elapsedMs ?? (performance.now() - startedAt));
      const modeLabel = res.syncMode === "delta" ? "дельта" : res.syncMode === "full" ? "повний пакет" : "";
      const sizeLabel =
        typeof res.transferBytes === "number"
          ? (res.transferBytes === 0 ? "0 Б" : fmtBytes(res.transferBytes))
          : "";
      const detailSuffix = modeLabel
        ? ` · ${modeLabel}${sizeLabel ? ` (${sizeLabel})` : ""}`
        : "";
      updateRemoteProgress({
        state: "done",
        message: `${dryRun ? "Перевірку" : "Синхронізацію"} завершено за ${elapsedStr}${detailSuffix}`,
        percent: 100,
        elapsedMs: finalJob.elapsedMs ?? (performance.now() - startedAt),
      });

      const prefix = `${dryRun ? "Перевірка" : "Застосовано"} (${direction === "pull" ? "← pull" : "→ push"})`;
      if (direction === "pull" && res.remoteAnimeCount == null) {
        remoteWarnEl.hidden = false;
        remoteWarnEl.className = "sync-remote-bar is-warn";
        remoteWarnEl.removeAttribute("title");
        remoteWarnEl.replaceChildren(
          icon("error", "sm"),
          h(
            "span",
            null,
            `Віддалений сервер повернув старий формат (${res.remoteFormat || "v1"}) без списку тайтлів/артистів/релізів. ` +
              `Оновіть і перезапустіть бекенд-контейнер на хості (docker compose up -d --build).`,
          ),
        );
      } else if (direction === "pull") {
        remoteWarnEl.hidden = false;
        remoteWarnEl.className = "sync-remote-bar";
        remoteWarnEl.title = `Формат: ${res.remoteFormat || "v2"}`;
        const statPill = (label, val) =>
          h(
            "span",
            { class: "badge sync-remote-pill num" },
            h("span", { class: "sync-remote-pill-lbl" }, `${label}:`),
            h("strong", null, Number(val ?? 0).toLocaleString("uk-UA")),
          );
        remoteWarnEl.replaceChildren(
          h("span", { class: "sync-remote-bar-title" }, icon("database", "sm"), "На сервері"),
          h(
            "div",
            { class: "sync-remote-pills" },
            statPill("Аніме", res.remoteAnimeCount),
            statPill("Артистів", res.remoteArtistCount),
            statPill("Релізів", res.remoteReleaseCount),
            statPill("Треків", res.remoteTrackCount),
          ),
        );
      } else {
        remoteWarnEl.hidden = true;
      }
      renderSyncDiff(remoteSummaryEl, remoteResultHost, res, prefix);
      if (!dryRun) {
        showToast(
          `${prefix} (${elapsedStr}): +${res.animesCreated || 0} аніме, +${res.artistsCreated || 0} артистів, +${res.tracksCreated || 0} треків, YTM ${res.ytmChanged}, вериф. ${res.verificationChanged || 0}`,
          "ok",
          4500,
        );
        if (direction === "pull") await fetchCatalog();
      }
    } catch (err) {
      updateRemoteProgress({
        state: "error",
        message: err.message || "Помилка прямої синхронізації",
        percent: 0,
        elapsedMs: performance.now() - startedAt,
      });
      showToast(err.message || "Помилка прямої синхронізації", "err");
    } finally {
      stopRemoteTimers();
      restoreRemoteBtnLabels();
      setRemoteButtonsDisabled(false);
    }
  };

  remotePreviewPullBtn.onclick = () => runRemoteSync("pull", true);
  remotePullBtn.onclick = () => runRemoteSync("pull", false);
  remotePreviewPushBtn.onclick = () => runRemoteSync("push", true);
  remotePushBtn.onclick = () => runRemoteSync("push", false);

  const runSync = async (dryRun) => {
    if (!loadedSyncData) return;
    if (!dryRun) {
      const ok = await openConfirmDialog({
        title: "Застосувати синхронізацію каталогу?",
        message: `Вибрані поля з «${loadedSyncName}» будуть оновлені в БД сервера. Користувачі, чат, плейлісти та історія НЕ змінюються.`,
        confirmLabel: "Застосувати",
        danger: false,
      });
      if (!ok) return;
    }
    previewBtn.disabled = true;
    applySyncBtn.disabled = true;
    const activeJsonBtn = dryRun ? previewBtn : applySyncBtn;
    activeJsonBtn.textContent = dryRun ? "Перевірка…" : "Застосування…";
    const startedAt = performance.now();
    try {
      const res = await apiRequest("/api/admin/sync/import-catalog", {
        method: "POST",
        body: {
          data: loadedSyncData,
          dryRun,
          applyYtm: applyYtmCheck.checked,
          applyMood: applyMoodCheck.checked,
          applyVerified: applyVerifiedCheck.checked,
          applyVerification: applyVerificationCheck.checked,
          createMissing: createMissingCheck.checked,
        },
      });
      renderSyncDiff(syncSummaryEl, syncResultHost, res, dryRun ? "Попередній перегляд" : "Застосовано");
      if (!dryRun) {
        const elapsedStr = fmtElapsed(performance.now() - startedAt);
        showToast(
          `Синхронізацію виконано (${elapsedStr}): +${res.animesCreated || 0} аніме, +${res.artistsCreated || 0} артистів, +${res.tracksCreated || 0} треків, YTM ${res.ytmChanged}, вериф. ${res.verificationChanged || 0}`,
          "ok",
          4500,
        );
        await fetchCatalog();
      }
    } catch (err) {
      showToast(err.message || "Помилка синхронізації каталогу", "err");
    } finally {
      previewBtn.textContent = "Перевірити зміни";
      applySyncBtn.textContent = "Застосувати на сервері";
      previewBtn.disabled = false;
      applySyncBtn.disabled = false;
    }
  };

  previewBtn.onclick = () => runSync(true);
  applySyncBtn.onclick = () => runSync(false);

  remoteSyncSection.replaceChildren(
    h(
      "div",
      { class: "admin-logs-header" },
      h(
        "div",
        { class: "grow" },
        h("h2", { class: "t-subtitle" }, "Пряма синхронізація з віддаленим сервером"),
        remoteHintEl,
      ),
    ),
    h("div", { class: "admin-logs-toolbar" }, remoteUrlInput, remoteTokenInput),
    h(
      "div",
      { class: "admin-logs-toolbar" },
      h("label", { class: "check-row" }, applyYtmCheck, "YTM-посилання"),
      h("label", { class: "check-row" }, applyMoodCheck, "Настрій / BPM"),
      h("label", { class: "check-row" }, applyVerificationCheck, "Верифікація треків"),
      h("label", { class: "check-row" }, applyVerifiedCheck, "Кеш перевірених"),
      h("label", { class: "check-row" }, createMissingCheck, "Створювати відсутні тайтли/артистів/треки"),
    ),
    h(
      "div",
      { class: "row-actions", style: { flexWrap: "wrap" } },
      remotePreviewPullBtn,
      remotePullBtn,
      remotePreviewPushBtn,
      remotePushBtn,
    ),
    remoteProgressEl,
    remoteWarnEl,
    remoteSummaryEl,
    remoteResultHost,
  );

  const el = h(
    "div",
    { class: "ytm-audit-list", style: { maxHeight: "none", overflowY: "visible", gap: "14px" } },
    h(
      "section",
      { class: "card admin-logs-card" },
      h(
        "div",
        { class: "admin-logs-header" },
        h(
          "div",
          { class: "grow" },
          h("h2", { class: "t-subtitle" }, "Ручний бекап бази даних"),
          capsEl,
        ),
        h(
          "div",
          { class: "row-actions" },
          h("label", { class: "check-row" }, sendTgCheck, "Надіслати в Telegram"),
          refreshBtn,
          runBtn,
        ),
      ),
      listHost,
    ),
    remoteSyncSection,
    h(
      "section",
      { class: "card admin-logs-card" },
      h(
        "div",
        { class: "admin-logs-header" },
        h(
          "div",
          { class: "grow" },
          h("h2", { class: "t-subtitle" }, "Синхронізація через JSON-файл (резервний варіант)"),
          h(
            "p",
            { class: "field-hint" },
            "Експорт/імпорт YTM-посилань, настрою/BPM і кешу перевірених треків файлом — без перезапису користувачів, чату, плейлістів чи пелюсток.",
          ),
        ),
        h("div", { class: "row-actions" }, exportSyncBtn),
      ),
      h(
        "div",
        { class: "admin-logs-toolbar" },
        fileInput,
        pickFileBtn,
        fileNameEl,
        previewBtn,
        applySyncBtn,
      ),
      syncSummaryEl,
      syncResultHost,
    ),
  );

  refresh();

  return {
    el,
    refresh,
    destroy: () => {
      destroyed = true;
      stopRemoteTimers();
    },
  };
}
