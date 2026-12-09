/** Reusable Admin Cooldown Manager Card (Track Cooldowns + Anime Title Cooldowns). */

import { createPosterEl, h, icon } from "../core/dom.js";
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
    "aria-label": "Джерело автопідбору ефіру",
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
          showToast("Тематичний ефір вимкнено — грає весь каталог", "info");
          syncBroadcastPlaylistControls();
        } catch (err) {
          showToast(err.message || "Не вдалося вимкнути плейлист ефіру", "err");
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

  const el = h(
    "div",
    { class: "card" },
    // Thematic broadcast playlist source
    h(
      "div",
      { class: "setting pl-admin-broadcast-setting" },
      icon("playlist"),
      h("div", { class: "setting-text" }, h("strong", null, "Тематичний ефір (автопідбір із плейлиста)"), plSubEl),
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
                  `Увімкнено плейлист ефіру «${res.activePlaylist.title}» (${chosenMode === "sequential" ? "по порядку" : "випадково"})`,
                  "ok",
                );
              } else {
                showToast("Ефір переведено на весь каталог", "info");
              }
              syncBroadcastPlaylistControls();
            } catch (err) {
              showToast(err.message || "Не вдалося змінити плейлист ефіру", "err");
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
    // Active anime cooldowns
    h(
      "div",
      { class: "cooldown-active-head" },
      h("strong", { class: "t-body-strong" }, "Активні кулдауни тайтлів", animeCountBadge),
      animeClearAllBtn,
    ),
    animeListHost,
    // Active track cooldowns
    h(
      "div",
      { class: "cooldown-active-head" },
      h("strong", { class: "t-body-strong" }, "Активні кулдауни треків", trackCountBadge),
      trackClearAllBtn,
    ),
    trackListHost,
  );

  const unsubs = [
    subscribe("radio", () => {
      syncBroadcastPlaylistControls();
      renderLists(false);
    }),
    subscribe("catalog", () => renderLists(true)),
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
  loadPlaylistsForBroadcast();
  renderLists(true);

  return {
    el,
    refresh: () => {
      loadPlaylistsForBroadcast();
      renderLists(true);
    },
    destroy: () => {
      clearInterval(timer);
      unsubs.forEach((fn) => fn());
    },
  };
}
