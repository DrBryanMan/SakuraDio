"""Best-effort Telegram reminders for expiring Premium subscriptions."""
from __future__ import annotations

import logging
from datetime import timedelta

import httpx
from sqlalchemy import select

from backend.config import settings
from backend.db.database import async_session_factory
from backend.db.models import RewardLedger, User, utcnow

logger = logging.getLogger(__name__)


async def send_premium_expiry_reminders() -> int:
    if not settings.backup_telegram_bot_token or not settings.backup_telegram_chat_id:
        return 0
    now = utcnow()
    sent = 0
    async with async_session_factory() as session:
        users = (await session.execute(select(User).where(User.premium_expires_at.is_not(None), User.premium_expires_at > now))).scalars().all()
        for user in users:
            expires = user.premium_expires_at
            if expires.tzinfo is None:
                expires = expires.replace(tzinfo=now.tzinfo)
            days = (expires.date() - now.date()).days
            if days not in {0, 3}:
                continue
            kind = f"premium_reminder_{days}d"
            duplicate = (await session.execute(select(RewardLedger.id).where(RewardLedger.user_id == user.id, RewardLedger.kind == kind, RewardLedger.note == expires.date().isoformat()))).scalar_one_or_none()
            if duplicate:
                continue
            text = f"{'⚠️' if days == 0 else '🌸'} Premium {user.username} завершується {'сьогодні' if days == 0 else 'через 3 дні'} ({expires.date().isoformat()})."
            try:
                async with httpx.AsyncClient(timeout=10) as client:
                    response = await client.post(f"https://api.telegram.org/bot{settings.backup_telegram_bot_token}/sendMessage", data={"chat_id": settings.backup_telegram_chat_id, "text": text})
                    response.raise_for_status()
                session.add(RewardLedger(user_id=user.id, kind=kind, note=expires.date().isoformat()))
                sent += 1
            except Exception as exc:
                logger.warning("Premium reminder Telegram send failed: %s", exc)
        if sent:
            await session.commit()
    return sent
