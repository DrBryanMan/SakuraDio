"""In-App Notification Center service: persist, query, mark read, and push live via WebSocket."""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.models import UserNotification

logger = logging.getLogger(__name__)

MAX_NOTIFICATIONS_PER_USER = 100
VALID_NOTIFICATION_KINDS = frozenset(
    {
        "discovery",
        "order_playing",
        "order_next",
        "dedication",
        "follow",
        "wall_post",
        "chat_mention",
        "achievement",
        "system",
    }
)


def serialize_notification(row: UserNotification) -> dict[str, Any]:
    return {
        "id": row.id,
        "kind": row.kind,
        "title": row.title,
        "body": row.body or "",
        "link": row.link,
        "actorUsername": row.actor_username,
        "actorAvatar": row.actor_avatar,
        "isRead": bool(row.is_read),
        "createdAt": int(row.created_at.timestamp() * 1000) if row.created_at else 0,
    }


async def create_notification(
    session: AsyncSession,
    *,
    user_id: str | None,
    kind: str,
    title: str,
    body: str = "",
    link: str | None = None,
    actor_username: str | None = None,
    actor_avatar: str | None = None,
) -> dict[str, Any] | None:
    """Create and flush a persistent UserNotification row; returns serialized dict."""
    if not user_id or not str(title or "").strip():
        return None

    clean_kind = kind if kind in VALID_NOTIFICATION_KINDS else "system"
    row = UserNotification(
        user_id=str(user_id),
        kind=clean_kind,
        title=str(title).strip()[:160],
        body=str(body or "").strip()[:400],
        link=(str(link).strip()[:256] if link else None),
        actor_username=(str(actor_username).strip()[:64] if actor_username else None),
        actor_avatar=(str(actor_avatar).strip()[:256] if actor_avatar else None),
        is_read=False,
    )
    session.add(row)
    await session.flush()

    # Keep table bounded per user (prune oldest beyond MAX_NOTIFICATIONS_PER_USER)
    overflow_ids = (
        await session.execute(
            select(UserNotification.id)
            .where(UserNotification.user_id == str(user_id))
            .order_by(UserNotification.created_at.desc(), UserNotification.id.desc())
            .offset(MAX_NOTIFICATIONS_PER_USER)
        )
    ).scalars().all()
    if overflow_ids:
        await session.execute(
            delete(UserNotification).where(UserNotification.id.in_(overflow_ids))
        )

    return serialize_notification(row)


async def push_notification_live(user_id: str | None, payload: dict[str, Any] | None) -> None:
    """Push a notification dict over WebSocket and enqueue Telegram delivery if linked."""
    if not user_id or not payload:
        return
    try:
        from backend.services.radio import radio_engine

        await radio_engine.send_to_user(
            str(user_id),
            {"type": "notification", "notification": payload},
        )
    except Exception as exc:
        logger.debug("Live notification push failed for %s: %s", user_id, exc)
    try:
        from backend.services.telegram import enqueue_telegram_notification

        enqueue_telegram_notification(str(user_id), payload)
    except Exception as exc:
        logger.debug("Telegram notification enqueue failed for %s: %s", user_id, exc)


async def count_unread_notifications(session: AsyncSession, user_id: str) -> int:
    val = await session.scalar(
        select(func.count(UserNotification.id)).where(
            UserNotification.user_id == user_id,
            UserNotification.is_read.is_(False),
        )
    )
    return int(val or 0)


async def list_notifications(
    session: AsyncSession,
    user_id: str,
    *,
    limit: int = 40,
    unread_only: bool = False,
) -> dict[str, Any]:
    capped_limit = max(1, min(100, int(limit)))
    stmt = (
        select(UserNotification)
        .where(UserNotification.user_id == user_id)
        .order_by(UserNotification.created_at.desc(), UserNotification.id.desc())
        .limit(capped_limit)
    )
    if unread_only:
        stmt = stmt.where(UserNotification.is_read.is_(False))
    rows = (await session.execute(stmt)).scalars().all()
    unread_count = await count_unread_notifications(session, user_id)
    return {
        "items": [serialize_notification(r) for r in rows],
        "unreadCount": unread_count,
    }


async def mark_notifications_read(
    session: AsyncSession,
    user_id: str,
    *,
    notification_id: str | None = None,
) -> int:
    stmt = update(UserNotification).where(
        UserNotification.user_id == user_id,
        UserNotification.is_read.is_(False),
    )
    if notification_id:
        stmt = stmt.where(UserNotification.id == notification_id)
    await session.execute(stmt.values(is_read=True))
    await session.commit()
    return await count_unread_notifications(session, user_id)


async def clear_read_notifications(session: AsyncSession, user_id: str) -> int:
    res = await session.execute(
        delete(UserNotification).where(
            UserNotification.user_id == user_id,
            UserNotification.is_read.is_(True),
        )
    )
    await session.commit()
    return int(res.rowcount or 0)
