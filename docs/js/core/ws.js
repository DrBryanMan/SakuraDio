/** WebSocket real-time client with exponential backoff, presence sync, and server clock skew sync. */

import { getAdminBearer, isCrossOriginBackend, wsUrl } from "./config.js";
import { fetchCatalog, fetchSession } from "./api.js";
import {
  applyGuestNickUpdateToMessages,
  isMessageMentioningUser,
  pruneFinishedOrderMessages,
  shouldCountMessageAsUnread,
} from "./chat-logic.js";
import { applyGuestState, emit, getDisplayNick, store, subscribe } from "./store.js";
import { applyHolidayTimerConfig, applyHolidayTimerStyle } from "./theme.js";
import {
  handleIncomingWsNotification,
  isInAppNotificationToastsEnabled,
  isNotificationKindEnabled,
} from "./notifications.js";
import { showToast } from "../components/toast.js";

const MAX_CHAT_MESSAGES_IN_STORE = 150;

let socket = null;
let reconnectTimer = null;
let backoffMs = 1000;
const MAX_BACKOFF_MS = 15000;
let closedManually = false;
let boundUserId = null;
let lastSentListening = null;
let hooksWired = false;

function hearingLive() {
  const a = store.audio;
  return Boolean(a.listening && !a.loading && a.volume > 0 && !a.muted && store.stream.activeId === "live");
}

function wirePresenceHooks() {
  if (hooksWired) return;
  hooksWired = true;
  setInterval(() => { if (hearingLive() || lastSentListening) wsSendPresence(hearingLive()); }, 15000);

  // Send live listening status whenever playback starts/stops
  subscribe("audio", () => {
    const isListening = hearingLive();
    if (isListening !== lastSentListening) {
      wsSendPresence(isListening);
    }
  });

  // Reconnect WS when participant logs in or out so WS binds to the updated userId
  subscribe("session", () => {
    const curUid = store.session.user?.id || null;
    if (socket && curUid !== boundUserId) {
      reconnectWsFresh();
    }
  });

  // Sync local guest nick changes into room presence for @mentions (skip echoes from server sync)
  subscribe("nick", (payload) => {
    if (payload?.fromServer) return;
    if (!store.session.user) {
      wsIdentifyChatNick(store.nick);
    }
  });
}

export function wsIdentifyChatNick(nick) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  try {
    socket.send(JSON.stringify({ type: "chat_identify", nick: String(nick || "").trim().slice(0, 30) }));
    return true;
  } catch {
    return false;
  }
}

export function wsSendPresence(listening) {
  const flag = Boolean(listening);
  lastSentListening = flag;
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  try {
    socket.send(JSON.stringify({ type: "presence", listening: flag }));
    return true;
  } catch {
    return false;
  }
}

export function connectWs() {
  wirePresenceHooks();
  closedManually = false;
  clearTimeout(reconnectTimer);
  if (socket) {
    try {
      socket.close();
    } catch {}
    socket = null;
  }

  boundUserId = store.session.user?.id || null;
  store.wsStatus = backoffMs > 1000 ? "reconnecting" : "connecting";
  emit("wsStatus");

  let url;
  try {
    url = wsUrl(store.clientId, getAdminBearer(), store.session.user ? "" : store.nick);
  } catch {
    scheduleReconnect();
    return;
  }

  const ws = new WebSocket(url);
  socket = ws;
  let sequence = 0;
  let revision = 0;

  ws.addEventListener("open", () => {
    backoffMs = 1000;
    store.wsStatus = "connected";
    emit("wsStatus");
    const bearer = getAdminBearer();
    if (bearer && isCrossOriginBackend()) {
      try {
        ws.send(JSON.stringify({ type: "auth", token: bearer }));
      } catch {}
    }
    wsSendPresence(hearingLive());
  });

  ws.addEventListener("message", (evt) => {
    let msg;
    try {
      msg = JSON.parse(evt.data);
    } catch {
      return;
    }
    if (socket !== ws || !msg || typeof msg !== "object") return;
    if (Number.isSafeInteger(msg.sequence)) {
      if (msg.sequence <= sequence) return;
      if (msg.sequence !== sequence + 1) sendWsMessage({ type: "resync" });
      sequence = msg.sequence;
    }
    if (msg.type === "state" && Number.isSafeInteger(msg.stateRevision)) {
      if (msg.stateRevision < revision) return;
      revision = msg.stateRevision;
    }

    if (msg.type === "rewards_changed") {
      fetchSession();
      return;
    }
    if (msg.type === "telegram_status") {
      if (store.session.user && (!msg.userId || msg.userId === store.session.user.id)) {
        const linked = Boolean(msg.hasTelegram);
        store.session.user = {
          ...store.session.user,
          hasTelegram: linked,
          telegramUsername: linked ? msg.telegramUsername || null : null,
          telegramLinkedAt: linked ? msg.telegramLinkedAt || Date.now() : null,
        };
        emit("session");
        showToast(
          linked
            ? `Telegram${msg.telegramUsername ? ` (@${msg.telegramUsername})` : ""} успішно прив'язано!`
            : "Telegram відв'язано від профілю",
          linked ? "ok" : "info",
        );
      }
      return;
    }
    if (msg.type === "notification" && msg.notification) {
      handleIncomingWsNotification(msg.notification);
      return;
    }
    if (msg.type === "hello") {
      if (typeof msg.serverTime === "number") {
        store.clockOffsetMs = msg.serverTime - Date.now();
      }
      if (msg.guest && !store.session.user) {
        applyGuestState(msg.guest, { syncNick: true });
      }
      return;
    }

    if (msg.type === "presence") {
      if (store.session.user && msg.userId === store.session.user.id) {
        store.session.user = {
          ...store.session.user,
          presence: msg.presence || store.session.user.presence,
          lastSeenAt: msg.lastSeenAt || store.session.user.lastSeenAt,
        };
      }
      emit("presence", msg);
      return;
    }

    if (msg.type === "chat_history") {
      const incoming = Array.isArray(msg.messages) ? msg.messages : [];
      store.chat.messages = incoming.slice(-MAX_CHAT_MESSAGES_IN_STORE);
      store.chat.pinnedMessage = msg.pinnedMessage || null;
      store.chat.roomUsers = Array.isArray(msg.roomUsers) ? msg.roomUsers : store.chat.roomUsers;
      store.chat.anonymousCount = Number(msg.anonymousCount || 0);
      store.chat.loaded = true;
      emit("chat");
      emit("chatPin");
      emit("roomUsers");
      return;
    }

    if (msg.type === "room_users") {
      store.chat.roomUsers = Array.isArray(msg.users) ? msg.users : [];
      store.chat.anonymousCount = Number(msg.anonymousCount || 0);
      emit("roomUsers");
      return;
    }

    if (msg.type === "chat_message" && msg.message) {
      const incoming = msg.message;
      const existsIdx = store.chat.messages.findIndex((m) => m.id === incoming.id);
      if (existsIdx >= 0) {
        store.chat.messages[existsIdx] = incoming;
        emit("chat", { updatedIds: [incoming.id] });
        return;
      } else {
        store.chat.messages.push(incoming);
        if (store.chat.messages.length > MAX_CHAT_MESSAGES_IN_STORE) {
          store.chat.messages.splice(0, store.chat.messages.length - MAX_CHAT_MESSAGES_IN_STORE);
        }
        if (store.chat.activeViewCount === 0 && shouldCountMessageAsUnread(incoming)) {
          store.chat.unreadCount += 1;
          const mentionedMe = isMessageMentioningUser(incoming, {
            nick: getDisplayNick(),
            username: store.session.user?.username || "",
          });
          if (mentionedMe) {
            store.chat.unreadMentions += 1;
            if (isInAppNotificationToastsEnabled() && isNotificationKindEnabled("chat_mention")) {
              showToast(`@${incoming.nick} згадав(ла) вас у чаті`, "info");
            }
          }
          emit("chatUnread");
        }
      }
      emit("chat", incoming);
      return;
    }

    if (msg.type === "chat_nick_update" && Array.isArray(msg.messageIds) && msg.nick) {
      const { updatedIds } = applyGuestNickUpdateToMessages(
        store.chat.messages,
        msg.messageIds,
        msg.nick,
        typeof msg.avatarHue === "number" ? msg.avatarHue : undefined,
      );
      if (updatedIds.length > 0) {
        emit("chat", { updatedIds });
      }
      return;
    }

    if (msg.type === "chat_delete" && msg.id) {
      const prevLen = store.chat.messages.length;
      store.chat.messages = store.chat.messages.filter((m) => m.id !== msg.id);
      if (store.chat.pinnedMessage?.id === msg.id) {
        store.chat.pinnedMessage = null;
        emit("chatPin");
      }
      if (store.chat.messages.length !== prevLen) {
        emit("chat");
      }
      return;
    }

    if (msg.type === "chat_reactions" && msg.id) {
      const reactions = Array.isArray(msg.reactions) ? msg.reactions : [];
      const target = store.chat.messages.find((m) => m.id === msg.id);
      if (target) {
        target.reactions = reactions;
      }
      if (store.chat.pinnedMessage?.id === msg.id) {
        store.chat.pinnedMessage = { ...store.chat.pinnedMessage, reactions };
      }
      emit("chatReactions", { id: msg.id, reactions });
      return;
    }

    if (msg.type === "chat_pinned") {
      const pinned = msg.message || null;
      store.chat.pinnedMessage = pinned;
      const pinnedId = pinned?.id || null;
      const updatedIds = [];
      for (const m of store.chat.messages) {
        const nextPinned = Boolean(pinnedId && m.id === pinnedId);
        if (Boolean(m.isPinned) !== nextPinned) {
          m.isPinned = nextPinned;
          updatedIds.push(m.id);
        }
      }
      emit("chatPin", pinned);
      if (updatedIds.length > 0) {
        emit("chat", { updatedIds });
      }
      return;
    }

    if (msg.type === "live_reaction" && msg.emoji) {
      if (msg.liveReactions && typeof msg.liveReactions === "object") {
        store.radio.liveReactions = msg.liveReactions;
      }
      emit("liveReaction", msg);
      return;
    }

    if (msg.type === "state") {
      if (typeof msg.serverTime === "number") {
        store.clockOffsetMs = msg.serverTime - Date.now();
      }
      if (typeof msg.betaFreeBlossom === "boolean" && store.session.betaFreeBlossom !== msg.betaFreeBlossom) {
        store.session.betaFreeBlossom = msg.betaFreeBlossom;
        emit("session");
      }
      if (msg.holidayTimer && typeof msg.holidayTimer === "object") {
        applyHolidayTimerConfig(msg.holidayTimer);
      } else if (typeof msg.holidayTimerStyle === "string") {
        applyHolidayTimerStyle(msg.holidayTimerStyle);
      }
      store.radio = {
        broadcastPaused: Boolean(msg.broadcastPaused),
        canPrepareOrder: Boolean(msg.canPrepareOrder),
        current: msg.current || null,
        upcoming: msg.upcoming || null,
        queue: Array.isArray(msg.queue) ? msg.queue : [],
        cooldownTrackIds: Array.isArray(msg.cooldownTrackIds) ? msg.cooldownTrackIds : [],
        cooldowns: msg.cooldowns && typeof msg.cooldowns === "object" ? msg.cooldowns : {},
        cooldownSeconds:
          typeof msg.cooldownSeconds === "number" ? msg.cooldownSeconds : store.radio.cooldownSeconds,
        animeCooldowns: msg.animeCooldowns && typeof msg.animeCooldowns === "object" ? msg.animeCooldowns : {},
        animeCooldownSeconds:
          typeof msg.animeCooldownSeconds === "number"
            ? msg.animeCooldownSeconds
            : store.radio.animeCooldownSeconds,
        stats: msg.stats || { recentRequests: [], recentPlays: [], trackRequestCounts: {}, trackPlayCounts: {} },
        catalogVersion: Number(msg.catalogVersion || 0),
        liveReactions:
          msg.liveReactions && typeof msg.liveReactions === "object"
            ? msg.liveReactions
            : { trackId: msg.current?.id || "", counts: {}, mine: [] },
        listenersCount: Number(msg.listenersCount || 0),
        activePlaylist: msg.activePlaylist || null,
        nightMode: msg.nightMode || null,
        smartMix: msg.smartMix || null,
        voteSkip: msg.voteSkip
          ? { ...msg.voteSkip, _receivedAt: Date.now() }
          : null,
      };
      if (store.chat.messages.length > 0) {
        const pruned = pruneFinishedOrderMessages(store.chat.messages, store.radio);
        if (pruned !== store.chat.messages) {
          store.chat.messages = pruned;
          emit("chat");
        }
      }
      emit("radio");

      // Refresh catalog only when version changed
      if (
        store.radio.catalogVersion > 0 &&
        store.radio.catalogVersion !== store.catalog.catalogVersion
      ) {
        fetchCatalog(store.radio.catalogVersion).catch(() => {});
      }
      return;
    }

    if (msg.type === "error" && msg.message) {
      showToast(msg.message, "err");
      return;
    }

    if ((msg.type === "event" || msg.type === "toast") && msg.message) {
      showToast(msg.message, "info");
    }
  });

  ws.addEventListener("close", () => {
    if (socket !== ws) return;
    socket = null;
    if (!closedManually) {
      scheduleReconnect();
    }
  });

  ws.addEventListener("error", () => {
    // Close event handles reconnect
  });
}

function scheduleReconnect() {
  store.wsStatus = "reconnecting";
  emit("wsStatus");
  clearTimeout(reconnectTimer);
  const wait = backoffMs;
  backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2);
  reconnectTimer = setTimeout(() => {
    if (!closedManually) connectWs();
  }, wait);
}

export function reconnectWsFresh() {
  backoffMs = 1000;
  connectWs();
}

export function sendWsMessage(payload) {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    showToast("Немає підключення до етеру. Зачекайте перепідключення…", "err");
    return false;
  }
  socket.send(JSON.stringify(payload));
  return true;
}

const WS_REQUEST_DEDUPE_MS = 800;
let lastTrackRequestKey = "";
let lastTrackRequestAt = 0;

export function wsPrepareOrder(trackId) {
  if (store.radio.canPrepareOrder && socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "prepare_order", trackId }));
  }
}

export function wsRequestTrack({ trackId, queueItemId, nick, target = "", message = "", blossom = false }) {
  const now = Date.now();
  const key = `${trackId}::${Boolean(blossom)}`;
  if (key === lastTrackRequestKey && now - lastTrackRequestAt < WS_REQUEST_DEDUPE_MS) {
    return false;
  }
  const sent = sendWsMessage({
    type: "request",
    trackId,
    queueItemId,
    nick: nick || "Анонім",
    target: target || null,
    message: message || null,
    blossom: Boolean(blossom),
  });
  if (sent) {
    lastTrackRequestKey = key;
    lastTrackRequestAt = now;
  }
  return sent;
}

export function wsUnvote() {
  return sendWsMessage({ type: "unvote" });
}

export function wsSendChatMessage({ text, nick = "" }) {
  return sendWsMessage({
    type: "chat_send",
    text: String(text || ""),
    nick: String(nick || "").trim() || "Анонім",
  });
}

export function wsDeleteChatMessage(id) {
  return sendWsMessage({ type: "chat_delete", id: String(id || "") });
}

export function wsToggleChatReaction(id, emoji) {
  return sendWsMessage({
    type: "chat_react",
    id: String(id || ""),
    emoji: String(emoji || ""),
  });
}

export function wsPinChatMessage(id, pinned = true) {
  return sendWsMessage({
    type: "chat_pin",
    id: String(id || ""),
    pinned: Boolean(pinned),
  });
}

export function wsSendLiveReaction(emoji) {
  return sendWsMessage({
    type: "live_reaction",
    emoji: String(emoji || ""),
  });
}

export function wsToggleVoteSkip() {
  return sendWsMessage({ type: "voteskip_toggle" });
}
