/** Admin view (/admin): sakuradio-next Fluent layout for Animes + AnimeThemes/Hikka Importer, Artists, Unbound files/tracks. */

import { createPosterEl, fmtBytes, fmtDuration, h, icon, uiIcon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { getAllTracksFlat, getServerNowMs, store, subscribe } from "../core/store.js";
import { apiRequest, fetchCatalog } from "../core/api.js";
import { apiUrl, mediaUrl } from "../core/config.js";
import { artistRoute, catalogRoute, navigate, routeHref } from "../core/router.js";
import {
  ADMIN_ANIME_SORT_OPTIONS,
  compareUk,
  filterAdminAnimes,
  filterAdminArtists,
  filterAdminUnbound,
  formatCooldownRemaining,
  formatMoodMeta,
  getAnimeCooldownRemainingSec,
  getAnimeOriginalTitle,
  groupAnimeTracksForAdmin,
  matchesAdminVerificationFilter,
  paginateItems,
  resolveSortSpec,
} from "../core/catalog-logic.js";
import { getAnimeTitleLang, onThemeChange } from "../core/theme.js";
import { createSortControl } from "../components/sort-control.js";
import { openConfirmDialog } from "../components/dialog.js";
import { openYtmVersionModal } from "../components/ytm-version-modal.js";
import { openYtmArtistModal } from "../components/ytm-artist-modal.js";
import { createAdminCooldownsCard } from "../components/cooldown-manager.js";
import { getTrackYtmUrl, renderAnimeLink, renderMetaLinks, tickCooldownBadges, typeChipClass, typeDividerClass } from "../components/anime-cards.js";
import { unverifyTrack, unverifyTrackMood, verifyTrack, verifyTrackMood } from "../components/track-review.js";
import { showToast } from "../components/toast.js";
import { createPager } from "../components/pager.js";
import { hikkaIcon } from "../components/hikka-icon.js";
import {
  openAddReleaseModal,
  openAddReleaseTrackModal,
  openBanTrackModal,
  openBindDialog,
  openEditAnimeModal,
  openEditArtistModal,
  openEditReleaseModal,
  openLinkTracksModal,
  openOstAlbumModal,
  openRenameFileModal,
  openTrackFormModal,
} from "./admin-modals.js";
import { createOstOverviewController } from "./admin-ost-overview.js";
import { mountAdminRewards } from "./admin-rewards.js";
import { mountAdminAchievements } from "./admin-achievements.js";
import { createAdminLogsController } from "./admin-logs.js";
import { createAdminYtmAuditController } from "./admin-ytm-audit.js";
import { createServerPanel, submitImport } from "./admin-status.js";
import { createAdminBackupsController } from "./admin-backups.js";

export function mountAdminView(container) {
  let activeTab = "animes"; // animes | overview | artists | unbound | rewards
  let importerTab = "season"; // season | search | artist | mal-list
  let unboundData = { files: [], tracksWithoutArtist: [], tracksNotFoundOnYtm: [] };
  let hikkaPreview = null;
  let seasonResult = null;
  let selectedSeasonIds = new Set();
  let atSearchQuery = "";
  let atSearchEnrich = true;
  let atSearchItems = [];
  let artistParserQuery = "";
  let artistParserPartial = false;
  let artistParserIncludeComposer = false;
  let artistParserArtistId = null;
  let artistParserEnrichHikka = true;
  let artistParserOnlyArtistThemes = false;
  let artistParserLoading = false;
  let artistParserResult = null;
  let selectedArtistAnimeIds = new Set();
  let artistParserReqSeq = 0;
  const expandedAdminAnimes = new Set();
  const expandedAdminArtists = new Set();
  let animeSearchQuery = "";
  let pendingFocusAnimeId = (new URLSearchParams(window.location.search).get("anime") || "").trim();
  let scrollFocusAnimeId = "";
  let pendingFocusArtistId = (new URLSearchParams(window.location.search).get("artist") || "").trim();
  let scrollFocusArtistId = "";

  const flushScrollFocusAnime = () => {
    if (!scrollFocusAnimeId) return;
    const idToScroll = scrollFocusAnimeId;
    scrollFocusAnimeId = "";
    queueMicrotask(() => {
      const targetEl = [...container.querySelectorAll("[data-admin-anime-id]")].find(
        (el) => el.dataset.adminAnimeId === idToScroll,
      );
      targetEl?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const flushScrollFocusArtist = () => {
    if (!scrollFocusArtistId) return;
    const idToScroll = scrollFocusArtistId;
    scrollFocusArtistId = "";
    queueMicrotask(() => {
      tabItemMap.get("artists")?.btn.scrollIntoView({ block: "nearest", inline: "nearest" });
      const targetEl = [...container.querySelectorAll("[data-admin-artist-id]")].find(
        (el) => el.dataset.adminArtistId === idToScroll,
      );
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      targetEl?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    });
  };

  const tryFocusPendingAnime = () => {
    if (!pendingFocusAnimeId) return false;
    const target = (store.catalog.animes || []).find((a) => a.id === pendingFocusAnimeId);
    if (!target) return false;
    activeTab = "animes";
    animeSearchQuery = target.title || target.titleUa || "";
    animePage = 1;
    expandedAdminAnimes.add(target.id);
    scrollFocusAnimeId = target.id;
    pendingFocusAnimeId = "";
    const inputEl = container.querySelector("#admin-animes-search");
    if (inputEl && inputEl.value !== animeSearchQuery) {
      inputEl.value = animeSearchQuery;
    }
    return true;
  };

  const tryFocusPendingArtist = () => {
    if (!pendingFocusArtistId) return false;
    const target = (store.catalog.artists || []).find((a) => a.id === pendingFocusArtistId);
    if (!target) return false;
    activeTab = "artists";
    artistSearchQuery = target.name || target.alias || "";
    artistPage = 1;
    expandedAdminArtists.add(target.id);
    scrollFocusArtistId = target.id;
    pendingFocusArtistId = "";
    const inputEl = container.querySelector("#admin-artists-search");
    if (inputEl && inputEl.value !== artistSearchQuery) {
      inputEl.value = artistSearchQuery;
      const clearBtn = inputEl.parentElement?.querySelector(".admin-search-clear");
      if (clearBtn) clearBtn.hidden = !artistSearchQuery;
    }
    return true;
  };
  const initAdminAnimeSort = resolveSortSpec(store.adminAnimeSort, store.adminAnimeSortDir, ADMIN_ANIME_SORT_OPTIONS);
  let animeSort = initAdminAnimeSort.field;
  let animeSortDir = initAdminAnimeSort.dir;
  let animePage = 1;
  let animePageSize = 12;
  let animeNoOstOnly = false;
  let animeTrackVerifiedFilter = "all"; // all | unverified | verified
  let animeMoodVerifiedFilter = "all"; // all | unverified | auto | missing | verified
  let artistSearchQuery = "";
  let artistPage = 1;
  let artistPageSize = 16;
  const artistSubTabById = new Map();
  let unboundSearchQuery = "";
  const unboundPages = { files: 1, notFound: 1, noArtist: 1 };
  const UNBOUND_PAGE_SIZE = 10;
  let overviewNeedsRefresh = false;
  const ostOverview = createOstOverviewController({
    onCountsChanged: () => renderTabsHeader(),
  });

  const scrollToToolbarIfNeeded = (el) => {
    if (!el || typeof el.getBoundingClientRect !== "function") return;
    const rect = el.getBoundingClientRect();
    if (rect.top < 72) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  };

  const renderTrackMoodBadge = (tr, onDone) => {
    const mm = formatMoodMeta(tr?.mood);
    if (!mm) return null;
    const verified = Boolean(tr.moodLocked);
    const btn = h(
      "button",
      {
        type: "button",
        class: `badge mood-chip ${mm.cls}${verified ? "" : " is-unverified"}`,
        "aria-pressed": String(verified),
        title: `Настрій: ${mm.label}${tr.energy != null ? ` (енергія ${Math.round(tr.energy * 100)}%)` : ""}${tr.bpm ? ` · ~${Math.round(tr.bpm)} BPM` : ""}${verified ? " · верифіковано (натисніть, щоб зняти)" : " · автовизначення (натисніть, щоб верифікувати)"}`,
        onclick: async () => {
          btn.disabled = true;
          try {
            if (tr.moodLocked) await unverifyTrackMood(tr);
            else await verifyTrackMood(tr);
            if (typeof onDone === "function") onDone();
          } catch (err) {
            showToast(err.message || "Не вдалося оновити верифікацію настрою", "err");
            btn.disabled = false;
          }
        },
      },
      uiIcon(mm.iconName, "sm"),
      mm.shortLabel,
    );
    return btn;
  };

  const createVerifyTrackToggleButton = (tr, onDone) => {
    if (!tr || tr.isBanned) return null;
    const verified = Boolean(tr.verified);
    const btn = h(
      "button",
      {
        type: "button",
        class: `btn subtle sm icon-only${verified ? " track-verified" : ""}`,
        "aria-pressed": String(verified),
        title: verified ? "Трек верифіковано (натисніть, щоб зняти)" : "Верифікувати трек",
        "aria-label": verified ? "Зняти верифікацію треку" : "Верифікувати трек",
        onclick: async () => {
          btn.disabled = true;
          try {
            if (tr.verified) await unverifyTrack(tr);
            else await verifyTrack(tr);
            if (typeof onDone === "function") onDone();
          } catch (err) {
            showToast(err.message || "Не вдалося оновити верифікацію треку", "err");
            btn.disabled = false;
          }
        },
      },
      icon("verified", "sm"),
    );
    return btn;
  };

  const createAnalyzeMoodButton = (tr, onDone) => {
    const btn = h(
      "button",
      {
        type: "button",
        class: "btn sm",
        title: "Проаналізувати аудіо треку, щоб визначити настрій (спокійний / драйв / хардкор)",
        onclick: async () => {
          btn.disabled = true;
          btn.textContent = "Аналіз…";
          try {
            const res = await apiRequest(`/api/tracks/${encodeURIComponent(tr.id)}/analyze-mood`, {
              method: "POST",
            });
            await fetchCatalog();
            if (typeof onDone === "function") onDone();
            const mm = formatMoodMeta(res?.mood);
            showToast(
              mm
                ? `Настрій «${tr.title}»: ${mm.label} (${Math.round((res.energy || 0) * 100)}%)`
                : "Настрій треку визначено!",
              "ok",
            );
          } catch (err) {
            showToast(err.message || "Не вдалося проаналізувати аудіо треку", "err");
          } finally {
            btn.disabled = false;
            btn.replaceChildren(icon("sync", "sm"), "Настрій");
          }
        },
      },
      icon("sync", "sm"),
      "Настрій",
    );
    return btn;
  };

  const createAdminMetaSyncButton = ({
    label,
    title,
    iconName = "sync",
    btnClass = "btn sm",
    busyText = null,
    endpoint,
    onDone,
    formatToast,
  }) => {
    const btn = h(
      "button",
      {
        type: "button",
        class: btnClass,
        title,
        onclick: async () => {
          btn.disabled = true;
          if (busyText) btn.textContent = busyText;
          try {
            const res = await apiRequest(endpoint, { method: "POST" });
            await fetchCatalog();
            if (typeof onDone === "function") onDone();
            const msg = formatToast(res);
            showToast(msg.text, msg.kind);
          } catch (err) {
            showToast(err.message || "Не вдалося оновити метадані", "err");
          } finally {
            btn.disabled = false;
            btn.replaceChildren(icon(iconName, "sm"), label);
          }
        },
      },
      icon(iconName, "sm"),
      label,
    );
    return btn;
  };

  const createOpenInCatalogLink = ({ route, title, ariaLabel }) =>
    h(
      "a",
      {
        href: routeHref(route),
        class: "btn sm",
        title,
        "aria-label": ariaLabel || title,
        onclick: (e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          navigate(route);
        },
      },
      icon("catalog", "sm"),
      "У каталозі",
    );

  const createAdminSearchToolbar = ({
    id,
    label,
    placeholder,
    value = "",
    onInput,
    onCollapseAll = null,
    extraActions = [],
  }) => {
    const input = h("input", {
      id,
      type: "search",
      class: "textbox admin-search-input",
      value,
      placeholder,
      autocomplete: "off",
      spellcheck: "false",
    });
    const clearBtn = h(
      "button",
      {
        type: "button",
        class: "btn subtle icon-only sm admin-search-clear",
        title: "Очистити пошук",
        "aria-label": "Очистити пошук",
        hidden: !value,
        onclick: () => {
          input.value = "";
          clearBtn.hidden = true;
          onInput("");
          input.focus();
        },
      },
      icon("dismiss", "sm"),
    );
    const countEl = h("span", { class: "field-hint admin-list-count" });
    const collapseBtn = onCollapseAll
      ? h(
          "button",
          {
            type: "button",
            class: "btn subtle sm",
            hidden: true,
            onclick: onCollapseAll,
          },
          "Згорнути всі",
        )
      : null;

    input.addEventListener("input", () => {
      const next = input.value;
      clearBtn.hidden = !next.trim();
      onInput(next);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && input.value) {
        e.preventDefault();
        input.value = "";
        clearBtn.hidden = true;
        onInput("");
      }
    });

    const el = h(
      "div",
      { class: "card admin-list-toolbar" },
      h("label", { class: "visually-hidden", for: id }, label),
      h(
        "div",
        { class: "admin-search-box" },
        h("span", { class: "admin-search-icon", "aria-hidden": "true" }, icon("search", "sm")),
        input,
        clearBtn,
      ),
      h("div", { class: "admin-toolbar-meta" }, countEl, collapseBtn, ...(extraActions || [])),
    );

    return {
      el,
      input,
      countEl,
      clearBtn,
      collapseBtn,
      syncMeta: (text, openCount = 0) => {
        countEl.textContent = text;
        clearBtn.hidden = !input.value.trim();
        if (collapseBtn) collapseBtn.hidden = openCount <= 0;
      },
    };
  };

  const renderAdminPagination = (
    hostEl,
    {
      page,
      totalPages,
      totalItems,
      startIndex,
      endIndex,
      pageSize,
      pageSizeOptions = null,
      ariaLabel = "Навігація по сторінках",
      selectId = null,
      onPageChange,
      onPageSizeChange = null,
      scrollTarget = null,
    },
  ) => {
    const minSize = pageSizeOptions ? Math.min(...pageSizeOptions) : pageSize;
    const showSizePicker = Boolean(pageSizeOptions && onPageSizeChange && totalItems > minSize);
    if (totalItems === 0 || (totalPages <= 1 && !showSizePicker)) {
      hostEl.replaceChildren();
      return;
    }

    const go = (nextPage) => {
      if (nextPage === page || nextPage < 1 || nextPage > totalPages) return;
      onPageChange(nextPage);
      if (scrollTarget) scrollToToolbarIfNeeded(scrollTarget);
    };

    const pageControls =
      totalPages > 1
        ? createPager({
            page,
            totalPages,
            total: totalItems,
            from: startIndex,
            to: endIndex,
            onChange: go,
            ariaLabel,
          })
        : null;

    let sizePicker = null;
    if (showSizePicker) {
      const sel = h(
        "select",
        {
          id: selectId || undefined,
          class: "select admin-page-size",
          "aria-label": "Елементів на сторінці",
          onchange: (e) => {
            const val = parseInt(e.target.value, 10);
            if (Number.isFinite(val) && val > 0) onPageSizeChange(val);
          },
        },
        ...pageSizeOptions.map((opt) =>
          h("option", { value: String(opt), selected: opt === pageSize }, `${opt} / стор.`),
        ),
      );
      sizePicker = sel;
    }

    hostEl.replaceChildren(
      h(
        "nav",
        { class: "admin-pagination" },
        totalPages > 1
          ? null
          : h("span", { class: "field-hint admin-page-info" }, `Показано ${startIndex}–${endIndex} з ${totalItems}`),
        pageControls,
        sizePicker,
      ),
    );
  };

  const isAnimeInCatalog = (entry) => {
    const animes = store.catalog.animes || [];
    if (entry.malId && animes.some((a) => a.malId === entry.malId)) return true;
    const normTitle = (entry.title || "").trim().toLowerCase();
    if (normTitle && animes.some((a) => (a.title || "").trim().toLowerCase() === normTitle)) return true;
    return false;
  };

  const tabContent = h("div", { class: "admin-stack" });

  const loadUnbound = async () => {
    try {
      unboundData = await apiRequest("/api/files/unbound");
      if (activeTab === "unbound") renderActiveTab();
    } catch {}
  };

  const renderAudioSourceBadge = (tr) => {
    if (tr.audioSource === "local") {
      return h(
        "span",
        { class: "badge success", title: tr.audioFilename || "Локальний файл" },
        icon("fileMusic", "sm"),
        "Файл",
      );
    }
    if (tr.audioSource === "ytm") {
      const ytmHref = getTrackYtmUrl(tr);
      if (ytmHref) {
        return h(
          "a",
          {
            href: ytmHref,
            target: "_blank",
            rel: "noopener noreferrer",
            class: "badge icon-badge ytm",
            title: "YouTube Music — посилання закріплено (відкрити)",
            "aria-label": "YouTube Music — відкрити",
          },
          icon("ytm", "sm"),
        );
      }
      return h(
        "span",
        { class: "badge icon-badge ytm", title: "YouTube Music — закріплено", "aria-label": "YouTube Music" },
        icon("ytm", "sm"),
      );
    }
    if (tr.audioSource === "none") {
      return h(
        "button",
        {
          type: "button",
          class: "badge icon-badge critical ytm-missing",
          title: "Не знайдено на YouTube Music — натисніть, щоб обрати версію",
          "aria-label": "Не знайдено на YouTube Music",
          onclick: () => openYtmVersionModal(tr, { onUpdated: renderActiveTab }),
        },
        icon("error", "sm"),
      );
    }
    return h(
      "button",
      {
        type: "button",
        class: "badge icon-badge ytm-auto",
        title: "Автопошук YouTube Music (посилання ще не закріплено) — натисніть, щоб обрати вручну",
        "aria-label": "Автопошук YouTube Music",
        onclick: () => openYtmVersionModal(tr, { onUpdated: renderActiveTab }),
      },
      icon("search", "sm"),
    );
  };

  // ── AnimeThemes.moe + Hikka Multi-Mode Importer Card ────────────────────
  const getArtistParserItemKey = (it) =>
    String(it.malId || it.animethemesId || it.anilistId || it.title);

  const runArtistParserSearch = async ({
    query = artistParserQuery,
    artistId = null,
    partial = artistParserPartial,
    includeComposer = artistParserIncludeComposer,
  } = {}) => {
    const cleaned = String(query || "").trim();
    if (!cleaned) return;
    const seq = ++artistParserReqSeq;
    artistParserQuery = cleaned;
    artistParserArtistId = artistId;
    artistParserLoading = true;
    renderActiveTab();
    try {
      const qs = new URLSearchParams({
        q: cleaned,
        partial: String(Boolean(partial)),
        includeComposer: String(Boolean(includeComposer)),
      });
      if (artistId) qs.set("artistId", String(artistId));
      const res = await apiRequest(`/api/admin/animethemes/by-artist?${qs.toString()}`);
      if (seq !== artistParserReqSeq) return;
      artistParserResult = res;
      selectedArtistAnimeIds = new Set(
        (artistParserResult.items || [])
          .filter((it) => !isAnimeInCatalog(it) && !it.isIgnored)
          .map(getArtistParserItemKey),
      );
    } catch (err) {
      if (seq !== artistParserReqSeq) return;
      showToast(err.message || "Не вдалося виконати пошук за виконавцем", "err");
    } finally {
      if (seq === artistParserReqSeq) {
        artistParserLoading = false;
        renderActiveTab();
      }
    }
  };

  const renderAnimeThemesImporter = () => {
    const subBody = h("div", { style: { display: "grid", gap: "12px", padding: "0 16px 16px" } });

    if (importerTab === "season") {
      const curYear = new Date().getFullYear();
      const yearInput = h("input", {
        type: "number",
        class: "textbox",
        min: "1970",
        max: "2035",
        value: String(seasonResult?.year || curYear),
        style: { width: "110px", flex: "none" },
      });
      const seasonSel = h(
        "select",
        { class: "select", style: { width: "155px", flex: "none" } },
        h("option", { value: "Winter" }, "Зима (Winter)"),
        h("option", { value: "Spring" }, "Весна (Spring)"),
        h("option", { value: "Summer" }, "Літо (Summer)"),
        h("option", { value: "Fall" }, "Осінь (Fall)"),
      );
      seasonSel.value = seasonResult?.season || "Spring";
      const enrichCheck = h("input", { type: "checkbox", checked: true });

      const loadBtn = h("button", { type: "submit", class: "btn accent" }, icon("download", "sm"), "Завантажити сезон");
      const form = h(
        "form",
        {
          class: "inline-row",
          onsubmit: async (e) => {
            e.preventDefault();
            loadBtn.disabled = true;
            loadBtn.textContent = "Завантаження…";
            try {
              seasonResult = await apiRequest(
                `/api/admin/animethemes/season?year=${encodeURIComponent(yearInput.value)}&season=${encodeURIComponent(seasonSel.value)}&page=1&pageSize=30`,
              );
              selectedSeasonIds = new Set(
                (seasonResult.items || [])
                  .filter((it) => !it.alreadyExists && (it.themesDeferred || (it.themes || []).length > 0))
                  .map((it) => String(it.animethemesId || it.malId || it.anilistId || it.title)),
              );
              renderActiveTab();
            } catch (err) {
              showToast(err.message, "err");
            } finally {
              loadBtn.disabled = false;
              loadBtn.replaceChildren(icon("download", "sm"), "Завантажити сезон");
            }
          },
        },
        yearInput,
        seasonSel,
        loadBtn,
        h("label", { class: "check-row" }, enrichCheck, "Підтягувати укр. назви з Hikka"),
      );

      subBody.appendChild(form);

      if (seasonResult?.items?.length) {
        const importSelectedBtn = h(
          "button",
          {
            type: "button",
            class: "btn accent sm",
            disabled: selectedSeasonIds.size === 0,
            onclick: async () => {
              const entries = seasonResult.items.filter((it) =>
                selectedSeasonIds.has(String(it.animethemesId || it.malId || it.anilistId || it.title)),
              );
              if (!entries.length) return;
              importSelectedBtn.disabled = true;
              importSelectedBtn.textContent = `Імпорт (${entries.length})…`;
              try {
                const res = await submitImport({ entries, enrichHikka: enrichCheck.checked });
                const tracksAdded = (res.imported || []).reduce((s, x) => s + (x.tracksAdded || 0), 0);
                showToast(
                  `Імпортовано аніме: ${res.imported?.length || 0}, нових треків: ${tracksAdded}`,
                  "ok",
                  4500,
                );
                await fetchCatalog();
                seasonResult = null;
                selectedSeasonIds.clear();
                renderActiveTab();
              } catch (err) {
                showToast(err.message, "err");
                importSelectedBtn.disabled = false;
                importSelectedBtn.textContent = `Імпортувати обрані (${selectedSeasonIds.size})`;
              }
            },
          },
          `Імпортувати обрані (${selectedSeasonIds.size})`,
        );

        subBody.appendChild(
          h(
            "div",
            { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
            h(
              "span",
              { class: "field-hint" },
              `Знайдено: ${seasonResult.items.length} аніме (${seasonResult.season} ${seasonResult.year})`,
            ),
            h(
              "div",
              { class: "row-actions" },
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm",
                  onclick: () => {
                    selectedSeasonIds = new Set(
                      seasonResult.items.map((it) =>
                        String(it.animethemesId || it.malId || it.anilistId || it.title),
                      ),
                    );
                    renderActiveTab();
                  },
                },
                "Обрати всі",
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm",
                  onclick: () => {
                    selectedSeasonIds.clear();
                    renderActiveTab();
                  },
                },
                "Зняти всі",
              ),
              importSelectedBtn,
            ),
          ),
        );

        subBody.appendChild(
          h(
            "div",
            { class: "season-grid" },
            ...seasonResult.items.map((it) => {
              const idKey = String(it.animethemesId || it.malId || it.anilistId || it.title);
              const cb = h("input", {
                type: "checkbox",
                checked: selectedSeasonIds.has(idKey),
                onchange: () => {
                  if (cb.checked) selectedSeasonIds.add(idKey);
                  else selectedSeasonIds.delete(idKey);
                  renderActiveTab();
                },
              });
              return h(
                "label",
                { class: "season-item" },
                cb,
                createPosterEl(it.poster, it.title, "thumb poster"),
                h(
                  "div",
                  { class: "row-main" },
                  h("strong", null, it.title),
                  h(
                    "div",
                    { style: { display: "flex", gap: "4px", flexWrap: "wrap", marginTop: "4px" } },
                    it.themesDeferred
                      ? h("span", { class: "badge accent" }, "OP/ED з Hikka")
                      : h("span", { class: "badge" }, `OP/ED: ${(it.themes || []).length}`),
                    it.malId ? h("span", { class: "badge" }, `MAL ${it.malId}`) : null,
                    isAnimeInCatalog(it) ? h("span", { class: "badge success" }, "Вже в базі") : null,
                  ),
                ),
              );
            }),
          ),
        );
      }
    } else if (importerTab === "search") {
      const qInput = h("input", {
        type: "search",
        class: "textbox",
        value: atSearchQuery,
        placeholder: "Назва аніме англійською або українською (напр. Chainsaw Man)…",
        oninput: (e) => {
          atSearchQuery = e.target.value;
        },
      });
      const enrichCheck = h("input", {
        type: "checkbox",
        checked: atSearchEnrich,
        onchange: (e) => {
          atSearchEnrich = e.target.checked;
        },
      });
      const searchBtn = h("button", { type: "submit", class: "btn accent" }, icon("search", "sm"), "Шукати");
      subBody.appendChild(
        h(
          "form",
          {
            class: "inline-row",
            onsubmit: async (e) => {
              e.preventDefault();
              atSearchQuery = qInput.value.trim();
              if (!atSearchQuery) return;
              searchBtn.disabled = true;
              try {
                const res = await apiRequest(
                  `/api/admin/animethemes/search?q=${encodeURIComponent(atSearchQuery)}&limit=12`,
                );
                atSearchItems = res.items || [];
                renderActiveTab();
              } catch (err) {
                showToast(err.message, "err");
              } finally {
                searchBtn.disabled = false;
              }
            },
          },
          qInput,
          searchBtn,
          h("label", { class: "check-row" }, enrichCheck, "Укр. назва з Hikka"),
        ),
      );
      if (atSearchItems.length) {
        subBody.appendChild(
          h(
            "div",
            { style: { display: "grid", gap: "4px" } },
            ...atSearchItems.map((it) => {
              const exists = isAnimeInCatalog(it);
              return h(
                "div",
                { class: "list-row" },
                createPosterEl(it.poster, it.title, "thumb poster"),
                h(
                  "div",
                  { class: "row-main" },
                  h("strong", null, it.title),
                  h(
                    "small",
                    null,
                    `${it.year || ""} ${it.season || ""} · ${
                      it.themesDeferred ? "OP/ED завантажаться при імпорті" : `Треків OP/ED: ${(it.themes || []).length}`
                    }${it.malId ? ` · MAL #${it.malId}` : ""}`,
                  ),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: `btn sm ${exists ? "" : "accent"}`,
                    onclick: async (e) => {
                      const btn = e.currentTarget;
                      btn.disabled = true;
                      try {
                        const res = await apiRequest("/api/admin/animethemes/import-batch", {
                          method: "POST",
                          body: { entries: [it], enrichHikka: atSearchEnrich },
                        });
                        const added = res.imported?.[0]?.tracksAdded || 0;
                        it.alreadyExists = true;
                        showToast(`Імпортовано «${it.title}» (+${added} треків)`, "ok");
                        await fetchCatalog();
                        renderActiveTab();
                      } catch (err) {
                        showToast(err.message, "err");
                        btn.disabled = false;
                      }
                    },
                  },
                  exists ? "Оновити треки" : "Імпортувати",
                ),
              );
            }),
          ),
        );
      }
    } else if (importerTab === "artist") {
      const qInput = h("input", {
        type: "search",
        class: "textbox",
        value: artistParserQuery,
        placeholder: "Ім'я виконавця або гурту (напр. LiSA, YOASOBI, Hiroyuki Sawano)…",
        oninput: (e) => {
          artistParserQuery = e.target.value;
        },
      });
      const partialCheck = h("input", {
        type: "checkbox",
        checked: artistParserPartial,
        onchange: (e) => {
          artistParserPartial = e.target.checked;
        },
      });
      const composerCheck = h("input", {
        type: "checkbox",
        checked: artistParserIncludeComposer,
        onchange: (e) => {
          artistParserIncludeComposer = e.target.checked;
        },
      });
      const enrichCheck = h("input", {
        type: "checkbox",
        checked: artistParserEnrichHikka,
        onchange: (e) => {
          artistParserEnrichHikka = e.target.checked;
        },
      });
      const searchBtn = h(
        "button",
        { type: "submit", class: "btn accent", disabled: artistParserLoading },
        icon("search", "sm"),
        artistParserLoading ? "Пошук…" : "Знайти тайтли",
      );

      subBody.appendChild(
        h(
          "form",
          {
            style: { display: "grid", gap: "8px" },
            onsubmit: (e) => {
              e.preventDefault();
              runArtistParserSearch({
                query: qInput.value,
                artistId: null,
                partial: partialCheck.checked,
                includeComposer: composerCheck.checked,
              });
            },
          },
          h("div", { class: "inline-row" }, qInput, searchBtn),
          h(
            "div",
            { class: "artist-parser-options" },
            h("label", { class: "check-row" }, partialCheck, "Частковий збіг імені"),
            h(
              "label",
              {
                class: "check-row",
                title: "Шукати також аніме, де ця людина вказана композитором пісень (корисно для Sawano, Kajiura тощо)",
              },
              composerCheck,
              "Включати композитора",
            ),
            h("label", { class: "check-row" }, enrichCheck, "Підтягувати укр. назви з Hikka"),
          ),
        ),
      );

      if (artistParserResult) {
        const items = artistParserResult.items || [];
        const matchedArtists = artistParserResult.matchedArtists || [];

        if (artistParserResult.usedPartialFallback) {
          subBody.appendChild(
            h(
              "p",
              { class: "field-hint" },
              `Точного збігу для «${artistParserResult.query}» не знайдено — показано результати за частковим збігом.`,
            ),
          );
        }

        if (matchedArtists.length > 1) {
          const allActive = artistParserResult.selectedArtistId == null;
          subBody.appendChild(
            h(
              "div",
              { class: "artist-parser-chips", role: "group", "aria-label": "Уточнити виконавця" },
              h(
                "button",
                {
                  type: "button",
                  class: `artist-parser-chip${allActive ? " active" : ""}`,
                  disabled: artistParserLoading,
                  onclick: () =>
                    runArtistParserSearch({
                      query: artistParserResult.query,
                      artistId: null,
                    }),
                },
                "Усі",
              ),
              ...matchedArtists.slice(0, 14).map((art) => {
                const isActive = artistParserResult.selectedArtistId === art.id;
                const aliasHint =
                  art.aliases && art.aliases.length > 1
                    ? `${art.name} (${art.aliases.slice(1).join(", ")}) — ${art.animeCount} аніме, ${art.songCount} пісень`
                    : `${art.name} — ${art.animeCount} аніме, ${art.songCount} пісень`;
                return h(
                  "button",
                  {
                    type: "button",
                    class: `artist-parser-chip${isActive ? " active" : ""}`,
                    title: aliasHint,
                    disabled: artistParserLoading,
                    onclick: () =>
                      runArtistParserSearch({
                        query: artistParserResult.query,
                        artistId: art.id,
                      }),
                  },
                  art.name,
                  h("span", { class: "artist-parser-chip-count" }, `(${art.animeCount})`),
                );
              }),
            ),
          );
        }

        if (items.length) {
          const newCount = items.filter((it) => !isAnimeInCatalog(it) && !it.isIgnored).length;
          const onlyArtistCheck = h("input", {
            type: "checkbox",
            checked: artistParserOnlyArtistThemes,
            onchange: (e) => {
              artistParserOnlyArtistThemes = e.target.checked;
            },
          });

          const importSelectedBtn = h(
            "button",
            {
              type: "button",
              class: "btn accent sm",
              disabled: selectedArtistAnimeIds.size === 0,
              onclick: async () => {
                const selectedEntries = items.filter((it) =>
                  selectedArtistAnimeIds.has(getArtistParserItemKey(it)),
                );
                if (!selectedEntries.length) return;
                const onlyArtist = artistParserOnlyArtistThemes;
                const enrichHikka = artistParserEnrichHikka;
                importSelectedBtn.disabled = true;

                try {
                  const entries = selectedEntries.map(it => onlyArtist ? it : { ...it, themes: [] });
                  const res = await submitImport({ entries, enrichHikka });
                  const totalImported = res.imported.length;
                  const totalTracksAdded = res.imported.reduce((n, x) => n + (x.tracksAdded || 0), 0);
                  const totalErrors = res.errors.length;
                  res.results.forEach((row, i) => {
                    if (!row.result) return;
                    const it = selectedEntries[i];
                    it.alreadyExists = true;
                    selectedArtistAnimeIds.delete(getArtistParserItemKey(it));
                  });
                  showToast(
                    `Імпортовано тайтлів: ${totalImported}, нових треків: ${totalTracksAdded}${
                      totalErrors ? `, помилок: ${totalErrors}` : ""
                    }`,
                    totalErrors ? "info" : "ok",
                    4500,
                  );
                  await fetchCatalog();
                  renderActiveTab();
                } catch (err) {
                  showToast(err.message || "Помилка імпорту тайтлів", "err");
                  importSelectedBtn.disabled = false;
                  importSelectedBtn.textContent = `Імпортувати обрані (${selectedArtistAnimeIds.size})`;
                }
              },
            },
            `Імпортувати обрані (${selectedArtistAnimeIds.size})`,
          );

          subBody.appendChild(
            h(
              "div",
              {
                style: {
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "8px",
                  flexWrap: "wrap",
                },
              },
              h(
                "div",
                { class: "artist-parser-options" },
                h(
                  "span",
                  { class: "field-hint" },
                  `Знайдено: ${items.length} тайтлів · нових: ${newCount}${
                    artistParserResult.source === "animethemes" ? " (AnimeThemes)" : ""
                  }`,
                ),
                h(
                  "label",
                  {
                    class: "check-row",
                    title: "Якщо вимкнено — імпортуються всі OP/ED/Insert тайтлу. Якщо увімкнено — лише пісні цього виконавця.",
                  },
                  onlyArtistCheck,
                  "Лише треки цього виконавця",
                ),
              ),
              h(
                "div",
                { class: "row-actions" },
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm",
                    onclick: () => {
                      selectedArtistAnimeIds = new Set(
                        items
                          .filter((it) => !isAnimeInCatalog(it) && !it.isIgnored)
                          .map(getArtistParserItemKey),
                      );
                      renderActiveTab();
                    },
                  },
                  "Лише нові",
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm",
                    onclick: () => {
                      selectedArtistAnimeIds = new Set(items.map(getArtistParserItemKey));
                      renderActiveTab();
                    },
                  },
                  "Обрати всі",
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm",
                    onclick: () => {
                      selectedArtistAnimeIds.clear();
                      renderActiveTab();
                    },
                  },
                  "Зняти всі",
                ),
                importSelectedBtn,
              ),
            ),
          );

          subBody.appendChild(
            h(
              "div",
              { class: "season-grid artist-parser-grid" },
              ...items.map((it) => {
                const idKey = getArtistParserItemKey(it);
                const exists = isAnimeInCatalog(it);
                const cb = h("input", {
                  type: "checkbox",
                  checked: selectedArtistAnimeIds.has(idKey),
                  onchange: () => {
                    if (cb.checked) selectedArtistAnimeIds.add(idKey);
                    else selectedArtistAnimeIds.delete(idKey);
                    renderActiveTab();
                  },
                });
                const songs = it.themes || [];
                const previewSongs = songs.slice(0, 3);
                const extraSongs = songs.length - previewSongs.length;

                return h(
                  "label",
                  { class: "season-item" },
                  cb,
                  createPosterEl(it.poster, it.titleUa || it.title, "thumb poster"),
                  h(
                    "div",
                    { class: "row-main" },
                    h("strong", { title: it.title }, it.titleUa || it.title),
                    h(
                      "div",
                      { style: { display: "flex", gap: "4px", flexWrap: "wrap", marginTop: "4px" } },
                      it.year ? h("span", { class: "badge" }, `${it.season ? `${it.season} ` : ""}${it.year}`) : null,
                      it.malId ? h("span", { class: "badge" }, `MAL ${it.malId}`) : null,
                      exists ? h("span", { class: "badge success" }, "Вже в базі") : null,
                      !exists && it.isIgnored
                        ? h("span", { class: "badge caution", title: it.ignoredReason || "Ігноровано" }, "Ігноровано")
                        : null,
                    ),
                    previewSongs.length
                      ? h(
                          "div",
                          { class: "artist-parser-songs" },
                          ...previewSongs.map((th) => {
                            const tag =
                              (th.type === "OP" || th.type === "ED") && th.typeNumber
                                ? `${th.type}${th.typeNumber}`
                                : th.type || "OST";
                            return h(
                              "div",
                              { class: "artist-parser-song-line", title: `${tag}: ${th.title}` },
                              h("span", { class: "artist-parser-song-tag" }, tag),
                              h("span", { class: "artist-parser-song-title" }, th.title),
                            );
                          }),
                          extraSongs > 0
                            ? h("span", { class: "field-hint" }, `+ ще ${extraSongs} піс.`)
                            : null,
                        )
                      : null,
                  ),
                );
              }),
            ),
          );
        } else if (!artistParserLoading) {
          subBody.appendChild(
            h(
              "div",
              { class: "empty" },
              h("p", null, `За запитом «${artistParserResult.query}» тайтлів не знайдено. Спробуйте «Частковий збіг імені» або «Включати композитора».`),
            ),
          );
        }
      }
    } else if (importerTab === "mal-list") {
      const area = h("textarea", {
        class: "textarea",
        placeholder: "Вставте MAL ID через кому або з нового рядка, напр.:\n5114, 14719, 1535, 16498",
      });
      const withThemes = h("input", { type: "checkbox", checked: true });
      const runBtn = h("button", { type: "submit", class: "btn accent" }, icon("download", "sm"), "Імпортувати список");
      subBody.appendChild(
        h(
          "form",
          {
            style: { display: "grid", gap: "10px" },
            onsubmit: async (e) => {
              e.preventDefault();
              const ids = area.value
                .split(/[\s,;]+/)
                .map((x) => parseInt(x.trim(), 10))
                .filter((n) => Number.isFinite(n) && n > 0);
              if (!ids.length) {
                showToast("Введіть хоча б один числовий MAL ID", "err");
                return;
              }
              runBtn.disabled = true;
              runBtn.textContent = `Імпорт (${ids.length})…`;
              try {
                const res = await submitImport({ malIds: ids, importThemes: withThemes.checked });
                const addedTracks = (res.imported || []).reduce((s, x) => s + (x.tracksAdded || 0), 0);
                showToast(
                  `Готово! Аніме: ${res.imported?.length || 0}, треків: +${addedTracks}${
                    res.errors?.length ? `, помилок: ${res.errors.length}` : ""
                  }`,
                  "ok",
                  4500,
                );
                area.value = "";
                await fetchCatalog();
                renderActiveTab();
              } catch (err) {
                showToast(err.message, "err");
              } finally {
                runBtn.disabled = false;
                runBtn.replaceChildren(icon("download", "sm"), "Імпортувати список");
              }
            },
          },
          area,
          h(
            "div",
            { style: { display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" } },
            h("label", { class: "check-row" }, withThemes, "Одразу парсити OP/ED з AnimeThemes / Hikka"),
            runBtn,
          ),
        ),
      );
    }

    return h(
      "section",
      { class: "card" },
      h(
        "div",
        { class: "card-head" },
        h(
          "div",
          null,
          h("h2", null, icon("download"), "Парсер бази: AnimeThemes.moe + Hikka"),
          h("p", { class: "field-hint" }, "Автоматично парсить аніме, OP/ED та виконавців; звук підтягнеться з YouTube Music автоматично."),
        ),
        h(
          "div",
          { class: "segmented", role: "tablist" },
          ...[
            { id: "season", label: "Сезон / рік" },
            { id: "search", label: "Пошук за назвою" },
            { id: "artist", label: "За виконавцем" },
            { id: "mal-list", label: "Список MAL ID" },
          ].map((tb) =>
            h(
              "button",
              {
                type: "button",
                role: "tab",
                "aria-selected": String(importerTab === tb.id),
                onclick: () => {
                  importerTab = tb.id;
                  renderActiveTab();
                },
              },
              tb.label,
            ),
          ),
        ),
      ),
      subBody,
    );
  };

  // ── Tab 1: Animes ────────────────────────────────────────────────────────
  let animesView = null;
  const ensureAnimesView = () => {
    if (animesView) return animesView;

    const importerSlot = h("div");
    const hikkaPreviewSlot = h("div");
    const malInput = h("input", { type: "number", class: "textbox", min: "1", placeholder: "Напр. 5114 або 14719" });
    const fetchHikkaBtn = h("button", { type: "submit", class: "btn accent" }, icon("search", "sm"), "Завантажити");
    const importThemesCb = h("input", { type: "checkbox", checked: true });

    const renderHikkaPreview = () => {
      if (!hikkaPreview) {
        hikkaPreviewSlot.replaceChildren();
        return;
      }
      hikkaPreviewSlot.replaceChildren(
        h(
          "div",
          { class: "hikka-preview" },
          createPosterEl(hikkaPreview.poster, hikkaPreview.title, "thumb poster"),
          h(
            "div",
            { class: "hikka-preview-info" },
            h("strong", null, hikkaPreview.titleUa || hikkaPreview.title),
            (() => {
              const orig = getAnimeOriginalTitle(hikkaPreview, getAnimeTitleLang());
              return hikkaPreview.titleUa && orig && orig !== hikkaPreview.titleUa
                ? h("span", { class: "field-hint" }, orig)
                : null;
            })(),
            h(
              "div",
              { style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
              h("span", { class: "badge" }, `MAL #${hikkaPreview.malId}`),
              h("span", { class: "badge accent" }, `OP/ED: ${(hikkaPreview.themesPreview || []).length}`),
              hikkaPreview.alreadyExists ? h("span", { class: "badge caution" }, "Дублікат — уже є в каталозі!") : null,
            ),
            h("label", { class: "check-row" }, importThemesCb, "Також імпортувати OP/ED"),
            h(
              "div",
              { class: "row-actions", style: { marginTop: "4px" } },
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm accent",
                  disabled: hikkaPreview.alreadyExists,
                  onclick: async () => {
                    try {
                      const res = await apiRequest("/api/animes", {
                        method: "POST",
                        body: {
                          malId: hikkaPreview.malId,
                          hikkaSlug: hikkaPreview.hikkaSlug,
                          title: hikkaPreview.title,
                          titleJa: hikkaPreview.titleJa || null,
                          titleUa: hikkaPreview.titleUa,
                          poster: hikkaPreview.poster,
                          importThemes: importThemesCb.checked,
                        },
                      });
                      const added = res.themesSync?.tracksAdded || 0;
                      showToast(`Аніме додано!${added ? ` (+${added} OP/ED)` : ""}`, "ok");
                      hikkaPreview = null;
                      renderHikkaPreview();
                      await fetchCatalog();
                      renderAnimesList();
                    } catch (err) {
                      showToast(err.message, "err");
                    }
                  },
                },
                "Додати в базу",
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm",
                  onclick: () => {
                    hikkaPreview = null;
                    renderHikkaPreview();
                  },
                },
                "Скинути",
              ),
            ),
          ),
        ),
      );
    };

    const hikkaForm = h(
      "form",
      {
        class: "inline-row",
        onsubmit: async (e) => {
          e.preventDefault();
          const mid = parseInt(malInput.value, 10);
          if (!mid || mid <= 0) return;
          fetchHikkaBtn.disabled = true;
          try {
            hikkaPreview = await apiRequest(`/api/hikka/anime/${mid}`);
            renderHikkaPreview();
          } catch (err) {
            showToast(err.message, "err");
          } finally {
            fetchHikkaBtn.disabled = false;
          }
        },
      },
      malInput,
      fetchHikkaBtn,
    );

    const manTitle = h("input", { type: "text", class: "textbox", required: true, placeholder: "Назва англійською (EN) *" });
    const manTitleJa = h("input", { type: "text", class: "textbox", placeholder: "Назва японською (Romaji)" });
    const manTitleUa = h("input", { type: "text", class: "textbox", placeholder: "Українська назва" });
    const manPosterFile = h("input", { type: "file", accept: "image/*" });
    const manualForm = h(
      "form",
      {
        style: { display: "grid", gap: "9px" },
        onsubmit: async (e) => {
          e.preventDefault();
          const fd = new FormData();
          fd.append("title", manTitle.value.trim());
          if (manTitleJa.value.trim()) fd.append("titleJa", manTitleJa.value.trim());
          if (manTitleUa.value.trim()) fd.append("titleUa", manTitleUa.value.trim());
          if (manPosterFile.files?.[0]) fd.append("poster", manPosterFile.files[0]);
          try {
            await apiRequest("/api/animes/manual", { method: "POST", body: fd });
            showToast("Аніме створено!", "ok");
            manualForm.reset();
            await fetchCatalog();
            renderAnimesList();
          } catch (err) {
            showToast(err.message, "err");
          }
        },
      },
      manTitle,
      manTitleJa,
      manTitleUa,
      manPosterFile,
      h("button", { type: "submit", class: "btn accent", style: { justifySelf: "start" } }, icon("add", "sm"), "Створити вручну"),
    );

    const animeSortControl = createSortControl({
      options: ADMIN_ANIME_SORT_OPTIONS,
      value: animeSort,
      dir: animeSortDir,
      ariaLabel: "Сортування списку тайтлів",
      onChange: ({ sortBy, sortDir }) => {
        animeSort = sortBy;
        animeSortDir = sortDir;
        store.adminAnimeSort = sortBy;
        store.adminAnimeSortDir = sortDir;
        animePage = 1;
        renderAnimesList();
      },
    });

    const syncAllMissingAnimeMetaBtn = createAdminMetaSyncButton({
      label: "Оновити інфу",
      title: "Підтягнути відсутні японські назви, жанри, студії, формат, епізоди та роки з Hikka / AniList",
      btnClass: "btn subtle sm",
      busyText: "Оновлення…",
      endpoint: "/api/admin/animes/sync-metadata-missing",
      onDone: renderAnimesList,
      formatToast: (res) => ({
        text: `Метадані аніме: оновлено ${res.updated ?? 0} з ${res.processed ?? 0}`,
        kind: (res.updated ?? 0) > 0 ? "ok" : "info",
      }),
    });

    const noOstOnlyBtn = h(
      "button",
      {
        type: "button",
        class: "btn sm",
        title: "Показати лише аніме без жодного треку (OST)",
        onclick: () => {
          animeNoOstOnly = !animeNoOstOnly;
          animePage = 1;
          renderAnimesList();
        },
      },
      "Без OST",
    );

    const deleteNoOstBtn = h(
      "button",
      {
        type: "button",
        class: "btn danger sm",
        hidden: true,
        title: "Пакетно видалити відфільтровані аніме без жодного треку",
        onclick: async () => {
          const allAnimes = store.catalog.animes || [];
          const targetList = filterAdminAnimes(allAnimes, animeSearchQuery, {
            sortBy: animeSort,
            sortDir: animeSortDir,
            titleLang: getAnimeTitleLang(),
          }).filter(({ anime }) => !(anime.tracks || []).length);
          if (!targetList.length) return;
          const isFiltered = Boolean(animeSearchQuery.trim());
          const ok = await openConfirmDialog({
            title: `Видалити ${targetList.length} аніме без OST?`,
            message: isFiltered
              ? `Буде видалено ${targetList.length} знайдених тайтлів без жодного треку. Тайтли з треками не чіпаються.`
              : `Буде видалено всі ${targetList.length} тайтлів без жодного треку. Тайтли з треками не чіпаються.`,
            confirmLabel: `Видалити (${targetList.length})`,
            danger: true,
          });
          if (!ok) return;
          deleteNoOstBtn.disabled = true;
          try {
            const res = await apiRequest("/api/admin/animes/delete-without-ost", {
              method: "POST",
              body: { animeIds: targetList.map(({ anime }) => anime.id) },
            });
            const removed = Number(res?.deleted || 0);
            showToast(`Видалено аніме без OST: ${removed}`, removed > 0 ? "ok" : "info");
            if (removed > 0 && !isFiltered) {
              animeNoOstOnly = false;
            }
            animePage = 1;
            await fetchCatalog();
            renderAnimesList();
          } catch (err) {
            showToast(err.message || "Не вдалося видалити аніме без OST", "err");
          } finally {
            deleteNoOstBtn.disabled = false;
          }
        },
      },
      icon("delete", "sm"),
      "Видалити",
    );

    const trackVerifySelect = h("select", {
      class: "select sm admin-verify-select",
      "aria-label": "Фільтр за верифікацією треку",
      title: "Фільтр за верифікацією треку",
      onchange: (e) => {
        animeTrackVerifiedFilter = e.target.value;
        animePage = 1;
        renderAnimesList();
      },
    });
    const moodVerifySelect = h("select", {
      class: "select sm admin-verify-select",
      "aria-label": "Фільтр за верифікацією настрою",
      title: "Фільтр за верифікацією настрою",
      onchange: (e) => {
        animeMoodVerifiedFilter = e.target.value;
        animePage = 1;
        renderAnimesList();
      },
    });

    const toolbar = createAdminSearchToolbar({
      id: "admin-animes-search",
      label: "Пошук доданих аніме та треків",
      placeholder: "Пошук доданих аніме, треків, виконавців або MAL ID…",
      value: animeSearchQuery,
      onInput: (next) => {
        animeSearchQuery = next;
        animePage = 1;
        renderAnimesList();
      },
      onCollapseAll: () => {
        expandedAdminAnimes.clear();
        renderAnimesList();
      },
      extraActions: [
        trackVerifySelect,
        moodVerifySelect,
        noOstOnlyBtn,
        deleteNoOstBtn,
        animeSortControl.el,
        syncAllMissingAnimeMetaBtn,
      ],
    });

    const listEl = h("div", { class: "admin-list" });
    const paginationEl = h("div");

    const formsGrid = h(
      "div",
      { class: "admin-forms-grid" },
      h(
        "section",
        { class: "card admin-form-card" },
        h("h3", null, hikkaIcon("sm"), "Імпорт одного аніме (Hikka MAL ID)"),
        hikkaForm,
        hikkaPreviewSlot,
      ),
      h(
        "section",
        { class: "card admin-form-card" },
        h("h3", null, icon("add", "sm"), "Додати аніме вручну"),
        manualForm,
      ),
    );

    const root = h("div", { class: "admin-stack" }, importerSlot, formsGrid, toolbar.el, listEl, paginationEl);
    animesView = {
      root,
      importerSlot,
      renderHikkaPreview,
      toolbar,
      trackVerifySelect,
      moodVerifySelect,
      noOstOnlyBtn,
      deleteNoOstBtn,
      animeSortControl,
      listEl,
      paginationEl,
    };
    return animesView;
  };

  const renderAnimesList = () => {
    const view = ensureAnimesView();
    const allAnimes = store.catalog.animes || [];
    const validAnimeIds = new Set(allAnimes.map((a) => a.id));
    for (const id of expandedAdminAnimes) {
      if (!validAnimeIds.has(id)) expandedAdminAnimes.delete(id);
    }
    const totalAll = allAnimes.length;
    const noOstCount = allAnimes.filter((a) => !(a.tracks || []).length).length;

    let trVerifiedCnt = 0;
    let trUnverifiedCnt = 0;
    let moodVerifiedCnt = 0;
    let moodAutoCnt = 0;
    let moodMissingCnt = 0;
    for (const a of allAnimes) {
      for (const tr of a.tracks || []) {
        if (tr.isBanned) continue;
        if (tr.verified) trVerifiedCnt += 1;
        else trUnverifiedCnt += 1;
        if (!tr.mood) moodMissingCnt += 1;
        else if (tr.moodLocked) moodVerifiedCnt += 1;
        else moodAutoCnt += 1;
      }
    }
    if (view.trackVerifySelect) {
      view.trackVerifySelect.replaceChildren(
        h("option", { value: "all", selected: animeTrackVerifiedFilter === "all" }, "Трек: усі"),
        h("option", { value: "unverified", selected: animeTrackVerifiedFilter === "unverified" }, `Трек: до перевірки (${trUnverifiedCnt})`),
        h("option", { value: "verified", selected: animeTrackVerifiedFilter === "verified" }, `Трек: верифіковано (${trVerifiedCnt})`),
      );
    }
    if (view.moodVerifySelect) {
      view.moodVerifySelect.replaceChildren(
        h("option", { value: "all", selected: animeMoodVerifiedFilter === "all" }, "Настрій: усі"),
        h("option", { value: "unverified", selected: animeMoodVerifiedFilter === "unverified" }, `Настрій: до опрацювання (${moodAutoCnt + moodMissingCnt})`),
        h("option", { value: "auto", selected: animeMoodVerifiedFilter === "auto" }, `Настрій: авто (${moodAutoCnt})`),
        h("option", { value: "missing", selected: animeMoodVerifiedFilter === "missing" }, `Настрій: без аналізу (${moodMissingCnt})`),
        h("option", { value: "verified", selected: animeMoodVerifiedFilter === "verified" }, `Настрій: верифіковано (${moodVerifiedCnt})`),
      );
    }

    if (view.noOstOnlyBtn) {
      view.noOstOnlyBtn.textContent = `Без OST (${noOstCount})`;
      view.noOstOnlyBtn.classList.toggle("accent", animeNoOstOnly);
      view.noOstOnlyBtn.setAttribute("aria-pressed", String(animeNoOstOnly));
    }
    const titleLang = getAnimeTitleLang();
    const hasVerifyFilter = animeTrackVerifiedFilter !== "all" || animeMoodVerifiedFilter !== "all";
    let filtered = filterAdminAnimes(allAnimes, animeSearchQuery, {
      sortBy: animeSort,
      sortDir: animeSortDir,
      titleLang,
      trackVerified: animeTrackVerifiedFilter,
      moodVerified: animeMoodVerifiedFilter,
    });
    if (animeNoOstOnly) {
      filtered = filtered.filter(({ anime }) => !(anime.tracks || []).length);
    }
    if (view.deleteNoOstBtn) {
      const showDelete = animeNoOstOnly && filtered.length > 0;
      view.deleteNoOstBtn.hidden = !showDelete;
      if (showDelete) {
        view.deleteNoOstBtn.replaceChildren(icon("delete", "sm"), `Видалити (${filtered.length})`);
      }
    }
    const paged = paginateItems(filtered, animePage, animePageSize);
    animePage = paged.page;

    const queryActive = Boolean(animeSearchQuery.trim() || animeNoOstOnly || hasVerifyFilter);
    const countLabel = queryActive
      ? `Знайдено: ${filtered.length} з ${totalAll}`
      : `Усього тайтлів: ${totalAll}`;
    view.toolbar.syncMeta(countLabel, expandedAdminAnimes.size);

    const nowMs = getServerNowMs();
    const animeCards = paged.items.length
      ? paged.items.map(({ anime, matchedTrackCount, matchedVerificationCount }) => {
          const isOpen = expandedAdminAnimes.has(anime.id);
          const visibleTracks = hasVerifyFilter
            ? (anime.tracks || []).filter((tr) =>
                matchesAdminVerificationFilter(tr, {
                  trackVerified: animeTrackVerifiedFilter,
                  moodVerified: animeMoodVerifiedFilter,
                }),
              )
            : anime.tracks || [];
          const groups = isOpen ? groupAnimeTracksForAdmin(visibleTracks) : [];
          const animeCdRem = getAnimeCooldownRemainingSec(anime.id, store.radio, nowMs);
          const toggleAnime = () => {
            if (expandedAdminAnimes.has(anime.id)) expandedAdminAnimes.delete(anime.id);
            else expandedAdminAnimes.add(anime.id);
            renderAnimesList();
          };

          const labelText = anime.displayTitle || anime.title;
          const origTitleText = getAnimeOriginalTitle(anime, titleLang);

          return h(
            "article",
            {
              class: `card expander admin-anime-card${isOpen ? " is-open" : ""}`,
              dataset: { adminAnimeId: anime.id },
            },
            h(
              "div",
              { class: "admin-anime-top" },
              h("button", {
                type: "button",
                class: "catalog-card-hitarea",
                "aria-expanded": String(isOpen),
                "aria-label": `${isOpen ? "Згорнути" : "Розгорнути"} ${labelText}`,
                onclick: toggleAnime,
              }),
              h(
                "div",
                { class: "admin-anime-head" },
                createPosterEl(anime.poster, anime.displayTitle, "thumb poster lg"),
                h(
                  "div",
                  { class: "catalog-anime-info" },
                  h("h2", null, labelText),
                  origTitleText && origTitleText !== labelText ? h("p", null, origTitleText) : null,
                  h(
                    "div",
                    { class: "anime-card-badges" },
                    h("span", { class: "badge" }, `Треків: ${(anime.tracks || []).length}`),
                    anime.malId ? h("span", { class: "badge" }, `MAL #${anime.malId}`) : null,
                    hasVerifyFilter && matchedVerificationCount > 0
                      ? h("span", { class: "badge caution num" }, `За фільтром: ${matchedVerificationCount}`)
                      : null,
                    queryActive && matchedTrackCount > 0
                      ? h("span", { class: "badge accent" }, `Збігів у треках: ${matchedTrackCount}`)
                      : null,
                    animeCdRem > 0
                      ? h(
                          "span",
                          {
                            class: "badge caution num",
                            dataset: { animeCd: anime.id },
                            title: "Активний кулдаун тайтлу",
                          },
                          icon("history", "sm"),
                          h("span", { class: "cd-val" }, formatCooldownRemaining(animeCdRem)),
                        )
                      : null,
                  ),
                ),
              ),
              h(
                "div",
                { class: "row-actions admin-anime-actions" },
                animeCdRem > 0
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "btn sm",
                        title: "Зняти кулдаун із цього тайтлу",
                        onclick: async () => {
                          try {
                            await apiRequest(`/api/admin/radio/anime-cooldowns/${encodeURIComponent(anime.id)}`, {
                              method: "DELETE",
                            });
                            showToast(`Кулдаун тайтлу знято: «${anime.displayTitle || anime.title}»`, "ok");
                          } catch (err) {
                            showToast(err.message || "Не вдалося зняти кулдаун", "err");
                          }
                        },
                      },
                      icon("history", "sm"),
                      "Зняти КД",
                    )
                  : null,
                createAdminMetaSyncButton({
                  label: "Інфа",
                  title: "Оновити жанри, рік, формат, епізоди і студію з Hikka / AniList",
                  iconName: "info",
                  endpoint: `/api/animes/${encodeURIComponent(anime.id)}/sync-metadata`,
                  onDone: renderAnimesList,
                  formatToast: (res) => ({
                    text: res.updated ? "Метадані аніме оновлено!" : "Нових даних не знайдено",
                    kind: res.updated ? "ok" : "info",
                  }),
                }),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm",
                    title: "Допарсити OP/ED та Insert Songs (OST) з AnimeThemes / AnisongDB",
                    onclick: async (e) => {
                      const btn = e.currentTarget;
                      btn.disabled = true;
                      try {
                        const res = await apiRequest(
                          `/api/animes/${encodeURIComponent(anime.id)}/sync-animethemes`,
                          { method: "POST" },
                        );
                        showToast(`Синхронізовано: +${res.tracksAdded} нових, оновлено ${res.tracksUpdated}`, "ok");
                        await fetchCatalog();
                        expandedAdminAnimes.add(anime.id);
                        renderAnimesList();
                      } catch (err) {
                        showToast(err.message, "err");
                      } finally {
                        btn.disabled = false;
                      }
                    },
                  },
                  icon("refresh", "sm"),
                  "AnimeThemes",
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm",
                    title: "Знайти OST-альбоми на YouTube Music і вибрати треки для імпорту",
                    onclick: () =>
                      openOstAlbumModal({
                        anime,
                        onSaved: () => {
                          expandedAdminAnimes.add(anime.id);
                          renderAnimesList();
                        },
                      }),
                  },
                  icon("music", "sm"),
                  "OST-альбоми",
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm accent",
                    onclick: () => openTrackFormModal({ animeId: anime.id, onSaved: renderAnimesList }),
                  },
                  icon("add", "sm"),
                  "Трек",
                ),
                createOpenInCatalogLink({
                  route: catalogRoute(labelText, { animeId: anime.id }),
                  title: "Відкрити цей тайтл у каталозі",
                  ariaLabel: `Відкрити «${labelText}» у каталозі`,
                }),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn icon-only sm",
                    title: t.common.edit,
                    "aria-label": t.common.edit,
                    onclick: () => openEditAnimeModal(anime, renderAnimesList),
                  },
                  icon("edit", "sm"),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn danger icon-only sm",
                    title: t.common.delete,
                    "aria-label": t.common.delete,
                    onclick: async () => {
                      const ok = await openConfirmDialog({
                        title: `Видалити «${anime.displayTitle}»`,
                        message: "Видалити аніме та всі його треки? Локальні аудіофайли залишаться в «Неприв'язаних».",
                        confirmLabel: t.common.delete,
                      });
                      if (!ok) return;
                      try {
                        await apiRequest(`/api/animes/${encodeURIComponent(anime.id)}`, { method: "DELETE" });
                        expandedAdminAnimes.delete(anime.id);
                        showToast("Аніме видалено", "ok");
                        await Promise.all([fetchCatalog(), loadUnbound()]);
                        renderAnimesList();
                      } catch (err) {
                        showToast(err.message, "err");
                      }
                    },
                  },
                  icon("delete", "sm"),
                ),
              ),
              h("span", { class: "chev", "aria-hidden": "true" }, icon("chevron-down")),
            ),
            isOpen
              ? h(
                  "div",
                  { class: "expander-body" },
                  groups.length
                    ? groups.map((g) =>
                        h(
                          "div",
                          { class: "catalog-group" },
                          h("div", { class: "catalog-group-head" }, g.label),
                          ...g.sections.map((sec) =>
                            h(
                              "div",
                              { class: "catalog-group" },
                              h("div", { class: typeDividerClass(sec.typeKey) }, sec.label),
                              ...sec.tracks.map((tr) => {
                                const metaBits = [tr.artistDisplay];
                                if (tr.partTitle) metaBits.push(tr.partTitle);
                                if (tr.album) metaBits.push(tr.album);
                                if (tr.episode) metaBits.push(`Епізод ${tr.episode}`);
                                if (tr.isBanned && tr.bannedReason) {
                                  metaBits.push(`Заблоковано: ${tr.bannedReason}`);
                                }

                                return h(
                                  "div",
                                  { class: `list-row admin-track-row${tr.isBanned ? " is-banned" : ""}` },
                                  tr.typeLabel
                                    ? h("span", { class: typeChipClass(tr.type, { muted: true }) }, tr.typeLabel)
                                    : h("span", { class: "type-chip is-muted" }, "—"),
                                  h(
                                    "div",
                                    { class: "row-main" },
                                    h("strong", { title: tr.title }, tr.title),
                                    h("small", { title: metaBits.join(" · ") }, metaBits.join(" · ")),
                                  ),
                                  h(
                                    "div",
                                    { class: "row-side admin-track-side" },
                                    tr.isBanned
                                      ? h(
                                          "span",
                                          {
                                            class: "badge critical",
                                            title: tr.bannedReason
                                              ? `Заблоковано: ${tr.bannedReason}`
                                              : "Трек заблоковано в каталозі",
                                          },
                                          icon("ban", "sm"),
                                          "Заблоковано",
                                        )
                                      : renderAudioSourceBadge(tr),
                                    createVerifyTrackToggleButton(tr, renderAnimesList),
                                    renderTrackMoodBadge(tr, renderAnimesList),
                                    tr.links?.spotify
                                      ? h(
                                          "a",
                                          {
                                            href: tr.links.spotify,
                                            target: "_blank",
                                            rel: "noopener noreferrer",
                                            class: "badge icon-badge spotify",
                                            title: "Відкрити у Spotify",
                                            "aria-label": "Spotify",
                                          },
                                          icon("spotify", "sm"),
                                        )
                                      : null,
                                    h(
                                      "div",
                                      { class: "row-actions" },
                                      h(
                                        "button",
                                        {
                                          type: "button",
                                          class: "btn sm",
                                          title: "Обрати або замінити версію на YouTube Music",
                                          onclick: () => openYtmVersionModal(tr, { onUpdated: renderAnimesList }),
                                        },
                                        icon("ytm", "sm"),
                                        "Версія",
                                      ),
                                      !tr.isBanned ? createAnalyzeMoodButton(tr, renderAnimesList) : null,
                                      tr.audioFileId
                                        ? h(
                                            "button",
                                            {
                                              type: "button",
                                              class: "btn sm",
                                              onclick: async () => {
                                                try {
                                                  await apiRequest(`/api/tracks/${encodeURIComponent(tr.id)}/bind-file`, {
                                                    method: "DELETE",
                                                  });
                                                  showToast("Файл відв'язано", "info");
                                                  await Promise.all([fetchCatalog(), loadUnbound()]);
                                                  renderAnimesList();
                                                } catch (err) {
                                                  showToast(err.message, "err");
                                                }
                                              },
                                            },
                                            "Відв'язати",
                                          )
                                        : h(
                                            "button",
                                            {
                                              type: "button",
                                              class: "btn sm",
                                              onclick: async () => {
                                                await loadUnbound();
                                                openBindDialog({
                                                  mode: "from-track",
                                                  track: tr,
                                                  animeId: anime.id,
                                                  unboundFiles: unboundData.files || [],
                                                  onDone: () => {
                                                    loadUnbound();
                                                    renderAnimesList();
                                                  },
                                                });
                                              },
                                            },
                                            icon("link", "sm"),
                                            "Файл",
                                          ),
                                      h(
                                        "button",
                                        {
                                          type: "button",
                                          class: `btn icon-only sm${tr.isBanned ? " danger" : ""}`,
                                          title: tr.isBanned
                                            ? "Керувати блокуванням / розблокувати трек"
                                            : "Заблокувати трек у каталозі",
                                          "aria-label": tr.isBanned ? "Розблокувати трек" : "Заблокувати трек",
                                          onclick: () =>
                                            openBanTrackModal(tr, { onSaved: renderAnimesList }),
                                        },
                                        icon("ban", "sm"),
                                      ),
                                      h(
                                        "button",
                                        {
                                          type: "button",
                                          class: "btn icon-only sm",
                                          title: t.common.edit,
                                          "aria-label": t.common.edit,
                                          onclick: () =>
                                            openTrackFormModal({
                                              animeId: anime.id,
                                              track: tr,
                                              onSaved: renderAnimesList,
                                            }),
                                        },
                                        icon("edit", "sm"),
                                      ),
                                      h(
                                        "button",
                                        {
                                          type: "button",
                                          class: "btn danger icon-only sm",
                                          title: t.common.delete,
                                          "aria-label": t.common.delete,
                                          onclick: async () => {
                                            const ok = await openConfirmDialog({
                                              title: "Видалити трек",
                                              message: `Видалити трек «${tr.title}»?`,
                                              confirmLabel: t.common.delete,
                                            });
                                            if (!ok) return;
                                            try {
                                              await apiRequest(`/api/tracks/${encodeURIComponent(tr.id)}`, {
                                                method: "DELETE",
                                              });
                                              showToast("Трек видалено", "ok");
                                              await Promise.all([fetchCatalog(), loadUnbound()]);
                                              renderAnimesList();
                                            } catch (err) {
                                              showToast(err.message, "err");
                                            }
                                          },
                                        },
                                        icon("delete", "sm"),
                                      ),
                                    ),
                                  ),
                                );
                              }),
                            ),
                          ),
                        ),
                      )
                    : h("div", { class: "empty" }, h("p", null, "Треків ще немає. Натисніть «AnimeThemes» або «+ Трек».")),
                )
              : null,
          );
        })
      : [
          h(
            "div",
            { class: "card empty" },
            icon(queryActive ? "search" : "library"),
            h(
              "p",
              null,
              queryActive
                ? `За запитом «${animeSearchQuery.trim()}» нічого не знайдено.`
                : "Каталог порожній. Імпортуйте аніме через Hikka або AnimeThemes вище.",
            ),
          ),
        ];

    view.listEl.replaceChildren(...animeCards);
    renderAdminPagination(view.paginationEl, {
      ...paged,
      pageSizeOptions: [12, 24, 48],
      ariaLabel: "Сторінки списку аніме",
      selectId: "admin-animes-pagesize",
      onPageChange: (next) => {
        animePage = next;
        renderAnimesList();
      },
      onPageSizeChange: (nextSize) => {
        animePageSize = nextSize;
        animePage = 1;
        renderAnimesList();
      },
      scrollTarget: view.toolbar.el,
    });
  };

  const renderAnimesTab = ({ listOnly = false } = {}) => {
    const view = ensureAnimesView();
    if (tabContent.firstChild !== view.root) {
      tabContent.replaceChildren(view.root);
    }
    if (!listOnly) {
      view.importerSlot.replaceChildren(renderAnimeThemesImporter());
      view.renderHikkaPreview();
    }
    renderAnimesList();
  };

  // ── Tab 2: Artists ───────────────────────────────────────────────────────
  let artistsView = null;
  const ensureArtistsView = () => {
    if (artistsView) return artistsView;

    const nameIn = h("input", { type: "text", class: "textbox", required: true, placeholder: "Ім'я виконавця *" });
    const aliasIn = h("input", { type: "text", class: "textbox", placeholder: "Псевдонім (напр. Coda)" });
    const photoIn = h("input", { type: "text", class: "textbox", placeholder: "Фото (URL)" });
    const photoFile = h("input", { type: "file", accept: "image/*" });

    const createForm = h(
      "form",
      {
        class: "form-grid",
        style: { padding: "0 16px 16px" },
        onsubmit: async (e) => {
          e.preventDefault();
          try {
            if (photoFile.files?.[0]) {
              const fd = new FormData();
              fd.append("name", nameIn.value.trim());
              if (aliasIn.value.trim()) fd.append("alias", aliasIn.value.trim());
              fd.append("photoFile", photoFile.files[0]);
              await apiRequest("/api/artists", { method: "POST", body: fd });
            } else {
              await apiRequest("/api/artists", {
                method: "POST",
                body: {
                  name: nameIn.value.trim(),
                  alias: aliasIn.value.trim() || null,
                  photo: photoIn.value.trim() || null,
                },
              });
            }
            showToast("Виконавця збережено!", "ok");
            createForm.reset();
            await fetchCatalog();
            renderArtistsList();
          } catch (err) {
            showToast(err.message, "err");
          }
        },
      },
      h("div", { class: "field" }, h("label", { class: "req" }, "Ім'я"), nameIn),
      h("div", { class: "field" }, h("label", null, "Псевдонім"), aliasIn),
      h("div", { class: "field" }, h("label", null, "Фото (URL)"), photoIn),
      h("div", { class: "field" }, h("label", null, "Або завантажити фото"), photoFile),
      h("div", { class: "span-2" }, h("button", { type: "submit", class: "btn accent" }, icon("add", "sm"), "Додати виконавця")),
    );

    const syncAllMissingArtistsBtn = createAdminMetaSyncButton({
      label: "Оновити фото й інфу",
      title: "Підтягнути відсутні фото, банери й біографії з YTM / Hikka / AniList",
      btnClass: "btn subtle sm",
      busyText: "Оновлення…",
      endpoint: "/api/admin/artists/sync-metadata-missing",
      onDone: renderArtistsList,
      formatToast: (res) => ({
        text: `Метадані виконавців: оновлено ${res.updated ?? 0} з ${res.processed ?? 0}`,
        kind: (res.updated ?? 0) > 0 ? "ok" : "info",
      }),
    });

    const toolbar = createAdminSearchToolbar({
      id: "admin-artists-search",
      label: "Пошук доданих виконавців",
      placeholder: "Пошук виконавця, псевдоніму, треку або аніме…",
      value: artistSearchQuery,
      onInput: (next) => {
        artistSearchQuery = next;
        artistPage = 1;
        renderArtistsList();
      },
      onCollapseAll: () => {
        expandedAdminArtists.clear();
        renderArtistsList();
      },
      extraActions: [syncAllMissingArtistsBtn],
    });

    const listEl = h("div", { class: "admin-list" });
    const paginationEl = h("div");
    const createCard = h(
      "section",
      { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, icon("person"), "Додати виконавця")),
      createForm,
    );

    const root = h("div", { class: "admin-stack" }, createCard, toolbar.el, listEl, paginationEl);
    artistsView = { root, toolbar, listEl, paginationEl };
    return artistsView;
  };

  const renderArtistsList = () => {
    const view = ensureArtistsView();
    const allArtists = store.catalog.artists || [];
    const validArtistIds = new Set(allArtists.map((a) => a.id));
    for (const id of expandedAdminArtists) {
      if (!validArtistIds.has(id)) expandedAdminArtists.delete(id);
    }
    const tracksById = new Map(getAllTracksFlat().map((tr) => [tr.id, tr]));
    const filtered = filterAdminArtists(allArtists, tracksById, artistSearchQuery);
    const paged = paginateItems(filtered, artistPage, artistPageSize);
    artistPage = paged.page;

    const queryActive = Boolean(artistSearchQuery.trim());
    const countLabel = queryActive
      ? `Знайдено: ${filtered.length} з ${allArtists.length}`
      : `Усього виконавців: ${allArtists.length}`;
    view.toolbar.syncMeta(countLabel, expandedAdminArtists.size);

    const artistCards = paged.items.length
      ? paged.items.map(({ artist: art, tracks: artTracks, matchedTrackCount }) => {
          const isOpen = expandedAdminArtists.has(art.id);
          const avatar = art.photo
            ? h("div", { class: "persona" }, h("img", { src: mediaUrl(art.photo), alt: art.name, loading: "lazy" }))
            : h("div", { class: "persona" }, (art.alias || art.name || "?").slice(0, 1).toUpperCase());

          const toggleArtist = () => {
            if (expandedAdminArtists.has(art.id)) expandedAdminArtists.delete(art.id);
            else expandedAdminArtists.add(art.id);
            renderArtistsList();
          };

          const labelText = art.alias || art.name;

          return h(
            "article",
            {
              class: `card expander admin-anime-card admin-artist-card${isOpen ? " is-open" : ""}`,
              dataset: { adminArtistId: art.id },
            },
            h(
              "div",
              { class: "admin-anime-top" },
              h("button", {
                type: "button",
                class: "catalog-card-hitarea",
                "aria-expanded": String(isOpen),
                "aria-label": `${isOpen ? "Згорнути" : "Розгорнути"} ${labelText}`,
                onclick: toggleArtist,
              }),
              h(
                "div",
                { class: "admin-anime-head" },
                avatar,
                h(
                  "div",
                  { class: "catalog-anime-info" },
                  h("h2", null, labelText),
                  art.alias ? h("p", null, art.name) : null,
                  h(
                    "div",
                    { class: "anime-card-badges" },
                    h("span", { class: "badge" }, `Треків: ${artTracks.length}`),
                    queryActive && matchedTrackCount > 0
                      ? h("span", { class: "badge accent" }, `Збігів у треках: ${matchedTrackCount}`)
                      : null,
                  ),
                ),
              ),
              h(
                "div",
                { class: "row-actions admin-anime-actions" },
                createAdminMetaSyncButton({
                  label: "Інфа",
                  title: "Підтягнути фото, банер і біографію з YTM / Hikka / AniList",
                  iconName: "sync",
                  endpoint: `/api/artists/${encodeURIComponent(art.id)}/sync-metadata`,
                  onDone: renderArtistsList,
                  formatToast: (res) => ({
                    text: res.updated ? "Дані виконавця оновлено!" : "Нових даних не знайдено",
                    kind: res.updated ? "ok" : "info",
                  }),
                }),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm",
                    title: "Обрати інший канал YouTube Music та замінити профіль виконавця",
                    onclick: () => openYtmArtistModal(art, { onUpdated: renderArtistsList }),
                  },
                  icon("ytm", "sm"),
                  "Замінити YTM",
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm",
                    title: "Знайти всі аніме-тайтли цього виконавця в парсері",
                    onclick: () => {
                      activeTab = "animes";
                      importerTab = "artist";
                      artistParserQuery = art.name;
                      artistParserArtistId = null;
                      renderTabsHeader();
                      renderActiveTab();
                      window.scrollTo({ top: 0, behavior: "smooth" });
                      runArtistParserSearch({ query: art.name, artistId: null });
                    },
                  },
                  icon("search", "sm"),
                  "Тайтли",
                ),
                h(
                  "button",
                  { type: "button", class: "btn sm", onclick: () => openLinkTracksModal(art, renderArtistsList) },
                  icon("link", "sm"),
                  "Прив'язати треки",
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm accent",
                    title: "Додати власний сингл або альбом виконавцю",
                    onclick: () => openAddReleaseModal(art, renderArtistsList),
                  },
                  icon("add", "sm"),
                  "Реліз",
                ),
                createOpenInCatalogLink({
                  route: artistRoute(art.id),
                  title: "Відкрити сторінку виконавця у каталозі",
                  ariaLabel: `Відкрити виконавця «${labelText}» у каталозі`,
                }),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn icon-only sm",
                    title: t.common.edit,
                    "aria-label": t.common.edit,
                    onclick: () => openEditArtistModal(art, renderArtistsList),
                  },
                  icon("edit", "sm"),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "btn danger icon-only sm",
                    title: t.common.delete,
                    "aria-label": t.common.delete,
                    onclick: async () => {
                      const ok = await openConfirmDialog({
                        title: `Видалити виконавця «${art.name}»`,
                        message: "Виконавця буде прибрано з усіх треків (решта співвиконавців збережеться).",
                        confirmLabel: t.common.delete,
                      });
                      if (!ok) return;
                      try {
                        await apiRequest(`/api/artists/${encodeURIComponent(art.id)}`, { method: "DELETE" });
                        expandedAdminArtists.delete(art.id);
                        showToast("Виконавця видалено", "ok");
                        await fetchCatalog();
                        renderArtistsList();
                      } catch (err) {
                        showToast(err.message, "err");
                      }
                    },
                  },
                  icon("delete", "sm"),
                ),
              ),
              h("span", { class: "chev", "aria-hidden": "true" }, icon("chevron-down")),
            ),
            isOpen
              ? (() => {
                  const artReleases = (store.catalog.releases || []).filter((r) => r.artistId === art.id);
                  const animeTracks = artTracks.filter((tr) => !tr.releaseId);
                  const subTab = artistSubTabById.get(art.id) || (artReleases.length ? "releases" : "anime");
                  const renderTrackRow = (tr) =>
                    h(
                      "div",
                      { class: "list-row admin-track-row" },
                      tr.typeLabel
                        ? h("span", { class: typeChipClass(tr.type, { muted: true }) }, tr.typeLabel)
                        : h("span", { class: "type-chip is-muted" }, tr.trackNumber ? `#${tr.trackNumber}` : "—"),
                      h(
                        "div",
                        { class: "row-main" },
                        h("strong", { title: tr.title }, tr.title),
                        h("small", null, tr.releaseId ? (tr.releaseTitle || "Реліз") : renderMetaLinks(tr)),
                      ),
                      h(
                        "div",
                        { class: "row-side admin-track-side" },
                        renderAudioSourceBadge(tr),
                        createVerifyTrackToggleButton(tr, renderArtistsList),
                        renderTrackMoodBadge(tr, renderArtistsList),
                        h(
                          "div",
                          { class: "row-actions" },
                          h(
                            "button",
                            {
                              type: "button",
                              class: "btn sm",
                              title: "Обрати або замінити версію треку / кліпу",
                              onclick: () => openYtmVersionModal(tr, { onUpdated: renderArtistsList }),
                            },
                            icon("ytm", "sm"),
                            "Версія",
                          ),
                          !tr.isBanned ? createAnalyzeMoodButton(tr, renderArtistsList) : null,
                          h(
                            "button",
                            {
                              type: "button",
                              class: "btn sm",
                              onclick: () =>
                                openTrackFormModal({ animeId: tr.animeId, track: tr, onSaved: renderArtistsList }),
                            },
                            "Редагувати",
                          ),
                          tr.releaseId
                            ? h(
                                "button",
                                {
                                  type: "button",
                                  class: "btn danger sm icon-only",
                                  title: "Видалити трек",
                                  onclick: async () => {
                                    const ok = await openConfirmDialog({
                                      title: `Видалити трек «${tr.title}»`,
                                      message: "Трек буде видалено з релізу.",
                                      confirmLabel: t.common.delete,
                                    });
                                    if (!ok) return;
                                    try {
                                      await apiRequest(`/api/tracks/${encodeURIComponent(tr.id)}`, { method: "DELETE" });
                                      showToast("Трек видалено", "ok");
                                      await fetchCatalog();
                                      renderArtistsList();
                                    } catch (err) {
                                      showToast(err.message, "err");
                                    }
                                  },
                                },
                                icon("delete", "sm"),
                              )
                            : null,
                        ),
                      ),
                    );

                  const relTypeLabel = (rt) => (rt === "album" ? "Альбом" : rt === "ep" ? "EP" : "Сингл");

                  return h(
                    "div",
                    { class: "expander-body" },
                    h(
                      "div",
                      { class: "admin-artist-subtabs" },
                      h(
                        "button",
                        {
                          type: "button",
                          class: `btn sm${subTab === "releases" ? " accent" : " subtle"}`,
                          onclick: () => {
                            artistSubTabById.set(art.id, "releases");
                            renderArtistsList();
                          },
                        },
                        `Власні релізи (${artReleases.length})`,
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          class: `btn sm${subTab === "anime" ? " accent" : " subtle"}`,
                          onclick: () => {
                            artistSubTabById.set(art.id, "anime");
                            renderArtistsList();
                          },
                        },
                        `Аніме-OST (${animeTracks.length})`,
                      ),
                    ),
                    subTab === "releases"
                      ? artReleases.length
                        ? h(
                            "div",
                            { class: "admin-artist-tracks", style: { gap: "10px" } },
                            ...artReleases.map((rel) =>
                              h(
                                "div",
                                { class: "admin-release-card" },
                                h(
                                  "div",
                                  { class: "admin-release-head" },
                                  h(
                                    "div",
                                    { class: "row-actions" },
                                    h("strong", null, rel.title),
                                    h("span", { class: "badge" }, relTypeLabel(rel.releaseType)),
                                    rel.year ? h("span", { class: "badge num" }, String(rel.year)) : null,
                                  ),
                                  h(
                                    "div",
                                    { class: "row-actions" },
                                    h(
                                      "button",
                                      {
                                        type: "button",
                                        class: "btn sm",
                                        onclick: () => openAddReleaseTrackModal(rel, renderArtistsList),
                                      },
                                      icon("add", "sm"),
                                      "Трек",
                                    ),
                                    h(
                                      "button",
                                      {
                                        type: "button",
                                        class: "btn sm",
                                        onclick: () => openEditReleaseModal(rel, renderArtistsList),
                                      },
                                      "Ред.",
                                    ),
                                    h(
                                      "button",
                                      {
                                        type: "button",
                                        class: "btn danger sm icon-only",
                                        title: "Видалити реліз",
                                        onclick: async () => {
                                          const ok = await openConfirmDialog({
                                            title: `Видалити реліз «${rel.title}»`,
                                            message: "Буде видалено реліз і всі його треки.",
                                            confirmLabel: t.common.delete,
                                          });
                                          if (!ok) return;
                                          try {
                                            await apiRequest(`/api/releases/${encodeURIComponent(rel.id)}`, { method: "DELETE" });
                                            showToast("Реліз видалено", "ok");
                                            await fetchCatalog();
                                            renderArtistsList();
                                          } catch (err) {
                                            showToast(err.message, "err");
                                          }
                                        },
                                      },
                                      icon("delete", "sm"),
                                    ),
                                  ),
                                ),
                                h(
                                  "div",
                                  { class: "admin-release-tracks" },
                                  ...(rel.tracks || []).map((tr) => renderTrackRow(tr)),
                                ),
                              ),
                            ),
                          )
                        : h(
                            "p",
                            { class: "field-hint", style: { padding: "0 14px 10px" } },
                            "Ще немає власних синглів чи альбомів. Натисніть «+ Реліз», щоб додати.",
                          )
                      : animeTracks.length
                      ? h("div", { class: "admin-artist-tracks" }, ...animeTracks.map((tr) => renderTrackRow(tr)))
                      : h("div", { class: "empty" }, h("p", null, "Аніме-OST не прив'язані.")),
                  );
                })()
              : null,
          );
        })
      : [
          h(
            "div",
            { class: "card empty" },
            icon(queryActive ? "search" : "person"),
            h(
              "p",
              null,
              queryActive
                ? `За запитом «${artistSearchQuery.trim()}» виконавців не знайдено.`
                : "Виконавців ще немає",
            ),
          ),
        ];

    view.listEl.replaceChildren(...artistCards);
    renderAdminPagination(view.paginationEl, {
      ...paged,
      pageSizeOptions: [16, 32, 64],
      ariaLabel: "Сторінки списку виконавців",
      selectId: "admin-artists-pagesize",
      onPageChange: (next) => {
        artistPage = next;
        renderArtistsList();
      },
      onPageSizeChange: (nextSize) => {
        artistPageSize = nextSize;
        artistPage = 1;
        renderArtistsList();
      },
      scrollTarget: view.toolbar.el,
    });
  };

  const renderArtistsTab = () => {
    const view = ensureArtistsView();
    if (tabContent.firstChild !== view.root) {
      tabContent.replaceChildren(view.root);
    }
    renderArtistsList();
  };

  // ── Tab 3: Unbound Files, Artistless Tracks, & YTM-Not-Found Tracks ─────
  let unboundView = null;
  const ensureUnboundView = () => {
    if (unboundView) return unboundView;

    const fileInput = h("input", {
      type: "file",
      accept: ".mp3,.ogg,.wav,.flac,.m4a,.aac,audio/*",
      multiple: true,
      hidden: true,
    });

    const uploadFiles = async (fileList) => {
      const files = Array.from(fileList || []);
      if (!files.length) return;
      let okCount = 0;
      for (const f of files) {
        const fd = new FormData();
        fd.append("file", f);
        try {
          await apiRequest("/api/files", { method: "POST", body: fd });
          okCount += 1;
        } catch (err) {
          showToast(`${f.name}: ${err.message}`, "err");
        }
      }
      if (okCount > 0) {
        showToast(`Завантажено файлів: ${okCount}`, "ok");
        await loadUnbound();
        renderUnboundLists();
      }
    };

    fileInput.addEventListener("change", () => uploadFiles(fileInput.files));
    const dz = h(
      "div",
      {
        class: "file-drop",
        tabindex: "0",
        role: "button",
        onclick: () => fileInput.click(),
        onkeydown: (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            fileInput.click();
          } else if (e.key === " ") {
            e.preventDefault();
          }
        },
        onkeyup: (e) => {
          if (e.key === " ") {
            fileInput.click();
          }
        },
        ondragover: (e) => {
          e.preventDefault();
          dz.classList.add("drag-over");
        },
        ondragleave: () => dz.classList.remove("drag-over"),
        ondrop: (e) => {
          e.preventDefault();
          dz.classList.remove("drag-over");
          uploadFiles(e.dataTransfer?.files);
        },
      },
      icon("upload"),
      h(
        "div",
        { class: "file-drop-text" },
        h("strong", null, "Завантажити аудіофайли напряму в бібліотеку"),
        h("span", { class: "field-hint" }, "mp3, ogg, wav, flac, m4a, aac до 30 МБ — для треків, яких немає на YTM"),
      ),
      fileInput,
    );

    const toolbar = createAdminSearchToolbar({
      id: "admin-unbound-search",
      label: "Пошук неприв'язаних файлів та проблемних треків",
      placeholder: "Пошук файлів або треків без YTM / виконавця…",
      value: unboundSearchQuery,
      onInput: (next) => {
        unboundSearchQuery = next;
        unboundPages.files = 1;
        unboundPages.notFound = 1;
        unboundPages.noArtist = 1;
        renderUnboundLists();
      },
    });

    const bodyEl = h("div", { class: "admin-stack" });
    const root = h(
      "div",
      { class: "admin-stack" },
      h("section", { class: "card card-pad" }, dz),
      toolbar.el,
      bodyEl,
    );
    unboundView = { root, toolbar, bodyEl };
    return unboundView;
  };

  const renderUnboundLists = () => {
    const view = ensureUnboundView();
    const allFiles = unboundData.files || [];
    const allNotFound = unboundData.tracksNotFoundOnYtm || [];
    const allNoArtist = unboundData.tracksWithoutArtist || [];
    const filtered = filterAdminUnbound(unboundData, unboundSearchQuery);
    const queryActive = Boolean(unboundSearchQuery.trim());

    const totalAll = allFiles.length + allNotFound.length + allNoArtist.length;
    const totalFiltered =
      filtered.files.length + filtered.tracksNotFoundOnYtm.length + filtered.tracksWithoutArtist.length;
    view.toolbar.syncMeta(
      queryActive ? `Знайдено: ${totalFiltered} з ${totalAll}` : `Усього елементів: ${totalAll}`,
    );

    const filesPaged = paginateItems(filtered.files, unboundPages.files, UNBOUND_PAGE_SIZE);
    unboundPages.files = filesPaged.page;
    const notFoundPaged = paginateItems(filtered.tracksNotFoundOnYtm, unboundPages.notFound, UNBOUND_PAGE_SIZE);
    unboundPages.notFound = notFoundPaged.page;
    const noArtistPaged = paginateItems(filtered.tracksWithoutArtist, unboundPages.noArtist, UNBOUND_PAGE_SIZE);
    unboundPages.noArtist = noArtistPaged.page;

    const filesPagEl = h("div", { class: "admin-card-pagination" });
    renderAdminPagination(filesPagEl, {
      ...filesPaged,
      ariaLabel: "Сторінки файлів без прив'язки",
      onPageChange: (next) => {
        unboundPages.files = next;
        renderUnboundLists();
      },
      scrollTarget: view.toolbar.el,
    });

    const notFoundPagEl = h("div", { class: "admin-card-pagination" });
    renderAdminPagination(notFoundPagEl, {
      ...notFoundPaged,
      ariaLabel: "Сторінки треків не знайдених на YTM",
      onPageChange: (next) => {
        unboundPages.notFound = next;
        renderUnboundLists();
      },
      scrollTarget: view.toolbar.el,
    });

    const noArtistPagEl = h("div", { class: "admin-card-pagination" });
    renderAdminPagination(noArtistPagEl, {
      ...noArtistPaged,
      ariaLabel: "Сторінки треків без виконавця",
      onPageChange: (next) => {
        unboundPages.noArtist = next;
        renderUnboundLists();
      },
      scrollTarget: view.toolbar.el,
    });

    view.bodyEl.replaceChildren(
      h(
        "section",
        { class: "card" },
        h(
          "div",
          { class: "card-head" },
          h(
            "h2",
            null,
            icon("folder"),
            queryActive
              ? `Файли без прив'язки (${filtered.files.length} з ${allFiles.length})`
              : `Файли без прив'язки (${allFiles.length})`,
          ),
        ),
        filesPaged.items.length
          ? h(
              "div",
              { class: "queue-list" },
              ...filesPaged.items.map((f) =>
                h(
                  "div",
                  { class: "list-row" },
                  h(
                    "div",
                    { class: "row-main" },
                    h("strong", null, f.filename),
                    h("small", null, `${fmtDuration(f.duration)} · ${fmtBytes(f.size)}`),
                  ),
                  h("audio", {
                    controls: true,
                    preload: "none",
                    src: apiUrl(f.streamUrl),
                    style: { height: "32px", maxWidth: "220px" },
                  }),
                  h(
                    "div",
                    { class: "row-actions" },
                    h(
                      "button",
                      {
                        type: "button",
                        class: "btn sm accent",
                        onclick: () =>
                          openBindDialog({
                            mode: "from-file",
                            file: f,
                            onDone: () => {
                              loadUnbound();
                              renderUnboundLists();
                            },
                          }),
                      },
                      icon("link", "sm"),
                      "Прив'язати",
                    ),
                    h(
                      "button",
                      { type: "button", class: "btn sm", onclick: () => openRenameFileModal(f, loadUnbound) },
                      "Перейменувати",
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        class: "btn danger icon-only sm",
                        title: t.common.delete,
                        "aria-label": t.common.delete,
                        onclick: async () => {
                          const ok = await openConfirmDialog({
                            title: "Видалити файл",
                            message: `Видалити файл «${f.filename}» з диска?`,
                            confirmLabel: t.common.delete,
                          });
                          if (!ok) return;
                          try {
                            await apiRequest(`/api/files/${encodeURIComponent(f.id)}`, { method: "DELETE" });
                            showToast("Файл видалено", "ok");
                            await loadUnbound();
                            renderUnboundLists();
                          } catch (err) {
                            showToast(err.message, "err");
                          }
                        },
                      },
                      icon("delete", "sm"),
                    ),
                  ),
                ),
              ),
            )
          : h("div", { class: "empty" }, h("p", null, queryActive ? "Файлів за запитом не знайдено" : "Усі файли прив'язані до треків")),
        filesPagEl.childNodes.length ? filesPagEl : null,
      ),
      h(
        "div",
        { class: "unbound-grid" },
        h(
          "section",
          { class: "card" },
          h(
            "div",
            { class: "card-head" },
            h(
              "h2",
              null,
              icon("swap"),
              queryActive
                ? `Не знайдені на YTM (${filtered.tracksNotFoundOnYtm.length} з ${allNotFound.length})`
                : `Не знайдені на YTM (${allNotFound.length})`,
            ),
          ),
          notFoundPaged.items.length
            ? h(
                "div",
                { class: "queue-list" },
                ...notFoundPaged.items.map((tr) =>
                  h(
                    "div",
                    { class: "list-row admin-track-row" },
                    h(
                      "div",
                      { class: "row-main" },
                      h("strong", null, tr.title),
                      h("small", null, renderMetaLinks(tr)),
                    ),
                    h(
                      "div",
                      { class: "row-actions" },
                      h(
                        "button",
                        {
                          type: "button",
                          class: "btn sm accent",
                          onclick: () =>
                            openYtmVersionModal(tr, {
                              onUpdated: () => {
                                loadUnbound();
                                renderUnboundLists();
                              },
                            }),
                        },
                        icon("swap", "sm"),
                        "YTM",
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          class: "btn sm",
                          onclick: () =>
                            openBindDialog({
                              mode: "from-track",
                              track: tr,
                              unboundFiles: allFiles,
                              onDone: () => {
                                loadUnbound();
                                renderUnboundLists();
                              },
                            }),
                        },
                        icon("link", "sm"),
                        "Файл",
                      ),
                    ),
                  ),
                ),
              )
            : h("div", { class: "empty" }, h("p", null, queryActive ? "Треків за запитом не знайдено" : "Проблемних треків немає")),
          notFoundPagEl.childNodes.length ? notFoundPagEl : null,
        ),
        h(
          "section",
          { class: "card" },
          h(
            "div",
            { class: "card-head" },
            h(
              "h2",
              null,
              icon("person"),
              queryActive
                ? `Без виконавця (${filtered.tracksWithoutArtist.length} з ${allNoArtist.length})`
                : `Без виконавця (${allNoArtist.length})`,
            ),
          ),
          noArtistPaged.items.length
            ? h(
                "div",
                { class: "queue-list" },
                ...noArtistPaged.items.map((tr) =>
                  h(
                    "div",
                    { class: "list-row" },
                    h(
                      "div",
                      { class: "row-main" },
                      h("strong", null, tr.title),
                      h("small", null, renderAnimeLink(tr.animeTitle)),
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        class: "btn sm",
                        onclick: () =>
                          openTrackFormModal({
                            animeId: tr.animeId,
                            track: tr,
                            onSaved: () => {
                              loadUnbound();
                              renderUnboundLists();
                            },
                          }),
                      },
                      t.common.edit,
                    ),
                  ),
                ),
              )
            : h("div", { class: "empty" }, h("p", null, queryActive ? "Треків за запитом не знайдено" : "Усі треки мають виконавця")),
          noArtistPagEl.childNodes.length ? noArtistPagEl : null,
        ),
      ),
    );
  };

  const renderUnboundTab = () => {
    const view = ensureUnboundView();
    if (tabContent.firstChild !== view.root) {
      tabContent.replaceChildren(view.root);
    }
    renderUnboundLists();
  };

  let cooldownTabCtrl = null;
  let logsTabCtrl = null;
  let ytmAuditTabCtrl = null;
  let serverPanel = null;
  let backupsTabCtrl = null;
  let serverErrorCount = 0;
  let ytmAuditSuspiciousCount = 0;
  const countActiveCooldowns = () => {
    const nowMs = getServerNowMs();
    const trCount = Object.values(store.radio.cooldowns || {}).filter((exp) => Number(exp) > nowMs).length;
    const anCount = Object.values(store.radio.animeCooldowns || {}).filter((exp) => Number(exp) > nowMs).length;
    return trCount + anCount;
  };

  const refreshLogErrorBadge = async () => {
    try {
      const data = await apiRequest("/api/admin/logs?limit=1");
      const counts = data?.stats?.counts || {};
      const next = (counts.ERROR || 0) + (counts.CRITICAL || 0);
      if (next !== serverErrorCount) {
        serverErrorCount = next;
        renderTabsHeader();
      }
    } catch {
      // Ignore badge poll failures silently
    }
  };

  const ADMIN_TAB_DEFS = [
    { id: "animes", label: t.admin.tabAnimes, iconName: "catalog" },
    { id: "overview", label: t.admin.tabOstOverview, iconName: "layers" },
    { id: "rewards", label: "Premium і пелюстки", iconName: "gift" },
    { id: "achievements", label: "Досягнення", iconName: "trophy" },
    { id: "artists", label: t.admin.tabArtists, iconName: "mic" },
    { id: "unbound", label: t.admin.tabUnbound, iconName: "fileMusic" },
    { id: "cooldowns", label: "Кулдауни / Ніч", iconName: "moon" },
    { id: "ytm-audit", label: "Аудит YTM", iconName: "ytm" },
    { id: "server", label: "Сервер", iconName: "globe" },
    { id: "backups", label: "Бекапи", iconName: "database" },
    { id: "logs", label: "Логи", iconName: "requests" },
  ];

  const tabItemMap = new Map();
  let tabsResizeObserver = null;

  const selectTab = (nextId, { scrollPill = true, focusBtn = false } = {}) => {
    activeTab = nextId;
    if (activeTab === "unbound") loadUnbound();
    renderActiveTab();
    const entry = tabItemMap.get(nextId);
    if (!entry) return;
    if (scrollPill) {
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      entry.btn.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reduced ? "auto" : "smooth" });
    }
    if (focusBtn) entry.btn.focus();
  };

  const tabsTrack = h(
    "div",
    { class: "settings-anchor-track", role: "tablist", "aria-label": t.nav.admin },
    ...ADMIN_TAB_DEFS.map((def) => {
      const countEl = h("span", { class: "count", hidden: true });
      const btn = h(
        "button",
        {
          type: "button",
          role: "tab",
          class: "settings-anchor-link",
          "aria-selected": "false",
          tabindex: "-1",
          onclick: () => selectTab(def.id, { scrollPill: true }),
        },
        icon(def.iconName, "sm"),
        h("span", null, def.label),
        countEl,
      );
      tabItemMap.set(def.id, { btn, countEl, lastCount: null });
      return btn;
    }),
  );

  tabsTrack.addEventListener("keydown", (e) => {
    const curIdx = ADMIN_TAB_DEFS.findIndex((d) => d.id === activeTab);
    if (curIdx === -1) return;
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (curIdx + 1) % ADMIN_TAB_DEFS.length;
    else if (e.key === "ArrowLeft") nextIdx = (curIdx - 1 + ADMIN_TAB_DEFS.length) % ADMIN_TAB_DEFS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = ADMIN_TAB_DEFS.length - 1;
    if (nextIdx === -1) return;
    e.preventDefault();
    selectTab(ADMIN_TAB_DEFS[nextIdx].id, { scrollPill: true, focusBtn: true });
  });

  const prevTabsArrowBtn = h(
    "button",
    {
      type: "button",
      class: "settings-anchor-arrow",
      "aria-label": "Прокрутити розділи вліво",
      title: "Вліво",
      onclick: () => {
        tabsTrack.scrollBy({ left: -Math.max(180, Math.round(tabsTrack.clientWidth * 0.6)), behavior: "smooth" });
      },
    },
    icon("chevronRight", "sm"),
  );
  const nextTabsArrowBtn = h(
    "button",
    {
      type: "button",
      class: "settings-anchor-arrow",
      "aria-label": "Прокрутити розділи вправо",
      title: "Вправо",
      onclick: () => {
        tabsTrack.scrollBy({ left: Math.max(180, Math.round(tabsTrack.clientWidth * 0.6)), behavior: "smooth" });
      },
    },
    icon("chevronRight", "sm"),
  );
  const tabsFadeLeft = h("div", { class: "settings-anchor-fade is-left" }, prevTabsArrowBtn);
  const tabsFadeRight = h("div", { class: "settings-anchor-fade is-right" }, nextTabsArrowBtn);

  const syncTabsScrollFades = () => {
    const canScroll = tabsTrack.scrollWidth > tabsTrack.clientWidth + 2;
    const showLeft = canScroll && tabsTrack.scrollLeft > 2;
    const showRight = canScroll && tabsTrack.scrollLeft + tabsTrack.clientWidth < tabsTrack.scrollWidth - 2;
    tabsFadeLeft.classList.toggle("is-visible", showLeft);
    tabsFadeRight.classList.toggle("is-visible", showRight);
    prevTabsArrowBtn.tabIndex = showLeft ? 0 : -1;
    nextTabsArrowBtn.tabIndex = showRight ? 0 : -1;
  };

  tabsTrack.addEventListener("scroll", syncTabsScrollFades, { passive: true });
  tabsTrack.addEventListener(
    "wheel",
    (e) => {
      if (tabsTrack.scrollWidth <= tabsTrack.clientWidth + 2) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        tabsTrack.scrollLeft += e.deltaY;
      }
    },
    { passive: false },
  );

  const tabsNav = h(
    "nav",
    { class: "settings-anchor-nav admin-tabs-nav", "aria-label": t.nav.admin },
    tabsTrack,
    tabsFadeLeft,
    tabsFadeRight,
  );
  if (typeof ResizeObserver === "function") {
    tabsResizeObserver = new ResizeObserver(syncTabsScrollFades);
    tabsResizeObserver.observe(tabsTrack);
  }

  const renderTabsHeader = () => {
    const overviewCounts = ostOverview.getCounts();
    const cdCount = countActiveCooldowns();
    const overviewIgnoredTotal = (overviewCounts.ignored || 0) + (overviewCounts.ignoredTracks || 0);
    const countsById = {
      animes: (store.catalog.animes || []).length,
      overview: overviewIgnoredTotal > 0 ? overviewIgnoredTotal : null,
      artists: (store.catalog.artists || []).length,
      unbound: (unboundData.files || []).length,
      cooldowns: cdCount > 0 ? cdCount : null,
      "ytm-audit": ytmAuditSuspiciousCount > 0 ? ytmAuditSuspiciousCount : null,
      logs: serverErrorCount > 0 ? serverErrorCount : null,
    };
    let sizeMaybeChanged = false;
    tabItemMap.forEach((entry, id) => {
      const active = id === activeTab;
      entry.btn.classList.toggle("is-active", active);
      entry.btn.setAttribute("aria-selected", String(active));
      entry.btn.tabIndex = active ? 0 : -1;
      const nextCount = countsById[id] ?? null;
      if (nextCount !== entry.lastCount) {
        entry.lastCount = nextCount;
        entry.countEl.hidden = nextCount === null;
        entry.countEl.textContent = nextCount === null ? "" : String(nextCount);
        sizeMaybeChanged = true;
      }
    });
    if (sizeMaybeChanged) syncTabsScrollFades();
  };

  const renderActiveTab = () => {
    renderTabsHeader();
    if (activeTab !== "cooldowns" && cooldownTabCtrl) {
      cooldownTabCtrl.destroy();
      cooldownTabCtrl = null;
    }
    if (activeTab !== "logs" && logsTabCtrl) {
      logsTabCtrl.destroy();
      logsTabCtrl = null;
    }
    if (activeTab !== "ytm-audit" && ytmAuditTabCtrl) {
      ytmAuditTabCtrl.destroy();
      ytmAuditTabCtrl = null;
    }
    if (activeTab !== "server" && serverPanel) { serverPanel.destroy(); serverPanel = null; }
    if (activeTab !== "backups" && backupsTabCtrl) {
      backupsTabCtrl.destroy();
      backupsTabCtrl = null;
    }
    if (activeTab === "overview") {
      if (tabContent.dataset.activeView !== "overview") {
        tabContent.dataset.activeView = "overview";
        ostOverview.mount(tabContent);
        if (overviewNeedsRefresh) {
          overviewNeedsRefresh = false;
          ostOverview.refreshIfLoaded();
        }
      }
      return;
    }
    if (activeTab === "rewards") {
      if (tabContent.dataset.activeView !== "rewards") {
        tabContent.dataset.activeView = "rewards";
        mountAdminRewards(tabContent);
      }
      return;
    }
    if (activeTab === "achievements") {
      if (tabContent.dataset.activeView !== "achievements") {
        tabContent.dataset.activeView = "achievements";
        mountAdminAchievements(tabContent);
      }
      return;
    }
    if (activeTab === "cooldowns") {
      if (tabContent.dataset.activeView !== "cooldowns") {
        tabContent.dataset.activeView = "cooldowns";
        cooldownTabCtrl = createAdminCooldownsCard();
        tabContent.replaceChildren(cooldownTabCtrl.el);
      } else {
        cooldownTabCtrl?.refresh();
      }
      return;
    }
    if (activeTab === "ytm-audit") {
      if (tabContent.dataset.activeView !== "ytm-audit") {
        tabContent.dataset.activeView = "ytm-audit";
        ytmAuditTabCtrl = createAdminYtmAuditController({
          onSuspiciousCountChanged: (n) => {
            if (n !== ytmAuditSuspiciousCount) {
              ytmAuditSuspiciousCount = n;
              renderTabsHeader();
            }
          },
        });
        tabContent.replaceChildren(ytmAuditTabCtrl.el);
      } else {
        ytmAuditTabCtrl?.refresh();
      }
      return;
    }
    if (activeTab === "server") {
      tabContent.dataset.activeView = "server";
      serverPanel ??= createServerPanel();
      tabContent.replaceChildren(serverPanel.el);
      return;
    }
    if (activeTab === "backups") {
      if (tabContent.dataset.activeView !== "backups") {
        tabContent.dataset.activeView = "backups";
        backupsTabCtrl = createAdminBackupsController();
        tabContent.replaceChildren(backupsTabCtrl.el);
      } else {
        backupsTabCtrl?.refresh();
      }
      return;
    }
    if (activeTab === "logs") {
      if (tabContent.dataset.activeView !== "logs") {
        tabContent.dataset.activeView = "logs";
        logsTabCtrl = createAdminLogsController({
          onErrorCountChanged: (n) => {
            if (n !== serverErrorCount) {
              serverErrorCount = n;
              renderTabsHeader();
            }
          },
        });
        tabContent.replaceChildren(logsTabCtrl.el);
      } else {
        logsTabCtrl?.refresh();
      }
      return;
    }
    tabContent.dataset.activeView = activeTab;
    if (activeTab === "animes") renderAnimesTab();
    else if (activeTab === "artists") renderArtistsTab();
    else renderUnboundTab();
  };

  container.replaceChildren(
    h(
      "header",
      { class: "page-head admin-page-head" },
      h(
        "div",
        { class: "grow" },
        h("h1", null, t.nav.admin),
        h("p", null, "Керування каталогом аніме, парсингом AnimeThemes + Hikka, версіями YTM та локальними файлами"),
      ),
    ),
    tabsNav,
    tabContent,
  );

  const unsubCatalog = subscribe("catalog", () => {
    if (tryFocusPendingAnime() || tryFocusPendingArtist()) {
      renderTabsHeader();
      renderActiveTab();
      flushScrollFocusAnime();
      flushScrollFocusArtist();
      return;
    }
    if (activeTab === "overview" || activeTab === "cooldowns" || activeTab === "logs" || activeTab === "ytm-audit" || activeTab === "server" || activeTab === "backups") {
      renderTabsHeader();
      return;
    }
    overviewNeedsRefresh = true;
    renderTabsHeader();
    if (activeTab === "animes") renderAnimesTab({ listOnly: true });
    else if (activeTab === "artists") renderArtistsList();
    else renderUnboundLists();
  });
  const buildAnimeCooldownSig = () => {
    const entries = Object.entries(store.radio.animeCooldowns || {})
      .filter(([, exp]) => Number(exp) > 0)
      .sort(([a], [b]) => a.localeCompare(b));
    return entries.map(([k, v]) => `${k}:${v}`).join(",");
  };
  let lastAnimeCooldownSig = buildAnimeCooldownSig();

  const unsubRadio = subscribe("radio", () => {
    renderTabsHeader();
    const nextSig = buildAnimeCooldownSig();
    if (nextSig !== lastAnimeCooldownSig) {
      lastAnimeCooldownSig = nextSig;
      if (activeTab === "animes") renderAnimesTab({ listOnly: true });
    }
  });
  const unsubTheme = onThemeChange((info) => {
    if (info?.changed === "animeTitleLang" && activeTab === "animes") {
      renderAnimesTab({ listOnly: true });
    }
  });
  const cdTimer = setInterval(() => {
    if (activeTab === "animes") {
      tickCooldownBadges(tabContent, () => {
        renderTabsHeader();
        renderAnimesTab({ listOnly: true });
      });
    }
  }, 1000);
  tryFocusPendingAnime();
  tryFocusPendingArtist();
  loadUnbound();
  refreshLogErrorBadge();
  renderActiveTab();
  requestAnimationFrame(syncTabsScrollFades);
  flushScrollFocusAnime();
  flushScrollFocusArtist();

  return () => {
    clearInterval(cdTimer);
    if (tabsResizeObserver) {
      tabsResizeObserver.disconnect();
      tabsResizeObserver = null;
    }
    if (animesView?.animeSortControl) {
      animesView.animeSortControl.destroy();
    }
    if (cooldownTabCtrl) {
      cooldownTabCtrl.destroy();
      cooldownTabCtrl = null;
    }
    if (logsTabCtrl) {
      logsTabCtrl.destroy();
      logsTabCtrl = null;
    }
    if (ytmAuditTabCtrl) {
      ytmAuditTabCtrl.destroy();
      ytmAuditTabCtrl = null;
    }
    serverPanel?.destroy();
    if (backupsTabCtrl) {
      backupsTabCtrl.destroy();
      backupsTabCtrl = null;
    }
    unsubCatalog();
    unsubRadio();
    unsubTheme();
    ostOverview.destroy();
  };
}
