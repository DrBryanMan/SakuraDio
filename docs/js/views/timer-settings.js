/**
 * Dedicated Admin Event/Holiday Timer Settings subpage (/settings/timer).
 * Allows admins to toggle the header timer globally, choose style, pick annual presets
 * (New Year, Christmas, St. Nicholas, Spring Sakura, Halloween) or a custom date/texts,
 * and preview both countdown & celebration modes live before saving.
 */

import { h, icon } from "../core/dom.js";
import { navigate } from "../core/router.js";
import { setHolidayTimerConfigApi } from "../core/api.js";
import {
  DEFAULT_HOLIDAY_TIMER_CONFIG,
  getHolidayTimerConfig,
  HOLIDAY_TIMER_ANNUAL_PRESET_IDS,
  HOLIDAY_TIMER_LEAD_OPTIONS,
  getHolidayTimerPresetMeta,
  getHolidayTimerStyleMeta,
  HOLIDAY_TIMER_PRESETS,
  HOLIDAY_TIMER_STYLES,
  onThemeChange,
} from "../core/theme.js";
import {
  formatHolidayCountdown,
  renderHolidayCountdownEl,
  resolveEffectiveHolidayTimer,
} from "../components/holiday.js";
import { showToast } from "../components/toast.js";

function formatEpochForDatetimeLocal(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function defaultCustomTargetMs() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function configsEqual(a, b) {
  return (
    Boolean(a.enabled) === Boolean(b.enabled) &&
    a.style === b.style &&
    a.preset === b.preset &&
    (a.targetAt ?? null) === (b.targetAt ?? null) &&
    (a.targetLabel ?? null) === (b.targetLabel ?? null) &&
    (a.celebrationText ?? null) === (b.celebrationText ?? null) &&
    Boolean(a.autoSchedule) === Boolean(b.autoSchedule) &&
    a.autoLeadDays === b.autoLeadDays &&
    [...(a.autoPresets || [])].sort().join(",") === [...(b.autoPresets || [])].sort().join(",")
  );
}

function cloneConfig(cfg) {
  return { ...cfg, autoPresets: [...(cfg.autoPresets || [])] };
}

function formatShortDate(ms) {
  return new Date(ms).toLocaleDateString("uk-UA", { day: "2-digit", month: "long" });
}

export function mountTimerSettingsView(container) {
  let saved = getHolidayTimerConfig();
  let draft = cloneConfig(saved);
  let previewMode = "countdown"; // "countdown" | "celebration"
  let saving = false;
  let previewTickId = null;
  let previewShiftId = null;
  let previewShifting = false;
  let previewFieldEls = new Map();

  const stopPreviewShift = () => {
    if (previewShiftId !== null) {
      clearInterval(previewShiftId);
      previewShiftId = null;
    }
    previewShifting = false;
    previewMeterEl.classList.remove("is-shifting");
  };

  // ── Header controls ──
  const dirtyBadge = h("span", { class: "ts-dirty-badge", hidden: true }, "Є незбережені зміни");
  const resetBtn = h(
    "button",
    {
      type: "button",
      class: "btn",
      onclick: () => {
        draft = cloneConfig(DEFAULT_HOLIDAY_TIMER_CONFIG);
        syncInputsFromDraft();
        syncControls();
        renderPreview(true);
        showToast("Скинуто чернетку до «Новий рік» — натисніть «Зберегти» для застосування", "info");
      },
    },
    icon("sync", "sm"),
    "Новий рік (стандарт)",
  );

  const saveBtn = h(
    "button",
    {
      type: "button",
      class: "btn accent",
      onclick: () => handleSave(),
    },
    icon("check", "sm"),
    "Зберегти для всіх",
  );

  const pageHead = h(
    "header",
    { class: "page-head vs-page-head" },
    h(
      "div",
      { class: "grow" },
      h(
        "div",
        { class: "vs-breadcrumb-row" },
        h(
          "button",
          {
            type: "button",
            class: "btn subtle sm vs-back-btn",
            onclick: () => navigate("/settings"),
          },
          icon("chevronRight", "sm"),
          "Налаштування",
        ),
        h("span", { class: "badge accent" }, icon("shield", "sm"), "Лише адмін"),
      ),
      h("h1", null, "Таймер події"),
      h("p", null, "Глобальний відлік у шапці для всіх слухачів — пресети, стилі, власна дата та привітання"),
    ),
    h(
      "div",
      { class: "vs-save-actions" },
      h("div", { class: "row-actions" }, resetBtn, saveBtn),
      dirtyBadge,
    ),
  );

  // ── Live 1:1 Interactive Preview Card ──
  const previewModeCountdownBtn = h(
    "button",
    {
      type: "button",
      role: "radio",
      "aria-checked": "true",
      onclick: () => {
        if (previewMode === "countdown") return;
        previewMode = "countdown";
        syncPreviewModeButtons();
        renderPreview(true);
      },
    },
    "Відлік",
  );
  const previewModeCelebrationBtn = h(
    "button",
    {
      type: "button",
      role: "radio",
      "aria-checked": "false",
      onclick: () => {
        if (previewMode === "celebration") return;
        previewMode = "celebration";
        syncPreviewModeButtons();
        renderPreview(true);
      },
    },
    "Привітання",
  );
  const syncPreviewModeButtons = () => {
    previewModeCountdownBtn.setAttribute("aria-checked", String(previewMode === "countdown"));
    previewModeCelebrationBtn.setAttribute("aria-checked", String(previewMode === "celebration"));
  };

  const previewMeterEl = h("div", {
    class: "holiday-timer-bar",
    onclick: () => {
      if (draft.style === "divergence") triggerPreviewNixieShift();
    },
  });
  const previewDisabledNote = h(
    "span",
    { class: "ts-preview-disabled-note", hidden: true },
    "Таймер вимкнено — у шапці слухачів він не відображатиметься",
  );
  const previewStage = h("div", { class: "ts-preview-stage" }, previewMeterEl, previewDisabledNote);
  const previewSummaryLeft = h("span", null, "");
  const previewSummaryRight = h("span", { class: "num" }, "");

  const previewCard = h(
    "section",
    { class: "card ts-preview-card" },
    h(
      "div",
      { class: "ts-preview-head" },
      h("div", { class: "ts-preview-title" }, icon("snowflake", "sm"), "Попередній перегляд (1:1 як у шапці)"),
      h(
        "div",
        { class: "segmented", role: "radiogroup", "aria-label": "Режим попереднього перегляду" },
        previewModeCountdownBtn,
        previewModeCelebrationBtn,
      ),
    ),
    previewStage,
    h("div", { class: "ts-preview-meta" }, previewSummaryLeft, previewSummaryRight),
  );

  // ── Card 1: Status (Enabled/Disabled) & Style ──
  const enableOnBtn = h(
    "button",
    {
      type: "button",
      role: "radio",
      onclick: () => {
        if (draft.enabled) return;
        draft.enabled = true;
        syncControls();
        renderPreview(true);
      },
    },
    "Увімкнено",
  );
  const enableOffBtn = h(
    "button",
    {
      type: "button",
      role: "radio",
      onclick: () => {
        if (!draft.enabled) return;
        draft.enabled = false;
        syncControls();
        renderPreview(true);
      },
    },
    "Вимкнено",
  );

  const styleCardEls = new Map();
  const styleGrid = h(
    "div",
    { class: "ts-style-grid", role: "radiogroup", "aria-label": "Стиль відображення таймера" },
    ...HOLIDAY_TIMER_STYLES.map((st) => {
      const card = h(
        "button",
        {
          type: "button",
          role: "radio",
          class: "ts-choice-card",
          "aria-checked": String(draft.style === st.id),
          onclick: () => {
            if (draft.style === st.id) return;
            draft.style = st.id;
            syncControls();
            renderPreview(true);
          },
        },
        h("span", { class: "ts-choice-top" }, h("span", null, st.label)),
        h("span", { class: "ts-choice-desc" }, st.desc),
      );
      styleCardEls.set(st.id, card);
      return card;
    }),
  );

  const statusStyleCard = h(
    "section",
    { class: "card ts-section-card" },
    h(
      "div",
      { class: "setting", style: { padding: "0" } },
      icon("live"),
      h(
        "div",
        { class: "setting-text" },
        h("strong", null, "Відображення таймера в шапці"),
        h("small", null, "Вимкніть, якщо зараз не потрібен жоден відлік у хедері (гірлянди та інший декор лишаються окремо)."),
      ),
      h(
        "div",
        { class: "setting-control" },
        h("div", { class: "segmented", role: "radiogroup", "aria-label": "Увімкнення таймера" }, enableOnBtn, enableOffBtn),
      ),
    ),
    h(
      "div",
      { class: "ts-section-head", style: { paddingTop: "8px", borderTop: "1px solid var(--divider)" } },
      h("h2", null, "Стиль оформлення"),
      h("p", null, "У стилі «Врата Штейна» клік по Nixie-лампах запускає анімацію зсуву світової лінії."),
    ),
    styleGrid,
  );

  // ── Card 2: Presets ──
  const presetCardEls = new Map();
  const presetGrid = h(
    "div",
    { class: "ts-preset-grid", role: "radiogroup", "aria-label": "Пресети подій таймера" },
    ...HOLIDAY_TIMER_PRESETS.map((p) => {
      const card = h(
        "button",
        {
          type: "button",
          role: "radio",
          class: "ts-choice-card",
          "aria-checked": String(draft.preset === p.id),
          onclick: () => {
            if (draft.preset === p.id) return;
            draft.preset = p.id;
            if (p.kind === "custom") {
              if (!draft.targetAt) {
                draft.targetAt = defaultCustomTargetMs();
                draft.startedAt = Date.now();
              }
            } else {
              draft.targetAt = null;
              draft.startedAt = null;
              draft.targetLabel = null;
              draft.celebrationText = null;
            }
            syncInputsFromDraft();
            syncControls();
            renderPreview(true);
            if (p.kind === "custom") {
              queueMicrotask(() => dateInput.focus());
            }
          },
        },
        h("span", { class: "ts-choice-top" }, h("span", null, `${p.icon} ${p.label}`)),
        h("span", { class: "ts-choice-desc" }, p.desc),
      );
      presetCardEls.set(p.id, card);
      return card;
    }),
  );

  const presetsCard = h(
    "section",
    { class: "card ts-section-card" },
    h(
      "div",
      { class: "ts-section-head" },
      h("h2", null, "Пресети подій"),
      h("p", null, "Щорічні пресети автоматично обчислюють найближчу дату щороку. «Власна подія» дозволяє задати будь-яку дату й час."),
    ),
    presetGrid,
  );

  // ── Card 3: Custom Date & Text Overrides ──
  const dateInput = h("input", {
    type: "datetime-local",
    class: "textbox",
    "aria-label": "Дата і час цілі",
    oninput: () => {
      const raw = dateInput.value.trim();
      if (!raw) {
        draft.targetAt = null;
        draft.startedAt = null;
      } else {
        const parsed = new Date(raw).getTime();
        if (Number.isFinite(parsed) && parsed >= 946_684_800_000 && parsed <= 4_102_444_800_000) {
          draft.preset = "custom";
          draft.targetAt = parsed;
          draft.startedAt = Date.now();
        }
      }
      syncControls();
      renderPreview(true);
    },
  });

  const labelInput = h("input", {
    type: "text",
    class: "textbox",
    maxlength: 32,
    "aria-label": "Текст цілі",
    oninput: () => {
      draft.targetLabel = labelInput.value.trim().slice(0, 32) || null;
      syncControls();
      renderPreview(true);
    },
  });

  const greetInput = h("input", {
    type: "text",
    class: "textbox",
    maxlength: 48,
    "aria-label": "Текст привітання",
    oninput: () => {
      draft.celebrationText = greetInput.value.trim().slice(0, 48) || null;
      syncControls();
      renderPreview(true);
    },
  });

  const setQuickDate = (offsetMs, alignMidnight = false) => {
    const d = new Date(Date.now() + offsetMs);
    if (alignMidnight) d.setHours(0, 0, 0, 0);
    draft.preset = "custom";
    draft.targetAt = d.getTime();
    draft.startedAt = Date.now();
    dateInput.value = formatEpochForDatetimeLocal(draft.targetAt);
    syncControls();
    renderPreview(true);
  };

  const dateFieldWrap = h(
    "div",
    { class: "field" },
    h("label", null, "Дата і час цілі"),
    dateInput,
  );

  const quickChipsRow = h(
    "div",
    { class: "ts-quick-chips" },
    h("span", { class: "ts-quick-label" }, "Швидка дата:"),
    h("button", { type: "button", class: "btn sm", onclick: () => setQuickDate(60_000) }, "+1 хв"),
    h("button", { type: "button", class: "btn sm", onclick: () => setQuickDate(3_600_000) }, "+1 год"),
    h("button", { type: "button", class: "btn sm", onclick: () => setQuickDate(86_400_000, true) }, "Завтра 00:00"),
    h("button", { type: "button", class: "btn sm", onclick: () => setQuickDate(7 * 86_400_000, true) }, "Через тиждень"),
  );

  const detailsCard = h(
    "section",
    { class: "card ts-section-card" },
    h(
      "div",
      { class: "ts-section-head" },
      h("h2", null, "Дата та тексти"),
      h("p", null, "Тексти можна залишити порожніми — тоді підставляться стандартні значення обраного пресету."),
    ),
    h(
      "div",
      { class: "ts-form-grid" },
      dateFieldWrap,
      h("div", { class: "field" }, h("label", null, "Текст цілі (до 32 символів)"), labelInput),
      h("div", { class: "field" }, h("label", null, "Текст привітання (коли час настав)"), greetInput),
    ),
    quickChipsRow,
  );

  // ── Card 4: Auto-schedule (auto-enable annual presets when their date approaches) ──
  const autoOnBtn = h(
    "button",
    {
      type: "button",
      role: "radio",
      onclick: () => {
        if (draft.autoSchedule) return;
        draft.autoSchedule = true;
        syncControls();
      },
    },
    "Увімкнено",
  );
  const autoOffBtn = h(
    "button",
    {
      type: "button",
      role: "radio",
      onclick: () => {
        if (!draft.autoSchedule) return;
        draft.autoSchedule = false;
        syncControls();
      },
    },
    "Вимкнено",
  );

  const leadBtnEls = new Map();
  const leadSegmented = h(
    "div",
    { class: "segmented", role: "radiogroup", "aria-label": "За скільки днів до події вмикати" },
    ...HOLIDAY_TIMER_LEAD_OPTIONS.map((days) => {
      const btn = h(
        "button",
        {
          type: "button",
          role: "radio",
          onclick: () => {
            if (draft.autoLeadDays === days) return;
            draft.autoLeadDays = days;
            syncControls();
          },
        },
        `${days} дн`,
      );
      leadBtnEls.set(days, btn);
      return btn;
    }),
  );

  const autoPresetChipEls = new Map();
  const autoPresetChips = h(
    "div",
    { class: "ts-quick-chips", role: "group", "aria-label": "Пресети для автовмикання" },
    ...HOLIDAY_TIMER_PRESETS.filter((p) => p.kind === "annual").map((p) => {
      const chip = h(
        "button",
        {
          type: "button",
          class: "btn sm",
          onclick: () => {
            const set = new Set(draft.autoPresets);
            if (set.has(p.id)) set.delete(p.id);
            else set.add(p.id);
            draft.autoPresets = HOLIDAY_TIMER_ANNUAL_PRESET_IDS.filter((id) => set.has(id));
            syncControls();
          },
        },
        `${p.icon} ${p.label}`,
      );
      autoPresetChipEls.set(p.id, chip);
      return chip;
    }),
  );
  const autoNextInfo = h("span", { class: "field-hint" }, "");

  const autoCard = h(
    "section",
    { class: "card ts-section-card" },
    h(
      "div",
      { class: "setting", style: { padding: "0" } },
      icon("sync"),
      h(
        "div",
        { class: "setting-text" },
        h("strong", null, "Автовмикання пресетів за розкладом"),
        h(
          "small",
          null,
          "Якщо адмін забуде вмикнути таймер вчасно — обраний пресет сам увімкнеться за N днів до події і приховається після привітання. Власна подія, яку ви увімкнули вручну, ніколи не перебивається.",
        ),
      ),
      h(
        "div",
        { class: "setting-control" },
        h("div", { class: "segmented", role: "radiogroup", "aria-label": "Автовмикання пресетів" }, autoOnBtn, autoOffBtn),
      ),
    ),
    h(
      "div",
      { class: "ts-form-grid" },
      h("div", { class: "field" }, h("label", null, "Вмикати за"), leadSegmented),
      h("div", { class: "field" }, h("label", null, "Пресети у розкладі"), autoPresetChips),
    ),
    autoNextInfo,
  );

  // ── Preview Rendering & Reading Steiner ──
  function triggerPreviewNixieShift() {
    if (draft.style !== "divergence") return;
    const digitEls = Array.from(previewMeterEl.querySelectorAll(".ht-nixie-digit"));
    if (!digitEls.length) return;
    stopPreviewShift();
    previewShifting = true;
    previewMeterEl.classList.add("is-shifting");
    let step = 0;
    previewShiftId = window.setInterval(() => {
      step += 1;
      if (step >= 10 || !previewMeterEl.isConnected) {
        stopPreviewShift();
        renderPreview(true);
        return;
      }
      for (let i = 0; i < digitEls.length; i++) {
        digitEls[i].textContent = String(Math.floor(Math.random() * 10));
      }
    }, 58);
  }

  function renderPreview(forceRebuild = false) {
    previewStage.classList.toggle("is-disabled", !draft.enabled);
    previewDisabledNote.hidden = draft.enabled;

    const data = formatHolidayCountdown(new Date(), draft, {
      forceCelebration: previewMode === "celebration",
    });
    const style = draft.style;
    const prevKey = previewMeterEl.dataset.structKey;
    if (forceRebuild) {
      delete previewMeterEl.dataset.structKey;
    }
    const nextKey = renderHolidayCountdownEl(previewMeterEl, previewFieldEls, style, data, {
      shifting: previewShifting,
      titleText: style === "divergence" ? `${data.fullText} · Клікніть для зсуву світової лінії` : data.fullText,
    });
    if (prevKey !== nextKey) {
      stopPreviewShift();
    }

    const presetMeta = getHolidayTimerPresetMeta(draft.preset);
    const styleMeta = getHolidayTimerStyleMeta(draft.style);
    previewSummaryLeft.textContent = `${presetMeta.icon} ${presetMeta.label} · ${styleMeta.label}${draft.enabled ? "" : " (вимкнено)"}`;
    previewSummaryRight.textContent = data.isCelebration ? "100% · Привітання" : `Прогрес: ${data.pctText}`;
  }

  function syncInputsFromDraft() {
    dateInput.value = formatEpochForDatetimeLocal(draft.targetAt);
    labelInput.value = draft.targetLabel || "";
    greetInput.value = draft.celebrationText || "";
  }

  function syncControls() {
    enableOnBtn.setAttribute("aria-checked", String(Boolean(draft.enabled)));
    enableOffBtn.setAttribute("aria-checked", String(!draft.enabled));

    for (const [id, el] of styleCardEls) {
      el.setAttribute("aria-checked", String(draft.style === id));
    }
    for (const [id, el] of presetCardEls) {
      el.setAttribute("aria-checked", String(draft.preset === id));
    }

    const isCustom = draft.preset === "custom";
    dateFieldWrap.hidden = !isCustom;
    quickChipsRow.hidden = !isCustom;

    const pMeta = getHolidayTimerPresetMeta(draft.preset);
    const now = new Date();
    const nyYear = now.getMonth() === 0 && now.getDate() <= 7 ? now.getFullYear() : now.getFullYear() + 1;
    labelInput.placeholder = pMeta.defaultLabel
      ? `За замовчуванням: ${pMeta.defaultLabel}`
      : isCustom
      ? "Напр. ДН радіо, Стрім, Прем'єра"
      : `За замовчуванням: ${nyYear}`;
    greetInput.placeholder = pMeta.defaultGreeting
      ? `За замовчуванням: ${pMeta.defaultGreeting}`
      : isCustom
      ? "Напр. Святковий марафон стартував!"
      : `За замовчуванням: З Новим ${nyYear} роком`;

    // Auto-schedule controls
    autoOnBtn.setAttribute("aria-checked", String(Boolean(draft.autoSchedule)));
    autoOffBtn.setAttribute("aria-checked", String(!draft.autoSchedule));
    for (const [days, btn] of leadBtnEls) {
      btn.setAttribute("aria-checked", String(draft.autoLeadDays === days));
      btn.disabled = !draft.autoSchedule;
    }
    for (const [id, chip] of autoPresetChipEls) {
      const on = draft.autoPresets.includes(id);
      chip.classList.toggle("accent", on);
      chip.setAttribute("aria-pressed", String(on));
      chip.disabled = !draft.autoSchedule;
    }
    if (!draft.autoSchedule) {
      autoNextInfo.textContent = "Автовмикання вимкнено — таймер керується лише вручну";
    } else if (!draft.autoPresets.length) {
      autoNextInfo.textContent = "Оберіть хоча б один пресет у розкладі";
    } else if (draft.enabled && draft.preset === "custom" && draft.targetAt !== null) {
      autoNextInfo.textContent = "Авторозклад призупинено, доки активна власна подія";
    } else {
      const info = resolveEffectiveHolidayTimer(new Date(), draft);
      if (info.autoActivated) {
        const m = getHolidayTimerPresetMeta(info.activePreset);
        autoNextInfo.textContent = `Зараз автоматично активний: ${m.icon} ${m.label}`;
      } else if (info.nextScheduled) {
        const m = getHolidayTimerPresetMeta(info.nextScheduled.presetId);
        autoNextInfo.textContent = `Наступне автовмикання: ${m.icon} ${m.label} — ${formatShortDate(info.nextScheduled.startsAtMs)}`;
      } else {
        autoNextInfo.textContent = "";
      }
    }

    const dirty = !configsEqual(draft, saved);
    dirtyBadge.hidden = !dirty;
    saveBtn.disabled = saving || !dirty;
    resetBtn.disabled = saving || configsEqual(draft, DEFAULT_HOLIDAY_TIMER_CONFIG);
  }

  async function handleSave() {
    if (saving) return;
    if (draft.preset === "custom" && !draft.targetAt) {
      showToast("Для власної події вкажіть дату і час цілі", "err");
      dateInput.focus();
      return;
    }
    saving = true;
    syncControls();
    try {
      const payload = {
        enabled: Boolean(draft.enabled),
        style: draft.style,
        preset: draft.preset,
        targetAt: draft.preset === "custom" ? draft.targetAt : null,
        targetLabel: draft.targetLabel || null,
        celebrationText: draft.celebrationText || null,
        autoSchedule: Boolean(draft.autoSchedule),
        autoLeadDays: draft.autoLeadDays,
        autoPresets: [...draft.autoPresets],
      };
      await setHolidayTimerConfigApi(payload);
      saved = getHolidayTimerConfig();
      draft = cloneConfig(saved);
      syncInputsFromDraft();
      const post = resolveEffectiveHolidayTimer(new Date(), saved);
      const activeMeta = getHolidayTimerPresetMeta(post.activePreset);
      let toastMsg;
      if (post.autoActivated) {
        toastMsg = `Налаштування збережено — зараз активний автопресет ${activeMeta.icon} ${activeMeta.label}`;
      } else if (saved.enabled) {
        toastMsg = "Налаштування таймера збережено для всіх слухачів!";
      } else if (saved.autoSchedule && post.nextScheduled) {
        toastMsg = "Таймер вимкнено (автозапуск за розкладом збережено)";
      } else {
        toastMsg = "Таймер у шапці вимкнено для всіх слухачів";
      }
      showToast(toastMsg, "ok");
    } catch (err) {
      showToast(err.message || "Не вдалося зберегти налаштування таймера", "err");
    } finally {
      saving = false;
      syncControls();
      renderPreview(true);
    }
  }

  syncInputsFromDraft();
  syncControls();
  renderPreview(true);

  container.replaceChildren(
    pageHead,
    h("div", { class: "ts-stack" }, previewCard, statusStyleCard, presetsCard, detailsCard, autoCard),
  );

  previewTickId = window.setInterval(() => {
    if (!document.hidden && previewMode === "countdown" && !previewShifting) {
      renderPreview(false);
    }
  }, 1000);

  const unsubTheme = onThemeChange((info) => {
    if (info?.changed === "holidayTimerStyle") {
      const latest = getHolidayTimerConfig();
      const wasClean = configsEqual(draft, saved);
      saved = latest;
      if (wasClean) {
        draft = cloneConfig(latest);
        syncInputsFromDraft();
      }
      syncControls();
      renderPreview(true);
    }
  });

  return () => {
    stopPreviewShift();
    if (previewTickId !== null) {
      clearInterval(previewTickId);
      previewTickId = null;
    }
    unsubTheme();
  };
}
