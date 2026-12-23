import { apiRequest, fetchCatalog } from "../core/api.js";
import { createPosterEl, debounce, fmtDuration, h, icon, tierIcon } from "../core/dom.js";
import { formatMoodMeta } from "../core/catalog-logic.js";
import { getAllTracksFlat, store } from "../core/store.js";
import { createPreviewButton } from "../core/preview.js";
import { createAutocomplete } from "../components/autocomplete.js";
import { getTrackYtmUrl, renderAnimeLink, renderArtistLinks } from "../components/anime-cards.js";
import { createUserMentionEl } from "../components/auth-dialog.js";
import { showToast } from "../components/toast.js";
import { unverifyTrack, verifyTrack } from "../components/track-review.js";
import { openYtmVersionModal } from "../components/ytm-version-modal.js";

const fields = {
  youtubeMusic: ["YouTube Music або YouTube", 500],
  spotify: ["Spotify", 500],
  title: ["Назва пісні", 255],
  artist: ["Виконавці через кому", 400],
  album: ["Альбом", 200],
  type: ["Тип треку"],
  typeNumber: ["Номер OP або ED"],
  episode: ["Епізод OST"],
  part: ["Номер частини"],
  partLabel: ["Назва частини", 200],
};
const statusLabels = { pending: "На розгляді", approved: "Опрацьовано", rejected: "Відхилено" };
const MOOD_KEYS = ["calm", "balanced", "energetic", "intense"];
const reviewFilters = [
  ["pending", "На перевірці", "Немає треків на перевірку"],
  ["votes", "Голоси", "Ще немає голосів слухачів на верифікацію"],
  ["verified", "Верифіковані", "Ще немає верифікованих треків"],
  ["approved", "Опрацьовані", "Ще немає опрацьованих скарг"],
  ["rejected", "Відхилені", "Ще немає відхилених скарг"],
];
const reportTime = new Intl.DateTimeFormat("uk-UA", {
  day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});

function videoUrl(id) {
  return `https://music.youtube.com/watch?v=${encodeURIComponent(id)}`;
}

function externalLink(url, label) {
  if (!/^https?:\/\//i.test(url || "")) return null;
  return h("a", { class: "badge accent", href: url, target: "_blank", rel: "noopener noreferrer" },
    label, icon("open", "sm"));
}

export function currentFields(track) {
  return {
    youtubeMusic: track.ytmVideoId ? videoUrl(track.ytmVideoId) : getTrackYtmUrl(track) || "",
    spotify: track.links?.spotify || "",
    title: track.title,
    artist: track.artists?.join(", ") || "",
    album: track.album || "",
    type: track.type || "",
    typeNumber: String(track.typeNumber ?? ""),
    episode: String(track.episode ?? ""),
    part: String(track.part ?? ""),
    partLabel: track.partLabel || "",
  };
}

export function reportChanges(track, values) {
  const initial = currentFields(track);
  const changes = {};
  for (const name of Object.keys(fields)) {
    const value = values[name]?.trim();
    if (value && value !== initial[name]) changes[name] = value;
  }
  return changes;
}

function trackSummary(track) {
  const current = currentFields(track);
  const poster = createPosterEl(track.animePoster, track.animeTitle);
  const isAnime = track.animeTitle && (track.animeId || !track.releaseId);
  const title = isAnime ? renderAnimeLink(track.animeTitle, { animeId: track.animeId }) : track.animeTitle;
  const details = [track.typeLabel, track.partTitle,
    track.episode && `Серія ${track.episode}`, track.album !== track.animeTitle && track.album,
    track.trackNumber && `№ ${track.trackNumber}`, fmtDuration(track.duration)].filter(Boolean);
  return h("div", { class: "review-summary" },
    isAnime ? renderAnimeLink(track.animeTitle, {
      animeId: track.animeId, className: "anime-poster-link", label: poster, tabindex: -1, ariaHidden: "true",
    }) : poster,
    h("div", { class: "req-body" },
      h("strong", { class: "req-title" }, track.title),
      h("span", null, renderArtistLinks(track)),
      h("small", { class: "text-2" }, title, title && details.length ? " · " : null, details.join(" · ")),
      h("div", { class: "req-links" },
        track.verified ? h("span", { class: "badge success" }, "Верифіковано") : null,
        track.audioFileId ? h("span", { class: "badge" }, "Локальний файл") : null,
        track.audioUrl ? createPreviewButton({ ...track, previewUrl: track.audioUrl }) : null,
        externalLink(current.youtubeMusic, "YouTube Music"), externalLink(current.spotify, "Spotify")),
    ));
}

export function createTrackReports(onCount) {
  const title = h("h2");
  const filters = h("div", { class: "selector-bar review-filters", role: "group", "aria-label": "Статус скарг", hidden: true });
  const pageInfo = h("div", { class: "review-pages", hidden: true });
  const list = h("div", { class: "req-list review-list" });
  const formHost = h("div", { class: "review-form-host" });
  const rewardHint = h("small", { class: "field-hint" });
  let listSeq = 0;
  let selectionSeq = 0;
  const saved = globalThis.history?.state?.trackReviews;
  let status = reviewFilters.some(([key]) => key === saved?.status) ? saved.status : "pending";
  let page = saved?.page || 1;
  let verifyQuery = typeof saved?.q === "string" ? saved.q : "";

  function changeView(nextStatus, nextPage = 1) {
    status = nextStatus;
    page = nextPage;
    const history = globalThis.history;
    history?.replaceState({ ...history.state, trackReviews: { status, page, q: verifyQuery } }, "");
    return refresh();
  }

  const filterButtons = reviewFilters.map(([key, label]) => h("button", {
    type: "button", onclick: () => changeView(key),
  }, label));
  filters.append(...filterButtons);

  const debouncedSearch = debounce(() => changeView(status, 1), 220);
  const verifySearchInput = h("input", {
    type: "search",
    class: "textbox",
    value: verifyQuery,
    placeholder: "Пошук за назвою, виконавцем або аніме…",
    "aria-label": "Пошук серед верифікацій та голосів",
    oninput: (e) => {
      verifyQuery = e.target.value;
      debouncedSearch();
    },
  });
  const verifySearchWrap = h(
    "div",
    { class: "textbox-wrap", style: { margin: "0 16px 8px" }, hidden: true },
    verifySearchInput,
    icon("search"),
  );

  function renderPageInfo(data) {
    page = data.page;
    pageInfo.hidden = !data.total;
    const countLabel = status === "votes" || status === "verified" ? "Треків" : "Скарг";
    pageInfo.replaceChildren(h("small", { class: "text-2" }, `${countLabel} · ${data.total}`));
    if (data.pages > 1) {
      pageInfo.append(
        h("button", { class: "btn sm", type: "button", disabled: page <= 1,
          onclick: () => changeView(status, page - 1) }, "Назад"),
        h("span", { class: "t-caption" }, `${page} / ${data.pages}`),
        h("button", { class: "btn sm", type: "button", disabled: page >= data.pages,
          onclick: () => changeView(status, page + 1) }, "Далі"),
      );
    }
  }

  const selectTrack = async (id, played = "") => {
    const seq = ++selectionSeq;
    formHost.replaceChildren(h("p", { class: "field-hint" }, "Завантаження треку…"));
    try {
      const { track } = await apiRequest(`/api/tracks/${encodeURIComponent(id)}/review`);
      if (seq !== selectionSeq) return;
      picker.input.value = `${track.title} — ${track.artistDisplay}`;
      const playedVideoId = /^[\w-]{11}$/.test(played) && played !== track.ytmVideoId ? played : null;
      const inputs = {};
      const current = currentFields(track);
      const controls = Object.entries(fields).map(([name, [label, maxlength]]) => {
        const isLink = name === "youtubeMusic" || name === "spotify";
        const attrs = { class: "textbox", name, id: `report-${name}` };
        inputs[name] = name === "type"
          ? h("select", attrs, ...["", "OP", "ED", "OST"].map((value) =>
              h("option", { value, selected: value === current.type }, value || "Без змін")))
          : h("input", {
              ...attrs, maxlength, value: name === "youtubeMusic" ? "" : current[name],
              ...(maxlength ? { type: isLink ? "url" : "text" } : { type: "number", min: 1, max: 9999 }),
              placeholder: name === "youtubeMusic" ? "https://music.youtube.com/watch?v=…" : "",
            });
        return h("div", { class: "field" },
          h("label", { for: inputs[name].id }, name === "youtubeMusic" ? "Нове посилання на YouTube Music або YouTube" : label),
          inputs[name]);
      });
      const syncType = () => {
        const type = inputs.type.value || current.type;
        inputs.typeNumber.disabled = !["OP", "ED"].includes(type);
        inputs.episode.disabled = type !== "OST";
      };
      inputs.type.addEventListener("change", syncType);
      syncType();
      const note = h("textarea", { class: "textbox", id: "report-note", rows: 3, maxlength: 500,
        placeholder: "Наприклад, грає кавер замість оригіналу" });
      let kind = "track";
      const moodSelect = h("select", { class: "textbox", id: "report-mood", name: "mood" },
        h("option", { value: "" }, "Обрати правильний настрій…"),
        ...MOOD_KEYS.map((key) => h("option", { value: key, selected: false }, formatMoodMeta(key)?.label || key)));
      const currentMood = formatMoodMeta(track.mood);
      const moodFields = h("div", { class: "field", hidden: true },
        h("label", { for: moodSelect.id }, "Який настрій у цього треку насправді?"),
        moodSelect,
        h("small", { class: "field-hint" }, currentMood
          ? `Зараз: ${currentMood.label}${track.moodLocked ? " (верифіковано)" : " (визначено автоматично)"}`
          : "Настрій ще не визначено."));
      const trackFields = h("div", { class: "review-track-fields" }, controls[0],
        h("details", { class: "review-details" }, h("summary", null, "Виправити дані треку"),
          ...controls.slice(1)));
      const noteLabel = h("label", { for: note.id }, "Що не так із треком?");
      const kindDefs = [["track", "Трек"], ["mood", "Настрій"]];
      const kindButtons = kindDefs.map(([key, label]) => h("button", {
        type: "button", role: "radio", "aria-checked": String(key === kind),
        onclick: () => setKind(key),
      }, label));
      const setKind = (next) => {
        kind = next;
        kindButtons.forEach((b, i) => b.setAttribute("aria-checked", String(kindDefs[i][0] === kind)));
        trackFields.hidden = kind === "mood";
        moodFields.hidden = kind !== "mood";
        noteLabel.textContent = kind === "mood" ? "Коментар (необов'язково)" : "Що не так із треком?";
        note.placeholder = kind === "mood"
          ? "Наприклад, трек спокійний, а позначений як хардкор"
          : "Наприклад, грає кавер замість оригіналу";
      };
      const kindBar = h("div", { class: "segmented", role: "radiogroup", "aria-label": "Тип скарги" }, ...kindButtons);
      const send = h("button", { class: "btn accent", type: "submit" }, icon("send", "sm"), "Надіслати скаргу");
      const submit = async (event) => {
        event.preventDefault();
        if (send.disabled) return;
        let body;
        if (kind === "mood") {
          const mood = moodSelect.value;
          if (!mood && !note.value.trim()) {
            showToast("Оберіть правильний настрій або залиште коментар", "err");
            moodSelect.focus();
            return;
          }
          body = { version: track.reviewVersion, kind: "mood", mood: mood || null, note: note.value.trim() };
        } else {
          const values = Object.fromEntries(Object.entries(inputs).map(([name, el]) => [name, el.disabled ? "" : el.value]));
          const changes = reportChanges(track, values);
          if (!note.value.trim() && !Object.keys(changes).length) {
            showToast("Опишіть проблему або запропонуйте зміни", "err");
            note.focus();
            return;
          }
          body = { version: track.reviewVersion, ...changes, note: note.value.trim(), playedVideoId };
        }
        send.disabled = true;
        try {
          await apiRequest(`/api/tracks/${encodeURIComponent(track.id)}/reports`, {
            method: "POST", body,
          });
          showToast("Скаргу надіслано на перевірку", "ok");
          if (seq === selectionSeq) {
            formHost.replaceChildren(trackSummary(track), h("p", { class: "field-hint" },
              "Скарга на розгляді. Щоб повідомити про інший трек, виберіть його в пошуку."));
          }
          await refresh();
        } catch (err) {
          send.disabled = false;
          showToast(err.message, "err");
        }
      };
      formHost.replaceChildren(h("form", { class: "proposal-form", onsubmit: submit },
        trackSummary(track),
        h("div", { class: "field" }, h("label", null, "Тип скарги"), kindBar),
        playedVideoId ? externalLink(videoUrl(playedVideoId), "Резервна версія в етері") : null,
        moodFields,
        h("div", { class: "field" }, noteLabel, note),
        trackFields,
        h("small", { class: "field-hint" }, "Достатньо опису проблеми або однієї зміни. Виправлення перевірить адміністратор."),
        send));
    } catch (err) {
      if (seq === selectionSeq) formHost.replaceChildren(h("p", { class: "req-reason" }, err.message));
    }
  };

  const picker = createAutocomplete({
    id: "report-search", placeholder: "Пісня, виконавець або аніме",
    getOptions(query) {
      const q = query.trim().toLowerCase();
      const hits = [];
      for (const track of getAllTracksFlat()) {
        const sublabel = [track.artistDisplay, track.animeTitle, track.typeLabel].filter(Boolean).join(" · ");
        if (q && !`${track.title} ${sublabel}`.toLowerCase().includes(q)) continue;
        hits.push({ label: track.title, value: track.title, sublabel, id: track.id });
        if (hits.length === 12) break;
      }
      return hits;
    },
    onSelect: (item) => selectTrack(item.id),
  });
  picker.input.addEventListener("input", (event) => {
    if (!event.isTrusted) return;
    selectionSeq++;
    formHost.replaceChildren(h("p", { class: "field-hint" }, "Оберіть трек зі списку підказок."));
  });

  function action(label, fn, extra = "") {
    const button = h("button", { type: "button", class: `btn sm ${extra}`, onclick: async () => {
      button.disabled = true;
      try {
        await fn();
      } catch (err) {
        showToast(err.message, "err");
        if (err.status === 409) await refresh();
      } finally {
        button.disabled = false;
      }
    } }, label);
    return button;
  }

  function renderReport(report, track, admin) {
    const patch = Object.entries(report.changes);
    const pending = report.status === "pending";
    const author = report.author?.username
      ? createUserMentionEl(report.author.username, report.author.username)
      : report.author?.name || "Невідомий автор";
    const submitted = new Date(report.createdAt);
    const moderate = async (decision) => {
      const result = await apiRequest(`/api/track-reports/${encodeURIComponent(report.id)}/${decision}`, { method: "POST" });
      if (result.catalogVersion) fetchCatalog(result.catalogVersion).catch(() => {});
      showToast(decision === "approve" ? "Скаргу опрацьовано" : "Скаргу відхилено", "ok");
      await refresh();
    };
    const isMood = report.kind === "mood";
    return h("div", { class: "review-report" },
      h("div", { class: "req-links" },
        isMood ? h("span", { class: "badge accent" }, "Настрій") : null,
        h("span", { class: "review-author" }, h("small", { class: "text-2" }, "Автор скарги"), " ", author),
        Number.isFinite(submitted.getTime()) ? h("time", {
          class: "t-caption text-2", datetime: submitted.toISOString(), title: "Місцевий час подання скарги",
        }, reportTime.format(submitted)) : null,
        h("span", { class: `badge ${pending ? "caution" : report.status === "approved" ? "success" : "critical"}` },
          statusLabels[report.status]),
        report.rewarded ? h("span", { class: "badge success" }, tierIcon("petal", "sm"), "+1 пелюстка") : null,
        pending && report.stale ? h("span", { class: "badge" }, "Трек уже змінився") : null),
      report.note ? h("span", null, report.note) : null,
      report.playedVideoId ? externalLink(videoUrl(report.playedVideoId), "Слухач чув резервну версію") : null,
      patch.map(([name, value]) => name === "mood"
        ? h("div", null, h("span", { class: "text-2" }, "Настрій → "),
            h("strong", null, formatMoodMeta(value)?.label || value))
        : ["youtubeMusic", "spotify"].includes(name)
        ? h("div", { class: "req-links" },
            admin && name === "youtubeMusic" ? createPreviewButton({
              id: "report-" + report.id, title: track.title,
              previewUrl: "/audio/ytm/preview/" + encodeURIComponent(new URL(value).searchParams.get("v")),
            }) : null,
            externalLink(value, name === "spotify" ? "Новий трек у Spotify" : "Запропонована версія на YouTube"))
        : h("div", null, h("span", { class: "text-2" }, fields[name][0] + " → "), h("strong", null, value))),
      admin && pending && track.audioFileId && report.changes.youtubeMusic
        ? h("small", { class: "text-2" }, "Посилання зміниться, але локальний файл залишиться основним джерелом.") : null,
      admin && pending ? h("div", { class: "req-admin-actions" },
        !report.stale || !patch.length ? action(isMood
          ? (patch.length ? "Застосувати настрій" : "Опрацьовано")
          : (patch.length ? "Застосувати й верифікувати" : "Опрацьовано"),
          () => moderate("approve"), "accent") : null,
        action("Відхилити", () => moderate("reject"), "danger")) : null);
  }

  function renderItem({ track, reports, positive = 0, negative = 0 }, admin) {
    const showVerificationBar = admin && (status === "pending" || status === "votes" || status === "verified");
    return h("article", { class: "card review-item" },
      trackSummary(track),
      showVerificationBar ? h("div", { class: "req-links" },
        h("span", { class: "badge success" }, `Так · ${positive}`),
        h("span", { class: "badge critical" }, `Ні · ${negative}`),
        track.verified
          ? action("Зняти верифікацію", async () => { await unverifyTrack(track); await refresh(); })
          : action("Підтвердити поточну версію", async () => { await verifyTrack(track); await refresh(); }, "accent"),
        h("button", { type: "button", class: "btn sm", onclick: () => openYtmVersionModal(track, { onUpdated: refresh }) },
          icon("swap", "sm"), "Змінити версію")) : null,
      (reports || []).map((report) => renderReport(report, track, admin)));
  }

  async function refresh() {
    const seq = ++listSeq;
    const admin = store.session.isAdmin;
    if (!admin) {
      status = "pending";
      page = 1;
    }
    const isVerificationTab = admin && (status === "votes" || status === "verified");
    const archive = admin && (status === "approved" || status === "rejected");
    filters.hidden = !admin;
    verifySearchWrap.hidden = !isVerificationTab;
    pageInfo.hidden = true;
    filterButtons.forEach((button, i) => {
      button.setAttribute("aria-pressed", String(reviewFilters[i][0] === status));
    });
    rewardHint.hidden = admin;
    rewardHint.textContent = store.session.user
      ? "Отримайте 1 пелюстку, якщо адміністратор застосує запропоноване вами посилання або виправлення даних треку."
      : "Увійдіть перед надсиланням, щоб отримати 1 пелюстку за схвалене виправлення. Скаргу можна подати й без входу.";
    title.textContent = admin ? "Перевірка треків" : "Мої скарги";
    list.replaceChildren(h("p", { class: "field-hint" }, "Завантаження…"));
    try {
      let url = "/api/track-reviews";
      if (isVerificationTab) {
        const params = new URLSearchParams({ kind: status, page: String(page) });
        if (verifyQuery.trim()) params.set("q", verifyQuery.trim());
        url = `/api/admin/track-verifications?${params}`;
      } else if (archive) {
        url = `/api/admin/track-reports?status=${status}&page=${page}`;
      }
      const data = await apiRequest(url);
      if (seq !== listSeq) return;
      const { items } = data;
      if (archive || isVerificationTab) renderPageInfo(data);
      else onCount(admin ? items.length : 0);
      list.replaceChildren(...items.map((item) => renderItem(item, admin)));
      if (!items.length) {
        list.append(h("div", { class: "empty" }, icon("verified"),
          h("p", null, admin ? reviewFilters.find(([key]) => key === status)[2] : "Ви ще не надсилали скарг")));
      }
    } catch (err) {
      if (seq === listSeq) list.replaceChildren(h("p", { class: "req-reason" }, err.message));
    }
  }

  const grid = h("div", { class: "requests-grid", hidden: true },
    h("section", { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, icon("error"), "Скарга на трек")),
      h("div", { class: "proposal-form" },
        h("div", { class: "field" }, h("label", { for: picker.input.id }, "Трек із каталогу"), picker.wrap),
        rewardHint),
      formHost),
    h("section", { class: "card" }, h("div", { class: "card-head" }, title,
      h("button", { class: "btn sm subtle", type: "button", onclick: refresh }, "Оновити")),
      filters, verifySearchWrap, pageInfo, list));
  return { grid, selectTrack, refresh };
}
