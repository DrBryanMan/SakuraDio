from datetime import datetime, timedelta, timezone

import pytest
import sqlalchemy as sa
from sqlalchemy import select

from backend.db.models import RewardLedger, User
from backend.services.rewards import add_ledger
from backend.services.security import create_session_token
from backend.services.users import upsert_hikka_user


@pytest.mark.asyncio
async def test_petal_transactions_require_auth_and_filter_properly(test_env):
    client = test_env["client"]
    sf = test_env["session_factory"]

    assert (await client.get("/api/me/petals/transactions")).status_code == 401

    async with sf() as session:
        user = await upsert_hikka_user(
            session,
            {"reference": "hikka-tx-001", "username": "HikkaTxUser"},
        )
        # Add spend, refund, admin adjustment, and 0-delta internal entries
        await add_ledger(session, user, "blossom_spend", blossom_delta=-1, note="Idol", operation="spend:tx1")
        await add_ledger(session, user, "blossom_refund", blossom_delta=1, note="Відкликано заявку", operation="refund:tx1")
        await add_ledger(session, user, "admin_blossom", blossom_delta=5, note="Подарунок")
        # 0-delta internal entries must NOT appear in petal transactions
        session.add(RewardLedger(user_id=user.id, kind="premium_expiring_3d", blossom_delta=0, note="2026-12-30"))
        session.add(RewardLedger(user_id=user.id, kind="admin_premium_revoke", blossom_delta=0, note="Premium відкликано"))
        await session.commit()
        user_id = user.id

    token, _ = create_session_token(role="user", user_id=user_id)
    client.cookies.set("sakuradio_session", token)

    res_all = await client.get("/api/me/petals/transactions")
    assert res_all.status_code == 200
    body = res_all.json()
    assert body["balance"] == 15
    assert body["totalEarned"] == 16
    assert body["totalSpent"] == 1
    assert body["counts"] == {"all": 4, "earned": 3, "spent": 1}
    assert body["total"] == 4
    assert body["hasMore"] is False
    kinds = [item["kind"] for item in body["items"]]
    assert "hikka_bonus" in kinds
    assert "premium_expiring_3d" not in kinds
    assert "admin_premium_revoke" not in kinds

    res_earned = await client.get("/api/me/petals/transactions?direction=earned")
    assert res_earned.status_code == 200
    assert res_earned.json()["total"] == 3
    assert all(item["delta"] > 0 for item in res_earned.json()["items"])

    res_spent = await client.get("/api/me/petals/transactions?direction=spent")
    assert res_spent.status_code == 200
    assert res_spent.json()["total"] == 1
    assert res_spent.json()["items"][0]["kind"] == "blossom_spend"
    assert res_spent.json()["items"][0]["delta"] == -1

    res_page = await client.get("/api/me/petals/transactions?limit=2&offset=0")
    assert res_page.status_code == 200
    assert len(res_page.json()["items"]) == 2
    assert res_page.json()["hasMore"] is True


@pytest.mark.asyncio
async def test_legacy_hikka_user_gets_initial_bonus_idempotently_on_login(test_env):
    sf = test_env["session_factory"]

    async with sf() as session:
        legacy = User(
            username="LegacyHikka",
            username_normalized="legacyhikka",
            nick_source="hikka",
            hikka_reference="hikka-legacy-42",
            hikka_username="LegacyHikka",
            blossom_balance=0,
            hikka_bonus_granted_at=None,
        )
        session.add(legacy)
        await session.commit()
        legacy_id = legacy.id

    # First Hikka login after rewards rollout grants the +10 bonus
    async with sf() as session:
        user = await upsert_hikka_user(
            session,
            {"reference": "hikka-legacy-42", "username": "LegacyHikka"},
        )
        await session.commit()
        assert user.id == legacy_id
        assert user.blossom_balance == 10
        assert user.hikka_bonus_granted_at is not None

    # Second Hikka login must NOT grant again
    async with sf() as session:
        user = await upsert_hikka_user(
            session,
            {"reference": "hikka-legacy-42", "username": "LegacyHikka"},
        )
        await session.commit()
        assert user.blossom_balance == 10
        rows = (
            await session.execute(
                select(RewardLedger).where(
                    RewardLedger.user_id == legacy_id,
                    RewardLedger.kind == "hikka_bonus",
                )
            )
        ).scalars().all()
        assert len(rows) == 1
        assert rows[0].blossom_delta == 10


@pytest.mark.asyncio
async def test_admin_blossom_rejects_zero_delta(test_env):
    client = test_env["client"]

    reg = await client.post("/api/auth/register", json={"username": "ZeroTarget", "password": "password123"})
    assert reg.status_code == 201
    target_id = reg.json()["user"]["id"]

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    res = await client.post(
        f"/api/admin/rewards/users/{target_id}/blossom",
        json={"amount": 0, "reason": "noop"},
        headers=headers,
    )
    assert res.status_code == 400


@pytest.mark.asyncio
async def test_user_petal_transactions_visible_to_owner_and_admin_only(test_env):
    client = test_env["client"]
    sf = test_env["session_factory"]

    async with sf() as session:
        target = await upsert_hikka_user(
            session,
            {"reference": "hikka-vis-001", "username": "TargetPetalUser"},
        )
        other = User(username="OtherViewer", username_normalized="otherviewer", role="user")
        session.add(other)
        await session.commit()
        target_id, other_id = target.id, other.id

    # 1. Guest -> 401
    assert (await client.get("/api/users/TargetPetalUser/petals/transactions")).status_code == 401

    # 2. Another non-admin user -> 403
    other_token, _ = create_session_token(role="user", user_id=other_id)
    client.cookies.set("sakuradio_session", other_token)
    assert (await client.get("/api/users/TargetPetalUser/petals/transactions")).status_code == 403

    # 3. Profile owner -> 200
    owner_token, _ = create_session_token(role="user", user_id=target_id)
    client.cookies.set("sakuradio_session", owner_token)
    own_res = await client.get("/api/users/TargetPetalUser/petals/transactions")
    assert own_res.status_code == 200
    assert own_res.json()["balance"] == 10
    assert own_res.json()["items"][0]["kind"] == "hikka_bonus"

    # 4. Admin (password login without uid) -> 200
    client.cookies.clear()
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    adm_res = await client.get("/api/users/TargetPetalUser/petals/transactions")
    assert adm_res.status_code == 200
    assert adm_res.json()["balance"] == 10
    assert adm_res.json()["items"][0]["kind"] == "hikka_bonus"


def test_migration_0032_backfills_missing_hikka_bonus_idempotently(tmp_path):
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    import importlib

    mig = importlib.import_module("backend.db.migrations.versions.0032_backfill_hikka_bonus")
    db_file = tmp_path / "mig32.db"
    engine = sa.create_engine(f"sqlite:///{db_file}")

    with engine.begin() as conn:
        conn.execute(sa.text("""
            CREATE TABLE users (
                id VARCHAR(36) PRIMARY KEY,
                username VARCHAR(64) NOT NULL,
                hikka_reference VARCHAR(64),
                blossom_balance INTEGER NOT NULL DEFAULT 0,
                hikka_bonus_granted_at DATETIME,
                created_at DATETIME NOT NULL
            )
        """))
        conn.execute(sa.text("""
            CREATE TABLE reward_ledger (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id VARCHAR(36) NOT NULL,
                kind VARCHAR(40) NOT NULL,
                operation VARCHAR(96) UNIQUE,
                blossom_delta INTEGER NOT NULL DEFAULT 0,
                premium_tier VARCHAR(20),
                premium_days INTEGER,
                note VARCHAR(240),
                created_at DATETIME NOT NULL
            )
        """))
        t0 = datetime(2026, 1, 10, 12, 0, tzinfo=timezone.utc).isoformat()
        t1 = (datetime(2026, 1, 10, 12, 0, tzinfo=timezone.utc) + timedelta(days=5)).isoformat()
        # 1) Legacy Hikka user missing bonus (has an admin grant of 10)
        conn.execute(sa.text(
            "INSERT INTO users VALUES ('u1', 'OldHikka', 'href1', 10, NULL, :t0)"
        ), {"t0": t0})
        conn.execute(sa.text(
            "INSERT INTO reward_ledger (user_id, kind, operation, blossom_delta, note, created_at) "
            "VALUES ('u1', 'admin_blossom', NULL, 10, 'Admin', :t1)"
        ), {"t1": t1})
        # 2) Pre-0029 Hikka user who ALREADY got hikka_bonus with NULL operation
        conn.execute(sa.text(
            "INSERT INTO users VALUES ('u2', 'Pre0029Hikka', 'href2', 10, NULL, :t0)"
        ), {"t0": t0})
        conn.execute(sa.text(
            "INSERT INTO reward_ledger (user_id, kind, operation, blossom_delta, note, created_at) "
            "VALUES ('u2', 'hikka_bonus', NULL, 10, 'Hikka bonus', :t0)"
        ), {"t0": t0})
        # 3) Local non-Hikka user
        conn.execute(sa.text(
            "INSERT INTO users VALUES ('u3', 'LocalOnly', NULL, 0, NULL, :t0)"
        ), {"t0": t0})

        ctx = MigrationContext.configure(conn)
        with Operations.context(ctx):
            mig.upgrade()
            # Running upgrade twice must remain idempotent
            mig.upgrade()

        u1 = conn.execute(sa.text("SELECT blossom_balance, hikka_bonus_granted_at FROM users WHERE id='u1'")).one()
        assert u1[0] == 20
        assert u1[1] is not None
        u1_sum = conn.execute(sa.text("SELECT SUM(blossom_delta) FROM reward_ledger WHERE user_id='u1'")).scalar()
        assert u1_sum == 20

        u2 = conn.execute(sa.text("SELECT blossom_balance, hikka_bonus_granted_at FROM users WHERE id='u2'")).one()
        assert u2[0] == 10
        assert u2[1] is not None
        u2_op = conn.execute(sa.text("SELECT operation FROM reward_ledger WHERE user_id='u2' AND kind='hikka_bonus'")).scalar()
        assert u2_op == "hikka:u2"

        u3 = conn.execute(sa.text("SELECT blossom_balance, hikka_bonus_granted_at FROM users WHERE id='u3'")).one()
        assert u3[0] == 0
        assert u3[1] is None
