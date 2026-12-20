"""Room chat service: validation, room-scoped @mentions, serialization, and DB persistence."""

from __future__ import annotations

import json
import re
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import delete, desc, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from backend.db.models import ChatMessage, ChatMessageReaction, GuestProfile, User, utcnow
from backend.services.guests import is_anonymous_nick
from backend.services.rewards import active_premium_tier

CHAT_HISTORY_LIMIT = 80
CHAT_MAX_TEXT_LEN = 500
CHAT_MAX_NICK_LEN = 30
CHAT_REACTION_EMOJIS: tuple[str, ...] = (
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
)
CHAT_REACTION_EMOJI_SET = frozenset(CHAT_REACTION_EMOJIS)


def make_reactor_key(*, user_id: str | None = None, client_id: str | None = None) -> str | None:
    if user_id:
        return f"u:{user_id}"
    if client_id:
        return f"c:{client_id}"
    return None


def serialize_chat_reactions(
    reactions: list[ChatMessageReaction] | None,
    *,
    reactor_key: str | None = None,
) -> list[dict[str, Any]]:
    if not reactions:
        return []
    grouped: dict[str, dict[str, Any]] = {}
    for row in sorted(reactions, key=lambda r: (r.created_at or datetime.min.replace(tzinfo=timezone.utc), r.id)):
        em = row.emoji
        entry = grouped.get(em)
        if entry is None:
            entry = {"emoji": em, "count": 0, "isMine": False, "nicks": []}
            grouped[em] = entry
        entry["count"] += 1
        if reactor_key and row.reactor_key == reactor_key:
            entry["isMine"] = True
        nick = (row.reactor_nick or "").strip()
        if nick and len(entry["nicks"]) < 8 and nick not in entry["nicks"]:
            entry["nicks"].append(nick)
    return list(grouped.values())

_CONTROL_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_MULTI_NEWLINE_RE = re.compile(r"\n{3,}")
_PRE_MENTION_CHARS = set(" \t\r\n([{\"«',;:")
_POST_MENTION_CHARS = set(" \t\r\n.,!?:;)]}\"»'")


def _dt_to_ms(dt: datetime | None) -> int:
    if dt is None:
        return 0
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


def sanitize_chat_text(raw: str) -> str:
    """Clean control characters, normalize newlines, and clamp length."""
    cleaned = _CONTROL_CHARS_RE.sub("", str(raw or "").replace("\r\n", "\n").replace("\r", "\n"))
    cleaned = _MULTI_NEWLINE_RE.sub("\n\n", cleaned).strip()
    if len(cleaned) > CHAT_MAX_TEXT_LEN:
        cleaned = cleaned[:CHAT_MAX_TEXT_LEN].rstrip()
    return cleaned


def extract_room_mentions(
    text: str,
    room_users: list[dict[str, Any]],
    *,
    registered_users: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Extract @mentions matching users currently in the room or registered accounts.

    Matches longer display names first so names containing spaces are handled accurately.
    """
    if not text or "@" not in text or (not room_users and not registered_users):
        return []

    candidates: list[tuple[str, str, str | None]] = []
    seen_keys: set[str] = set()
    # Registered accounts first so they always carry their canonical username.
    for source in (registered_users or (), room_users or ()):
        for user in source:
            nick = str(user.get("nick") or user.get("username") or "").strip()
            username = user.get("username")
            if not nick or is_anonymous_nick(nick):
                continue
            norm = nick.casefold()
            if norm in seen_keys:
                continue
            seen_keys.add(norm)
            candidates.append((norm, nick, str(username) if username else None))

    if not candidates:
        return []

    candidates.sort(key=lambda item: len(item[1]), reverse=True)
    text_lower = text.casefold()
    text_len = len(text_lower)
    matched: list[dict[str, Any]] = []
    matched_norms: set[str] = set()

    idx = 0
    while idx < text_len:
        at_pos = text_lower.find("@", idx)
        if at_pos == -1:
            break
        if at_pos > 0 and text_lower[at_pos - 1] not in _PRE_MENTION_CHARS:
            idx = at_pos + 1
            continue

        after_at = at_pos + 1
        found = False
        for norm, nick, username in candidates:
            end_pos = after_at + len(norm)
            if end_pos > text_len:
                continue
            if text_lower[after_at:end_pos] != norm:
                continue
            if end_pos < text_len and text_lower[end_pos] not in _POST_MENTION_CHARS:
                continue
            if norm not in matched_norms:
                matched_norms.add(norm)
                matched.append({"nick": nick, "username": username})
            idx = end_pos
            found = True
            break

        if not found:
            idx = at_pos + 1

    return matched


def serialize_chat_message(
    msg: ChatMessage,
    *,
    client_id: str | None = None,
    user_id: str | None = None,
    guest_id: str | None = None,
) -> dict[str, Any]:
    """Serialize a ChatMessage safely (never exposes foreign clientIds)."""
    mentions: list[dict[str, Any]] = []
    if msg.mentions_json:
        try:
            loaded = json.loads(msg.mentions_json)
            if isinstance(loaded, list):
                mentions = loaded
        except Exception:
            mentions = []

    order_meta: dict[str, Any] | None = None
    playlist_meta: dict[str, Any] | None = None
    if msg.kind == "order" and msg.meta_json:
        try:
            loaded_meta = json.loads(msg.meta_json)
            if isinstance(loaded_meta, dict):
                order_meta = loaded_meta
        except Exception:
            order_meta = None
    elif msg.kind == "playlist" and msg.meta_json:
        try:
            loaded_meta = json.loads(msg.meta_json)
            if isinstance(loaded_meta, dict):
                playlist_meta = loaded_meta
        except Exception:
            playlist_meta = None

    author_user = msg.user
    author_guest = None if author_user else msg.guest
    if author_user:
        nick = author_user.username
        username = author_user.username
        avatar = author_user.avatar
        avatar_hue = None
        role = author_user.role
        premium_tier = active_premium_tier(author_user)
    else:
        nick = (author_guest.current_nick or "Анонім") if author_guest else msg.nick
        username = None
        avatar = None
        avatar_hue = int(author_guest.avatar_hue) % 360 if author_guest else None
        role = "guest"
        premium_tier = None

    is_mine = bool(
        (client_id and msg.client_id and msg.client_id == client_id)
        or (user_id and msg.user_id and msg.user_id == user_id)
        or (guest_id and msg.guest_id and msg.guest_id == guest_id)
    )
    reactor_key = make_reactor_key(user_id=user_id, client_id=client_id)
    try:
        raw_reactions = list(msg.reactions or [])
    except Exception:
        raw_reactions = []

    return {
        "id": msg.id,
        "kind": msg.kind,
        "nick": nick,
        "username": username,
        "avatar": avatar,
        "avatarHue": avatar_hue,
        "role": role,
        "premiumTier": premium_tier,
        "text": msg.text,
        "mentions": mentions,
        "trackId": msg.track_id,
        "order": order_meta,
        "playlist": playlist_meta,
        "isPinned": bool(getattr(msg, "is_pinned", False)),
        "pinnedAt": _dt_to_ms(getattr(msg, "pinned_at", None)) if getattr(msg, "pinned_at", None) else None,
        "reactions": serialize_chat_reactions(raw_reactions, reactor_key=reactor_key),
        "createdAt": _dt_to_ms(msg.created_at),
        "isMine": is_mine,
    }


async def load_registered_mention_users(
    session: AsyncSession,
    *,
    include_profile: bool = True,
) -> list[dict[str, Any]]:
    """Return lightweight list of registered users available for chat @mentions."""
    if not include_profile:
        usernames = (await session.execute(select(User.username))).scalars().all()
        return [
            {"nick": username, "username": username}
            for username in usernames
            if username and not is_anonymous_nick(username)
        ]

    rows = (
        await session.execute(
            select(User.username, User.avatar, User.role).order_by(User.username_normalized)
        )
    ).all()
    return [
        {
            "nick": username,
            "username": username,
            "avatar": avatar,
            "role": role,
        }
        for username, avatar, role in rows
        if username and not is_anonymous_nick(username)
    ]


async def load_recent_chat_messages(
    session: AsyncSession,
    *,
    limit: int = CHAT_HISTORY_LIMIT,
) -> list[ChatMessage]:
    clamped = max(1, min(200, int(limit)))
    stmt = (
        select(ChatMessage)
        .options(
            selectinload(ChatMessage.user),
            selectinload(ChatMessage.guest),
            selectinload(ChatMessage.reactions),
        )
        .order_by(desc(ChatMessage.created_at))
        .limit(clamped)
    )
    rows = list((await session.execute(stmt)).scalars().all())
    rows.reverse()
    return rows


async def load_pinned_chat_message(session: AsyncSession) -> ChatMessage | None:
    stmt = (
        select(ChatMessage)
        .where(ChatMessage.is_pinned.is_(True))
        .options(
            selectinload(ChatMessage.user),
            selectinload(ChatMessage.guest),
            selectinload(ChatMessage.reactions),
        )
        .order_by(desc(ChatMessage.pinned_at), desc(ChatMessage.created_at))
        .limit(1)
    )
    return (await session.execute(stmt)).scalar_one_or_none()


async def toggle_chat_message_reaction(
    session: AsyncSession,
    *,
    message_id: str,
    emoji: str,
    reactor_key: str,
    reactor_nick: str,
    user_id: str | None = None,
) -> list[ChatMessageReaction]:
    existing = (
        await session.execute(
            select(ChatMessageReaction).where(
                ChatMessageReaction.message_id == message_id,
                ChatMessageReaction.emoji == emoji,
                ChatMessageReaction.reactor_key == reactor_key,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        await session.delete(existing)
    else:
        session.add(
            ChatMessageReaction(
                message_id=message_id,
                emoji=emoji,
                reactor_key=reactor_key,
                reactor_nick=(reactor_nick or "Анонім").strip()[:32] or "Анонім",
                user_id=user_id,
            )
        )
    await session.flush()
    rows = (
        await session.execute(
            select(ChatMessageReaction).where(ChatMessageReaction.message_id == message_id)
        )
    ).scalars().all()
    return list(rows)


async def set_chat_message_pinned(
    session: AsyncSession,
    *,
    message_id: str,
    pinned: bool,
) -> ChatMessage | None:
    msg = (
        await session.execute(
            select(ChatMessage)
            .where(ChatMessage.id == message_id)
            .options(
                selectinload(ChatMessage.user),
                selectinload(ChatMessage.guest),
                selectinload(ChatMessage.reactions),
            )
        )
    ).scalar_one_or_none()
    if msg is None:
        return None
    if pinned:
        await session.execute(
            update(ChatMessage)
            .where(ChatMessage.is_pinned.is_(True), ChatMessage.id != message_id)
            .values(is_pinned=False, pinned_at=None)
        )
        msg.is_pinned = True
        msg.pinned_at = utcnow()
        await session.flush()
        return msg
    msg.is_pinned = False
    msg.pinned_at = None
    await session.flush()
    return None


async def create_text_chat_message(
    session: AsyncSession,
    *,
    client_id: str | None,
    user: User | None,
    nick: str,
    text: str,
    mentions: list[dict[str, Any]],
    guest: GuestProfile | None = None,
) -> ChatMessage:
    msg = ChatMessage(
        kind="text",
        client_id=client_id,
        guest_id=guest.id if (guest and not user) else None,
        user_id=user.id if user else None,
        nick=user.username if user else nick,
        text=text,
        mentions_json=json.dumps(mentions, ensure_ascii=False) if mentions else None,
    )
    msg.user = user
    msg.guest = None if user else guest
    session.add(msg)
    await session.flush()
    return msg


async def create_playlist_chat_message(
    session: AsyncSession,
    *,
    client_id: str | None,
    user: User | None,
    nick: str,
    playlist_summary: dict[str, Any],
    comment: str = "",
    guest: GuestProfile | None = None,
) -> ChatMessage:
    clean_comment = sanitize_chat_text(comment)[:160].strip() if comment else ""
    title = str(playlist_summary.get("title") or "Плейлист")
    meta = {
        "playlistId": playlist_summary.get("id"),
        "title": title,
        "description": playlist_summary.get("description"),
        "cover": playlist_summary.get("cover"),
        "previewPosters": list(playlist_summary.get("previewPosters") or [])[:4],
        "ownerUsername": playlist_summary.get("ownerUsername"),
        "isOfficial": bool(playlist_summary.get("isOfficial")),
        "tracksCount": int(playlist_summary.get("tracksCount") or 0),
        "totalDuration": float(playlist_summary.get("totalDuration") or 0.0),
        "comment": clean_comment or None,
    }
    msg = ChatMessage(
        kind="playlist",
        client_id=client_id,
        guest_id=guest.id if (guest and not user) else None,
        user_id=user.id if user else None,
        nick=user.username if user else nick,
        text=clean_comment or f"Поділився плейлистом «{title}»",
        meta_json=json.dumps(meta, ensure_ascii=False),
    )
    msg.user = user
    msg.guest = None if user else guest
    session.add(msg)
    await session.flush()
    return msg


async def create_order_chat_message(
    session: AsyncSession,
    *,
    client_id: str | None,
    user: User | None,
    nick: str,
    track_data: dict[str, Any],
    target: str | None = None,
    message: str | None = None,
    queue_position: int | None = None,
    votes_count: int = 1,
    guest: GuestProfile | None = None,
) -> ChatMessage:
    meta = {
        "trackId": track_data.get("id"),
        "title": track_data.get("title") or "",
        "artistDisplay": track_data.get("artistDisplay") or "",
        "animeTitle": track_data.get("animeTitle") or "",
        "animePoster": track_data.get("animePoster"),
        "type": track_data.get("type"),
        "typeLabel": track_data.get("typeLabel"),
        "target": target,
        "message": message,
        "initialPosition": queue_position,
        "initialVotesCount": votes_count,
    }
    msg = ChatMessage(
        kind="order",
        client_id=client_id,
        guest_id=guest.id if (guest and not user) else None,
        user_id=user.id if user else None,
        nick=user.username if user else nick,
        text=f"Замовив «{meta['title']}»",
        track_id=track_data.get("id"),
        meta_json=json.dumps(meta, ensure_ascii=False),
    )
    msg.user = user
    msg.guest = None if user else guest
    session.add(msg)
    await session.flush()
    return msg


async def delete_chat_message_by_id(session: AsyncSession, message_id: str) -> bool:
    msg = await session.get(ChatMessage, message_id)
    if msg is None:
        return False
    await session.delete(msg)
    await session.flush()
    return True


async def delete_expired_chat_messages(session: AsyncSession, *, retention_days: int, now: datetime | None = None) -> list[str]:
    """Remove expired chat history and return IDs for connected clients."""
    cutoff = (now or datetime.now(timezone.utc)) - timedelta(days=max(1, retention_days))
    result = await session.execute(
        delete(ChatMessage).where(ChatMessage.created_at < cutoff).returning(ChatMessage.id)
    )
    return list(result.scalars())


async def delete_finished_order_chat_messages(
    session: AsyncSession,
    *,
    active_track_ids: set[str],
) -> list[str]:
    """Delete automatic order chat cards whose track is no longer playing or queued."""
    stmt = select(ChatMessage).where(ChatMessage.kind == "order")
    if active_track_ids:
        stmt = stmt.where(
            or_(ChatMessage.track_id.is_(None), ChatMessage.track_id.not_in(active_track_ids))
        )
    rows = (await session.execute(stmt)).scalars().all()
    if not rows:
        return []
    deleted_ids = [row.id for row in rows]
    for row in rows:
        await session.delete(row)
    await session.flush()
    return deleted_ids
