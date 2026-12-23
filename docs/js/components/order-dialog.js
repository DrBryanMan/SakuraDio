/** Track order with dedication dialog, quick order logic, and nickname dialog (PROMPT.md 6.5). */

import { h, icon, tierIcon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { fetchSession, updateGuestNick } from "../core/api.js";
import { formatGuestCooldownRemaining, isAnonymousNick } from "../core/chat-logic.js";
import { getDisplayNick, getServerNowMs, store } from "../core/store.js";
import { getTrackAvailability } from "../core/catalog-logic.js";
import { wsPrepareOrder, wsRequestTrack } from "../core/ws.js";
import { resolveBlossomVote } from "../core/vote-preference.js";
import { showToast } from "./toast.js";
import { openFluentDialog } from "./dialog.js";
import { openAuthDialog } from "./auth-dialog.js";

const ORDER_CONFIRM_GUARD_MS = 350;
let orderDialogBusy = false;

export function isOrderConfirmGuarded(openedAtMs, nowMs = performance.now(), guardMs = ORDER_CONFIRM_GUARD_MS) {
  return Number.isFinite(openedAtMs) && nowMs - openedAtMs < guardMs;
}

function needsVoteNick() {
  return !store.session.user && isAnonymousNick(store.nick);
}

export function queuedTrackHint() {
  return needsVoteNick() ? t.availability.errQueuedGuest : t.availability.errQueued;
}

export function checkCanOrderOrToast(track) {
  const avail = getTrackAvailability(track, store.radio, getServerNowMs());
  if (avail.canOrder) return true;
  if (avail.status === "nightBlocked") {
    showToast(avail.nightMessage || "Люди вже сплять — розбудиш! Обери щось спокійніше.", "info", 5200);
    return false;
  }
  const errMap = {
    playing: t.availability.errPlaying,
    queued: queuedTrackHint(),
    cooldown: t.availability.errCooldown,
    animeCooldown: t.availability.errAnimeCooldown,
    busy: t.availability.errBusy,
    unavailable: t.availability.errUnavailable,
  };
  showToast(errMap[avail.status] || t.availability.errUnavailable, "err");
  return false;
}

export async function chooseQueueVote(track, { support = false, regularOnly = false } = {}) {
  if (orderDialogBusy) return;
  orderDialogBusy = true;
  try {
    if (!support && store.session.user) wsPrepareOrder(track.id);
    if (!regularOnly && store.session.user) await fetchSession();
    if (support && needsVoteNick()) {
      orderDialogBusy = false;
      openNickDialog({ supportTrack: track });
      return;
    }
    const nick = getDisplayNick().trim() || t.common.anonymous;
    const balance = Number(store.session.user?.blossomBalance || 0);
    const send = (blossom) => wsRequestTrack({
      trackId: track.id, queueItemId: support ? track.queueItemId : undefined, nick, blossom,
    });
    const automaticVote = regularOnly ? false : resolveBlossomVote(store.session.user);
    if (automaticVote !== null) {
      send(automaticVote);
      orderDialogBusy = false;
      return;
    }
    let dlg;
    let chosen = false;
    const openedAt = performance.now();
    const choose = (blossom) => {
      if (chosen || isOrderConfirmGuarded(openedAt)) return;
      chosen = true;
      if (send(blossom)) dlg.close("submit");
      else chosen = false;
    };
    dlg = openFluentDialog({
      title: support ? "Підтримати замовлення" : "Замовити трек",
      subtitle: track.title || "Оберіть тип голосу",
      body: [
        h("p", null, "Оберіть, яким голосом підтримати цей трек."),
        h("p", { class: "field-hint" }, `Доступно пелюсток: ${balance}. Одна пелюстка додає +99 до ваги вашого голосу.`),
      ],
      footer: [
        h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, "Скасувати"),
        h("button", { type: "button", class: "btn", onclick: () => choose(false) }, "Звичайний голос"),
        h("button", { type: "button", class: "btn accent", onclick: () => choose(true) }, tierIcon("petal", "sm"), "Голос із пелюсткою"),
      ],
      onClose: () => {
        orderDialogBusy = false;
      },
    });
  } catch (err) {
    orderDialogBusy = false;
    throw err;
  }
}

export function quickOrderTrack(track) {
  if (orderDialogBusy) return;
  if (!checkCanOrderOrToast(track)) return;
  const avail = getTrackAvailability(track, store.radio, getServerNowMs());
  const proceed = () => {
    const currentNick = getDisplayNick().trim();
    if (!currentNick || currentNick === t.common.anonymous) {
      openOrderDialog(track);
      return;
    }
    chooseQueueVote(track);
  };
  if (avail.nightWarn) {
    orderDialogBusy = true;
    const isMorning = avail.nightPhase === "transition_end";
    const openedAt = performance.now();
    let confirmed = false;
    let dlg;
    dlg = openFluentDialog({
      title: isMorning ? "Ранковий будильник?" : "Нічний етер уже почався",
      subtitle: `${track.title || ""}${track.artistDisplay ? ` — ${track.artistDisplay}` : ""}`,
      body: [
        h("div", { class: "infobar caution" }, h("div", { class: "infobar-text" }, avail.nightMessage)),
      ],
      footer: [
        h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, isMorning ? "Обрати спокійніший" : "Обрати інший"),
        h(
          "button",
          {
            type: "button",
            class: "btn accent",
            onclick: () => {
              if (confirmed || isOrderConfirmGuarded(openedAt)) return;
              confirmed = true;
              dlg.close("confirm");
            },
          },
          isMorning ? "Розбудити всіх" : "Все одно замовити",
          icon("bolt", "sm"),
        ),
      ],
      onClose: (val) => {
        orderDialogBusy = false;
        if (val === "confirm") proceed();
      },
    });
    return;
  }
  proceed();
}

export async function openOrderDialog(track) {
  if (orderDialogBusy) return;
  if (!checkCanOrderOrToast(track)) return;
  orderDialogBusy = true;
  try {
    wsPrepareOrder(track.id);
    if (store.session.user) await fetchSession();
    if (!checkCanOrderOrToast(track)) {
      orderDialogBusy = false;
      return;
    }

    const signedInUser = store.session.user;
    const nickInput = h("input", {
      type: "text",
      class: "textbox",
      value: signedInUser ? signedInUser.username : store.nick || "",
      placeholder: "Наприклад: SakuraFan",
      maxlength: 30,
      disabled: Boolean(signedInUser),
      autofocus: !signedInUser,
    });
    const targetInput = h("input", {
      type: "text",
      class: "textbox",
      placeholder: "Для кого (необов'язково)",
      maxlength: 30,
      autofocus: Boolean(signedInUser),
    });
    const msgInput = h("textarea", {
      class: "textarea",
      placeholder: "Коротке побажання або привіт (необов'язково)",
      maxlength: 80,
      rows: 2,
    });
    const blossomInput = h("input", {
      type: "checkbox",
      checked: resolveBlossomVote(signedInUser) === true,
      disabled: !signedInUser || Number(signedInUser?.blossomBalance || 0) < 1,
    });
    const blossomField = signedInUser
      ? h(
          "label",
          { class: "choice-item" },
          blossomInput,
          tierIcon("petal", "sm"),
          h("span", null, `Підсилити пелюсткою (+99). Баланс: ${signedInUser.blossomBalance || 0}`),
        )
      : null;

    let dlg;
    let submitBtn;
    let submitting = false;
    let openedAt = performance.now();

    const submit = async (e) => {
      if (e) e.preventDefault();
      if (submitting || isOrderConfirmGuarded(openedAt)) return;
      if (!checkCanOrderOrToast(track)) {
        dlg.close();
        return;
      }
      submitting = true;
      if (submitBtn) submitBtn.disabled = true;
      const rawGuestNick = nickInput.value.trim().slice(0, 30);
      let cleanNick = signedInUser ? signedInUser.username : rawGuestNick || t.common.anonymous;
      if (!signedInUser && rawGuestNick && rawGuestNick !== (store.nick || "")) {
        try {
          const res = await updateGuestNick(rawGuestNick);
          cleanNick = res?.guest?.nick || rawGuestNick;
        } catch (err) {
          showToast(err?.message || "Не вдалося оновити нік", "err");
          submitting = false;
          if (submitBtn) submitBtn.disabled = false;
          return;
        }
      }
      const sent = wsRequestTrack({
        trackId: track.id,
        nick: cleanNick,
        target: targetInput.value.trim().slice(0, 30),
        message: msgInput.value.trim().slice(0, 80),
        blossom: Boolean(blossomInput.checked),
      });
      if (sent) {
        showToast(t.radio.orderAdded(track.title), "ok");
        dlg.close("submit");
      } else {
        submitting = false;
        if (submitBtn) submitBtn.disabled = false;
      }
    };

    const avail = getTrackAvailability(track, store.radio, getServerNowMs());
    const nightWarnBanner = avail.nightWarn
      ? h("div", { class: "infobar caution" }, h("div", { class: "infobar-text" }, avail.nightMessage))
      : null;

    const form = h(
      "form",
      {
        style: { display: "grid", gap: "14px" },
        onsubmit: submit,
      },
      nightWarnBanner,
      signedInUser
        ? h("div", { class: "infobar accent" }, h("div", { class: "infobar-text" }, `Замовлення від імені учасника @${signedInUser.username}`))
        : h("div", { class: "field" }, h("label", null, "Ваш нік (до 30 символів)"), nickInput),
      h("div", { class: "field" }, h("label", null, "Для кого (посвята, до 30 символів)"), targetInput),
      h("div", { class: "field" }, h("label", null, "Побажання (до 80 символів)"), msgInput),
      blossomField,
    );

    // Enter submits inside textarea too if Shift isn't held
    msgInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        submit();
      }
    });

    submitBtn = h("button", { type: "button", class: "btn accent", onclick: submit }, t.availability.order);
    openedAt = performance.now();
    dlg = openFluentDialog({
      title: "Замовити трек",
      subtitle: `${track.title || ""}${track.artistDisplay ? ` — ${track.artistDisplay}` : ""}${track.animeTitle ? ` · ${track.animeTitle}` : ""}`,
      body: [form],
      footer: [
        h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
        submitBtn,
      ],
      onClose: () => {
        orderDialogBusy = false;
      },
    });
  } catch (err) {
    orderDialogBusy = false;
    throw err;
  }
}

export function openNickDialog({ supportTrack = null } = {}) {
  const nickInput = h("input", {
    type: "text",
    class: "textbox",
    value: supportTrack ? "" : store.nick || "",
    placeholder: supportTrack ? "Наприклад, SakuraFan" : "Анонім",
    "aria-label": "Ваш нікнейм у етері",
    maxlength: 30,
    autofocus: true,
  });

  const errorBox = h("div", { class: "infobar err", role: "alert", hidden: true });
  const cooldownText = formatGuestCooldownRemaining(store.guest?.nextNickChangeAt, getServerNowMs());
  const cooldownNote = cooldownText
    ? h(
        "div",
        { class: "infobar accent" },
        h("div", { class: "infobar-text" }, `Наступна зміна ніку буде доступна через ${cooldownText}.`),
      )
    : null;

  let dlg;
  let saving = false;
  let saveBtn;

  const submit = async (e) => {
    if (e) e.preventDefault();
    if (saving) return;
    const nick = nickInput.value.trim();
    if (supportTrack && isAnonymousNick(nick)) {
      const message = nick ? "Оберіть інший нік. Цей означає анонімного гостя." : "Вкажіть нік, щоб проголосувати.";
      errorBox.replaceChildren(h("div", { class: "infobar-text" }, message));
      errorBox.hidden = false;
      nickInput.focus();
      return;
    }
    errorBox.hidden = true;
    errorBox.replaceChildren();
    saving = true;
    if (saveBtn) saveBtn.disabled = true;
    try {
      const res = await updateGuestNick(nick);
      if (!dlg.dialog.open) return;
      const finalNick = res?.guest?.nick || store.nick || t.common.anonymous;
      if (supportTrack) {
        if (isAnonymousNick(finalNick)) throw new Error("Не вдалося зберегти нік");
        const { id, queueItemId } = supportTrack;
        if (!store.radio.queue.some(item => item.id === id && item.queueItemId === queueItemId)) {
          showToast("Нік збережено. Цього замовлення вже немає в черзі.", "info");
        } else if (!wsRequestTrack({ trackId: id, queueItemId, nick: finalNick })) {
          return;
        }
      } else {
        showToast(`Нік оновлено: ${finalNick}`, "ok");
      }
      dlg.close("saved");
    } catch (err) {
      const msg = err?.message || "Не вдалося змінити нікнейм";
      errorBox.replaceChildren(h("div", { class: "infobar-text" }, msg));
      errorBox.hidden = false;
      showToast(msg, "err");
    } finally {
      saving = false;
      if (saveBtn) saveBtn.disabled = false;
    }
  };

  const form = h(
    "form",
    { style: { display: "grid", gap: "12px" }, onsubmit: submit },
    cooldownNote,
    errorBox,
    h(
      "div",
      { class: "field" },
      h("label", null, supportTrack ? "Нік гостя (2–30 символів)" : "Ваш нікнейм у етері (до 30 символів)"),
      nickInput,
      h(
        "span",
        { class: "field-hint" },
        supportTrack
          ? "Нік буде видно в черзі та чаті. Змінити його можна раз на 4 години."
          : "Якщо залишити порожнім — відображатиметься «Анонім». Зміна ніку доступна раз на 4 год (відмінність > 50%, повторний нік — раз на добу).",
      ),
    ),
  );

  saveBtn = h("button", { type: "button", class: "btn accent", onclick: submit },
    supportTrack ? "Зберегти й проголосувати" : t.common.save);

  dlg = openFluentDialog({
    title: supportTrack ? "Підтримати трек" : "Нікнейм гостя",
    subtitle: supportTrack
      ? `Щоб проголосувати за «${supportTrack.title}», увійдіть або вкажіть нік гостя.`
      : "Відображається у чаті, біля ваших замовлень у черзі та етері",
    body: [form],
    footer: [
      h(
        "button",
        {
          type: "button",
          class: "btn",
          style: { marginRight: "auto" },
          onclick: () => {
            dlg.close();
            openAuthDialog({
              initialTab: "login",
              reason: supportTrack ? "Після входу натисніть «+» біля треку в черзі, щоб проголосувати." : "",
            });
          },
        },
        supportTrack ? "Увійти" : "Увійти / Реєстрація",
      ),
      !supportTrack && h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      saveBtn,
    ],
  });
}
