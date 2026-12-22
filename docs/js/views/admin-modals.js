/** Admin modal dialogs (Track form, 3-tab Bind dialog, Edit Anime, Edit Artist, Link Tracks, Rename File). */

import { fmtBytes, fmtDuration, h, icon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { getAllTracksFlat, store } from "../core/store.js";
import { apiRequest, fetchCatalog } from "../core/api.js";
import { getAnimeOriginalTitle } from "../core/catalog-logic.js";
import { mediaUrl } from "../core/config.js";
import { getAnimeTitleLang } from "../core/theme.js";
import { createAutocomplete } from "../components/autocomplete.js";
import { openFluentDialog } from "../components/dialog.js";
import { openYtmArtistModal } from "../components/ytm-artist-modal.js";
import { showToast } from "../components/toast.js";

function buildTrackFormControls({ animeId = "", track = null, prefillFile = null, onAnalyzed = null }) {
  const animes = store.catalog.animes || [];
  let selectedAnimeId = track?.animeId || animeId || (animes[0]?.id || "");
  const initialAnime = animes.find((a) => a.id === selectedAnimeId);

  const animeAc = createAutocomplete({
    required: true,
    value: initialAnime ? initialAnime.displayTitle || initialAnime.title : "",
    placeholder: "Оберіть аніме з каталогу…",
    getOptions: (q) => {
      const needle = q.trim().toLowerCase();
      return animes
        .filter(
          (a) =>
            !needle ||
            (a.titleUa && a.titleUa.toLowerCase().includes(needle)) ||
            a.title.toLowerCase().includes(needle) ||
            (a.titleJa && a.titleJa.toLowerCase().includes(needle)),
        )
        .map((a) => {
          const orig = getAnimeOriginalTitle(a, getAnimeTitleLang());
          return {
            label: a.titleUa || a.title,
            sublabel: a.titleUa && orig && orig !== a.titleUa ? orig : undefined,
            value: a.titleUa || a.title,
            animeId: a.id,
          };
        });
    },
    onSelect: (opt) => {
      selectedAnimeId = opt.animeId;
    },
  });

  const resolveAnimeId = () => {
    const val = animeAc.input.value.trim().toLowerCase();
    const matchName = (a) =>
      (a.titleUa || "").toLowerCase() === val ||
      a.title.toLowerCase() === val ||
      (a.titleJa || "").toLowerCase() === val;
    const exact = animes.find((a) => a.id === selectedAnimeId && matchName(a));
    if (exact) return exact.id;
    const byName = animes.find(matchName);
    return byName ? byName.id : selectedAnimeId;
  };

  const titleInput = h("input", {
    type: "text",
    class: "textbox",
    required: true,
    maxlength: 255,
    value: track?.title || (prefillFile ? prefillFile.originalName.replace(/\.[^.]+$/, "") : ""),
    placeholder: "Назва треку",
  });

  const primaryArtistVal = track?.artists?.[0] || "";
  const extraArtistsVal = (track?.artists || []).slice(1).join(", ");

  const artistAc = createAutocomplete({
    value: primaryArtistVal,
    placeholder: "Основний виконавець",
    getOptions: (q) => {
      const needle = q.trim().toLowerCase();
      return (store.catalog.artists || [])
        .filter(
          (a) =>
            !needle ||
            a.name.toLowerCase().includes(needle) ||
            (a.alias && a.alias.toLowerCase().includes(needle)),
        )
        .map((a) => ({
          label: a.alias ? `${a.name} (${a.alias})` : a.name,
          value: a.name,
        }));
    },
  });

  const extraArtistsInput = h("input", {
    type: "text",
    class: "textbox",
    value: extraArtistsVal,
    placeholder: "Через кому: Artist 2, Artist 3",
  });

  const typeSelect = h(
    "select",
    { class: "select" },
    h("option", { value: "" }, "Без типу"),
    h("option", { value: "OP" }, "Opening (OP)"),
    h("option", { value: "ED" }, "Ending (ED)"),
    h("option", { value: "OST" }, "OST / Insert"),
  );
  typeSelect.value = track?.type || "";

  const typeNumInput = h("input", {
    type: "number",
    class: "textbox",
    min: "1",
    value: track?.typeNumber ?? "",
    placeholder: "Напр. 1, 2",
  });
  const episodeInput = h("input", {
    type: "number",
    class: "textbox",
    min: "1",
    value: track?.episode ?? "",
    placeholder: "Номер епізоду",
  });
  const partInput = h("input", {
    type: "number",
    class: "textbox",
    min: "1",
    value: track?.part ?? "",
    placeholder: "Напр. 3",
  });
  const partLabelInput = h("input", {
    type: "text",
    class: "textbox",
    maxlength: 200,
    value: track?.partLabel || "",
    placeholder: "Напр. Stardust Crusaders",
  });
  const albumInput = h("input", {
    type: "text",
    class: "textbox",
    maxlength: 200,
    value: track?.album || "",
    placeholder: "Назва альбому / підкатегорії",
  });
  const ytmInput = h("input", {
    type: "url",
    class: "textbox",
    maxlength: 500,
    value: track?.links?.youtubeMusic || "",
    placeholder: "https://music.youtube.com/watch?v=...",
  });
  const spInput = h("input", {
    type: "url",
    class: "textbox",
    maxlength: 500,
    value: track?.links?.spotify || "",
    placeholder: "https://open.spotify.com/track/...",
  });

  const syncConditionalFields = () => {
    const tv = typeSelect.value;
    typeNumInput.disabled = !(tv === "OP" || tv === "ED");
    if (typeNumInput.disabled) typeNumInput.value = "";
    episodeInput.disabled = tv !== "OST";
    if (episodeInput.disabled) episodeInput.value = "";
  };
  typeSelect.addEventListener("change", syncConditionalFields);
  syncConditionalFields();

  let baseMood = track?.mood || null;
  const moodSelect = h(
    "select",
    { class: "select" },
    h("option", { value: "" }, "Авто (не задано)"),
    h("option", { value: "calm" }, "Спокійний (calm)"),
    h("option", { value: "balanced" }, "Помірний (balanced)"),
    h("option", { value: "energetic" }, "Енергійний (energetic)"),
    h("option", { value: "intense" }, "Хардкор (intense)"),
  );
  moodSelect.value = baseMood || "";
  const moodHint = h(
    "span",
    { class: "field-hint" },
    track?.energy != null
      ? `Енергія: ${Math.round(track.energy * 100)}%${track.bpm ? ` · ~${Math.round(track.bpm)} BPM` : ""}${track.moodLocked ? " · зафіксовано вручну" : ""}`
      : "Ручний вибір фіксує настрій (автоаналіз не перезапише).",
  );
  const analyzeBtn = track?.id
    ? h(
        "button",
        {
          type: "button",
          class: "btn sm",
          onclick: async () => {
            analyzeBtn.disabled = true;
            analyzeBtn.textContent = "Аналіз…";
            try {
              const res = await apiRequest(`/api/tracks/${encodeURIComponent(track.id)}/analyze-mood`, {
                method: "POST",
              });
              if (res?.mood) {
                baseMood = res.mood;
                moodSelect.value = res.mood;
                moodHint.textContent = `Оновлено: енергія ${Math.round((res.energy || 0) * 100)}%${res.bpm ? ` · ~${Math.round(res.bpm)} BPM` : ""}`;
              }
              await fetchCatalog();
              if (typeof onAnalyzed === "function") onAnalyzed();
              showToast("Настрій треку визначено!", "ok");
            } catch (err) {
              showToast(err.message || "Не вдалося проаналізувати трек", "err");
            } finally {
              analyzeBtn.disabled = false;
              analyzeBtn.textContent = "Проаналізувати аудіо";
            }
          },
        },
        "Проаналізувати аудіо",
      )
    : null;

  const formEl = h(
    "div",
    { class: "form-grid" },
    prefillFile
      ? h(
          "div",
          { class: "span-2 badge success", style: { justifySelf: "start" } },
          `Файл для прив'язки: ${prefillFile.filename}`,
        )
      : null,
    h("div", { class: "field span-2" }, h("label", { class: "req" }, "Аніме"), animeAc.wrap),
    h("div", { class: "field span-2" }, h("label", { class: "req" }, "Назва треку"), titleInput),
    h("div", { class: "field" }, h("label", null, "Основний виконавець"), artistAc.wrap),
    h("div", { class: "field" }, h("label", null, "Додаткові виконавці (через кому)"), extraArtistsInput),
    h("div", { class: "field" }, h("label", null, "Тип"), typeSelect),
    h("div", { class: "field" }, h("label", null, "Номер OP / ED"), typeNumInput),
    h("div", { class: "field" }, h("label", null, "Епізод (для OST)"), episodeInput),
    h("div", { class: "field" }, h("label", null, "Частина / Сезон (число)"), partInput),
    h("div", { class: "field" }, h("label", null, "Підпис частини"), partLabelInput),
    h("div", { class: "field" }, h("label", null, "Альбом"), albumInput),
    h(
      "div",
      { class: "field span-2" },
      h("label", null, "Настрій треку (для Нічного етеру)"),
      h("div", { class: "inline-row" }, moodSelect, analyzeBtn),
      moodHint,
    ),
    h("div", { class: "field span-2" }, h("label", null, "YouTube Music URL"), ytmInput),
    h("div", { class: "field span-2" }, h("label", null, "Spotify URL"), spInput),
  );

  const getPayload = () => {
    const aid = resolveAnimeId();
    if (!aid) throw new Error("Оберіть існуюче аніме з каталогу");
    if (!titleInput.value.trim()) throw new Error("Вкажіть назву треку");
    const payload = {
      animeId: aid,
      title: titleInput.value.trim(),
      artist: artistAc.input.value.trim() || null,
      extraArtists: extraArtistsInput.value.trim() || null,
      type: typeSelect.value || null,
      typeNumber: typeNumInput.value ? Number(typeNumInput.value) : null,
      episode: episodeInput.value ? Number(episodeInput.value) : null,
      part: partInput.value ? Number(partInput.value) : null,
      partLabel: partLabelInput.value.trim() || null,
      album: albumInput.value.trim() || null,
      linkYoutubeMusic: ytmInput.value.trim() || null,
      linkSpotify: spInput.value.trim() || null,
      audioFileId: prefillFile?.id || null,
    };
    const nextMood = moodSelect.value || null;
    if (nextMood !== baseMood) {
      payload.mood = nextMood;
      payload.moodLocked = Boolean(nextMood);
    }
    return payload;
  };

  return { formEl, getPayload };
}

export function openTrackFormModal({ animeId = "", track = null, prefillFile = null, onSaved = null }) {
  const { formEl, getPayload } = buildTrackFormControls({ animeId, track, prefillFile, onAnalyzed: onSaved });
  let dlg;

  const save = async () => {
    let payload;
    try {
      payload = getPayload();
    } catch (err) {
      showToast(err.message, "err");
      return;
    }
    try {
      if (track) {
        await apiRequest(`/api/tracks/${encodeURIComponent(track.id)}`, {
          method: "PUT",
          body: payload,
        });
        showToast("Трек оновлено!", "ok");
      } else {
        await apiRequest(`/api/animes/${encodeURIComponent(payload.animeId)}/tracks`, {
          method: "POST",
          body: payload,
        });
        showToast("Трек додано!", "ok");
      }
      await fetchCatalog();
      if (typeof onSaved === "function") onSaved();
      dlg.close("saved");
    } catch (err) {
      showToast(err.message || "Помилка збереження треку", "err");
    }
  };

  dlg = openFluentDialog({
    title: track ? `Редагувати трек: ${track.title}` : "Додати трек",
    wide: true,
    body: [formEl],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      h("button", { type: "button", class: "btn accent", onclick: save }, t.common.save),
    ],
  });
}

/** 3-tab Bind / Add Track dialog. */
export function openBindDialog({
  mode = "from-file",
  file = null,
  track = null,
  animeId = "",
  unboundFiles = [],
  onDone = null,
}) {
  let activeTab = mode === "from-track" ? "pick-file" : "new-track";
  const contentBox = h("div", { style: { display: "grid", gap: "12px" } });
  const tabsBox = h("div", { class: "selector-bar", role: "tablist" });
  const footerSaveBtn = h("button", { type: "button", class: "btn accent" }, "Зберегти");
  let dlg;
  let newTrackHelper = null;

  const renderTabContent = () => {
    const tabDefs = [
      { key: "new-track", label: "Новий трек", visible: mode === "from-file" },
      { key: "pick-track", label: "Вибрати трек", visible: mode === "from-file" },
      { key: "pick-file", label: "Вибрати файл", visible: mode === "from-track" },
    ].filter((x) => x.visible);

    tabsBox.replaceChildren(
      ...tabDefs.map((tb) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(activeTab === tb.key),
            onclick: () => {
              activeTab = tb.key;
              renderTabContent();
            },
          },
          tb.label,
        ),
      ),
    );

    if (activeTab === "new-track") {
      footerSaveBtn.hidden = false;
      newTrackHelper = buildTrackFormControls({ animeId, prefillFile: file });
      contentBox.replaceChildren(newTrackHelper.formEl);
      return;
    }

    footerSaveBtn.hidden = true;

    if (activeTab === "pick-track") {
      const candidates = getAllTracksFlat().filter(
        (tr) => !tr.audioFileId && (!animeId || tr.animeId === animeId),
      );
      const searchIn = h("input", {
        type: "search",
        class: "textbox",
        placeholder: "Пошук треку без файлу…",
      });
      const list = h("div", { class: "choice-list" });
      const draw = () => {
        const q = searchIn.value.trim().toLowerCase();
        const filtered = candidates.filter(
          (tr) =>
            !q ||
            tr.title.toLowerCase().includes(q) ||
            tr.animeTitle.toLowerCase().includes(q) ||
            tr.artistDisplay.toLowerCase().includes(q),
        );
        if (!filtered.length) {
          list.replaceChildren(h("div", { class: "empty" }, h("p", null, "Немає доступних треків без файлу")));
          return;
        }
        list.replaceChildren(
          ...filtered.map((tr) =>
            h(
              "div",
              { class: "choice-item" },
              h(
                "div",
                { class: "row-main" },
                h("strong", null, tr.title),
                h("small", null, `${tr.artistDisplay} · ${tr.animeTitle}`),
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm accent",
                  onclick: async () => {
                    try {
                      await apiRequest(`/api/tracks/${encodeURIComponent(tr.id)}/bind-file`, {
                        method: "POST",
                        body: { fileId: file.id },
                      });
                      showToast("Файл прив'язано до треку!", "ok");
                      await fetchCatalog();
                      if (typeof onDone === "function") onDone();
                      dlg.close("bound");
                    } catch (err) {
                      showToast(err.message, "err");
                    }
                  },
                },
                "Прив'язати",
              ),
            ),
          ),
        );
      };
      searchIn.addEventListener("input", draw);
      draw();
      contentBox.replaceChildren(searchIn, list);
      return;
    }

    if (activeTab === "pick-file") {
      if (!unboundFiles.length) {
        contentBox.replaceChildren(
          h(
            "div",
            { class: "empty" },
            h("p", null, "Немає неприв'язаних файлів у бібліотеці. Завантажте файл у вкладці «Неприв'язані»."),
          ),
        );
        return;
      }
      contentBox.replaceChildren(
        h(
          "div",
          { class: "choice-list" },
          ...unboundFiles.map((f) =>
            h(
              "div",
              { class: "choice-item" },
              h(
                "div",
                { class: "row-main" },
                h("strong", null, f.filename),
                h("small", null, `${fmtDuration(f.duration)} · ${fmtBytes(f.size)}`),
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm accent",
                  onclick: async () => {
                    try {
                      await apiRequest(`/api/tracks/${encodeURIComponent(track.id)}/bind-file`, {
                        method: "POST",
                        body: { fileId: f.id },
                      });
                      showToast("Файл прив'язано до треку!", "ok");
                      await fetchCatalog();
                      if (typeof onDone === "function") onDone();
                      dlg.close("bound");
                    } catch (err) {
                      showToast(err.message, "err");
                    }
                  },
                },
                "Прив'язати",
              ),
            ),
          ),
        ),
      );
    }
  };

  footerSaveBtn.addEventListener("click", async () => {
    if (!newTrackHelper) return;
    let payload;
    try {
      payload = newTrackHelper.getPayload();
    } catch (err) {
      showToast(err.message, "err");
      return;
    }
    try {
      await apiRequest(`/api/animes/${encodeURIComponent(payload.animeId)}/tracks`, {
        method: "POST",
        body: payload,
      });
      showToast("Трек створено та прив'язано!", "ok");
      await fetchCatalog();
      if (typeof onDone === "function") onDone();
      dlg.close("saved");
    } catch (err) {
      showToast(err.message, "err");
    }
  });

  renderTabContent();
  dlg = openFluentDialog({
    title: mode === "from-track" ? `Прив'язати файл: ${track.title}` : `Прив'язати файл: ${file.filename}`,
    wide: true,
    body: [tabsBox, contentBox],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.close),
      footerSaveBtn,
    ],
  });
}

function createImageFieldWithPreview({ label, initialUrl = "", urlPlaceholder = "", previewClass = "modal-poster-preview" }) {
  const urlInput = h("input", {
    type: "text",
    class: "textbox",
    value: initialUrl || "",
    placeholder: urlPlaceholder,
  });
  const fileInput = h("input", { type: "file", accept: "image/*" });
  const previewImg = h("img", {
    src: mediaUrl(initialUrl || ""),
    alt: "",
    class: previewClass,
    style: { display: initialUrl ? "block" : "none" },
  });

  const setUrl = (nextUrl) => {
    urlInput.value = nextUrl || "";
    if (nextUrl) {
      previewImg.src = mediaUrl(nextUrl);
      previewImg.style.display = "block";
    } else {
      previewImg.style.display = "none";
    }
  };

  urlInput.addEventListener("input", () => {
    const val = urlInput.value.trim();
    if (val) {
      previewImg.src = mediaUrl(val);
      previewImg.style.display = "block";
    } else {
      previewImg.style.display = "none";
    }
  });
  fileInput.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (f) {
      previewImg.src = URL.createObjectURL(f);
      previewImg.style.display = "block";
    }
  });

  return { label, urlInput, fileInput, previewImg, setUrl };
}

export function openEditAnimeModal(anime, onSaved = null) {
  const titleInput = h("input", { type: "text", class: "textbox", required: true, value: anime.title || "" });
  const titleJaInput = h("input", { type: "text", class: "textbox", value: anime.titleJa || "", placeholder: "Напр. Sousou no Frieren" });
  const titleUaInput = h("input", { type: "text", class: "textbox", value: anime.titleUa || "" });
  const posterCtl = createImageFieldWithPreview({
    label: "Постер",
    initialUrl: anime.poster || "",
    urlPlaceholder: "URL постера або завантажте нижче",
    previewClass: "modal-poster-preview",
  });

  const yearInput = h("input", { type: "number", class: "textbox", min: "1900", max: "2100", value: anime.year ?? "", placeholder: "2024" });
  const seasonSelect = h(
    "select",
    { class: "select" },
    h("option", { value: "" }, "—"),
    h("option", { value: "winter" }, "Зима"),
    h("option", { value: "spring" }, "Весна"),
    h("option", { value: "summer" }, "Літо"),
    h("option", { value: "fall" }, "Осінь"),
  );
  seasonSelect.value = anime.season || "";

  const mediaTypeSelect = h(
    "select",
    { class: "select" },
    h("option", { value: "" }, "—"),
    h("option", { value: "tv" }, "TV"),
    h("option", { value: "tv_short" }, "TV Short"),
    h("option", { value: "movie" }, "Фільм"),
    h("option", { value: "ova" }, "OVA"),
    h("option", { value: "ona" }, "ONA"),
    h("option", { value: "special" }, "Спешл"),
    h("option", { value: "music" }, "Музика"),
  );
  mediaTypeSelect.value = anime.mediaType || "";

  const statusSelect = h(
    "select",
    { class: "select" },
    h("option", { value: "" }, "—"),
    h("option", { value: "finished" }, "Завершено"),
    h("option", { value: "ongoing" }, "Виходить"),
    h("option", { value: "announced" }, "Анонс"),
  );
  statusSelect.value = anime.status || "";

  const episodesInput = h("input", { type: "number", class: "textbox", min: "1", value: anime.episodes ?? "", placeholder: "12" });
  const scoreInput = h("input", { type: "number", class: "textbox", min: "0", max: "10", step: "0.01", value: anime.score ?? "", placeholder: "8.5" });
  const studioInput = h("input", { type: "text", class: "textbox", maxlength: 200, value: anime.studio || "", placeholder: "Напр. Madhouse" });
  const genresInput = h("input", {
    type: "text",
    class: "textbox",
    value: Array.isArray(anime.genres) ? anime.genres.join(", ") : "",
    placeholder: "Через кому: Пригоди, Драма, Фентезі",
  });

  const syncMetaBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle sm",
      onclick: async () => {
        syncMetaBtn.disabled = true;
        try {
          const res = await apiRequest(`/api/animes/${encodeURIComponent(anime.id)}/sync-metadata`, {
            method: "POST",
          });
          const item = res?.item;
          if (item) {
            if (item.titleJa && !titleJaInput.value.trim()) titleJaInput.value = item.titleJa;
            if (item.titleUa && !titleUaInput.value.trim()) titleUaInput.value = item.titleUa;
            if (item.poster) posterCtl.setUrl(item.poster);
            yearInput.value = item.year ?? "";
            seasonSelect.value = item.season || "";
            mediaTypeSelect.value = item.mediaType || "";
            statusSelect.value = item.status || "";
            episodesInput.value = item.episodes ?? "";
            scoreInput.value = item.score ?? "";
            studioInput.value = item.studio || "";
            genresInput.value = Array.isArray(item.genres) ? item.genres.join(", ") : "";
          }
          await fetchCatalog();
          if (typeof onSaved === "function") onSaved();
          showToast(
            res?.updated ? "Метадані підтягнуто з Hikka / AniList!" : "Нових даних не знайдено",
            res?.updated ? "ok" : "info",
          );
        } catch (err) {
          showToast(err.message || "Не вдалося синхронізувати метадані", "err");
        } finally {
          syncMetaBtn.disabled = false;
        }
      },
    },
    icon("sync", "sm"),
    "Підтягнути з Hikka / AniList",
  );

  let dlg;
  const save = async () => {
    if (!titleInput.value.trim()) {
      showToast("Назва аніме обов'язкова", "err");
      return;
    }
    try {
      const pf = posterCtl.fileInput.files?.[0];
      if (pf) {
        const fd = new FormData();
        fd.append("title", titleInput.value.trim());
        fd.append("titleJa", titleJaInput.value.trim());
        fd.append("titleUa", titleUaInput.value.trim());
        fd.append("posterFile", pf);
        fd.append("year", yearInput.value.trim());
        fd.append("season", seasonSelect.value);
        fd.append("mediaType", mediaTypeSelect.value);
        fd.append("status", statusSelect.value);
        fd.append("episodes", episodesInput.value.trim());
        fd.append("score", scoreInput.value.trim());
        fd.append("studio", studioInput.value.trim());
        fd.append("genres", genresInput.value.trim());
        await apiRequest(`/api/animes/${encodeURIComponent(anime.id)}`, { method: "PUT", body: fd });
      } else {
        await apiRequest(`/api/animes/${encodeURIComponent(anime.id)}`, {
          method: "PUT",
          body: {
            title: titleInput.value.trim(),
            titleJa: titleJaInput.value.trim() || null,
            titleUa: titleUaInput.value.trim() || null,
            poster: posterCtl.urlInput.value.trim() || null,
            year: yearInput.value.trim() ? Number(yearInput.value) : null,
            season: seasonSelect.value || null,
            mediaType: mediaTypeSelect.value || null,
            status: statusSelect.value || null,
            episodes: episodesInput.value.trim() ? Number(episodesInput.value) : null,
            score: scoreInput.value.trim() ? Number(scoreInput.value) : null,
            studio: studioInput.value.trim() || null,
            genres: genresInput.value.trim(),
          },
        });
      }
      showToast("Аніме оновлено!", "ok");
      await fetchCatalog();
      if (typeof onSaved === "function") onSaved();
      dlg.close();
    } catch (err) {
      showToast(err.message, "err");
    }
  };

  dlg = openFluentDialog({
    title: "Редагувати аніме",
    wide: true,
    body: [
      h(
        "div",
        { class: "form-grid" },
        h("div", { class: "span-2", style: { display: "flex", justifyContent: "flex-end" } }, syncMetaBtn),
        h("div", { class: "field" }, h("label", { class: "req" }, "Назва англійською (EN)"), titleInput),
        h("div", { class: "field" }, h("label", null, "Назва японською (Romaji)"), titleJaInput),
        h("div", { class: "field span-2" }, h("label", null, "Назва українською"), titleUaInput),
        h("div", { class: "field" }, h("label", null, "Постер (URL)"), posterCtl.urlInput),
        h("div", { class: "field" }, h("label", null, "Завантажити постер"), posterCtl.fileInput),
        h("div", { class: "span-2" }, posterCtl.previewImg),
        h("div", { class: "field" }, h("label", null, "Рік"), yearInput),
        h("div", { class: "field" }, h("label", null, "Сезон"), seasonSelect),
        h("div", { class: "field" }, h("label", null, "Формат"), mediaTypeSelect),
        h("div", { class: "field" }, h("label", null, "Статус"), statusSelect),
        h("div", { class: "field" }, h("label", null, "Епізодів"), episodesInput),
        h("div", { class: "field" }, h("label", null, "Оцінка (0–10)"), scoreInput),
        h("div", { class: "field span-2" }, h("label", null, "Студія"), studioInput),
        h("div", { class: "field span-2" }, h("label", null, "Жанри (через кому)"), genresInput),
      ),
    ],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      h("button", { type: "button", class: "btn accent", onclick: save }, t.common.save),
    ],
  });
}

export function openEditArtistModal(artist, onSaved = null) {
  const nameInput = h("input", { type: "text", class: "textbox", required: true, value: artist.name || "" });
  const aliasInput = h("input", { type: "text", class: "textbox", value: artist.alias || "" });
  const photoCtl = createImageFieldWithPreview({
    label: "Фото",
    initialUrl: artist.photo || "",
    urlPlaceholder: "URL фото або завантажте нижче",
    previewClass: "modal-avatar-preview",
  });
  const bannerCtl = createImageFieldWithPreview({
    label: "Банер (фон)",
    initialUrl: artist.banner || "",
    urlPlaceholder: "URL банера виконавця або завантажте нижче",
    previewClass: "modal-banner-preview",
  });
  const bioInput = h("textarea", {
    class: "textbox modal-textarea",
    rows: "4",
    maxlength: 3000,
    placeholder: "Біографія виконавця…",
  });
  bioInput.value = artist.bio || "";
  const subscribersInput = h("input", {
    type: "text",
    class: "textbox",
    maxlength: 40,
    value: artist.subscribers || "",
    placeholder: "Напр. 7.5M",
  });
  const ytmUrlInput = h("input", {
    type: "url",
    class: "textbox",
    maxlength: 500,
    value: artist.links?.youtubeMusic || "",
    placeholder: "https://music.youtube.com/channel/...",
  });
  const spotifyUrlInput = h("input", {
    type: "url",
    class: "textbox",
    maxlength: 500,
    value: artist.links?.spotify || "",
    placeholder: "https://open.spotify.com/artist/...",
  });

  const syncMetaBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle sm",
      onclick: async () => {
        syncMetaBtn.disabled = true;
        try {
          const res = await apiRequest(`/api/artists/${encodeURIComponent(artist.id)}/sync-metadata`, {
            method: "POST",
          });
          const item = res?.item;
          if (item) {
            if (item.photo) photoCtl.setUrl(item.photo);
            if (item.banner) bannerCtl.setUrl(item.banner);
            if (item.bio) bioInput.value = item.bio;
            if (item.subscribers) subscribersInput.value = item.subscribers;
            if (item.links?.youtubeMusic) ytmUrlInput.value = item.links.youtubeMusic;
            if (item.links?.spotify) spotifyUrlInput.value = item.links.spotify;
          }
          await fetchCatalog();
          if (typeof onSaved === "function") onSaved();
          showToast(
            res?.updated ? "Фото, банер і біографію підтягнуто з YTM / Hikka!" : "Нових даних не знайдено",
            res?.updated ? "ok" : "info",
          );
        } catch (err) {
          showToast(err.message || "Не вдалося синхронізувати дані виконавця", "err");
        } finally {
          syncMetaBtn.disabled = false;
        }
      },
    },
    icon("sync", "sm"),
    "Підтягнути з YTM / Hikka",
  );

  const replaceYtmBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle sm",
      title: "Обрати інший канал YouTube Music і замінити метадані виконавця",
      onclick: () =>
        openYtmArtistModal(artist, {
          onUpdated: (item) => {
            if (item) {
              photoCtl.setUrl(item.photo || "");
              bannerCtl.setUrl(item.banner || "");
              bioInput.value = item.bio || "";
              subscribersInput.value = item.subscribers || "";
              ytmUrlInput.value = item.links?.youtubeMusic || "";
              if (item.links?.spotify) spotifyUrlInput.value = item.links.spotify;
              artist = item;
            }
            if (typeof onSaved === "function") onSaved();
          },
        }),
    },
    icon("ytm", "sm"),
    "Замінити канал YTM",
  );

  let dlg;
  const save = async () => {
    if (!nameInput.value.trim()) {
      showToast("Ім'я виконавця обов'язкове", "err");
      return;
    }
    try {
      const pf = photoCtl.fileInput.files?.[0];
      const bf = bannerCtl.fileInput.files?.[0];
      if (pf || bf) {
        const fd = new FormData();
        fd.append("name", nameInput.value.trim());
        fd.append("alias", aliasInput.value.trim());
        if (pf) fd.append("photoFile", pf);
        else fd.append("photo", photoCtl.urlInput.value.trim());
        if (bf) fd.append("bannerFile", bf);
        else fd.append("banner", bannerCtl.urlInput.value.trim());
        fd.append("bio", bioInput.value.trim());
        fd.append("subscribers", subscribersInput.value.trim());
        fd.append("linkYoutubeMusic", ytmUrlInput.value.trim());
        fd.append("linkSpotify", spotifyUrlInput.value.trim());
        await apiRequest(`/api/artists/${encodeURIComponent(artist.id)}`, { method: "PUT", body: fd });
      } else {
        await apiRequest(`/api/artists/${encodeURIComponent(artist.id)}`, {
          method: "PUT",
          body: {
            name: nameInput.value.trim(),
            alias: aliasInput.value.trim() || null,
            photo: photoCtl.urlInput.value.trim() || null,
            banner: bannerCtl.urlInput.value.trim() || null,
            bio: bioInput.value.trim() || null,
            subscribers: subscribersInput.value.trim() || null,
            linkYoutubeMusic: ytmUrlInput.value.trim() || null,
            linkSpotify: spotifyUrlInput.value.trim() || null,
          },
        });
      }
      showToast("Виконавця оновлено!", "ok");
      await fetchCatalog();
      if (typeof onSaved === "function") onSaved();
      dlg.close();
    } catch (err) {
      showToast(err.message, "err");
    }
  };

  dlg = openFluentDialog({
    title: "Редагувати виконавця",
    wide: true,
    body: [
      h(
        "div",
        { class: "form-grid" },
        h(
          "div",
          { class: "span-2", style: { display: "flex", justifyContent: "flex-end", gap: "8px", flexWrap: "wrap" } },
          replaceYtmBtn,
          syncMetaBtn,
        ),
        h("div", { class: "field" }, h("label", { class: "req" }, "Ім'я"), nameInput),
        h("div", { class: "field" }, h("label", null, "Псевдонім"), aliasInput),
        h("div", { class: "field" }, h("label", null, "Фото (URL)"), photoCtl.urlInput),
        h("div", { class: "field" }, h("label", null, "Завантажити фото"), photoCtl.fileInput),
        h("div", { class: "span-2" }, photoCtl.previewImg),
        h("div", { class: "field" }, h("label", null, "Банер (URL)"), bannerCtl.urlInput),
        h("div", { class: "field" }, h("label", null, "Завантажити банер"), bannerCtl.fileInput),
        h("div", { class: "span-2" }, bannerCtl.previewImg),
        h("div", { class: "field span-2" }, h("label", null, "Біографія"), bioInput),
        h("div", { class: "field" }, h("label", null, "Підписників YTM"), subscribersInput),
        h("div", { class: "field" }, h("label", null, "YouTube Music (URL)"), ytmUrlInput),
        h("div", { class: "field span-2" }, h("label", null, "Spotify (URL)"), spotifyUrlInput),
      ),
    ],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      h("button", { type: "button", class: "btn accent", onclick: save }, t.common.save),
    ],
  });
}

export function openLinkTracksModal(artist, onSaved = null) {
  const searchIn = h("input", {
    type: "search",
    class: "textbox",
    placeholder: "Пошук за назвою треку, аніме або виконавцем…",
    autofocus: true,
  });
  const list = h("div", { class: "choice-list" });
  const linkedSet = new Set(artist.trackIds || []);

  const draw = () => {
    const q = searchIn.value.trim().toLowerCase();
    const tracks = getAllTracksFlat().filter(
      (tr) =>
        !q ||
        tr.title.toLowerCase().includes(q) ||
        tr.animeTitle.toLowerCase().includes(q) ||
        tr.artistDisplay.toLowerCase().includes(q),
    );
    if (!tracks.length) {
      list.replaceChildren(h("div", { class: "empty" }, h("p", null, "Треків не знайдено")));
      return;
    }
    list.replaceChildren(
      ...tracks.slice(0, 60).map((tr) => {
        const isLinked = linkedSet.has(tr.id) || (tr.artistIds || []).includes(artist.id);
        return h(
          "div",
          { class: "choice-item" },
          h(
            "div",
            { class: "row-main" },
            h("strong", null, tr.title),
            h("small", null, `${tr.animeTitle} · ${tr.artistDisplay}`),
          ),
          h(
            "button",
            {
              type: "button",
              class: `btn sm ${isLinked ? "" : "accent"}`,
              disabled: isLinked,
              onclick: async () => {
                try {
                  await apiRequest(`/api/artists/${encodeURIComponent(artist.id)}/link-track`, {
                    method: "POST",
                    body: { trackId: tr.id },
                  });
                  linkedSet.add(tr.id);
                  showToast("Виконавця прив'язано до треку", "ok");
                  await fetchCatalog();
                  draw();
                  if (typeof onSaved === "function") onSaved();
                } catch (err) {
                  showToast(err.message, "err");
                }
              },
            },
            isLinked ? "Вже прив'язано" : "Прив'язати",
          ),
        );
      }),
    );
  };

  searchIn.addEventListener("input", draw);
  draw();

  const dlg = openFluentDialog({
    title: `Прив'язати треки: ${artist.alias || artist.name}`,
    wide: true,
    body: [searchIn, list],
    footer: [h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.close)],
  });
}

export const TRACK_BAN_REASON_PRESETS = [
  "Трек містить російську мову",
  "Порушення правил платформи",
  "Неприйнятний контент",
  "Некоректний або пошкоджений аудіофайл",
];

export function openBanTrackModal(track, { onSaved = null } = {}) {
  const alreadyBanned = Boolean(track?.isBanned);
  const reasonInput = h("input", {
    type: "text",
    class: "textbox",
    maxlength: 200,
    placeholder: "Вкажіть причину блокування (необов'язково)…",
    value: track?.bannedReason || "",
    autofocus: true,
  });

  const presetButtons = TRACK_BAN_REASON_PRESETS.map((preset) =>
    h(
      "button",
      {
        type: "button",
        class: `btn subtle sm ban-reason-preset${reasonInput.value === preset ? " is-active" : ""}`,
        onclick: () => {
          reasonInput.value = preset;
          reasonInput.focus();
          syncPresetHighlight();
        },
      },
      preset,
    ),
  );

  const syncPresetHighlight = () => {
    const val = reasonInput.value.trim();
    presetButtons.forEach((btn, idx) => {
      btn.classList.toggle("is-active", val === TRACK_BAN_REASON_PRESETS[idx]);
    });
  };
  reasonInput.addEventListener("input", syncPresetHighlight);

  let dlg;
  let busy = false;

  const submitBan = async (e) => {
    e?.preventDefault();
    if (busy) return;
    busy = true;
    try {
      await apiRequest(`/api/tracks/${encodeURIComponent(track.id)}/ban`, {
        method: "POST",
        body: { reason: reasonInput.value.trim() || null },
      });
      showToast(alreadyBanned ? "Причину блокування оновлено" : `Трек «${track.title}» заблоковано`, "ok");
      await fetchCatalog();
      if (typeof onSaved === "function") onSaved();
      dlg.close();
    } catch (err) {
      showToast(err.message || "Не вдалося заблокувати трек", "err");
    } finally {
      busy = false;
    }
  };

  const submitUnban = async () => {
    if (busy) return;
    busy = true;
    try {
      await apiRequest(`/api/tracks/${encodeURIComponent(track.id)}/ban`, {
        method: "DELETE",
      });
      showToast(`Трек «${track.title}» розблоковано`, "ok");
      await fetchCatalog();
      if (typeof onSaved === "function") onSaved();
      dlg.close();
    } catch (err) {
      showToast(err.message || "Не вдалося розблокувати трек", "err");
    } finally {
      busy = false;
    }
  };

  const footerBtns = [
    h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
  ];
  if (alreadyBanned) {
    footerBtns.push(
      h("button", { type: "button", class: "btn", onclick: submitUnban }, "Розблокувати"),
    );
  }
  footerBtns.push(
    h(
      "button",
      { type: "button", class: "btn danger", onclick: submitBan },
      icon("ban", "sm"),
      alreadyBanned ? "Оновити причину" : "Заблокувати",
    ),
  );

  dlg = openFluentDialog({
    title: alreadyBanned ? "Заблокований трек" : "Заблокувати трек",
    subtitle: `${track.title}${track.artistDisplay ? ` — ${track.artistDisplay}` : ""}`,
    body: [
      h(
        "form",
        { onsubmit: submitBan, class: "ban-track-form" },
        h(
          "p",
          { class: "t-caption text-2" },
          "Трек залишиться видимим у каталозі, але користувачі не зможуть його замовляти, слухати прев'ю або додавати в улюблені й плейлисти.",
        ),
        h(
          "div",
          { class: "field" },
          h("label", null, "Швидкий вибір причини"),
          h("div", { class: "ban-reason-presets" }, ...presetButtons),
        ),
        h(
          "div",
          { class: "field" },
          h("label", null, "Причина блокування"),
          reasonInput,
        ),
      ),
    ],
    footer: footerBtns,
  });
}

export function openRenameFileModal(file, onSaved = null) {
  const stem = file.filename.replace(/\.[^.]+$/, "");
  const ext = file.filename.slice(stem.length);
  const newNameInput = h("input", {
    type: "text",
    class: "textbox",
    value: stem,
    required: true,
    autofocus: true,
  });

  let dlg;
  const save = async (e) => {
    e?.preventDefault();
    if (!newNameInput.value.trim()) return;
    try {
      await apiRequest(`/api/files/${encodeURIComponent(file.id)}/rename`, {
        method: "POST",
        body: { newName: newNameInput.value.trim() },
      });
      showToast("Файл перейменовано!", "ok");
      if (typeof onSaved === "function") onSaved();
      dlg.close();
    } catch (err) {
      showToast(err.message, "err");
    }
  };

  dlg = openFluentDialog({
    title: "Перейменувати файл",
    subtitle: `Поточна назва: ${file.filename}`,
    body: [
      h(
        "form",
        { onsubmit: save },
        h(
          "div",
          { class: "field" },
          h("label", { class: "req" }, `Нова назва (розширення ${ext} збережеться)`),
          newNameInput,
        ),
      ),
    ],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      h("button", { type: "button", class: "btn accent", onclick: save }, t.common.save),
    ],
  });
}

export function openOstAlbumModal({ anime, onSaved = null }) {
  if (!anime?.id) return;

  const defaultQuery = `${anime.title || anime.displayTitle || ""} Original Soundtrack`.trim();
  const state = {
    query: defaultQuery,
    albums: [],
    loadingAlbums: false,
    albumsError: null,
    activeAlbum: null,
    tracks: [],
    loadingTracks: false,
    tracksError: null,
    trackFilter: "",
    selectedKeys: new Set(),
    importing: false,
  };

  let dlg;
  let searchSeq = 0;
  let albumSeq = 0;

  const getTrackKey = (tr, idx) => tr.videoId || `idx:${idx}:${tr.title}`;

  const queryInput = h("input", {
    type: "search",
    class: "textbox",
    value: defaultQuery,
    placeholder: "Назва аніме або OST-альбому…",
    "aria-label": "Пошук OST-альбомів на YouTube Music",
  });
  const searchBtn = h(
    "button",
    { type: "submit", class: "btn accent" },
    icon("search", "sm"),
    "Знайти",
  );
  const albumsHost = h("div", { class: "ost-album-list" });
  const tracksHost = h("div", { class: "ost-album-tracks-wrap" });

  const importBtn = h(
    "button",
    {
      type: "button",
      class: "btn accent",
      disabled: true,
      onclick: () => submitImport(),
    },
    icon("musicPlus", "sm"),
    "Імпортувати обрані",
  );

  const syncImportBtn = () => {
    const count = state.selectedKeys.size;
    importBtn.disabled = state.importing || count === 0;
    importBtn.replaceChildren(
      icon("musicPlus", "sm"),
      state.importing
        ? "Імпорт…"
        : count > 0
        ? `Імпортувати обрані (${count})`
        : "Імпортувати обрані",
    );
  };

  const renderAlbums = () => {
    if (state.loadingAlbums) {
      albumsHost.replaceChildren(h("div", { class: "ost-album-empty" }, "Пошук OST-альбомів на YouTube Music…"));
      return;
    }
    if (state.albumsError) {
      albumsHost.replaceChildren(h("div", { class: "ost-album-empty is-err" }, state.albumsError));
      return;
    }
    if (!state.albums.length) {
      albumsHost.replaceChildren(
        h("div", { class: "ost-album-empty" }, "Альбоми не знайдені. Спробуйте змінити пошуковий запит."),
      );
      return;
    }
    albumsHost.replaceChildren(
      ...state.albums.map((alb) => {
        const isActive = state.activeAlbum?.browseId === alb.browseId;
        const meta = [alb.artistDisplay, alb.year].filter(Boolean).join(" · ") || "YouTube Music";
        return h(
          "button",
          {
            type: "button",
            class: `ost-album-card${isActive ? " is-active" : ""}`,
            onclick: () => loadAlbumTracks(alb),
          },
          alb.thumbnail
            ? h("img", { class: "ost-album-thumb", src: alb.thumbnail, alt: "", loading: "lazy" })
            : h("div", { class: "ost-album-thumb is-ph" }, icon("music", "sm")),
          h(
            "div",
            { class: "ost-album-card-meta" },
            h("strong", { title: alb.title }, alb.title),
            h("small", { title: meta }, meta),
          ),
        );
      }),
    );
  };

  const renderTracks = () => {
    if (!state.activeAlbum) {
      tracksHost.replaceChildren(
        h("div", { class: "ost-album-empty" }, "Оберіть OST-альбом вище, щоб переглянути треклист і вибрати треки."),
      );
      syncImportBtn();
      return;
    }
    if (state.loadingTracks) {
      tracksHost.replaceChildren(
        h("div", { class: "ost-album-empty" }, `Завантаження треклисту «${state.activeAlbum.title}»…`),
      );
      syncImportBtn();
      return;
    }
    if (state.tracksError) {
      tracksHost.replaceChildren(h("div", { class: "ost-album-empty is-err" }, state.tracksError));
      syncImportBtn();
      return;
    }
    if (!state.tracks.length) {
      tracksHost.replaceChildren(h("div", { class: "ost-album-empty" }, "У цьому альбомі не знайдено треків."));
      syncImportBtn();
      return;
    }

    const filterInput = h("input", {
      type: "search",
      class: "textbox sm ost-album-filter",
      value: state.trackFilter,
      placeholder: "Фільтр треків у альбомі…",
      "aria-label": "Фільтр треків у альбомі",
      oninput: (e) => {
        state.trackFilter = e.target.value;
        renderTracksListOnly();
      },
    });

    const listEl = h("div", { class: "ost-album-tracks" });

    const renderTracksListOnly = () => {
      const fNeedle = state.trackFilter.trim().toLowerCase();
      const filtered = state.tracks
        .map((tr, idx) => ({ tr, idx, key: getTrackKey(tr, idx) }))
        .filter(({ tr }) => {
          if (!fNeedle) return true;
          return (
            (tr.title || "").toLowerCase().includes(fNeedle) ||
            (tr.artistDisplay || "").toLowerCase().includes(fNeedle)
          );
        });

      if (!filtered.length) {
        listEl.replaceChildren(h("div", { class: "ost-album-empty" }, "За фільтром треків не знайдено."));
        return;
      }

      listEl.replaceChildren(
        ...filtered.map(({ tr, key }) => {
          const checked = state.selectedKeys.has(key);
          const isExisting = Boolean(tr.alreadyExists);
          const isBanned = Boolean(tr.isBanned);
          const checkbox = h("input", {
            type: "checkbox",
            checked,
            disabled: isExisting,
            onchange: () => {
              if (checkbox.checked) state.selectedKeys.add(key);
              else state.selectedKeys.delete(key);
              rowEl.classList.toggle("is-selected", checkbox.checked);
              syncImportBtn();
            },
          });
          const rowEl = h(
            "label",
            { class: `ost-album-track-row${checked ? " is-selected" : ""}${isExisting ? " is-existing" : ""}` },
            checkbox,
            h("span", { class: "ost-album-track-num" }, String(tr.trackNumber || "")),
            h(
              "div",
              { class: "ost-album-track-main" },
              h(
                "div",
                { class: "ost-album-track-title" },
                h("strong", { title: tr.title }, tr.title),
                isExisting ? h("span", { class: "badge success" }, "Вже є") : null,
                isBanned ? h("span", { class: "badge caution" }, "Забанено") : null,
              ),
              h("small", { title: tr.artistDisplay || "" }, tr.artistDisplay || "Композитор не вказаний"),
            ),
            tr.duration ? h("span", { class: "ost-album-track-dur" }, fmtDuration(tr.duration)) : null,
            tr.url
              ? h(
                  "a",
                  {
                    href: tr.url,
                    target: "_blank",
                    rel: "noopener noreferrer",
                    class: "btn subtle icon-only sm",
                    title: "Відкрити на YouTube Music",
                    "aria-label": "Відкрити на YouTube Music",
                    onclick: (ev) => ev.stopPropagation(),
                  },
                  icon("open", "sm"),
                )
              : null,
          );
          return rowEl;
        }),
      );
    };

    const selectNewBtn = h(
      "button",
      {
        type: "button",
        class: "btn sm",
        onclick: () => {
          const fNeedle = state.trackFilter.trim().toLowerCase();
          state.tracks.forEach((tr, idx) => {
            if (tr.alreadyExists) return;
            if (
              fNeedle &&
              !(tr.title || "").toLowerCase().includes(fNeedle) &&
              !(tr.artistDisplay || "").toLowerCase().includes(fNeedle)
            ) {
              return;
            }
            state.selectedKeys.add(getTrackKey(tr, idx));
          });
          renderTracksListOnly();
          syncImportBtn();
        },
      },
      "Вибрати нові",
    );
    const clearSelBtn = h(
      "button",
      {
        type: "button",
        class: "btn sm subtle",
        onclick: () => {
          state.selectedKeys.clear();
          renderTracksListOnly();
          syncImportBtn();
        },
      },
      "Зняти всі",
    );

    renderTracksListOnly();
    tracksHost.replaceChildren(
      h(
        "div",
        { class: "ost-album-tracks-head" },
        h(
          "div",
          { class: "ost-album-tracks-head-title" },
          h("strong", { title: state.activeAlbum.title }, state.activeAlbum.title),
          h("span", { class: "badge" }, `${state.tracks.length} треків`),
        ),
        h("div", { class: "ost-album-tracks-tools" }, filterInput, selectNewBtn, clearSelBtn),
      ),
      listEl,
    );
    syncImportBtn();
  };

  const runSearch = async (rawQ) => {
    const q = (rawQ ?? queryInput.value).trim();
    if (!q) return;
    state.query = q;
    queryInput.value = q;
    const seq = ++searchSeq;
    state.loadingAlbums = true;
    state.albumsError = null;
    searchBtn.disabled = true;
    renderAlbums();
    try {
      const qs = new URLSearchParams({ q, animeId: anime.id, limit: "8" });
      const res = await apiRequest(`/api/admin/ost-albums/search?${qs.toString()}`);
      if (seq !== searchSeq) return;
      state.albums = Array.isArray(res?.items) ? res.items : [];
      state.loadingAlbums = false;
      renderAlbums();
      if (state.albums.length && !state.activeAlbum) {
        loadAlbumTracks(state.albums[0]);
      }
    } catch (err) {
      if (seq !== searchSeq) return;
      state.loadingAlbums = false;
      state.albumsError = err.message || "Не вдалося виконати пошук OST-альбомів";
      renderAlbums();
    } finally {
      if (seq === searchSeq) searchBtn.disabled = false;
    }
  };

  const loadAlbumTracks = async (alb) => {
    if (!alb?.browseId) return;
    const seq = ++albumSeq;
    state.activeAlbum = alb;
    state.loadingTracks = true;
    state.tracksError = null;
    state.tracks = [];
    state.trackFilter = "";
    state.selectedKeys.clear();
    renderAlbums();
    renderTracks();
    try {
      const qs = new URLSearchParams({ animeId: anime.id });
      const res = await apiRequest(`/api/admin/ost-albums/${encodeURIComponent(alb.browseId)}?${qs.toString()}`);
      if (seq !== albumSeq) return;
      if (res?.album) state.activeAlbum = res.album;
      state.tracks = Array.isArray(res?.tracks) ? res.tracks : [];
      state.loadingTracks = false;
      renderTracks();
    } catch (err) {
      if (seq !== albumSeq) return;
      state.loadingTracks = false;
      state.tracksError = err.message || "Не вдалося завантажити треклист альбому";
      renderTracks();
    }
  };

  const submitImport = async () => {
    if (state.importing || state.selectedKeys.size === 0) return;
    const picked = state.tracks
      .map((tr, idx) => ({ tr, key: getTrackKey(tr, idx) }))
      .filter(({ key }) => state.selectedKeys.has(key))
      .map(({ tr }) => ({
        title: tr.title,
        artists: Array.isArray(tr.artists) ? tr.artists : [],
        videoId: tr.videoId || null,
        duration: tr.duration || null,
        album: tr.album || state.activeAlbum?.title || null,
      }));
    if (!picked.length) return;

    state.importing = true;
    syncImportBtn();
    try {
      const res = await apiRequest(`/api/animes/${encodeURIComponent(anime.id)}/import-ost-tracks`, {
        method: "POST",
        body: {
          album: state.activeAlbum?.title || null,
          tracks: picked,
        },
      });
      showToast(
        `OST імпортовано: +${res.tracksAdded} нових${res.tracksUpdated ? `, оновлено ${res.tracksUpdated}` : ""}`,
        "ok",
      );
      await fetchCatalog();
      if (typeof onSaved === "function") onSaved();
      dlg.close("imported");
    } catch (err) {
      showToast(err.message || "Не вдалося імпортувати OST-треки", "err");
      state.importing = false;
      syncImportBtn();
    }
  };

  const quickQueries = [
    { label: "EN OST", query: `${anime.title} Original Soundtrack` },
  ];
  if (anime.titleJa && anime.titleJa !== anime.title) {
    quickQueries.push({ label: "JP OST", query: `${anime.titleJa} オリジナルサウンドトラック` });
  }

  const searchForm = h(
    "form",
    {
      class: "ost-album-search-bar",
      onsubmit: (e) => {
        e.preventDefault();
        runSearch();
      },
    },
    queryInput,
    searchBtn,
  );

  dlg = openFluentDialog({
    title: "Пошук OST-альбомів (YouTube Music)",
    subtitle: anime.displayTitle || anime.title,
    wide: true,
    body: [
      h(
        "div",
        { class: "ost-album-picker" },
        searchForm,
        quickQueries.length > 1
          ? h(
              "div",
              { class: "ost-album-quick-row" },
              h("span", { class: "t-caption text-2" }, "Швидкий запит:"),
              ...quickQueries.map((qq) =>
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm subtle",
                    onclick: () => runSearch(qq.query),
                  },
                  qq.label,
                ),
              ),
            )
          : null,
        albumsHost,
        tracksHost,
      ),
    ],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.close),
      importBtn,
    ],
  });

  renderTracks();
  runSearch(defaultQuery);
}

/** Modal to add a solo release (single / album / EP) for an artist, with automatic YTM discography discovery. */
export function openAddReleaseModal(artist, onSaved = null) {
  let releaseType = "single"; // single | album | ep
  let ytmBrowseId = null;
  let trackRows = [{ title: "", url: "", duration: null, ytmVideoId: null }];
  let discoFilter = "all"; // all | albums | singles
  let discoData = { channelId: null, artistName: artist.name || "", albums: [], singles: [] };
  let discoLoading = true;
  let discoError = null;
  let loadingBrowseId = null;

  const titleInput = h("input", {
    type: "text",
    class: "textbox",
    required: true,
    placeholder: "Назва синглу або альбому…",
  });
  const yearInput = h("input", {
    type: "number",
    class: "textbox",
    min: "1950",
    max: "2035",
    placeholder: "Рік",
  });
  const coverInput = h("input", {
    type: "url",
    class: "textbox",
    placeholder: "https://... (автоматично з YTM)",
  });

  const ytmQueryInput = h("input", {
    type: "search",
    class: "textbox",
    value: artist.name || "",
    placeholder: "Інше ім'я виконавця на YTM (якщо потрібно)…",
  });
  const discoHost = h("div", { class: "modal-ytm-disco" });
  const tracksHost = h("div", { class: "modal-release-tracks" });

  const typeDefs = [
    { id: "single", label: "Сингл" },
    { id: "album", label: "Альбом" },
    { id: "ep", label: "EP" },
  ];
  const typeBtns = typeDefs.map((d) =>
    h(
      "button",
      {
        type: "button",
        role: "tab",
        "aria-selected": String(releaseType === d.id),
        onclick: () => {
          releaseType = d.id;
          syncTypeTabs();
          renderTracksEditor();
        },
      },
      d.label,
    ),
  );
  function syncTypeTabs() {
    typeBtns.forEach((b, i) => b.setAttribute("aria-selected", String(typeDefs[i].id === releaseType)));
  }

  const renderTracksEditor = () => {
    if (releaseType === "single" && trackRows.length <= 1) {
      const row = trackRows[0] || { title: "", url: "", duration: null, ytmVideoId: null };
      trackRows = [row];
      const urlIn = h("input", {
        type: "text",
        class: "textbox",
        value: row.url || "",
        placeholder: "https://music.youtube.com/watch?v=... або ID відео",
        oninput: (e) => {
          row.url = e.target.value;
        },
      });
      tracksHost.replaceChildren(
        h("div", { class: "field" }, h("label", null, "Посилання YouTube Music"), urlIn),
      );
      return;
    }

    tracksHost.replaceChildren(
      h(
        "div",
        { class: "row-actions", style: { justifyContent: "space-between" } },
        h("span", { class: "t-caption text-2" }, `Треки релізу (${trackRows.length})`),
        h(
          "button",
          {
            type: "button",
            class: "btn sm subtle",
            onclick: () => {
              trackRows.push({ title: "", url: "", duration: null, ytmVideoId: null });
              renderTracksEditor();
            },
          },
          icon("add", "sm"),
          "Додати трек",
        ),
      ),
      ...trackRows.map((row, idx) =>
        h(
          "div",
          { class: "modal-release-track-row" },
          h("input", {
            type: "text",
            class: "textbox",
            value: row.title || "",
            placeholder: `${idx + 1}. Назва треку`,
            oninput: (e) => {
              row.title = e.target.value;
            },
          }),
          h("input", {
            type: "text",
            class: "textbox",
            value: row.url || "",
            placeholder: "YTM URL / videoId",
            oninput: (e) => {
              row.url = e.target.value;
            },
          }),
          trackRows.length > 1
            ? h(
                "button",
                {
                  type: "button",
                  class: "btn danger icon-only sm",
                  title: "Видалити рядок",
                  onclick: () => {
                    trackRows.splice(idx, 1);
                    renderTracksEditor();
                  },
                },
                icon("delete", "sm"),
              )
            : h("span"),
        ),
      ),
    );
  };

  const selectDiscographyItem = async (item) => {
    if (!item?.browseId || loadingBrowseId) return;
    loadingBrowseId = item.browseId;
    renderDiscography();
    try {
      const detail = await apiRequest(`/api/admin/ost-albums/${encodeURIComponent(item.browseId)}`);
      titleInput.value = detail?.title || item.title || "";
      if (detail?.year || item.year) yearInput.value = String(detail?.year || item.year);
      if (detail?.thumbnail || item.cover) coverInput.value = detail?.thumbnail || item.cover;
      ytmBrowseId = item.browseId;

      const trs = Array.isArray(detail?.tracks) ? detail.tracks : [];
      if (item.releaseType === "album" || item.releaseType === "ep") {
        releaseType = item.releaseType;
      } else {
        releaseType = trs.length >= 4 ? "ep" : "single";
      }
      syncTypeTabs();

      if (trs.length) {
        trackRows = trs.map((tr) => ({
          title: tr.title || "",
          url: tr.url || "",
          duration: tr.duration || null,
          ytmVideoId: tr.videoId || null,
        }));
      } else {
        trackRows = [{ title: titleInput.value, url: "", duration: null, ytmVideoId: null }];
      }
      renderTracksEditor();
      showToast(`Завантажено треки: ${titleInput.value} (${trackRows.length})`, "ok");
    } catch (err) {
      showToast(err.message || "Не вдалося завантажити треки релізу", "err");
    } finally {
      loadingBrowseId = null;
      renderDiscography();
    }
  };

  const renderDiscography = () => {
    if (discoLoading) {
      discoHost.replaceChildren(
        h("div", { class: "modal-ytm-disco-empty" }, "Пошук дискографії виконавця на YouTube Music…"),
      );
      return;
    }
    if (discoError) {
      discoHost.replaceChildren(h("div", { class: "modal-ytm-disco-empty" }, discoError));
      return;
    }

    const albums = Array.isArray(discoData.albums) ? discoData.albums : [];
    const singles = Array.isArray(discoData.singles) ? discoData.singles : [];
    const allItems = [...albums, ...singles];

    if (!allItems.length) {
      discoHost.replaceChildren(
        h(
          "div",
          { class: "modal-ytm-disco-empty" },
          "На YouTube Music не знайдено релізів. Спробуйте інше ім'я або заповніть поля вручну нижче.",
        ),
      );
      return;
    }

    const list =
      discoFilter === "albums" ? albums : discoFilter === "singles" ? singles : allItems;

    const filterTabs = [
      { id: "all", label: `Усі (${allItems.length})` },
      { id: "albums", label: `Альбоми (${albums.length})` },
      { id: "singles", label: `Сингли та EP (${singles.length})` },
    ];
    const relLabel = (rt) => (rt === "album" ? "Альбом" : rt === "ep" ? "EP" : "Сингл");

    discoHost.replaceChildren(
      h(
        "div",
        { class: "modal-ytm-disco-bar" },
        h(
          "div",
          { class: "segmented", role: "tablist" },
          ...filterTabs.map((ft) =>
            h(
              "button",
              {
                type: "button",
                role: "tab",
                "aria-selected": String(discoFilter === ft.id),
                onclick: () => {
                  discoFilter = ft.id;
                  renderDiscography();
                },
              },
              ft.label,
            ),
          ),
        ),
        discoData.artistName
          ? h("span", { class: "t-caption text-2" }, `YTM: ${discoData.artistName}`)
          : null,
      ),
      h(
        "div",
        { class: "modal-ytm-disco-grid" },
        ...list.map((it) => {
          const isSelected = ytmBrowseId === it.browseId;
          const isBusy = loadingBrowseId === it.browseId;
          return h(
            "button",
            {
              type: "button",
              class: `modal-ytm-disco-item${isSelected ? " is-selected" : ""}`,
              disabled: Boolean(loadingBrowseId),
              onclick: () => selectDiscographyItem(it),
            },
            it.cover
              ? h("img", { class: "modal-ytm-disco-cover", src: it.cover, alt: "", loading: "lazy" })
              : h("div", { class: "modal-ytm-disco-cover is-placeholder" }, icon("music", "sm")),
            h(
              "div",
              { class: "modal-ytm-disco-meta" },
              h("strong", { class: "truncate", title: it.title }, it.title),
              h(
                "div",
                { class: "modal-ytm-disco-sub" },
                h("span", { class: "badge" }, relLabel(it.releaseType)),
                it.year ? h("span", { class: "field-hint num" }, String(it.year)) : null,
                it.alreadyAdded ? h("span", { class: "badge success" }, "Вже є") : null,
              ),
            ),
            isBusy ? h("span", { class: "field-hint" }, "…") : null,
          );
        }),
      ),
    );
  };

  const loadDiscography = async (customQuery = "") => {
    discoLoading = true;
    discoError = null;
    renderDiscography();
    try {
      const qs = customQuery ? `?q=${encodeURIComponent(customQuery)}` : "";
      const res = await apiRequest(`/api/artists/${encodeURIComponent(artist.id)}/ytm-discography${qs}`);
      discoData = res || { albums: [], singles: [] };
    } catch (err) {
      discoError = err.message || "Не вдалося завантажити дискографію з YTM";
    } finally {
      discoLoading = false;
      renderDiscography();
    }
  };

  let dlg = null;
  const saveBtn = h(
    "button",
    {
      type: "button",
      class: "btn accent",
      onclick: async () => {
        const title = titleInput.value.trim();
        if (!title) {
          showToast("Вкажіть назву релізу", "err");
          return;
        }
        const tracks =
          releaseType === "single" && trackRows.length <= 1
            ? [
                {
                  title: trackRows[0]?.title?.trim() || title,
                  trackNumber: 1,
                  duration: trackRows[0]?.duration || null,
                  linkYoutubeMusic: trackRows[0]?.url?.trim() || null,
                  ytmVideoId: trackRows[0]?.ytmVideoId || null,
                },
              ]
            : trackRows
                .filter((r) => r.title.trim())
                .map((r, i) => ({
                  title: r.title.trim(),
                  trackNumber: i + 1,
                  duration: r.duration || null,
                  linkYoutubeMusic: r.url?.trim() || null,
                  ytmVideoId: r.ytmVideoId || null,
                }));

        if (!tracks.length) {
          showToast("Додайте хоча б один трек", "err");
          return;
        }

        saveBtn.disabled = true;
        try {
          await apiRequest(`/api/artists/${encodeURIComponent(artist.id)}/releases`, {
            method: "POST",
            body: {
              title,
              releaseType,
              year: yearInput.value ? Number(yearInput.value) : null,
              cover: coverInput.value.trim() || null,
              ytmBrowseId,
              tracks,
            },
          });
          await fetchCatalog();
          showToast(`Реліз «${title}» додано!`, "ok");
          dlg.close();
          if (typeof onSaved === "function") onSaved();
        } catch (err) {
          showToast(err.message || "Не вдалося створити реліз", "err");
        } finally {
          saveBtn.disabled = false;
        }
      },
    },
    "Зберегти",
  );

  renderTracksEditor();
  loadDiscography();

  dlg = openFluentDialog({
    title: `Додати реліз: ${artist.alias || artist.name}`,
    wide: true,
    body: [
      h(
        "div",
        { class: "row-actions" },
        ytmQueryInput,
        h(
          "button",
          {
            type: "button",
            class: "btn sm",
            onclick: () => loadDiscography(ytmQueryInput.value.trim()),
          },
          icon("search", "sm"),
          "Знайти виконавця на YTM",
        ),
      ),
      discoHost,
      h("div", { class: "segmented", role: "tablist" }, ...typeBtns),
      h(
        "div",
        { class: "grid-2" },
        h("div", { class: "field" }, h("label", { class: "req" }, "Назва релізу"), titleInput),
        h("div", { class: "field" }, h("label", null, "Рік"), yearInput),
      ),
      h("div", { class: "field" }, h("label", null, "Обкладинка (URL)"), coverInput),
      tracksHost,
    ],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      saveBtn,
    ],
  });
}

/** Modal to edit release metadata or add a track to it. */
export function openEditReleaseModal(release, onSaved = null) {
  const titleInput = h("input", { type: "text", class: "textbox", value: release.title || "" });
  const typeSelect = h(
    "select",
    { class: "select" },
    h("option", { value: "single", selected: release.releaseType === "single" }, "Сингл"),
    h("option", { value: "album", selected: release.releaseType === "album" }, "Альбом"),
    h("option", { value: "ep", selected: release.releaseType === "ep" }, "EP"),
  );
  const yearInput = h("input", {
    type: "number",
    class: "textbox",
    min: "1950",
    max: "2035",
    value: release.year ? String(release.year) : "",
  });
  const coverInput = h("input", { type: "url", class: "textbox", value: release.cover || "" });

  let dlg = null;
  const saveBtn = h(
    "button",
    {
      type: "button",
      class: "btn accent",
      onclick: async () => {
        const title = titleInput.value.trim();
        if (!title) {
          showToast("Вкажіть назву релізу", "err");
          return;
        }
        saveBtn.disabled = true;
        try {
          await apiRequest(`/api/releases/${encodeURIComponent(release.id)}`, {
            method: "PUT",
            body: {
              title,
              releaseType: typeSelect.value,
              year: yearInput.value ? Number(yearInput.value) : null,
              cover: coverInput.value.trim(),
            },
          });
          await fetchCatalog();
          showToast("Реліз оновлено", "ok");
          dlg.close();
          if (typeof onSaved === "function") onSaved();
        } catch (err) {
          showToast(err.message || "Помилка оновлення релізу", "err");
        } finally {
          saveBtn.disabled = false;
        }
      },
    },
    "Зберегти",
  );

  dlg = openFluentDialog({
    title: `Редагувати реліз: ${release.title}`,
    body: [
      h("div", { class: "field" }, h("label", { class: "req" }, "Назва"), titleInput),
      h(
        "div",
        { class: "grid-2" },
        h("div", { class: "field" }, h("label", null, "Тип"), typeSelect),
        h("div", { class: "field" }, h("label", null, "Рік"), yearInput),
      ),
      h("div", { class: "field" }, h("label", null, "Обкладинка (URL)"), coverInput),
    ],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      saveBtn,
    ],
  });
}

/** Modal to add one track to an existing release. */
export function openAddReleaseTrackModal(release, onSaved = null) {
  const titleInput = h("input", { type: "text", class: "textbox", placeholder: "Назва треку…" });
  const ytmInput = h("input", { type: "text", class: "textbox", placeholder: "https://music.youtube.com/watch?v=..." });

  let dlg = null;
  const saveBtn = h(
    "button",
    {
      type: "button",
      class: "btn accent",
      onclick: async () => {
        const title = titleInput.value.trim();
        if (!title) {
          showToast("Вкажіть назву треку", "err");
          return;
        }
        saveBtn.disabled = true;
        try {
          await apiRequest(`/api/releases/${encodeURIComponent(release.id)}/tracks`, {
            method: "POST",
            body: {
              title,
              linkYoutubeMusic: ytmInput.value.trim() || null,
            },
          });
          await fetchCatalog();
          showToast(`Трек «${title}» додано до «${release.title}»`, "ok");
          dlg.close();
          if (typeof onSaved === "function") onSaved();
        } catch (err) {
          showToast(err.message || "Помилка додавання треку", "err");
        } finally {
          saveBtn.disabled = false;
        }
      },
    },
    "Додати",
  );

  dlg = openFluentDialog({
    title: `Новий трек у «${release.title}»`,
    body: [
      h("div", { class: "field" }, h("label", { class: "req" }, "Назва треку"), titleInput),
      h("div", { class: "field" }, h("label", null, "Посилання YouTube Music"), ytmInput),
    ],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      saveBtn,
    ],
  });
}
