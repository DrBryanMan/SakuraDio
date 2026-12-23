/** Song Proposals view (/requests): sakuradio-next Fluent layout + Smart YTM autofill search + voting. */

import { createPosterEl, fmtDuration, h, icon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { store, subscribe } from "../core/store.js";
import { apiRequest, fetchCatalog } from "../core/api.js";
import { createAutocomplete } from "../components/autocomplete.js";
import { openConfirmDialog, openFluentDialog } from "../components/dialog.js";
import { hasAnimeInCatalog, renderAnimeLink, typeChipClass } from "../components/anime-cards.js";
import { getAnimeOriginalTitle } from "../core/catalog-logic.js";
import { getAnimeTitleLang } from "../core/theme.js";
import { showToast } from "../components/toast.js";
import { createTrackReports } from "./track-reports.js";

export function mountRequestsView(container) {
  let activeMode = "songs";
  let reviewCount = 0;
  let proposals = [];
  let activeFilter = "all"; // all | pending | approved | rejected
  let selectedFile = null;
  let submitting = false;

  let animeProposals = [];
  let activeAnimeFilter = "all"; // all | pending | approved | rejected
  let animeLookupPreview = null;
  let animeLookupQuery = "";
  let animeLookupBusy = false;
  let animeSubmitting = false;

  const modeTabsEl = h("div", { class: "segmented req-mode-tabs", role: "tablist", "aria-label": "Тип запитів" });
  const listWrap = h("div", { class: "req-list", style: { padding: "0 14px 14px" } });
  const tabsWrap = h("div", { class: "selector-bar", role: "tablist" });
  const animeListWrap = h("div", { class: "req-list", style: { padding: "0 14px 14px" } });
  const animeTabsWrap = h("div", { class: "selector-bar", role: "tablist" });

  // Form inputs
  const titleInput = h("input", {
    type: "text",
    class: "textbox",
    required: true,
    maxlength: 60,
    placeholder: "Наприклад: BLOODY STREAM",
  });

  const artistAc = createAutocomplete({
    required: true,
    maxLength: 60,
    placeholder: "Ім'я або псевдонім виконавця",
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

  const animeAc = createAutocomplete({
    required: true,
    maxLength: 100,
    placeholder: "Назва аніме",
    getOptions: (q) => {
      const needle = q.trim().toLowerCase();
      return (store.catalog.animes || [])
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
          };
        });
    },
  });

  const ytmInput = h("input", {
    type: "url",
    class: "textbox",
    maxlength: 150,
    placeholder: "https://music.youtube.com/watch?v=...",
  });
  const spInput = h("input", {
    type: "url",
    class: "textbox",
    maxlength: 150,
    placeholder: "https://open.spotify.com/track/...",
  });
  const noteInput = h("input", {
    type: "text",
    class: "textbox",
    maxlength: 200,
    placeholder: "Коментар (необов'язково, напр. «1 опенінг» або примітка)",
  });

  const fileInput = h("input", {
    type: "file",
    accept: ".mp3,.ogg,.wav,.flac,.m4a,.aac,audio/*",
    hidden: true,
  });
  const fileTitle = h("strong", null, "Перетягніть аудіофайл або натисніть");
  const fileSub = h("span", { class: "field-hint" }, "mp3, ogg, wav, flac, m4a, aac до 30 МБ");
  const clearFileBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle icon-only sm",
      hidden: true,
      "aria-label": "Прибрати файл",
      onclick: (e) => {
        e.stopPropagation();
        setFile(null);
      },
    },
    icon("dismiss", "sm"),
  );

  let dropzone;
  const setFile = (f) => {
    selectedFile = f || null;
    fileInput.value = "";
    fileTitle.textContent = selectedFile
      ? selectedFile.name
      : "Перетягніть аудіофайл або натисніть";
    fileSub.textContent = selectedFile
      ? "Файл готовий до завантаження"
      : "mp3, ogg, wav, flac, m4a, aac до 30 МБ";
    clearFileBtn.hidden = !selectedFile;
    if (dropzone) dropzone.classList.toggle("has-file", Boolean(selectedFile));
  };

  fileInput.addEventListener("change", () => {
    if (fileInput.files?.[0]) setFile(fileInput.files[0]);
  });

  dropzone = h(
    "div",
    {
      class: "file-drop",
      tabindex: "0",
      role: "button",
      onclick: () => fileInput.click(),
      onkeydown: (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          fileInput.click();
        }
      },
      ondragover: (e) => {
        e.preventDefault();
        dropzone.classList.add("drag-over");
      },
      ondragleave: () => dropzone.classList.remove("drag-over"),
      ondrop: (e) => {
        e.preventDefault();
        dropzone.classList.remove("drag-over");
        const f = e.dataTransfer?.files?.[0];
        if (f) setFile(f);
      },
    },
    icon("upload"),
    h("div", { class: "file-drop-text" }, fileTitle, fileSub),
    clearFileBtn,
    fileInput,
  );

  // Smart YouTube Music quick autofill search
  const ytmQueryInput = h("input", {
    type: "search",
    class: "textbox",
    placeholder: "Знайти пісню на YouTube Music…",
  });
  const ytmResultsWrap = h("div", { class: "ytm-quick-results", hidden: true });

  const runYtmQuickSearch = async (e) => {
    e?.preventDefault();
    const q = ytmQueryInput.value.trim();
    if (!q) return;
    ytmResultsWrap.hidden = false;
    ytmResultsWrap.replaceChildren(h("div", { class: "field-hint" }, "Пошук у YouTube Music…"));
    try {
      const data = await apiRequest(`/api/ytm/search?q=${encodeURIComponent(q)}&filter=songs&limit=6`);
      const items = data?.items || [];
      if (!items.length) {
        ytmResultsWrap.replaceChildren(
          h("div", { class: "field-hint" }, "Нічого не знайдено — заповніть форму вручну або додайте файл."),
        );
        return;
      }
      ytmResultsWrap.replaceChildren(
        ...items.map((item) =>
          h(
            "button",
            {
              type: "button",
              class: "ytm-hit",
              onclick: () => {
                titleInput.value = (item.title || "").slice(0, 60);
                artistAc.input.value = (item.artist || "").slice(0, 60);
                ytmInput.value = (item.url || "").slice(0, 150);
                ytmResultsWrap.hidden = true;
                showToast("Поля заповнено з YouTube Music!", "ok");
              },
            },
            item.thumbnail
              ? h("img", { src: item.thumbnail, alt: "", class: "ytm-hit-thumb", loading: "lazy" })
              : h("div", { class: "thumb" }, icon("music")),
            h(
              "div",
              { class: "row-main" },
              h("strong", null, item.title),
              h("small", null, [item.artist, item.duration ? fmtDuration(item.duration) : ""].filter(Boolean).join(" · ")),
            ),
            h("span", { class: "badge accent" }, "Підставити"),
          ),
        ),
      );
    } catch (err) {
      ytmResultsWrap.replaceChildren(h("div", { class: "field-hint" }, err.message));
    }
  };

  const submitBtn = h("button", { type: "submit", class: "btn accent" }, icon("add", "sm"), "Запропонувати");

  const submitForm = h(
    "form",
    {
      class: "proposal-form",
      onsubmit: async (e) => {
        e.preventDefault();
        if (submitting) return;
        const titleVal = titleInput.value.trim();
        const artistVal = artistAc.input.value.trim();
        const animeVal = animeAc.input.value.trim();
        if (!titleVal || !artistVal || !animeVal) {
          showToast("Назва пісні, виконавець та аніме обов'язкові", "err");
          return;
        }
        submitting = true;
        submitBtn.disabled = true;
        submitBtn.textContent = "Надсилання…";
        try {
          const fd = new FormData();
          fd.append("nick", store.nick || t.common.anonymous);
          fd.append("title", titleVal);
          fd.append("artist", artistVal);
          fd.append("anime", animeVal);
          if (ytmInput.value.trim()) fd.append("linkYoutubeMusic", ytmInput.value.trim());
          if (spInput.value.trim()) fd.append("linkSpotify", spInput.value.trim());
          if (noteInput.value.trim()) fd.append("note", noteInput.value.trim());
          if (selectedFile) fd.append("file", selectedFile);

          await apiRequest("/api/proposals", { method: "POST", body: fd });
          showToast(t.requests.submitSuccess, "ok");
          submitForm.reset();
          setFile(null);
          ytmResultsWrap.hidden = true;
          await loadProposals();
        } catch (err) {
          showToast(err.message || "Не вдалося надіслати заявку", "err");
        } finally {
          submitting = false;
          submitBtn.disabled = false;
          submitBtn.replaceChildren(icon("add", "sm"), "Запропонувати");
        }
      },
    },
    h("div", { class: "field" }, h("label", { class: "req" }, "Назва пісні"), titleInput),
    h("div", { class: "field" }, h("label", { class: "req" }, "Виконавець"), artistAc.wrap),
    h("div", { class: "field" }, h("label", { class: "req" }, "Аніме"), animeAc.wrap),
    h("div", { class: "field" }, h("label", null, "Посилання YouTube Music"), ytmInput),
    h("div", { class: "field" }, h("label", null, "Посилання Spotify"), spInput),
    h("div", { class: "field" }, h("label", null, "Коментар"), noteInput),
    h("div", { class: "field" }, h("label", null, "Аудіофайл (якщо пісні немає на YTM)"), dropzone),
    submitBtn,
  );

  const openRejectDialog = (proposal) => {
    const reasonInput = h("input", {
      type: "text",
      class: "textbox",
      maxlength: 200,
      placeholder: "Без причини",
      autofocus: true,
    });
    let dlg;
    const doReject = async (e) => {
      e?.preventDefault();
      try {
        await apiRequest(`/api/proposals/${encodeURIComponent(proposal.id)}/reject`, {
          method: "POST",
          body: { reason: reasonInput.value.trim() || "Без причини" },
        });
        showToast("Заявку відхилено", "info");
        dlg.close();
        await loadProposals();
      } catch (err) {
        showToast(err.message, "err");
      }
    };
    dlg = openFluentDialog({
      title: `Відхилити: ${proposal.title}`,
      body: [
        h(
          "form",
          { onsubmit: doReject },
          h("div", { class: "field" }, h("label", null, "Причина відхилення"), reasonInput),
        ),
      ],
      footer: [
        h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
        h("button", { type: "button", class: "btn danger", onclick: doReject }, "Відхилити"),
      ],
    });
  };

  const renderTabsAndList = () => {
    const counts = {
      all: proposals.length,
      pending: proposals.filter((p) => p.status === "pending").length,
      approved: proposals.filter((p) => p.status === "approved").length,
      rejected: proposals.filter((p) => p.status === "rejected").length,
    };

    const tabDefs = [
      { key: "all", label: t.requests.tabAll },
      { key: "pending", label: t.requests.tabPending },
      { key: "approved", label: t.requests.tabApproved },
      { key: "rejected", label: t.requests.tabRejected },
    ];

    tabsWrap.replaceChildren(
      ...tabDefs.map((tab) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(activeFilter === tab.key),
            onclick: () => {
              activeFilter = tab.key;
              renderTabsAndList();
            },
          },
          tab.label,
          h("span", { class: "count" }, String(counts[tab.key])),
        ),
      ),
    );

    const visible =
      activeFilter === "all" ? proposals : proposals.filter((p) => p.status === activeFilter);

    if (!visible.length) {
      listWrap.replaceChildren(h("div", { class: "empty" }, icon("requests"), h("p", null, t.requests.empty)));
      return;
    }

    listWrap.replaceChildren(
      ...visible.map((p) => {
        const statusBadge =
          p.status === "approved"
            ? h("span", { class: "badge success" }, t.requests.statusApproved)
            : p.status === "rejected"
            ? h("span", { class: "badge critical" }, t.requests.statusRejected)
            : h("span", { class: "badge caution" }, t.requests.statusPending);

        const canVote = p.status === "pending" && !store.session.isAdmin;
        const voteBtn = canVote
          ? h(
              "button",
              {
                type: "button",
                class: `btn sm${p.hasVoted ? " voted" : ""}`,
                title: p.hasVoted ? "Зняти голос" : "Підтримати заявку",
                "aria-label": p.hasVoted ? "Зняти голос" : "Підтримати заявку",
                onclick: async () => {
                  try {
                    await apiRequest(`/api/proposals/${encodeURIComponent(p.id)}/vote`, {
                      method: "POST",
                      body: { vote: !p.hasVoted },
                    });
                    await loadProposals();
                  } catch (err) {
                    showToast(err.message, "err");
                  }
                },
              },
              icon(p.hasVoted ? "minus" : "add", "sm"),
            )
          : null;

        const adminActions = [];
        if (store.session.isAdmin) {
          if (p.status === "pending") {
            adminActions.push(
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm accent",
                  onclick: async () => {
                    try {
                      await apiRequest(`/api/proposals/${encodeURIComponent(p.id)}/approve`, { method: "POST" });
                      showToast("Заявку схвалено!", "ok");
                      await Promise.all([loadProposals(), fetchCatalog().catch(() => {})]);
                    } catch (err) {
                      showToast(err.message, "err");
                    }
                  },
                },
                icon("check", "sm"),
                "Схвалити",
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm danger",
                  onclick: () => openRejectDialog(p),
                },
                icon("dismiss", "sm"),
                "Відхилити",
              ),
            );
          } else {
            adminActions.push(
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm danger",
                  onclick: async () => {
                    const ok = await openConfirmDialog({
                      title: "Видалити заявку",
                      message: `Видалити заявку «${p.title}» назавжди?`,
                      confirmLabel: t.common.delete,
                    });
                    if (!ok) return;
                    try {
                      await apiRequest(`/api/proposals/${encodeURIComponent(p.id)}`, { method: "DELETE" });
                      showToast("Заявку видалено", "ok");
                      await loadProposals();
                    } catch (err) {
                      showToast(err.message, "err");
                    }
                  },
                },
                icon("delete", "sm"),
                t.common.delete,
              ),
            );
          }
        }

        return h(
          "article",
          { class: "card req-card" },
          h(
            "div",
            { class: "vote" },
            h("span", { class: "num mono" }, String(p.votesCount)),
            voteBtn,
          ),
          h(
            "div",
            { class: "req-body" },
            h(
              "div",
              { class: "req-top" },
              h("span", { class: "req-title" }, p.title),
              statusBadge,
            ),
            h("div", { class: "req-artist t-caption" }, `${p.artist} · запропонував @${p.nick}`),
            h(
              "div",
              { class: "req-links" },
              p.anime
                ? hasAnimeInCatalog(p.anime)
                  ? renderAnimeLink(p.anime, { className: "badge anime-badge-link" })
                  : h("span", { class: "badge" }, p.anime)
                : null,
              p.hasFile ? h("span", { class: "badge success" }, "Файл") : null,
              p.linkYoutubeMusic
                ? h(
                    "a",
                    {
                      href: p.linkYoutubeMusic,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      class: "badge icon-badge ytm",
                      title: "Відкрити у YouTube Music",
                      "aria-label": "YouTube Music",
                    },
                    icon("ytm", "sm"),
                  )
                : null,
              p.linkSpotify
                ? h(
                    "a",
                    {
                      href: p.linkSpotify,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      class: "badge icon-badge spotify",
                      title: "Відкрити у Spotify",
                      "aria-label": "Spotify",
                    },
                    icon("spotify", "sm"),
                  )
                : null,
            ),
            p.note ? h("div", { class: "t-caption text-2 anime-req-note" }, `«${p.note}»`) : null,
            p.status === "rejected" && p.rejectReason
              ? h("div", { class: "req-reason" }, `Причина: ${p.rejectReason}`)
              : null,
            adminActions.length ? h("div", { class: "req-admin-actions" }, ...adminActions) : null,
          ),
        );
      }),
    );
  };

  const loadProposals = async () => {
    try {
      const data = await apiRequest("/api/proposals?status=all");
      proposals = Array.isArray(data?.items) ? data.items : [];
      renderTabsAndList();
      renderModeTabs();
    } catch (err) {
      listWrap.replaceChildren(h("div", { class: "empty" }, h("p", null, err.message || "Не вдалося завантажити заявки")));
    }
  };

  // ── Anime Title Proposals (by MAL ID or Hikka slug) ────────────────────────
  const animeQueryInput = h("input", {
    type: "search",
    class: "textbox",
    maxlength: 300,
    placeholder: "MAL ID (напр. 1535), Hikka slug або посилання…",
    "aria-label": "MAL ID або Hikka slug аніме",
  });
  const animeLookupBtn = h(
    "button",
    { type: "submit", class: "btn accent" },
    icon("search", "sm"),
    "Знайти",
  );
  const animeNoteInput = h("input", {
    type: "text",
    class: "textbox",
    maxlength: 200,
    placeholder: "Коментар (необов'язково, напр. «крутий опенінг»)",
  });
  const animePreviewHost = h("div", { class: "anime-req-preview-host" });

  const renderAnimePreview = () => {
    if (animeLookupBusy) {
      animePreviewHost.replaceChildren(
        h("div", { class: "anime-req-preview-empty" }, "Пошук інформації на Hikka / MyAnimeList…"),
      );
      return;
    }
    if (!animeLookupPreview) {
      animePreviewHost.replaceChildren(
        h(
          "div",
          { class: "anime-req-preview-empty" },
          "Введіть MAL ID, Hikka slug або вставте посилання на сторінку аніме, щоб підтягнути інформацію та створити запит.",
        ),
      );
      return;
    }

    const p = animeLookupPreview;
    const subMeta = [
      p.titleUa && p.title !== p.titleUa ? p.title : null,
      p.year ? String(p.year) : null,
      p.malId ? `MAL #${p.malId}` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    const themes = Array.isArray(p.themesPreview) ? p.themesPreview : [];
    const opCnt = themes.filter((th) => String(th.type || "").toUpperCase() === "OP").length;
    const edCnt = themes.filter((th) => String(th.type || "").toUpperCase() === "ED").length;
    const ostCnt = themes.filter((th) => {
      const tp = String(th.type || "").toUpperCase();
      return tp !== "OP" && tp !== "ED";
    }).length;
    const countSummary = [
      opCnt ? `${opCnt} OP` : null,
      edCnt ? `${edCnt} ED` : null,
      ostCnt ? `${ostCnt} OST` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    const previewThemesEl = themes.length
      ? h(
          "div",
          { class: "anime-req-tracks-box" },
          h(
            "div",
            { class: "anime-req-tracks-head" },
            h("span", { class: "anime-req-tracks-label" }, icon("music", "sm"), "Треки до парсингу"),
            countSummary ? h("span", { class: "t-caption text-2 mono" }, countSummary) : null,
          ),
          h(
            "div",
            { class: "anime-req-tracks-list" },
            ...themes.map((th) => {
              const tp = String(th.type || "OST").toUpperCase();
              const lbl = (tp === "OP" || tp === "ED") && th.typeNumber ? `${tp} ${th.typeNumber}` : tp;
              const artistsStr = Array.isArray(th.artists) && th.artists.length ? th.artists.join(", ") : "";
              return h(
                "div",
                { class: "anime-req-track-row" },
                h("span", { class: typeChipClass(tp) }, lbl),
                h(
                  "div",
                  { class: "anime-req-track-info" },
                  h("strong", { title: th.title }, th.title),
                  artistsStr ? h("small", { title: artistsStr }, artistsStr) : null,
                ),
              );
            }),
          ),
        )
      : null;

    let actionBlock;
    if (p.alreadyInCatalog) {
      actionBlock = h(
        "div",
        { class: "anime-req-notice is-ok" },
        h("span", { class: "badge success" }, icon("check", "sm"), "Вже є в каталозі"),
        renderAnimeLink(p.displayTitle || p.title, { className: "btn sm" }),
      );
    } else if (p.existingProposalId) {
      actionBlock = h(
        "div",
        { class: "anime-req-notice is-warn" },
        h("span", { class: "badge caution" }, "Запит уже є в черзі"),
        h("span", { class: "t-caption text-2" }, "Підтримайте його голосом у списку праворуч."),
      );
    } else {
      const submitAnimeBtn = h(
        "button",
        {
          type: "button",
          class: "btn accent",
          disabled: animeSubmitting,
          onclick: async () => {
            if (animeSubmitting) return;
            animeSubmitting = true;
            submitAnimeBtn.disabled = true;
            submitAnimeBtn.textContent = "Надсилання…";
            try {
              const queryToSend = p.malId ? String(p.malId) : p.hikkaSlug || animeLookupQuery;
              await apiRequest("/api/anime-proposals", {
                method: "POST",
                body: {
                  query: queryToSend,
                  nick: store.nick || t.common.anonymous,
                  note: animeNoteInput.value.trim() || null,
                },
              });
              showToast("Запит на аніме-тайтл створено!", "ok");
              animeLookupPreview = null;
              animeLookupQuery = "";
              animeQueryInput.value = "";
              animeNoteInput.value = "";
              renderAnimePreview();
              await loadAnimeProposals();
            } catch (err) {
              showToast(err.message || "Не вдалося створити запит", "err");
            } finally {
              animeSubmitting = false;
              renderAnimePreview();
            }
          },
        },
        icon("add", "sm"),
        "Подати запит на тайтл",
      );
      actionBlock = h(
        "div",
        { class: "anime-req-submit-box" },
        h("div", { class: "field" }, h("label", null, "Коментар"), animeNoteInput),
        submitAnimeBtn,
      );
    }

    animePreviewHost.replaceChildren(
      h(
        "div",
        { class: "anime-req-preview-card" },
        h(
          "div",
          { class: "anime-req-preview-top" },
          createPosterEl(p.poster, p.displayTitle || p.title, "thumb poster"),
          h(
            "div",
            { class: "anime-req-preview-meta" },
            h("strong", null, p.displayTitle || p.title),
            subMeta ? h("small", { class: "text-2" }, subMeta) : null,
            h(
              "div",
              { class: "req-links" },
              h("span", { class: "badge accent" }, `Знайдено тем: ${p.themesCount || 0}`),
              p.hikkaSlug
                ? h(
                    "a",
                    {
                      href: `https://hikka.io/anime/${encodeURIComponent(p.hikkaSlug)}`,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      class: "badge anime-req-slug-badge",
                      title: `Hikka: ${p.hikkaSlug}`,
                    },
                    h("span", null, `Hikka: ${p.hikkaSlug}`),
                  )
                : null,
            ),
          ),
        ),
        previewThemesEl,
        actionBlock,
      ),
    );
  };

  const runAnimeLookup = async (e) => {
    e?.preventDefault();
    const q = animeQueryInput.value.trim();
    if (!q || animeLookupBusy) return;
    animeLookupBusy = true;
    animeLookupQuery = q;
    animeLookupPreview = null;
    animeLookupBtn.disabled = true;
    renderAnimePreview();
    try {
      const res = await apiRequest(`/api/anime-proposals/lookup?q=${encodeURIComponent(q)}`);
      animeLookupPreview = res?.item || null;
    } catch (err) {
      animeLookupPreview = null;
      showToast(err.message || "Не вдалося знайти аніме", "err");
    } finally {
      animeLookupBusy = false;
      animeLookupBtn.disabled = false;
      renderAnimePreview();
    }
  };

  const openRejectAnimeDialog = (proposal) => {
    const reasonInput = h("input", {
      type: "text",
      class: "textbox",
      maxlength: 200,
      placeholder: "Без причини",
      autofocus: true,
    });
    let dlg;
    const doReject = async (e) => {
      e?.preventDefault();
      try {
        await apiRequest(`/api/anime-proposals/${encodeURIComponent(proposal.id)}/reject`, {
          method: "POST",
          body: { reason: reasonInput.value.trim() || "Без причини" },
        });
        showToast("Запит на тайтл відхилено", "info");
        dlg.close();
        await loadAnimeProposals();
      } catch (err) {
        showToast(err.message, "err");
      }
    };
    dlg = openFluentDialog({
      title: `Відхилити: ${proposal.displayTitle || proposal.title}`,
      body: [
        h(
          "form",
          { onsubmit: doReject },
          h("div", { class: "field" }, h("label", null, "Причина відхилення"), reasonInput),
        ),
      ],
      footer: [
        h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
        h("button", { type: "button", class: "btn danger", onclick: doReject }, "Відхилити"),
      ],
    });
  };

  const renderAnimeTabsAndList = () => {
    const counts = {
      all: animeProposals.length,
      pending: animeProposals.filter((p) => p.status === "pending").length,
      approved: animeProposals.filter((p) => p.status === "approved").length,
      rejected: animeProposals.filter((p) => p.status === "rejected").length,
    };

    const tabDefs = [
      { key: "all", label: t.requests.tabAll },
      { key: "pending", label: t.requests.tabPending },
      { key: "approved", label: t.requests.tabApproved },
      { key: "rejected", label: t.requests.tabRejected },
    ];

    animeTabsWrap.replaceChildren(
      ...tabDefs.map((tab) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(activeAnimeFilter === tab.key),
            onclick: () => {
              activeAnimeFilter = tab.key;
              renderAnimeTabsAndList();
            },
          },
          tab.label,
          h("span", { class: "count" }, String(counts[tab.key])),
        ),
      ),
    );

    const visible =
      activeAnimeFilter === "all"
        ? animeProposals
        : animeProposals.filter((p) => p.status === activeAnimeFilter);

    if (!visible.length) {
      animeListWrap.replaceChildren(
        h("div", { class: "empty" }, icon("requests"), h("p", null, "Поки немає запитів на аніме-тайтли")),
      );
      return;
    }

    animeListWrap.replaceChildren(
      ...visible.map((p) => {
        const statusBadge =
          p.status === "approved"
            ? h("span", { class: "badge success" }, t.requests.statusApproved)
            : p.status === "rejected"
            ? h("span", { class: "badge critical" }, t.requests.statusRejected)
            : h("span", { class: "badge caution" }, t.requests.statusPending);

        const canVote = p.status === "pending" && !store.session.isAdmin;
        const voteBtn = canVote
          ? h(
              "button",
              {
                type: "button",
                class: `btn sm${p.hasVoted ? " voted" : ""}`,
                title: p.hasVoted ? "Зняти голос" : "Підтримати запит",
                "aria-label": p.hasVoted ? "Зняти голос" : "Підтримати запит",
                onclick: async () => {
                  try {
                    await apiRequest(`/api/anime-proposals/${encodeURIComponent(p.id)}/vote`, {
                      method: "POST",
                      body: { vote: !p.hasVoted },
                    });
                    await loadAnimeProposals();
                  } catch (err) {
                    showToast(err.message, "err");
                  }
                },
              },
              icon(p.hasVoted ? "minus" : "add", "sm"),
            )
          : null;

        const adminActions = [];
        if (store.session.isAdmin) {
          if (p.status === "pending") {
            const approveBtn = h(
              "button",
              {
                type: "button",
                class: "btn sm accent",
                onclick: async () => {
                  approveBtn.disabled = true;
                  approveBtn.textContent = "Парсинг…";
                  try {
                    const res = await apiRequest(
                      `/api/anime-proposals/${encodeURIComponent(p.id)}/approve`,
                      { method: "POST" },
                    );
                    const imp = res?.imported || {};
                    showToast(
                      `Тайтл «${imp.title || p.displayTitle}» додано: +${imp.tracksAdded ?? 0} треків!`,
                      "ok",
                    );
                    await Promise.all([loadAnimeProposals(), fetchCatalog().catch(() => {})]);
                  } catch (err) {
                    showToast(err.message || "Не вдалося імпортувати тайтл", "err");
                    approveBtn.disabled = false;
                    approveBtn.replaceChildren(icon("check", "sm"), "Прийняти і запарсити");
                  }
                },
              },
              icon("check", "sm"),
              "Прийняти і запарсити",
            );
            adminActions.push(
              approveBtn,
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm danger",
                  onclick: () => openRejectAnimeDialog(p),
                },
                icon("dismiss", "sm"),
                "Відхилити",
              ),
            );
          } else {
            adminActions.push(
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm danger",
                  onclick: async () => {
                    const ok = await openConfirmDialog({
                      title: "Видалити запит",
                      message: `Видалити запит на «${p.displayTitle || p.title}» назавжди?`,
                      confirmLabel: t.common.delete,
                    });
                    if (!ok) return;
                    try {
                      await apiRequest(`/api/anime-proposals/${encodeURIComponent(p.id)}`, {
                        method: "DELETE",
                      });
                      showToast("Запит видалено", "ok");
                      await loadAnimeProposals();
                    } catch (err) {
                      showToast(err.message, "err");
                    }
                  },
                },
                icon("delete", "sm"),
                t.common.delete,
              ),
            );
          }
        }

        const subParts = [
          p.titleUa && p.title !== p.titleUa ? p.title : null,
          p.year ? String(p.year) : null,
          `запропонував @${p.nick}`,
        ].filter(Boolean);

        return h(
          "article",
          { class: "card req-card anime-req-card" },
          h(
            "div",
            { class: "vote" },
            h("span", { class: "num mono" }, String(p.votesCount)),
            voteBtn,
          ),
          createPosterEl(p.poster, p.displayTitle || p.title, "thumb poster anime-req-poster"),
          h(
            "div",
            { class: "req-body" },
            h(
              "div",
              { class: "req-top" },
              h("span", { class: "req-title" }, p.displayTitle || p.title),
              statusBadge,
            ),
            h("div", { class: "req-artist t-caption" }, subParts.join(" · ")),
            h(
              "div",
              { class: "req-links" },
              p.themesCount > 0 ? h("span", { class: "badge" }, `Тем: ${p.themesCount}`) : null,
              p.malId
                ? h(
                    "a",
                    {
                      href: `https://myanimelist.net/anime/${p.malId}`,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      class: "badge",
                    },
                    `MAL #${p.malId}`,
                  )
                : null,
              p.hikkaSlug
                ? h(
                    "a",
                    {
                      href: `https://hikka.io/anime/${encodeURIComponent(p.hikkaSlug)}`,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      class: "badge",
                    },
                    "Hikka",
                  )
                : null,
              p.status === "approved" && hasAnimeInCatalog(p.displayTitle || p.title)
                ? renderAnimeLink(p.displayTitle || p.title, { className: "badge success anime-badge-link" })
                : null,
            ),
            p.note ? h("div", { class: "t-caption text-2 anime-req-note" }, `«${p.note}»`) : null,
            p.status === "rejected" && p.rejectReason
              ? h("div", { class: "req-reason" }, `Причина: ${p.rejectReason}`)
              : null,
            adminActions.length ? h("div", { class: "req-admin-actions" }, ...adminActions) : null,
          ),
        );
      }),
    );
  };

  const loadAnimeProposals = async () => {
    try {
      const data = await apiRequest("/api/anime-proposals?status=all");
      animeProposals = Array.isArray(data?.items) ? data.items : [];
      renderAnimeTabsAndList();
      renderModeTabs();
    } catch (err) {
      animeListWrap.replaceChildren(
        h("div", { class: "empty" }, h("p", null, err.message || "Не вдалося завантажити запити на тайтли")),
      );
    }
  };

  const songsGrid = h(
    "div",
    { class: "requests-grid" },
    h(
      "section",
      { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, icon("add"), "Додати нову пісню")),
      h(
        "div",
        { class: "ytm-quick-box" },
        h("div", { class: "t-caption", style: { fontWeight: "600" } }, "Швидкий пошук у YouTube Music"),
        h(
          "form",
          { class: "inline-row", onsubmit: runYtmQuickSearch },
          ytmQueryInput,
          h("button", { type: "submit", class: "btn sm accent" }, icon("search", "sm"), "Знайти"),
        ),
        ytmResultsWrap,
      ),
      submitForm,
    ),
    h(
      "section",
      { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, icon("requests"), "Список пропозицій"), tabsWrap),
      listWrap,
    ),
  );

  const animesGrid = h(
    "div",
    { class: "requests-grid", hidden: true },
    h(
      "section",
      { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, icon("catalog"), "Запропонувати аніме-тайтл")),
      h(
        "div",
        { class: "anime-req-form-body" },
        h(
          "form",
          { class: "inline-row", onsubmit: runAnimeLookup },
          animeQueryInput,
          animeLookupBtn,
        ),
        animePreviewHost,
      ),
    ),
    h(
      "section",
      { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, icon("requests"), "Запити на тайтли"), animeTabsWrap),
      animeListWrap,
    ),
  );

  const reviews = createTrackReports((count) => {
    reviewCount = count;
    renderModeTabs();
  });

  const setMode = (id) => {
    if (id !== activeMode) {
      const url = new URL(window.location.href);
      if (id === "songs") url.searchParams.delete("tab");
      else url.searchParams.set("tab", id);
      if (url.searchParams.get("preset") === "reupload") url.searchParams.delete("preset");
      window.history.replaceState(window.history.state, "", url);
    }
    activeMode = id;
    songsGrid.hidden = id !== "songs";
    animesGrid.hidden = id !== "animes";
    reviews.grid.hidden = id !== "reports";
    renderModeTabs();
    if (id === "reports") reviews.refresh();
  };

  const renderModeTabs = () => {
    const pendingSongs = proposals.filter((p) => p.status === "pending").length;
    const pendingAnimes = animeProposals.filter((p) => p.status === "pending").length;
    const defs = [
      { id: "songs", label: "Пісні", count: pendingSongs },
      { id: "animes", label: "Аніме-тайтли", count: pendingAnimes },
      { id: "reports", label: "Скарги", count: reviewCount },
    ];
    modeTabsEl.replaceChildren(
      ...defs.map((d) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(activeMode === d.id),
            class: activeMode === d.id ? "is-active" : "",
            onclick: () => setMode(d.id),
          },
          d.label,
          d.count > 0 ? h("span", { class: "count" }, String(d.count)) : null,
        ),
      ),
    );
  };

  container.replaceChildren(
    h(
      "header",
      { class: "page-head" },
      h(
        "div",
        { class: "grow" },
        h("h1", null, t.nav.requests),
        h("p", null, "Запропонуйте нову пісню чи аніме або повідомте про помилку в треку з каталогу."),
      ),
      modeTabsEl,
    ),
    songsGrid,
    animesGrid,
    reviews.grid,
  );

  renderAnimePreview();

  const params = new URLSearchParams(window.location.search);
  const tab = params.get("tab");
  setMode(tab === "reports" || params.get("preset") === "reupload" ? "reports" : tab === "animes" ? "animes" : "songs");
  if (store.session.isAdmin && activeMode !== "reports") reviews.refresh();
  if (activeMode === "reports" && params.get("track")) reviews.selectTrack(params.get("track"), params.get("played"));

  const unsubSession = subscribe("session", () => {
    renderTabsAndList();
    renderAnimeTabsAndList();
    reviews.refresh();
  });
  const unsubReview = subscribe("trackReview", reviews.refresh);
  loadProposals();
  loadAnimeProposals();

  return () => {
    unsubSession();
    unsubReview();
  };
}
