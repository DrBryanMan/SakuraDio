/** Admin Achievements Forge tab (/admin -> Досягнення): CRUD, SVG upload, condition builder, live B3 preview. */

import { debounce, h, icon, tierIcon } from "../core/dom.js";
import { apiRequest } from "../core/api.js";
import { mediaUrl } from "../core/config.js";
import { t } from "../i18n/uk.js";
import {
  getTierMaterial,
  isImageIconUrl,
  toRomanTier,
} from "../core/achievement-logic.js";
import { createAchievementCardEl } from "../components/achievement-card.js";
import { openConfirmDialog, openFluentDialog } from "../components/dialog.js";
import { showToast } from "../components/toast.js";

const CATEGORIES = [
  { id: "radio", label: "Етер" },
  { id: "orders", label: "Замовлення" },
  { id: "listening", label: "Прослуховування" },
  { id: "playlists", label: "Колекція" },
  { id: "social", label: "Спільнота" },
  { id: "events", label: "Подія" },
  { id: "secret", label: "Секретне" },
];

const RARITIES = [
  { id: "common", label: "Звичайне" },
  { id: "rare", label: "Рідкісне" },
  { id: "epic", label: "Епічне" },
  { id: "legendary", label: "Легендарне" },
];

const STATUSES = [
  { id: "draft", label: "Чернетка" },
  { id: "published", label: "Готово" },
  { id: "archived", label: "Архів" },
];

const TRIGGER_MODES = [
  { id: "metric", label: "Метрика", iconName: "chart" },
  { id: "manual", label: "Вручну", iconName: "gift" },
  { id: "custom", label: "Кодовий тригер", iconName: "settings" },
];

function cloneDraft(item) {
  return {
    id: String(item.id || ""),
    title: String(item.title || ""),
    description: String(item.description || ""),
    category: String(item.category || "radio"),
    icon: String(item.icon || ""),
    rarity: String(item.rarity || "common"),
    isSecret: Boolean(item.isSecret),
    status: String(item.status || "draft"),
    sortOrder: Number(item.sortOrder ?? 100),
    triggerMode: String(item.triggerMode || "metric"),
    metricKey: String(item.metricKey || ""),
    params: { ...(item.params || {}) },
    tiers: Array.isArray(item.tiers) && item.tiers.length
      ? item.tiers.map((tr) => ({
          target: Math.max(1, Number(tr.target) || 1),
          rewardPetals: Math.max(0, Number(tr.rewardPetals) || 0),
          label: String(tr.label || ""),
        }))
      : [{ target: 1, rewardPetals: 1, label: "" }],
  };
}

function createEmptyDraft(defaultMetricKey = "orders_played") {
  return {
    id: "",
    title: "Нове досягнення",
    description: "",
    category: "radio",
    icon: "",
    rarity: "common",
    isSecret: false,
    status: "draft",
    sortOrder: 100,
    triggerMode: "metric",
    metricKey: defaultMetricKey,
    params: {},
    tiers: [{ target: 1, rewardPetals: 1, label: "Одноразове" }],
  };
}

function sumPetals(tiers) {
  return (tiers || []).reduce((acc, tr) => acc + (Number(tr?.rewardPetals) || 0), 0);
}

function renderListThumb(iconVal, isSecret) {
  if (isSecret) return icon("lock", "sm");
  const raw = String(iconVal || "").trim();
  if (!raw) return icon("trophy", "sm");
  if (isImageIconUrl(raw)) {
    const src = raw.startsWith("data:") ? raw : mediaUrl(raw);
    return h("img", { src, alt: "", class: "ach-forge-list-img", loading: "lazy" });
  }
  if (raw.startsWith("icon:")) {
    return icon(raw.slice(5).trim() || "trophy", "sm");
  }
  return h("span", { "aria-hidden": "true" }, raw);
}

function buildPreviewAchievementItem(draft, previewMode) {
  const tiers = draft.tiers?.length ? draft.tiers : [{ target: 1, rewardPetals: 0, label: "" }];
  const maxTier = tiers.length;
  const lastTarget = Number(tiers[maxTier - 1]?.target || 1);

  if (previewMode === "secret") {
    return {
      ...draft,
      status: "secret",
      isSecret: true,
      tier: 0,
      maxTier,
      progress: 0,
      target: lastTarget,
      rewardPetals: sumPetals(tiers),
      ownersPct: 2.4,
      unlockedAt: null,
    };
  }

  if (previewMode === "locked") {
    return {
      ...draft,
      status: "locked",
      isSecret: false,
      tier: 0,
      maxTier,
      progress: 0,
      target: Number(tiers[0]?.target || 1),
      rewardPetals: Number(tiers[0]?.rewardPetals || 0),
      ownersPct: 12.4,
      unlockedAt: null,
    };
  }

  if (previewMode === "unlocked") {
    return {
      ...draft,
      status: "unlocked",
      isSecret: false,
      tier: maxTier,
      maxTier,
      progress: lastTarget,
      target: lastTarget,
      rewardPetals: Number(tiers[maxTier - 1]?.rewardPetals || 0),
      ownersPct: 8.4,
      unlockedAt: Date.now(),
    };
  }

  // Specific tier preview: "tier:1", "tier:2", ...
  const tierNum = Math.max(1, Math.min(maxTier, Number(String(previewMode).split(":")[1]) || 1));
  const nextTier = tiers[Math.min(maxTier - 1, tierNum)] || tiers[maxTier - 1];
  const curTarget = Number(nextTier?.target || 1);
  const progress = tierNum >= maxTier ? curTarget : Math.max(1, Math.round(curTarget * 0.6));
  return {
    ...draft,
    status: tierNum >= maxTier ? "unlocked" : "in_progress",
    isSecret: false,
    tier: tierNum,
    maxTier,
    progress,
    target: curTarget,
    rewardPetals: Number(nextTier?.rewardPetals || 0),
    ownersPct: 14.2,
    unlockedAt: tierNum >= maxTier ? Date.now() : null,
  };
}

function openManualGrantDialog(achievement) {
  let users = [];
  let searchVal = "";
  let selectedTier = (achievement.tiers || []).length || 1;
  const maxTier = Math.max(1, (achievement.tiers || []).length);

  const searchIn = h("input", {
    type: "search",
    class: "textbox",
    placeholder: "Пошук учасника за нікнеймом…",
  });
  const tierSelect = maxTier > 1
    ? h(
        "select",
        {
          class: "select",
          onchange: (e) => {
            selectedTier = Number(e.target.value) || maxTier;
          },
        },
        ...Array.from({ length: maxTier }, (_, idx) => {
          const lvl = idx + 1;
          const mat = t.achievements.tierMaterials[getTierMaterial(lvl)] || "";
          return h(
            "option",
            { value: String(lvl), selected: lvl === selectedTier },
            `Етап ${toRomanTier(lvl)} (${mat})`,
          );
        }),
      )
    : null;

  const listHost = h("div", { class: "ach-grant-users-list" });
  let dlg;

  const renderUsers = () => {
    if (!users.length) {
      listHost.replaceChildren(h("p", { class: "field-hint" }, "Учасників не знайдено"));
      return;
    }
    listHost.replaceChildren(
      ...users.slice(0, 20).map((u) =>
        h(
          "div",
          { class: "ach-grant-user-row" },
          h("strong", null, u.username),
          h(
            "button",
            {
              type: "button",
              class: "btn sm accent",
              onclick: async () => {
                try {
                  const res = await apiRequest(
                    `/api/admin/achievements/${encodeURIComponent(achievement.id)}/grant`,
                    { method: "POST", body: { userId: u.id, tier: selectedTier } },
                  );
                  const petalsNote = res.petalsAwarded > 0 ? ` (+${res.petalsAwarded} 🌸)` : "";
                  showToast(`Видано «${achievement.title}» учаснику ${u.username}${petalsNote}`, "ok");
                  dlg.close("granted");
                } catch (err) {
                  showToast(err.message || "Не вдалося видати досягнення", "err");
                }
              },
            },
            "Видати",
          ),
        ),
      ),
    );
  };

  const loadUsers = async () => {
    try {
      const data = await apiRequest(`/api/admin/rewards/users?q=${encodeURIComponent(searchVal)}`);
      users = data.items || [];
      renderUsers();
    } catch (err) {
      showToast(err.message || "Не вдалося завантажити список учасників", "err");
    }
  };

  const debouncedLoadUsers = debounce(loadUsers, 200);
  searchIn.addEventListener("input", () => {
    searchVal = searchIn.value.trim();
    debouncedLoadUsers();
  });

  dlg = openFluentDialog({
    title: `Видати: ${achievement.title}`,
    subtitle: "Ручне нарахування досягнення та відповідної нагороди в пелюстках",
    body: [
      h(
        "div",
        { style: { display: "grid", gap: "10px" } },
        tierSelect ? h("div", { class: "field" }, h("label", null, "Рівень видачі"), tierSelect) : null,
        h("div", { class: "field" }, h("label", null, "Учасник"), searchIn),
        listHost,
      ),
    ],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.close),
    ],
  });
  loadUsers();
}

export function mountAdminAchievements(container) {
  let items = [];
  let metrics = [];
  let customHandlers = [];
  let selectedId = null; // null when creating a brand new unsaved item
  let isNewMode = false;
  let draft = createEmptyDraft();
  let statusFilter = "all";
  let searchQuery = "";
  let previewMode = "unlocked"; // unlocked | locked | secret | tier:1..5
  let saving = false;
  let uploadingSvg = false;
  let disposed = false;

  const kpiHost = h("div", { class: "ach-forge-kpis" });
  const listHost = h("div", { class: "ach-forge-list" });
  const previewCardHost = h("div", { class: "ach-forge-preview-card-host" });
  const previewControlsHost = h("div", { class: "ach-forge-preview-modes" });
  const condSummaryHost = h("div", { class: "ach-forge-cond-summary" });
  const editorHost = h("div", { class: "ach-forge-editor-host" });

  const renderKpis = () => {
    const total = items.length;
    const published = items.filter((i) => i.status === "published").length;
    const draftsCount = items.filter((i) => i.status === "draft").length;
    const pool = items.reduce((acc, i) => acc + sumPetals(i.tiers), 0);
    const defs = [
      { label: "Всього досягнень", value: String(total) },
      { label: "Готові", value: String(published) },
      { label: "Чернетки", value: String(draftsCount) },
      { label: "Пул нагород", iconId: "sakura", value: String(pool) },
    ];
    kpiHost.replaceChildren(
      ...defs.map((d) =>
        h(
          "div",
          { class: "card ach-forge-kpi" },
          h("span", { class: "ach-forge-kpi-lbl" }, d.label, d.iconId ? [" ", tierIcon(d.iconId, "sm")] : null),
          h("strong", { class: "ach-forge-kpi-val num" }, d.value),
        ),
      ),
    );
  };

  const renderLivePreview = () => {
    const maxTier = Math.max(1, (draft.tiers || []).length);
    const modes = [
      { id: "unlocked", label: maxTier > 1 ? "MAX" : "Отримано" },
      ...(maxTier > 1
        ? Array.from({ length: maxTier - 1 }, (_, idx) => {
            const lvl = idx + 1;
            const mat = t.achievements.tierMaterials[getTierMaterial(lvl)] || toRomanTier(lvl);
            return { id: `tier:${lvl}`, label: `${lvl} · ${mat}` };
          })
        : []),
      { id: "locked", label: "Закрито" },
      { id: "secret", label: "Секретне" },
    ];
    if (!modes.some((m) => m.id === previewMode)) {
      previewMode = "unlocked";
    }

    previewControlsHost.replaceChildren(
      ...modes.map((m) =>
        h(
          "button",
          {
            type: "button",
            class: `btn sm${previewMode === m.id ? " accent" : ""}`,
            onclick: () => {
              previewMode = m.id;
              renderLivePreview();
            },
          },
          m.label,
        ),
      ),
    );

    const previewItem = buildPreviewAchievementItem(draft, previewMode);
    previewCardHost.replaceChildren(
      createAchievementCardEl(previewItem, { interactive: false }),
    );

    // Readable condition summary
    if (draft.triggerMode === "metric") {
      const m = metrics.find((x) => x.key === draft.metricKey);
      const targets = (draft.tiers || []).map((tr, idx) => `${toRomanTier(idx + 1)}: ${tr.target}`).join(" → ");
      const paramsEntries = Object.entries(draft.params || {}).filter(([, v]) => v !== "" && v !== null && v !== undefined);
      const paramsTxt = paramsEntries.length ? ` · ${paramsEntries.map(([k, v]) => `${k}=${v}`).join(", ")}` : "";
      condSummaryHost.replaceChildren(
        h("strong", null, icon("chart", "sm"), ` ${m ? m.label : draft.metricKey || "Метрика не обрана"}`),
        h("span", { class: "num" }, `Пороги: ${targets}${paramsTxt}`),
      );
    } else if (draft.triggerMode === "manual") {
      condSummaryHost.replaceChildren(
        h("strong", null, icon("gift", "sm"), " Ручна видача адміністратором"),
        h("span", null, "Без автоматичного лічильника — видається вручну через кнопку нижче."),
      );
    } else {
      const ch = customHandlers.find((x) => x.key === draft.metricKey);
      condSummaryHost.replaceChildren(
        h("strong", null, icon("settings", "sm"), ` ${ch ? ch.label : draft.metricKey || "Кодовий тригер"}`),
        h("span", null, "Спеціальна перевірка в бекенді; зовнішній вигляд і нагороди редагуються тут."),
      );
    }
  };

  const renderList = () => {
    const q = searchQuery.trim().toLowerCase();
    const visible = items.filter((it) => {
      if (statusFilter !== "all" && it.status !== statusFilter) return false;
      if (q && !it.title.toLowerCase().includes(q) && !it.id.toLowerCase().includes(q)) return false;
      return true;
    });

    if (!visible.length) {
      listHost.replaceChildren(
        h(
          "div",
          { class: "empty", style: { padding: "28px 16px" } },
          icon("trophy"),
          h("p", null, items.length ? "Нічого не знайдено за фільтром" : "Каталог порожній — створіть перше досягнення!"),
        ),
      );
      return;
    }

    const modeIcons = { metric: "📊", manual: "🎁", custom: "⚙️" };
    const statusLabels = { draft: "Чернетка", published: "Готово", archived: "Архів" };

    listHost.replaceChildren(
      ...visible.map((it) => {
        const active = !isNewMode && it.id === selectedId;
        const tiersCount = (it.tiers || []).length;
        return h(
          "button",
          {
            type: "button",
            class: `ach-forge-list-item${active ? " is-active" : ""}`,
            onclick: () => {
              isNewMode = false;
              selectedId = it.id;
              draft = cloneDraft(it);
              renderList();
              renderEditor();
              renderLivePreview();
            },
          },
          h("div", { class: `ach-forge-list-thumb is-${it.rarity}` }, renderListThumb(it.icon, it.isSecret)),
          h(
            "div",
            { class: "ach-forge-list-main" },
            h(
              "div",
              { class: "ach-forge-list-top" },
              h("strong", { title: it.title }, it.title),
              h("span", { class: "ach-petals-chip num" }, `🌸 +${sumPetals(it.tiers)}`),
            ),
            h(
              "div",
              { class: "ach-forge-list-sub" },
              h("span", null, `${modeIcons[it.triggerMode] || "📊"} ${tiersCount > 1 ? `${tiersCount} етапи` : "Одноразове"}`),
              h("span", { class: `ach-forge-st is-${it.status}` }, statusLabels[it.status] || it.status),
            ),
          ),
        );
      }),
    );
  };

  const handleSave = async () => {
    if (saving) return;
    saving = true;
    try {
      const body = {
        id: draft.id.trim().toLowerCase() || undefined,
        title: draft.title.trim(),
        description: draft.description.trim(),
        category: draft.category,
        icon: draft.icon.trim(),
        rarity: draft.rarity,
        isSecret: Boolean(draft.isSecret),
        status: draft.status,
        sortOrder: Number(draft.sortOrder) || 0,
        triggerMode: draft.triggerMode,
        metricKey: draft.triggerMode === "manual" ? null : draft.metricKey.trim() || null,
        params: draft.params || {},
        tiers: (draft.tiers || []).map((tr) => ({
          target: Math.max(1, Number(tr.target) || 1),
          rewardPetals: Math.max(0, Number(tr.rewardPetals) || 0),
          label: String(tr.label || "").trim(),
        })),
      };

      let res;
      if (isNewMode) {
        res = await apiRequest("/api/admin/achievements", { method: "POST", body });
        showToast(`Досягнення «${res.item.title}» створено!`, "ok");
      } else {
        res = await apiRequest(`/api/admin/achievements/${encodeURIComponent(selectedId)}`, {
          method: "PUT",
          body,
        });
        showToast(`Зміни для «${res.item.title}» збережено!`, "ok");
      }

      isNewMode = false;
      selectedId = res.item.id;
      await loadData({ keepSelected: true });
    } catch (err) {
      showToast(err.message || "Не вдалося зберегти досягнення", "err");
    } finally {
      saving = false;
    }
  };

  const renderEditor = () => {
    const titleInput = h("input", {
      type: "text",
      class: "textbox",
      value: draft.title,
      maxlength: 100,
      placeholder: "Напр., Голос етеру",
      oninput: (e) => {
        draft.title = e.target.value;
        renderLivePreview();
      },
    });

    const slugInput = h("input", {
      type: "text",
      class: "textbox",
      value: draft.id,
      maxlength: 64,
      disabled: !isNewMode,
      placeholder: "voice_of_air (латиниця, цифри, _)",
      oninput: (e) => {
        draft.id = e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "");
        e.target.value = draft.id;
      },
    });

    const descInput = h("textarea", {
      class: "textarea",
      rows: 2,
      maxlength: 300,
      value: draft.description,
      placeholder: "Опис умови отримання досягнення для учасника",
      oninput: (e) => {
        draft.description = e.target.value;
        renderLivePreview();
      },
    });

    const iconInput = h("input", {
      type: "text",
      class: "textbox",
      value: draft.icon,
      maxlength: 255,
      placeholder: "/media/...svg або icon:trophy",
      oninput: (e) => {
        draft.icon = e.target.value;
        renderLivePreview();
      },
    });

    const svgFileInput = h("input", {
      type: "file",
      accept: ".svg,image/svg+xml",
      style: { display: "none" },
      onchange: async () => {
        const f = svgFileInput.files?.[0];
        if (!f || uploadingSvg) return;
        uploadingSvg = true;
        try {
          const fd = new FormData();
          fd.append("file", f);
          const res = await apiRequest("/api/admin/achievements/upload-svg", { method: "POST", body: fd });
          draft.icon = res.icon;
          iconInput.value = res.icon;
          renderLivePreview();
          showToast("SVG-іконку завантажено та перевірено!", "ok");
        } catch (err) {
          showToast(err.message || "Не вдалося завантажити SVG", "err");
        } finally {
          uploadingSvg = false;
          svgFileInput.value = "";
        }
      },
    });

    const categorySelect = h(
      "select",
      {
        class: "select",
        onchange: (e) => {
          draft.category = e.target.value;
          renderLivePreview();
        },
      },
      ...CATEGORIES.map((c) => h("option", { value: c.id, selected: draft.category === c.id }, c.label)),
    );

    const raritySelect = h(
      "select",
      {
        class: "select",
        onchange: (e) => {
          draft.rarity = e.target.value;
          renderLivePreview();
        },
      },
      ...RARITIES.map((r) => h("option", { value: r.id, selected: draft.rarity === r.id }, r.label)),
    );

    const statusSelect = h(
      "select",
      {
        class: "select",
        onchange: (e) => {
          draft.status = e.target.value;
        },
      },
      ...STATUSES.map((s) => h("option", { value: s.id, selected: draft.status === s.id }, s.label)),
    );

    const sortInput = h("input", {
      type: "number",
      class: "textbox",
      value: String(draft.sortOrder ?? 100),
      oninput: (e) => {
        draft.sortOrder = Number(e.target.value) || 0;
      },
    });

    const secretCheck = h("input", {
      type: "checkbox",
      checked: draft.isSecret,
      onchange: (e) => {
        draft.isSecret = e.target.checked;
        if (draft.isSecret) previewMode = "secret";
        renderLivePreview();
      },
    });

    // Condition controls
    const conditionBox = h("div", { class: "ach-forge-cond-box" });
    if (draft.triggerMode === "metric") {
      const curMetric = metrics.find((m) => m.key === draft.metricKey) || metrics[0] || null;
      if (curMetric && !draft.metricKey) draft.metricKey = curMetric.key;
      const metricSelect = h(
        "select",
        {
          class: "select",
          onchange: (e) => {
            draft.metricKey = e.target.value;
            const nextM = metrics.find((x) => x.key === draft.metricKey);
            const defaults = {};
            (nextM?.params || []).forEach((p) => {
              if (p.default !== undefined) defaults[p.id] = p.default;
            });
            draft.params = defaults;
            renderEditor();
            renderLivePreview();
          },
        },
        ...metrics.map((m) =>
          h("option", { value: m.key, selected: m.key === draft.metricKey }, `[${m.group}] ${m.label}`),
        ),
      );

      const paramEls = (curMetric?.params || []).map((p) => {
        const curVal = draft.params?.[p.id] ?? p.default ?? "";
        if (p.type === "select") {
          return h(
            "div",
            { class: "field" },
            h("label", null, p.label),
            h(
              "select",
              {
                class: "select",
                onchange: (e) => {
                  draft.params = { ...(draft.params || {}), [p.id]: e.target.value };
                  renderLivePreview();
                },
              },
              ...(p.options || []).map((opt) =>
                h("option", { value: opt, selected: String(curVal) === String(opt) }, opt),
              ),
            ),
          );
        }
        return h(
          "div",
          { class: "field" },
          h("label", null, p.label),
          h("input", {
            type: p.type === "number" ? "number" : "text",
            class: "textbox",
            value: String(curVal),
            oninput: (e) => {
              const v = p.type === "number" ? Number(e.target.value) : e.target.value;
              draft.params = { ...(draft.params || {}), [p.id]: v };
              renderLivePreview();
            },
          }),
        );
      });

      conditionBox.append(
        h("div", { class: "field" }, h("label", null, "Метрика з реєстру sakuradio."), metricSelect),
        paramEls.length
          ? h("div", { class: "ach-forge-params-grid" }, ...paramEls)
          : h("p", { class: "field-hint" }, "Додаткові фільтри не потрібні — лічильник працює автоматично."),
      );
    } else if (draft.triggerMode === "manual") {
      conditionBox.append(
        h(
          "div",
          { class: "ach-forge-manual-row" },
          h("p", { class: "field-hint" }, "Видається адміністратором вручну конкретному учаснику (для івентів, бети, подарунків)."),
          !isNewMode
            ? h(
                "button",
                {
                  type: "button",
                  class: "btn sm accent",
                  onclick: () => openManualGrantDialog(draft),
                },
                icon("gift", "sm"),
                "Видати учаснику…",
              )
            : h("span", { class: "field-hint" }, "Збережіть досягнення, щоб видавати його учасникам."),
        ),
      );
    } else {
      const customSelect = h(
        "select",
        {
          class: "select",
          onchange: (e) => {
            draft.metricKey = e.target.value;
            renderLivePreview();
          },
        },
        ...customHandlers.map((ch) =>
          h("option", { value: ch.key, selected: ch.key === draft.metricKey }, `${ch.key} — ${ch.label}`),
        ),
      );
      if (!draft.metricKey && customHandlers[0]) draft.metricKey = customHandlers[0].key;
      conditionBox.append(
        h("div", { class: "field" }, h("label", null, "Кодовий обробник у бекенді"), customSelect),
        h("p", { class: "field-hint" }, "Умова обробляється кодом; назву, SVG-іконку, рідкість і пелюстки ви редагуєте тут."),
      );
    }

    // Tiers editor (1..5: Bronze -> Silver -> Gold -> Ruby -> Diamond)
    const isTiered = (draft.tiers || []).length > 1;
    const tierRows = (draft.tiers || []).map((tr, idx) => {
      const lvl = idx + 1;
      const mat = getTierMaterial(lvl);
      const matLabel = isTiered ? t.achievements.tierMaterials[mat] : "Одноразове";
      return h(
        "div",
        { class: `ach-forge-tier-row${isTiered ? ` is-mat-${mat}` : ""}` },
        h("span", { class: "ach-forge-tier-gem", title: matLabel }, isTiered ? "◆" : "★"),
        h("span", { class: "ach-forge-tier-mat" }, matLabel),
        h("input", {
          type: "text",
          class: "textbox",
          value: tr.label || "",
          maxlength: 80,
          placeholder: "Назва етапу",
          oninput: (e) => {
            draft.tiers[idx].label = e.target.value;
          },
        }),
        h(
          "label",
          { class: "ach-forge-tier-num" },
          h("span", null, "Ціль"),
          h("input", {
            type: "number",
            class: "textbox",
            min: 1,
            value: String(tr.target),
            oninput: (e) => {
              draft.tiers[idx].target = Math.max(1, Number(e.target.value) || 1);
              renderLivePreview();
            },
          }),
        ),
        h(
          "label",
          { class: "ach-forge-tier-num" },
          h("span", null, "🌸"),
          h("input", {
            type: "number",
            class: "textbox",
            min: 0,
            max: 1000,
            value: String(tr.rewardPetals),
            oninput: (e) => {
              draft.tiers[idx].rewardPetals = Math.max(0, Number(e.target.value) || 0);
              renderLivePreview();
            },
          }),
        ),
        isTiered && draft.tiers.length > 2
          ? h(
              "button",
              {
                type: "button",
                class: "btn subtle icon-only sm",
                title: "Видалити етап",
                onclick: () => {
                  draft.tiers.splice(idx, 1);
                  renderEditor();
                  renderLivePreview();
                },
              },
              icon("dismiss", "sm"),
            )
          : null,
      );
    });

    editorHost.replaceChildren(
      h(
        "section",
        { class: "card ach-forge-editor" },
        h(
          "div",
          { class: "card-head ach-forge-editor-head" },
          h("h3", null, isNewMode ? "Нове досягнення" : `Редагування: ${draft.id}`),
          h(
            "div",
            { class: "row-actions" },
            statusSelect,
            !isNewMode
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm danger",
                    onclick: async () => {
                      const ok = await openConfirmDialog({
                        title: `Видалити «${draft.title}»?`,
                        message: "Досягнення буде видалено з каталогу разом із прив'язаним прогресом.",
                        confirmLabel: t.common.delete,
                        danger: true,
                      });
                      if (!ok) return;
                      try {
                        await apiRequest(`/api/admin/achievements/${encodeURIComponent(selectedId)}`, { method: "DELETE" });
                        showToast("Досягнення видалено", "ok");
                        selectedId = null;
                        await loadData();
                      } catch (err) {
                        showToast(err.message || "Не вдалося видалити", "err");
                      }
                    },
                  },
                  icon("delete", "sm"),
                  t.common.delete,
                )
              : null,
          ),
        ),
        h(
          "div",
          { class: "ach-forge-form" },
          h(
            "div",
            { class: "ach-forge-grid-2" },
            h("div", { class: "field" }, h("label", { class: "req" }, "Назва"), titleInput),
            h("div", { class: "field" }, h("label", { class: "req" }, "ID (slug)"), slugInput),
          ),
          h("div", { class: "field" }, h("label", null, "Опис"), descInput),
          h(
            "div",
            { class: "field" },
            h("label", null, "Іконка (власний .svg або URL / icon:name)"),
            h(
              "div",
              { class: "ach-forge-icon-row" },
              iconInput,
              svgFileInput,
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm",
                  onclick: () => svgFileInput.click(),
                },
                icon("upload", "sm"),
                "Завантажити SVG",
              ),
            ),
          ),
          h(
            "div",
            { class: "ach-forge-grid-3" },
            h("div", { class: "field" }, h("label", null, "Категорія"), categorySelect),
            h("div", { class: "field" }, h("label", null, "Рідкість"), raritySelect),
            h("div", { class: "field" }, h("label", null, "Порядок"), sortInput),
          ),
          h(
            "label",
            { class: "ach-forge-check" },
            secretCheck,
            h("span", null, "Секретне досягнення (приховувати назву й умову до розблокування)"),
          ),
          // Condition section
          h(
            "div",
            { class: "ach-forge-subsec" },
            h(
              "div",
              { class: "ach-forge-subsec-head" },
              h("h4", null, "Умова отримання"),
              h(
                "div",
                { class: "segmented", role: "radiogroup" },
                ...TRIGGER_MODES.map((tm) =>
                  h(
                    "button",
                    {
                      type: "button",
                      role: "radio",
                      "aria-checked": String(draft.triggerMode === tm.id),
                      onclick: () => {
                        if (draft.triggerMode === tm.id) return;
                        draft.triggerMode = tm.id;
                        if (tm.id === "metric" && !metrics.some((m) => m.key === draft.metricKey)) {
                          draft.metricKey = metrics[0]?.key || "";
                        } else if (tm.id === "custom" && !customHandlers.some((c) => c.key === draft.metricKey)) {
                          draft.metricKey = customHandlers[0]?.key || "";
                        }
                        renderEditor();
                        renderLivePreview();
                      },
                    },
                    icon(tm.iconName, "sm"),
                    tm.label,
                  ),
                ),
              ),
            ),
            conditionBox,
          ),
          // Tiers section
          h(
            "div",
            { class: "ach-forge-subsec" },
            h(
              "div",
              { class: "ach-forge-subsec-head" },
              h("h4", null, "Етапи та нагорода (Бронза → Алмаз)"),
              h(
                "div",
                { class: "segmented", role: "radiogroup" },
                h(
                  "button",
                  {
                    type: "button",
                    role: "radio",
                    "aria-checked": String(!isTiered),
                    onclick: () => {
                      if (!isTiered) return;
                      draft.tiers = [draft.tiers[0] || { target: 1, rewardPetals: 1, label: "Одноразове" }];
                      renderEditor();
                      renderLivePreview();
                    },
                  },
                  "★ Одноразове",
                ),
                h(
                  "button",
                  {
                    type: "button",
                    role: "radio",
                    "aria-checked": String(isTiered),
                    onclick: () => {
                      if (isTiered) return;
                      const base = draft.tiers[0] || { target: 5, rewardPetals: 1, label: "Бронза" };
                      draft.tiers = [
                        base,
                        { target: Math.max(base.target * 3, 15), rewardPetals: base.rewardPetals + 1, label: "Срібло" },
                        { target: Math.max(base.target * 8, 50), rewardPetals: base.rewardPetals + 2, label: "Золото" },
                      ];
                      renderEditor();
                      renderLivePreview();
                    },
                  },
                  "◆ Етапи (до 5)",
                ),
              ),
            ),
            h("div", { class: "ach-forge-tiers-list" }, ...tierRows),
            isTiered && draft.tiers.length < 5
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm",
                    onclick: () => {
                      const last = draft.tiers[draft.tiers.length - 1] || { target: 10, rewardPetals: 2 };
                      const nextLvl = draft.tiers.length + 1;
                      const matLabel = t.achievements.tierMaterials[getTierMaterial(nextLvl)] || "";
                      draft.tiers.push({
                        target: Math.max(last.target + 10, Math.round(last.target * 2.5)),
                        rewardPetals: last.rewardPetals + 2,
                        label: matLabel,
                      });
                      renderEditor();
                      renderLivePreview();
                    },
                  },
                  icon("add", "sm"),
                  `Додати етап (${t.achievements.tierMaterials[getTierMaterial(draft.tiers.length + 1)]})`,
                )
              : null,
          ),
          // Footer actions
          h(
            "div",
            { class: "ach-forge-foot" },
            !isNewMode
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm",
                    onclick: () => {
                      const copy = cloneDraft(draft);
                      copy.id = `${draft.id}_copy`;
                      copy.title = `${draft.title} (копія)`;
                      copy.status = "draft";
                      draft = copy;
                      isNewMode = true;
                      selectedId = null;
                      renderList();
                      renderEditor();
                      renderLivePreview();
                    },
                  },
                  icon("copy", "sm"),
                  "Дублювати",
                )
              : h("span"),
            h(
              "button",
              {
                type: "button",
                class: "btn accent",
                onclick: handleSave,
              },
              icon("check", "sm"),
              isNewMode ? "Створити досягнення" : t.common.save,
            ),
          ),
        ),
      ),
    );
  };

  const loadData = async ({ keepSelected = false } = {}) => {
    try {
      const data = await apiRequest("/api/admin/achievements");
      if (disposed) return;
      items = data.items || [];
      metrics = data.metrics || [];
      customHandlers = data.customHandlers || [];

      if (keepSelected && selectedId) {
        const found = items.find((i) => i.id === selectedId);
        if (found) {
          draft = cloneDraft(found);
          isNewMode = false;
        }
      } else if (items.length > 0 && !isNewMode) {
        selectedId = items[0].id;
        draft = cloneDraft(items[0]);
      } else if (!items.length) {
        isNewMode = true;
        selectedId = null;
        draft = createEmptyDraft(metrics[0]?.key || "orders_played");
      }

      renderKpis();
      renderList();
      renderEditor();
      renderLivePreview();
    } catch (err) {
      if (!disposed) {
        showToast(err.message || "Не вдалося завантажити досягнення", "err");
      }
    }
  };

  const searchIn = h("input", {
    type: "search",
    class: "textbox",
    placeholder: "Пошук за назвою або slug…",
    oninput: (e) => {
      searchQuery = e.target.value;
      renderList();
    },
  });

  const filterDefs = [
    { id: "all", label: "Усі" },
    { id: "published", label: "Готові" },
    { id: "draft", label: "Чернетки" },
    { id: "archived", label: "Архів" },
  ];
  const filterBtns = filterDefs.map((f) =>
    h(
      "button",
      {
        type: "button",
        role: "radio",
        "aria-checked": String(statusFilter === f.id),
        onclick: () => {
          statusFilter = f.id;
          filterBtns.forEach((b, idx) =>
            b.setAttribute("aria-checked", String(filterDefs[idx].id === statusFilter)),
          );
          renderList();
        },
      },
      f.label,
    ),
  );

  container.replaceChildren(
    h(
      "section",
      { class: "ach-forge-page" },
      h(
        "header",
        { class: "card ach-forge-header" },
        h(
          "div",
          null,
          h("h2", null, icon("trophy"), "Кузня досягнень"),
          h("p", null, "Створюйте досягнення, завантажуйте унікальні SVG-емблеми, налаштовуйте умови, етапи та нагороди в пелюстках."),
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn accent cta sm",
            onclick: () => {
              isNewMode = true;
              selectedId = null;
              draft = createEmptyDraft(metrics[0]?.key || "orders_played");
              renderList();
              renderEditor();
              renderLivePreview();
            },
          },
          icon("add", "sm"),
          "Нове досягнення",
        ),
      ),
      kpiHost,
      h(
        "div",
        { class: "ach-forge-layout" },
        h(
          "aside",
          { class: "card ach-forge-sidebar" },
          h(
            "div",
            { class: "ach-forge-sidebar-tools" },
            searchIn,
            h("div", { class: "segmented", role: "radiogroup" }, ...filterBtns),
          ),
          listHost,
        ),
        h(
          "div",
          { class: "ach-forge-main" },
          h(
            "section",
            { class: "card ach-forge-preview-panel" },
            h(
              "div",
              { class: "ach-forge-preview-info" },
              h("span", { class: "ach-forge-eyebrow" }, "Живий перегляд картки B3"),
              previewControlsHost,
              condSummaryHost,
            ),
            previewCardHost,
          ),
          editorHost,
        ),
      ),
    ),
  );

  loadData();
  return {
    destroy() {
      disposed = true;
    },
  };
}
