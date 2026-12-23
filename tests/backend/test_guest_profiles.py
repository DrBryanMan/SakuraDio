"""Tests for guest (anonymous) profiles, IP/nick identity matching, cooldowns, similarity check, and avatar hues."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from backend.db.models import Anime, GuestClientId, GuestIp, GuestNickHistory, GuestProfile, User
from backend.services.catalog import upsert_anime_track
from backend.services.guests import (
    GUEST_MIN_NICK_DIFF_RATIO,
    GuestNickError,
    nick_difference_ratio,
    pick_distinct_avatar_hue,
)


class FakeWS:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send_json(self, payload: dict) -> None:
        self.sent.append(payload)

    async def close(self) -> None:
        pass


def test_nick_difference_ratio_handles_non_contiguous_changes_and_case_only():
    # SakuraFan -> NarutoFan: common contiguous substring is 'fan' (3/9) -> diff 66.7% > 50% (passes)
    assert nick_difference_ratio("SakuraFan", "NarutoFan") > GUEST_MIN_NICK_DIFF_RATIO

    # SakuraFan -> sakurafan: case-only change -> diff 0% <= 50% (fails)
    assert nick_difference_ratio("SakuraFan", "sakurafan") == 0.0
    assert nick_difference_ratio("SakuraFan", "sakurafan") <= GUEST_MIN_NICK_DIFF_RATIO

    # Minor tweaks / punctuation padding -> blocked (<= 50%)
    assert nick_difference_ratio("SakuraFan", "SakuraFan1") <= GUEST_MIN_NICK_DIFF_RATIO
    assert nick_difference_ratio("SakuraFan", "Sakura_Fan") <= GUEST_MIN_NICK_DIFF_RATIO
    assert nick_difference_ratio("Naruto", "Boruto") <= GUEST_MIN_NICK_DIFF_RATIO

    # Cyrillic names
    assert nick_difference_ratio("НарутоЛовер", "СаскеЛовер") > GUEST_MIN_NICK_DIFF_RATIO
    assert nick_difference_ratio("НарутоЛовер", "нарутоловер") == 0.0
    assert nick_difference_ratio("НарутоЛовер", "НарутоЛовер1") <= GUEST_MIN_NICK_DIFF_RATIO


def test_pick_distinct_avatar_hue_spreads_colors_across_guests():
    assigned: list[int] = []
    for idx in range(6):
        hue = pick_distinct_avatar_hue(assigned, seed=f"cli_guest_{idx}")
        assert 0 <= hue < 360
        assert hue not in assigned
        assigned.append(hue)

    # First two guests should be maximally far apart (~180 degrees)
    diff = abs(assigned[0] - assigned[1])
    circ = min(diff, 360 - diff)
    assert circ == 180


@pytest.mark.asyncio
async def test_guest_nick_updates_all_guest_messages_preserves_color_and_enforces_rules(test_env):
    sf = test_env["session_factory"]
    radio = test_env["radio"]
    client = test_env["client"]

    # Seed a registered user + track so we test registered nick collision and order cards too
    async with sf() as s:
        alice = User(
            username="Alice",
            username_normalized="alice",
            role="user",
            nick_source="custom",
        )
        s.add(alice)
        anime = Anime(title="Naruto", title_ua="Наруто")
        s.add(anime)
        await s.flush()
        track, _ = await upsert_anime_track(
            s, anime_id=anime.id, title="Silhouette", primary_artist="KANA-BOON", track_type="OP", type_number=16
        )
        track.ytm_video_id = "ytm_sil"
        await s.commit()

    ws_g1 = FakeWS()
    ws_g2 = FakeWS()

    await radio.register_ws(ws_g1, "cli_guest_one", "198.51.100.10")
    await radio.register_ws(ws_g2, "cli_guest_two", "198.51.100.20")

    # Both guests receive distinct avatar hues in hello
    hello_g1 = next(m for m in ws_g1.sent if m.get("type") == "hello")
    hello_g2 = next(m for m in ws_g2.sent if m.get("type") == "hello")
    hue_g1 = hello_g1["guest"]["avatarHue"]
    hue_g2 = hello_g2["guest"]["avatarHue"]
    assert isinstance(hue_g1, int) and isinstance(hue_g2, int)
    assert hue_g1 != hue_g2

    # Both post anonymously
    m1 = (
        await radio.send_chat_message(
            client_id="cli_guest_one",
            client_ip="198.51.100.10",
            text="qq від гостя 1",
            nick="Анонім",
        )
    )["message"]
    m2 = (
        await radio.send_chat_message(
            client_id="cli_guest_two",
            client_ip="198.51.100.20",
            text="qq від гостя 2",
            nick="Анонім",
        )
    )["message"]
    assert m1["nick"] == "Анонім"
    assert m1["avatarHue"] == hue_g1
    assert m2["avatarHue"] == hue_g2

    # Guest 1 cannot take registered user's nick via REST API
    r_taken = await client.put(
        "/api/guest/nick",
        json={"nick": "Alice"},
        headers={"X-Client-Id": "cli_guest_one"},
    )
    assert r_taken.status_code == 409
    assert "зареєстрованому учаснику" in r_taken.json()["detail"]

    # Guest 1 sets a first nick and their chat message updates live.
    t0 = datetime(2026, 12, 8, 12, 0, 0, tzinfo=timezone.utc)
    ws_g1.sent.clear()
    ws_g2.sent.clear()

    res1 = await radio.apply_guest_nick_change(
        client_id="cli_guest_one",
        client_ip="198.51.100.10",
        nick="SakuraFan",
        now=t0,
    )
    assert res1["ok"] is True
    assert res1["changed"] is True
    assert res1["guest"]["nick"] == "SakuraFan"
    assert res1["guest"]["avatarHue"] == hue_g1
    assert m1["id"] in res1["updatedMessageIds"]
    assert len(res1["updatedMessageIds"]) == 1

    # Both WS clients receive room_users BEFORE chat_nick_update
    evts_g2 = [m["type"] for m in ws_g2.sent if m.get("type") in {"room_users", "chat_nick_update"}]
    assert evts_g2.index("room_users") < evts_g2.index("chat_nick_update")
    nick_evt = next(m for m in ws_g2.sent if m.get("type") == "chat_nick_update")
    assert nick_evt["nick"] == "SakuraFan"
    assert nick_evt["avatarHue"] == hue_g1
    assert set(nick_evt["messageIds"]) == set(res1["updatedMessageIds"])

    # HTTP chat history confirms Guest 1's messages updated while Guest 2 remains 'Анонім'
    hist = (await client.get("/api/chat/messages")).json()["messages"]
    by_id = {row["id"]: row for row in hist}
    assert by_id[m1["id"]]["nick"] == "SakuraFan"
    assert by_id[m1["id"]]["avatarHue"] == hue_g1
    assert by_id[m2["id"]]["nick"] == "Анонім"
    assert by_id[m2["id"]]["avatarHue"] == hue_g2

    # The stored guest nick is authoritative even when the request omits it.
    await radio.request_track(
        client_id="cli_guest_one", client_ip="198.51.100.10", track_id=track.id, nick="",
    )
    assert (await radio.build_state_payload())["queue"][0]["requestedBy"] == "SakuraFan"

    # 2 hours later -> blocked by 4-hour cooldown
    with pytest.raises(GuestNickError) as exc_4h:
        await radio.apply_guest_nick_change(
            client_id="cli_guest_one",
            client_ip="198.51.100.10",
            nick="NarutoFan",
            now=t0 + timedelta(hours=2),
        )
    assert exc_4h.value.status_code == 429
    assert "4 години" in exc_4h.value.message

    # 4h 5m later: case-only 'sakurafan' -> blocked (<= 50% difference)
    t1 = t0 + timedelta(hours=4, minutes=5)
    with pytest.raises(GuestNickError) as exc_sim:
        await radio.apply_guest_nick_change(
            client_id="cli_guest_one",
            client_ip="198.51.100.10",
            nick="sakurafan",
            now=t1,
        )
    assert exc_sim.value.status_code == 400
    assert "50%" in exc_sim.value.message

    # 4h 5m later: 'NarutoFan' (> 50% diff) -> succeeds and updates ALL guest 1's messages (Variant B)!
    ws_g1.sent.clear()
    res2 = await radio.apply_guest_nick_change(
        client_id="cli_guest_one",
        client_ip="198.51.100.10",
        nick="NarutoFan",
        now=t1,
    )
    assert res2["changed"] is True
    assert res2["guest"]["nick"] == "NarutoFan"
    assert res2["guest"]["avatarHue"] == hue_g1
    assert m1["id"] in res2["updatedMessageIds"]
    assert len(res2["updatedMessageIds"]) == 2  # text + order card

    hist_after_b = (await client.get("/api/chat/messages")).json()["messages"]
    assert {r["id"]: r["nick"] for r in hist_after_b}[m1["id"]] == "NarutoFan"

    # 8h 10m later (4h 5m after NarutoFan, but < 24h since SakuraFan) -> returning to SakuraFan blocked!
    t2 = t1 + timedelta(hours=4, minutes=5)
    with pytest.raises(GuestNickError) as exc_24h:
        await radio.apply_guest_nick_change(
            client_id="cli_guest_one",
            client_ip="198.51.100.10",
            nick="SakuraFan",
            now=t2,
        )
    assert exc_24h.value.status_code == 429
    assert "добу" in exc_24h.value.message

    # Returning to 'Анонім' after 4h 5m is allowed!
    res_anon = await radio.apply_guest_nick_change(
        client_id="cli_guest_one",
        client_ip="198.51.100.10",
        nick="",
        now=t2,
    )
    assert res_anon["changed"] is True
    assert res_anon["guest"]["nick"] == ""
    hist_anon = (await client.get("/api/chat/messages")).json()["messages"]
    assert {r["id"]: r["nick"] for r in hist_anon}[m1["id"]] == "Анонім"

    # 24h 10m after t0 -> returning to SakuraFan now succeeds!
    t3 = t0 + timedelta(hours=24, minutes=10)
    res_back = await radio.apply_guest_nick_change(
        client_id="cli_guest_one",
        client_ip="198.51.100.10",
        nick="SakuraFan",
        now=t3,
    )
    assert res_back["changed"] is True
    assert res_back["guest"]["nick"] == "SakuraFan"
    assert res_back["guest"]["avatarHue"] == hue_g1

    # Verify DB persisted GuestProfile, GuestIp, GuestClientId, and GuestNickHistory
    async with sf() as s:
        profiles = (await s.execute(select(GuestProfile))).scalars().all()
        assert len(profiles) == 2
        g1_cids = (await s.execute(select(GuestClientId))).scalars().all()
        assert len(g1_cids) == 2
        g1_ips = (await s.execute(select(GuestIp).where(GuestIp.ip_address == "198.51.100.10"))).scalars().all()
        assert len(g1_ips) == 1
        hist_rows = (
            await s.execute(
                select(GuestNickHistory)
                .where(GuestNickHistory.guest_id == g1_ips[0].guest_id)
                .order_by(GuestNickHistory.changed_at.asc())
            )
        ).scalars().all()
        assert [h.nick for h in hist_rows] == ["SakuraFan", "NarutoFan", "Анонім", "SakuraFan"]


@pytest.mark.asyncio
async def test_guest_reidentified_across_new_client_id_by_ip_and_nick_history(test_env):
    radio = test_env["radio"]

    t0 = datetime(2026, 12, 8, 12, 0, 0, tzinfo=timezone.utc)
    res_init = await radio.apply_guest_nick_change(
        client_id="cli_browser_old",
        client_ip="203.0.113.55",
        nick="SakuraFan",
        now=t0,
    )
    orig_hue = res_init["guest"]["avatarHue"]

    sent = (
        await radio.send_chat_message(
            client_id="cli_browser_old",
            client_ip="203.0.113.55",
            text="Повідомлення зі старого браузера",
            nick="SakuraFan",
        )
    )["message"]

    # Same user clears localStorage (new client_id) on same IP and tries setting 'SakuraFan' or 'sakurafan'
    ws_new = FakeWS()
    await radio.register_ws(ws_new, "cli_browser_new", "203.0.113.55", nick="SakuraFan")
    hello_new = next(m for m in ws_new.sent if m.get("type") == "hello")

    # Recognized as the SAME guest profile: identical avatarHue, authoritative nick, and ownership of old message!
    assert hello_new["guest"]["avatarHue"] == orig_hue
    assert hello_new["guest"]["nick"] == "SakuraFan"

    history_evt = next(m for m in ws_new.sent if m.get("type") == "chat_history")
    old_msg = next(m for m in history_evt["messages"] if m["id"] == sent["id"])
    assert old_msg["isMine"] is True

    # Because they are recognized as the same guest, 4-hour cooldown STILL applies to the new client_id!
    with pytest.raises(GuestNickError) as exc_cd:
        await radio.apply_guest_nick_change(
            client_id="cli_browser_new",
            client_ip="203.0.113.55",
            nick="NarutoFan",
            now=t0 + timedelta(hours=1),
        )
    assert exc_cd.value.status_code == 429

    # Also test: cleared storage -> connects anonymously first -> posts 'qq' -> enters 'SakuraFan' -> merges cleanly!
    ws_anon_revisit = FakeWS()
    await radio.register_ws(ws_anon_revisit, "cli_browser_anon_revisit", "203.0.113.55")
    anon_msg = (
        await radio.send_chat_message(
            client_id="cli_browser_anon_revisit",
            client_ip="203.0.113.55",
            text="qq перед поверненням ніку",
            nick="Анонім",
        )
    )["message"]
    merged = await radio.apply_guest_nick_change(
        client_id="cli_browser_anon_revisit",
        client_ip="203.0.113.55",
        nick="SakuraFan",
        now=t0 + timedelta(hours=1, minutes=5),
    )
    assert merged["guest"]["avatarHue"] == orig_hue
    assert anon_msg["id"] in merged["updatedMessageIds"]

