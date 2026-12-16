/**
 * Hikka Watchlist Prompt (Variant D Compact Floating Card <-> Variant B Full Centered Cinema Card):
 * Non-blocking <dialog popover="manual"> with true layout switching between:
 *  - Compact (Variant D): sleek floating card in bottom-right above the player (mini poster, score/meta, collapsible synopsis & genres, 1-row action bar)
 *  - Full (Variant B): centered rich cinema card (blurred poster hero banner, large poster, 4-column facts strip, genres, synopsis, explicit rule picker)
 */

import { createPosterEl, h, icon } from "../core/dom.js";
import { mediaUrl } from "../core/config.js";
import { store } from "../core/store.js";
import { getAnimeTitleLang } from "../core/theme.js";
import {
  formatAnimeSeasonLabel,
  formatAnimeStatusLabel,
  formatMediaTypeLabel,
  getAnimeOriginalTitle,
} from "../core/catalog-logic.js";
import {
  checkHikkaWatchlistOnFavoriteApi,
  updateHikkaWatchlistAnimeApi,
  updateHikkaWatchlistSettingsApi,
} from "../core/api.js";
import {
  buildHikkaWatchlistPromptCopy,
  getHikkaPromptStyle,
  getHikkaWatchlistModeMeta,
  resolveHikkaRuleOnSubmit,
  setHikkaPromptStyle,
  shouldRunHikkaFavoriteHook,
} from "../core/hikka-watchlist-logic.js";
import { hikkaIcon } from "./hikka-icon.js";
import { showToast } from "./toast.js";

const SUPPORTS_POPOVER = typeof HTMLElement !== "undefined" && Object.hasOwn(HTMLElement.prototype, "popover");
const TOAST_GRACE_MS = 600;

let activePrompt = null;
let promptSeq = 0;
let checkSeq = 0;
let reauthPromptedThisSession = false;

export function closeHikkaWatchlistPrompt() {
  if (!activePrompt) return;
  const current = activePrompt;
  activePrompt = null;
  if (typeof current.cleanup === "function") {
    current.cleanup();
  }
}

export function cancelPendingHikkaFavoriteCheck(trackId) {
  checkSeq += 1;
  if (activePrompt?.trackId && trackId && activePrompt.trackId === trackId) {
    closeHikkaWatchlistPrompt();
  }
}

function buildRuleSegmentedControl(state) {
  const alwaysBtn = h(
    "button",
    {
      type: "button",
      role: "radio",
      "aria-checked": String(state.selectedRule === "always"),
      onclick: () => {
        state.selectedRule = "always";
        syncRadios();
      },
    },
    "Завжди додавати",
  );

  const neverBtn = h(
    "button",
    {
      type: "button",
      role: "radio",
      "aria-checked": String(state.selectedRule === "never"),
      onclick: () => {
        state.selectedRule = "never";
        syncRadios();
      },
    },
    "Не додавати",
  );

  const syncRadios = () => {
    alwaysBtn.setAttribute("aria-checked", String(state.selectedRule === "always"));
    neverBtn.setAttribute("aria-checked", String(state.selectedRule === "never"));
  };

  return h(
    "div",
    { class: "segmented", role: "radiogroup", "aria-label": "Автоматична дія для списків Hikka" },
    alwaysBtn,
    neverBtn,
  );
}

function buildInlineRuleSection(state, { compact = false } = {}) {
  const segmented = buildRuleSegmentedControl(state);

  if (compact) {
    return h(
      "div",
      { class: "hikka-wl-rule-box is-compact", hidden: !state.dontAskChecked },
      h("span", { class: "hikka-wl-rule-label" }, "Що робити автоматично надалі? (збережеться після натискання нижче)"),
      segmented,
    );
  }

  const hintEl = h("p", { class: "hikka-wl-rule-hint", hidden: state.dontAskChecked }, "Можна змінити будь-коли у Налаштуваннях.");
  const ruleWrap = h(
    "div",
    { class: "hikka-wl-rule-picker", hidden: !state.dontAskChecked },
    h("span", { class: "hikka-wl-rule-label" }, "Що робити автоматично надалі?"),
    segmented,
  );

  const checkbox = h("input", {
    type: "checkbox",
    checked: state.dontAskChecked,
    onchange: (e) => {
      state.dontAskChecked = Boolean(e.target.checked);
      ruleWrap.hidden = !state.dontAskChecked;
      hintEl.hidden = state.dontAskChecked;
    },
  });

  return h(
    "div",
    { class: "hikka-wl-rule-box" },
    h("label", { class: "check-row hikka-wl-check" }, checkbox, h("span", null, "Не питати більше при додаванні в «Обране»")),
    hintEl,
    ruleWrap,
  );
}

/**
 * Open the non-blocking Hikka watchlist prompt card supporting true switching between
 * Compact Floating Card (Variant D) and Full Centered Cinema Card (Variant B).
 */
export function openHikkaWatchlistPrompt({ track, checkResult, initialStyle = null }) {
  closeHikkaWatchlistPrompt();

  const mySeq = ++promptSeq;
  const titleId = `hikka-wl-title-${mySeq}`;
  const copy = buildHikkaWatchlistPromptCopy(checkResult, track);
  const anime = checkResult?.anime || {};
  const isReauth = copy.mode === "reauth";

  const state = {
    viewStyle: initialStyle || getHikkaPromptStyle(), // "compact" (D) | "full" (B)
    detailsExpanded: false, // collapsible synopsis+genres inside Compact (D)
    synopsisExpanded: false, // full synopsis inside Full (B)
    dontAskChecked: false,
    selectedRule: "never",
    submitting: false,
  };

  const dialog = h("dialog", {
    class: `hikka-wl-popover${isReauth ? " is-reauth" : ""}`,
    popover: "manual",
    "aria-labelledby": titleId,
  });

  let closed = false;
  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      cleanup();
    }
  };

  const cleanup = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeyDown);
    if (SUPPORTS_POPOVER) {
      try {
        dialog.hidePopover();
      } catch {}
    } else {
      dialog.classList.remove("is-open");
    }
    dialog.remove();
    if (activePrompt?.dialog === dialog) {
      activePrompt = null;
    }
  };

  const makeCloseBtn = (extraClass = "") =>
    h(
      "button",
      {
        type: "button",
        class: `btn subtle icon-only sm ${extraClass}`.trim(),
        "aria-label": "Закрити",
        title: "Закрити (Esc)",
        onclick: () => cleanup(),
      },
      icon("dismiss", "sm"),
    );

  // Shared anime display metadata
  const posterUrl = mediaUrl(anime.poster || track?.animePoster);
  const origTitle = getAnimeOriginalTitle(anime, getAnimeTitleLang());
  const mediaLabel = formatMediaTypeLabel(anime.mediaType);
  const seasonLabel = formatAnimeSeasonLabel(anime.season, anime.year);
  const airingLabel = formatAnimeStatusLabel(anime.status);
  const episodesLabel = anime.episodes
    ? `${anime.episodes} еп.`
    : anime.episodesReleased
    ? `${anime.episodesReleased}+ еп.`
    : "";
  const episodesLongLabel = anime.episodes
    ? `${anime.episodes} сер.`
    : anime.episodesReleased
    ? `${anime.episodesReleased}+ сер.`
    : "";
  const synopsisText = String(anime.synopsisUa || anime.synopsisEn || "").trim();
  const trackChipLabel = [track?.typeLabel, track?.title ? `«${track.title}»` : ""].filter(Boolean).join(" ");
  const genres = Array.isArray(anime.genres) ? anime.genres.slice(0, 5) : [];
  const statusToneClass =
    copy.statusTone === "critical" ? "critical" : copy.statusTone === "caution" ? "caution" : "accent";

  const runSkip = async (btnsToDisable) => {
    if (state.submitting) return;
    const ruleToSave = resolveHikkaRuleOnSubmit(state);
    if (ruleToSave) {
      state.submitting = true;
      btnsToDisable.forEach((b) => {
        if (b) b.disabled = true;
      });
      try {
        await updateHikkaWatchlistSettingsApi(ruleToSave);
        const meta = getHikkaWatchlistModeMeta(ruleToSave);
        showToast(`Налаштування Hikka збережено: «${meta.label}»`, "info");
      } catch (err) {
        showToast(err?.message || "Не вдалося зберегти налаштування Hikka", "err");
      } finally {
        state.submitting = false;
      }
    }
    cleanup();
  };

  const runPrimary = async (btnsToDisable) => {
    if (state.submitting || !anime.hikkaSlug) return;
    state.submitting = true;
    btnsToDisable.forEach((b) => {
      if (b) b.disabled = true;
    });
    const ruleToSave = resolveHikkaRuleOnSubmit(state);
    try {
      await updateHikkaWatchlistAnimeApi(anime.hikkaSlug, {
        status: copy.targetStatus || "planned",
        watchlistMode: ruleToSave,
      });
      const actionMsg =
        copy.targetStatus === "watching"
          ? `«${copy.animeTitle}» перенесено в «Дивлюсь» на Hikka!`
          : `«${copy.animeTitle}» додано у «Заплановано» на Hikka!`;
      const ruleSuffix = ruleToSave ? ` · Режим: «${getHikkaWatchlistModeMeta(ruleToSave).label}»` : "";
      showToast(`${actionMsg}${ruleSuffix}`, "ok", 4000);
      cleanup();
    } catch (err) {
      state.submitting = false;
      btnsToDisable.forEach((b) => {
        if (b && b.isConnected) b.disabled = false;
      });
      if (err?.status === 401) {
        showToast(err.message || "Потрібно оновити дозвіл Hikka", "err", 4500);
        openHikkaWatchlistPrompt({
          track,
          checkResult: {
            action: "reauth",
            needsReauth: true,
            hikkaUsername: checkResult?.hikkaUsername || store.session.user?.hikkaUsername,
            anime,
          },
        });
        return;
      }
      showToast(err?.message || "Не вдалося оновити список Hikka", "err");
    }
  };

  const renderContent = () => {
    if (isReauth) {
      dialog.classList.remove("is-compact", "is-expanded");
      dialog.classList.add("is-reauth");

      const dontSuggestInput = h("input", {
        type: "checkbox",
        checked: state.dontAskChecked,
        onchange: (e) => {
          state.dontAskChecked = Boolean(e.target.checked);
        },
      });

      let skipBtn;
      let confirmBtn;

      const handleSkipReauth = async () => {
        if (state.submitting) return;
        if (state.dontAskChecked) {
          state.submitting = true;
          skipBtn.disabled = true;
          confirmBtn.disabled = true;
          try {
            await updateHikkaWatchlistSettingsApi("never");
            showToast("Пропозиції Hikka вимкнено. Повернути можна в Налаштуваннях.", "info");
          } catch (err) {
            showToast(err?.message || "Не вдалося зберегти налаштування", "err");
          } finally {
            state.submitting = false;
          }
        }
        cleanup();
      };

      skipBtn = h("button", { type: "button", class: "btn sm", onclick: handleSkipReauth }, copy.secondaryLabel);
      confirmBtn = h(
        "button",
        {
          type: "button",
          class: "btn accent sm",
          onclick: async () => {
            cleanup();
            const { startHikkaOAuthRedirect } = await import("./auth-dialog.js");
            startHikkaOAuthRedirect({ returnRoute: store.route || "/" });
          },
        },
        hikkaIcon("sm"),
        copy.primaryLabel,
      );

      dialog.replaceChildren(
        h(
          "div",
          { class: "hikka-wl-body hikka-wl-reauth-body" },
          h(
            "div",
            { class: "hikka-wl-reauth-head" },
            hikkaIcon(),
            h(
              "div",
              { class: "hikka-wl-reauth-titles" },
              h("h2", { id: titleId }, copy.heading),
              track?.title ? h("p", null, `♥ «${track.title}» вже збережено в «Обране»`) : null,
            ),
            makeCloseBtn(),
          ),
          h("div", { class: "infobar caution hikka-wl-reauth-note" }, h("div", { class: "infobar-text" }, copy.promptText)),
          h(
            "label",
            { class: "check-row hikka-wl-check" },
            dontSuggestInput,
            h("span", null, "Більше не пропонувати синхронізацію з Hikka"),
          ),
        ),
        h("div", { class: "hikka-wl-footer" }, skipBtn, confirmBtn),
      );
      return;
    }

    // ── VARIANT D: Compact Floating Card above the player ──
    if (state.viewStyle === "compact") {
      dialog.classList.add("is-compact");
      dialog.classList.remove("is-expanded", "is-reauth");

      const expandBtn = h(
        "button",
        {
          type: "button",
          class: "btn subtle icon-only sm",
          "aria-label": "Розгорнути повну кіноафішу",
          title: "Розгорнути повну кіноафішу (Варіант B)",
          onclick: () => {
            state.viewStyle = setHikkaPromptStyle("full");
            renderContent();
          },
        },
        icon("expand", "sm"),
      );

      const metaParts = [mediaLabel, episodesLabel, anime.year ? String(anime.year) : ""].filter(Boolean);
      const hasDetails = Boolean(synopsisText || genres.length || anime.studio || anime.hikkaUrl);

      const detailsBox = hasDetails
        ? h(
            "div",
            { class: "hikka-wl-compact-details", hidden: !state.detailsExpanded },
            genres.length || anime.studio || anime.hikkaUrl
              ? h(
                  "div",
                  { class: "hikka-wl-tags-row" },
                  ...genres.map((g) => h("span", { class: "badge" }, g)),
                  anime.studio ? h("span", { class: "badge" }, anime.studio) : null,
                  anime.hikkaUrl
                    ? h(
                        "a",
                        {
                          href: anime.hikkaUrl,
                          target: "_blank",
                          rel: "noopener noreferrer",
                          class: "hikka-wl-ext-link",
                        },
                        "Hikka",
                        icon("open", "sm"),
                      )
                    : null,
                )
              : null,
            synopsisText ? h("p", { class: "hikka-wl-synopsis" }, synopsisText) : null,
          )
        : null;

      let detailsToggleBtn = null;
      if (hasDetails) {
        detailsToggleBtn = h(
          "button",
          {
            type: "button",
            class: "hikka-wl-more-btn",
            "aria-expanded": String(state.detailsExpanded),
            onclick: () => {
              state.detailsExpanded = !state.detailsExpanded;
              if (detailsBox) detailsBox.hidden = !state.detailsExpanded;
              detailsToggleBtn.setAttribute("aria-expanded", String(state.detailsExpanded));
              detailsToggleBtn.textContent = state.detailsExpanded ? "Сховати опис ▲" : "Опис і жанри ▼";
            },
          },
          state.detailsExpanded ? "Сховати опис ▲" : "Опис і жанри ▼",
        );
      }

      const compactRuleBox = buildInlineRuleSection(state, { compact: true });

      let primaryBtn;
      let skipBtn;
      let dontAskBtn;

      primaryBtn = h(
        "button",
        {
          type: "button",
          class: "btn accent sm hikka-wl-compact-primary",
          onclick: () => runPrimary([primaryBtn, skipBtn, dontAskBtn]),
        },
        icon(copy.targetStatus === "watching" ? "play" : "calendar", "sm"),
        copy.compactPrimaryLabel || copy.primaryLabel,
      );

      skipBtn = h(
        "button",
        {
          type: "button",
          class: "btn sm",
          onclick: () => runSkip([primaryBtn, skipBtn, dontAskBtn]),
        },
        "Ні",
      );

      dontAskBtn = h(
        "button",
        {
          type: "button",
          class: `btn subtle sm hikka-wl-dontask-btn${state.dontAskChecked ? " is-active" : ""}`,
          "aria-pressed": String(state.dontAskChecked),
          title: "Налаштувати автоматичну дію, щоб не питати більше",
          onclick: () => {
            state.dontAskChecked = !state.dontAskChecked;
            compactRuleBox.hidden = !state.dontAskChecked;
            dontAskBtn.classList.toggle("is-active", state.dontAskChecked);
            dontAskBtn.setAttribute("aria-pressed", String(state.dontAskChecked));
          },
        },
        "Не питати",
      );

      dialog.replaceChildren(
        h(
          "div",
          { class: "hikka-wl-compact-wrap" },
          h(
            "div",
            { class: "hikka-wl-compact-head" },
            h(
              "div",
              { class: "hikka-wl-compact-head-title" },
              hikkaIcon("sm"),
              h("h2", { id: titleId, class: "truncate" }, copy.compactHeading || copy.heading),
            ),
            h("div", { class: "hikka-wl-hero-actions" }, expandBtn, makeCloseBtn()),
          ),
          h(
            "div",
            { class: "hikka-wl-compact-row" },
            createPosterEl(anime.poster || track?.animePoster, copy.animeTitle, "thumb poster hikka-wl-compact-poster"),
            h(
              "div",
              { class: "hikka-wl-compact-info" },
              track?.title
                ? h(
                    "div",
                    { class: "hikka-wl-compact-track truncate", title: `«${track.title}» в Обраному` },
                    icon("heartFilled", "sm"),
                    h("span", { class: "truncate" }, track.title),
                  )
                : null,
              h("div", { class: "hikka-wl-compact-anime", title: copy.animeTitle }, copy.animeTitle),
              h(
                "div",
                { class: "hikka-wl-compact-meta" },
                anime.score ? h("span", { class: "hikka-wl-compact-score num" }, `★ ${Number(anime.score).toFixed(2)}`) : null,
                anime.score && metaParts.length ? h("span", { class: "hikka-wl-dot", "aria-hidden": "true" }, "·") : null,
                metaParts.length ? h("span", null, metaParts.join(" · ")) : null,
              ),
              copy.statusBadge
                ? h("div", { class: "hikka-wl-badges" }, h("span", { class: `badge ${statusToneClass}` }, copy.statusBadge))
                : null,
              detailsToggleBtn,
            ),
          ),
          detailsBox,
          compactRuleBox,
          h("div", { class: "hikka-wl-compact-actions" }, primaryBtn, skipBtn, dontAskBtn),
        ),
      );
      return;
    }

    // ── VARIANT B: Full Centered Cinema Card ──
    dialog.classList.add("is-expanded");
    dialog.classList.remove("is-compact", "is-reauth");

    const minimizeBtn = h(
      "button",
      {
        type: "button",
        class: "btn subtle icon-only sm hikka-wl-hero-btn",
        "aria-label": "Згорнути в компактну картку",
        title: "Згорнути в компактну картку (Варіант D)",
        onclick: () => {
          state.viewStyle = setHikkaPromptStyle("compact");
          renderContent();
        },
      },
      icon("collapse", "sm"),
    );

    const heroEl = h(
      "div",
      {
        class: `hikka-wl-hero${posterUrl ? " has-poster" : ""}`,
        style: posterUrl ? { "--hikka-wl-hero-bg": `url("${posterUrl.replace(/"/g, '\\"')}")` } : null,
      },
      h(
        "div",
        { class: "hikka-wl-hero-top" },
        h(
          "span",
          { class: "hikka-wl-fav-pill" },
          icon("heartFilled", "sm"),
          h("span", { class: "truncate" }, trackChipLabel ? `${trackChipLabel} — в Обраному` : "Додано в «Обране»"),
        ),
        h("div", { class: "hikka-wl-hero-actions" }, minimizeBtn, makeCloseBtn("hikka-wl-hero-btn")),
      ),
    );

    const facts = [
      mediaLabel ? { label: "Формат", value: mediaLabel } : null,
      episodesLongLabel ? { label: "Епізоди", value: episodesLongLabel } : null,
      seasonLabel ? { label: "Сезон", value: seasonLabel } : null,
      anime.studio ? { label: "Студія", value: anime.studio } : null,
    ].filter(Boolean);

    const factsGrid = facts.length
      ? h(
          "div",
          { class: "hikka-wl-facts" },
          ...facts.map((f) =>
            h(
              "div",
              { class: "hikka-wl-fact" },
              h("span", null, f.label),
              h("strong", { class: "truncate", title: f.value }, f.value),
            ),
          ),
        )
      : null;

    let synopsisBlock = null;
    if (synopsisText) {
      const synPara = h(
        "p",
        { class: `hikka-wl-synopsis${state.synopsisExpanded ? "" : " is-clamped"}` },
        synopsisText,
      );
      const needsToggle = synopsisText.length > 170;
      const toggleBtn = needsToggle
        ? h(
            "button",
            {
              type: "button",
              class: "hikka-wl-more-btn",
              onclick: () => {
                state.synopsisExpanded = !state.synopsisExpanded;
                synPara.classList.toggle("is-clamped", !state.synopsisExpanded);
                toggleBtn.textContent = state.synopsisExpanded ? "Згорнути опис" : "Читати повністю";
              },
            },
            state.synopsisExpanded ? "Згорнути опис" : "Читати повністю",
          )
        : null;
      synopsisBlock = h("div", { class: "hikka-wl-synopsis-wrap" }, synPara, toggleBtn);
    }

    const genreRow =
      genres.length || anime.hikkaUrl
        ? h(
            "div",
            { class: "hikka-wl-tags-row" },
            ...genres.map((g) => h("span", { class: "badge" }, g)),
            anime.hikkaUrl
              ? h(
                  "a",
                  {
                    href: anime.hikkaUrl,
                    target: "_blank",
                    rel: "noopener noreferrer",
                    class: "hikka-wl-ext-link",
                  },
                  "Сторінка на Hikka",
                  icon("open", "sm"),
                )
              : null,
          )
        : null;

    const ruleSection = buildInlineRuleSection(state, { compact: false });

    let skipBtn;
    let primaryBtn;
    skipBtn = h("button", { type: "button", class: "btn sm", onclick: () => runSkip([skipBtn, primaryBtn]) }, copy.secondaryLabel);
    primaryBtn = h(
      "button",
      {
        type: "button",
        class: "btn accent cta sm",
        onclick: () => runPrimary([skipBtn, primaryBtn]),
      },
      icon(copy.targetStatus === "watching" ? "play" : "calendar", "sm"),
      copy.primaryLabel,
    );

    dialog.replaceChildren(
      heroEl,
      h(
        "div",
        { class: "hikka-wl-body" },
        h(
          "div",
          { class: "hikka-wl-head-row" },
          createPosterEl(anime.poster || track?.animePoster, copy.animeTitle, "thumb poster hikka-wl-poster"),
          h(
            "div",
            { class: "hikka-wl-title-col" },
            h(
              "div",
              { class: "hikka-wl-badges" },
              anime.score ? h("span", { class: "badge caution num" }, `★ ${Number(anime.score).toFixed(2)}`) : null,
              airingLabel ? h("span", { class: "badge success" }, airingLabel) : null,
              copy.statusBadge ? h("span", { class: `badge ${statusToneClass}` }, copy.statusBadge) : null,
            ),
            h("h2", { id: titleId, class: "hikka-wl-title", title: copy.animeTitle }, copy.animeTitle),
            origTitle && origTitle !== copy.animeTitle
              ? h("p", { class: "hikka-wl-orig truncate", title: origTitle }, origTitle)
              : null,
          ),
        ),
        factsGrid,
        genreRow,
        synopsisBlock,
        h(
          "div",
          { class: `hikka-wl-question is-${copy.statusTone || "accent"}` },
          hikkaIcon("sm"),
          h("span", null, copy.promptText),
        ),
        ruleSection,
      ),
      h("div", { class: "hikka-wl-footer" }, skipBtn, primaryBtn),
    );
  };

  renderContent();
  document.body.appendChild(dialog);
  if (SUPPORTS_POPOVER) {
    try {
      dialog.showPopover();
    } catch {
      dialog.classList.add("is-open");
    }
  } else {
    dialog.classList.add("is-open");
  }

  document.addEventListener("keydown", onKeyDown);
  activePrompt = { dialog, cleanup, trackId: track?.id || null };
  return { dialog, close: cleanup };
}

/**
 * Post-favorite hook: checks user's Hikka watchlist and either silently skips (completed/watching/planned),
 * auto-adds to planned ("always" mode), opens the D/B prompt card ("ask" mode), or nudges OAuth scope refresh.
 */
export async function handleTrackFavoritedHikka(track) {
  const user = store.session.user;
  const favToastText = `Додано в «Обране»: ${track?.title || "трек"}`;

  if (!track?.id || !shouldRunHikkaFavoriteHook(user)) {
    showToast(favToastText, "ok");
    return;
  }

  if (!user.hikkaWatchlistReady) {
    showToast(favToastText, "ok");
    if (!reauthPromptedThisSession) {
      reauthPromptedThisSession = true;
      openHikkaWatchlistPrompt({
        track,
        checkResult: {
          action: "reauth",
          needsReauth: true,
          hikkaUsername: user.hikkaUsername,
          anime: {
            displayTitle: track.animeTitle,
            poster: track.animePoster,
          },
        },
      });
    }
    return;
  }

  const seq = ++checkSeq;
  let favToastShown = false;
  const graceTimer = setTimeout(() => {
    if (seq !== checkSeq || favToastShown) return;
    favToastShown = true;
    showToast(favToastText, "ok");
  }, TOAST_GRACE_MS);

  try {
    const res = await checkHikkaWatchlistOnFavoriteApi(track.id);
    clearTimeout(graceTimer);
    if (seq !== checkSeq || !store.session.favoriteTrackIds.has(track.id)) return;

    const action = res?.action || "skip";
    if (action === "auto_added") {
      const animeTitle = res?.anime?.displayTitle || track.animeTitle || "тайтл";
      if (favToastShown) {
        showToast(`«${animeTitle}» додано у «Заплановано» на Hikka`, "ok", 3800);
      } else {
        favToastShown = true;
        showToast(`♥ «${track.title}» в Обраному · «${animeTitle}» у «Заплановано» на Hikka`, "ok", 4200);
      }
      return;
    }

    if (action === "prompt_plan" || action === "prompt_resume") {
      openHikkaWatchlistPrompt({ track, checkResult: res });
      return;
    }

    if (action === "reauth") {
      if (!favToastShown) {
        favToastShown = true;
        showToast(favToastText, "ok");
      }
      if (!reauthPromptedThisSession) {
        reauthPromptedThisSession = true;
        openHikkaWatchlistPrompt({ track, checkResult: res });
      }
      return;
    }

    if (!favToastShown) {
      favToastShown = true;
      showToast(favToastText, "ok");
    }
  } catch {
    clearTimeout(graceTimer);
    if (seq === checkSeq && !favToastShown) {
      favToastShown = true;
      showToast(favToastText, "ok");
    }
  }
}
