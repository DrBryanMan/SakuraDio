/** Sleep Timer Fluent dialog opened from the global player bar. */

import { h, icon } from "../core/dom.js";
import { store, subscribe } from "../core/store.js";
import {
  clampSleepMinutes,
  formatSleepRemaining,
  isSleepTimerActive,
  SLEEP_TIMER_MAX_MINUTES,
  SLEEP_TIMER_MIN_MINUTES,
  SLEEP_TIMER_PRESETS,
} from "../core/sleep-timer-logic.js";
import {
  cancelSleepTimer,
  getSleepTimerRemainingNowMs,
  startSleepTimerEndOfTrack,
  startSleepTimerMinutes,
} from "../core/sleep-timer.js";
import { openFluentDialog } from "./dialog.js";
import { showToast } from "./toast.js";

export function openSleepTimerDialog() {
  const statusEl = h("div", { class: "sleep-timer-status" });
  const cancelBtn = h(
    "button",
    {
      type: "button",
      class: "btn danger",
      onclick: () => {
        cancelSleepTimer();
        dlg.close("cancelled");
      },
    },
    icon("x", "sm"),
    "Вимкнути",
  );

  const customInput = h("input", {
    type: "number",
    class: "textbox num",
    min: String(SLEEP_TIMER_MIN_MINUTES),
    max: String(SLEEP_TIMER_MAX_MINUTES),
    step: "1",
    placeholder: "Напр. 25",
    "aria-label": "Власний час у хвилинах",
  });

  let dlg;

  const syncStatus = () => {
    const st = store.sleepTimer;
    const active = isSleepTimerActive(st);
    cancelBtn.hidden = !active;
    if (!active) {
      statusEl.className = "sleep-timer-status is-idle";
      statusEl.replaceChildren(
        icon("moon", "sm"),
        h("span", null, "Таймер вимкнено. Оберіть час — за останні 10 секунд звук плавно затихне."),
      );
      return;
    }
    if (st.mode === "end_of_track") {
      statusEl.className = "sleep-timer-status is-active";
      statusEl.replaceChildren(
        icon("music", "sm"),
        h("span", null, "Зупиниться одразу після завершення поточного треку."),
      );
      return;
    }
    const remMs = getSleepTimerRemainingNowMs();
    statusEl.className = `sleep-timer-status is-active${st.fading ? " is-fading" : ""}`;
    statusEl.replaceChildren(
      icon("moon", "sm"),
      h(
        "span",
        null,
        "Залишилось: ",
        h("strong", { class: "num" }, formatSleepRemaining(remMs)),
        st.fading ? " · плавне згасання…" : "",
      ),
    );
  };

  const presetButtons = h(
    "div",
    { class: "sleep-timer-presets" },
    ...SLEEP_TIMER_PRESETS.map((min) =>
      h(
        "button",
        {
          type: "button",
          class: `btn${store.sleepTimer.mode === "duration" && store.sleepTimer.durationMin === min ? " accent" : ""}`,
          onclick: () => {
            startSleepTimerMinutes(min);
            dlg.close("set");
          },
        },
        `${min} хв`,
      ),
    ),
    h(
      "button",
      {
        type: "button",
        class: `btn sleep-timer-eot-btn${store.sleepTimer.mode === "end_of_track" ? " accent" : ""}`,
        onclick: () => {
          startSleepTimerEndOfTrack();
          dlg.close("eot");
        },
      },
      icon("music", "sm"),
      "До кінця треку",
    ),
  );

  const customForm = h(
    "form",
    {
      class: "sleep-timer-custom",
      onsubmit: (e) => {
        e.preventDefault();
        const mins = clampSleepMinutes(customInput.value);
        if (mins === null) {
          showToast(`Вкажіть від ${SLEEP_TIMER_MIN_MINUTES} до ${SLEEP_TIMER_MAX_MINUTES} хвилин`, "err");
          customInput.focus();
          return;
        }
        startSleepTimerMinutes(mins);
        dlg.close("custom");
      },
    },
    h("label", { class: "sleep-timer-custom-lbl" }, "Свій час (хв):"),
    customInput,
    h("button", { type: "submit", class: "btn accent" }, "Запустити"),
  );

  const unsub = subscribe("sleepTimer", syncStatus);
  syncStatus();

  dlg = openFluentDialog({
    title: "Таймер сну",
    subtitle: "Автоматично зупинить плеєр у вибраний час (гучність налаштувань не змінюється)",
    body: [statusEl, presetButtons, customForm],
    footer: [
      cancelBtn,
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, "Закрити"),
    ],
    onClose: () => unsub(),
  });
}
