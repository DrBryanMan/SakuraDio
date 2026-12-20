"""Tests for live room chat, room-scoped @mentions, automatic song order messages, and moderation."""

from __future__ import annotations

import pytest
from datetime import datetime, timedelta, timezone
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from backend.db.models import Anime, ChatMessage, User
from backend.db.database import create_engine_for_url, init_db
from backend.services.catalog import upsert_anime_track
from backend.services.chat import delete_expired_chat_messages, extract_room_mentions, sanitize_chat_text
from backend.services.radio import RadioError


class FakeWS:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send_json(self, payload: dict) -> None:
        self.sent.append(payload)

    async def close(self) -> None:
        pass


@pytest.mark.asyncio
async def test_expired_chat_cleanup_preserves_messages_within_retention():
    now = datetime(2026, 12, 11, 12, tzinfo=timezone.utc)
    engine = create_engine_for_url("sqlite+aiosqlite:///:memory:")
    await init_db(engine)
    async with async_sessionmaker(engine, expire_on_commit=False)() as session:
        old = ChatMessage(kind="text", nick="A", text="old", created_at=now - timedelta(days=7, seconds=1))
        boundary = ChatMessage(kind="text", nick="A", text="boundary", created_at=now - timedelta(days=7))
        recent = ChatMessage(kind="playlist", nick="A", text="recent", created_at=now - timedelta(days=1))
        session.add_all([old, boundary, recent])
        await session.flush()
        old_id, boundary_id, recent_id = old.id, boundary.id, recent.id
        deleted = await delete_expired_chat_messages(session, retention_days=7, now=now)
        await session.commit()
        assert deleted == [old_id]
        remaining = set((await session.execute(select(ChatMessage.id))).scalars())
        assert remaining == {boundary_id, recent_id}
    await engine.dispose()


def test_extract_room_mentions_handles_spaces_cyrillic_and_boundaries():
    room_users = [
        {"nick": "Sakura", "username": "Sakura"},
        {"nick": "Sakura Fan", "username": "Sakura Fan"},
        {"nick": "Андрій", "username": None},
    ]

    found = extract_room_mentions(
        "Привіт @Sakura Fan, @Андрій! Напиши на test@Sakura.com і ще @НемаВГрі",
        room_users,
    )
    assert found == [
        {"nick": "Sakura Fan", "username": "Sakura Fan"},
        {"nick": "Андрій", "username": None},
    ]

    # Exact shorter match works when longer one doesn't match
    found_short = extract_room_mentions("@sakura привіт", room_users)
    assert found_short == [{"nick": "Sakura", "username": "Sakura"}]

    # Sanitization strips control chars and collapses blank lines
    assert sanitize_chat_text("  Привіт\x00\n\n\n\nсвіт  ") == "Привіт\n\nсвіт"

    # Registered users can be mentioned even when not present in room_users
    found_offline = extract_room_mentions(
        "@Jomolungma, . і @Андрій і @OfflineGuest",
        room_users,
        registered_users=[{"nick": "Jomolungma", "username": "Jomolungma"}],
    )
    assert found_offline == [
        {"nick": "Jomolungma", "username": "Jomolungma"},
        {"nick": "Андрій", "username": None},
    ]


@pytest.mark.asyncio
async def test_room_chat_presence_mentions_orders_and_deletion(test_env):
    sf = test_env["session_factory"]
    radio = test_env["radio"]
    client = test_env["client"]

    # Seed registered user + anime + tracks
    async with sf() as s:
        alice = User(
            username="Alice",
            username_normalized="alice",
            role="user",
            nick_source="custom",
        )
        s.add(alice)
        anime = Anime(title="Bocchi the Rock!", title_ua="Самітниця-рокерка")
        s.add(anime)
        await s.flush()
        t1, _ = await upsert_anime_track(
            s, anime_id=anime.id, title="Seishun Complex", primary_artist="Kessoku Band", track_type="OP", type_number=1
        )
        t2, _ = await upsert_anime_track(
            s, anime_id=anime.id, title="Distortion!!", primary_artist="Kessoku Band", track_type="ED", type_number=1
        )
        await s.commit()
        alice_id = alice.id

    ws_alice = FakeWS()
    ws_guest = FakeWS()
    ws_anon = FakeWS()

    await radio.register_ws(ws_alice, "cli_alice_1111", "10.0.0.1", user_id=alice_id)
    await radio.register_ws(ws_guest, "cli_guest_2222", "10.0.0.2", nick="Bob")
    await radio.register_ws(ws_anon, "cli_anon_3333", "10.0.0.3")

    # Verify room users payload never leaks raw clientId and tracks anonymous count separately
    room_payload = radio.build_room_users_payload(client_id="cli_guest_2222")
    assert room_payload["listenersCount"] == 3
    assert room_payload["anonymousCount"] == 1
    assert [u["nick"] for u in room_payload["users"]] == ["Alice", "Bob"]
    for u in room_payload["users"]:
        assert "cli_guest_2222" not in u["key"]
        assert "cli_alice_1111" not in u["key"]

    # Guest cannot impersonate registered user's nick in chat or identify (and gets notified!)
    ws_anon.sent.clear()
    await radio.handle_ws_message(ws_anon, {"type": "chat_identify", "nick": "Alice"})
    assert radio.build_room_users_payload()["anonymousCount"] == 1
    assert any(
        m.get("type") == "error" and "зареєстрованому учаснику" in m.get("message", "")
        for m in ws_anon.sent
    )

    with pytest.raises(RadioError, match="зареєстрованому учаснику"):
        await radio.send_chat_message(
            client_id="cli_anon_3333",
            client_ip="10.0.0.3",
            text="Я фейк",
            nick="Alice",
        )

    # Bob mentions @Alice (in room) and @Ghost (not in room)
    ws_alice.sent.clear()
    ws_guest.sent.clear()
    sent_res = await radio.send_chat_message(
        client_id="cli_guest_2222",
        client_ip="10.0.0.2",
        text="Привіт @Alice та @Ghost!",
        nick="Bob",
    )
    msg_id = sent_res["message"]["id"]
    assert sent_res["message"]["mentions"] == [{"nick": "Alice", "username": "Alice"}]

    # Alice receives broadcast with isMine=False, Bob receives with isMine=True
    alice_chat_evts = [m for m in ws_alice.sent if m.get("type") == "chat_message"]
    guest_chat_evts = [m for m in ws_guest.sent if m.get("type") == "chat_message"]
    assert len(alice_chat_evts) == 1
    assert alice_chat_evts[0]["message"]["isMine"] is False
    assert guest_chat_evts[0]["message"]["isMine"] is True

    # Ordering a song automatically posts an order message in chat!
    ws_alice.sent.clear()
    await radio.request_track(
        client_id="cli_alice_1111",
        client_ip="10.0.0.1",
        track_id=t1.id,
        nick="Alice",
        user_id=alice_id,
        target="Bob",
        message="Тримай рок!",
    )
    order_evts = [m for m in ws_alice.sent if m.get("type") == "chat_message"]
    assert len(order_evts) == 1
    ord_msg = order_evts[0]["message"]
    assert ord_msg["kind"] == "order"
    assert ord_msg["trackId"] == t1.id
    assert ord_msg["order"]["title"] == "Seishun Complex"
    assert ord_msg["order"]["target"] == "Bob"
    assert ord_msg["order"]["message"] == "Тримай рок!"
    assert ord_msg["order"]["initialPosition"] == 1

    # Supporting (+1 vote) the same track does NOT spam a duplicate order card
    ws_alice.sent.clear()
    await radio.request_track(
        client_id="cli_guest_2222",
        client_ip="10.0.0.2",
        track_id=t1.id,
        nick="Bob",
    )
    assert [m for m in ws_alice.sent if m.get("type") == "chat_message"] == []

    # Ordering a second track records initialPosition=2 (behind t1 which has 2 votes)
    ws_alice.sent.clear()
    await radio.request_track(
        client_id="cli_anon_3333",
        client_ip="10.0.0.3",
        track_id=t2.id,
        nick="Гість",
    )
    order2_evts = [m for m in ws_alice.sent if m.get("type") == "chat_message"]
    assert len(order2_evts) == 1
    assert order2_evts[0]["message"]["order"]["initialPosition"] == 2

    # HTTP GET /api/chat/messages returns persisted history + roomUsers (cli_anon_3333 is now 'Гість')
    r_hist = await client.get("/api/chat/messages")
    assert r_hist.status_code == 200
    hist_body = r_hist.json()
    assert len(hist_body["messages"]) == 3
    assert [m["kind"] for m in hist_body["messages"]] == ["text", "order", "order"]
    assert len(hist_body["roomUsers"]) == 3
    assert hist_body["anonymousCount"] == 0

    # Non-author guest cannot delete Bob's message
    with pytest.raises(RadioError, match="Немає прав"):
        await radio.delete_chat_message(message_id=msg_id, client_id="cli_anon_3333", is_admin=False)

    # Admin can delete via REST endpoint and WS clients receive chat_delete
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    csrf_headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    ws_alice.sent.clear()
    r_del = await client.delete(f"/api/admin/chat/messages/{msg_id}", headers=csrf_headers)
    assert r_del.status_code == 200
    assert any(m.get("type") == "chat_delete" and m.get("id") == msg_id for m in ws_alice.sent)

    r_after = await client.get("/api/chat/messages")
    assert len(r_after.json()["messages"]) == 2


@pytest.mark.asyncio
async def test_order_cards_are_kept_while_playing_and_deleted_after_finish_or_unvote(test_env):
    sf = test_env["session_factory"]
    radio = test_env["radio"]
    client = test_env["client"]

    async with sf() as s:
        anime = Anime(title="K-On!", title_ua="Кей-Он!")
        s.add(anime)
        await s.flush()
        t1, _ = await upsert_anime_track(
            s, anime_id=anime.id, title="Don't say lazy", primary_artist="HTT", track_type="ED", type_number=1
        )
        t2, _ = await upsert_anime_track(
            s, anime_id=anime.id, title="Cagayake! GIRLS", primary_artist="HTT", track_type="OP", type_number=1
        )
        t3, _ = await upsert_anime_track(
            s, anime_id=anime.id, title="GO! GO! MANIAC", primary_artist="HTT", track_type="OP", type_number=2
        )
        # Mark local/ytm playable without network by setting ytm_video_id
        t1.ytm_video_id = "ytm_t1"
        t2.ytm_video_id = "ytm_t2"
        t3.ytm_video_id = "ytm_t3"
        await s.commit()

    ws_alice = FakeWS()
    await radio.register_ws(ws_alice, "cli_alice_1", "10.0.0.1", nick="Alice")

    await radio.request_track(client_id="cli_alice_1", client_ip="10.0.0.1", track_id=t1.id, nick="Alice")
    await radio.request_track(client_id="cli_bob_2", client_ip="10.0.0.2", track_id=t2.id, nick="Bob")
    await radio.request_track(client_id="cli_carol_3", client_ip="10.0.0.3", track_id=t3.id, nick="Carol")

    order_msgs = [m["message"] for m in ws_alice.sent if m.get("type") == "chat_message" and m["message"]["kind"] == "order"]
    assert len(order_msgs) == 3
    msg_by_track = {m["trackId"]: m["id"] for m in order_msgs}

    # Unvoting Carol's queued track t3 deletes its order card immediately and broadcasts chat_delete
    ws_alice.sent.clear()
    await radio.unvote(client_id="cli_carol_3")
    assert any(m.get("type") == "chat_delete" and m.get("id") == msg_by_track[t3.id] for m in ws_alice.sent)

    # First play_next() promotes t1 to current: t1's order card is STILL kept while t1 is playing
    ws_alice.sent.clear()
    await radio.play_next()
    assert radio.current is not None and radio.current["id"] == t1.id
    assert not any(m.get("type") == "chat_delete" for m in ws_alice.sent)

    # Second play_next() finishes t1 and promotes t2: t1's order card is deleted & broadcast, t2 remains
    ws_alice.sent.clear()
    await radio.play_next()
    assert radio.current is not None and radio.current["id"] == t2.id
    deleted_evts = [m["id"] for m in ws_alice.sent if m.get("type") == "chat_delete"]
    assert deleted_evts == [msg_by_track[t1.id]]

    r_hist = await client.get("/api/chat/messages")
    assert r_hist.status_code == 200
    remaining_tracks = [m["trackId"] for m in r_hist.json()["messages"] if m["kind"] == "order"]
    assert remaining_tracks == [t2.id]


@pytest.mark.asyncio
async def test_registered_users_can_be_mentioned_offline_while_guests_stay_online_only(test_env):
    sf = test_env["session_factory"]
    radio = test_env["radio"]
    client = test_env["client"]

    async with sf() as s:
        offline_reg = User(
            username="Jomolungma",
            username_normalized="jomolungma",
            role="user",
            nick_source="custom",
        )
        sender_reg = User(
            username="Shiro4ka",
            username_normalized="shiro4ka",
            role="admin",
            nick_source="custom",
        )
        s.add_all([offline_reg, sender_reg])
        await s.commit()
        sender_id = sender_reg.id

    ws_sender = FakeWS()
    ws_guest_online = FakeWS()
    ws_guest_offline = FakeWS()
    await radio.register_ws(ws_sender, "cli_shiro", "10.0.0.10", user_id=sender_id)
    await radio.register_ws(ws_guest_online, "cli_g_on", "10.0.0.11", nick="OnlineGuest")
    await radio.register_ws(ws_guest_offline, "cli_g_off", "10.0.0.12", nick="OfflineGuest")

    # Disconnect OfflineGuest; Jomolungma was never connected
    await radio.unregister_ws(ws_guest_offline)

    res = await radio.send_chat_message(
        client_id="cli_shiro",
        client_ip="10.0.0.10",
        text="@Jomolungma, . @OnlineGuest @OfflineGuest @Анонім",
        nick="Shiro4ka",
        user_id=sender_id,
    )
    assert res["message"]["mentions"] == [
        {"nick": "Jomolungma", "username": "Jomolungma"},
        {"nick": "OnlineGuest", "username": None},
    ]

    # Public mention-users directory returns registered accounts only
    r_dir = await client.get("/api/chat/mention-users")
    assert r_dir.status_code == 200
    dir_users = r_dir.json()["users"]
    assert [u["username"] for u in dir_users] == ["Jomolungma", "Shiro4ka"]
    assert set(dir_users[0].keys()) == {"nick", "username", "avatar", "role"}


@pytest.mark.asyncio
async def test_chat_reactions_toggle_and_admin_pinning(test_env):
    """Users can toggle reactions from the 18-emoji palette and admins can pin/unpin a single message."""
    from backend.services.radio import RadioError

    engine = test_env["radio"]
    m1 = (await engine.send_chat_message(client_id="cli_r1", client_ip="127.0.0.1", text="Перше повідомлення", nick="Aoi"))["message"]
    m2 = (await engine.send_chat_message(client_id="cli_r2", client_ip="127.0.0.1", text="Друге повідомлення", nick="Kuro"))["message"]

    # Toggle reaction on, add second user, then toggle first off
    r1 = await engine.react_chat_message(message_id=m1["id"], emoji="🌸", client_id="cli_r1", nick="Aoi")
    assert r1["reactions"] == [{"emoji": "🌸", "count": 1, "isMine": True, "nicks": ["Aoi"]}]

    r2 = await engine.react_chat_message(message_id=m1["id"], emoji="🌸", client_id="cli_r2", nick="Kuro")
    assert r2["reactions"] == [{"emoji": "🌸", "count": 2, "isMine": True, "nicks": ["Aoi", "Kuro"]}]

    r3 = await engine.react_chat_message(message_id=m1["id"], emoji="🌸", client_id="cli_r1", nick="Aoi")
    assert r3["reactions"] == [{"emoji": "🌸", "count": 1, "isMine": False, "nicks": ["Kuro"]}]

    # Unsupported emoji is rejected
    with pytest.raises(RadioError):
        await engine.react_chat_message(message_id=m1["id"], emoji="🤖", client_id="cli_r1", nick="Aoi")

    # Non-admin cannot pin
    with pytest.raises(RadioError):
        await engine.pin_chat_message(message_id=m1["id"], pinned=True, is_admin=False)

    # Admin pins m1, then pins m2 (which unpins m1)
    p1 = await engine.pin_chat_message(message_id=m1["id"], pinned=True, is_admin=True)
    assert p1["pinnedMessage"]["id"] == m1["id"]
    assert p1["pinnedMessage"]["isPinned"] is True

    p2 = await engine.pin_chat_message(message_id=m2["id"], pinned=True, is_admin=True)
    assert p2["pinnedMessage"]["id"] == m2["id"]

    hist = await engine.get_chat_history_payload(client_id="cli_r2")
    assert hist["pinnedMessage"]["id"] == m2["id"]
    m1_hist = next(m for m in hist["messages"] if m["id"] == m1["id"])
    assert m1_hist["isPinned"] is False
    assert m1_hist["reactions"][0]["emoji"] == "🌸"
    assert m1_hist["reactions"][0]["isMine"] is True

    # Deleting pinned message clears pinnedMessage
    await engine.delete_chat_message(message_id=m2["id"], client_id="cli_r2", is_admin=True)
    hist_after = await engine.get_chat_history_payload(client_id="cli_r2")
    assert hist_after["pinnedMessage"] is None


@pytest.mark.asyncio
async def test_live_player_reactions_validation_and_rate_limit(test_env):
    """Live player reactions count uniquely per listener per track, toggle cleanly, and reset on next track."""
    from backend.services.radio import RadioError

    engine = test_env["radio"]
    engine.current = None
    assert await engine.broadcast_live_reaction(client_id="cli_lr1", emoji="🌸", nick="Aoi") is None

    engine.current = {"id": "trk_1", "startedAt": 1000, "title": "Anytime Anywhere"}
    r1 = await engine.broadcast_live_reaction(client_id="cli_lr1", emoji="🌸", nick="Aoi")
    assert r1["added"] is True
    assert r1["liveReactions"] == {"trackId": "trk_1", "counts": {"🌸": 1}, "mine": ["🌸"]}

    # Immediate burst within 0.35s cooldown is throttled
    assert await engine.broadcast_live_reaction(client_id="cli_lr1", emoji="🔥", nick="Aoi") is None

    # Second unique listener increments 🌸 to 2
    r2 = await engine.broadcast_live_reaction(client_id="cli_lr2", emoji="🌸", nick="Kuro")
    assert r2["added"] is True
    assert r2["liveReactions"]["counts"]["🌸"] == 2

    # Bypass cooldown and toggle cli_lr1 off -> count returns to 1 (no inflation!)
    engine._live_reaction_last_ts.clear()
    r3 = await engine.broadcast_live_reaction(client_id="cli_lr1", emoji="🌸", nick="Aoi")
    assert r3["added"] is False
    assert r3["liveReactions"] == {"trackId": "trk_1", "counts": {"🌸": 1}, "mine": []}

    # New track resets all counts automatically
    engine.current = {"id": "trk_2", "startedAt": 2000, "title": "Yuusha"}
    assert engine.build_live_reactions_payload(reactor_key="c:cli_lr2") == {
        "trackId": "trk_2",
        "counts": {},
        "mine": [],
    }

    with pytest.raises(RadioError):
        await engine.broadcast_live_reaction(client_id="cli_lr1", emoji="🤖", nick="Aoi")
