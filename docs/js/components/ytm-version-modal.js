/** Admin-only YouTube Music Version & Clip Switcher modal (inspired by LastMusic openVersionsModal). */

import { fmtDuration, h, icon } from "../core/dom.js";
import { apiRequest, fetchCatalog } from "../core/api.js";
import { apiUrl } from "../core/config.js";
import { setAudioDucking } from "../core/audio.js";
import { normalizeYtmArtistsInput } from "../core/catalog-logic.js";
import { store } from "../core/store.js";
import { getTrackYtmUrl } from "./anime-cards.js";
import { createAutocomplete } from "./autocomplete.js";
import { showToast } from "./toast.js";
import { openFluentDialog } from "./dialog.js";

function createAudioBackups(trackId) {
  const path = `/api/tracks/${encodeURIComponent(trackId)}/alternatives`;
  const count = h("span", { class: "badge" }, "…");
  const notice = h("span", { class: "field-hint", role: "status" }, "Завантаження…");
  const save = h("button", { type: "submit", class: "btn accent", disabled: true }, "Зберегти резервні версії");
  let saved = [];

  const rows = [1, 2, 3].map((priority, index) => {
    const input = h("input", {
      class: "textbox", type: "text", disabled: true, autocomplete: "off", spellcheck: "false",
      placeholder: "URL або ID відео", "aria-label": `Резервна версія ${priority}`,
      oninput: () => refresh(),
      onpaste: (event) => {
        const pasted = event.clipboardData?.getData("text").trim().split(/\s+/);
        if (!pasted || pasted.length < 2) return;
        event.preventDefault();
        const targets = rows.slice(index).filter((row) => row.input === input || !row.input.value.trim());
        if (pasted.length > targets.length) {
          notice.textContent = "Бракує вільних полів для всіх посилань.";
          return;
        }
        pasted.forEach((value, i) => { targets[i].input.value = value; });
        refresh();
      },
    });
    const clear = h("button", {
      type: "button", class: "btn subtle icon-only sm", hidden: true,
      "aria-label": `Очистити резервну версію ${priority}`, title: "Очистити",
      onclick: () => {
        input.value = "";
        refresh();
        input.focus();
      },
    }, icon("dismiss", "sm"));
    const status = h("span", { class: "ytm-backup-status", hidden: true });
    const row = h("div", { class: "ytm-backup-row" },
      h("span", { class: "ytm-backup-number", "aria-hidden": "true" }, priority),
      h("div", { class: "ytm-backup-input" }, input, clear),
      status,
    );
    return { row, input, clear, status };
  });

  const values = () => rows.map(({ input }) => input.value.trim()).filter(Boolean);
  const refresh = () => {
    const ids = values();
    const dirty = ids.length !== saved.length || ids.some((id, i) => id !== saved[i].videoId);
    count.textContent = `${ids.length} / ${rows.length}`;
    save.disabled = !dirty;
    notice.textContent = dirty ? "Є незбережені зміни" : "";
    for (const { input, clear, status } of rows) {
      const id = input.value.trim();
      const item = saved.find((entry) => entry.videoId === id);
      clear.hidden = !id;
      status.hidden = !item;
      if (!item) continue;
      const { available, failures } = item;
      const badge = available == null ? "badge" : available ? "badge success" : "badge critical";
      const label = available == null ? "Не перевірено" : available ? "Доступна" : "Недоступна";
      status.replaceChildren(h("span", { class: badge }, label));
      if (failures) status.append(h("span", { class: "field-hint" }, `Збоїв: ${failures}`));
    }
  };

  const apply = (items) => {
    saved = items;
    rows.forEach(({ input }, i) => {
      input.value = items[i]?.videoId || "";
      input.disabled = false;
    });
    refresh();
  };
  const submit = async (event) => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    notice.textContent = "Збереження…";
    for (const { input, clear } of rows) input.disabled = clear.disabled = true;
    try {
      apply(await apiRequest(path, { method: "PUT", body: values() }));
      showToast("Резервні версії збережено", "ok");
    } catch (err) {
      notice.textContent = err.message;
      save.disabled = false;
    } finally {
      for (const { input, clear } of rows) input.disabled = clear.disabled = false;
    }
  };
  const form = h("form", { class: "ytm-backup-form", onsubmit: submit },
    h("p", null, "Якщо основна версія недоступна, радіо спробує резервні по черзі, а потім — TV-версію."),
    rows.map(({ row }) => row),
    h("div", { class: "ytm-backup-actions" }, notice, save),
  );
  apiRequest(path).then(apply).catch((err) => {
    count.textContent = "!";
    notice.textContent = err.message;
  });
  return h("details", {
    class: "ytm-backups",
    ontoggle: ({ currentTarget }) => {
      if (currentTarget.open) currentTarget.scrollIntoView({ block: "nearest" });
    },
  },
    h("summary", null, icon("layers"), h("strong", null, "Резервні версії аудіо"), count, icon("chevronDown", "sm")),
    form,
  );
}

export function openYtmVersionModal(track, { onUpdated = null, initialTarget = "audio" } = {}) {
  if (!track) return;

  const previewAudio = new Audio();
  const previewVideo = h("video", {
    class: "ytm-clip-preview-video",
    muted: true,
    playsinline: true,
    width: "640",
    height: "360",
    preload: "auto",
  });
  previewVideo.muted = true;
  previewVideo.playsInline = true;

  const duckToken = `ytm-preview-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const listEl = h("div", { class: "choice-list" });
  const clipPreviewBox = h("div", { class: "ytm-clip-preview-box", hidden: true });
  const clipStatusBar = h("div", { class: "ytm-clip-status", hidden: true });

  let previewingId = "";
  let targetMode = initialTarget === "clip" ? "clip" : "audio"; // audio | clip
  let currentFilter = targetMode === "clip" ? "videos" : "songs";
  let dlg;
  let flashTimer = null;
  let saving = false;
  let searchSeq = 0;

  const resetPreviewButtons = () => {
    listEl.querySelectorAll("[data-preview-btn]").forEach((b) => {
      b.replaceChildren(icon("play", "sm"));
      b.title = targetMode === "clip" ? "Переглянути кліп" : "Прослухати версію";
      b.setAttribute("aria-label", b.title);
    });
  };

  const stopPreview = () => {
    previewingId = "";
    setAudioDucking(duckToken, false);
    resetPreviewButtons();
    clipPreviewBox.hidden = true;
    try {
      previewAudio.pause();
      previewAudio.removeAttribute("src");
      previewAudio.load();
    } catch {}
    try {
      previewVideo.pause();
      previewVideo.removeAttribute("src");
      previewVideo.load();
    } catch {}
  };

  previewAudio.addEventListener("ended", () => {
    if (!previewingId) return;
    stopPreview();
  });
  previewAudio.addEventListener("error", () => {
    if (!previewingId) return;
    stopPreview();
    showToast("Не вдалося відтворити передпрослуховування", "err");
  });
  previewAudio.addEventListener("playing", () => {
    if (!previewingId || targetMode !== "clip") return;
    if (previewVideo.readyState >= 1) {
      try {
        if (Math.abs((previewVideo.currentTime || 0) - (previewAudio.currentTime || 0)) > 0.4) {
          previewVideo.currentTime = previewAudio.currentTime || 0;
        }
      } catch {}
      previewVideo.play().catch(() => {});
    }
  });
  previewVideo.addEventListener("canplay", () => {
    if (!previewingId || targetMode !== "clip") return;
    if (!previewAudio.paused) {
      try {
        if (Math.abs((previewVideo.currentTime || 0) - (previewAudio.currentTime || 0)) > 0.4) {
          previewVideo.currentTime = previewAudio.currentTime || 0;
        }
      } catch {}
      previewVideo.play().catch(() => {});
    }
  });
  previewVideo.addEventListener("error", () => {
    if (!previewingId || targetMode !== "clip") return;
    clipPreviewCaption.textContent = "Відеопотік недоступний — відтворюється лише аудіо";
  });

  const initialTitle = String(track.title || "").trim();
  const initialArtist =
    Array.isArray(track.artists) && track.artists.length
      ? track.artists.join(", ")
      : track.artistDisplay && track.artistDisplay !== "Невідомий"
      ? String(track.artistDisplay).trim()
      : "";

  const defaultQuery = initialArtist
    ? `${initialArtist} ${initialTitle}`.trim()
    : `${initialTitle} ${track.animeOriginalTitle || track.animeTitle || ""}`.trim();

  const queryInput = h("input", {
    type: "search",
    class: "textbox",
    value: defaultQuery,
    placeholder: "Пошуковий запит у YouTube Music…",
  });

  const titleInput = h("input", {
    type: "text",
    class: "textbox",
    maxlength: 255,
    value: initialTitle,
    placeholder: "Назва треку в базі",
  });

  const artistAc = createAutocomplete({
    value: initialArtist,
    maxLength: 400,
    placeholder: "Виконавець (кількох — через кому)",
    getOptions: (raw) => {
      const parts = String(raw || "").split(",");
      const fragment = (parts.pop() || "").trim().toLowerCase();
      const prefix = parts.map((p) => p.trim()).filter(Boolean).join(", ");
      const existingLower = new Set(parts.map((p) => p.trim().toLowerCase()).filter(Boolean));
      return (store.catalog.artists || [])
        .filter((a) => {
          if (!a?.name) return false;
          if (existingLower.has(a.name.toLowerCase())) return false;
          if (!fragment) return true;
          return (
            a.name.toLowerCase().includes(fragment) ||
            (a.alias && a.alias.toLowerCase().includes(fragment))
          );
        })
        .map((a) => ({
          label: a.alias ? `${a.name} (${a.alias})` : a.name,
          value: prefix ? `${prefix}, ${a.name}` : a.name,
        }));
    },
  });

  const metaDirtyBadge = h("span", { class: "badge accent", hidden: true }, "Змінено");
  const metaResetBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle sm",
      hidden: true,
      onclick: () => {
        titleInput.value = initialTitle;
        artistAc.input.value = initialArtist;
        artistAc.close();
        syncMetaState();
      },
    },
    "Скинути",
  );
  const saveMetaOnlyBtn = h(
    "button",
    {
      type: "button",
      class: "btn sm",
      hidden: true,
      onclick: () => {
        const patch = buildMetadataPatch();
        if (!Object.keys(patch).length) return;
        applyVersion(patch);
      },
    },
    icon("check", "sm"),
    "Зберегти лише метадані",
  );

  const buildMetadataPatch = () => {
    const patch = {};
    const nextTitle = titleInput.value.trim();
    const nextArtist = artistAc.input.value.trim();
    if (nextTitle && nextTitle !== initialTitle) {
      patch.title = nextTitle;
    }
    if (nextArtist !== initialArtist) {
      patch.artist = nextArtist;
    }
    return patch;
  };

  const syncMetaState = () => {
    const dirty = Object.keys(buildMetadataPatch()).length > 0;
    metaDirtyBadge.hidden = !dirty;
    metaResetBtn.hidden = !dirty;
    saveMetaOnlyBtn.hidden = !dirty;
  };

  titleInput.addEventListener("input", syncMetaState);
  artistAc.input.addEventListener("input", syncMetaState);

  const metaBox = h(
    "div",
    { class: "ytm-meta-box" },
    h(
      "div",
      { class: "ytm-meta-head" },
      h(
        "div",
        { class: "ytm-meta-head-left" },
        h("strong", null, "Метадані треку в базі"),
        metaDirtyBadge,
      ),
      h("div", { class: "row-actions" }, metaResetBtn, saveMetaOnlyBtn),
    ),
    h(
      "div",
      { class: "ytm-meta-grid" },
      h("label", { class: "field" }, h("span", { class: "field-hint" }, "Назва"), titleInput),
      h("label", { class: "field" }, h("span", { class: "field-hint" }, "Виконавець"), artistAc.wrap),
    ),
  );

  const fillMetadataFromCandidate = (item) => {
    if (item.title && String(item.title).trim()) {
      titleInput.value = String(item.title).trim();
    }
    const normalizedArtist = normalizeYtmArtistsInput(item.artist, store.catalog.artists || []);
    if (normalizedArtist) {
      artistAc.input.value = normalizedArtist;
      artistAc.close();
    }
    syncMetaState();
    metaBox.classList.remove("is-flash");
    void metaBox.offsetWidth;
    metaBox.classList.add("is-flash");
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => metaBox.classList.remove("is-flash"), 900);
    showToast("Назву й виконавця підставлено — можна підправити перед збереженням", "info", 2800);
  };

  const customUrlInput = h("input", {
    type: "text",
    class: "textbox",
    autocomplete: "off",
    spellcheck: "false",
    value: "",
    placeholder: "https://music.youtube.com/watch?v=... або ID відео",
  });
  const manualSubmitBtn = h("button", { type: "submit", class: "btn accent" }, "Зберегти URL");

  const clipPreviewCaption = h("span", { class: "ytm-clip-preview-caption" });
  clipPreviewBox.append(
    previewVideo,
    h(
      "div",
      { class: "ytm-clip-preview-bar" },
      clipPreviewCaption,
      h(
        "button",
        {
          type: "button",
          class: "btn subtle sm",
          onclick: () => stopPreview(),
        },
        icon("stop", "sm"),
        "Зупинити",
      ),
    ),
  );

  const renderClipStatusBar = () => {
    clipStatusBar.hidden = targetMode !== "clip";
    if (targetMode !== "clip") return;
    if (track.ytmClipVideoId) {
      clipStatusBar.replaceChildren(
        h(
          "span",
          { class: "ytm-clip-status-text" },
          icon("video", "sm"),
          "Прив'язаний кліп: ",
          h("code", null, track.ytmClipVideoId),
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn subtle sm",
            onclick: () => applyVersion({ clearClip: true }),
          },
          icon("dismiss", "sm"),
          "Скинути кліп",
        ),
      );
    } else {
      clipStatusBar.replaceChildren(
        h(
          "span",
          { class: "ytm-clip-status-text" },
          icon("info", "sm"),
          "Окремий кліп ще не обрано — у вкладці «Кліп» відтворюється відео поточного треку YTM.",
        ),
      );
    }
  };

  const applyVersion = async (payload) => {
    if (saving) return;
    saving = true;
    saveMetaOnlyBtn.disabled = true;
    manualSubmitBtn.disabled = true;
    stopPreview();
    const isClipAction = Boolean(payload.clipVideoId || payload.clipUrl || payload.clearClip);
    const hasVersion = Boolean(payload.videoId || payload.url);
    const metaPatch = !isClipAction ? buildMetadataPatch() : {};
    const body = hasVersion ? { ...payload, ...metaPatch } : payload;
    const hasMeta = body.title !== undefined || body.artist !== undefined;

    try {
      const res = await apiRequest(`/api/tracks/${encodeURIComponent(track.id)}/ytm-version`, {
        method: "POST",
        body,
      });
      await fetchCatalog(res.catalogVersion).catch(() => {});
      let msg = "Назву / виконавця треку оновлено!";
      if (payload.clearClip) {
        msg = "Окремий кліп скинуто до стандартного відео треку";
      } else if (isClipAction) {
        msg = "Кліп для треку збережено!";
      } else if (hasVersion && hasMeta) {
        msg = "Версію YTM та метадані треку оновлено!";
      } else if (hasVersion) {
        msg = "Версію треку в YouTube Music оновлено!";
      }
      showToast(msg, "ok");
      if (typeof onUpdated === "function") onUpdated(res.item);
      dlg.close("updated");
    } catch (err) {
      showToast(err.message || "Не вдалося зберегти зміни", "err");
    } finally {
      saving = false;
      saveMetaOnlyBtn.disabled = false;
      manualSubmitBtn.disabled = false;
    }
  };

  const togglePreview = (item, btnEl) => {
    const videoId = item.id;
    if (previewingId === videoId) {
      stopPreview();
      return;
    }
    stopPreview();
    previewingId = videoId;
    btnEl.replaceChildren(icon("stop", "sm"));
    btnEl.title = "Зупинити перегляд";
    btnEl.setAttribute("aria-label", "Зупинити перегляд");
    previewAudio.volume = store.audio.volume > 0 ? store.audio.volume : 0.8;
    setAudioDucking(duckToken, true, 0);

    if (targetMode === "clip") {
      clipPreviewCaption.textContent = item.title || videoId;
      clipPreviewBox.hidden = false;
      previewVideo.src = apiUrl(`/video/ytm/preview/${encodeURIComponent(videoId)}`);
      previewVideo.load();
    }

    previewAudio.src = apiUrl(`/audio/ytm/preview/${encodeURIComponent(videoId)}`);
    previewAudio.play().catch((err) => {
      if (previewingId !== videoId || err?.name === "AbortError") return;
      stopPreview();
      showToast("Не вдалося запустити передпрослуховування", "err");
    });
  };

  const runSearch = async () => {
    const q = queryInput.value.trim();
    if (!q) return;
    const seq = ++searchSeq;
    const modeAtReq = targetMode;
    stopPreview();
    listEl.replaceChildren(
      h("div", { class: "empty" }, icon("search"), h("p", null, "Пошук варіантів у YouTube Music…")),
    );
    try {
      const data = await apiRequest(
        `/api/ytm/search?q=${encodeURIComponent(q)}&filter=${currentFilter}&limit=10`,
      );
      if (seq !== searchSeq) return;
      const items = data?.items || [];
      if (!items.length) {
        listEl.replaceChildren(
          h(
            "div",
            { class: "empty" },
            icon(modeAtReq === "clip" ? "video" : "music"),
            h("p", null, "Варіантів не знайдено. Спробуйте змінити пошуковий запит або вставте URL вручну нижче."),
          ),
        );
        return;
      }

      const activeId = targetMode === "clip" ? track.ytmClipVideoId : track.ytmVideoId;

      listEl.replaceChildren(
        ...items.map((item) => {
          const isCurrent = Boolean(activeId && item.id === activeId);
          const ytmHref =
            item.url || (item.id ? `https://music.youtube.com/watch?v=${encodeURIComponent(item.id)}` : null);
          const previewBtn = h(
            "button",
            {
              type: "button",
              class: "btn icon-only sm",
              title: targetMode === "clip" ? "Переглянути кліп" : "Прослухати версію",
              "aria-label": targetMode === "clip" ? "Переглянути кліп" : "Прослухати версію",
              dataset: { previewBtn: item.id },
              onclick: (e) => togglePreview(item, e.currentTarget),
            },
            icon("play", "sm"),
          );

          const fillMetaBtn =
            targetMode === "audio"
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn subtle icon-only sm",
                    title: "Підставити назву й виконавця з цього варіанту",
                    "aria-label": "Підставити назву й виконавця",
                    onclick: () => fillMetadataFromCandidate(item),
                  },
                  icon("arrowDown", "sm"),
                )
              : null;

          const openLinkBtn = ytmHref
            ? h(
                "a",
                {
                  href: ytmHref,
                  target: "_blank",
                  rel: "noopener noreferrer",
                  class: "btn subtle icon-only sm",
                  title: "Відкрити на YouTube Music",
                  "aria-label": "Відкрити на YouTube Music",
                },
                icon("open", "sm"),
              )
            : null;

          const thumb = item.thumbnail
            ? h("img", { src: item.thumbnail, alt: "", class: "ytm-hit-thumb", loading: "lazy" })
            : h("div", { class: "thumb" }, icon(targetMode === "clip" ? "video" : "music"));

          return h(
            "div",
            { class: `choice-item${isCurrent ? " is-current" : ""}` },
            h(
              "div",
              { class: "choice-item-info" },
              thumb,
              h(
                "div",
                { class: "row-main" },
                h("strong", { title: item.title || track.title }, item.title || track.title),
                h(
                  "small",
                  null,
                  [item.artist, item.duration ? fmtDuration(item.duration) : ""].filter(Boolean).join(" · "),
                ),
              ),
            ),
            h(
              "div",
              { class: "row-actions choice-item-actions" },
              openLinkBtn,
              fillMetaBtn,
              previewBtn,
              h(
                "button",
                {
                  type: "button",
                  class: `btn sm ${isCurrent ? "" : "accent"}`,
                  disabled: isCurrent,
                  onclick: () =>
                    applyVersion(targetMode === "clip" ? { clipVideoId: item.id } : { videoId: item.id }),
                },
                isCurrent ? "Обрано" : targetMode === "clip" ? "Обрати кліп" : "Обрати",
              ),
            ),
          );
        }),
      );
    } catch (err) {
      if (seq !== searchSeq) return;
      listEl.replaceChildren(h("div", { class: "empty" }, h("p", null, err.message || "Помилка пошуку YTM")));
    }
  };

  const songsTab = h("button", { type: "button", "aria-selected": String(currentFilter === "songs") }, "Пісні");
  const videosTab = h("button", { type: "button", "aria-selected": String(currentFilter === "videos") }, "Відео");

  const setFilter = (nextFilter, shouldSearch = true) => {
    currentFilter = nextFilter;
    songsTab.setAttribute("aria-selected", String(currentFilter === "songs"));
    videosTab.setAttribute("aria-selected", String(currentFilter === "videos"));
    if (shouldSearch) runSearch();
  };

  songsTab.addEventListener("click", () => setFilter("songs", true));
  videosTab.addEventListener("click", () => setFilter("videos", true));

  const targetAudioBtn = h(
    "button",
    { type: "button", role: "tab", "aria-selected": String(targetMode === "audio") },
    icon("music", "sm"),
    "Версія треку (аудіо)",
  );
  const targetClipBtn = h(
    "button",
    { type: "button", role: "tab", "aria-selected": String(targetMode === "clip") },
    icon("video", "sm"),
    "Версія кліпу (відео)",
  );

  const syncTargetUI = (shouldSearch = false) => {
    targetAudioBtn.setAttribute("aria-selected", String(targetMode === "audio"));
    targetClipBtn.setAttribute("aria-selected", String(targetMode === "clip"));
    metaBox.hidden = targetMode === "clip";
    renderClipStatusBar();
    if (targetMode === "clip") {
      customUrlInput.value = track.ytmClipVideoId
        ? `https://www.youtube.com/watch?v=${track.ytmClipVideoId}`
        : "";
      customUrlInput.placeholder = "https://www.youtube.com/watch?v=... або ID кліпу";
      manualSubmitBtn.textContent = "Зберегти кліп";
    } else {
      customUrlInput.value = getTrackYtmUrl(track) || "";
      customUrlInput.placeholder = "https://music.youtube.com/watch?v=... або ID відео";
      manualSubmitBtn.textContent = "Зберегти URL";
    }
    if (shouldSearch) runSearch();
  };

  targetAudioBtn.addEventListener("click", () => {
    if (targetMode === "audio") return;
    targetMode = "audio";
    stopPreview();
    setFilter("songs", false);
    syncTargetUI(true);
  });
  targetClipBtn.addEventListener("click", () => {
    if (targetMode === "clip") return;
    targetMode = "clip";
    stopPreview();
    setFilter("videos", false);
    syncTargetUI(true);
  });

  const targetBar = h(
    "div",
    { class: "ytm-target-bar" },
    h("div", { class: "segmented", role: "tablist", "aria-label": "Що налаштувати" }, targetAudioBtn, targetClipBtn),
  );

  const searchForm = h(
    "form",
    {
      class: "inline-row",
      onsubmit: (e) => {
        e.preventDefault();
        runSearch();
      },
    },
    queryInput,
    h("div", { class: "segmented", role: "tablist" }, songsTab, videosTab),
    h("button", { type: "submit", class: "btn" }, icon("search", "sm"), "Шукати"),
  );

  const manualForm = h(
    "form",
    {
      class: "inline-row",
      style: { paddingTop: "12px", borderTop: "1px solid var(--divider)" },
      onsubmit: (e) => {
        e.preventDefault();
        const raw = customUrlInput.value.trim();
        if (!raw) return;
        applyVersion(targetMode === "clip" ? { clipUrl: raw } : { url: raw });
      },
    },
    customUrlInput,
    manualSubmitBtn,
  );

  const backupBox = createAudioBackups(track.id);

  syncTargetUI(false);

  dlg = openFluentDialog({
    title: `Версія YTM: ${track.title}`,
    subtitle: "Обирайте окремо аудіотрек для етеру та кліп для режиму «Кліп»",
    wide: true,
    body: [targetBar, clipStatusBar, searchForm, clipPreviewBox, listEl, metaBox, manualForm, backupBox],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, "Закрити"),
    ],
    onClose: () => {
      clearTimeout(flashTimer);
      stopPreview();
    },
  });

  runSearch();
}
