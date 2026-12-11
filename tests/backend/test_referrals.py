"""Referral codes, registration attribution, and rewards."""

import pytest
from httpx import ASGITransport, AsyncClient

from backend.db.models import User
from backend.services.rewards import reward_referral_on_play


@pytest.mark.asyncio
async def test_existing_user_gets_code_and_referral_rewards_once(test_env):
    client = test_env["client"]
    sf = test_env["session_factory"]
    assert (await client.get("/api/me/referrals")).status_code == 401
    result = await client.post("/api/auth/register", json={"username": "Referrer", "password": "password123"})
    assert result.status_code == 201
    referrer_id = result.json()["user"]["id"]
    assert (await client.get("/api/me/referrals")).json() == {"total": 0, "items": [], "hasMore": False}
    async with sf() as session:
        user = await session.get(User, referrer_id)
        user.referral_code = None
        await session.commit()

    session_result = await client.get("/api/session")
    assert session_result.status_code == 200
    code = session_result.json()["user"]["referralCode"]
    assert code
    async with sf() as session:
        assert (await session.get(User, referrer_id)).referral_code == code

    async with AsyncClient(transport=ASGITransport(app=test_env["app"]), base_url="http://test") as newcomer:
        result = await newcomer.post("/api/auth/register", json={"username": "Newcomer", "password": "password123", "referralCode": code})
        assert result.status_code == 201
        newcomer_id = result.json()["user"]["id"]
        assert (await newcomer.get("/api/me/referrals")).json()["items"] == []

    pending = (await client.get("/api/me/referrals")).json()
    assert pending == {"total": 1, "items": [{"username": "Newcomer", "rewarded": False}], "hasMore": False}

    async with sf() as session:
        assert (await session.get(User, newcomer_id)).referred_by_user_id == referrer_id
        await reward_referral_on_play(session, newcomer_id)
        await session.commit()
        await reward_referral_on_play(session, newcomer_id)
        await session.commit()
        assert (await session.get(User, referrer_id)).blossom_balance == 10
        assert (await session.get(User, newcomer_id)).blossom_balance == 10

    rewarded = (await client.get("/api/me/referrals")).json()
    assert rewarded["items"] == [{"username": "Newcomer", "rewarded": True}]


@pytest.mark.asyncio
async def test_existing_hikka_login_does_not_apply_referral(test_env, monkeypatch):
    async def fake_exchange(_reference):
        return {"reference": "hikka-existing", "username": "HikkaUser", "avatar": None, "cover": None}

    monkeypatch.setattr("backend.routers.auth.exchange_hikka_oauth_code", fake_exchange)
    app = test_env["app"]
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        first = await client.post("/api/auth/hikka/exchange", json={"requestReference": "first-reference"})
        assert first.status_code == 200
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        again = await client.post("/api/auth/hikka/exchange", json={"requestReference": "second-reference", "referralCode": "INVALID"})
        assert again.status_code == 200
