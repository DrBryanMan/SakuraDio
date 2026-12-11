import asyncio
from datetime import timedelta

import pytest
from sqlalchemy import select

from backend.db.models import RewardLedger, User, utcnow


@pytest.mark.asyncio
async def test_exchange_debits_balance_and_extends_active_tier(test_env):
    client = test_env["client"]
    sf = test_env["session_factory"]
    registration = await client.post("/api/auth/register", json={"username": "PetalUser", "password": "password123"})
    assert registration.status_code == 201
    user_id = registration.json()["user"]["id"]
    headers = {"X-CSRF-Token": registration.json()["csrfToken"]}
    assert (await client.post("/api/me/premium/exchange", headers=headers)).status_code == 400

    async with sf() as session:
        user = await session.get(User, user_id)
        user.blossom_balance = 20
        await session.commit()

    first = await client.post("/api/me/premium/exchange", headers=headers)
    assert first.status_code == 200
    data = first.json()["user"]
    assert data["blossomBalance"] == 10
    assert data["premiumTier"] == "sakura"
    assert data["isPremium"] is True
    expiry = data["premiumExpiresAt"]

    async with sf() as session:
        user = await session.get(User, user_id)
        user.premium_tier = "lotus"
        await session.commit()

    second = await client.post("/api/me/premium/exchange", headers=headers)
    assert second.status_code == 200
    data = second.json()["user"]
    assert data["blossomBalance"] == 0
    assert data["premiumTier"] == "lotus"
    assert data["premiumExpiresAt"] == expiry + 7 * 24 * 60 * 60 * 1000
    assert (await client.post("/api/me/premium/exchange", headers=headers)).status_code == 400
    async with sf() as session:
        entries = (await session.execute(select(RewardLedger).where(RewardLedger.user_id == user_id, RewardLedger.kind == "premium_exchange"))).scalars().all()
        assert len(entries) == 2
        assert all(entry.blossom_delta == -10 and entry.premium_days == 7 for entry in entries)


@pytest.mark.asyncio
async def test_expired_premium_restarts_as_sakura_and_guest_is_rejected(test_env):
    client = test_env["client"]
    assert (await client.post("/api/me/premium/exchange")).status_code == 401
    registration = await client.post("/api/auth/register", json={"username": "ExpiredUser", "password": "password123"})
    user_id = registration.json()["user"]["id"]
    async with test_env["session_factory"]() as session:
        user = await session.get(User, user_id)
        user.blossom_balance = 10
        user.premium_tier = "lotus"
        user.premium_expires_at = utcnow() - timedelta(days=1)
        await session.commit()
    response = await client.post("/api/me/premium/exchange", headers={"X-CSRF-Token": registration.json()["csrfToken"]})
    assert response.status_code == 200
    assert response.json()["user"]["premiumTier"] == "sakura"


@pytest.mark.asyncio
async def test_simultaneous_exchange_cannot_spend_same_petals_twice(test_env):
    client = test_env["client"]
    registration = await client.post("/api/auth/register", json={"username": "ConcurrentUser", "password": "password123"})
    user_id = registration.json()["user"]["id"]
    async with test_env["session_factory"]() as session:
        user = await session.get(User, user_id)
        user.blossom_balance = 10
        await session.commit()
    headers = {"X-CSRF-Token": registration.json()["csrfToken"]}
    results = await asyncio.gather(*(client.post("/api/me/premium/exchange", headers=headers) for _ in range(2)))
    assert sorted(response.status_code for response in results) == [200, 400]
