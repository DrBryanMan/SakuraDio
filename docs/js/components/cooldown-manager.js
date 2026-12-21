/** Reusable Admin Cooldown Manager Card (Track Cooldowns + Anime Title Cooldowns). */

import { createPosterEl, h, icon, tierIcon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { getAllTracksFlat, getServerNowMs, store, subscribe } from "../core/store.js";
import { apiRequest, fetchPlaylistsApi, setActiveBroadcastPlaylistApi } from "../core/api.js";
import { navigate, playlistRoute } from "../core/router.js";
import {
  formatCooldownRemaining,
  getAnimeCooldownRemainingSec,
  getTrackCooldownRemainingSec,
} from "../core/catalog-logic.js";
import { renderAnimeLink, renderMetaLinks } from "./anime-cards.js";
import { showToast } from "./toast.js";

function fmtMinutes(sec) {
  return Math.round((Math.max(0, Number(sec || 0)) / 60) * 10) / 10;
}

export function createAdminCooldownsCard() {
  let trackCdSub = null;
  let trackCdInput = null;
  let trackPresetBtns = [];
  let animeCdSub = null;
  let animeCdInput = null;
  let animePresetBtns = [];

  let animeListHost = null;
  let animeCountBadge = null;
  let animeClearAllBtn = null;
  let trackListHost = null;
  let trackCountBadge = null;
  let trackClearAllBtn = null;

  let plSelectEl = null;
  let plModeSelectEl = null;
  let plSubEl = null;
  let plStopBtn = null;
  let availablePlaylists = [];

  const syncBroadcastPlaylistControls = () => {
    const active = store.radio.activePlaylist;
    if (plSubEl) {
      if (active?.id) {
        plSubEl.replaceChildren(
          "Зараз грає: ",
          h(
            "a",
            {
              href: playlistRoute(active.id),
              class: "anime-link",
              onclick: (e) => {
                e.preventDefault();
                navigate(playlistRoute(active.id));
              },
            },
            `«${active.title}»`,
          ),
          ` (${active.tracksCount || 0} трек. · ${active.mode === "sequential" ? "по порядку" : "випадково"})`,
        );
      } else {
        plSubEl.textContent = "Весь каталог (звичайний рандом, коли черга порожня)";
      }
    }
    if (plSelectEl) {
      const curVal = active?.id || "";
      plSelectEl.replaceChildren(
        h("option", { value: "" }, "Весь каталог (рандом)"),
        ...availablePlaylists.map((pl) =>
          h(
            "option",
            { value: pl.id, selected: pl.id === curVal },
            `${pl.isOfficial ? "★ " : ""}${pl.title} (${pl.tracksCount || 0} трек.)`,
          ),
        ),
      );
      plSelectEl.value = curVal;
    }
    if (plModeSelectEl) {
      plModeSelectEl.value = active?.mode === "sequential" ? "sequential" : "shuffle";
      plModeSelectEl.disabled = !plSelectEl?.value;
    }
    if (plStopBtn) {
      plStopBtn.hidden = !active?.id;
    }
  };

  const loadPlaylistsForBroadcast = async () => {
    try {
      const res = await fetchPlaylistsApi({ scope: "all", sort: "updated" });
      availablePlaylists = Array.isArray(res?.items) ? res.items : [];
      syncBroadcastPlaylistControls();
    } catch {}
  };

  plSubEl = h("p", null, "Весь каталог (звичайний рандом, коли черга порожня)");
  plSelectEl = h("select", {
    class: "select",
    "aria-label": "Джерело автопідбору етеру",
    onchange: () => {
      if (plModeSelectEl) plModeSelectEl.disabled = !plSelectEl.value;
    },
  });
  plModeSelectEl = h(
    "select",
    {
      class: "select",
      "aria-label": "Режим відтворення плейлиста",
    },
    h("option", { value: "shuffle" }, "Випадково"),
    h("option", { value: "sequential" }, "По порядку"),
  );
  plStopBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle sm",
      hidden: true,
      onclick: async () => {
        try {
          await setActiveBroadcastPlaylistApi(null);
          showToast("Тематичний етер вимкнено — грає весь каталог", "info");
          syncBroadcastPlaylistControls();
        } catch (err) {
          showToast(err.message || "Не вдалося вимкнути плейлист етеру", "err");
        }
      },
    },
    icon("stop", "sm"),
    "Скинути",
  );

  let lastTrackSig = "";
  let lastAnimeSig = "";

  const saveSettings = async (payload, toastText) => {
    try {
      const res = await apiRequest("/api/admin/radio/cooldown-settings", {
        method: "PUT",
        body: payload,
      });
      if (typeof res?.cooldownSeconds === "number") {
        store.radio.cooldownSeconds = res.cooldownSeconds;
      }
      if (typeof res?.animeCooldownSeconds === "number") {
        store.radio.animeCooldownSeconds = res.animeCooldownSeconds;
      }
      showToast(toastText, "ok");
      syncDurationControls();
      renderLists(true);
    } catch (err) {
      showToast(err.message || "Не вдалося змінити налаштування кулдауну", "err");
    }
  };

  const syncDurationControls = () => {
    const tSec = Math.max(0, Math.round(Number(store.radio.cooldownSeconds ?? 600)));
    const tMin = fmtMinutes(tSec);
    if (trackCdSub) {
      trackCdSub.textContent =
        tSec === 0
          ? "Вимкнено — пісню можна замовляти повторно одразу після відтворення"
          : `Зараз: ${tMin} хв (${tSec} сек) · 0 = вимкнено`;
    }
    if (trackCdInput && document.activeElement !== trackCdInput) {
      trackCdInput.value = String(tMin);
    }
    for (const { btn, seconds } of trackPresetBtns) {
      btn.setAttribute("aria-pressed", String(tSec === seconds));
    }

    const aSec = Math.max(0, Math.round(Number(store.radio.animeCooldownSeconds ?? 300)));
    const aMin = fmtMinutes(aSec);
    if (animeCdSub) {
      animeCdSub.textContent =
        aSec === 0
          ? "Вимкнено — інші треки з того ж тайтлу можна замовляти одразу"
          : `Зараз: ${aMin} хв (${aSec} сек) · блокує інші пісні з того ж аніме`;
    }
    if (animeCdInput && document.activeElement !== animeCdInput) {
      animeCdInput.value = String(aMin);
    }
    for (const { btn, seconds } of animePresetBtns) {
      btn.setAttribute("aria-pressed", String(aSec === seconds));
    }
  };

  const renderAnimeCooldownList = (nowMs, force) => {
    if (!animeListHost) return;
    if (!force && animeListHost.contains(document.activeElement) && document.activeElement?.tagName === "INPUT") {
      return;
    }

    const map = store.radio.animeCooldowns || {};
    const animesById = new Map((store.catalog.animes || []).map((a) => [a.id, a]));
    const items = [];
    for (const [animeId, expMs] of Object.entries(map)) {
      const rem = Math.max(0, Math.ceil((Number(expMs) - nowMs) / 1000));
      if (rem <= 0) continue;
      const an = animesById.get(animeId);
      items.push({
        animeId,
        title: an?.displayTitle || an?.title || animeId,
        originalTitle: an?.titleUa && an?.title && an.titleUa !== an.title ? an.title : "",
        poster: an?.poster || null,
        expiresAt: Number(expMs),
        remainingSeconds: rem,
      });
    }
    items.sort((a, b) => b.remainingSeconds - a.remainingSeconds || a.title.localeCompare(b.title, "uk"));

    if (animeCountBadge) animeCountBadge.textContent = String(items.length);
    if (animeClearAllBtn) animeClearAllBtn.hidden = items.length === 0;

    const sig = items.map((it) => `${it.animeId}:${it.expiresAt}`).join("|");
    if (!force && sig === lastAnimeSig) return;
    lastAnimeSig = sig;

    if (!items.length) {
      animeListHost.replaceChildren(
        h("div", { class: "cooldown-empty" }, icon("tv", "sm"), h("span", null, "Зараз немає тайтлів на кулдауні")),
      );
      return;
    }

    animeListHost.replaceChildren(
      ...items.map((item) => {
        const minsInput = h("input", {
          type: "number",
          class: "textbox cooldown-min-input",
          min: "0",
          max: "1440",
          step: "1",
          value: String(Math.max(1, Math.ceil(item.remainingSeconds / 60))),
          "aria-label": `Хвилин кулдауну для тайтлу ${item.title}`,
          title: "Новий залишок кулдауну тайтлу в хвилинах (0 — зняти)",
        });

        const applyRow = async (remainingSeconds) => {
          try {
            if (remainingSeconds <= 0) {
              await apiRequest(`/api/admin/radio/anime-cooldowns/${encodeURIComponent(item.animeId)}`, {
                method: "DELETE",
              });
              showToast(`Кулдаун тайтлу знято: «${item.title}»`, "ok");
            } else {
              await apiRequest(`/api/admin/radio/anime-cooldowns/${encodeURIComponent(item.animeId)}`, {
                method: "PUT",
                body: { remainingSeconds },
              });
              showToast(`Кулдаун тайтлу оновлено: «${item.title}» (${formatCooldownRemaining(remainingSeconds)})`, "ok");
            }
          } catch (err) {
            showToast(err.message || "Не вдалося оновити кулдаун тайтлу", "err");
          }
        };

        return h(
          "div",
          { class: "list-row cooldown-row" },
          createPosterEl(item.poster, item.title, "thumb cooldown-thumb"),
          h(
            "div",
            { class: "row-main" },
            h("strong", { title: item.title }, renderAnimeLink(item.title)),
            item.originalTitle ? h("small", { title: item.originalTitle }, item.originalTitle) : null,
          ),
          h(
            "form",
            {
              class: "cooldown-row-controls",
              onsubmit: (e) => {
                e.preventDefault();
                const mins = Math.max(0, Math.min(1440, Number(minsInput.value || 0)));
                applyRow(Math.round(mins * 60));
              },
            },
            h(
              "span",
              { class: "badge caution num", dataset: { mgrAnimeCd: item.animeId } },
              icon("history", "sm"),
              h("span", { class: "cd-val" }, formatCooldownRemaining(item.remainingSeconds)),
            ),
            h("label", { class: "cooldown-input-wrap" }, minsInput, h("span", { class: "cooldown-unit" }, "хв")),
            h("button", { type: "submit", class: "btn sm" }, "Змінити"),
            h(
              "button",
              {
                type: "button",
                class: "btn subtle danger icon-only sm",
                title: "Зняти кулдаун тайтлу",
                "aria-label": `Зняти кулдаун для ${item.title}`,
                onclick: () => applyRow(0),
              },
              icon("dismiss", "sm"),
            ),
          ),
        );
      }),
    );
  };

  const renderTrackCooldownList = (nowMs, force) => {
    if (!trackListHost) return;
    if (!force && trackListHost.contains(document.activeElement) && document.activeElement?.tagName === "INPUT") {
      return;
    }

    const map = store.radio.cooldowns || {};
    const tracksById = new Map(getAllTracksFlat().map((tr) => [tr.id, tr]));
    const items = [];
    for (const [trackId, expMs] of Object.entries(map)) {
      const rem = Math.max(0, Math.ceil((Number(expMs) - nowMs) / 1000));
      if (rem <= 0) continue;
      const tr = tracksById.get(trackId);
      items.push({
        trackId,
        title: tr?.title || trackId,
        artistDisplay: tr?.artistDisplay || "",
        animeTitle: tr?.animeTitle || "",
        animePoster: tr?.animePoster || null,
        expiresAt: Number(expMs),
        remainingSeconds: rem,
      });
    }
    items.sort((a, b) => b.remainingSeconds - a.remainingSeconds || a.title.localeCompare(b.title, "uk"));

    if (trackCountBadge) trackCountBadge.textContent = String(items.length);
    if (trackClearAllBtn) trackClearAllBtn.hidden = items.length === 0;

    const sig = items.map((it) => `${it.trackId}:${it.expiresAt}`).join("|");
    if (!force && sig === lastTrackSig) return;
    lastTrackSig = sig;

    if (!items.length) {
      trackListHost.replaceChildren(
        h("div", { class: "cooldown-empty" }, icon("history", "sm"), h("span", null, "Зараз немає треків на кулдауні")),
      );
      return;
    }

    trackListHost.replaceChildren(
      ...items.map((item) => {
        const minsInput = h("input", {
          type: "number",
          class: "textbox cooldown-min-input",
          min: "0",
          max: "1440",
          step: "1",
          value: String(Math.max(1, Math.ceil(item.remainingSeconds / 60))),
          "aria-label": `Хвилин кулдауну для ${item.title}`,
          title: "Новий залишок кулдауну треку в хвилинах (0 — зняти)",
        });

        const applyRow = async (remainingSeconds) => {
          try {
            if (remainingSeconds <= 0) {
              await apiRequest(`/api/admin/radio/cooldowns/${encodeURIComponent(item.trackId)}`, {
                method: "DELETE",
              });
              showToast(`Кулдаун треку знято: «${item.title}»`, "ok");
            } else {
              await apiRequest(`/api/admin/radio/cooldowns/${encodeURIComponent(item.trackId)}`, {
                method: "PUT",
                body: { remainingSeconds },
              });
              showToast(`Кулдаун оновлено: «${item.title}» (${formatCooldownRemaining(remainingSeconds)})`, "ok");
            }
          } catch (err) {
            showToast(err.message || "Не вдалося оновити кулдаун треку", "err");
          }
        };

        return h(
          "div",
          { class: "list-row cooldown-row" },
          createPosterEl(item.animePoster, item.animeTitle, "thumb cooldown-thumb"),
          h(
            "div",
            { class: "row-main" },
            h("strong", { title: item.title }, item.title),
            h(
              "small",
              { title: [item.artistDisplay, item.animeTitle].filter(Boolean).join(" · ") },
              renderMetaLinks(item, { fallbackText: item.trackId }),
            ),
          ),
          h(
            "form",
            {
              class: "cooldown-row-controls",
              onsubmit: (e) => {
                e.preventDefault();
                const mins = Math.max(0, Math.min(1440, Number(minsInput.value || 0)));
                applyRow(Math.round(mins * 60));
              },
            },
            h(
              "span",
              { class: "badge caution num", dataset: { mgrTrackCd: item.trackId } },
              icon("history", "sm"),
              h("span", { class: "cd-val" }, formatCooldownRemaining(item.remainingSeconds)),
            ),
            h("label", { class: "cooldown-input-wrap" }, minsInput, h("span", { class: "cooldown-unit" }, "хв")),
            h("button", { type: "submit", class: "btn sm" }, "Змінити"),
            h(
              "button",
              {
                type: "button",
                class: "btn subtle danger icon-only sm",
                title: "Зняти кулдаун треку",
                "aria-label": `Зняти кулдаун для ${item.title}`,
                onclick: () => applyRow(0),
              },
              icon("dismiss", "sm"),
            ),
          ),
        );
      }),
    );
  };

  const renderLists = (force = false) => {
    const nowMs = getServerNowMs();
    syncDurationControls();
    renderAnimeCooldownList(nowMs, force);
    renderTrackCooldownList(nowMs, force);
  };

  // Build Card DOM
  trackCdSub = h("small");
  trackCdInput = h("input", {
    type: "number",
    class: "textbox cooldown-min-input",
    min: "0",
    max: "1440",
    step: "1",
    "aria-label": "Кулдаун треку в хвилинах",
  });
  trackPresetBtns = [
    { label: "Вимк", seconds: 0 },
    { label: "5 хв", seconds: 300 },
    { label: "10 хв", seconds: 600 },
    { label: "15 хв", seconds: 900 },
    { label: "30 хв", seconds: 1800 },
  ].map((p) => {
    const btn = h(
      "button",
      {
        type: "button",
        class: "btn sm cooldown-preset-btn",
        onclick: () =>
          saveSettings(
            { cooldownSeconds: p.seconds },
            p.seconds === 0 ? "Кулдаун треків вимкнено" : `Кулдаун треків: ${fmtMinutes(p.seconds)} хв`,
          ),
      },
      p.label,
    );
    return { btn, seconds: p.seconds };
  });

  animeCdSub = h("small");
  animeCdInput = h("input", {
    type: "number",
    class: "textbox cooldown-min-input",
    min: "0",
    max: "1440",
    step: "1",
    "aria-label": "Кулдаун тайтлу в хвилинах",
  });
  animePresetBtns = [
    { label: "Вимк", seconds: 0 },
    { label: "3 хв", seconds: 180 },
    { label: "5 хв", seconds: 300 },
    { label: "10 хв", seconds: 600 },
    { label: "15 хв", seconds: 900 },
  ].map((p) => {
    const btn = h(
      "button",
      {
        type: "button",
        class: "btn sm cooldown-preset-btn",
        onclick: () =>
          saveSettings(
            { animeCooldownSeconds: p.seconds },
            p.seconds === 0 ? "Кулдаун тайтлів вимкнено" : `Кулдаун тайтлів: ${fmtMinutes(p.seconds)} хв`,
          ),
      },
      p.label,
    );
    return { btn, seconds: p.seconds };
  });

  animeCountBadge = h("span", { class: "badge caution num" }, "0");
  animeClearAllBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle danger sm",
      hidden: true,
      onclick: async () => {
        try {
          await apiRequest("/api/admin/radio/anime-cooldowns", { method: "DELETE" });
          showToast("Усі кулдауни тайтлів скинуто", "ok");
        } catch (err) {
          showToast(err.message || "Не вдалося скинути кулдауни тайтлів", "err");
        }
      },
    },
    icon("dismiss", "sm"),
    "Скинути всі",
  );
  animeListHost = h("div", { class: "cooldown-list" });

  trackCountBadge = h("span", { class: "badge caution num" }, "0");
  trackClearAllBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle danger sm",
      hidden: true,
      onclick: async () => {
        try {
          await apiRequest("/api/admin/radio/cooldowns", { method: "DELETE" });
          showToast("Усі кулдауни треків скинуто", "ok");
        } catch (err) {
          showToast(err.message || "Не вдалося скинути кулдауни треків", "err");
        }
      },
    },
    icon("dismiss", "sm"),
    "Скинути всі",
  );
  trackListHost = h("div", { class: "cooldown-list" });

  // ── Night Mode & Track Mood Analyzer Controls ────────────────────────────
  let nightControlsDirty = false;
  const markNightDirty = () => {
    nightControlsDirty = true;
  };
  const nightEnabledCheck = h("input", { type: "checkbox", onchange: markNightDirty });
  const nightStartSel = h(
    "select",
    { class: "select", style: { width: "92px", flex: "none" }, "aria-label": "Початок нічного етеру", onchange: markNightDirty },
    ...Array.from({ length: 24 }, (_, hr) => h("option", { value: String(hr) }, `${String(hr).padStart(2, "0")}:00`)),
  );
  const nightEndSel = h(
    "select",
    { class: "select", style: { width: "92px", flex: "none" }, "aria-label": "Кінець нічного етеру", onchange: markNightDirty },
    ...Array.from({ length: 24 }, (_, hr) => h("option", { value: String(hr) }, `${String(hr).padStart(2, "0")}:00`)),
  );
  const nightTransSel = h(
    "select",
    { class: "select", style: { width: "130px", flex: "none" }, "aria-label": "Перехідна зона", onchange: markNightDirty },
    h("option", { value: "0" }, "Без переходу"),
    h("option", { value: "30" }, "30 хв переходу"),
    h("option", { value: "60" }, "60 хв (1 год)"),
    h("option", { value: "90" }, "90 хв переходу"),
  );
  const nightPolicySel = h(
    "select",
    { class: "select", style: { minWidth: "210px", flex: "1" }, "aria-label": "Політика обмежень", onchange: markNightDirty },
    h("option", { value: "block_energetic" }, "Блокувати драйв + хардкор (energetic + intense)"),
    h("option", { value: "block_intense" }, "Блокувати лише хардкор (intense)"),
  );
  const nightStatusBadge = h("span", { class: "badge" }, "Вимкнено");
  const moodPillsHost = h("div", { class: "night-mood-pills" }, h("span", { class: "t-caption text-3" }, "Завантаження…"));
  const moodProgressEl = h("div", { class: "night-mood-progress", hidden: true });
  const nightSaveBtn = h(
    "button",
    {
      type: "button",
      class: "btn accent sm",
      onclick: async () => {
        nightSaveBtn.disabled = true;
        try {
          await apiRequest("/api/admin/night-mode", {
            method: "PUT",
            body: {
              enabled: nightEnabledCheck.checked,
              startHour: Number(nightStartSel.value),
              endHour: Number(nightEndSel.value),
              transitionMinutes: Number(nightTransSel.value),
              policy: nightPolicySel.value,
            },
          });
          nightControlsDirty = false;
          showToast("Налаштування Нічного етеру збережено!", "ok");
        } catch (err) {
          showToast(err.message || "Не вдалося зберегти Нічний етер", "err");
        } finally {
          nightSaveBtn.disabled = false;
        }
      },
    },
    "Зберегти",
  );

  let moodPollTimer = null;
  const moodStartBtn = h("button", { type: "button", class: "btn sm" }, icon("sync", "sm"), "Проаналізувати нові");
  const moodStopBtn = h("button", { type: "button", class: "btn danger sm", hidden: true }, "Зупинити");

  const syncNightModeControls = () => {
    const nm = store.radio.nightMode;
    if (!nm) return;
    if (!nightControlsDirty) {
      nightEnabledCheck.checked = Boolean(nm.enabled);
      nightStartSel.value = String(nm.startHour ?? 23);
      nightEndSel.value = String(nm.endHour ?? 7);
      nightTransSel.value = String(nm.transitionMinutes ?? 60);
      nightPolicySel.value = nm.policy || "block_energetic";
    }
    if (!nm.enabled) {
      nightStatusBadge.className = "badge";
      nightStatusBadge.textContent = "Вимкнено";
    } else if (nm.phase === "deep_night") {
      nightStatusBadge.className = "badge night-blocked-badge";
      nightStatusBadge.replaceChildren(icon("moon", "sm"), `Глибока ніч (${nm.localTime}) · блок до ${nm.deepNightUntil}`);
    } else if (nm.phase === "transition_start") {
      nightStatusBadge.className = "badge caution";
      nightStatusBadge.replaceChildren(icon("moon", "sm"), `Сутінки (${nm.localTime}) · попередження`);
    } else if (nm.phase === "transition_end") {
      nightStatusBadge.className = "badge caution";
      nightStatusBadge.replaceChildren(icon("sunrise", "sm"), `Світанок (${nm.localTime}) · попередження до ${nm.nightEnd}`);
    } else {
      nightStatusBadge.className = "badge success";
      nightStatusBadge.replaceChildren(icon("sun", "sm"), `Денний етер (${nm.localTime}) · ніч ${String(nm.startHour).padStart(2, "0")}:00–${String(nm.endHour).padStart(2, "0")}:00`);
    }
  };

  const refreshMoodStatus = async () => {
    try {
      const st = await apiRequest("/api/admin/mood/status");
      const c = st.counts || {};
      moodPillsHost.replaceChildren(
        h("span", { class: "badge mood-chip mood-calm" }, icon("moon", "sm"), `Спокійні: ${c.calm || 0}`),
        h("span", { class: "badge mood-chip mood-balanced" }, tierIcon("sakura", "sm"), `Помірні: ${c.balanced || 0}`),
        h("span", { class: "badge mood-chip mood-energetic" }, icon("bolt", "sm"), `Драйв: ${c.energetic || 0}`),
        h("span", { class: "badge mood-chip mood-intense" }, icon("flame", "sm"), `Хардкор: ${c.intense || 0}`),
        h("span", { class: "badge" }, `Без аналізу: ${c.unanalyzed || 0}`),
      );
      if (st.running) {
        moodStartBtn.disabled = true;
        moodStopBtn.hidden = false;
        const pct = st.total > 0 ? Math.round(((st.processed || 0) / st.total) * 100) : 0;
        moodProgressEl.hidden = false;
        moodProgressEl.textContent = `Аналіз: ${st.processed || 0}/${st.total || 0} (${pct}%) · успішно: ${st.succeeded || 0}, помилок: ${st.failed || 0}${st.currentTrackTitle ? ` · ${st.currentTrackTitle}` : ""}`;
        if (!moodPollTimer) {
          moodPollTimer = setInterval(refreshMoodStatus, 2500);
        }
      } else {
        moodStartBtn.disabled = !st.ffmpegAvailable;
        moodStartBtn.title = st.ffmpegAvailable
          ? "Автоматично проаналізувати настрій усіх непроаналізованих треків"
          : "ffmpeg недоступний у PATH сервера";
        moodStopBtn.hidden = true;
        if (!st.ffmpegAvailable) {
          moodProgressEl.hidden = false;
          moodProgressEl.textContent = "ffmpeg не знайдено у PATH сервера — перезапустіть сервер або встановіть ffmpeg.";
        } else if (st.processed > 0) {
          moodProgressEl.hidden = false;
          moodProgressEl.textContent = `Останній запуск: оброблено ${st.processed} (успішно: ${st.succeeded || 0}, помилок: ${st.failed || 0})`;
        } else {
          moodProgressEl.hidden = true;
          moodProgressEl.textContent = "";
        }
        if (moodPollTimer) {
          clearInterval(moodPollTimer);
          moodPollTimer = null;
        }
      }
    } catch {
      moodPillsHost.replaceChildren(h("span", { class: "t-caption text-3" }, "Не вдалося завантажити статистику настроїв"));
    }
  };

  moodStartBtn.onclick = async () => {
    moodStartBtn.disabled = true;
    try {
      const res = await apiRequest("/api/admin/mood/analyze-batch", {
        method: "POST",
        body: { force: false, limit: 500 },
      });
      if (res.started) {
        showToast(`Запущено аналіз настрою для ${res.total} треків`, "ok");
      } else if (res.alreadyRunning) {
        showToast("Аналіз уже виконується", "info");
      } else {
        showToast("Усі треки вже проаналізовано!", "info");
      }
      await refreshMoodStatus();
    } catch (err) {
      showToast(err.message || "Не вдалося запустити аналіз настрою", "err");
      moodStartBtn.disabled = false;
    }
  };

  moodStopBtn.onclick = async () => {
    try {
      await apiRequest("/api/admin/mood/analyze-stop", { method: "POST" });
      showToast("Запит на зупинку аналізу надіслано", "info");
    } catch (err) {
      showToast(err.message || "Помилка зупинки", "err");
    }
  };

  const nightModeSection = h(
    "div",
    { class: "night-mode-admin-box" },
    h(
      "div",
      { class: "night-mode-admin-head" },
      h(
        "div",
        { class: "night-mode-admin-title" },
        h("strong", { class: "t-body-strong" }, icon("moon", "sm"), " Нічний етер"),
        nightStatusBadge,
      ),
      h(
        "div",
        { class: "row-actions" },
        h("label", { class: "check-row" }, nightEnabledCheck, "Увімкнути"),
        nightSaveBtn,
      ),
    ),
    h(
      "div",
      { class: "night-mode-fields-grid" },
      h("label", { class: "night-mode-field" }, h("span", { class: "t-caption text-3" }, "Початок"), nightStartSel),
      h("label", { class: "night-mode-field" }, h("span", { class: "t-caption text-3" }, "Кінець"), nightEndSel),
      h("label", { class: "night-mode-field" }, h("span", { class: "t-caption text-3" }, "Перехідна зона"), nightTransSel),
      h("label", { class: "night-mode-field is-wide" }, h("span", { class: "t-caption text-3" }, "Обмеження замовлень"), nightPolicySel),
    ),
    h(
      "div",
      { class: "night-mood-panel" },
      h(
        "div",
        { class: "night-mood-panel-head" },
        h("span", { class: "t-body-strong" }, "Настрій треків у каталозі"),
        h("div", { class: "row-actions" }, moodStartBtn, moodStopBtn),
      ),
      moodPillsHost,
      moodProgressEl,
    ),
  );

  // Smart Mix controls (admin-managed room-aware auto-DJ)
  let smartMixDirty = false;
  const smartMixEnabledCheck = h("input", { type: "checkbox" });
  const smartMixShowReasonCheck = h("input", { type: "checkbox", checked: true });
  const smartMixExplorationSel = h(
    "select",
    { class: "select" },
    h("option", { value: "0.15" }, "Більше знайомих (15% відкриттів)"),
    h("option", { value: "0.3" }, "Збалансовано (30% відкриттів)"),
    h("option", { value: "0.45" }, "Більше відкриттів (45%)"),
    h("option", { value: "0.6" }, "Максимум відкриттів (60%)"),
  );
  const smartMixStatusBadge = h("span", { class: "badge" }, "Вимкнено");
  for (const ctrl of [smartMixEnabledCheck, smartMixShowReasonCheck, smartMixExplorationSel]) {
    ctrl.addEventListener("change", () => {
      smartMixDirty = true;
    });
  }
  const smartMixSaveBtn = h(
    "button",
    {
      type: "button",
      class: "btn accent sm",
      onclick: async () => {
        smartMixSaveBtn.disabled = true;
        try {
          await apiRequest("/api/admin/smart-mix", {
            method: "PUT",
            body: {
              mode: smartMixEnabledCheck.checked ? "smart_mix" : "random",
              exploration: Number(smartMixExplorationSel.value),
              showReason: smartMixShowReasonCheck.checked,
            },
          });
          smartMixDirty = false;
          showToast("Налаштування Смарт-міксу збережено!", "ok");
        } catch (err) {
          showToast(err.message || "Не вдалося зберегти Смарт-мікс", "err");
        } finally {
          smartMixSaveBtn.disabled = false;
        }
      },
    },
    "Зберегти",
  );
  const syncSmartMixControls = () => {
    const sm = store.radio.smartMix;
    if (!sm) return;
    if (!smartMixDirty) {
      smartMixEnabledCheck.checked = sm.mode === "smart_mix" || Boolean(sm.enabled);
      smartMixShowReasonCheck.checked = sm.showReason !== false;
      const exp = Number(sm.exploration ?? 0.3);
      const nearest = ["0.15", "0.3", "0.45", "0.6"].reduce((best, cur) =>
        Math.abs(Number(cur) - exp) < Math.abs(Number(best) - exp) ? cur : best,
      );
      smartMixExplorationSel.value = nearest;
    }
    if (sm.mode === "smart_mix" || sm.enabled) {
      smartMixStatusBadge.className = "badge success";
      smartMixStatusBadge.replaceChildren(icon("sparkle", "sm"), `Активно (${Math.round(Number(sm.exploration ?? 0.3) * 100)}% відкриттів)`);
    } else {
      smartMixStatusBadge.className = "badge";
      smartMixStatusBadge.textContent = "Випадковий автопідбір";
    }
  };
  const smartMixSection = h(
    "div",
    { class: "night-mode-admin-box smart-mix-admin-box" },
    h(
      "div",
      { class: "night-mode-admin-head" },
      h(
        "div",
        { class: "night-mode-admin-title" },
        h("strong", { class: "t-body-strong" }, icon("sparkle", "sm"), " Смарт-мікс кімнати"),
        smartMixStatusBadge,
      ),
      h(
        "div",
        { class: "row-actions" },
        h("label", { class: "check-row" }, smartMixEnabledCheck, "Увімкнути"),
        smartMixSaveBtn,
      ),
    ),
    h(
      "div",
      { class: "night-mode-fields-grid" },
      h("label", { class: "night-mode-field is-wide" }, h("span", { class: "t-caption text-3" }, "Баланс знайомих і нових треків"), smartMixExplorationSel),
      h(
        "label",
        { class: "check-row smart-mix-reason-check" },
        smartMixShowReasonCheck,
        "Показувати пояснення вибору в плеєрі",
      ),
    ),
    h(
      "p",
      { class: "t-caption text-3", style: { margin: "0" } },
      "Враховує вподобання, артистів і недавні замовлення активних слухачів (1 слухач = 1 голос). Працює лише коли черга й активний плейлист порожні; поважає налаштування приватності.",
    ),
  );

  // Voteskip controls (community skip for auto-played tracks; manual orders are strictly protected)
  let voteSkipDirty = false;
  const vsEnabledCheck = h("input", { type: "checkbox", checked: true });
  const vsAllowSoloCheck = h("input", { type: "checkbox", checked: true });
  const vsRatioSel = h(
    "select",
    { class: "select" },
    h("option", { value: "0.5" }, "50% слухачів"),
    h("option", { value: "0.6" }, "60% слухачів"),
    h("option", { value: "0.7" }, "70% слухачів"),
    h("option", { value: "0.75" }, "75% слухачів"),
    h("option", { value: "0.8" }, "80% слухачів"),
    h("option", { value: "1" }, "100% слухачів"),
  );
  const vsCooldownInput = h("input", { type: "number", class: "textbox", min: 0, max: 600, step: 15, value: "120" });
  const vsSoloCooldownInput = h("input", { type: "number", class: "textbox", min: 0, max: 1800, step: 30, value: "300" });
  const vsSoloMaxInput = h("input", { type: "number", class: "textbox", min: 1, max: 20, step: 1, value: "3" });
  const vsStatusBadge = h("span", { class: "badge" }, "Увімкнено");
  for (const ctrl of [vsEnabledCheck, vsAllowSoloCheck, vsRatioSel, vsCooldownInput, vsSoloCooldownInput, vsSoloMaxInput]) {
    ctrl.addEventListener("change", () => {
      voteSkipDirty = true;
    });
  }
  const vsSaveBtn = h(
    "button",
    {
      type: "button",
      class: "btn accent sm",
      onclick: async () => {
        vsSaveBtn.disabled = true;
        try {
          await apiRequest("/api/admin/voteskip", {
            method: "PUT",
            body: {
              enabled: vsEnabledCheck.checked,
              ratio: Number(vsRatioSel.value),
              cooldownSec: Math.max(0, Math.min(600, Math.round(Number(vsCooldownInput.value || 120)))),
              allowSolo: vsAllowSoloCheck.checked,
              soloCooldownSec: Math.max(0, Math.min(1800, Math.round(Number(vsSoloCooldownInput.value || 300)))),
              soloMaxPerHour: Math.max(1, Math.min(20, Math.round(Number(vsSoloMaxInput.value || 3)))),
            },
          });
          voteSkipDirty = false;
          showToast("Налаштування Voteskip збережено!", "ok");
        } catch (err) {
          showToast(err.message || "Не вдалося зберегти Voteskip", "err");
        } finally {
          vsSaveBtn.disabled = false;
        }
      },
    },
    "Зберегти",
  );
  const syncVoteSkipControls = () => {
    const vs = store.radio.voteSkip;
    if (!vs) return;
    if (!voteSkipDirty) {
      vsEnabledCheck.checked = Boolean(vs.enabled);
      vsAllowSoloCheck.checked = Boolean(vs.allowSolo);
      const r = Number(vs.ratio ?? 0.6);
      const nearest = ["0.5", "0.6", "0.7", "0.75", "0.8", "1"].reduce((best, cur) =>
        Math.abs(Number(cur) - r) < Math.abs(Number(best) - r) ? cur : best,
      );
      vsRatioSel.value = nearest;
      vsCooldownInput.value = String(vs.cooldownSec ?? 120);
      vsSoloCooldownInput.value = String(vs.soloCooldownSec ?? 300);
      vsSoloMaxInput.value = String(vs.soloMaxPerHour ?? 3);
    }
    if (vs.enabled) {
      vsStatusBadge.className = "badge success";
      vsStatusBadge.replaceChildren(icon("next", "sm"), `Активно · ${Math.round(Number(vs.ratio ?? 0.6) * 100)}%`);
    } else {
      vsStatusBadge.className = "badge";
      vsStatusBadge.textContent = "Вимкнено";
    }
  };
  const voteSkipSection = h(
    "div",
    { class: "night-mode-admin-box voteskip-admin-box" },
    h(
      "div",
      { class: "night-mode-admin-head" },
      h(
        "div",
        { class: "night-mode-admin-title" },
        h("strong", { class: "t-body-strong" }, icon("next", "sm"), " Голосування за пропуск (Voteskip)"),
        vsStatusBadge,
      ),
      h(
        "div",
        { class: "row-actions" },
        h("label", { class: "check-row" }, vsEnabledCheck, "Увімкнути"),
        vsSaveBtn,
      ),
    ),
    h(
      "div",
      { class: "night-mode-fields-grid" },
      h("label", { class: "night-mode-field" }, h("span", { class: "t-caption text-3" }, "Поріг кворуму"), vsRatioSel),
      h("label", { class: "night-mode-field voteskip-num-field" }, h("span", { class: "t-caption text-3" }, "Кулдаун (сек)"), vsCooldownInput),
      h("label", { class: "night-mode-field voteskip-num-field" }, h("span", { class: "t-caption text-3" }, "Соло-кулдаун (сек)"), vsSoloCooldownInput),
      h("label", { class: "night-mode-field voteskip-num-field" }, h("span", { class: "t-caption text-3" }, "Соло-ліміт/год"), vsSoloMaxInput),
      h("label", { class: "check-row smart-mix-reason-check" }, vsAllowSoloCheck, "Дозволити соло-скіп (1/1)"),
    ),
    h(
      "p",
      { class: "t-caption text-3", style: { margin: "0" } },
      "Лише для зареєстрованих слухачів і лише для авто-етеру (ручні замовлення завжди захищено). Після скіпу трек отримує подвійний кулдаун.",
    ),
  );

  // Collapsible active cooldown sections (collapsed by default to keep page compact)
  let animeCdOpen = false;
  let trackCdOpen = false;
  animeListHost.hidden = true;
  trackListHost.hidden = true;

  const animeCdToggleBtn = h(
    "button",
    {
      type: "button",
      class: "cooldown-collapse-toggle",
      "aria-expanded": "false",
      onclick: () => {
        animeCdOpen = !animeCdOpen;
        animeListHost.hidden = !animeCdOpen;
        animeCdToggleBtn.setAttribute("aria-expanded", String(animeCdOpen));
      },
    },
    icon("chevronDown", "sm"),
    h("strong", { class: "t-body-strong" }, "Активні кулдауни тайтлів"),
    animeCountBadge,
  );

  const trackCdToggleBtn = h(
    "button",
    {
      type: "button",
      class: "cooldown-collapse-toggle",
      "aria-expanded": "false",
      onclick: () => {
        trackCdOpen = !trackCdOpen;
        trackListHost.hidden = !trackCdOpen;
        trackCdToggleBtn.setAttribute("aria-expanded", String(trackCdOpen));
      },
    },
    icon("chevronDown", "sm"),
    h("strong", { class: "t-body-strong" }, "Активні кулдауни треків"),
    trackCountBadge,
  );

  const el = h(
    "div",
    { class: "card" },
    // Thematic broadcast playlist source
    h(
      "div",
      { class: "setting pl-admin-broadcast-setting" },
      icon("playlist"),
      h("div", { class: "setting-text" }, h("strong", null, "Тематичний етер (автопідбір із плейлиста)"), plSubEl),
      h(
        "form",
        {
          class: "setting-control pl-admin-broadcast-controls",
          onsubmit: async (e) => {
            e.preventDefault();
            const chosenId = plSelectEl.value || null;
            const chosenMode = plModeSelectEl.value || "shuffle";
            try {
              const res = await setActiveBroadcastPlaylistApi(chosenId, chosenMode);
              if (res?.activePlaylist?.id) {
                showToast(
                  `Увімкнено плейлист етеру «${res.activePlaylist.title}» (${chosenMode === "sequential" ? "по порядку" : "випадково"})`,
                  "ok",
                );
              } else {
                showToast("Етер переведено на весь каталог", "info");
              }
              syncBroadcastPlaylistControls();
            } catch (err) {
              showToast(err.message || "Не вдалося змінити плейлист етеру", "err");
            }
          },
        },
        plSelectEl,
        plModeSelectEl,
        h("button", { type: "submit", class: "btn accent sm" }, t.common.save),
        plStopBtn,
      ),
    ),
    // Track cooldown duration
    h(
      "div",
      { class: "setting" },
      icon("history"),
      h("div", { class: "setting-text" }, h("strong", null, "Кулдаун треку"), trackCdSub),
      h(
        "form",
        {
          class: "setting-control",
          onsubmit: (e) => {
            e.preventDefault();
            const mins = Math.max(0, Math.min(1440, Number(trackCdInput.value || 0)));
            const secs = Math.round(mins * 60);
            saveSettings(
              { cooldownSeconds: secs },
              secs === 0 ? "Кулдаун треків вимкнено" : `Кулдаун треків: ${fmtMinutes(secs)} хв`,
            );
          },
        },
        h("label", { class: "cooldown-input-wrap" }, trackCdInput, h("span", { class: "cooldown-unit" }, "хв")),
        h("button", { type: "submit", class: "btn accent sm" }, t.common.save),
      ),
    ),
    h(
      "div",
      { class: "cooldown-presets-bar" },
      h("span", { class: "t-caption text-3" }, "Швидко:"),
      ...trackPresetBtns.map((x) => x.btn),
    ),
    // Anime/Title cooldown duration
    h(
      "div",
      { class: "setting" },
      icon("tv"),
      h("div", { class: "setting-text" }, h("strong", null, "Кулдаун тайтлу (аніме)"), animeCdSub),
      h(
        "form",
        {
          class: "setting-control",
          onsubmit: (e) => {
            e.preventDefault();
            const mins = Math.max(0, Math.min(1440, Number(animeCdInput.value || 0)));
            const secs = Math.round(mins * 60);
            saveSettings(
              { animeCooldownSeconds: secs },
              secs === 0 ? "Кулдаун тайтлів вимкнено" : `Кулдаун тайтлів: ${fmtMinutes(secs)} хв`,
            );
          },
        },
        h("label", { class: "cooldown-input-wrap" }, animeCdInput, h("span", { class: "cooldown-unit" }, "хв")),
        h("button", { type: "submit", class: "btn accent sm" }, t.common.save),
      ),
    ),
    h(
      "div",
      { class: "cooldown-presets-bar" },
      h("span", { class: "t-caption text-3" }, "Швидко:"),
      ...animePresetBtns.map((x) => x.btn),
    ),
    nightModeSection,
    smartMixSection,
    voteSkipSection,
    // Active anime cooldowns (collapsible, collapsed by default)
    h("div", { class: "cooldown-active-head" }, animeCdToggleBtn, animeClearAllBtn),
    animeListHost,
    // Active track cooldowns (collapsible, collapsed by default)
    h("div", { class: "cooldown-active-head" }, trackCdToggleBtn, trackClearAllBtn),
    trackListHost,
  );

  const unsubs = [
    subscribe("radio", () => {
      syncBroadcastPlaylistControls();
      syncNightModeControls();
      syncSmartMixControls();
      syncVoteSkipControls();
      renderLists(false);
    }),
    subscribe("catalog", () => {
      renderLists(true);
      refreshMoodStatus();
    }),
    subscribe("playlists", () => loadPlaylistsForBroadcast()),
  ];

  const timer = setInterval(() => {
    const nowMs = getServerNowMs();
    let expiredAny = false;
    el.querySelectorAll("[data-mgr-anime-cd]").forEach((badge) => {
      const rem = getAnimeCooldownRemainingSec(badge.dataset.mgrAnimeCd, store.radio, nowMs);
      if (rem === 0) expiredAny = true;
      else {
        const val = badge.querySelector(".cd-val");
        if (val) val.textContent = formatCooldownRemaining(rem);
      }
    });
    el.querySelectorAll("[data-mgr-track-cd]").forEach((badge) => {
      const rem = getTrackCooldownRemainingSec(badge.dataset.mgrTrackCd, store.radio, nowMs);
      if (rem === 0) expiredAny = true;
      else if (typeof rem === "number") {
        const val = badge.querySelector(".cd-val");
        if (val) val.textContent = formatCooldownRemaining(rem);
      }
    });
    if (expiredAny) renderLists(true);
  }, 1000);

  syncBroadcastPlaylistControls();
  syncNightModeControls();
  syncSmartMixControls();
  syncVoteSkipControls();
  loadPlaylistsForBroadcast();
  refreshMoodStatus();
  renderLists(true);

  return {
    el,
    refresh: () => {
      syncNightModeControls();
      syncSmartMixControls();
      syncVoteSkipControls();
      loadPlaylistsForBroadcast();
      refreshMoodStatus();
      renderLists(true);
    },
    destroy: () => {
      clearInterval(timer);
      if (moodPollTimer) clearInterval(moodPollTimer);
      unsubs.forEach((fn) => fn());
    },
  };
}
