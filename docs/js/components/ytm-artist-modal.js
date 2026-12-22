/** Admin-only YouTube Music Artist Source Switcher modal (mirrors ytm-version-modal.js for tracks). */

import { h, icon } from "../core/dom.js";
import { apiRequest, fetchCatalog } from "../core/api.js";
import { mediaUrl } from "../core/config.js";
import { showToast } from "./toast.js";
import { openFluentDialog } from "./dialog.js";

export function openYtmArtistModal(artist, { onUpdated = null } = {}) {
  if (!artist?.id) return;

  const listEl = h("div", { class: "choice-list" });
  let dlg;
  let saving = false;
  let searchSeq = 0;
  let currentChannelId = artist.ytmChannelId || null;

  const queryInput = h("input", {
    type: "search",
    class: "textbox",
    value: String(artist.name || "").trim(),
    placeholder: "Пошук виконавця в YouTube Music (напр. LiSA 織部里沙)…",
  });

  const customUrlInput = h("input", {
    type: "text",
    class: "textbox",
    autocomplete: "off",
    spellcheck: "false",
    value: artist.links?.youtubeMusic || "",
    placeholder: "https://music.youtube.com/channel/UC..., youtube.com/@handle або UC…",
  });

  const includeHikkaCheckbox = h("input", { type: "checkbox", checked: true });
  const hasManualMedia = Boolean(
    (artist.photo && String(artist.photo).startsWith("/media/")) ||
      (artist.banner && String(artist.banner).startsWith("/media/")),
  );
  const overwriteManualCheckbox = h("input", { type: "checkbox", checked: false });

  const manualSubmitBtn = h("button", { type: "submit", class: "btn accent" }, "Замінити");
  const autoBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle",
      title: "Знайти канал автоматично за треками виконавця в каталозі та пошуком",
      onclick: () => runAutoCandidates(),
    },
    icon("sync", "sm"),
    "Автопідбір",
  );
  const searchBtn = h("button", { type: "submit", class: "btn" }, icon("search", "sm"), "Шукати");

  const setBusy = (busy) => {
    saving = busy;
    manualSubmitBtn.disabled = busy;
    autoBtn.disabled = busy;
    searchBtn.disabled = busy;
    listEl.querySelectorAll("button[data-pick-channel]").forEach((b) => {
      if (!b.dataset.isCurrent) b.disabled = busy;
    });
  };

  const applySource = async ({ channelId = null, url = null } = {}) => {
    if (saving) return;
    setBusy(true);
    try {
      const res = await apiRequest(`/api/artists/${encodeURIComponent(artist.id)}/ytm-source`, {
        method: "POST",
        body: {
          channelId,
          url,
          includeHikka: includeHikkaCheckbox.checked,
          overwriteManualMedia: hasManualMedia ? overwriteManualCheckbox.checked : false,
        },
      });
      await fetchCatalog();
      showToast("Профіль виконавця оновлено з нового каналу YouTube Music!", "ok");
      if (typeof onUpdated === "function") onUpdated(res?.item || null);
      dlg.close("updated");
    } catch (err) {
      showToast(err.message || "Не вдалося замінити виконавця", "err");
      setBusy(false);
    }
  };

  const renderCandidates = (items, emptyText) => {
    if (!items.length) {
      listEl.replaceChildren(
        h("div", { class: "empty" }, icon("mic"), h("p", null, emptyText)),
      );
      return;
    }

    listEl.replaceChildren(
      ...items.map((item) => {
        const isCurrent = Boolean(currentChannelId && item.channelId === currentChannelId);
        const ytmHref =
          item.url || (item.channelId ? `https://music.youtube.com/channel/${encodeURIComponent(item.channelId)}` : null);

        const thumb = item.photo
          ? h("img", {
              src: item.photo,
              alt: "",
              class: "ytm-hit-thumb",
              style: { borderRadius: "50%" },
              loading: "lazy",
              referrerpolicy: "no-referrer",
              onerror: (e) => e.currentTarget.replaceWith(h("div", { class: "thumb", style: { borderRadius: "50%" } }, icon("mic"))),
            })
          : h("div", { class: "thumb", style: { borderRadius: "50%" } }, icon("mic"));

        const openLinkBtn = ytmHref
          ? h(
              "a",
              {
                href: ytmHref,
                target: "_blank",
                rel: "noopener noreferrer",
                class: "btn subtle icon-only sm",
                title: "Відкрити канал на YouTube Music",
                "aria-label": "Відкрити канал на YouTube Music",
              },
              icon("open", "sm"),
            )
          : null;

        const pickBtn = h(
          "button",
          {
            type: "button",
            class: `btn sm ${isCurrent ? "" : "accent"}`,
            disabled: isCurrent || saving,
            dataset: { pickChannel: item.channelId, ...(isCurrent ? { isCurrent: "1" } : {}) },
            onclick: () => applySource({ channelId: item.channelId }),
          },
          isCurrent ? "Обрано" : "Обрати",
        );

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
              h(
                "strong",
                {
                  title: item.name || item.channelId,
                  style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" },
                },
                item.name || item.channelId,
                item.source === "tracks"
                  ? h("span", { class: "badge accent" }, "За треками")
                  : null,
              ),
              h(
                "small",
                null,
                [item.subscribers, item.channelId].filter(Boolean).join(" · "),
              ),
            ),
          ),
          h("div", { class: "row-actions choice-item-actions" }, openLinkBtn, pickBtn),
        );
      }),
    );
  };

  const runAutoCandidates = async () => {
    const seq = ++searchSeq;
    listEl.replaceChildren(
      h("div", { class: "empty" }, icon("search"), h("p", null, "Пошук за треками в каталозі та YouTube Music…")),
    );
    try {
      const data = await apiRequest(`/api/artists/${encodeURIComponent(artist.id)}/ytm-candidates`);
      if (seq !== searchSeq) return;
      if (data?.currentChannelId) currentChannelId = data.currentChannelId;
      renderCandidates(
        data?.items || [],
        "Кандидатів не знайдено. Уточніть пошуковий запит або вставте посилання на канал нижче.",
      );
    } catch (err) {
      if (seq !== searchSeq) return;
      listEl.replaceChildren(h("div", { class: "empty" }, h("p", null, err.message || "Помилка пошуку в YTM")));
    }
  };

  const runManualSearch = async () => {
    const q = queryInput.value.trim();
    if (!q) return;
    const seq = ++searchSeq;
    listEl.replaceChildren(
      h("div", { class: "empty" }, icon("search"), h("p", null, "Пошук виконавців у YouTube Music…")),
    );
    try {
      const data = await apiRequest(
        `/api/admin/ytm/search-artists?q=${encodeURIComponent(q)}&limit=10`,
      );
      if (seq !== searchSeq) return;
      renderCandidates(
        data?.items || [],
        "Нічого не знайдено. Спробуйте інший запит або вставте URL каналу / @handle нижче.",
      );
    } catch (err) {
      if (seq !== searchSeq) return;
      listEl.replaceChildren(h("div", { class: "empty" }, h("p", null, err.message || "Помилка пошуку в YTM")));
    }
  };

  const currentAvatarSrc = mediaUrl(artist.photo);
  const currentBar = h(
    "div",
    {
      class: "choice-item",
      style: { marginBottom: "4px", pointerEvents: "auto" },
    },
    h(
      "div",
      { class: "choice-item-info" },
      currentAvatarSrc
        ? h("img", {
            src: currentAvatarSrc,
            alt: "",
            class: "ytm-hit-thumb",
            style: { borderRadius: "50%" },
            referrerpolicy: "no-referrer",
          })
        : h("div", { class: "thumb", style: { borderRadius: "50%" } }, icon("mic")),
      h(
        "div",
        { class: "row-main" },
        h("strong", null, artist.alias ? `${artist.alias} (${artist.name})` : artist.name),
        h(
          "small",
          null,
          currentChannelId
            ? `Поточний канал: ${currentChannelId}`
            : "Канал YouTube Music ще не прив'язано",
        ),
      ),
    ),
    artist.links?.youtubeMusic
      ? h(
          "a",
          {
            href: artist.links.youtubeMusic,
            target: "_blank",
            rel: "noopener noreferrer",
            class: "btn subtle sm",
          },
          icon("open", "sm"),
          "Поточний YTM",
        )
      : null,
  );

  const searchForm = h(
    "form",
    {
      class: "inline-row",
      onsubmit: (e) => {
        e.preventDefault();
        runManualSearch();
      },
    },
    queryInput,
    autoBtn,
    searchBtn,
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
        applySource({ url: raw });
      },
    },
    customUrlInput,
    manualSubmitBtn,
  );

  const optionsRow = h(
    "div",
    {
      style: {
        display: "flex",
        flexWrap: "wrap",
        gap: "14px",
        alignItems: "center",
        fontSize: "var(--fs-caption, 12px)",
        color: "var(--text-2)",
      },
    },
    h(
      "label",
      { style: { display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" } },
      includeHikkaCheckbox,
      "Також підтягнути українську біографію з Hikka",
    ),
    hasManualMedia
      ? h(
          "label",
          { style: { display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" } },
          overwriteManualCheckbox,
          "Замінити завантажене вручну фото / банер",
        )
      : null,
  );

  dlg = openFluentDialog({
    title: `Замінити виконавця: ${artist.alias || artist.name}`,
    subtitle: "Оберіть правильний канал YouTube Music зі списку або вставте посилання — фото, банер, біо і підписники оновляться автоматично",
    wide: true,
    body: [currentBar, searchForm, listEl, manualForm, optionsRow],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, "Закрити"),
    ],
  });

  runAutoCandidates();
}
