/** Admin YTM Audit tab (/admin -> Аудит YTM): metadata & optional chromagram check, replace/manual/dismiss actions. */

import { h, icon } from "../core/dom.js";
import { apiRequest, fetchCatalog } from "../core/api.js";
import { getAllTracksFlat } from "../core/store.js";
import { openConfirmDialog } from "../components/dialog.js";
import { openYtmVersionModal } from "../components/ytm-version-modal.js";
import { showToast } from "../components/toast.js";

const REASON_LABELS = {
  wrong_metadata: { text: "Не збігаються метадані", cls: "badge critical" },
  unavailable: { text: "Недоступне / видалене", cls: "badge critical" },
  low_audio_match: { text: "Низький збіг аудіо", cls: "badge caution" },
};

function renderReasonBadge(reason) {
  const meta = REASON_LABELS[reason] || { text: reason, cls: "badge" };
  return h("span", { class: meta.cls }, meta.text);
}

export function createAdminYtmAuditController({ onSuspiciousCountChanged } = {}) {
  let pollTimer = null;
  let destroyed = false;
  let loading = false;
  let lastStatus = null;

  const animeFilterInput = h("input", {
    type: "search",
    class: "textbox admin-search-input",
    placeholder: "Фільтр за назвою аніме або треку (порожньо = усі)…",
    autocomplete: "off",
    spellcheck: "false",
  });
  const limitInput = h("input", {
    type: "number",
    class: "textbox",
    min: "0",
    max: "2000",
    value: "0",
    title: "0 = перевірити всі треки",
    style: { width: "92px", flex: "none" },
    "aria-label": "Ліміт треків",
  });
  const suggestCheck = h("input", { type: "checkbox", checked: true });
  const forceCheck = h("input", { type: "checkbox", checked: false });
  const audioCheck = h("input", { type: "checkbox", checked: false });
  const audioThresholdInput = h("input", {
    type: "number",
    class: "textbox",
    min: "0.2",
    max: "0.95",
    step: "0.02",
    value: "0.58",
    title: "Поріг схожості аудіо-хроми (0.20–0.95)",
    style: { width: "80px", flex: "none" },
    "aria-label": "Поріг аудіо",
  });

  const startBtn = h("button", { type: "button", class: "btn accent sm" }, icon("search", "sm"), "Запустити аудит");
  const stopBtn = h("button", { type: "button", class: "btn danger sm", hidden: true }, "Зупинити");
  const resetCacheBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle sm",
      title: "Скинути кеш перевірених треків, щоб перевірити все заново",
      hidden: true,
    },
    "Скинути кеш",
  );
  const applyAllBtn = h(
    "button",
    { type: "button", class: "btn sm", hidden: true },
    icon("check", "sm"),
    "Застосувати всі заміни",
  );

  const kpisHost = h("div", { class: "admin-logs-kpis" });
  const progressWrap = h("div", { class: "ytm-audit-progress", hidden: true });
  const progressFill = h("div", { class: "ytm-audit-progress-fill" });
  const progressText = h("div", { class: "field-hint" });
  progressWrap.append(h("div", { class: "ytm-audit-bar" }, progressFill), progressText);
  const hintEl = h("p", { class: "field-hint" }, "Перевірка по метаданих легка і без ffmpeg. Режим аудіо-хроми вмикайте лише локально (навантажує CPU).");
  const listHost = h("div", { class: "ytm-audit-list" });

  const renderStatus = (st) => {
    lastStatus = st;
    const total = Number(st.total || 0);
    const processed = Number(st.processed || 0);
    const okCount = Number(st.okCount || 0);
    const errors = Number(st.errors || 0);
    const skippedVerified = Number(st.skippedVerified || 0);
    const verifiedTotal = Number(st.verifiedTotal || 0);
    const items = Array.isArray(st.items) ? st.items : [];
    const withSug = items.filter((it) => Boolean(it.suggestedVideoId)).length;
    const running = Boolean(st.running);

    if (typeof onSuspiciousCountChanged === "function") {
      onSuspiciousCountChanged(items.length);
    }

    audioCheck.disabled = !st.ffmpegAvailable || running;
    forceCheck.disabled = running;
    audioCheck.title = st.ffmpegAvailable
      ? "Порівнювати аудіо-хрому з tv_audio (потребує ffmpeg і навантажує CPU)"
      : "ffmpeg не знайдено на сервері";
    if (!st.ffmpegAvailable) audioCheck.checked = false;

    startBtn.disabled = running;
    stopBtn.hidden = !running;
    resetCacheBtn.hidden = running || verifiedTotal === 0;
    resetCacheBtn.textContent = `Скинути кеш (${verifiedTotal})`;
    applyAllBtn.hidden = running || withSug === 0;
    applyAllBtn.replaceChildren(icon("check", "sm"), `Застосувати всі заміни (${withSug})`);

    kpisHost.replaceChildren(
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Перевірено"),
        h("strong", { class: "ach-forge-kpi-val" }, total > 0 ? `${processed}/${total}` : "—"),
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Гарний збіг"),
        h("strong", { class: "ach-forge-kpi-val admin-logs-kpi-val is-ok" }, String(okCount)),
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Зафіксовано (кеш)"),
        h("strong", { class: "ach-forge-kpi-val" }, String(verifiedTotal)),
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Підозрілі"),
        h("strong", { class: `ach-forge-kpi-val ${items.length ? "admin-logs-kpi-val is-err" : ""}` }, String(items.length)),
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Є заміна"),
        h("strong", { class: "ach-forge-kpi-val" }, String(withSug)),
      ),
      h(
        "div",
        { class: "ach-forge-kpi" },
        h("span", { class: "ach-forge-kpi-lbl" }, "Помилки"),
        h("strong", { class: `ach-forge-kpi-val ${errors ? "admin-logs-kpi-val is-warn" : ""}` }, String(errors)),
      ),
    );

    const skipSuffix = skippedVerified > 0 ? ` · пропущено з кешу: ${skippedVerified}` : "";
    if (running) {
      const pct = total > 0 ? Math.round((processed / total) * 100) : 0;
      progressWrap.hidden = false;
      progressFill.style.width = `${pct}%`;
      progressText.textContent = `Перевірка: ${processed}/${total} (${pct}%)${skipSuffix}${st.currentTrackTitle ? ` · ${st.currentTrackTitle}` : ""}`;
      if (!pollTimer) pollTimer = setInterval(refresh, 2000);
    } else {
      if (total > 0 || skippedVerified > 0) {
        progressWrap.hidden = false;
        progressFill.style.width = `${total > 0 ? Math.round((processed / total) * 100) : 100}%`;
        progressText.textContent = st.stopped
          ? `Зупинено на ${processed}/${total}${skipSuffix}. Знайдено підозрілих: ${items.length}.`
          : `Готово: перевірено ${processed}/${total}${skipSuffix}, підозрілих: ${items.length}, із готовою заміною: ${withSug}.`;
      } else {
        progressWrap.hidden = true;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    renderItems(items);
  };

  const renderItems = (items) => {
    if (!items.length) {
      const emptyMsg = lastStatus?.total > 0
        ? "Підозрілих треків не залишилось."
        : "Натисніть «Запустити аудит», щоб перевірити прив’язані YTM-треки.";
      listHost.replaceChildren(
        h("div", { class: "admin-logs-empty" }, icon("info", "md"), h("p", null, emptyMsg)),
      );
      return;
    }

    listHost.replaceChildren(
      ...items.map((item) => {
        const hasSug = Boolean(item.suggestedVideoId);
        const curMeta = item.currentYtmTitle
          ? `${item.currentYtmTitle}${item.currentYtmArtist ? ` — ${item.currentYtmArtist}` : ""}`
          : "Відео недоступне";
        const scoreBits = [];
        if (item.currentMetaScore != null) scoreBits.push(`meta ${Number(item.currentMetaScore).toFixed(2)}`);
        if (item.currentAudioScore != null) {
          scoreBits.push(`audio ${Math.round(Number(item.currentAudioScore) * 100)}%`);
        }

        const replaceBtn = hasSug
          ? h(
              "button",
              {
                type: "button",
                class: "btn accent sm",
                onclick: async () => {
                  replaceBtn.disabled = true;
                  try {
                    await apiRequest("/api/admin/ytm-audit/apply", {
                      method: "POST",
                      body: { trackId: item.trackId, videoId: item.suggestedVideoId },
                    });
                    showToast(`Замінено YTM для «${item.title}»`, "ok");
                    await fetchCatalog();
                    await refresh();
                  } catch (err) {
                    showToast(err.message || "Не вдалося замінити трек", "err");
                    replaceBtn.disabled = false;
                  }
                },
              },
              icon("check", "sm"),
              "Замінити",
            )
          : null;

        const manualBtn = h(
          "button",
          {
            type: "button",
            class: "btn sm",
            title: "Відкрити пошук версій YTM для ручного вибору",
            onclick: () => {
              const fromStore = getAllTracksFlat().find((tr) => tr.id === item.trackId);
              const trackObj = fromStore || {
                id: item.trackId,
                animeId: item.animeId,
                title: item.title,
                artistDisplay: item.artist,
                animeTitle: item.anime,
                ytmVideoId: item.currentVideoId,
                ytmStatus: "resolved",
              };
              openYtmVersionModal(trackObj, {
                onUpdated: async () => {
                  await apiRequest("/api/admin/ytm-audit/dismiss", {
                    method: "POST",
                    body: { trackId: item.trackId, source: "manual" },
                  }).catch(() => {});
                  await refresh();
                },
              });
            },
          },
          icon("search", "sm"),
          "Підібрати вручну",
        );

        const notFoundBtn = h(
          "button",
          {
            type: "button",
            class: "btn sm",
            title: "Скинути хибне посилання й перенести трек у «Неприв’язані → Не знайдено на YTM»",
            onclick: async () => {
              notFoundBtn.disabled = true;
              try {
                await apiRequest("/api/admin/ytm-audit/mark-not-found", {
                  method: "POST",
                  body: { trackId: item.trackId },
                });
                showToast(`«${item.title}» перенесено в ручну чергу`, "info");
                await fetchCatalog();
                await refresh();
              } catch (err) {
                showToast(err.message || "Помилка скидання", "err");
                notFoundBtn.disabled = false;
              }
            },
          },
          "У ручну чергу",
        );

        const dismissBtn = h(
          "button",
          {
            type: "button",
            class: "btn subtle sm",
            title: "Залишити поточну прив’язку та прибрати зі списку",
            onclick: async () => {
              dismissBtn.disabled = true;
              try {
                await apiRequest("/api/admin/ytm-audit/dismiss", {
                  method: "POST",
                  body: { trackId: item.trackId },
                });
                await refresh();
              } catch (err) {
                showToast(err.message || "Помилка", "err");
                dismissBtn.disabled = false;
              }
            },
          },
          "ОК, залишити",
        );

        return h(
          "article",
          { class: "ytm-audit-row" },
          h(
            "div",
            { class: "ytm-audit-row-top" },
            h(
              "div",
              { class: "grow" },
              h("strong", { class: "ytm-audit-title" }, item.title),
              h(
                "div",
                { class: "field-hint" },
                `${item.artist || "Невідомий виконавець"}${item.anime ? ` · ${item.anime}` : ""}${scoreBits.length ? ` · ${scoreBits.join(" · ")}` : ""}`,
              ),
            ),
            h("div", { class: "ytm-audit-badges" }, ...(item.reasons || []).map(renderReasonBadge)),
          ),
          h(
            "div",
            { class: "ytm-audit-compare" },
            h(
              "div",
              { class: "ytm-audit-side is-current" },
              h("span", { class: "ytm-audit-lbl" }, "Поточне:"),
              h(
                "a",
                { href: item.currentUrl, target: "_blank", rel: "noopener noreferrer" },
                `${item.currentVideoId} — ${curMeta}`,
              ),
            ),
            hasSug
              ? h(
                  "div",
                  { class: "ytm-audit-side is-suggested" },
                  h("span", { class: "ytm-audit-lbl" }, "Заміна:"),
                  h(
                    "a",
                    { href: item.suggestedUrl, target: "_blank", rel: "noopener noreferrer" },
                    `${item.suggestedVideoId} — ${item.suggestedTitle || ""}${item.suggestedArtist ? ` — ${item.suggestedArtist}` : ""}`,
                  ),
                  h(
                    "span",
                    { class: "badge success" },
                    `score ${Number(item.suggestedScore || 0).toFixed(2)}${item.suggestedAudioScore != null ? ` · audio ${Math.round(Number(item.suggestedAudioScore) * 100)}%` : ""}`,
                  ),
                )
              : h(
                  "div",
                  { class: "ytm-audit-side is-missing" },
                  h("span", { class: "ytm-audit-lbl" }, "Заміна:"),
                  h("span", { class: "text-3" }, "Надійної заміни не знайдено — підберіть вручну або перенесіть у ручну чергу"),
                ),
          ),
          h("div", { class: "row-actions ytm-audit-actions" }, replaceBtn, manualBtn, notFoundBtn, dismissBtn),
        );
      }),
    );
  };

  const refresh = async () => {
    if (destroyed || loading) return;
    loading = true;
    try {
      const st = await apiRequest("/api/admin/ytm-audit/status");
      if (destroyed) return;
      renderStatus(st);
    } catch (err) {
      if (destroyed) return;
      listHost.replaceChildren(
        h("div", { class: "admin-logs-empty" }, h("p", null, err.message || "Не вдалося отримати статус аудиту")),
      );
    } finally {
      loading = false;
    }
  };

  startBtn.onclick = async () => {
    startBtn.disabled = true;
    try {
      const res = await apiRequest("/api/admin/ytm-audit/start", {
        method: "POST",
        body: {
          anime: animeFilterInput.value.trim(),
          limit: Number(limitInput.value) || 0,
          suggest: suggestCheck.checked,
          audio: audioCheck.checked,
          force: forceCheck.checked,
          audioThreshold: Number(audioThresholdInput.value) || 0.58,
        },
      });
      if (res.started) {
        showToast(`Запущено аудит для ${res.total} треків`, "ok");
      } else if (res.alreadyRunning) {
        showToast("Аудит уже виконується", "info");
      } else if (res.skippedVerified > 0) {
        showToast(`Усі треки (${res.skippedVerified}) уже перевірені й зафіксовані у кеші!`, "info");
      } else {
        showToast("Не знайдено треків для перевірки", "info");
      }
      renderStatus(res);
    } catch (err) {
      showToast(err.message || "Не вдалося запустити аудит", "err");
      startBtn.disabled = false;
    }
  };

  stopBtn.onclick = async () => {
    try {
      await apiRequest("/api/admin/ytm-audit/stop", { method: "POST" });
      showToast("Зупинка після поточного треку", "info");
    } catch (err) {
      showToast(err.message || "Не вдалося зупинити аудит", "err");
    }
  };

  resetCacheBtn.onclick = async () => {
    const count = Number(lastStatus?.verifiedTotal || 0);
    if (!count) return;
    const ok = await openConfirmDialog({
      title: "Скинути кеш перевірених треків?",
      message: `${count} зафіксованих треків знову перевірятимуться під час наступного запуску аудиту.`,
      confirmLabel: "Скинути",
      danger: true,
    });
    if (!ok) return;
    resetCacheBtn.disabled = true;
    try {
      await apiRequest("/api/admin/ytm-audit/verified", { method: "DELETE" });
      showToast("Кеш перевірених треків очищено", "ok");
      await refresh();
    } catch (err) {
      showToast(err.message || "Не вдалося очистити кеш", "err");
    } finally {
      resetCacheBtn.disabled = false;
    }
  };

  applyAllBtn.onclick = async () => {
    const withSug = (lastStatus?.items || []).filter((it) => Boolean(it.suggestedVideoId)).length;
    if (!withSug) return;
    const ok = await openConfirmDialog({
      title: "Застосувати всі запропоновані заміни?",
      message: `Буде оновлено YTM-посилання для ${withSug} треків.`,
      confirmLabel: "Застосувати",
      danger: false,
    });
    if (!ok) return;
    applyAllBtn.disabled = true;
    try {
      const res = await apiRequest("/api/admin/ytm-audit/apply-all", { method: "POST" });
      showToast(`Оновлено треків: ${res.applied || 0}`, "ok");
      await fetchCatalog();
      await refresh();
    } catch (err) {
      showToast(err.message || "Помилка масової заміни", "err");
    } finally {
      applyAllBtn.disabled = false;
    }
  };

  const el = h(
    "section",
    { class: "card admin-logs-card" },
    h(
      "div",
      { class: "admin-logs-header" },
      h("div", { class: "grow" }, h("h2", { class: "t-subtitle" }, "Аудит YTM-прив’язок"), hintEl),
      h("div", { class: "row-actions" }, startBtn, stopBtn, applyAllBtn, resetCacheBtn),
    ),
    h(
      "div",
      { class: "admin-logs-toolbar" },
      animeFilterInput,
      h("label", { class: "check-row" }, "Ліміт:", limitInput),
      h("label", { class: "check-row" }, suggestCheck, "Шукати заміну"),
      h("label", { class: "check-row" }, forceCheck, "Перевіряти заново"),
      h("label", { class: "check-row" }, audioCheck, "Звірити аудіо (ffmpeg)"),
      h("label", { class: "check-row" }, "Поріг:", audioThresholdInput),
    ),
    kpisHost,
    progressWrap,
    listHost,
  );

  refresh();

  return {
    el,
    refresh,
    destroy: () => {
      destroyed = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    },
  };
}
