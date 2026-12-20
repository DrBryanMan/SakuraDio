/** Participant Auth Dialog (Login / Register / Hikka OAuth), Favorite Heart Button, and Clickable @User links. */

import { h, icon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { isArtistFavorited, isTrackFavorited, store } from "../core/store.js";
import {
  fetchHikkaOAuthConfig,
  loginAccount,
  registerUser,
  toggleFavoriteArtistApi,
  toggleFavoriteTrackApi,
} from "../core/api.js";
import { navigate, profileRoute } from "../core/router.js";
import { openFluentDialog } from "./dialog.js";
import { showToast } from "./toast.js";
import { hikkaIcon } from "./hikka-icon.js";
import { cancelPendingHikkaFavoriteCheck, handleTrackFavoritedHikka } from "./hikka-watchlist-dialog.js";

const HIKKA_RETURN_ROUTE_KEY = "sakuradio:hikka-return-route";

export async function startHikkaOAuthRedirect({ returnRoute = null } = {}) {
  try {
    const cfg = await fetchHikkaOAuthConfig();
    if (!cfg?.enabled || !cfg?.authorizeUrl) {
      showToast(
        "Вхід через Hikka ще не налаштовано на сервері (потрібні HIKKA_CLIENT_REFERENCE і HIKKA_CLIENT_SECRET у .env).",
        "info",
        4800,
      );
      return;
    }
    try {
      if (returnRoute && typeof returnRoute === "string" && returnRoute.startsWith("/")) {
        sessionStorage.setItem(HIKKA_RETURN_ROUTE_KEY, returnRoute);
      } else {
        sessionStorage.removeItem(HIKKA_RETURN_ROUTE_KEY);
      }
    } catch {}
    window.location.assign(cfg.authorizeUrl);
  } catch (err) {
    showToast(err.message || "Не вдалося відкрити авторизацію Hikka", "err");
  }
}

export function openAuthDialog({ initialTab = "login", reason = "", onSuccess = null } = {}) {
  let tab = initialTab === "register" ? "register" : "login";
  let submitting = false;

  const userInput = h("input", {
    type: "text",
    class: "textbox",
    required: true,
    minlength: 2,
    maxlength: 30,
    autocomplete: "username",
    placeholder: "Ваш нікнейм (2–30 символів)",
    autofocus: true,
  });

  const passInput = h("input", {
    type: "password",
    class: "textbox",
    required: true,
    minlength: 6,
    maxlength: 128,
    autocomplete: "current-password",
    placeholder: "Пароль (мін. 6 символів)",
  });

  const passConfirmInput = h("input", {
    type: "password",
    class: "textbox",
    maxlength: 128,
    autocomplete: "new-password",
    placeholder: "Повторіть пароль",
  });

  const confirmField = h("div", { class: "field" }, h("label", { class: "req" }, "Підтвердження пароля"), passConfirmInput);
  const referralInput = h("input", { type: "text", class: "textbox", maxlength: 24, value: localStorage.getItem("sakuradio:referral-code") || "", placeholder: "Необов'язково" });
  const referralField = h("div", { class: "field" }, h("label", null, "Реферальний код"), referralInput);

  const loginTabBtn = h("button", { type: "button", role: "tab" }, "Увійти");
  const regTabBtn = h("button", { type: "button", role: "tab" }, "Реєстрація");
  const submitBtn = h("button", { type: "button", class: "btn accent" }, "Увійти");

  const syncMode = () => {
    const isReg = tab === "register";
    loginTabBtn.setAttribute("aria-selected", String(!isReg));
    regTabBtn.setAttribute("aria-selected", String(isReg));
    confirmField.hidden = !isReg;
    referralField.hidden = !isReg;
    passConfirmInput.required = isReg;
    passInput.setAttribute("autocomplete", isReg ? "new-password" : "current-password");
    submitBtn.textContent = isReg ? "Створити профіль" : "Увійти";
  };

  loginTabBtn.addEventListener("click", () => {
    tab = "login";
    syncMode();
  });
  regTabBtn.addEventListener("click", () => {
    tab = "register";
    syncMode();
  });

  let dlg;
  const doSubmit = async (e) => {
    e?.preventDefault();
    if (submitting) return;
    const username = userInput.value.trim();
    const password = passInput.value;
    if (!username) {
      showToast("Вкажіть нікнейм", "err");
      userInput.focus();
      return;
    }
    if (!password) {
      showToast("Вкажіть пароль", "err");
      passInput.focus();
      return;
    }
    if (tab === "register") {
      if (password.length < 6) {
        showToast("Пароль має містити щонайменше 6 символів", "err");
        return;
      }
      if (password !== passConfirmInput.value) {
        showToast("Паролі не збігаються", "err");
        return;
      }
    }

    submitting = true;
    submitBtn.disabled = true;
    try {
      let data;
      if (tab === "register") {
        data = await registerUser({ username, password, referralCode: referralInput.value.trim() || null });
        localStorage.removeItem("sakuradio:referral-code");
        showToast(`Ласкаво просимо, ${data.user?.username || username}!`, "ok");
      } else {
        data = await loginAccount({ username, password, token: password });
        showToast(
          data.user ? `Ви увійшли як ${data.user.username}` : "Вхід адміністратора виконано!",
          "ok",
        );
      }
      dlg.close("authed");
      if (typeof onSuccess === "function") onSuccess(data);
    } catch (err) {
      showToast(err.message || "Помилка авторизації", "err");
    } finally {
      submitting = false;
      submitBtn.disabled = false;
    }
  };

  submitBtn.addEventListener("click", doSubmit);
  syncMode();

  const form = h(
    "form",
    { style: { display: "grid", gap: "12px" }, onsubmit: doSubmit },
    h("div", { class: "field" }, h("label", { class: "req" }, "Нікнейм"), userInput),
    h("div", { class: "field" }, h("label", { class: "req" }, "Пароль"), passInput),
    confirmField,
    referralField,
  );

  const hikkaBtn = h(
    "button",
    {
      type: "button",
      class: "btn hikka-oauth-btn",
      onclick: () => startHikkaOAuthRedirect(),
    },
    hikkaIcon("sm"),
    "Увійти через Hikka",
    !store.session.hikkaOAuthEnabled ? h("span", { class: "badge" }, "Потрібен .env") : null,
  );

  dlg = openFluentDialog({
    title: "Профіль учасника",
    subtitle: reason || "Зберігайте обрані треки, історію замовлень, власний аватар і закріплений нікнейм",
    body: [
      h("div", { class: "segmented", role: "tablist", style: { justifySelf: "start" } }, loginTabBtn, regTabBtn),
      form,
      h("div", { class: "auth-divider" }, h("span", null, "або")),
      hikkaBtn,
    ],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      submitBtn,
    ],
  });
}

/**
 * Reusable Favorite (Heart) button for tracks.
 * Participants toggle favorites in DB; guests see a dimmed heart prompting login/registration.
 */
export function createFavoriteButton(track, { size = "sm", withLabel = false, subtle = !withLabel } = {}) {
  const isParticipant = Boolean(store.session.user);
  const fav = isParticipant && isTrackFavorited(track?.id);

  const cls = [
    "btn",
    subtle ? "subtle" : "",
    withLabel ? "" : "icon-only",
    size === "sm" ? "sm" : "",
    "fav-btn",
    fav ? "is-fav" : "",
    !isParticipant ? "is-guest" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return h(
    "button",
    {
      type: "button",
      class: cls,
      "aria-pressed": String(fav),
      "aria-label": fav ? "Прибрати з обраного" : "Додати в обране",
      title: !isParticipant
        ? "Увійдіть, щоб додавати треки в «Обране»"
        : fav
        ? "Прибрати з обраного"
        : "Додати в обране",
      onclick: async (e) => {
        e.stopPropagation();
        if (!track?.id) return;
        if (!store.session.user) {
          openAuthDialog({
            initialTab: "login",
            reason: "Увійдіть або створіть профіль учасника, щоб додавати треки в «Обране».",
          });
          return;
        }
        try {
          const added = await toggleFavoriteTrackApi(track.id);
          if (added) {
            void handleTrackFavoritedHikka(track);
          } else {
            cancelPendingHikkaFavoriteCheck(track.id);
            showToast("Прибрано з «Обраного»", "info");
          }
        } catch (err) {
          showToast(err.message || "Не вдалося оновити «Обране»", "err");
        }
      },
    },
    icon(fav ? "heartFilled" : "heart", size === "sm" ? "sm" : ""),
    withLabel ? (fav ? "В обраному" : "В обране") : null,
  );
}

/**
 * Reusable Favorite (Heart) button for artist pages & catalog cards.
 */
export function createFavoriteArtistButton(artist, { size = "sm", withLabel = false, subtle = !withLabel } = {}) {
  const isParticipant = Boolean(store.session.user);
  const fav = isParticipant && isArtistFavorited(artist?.id);

  const cls = [
    "btn",
    subtle ? "subtle" : "",
    withLabel ? "" : "icon-only",
    size === "sm" ? "sm" : "",
    "fav-btn",
    fav ? "is-fav" : "",
    !isParticipant ? "is-guest" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return h(
    "button",
    {
      type: "button",
      class: cls,
      "aria-pressed": String(fav),
      "aria-label": fav ? "Прибрати виконавця з обраного" : "Додати виконавця в обране",
      title: !isParticipant
        ? "Увійдіть, щоб додавати виконавців в «Обране»"
        : fav
        ? "Прибрати виконавця з обраного"
        : "Додати виконавця в обране",
      onclick: async (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (!artist?.id) return;
        if (!store.session.user) {
          openAuthDialog({
            initialTab: "login",
            reason: "Увійдіть або створіть профіль учасника, щоб додавати виконавців в «Обране».",
          });
          return;
        }
        try {
          const added = await toggleFavoriteArtistApi(artist.id);
          const name = artist.alias || artist.name || "Виконавця";
          showToast(added ? `${name} додано в «Обране»` : `${name} прибрано з «Обраного»`, added ? "ok" : "info");
        } catch (err) {
          showToast(err.message || "Не вдалося оновити «Обране»", "err");
        }
      },
    },
    icon(fav ? "heartFilled" : "heart", size === "sm" ? "sm" : ""),
    withLabel ? (fav ? "В обраному" : "В обране") : null,
  );
}

/** Render a clickable @username link for registered participants, or plain @nick text for guests. */
export function createUserMentionEl(nick, username = null) {
  const label = `@${username || nick || t.common.anonymous}`;
  if (!username) {
    return h("span", { class: "user-mention-guest" }, label);
  }
  return h(
    "a",
    {
      href: profileRoute(username),
      class: "user-mention-link",
      title: `Відкрити профіль ${username}`,
      onclick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        navigate(profileRoute(username));
      },
    },
    label,
  );
}
