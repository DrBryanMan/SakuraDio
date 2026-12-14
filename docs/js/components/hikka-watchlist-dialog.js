/**
 * Hikka Watchlist Prompt (Variant B + D Fusion):
 * Non-blocking floating Acrylic cinema card (<dialog popover="manual">) anchored above the player,
 * with B-style atmospheric blurred hero banner, poster, anime metadata & Ukrainian synopsis,
 * 1-click toggle between floating card (D) and expanded centered cinema view (B),
 * resume-watching flow for on_hold/dropped titles, and explicit "Don't ask again" rule picker.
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
  getHikkaWatchlistModeMeta,
  resolveHikkaRuleOnSubmit,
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

function buildInlineRuleSection(state) {
  const hintEl = h("p", { class: "hikka-wl-rule-hint" }, "Можна змінити будь-коли у Налаштуваннях.");
  const ruleWrap = h("div", { class: "hikka-wl-rule-picker", hidden: !state.dontAskChecked });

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

  ruleWrap.append(
    h("span", { class: "hikka-wl-rule-label" }, "Що робити автоматично надалі?"),
    h("div", { class: "segmented", role: "radiogroup", "aria-label": "Автоматична дія для списків Hikka" }, alwaysBtn, neverBtn),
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
 * Open the non-blocking B+D Hikka watchlist prompt card (with 1-click toggle to expanded B cinema mode).
 */
export function openHikkaWatchlistPrompt({ track, checkResult }) {
  closeHikkaWatchlistPrompt();

  const mySeq = ++promptSeq;
  const titleId = `hikka-wl-title-${mySeq}`;
  const copy = buildHikkaWatchlistPromptCopy(checkResult, track);
  const anime = checkResult?.anime || {};
  const isReauth = copy.mode === "reauth";

  const state = {
    expandedView: false,
    synopsisExpanded: false,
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

  const closeBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle icon-only sm hikka-wl-hero-btn",
      "aria-label": "Закрити",
      title: "Закрити (Esc)",
      onclick: () => cleanup(),
    },
    icon("dismiss", "sm"),
  );

  if (isReauth) {
    const dontSuggestInput = h("input", {
      type: "checkbox",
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

    dialog.append(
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
          closeBtn,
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
  } else {
    const posterUrl = mediaUrl(anime.poster || track?.animePoster);
    const origTitle = getAnimeOriginalTitle(anime, getAnimeTitleLang());
    const mediaLabel = formatMediaTypeLabel(anime.mediaType);
    const seasonLabel = formatAnimeSeasonLabel(anime.season, anime.year);
    const airingLabel = formatAnimeStatusLabel(anime.status);
    const episodesLabel = anime.episodes ? `${anime.episodes} сер.` : anime.episodesReleased ? `${anime.episodesReleased}+ сер.` : "";
    const synopsisText = String(anime.synopsisUa || anime.synopsisEn || "").trim();
    const trackChipLabel = [track?.typeLabel, track?.title ? `«${track.title}»` : ""].filter(Boolean).join(" ");

    const expandBtn = h(
      "button",
      {
        type: "button",
        class: "btn subtle icon-only sm hikka-wl-hero-btn",
        "aria-label": "Розгорнути картку тайтлу",
        "aria-pressed": "false",
        title: "Розгорнути / згорнути картку",
        onclick: () => {
          state.expandedView = !state.expandedView;
          dialog.classList.toggle("is-expanded", state.expandedView);
          expandBtn.setAttribute("aria-pressed", String(state.expandedView));
          expandBtn.title = state.expandedView ? "Компактна плаваюча картка" : "Розгорнути по центру";
        },
      },
      icon("open", "sm"),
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
        h("div", { class: "hikka-wl-hero-actions" }, expandBtn, closeBtn),
      ),
    );

    const facts = [
      mediaLabel ? { label: "Формат", value: mediaLabel } : null,
      episodesLabel ? { label: "Епізоди", value: episodesLabel } : null,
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
      const synPara = h("p", { class: "hikka-wl-synopsis is-clamped" }, synopsisText);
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
            "Читати повністю",
          )
        : null;
      synopsisBlock = h("div", { class: "hikka-wl-synopsis-wrap" }, synPara, toggleBtn);
    }

    const genres = Array.isArray(anime.genres) ? anime.genres.slice(0, 5) : [];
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
                  "Hikka",
                  icon("open", "sm"),
                )
              : null,
          )
        : null;

    const ruleSection = buildInlineRuleSection(state);

    let skipBtn;
    let primaryBtn;

    const handleSkip = async () => {
      if (state.submitting) return;
      const ruleToSave = resolveHikkaRuleOnSubmit(state);
      if (ruleToSave) {
        state.submitting = true;
        skipBtn.disabled = true;
        primaryBtn.disabled = true;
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

    const handlePrimary = async () => {
      if (state.submitting || !anime.hikkaSlug) return;
      state.submitting = true;
      skipBtn.disabled = true;
      primaryBtn.disabled = true;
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
        if (skipBtn.isConnected) skipBtn.disabled = false;
        if (primaryBtn.isConnected) primaryBtn.disabled = false;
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

    skipBtn = h("button", { type: "button", class: "btn sm", onclick: handleSkip }, copy.secondaryLabel);
    primaryBtn = h(
      "button",
      { type: "button", class: "btn accent cta sm", onclick: handlePrimary },
      icon(copy.targetStatus === "watching" ? "play" : "calendar", "sm"),
      copy.primaryLabel,
    );

    const statusToneClass =
      copy.statusTone === "critical" ? "critical" : copy.statusTone === "caution" ? "caution" : "accent";

    dialog.append(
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
  }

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
 * auto-adds to planned ("always" mode), opens the B+D cinema card ("ask" mode), or nudges OAuth scope refresh.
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

    // action === "skip" (completed, watching, planned, no slug, unavailable)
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
