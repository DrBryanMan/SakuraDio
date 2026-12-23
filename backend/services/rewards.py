"""Premium, blossom, referral and promo business rules."""
from __future__ import annotations

import secrets
from datetime import timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import case, func, select, update
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.orm import attributes
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.models import QueueItem, QueueVote, PromoCampaign, PromoRedemption, RewardLedger, User, utcnow

PREMIUM_WEIGHTS = {"sakura": 3, "peony": 5, "lotus": 10}
TIER_META = {
    "sakura": {"name": "Sakura", "icon": "🌸", "weight": 3},
    "peony": {"name": "Peony", "icon": "🪻", "weight": 5},
    "lotus": {"name": "Lotus", "icon": "🪷", "weight": 10},
}


def active_premium_tier(user: User, *, now=None) -> str | None:
    now = now or utcnow()
    if user.premium_tier in PREMIUM_WEIGHTS and user.premium_expires_at:
        expires = user.premium_expires_at
        if expires.tzinfo is None:
            expires = expires.replace(tzinfo=now.tzinfo)
        if expires > now:
            return user.premium_tier
    return None


def vote_weight(user: User | None) -> int:
    tier = active_premium_tier(user) if user else None
    return PREMIUM_WEIGHTS.get(tier or "", 1)


def premium_payload(user: User) -> dict:
    tier = active_premium_tier(user)
    expires = user.premium_expires_at
    if expires and expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    return {
        "premiumTier": tier,
        "premiumExpiresAt": int(expires.timestamp() * 1000) if expires else None,
        "premiumWeight": vote_weight(user),
        "blossomBalance": int(user.blossom_balance or 0),
        "referralCode": user.referral_code,
        "tierMeta": TIER_META.get(tier) if tier else None,
    }


async def add_ledger(session: AsyncSession, user: User, kind: str, *, blossom_delta: int = 0,
                     premium_tier: str | None = None, premium_days: int | None = None,
                     note: str | None = None, operation: str | None = None) -> bool:
    """The receipt and conditional balance update share the caller's transaction."""
    await session.flush()
    entry = insert(RewardLedger).values(
        user_id=user.id, kind=kind, blossom_delta=blossom_delta, premium_tier=premium_tier,
        premium_days=premium_days, note=(note or "")[:240] or None, operation=operation,
    ).on_conflict_do_nothing(index_elements=["operation"]).returning(RewardLedger.id)
    if (await session.scalar(entry)) is None:
        return False
    if blossom_delta:
        balance = await session.scalar(
            update(User).where(User.id == user.id, User.blossom_balance + blossom_delta >= 0)
            .values(blossom_balance=User.blossom_balance + blossom_delta)
            .execution_options(synchronize_session=False).returning(User.blossom_balance)
        )
        if balance is None:
            raise HTTPException(status_code=409, detail="Недостатньо пелюсток")
        attributes.set_committed_value(user, "blossom_balance", balance)
    return True


async def refund_tracks(session, track_ids, reason="Трек недоступний"):
    # Serialize with playback/deletion before reading receipts, including FK cascades.
    ids = await session.scalars(update(QueueItem).where(QueueItem.track_id.in_(track_ids))
                                .values(target=QueueItem.target).returning(QueueItem.id))
    votes = await session.execute(select(QueueVote, User).join(User, User.id == QueueVote.user_id)
                                  .where(QueueVote.queue_item_id.in_(list(ids)), QueueVote.is_blossom))
    for vote, user in votes:
        if await add_ledger(session, user, "blossom_refund", blossom_delta=1, note=reason,
                            operation=f"refund:{vote.receipt}"):
            session.info.setdefault("refunds", set()).add(user.id)


async def ensure_referral_code(session: AsyncSession, user: User) -> str:
    if user.referral_code:
        return user.referral_code
    while True:
        code = secrets.token_urlsafe(6).replace("-", "").replace("_", "").upper()[:10]
        exists = (await session.execute(select(User.id).where(User.referral_code == code))).scalar_one_or_none()
        if not exists:
            user.referral_code = code
            return code


async def bind_referrer(session: AsyncSession, user: User, code: str | None) -> None:
    clean = (code or "").strip().upper()
    if not clean or user.referred_by_user_id:
        return
    referrer = (await session.execute(select(User).where(User.referral_code == clean))).scalar_one_or_none()
    if not referrer or referrer.id == user.id:
        raise HTTPException(status_code=400, detail="Некоректний реферальний код")
    user.referred_by_user_id = referrer.id


async def grant_premium(session: AsyncSession, user: User, tier: str, days: int = 30, *, kind: str = "admin_premium", note: str | None = None) -> None:
    if tier not in PREMIUM_WEIGHTS or days < 1 or days > 3660:
        raise HTTPException(status_code=400, detail="Некоректний рівень або строк Premium")
    now = utcnow()
    expires = user.premium_expires_at
    if expires and expires.tzinfo is None:
        expires = expires.replace(tzinfo=now.tzinfo)
    base = expires if expires and expires > now else now
    user.premium_tier = tier
    user.premium_expires_at = base + timedelta(days=days)
    await add_ledger(session, user, kind, premium_tier=tier, premium_days=days, note=note)


async def exchange_petals_for_premium(session: AsyncSession, user_id: str) -> User:
    """Debit the balance atomically and apply the exchange in the same transaction."""
    new_balance = await session.scalar(
        update(User)
        .where(User.id == user_id, User.blossom_balance >= 10)
        .values(blossom_balance=User.blossom_balance - 10)
        .execution_options(synchronize_session=False)
        .returning(User.blossom_balance)
    )
    if new_balance is None:
        if await session.get(User, user_id) is None:
            raise HTTPException(status_code=404, detail="Профіль не знайдено")
        raise HTTPException(status_code=400, detail="Для обміну потрібно 10 пелюсток")

    user = await session.get(User, user_id)
    attributes.set_committed_value(user, "blossom_balance", new_balance)
    tier = active_premium_tier(user) or "sakura"
    now = utcnow()
    expires = user.premium_expires_at
    if expires and expires.tzinfo is None:
        expires = expires.replace(tzinfo=now.tzinfo)
    user.premium_tier = tier
    user.premium_expires_at = (expires if expires and expires > now else now) + timedelta(days=7)
    session.add(RewardLedger(user_id=user.id, kind="premium_exchange", blossom_delta=-10, premium_tier=tier, premium_days=7))
    return user


async def grant_hikka_bonus(session: AsyncSession, user: User) -> None:
    if user.hikka_bonus_granted_at:
        return
    user.hikka_bonus_granted_at = utcnow()
    await add_ledger(
        session,
        user,
        "hikka_bonus",
        blossom_delta=10,
        note="Бонус за вхід через Hikka",
        operation=f"hikka:{user.id}",
    )


async def reward_referral_on_play(session: AsyncSession, user_id: str | None) -> None:
    if not user_id:
        return
    user = await session.get(User, user_id)
    if not user or not user.referred_by_user_id or user.referral_rewarded_at:
        return
    referrer = await session.get(User, user.referred_by_user_id)
    if not referrer:
        return
    user.referral_rewarded_at = utcnow()
    if await add_ledger(session, user, "referral_newcomer", blossom_delta=10, note=f"Referral by {referrer.username}", operation=f"new:{user.id}"):
        session.info.setdefault("refunds", set()).add(user.id)
    if await add_ledger(session, referrer, "referral_referrer", blossom_delta=10, note=f"Referral: {user.username}", operation=f"refer:{user.id}"):
        session.info.setdefault("refunds", set()).add(referrer.id)


async def redeem_promo(session: AsyncSession, user: User, code: str) -> PromoCampaign:
    clean = (code or "").strip().upper()
    await session.execute(update(PromoCampaign).where(PromoCampaign.code == clean).values(code=clean))
    promo = (await session.execute(select(PromoCampaign).where(PromoCampaign.code == clean).with_for_update())).scalar_one_or_none()
    now = utcnow()
    if not promo or not promo.is_active or (promo.starts_at and promo.starts_at.replace(tzinfo=timezone.utc) > now) or (promo.ends_at and promo.ends_at.replace(tzinfo=timezone.utc) < now):
        raise HTTPException(status_code=404, detail="Промокод недійсний або завершився")
    prior = await session.get(PromoRedemption, {"promo_id": promo.id, "user_id": user.id})
    if prior:
        raise HTTPException(status_code=409, detail="Ви вже активували цю кампанію")
    used = (await session.execute(select(func.count()).select_from(PromoRedemption).where(PromoRedemption.promo_id == promo.id))).scalar_one()
    if promo.max_redemptions is not None and used >= promo.max_redemptions:
        raise HTTPException(status_code=409, detail="Ліміт активацій промокоду вичерпано")
    session.add(PromoRedemption(promo_id=promo.id, user_id=user.id))
    if promo.blossom_amount:
        await add_ledger(session, user, "promo", blossom_delta=promo.blossom_amount, note=promo.code)
    if promo.premium_tier and promo.premium_days:
        await grant_premium(session, user, promo.premium_tier, promo.premium_days, kind="promo", note=promo.code)
    return promo


def _dt_to_ms(dt) -> int | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


async def list_petal_transactions(
    session: AsyncSession,
    user_id: str,
    *,
    direction: str = "all",
    offset: int = 0,
    limit: int = 20,
) -> dict:
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Профіль не знайдено")

    clean_direction = (direction or "all").strip().lower()
    if clean_direction not in {"all", "earned", "spent"}:
        clean_direction = "all"

    base_filter = (RewardLedger.user_id == user_id, RewardLedger.blossom_delta != 0)
    summary_row = (
        await session.execute(
            select(
                func.count(RewardLedger.id),
                func.coalesce(func.sum(case((RewardLedger.blossom_delta > 0, 1), else_=0)), 0),
                func.coalesce(func.sum(case((RewardLedger.blossom_delta < 0, 1), else_=0)), 0),
                func.coalesce(func.sum(case((RewardLedger.blossom_delta > 0, RewardLedger.blossom_delta), else_=0)), 0),
                func.coalesce(func.sum(case((RewardLedger.blossom_delta < 0, -RewardLedger.blossom_delta), else_=0)), 0),
            ).where(*base_filter)
        )
    ).one()

    all_count = int(summary_row[0] or 0)
    earned_count = int(summary_row[1] or 0)
    spent_count = int(summary_row[2] or 0)
    total_earned = int(summary_row[3] or 0)
    total_spent = int(summary_row[4] or 0)

    filters = list(base_filter)
    if clean_direction == "earned":
        filters.append(RewardLedger.blossom_delta > 0)
        filtered_total = earned_count
    elif clean_direction == "spent":
        filters.append(RewardLedger.blossom_delta < 0)
        filtered_total = spent_count
    else:
        filtered_total = all_count

    rows = (
        await session.execute(
            select(RewardLedger)
            .where(*filters)
            .order_by(RewardLedger.created_at.desc(), RewardLedger.id.desc())
            .offset(offset)
            .limit(limit)
        )
    ).scalars().all()

    items = [
        {
            "id": row.id,
            "kind": row.kind,
            "delta": int(row.blossom_delta),
            "note": row.note,
            "premiumTier": row.premium_tier,
            "premiumDays": row.premium_days,
            "createdAt": _dt_to_ms(row.created_at),
        }
        for row in rows
    ]
    return {
        "balance": int(user.blossom_balance or 0),
        "totalEarned": total_earned,
        "totalSpent": total_spent,
        "direction": clean_direction,
        "counts": {
            "all": all_count,
            "earned": earned_count,
            "spent": spent_count,
        },
        "total": filtered_total,
        "items": items,
        "hasMore": offset + len(items) < filtered_total,
    }
