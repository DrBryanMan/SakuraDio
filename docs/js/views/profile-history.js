/** Dedicated Participant Order & Vote History page (/profile/history and /u/:username/history). */

import { createPosterEl, debounce, fmtRelativeTime, h, icon } from "../core/dom.js";
import { apiRequest } from "../core/api.js";
import { getServerNowMs, store } from "../core/store.js";
import { navigate, profileRoute } from "../core/router.js";
import {
  formatHistoryDayLabel,
  resolveEffectiveProfileHue,
} from "../core/profile-logic.js";
import { renderMetaLinks } from "../components/anime-cards.js";

const PAGE_SIZE = 30;

function formatExactTime(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num <= 0) return "";
  return new Date(num).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
}

function eventTypeBadge(eventType) {
  if (eventType === "order") return h("span", { class: "badge accent" }, "Замовлення");
  if (eventType === "vote") return h("span", { class: "badge history-badge-vote" }, "Голос");
  if (eventType === "played") return h("span", { class: "badge history-badge-played" }, "В етері");
  return null;
}

export function mountProfileHistoryView(container, routeUsername = null) {
  let eventFilter = "all"; // all | order | vote | played | dedication
  let searchQuery = "";
  let items = [];
  let counts = { all: 0, order: 0, vote: 0, played: 0, dedication: 0 };
  let total = 0;
  let hasMore = false;
  let userBrief = null;
  let loading = true;
  let loadingMore = false;
  let loadError = "";
  let disposed = false;
  let reqSeq = 0;

  const resolveUsername = () => routeUsername || store.session.user?.username || null;

  const fetchHistory = async ({ append = false } = {}) => {
    const uname = resolveUsername();
    if (!uname) {
      loading = false;
      loadError = "Увійдіть у профіль, щоб переглянути історію замовлень";
      render();
      return;
    }
    const seq = ++reqSeq;
    const offset = append ? items.length : 0;
    if (append) {
      loadingMore = true;
    } else {
      loading = true;
      loadError = "";
    }
    render();

    try {
      const qs = new URLSearchParams({
        eventType: eventFilter,
        offset: String(offset),
        limit: String(PAGE_SIZE),
      });
      if (searchQuery.trim()) qs.set("q", searchQuery.trim());
      const res = await apiRequest(`/api/users/${encodeURIComponent(uname)}/history?${qs.toString()}`);
      if (disposed || seq !== reqSeq) return;
      userBrief = res.user || userBrief;
      counts = res.counts || counts;
      total = Number(res.total || 0);
      hasMore = Boolean(res.hasMore);
      items = append ? [...items, ...(res.items || [])] : [...(res.items || [])];
      loadError = "";
    } catch (err) {
      if (disposed || seq !== reqSeq) return;
      loadError = err.message || "Не вдалося завантажити історію";
      if (!append) items = [];
    } finally {
      if (!disposed && seq === reqSeq) {
        loading = false;
        loadingMore = false;
        render();
      }
    }
  };

  const debouncedSearch = debounce(() => {
    if (!disposed) fetchHistory({ append: false });
  }, 240);

  let listHost = null;
  let tabsHost = null;

  const renderFilterTabs = () => {
    if (!tabsHost) return;
    const defs = [
      { id: "all", label: "Усі", count: counts.all },
      { id: "order", label: "Замовлення", count: counts.order },
      { id: "vote", label: "Голоси", count: counts.vote },
      { id: "played", label: "Прозвучали", count: counts.played },
      { id: "dedication", label: "Присвяти", iconName: "mail", count: counts.dedication },
    ];
    tabsHost.replaceChildren(
      ...defs.map((tb) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(eventFilter === tb.id),
            onclick: () => {
              if (eventFilter === tb.id) return;
              eventFilter = tb.id;
              fetchHistory({ append: false });
            },
          },
          tb.iconName ? icon(tb.iconName, "sm") : null,
          tb.label,
          h("span", { class: "count num" }, String(tb.count ?? 0)),
        ),
      ),
    );
  };

  const renderListBody = () => {
    if (!listHost) return;
    if (loading && !items.length) {
      listHost.replaceChildren(
        h("div", { class: "empty", style: { padding: "40px 20px" } }, icon("history"), h("p", null, "Завантаження історії…")),
      );
      return;
    }
    if (loadError && !items.length) {
      listHost.replaceChildren(
        h(
          "div",
          { class: "empty", style: { padding: "40px 20px" } },
          icon("lock"),
          h("p", null, loadError),
          resolveUsername()
            ? h("button", { type: "button", class: "btn", onclick: () => navigate(profileRoute(resolveUsername())) }, "← Повернутися до профілю")
            : null,
        ),
      );
      return;
    }
    if (!items.length) {
      listHost.replaceChildren(
        h(
          "div",
          { class: "empty", style: { padding: "40px 20px" } },
          icon("history"),
          h("p", null, searchQuery.trim() || eventFilter !== "all" ? "Записів за цим фільтром не знайдено" : "Історія замовлень і голосів поки порожня"),
        ),
      );
      return;
    }

    const nowMs = getServerNowMs();
    const nodes = [];
    let lastDay = "";
    for (const it of items) {
      const dayLabel = formatHistoryDayLabel(it.requestedAt, nowMs);
      if (dayLabel && dayLabel !== lastDay) {
        lastDay = dayLabel;
        nodes.push(
          h(
            "div",
            { class: "history-date-divider" },
            h("span", null, dayLabel),
            h("div", { class: "history-date-line" }),
          ),
        );
      }

      const dedParts = [];
      if (it.target) dedParts.push(`Для ${it.target}`);
      if (it.message) dedParts.push(it.message);
      const dedStr = dedParts.join(" — ");

      nodes.push(
        h(
          "div",
          { class: "list-row history-row" },
          createPosterEl(it.animePoster, it.animeTitle, "thumb poster"),
          h(
            "div",
            { class: "row-main" },
            h(
              "div",
              { class: "history-title-row" },
              h("strong", { title: it.title }, it.title),
              eventTypeBadge(it.eventType),
              dedStr ? h("span", { class: "badge history-badge-ded" }, icon("mail", "sm"), "Присвята") : null,
            ),
            h("small", null, renderMetaLinks(it)),
            dedStr ? h("div", { class: "queue-note" }, `«${dedStr}»`) : null,
          ),
          h(
            "div",
            { class: "side-meta history-time-col" },
            h("span", { class: "num history-exact-time" }, formatExactTime(it.requestedAt)),
            h("span", { class: "time" }, fmtRelativeTime(it.requestedAt)),
          ),
        ),
      );
    }

    if (hasMore) {
      nodes.push(
        h(
          "div",
          { class: "history-load-more" },
          h(
            "button",
            {
              type: "button",
              class: "btn",
              disabled: loadingMore,
              onclick: () => fetchHistory({ append: true }),
            },
            loadingMore ? "Завантаження…" : `Завантажити ще (${items.length} з ${total})`,
          ),
        ),
      );
    }

    listHost.replaceChildren(...nodes);
  };

  const render = () => {
    const uname = userBrief?.username || resolveUsername() || "";
    const hue = resolveEffectiveProfileHue(userBrief);

    if (!listHost || !tabsHost) {
      tabsHost = h("div", { class: "selector-bar", role: "tablist", "aria-label": "Фільтр історії" });
      listHost = h("div", { class: "history-unified-list" });
      const searchIn = h("input", {
        type: "search",
        class: "textbox history-search-input",
        value: searchQuery,
        placeholder: "Пошук треку, аніме, присвяти…",
        "aria-label": "Пошук в історії",
        oninput: (e) => {
          searchQuery = e.target.value;
          debouncedSearch();
        },
      });

      const scope = h(
        "div",
        {
          class: `profile-scope profile-history-page${hue !== null ? " has-profile-hue" : ""}`,
          style: hue !== null ? { "--profile-hue": String(hue) } : undefined,
        },
        h(
          "section",
          { class: "card profile-history-head-card" },
          h(
            "div",
            { class: "profile-history-top" },
            h(
              "div",
              { class: "profile-history-title-wrap" },
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm",
                  onclick: () => navigate(uname ? profileRoute(uname) : "/profile"),
                },
                "← До профілю",
              ),
              h(
                "div",
                null,
                h("h1", { class: "profile-history-h1" }, "Історія замовлень і голосів"),
                uname ? h("p", { class: "muted", style: { fontSize: "0.82rem" } }, `Учасник: ${uname}`) : null,
              ),
            ),
            h("div", { class: "textbox-wrap history-search-wrap" }, searchIn, icon("search")),
          ),
          tabsHost,
        ),
        h("section", { class: "card profile-history-body-card" }, listHost),
      );

      container.replaceChildren(scope);
    } else {
      const scope = container.querySelector(".profile-scope");
      if (scope) {
        scope.classList.toggle("has-profile-hue", hue !== null);
        if (hue !== null) scope.style.setProperty("--profile-hue", String(hue));
        else scope.style.removeProperty("--profile-hue");
      }
    }

    renderFilterTabs();
    renderListBody();
  };

  fetchHistory({ append: false });

  return () => {
    disposed = true;
  };
}
