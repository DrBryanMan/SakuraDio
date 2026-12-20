"""Tests for non-random listening/order statistics, user leaderboard, profile stats, and admin stats reset."""

from __future__ import annotations

import asyncio

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event

from backend.db.models import Anime, ListenLog, PlayLog, RequestLog, User
from backend.services.catalog import upsert_anime_track


class FakeWS:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send_json(self, payload: dict) -> None:
        self.sent.append(payload)

    async def close(self) -> None:
        pass


@pytest.mark.asyncio
async def test_slow_socket_does_not_hold_up_other_recipients(test_env, monkeypatch):
    radio = test_env["radio"]
    monkeypatch.setattr("backend.services.radio.WS_SEND_TIMEOUT", 0.2)
    delivered = asyncio.Event()

    class Slow(FakeWS):
        async def send_json(self, payload):
            await asyncio.Event().wait()

    class Fast(FakeWS):
        async def send_json(self, payload):
            delivered.set()
            await super().send_json(payload)

    slow, fast = Slow(), Fast()
    radio._clients.update({slow: {"clientId": "a"}, fast: {"clientId": "b"}})
    task = asyncio.create_task(radio.broadcast_event("first"))
    await asyncio.wait_for(delivered.wait(), 1)
    assert slow in radio._clients
    await asyncio.wait_for(task, 1)
    assert slow not in radio._clients
    await radio.broadcast_event("second")
    assert [item["message"] for item in fast.sent] == ["first", "second"]
    await radio.unregister_ws(slow)
    assert fast.sent[-1]["type"] == "room_users"
    assert fast.sent[-1]["listenersCount"] == 1


@pytest.mark.asyncio
async def test_broadcast_and_direct_replies_share_socket_lock(test_env):
    radio = test_env["radio"]
    entered = asyncio.Event()
    release = asyncio.Event()

    class Ordered(FakeWS):
        async def send_json(self, payload):
            if payload["type"] == "event":
                entered.set()
                await release.wait()
            await super().send_json(payload)

    ws = Ordered()
    radio._clients[ws] = {"clientId": "one", "clientIp": "127.0.0.1"}
    first = asyncio.create_task(radio.broadcast_event("a"))
    await asyncio.wait_for(entered.wait(), 1)
    second = asyncio.create_task(radio.handle_ws_message(ws, {"type": "ping"}))
    await asyncio.sleep(0)
    release.set()
    await asyncio.gather(first, second)
    assert [m["type"] for m in ws.sent] == ["event", "pong"]


@pytest.mark.asyncio
async def test_stats_cache_commit_and_rollback(test_env):
    from backend.services.stats import get_full_stats

    sf = test_env["session_factory"]
    async with sf() as session:
        initial = await get_full_stats(session)
    async with sf() as session:
        assert await get_full_stats(session) is initial
    async with sf() as session:
        session.add(RequestLog(track_title="Song", anime_title="Show", artist_display="Band", nick="Guest"))
        await session.flush()
        assert (await get_full_stats(session))["totalOrders"] == 1
        await session.rollback()
    async with sf() as session:
        assert (await get_full_stats(session))["totalOrders"] == 0
        session.add(RequestLog(track_title="Song", anime_title="Show", artist_display="Band", nick="Guest"))
        await session.commit()
    async with sf() as session:
        assert (await get_full_stats(session))["totalOrders"] == 1


@pytest.mark.asyncio
async def test_broadcast_reads_state_once_and_keeps_votes_personal(test_env):
    sf = test_env["session_factory"]
    radio = test_env["radio"]
    async with sf() as session:
        anime = Anime(title="Broadcast")
        user = User(username="Listener", username_normalized="listener")
        session.add_all([anime, user])
        await session.flush()
        track, _ = await upsert_anime_track(session, anime_id=anime.id, title="Song", primary_artist="Band")
        await session.commit()

    await radio.request_track(client_id="guest-client", client_ip="10.1.1.1", track_id=track.id, nick="Guest")
    await radio.request_track(client_id="user-client", client_ip="10.1.1.2", track_id=track.id,
                              nick=user.username, user_id=user.id)
    sockets = [FakeWS() for _ in range(10)]
    radio._clients[sockets[0]] = {"clientId": "guest-client"}
    engine = sf.kw["bind"].sync_engine
    statements = []

    def count_sql(conn, cursor, statement, *args):
        statements.append(statement)

    await radio.build_state_payload()  # compare broadcasts with the same warm cache
    event.listen(engine, "before_cursor_execute", count_sql)
    try:
        await radio.broadcast_state()
        single = len(statements)
        statements.clear()
        for i, ws in enumerate(sockets[1:], 1):
            radio._clients[ws] = {"clientId": f"device-{i}", "userId": user.id if i == 1 else None}
        await radio.broadcast_state()
        assert len(statements) == single > 0
        expected = [{"Guest"}, {"Listener"}] + [set() for _ in sockets[2:]]
        for i, ws in enumerate(sockets):
            votes = ws.sent[-1]["queue"][0]["votes"]
            assert {v["nick"] for v in votes if v["isMine"]} == expected[i]
            assert all(set(v) == {"nick", "username", "isMine", "weight", "isBlossom"} for v in votes)
    finally:
        event.remove(engine, "before_cursor_execute", count_sql)
        radio._clients.clear()


@pytest.mark.asyncio
async def test_leaderboard_guest_orders_and_listens_after_track_deletion(test_env):
    radio = test_env["radio"]
    client = test_env["client"]
    async with test_env["session_factory"]() as session:
        user = User(username="Listener", username_normalized="listener")
        song = dict(track_title="Removed", artist_display="Band", anime_title="Show")
        play = PlayLog(**song, requested_by="Guest")
        session.add_all([user, play, RequestLog(**song, nick="Guest", event_type="order")])
        await session.flush()
        session.add(ListenLog(play_log_id=play.id, user_id=user.id, track_id=None))
        await session.commit()
    radio._clients[FakeWS()] = {"userId": user.id, "listening": True}
    radio._clients[FakeWS()] = {"userId": user.id, "listening": False}
    lb = (await client.get("/api/users")).json()
    assert lb["summary"]["totalOrders"] == lb["summary"]["totalListens"] == 1
    assert lb["items"][0]["ordersCount"] == 0
    assert lb["items"][0]["presence"] == "listening"
    profile = (await client.get("/api/users/Listener")).json()
    assert profile["stats"]["listensCount"] == 1
    assert profile["stats"]["totalListenSeconds"] == 0
    stats = (await client.get("/api/stats")).json()
    assert stats["totalPlayedOrders"] == stats["totalListens"] == 1
    assert stats["tracks"] == []
    assert stats["animes"][0]["requesters"][0]["nick"] == "Guest"


@pytest.mark.asyncio
async def test_stats_merge_requesters_across_batches(test_env):
    async with test_env["session_factory"]() as session:
        anime = Anime(title="Series")
        session.add(anime)
        await session.flush()
        track, _ = await upsert_anime_track(session, anime_id=anime.id, title="Song", primary_artist="Band")
        await session.execute(
            RequestLog.__table__.insert(),
            [dict(track_id=track.id, anime_id=anime.id, track_title="Song", artist_display="Band",
                  anime_title="Series", nick="Guest", event_type="vote") for _ in range(600)],
        )
        await session.commit()
    stats = (await test_env["client"].get("/api/stats")).json()
    assert stats["totalOrders"] == 600
    for group in ("tracks", "animes"):
        assert stats[group][0]["totalRequests"] == 600
        assert stats[group][0]["requesters"][0]["count"] == 600


@pytest.mark.asyncio
async def test_stats_exclude_random_track_listening_and_plays(test_env):
    app = test_env["app"]
    sf = test_env["session_factory"]
    radio = test_env["radio"]

    async with sf() as s:
        anime = Anime(title="Cowboy Bebop", title_ua="Ковбой Бібоп", poster="https://example.invalid/bebop.jpg")
        s.add(anime)
        await s.flush()
        t1, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="Tank!",
            primary_artist="Seatbelts",
            track_type="OP",
            type_number=1,
        )
        t2, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="The Real Folk Blues",
            primary_artist="Mai Yamane",
            track_type="ED",
            type_number=1,
        )
        await s.commit()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r_u1 = await client.post("/api/auth/register", json={"username": "Spike", "password": "password123"})
        assert r_u1.status_code == 201
        u1_id = r_u1.json()["user"]["id"]

        r_u2 = await client.post("/api/auth/register", json={"username": "Faye", "password": "password123"})
        assert r_u2.status_code == 201
        u2_id = r_u2.json()["user"]["id"]

        # Connect WS for both users
        ws1 = FakeWS()
        ws2 = FakeWS()
        await radio.register_ws(ws1, "cli_spike_1", "127.0.0.1", user_id=u1_id)
        await radio.register_ws(ws2, "cli_faye_1", "127.0.0.2", user_id=u2_id)

        # User 1 is already listening BEFORE random track starts
        await radio.handle_ws_message(ws1, {"type": "presence", "listening": True})

        # 1. Play a RANDOM track (queue is empty)
        await radio.play_next()
        assert radio.current is not None
        assert radio.current["requestedBy"] is None
        assert radio.current.get("playLogId") is None

        # User 2 starts listening mid-way through the random track
        await radio.handle_ws_message(ws2, {"type": "presence", "listening": True})

        # Verify random track did NOT increment any order/play/listen stats!
        stats_after_random = (await client.get("/api/stats")).json()
        assert stats_after_random["totalOrders"] == 0
        assert stats_after_random["totalPlayedOrders"] == 0
        assert stats_after_random["totalListens"] == 0
        assert stats_after_random["trackRequestCounts"] == {}
        assert stats_after_random["trackPlayCounts"] == {}
        assert stats_after_random["tracks"] == []
        assert stats_after_random["animes"] == []
        # recentPlays still records broadcast history
        assert len(stats_after_random["recentPlays"]) == 1

        prof1_rand = (await client.get("/api/users/Spike")).json()
        assert prof1_rand["stats"]["ordersCount"] == 0
        assert prof1_rand["stats"]["playedOrdersCount"] == 0
        assert prof1_rand["stats"]["listensCount"] == 0

        # 2. User 2 stops listening temporarily; User 1 orders t1 (ensure not on cooldown -> pick the other track!)
        await radio.handle_ws_message(ws2, {"type": "presence", "listening": False})
        ordered_track = t2 if radio.current["id"] == t1.id else t1
        # Clear anime cooldown so test can order from the same anime immediately
        await radio.clear_all_anime_cooldowns()

        await radio.request_track(
            client_id="cli_spike_1",
            client_ip="127.0.0.1",
            track_id=ordered_track.id,
            nick="Spike",
            user_id=u1_id,
        )

        # Ordered track enters play_next -> User 1 is listening at start -> 1 listen recorded
        await radio.play_next()
        assert radio.current["id"] == ordered_track.id
        assert radio.current["requestedBy"] == "Spike"
        assert radio.current["playLogId"] is not None

        # User 2 joins mid-track -> 2nd listen recorded; toggling off & on does NOT double-count!
        await radio.handle_ws_message(ws2, {"type": "presence", "listening": True})
        await radio.handle_ws_message(ws2, {"type": "presence", "listening": False})
        await radio.handle_ws_message(ws2, {"type": "presence", "listening": True})

        stats_after_order = (await client.get("/api/stats")).json()
        assert stats_after_order["totalOrders"] == 1
        assert stats_after_order["totalPlayedOrders"] == 1
        assert stats_after_order["totalListens"] == 2
        assert stats_after_order["trackRequestCounts"][ordered_track.id] == 1
        assert stats_after_order["trackPlayCounts"][ordered_track.id] == 1
        assert len(stats_after_order["tracks"]) == 1
        assert stats_after_order["tracks"][0]["totalPlays"] == 1
        assert stats_after_order["tracks"][0]["totalListens"] == 2
        assert stats_after_order["tracks"][0]["animePoster"] == "https://example.invalid/bebop.jpg"
        assert stats_after_order["tracks"][0]["requesters"][0]["username"] == "Spike"

        # Verify Spike & Faye profile stats
        prof1 = (await client.get("/api/users/Spike")).json()
        assert prof1["stats"]["ordersCount"] == 1
        assert prof1["stats"]["playedOrdersCount"] == 1
        assert prof1["stats"]["listensCount"] == 1
        assert prof1["stats"]["uniqueTracksCount"] == 1
        assert len(prof1["topOrderedTracks"]) == 1
        assert prof1["topOrderedTracks"][0]["trackId"] == ordered_track.id
        assert prof1["topOrderedTracks"][0]["ordersCount"] == 1

        prof2 = (await client.get("/api/users/Faye")).json()
        assert prof2["stats"]["ordersCount"] == 0
        assert prof2["stats"]["playedOrdersCount"] == 0
        assert prof2["stats"]["listensCount"] == 1

        # Verify GET /api/users leaderboard ordering & summary
        lb = (await client.get("/api/users")).json()
        assert lb["summary"]["usersCount"] == 2
        assert lb["summary"]["totalOrders"] == 1
        assert lb["summary"]["totalPlayedOrders"] == 1
        assert lb["summary"]["totalListens"] == 2
        assert [u["username"] for u in lb["items"]] == ["Spike", "Faye"]
        assert lb["items"][0]["ordersCount"] == 1
        assert lb["items"][0]["listensCount"] == 1
        assert lb["items"][1]["ordersCount"] == 0
        assert lb["items"][1]["listensCount"] == 1


@pytest.mark.asyncio
async def test_unvote_removes_order_stat_and_admin_reset_clears_stats(test_env):
    app = test_env["app"]
    sf = test_env["session_factory"]
    radio = test_env["radio"]

    async with sf() as s:
        anime = Anime(title="Samurai Champloo")
        s.add(anime)
        await s.flush()
        tr, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="Battlecry",
            primary_artist="Nujabes",
            track_type="OP",
            type_number=1,
        )
        await s.commit()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r_user = await client.post("/api/auth/register", json={"username": "Mugen", "password": "password123"})
        assert r_user.status_code == 201
        user_id = r_user.json()["user"]["id"]
        user_csrf = r_user.json()["csrfToken"]

        # Favorite track (must survive stats reset!)
        r_fav = await client.post(f"/api/me/favorites/{tr.id}", headers={"X-CSRF-Token": user_csrf})
        assert r_fav.status_code == 200

        # Order and unvote -> order count reverts to 0
        await radio.request_track(
            client_id="cli_mugen_1",
            client_ip="127.0.0.1",
            track_id=tr.id,
            nick="Mugen",
            user_id=user_id,
        )
        assert (await client.get("/api/users/Mugen")).json()["stats"]["ordersCount"] == 1

        await radio.unvote(client_id="cli_mugen_1", user_id=user_id)
        assert (await client.get("/api/users/Mugen")).json()["stats"]["ordersCount"] == 0

        # Order again, play, and record listen
        ws = FakeWS()
        await radio.register_ws(ws, "cli_mugen_1", "127.0.0.1", user_id=user_id)
        await radio.handle_ws_message(ws, {"type": "presence", "listening": True})
        await radio.request_track(
            client_id="cli_mugen_1",
            client_ip="127.0.0.1",
            track_id=tr.id,
            nick="Mugen",
            user_id=user_id,
        )
        await radio.play_next()
        assert radio.current["playLogId"] is not None

        # Non-admin user cannot reset stats
        r_forbid = await client.delete("/api/admin/stats", headers={"X-CSRF-Token": user_csrf})
        assert r_forbid.status_code in {401, 403}

        # Guest cannot reset stats
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as guest_client:
            assert (await guest_client.delete("/api/admin/stats")).status_code in {401, 403}

        # Admin logs in and resets stats
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as admin_client:
            login = await admin_client.post("/api/auth/login", json={"password": "secret123"})
            assert login.status_code == 200
            admin_csrf = login.json()["csrfToken"]

            r_reset = await admin_client.delete("/api/admin/stats", headers={"X-CSRF-Token": admin_csrf})
            assert r_reset.status_code == 200
            reset_body = r_reset.json()
            assert reset_body["ok"] is True
            assert reset_body["deletedListens"] >= 1
            assert reset_body["deletedRequests"] >= 2
            assert reset_body["deletedPlays"] >= 1

        # Current playing track playLogId cleared safely; stats are 0; user & favorites preserved
        assert radio.current["playLogId"] is None
        stats_cleared = (await client.get("/api/stats")).json()
        assert stats_cleared["totalOrders"] == 0
        assert stats_cleared["totalPlayedOrders"] == 0
        assert stats_cleared["totalListens"] == 0
        assert stats_cleared["tracks"] == []
        assert stats_cleared["recentPlays"] == []

        prof_after = (await client.get("/api/users/Mugen")).json()
        assert prof_after["stats"]["ordersCount"] == 0
        assert prof_after["stats"]["playedOrdersCount"] == 0
        assert prof_after["stats"]["listensCount"] == 0
        assert prof_after["stats"]["favoritesCount"] == 1
        assert prof_after["topOrderedTracks"] == []


@pytest.mark.asyncio
async def test_profile_recent_orders_and_votes_capped_at_ten(test_env):
    app = test_env["app"]
    sf = test_env["session_factory"]

    async with sf() as s:
        anime = Anime(title="Naruto")
        s.add(anime)
        await s.flush()
        tr, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="Silhouette",
            primary_artist="KANA-BOON",
            track_type="OP",
            type_number=16,
        )
        await s.commit()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r_user = await client.post("/api/auth/register", json={"username": "Itachi", "password": "password123"})
        assert r_user.status_code == 201
        user_id = r_user.json()["user"]["id"]

        async with sf() as s:
            for idx in range(12):
                s.add(
                    RequestLog(
                        track_id=tr.id,
                        anime_id=anime.id,
                        track_title=f"Silhouette #{idx}",
                        artist_display="KANA-BOON",
                        anime_title="Naruto",
                        nick="Itachi",
                        user_id=user_id,
                        event_type="order",
                    )
                )
                s.add(
                    RequestLog(
                        track_id=tr.id,
                        anime_id=anime.id,
                        track_title=f"Silhouette Vote #{idx}",
                        artist_display="KANA-BOON",
                        anime_title="Naruto",
                        nick="Itachi",
                        user_id=user_id,
                        event_type="vote",
                    )
                )
            await s.commit()

        prof = (await client.get("/api/users/Itachi")).json()
        assert prof["stats"]["directOrdersCount"] == 12
        assert prof["stats"]["votesCount"] == 12
        assert prof["stats"]["ordersCount"] == 24
        assert len(prof["recentOrders"]) == 10
        assert len(prof["recentVotes"]) == 10
