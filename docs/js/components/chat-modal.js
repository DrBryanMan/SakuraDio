/** Chat Modal Dialog Widget: native <dialog closedby="any"> with room-user mention pills & full-page switch. */

import { h, icon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { store, subscribe } from "../core/store.js";
import { navigate } from "../core/router.js";
import { attachLightDismissFallback } from "./dialog.js";
import { mountChatWidget } from "./chat-widget.js";

let activeModal = null;

export function isChatModalOpen() {
  return Boolean(activeModal && activeModal.dialog.open);
}

export function closeChatModal() {
  if (activeModal && activeModal.dialog.open) {
    activeModal.dialog.close("");
  }
}

export function openChatModal() {
  if (store.route === "/chat") {
    const input = document.querySelector("#view-root .chat-input");
    input?.focus();
    return;
  }
  if (activeModal && activeModal.dialog.open) {
    activeModal.widget.focusInput();
    return;
  }

  const titleId = "chat-modal-title";
  const dialog = h("dialog", {
    class: "content-dialog chat-modal-dialog",
    closedby: "any",
    "aria-labelledby": titleId,
  });
  attachLightDismissFallback(dialog);

  const onlineBadge = h("span", { class: "badge success num" });
  const roomStripEl = h("div", {
    class: "chat-modal-room-strip",
    role: "region",
    "aria-label": t.chat.inRoom,
  });
  const widgetHost = h("div", { class: "chat-modal-host" });

  let widget = null;

  const renderRoomStrip = () => {
    const listeners = Math.max(1, Number(store.radio.listenersCount || 0));
    onlineBadge.textContent = t.chat.onlineCount(listeners);

    const users = store.chat.roomUsers || [];
    const anon = Number(store.chat.anonymousCount || 0);
    if (!users.length && anon <= 0) {
      roomStripEl.hidden = true;
      roomStripEl.replaceChildren();
      return;
    }

    roomStripEl.hidden = false;
    const stripChildren = [
      h("span", { class: "chat-room-strip-label" }, `${t.chat.inRoom}:`),
      ...users.map((u) =>
        h(
          "button",
          {
            type: "button",
            class: `chat-room-pill${u.listening ? " is-listening" : ""}`,
            title: `Згадати @${u.nick} у чаті`,
            onclick: () => widget?.insertMention(u.nick),
          },
          h("span", { class: "chat-presence-dot", "aria-hidden": "true" }),
          `@${u.nick}`,
        ),
      ),
    ];
    if (anon > 0) {
      stripChildren.push(h("span", { class: "chat-room-anon" }, t.chat.anonGuests(anon)));
    }
    roomStripEl.replaceChildren(...stripChildren);
  };

  const fullPageBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle sm",
      title: t.chat.openFullPage,
      "aria-label": t.chat.openFullPage,
      onclick: () => {
        dialog.close("fullpage");
        navigate("/chat");
      },
    },
    icon("open", "sm"),
    h("span", { class: "chat-modal-fullpage-label" }, t.chat.openFullPage),
  );

  const closeBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle icon-only",
      "aria-label": t.common.close,
      onclick: () => dialog.close(""),
    },
    icon("dismiss"),
  );

  const headEl = h(
    "div",
    { class: "chat-modal-head" },
    h(
      "div",
      { class: "chat-modal-title-wrap" },
      icon("chat"),
      h("h1", { id: titleId }, t.chat.title),
      onlineBadge,
    ),
    h("div", { class: "chat-modal-head-actions" }, fullPageBtn, closeBtn),
  );

  dialog.append(headEl, roomStripEl, widgetHost);
  document.body.appendChild(dialog);
  dialog.showModal();

  widget = mountChatWidget(widgetHost, {
    mode: "modal",
    autofocus: true,
    onNavigateProfile: () => dialog.close("profile"),
  });

  // Prevent Esc from closing the modal when the @mention autocomplete listbox is open
  dialog.addEventListener("cancel", (e) => {
    if (widget?.isMentionOpen()) {
      e.preventDefault();
      widget.closeMention();
    }
  });

  renderRoomStrip();
  const unsubRoom = subscribe("roomUsers", renderRoomStrip);
  const unsubRadio = subscribe("radio", renderRoomStrip);

  activeModal = { dialog, widget };

  dialog.addEventListener(
    "close",
    () => {
      dialog.returnValue = "";
      unsubRoom();
      unsubRadio();
      widget?.unmount();
      if (activeModal?.dialog === dialog) {
        activeModal = null;
      }
      dialog.remove();
    },
    { once: true },
  );
}
