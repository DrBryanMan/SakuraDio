/** Live Floating Reactions over the Player Bar ("М'який фонтан") + Live Track Counter Pill. */

import { h, icon } from "../core/dom.js";
import { emit, isPersonalStreamActive, store, subscribe } from "../core/store.js";
import { wsSendLiveReaction } from "../core/ws.js";

export const LIVE_REACTION_EMOJIS = Object.freeze(["🔥", "🌸", "😭", "⚡", "💜", "🎶"]);
const LS_LIVE_REACTIONS = "sakuradio:live-reactions";
const MAX_ACTIVE_FLOATERS = 24;
const LOCAL_COOLDOWN_MS = 350;

let layerEl = null;
let pillEl = null;
let popoverEl = null;
let triggerBtnEl = null;
let wired = false;
let lastSentAt = 0;

export function isLiveReactionsVisible() {
  try {
    return localStorage.getItem(LS_LIVE_REACTIONS) !== "off";
  } catch {
    return true;
  }
}

export function setLiveReactionsVisible(enabled) {
  try {
    localStorage.setItem(LS_LIVE_REACTIONS, enabled ? "on" : "off");
  } catch {}
  emit("liveReactionsPref", Boolean(enabled));
}

function prefersReducedMotion() {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

function ensureLayer() {
  if (layerEl && layerEl.isConnected) return layerEl;
  layerEl = h("div", {
    id: "fp-live-react-layer",
    class: "fp-live-react-layer",
    "aria-hidden": "true",
  });
  document.body.appendChild(layerEl);
  return layerEl;
}

function ensurePill() {
  if (pillEl && pillEl.isConnected) return pillEl;
  pillEl = h("div", {
    id: "fp-live-react-pill",
    class: "fp-live-react-pill",
    role: "group",
    "aria-label": "Реакції слухачів на поточний трек",
    hidden: true,
  });
  document.body.appendChild(pillEl);
  return pillEl;
}

function positionPill() {
  if (!pillEl || pillEl.hidden) return;
  const bar = document.getElementById("player-bar");
  const rect = bar?.getBoundingClientRect();
  if (!rect || rect.width < 120) {
    pillEl.hidden = true;
    return;
  }
  const rightPx = Math.max(12, Math.round(window.innerWidth - rect.right + 14));
  const bottomPx = Math.max(16, Math.round(window.innerHeight - rect.top + 8));
  pillEl.style.right = `${rightPx}px`;
  pillEl.style.bottom = `${bottomPx}px`;
}

function triggerReaction(emoji) {
  const now = Date.now();
  if (now - lastSentAt < LOCAL_COOLDOWN_MS) return false;
  lastSentAt = now;
  return wsSendLiveReaction(emoji);
}

export function sendLiveReaction(emoji) {
  return triggerReaction(emoji);
}

export function renderLiveReactionsPill(bumpedEmoji = "") {
  const pill = ensurePill();
  const lr = store.radio.liveReactions || { counts: {}, mine: [] };
  const counts = lr.counts || {};
  const mineSet = new Set(Array.isArray(lr.mine) ? lr.mine : []);
  const entries = LIVE_REACTION_EMOJIS.filter((em) => Number(counts[em] || 0) > 0);

  if (
    !entries.length ||
    !store.radio.current ||
    isPersonalStreamActive() ||
    !isLiveReactionsVisible()
  ) {
    pill.hidden = true;
    pill.replaceChildren();
    return;
  }

  pill.hidden = false;
  pill.replaceChildren(
    ...entries.map((em) => {
      const isMine = mineSet.has(em);
      return h(
        "button",
        {
          type: "button",
          class: `fp-live-pill-item${isMine ? " is-mine" : ""}${em === bumpedEmoji ? " is-bump" : ""}`,
          title: isMine ? `Прибрати реакцію ${em}` : `Підтримати трек ${em}`,
          onclick: (e) => {
            e.stopPropagation();
            triggerReaction(em);
          },
        },
        h("span", { class: "fp-live-pill-em" }, em),
        h("span", { class: "fp-live-pill-cnt num" }, String(counts[em])),
      );
    }),
  );
  positionPill();
}

function syncPickerMineStates() {
  if (!popoverEl || popoverEl.hidden) return;
  const mineSet = new Set(Array.isArray(store.radio.liveReactions?.mine) ? store.radio.liveReactions.mine : []);
  popoverEl.querySelectorAll(".fp-live-react-pick").forEach((btn) => {
    const em = btn.dataset.emoji;
    const isMine = Boolean(em && mineSet.has(em));
    btn.classList.toggle("is-mine", isMine);
    btn.setAttribute("aria-pressed", String(isMine));
  });
}

function spawnSoftFountain(emoji, { isMine = false } = {}) {
  if (!emoji || !isLiveReactionsVisible() || prefersReducedMotion() || document.hidden) return;
  if (isPersonalStreamActive()) return;
  const bar = document.getElementById("player-bar");
  const rect = bar?.getBoundingClientRect();
  if (!rect || rect.width < 120) return;

  const layer = ensureLayer();
  while (layer.childElementCount >= MAX_ACTIVE_FLOATERS) {
    layer.firstElementChild?.remove();
  }

  const frac = isMine ? 0.62 + Math.random() * 0.24 : 0.18 + Math.random() * 0.66;
  const x = Math.round(rect.left + rect.width * frac);
  const y = Math.round(rect.top + 8);

  const dx1 = Math.round((Math.random() - 0.5) * 26);
  const dx2 = Math.round((Math.random() - 0.5) * 38);
  const dx3 = Math.round((Math.random() - 0.5) * 46);
  const scale = (0.94 + Math.random() * 0.26).toFixed(2);
  const durMs = Math.round(1850 + Math.random() * 450);

  const el = document.createElement("span");
  el.className = "fp-live-floater";
  el.textContent = emoji;
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.style.setProperty("--dx1", `${dx1}px`);
  el.style.setProperty("--dx2", `${dx2}px`);
  el.style.setProperty("--dx3", `${dx3}px`);
  el.style.setProperty("--sc", scale);
  el.style.animationDuration = `${durMs}ms`;

  layer.appendChild(el);
  setTimeout(() => el.remove(), durMs + 120);
}

function ensurePopover() {
  if (popoverEl && popoverEl.isConnected) return popoverEl;
  popoverEl = h(
    "div",
    {
      id: "fp-live-react-pop",
      class: "fp-live-react-pop",
      role: "menu",
      "aria-label": "Живі реакції в етер",
      hidden: true,
    },
    ...LIVE_REACTION_EMOJIS.map((em) =>
      h(
        "button",
        {
          type: "button",
          class: "fp-live-react-pick",
          dataset: { emoji: em },
          title: `Реакція ${em} на трек (1 раз за трек)`,
          onclick: (e) => {
            e.stopPropagation();
            if (!triggerReaction(em)) return;
            e.currentTarget.classList.remove("is-pop");
            void e.currentTarget.offsetWidth;
            e.currentTarget.classList.add("is-pop");
          },
        },
        em,
      ),
    ),
  );
  document.body.appendChild(popoverEl);
  return popoverEl;
}

function closePopover() {
  if (popoverEl) popoverEl.hidden = true;
  if (triggerBtnEl) {
    triggerBtnEl.classList.remove("is-active");
    triggerBtnEl.setAttribute("aria-expanded", "false");
  }
}

function togglePopover(anchorBtn) {
  const pop = ensurePopover();
  const willOpen = pop.hidden;
  if (!willOpen) {
    closePopover();
    return;
  }
  pop.hidden = false;
  anchorBtn.classList.add("is-active");
  anchorBtn.setAttribute("aria-expanded", "true");
  syncPickerMineStates();

  const rect = anchorBtn.getBoundingClientRect();
  const popW = pop.offsetWidth || 216;
  const popH = pop.offsetHeight || 42;
  const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.left + rect.width / 2 - popW / 2));
  const top = Math.max(8, rect.top - popH - 10);
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

export function syncLiveReactionsButtonState() {
  if (!triggerBtnEl) return;
  const hidden = isPersonalStreamActive() || !store.radio.current;
  triggerBtnEl.hidden = hidden;
  if (hidden) closePopover();
  renderLiveReactionsPill();
  syncPickerMineStates();
}

export function createLiveReactionsButton() {
  if (!wired) {
    wired = true;
    subscribe("liveReaction", (msg) => {
      renderLiveReactionsPill(msg?.added !== false ? msg?.emoji || "" : "");
      syncPickerMineStates();
      if (msg?.emoji && msg.added !== false) {
        spawnSoftFountain(msg.emoji, { isMine: Boolean(msg.isMine) });
      }
    });
    subscribe("radio", syncLiveReactionsButtonState);
    subscribe("stream", syncLiveReactionsButtonState);
    subscribe("liveReactionsPref", () => renderLiveReactionsPill());
    window.addEventListener("resize", positionPill, { passive: true });
    document.addEventListener("pointerdown", (e) => {
      if (!popoverEl || popoverEl.hidden) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (popoverEl.contains(target) || target.closest(".fp-live-react-btn")) return;
      closePopover();
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && popoverEl && !popoverEl.hidden) {
        closePopover();
      }
    });
  }

  triggerBtnEl = h(
    "button",
    {
      type: "button",
      class: "btn subtle icon-only sm fp-live-react-btn",
      title: "Живі реакції в етер",
      "aria-label": "Живі реакції в етер",
      "aria-expanded": "false",
      onclick: (e) => {
        e.stopPropagation();
        togglePopover(triggerBtnEl);
      },
    },
    icon("emojiAdd", "sm"),
  );
  syncLiveReactionsButtonState();
  return triggerBtnEl;
}
