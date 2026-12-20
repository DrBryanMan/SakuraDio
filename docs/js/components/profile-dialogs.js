/** Participant Profile Dialogs: 3-tab Profile Editor and Followers/Following List Dialog. */

import { fmtRelativeTime, h, icon, tierBadge, tierIcon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { mediaUrl } from "../core/config.js";
import { apiRequest, fetchSession } from "../core/api.js";
import { getAllTracksFlat, getBlossomTierMeta, store } from "../core/store.js";
import { ACCENT_PRESETS } from "../core/theme.js";
import { navigate, profileRoute } from "../core/router.js";
import {
  COVER_LAYOUT_OPTIONS,
  formatLastSeenVerb,
  getBannerPresetById,
  getBlossomRankFromUser,
  normalizeCoverLayout,
  resolveBannerObjectPosition,
  searchPinnedTrackCandidates,
} from "../core/profile-logic.js";
import {
  attachBannerPreviewDrag,
  createBannerArtEl,
  createBannerPositionControl,
  createProfileAvatarEl,
  renderBannerPresetPicker,
} from "./profile-banners.js";
import { openFluentDialog } from "./dialog.js";
import { startHikkaOAuthRedirect } from "./auth-dialog.js";
import { hikkaIcon } from "./hikka-icon.js";
import { showToast } from "./toast.js";

/**
 * Open the 3-tab Participant Profile Editor Dialog.
 */
export function openEditProfileDialog(user, { favorites = [], pinnedTrack = null, onSaved = null } = {}) {
  const sessionUser = store.session.user || {};
  const blossomRank = getBlossomRankFromUser(sessionUser.id === user.id ? sessionUser : user);
  const canBlossom1 = blossomRank >= 1;

  let activeTab = "appearance"; // appearance | showcase | security
  let chosenSource = user.hasHikka ? user.nickSource || "custom" : "custom";
  let chosenGender = user.gender || "";
  let chosenCoverLayout = normalizeCoverLayout(user.coverLayout);
  let chosenCoverPreset = sessionUser.savedCoverPreset ?? user.coverPreset ?? "";
  let chosenCoverPosition = user.coverPosition || "";
  let clearAvatarFlag = false;
  let clearCoverFlag = false;
  let avatarPreviewSrc = user.avatar || "";
  let coverPreviewSrc = user.cover || "";
  let avatarBlobUrl = null;
  let coverBlobUrl = null;
  const revokePreviewBlobs = () => {
    if (avatarBlobUrl) { URL.revokeObjectURL(avatarBlobUrl); avatarBlobUrl = null; }
    if (coverBlobUrl) { URL.revokeObjectURL(coverBlobUrl); coverBlobUrl = null; }
  };
  let chosenHue =
    sessionUser.savedProfileAccentHue !== undefined && sessionUser.savedProfileAccentHue !== null
      ? String(sessionUser.savedProfileAccentHue)
      : user.profileAccentHue !== undefined && user.profileAccentHue !== null
      ? String(user.profileAccentHue)
      : "";

  let chosenPinnedTrack = pinnedTrack
    ? { id: pinnedTrack.id, title: pinnedTrack.title, artistDisplay: pinnedTrack.artistDisplay, animeTitle: pinnedTrack.animeTitle }
    : user.pinnedTrackId
    ? { id: user.pinnedTrackId, title: "Закріплений трек", artistDisplay: "", animeTitle: "" }
    : null;

  const chosenShowcaseIds = new Set(Array.isArray(user.showcaseAnimeIds) ? user.showcaseAnimeIds.slice(0, 3) : []);

  // Collect unique animes from user's favorites for Top-3 Showcase picker
  const favAnimesMap = new Map();
  for (const tr of favorites || []) {
    if (!tr?.animeId) continue;
    const prev = favAnimesMap.get(tr.animeId);
    if (prev) {
      prev.tracksCount += 1;
    } else {
      favAnimesMap.set(tr.animeId, {
        animeId: tr.animeId,
        animeTitle: tr.animeTitle || tr.animeOriginalTitle || "Без назви",
        animePoster: tr.animePoster || null,
        tracksCount: 1,
      });
    }
  }
  const favAnimeChoices = Array.from(favAnimesMap.values());

  // Inputs
  const nickInput = h("input", {
    type: "text",
    class: "textbox",
    value: user.customUsername || user.username || "",
    minlength: 2,
    maxlength: 30,
  });
  const bioCounter = h("span", { class: "muted num" }, `${(user.bio || "").length} / 160`);
  const bioInput = h("textarea", {
    class: "textbox",
    rows: 2,
    maxlength: 160,
    placeholder: "Коротко про себе або музичні вподобання…",
    value: user.bio || "",
    oninput: () => {
      bioCounter.textContent = `${bioInput.value.length} / 160`;
    },
  });
  bioInput.value = user.bio || "";

  const avatarUrlInput = h("input", {
    type: "text",
    class: "textbox",
    value: user.avatar || "",
    placeholder: "https://... або завантажте файл",
    oninput: () => {
      clearAvatarFlag = false;
      avatarPreviewSrc = avatarUrlInput.value.trim();
      renderLivePreview();
    },
  });
  const avatarFileInput = h("input", {
    type: "file",
    accept: "image/*",
    onchange: () => {
      const f = avatarFileInput.files?.[0];
      if (f) {
        if (avatarBlobUrl) URL.revokeObjectURL(avatarBlobUrl);
        avatarBlobUrl = URL.createObjectURL(f);
        clearAvatarFlag = false;
        avatarPreviewSrc = avatarBlobUrl;
        renderLivePreview();
      }
    },
  });

  const coverUrlInput = h("input", {
    type: "text",
    class: "textbox",
    value: user.cover || "",
    placeholder: "https://... або завантажте файл банера",
    oninput: () => {
      clearCoverFlag = false;
      coverPreviewSrc = coverUrlInput.value.trim();
      chosenCoverPosition = "";
      renderLivePreview();
    },
  });
  const coverFileInput = h("input", {
    type: "file",
    accept: "image/*",
    onchange: () => {
      const f = coverFileInput.files?.[0];
      if (f) {
        if (coverBlobUrl) URL.revokeObjectURL(coverBlobUrl);
        coverBlobUrl = URL.createObjectURL(f);
        clearCoverFlag = false;
        coverPreviewSrc = coverBlobUrl;
        chosenCoverPosition = "";
        renderLivePreview();
      }
    },
  });

  // Social links inputs
  const curLinks = user.socialLinks || {};
  const tgInput = h("input", { type: "text", class: "textbox", value: curLinks.telegram || "", placeholder: "@username або https://t.me/..." });
  const dcInput = h("input", { type: "text", class: "textbox", value: curLinks.discord || "", placeholder: "discord_nick або посилання" });
  const alInput = h("input", { type: "text", class: "textbox", value: curLinks.anilist || "", placeholder: "AniList нік або URL" });
  const malInput = h("input", { type: "text", class: "textbox", value: curLinks.mal || "", placeholder: "MyAnimeList нік або URL" });

  // Privacy & Wall inputs
  const savedPriv = sessionUser.savedPrivacy || user.privacy || {};
  const wallEnabledCheck = h("input", { type: "checkbox", checked: user.wallEnabled !== false });
  const hidePresenceCheck = h("input", { type: "checkbox", checked: Boolean(savedPriv.hidePresence), disabled: !canBlossom1 });
  const hideHistoryCheck = h("input", { type: "checkbox", checked: Boolean(savedPriv.hideHistory), disabled: !canBlossom1 });
  const hideFavoritesCheck = h("input", { type: "checkbox", checked: Boolean(savedPriv.hideFavorites), disabled: !canBlossom1 });

  // Security inputs
  const loginInput = h("input", {
    type: "text",
    class: "textbox",
    value: sessionUser.login || user.username || "",
    minlength: 3,
    maxlength: 40,
    placeholder: "Логін для входу за паролем",
  });
  const curPassInput = h("input", {
    type: "password",
    class: "textbox",
    autocomplete: "current-password",
    placeholder: "Поточний пароль",
  });
  const newPassInput = h("input", {
    type: "password",
    class: "textbox",
    autocomplete: "new-password",
    placeholder: user.hasPassword ? "Новий пароль (мін. 6 символів)" : "Задати пароль (мін. 6 символів)",
  });

  // Banner focal-point helpers & persistent slider control
  const getBannerPosState = () => {
    const activeCover = clearCoverFlag ? "" : coverPreviewSrc || "";
    const preset = !activeCover && chosenCoverPreset ? getBannerPresetById(chosenCoverPreset) : null;
    const isActive = Boolean(activeCover) || preset?.kind === "image";
    const effectivePosition = resolveBannerObjectPosition({
      cover: activeCover || null,
      coverPreset: chosenCoverPreset || null,
      coverPosition: chosenCoverPosition || null,
    });
    return { isActive, effectivePosition, hasCustom: Boolean(chosenCoverPosition) };
  };
  const syncPreviewPositionOnly = () => {
    const img = previewHost.querySelector("img.profile-banner-art");
    if (!img) return;
    img.style.objectPosition = getBannerPosState().effectivePosition;
  };
  const bannerPosCtrl = createBannerPositionControl({
    getState: getBannerPosState,
    onChange: (pos) => {
      chosenCoverPosition = pos;
      syncPreviewPositionOnly();
    },
    onReset: () => {
      chosenCoverPosition = "";
      syncPreviewPositionOnly();
      bannerPosCtrl.sync();
    },
  });

  // Live Preview Box
  const previewHost = h("div", { class: "profile-edit-preview-host" });
  const renderLivePreview = () => {
    const previewUser = {
      ...user,
      username: (chosenSource === "custom" ? nickInput.value.trim() : user.hikkaUsername) || user.username,
      avatar: clearAvatarFlag ? null : avatarPreviewSrc || null,
      gender: chosenGender || null,
    };
    const activeCover = clearCoverFlag ? null : coverPreviewSrc || null;
    const art = createBannerArtEl({
      cover: activeCover,
      coverPreset: chosenCoverPreset || null,
      coverPosition: chosenCoverPosition || null,
    });
    const coverEl = h("div", { class: "profile-edit-preview-cover" }, art, h("div", { class: "profile-edit-preview-scrim" }));
    if (getBannerPosState().isActive) {
      attachBannerPreviewDrag(coverEl, {
        getPosition: () => getBannerPosState().effectivePosition,
        onChange: (pos) => {
          chosenCoverPosition = pos;
          bannerPosCtrl.sync();
        },
        onCommit: (pos) => {
          chosenCoverPosition = pos;
          bannerPosCtrl.sync();
        },
      });
    }
    const scopeStyle = chosenHue !== "" && canBlossom1 ? { "--profile-hue": chosenHue } : undefined;
    const layoutHint =
      chosenCoverLayout === "full"
        ? "Пів екрана (на повну висоту)"
        : chosenCoverLayout === "tall"
        ? "Високий банер (до опису)"
        : "Класичний банер";
    previewHost.replaceChildren(
      h(
        "div",
        {
          class: `profile-edit-preview profile-scope${chosenCoverLayout === "full" ? " is-full" : chosenCoverLayout === "tall" ? " is-tall" : " is-classic"}${chosenHue !== "" && canBlossom1 ? " has-profile-hue" : ""}`,
          style: scopeStyle,
        },
        coverEl,
        h(
          "div",
          { class: "profile-edit-preview-body" },
          createProfileAvatarEl(previewUser, { size: "sm", showGender: true }),
          h(
            "div",
            { class: "profile-edit-preview-meta" },
            h("strong", null, previewUser.username),
            h("span", null, layoutHint),
          ),
        ),
      ),
    );
    bannerPosCtrl.sync();
  };
  nickInput.addEventListener("input", renderLivePreview);

  // Nick source controls
  const nickField = h("div", { class: "field" }, h("label", { class: "req" }, "Власний нікнейм"), nickInput);
  const hikkaSrcBtn = h("button", { type: "button", role: "radio" }, `Hikka (@${user.hikkaUsername || ""})`);
  const customSrcBtn = h("button", { type: "button", role: "radio" }, "Власний нік");
  const syncNickField = () => {
    hikkaSrcBtn.setAttribute("aria-checked", String(chosenSource === "hikka"));
    customSrcBtn.setAttribute("aria-checked", String(chosenSource === "custom"));
    nickField.hidden = Boolean(user.hasHikka && chosenSource === "hikka");
    nickInput.required = !nickField.hidden;
    renderLivePreview();
  };
  hikkaSrcBtn.addEventListener("click", () => { chosenSource = "hikka"; syncNickField(); });
  customSrcBtn.addEventListener("click", () => { chosenSource = "custom"; syncNickField(); });

  // Gender segmented
  const genderOpts = [
    { id: "", label: "Не вказано" },
    { id: "male", label: "♂ Чоловік" },
    { id: "female", label: "♀ Жінка" },
  ];
  const genderBtns = genderOpts.map((opt) =>
    h(
      "button",
      {
        type: "button",
        role: "radio",
        "aria-checked": String(chosenGender === opt.id),
        onclick: () => {
          chosenGender = opt.id;
          genderBtns.forEach((b, i) => b.setAttribute("aria-checked", String(genderOpts[i].id === chosenGender)));
          renderLivePreview();
        },
      },
      opt.label,
    ),
  );

  // Banner Layout segmented
  const layoutOpts = COVER_LAYOUT_OPTIONS;
  const layoutBtns = layoutOpts.map((opt) =>
    h(
      "button",
      {
        type: "button",
        role: "radio",
        "aria-checked": String(chosenCoverLayout === opt.id),
        onclick: () => {
          chosenCoverLayout = opt.id;
          layoutBtns.forEach((b, i) => b.setAttribute("aria-checked", String(layoutOpts[i].id === chosenCoverLayout)));
          renderLivePreview();
        },
      },
      opt.label,
    ),
  );

  // Banner Presets Picker (grouped by collection)
  const presetGridHost = h("div", { class: "profile-preset-groups" });
  const renderPresetGrid = () => {
    renderBannerPresetPicker(presetGridHost, {
      selectedPresetId: chosenCoverPreset,
      blossomRank,
      onSelect: (presetId) => {
        if (chosenCoverPreset !== presetId || (presetId && coverPreviewSrc)) {
          chosenCoverPosition = "";
        }
        chosenCoverPreset = presetId;
        if (presetId) {
          clearCoverFlag = true;
          coverPreviewSrc = "";
          coverUrlInput.value = "";
        }
        renderPresetGrid();
        renderLivePreview();
      },
      onLockedClick: (p) => {
        showToast(`Цей банер доступний із рівня Blossom ${p.tierName}`, "info");
      },
    });
  };
  renderPresetGrid();

  // Blossom Profile Accent Hue picker
  const hueSlider = h("input", {
    type: "range",
    min: "0",
    max: "359",
    value: chosenHue || "355",
    disabled: !canBlossom1,
    class: "profile-hue-slider",
    oninput: () => {
      chosenHue = hueSlider.value;
      renderHueControls();
      renderLivePreview();
    },
  });
  const hueHost = h("div", { class: "profile-hue-picker" });
  const renderHueControls = () => {
    const chips = [
      h(
        "button",
        {
          type: "button",
          class: `btn sm${chosenHue === "" ? " accent" : ""}`,
          disabled: !canBlossom1,
          onclick: () => {
            chosenHue = "";
            renderHueControls();
            renderLivePreview();
          },
        },
        "За замовчуванням",
      ),
      ...ACCENT_PRESETS.map((pr) =>
        h(
          "button",
          {
            type: "button",
            class: `profile-hue-dot${chosenHue === pr.hue ? " is-active" : ""}`,
            style: { "--dot-hue": pr.hue },
            title: pr.label,
            disabled: !canBlossom1,
            onclick: () => {
              chosenHue = pr.hue;
              hueSlider.value = pr.hue;
              renderHueControls();
              renderLivePreview();
            },
          },
        ),
      ),
    ];
    hueHost.replaceChildren(
      h("div", { class: "profile-hue-swatches" }, ...chips),
      h(
        "div",
        { class: "profile-hue-slider-row" },
        hueSlider,
        h("span", { class: "num muted" }, chosenHue !== "" ? `${chosenHue}°` : "Авто"),
      ),
    );
  };
  renderHueControls();

  // Pinned Track Picker
  const pinnedHost = h("div", { class: "profile-pinned-picker" });
  let pinnedQuery = "";
  const renderPinnedPicker = () => {
    const allTracks = getAllTracksFlat();
    const candidates = pinnedQuery.trim() ? searchPinnedTrackCandidates(allTracks, pinnedQuery, 6) : [];
    const searchEl = h("input", {
      type: "search",
      class: "textbox",
      value: pinnedQuery,
      placeholder: "Пошук треку для візитівки (назва, аніме, виконавець)…",
      oninput: (e) => {
        pinnedQuery = e.target.value;
        renderPinnedResults();
      },
    });
    const resultsHost = h("div", { class: "profile-pinned-results" });
    const renderPinnedResults = () => {
      const list = pinnedQuery.trim() ? searchPinnedTrackCandidates(allTracks, pinnedQuery, 6) : [];
      if (!list.length) {
        resultsHost.replaceChildren();
        return;
      }
      resultsHost.replaceChildren(
        ...list.map((tr) =>
          h(
            "button",
            {
              type: "button",
              class: "profile-pinned-option",
              onclick: () => {
                chosenPinnedTrack = {
                  id: tr.id,
                  title: tr.title,
                  artistDisplay: tr.artistDisplay,
                  animeTitle: tr.animeTitle,
                };
                pinnedQuery = "";
                renderPinnedPicker();
              },
            },
            h("strong", null, tr.title),
            h("small", null, `${tr.artistDisplay || ""} · ${tr.animeTitle || ""}`),
          ),
        ),
      );
    };

    const selectedChip = chosenPinnedTrack
      ? h(
          "div",
          { class: "profile-pinned-selected" },
          h(
            "div",
            { class: "row-main" },
            h("strong", null, `📌 ${chosenPinnedTrack.title}`),
            chosenPinnedTrack.animeTitle
              ? h("small", null, `${chosenPinnedTrack.artistDisplay || ""} · ${chosenPinnedTrack.animeTitle}`)
              : null,
          ),
          h(
            "button",
            {
              type: "button",
              class: "btn sm",
              onclick: () => {
                chosenPinnedTrack = null;
                renderPinnedPicker();
              },
            },
            "Прибрати",
          ),
        )
      : null;

    pinnedHost.replaceChildren(...[selectedChip, searchEl, resultsHost].filter(Boolean));
    if (candidates.length) renderPinnedResults();
  };
  renderPinnedPicker();

  // Top-3 Favorite Animes Showcase Picker
  const showcaseHost = h("div", { class: "profile-showcase-picker" });
  const renderShowcasePicker = () => {
    if (!favAnimeChoices.length) {
      showcaseHost.replaceChildren(
        h("p", { class: "muted", style: { fontSize: "0.82rem" } }, "Додайте треки в «Обране», щоб обирати їхні тайтли на вітрину (до 3)."),
      );
      return;
    }
    showcaseHost.replaceChildren(
      h("div", { class: "muted", style: { fontSize: "0.78rem", marginBottom: "6px" } }, `Обрано на вітрину: ${chosenShowcaseIds.size} / 3 (лише аніме з вашого «Обраного»)`),
      h(
        "div",
        { class: "profile-showcase-chips" },
        ...favAnimeChoices.map((an) => {
          const selected = chosenShowcaseIds.has(an.animeId);
          return h(
            "button",
            {
              type: "button",
              class: `profile-showcase-chip${selected ? " is-selected" : ""}`,
              onclick: () => {
                if (selected) {
                  chosenShowcaseIds.delete(an.animeId);
                } else {
                  if (chosenShowcaseIds.size >= 3) {
                    showToast("Можна обрати щонайбільше 3 тайтли на вітрину", "info");
                    return;
                  }
                  chosenShowcaseIds.add(an.animeId);
                }
                renderShowcasePicker();
              },
            },
            h("span", { class: "truncate" }, an.animeTitle),
            h("span", { class: "count num" }, String(an.tracksCount)),
          );
        }),
      ),
    );
  };
  renderShowcasePicker();

  // Tab Panels
  const tabAppearance = h(
    "div",
    { class: "profile-edit-pane" },
    previewHost,
    user.hasHikka
      ? h(
          "div",
          { class: "field" },
          h("label", null, "Джерело нікнейму"),
          h("div", { class: "segmented", role: "radiogroup", style: { justifySelf: "start" } }, hikkaSrcBtn, customSrcBtn),
        )
      : null,
    nickField,
    h(
      "div",
      { class: "field" },
      h("label", null, "Стать"),
      h("div", { class: "segmented", role: "radiogroup", style: { justifySelf: "start" } }, ...genderBtns),
    ),
    h(
      "div",
      { class: "field" },
      h("div", { class: "field-label-row" }, h("label", null, "Про себе (біо)"), bioCounter),
      bioInput,
    ),
    h(
      "div",
      { class: "field" },
      h("label", null, "Аватар (URL або файл)"),
      h(
        "div",
        { class: "profile-edit-inline-row" },
        avatarUrlInput,
        h(
          "button",
          {
            type: "button",
            class: "btn sm",
            onclick: () => {
              clearAvatarFlag = true;
              avatarPreviewSrc = "";
              avatarUrlInput.value = "";
              avatarFileInput.value = "";
              renderLivePreview();
            },
          },
          "Прибрати",
        ),
      ),
      avatarFileInput,
    ),
    h(
      "div",
      { class: "field" },
      h("label", null, "Висота банера у шапці"),
      h("div", { class: "segmented", role: "radiogroup", style: { justifySelf: "start" } }, ...layoutBtns),
    ),
    h("div", { class: "field" }, h("label", null, "Позиціювання банера"), bannerPosCtrl.el),
    h("div", { class: "field" }, h("label", null, "Художні банери (по рівнях Blossom)"), presetGridHost),
    h(
      "div",
      { class: "field" },
      h("label", null, "Або власний банер (URL / файл)"),
      h(
        "div",
        { class: "profile-edit-inline-row" },
        coverUrlInput,
        h(
          "button",
          {
            type: "button",
            class: "btn sm",
            onclick: () => {
              clearCoverFlag = true;
              coverPreviewSrc = "";
              coverUrlInput.value = "";
              coverFileInput.value = "";
              chosenCoverPosition = "";
              renderLivePreview();
            },
          },
          "Прибрати",
        ),
      ),
      coverFileInput,
    ),
    h(
      "div",
      { class: "field" },
      h(
        "div",
        { class: "field-label-row" },
        h("label", null, "Персональний колір профілю"),
        !canBlossom1 ? h("span", { class: "badge" }, tierIcon("sakura", "sm"), "Потрібен Blossom Sakura") : null,
      ),
      hueHost,
    ),
  );

  const tabShowcase = h(
    "div",
    { class: "profile-edit-pane" },
    h("div", { class: "field" }, h("label", null, icon("pin", "sm"), " Трек-візитівка"), pinnedHost),
    h("div", { class: "field" }, h("label", null, icon("star", "sm"), " Вітрина улюблених тайтлів (до 3)"), showcaseHost),
    h(
      "div",
      { class: "profile-social-inputs-grid" },
      h("div", { class: "field" }, h("label", null, "Telegram"), tgInput),
      h("div", { class: "field" }, h("label", null, "Discord"), dcInput),
      h("div", { class: "field" }, h("label", null, "AniList"), alInput),
      h("div", { class: "field" }, h("label", null, "MyAnimeList"), malInput),
    ),
    h(
      "div",
      { class: "field" },
      h("label", null, "Інтеграція Hikka"),
      user.hasHikka
        ? h(
            "div",
            { class: "profile-edit-inline-row" },
            h("span", { class: "badge" }, hikkaIcon("sm"), `Прив'язано: @${user.hikkaUsername}`),
            user.hasPassword
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn sm danger",
                    onclick: async () => {
                      try {
                        await apiRequest("/api/me/hikka", { method: "DELETE" });
                        await fetchSession();
                        showToast("Hikka відв'язано", "info");
                        dlg.close("saved");
                        if (typeof onSaved === "function") onSaved(store.session.user);
                      } catch (err) {
                        showToast(err.message || "Не вдалося відв'язати Hikka", "err");
                      }
                    },
                  },
                  "Відв'язати",
                )
              : null,
          )
        : h(
            "button",
            { type: "button", class: "btn sm", onclick: () => startHikkaOAuthRedirect() },
            hikkaIcon("sm"),
            "Прив'язати Hikka",
          ),
    ),
  );

  const tabSecurity = h(
    "div",
    { class: "profile-edit-pane" },
    h(
      "div",
      { class: "field" },
      h("label", null, "Стіна профілю"),
      h("label", { class: "checkbox-row" }, wallEnabledCheck, h("span", null, "Дозволити іншим учасникам залишати дописи на стіні")),
    ),
    h(
      "div",
      { class: "field" },
      h(
        "div",
        { class: "field-label-row" },
        h("label", null, icon("lock", "sm"), " Приватність профілю"),
        !canBlossom1 ? h("span", { class: "badge" }, tierIcon("sakura", "sm"), "Потрібен Blossom Sakura") : null,
      ),
      h("label", { class: "checkbox-row" }, hidePresenceCheck, h("span", null, "Приховати статус «Онлайн / Слухає»")),
      h("label", { class: "checkbox-row" }, hideHistoryCheck, h("span", null, "Приховати історію замовлень від інших")),
      h("label", { class: "checkbox-row" }, hideFavoritesCheck, h("span", null, "Приховати вкладку «Обране» від інших")),
    ),
    h("div", { class: "field" }, h("label", null, user.hasPassword ? "Логін для входу" : "Логін (для входу за паролем)"), loginInput),
    user.hasPassword
      ? h("div", { class: "field" }, h("label", null, "Поточний пароль (лише для зміни пароля)"), curPassInput)
      : null,
    h(
      "div",
      { class: "field" },
      h("label", null, user.hasPassword ? "Новий пароль (необов'язково)" : "Створити пароль (необов'язково)"),
      newPassInput,
    ),
  );

  const tabDefs = [
    { id: "appearance", label: "Вигляд і біо", pane: tabAppearance },
    { id: "showcase", label: "Вітрина та соцмережі", pane: tabShowcase },
    { id: "security", label: "Приватність і безпека", pane: tabSecurity },
  ];
  const tabBtns = tabDefs.map((tb) =>
    h(
      "button",
      {
        type: "button",
        role: "tab",
        "aria-selected": String(activeTab === tb.id),
        onclick: () => {
          activeTab = tb.id;
          syncTabs();
        },
      },
      tb.label,
    ),
  );
  const syncTabs = () => {
    tabDefs.forEach((tb, idx) => {
      tabBtns[idx].setAttribute("aria-selected", String(activeTab === tb.id));
      tb.pane.hidden = activeTab !== tb.id;
    });
  };
  syncNickField();
  syncTabs();

  let dlg;
  const save = async (e) => {
    e?.preventDefault();
    try {
      const avFile = avatarFileInput.files?.[0] || null;
      const covFile = coverFileInput.files?.[0] || null;
      const socialLinksObj = {
        telegram: tgInput.value.trim(),
        discord: dcInput.value.trim(),
        anilist: alInput.value.trim(),
        mal: malInput.value.trim(),
      };
      const privacyObj = {
        hidePresence: Boolean(hidePresenceCheck.checked),
        hideHistory: Boolean(hideHistoryCheck.checked),
        hideFavorites: Boolean(hideFavoritesCheck.checked),
      };
      const showcaseArr = Array.from(chosenShowcaseIds);

      let res;
      if (avFile || covFile) {
        const fd = new FormData();
        fd.append("nickSource", chosenSource);
        if (chosenSource === "custom") fd.append("username", nickInput.value.trim());
        if (loginInput.value.trim()) fd.append("login", loginInput.value.trim());
        fd.append("bio", bioInput.value);
        fd.append("gender", chosenGender);
        fd.append("coverLayout", chosenCoverLayout);
        fd.append("coverPreset", chosenCoverPreset);
        fd.append("coverPosition", chosenCoverPosition);
        fd.append("socialLinks", JSON.stringify(socialLinksObj));
        fd.append("pinnedTrackId", chosenPinnedTrack?.id || "");
        fd.append("showcaseAnimeIds", JSON.stringify(showcaseArr));
        fd.append("wallEnabled", String(Boolean(wallEnabledCheck.checked)));
        if (canBlossom1) {
          fd.append("profileAccentHue", chosenHue);
          fd.append("privacy", JSON.stringify(privacyObj));
        }
        if (avFile) fd.append("avatarFile", avFile);
        else if (clearAvatarFlag) fd.append("clearAvatar", "true");
        else fd.append("avatar", avatarUrlInput.value.trim());

        if (covFile) fd.append("coverFile", covFile);
        else if (clearCoverFlag) fd.append("clearCover", "true");
        else fd.append("cover", coverUrlInput.value.trim());

        if (newPassInput.value) {
          if (curPassInput.value) fd.append("currentPassword", curPassInput.value);
          fd.append("newPassword", newPassInput.value);
        }
        res = await apiRequest("/api/me/profile", { method: "PUT", body: fd });
      } else {
        const body = {
          nickSource: chosenSource,
          avatar: clearAvatarFlag ? "" : avatarUrlInput.value.trim(),
          clearAvatar: clearAvatarFlag,
          cover: clearCoverFlag ? "" : coverUrlInput.value.trim(),
          clearCover: clearCoverFlag,
          coverLayout: chosenCoverLayout,
          coverPreset: chosenCoverPreset,
          coverPosition: chosenCoverPosition,
          bio: bioInput.value,
          gender: chosenGender,
          socialLinks: socialLinksObj,
          pinnedTrackId: chosenPinnedTrack?.id || "",
          showcaseAnimeIds: showcaseArr,
          wallEnabled: Boolean(wallEnabledCheck.checked),
        };
        if (canBlossom1) {
          body.profileAccentHue = chosenHue;
          body.privacy = privacyObj;
        }
        if (chosenSource === "custom") body.username = nickInput.value.trim();
        if (loginInput.value.trim() && (newPassInput.value || loginInput.value.trim() !== (sessionUser.login || ""))) {
          body.login = loginInput.value.trim();
        }
        if (newPassInput.value) {
          body.currentPassword = curPassInput.value;
          body.newPassword = newPassInput.value;
        }
        res = await apiRequest("/api/me/profile", { method: "PUT", body });
      }
      showToast("Профіль оновлено!", "ok");
      await fetchSession();
      dlg.close("saved");
      if (typeof onSaved === "function") onSaved(res.user);
    } catch (err) {
      showToast(err.message || "Не вдалося зберегти профіль", "err");
    }
  };

  const form = h(
    "form",
    { class: "profile-edit-form", onsubmit: save },
    h("div", { class: "selector-bar profile-edit-tabs", role: "tablist" }, ...tabBtns),
    tabAppearance,
    tabShowcase,
    tabSecurity,
  );

  dlg = openFluentDialog({
    title: "Редагувати профіль",
    subtitle: "Зміни одразу відобразяться на вашій сторінці, у чаті та черзі",
    body: [form],
    onClose: revokePreviewBlobs,
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      h("button", { type: "button", class: "btn accent", onclick: save }, t.common.save),
    ],
  });
  return dlg;
}

/**
 * Open the Followers / Following modal dialog for a participant.
 */
export function openFollowsDialog(username, initialTab = "followers", { onChanged = null } = {}) {
  let activeTab = initialTab === "following" ? "following" : "followers";
  const listHost = h("div", { class: "follows-dialog-list" }, h("p", { class: "muted" }, "Завантаження…"));

  const tabs = [
    { id: "followers", label: "Підписники" },
    { id: "following", label: "Підписки" },
  ];
  const tabBtns = tabs.map((tb) =>
    h(
      "button",
      {
        type: "button",
        role: "tab",
        "aria-selected": String(activeTab === tb.id),
        onclick: () => {
          if (activeTab === tb.id) return;
          activeTab = tb.id;
          tabBtns.forEach((b, i) => b.setAttribute("aria-selected", String(tabs[i].id === activeTab)));
          loadList();
        },
      },
      tb.label,
    ),
  );

  let dlg;
  const loadList = async () => {
    listHost.replaceChildren(h("p", { class: "muted", style: { padding: "18px 0", textAlign: "center" } }, "Завантаження…"));
    try {
      const res = await apiRequest(`/api/users/${encodeURIComponent(username)}/follows?tab=${activeTab}`);
      const items = res.items || [];
      if (!items.length) {
        listHost.replaceChildren(
          h(
            "div",
            { class: "empty", style: { padding: "24px 12px" } },
            icon("person"),
            h("p", null, activeTab === "followers" ? "Підписників поки немає" : "Підписок поки немає"),
          ),
        );
        return;
      }

      const viewerId = store.session.user?.id || null;
      listHost.replaceChildren(
        ...items.map((u) => {
          const isMe = Boolean(viewerId && viewerId === u.id);
          const presText =
            u.presence === "listening"
              ? "Слухає етер"
              : u.presence === "online"
              ? "Онлайн"
              : u.presence === "hidden"
              ? "Статус приховано"
              : u.lastSeenAt
              ? `${formatLastSeenVerb(u.gender)} ${fmtRelativeTime(u.lastSeenAt)}`
              : "Офлайн";

          const followBtn =
            viewerId && !isMe
              ? h(
                  "button",
                  {
                    type: "button",
                    class: `btn sm${u.isFollowing ? "" : " accent"}`,
                    onclick: async (e) => {
                      e.stopPropagation();
                      try {
                        const method = u.isFollowing ? "DELETE" : "POST";
                        const upd = await apiRequest(`/api/users/${encodeURIComponent(u.username)}/follow`, { method });
                        u.isFollowing = upd.isFollowing;
                        u.isMutual = upd.isMutual;
                        loadList();
                        if (typeof onChanged === "function") onChanged();
                      } catch (err) {
                        showToast(err.message || "Помилка оновлення підписки", "err");
                      }
                    },
                  },
                  u.isMutual ? [icon("mutual", "sm"), " Взаємно"] : u.isFollowing ? [icon("check", "sm"), " Ви підписані"] : "+ Підписатися",
                )
              : null;

          const tierMeta = getBlossomTierMeta(u.premiumTier);

          return h(
            "div",
            {
              class: "follows-dialog-row",
              onclick: () => {
                dlg.close();
                navigate(profileRoute(u.username));
              },
            },
            u.avatar
              ? h("div", { class: "persona" }, h("img", { src: mediaUrl(u.avatar), alt: u.username }))
              : h("div", { class: "persona" }, (u.username || "?").slice(0, 1).toUpperCase()),
            h(
              "div",
              { class: "row-main" },
              h(
                "div",
                { class: "follows-dialog-name" },
                h("strong", null, u.username),
                tierBadge(tierMeta, { compact: true }),
                u.isMutual ? h("span", { class: "badge accent" }, "Взаємно") : null,
              ),
              h("small", { class: "muted" }, presText),
            ),
            followBtn,
          );
        }),
      );
    } catch (err) {
      listHost.replaceChildren(h("p", { class: "muted" }, err.message || "Не вдалося завантажити список"));
    }
  };

  dlg = openFluentDialog({
    title: `@${username}`,
    subtitle: "Підписники та підписки учасника",
    body: [
      h("div", { class: "selector-bar", role: "tablist", style: { marginBottom: "10px" } }, ...tabBtns),
      listHost,
    ],
    footer: [h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, "Закрити")],
  });
  loadList();
  return dlg;
}
