/** Admin YTM Audit tab (/admin -> Аудит YTM): metadata & optional chromagram check, replace/manual/dismiss actions. */

import { h, icon } from "../core/dom.js";
import { apiRequest, fetchCatalog } from "../core/api.js";
import { getAllTracksFlat } from "../core/store.js";
import { createAutocomplete } from "../components/autocomplete.js";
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
  let checking = null;
  let renderedItems = "";
  const PAGE_SIZE = 100;
  let filterQuery = "";
  let filterReason = "";
  let filterSug = "";
  let visibleLimit = PAGE_SIZE;
  let filterDebounce = null;
  const draftKey = "sakuradio.ytmAudit.options";

  const animeFilterInput = h("input", {
    type: "search",
    class: "textbox admin-search-input",
    placeholder: "Обмежити запуск: назва аніме або треку…",
    title: "Обмежує, які треки перевіряти при натисканні «Запустити аудит» (порожньо = весь каталог)",
    "aria-label": "Обмежити запуск аудиту за назвою аніме або треку",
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
    step: "0.01",
    value: "0.58",
    title: "Поріг схожості аудіо-хроми (0.20–0.95)",
    style: { width: "80px", flex: "none" },
    "aria-label": "Поріг аудіо",
  });

  const startBtn = h("button", { type: "button", class: "btn accent sm" }, icon("search", "sm"), "Запустити аудит");
  const resumeBtn = h("button", { type: "button", class: "btn accent sm", hidden: true }, "Продовжити");
  const stopBtn = h("button", { type: "button", class: "btn sm", hidden: true }, "Призупинити");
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
  const hintEl = h("p", { class: "field-hint" }, "Прогрес зберігається після кожного треку. Звірка аудіо через ffmpeg навантажує процесор.");
  const queueTitle = h("h3", { class: "t-body-strong" });
  const resultsSearchInput = h("input", {
    type: "search",
    class: "textbox admin-search-input",
    placeholder: "Фільтр результатів: трек, виконавець, аніме, ID відео…",
    "aria-label": "Фільтр результатів аудиту",
    autocomplete: "off",
    spellcheck: "false",
  });
  const resultsReasonSelect = h(
    "select",
    { class: "select", "aria-label": "Фільтр за причиною", style: { flex: "none" } },
    h("option", { value: "" }, "Усі причини"),
    ...Object.entries(REASON_LABELS).map(([val, meta]) => h("option", { value: val }, meta.text)),
  );
  const resultsSugSelect = h(
    "select",
    { class: "select", "aria-label": "Фільтр за наявністю заміни", style: { flex: "none" } },
    h("option", { value: "" }, "Усі заміни"),
    h("option", { value: "with" }, "Є заміна"),
    h("option", { value: "without" }, "Без заміни"),
  );
  const clearFilterBtn = h("button", { type: "button", class: "btn subtle sm", hidden: true }, "Скинути");
  const listHost = h("div", { class: "ytm-audit-list" });
  let selectedTrack = null;
  const singleTrack = createAutocomplete({
    placeholder: "Назва, виконавець або ID відео…",
    getOptions: (query) => {
      const needle = query.trim().toLowerCase();
      if (!needle) return [];
      const matches = [];
      for (const tr of getAllTracksFlat()) {
        if (!tr.ytmVideoId || tr.isBanned) continue;
        const label = `${tr.title} — ${tr.artistDisplay}`;
        const sublabel = [tr.animeTitle, tr.ytmVideoId].filter(Boolean).join(" · ");
        if (`${label} ${sublabel}`.toLowerCase().includes(needle)) {
          matches.push({ label, sublabel, trackId: tr.id, title: tr.title });
          if (matches.length >= 12) break;
        }
      }
      return matches;
    },
    onSelect: (choice) => { selectedTrack = choice; },
  });
  singleTrack.input.setAttribute("aria-label", "Один трек для перевірки");
  const singleBtn = h("button", {
    type: "button", class: "btn sm", disabled: true, onclick: () => recheck(selectedTrack),
  }, "Перевірити трек");
  singleTrack.input.addEventListener("input", () => {
    if (singleTrack.input.value !== selectedTrack?.label) selectedTrack = null;
    singleBtn.disabled = !selectedTrack || !lastStatus || lastStatus.running || Boolean(checking);
  });
  const controls = [animeFilterInput, limitInput, suggestCheck, forceCheck, audioCheck, audioThresholdInput];
  startBtn.disabled = true;
  const options = () => ({
    anime: animeFilterInput.value.trim(),
    limit: Math.min(2000, Math.max(0, Math.trunc(Number(limitInput.value) || 0))),
    suggest: suggestCheck.checked,
    force: forceCheck.checked,
    audio: audioCheck.checked,
    audioThreshold: Math.min(0.95, Math.max(0.2, Number(audioThresholdInput.value) || 0.58)),
  });
  for (const el of controls) el.addEventListener("input", () => {
    try {
      localStorage.setItem(draftKey, JSON.stringify({ ...options(), startedAt: lastStatus?.startedAt }));
    } catch {}
  });
  const restore = (st) => {
    let saved = st;
    if (!st.running) {
      try {
        const draft = JSON.parse(localStorage.getItem(draftKey));
        if (draft && draft.startedAt === st.startedAt) saved = draft;
      } catch {}
    }
    animeFilterInput.value = saved.anime || "";
    limitInput.value = saved.limit || 0;
    suggestCheck.checked = saved.suggest !== false;
    forceCheck.checked = Boolean(saved.force);
    audioCheck.checked = Boolean(saved.audio);
    audioThresholdInput.value = saved.audioThreshold ?? 0.58;
  };

  const hasActiveFilter = () => Boolean(filterQuery || filterReason || filterSug);
  const applyFilterChange = () => {
    visibleLimit = PAGE_SIZE;
    if (lastStatus) renderItems(Array.isArray(lastStatus.items) ? lastStatus.items : []);
  };
  const resetResultsFilter = () => {
    clearTimeout(filterDebounce);
    filterQuery = "";
    filterReason = "";
    filterSug = "";
    resultsSearchInput.value = "";
    resultsReasonSelect.value = "";
    resultsSugSelect.value = "";
    applyFilterChange();
  };
  resultsSearchInput.addEventListener("input", () => {
    clearTimeout(filterDebounce);
    const next = resultsSearchInput.value.trim();
    if (!next) {
      filterQuery = "";
      applyFilterChange();
      return;
    }
    filterDebounce = setTimeout(() => {
      filterQuery = next;
      applyFilterChange();
    }, 120);
  });
  resultsReasonSelect.addEventListener("change", () => {
    filterReason = resultsReasonSelect.value;
    applyFilterChange();
  });
  resultsSugSelect.addEventListener("change", () => {
    filterSug = resultsSugSelect.value;
    applyFilterChange();
  });
  clearFilterBtn.onclick = resetResultsFilter;

  const filterItems = (items) => {
    const terms = filterQuery ? filterQuery.toLowerCase().split(/\s+/).filter(Boolean) : [];
    if (!terms.length && !filterReason && !filterSug) return items;
    return items.filter((item) => {
      if (filterReason && !(item.reasons || []).includes(filterReason)) return false;
      if (filterSug === "with" && !item.suggestedVideoId) return false;
      if (filterSug === "without" && item.suggestedVideoId) return false;
      if (terms.length) {
        const hay = [
          item.title,
          item.artist,
          item.anime,
          item.currentVideoId,
          item.currentYtmTitle,
          item.currentYtmArtist,
          item.suggestedVideoId,
          item.suggestedTitle,
          item.suggestedArtist,
        ].filter(Boolean).join(" ").toLowerCase();
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  };

  const renderStatus = (st) => {
    if (!lastStatus || lastStatus.startedAt !== st.startedAt || (!lastStatus.running && st.running)) restore(st);
    lastStatus = st;
    const total = Number(st.total || 0);
    const processed = Number(st.processed || 0);
    const errors = Number(st.errors || 0);
    const skippedVerified = Number(st.skippedVerified || 0);
    const counts = st.verifiedCounts || {};
    const verifiedTotal = Number(st.verifiedTotal || 0);
    const items = Array.isArray(st.items) ? st.items : [];
    const withSug = items.filter((it) => Boolean(it.suggestedVideoId)).length;
    const running = Boolean(st.running);
    singleTrack.input.disabled = running || Boolean(checking);
    singleBtn.disabled = !selectedTrack || running || Boolean(checking);

    if (typeof onSuspiciousCountChanged === "function") {
      onSuspiciousCountChanged(items.length);
    }

    for (const el of controls) el.disabled = running || Boolean(checking);
    audioCheck.disabled ||= !st.ffmpegAvailable;
    audioCheck.title = st.ffmpegAvailable
      ? "Порівнювати аудіо-хрому з tv_audio (потребує ffmpeg і навантажує CPU)"
      : "ffmpeg не знайдено на сервері";
    if (!st.ffmpegAvailable) audioCheck.checked = false;

    startBtn.disabled = running || Boolean(checking);
    startBtn.hidden = running;
    startBtn.className = st.canResume ? "btn sm" : "btn accent sm";
    startBtn.replaceChildren(icon("search", "sm"), st.canResume ? "Новий аудит" : "Запустити аудит");
    resumeBtn.hidden = running || !st.canResume;
    resumeBtn.disabled = Boolean(checking) || (st.audio && !st.ffmpegAvailable);
    resumeBtn.title = "Продовжити з параметрами збереженого запуску";
    resumeBtn.textContent = `Продовжити (${total - processed})`;
    stopBtn.hidden = !running;
    resetCacheBtn.hidden = running || verifiedTotal === 0;
    resetCacheBtn.disabled = Boolean(checking);
    resetCacheBtn.textContent = `Скинути кеш (${verifiedTotal})`;
    applyAllBtn.hidden = running || withSug === 0 || Boolean(checking);
    applyAllBtn.replaceChildren(icon("check", "sm"), `Застосувати всі заміни (${withSug})`);

    const metric = (label, value, tone = "") => h(
      "div", { class: "ach-forge-kpi" },
      h("span", { class: "ach-forge-kpi-lbl" }, label),
      h("strong", { class: `ach-forge-kpi-val admin-logs-kpi-val ${tone}` }, String(value)),
    );
    kpisHost.replaceChildren(
      metric("Перевірено", total ? `${processed}/${total}` : "—"),
      metric("Лише метадані", counts.metadata ?? "—"),
      metric("Звірено аудіо", counts.audio ?? "—", "is-ok"),
      metric("Підтверджено вручну", counts.manual ?? "—"),
      metric("Чекають рішення", items.length, items.length ? "is-err" : ""),
      metric("Є заміна", withSug),
    );
    progressWrap.hidden = !st.startedAt;
    progressFill.style.width = `${total ? processed / total * 100 : 100}%`;
    const mode = st.audio ? `Аудіо · поріг ${Number(st.audioThreshold).toLocaleString("uk-UA")}` : "Метадані";
    const result = running ? "Перевірка" : st.canResume ? "Призупинено" : "Завершено";
    progressText.textContent = [
      st.saveError && "Не вдалося зберегти прогрес на диск", result, running && st.currentTrackTitle,
      mode, st.anime && `«${st.anime}»`, st.limit && `ліміт ${st.limit}`,
      st.force && "повторна перевірка", st.suggest ? "з пошуком замін" : "без пошуку замін",
      `збігів ${st.okCount || 0}`, `пропущено підтверджених ${skippedVerified}`,
      st.skippedPending && `очікують рішення ${st.skippedPending}`, `помилок ${errors}`,
    ].filter(Boolean).join(" · ");
    if (running && !pollTimer) pollTimer = setInterval(refresh, 2000);
    if (!running && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    // Preserve focus and scroll during status polling when only the cursor changed.
    const signature = JSON.stringify([running, checking, items]);
    if (signature !== renderedItems) {
      renderItems(items);
      renderedItems = signature;
    }
  };

  const recheck = async (item) => {
    if (!item || checking || lastStatus.running) return;
    checking = item.trackId;
    renderStatus(lastStatus);
    try {
      const res = await apiRequest("/api/admin/ytm-audit/recheck", {
        method: "POST", body: { trackId: item.trackId, ...options() },
      });
      showToast(res.item ? `«${item.title}» потребує рішення` : `Збіг підтверджено для «${item.title}»`, res.item ? "info" : "ok");
    } catch (err) {
      showToast(err.message || "Не вдалося перевірити трек", "err");
    } finally {
      checking = null;
      if (!destroyed) {
        renderStatus(lastStatus);
        await refresh();
      }
    }
  };

  const renderItems = (items) => {
    const filtered = filterItems(items);
    const active = hasActiveFilter();
    clearFilterBtn.hidden = !active;
    queueTitle.textContent = active
      ? `Чекають рішення · ${filtered.length} з ${items.length}`
      : `Чекають рішення · ${items.length}`;

    if (!items.length) {
      const emptyMsg = lastStatus?.total > 0
        ? "Підозрілих треків не залишилось."
        : "Натисніть «Запустити аудит», щоб перевірити прив’язані YTM-треки.";
      listHost.replaceChildren(
        h("div", { class: "admin-logs-empty" }, icon("info", "md"), h("p", null, emptyMsg)),
      );
      return;
    }

    if (!filtered.length) {
      listHost.replaceChildren(
        h(
          "div",
          { class: "admin-logs-empty" },
          icon("search", "md"),
          h("p", null, "За цим фільтром нічого не знайдено."),
          h("button", { type: "button", class: "btn sm", onclick: resetResultsFilter }, "Скинути фільтр"),
        ),
      );
      return;
    }

    const visible = filtered.slice(0, visibleLimit);
    const remaining = filtered.length - visible.length;
    const moreFooter = remaining > 0
      ? h(
          "div",
          { class: "row-actions ytm-audit-actions", style: { justifyContent: "center", paddingTop: "6px" } },
          h(
            "button",
            {
              type: "button",
              class: "btn sm",
              onclick: () => {
                visibleLimit += PAGE_SIZE;
                renderItems(items);
              },
            },
            `Показати ще (${Math.min(PAGE_SIZE, remaining)} із ${remaining})`,
          ),
          h(
            "button",
            {
              type: "button",
              class: "btn subtle sm",
              onclick: () => {
                visibleLimit = filtered.length;
                renderItems(items);
              },
            },
            `Показати всі (${filtered.length})`,
          ),
        )
      : null;

    listHost.replaceChildren(
      ...visible.map((item) => {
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
                onUpdated: async (updated) => {
                  await apiRequest("/api/admin/ytm-audit/dismiss", {
                    method: "POST",
                    body: { trackId: item.trackId, source: "manual", currentVideoId: updated?.ytmVideoId },
                  }).catch((err) => showToast(err.message || "Не вдалося зафіксувати версію", "err"));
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
                  body: { trackId: item.trackId, currentVideoId: item.currentVideoId },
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
                  body: { trackId: item.trackId, currentVideoId: item.currentVideoId },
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

        const retryBtn = h("button", {
          type: "button", class: "btn sm", disabled: lastStatus.running || Boolean(checking),
          title: "Перевірити тільки цей трек із вибраними параметрами",
          onclick: () => recheck(item),
        }, checking === item.trackId ? "Перевіряю…" : "Перевірити ще раз");
        if (checking === item.trackId) {
          for (const btn of [replaceBtn, manualBtn, notFoundBtn, dismissBtn]) if (btn) btn.disabled = true;
        }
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
          h("div", { class: "row-actions ytm-audit-actions" }, replaceBtn, manualBtn, retryBtn, notFoundBtn, dismissBtn),
        );
      }),
      ...(moreFooter ? [moreFooter] : []),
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
      renderedItems = "";
      startBtn.disabled = false;
      listHost.replaceChildren(
        h("div", { class: "admin-logs-empty" }, h("p", null, err.message || "Не вдалося отримати статус аудиту")),
      );
    } finally {
      loading = false;
    }
  };

  const start = async (resume) => {
    if (!resume && lastStatus?.canResume && !await openConfirmDialog({
      title: "Почати новий аудит?",
      message: "Нова черга замінить збережений прогрес. Підтвердження та треки, які чекають рішення, залишаться.",
      confirmLabel: "Почати новий",
    })) return;
    startBtn.disabled = resumeBtn.disabled = true;
    try {
      const res = await apiRequest("/api/admin/ytm-audit/start", {
        method: "POST", body: resume ? { resume: true } : options(),
      });
      if (res.alreadyRunning) showToast("Аудит уже виконується", "info");
      else if (res.started) showToast(resume ? "Аудит продовжено" : `В черзі ${res.total} треків`, "ok");
      else showToast("Нових треків для перевірки немає", "info");
      if (!destroyed) renderStatus(res);
    } catch (err) {
      showToast(err.message || "Не вдалося запустити аудит", "err");
      startBtn.disabled = resumeBtn.disabled = false;
    }
  };
  startBtn.onclick = () => start(false);
  resumeBtn.onclick = () => start(true);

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
      message: `Буде очищено ${count} записів кешу. Черга та треки, що чекають рішення, залишаться.`,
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
    const suggestions = Object.fromEntries((lastStatus?.items || [])
      .filter(it => it.suggestedVideoId).map(it => [it.trackId, it.suggestedVideoId]));
    const withSug = Object.keys(suggestions).length;
    if (!withSug) return;
    const ok = await openConfirmDialog({
      title: "Застосувати всі запропоновані заміни?",
      message: `Буде оновлено YTM-посилання для ${withSug} треків з усіх збережених запусків, незалежно від фільтра.`,
      confirmLabel: "Застосувати",
      danger: false,
    });
    if (!ok) return;
    applyAllBtn.disabled = true;
    try {
      const res = await apiRequest("/api/admin/ytm-audit/apply-all", { method: "POST", body: { suggestions } });
      showToast(`Оновлено треків: ${res.applied || 0}` + (res.skipped ? ` · застарілих пропущено ${res.skipped}` : ""), "ok");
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
      h("div", { class: "row-actions ytm-audit-actions" }, resumeBtn, startBtn, stopBtn, applyAllBtn, resetCacheBtn),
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
    h("details", { class: "ytm-audit-single" },
      h("summary", null, "Перевірити один трек із каталогу"),
      h("div", { class: "admin-logs-toolbar" }, singleTrack.wrap, singleBtn)),
    h("div", null, queueTitle,
      h("p", { class: "field-hint" }, "Тут зібрані результати всіх запусків. Для повторної перевірки одного треку виберіть параметри вище.")),
    h(
      "div",
      { class: "admin-logs-toolbar" },
      resultsSearchInput,
      resultsReasonSelect,
      resultsSugSelect,
      clearFilterBtn,
    ),
    listHost,
  );

  refresh();

  return {
    el,
    refresh,
    destroy: () => {
      destroyed = true;
      clearTimeout(filterDebounce);
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    },
  };
}
