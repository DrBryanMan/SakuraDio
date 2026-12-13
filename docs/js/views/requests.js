/** Song Proposals view (/requests): sakuradio-next Fluent layout + Smart YTM autofill search + voting. */

import { fmtDuration, h, icon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { store, subscribe } from "../core/store.js";
import { apiRequest, fetchCatalog } from "../core/api.js";
import { createAutocomplete } from "../components/autocomplete.js";
import { openConfirmDialog, openFluentDialog } from "../components/dialog.js";
import { hasAnimeInCatalog, renderAnimeLink } from "../components/anime-cards.js";
import { getAnimeOriginalTitle } from "../core/catalog-logic.js";
import { getAnimeTitleLang } from "../core/theme.js";
import { showToast } from "../components/toast.js";

export function mountRequestsView(container) {
  let proposals = [];
  let activeFilter = "all"; // all | pending | approved | rejected
  let selectedFile = null;
  let submitting = false;

  const listWrap = h("div", { class: "req-list", style: { padding: "0 14px 14px" } });
  const tabsWrap = h("div", { class: "selector-bar", role: "tablist" });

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
    maxLength: 100,
    placeholder: "Назва аніме (необов'язково)",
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
        submitting = true;
        submitBtn.disabled = true;
        submitBtn.textContent = "Надсилання…";
        try {
          const fd = new FormData();
          fd.append("nick", store.nick || t.common.anonymous);
          fd.append("title", titleInput.value.trim());
          fd.append("artist", artistAc.input.value.trim());
          if (animeAc.input.value.trim()) fd.append("anime", animeAc.input.value.trim());
          if (ytmInput.value.trim()) fd.append("linkYoutubeMusic", ytmInput.value.trim());
          if (spInput.value.trim()) fd.append("linkSpotify", spInput.value.trim());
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
    h("div", { class: "field" }, h("label", { class: "req" }, null, "Аніме"), animeAc.wrap),
    h("div", { class: "field" }, h("label", null, "Посилання YouTube Music"), ytmInput),
    h("div", { class: "field" }, h("label", null, "Посилання Spotify"), spInput),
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
      listWrap.replaceChildren(h("div", { class: "empty" }, icon("sparkle"), h("p", null, t.requests.empty)));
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
    } catch (err) {
      listWrap.replaceChildren(h("div", { class: "empty" }, h("p", null, err.message || "Не вдалося завантажити заявки")));
    }
  };

  container.replaceChildren(
    h(
      "header",
      { class: "page-head" },
      h(
        "div",
        { class: "grow" },
        h("h1", null, t.nav.requests),
        h("p", null, "Запропонуйте нову аніме-пісню до бази або підтримайте заявки інших слухачів"),
      ),
    ),
    h(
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
        h("div", { class: "card-head" }, h("h2", null, icon("sparkle"), "Список пропозицій"), tabsWrap),
        listWrap,
      ),
    ),
  );

  const unsubSession = subscribe("session", renderTabsAndList);
  loadProposals();

  return () => unsubSession();
}
