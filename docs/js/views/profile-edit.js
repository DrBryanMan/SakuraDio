/** Dedicated Profile Editor view (/profile/edit): Settings-style layout with sticky anchors, live preview, and toggle switches. */

import { h, icon, tierIcon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { apiRequest, fetchSession } from "../core/api.js";
import { getAllTracksFlat, store, subscribe } from "../core/store.js";
import { ACCENT_PRESETS } from "../core/theme.js";
import { navigate, profileRoute } from "../core/router.js";
import {
  PROFILE_BANNER_PRESETS,
  getBlossomRankFromUser,
  searchPinnedTrackCandidates,
} from "../core/profile-logic.js";
import { createBannerArtEl, createProfileAvatarEl } from "../components/profile-banners.js";
import { invalidateHovercardCache } from "../components/profile-hovercard.js";
import { openAuthDialog, startHikkaOAuthRedirect } from "../components/auth-dialog.js";
import { hikkaIcon } from "../components/hikka-icon.js";
import { showToast } from "../components/toast.js";

export function mountProfileEditView(container) {
  let disposed = false;
  let loading = true;
  let loadError = "";
  let profileData = null;
  let activeAnchorId = "edit-basic";
  let anchorObserver = null;
  let handledInitialHash = false;
  let avatarBlobUrl = null;
  let coverBlobUrl = null;

  const revokePreviewBlobs = () => {
    if (avatarBlobUrl) {
      URL.revokeObjectURL(avatarBlobUrl);
      avatarBlobUrl = null;
    }
    if (coverBlobUrl) {
      URL.revokeObjectURL(coverBlobUrl);
      coverBlobUrl = null;
    }
  };

  const disconnectAnchorObserver = () => {
    if (anchorObserver) {
      anchorObserver.disconnect();
      anchorObserver = null;
    }
  };

  const loadProfile = async () => {
    const sessionUser = store.session.user;
    if (!sessionUser) {
      loading = false;
      profileData = null;
      loadError = "";
      render();
      return;
    }
    loading = true;
    loadError = "";
    render();
    try {
      const data = await apiRequest(`/api/users/${encodeURIComponent(sessionUser.username)}`);
      if (disposed) return;
      profileData = data;
      loading = false;
      render();
    } catch (err) {
      if (disposed) return;
      loading = false;
      loadError = err.message || "Не вдалося завантажити дані профілю";
      render();
    }
  };

  const render = () => {
    disconnectAnchorObserver();
    revokePreviewBlobs();

    const sessionUser = store.session.user;
    if (!sessionUser) {
      container.replaceChildren(
        h(
          "div",
          { class: "settings-stack" },
          h(
            "section",
            { class: "card empty", style: { padding: "48px 20px" } },
            icon("person"),
            h("h2", null, "Увійдіть, щоб редагувати профіль"),
            h("p", { class: "muted" }, "Редагування профілю доступне лише авторизованим учасникам."),
            h(
              "button",
              {
                type: "button",
                class: "btn accent",
                onclick: () => openAuthDialog({ initialTab: "login", reason: "Увійдіть для редагування профілю" }),
              },
              "Увійти / Реєстрація",
            ),
          ),
        ),
      );
      return;
    }

    if (loading) {
      container.replaceChildren(
        h(
          "div",
          { class: "settings-stack" },
          h(
            "section",
            { class: "card empty", style: { padding: "48px 20px" } },
            icon("person"),
            h("p", { class: "muted" }, "Завантаження профілю…"),
          ),
        ),
      );
      return;
    }

    if (loadError || !profileData?.user) {
      container.replaceChildren(
        h(
          "div",
          { class: "settings-stack" },
          h(
            "section",
            { class: "card empty", style: { padding: "48px 20px" } },
            icon("person"),
            h("p", null, loadError || "Не вдалося завантажити профіль"),
            h(
              "div",
              { class: "inline-row", style: { justifyContent: "center" } },
              h("button", { type: "button", class: "btn", onclick: () => navigate("/profile") }, "До профілю"),
              h("button", { type: "button", class: "btn accent", onclick: loadProfile }, "Спробувати ще раз"),
            ),
          ),
        ),
      );
      return;
    }

    const user = profileData.user;
    const favorites = profileData.favorites || [];
    const pinnedTrack = profileData.pinnedTrack || null;
    const blossomRank = getBlossomRankFromUser(sessionUser.id === user.id ? sessionUser : user);
    const canBlossom1 = blossomRank >= 1;

    let chosenSource = user.hasHikka ? user.nickSource || "custom" : "custom";
    let chosenGender = user.gender || "";
    let chosenCoverLayout = user.coverLayout === "classic" ? "classic" : "tall";
    let chosenCoverPreset = sessionUser.savedCoverPreset ?? user.coverPreset ?? "";
    let clearAvatarFlag = false;
    let clearCoverFlag = false;
    let avatarPreviewSrc = user.avatar || "";
    let coverPreviewSrc = user.cover || "";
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

    const favAnimesMap = new Map();
    for (const tr of favorites) {
      if (!tr?.animeId) continue;
      const prev = favAnimesMap.get(tr.animeId);
      if (prev) prev.tracksCount += 1;
      else {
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
      placeholder: "Ваш нікнейм (2–30 символів)",
    });
    const bioCounter = h("span", { class: "muted num" }, `${(user.bio || "").length} / 160`);
    const bioInput = h("textarea", {
      class: "textbox",
      rows: 3,
      maxlength: 160,
      placeholder: "Коротко про себе або музичні вподобання…",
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
      class: "profile-edit-file-input",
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
        renderLivePreview();
      },
    });
    const coverFileInput = h("input", {
      type: "file",
      accept: "image/*",
      class: "profile-edit-file-input",
      onchange: () => {
        const f = coverFileInput.files?.[0];
        if (f) {
          if (coverBlobUrl) URL.revokeObjectURL(coverBlobUrl);
          coverBlobUrl = URL.createObjectURL(f);
          clearCoverFlag = false;
          coverPreviewSrc = coverBlobUrl;
          renderLivePreview();
        }
      },
    });

    // Social links
    const curLinks = user.socialLinks || {};
    const tgInput = h("input", { type: "text", class: "textbox", value: curLinks.telegram || "", placeholder: "@username або https://t.me/..." });
    const dcInput = h("input", { type: "text", class: "textbox", value: curLinks.discord || "", placeholder: "discord_nick або посилання" });
    const alInput = h("input", { type: "text", class: "textbox", value: curLinks.anilist || "", placeholder: "AniList нік або URL" });
    const malInput = h("input", { type: "text", class: "textbox", value: curLinks.mal || "", placeholder: "MyAnimeList нік або URL" });

    // Privacy & Wall state
    const savedPriv = sessionUser.savedPrivacy || user.privacy || {};
    let wallEnabled = user.wallEnabled !== false;
    let hidePresence = Boolean(savedPriv.hidePresence);
    let hideHistory = Boolean(savedPriv.hideHistory);
    let hideFavorites = Boolean(savedPriv.hideFavorites);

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

    // Live Preview
    const previewHost = h("div", { class: "profile-edit-preview-host" });
    const renderLivePreview = () => {
      const previewUser = {
        ...user,
        username: (chosenSource === "custom" ? nickInput.value.trim() : user.hikkaUsername) || user.username,
        avatar: clearAvatarFlag ? null : avatarPreviewSrc || null,
        gender: chosenGender || null,
      };
      const art = createBannerArtEl({
        cover: clearCoverFlag ? null : coverPreviewSrc || null,
        coverPreset: chosenCoverPreset || null,
      });
      const scopeStyle = chosenHue !== "" && canBlossom1 ? { "--profile-hue": chosenHue } : undefined;
      previewHost.replaceChildren(
        h(
          "div",
          {
            class: `profile-edit-preview profile-edit-page-preview profile-scope${chosenHue !== "" && canBlossom1 ? " has-profile-hue" : ""}`,
            style: scopeStyle,
          },
          h("div", { class: "profile-edit-preview-cover" }, art, h("div", { class: "profile-edit-preview-scrim" })),
          h(
            "div",
            { class: "profile-edit-preview-body" },
            createProfileAvatarEl(previewUser, { size: "sm", showGender: true }),
            h(
              "div",
              { class: "profile-edit-preview-meta" },
              h("strong", null, previewUser.username),
              h("span", null, chosenCoverLayout === "tall" ? "Високий банер (до опису)" : "Класичний банер"),
            ),
          ),
        ),
      );
    };
    nickInput.addEventListener("input", renderLivePreview);

    // Nick source controls
    const nickRowWrap = h(
      "div",
      { class: "setting" },
      icon("edit"),
      h(
        "div",
        { class: "setting-text" },
        h("strong", null, "Власний нікнейм"),
        h("small", null, "Відображається в етері, чаті, черзі та на вашій сторінці (2–30 символів)"),
      ),
      h("div", { class: "setting-control profile-edit-wide-ctl" }, nickInput),
    );
    const hikkaSrcBtn = h("button", { type: "button", role: "radio" }, `Hikka (@${user.hikkaUsername || ""})`);
    const customSrcBtn = h("button", { type: "button", role: "radio" }, "Власний нік");
    const syncNickField = () => {
      hikkaSrcBtn.setAttribute("aria-checked", String(chosenSource === "hikka"));
      customSrcBtn.setAttribute("aria-checked", String(chosenSource === "custom"));
      nickRowWrap.hidden = Boolean(user.hasHikka && chosenSource === "hikka");
      nickInput.required = !nickRowWrap.hidden;
      renderLivePreview();
    };
    hikkaSrcBtn.addEventListener("click", () => {
      chosenSource = "hikka";
      syncNickField();
    });
    customSrcBtn.addEventListener("click", () => {
      chosenSource = "custom";
      syncNickField();
    });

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
    const layoutOpts = [
      { id: "tall", label: "Високий (до опису)" },
      { id: "classic", label: "Класичний" },
    ];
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

    // Banner Presets Grid
    const presetGridHost = h("div", { class: "profile-preset-grid" });
    const renderPresetGrid = () => {
      const defaultBtn = h(
        "button",
        {
          type: "button",
          class: `profile-preset-chip${!chosenCoverPreset ? " is-selected" : ""}`,
          onclick: () => {
            chosenCoverPreset = "";
            renderPresetGrid();
            renderLivePreview();
          },
        },
        h("span", { class: "profile-preset-thumb is-default" }),
        h("span", { class: "profile-preset-name" }, "Стандартний"),
      );

      const presetBtns = PROFILE_BANNER_PRESETS.map((p) => {
        const unlocked = blossomRank >= p.minTierRank;
        const selected = chosenCoverPreset === p.id;
        const art = createBannerArtEl({ coverPreset: p.id });
        return h(
          "button",
          {
            type: "button",
            class: `profile-preset-chip${selected ? " is-selected" : ""}${!unlocked ? " is-locked" : ""}`,
            title: unlocked ? p.label : `Потрібен Blossom ${p.tierName}`,
            onclick: () => {
              if (!unlocked) {
                showToast(`Цей банер доступний із рівня Blossom ${p.tierName}`, "info");
                return;
              }
              chosenCoverPreset = p.id;
              clearCoverFlag = true;
              coverPreviewSrc = "";
              coverUrlInput.value = "";
              renderPresetGrid();
              renderLivePreview();
            },
          },
          h(
            "span",
            { class: "profile-preset-thumb" },
            art,
            !unlocked ? h("span", { class: "profile-preset-lock" }, tierIcon(p.tierId, "sm"), p.tierName) : null,
          ),
          h("span", { class: "profile-preset-name" }, p.label),
        );
      });

      presetGridHost.replaceChildren(defaultBtn, ...presetBtns);
    };
    renderPresetGrid();

    // Accent Hue Picker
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

    // Pinned Track Picker (fixed: never passes null to replaceChildren!)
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
          h("p", { class: "muted", style: { fontSize: "0.84rem", margin: 0 } }, "Додайте треки в «Обране», щоб обирати їхні тайтли на вітрину (до 3)."),
        );
        return;
      }
      showcaseHost.replaceChildren(
        h("div", { class: "muted", style: { fontSize: "0.78rem", marginBottom: "8px" } }, `Обрано на вітрину: ${chosenShowcaseIds.size} / 3 (лише аніме з вашого «Обраного»)`),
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
                  if (selected) chosenShowcaseIds.delete(an.animeId);
                  else {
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

    // Helper for fluent toggle switch rows
    const makeSwitchRow = ({ title, desc, checked, disabled = false, badge = null, onToggle }) => {
      let state = Boolean(checked);
      const sw = h("button", {
        type: "button",
        role: "switch",
        "aria-checked": String(state),
        "aria-label": title,
        class: "toggle-switch",
        disabled,
        onclick: () => {
          state = !state;
          sw.setAttribute("aria-checked", String(state));
          onToggle(state);
        },
      });
      return h(
        "div",
        { class: `notif-kind-row${disabled ? " is-disabled" : ""}` },
        h(
          "div",
          { class: "notif-kind-text" },
          h("div", { class: "profile-edit-row-title" }, h("strong", null, title), badge),
          h("small", null, desc),
        ),
        sw,
      );
    };

    syncNickField();

    // Save handler
    let saving = false;
    const saveBtns = [];
    const setSaving = (next) => {
      saving = next;
      for (const b of saveBtns) {
        b.disabled = next;
        b.textContent = next ? "Збереження…" : "Зберегти зміни";
      }
    };

    const save = async (e) => {
      e?.preventDefault();
      if (saving) return;
      setSaving(true);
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
          hidePresence: Boolean(hidePresence),
          hideHistory: Boolean(hideHistory),
          hideFavorites: Boolean(hideFavorites),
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
          fd.append("socialLinks", JSON.stringify(socialLinksObj));
          fd.append("pinnedTrackId", chosenPinnedTrack?.id || "");
          fd.append("showcaseAnimeIds", JSON.stringify(showcaseArr));
          fd.append("wallEnabled", String(Boolean(wallEnabled)));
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
            bio: bioInput.value,
            gender: chosenGender,
            socialLinks: socialLinksObj,
            pinnedTrackId: chosenPinnedTrack?.id || "",
            showcaseAnimeIds: showcaseArr,
            wallEnabled: Boolean(wallEnabled),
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

        invalidateHovercardCache(user.username);
        await fetchSession();
        const nextUsername = res?.user?.username || store.session.user?.username || user.username;
        invalidateHovercardCache(nextUsername);
        showToast("Профіль оновлено!", "ok");
        navigate(profileRoute(nextUsername));
      } catch (err) {
        showToast(err.message || "Не вдалося зберегти профіль", "err");
        setSaving(false);
      }
    };

    const topSaveBtn = h("button", { type: "button", class: "btn accent", onclick: save }, "Зберегти зміни");
    const bottomSaveBtn = h("button", { type: "submit", class: "btn accent" }, "Зберегти зміни");
    saveBtns.push(topSaveBtn, bottomSaveBtn);

    // Anchor Nav
    const anchorDefs = [
      { id: "edit-basic", label: "Профіль і біо", iconEl: icon("person", "sm") },
      { id: "edit-appearance", label: "Аватар і банер", iconEl: icon("dark", "sm") },
      { id: "edit-showcase", label: "Візитівка і вітрина", iconEl: icon("star", "sm") },
      { id: "edit-socials", label: "Соцмережі", iconEl: icon("globe", "sm") },
      { id: "edit-privacy", label: "Приватність і вхід", iconEl: icon("lock", "sm") },
    ];
    if (!anchorDefs.some((a) => a.id === activeAnchorId)) activeAnchorId = anchorDefs[0].id;

    const anchorLinkMap = new Map();
    const syncActiveAnchor = (nextId, { scrollPill = false } = {}) => {
      if (!nextId || !anchorLinkMap.has(nextId)) return;
      activeAnchorId = nextId;
      anchorLinkMap.forEach((linkEl, id) => {
        const active = id === nextId;
        linkEl.classList.toggle("is-active", active);
        linkEl.setAttribute("aria-current", active ? "true" : "false");
        if (active && scrollPill) linkEl.scrollIntoView({ block: "nearest", inline: "nearest" });
      });
    };

    const scrollToSection = (id, { updateHash = true } = {}) => {
      const target = container.querySelector(`#${id}`);
      if (!target) return;
      syncActiveAnchor(id, { scrollPill: true });
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
      if (updateHash && window.location.hash !== `#${id}`) {
        try {
          window.history.replaceState(null, "", `#${id}`);
        } catch {}
      }
    };

    const anchorNav = h(
      "nav",
      { class: "settings-anchor-nav", "aria-label": "Розділи редагування профілю" },
      ...anchorDefs.map((item) => {
        const link = h(
          "a",
          {
            href: `#${item.id}`,
            class: `settings-anchor-link${item.id === activeAnchorId ? " is-active" : ""}`,
            "aria-current": item.id === activeAnchorId ? "true" : "false",
            onclick: (e) => {
              e.preventDefault();
              scrollToSection(item.id);
            },
          },
          item.iconEl,
          h("span", null, item.label),
        );
        anchorLinkMap.set(item.id, link);
        return link;
      }),
    );

    const form = h(
      "form",
      { class: "settings-stack profile-edit-page-form", onsubmit: save },

      // Section 1: Basic & Bio
      h(
        "section",
        { id: "edit-basic", class: "settings-group" },
        h("h2", null, "Профіль і біо"),
        h(
          "div",
          { class: "card" },
          h("div", { class: "profile-edit-block" }, previewHost),
          user.hasHikka
            ? h(
                "div",
                { class: "setting" },
                icon("person"),
                h(
                  "div",
                  { class: "setting-text" },
                  h("strong", null, "Джерело нікнейму"),
                  h("small", null, "Показувати ваш нік із Hikka чи власний нікнейм"),
                ),
                h("div", { class: "setting-control" }, h("div", { class: "segmented", role: "radiogroup" }, hikkaSrcBtn, customSrcBtn)),
              )
            : null,
          nickRowWrap,
          h(
            "div",
            { class: "setting" },
            icon("person"),
            h(
              "div",
              { class: "setting-text" },
              h("strong", null, "Стать"),
              h("small", null, "Використовується для відмінювання статусу «був / була» у профілі"),
            ),
            h("div", { class: "setting-control" }, h("div", { class: "segmented", role: "radiogroup" }, ...genderBtns)),
          ),
          h(
            "div",
            { class: "profile-edit-block profile-edit-divider" },
            h("div", { class: "field-label-row" }, h("strong", { class: "profile-edit-sublabel" }, "Про себе (біо)"), bioCounter),
            bioInput,
          ),
        ),
      ),

      // Section 2: Avatar, Banner & Color
      h(
        "section",
        { id: "edit-appearance", class: "settings-group" },
        h("h2", null, "Аватар, банер і колір"),
        h(
          "div",
          { class: "card" },
          h(
            "div",
            { class: "profile-edit-block" },
            h("strong", { class: "profile-edit-sublabel" }, "Аватар (URL або файл)"),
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
            { class: "setting" },
            icon("dark"),
            h(
              "div",
              { class: "setting-text" },
              h("strong", null, "Висота банера у шапці"),
              h("small", null, "Високий банер заповнює шапку профілю до опису, класичний — компактна смуга зверху"),
            ),
            h("div", { class: "setting-control" }, h("div", { class: "segmented", role: "radiogroup" }, ...layoutBtns)),
          ),
          h(
            "div",
            { class: "profile-edit-block profile-edit-divider" },
            h("strong", { class: "profile-edit-sublabel" }, "Художні банери (по рівнях Blossom)"),
            presetGridHost,
          ),
          h(
            "div",
            { class: "profile-edit-block profile-edit-divider" },
            h("strong", { class: "profile-edit-sublabel" }, "Або власний банер (URL / файл)"),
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
            { class: "profile-edit-block profile-edit-divider" },
            h(
              "div",
              { class: "field-label-row" },
              h("strong", { class: "profile-edit-sublabel" }, "Персональний колір профілю"),
              !canBlossom1 ? h("span", { class: "badge" }, tierIcon("sakura", "sm"), "Потрібен Blossom Sakura") : null,
            ),
            hueHost,
          ),
        ),
      ),

      // Section 3: Pinned Track & Showcase
      h(
        "section",
        { id: "edit-showcase", class: "settings-group" },
        h("h2", null, "Візитівка і вітрина"),
        h(
          "div",
          { class: "card" },
          h(
            "div",
            { class: "profile-edit-block" },
            h("strong", { class: "profile-edit-sublabel" }, icon("pin", "sm"), " Трек-візитівка"),
            h("small", { class: "muted" }, "Обраний трек закріплюється у шапці вашого профілю та картці-прев'ю"),
            pinnedHost,
          ),
          h(
            "div",
            { class: "profile-edit-block profile-edit-divider" },
            h("strong", { class: "profile-edit-sublabel" }, icon("star", "sm"), " Вітрина улюблених тайтлів (до 3)"),
            showcaseHost,
          ),
        ),
      ),

      // Section 4: Socials & Hikka
      h(
        "section",
        { id: "edit-socials", class: "settings-group" },
        h("h2", null, "Соцмережі та Hikka"),
        h(
          "div",
          { class: "card" },
          h(
            "div",
            { class: "profile-edit-block" },
            h(
              "div",
              { class: "profile-social-inputs-grid" },
              h("div", { class: "field" }, h("label", null, "Telegram"), tgInput),
              h("div", { class: "field" }, h("label", null, "Discord"), dcInput),
              h("div", { class: "field" }, h("label", null, "AniList"), alInput),
              h("div", { class: "field" }, h("label", null, "MyAnimeList"), malInput),
            ),
          ),
          h(
            "div",
            { class: "setting" },
            hikkaIcon("sm"),
            h(
              "div",
              { class: "setting-text" },
              h("strong", null, "Інтеграція Hikka"),
              h(
                "small",
                null,
                user.hasHikka
                  ? `Прив'язано акаунт @${user.hikkaUsername}`
                  : "Прив'яжіть Hikka для синхронізації списку перегляду та входу в один клік",
              ),
            ),
            h(
              "div",
              { class: "setting-control" },
              user.hasHikka
                ? user.hasPassword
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
                            loadProfile();
                          } catch (err) {
                            showToast(err.message || "Не вдалося відв'язати Hikka", "err");
                          }
                        },
                      },
                      "Відв'язати",
                    )
                  : h("span", { class: "badge" }, `Прив'язано`)
                : h(
                    "button",
                    { type: "button", class: "btn sm", onclick: () => startHikkaOAuthRedirect() },
                    hikkaIcon("sm"),
                    "Прив'язати Hikka",
                  ),
            ),
          ),
        ),
      ),

      // Section 5: Privacy & Security
      h(
        "section",
        { id: "edit-privacy", class: "settings-group" },
        h("h2", null, "Приватність і безпека"),
        h(
          "div",
          { class: "card" },
          h(
            "div",
            { class: "profile-edit-switches" },
            makeSwitchRow({
              title: "Стіна профілю",
              desc: "Дозволити іншим учасникам залишати дописи на стіні вашого профілю",
              checked: wallEnabled,
              onToggle: (v) => { wallEnabled = v; },
            }),
            makeSwitchRow({
              title: "Приховати статус «Онлайн / Слухає»",
              desc: "Інші учасники не бачитимуть вашу присутність та поточний статус прослуховування",
              checked: hidePresence,
              disabled: !canBlossom1,
              badge: !canBlossom1 ? h("span", { class: "badge" }, tierIcon("sakura", "sm"), "Blossom Sakura") : null,
              onToggle: (v) => { hidePresence = v; },
            }),
            makeSwitchRow({
              title: "Приховати історію замовлень",
              desc: "Приховати історію ваших замовлень у профілі від інших учасників",
              checked: hideHistory,
              disabled: !canBlossom1,
              badge: !canBlossom1 ? h("span", { class: "badge" }, tierIcon("sakura", "sm"), "Blossom Sakura") : null,
              onToggle: (v) => { hideHistory = v; },
            }),
            makeSwitchRow({
              title: "Приховати вкладку «Обране»",
              desc: "Список ваших обраних треків буде видимий лише вам",
              checked: hideFavorites,
              disabled: !canBlossom1,
              badge: !canBlossom1 ? h("span", { class: "badge" }, tierIcon("sakura", "sm"), "Blossom Sakura") : null,
              onToggle: (v) => { hideFavorites = v; },
            }),
          ),
          h(
            "div",
            { class: "profile-edit-block profile-edit-divider" },
            h("strong", { class: "profile-edit-sublabel" }, "Вхід за паролем"),
            h(
              "div",
              { class: "profile-social-inputs-grid" },
              h("div", { class: "field" }, h("label", null, user.hasPassword ? "Логін для входу" : "Логін (для входу за паролем)"), loginInput),
              user.hasPassword
                ? h("div", { class: "field" }, h("label", null, "Поточний пароль (лише для зміни)"), curPassInput)
                : null,
              h(
                "div",
                { class: "field" },
                h("label", null, user.hasPassword ? "Новий пароль (необов'язково)" : "Створити пароль (необов'язково)"),
                newPassInput,
              ),
            ),
          ),
        ),
      ),

      // Bottom Save Bar
      h(
        "div",
        { class: "profile-edit-savebar" },
        h(
          "button",
          { type: "button", class: "btn", onclick: () => navigate(profileRoute(user.username)) },
          t.common.cancel,
        ),
        bottomSaveBtn,
      ),
    );

    container.replaceChildren(
      h(
        "header",
        { class: "page-head settings-page-head profile-edit-page-head" },
        h(
          "div",
          { class: "grow" },
          h(
            "button",
            {
              type: "button",
              class: "btn subtle sm profile-edit-back-btn",
              onclick: () => navigate(profileRoute(user.username)),
            },
            "← До профілю",
          ),
          h("h1", null, "Редагування профілю"),
          h("p", null, "Зміни одразу відобразяться на вашій сторінці, у чаті та черзі"),
        ),
        topSaveBtn,
      ),
      anchorNav,
      form,
    );

    if (typeof IntersectionObserver !== "undefined") {
      const frameEl = document.getElementById("frame");
      anchorObserver = new IntersectionObserver(
        (entries) => {
          const visible = entries
            .filter((entry) => entry.isIntersecting)
            .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
          if (visible.length && visible[0].target.id) {
            syncActiveAnchor(visible[0].target.id);
          }
        },
        {
          root: frameEl || null,
          rootMargin: "-14% 0px -70% 0px",
          threshold: 0,
        },
      );
      for (const item of anchorDefs) {
        const sec = container.querySelector(`#${item.id}`);
        if (sec) anchorObserver.observe(sec);
      }
    }

    if (!handledInitialHash) {
      handledInitialHash = true;
      const hashId = window.location.hash ? window.location.hash.slice(1) : "";
      if (hashId && anchorLinkMap.has(hashId)) {
        requestAnimationFrame(() => scrollToSection(hashId, { updateHash: false }));
      }
    }
  };

  const unsubSession = subscribe("session", () => {
    if (!store.session.user) render();
  });

  loadProfile();

  return () => {
    disposed = true;
    disconnectAnchorObserver();
    revokePreviewBlobs();
    unsubSession();
  };
}
