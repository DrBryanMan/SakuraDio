/** Reusable Playlist UI kit: Cover/Collage, Add-to-Playlist button & picker, Create/Edit/Share/Bulk-Add dialogs. */

import { createPosterEl, debounce, h, icon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { mediaUrl } from "../core/config.js";
import {
  addTracksToPlaylistApi,
  createPlaylistApi,
  removeTrackFromPlaylistApi,
  setActiveBroadcastPlaylistApi,
  sharePlaylistToChatApi,
  updatePlaylistApi,
} from "../core/api.js";
import {
  buildPlaylistCoverSpec,
  formatTotalDuration,
  getPlaylistIdsForTrack,
} from "../core/playlist-logic.js";
import { searchCatalog } from "../core/catalog-logic.js";
import { getAllTracksFlat, getDisplayNick, isTrackInAnyPlaylist, store, subscribe } from "../core/store.js";
import { navigate, playlistRoute } from "../core/router.js";
import { openAuthDialog } from "./auth-dialog.js";
import { openFluentDialog } from "./dialog.js";
import { showToast } from "./toast.js";

function canManageOwnPlaylists() {
  return Boolean(store.session.user || store.session.isAdmin);
}

/**
 * Render a playlist cover: custom image, 2x2 poster mosaic, single poster, or icon placeholder.
 */
export function createPlaylistCoverEl(playlist, extraClass = "") {
  const spec = buildPlaylistCoverSpec(playlist);
  const cls = `playlist-cover ${extraClass}`.trim();

  if (spec.kind === "image") {
    return h(
      "div",
      { class: cls },
      h("img", {
        src: mediaUrl(spec.src),
        alt: playlist?.title || "Обкладинка плейлиста",
        loading: "lazy",
        onerror: (e) => {
          e.currentTarget.replaceWith(h("span", { class: "playlist-cover-ph" }, icon("playlist")));
        },
      }),
    );
  }

  if (spec.kind === "collage") {
    const tiles = [...spec.posters];
    while (tiles.length < 4) {
      tiles.push(tiles[tiles.length % spec.posters.length]);
    }
    return h(
      "div",
      { class: `${cls} is-collage`, "aria-hidden": "true" },
      ...tiles.slice(0, 4).map((src) =>
        h("img", {
          src: mediaUrl(src),
          alt: "",
          loading: "lazy",
        }),
      ),
    );
  }

  return h(
    "div",
    { class: `${cls} is-empty`, "aria-hidden": "true" },
    h("span", { class: "playlist-cover-ph" }, icon("playlist")),
  );
}

/**
 * Reusable "+ Add to Playlist" button placed alongside createFavoriteButton on tracks.
 */
export function createPlaylistAddButton(track, { size = "sm", withLabel = false, subtle = !withLabel } = {}) {
  const signedIn = canManageOwnPlaylists();
  const inAny = signedIn && isTrackInAnyPlaylist(track?.id);

  const cls = [
    "btn",
    subtle ? "subtle" : "",
    withLabel ? "" : "icon-only",
    size === "sm" ? "sm" : "",
    "pl-add-btn",
    inAny ? "is-in-playlist" : "",
    !signedIn ? "is-guest" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return h(
    "button",
    {
      type: "button",
      class: cls,
      "aria-pressed": String(inAny),
      "aria-label": inAny ? "Керувати плейлистами треку" : "Додати в плейлист",
      title: !signedIn
        ? "Увійдіть, щоб додавати треки у плейлисти"
        : inAny
        ? "У ваших плейлистах — змінити"
        : "Додати в плейлист",
      onclick: (e) => {
        e.stopPropagation();
        if (!track?.id) return;
        if (!canManageOwnPlaylists()) {
          openAuthDialog({
            initialTab: "login",
            reason: "Увійдіть або створіть профіль учасника, щоб збирати треки у власні плейлисти.",
          });
          return;
        }
        openPlaylistPickerDialog(track);
      },
    },
    icon(inAny ? "playlist" : "playlistAdd", size === "sm" ? "sm" : ""),
    withLabel ? (inAny ? "У плейлистах" : "У плейлист") : null,
  );
}

/**
 * Compact dialog to toggle a track across the user's playlists or create a new playlist inline.
 */
export function openPlaylistPickerDialog(track) {
  if (!track?.id) return;
  if (!canManageOwnPlaylists()) {
    openAuthDialog({
      initialTab: "login",
      reason: "Увійдіть або створіть профіль учасника, щоб додавати треки у плейлисти.",
    });
    return;
  }

  let filterText = "";
  let busyIds = new Set();
  const listHost = h("div", { class: "pl-picker-list" });
  const filterInput = h("input", {
    type: "search",
    class: "textbox",
    placeholder: "Знайти свій плейлист…",
    "aria-label": "Фільтр плейлистів",
    oninput: (e) => {
      filterText = e.target.value;
      renderList();
    },
  });
  const filterWrap = h("div", { class: "textbox-wrap pl-picker-filter" }, filterInput, icon("search"));

  const newTitleInput = h("input", {
    type: "text",
    class: "textbox",
    minlength: 2,
    maxlength: 60,
    placeholder: "Назва нового плейлиста…",
    "aria-label": "Назва нового плейлиста",
  });
  let newIsPublic = true;
  const visBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle sm",
      title: "Видимість нового плейлиста",
      onclick: () => {
        newIsPublic = !newIsPublic;
        syncVisBtn();
      },
    },
    icon("globe", "sm"),
    "Публічний",
  );
  const syncVisBtn = () => {
    visBtn.replaceChildren(icon(newIsPublic ? "globe" : "lock", "sm"), newIsPublic ? "Публічний" : "Приватний");
  };

  let creating = false;
  const createQuickBtn = h("button", { type: "submit", class: "btn accent sm" }, icon("add", "sm"), "Створити");

  const renderList = () => {
    const mine = store.session.myPlaylists || [];
    filterWrap.hidden = mine.length <= 5;
    const memberSet = new Set(getPlaylistIdsForTrack(mine, track.id));
    const needle = filterText.trim().toLowerCase();
    const filtered = needle
      ? mine.filter((pl) => String(pl.title || "").toLowerCase().includes(needle))
      : mine;

    if (!filtered.length) {
      listHost.replaceChildren(
        h(
          "div",
          { class: "empty pl-picker-empty" },
          icon("playlist"),
          h("p", null, mine.length ? "Нічого не знайдено" : "У вас ще немає плейлистів — створіть перший нижче"),
        ),
      );
      return;
    }

    listHost.replaceChildren(
      ...filtered.map((pl) => {
        const checked = memberSet.has(pl.id);
        const busy = busyIds.has(pl.id);
        return h(
          "button",
          {
            type: "button",
            class: `pl-picker-row${checked ? " is-checked" : ""}`,
            disabled: busy,
            "aria-pressed": String(checked),
            onclick: async () => {
              if (busyIds.has(pl.id)) return;
              busyIds.add(pl.id);
              renderList();
              try {
                if (checked) {
                  await removeTrackFromPlaylistApi(pl.id, track.id);
                  showToast(`Прибрано з «${pl.title}»`, "info");
                } else {
                  await addTracksToPlaylistApi(pl.id, [track.id]);
                  showToast(`Додано в «${pl.title}»`, "ok");
                }
              } catch (err) {
                showToast(err.message || "Не вдалося оновити плейлист", "err");
              } finally {
                busyIds.delete(pl.id);
                renderList();
              }
            },
          },
          h("span", { class: `pl-check${checked ? " is-checked" : ""}` }, checked ? icon("check", "sm") : null),
          h(
            "span",
            { class: "pl-picker-meta" },
            h("strong", { class: "truncate" }, pl.title),
            h(
              "small",
              null,
              `${pl.tracksCount || 0} трек.`,
              pl.isOfficial ? " · Офіційний" : pl.isPublic ? "" : " · Приватний",
            ),
          ),
          !pl.isPublic ? icon("lock", "sm") : null,
        );
      }),
    );
  };

  const quickCreateForm = h(
    "form",
    {
      class: "pl-picker-create",
      onsubmit: async (e) => {
        e.preventDefault();
        if (creating) return;
        const title = newTitleInput.value.trim();
        if (title.length < 2) {
          showToast("Вкажіть назву плейлиста (від 2 символів)", "err");
          newTitleInput.focus();
          return;
        }
        creating = true;
        createQuickBtn.disabled = true;
        try {
          const res = await createPlaylistApi({
            title,
            isPublic: newIsPublic,
            trackIds: [track.id],
          });
          newTitleInput.value = "";
          showToast(`Створено «${res.item?.title || title}» і додано трек!`, "ok");
          renderList();
        } catch (err) {
          showToast(err.message || "Не вдалося створити плейлист", "err");
        } finally {
          creating = false;
          createQuickBtn.disabled = false;
        }
      },
    },
    h("div", { class: "pl-picker-create-row" }, newTitleInput, createQuickBtn),
    h("div", { class: "pl-picker-create-foot" }, visBtn),
  );

  renderList();

  const trackPreview = h(
    "div",
    { class: "pl-picker-track" },
    createPosterEl(track.animePoster, track.animeTitle, "thumb poster"),
    h(
      "div",
      { class: "row-main" },
      h("strong", { class: "truncate" }, track.title),
      h("small", { class: "truncate" }, [track.artistDisplay, track.animeTitle].filter(Boolean).join(" · ")),
    ),
  );

  let dlg;
  dlg = openFluentDialog({
    title: "Додати в плейлист",
    subtitle: "Позначте плейлисти або створіть новий нижче",
    body: [trackPreview, filterWrap, listHost, quickCreateForm],
    footer: [
      h(
        "button",
        {
          type: "button",
          class: "btn subtle",
          onclick: () => {
            dlg.close();
            navigate("/playlists");
          },
        },
        icon("playlist", "sm"),
        "Усі плейлисти",
      ),
      h("button", { type: "button", class: "btn accent", onclick: () => dlg.close() }, "Готово"),
    ],
  });
  const unsubPicker = subscribe("playlists", renderList);
  dlg.el?.addEventListener?.("close", () => unsubPicker(), { once: true });
}

/**
 * Dialog for creating or editing a playlist (supports cover URL/upload, visibility, official flag, fromFavorites).
 */
export function openPlaylistFormDialog({
  playlist = null,
  fromFavorites = false,
  initialTrackIds = null,
  onSaved = null,
} = {}) {
  const isEdit = Boolean(playlist?.id);
  const canEditMeta = !isEdit || Boolean(playlist?.canEdit);
  const isAdmin = Boolean(store.session.isAdmin);

  const titleInput = h("input", {
    type: "text",
    class: "textbox",
    required: true,
    minlength: 2,
    maxlength: 60,
    value: playlist?.title || (fromFavorites ? "Моє обране" : ""),
    placeholder: "Наприклад: Нічний чил або Топ опенінгів",
    disabled: !canEditMeta,
    autofocus: true,
  });

  const descInput = h("textarea", {
    class: "textarea",
    rows: 2,
    maxlength: 240,
    placeholder: "Короткий опис настрою чи тематики (необов'язково)…",
    disabled: !canEditMeta,
  });
  descInput.value = playlist?.description || "";

  const coverUrlInput = h("input", {
    type: "text",
    class: "textbox",
    value: playlist?.cover || "",
    placeholder: "https://... (або залиште порожнім для авто-колажу 2×2)",
    disabled: !canEditMeta,
  });
  const coverFileInput = h("input", { type: "file", accept: "image/*", disabled: !canEditMeta });
  let clearCover = false;
  const clearCoverCheck = h("input", {
    type: "checkbox",
    disabled: !canEditMeta,
    onchange: (e) => {
      clearCover = Boolean(e.target.checked);
    },
  });

  let isPublic = isEdit ? Boolean(playlist.isPublic) : true;
  const pubBtn = h("button", { type: "button", role: "radio" }, icon("globe", "sm"), "Публічний");
  const privBtn = h("button", { type: "button", role: "radio" }, icon("lock", "sm"), "Приватний");
  const syncVisibility = () => {
    pubBtn.setAttribute("aria-checked", String(isPublic));
    privBtn.setAttribute("aria-checked", String(!isPublic));
  };
  pubBtn.addEventListener("click", () => {
    isPublic = true;
    syncVisibility();
  });
  privBtn.addEventListener("click", () => {
    isPublic = false;
    syncVisibility();
  });
  syncVisibility();

  let isOfficial = isEdit ? Boolean(playlist.isOfficial) : false;
  const officialCheck = h("input", {
    type: "checkbox",
    checked: isOfficial,
    onchange: (e) => {
      isOfficial = Boolean(e.target.checked);
    },
  });

  let submitting = false;
  let dlg;
  const saveBtn = h("button", { type: "button", class: "btn accent" }, isEdit ? t.common.save : "Створити");

  const doSave = async (e) => {
    e?.preventDefault();
    if (submitting) return;
    const titleVal = titleInput.value.trim();
    if (canEditMeta && titleVal.length < 2) {
      showToast("Назва має містити щонайменше 2 символи", "err");
      titleInput.focus();
      return;
    }

    submitting = true;
    saveBtn.disabled = true;
    try {
      const f = coverFileInput.files?.[0];
      let res;
      if (f && canEditMeta) {
        const fd = new FormData();
        fd.append("title", titleVal);
        fd.append("description", descInput.value.trim());
        fd.append("isPublic", String(isPublic));
        if (isAdmin) fd.append("isOfficial", String(isOfficial));
        fd.append("coverFile", f);
        if (!isEdit && fromFavorites) fd.append("fromFavorites", "true");
        if (!isEdit && Array.isArray(initialTrackIds) && initialTrackIds.length) {
          fd.append("trackIds", JSON.stringify(initialTrackIds));
        }
        res = isEdit ? await updatePlaylistApi(playlist.id, fd) : await createPlaylistApi(fd);
      } else {
        const body = { isPublic };
        if (canEditMeta) {
          body.title = titleVal;
          body.description = descInput.value.trim();
          body.cover = clearCover ? "" : coverUrlInput.value.trim();
          if (clearCover) body.clearCover = true;
        }
        if (isAdmin) body.isOfficial = isOfficial;
        if (!isEdit && fromFavorites) body.fromFavorites = true;
        if (!isEdit && Array.isArray(initialTrackIds) && initialTrackIds.length) {
          body.trackIds = initialTrackIds;
        }
        res = isEdit ? await updatePlaylistApi(playlist.id, body) : await createPlaylistApi(body);
      }

      showToast(isEdit ? "Плейлист оновлено!" : `Плейлист «${res.item?.title || titleVal}» створено!`, "ok");
      dlg.close("saved");
      if (typeof onSaved === "function") onSaved(res.item);
    } catch (err) {
      showToast(err.message || "Не вдалося зберегти плейлист", "err");
    } finally {
      submitting = false;
      saveBtn.disabled = false;
    }
  };
  saveBtn.addEventListener("click", doSave);

  const form = h(
    "form",
    { style: { display: "grid", gap: "12px" }, onsubmit: doSave },
    canEditMeta ? h("div", { class: "field" }, h("label", { class: "req" }, "Назва плейлиста"), titleInput) : null,
    canEditMeta ? h("div", { class: "field" }, h("label", null, "Опис"), descInput) : null,
    h(
      "div",
      { class: "field" },
      h("label", null, "Видимість"),
      h("div", { class: "segmented", role: "radiogroup", style: { justifySelf: "start" } }, pubBtn, privBtn),
    ),
    isAdmin
      ? h(
          "label",
          { class: "pl-checkbox-line" },
          officialCheck,
          h("span", null, "Офіційний плейлист від sakuradio. (закріплюється вгорі)"),
        )
      : null,
    canEditMeta ? h("div", { class: "field" }, h("label", null, "Обкладинка (URL)"), coverUrlInput) : null,
    canEditMeta ? h("div", { class: "field" }, h("label", null, "Або завантажити зображення"), coverFileInput) : null,
    canEditMeta && isEdit && playlist?.cover
      ? h(
          "label",
          { class: "pl-checkbox-line" },
          clearCoverCheck,
          h("span", null, "Прибрати обкладинку (використовувати колаж із постерів)"),
        )
      : null,
  );

  dlg = openFluentDialog({
    title: isEdit ? (canEditMeta ? "Редагувати плейлист" : "Модерація плейлиста") : "Новий плейлист",
    subtitle: fromFavorites
      ? "Усі ваші треки з «Обраного» будуть скопійовані до нового плейлиста"
      : isEdit
      ? "Зміни одразу з'являться для слухачів"
      : "Зберіть улюблені треки в тематичну добірку",
    body: [form],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      saveBtn,
    ],
  });
}

/**
 * Dialog to search the catalog and bulk-add tracks to a playlist.
 */
export function openAddTracksToPlaylistDialog(playlist, { onUpdated = null } = {}) {
  if (!playlist?.id) return;
  const existingIds = new Set((playlist.tracks || []).map((tr) => tr.id));
  const selectedIds = new Set();

  let query = "";
  const listEl = h("div", { class: "pl-bulk-list" });
  const countBadge = h("span", { class: "badge accent num" }, "Обрано: 0");
  const addBtn = h("button", { type: "button", class: "btn accent", disabled: true }, icon("add", "sm"), "Додати (0)");

  const syncAddBtn = () => {
    const n = selectedIds.size;
    countBadge.textContent = `Обрано: ${n}`;
    addBtn.disabled = n === 0;
    addBtn.replaceChildren(icon("add", "sm"), `Додати (${n})`);
  };

  const renderResults = () => {
    const allTracks = getAllTracksFlat();
    let tracks;
    if (!query.trim()) {
      const counts = store.radio.stats?.trackRequestCounts || {};
      tracks = [...allTracks]
        .sort((a, b) => Number(counts[b.id] || 0) - Number(counts[a.id] || 0))
        .slice(0, 40);
    } else {
      const res = searchCatalog(
        query,
        store.catalog.animes || [],
        store.catalog.artists || [],
        store.radio.stats?.trackRequestCounts || {},
      );
      const seen = new Set();
      tracks = [];
      for (const tr of [...res.matches, ...res.sameArtist, ...res.sameAnime]) {
        if (!seen.has(tr.id)) {
          seen.add(tr.id);
          tracks.push(tr);
        }
      }
    }

    if (!tracks.length) {
      listEl.replaceChildren(h("div", { class: "empty" }, icon("search"), h("p", null, "Нічого не знайдено")));
      return;
    }

    listEl.replaceChildren(
      ...tracks.map((tr) => {
        const alreadyIn = existingIds.has(tr.id);
        const picked = selectedIds.has(tr.id);
        return h(
          "button",
          {
            type: "button",
            class: `pl-picker-row${picked ? " is-checked" : ""}${alreadyIn ? " is-disabled" : ""}`,
            disabled: alreadyIn,
            onclick: () => {
              if (alreadyIn) return;
              if (selectedIds.has(tr.id)) selectedIds.delete(tr.id);
              else selectedIds.add(tr.id);
              syncAddBtn();
              renderResults();
            },
          },
          h(
            "span",
            { class: `pl-check${picked || alreadyIn ? " is-checked" : ""}` },
            picked || alreadyIn ? icon("check", "sm") : null,
          ),
          createPosterEl(tr.animePoster, tr.animeTitle, "thumb poster"),
          h(
            "span",
            { class: "pl-picker-meta" },
            h("strong", { class: "truncate" }, tr.title),
            h("small", { class: "truncate" }, [tr.artistDisplay, tr.animeTitle].filter(Boolean).join(" · ")),
          ),
          alreadyIn ? h("span", { class: "badge" }, "Вже є") : tr.typeLabel ? h("span", { class: "type-chip" }, tr.typeLabel) : null,
        );
      }),
    );
  };

  const searchInput = h("input", {
    type: "search",
    class: "textbox",
    placeholder: "Пошук треку, виконавця або аніме…",
    autofocus: true,
    oninput: debounce((e) => {
      query = e.target.value;
      renderResults();
    }, 120),
  });

  renderResults();

  let dlg;
  addBtn.addEventListener("click", async () => {
    if (!selectedIds.size) return;
    addBtn.disabled = true;
    try {
      const res = await addTracksToPlaylistApi(playlist.id, [...selectedIds]);
      showToast(`Додано треків: ${res.addedCount || selectedIds.size}`, "ok");
      dlg.close("added");
      if (typeof onUpdated === "function") onUpdated(res.item);
    } catch (err) {
      showToast(err.message || "Не вдалося додати треки", "err");
      syncAddBtn();
    }
  });

  dlg = openFluentDialog({
    title: `Додати треки в «${playlist.title}»`,
    subtitle: "Позначте один або кілька треків із каталогу",
    wide: true,
    body: [
      h(
        "div",
        { class: "pl-bulk-head" },
        h("div", { class: "textbox-wrap grow" }, searchInput, icon("search")),
        countBadge,
      ),
      listEl,
    ],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      addBtn,
    ],
  });
}

/**
 * Dialog to share a public playlist card into room chat with an optional comment.
 */
export function openSharePlaylistToChatDialog(playlist) {
  if (!playlist?.id) return;
  if (!playlist.isPublic) {
    showToast("Приватний плейлист не можна надіслати в спільний чат", "err");
    return;
  }

  const commentInput = h("textarea", {
    class: "textarea",
    rows: 2,
    maxlength: 160,
    placeholder: "Додайте короткий коментар (необов'язково)…",
    autofocus: true,
  });

  let submitting = false;
  let dlg;
  const sendBtn = h("button", { type: "button", class: "btn accent" }, icon("send", "sm"), "Надіслати в чат");

  const doSend = async (e) => {
    e?.preventDefault();
    if (submitting) return;
    submitting = true;
    sendBtn.disabled = true;
    try {
      await sharePlaylistToChatApi(playlist.id, {
        comment: commentInput.value.trim(),
        nick: getDisplayNick(),
      });
      showToast(`Плейлист «${playlist.title}» надіслано в чат!`, "ok");
      dlg.close("sent");
    } catch (err) {
      showToast(err.message || "Не вдалося надіслати плейлист у чат", "err");
    } finally {
      submitting = false;
      sendBtn.disabled = false;
    }
  };
  sendBtn.addEventListener("click", doSend);

  const preview = h(
    "div",
    { class: "pl-share-preview" },
    createPlaylistCoverEl(playlist, "sm"),
    h(
      "div",
      { class: "row-main" },
      h("strong", { class: "truncate" }, playlist.title),
      h(
        "small",
        null,
        `${playlist.tracksCount || 0} трек. · ${formatTotalDuration(playlist.totalDuration)}`,
        playlist.ownerUsername ? ` · @${playlist.ownerUsername}` : playlist.isOfficial ? " · sakuradio." : "",
      ),
    ),
  );

  dlg = openFluentDialog({
    title: "Поділитися в чаті кімнати",
    subtitle: "Усі слухачі побачать картку плейлиста з швидким переходом",
    body: [
      preview,
      h("form", { onsubmit: doSend }, h("div", { class: "field" }, h("label", null, "Коментар"), commentInput)),
    ],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      sendBtn,
    ],
  });
}

/**
 * Admin dialog to launch thematic radio broadcast from a playlist (shuffle or sequential).
 */
export function openBroadcastPlaylistDialog(playlist, { onUpdated = null } = {}) {
  if (!store.session.isAdmin || !playlist?.id) return;
  const currentActive = store.radio.activePlaylist;
  let mode = currentActive?.id === playlist.id ? currentActive.mode || "shuffle" : "shuffle";

  const shufBtn = h("button", { type: "button", role: "radio" }, icon("shuffle", "sm"), "Випадково");
  const seqBtn = h("button", { type: "button", role: "radio" }, icon("playlist", "sm"), "По порядку");
  const syncMode = () => {
    shufBtn.setAttribute("aria-checked", String(mode === "shuffle"));
    seqBtn.setAttribute("aria-checked", String(mode === "sequential"));
  };
  shufBtn.addEventListener("click", () => {
    mode = "shuffle";
    syncMode();
  });
  seqBtn.addEventListener("click", () => {
    mode = "sequential";
    syncMode();
  });
  syncMode();

  let busy = false;
  let dlg;
  const applyBtn = h("button", { type: "button", class: "btn accent" }, icon("radio", "sm"), "Запустити в етер");
  applyBtn.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    applyBtn.disabled = true;
    try {
      await setActiveBroadcastPlaylistApi(playlist.id, mode);
      showToast(
        `Тематичний етер «${playlist.title}» увімкнено (${mode === "sequential" ? "по порядку" : "випадково"})`,
        "ok",
      );
      dlg.close("applied");
      if (typeof onUpdated === "function") onUpdated();
    } catch (err) {
      showToast(err.message || "Не вдалося увімкнути плейлист в етері", "err");
    } finally {
      busy = false;
      applyBtn.disabled = false;
    }
  });

  dlg = openFluentDialog({
    title: "Тематичний етер за плейлистом",
    subtitle: "Черга замовлень слухачів зберігає пріоритет; коли черга порожня — гратиме цей плейлист",
    body: [
      h(
        "div",
        { class: "pl-share-preview" },
        createPlaylistCoverEl(playlist, "sm"),
        h(
          "div",
          { class: "row-main" },
          h("strong", { class: "truncate" }, playlist.title),
          h("small", null, `${playlist.tracksCount || 0} трек. · ${formatTotalDuration(playlist.totalDuration)}`),
        ),
      ),
      h(
        "div",
        { class: "field" },
        h("label", null, "Режим відтворення"),
        h("div", { class: "segmented", role: "radiogroup", style: { justifySelf: "start" } }, shufBtn, seqBtn),
      ),
    ],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      applyBtn,
    ],
  });
}

export function copyPlaylistLink(playlistId) {
  const rel = playlistRoute(playlistId);
  const full = `${window.location.origin}${window.__SAKURADIO_BASE__ || ""}${rel}`;
  if (navigator.clipboard?.writeText) {
    navigator.clipboard
      .writeText(full)
      .then(() => showToast("Посилання на плейлист скопійовано!", "ok"))
      .catch(() => showToast(full, "info", 4500));
  } else {
    showToast(full, "info", 4500);
  }
}
