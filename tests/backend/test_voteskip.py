"""Tests for Voteskip (community skip for auto-played tracks, protected orders, solo limits, admin API)."""

from __future__ import annotations

import time

import pytest

from backend.services.radio import RadioError


def _make_current(
    track_id: str = "t_auto",
    *,
    elapsed_sec: float = 30.0,
    duration_sec: float = 180.0,
    requested_by: str | None = None,
    requested_by_user_id: str | None = None,
) -> dict:
    return {
        "id": track_id,
        "title": "Test Track",
        "artistDisplay": "Artist",
        "animeTitle": "Anime",
        "duration": duration_sec,
        "startedAt": int((time.time() - elapsed_sec) * 1000),
        "requestedBy": requested_by,
        "requestedByUserId": requested_by_user_id,
    }


class _FakeWs:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send_json(self, payload: dict) -> None:
        self.sent.append(payload)

    async def close(self) -> None:
        pass


def _add_client(engine, *, user_id: str | None, listening: bool = True, client_id: str = "c1"):
    ws = _FakeWs()
    engine._clients[ws] = {
        "clientId": client_id,
        "clientIp": "127.0.0.1",
        "userId": user_id,
        "listening": listening,
    }
    return ws


@pytest.mark.asyncio
async def test_voteskip_blocks_guests_and_manual_orders(test_env):
    engine = test_env["radio"]
    engine.current = _make_current("t1", elapsed_sec=30.0)
    _add_client(engine, user_id=None, listening=True, client_id="guest1")
    _add_client(engine, user_id="u1", listening=True, client_id="c1")

    with pytest.raises(RadioError, match="Увійдіть"):
        await engine.toggle_voteskip(user_id=None)

    # Order-protected track blocks registered users too
    engine.current = _make_current("t_ord", elapsed_sec=30.0, requested_by="Alice", requested_by_user_id="u1")
    with pytest.raises(RadioError, match="Замовлені"):
        await engine.toggle_voteskip(user_id="u1")


@pytest.mark.asyncio
async def test_voteskip_timing_and_listening_guards(test_env):
    engine = test_env["radio"]
    _add_client(engine, user_id="u1", listening=True, client_id="c1")
    _add_client(engine, user_id="u2", listening=False, client_id="c2")

    engine.current = _make_current("t1", elapsed_sec=5.0, duration_sec=180.0)
    with pytest.raises(RadioError, match="пограти"):
        await engine.toggle_voteskip(user_id="u1")

    engine.current = _make_current("t1", elapsed_sec=175.0, duration_sec=180.0)
    with pytest.raises(RadioError, match="закінчився"):
        await engine.toggle_voteskip(user_id="u1")

    engine.current = _make_current("t1", elapsed_sec=40.0, duration_sec=180.0)
    with pytest.raises(RadioError, match="відтворення"):
        await engine.toggle_voteskip(user_id="u2")


@pytest.mark.asyncio
async def test_voteskip_multi_user_quorum_toggle_and_cooldown(test_env, monkeypatch):
    engine = test_env["radio"]
    engine.voteskip_ratio = 0.60
    engine.voteskip_cooldown_sec = 120
    engine.cooldown_seconds = 600
    engine.current = _make_current("t_auto", elapsed_sec=40.0)

    # 4 unique listening users (u1 has 2 tabs -> still counts as 1!)
    _add_client(engine, user_id="u1", listening=True, client_id="c1a")
    _add_client(engine, user_id="u1", listening=True, client_id="c1b")
    _add_client(engine, user_id="u2", listening=True, client_id="c2")
    _add_client(engine, user_id="u3", listening=True, client_id="c3")
    _add_client(engine, user_id="u4", listening=True, client_id="c4")

    play_next_calls = 0

    async def _fake_play_next():
        nonlocal play_next_calls
        play_next_calls += 1

    monkeypatch.setattr(engine, "play_next", _fake_play_next)

    # ceil(4 * 0.60) = 3 votes required
    r1 = await engine.toggle_voteskip(user_id="u1")
    assert r1["skipped"] is False and r1["voted"] is True
    assert len(engine._voteskip_voters) == 1

    # Snapshot personalizes isMine cleanly per listener
    snap = await engine._build_state_snapshot()
    assert snap.payload["voteSkip"]["eligible"] == 4
    assert snap.payload["voteSkip"]["required"] == 3
    assert snap.for_listener("c1a", "u1")["voteSkip"]["isMine"] is True
    assert snap.for_listener("c2", "u2")["voteSkip"]["isMine"] is False
    assert snap.for_listener("g1", None)["voteSkip"]["reason"] == "auth_required"

    # Toggle off removes vote
    r1_off = await engine.toggle_voteskip(user_id="u1")
    assert r1_off["voted"] is False
    assert len(engine._voteskip_voters) == 0

    await engine.toggle_voteskip(user_id="u1")
    await engine.toggle_voteskip(user_id="u2")
    assert play_next_calls == 0
    r3 = await engine.toggle_voteskip(user_id="u3")
    assert r3["skipped"] is True and r3["solo"] is False
    assert play_next_calls == 1

    # Track cooldown extended to >= 2x cooldown_seconds (1800s min)
    cd = engine._cooldowns["t_auto"]["expires_at"] - time.time()
    assert cd >= 1790.0

    # Global cooldown blocks immediate follow-up voteskip
    engine.current = _make_current("t_next", elapsed_sec=40.0)
    with pytest.raises(RadioError, match="Зачекайте"):
        await engine.toggle_voteskip(user_id="u1")


@pytest.mark.asyncio
async def test_voteskip_solo_cooldown_and_hourly_limit(test_env, monkeypatch):
    engine = test_env["radio"]
    engine.voteskip_allow_solo = True
    engine.voteskip_solo_cooldown_sec = 300
    engine.voteskip_solo_max_per_hour = 2
    _add_client(engine, user_id="u_solo", listening=True, client_id="c1")

    skips = 0

    async def _fake_play_next():
        nonlocal skips
        skips += 1

    monkeypatch.setattr(engine, "play_next", _fake_play_next)

    engine.current = _make_current("t1", elapsed_sec=30.0)
    r1 = await engine.toggle_voteskip(user_id="u_solo")
    assert r1["skipped"] is True and r1["solo"] is True
    assert skips == 1

    # Blocked by solo cooldown immediately after
    engine.current = _make_current("t2", elapsed_sec=30.0)
    with pytest.raises(RadioError, match="соло-пропуск"):
        await engine.toggle_voteskip(user_id="u_solo")

    # Simulate cooldown elapsed -> 2nd solo skip succeeds
    engine._voteskip_solo_history["u_solo"][0] = time.time() - 400
    r2 = await engine.toggle_voteskip(user_id="u_solo")
    assert r2["skipped"] is True and r2["solo"] is True
    assert skips == 2

    # Simulate cooldown elapsed again -> blocked by hourly limit (2/hour)
    engine._voteskip_solo_history["u_solo"][-1] = time.time() - 400
    engine.current = _make_current("t3", elapsed_sec=30.0)
    with pytest.raises(RadioError, match="ліміт"):
        await engine.toggle_voteskip(user_id="u_solo")

    # allowSolo=False disables solo skip altogether
    engine.voteskip_allow_solo = False
    engine._voteskip_solo_history.clear()
    with pytest.raises(RadioError, match="щонайменше 2"):
        await engine.toggle_voteskip(user_id="u_solo")


@pytest.mark.asyncio
async def test_voteskip_disconnect_cleans_ghost_vote_without_auto_skip(test_env, monkeypatch):
    engine = test_env["radio"]
    engine.voteskip_ratio = 0.60
    engine.current = _make_current("t1", elapsed_sec=30.0)
    ws1 = _add_client(engine, user_id="u1", listening=True, client_id="c1")
    _add_client(engine, user_id="u2", listening=True, client_id="c2")
    _add_client(engine, user_id="u3", listening=True, client_id="c3")

    skips = 0

    async def _fake_play_next():
        nonlocal skips
        skips += 1

    monkeypatch.setattr(engine, "play_next", _fake_play_next)

    await engine.toggle_voteskip(user_id="u1")
    assert "u1" in engine._voteskip_voters

    # u1 disconnects -> vote dropped, no auto-skip
    await engine.unregister_ws(ws1)
    assert "u1" not in engine._voteskip_voters
    assert skips == 0


@pytest.mark.asyncio
async def test_admin_voteskip_endpoints(test_env):
    client = test_env["client"]
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    r_get = await client.get("/api/admin/voteskip", headers=headers)
    assert r_get.status_code == 200
    assert r_get.json()["voteSkip"]["enabled"] is True

    r_put = await client.put(
        "/api/admin/voteskip",
        json={
            "enabled": False,
            "ratio": 0.75,
            "cooldownSec": 180,
            "allowSolo": False,
            "soloCooldownSec": 600,
            "soloMaxPerHour": 2,
        },
        headers=headers,
    )
    assert r_put.status_code == 200
    vs = r_put.json()["voteSkip"]
    assert vs["enabled"] is False
    assert vs["ratio"] == pytest.approx(0.75)
    assert vs["cooldownSec"] == 180
    assert vs["allowSolo"] is False
    assert vs["soloCooldownSec"] == 600
    assert vs["soloMaxPerHour"] == 2
