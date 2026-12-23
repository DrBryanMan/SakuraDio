/** Pure chat helpers: room @mention autocomplete, message segmentation, and live queue status resolution. */

const PRE_MENTION_RE = /[\s([{"«',;:]/;
const POST_MENTION_RE = /[\s.,!?:;)\]}"»']/;
const ANON_NAMES = new Set(["анонім", "anonymous", ""]);

export function isAnonymousNick(nick) {
  return ANON_NAMES.has(String(nick || "").trim().toLowerCase());
}

/**
 * Detect whether cursor is positioned inside an active @mention token.
 * Supports multi-word nicknames (up to 30 chars, no newlines).
 */
export function findMentionContext(text, cursorPos) {
  const str = String(text ?? "");
  const pos = Math.max(0, Math.min(str.length, Number(cursorPos ?? str.length)));
  const before = str.slice(0, pos);
  const atIndex = before.lastIndexOf("@");
  if (atIndex === -1) return null;

  if (atIndex > 0 && !PRE_MENTION_RE.test(before[atIndex - 1])) {
    return null;
  }

  const query = before.slice(atIndex + 1);
  if (query.includes("\n") || query.includes("\r") || query.length > 30) {
    return null;
  }
  if (/^\s/.test(query) || /\s{2,}/.test(query)) {
    return null;
  }

  return {
    start: atIndex,
    end: pos,
    query,
  };
}

/**
 * Whether the mention popover should show an empty-state message when no users match.
 * Returns false once the query contains whitespace or post-mention punctuation, so normal
 * message text typed after a mention does not keep a "not found" popover open.
 */
export function shouldShowEmptyMentionState(query) {
  return !POST_MENTION_RE.test(String(query ?? ""));
}

/**
 * Filter online room users and registered accounts for @mention suggestions.
 * Online room users are ranked ahead of offline registered accounts.
 */
export function filterRoomUsersForMention(
  roomUsers,
  query = "",
  { limit = 8, registeredUsers = [], selfUsername = "" } = {},
) {
  const q = String(query || "").trimStart().toLowerCase();
  const selfNorm = String(selfUsername || "").trim().toLowerCase();
  const seen = new Set();
  const matches = [];

  const consider = (rawUser, isOnline) => {
    const nick = String(rawUser?.nick || rawUser?.username || "").trim();
    const norm = nick.toLowerCase();
    if (!nick || ANON_NAMES.has(norm) || seen.has(norm)) return;
    seen.add(norm);

    const uname = String(rawUser?.username || "").toLowerCase();
    let rank = 2;
    if (!q) {
      rank = 0;
    } else if (norm.startsWith(q) || (uname && uname.startsWith(q))) {
      rank = 0;
    } else if (norm.includes(q) || (uname && uname.includes(q))) {
      rank = 1;
    } else {
      return;
    }

    const user = isOnline
      ? { ...rawUser, nick, online: rawUser?.online !== false }
      : {
          ...rawUser,
          nick,
          username: rawUser?.username || nick,
          online: false,
          listening: false,
          isSelf: Boolean(rawUser?.isSelf || (selfNorm && (norm === selfNorm || uname === selfNorm))),
        };

    matches.push({ user, rank });
  };

  for (const user of roomUsers || []) {
    consider(user, true);
  }
  for (const user of registeredUsers || []) {
    consider(user, false);
  }

  matches.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (Boolean(a.user.isSelf) !== Boolean(b.user.isSelf)) return a.user.isSelf ? 1 : -1;
    const aOnline = a.user.online !== false;
    const bOnline = b.user.online !== false;
    if (aOnline !== bOnline) return aOnline ? -1 : 1;
    if (Boolean(a.user.listening) !== Boolean(b.user.listening)) return a.user.listening ? -1 : 1;
    return String(a.user.nick).localeCompare(String(b.user.nick), "uk");
  });

  return matches.slice(0, limit).map((m) => m.user);
}

/**
 * Insert @nick into text at the active mention context and return updated text & caret position.
 */
export function applyMentionReplacement(text, context, nick) {
  const str = String(text ?? "");
  const cleanNick = String(nick || "").trim();
  if (!context || !cleanNick) return { text: str, cursor: str.length };

  const prefix = str.slice(0, context.start);
  const suffix = str.slice(context.end);
  const needsSpace = !suffix.startsWith(" ");
  const inserted = `@${cleanNick}${needsSpace ? " " : ""}`;
  return {
    text: `${prefix}${inserted}${suffix}`,
    cursor: prefix.length + inserted.length,
  };
}

/**
 * Split chat text into plain text and verified @mention tokens for safe DOM rendering.
 */
export function splitTextWithMentions(text, mentions = []) {
  const str = String(text ?? "");
  if (!str) return [];
  if (!Array.isArray(mentions) || !mentions.length || !str.includes("@")) {
    return [{ type: "text", value: str }];
  }

  const candidates = [];
  const seen = new Set();
  for (const m of mentions) {
    const nick = String(m?.nick || "").trim();
    if (!nick) continue;
    const norm = nick.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    candidates.push({
      norm,
      nick,
      username: m?.username ? String(m.username) : null,
    });
  }
  if (!candidates.length) return [{ type: "text", value: str }];
  candidates.sort((a, b) => b.nick.length - a.nick.length);

  const lower = str.toLowerCase();
  const segments = [];
  let cursor = 0;
  let idx = 0;

  while (idx < str.length) {
    const atPos = lower.indexOf("@", idx);
    if (atPos === -1) break;
    if (atPos > 0 && !PRE_MENTION_RE.test(str[atPos - 1])) {
      idx = atPos + 1;
      continue;
    }

    const afterAt = atPos + 1;
    let matched = null;
    for (const cand of candidates) {
      const endPos = afterAt + cand.norm.length;
      if (endPos > str.length) continue;
      if (lower.slice(afterAt, endPos) !== cand.norm) continue;
      if (endPos < str.length && !POST_MENTION_RE.test(str[endPos])) continue;
      matched = { cand, endPos };
      break;
    }

    if (matched) {
      if (atPos > cursor) {
        segments.push({ type: "text", value: str.slice(cursor, atPos) });
      }
      segments.push({
        type: "mention",
        nick: matched.cand.nick,
        username: matched.cand.username,
        raw: str.slice(atPos, matched.endPos),
      });
      cursor = matched.endPos;
      idx = matched.endPos;
    } else {
      idx = atPos + 1;
    }
  }

  if (cursor < str.length) {
    segments.push({ type: "text", value: str.slice(cursor) });
  }
  return segments;
}

/**
 * Whether an incoming chat message should increment the unread indicator.
 * Excludes own messages and automatic track order cards (which auto-prune).
 */
export function shouldCountMessageAsUnread(msg) {
  if (!msg || msg.isMine) return false;
  return msg.kind !== "order";
}

/**
 * Determine whether a chat message mentions the current user.
 */
export function isMessageMentioningUser(msg, { nick = "", username = "" } = {}) {
  const mentions = msg?.mentions;
  if (!Array.isArray(mentions) || !mentions.length) return false;
  const targets = new Set();
  for (const val of [username, nick]) {
    const norm = String(val || "").trim().toLowerCase();
    if (norm && !ANON_NAMES.has(norm)) targets.add(norm);
  }
  if (!targets.size) return false;
  return mentions.some((m) => {
    const mNick = String(m?.nick || "").trim().toLowerCase();
    const mUser = String(m?.username || "").trim().toLowerCase();
    return (mNick && targets.has(mNick)) || (mUser && targets.has(mUser));
  });
}

/**
 * Resolve live queue position, vote count, and boost/unvote capability for an automatic order message.
 */
export function resolveOrderMessageLiveState(orderMsg, radioState) {
  const trackId = orderMsg?.trackId || orderMsg?.order?.trackId || null;
  const queue = Array.isArray(radioState?.queue) ? radioState.queue : [];
  const clientHasVote = queue.some((item) => (item.votes || []).some((v) => v.isMine));

  if (trackId) {
    const idx = queue.findIndex((item) => item.id === trackId);
    if (idx !== -1) {
      const item = queue[idx];
      const votes = Array.isArray(item.votes) ? item.votes : [];
      const isMine = votes.some((v) => v.isMine);
      return {
        status: "queued",
        position: idx + 1,
        votesCount: Number(item.votesCount || votes.length || 1),
        votes,
        isMine,
        clientHasVote,
        canBoost: !isMine && !clientHasVote,
        queueItem: item,
      };
    }
    if (radioState?.current?.id === trackId) {
      return {
        status: "playing",
        position: 0,
        votesCount: 0,
        votes: [],
        isMine: false,
        clientHasVote,
        canBoost: false,
        queueItem: null,
      };
    }
  }

  return {
    status: "finished",
    position: null,
    votesCount: Number(orderMsg?.order?.initialVotesCount || 0),
    votes: [],
    isMine: false,
    clientHasVote,
    canBoost: false,
    queueItem: null,
  };
}

/** Whether adjacent text messages have the same identifiable author. */
export function canGroupChatMessages(previous, current) {
  if (!previous || !current || previous.kind !== "text" || current.kind !== "text") return false;
  if (previous.username || current.username) {
    return Boolean(previous.username && current.username &&
      previous.username.toLowerCase() === current.username.toLowerCase());
  }
  const nick = String(previous.nick || "").trim().toLowerCase();
  return Boolean(nick && nick !== "анонім" && nick === String(current.nick || "").trim().toLowerCase() &&
    previous.avatarHue === current.avatarHue && previous.isMine === current.isMine);
}

/**
 * Classify transitions between previously rendered chat message IDs and incoming IDs
 * so live appends and deletions animate cleanly without full-feed rebuilds.
 */
export function diffChatMessageIds(prevIds, nextIds) {
  const prev = Array.isArray(prevIds) ? prevIds : [];
  const next = Array.isArray(nextIds) ? nextIds : [];

  if (prev.length === next.length && prev.every((id, idx) => id === next[idx])) {
    return { kind: "noop", removedIds: [], appendedIds: [] };
  }

  if (
    prev.length > 0 &&
    next.length > prev.length &&
    prev.every((id, idx) => id === next[idx])
  ) {
    return {
      kind: "append",
      removedIds: [],
      appendedIds: next.slice(prev.length),
    };
  }

  if (prev.length > 0 && next.length < prev.length) {
    const nextSet = new Set(next);
    const keptFromPrev = [];
    const removedIds = [];
    for (const id of prev) {
      if (nextSet.has(id)) {
        keptFromPrev.push(id);
      } else {
        removedIds.push(id);
      }
    }
    if (
      keptFromPrev.length === next.length &&
      keptFromPrev.every((id, idx) => id === next[idx])
    ) {
      return {
        kind: "remove",
        removedIds,
        appendedIds: [],
      };
    }
  }

  return {
    kind: "replace",
    removedIds: [],
    appendedIds: [],
  };
}

/**
 * Filter out order cards whose track has finished playing and is no longer queued.
 * Returns the original array reference when no items are removed.
 */
export function pruneFinishedOrderMessages(messages, radioState) {
  if (!Array.isArray(messages) || !messages.length) return messages;
  let next = null;
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const isFinishedOrder =
      msg?.kind === "order" && resolveOrderMessageLiveState(msg, radioState).status === "finished";
    if (isFinishedOrder) {
      if (next === null) next = messages.slice(0, i);
    } else if (next !== null) {
      next.push(msg);
    }
  }
  return next ?? messages;
}

/**
 * Apply a live guest nickname/avatarHue update to matching guest messages in-place.
 * Never mutates messages authored by registered users (messages with a non-empty `username`).
 */
export function applyGuestNickUpdateToMessages(messages, messageIds, newNick, avatarHue = undefined) {
  if (!Array.isArray(messages) || !Array.isArray(messageIds) || !messageIds.length) {
    return { messages: messages || [], updatedIds: [] };
  }
  const cleanNick = String(newNick || "").trim() || "Анонім";
  const hasHue = typeof avatarHue === "number" && Number.isFinite(avatarHue);
  const normalizedHue = hasHue ? ((Math.round(avatarHue) % 360) + 360) % 360 : null;
  const idSet = new Set(messageIds.map((id) => String(id)));
  const updatedIds = [];

  for (const item of messages) {
    if (!item || !idSet.has(String(item.id)) || item.username) continue;
    let changed = false;
    if (item.nick !== cleanNick) {
      item.nick = cleanNick;
      changed = true;
    }
    if (hasHue && item.avatarHue !== normalizedHue) {
      item.avatarHue = normalizedHue;
      changed = true;
    }
    if (changed) {
      updatedIds.push(item.id);
    }
  }
  return { messages, updatedIds };
}

/**
 * Format remaining guest nick cooldown milliseconds into a concise Ukrainian duration string.
 */
export function formatGuestCooldownRemaining(nextChangeMs, nowMs = Date.now()) {
  const diffSec = Math.ceil((Number(nextChangeMs || 0) - Number(nowMs || 0)) / 1000);
  if (!Number.isFinite(diffSec) || diffSec <= 0) return "";
  const totalMins = Math.max(1, Math.ceil(diffSec / 60));
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours > 0 && mins > 0) return `${hours} год ${mins} хв`;
  if (hours > 0) return `${hours} год`;
  return `${mins} хв`;
}

/** Combined SakuraDio chat reaction emoji palette (all 18 approved emojis). */
export const CHAT_REACTION_EMOJIS = Object.freeze([
  "🌸",
  "🔥",
  "❤️",
  "💜",
  "😂",
  "😭",
  "👍",
  "👏",
  "😮",
  "🤯",
  "😢",
  "👀",
  "💀",
  "🫡",
  "⚡",
  "🎉",
  "🎧",
  "🎶",
]);

/** Format hover tooltip for a chat reaction pill showing who reacted. */
export function formatReactionTooltip(reaction) {
  if (!reaction || typeof reaction !== "object") return "";
  const nicks = Array.isArray(reaction.nicks) ? reaction.nicks.filter(Boolean) : [];
  const total = Number(reaction.count || nicks.length || 0);
  if (!nicks.length) return reaction.isMine ? "Прибрати реакцію" : "Додати реакцію";
  const extra = Math.max(0, total - nicks.length);
  const names = extra > 0 ? `${nicks.join(", ")} та ще ${extra}` : nicks.join(", ");
  return `${reaction.emoji} ${names}`;
}
