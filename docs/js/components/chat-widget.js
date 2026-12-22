/** Reusable live Chat Widget (shared by /chat full page and modal dialog). */

import { createPosterEl, h, icon, tierBadge } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { mediaUrl } from "../core/config.js";
import { apiRequest } from "../core/api.js";
import {
  applyMentionReplacement,
  canGroupChatMessages,
  CHAT_REACTION_EMOJIS,
  diffChatMessageIds,
  filterRoomUsersForMention,
  findMentionContext,
  formatReactionTooltip,
  isMessageMentioningUser,
  resolveOrderMessageLiveState,
  shouldShowEmptyMentionState,
  splitTextWithMentions,
} from "../core/chat-logic.js";
import { emit, getBlossomTierMeta, getDisplayNick, markChatActive, store, subscribe } from "../core/store.js";
import {
  wsDeleteChatMessage,
  wsPinChatMessage,
  wsRequestTrack,
  wsSendChatMessage,
  wsToggleChatReaction,
  wsUnvote,
} from "../core/ws.js";
import { navigate, playlistRoute, profileRoute, routeHref } from "../core/router.js";
import { formatTotalDuration } from "../core/playlist-logic.js";
import { openAuthDialog } from "./auth-dialog.js";
import { chooseQueueVote, openNickDialog } from "./order-dialog.js";
import { renderMetaLinks } from "./anime-cards.js";
import { createPlaylistCoverEl } from "./playlist-picker.js";
import { showToast } from "./toast.js";

const MAX_CHAT_LEN = 500;
const MENTION_USERS_TTL_MS = 60_000;
let mentionUsersInFlight = null;
const reducedMotionQuery =
  typeof window !== "undefined" ? window.matchMedia?.("(prefers-reduced-motion: reduce)") : null;

function refreshRegisteredMentionUsers() {
  const now = Date.now();
  if (
    store.chat.registeredUsersLoadedAt &&
    now - store.chat.registeredUsersLoadedAt < MENTION_USERS_TTL_MS
  ) {
    return null;
  }
  if (!mentionUsersInFlight) {
    mentionUsersInFlight = apiRequest("/api/chat/mention-users")
      .then((data) => {
        if (data && Array.isArray(data.users)) {
          store.chat.registeredUsers = data.users;
          store.chat.registeredUsersLoadedAt = Date.now();
          return true;
        }
        return false;
      })
      .catch(() => false)
      .finally(() => {
        mentionUsersInFlight = null;
      });
  }
  return mentionUsersInFlight;
}

function formatClock(tsMs) {
  if (!tsMs) return "";
  const dt = new Date(Number(tsMs));
  if (Number.isNaN(dt.getTime())) return "";
  return `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`;
}

function createAvatarEl(nick, avatar, sizeClass = "sm", avatarHue = null) {
  const initial = String(nick || "А").trim().slice(0, 1).toUpperCase() || "А";
  if (avatar) {
    return h("span", { class: `persona ${sizeClass}` }, h("img", { src: mediaUrl(avatar), alt: nick || "" }));
  }
  if (typeof avatarHue === "number" && Number.isFinite(avatarHue)) {
    return h(
      "span",
      {
        class: `persona ${sizeClass} has-guest-hue`,
        style: { "--guest-hue": String(((Math.round(avatarHue) % 360) + 360) % 360) },
      },
      initial,
    );
  }
  return h("span", { class: `persona ${sizeClass}` }, initial);
}

/**
 * Mount a full-featured live chat widget inside `container`.
 * Returns { unmount, insertMention, focusInput, isMentionOpen, closeMention }.
 */
export function mountChatWidget(
  container,
  {
    mode = "page",
    onNavigateProfile = null,
    autofocus = false,
  } = {},
) {
  markChatActive(true);

  let isNearBottom = true;
  let mentionCtx = null;
  let mentionMatches = [];
  let mentionIndex = 0;
  let committedMention = null;
  let dismissedMentionStart = null;
  let renderedIds = [];
  const renderedEls = new Map(); // msgId -> HTMLElement
  const orderCards = new Map(); // msgId -> { msg, footerEl }
  const reactionHosts = new Map(); // msgId -> HTMLElement
  let activeReactPickerMsgId = null;
  let unmounted = false;

  // Bootstrap chat history via HTTP if WS hasn't delivered it yet
  if (!store.chat.loaded) {
    apiRequest("/api/chat/messages")
      .then((data) => {
        if (!store.chat.loaded && data) {
          store.chat.messages = Array.isArray(data.messages) ? data.messages : [];
          store.chat.pinnedMessage = data.pinnedMessage || null;
          if (Array.isArray(data.roomUsers)) store.chat.roomUsers = data.roomUsers;
          store.chat.anonymousCount = Number(data.anonymousCount || 0);
          store.chat.loaded = true;
          emit("chat");
          emit("chatPin");
          emit("roomUsers");
        }
      })
      .catch(() => {});
  }

  const openProfile = (username) => {
    if (!username) return;
    if (typeof onNavigateProfile === "function") {
      onNavigateProfile(username);
    }
    navigate(profileRoute(username));
  };

  const renderAuthorName = (nick, username) => {
    const label = username || nick || t.common.anonymous;
    if (!username) {
      return h("span", { class: "chat-author-name is-guest" }, label);
    }
    return h(
      "a",
      {
        href: profileRoute(username),
        class: "chat-author-name is-user",
        title: `Відкрити профіль ${username}`,
        onclick: (e) => {
          e.preventDefault();
          openProfile(username);
        },
      },
      label,
    );
  };

  const feedEl = h("div", {
    class: "chat-feed",
    role: "log",
    "aria-live": "polite",
    "aria-relevant": "additions",
    "aria-label": "Повідомлення чату",
  });

  const jumpBottomBtn = h(
    "button",
    {
      type: "button",
      class: "btn accent sm chat-jump-btn",
      hidden: true,
      onclick: () => {
        feedEl.scrollTop = feedEl.scrollHeight;
        isNearBottom = true;
        jumpBottomBtn.hidden = true;
      },
    },
    icon("chevronDown", "sm"),
    t.chat.newMessages,
  );

  // Single floating emoji reaction picker popover (uses Popover API top-layer so modal <dialog> overflow/transform never clips it)
  const useNativePopover = typeof HTMLElement !== "undefined" && "popover" in HTMLElement.prototype;
  const reactionPickerEl = h("div", {
    class: "chat-react-popover",
    popover: useNativePopover ? "auto" : undefined,
    "aria-label": "Обрати реакцію",
    hidden: useNativePopover ? undefined : true,
  });
  const pickerMountHost = container.closest?.("dialog") || document.body;
  pickerMountHost.appendChild(reactionPickerEl);

  const isReactionPickerOpen = () =>
    useNativePopover
      ? reactionPickerEl.matches(":popover-open")
      : !reactionPickerEl.hidden;

  const closeReactionPicker = () => {
    activeReactPickerMsgId = null;
    if (useNativePopover) {
      if (reactionPickerEl.matches(":popover-open")) {
        try {
          reactionPickerEl.hidePopover();
        } catch {}
      }
    } else {
      reactionPickerEl.hidden = true;
    }
  };

  if (useNativePopover) {
    reactionPickerEl.addEventListener("toggle", (e) => {
      if (e.newState === "closed") {
        activeReactPickerMsgId = null;
      }
    });
  }

  const openReactionPicker = (msgId, anchorBtn) => {
    if (activeReactPickerMsgId === msgId && isReactionPickerOpen()) {
      closeReactionPicker();
      return;
    }
    activeReactPickerMsgId = msgId;
    reactionPickerEl.replaceChildren(
      ...CHAT_REACTION_EMOJIS.map((em) =>
        h(
          "button",
          {
            type: "button",
            class: "chat-react-pick-btn",
            title: `Реакція ${em}`,
            onclick: (e) => {
              e.stopPropagation();
              closeReactionPicker();
              wsToggleChatReaction(msgId, em);
            },
          },
          em,
        ),
      ),
    );
    if (useNativePopover) {
      if (!reactionPickerEl.matches(":popover-open")) {
        try {
          reactionPickerEl.showPopover();
        } catch {}
      }
    } else {
      reactionPickerEl.hidden = false;
    }

    const rect = anchorBtn.getBoundingClientRect();
    const popW = reactionPickerEl.offsetWidth || 228;
    const popH = reactionPickerEl.offsetHeight || 112;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;

    if (!useNativePopover && pickerMountHost !== document.body) {
      const hostRect = pickerMountHost.getBoundingClientRect();
      const localRight = rect.right - hostRect.left;
      const localTop = rect.top - hostRect.top;
      const localBottom = rect.bottom - hostRect.top;
      const left = Math.max(8, Math.min(hostRect.width - popW - 8, localRight - popW));
      const top =
        localTop - popH - 8 > 8
          ? localTop - popH - 8
          : Math.min(hostRect.height - popH - 8, localBottom + 8);
      reactionPickerEl.style.left = `${Math.round(left)}px`;
      reactionPickerEl.style.top = `${Math.round(top)}px`;
      return;
    }

    const left = Math.max(8, Math.min(vw - popW - 8, rect.right - popW));
    const top =
      rect.top - popH - 8 > 8
        ? rect.top - popH - 8
        : Math.max(8, Math.min(vh - popH - 8, rect.bottom + 8));
    reactionPickerEl.style.left = `${Math.round(left)}px`;
    reactionPickerEl.style.top = `${Math.round(top)}px`;
  };

  const onGlobalPointerDown = (e) => {
    if (!isReactionPickerOpen()) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (reactionPickerEl.contains(target) || target.closest(".chat-react-trigger")) return;
    closeReactionPicker();
  };
  const onGlobalKeyDown = (e) => {
    if (e.key === "Escape" && !useNativePopover && isReactionPickerOpen()) {
      closeReactionPicker();
    }
  };
  if (!useNativePopover) {
    document.addEventListener("pointerdown", onGlobalPointerDown);
    window.addEventListener("keydown", onGlobalKeyDown);
  }

  const renderReactionsRowContent = (msgId, reactions, hostEl) => {
    const list = Array.isArray(reactions) ? reactions : [];
    if (!list.length) {
      hostEl.hidden = true;
      hostEl.replaceChildren();
      return;
    }
    hostEl.hidden = false;
    hostEl.replaceChildren(
      ...list.map((r) =>
        h(
          "button",
          {
            type: "button",
            class: `chat-react-pill${r.isMine ? " is-mine" : ""}`,
            title: formatReactionTooltip(r),
            onclick: () => wsToggleChatReaction(msgId, r.emoji),
          },
          h("span", { class: "chat-react-em" }, r.emoji),
          h("span", { class: "chat-react-cnt num" }, String(r.count || 0)),
        ),
      ),
    );
  };

  const pinnedBarEl = h("div", { class: "chat-pinned-bar", hidden: true });
  const renderPinnedBar = () => {
    const pinned = store.chat.pinnedMessage;
    if (!pinned) {
      pinnedBarEl.hidden = true;
      pinnedBarEl.replaceChildren();
      return;
    }
    const previewText =
      pinned.kind === "order" && pinned.order
        ? `🎵 ${pinned.order.title}${pinned.order.artistDisplay ? ` — ${pinned.order.artistDisplay}` : ""}`
        : pinned.kind === "playlist" && pinned.playlist
        ? `📀 Плейлист: ${pinned.playlist.title}`
        : pinned.text || "";

    pinnedBarEl.hidden = false;
    pinnedBarEl.replaceChildren(
      h("span", { class: "chat-pinned-accent", "aria-hidden": "true" }),
      h(
        "button",
        {
          type: "button",
          class: "chat-pinned-main",
          title: "Перейти до закріпленого повідомлення",
          onclick: () => {
            const targetEl = renderedEls.get(pinned.id);
            if (targetEl) {
              targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
              targetEl.classList.remove("is-pin-flash");
              void targetEl.offsetWidth;
              targetEl.classList.add("is-pin-flash");
              setTimeout(() => targetEl.classList.remove("is-pin-flash"), 950);
            }
          },
        },
        h("span", { class: "chat-pinned-label" }, icon("pin", "sm"), `Закріплено · ${pinned.nick}`),
        h("span", { class: "chat-pinned-text truncate" }, previewText),
      ),
      store.session.isAdmin
        ? h(
            "button",
            {
              type: "button",
              class: "btn subtle icon-only sm chat-pinned-unpin",
              title: "Відкріпити повідомлення",
              "aria-label": "Відкріпити повідомлення",
              onclick: () => wsPinChatMessage(pinned.id, false),
            },
            icon("x", "sm"),
          )
        : null,
    );
  };

  feedEl.addEventListener("scroll", () => {
    if (isReactionPickerOpen()) closeReactionPicker();
    const gap = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight;
    isNearBottom = gap < 72;
    if (isNearBottom) {
      jumpBottomBtn.hidden = true;
    }
  });

  const mentionPopover = h("div", {
    class: "chat-mention-popover",
    role: "listbox",
    "aria-label": t.chat.mentionHead,
    hidden: true,
  });

  const inputId = `chat-input-${mode}-${Math.random().toString(36).slice(2, 8)}`;
  const textarea = h("textarea", {
    id: inputId,
    class: "textarea chat-input",
    rows: 1,
    maxlength: MAX_CHAT_LEN,
    placeholder: t.chat.placeholder,
    "aria-label": "Повідомлення в чат",
    "aria-autocomplete": "list",
    autofocus: autofocus || undefined,
  });

  const charCountEl = h("span", { class: "chat-char-count num", hidden: true }, `0/${MAX_CHAT_LEN}`);

  const guestBarEl = h("div", { class: "chat-guest-bar", hidden: true });

  const autoResizeInput = () => {
    textarea.style.height = "auto";
    const nextHeight = Math.min(112, Math.max(36, textarea.scrollHeight));
    textarea.style.height = `${nextHeight}px`;
    const len = textarea.value.length;
    if (len >= 320) {
      charCountEl.hidden = false;
      charCountEl.textContent = `${len}/${MAX_CHAT_LEN}`;
      charCountEl.classList.toggle("is-warn", len >= 460);
    } else {
      charCountEl.hidden = true;
    }
  };

  const closeMention = () => {
    mentionCtx = null;
    mentionMatches = [];
    mentionIndex = 0;
    if (mentionPopover.hidden) return;
    mentionPopover.hidden = true;
    mentionPopover.replaceChildren();
    textarea.setAttribute("aria-expanded", "false");
  };

  const isMentionOpen = () => !mentionPopover.hidden && mentionCtx !== null;

  const commitMention = (nick) => {
    if (!mentionCtx) return;
    const { start } = mentionCtx;
    const cleanNick = String(nick || "").trim();
    const { text, cursor } = applyMentionReplacement(textarea.value, mentionCtx, nick);
    textarea.value = text;
    textarea.focus();
    textarea.setSelectionRange(cursor, cursor);
    autoResizeInput();
    closeMention();
    dismissedMentionStart = null;
    if (cleanNick) {
      const raw = `@${cleanNick}`;
      committedMention = { start, end: start + raw.length, raw };
    }
  };

  const insertMention = (nick) => {
    const clean = String(nick || "").trim();
    if (!clean) return;
    const val = textarea.value;
    const start = textarea.selectionStart ?? val.length;
    const end = textarea.selectionEnd ?? val.length;
    const prefix = val.slice(0, start);
    const suffix = val.slice(end);
    const padBefore = prefix && !/\s$/.test(prefix) ? " " : "";
    const padAfter = suffix.startsWith(" ") ? "" : " ";
    const inserted = `${padBefore}@${clean}${padAfter}`;
    textarea.value = `${prefix}${inserted}${suffix}`;
    const nextPos = prefix.length + inserted.length;
    textarea.focus();
    textarea.setSelectionRange(nextPos, nextPos);
    autoResizeInput();
    closeMention();
    dismissedMentionStart = null;
    const mentionStart = prefix.length + padBefore.length;
    const raw = `@${clean}`;
    committedMention = { start: mentionStart, end: mentionStart + raw.length, raw };
  };

  const renderMentionPopover = () => {
    if (!mentionCtx) {
      closeMention();
      return;
    }
    mentionMatches = filterRoomUsersForMention(store.chat.roomUsers, mentionCtx.query, {
      limit: 8,
      registeredUsers: store.chat.registeredUsers,
      selfUsername: store.session.user?.username || "",
    });
    if (mentionIndex >= mentionMatches.length) mentionIndex = 0;

    if (!mentionMatches.length) {
      if (!shouldShowEmptyMentionState(mentionCtx.query)) {
        closeMention();
        return;
      }
      const emptyMsg = mentionCtx.query.trim() ? t.chat.mentionEmpty : t.chat.mentionEmptyNoUsers;
      mentionPopover.replaceChildren(h("div", { class: "chat-mention-empty" }, emptyMsg));
      mentionPopover.hidden = false;
      textarea.setAttribute("aria-expanded", "true");
      return;
    }

    mentionPopover.replaceChildren(
      h("div", { class: "chat-mention-head" }, t.chat.mentionHead),
      ...mentionMatches.map((u, idx) => {
        const isOffline = u.online === false;
        const presenceClass = u.listening
          ? " is-listening"
          : isOffline
            ? " is-offline"
            : "";
        const presenceLabel = u.listening
          ? t.chat.listeningBadge
          : isOffline
            ? t.chat.offlineBadge
            : t.chat.onlineBadge;
        return h(
          "button",
          {
            type: "button",
            role: "option",
            class: `chat-mention-opt${idx === mentionIndex ? " is-active" : ""}`,
            "aria-selected": String(idx === mentionIndex),
            onmousedown: (e) => {
              // Keep textarea focus intact on pointer selection
              e.preventDefault();
              commitMention(u.nick);
            },
          },
          createAvatarEl(u.nick, u.avatar, "xs", u.avatarHue),
          h(
            "span",
            { class: "chat-mention-opt-main" },
            h("strong", { class: "truncate" }, `@${u.nick}`),
            u.isSelf ? h("span", { class: "badge" }, "ви") : null,
            u.role === "admin" ? h("span", { class: "badge accent" }, "Адмін") : null,
          ),
          h(
            "span",
            { class: `chat-presence-pill${presenceClass}` },
            h("span", { class: "chat-presence-dot", "aria-hidden": "true" }),
            presenceLabel,
          ),
        );
      }),
    );
    mentionPopover.hidden = false;
    textarea.setAttribute("aria-expanded", "true");
  };

  const ensureRegisteredUsers = () => {
    const req = refreshRegisteredMentionUsers();
    if (!req) return;
    req.then((updated) => {
      if (updated && !unmounted && isMentionOpen()) {
        renderMentionPopover();
      }
    });
  };

  ensureRegisteredUsers();

  const syncMentionFromCaret = () => {
    const val = textarea.value;
    const ctx = findMentionContext(val, textarea.selectionStart);
    if (!ctx) {
      committedMention = null;
      dismissedMentionStart = null;
      closeMention();
      return;
    }
    if (committedMention) {
      const stillIntact =
        ctx.start === committedMention.start &&
        ctx.end > committedMention.end &&
        val.slice(committedMention.start, committedMention.end) === committedMention.raw;
      if (stillIntact) {
        closeMention();
        return;
      }
      committedMention = null;
    }
    if (dismissedMentionStart !== null) {
      if (ctx.start === dismissedMentionStart) {
        closeMention();
        return;
      }
      dismissedMentionStart = null;
    }
    const prevQuery = mentionCtx?.query;
    mentionCtx = ctx;
    if (prevQuery !== ctx.query) {
      mentionIndex = 0;
    }
    ensureRegisteredUsers();
    renderMentionPopover();
  };

  const handleBoostVote = (queueItem, orderMeta) => {
    const trackId = queueItem?.id || orderMeta?.trackId;
    if (!trackId) return;
    chooseQueueVote({ id: trackId, title: queueItem?.title || orderMeta?.title || "" }, { support: true });
  };

  const renderOrderFooterContent = (msg, footerEl) => {
    const live = resolveOrderMessageLiveState(msg, store.radio);
    const voterNames = (live.votes || []).map((v) => `@${v.nick}`).join(", ");

    if (live.status === "queued") {
      const posBadge = h(
        "span",
        {
          class: `badge ${live.position === 1 ? "solid" : "accent"} num chat-order-pos`,
          title: live.position === 1 ? "Гратиме наступною" : t.chat.positionInQueue(live.position),
        },
        live.position === 1 ? t.chat.positionNext : t.chat.positionInQueue(live.position),
      );
      const votesPill = h(
        "span",
        {
          class: "badge num chat-order-votes",
          title: voterNames ? `Голосували: ${voterNames}` : undefined,
        },
        t.chat.votesCount(live.votesCount),
      );

      let actionEl = null;
      if (live.canBoost) {
        actionEl = h(
          "button",
          {
            type: "button",
            class: "btn accent sm chat-boost-btn",
            onclick: () => handleBoostVote(live.queueItem, msg.order),
          },
          icon("arrowUp", "sm"),
          t.chat.boostQueue,
        );
      } else if (live.isMine) {
        actionEl = h(
          "button",
          {
            type: "button",
            class: "btn sm chat-boost-btn is-voted",
            title: t.chat.removeVote,
            onclick: () => wsUnvote(),
          },
          icon("check", "sm"),
          t.chat.boostedMine,
          h("span", { class: "chat-unvote-hint" }, `· ${t.chat.removeVote}`),
        );
      } else if (live.clientHasVote) {
        actionEl = h("span", { class: "chat-order-voted-other" }, t.chat.alreadyVotedOther);
      }

      const footerChildren = [h("div", { class: "chat-order-badges" }, posBadge, votesPill)];
      if (actionEl) footerChildren.push(actionEl);
      footerEl.replaceChildren(...footerChildren);
      return;
    }

    if (live.status === "playing") {
      footerEl.replaceChildren(
        h(
          "div",
          { class: "chat-order-badges" },
          h("span", { class: "live-pill is-queue" }, t.chat.nowPlayingLive),
        ),
      );
      return;
    }

    footerEl.replaceChildren(
      h(
        "div",
        { class: "chat-order-badges" },
        h("span", { class: "badge" }, t.chat.alreadyPlayed),
      ),
    );
  };

  const refreshOrderCardsLive = () => {
    for (const { msg, footerEl } of orderCards.values()) {
      renderOrderFooterContent(msg, footerEl);
    }
  };

  const renderMessageRow = (msg) => {
    const reactBtn = h(
      "button",
      {
        type: "button",
        class: "btn subtle icon-only sm chat-msg-action chat-react-trigger",
        title: "Додати реакцію",
        "aria-label": "Додати реакцію",
        onclick: (e) => {
          e.stopPropagation();
          openReactionPicker(msg.id, reactBtn);
        },
      },
      icon("emojiAdd", "sm"),
    );

    const isPinnedMsg = Boolean(msg.isPinned || store.chat.pinnedMessage?.id === msg.id);
    const pinBtn = store.session.isAdmin
      ? h(
          "button",
          {
            type: "button",
            class: `btn subtle icon-only sm chat-msg-action${isPinnedMsg ? " is-pinned" : ""}`,
            title: isPinnedMsg ? "Відкріпити повідомлення" : "Закріпити повідомлення",
            "aria-label": isPinnedMsg ? "Відкріпити повідомлення" : "Закріпити повідомлення",
            onclick: () => wsPinChatMessage(msg.id, !isPinnedMsg),
          },
          icon("pin", "sm"),
        )
      : null;

    const reactionsRowEl = h("div", { class: "chat-reactions-row", hidden: true });
    renderReactionsRowContent(msg.id, msg.reactions, reactionsRowEl);
    reactionHosts.set(msg.id, reactionsRowEl);

    const canDelete = Boolean(store.session.isAdmin || msg.isMine);
    const deleteBtn = canDelete
      ? h(
          "button",
          {
            type: "button",
            class: "btn subtle icon-only sm chat-msg-action",
            title: t.chat.deleteMsg,
            "aria-label": t.chat.deleteMsg,
            onclick: () => wsDeleteChatMessage(msg.id),
          },
          icon("delete", "sm"),
        )
      : null;

    const isInRoom = (store.chat.roomUsers || []).some(
      (u) => u.nick.toLowerCase() === String(msg.nick || "").toLowerCase(),
    );
    const canMentionAuthor = Boolean(msg.username || isInRoom);
    const replyMentionBtn =
      canMentionAuthor && !msg.isMine
        ? h(
            "button",
            {
              type: "button",
              class: "btn subtle icon-only sm chat-msg-action",
              title: `Згадати @${msg.nick}`,
              "aria-label": `Згадати @${msg.nick}`,
              onclick: () => insertMention(msg.nick),
            },
            icon("mention", "sm"),
          )
        : null;

    if (msg.kind === "order" && msg.order) {
      const ord = msg.order;
      const dedParts = [];
      if (ord.target) dedParts.push(`Для ${ord.target}`);
      if (ord.message) dedParts.push(ord.message);

      const footerEl = h("div", { class: "chat-order-footer" });
      renderOrderFooterContent(msg, footerEl);
      orderCards.set(msg.id, { msg, footerEl });

      return h(
        "article",
        { class: "chat-msg chat-msg-order", dataset: { id: msg.id } },
        h(
          "div",
          { class: "chat-order-head" },
          createAvatarEl(msg.nick, msg.avatar, "xs", msg.avatarHue),
          h(
            "div",
            { class: "chat-order-head-text" },
            renderAuthorName(msg.nick, msg.username),
            h("span", { class: "chat-order-verb" }, ` ${t.chat.orderBanner}`),
          ),
          h("div", { class: "chat-msg-actions" }, reactBtn, replyMentionBtn, pinBtn, deleteBtn),
        ),
        h(
          "div",
          { class: "chat-order-body" },
          createPosterEl(ord.animePoster, ord.animeTitle, "thumb poster chat-order-poster"),
          h(
            "div",
            { class: "chat-order-meta" },
            h(
              "div",
              { class: "chat-order-title-row" },
              h("strong", { class: "truncate", title: ord.title }, ord.title),
              ord.typeLabel ? h("span", { class: `type-chip ${(ord.type || "").toLowerCase()}` }, ord.typeLabel) : null,
            ),
            h(
              "small",
              {
                class: "truncate",
                title: [ord.artistDisplay, ord.animeTitle].filter(Boolean).join(" · "),
              },
              renderMetaLinks(ord, { onNavigate: onNavigateProfile }),
            ),
            dedParts.length
              ? h("div", { class: "queue-note chat-order-note" }, dedParts.join(" — "))
              : null,
          ),
        ),
        footerEl,
        reactionsRowEl,
        h("span", { class: "chat-msg-time num" }, formatClock(msg.createdAt)),
      );
    }

    if (msg.kind === "playlist" && msg.playlist) {
      const pl = msg.playlist;
      const targetRoute = pl.playlistId ? playlistRoute(pl.playlistId) : "/playlists";
      const openPl = (e) => {
        e?.preventDefault();
        if (typeof onNavigateProfile === "function") onNavigateProfile();
        navigate(targetRoute);
      };

      return h(
        "article",
        { class: "chat-msg chat-msg-playlist", dataset: { id: msg.id } },
        h(
          "div",
          { class: "chat-order-head" },
          createAvatarEl(msg.nick, msg.avatar, "xs", msg.avatarHue),
          h(
            "div",
            { class: "chat-order-head-text" },
            renderAuthorName(msg.nick, msg.username),
            h("span", { class: "chat-order-verb" }, ` ${t.chat.playlistBanner}`),
          ),
          h("div", { class: "chat-msg-actions" }, reactBtn, replyMentionBtn, pinBtn, deleteBtn),
        ),
        h(
          "div",
          { class: "chat-order-body chat-pl-body" },
          createPlaylistCoverEl(
            {
              title: pl.title,
              cover: pl.cover,
              previewPosters: pl.previewPosters || [],
            },
            "sm",
          ),
          h(
            "div",
            { class: "chat-order-meta" },
            h(
              "div",
              { class: "chat-order-title-row" },
              h(
                "a",
                { href: routeHref(targetRoute), class: "chat-pl-title truncate", onclick: openPl },
                pl.title || "Плейлист",
              ),
              pl.isOfficial ? h("span", { class: "badge accent" }, "Офіційний") : null,
            ),
            h(
              "small",
              { class: "truncate" },
              `${pl.tracksCount || 0} трек. · ${formatTotalDuration(pl.totalDuration)}`,
              pl.ownerUsername ? ` · @${pl.ownerUsername}` : pl.isOfficial ? " · sakuradio." : "",
            ),
            pl.comment ? h("div", { class: "queue-note chat-order-note" }, pl.comment) : null,
          ),
        ),
        h(
          "div",
          { class: "chat-order-footer" },
          h(
            "a",
            { href: routeHref(targetRoute), class: "btn accent sm", onclick: openPl },
            icon("playlist", "sm"),
            "Відкрити плейлист",
          ),
        ),
        reactionsRowEl,
        h("span", { class: "chat-msg-time num" }, formatClock(msg.createdAt)),
      );
    }

    // Standard text message with verified @mention pills
    const myNick = getDisplayNick();
    const myUsername = store.session.user?.username || "";
    const mentionedMe = !msg.isMine && isMessageMentioningUser(msg, { nick: myNick, username: myUsername });
    const segments = splitTextWithMentions(msg.text, msg.mentions);

    const textNodes = segments.map((seg) => {
      if (seg.type !== "mention") return seg.value;
      const isSelfMention =
        (myUsername && seg.username && seg.username.toLowerCase() === myUsername.toLowerCase()) ||
        (myNick && seg.nick.toLowerCase() === myNick.toLowerCase());
      const cls = `chat-mention${isSelfMention ? " is-self" : ""}`;
      if (seg.username) {
        return h(
          "a",
          {
            href: profileRoute(seg.username),
            class: cls,
            title: `Відкрити профіль ${seg.username}`,
            onclick: (e) => {
              e.preventDefault();
              openProfile(seg.username);
            },
          },
          seg.raw,
        );
      }
      return h("span", { class: cls }, seg.raw);
    });

    return h(
      "article",
      {
        class: `chat-msg${msg.isMine ? " is-mine" : ""}${mentionedMe ? " is-mentioned" : ""}`,
        dataset: { id: msg.id },
      },
      h("div", { class: "chat-msg-avatar" }, createAvatarEl(msg.nick, msg.avatar, "sm", msg.avatarHue)),
      h(
        "div",
        { class: "chat-msg-main" },
        h(
          "div",
          { class: "chat-msg-head" },
          h("span", { class: "chat-msg-author" },
            renderAuthorName(msg.nick, msg.username),
            (() => {
              const tm = getBlossomTierMeta(msg.premiumTier);
              return tm ? tierBadge(tm, { compact: true, className: "chat-role-badge" }) : null;
            })(),
            msg.role === "admin" ? h("span", { class: "badge accent chat-role-badge" }, "Адмін") : null,
            isPinnedMsg ? h("span", { class: "badge chat-role-badge chat-pinned-badge", title: "Закріплене повідомлення" }, icon("pin", "sm")) : null),
          h("div", { class: "chat-msg-actions" }, reactBtn, replyMentionBtn, pinBtn, deleteBtn),
        ),
        h("p", { class: "chat-msg-text" }, ...textNodes),
        reactionsRowEl,
      ),
      h("span", { class: "chat-msg-time num" }, formatClock(msg.createdAt)),
    );
  };

  const animateChatMessageExit = async (rowEl) => {
    if (!rowEl || !rowEl.isConnected) return;
    if (reducedMotionQuery?.matches || document.hidden || typeof rowEl.animate !== "function") {
      rowEl.remove();
      return;
    }

    const rect = rowEl.getBoundingClientRect();
    if (rect.height <= 0) {
      rowEl.remove();
      return;
    }

    const cs = getComputedStyle(rowEl);
    const gap = parseFloat(getComputedStyle(feedEl).rowGap) || 0;
    const collapseMarginProp = rowEl.nextElementSibling
      ? "marginBottom"
      : rowEl.previousElementSibling
        ? "marginTop"
        : null;

    rowEl.dataset.exiting = "true";
    rowEl.inert = true;

    const startFrame = {
      height: `${rect.height}px`,
      opacity: 1,
      transform: "translateY(0) scale(1)",
      paddingTop: cs.paddingTop,
      paddingBottom: cs.paddingBottom,
      borderTopWidth: cs.borderTopWidth,
      borderBottomWidth: cs.borderBottomWidth,
    };
    const midFrame = {
      offset: 0.45,
      height: `${rect.height}px`,
      opacity: 0,
      transform: "translateY(8px) scale(0.97)",
      paddingTop: cs.paddingTop,
      paddingBottom: cs.paddingBottom,
      borderTopWidth: cs.borderTopWidth,
      borderBottomWidth: cs.borderBottomWidth,
    };
    const endFrame = {
      height: "0px",
      opacity: 0,
      transform: "translateY(8px) scale(0.97)",
      paddingTop: "0px",
      paddingBottom: "0px",
      borderTopWidth: "0px",
      borderBottomWidth: "0px",
    };
    if (collapseMarginProp) {
      startFrame[collapseMarginProp] = "0px";
      midFrame[collapseMarginProp] = "0px";
      endFrame[collapseMarginProp] = `${-gap}px`;
    }

    const anim = rowEl.animate([startFrame, midFrame, endFrame], {
      duration: 360,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      fill: "forwards",
    });

    await Promise.race([
      anim.finished.catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 460)),
    ]);
    rowEl.remove();
  };

  const renderEmptyFeed = () => {
    feedEl.replaceChildren(
      h("div", { class: "empty chat-empty" }, icon("chat"), h("p", null, t.chat.empty)),
    );
    jumpBottomBtn.hidden = true;
  };

  const syncMessageGroups = () => {
    const messages = store.chat.messages || [];
    messages.forEach((msg, index) => {
      const row = renderedEls.get(msg.id);
      if (!row) return;
      row.classList.toggle("is-group-continuation", canGroupChatMessages(messages[index - 1], msg));
      row.classList.toggle("has-group-next", canGroupChatMessages(msg, messages[index + 1]));
    });
  };

  const patchRenderedMessages = (ids) => {
    if (!Array.isArray(ids) || !ids.length) return;
    const msgById = new Map((store.chat.messages || []).map((m) => [m.id, m]));
    for (const id of ids) {
      const prevEl = renderedEls.get(id);
      const msg = msgById.get(id);
      if (!prevEl || !msg) continue;
      const nextEl = renderMessageRow(msg);
      prevEl.replaceWith(nextEl);
      renderedEls.set(id, nextEl);
    }
    syncMessageGroups();
  };

  const renderMessages = (incomingMsg = null) => {
    const messages = store.chat.messages || [];
    const nextIds = messages.map((m) => m.id);
    const prevScrollTop = feedEl.scrollTop;
    const wasNearBottom = isNearBottom;
    const diff = diffChatMessageIds(renderedIds, nextIds);

    if (diff.kind === "noop" && feedEl.childNodes.length > 0) {
      refreshOrderCardsLive();
      return;
    }

    let appendedAnyMine = false;
    let hasIncomingAddition = Boolean(incomingMsg);

    if (diff.kind === "append") {
      const msgById = new Map(messages.map((m) => [m.id, m]));
      for (const id of diff.appendedIds) {
        const msg = msgById.get(id);
        if (!msg) continue;
        const rowEl = renderMessageRow(msg);
        renderedEls.set(id, rowEl);
        feedEl.appendChild(rowEl);
        if (msg.isMine) appendedAnyMine = true;
      }
      renderedIds = nextIds;
      hasIncomingAddition = true;
    } else if (diff.kind === "remove") {
      renderedIds = nextIds;
      const exitTasks = [];
      for (const id of diff.removedIds) {
        orderCards.delete(id);
        const rowEl = renderedEls.get(id);
        renderedEls.delete(id);
        if (rowEl) {
          exitTasks.push(animateChatMessageExit(rowEl));
        }
      }
      Promise.allSettled(exitTasks).then(() => {
        if (unmounted) return;
        syncMessageGroups();
        if (renderedIds.length === 0 && !feedEl.querySelector(".chat-msg")) {
          renderEmptyFeed();
        }
      });
      return;
    } else {
      renderedIds = nextIds;
      renderedEls.clear();
      orderCards.clear();
      if (!messages.length) {
        renderEmptyFeed();
        return;
      }
      const rows = messages.map((msg) => {
        const rowEl = renderMessageRow(msg);
        renderedEls.set(msg.id, rowEl);
        return rowEl;
      });
      feedEl.replaceChildren(...rows);
    }

    syncMessageGroups();

    const shouldStick = wasNearBottom || appendedAnyMine || Boolean(incomingMsg?.isMine);
    if (shouldStick) {
      requestAnimationFrame(() => {
        feedEl.scrollTop = feedEl.scrollHeight;
        isNearBottom = true;
        jumpBottomBtn.hidden = true;
      });
    } else {
      feedEl.scrollTop = prevScrollTop;
      if (hasIncomingAddition) {
        jumpBottomBtn.hidden = false;
      }
    }
  };

  const renderGuestBar = () => {
    const signedUser = store.session.user;
    if (signedUser) {
      guestBarEl.hidden = true;
      guestBarEl.replaceChildren();
      return;
    }
    const guestNick = store.nick?.trim();
    guestBarEl.hidden = false;
    guestBarEl.replaceChildren(
      h(
        "span",
        { class: "chat-guest-text" },
        guestNick ? `Ви пишете як гість «${guestNick}»` : t.chat.setNickHint,
      ),
      h(
        "div",
        { class: "chat-guest-actions" },
        h(
          "button",
          { type: "button", class: "btn subtle sm", onclick: () => openNickDialog() },
          t.chat.changeNick,
        ),
        h(
          "button",
          { type: "button", class: "btn subtle sm", onclick: () => openAuthDialog({ initialTab: "login" }) },
          "Увійти",
        ),
      ),
    );
  };

  const submitMessage = () => {
    const text = textarea.value.trim();
    if (!text) return;
    if (text.length > MAX_CHAT_LEN) {
      showToast(`Максимум ${MAX_CHAT_LEN} символів`, "err");
      return;
    }
    const nick = getDisplayNick().trim() || t.common.anonymous;
    const ok = wsSendChatMessage({ text, nick });
    if (ok) {
      textarea.value = "";
      autoResizeInput();
      committedMention = null;
      dismissedMentionStart = null;
      closeMention();
      isNearBottom = true;
    }
  };

  textarea.addEventListener("input", () => {
    autoResizeInput();
    syncMentionFromCaret();
  });

  textarea.addEventListener("click", syncMentionFromCaret);
  textarea.addEventListener("keyup", (e) => {
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
      syncMentionFromCaret();
    }
  });

  textarea.addEventListener("keydown", (e) => {
    if (isMentionOpen()) {
      if (e.key === "ArrowDown" && mentionMatches.length) {
        e.preventDefault();
        mentionIndex = (mentionIndex + 1) % mentionMatches.length;
        renderMentionPopover();
        return;
      }
      if (e.key === "ArrowUp" && mentionMatches.length) {
        e.preventDefault();
        mentionIndex = (mentionIndex - 1 + mentionMatches.length) % mentionMatches.length;
        renderMentionPopover();
        return;
      }
      if ((e.key === "Enter" || e.key === "Tab") && mentionMatches.length) {
        e.preventDefault();
        commitMention(mentionMatches[mentionIndex].nick);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismissedMentionStart = mentionCtx.start;
        closeMention();
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submitMessage();
    }
  });

  textarea.addEventListener("blur", () => {
    setTimeout(() => {
      if (document.activeElement !== textarea && !mentionPopover.contains(document.activeElement)) {
        closeMention();
      }
    }, 120);
  });

  const mentionTriggerBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle icon-only chat-mention-btn",
      title: t.chat.mentionBtn,
      "aria-label": t.chat.mentionBtn,
      onclick: () => {
        if (isMentionOpen()) {
          closeMention();
          textarea.focus();
          return;
        }
        const val = textarea.value;
        const pos = textarea.selectionStart ?? val.length;
        const before = val.slice(0, pos);
        const after = val.slice(pos);
        const needSpace = before && !/[\s([{"«',;:]$/.test(before);
        const ins = `${needSpace ? " " : ""}@`;
        textarea.value = `${before}${ins}${after}`;
        const nextPos = before.length + ins.length;
        textarea.focus();
        textarea.setSelectionRange(nextPos, nextPos);
        autoResizeInput();
        syncMentionFromCaret();
      },
    },
    icon("mention", "sm"),
  );

  const sendBtn = h(
    "button",
    {
      type: "button",
      class: "btn accent icon-only chat-send-btn",
      "aria-label": t.chat.send,
      title: `${t.chat.send} (Enter)`,
      onclick: submitMessage,
    },
    icon("send", "sm"),
  );

  const composerEl = h(
    "div",
    { class: "chat-composer" },
    mentionPopover,
    guestBarEl,
    h(
      "div",
      { class: "chat-composer-row" },
      mentionTriggerBtn,
      textarea,
      charCountEl,
      sendBtn,
    ),
  );

  const wrapper = h(
    "div",
    { class: `chat-widget is-${mode}` },
    pinnedBarEl,
    h("div", { class: "chat-feed-wrap" }, feedEl, jumpBottomBtn),
    composerEl,
  );

  container.replaceChildren(wrapper);
  renderPinnedBar();
  renderGuestBar();
  renderMessages();
  autoResizeInput();

  const unsubs = [
    subscribe("chat", (payload) => {
      if (payload && Array.isArray(payload.updatedIds)) {
        patchRenderedMessages(payload.updatedIds);
        return;
      }
      renderMessages(payload && payload.id ? payload : null);
    }),
    subscribe("chatReactions", (payload) => {
      if (!payload?.id) return;
      const host = reactionHosts.get(payload.id);
      if (host) renderReactionsRowContent(payload.id, payload.reactions, host);
    }),
    subscribe("chatPin", renderPinnedBar),
    subscribe("radio", refreshOrderCardsLive),
    subscribe("roomUsers", () => {
      if (isMentionOpen()) renderMentionPopover();
    }),
    subscribe("session", () => {
      renderPinnedBar();
      renderGuestBar();
      renderedIds = [];
      renderMessages();
    }),
    subscribe("nick", renderGuestBar),
  ];

  return {
    unmount() {
      unmounted = true;
      closeReactionPicker();
      reactionPickerEl.remove();
      document.removeEventListener("pointerdown", onGlobalPointerDown);
      window.removeEventListener("keydown", onGlobalKeyDown);
      unsubs.forEach((fn) => fn());
      renderedEls.clear();
      orderCards.clear();
      reactionHosts.clear();
      markChatActive(false);
    },
    insertMention,
    focusInput: () => textarea.focus(),
    isMentionOpen,
    closeMention,
  };
}
