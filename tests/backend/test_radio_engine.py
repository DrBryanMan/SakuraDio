"""Unit tests for RadioEngine: next track selection, cooldown, voting, sorting, and YTM auto-resolve/hot-swap."""

from __future__ import annotations

import asyncio
import random
import time

import pytest
from sqlalchemy import select

from backend.db.models import Anime, Track
from backend.services.catalog import upsert_anime_track
from backend.services.radio import RadioError, select_random_track_id


@pytest.mark.asyncio
async def test_random_selection_respects_cooldown_and_fallbacks():
    rng = random.Random(42)
    pool = ["t1", "t2", "t3"]

    # Excludes tracks in cooldown
    chosen = select_random_track_id(pool, {"t1", "t2"}, current_track_id="t1", rng=rng)
    assert chosen == "t3"

    # When all tracks in cooldown, excludes at least current track
    for _ in range(10):
        chosen = select_random_track_id(["t1", "t2"], {"t1", "t2"}, current_track_id="t1", rng=rng)
        assert chosen == "t2"

    # Single track pool falls back to that track
    assert select_random_track_id(["t1"], {"t1"}, current_track_id="t1", rng=rng) == "t1"
    assert select_random_track_id([], set(), rng=rng) is None


@pytest.mark.asyncio
async def test_queue_voting_sorting_cooldown_and_ytm_autoresolve(test_env):
    sf = test_env["session_factory"]
    radio = test_env["radio"]
    ytm = test_env["ytm"]

    async with sf() as s:
        anime = Anime(title="JoJo", title_ua="ДжоДжо")
        anime2 = Anime(title="Bleach", title_ua="Бліч")
        s.add_all([anime, anime2])
        await s.flush()
        t1, _ = await upsert_anime_track(s, anime_id=anime.id, title="Track One", primary_artist="Coda", track_type="OP", type_number=1)
        t2, _ = await upsert_anime_track(s, anime_id=anime.id, title="Track Two", primary_artist="Yes", track_type="ED", type_number=1)
        t3, _ = await upsert_anime_track(s, anime_id=anime2.id, title="Track Three", primary_artist="batta", track_type="OP", type_number=2)
        t_missing, _ = await upsert_anime_track(s, anime_id=anime.id, title="Missing Song", primary_artist="Nobody")
        await s.commit()

    # Configure missing song to return None from YTM
    ytm.resolve_map["missing song"] = None

    for nick in ("", "   ", "Анонім", " ANONYMOUS "):
        with pytest.raises(RadioError, match="замовити трек, увійдіть або вкажіть нік"):
            await radio.request_track(client_id="cli_unnamed", client_ip="10.0.0.9", track_id=t1.id, nick=nick)
    assert not ytm.resolve_calls
    assert not (await radio.build_state_payload())["queue"]

    # First order auto-resolves YTM and saves link to DB!
    await radio.request_track(
        client_id="cli_user_aaaa1111",
        client_ip="10.0.0.1",
        track_id=t1.id,
        nick="Alice",
        target="  ДЛЯ  для Bob  ",
        message="Happy day!",
    )
    first_order = (await radio.build_state_payload())["queue"][0]
    assert first_order["target"] == "Bob"
    assert first_order["message"] == "Happy day!"
    async with sf() as s:
        db_t1 = (await s.execute(select(Track).where(Track.id == t1.id))).scalar_one()
        assert db_t1.ytm_video_id is not None
        assert db_t1.link_youtube_music.startswith("https://music.youtube.com/watch?v=")
        assert db_t1.ytm_status == "resolved"

    # Same client cannot hold two active votes
    with pytest.raises(RadioError, match="вже віддали голос"):
        await radio.request_track(
            client_id="cli_user_aaaa1111",
            client_ip="10.0.0.1",
            track_id=t2.id,
            nick="Alice",
        )

    # Missing YTM song returns clear error and marks not_found
    with pytest.raises(RadioError, match="YouTube Music"):
        await radio.request_track(
            client_id="cli_user_bbbb2222",
            client_ip="10.0.0.2",
            track_id=t_missing.id,
            nick="Bob",
        )

    # Only a named guest can support Bob's order, including on legacy requests without queueItemId.
    await radio.request_track(client_id="cli_user_bbbb2222", client_ip="10.0.0.2", track_id=t2.id, nick="Bob", target="Carol")
    supporter = dict(client_id="cli_user_cccc3333", client_ip="10.0.0.3", track_id=t2.id)
    for nick in ("", "  АНОНІМ ", "Anonymous"):
        with pytest.raises(RadioError, match="увійдіть або вкажіть нік"):
            await radio.request_track(**supporter, nick=nick)
    queued = next(q for q in (await radio.build_state_payload())["queue"] if q["id"] == t2.id)
    assert queued["votesCount"] == 1
    with pytest.raises(RadioError, match="вже немає в черзі"):
        await radio.request_track(**supporter, nick="Dave", queue_item_id="expired")
    await radio.request_track(**supporter, nick="Dave", queue_item_id=queued["queueItemId"], target="Ignored")

    state = await radio.build_state_payload(client_id="cli_user_bbbb2222")
    assert [q["id"] for q in state["queue"]] == [t2.id, t1.id]
    assert state["queue"][0]["votesCount"] == 2
    assert any(v["nick"] == "Dave" and not v["isMine"] for v in state["queue"][0]["votes"])
    assert state["queue"][0]["target"] == "Carol"  # First requester's dedication preserved!
    # Verify foreign clientIds/IPs are never leaked
    for vote in state["queue"][0]["votes"]:
        assert set(vote.keys()) == {"nick", "username", "isMine", "weight", "isBlossom"}

    # play_next picks t2 (highest votes), puts it in cooldown, logs played request
    await radio.play_next()
    assert radio.current["id"] == t2.id
    assert radio.current["requestedBy"] == "Bob"
    assert radio.current["target"] == "Carol"

    # Currently playing track cannot be ordered
    with pytest.raises(RadioError, match="зараз грає"):
        await radio.request_track(client_id="cli_user_dddd4444", client_ip="10.0.0.4", track_id=t2.id, nick="Eve")

    # Advance to t1 — now t2 is in 10-min cooldown and still cannot be ordered
    await radio.play_next()
    assert radio.current["id"] == t1.id
    with pytest.raises(RadioError, match="грала нещодавно"):
        await radio.request_track(client_id="cli_user_dddd4444", client_ip="10.0.0.4", track_id=t2.id, nick="Eve")

    # Unvote removes queue item if last vote is removed
    await radio.request_track(client_id="cli_user_eeee5555", client_ip="10.0.0.5", track_id=t3.id, nick="Frank")
    assert len((await radio.build_state_payload())["queue"]) == 1
    await radio.unvote(client_id="cli_user_eeee5555")
    assert len((await radio.build_state_payload())["queue"]) == 0


@pytest.mark.asyncio
async def test_blossom_support_and_refund(test_env):
    from backend.db.models import User

    sf = test_env["session_factory"]
    radio = test_env["radio"]
    async with sf() as session:
        anime = Anime(title="Blossom test")
        session.add(anime)
        await session.flush()
        track, _ = await upsert_anime_track(session, anime_id=anime.id, title="A song", primary_artist="Artist")
        supporter = User(username="Supporter", username_normalized="supporter", blossom_balance=2)
        session.add(supporter)
        await session.commit()
        user_id, track_id = supporter.id, track.id

    await radio.request_track(client_id="order-client", client_ip="10.0.0.1", track_id=track_id, nick="Author")
    await radio.request_track(client_id="support-client", client_ip="10.0.0.2", track_id=track_id, nick="Supporter", user_id=user_id, blossom=True)
    state = await radio.build_state_payload(client_id="support-client", user_id=user_id)
    assert state["queue"][0]["votesCount"] == 101
    assert state["queue"][0]["blossomBoosters"] == ["Supporter"]
    async with sf() as session:
        assert (await session.get(User, user_id)).blossom_balance == 1
    await radio.unvote(client_id="support-client", user_id=user_id)
    async with sf() as session:
        assert (await session.get(User, user_id)).blossom_balance == 2
    assert (await radio.build_state_payload())["queue"][0]["votesCount"] == 1


@pytest.mark.asyncio
async def test_admin_hot_swap_ytm_version_updates_live_broadcast(test_env):
    sf = test_env["session_factory"]
    radio = test_env["radio"]

    async with sf() as s:
        anime = Anime(title="Death Note")
        s.add(anime)
        await s.flush()
        tr, _ = await upsert_anime_track(s, anime_id=anime.id, title="the WORLD", primary_artist="Nightmare", track_type="OP", type_number=1)
        await s.commit()

    await radio.play_next()
    assert radio.current["id"] == tr.id
    old_rev = radio.current["streamRevision"]

    # Update track's YTM video ID in DB and hot-swap
    async with sf() as s:
        db_tr = (await s.execute(select(Track).where(Track.id == tr.id))).scalar_one()
        db_tr.ytm_video_id = "newVideo123"
        db_tr.link_youtube_music = "https://music.youtube.com/watch?v=newVideo123"
        await s.commit()

    time.sleep(0.02)
    await radio.hot_swap_track_version(tr.id)
    assert radio.current["ytmVideoId"] == "newVideo123"
    assert radio.current["streamRevision"] >= old_rev


@pytest.mark.asyncio
async def test_timer_expiry_broadcasts_next_track_without_self_cancel(test_env, monkeypatch):
    """Regression: natural timer expiration must broadcast the next track to all WS listeners."""
    sf = test_env["session_factory"]
    radio = test_env["radio"]

    async with sf() as s:
        anime = Anime(title="FMA")
        s.add(anime)
        await s.flush()
        t1, _ = await upsert_anime_track(s, anime_id=anime.id, title="Again", primary_artist="YUI", track_type="OP", type_number=1)
        t2, _ = await upsert_anime_track(s, anime_id=anime.id, title="Period", primary_artist="Chemistry", track_type="OP", type_number=4)
        await s.commit()

    sent_messages: list[dict] = []

    class FakeWS:
        async def send_json(self, payload: dict) -> None:
            sent_messages.append(payload)

        async def close(self) -> None:
            pass

    ws = FakeWS()
    ws_dup_tab = FakeWS()
    ws_other_guest = FakeWS()
    ws_user_pc = FakeWS()
    ws_user_phone = FakeWS()
    radio._started = True
    await radio.register_ws(ws, "cli_timer_1111", "127.0.0.1")
    await radio.register_ws(ws_dup_tab, "cli_timer_1111", "127.0.0.1")
    assert radio.listeners_count == 1
    await radio.register_ws(ws_other_guest, "cli_guest_2222", "127.0.0.1")
    assert radio.listeners_count == 2  # Two guests on same Wi-Fi count as 2 devices
    await radio.register_ws(ws_user_pc, "cli_pc_3333", "10.0.0.1", user_id="user_abc")
    await radio.register_ws(ws_user_phone, "cli_phone_4444", "203.0.113.10", user_id="user_abc")
    assert radio.listeners_count == 3  # Same logged-in participant on 2 devices counts as 1
    assert radio.get_user_presence("user_abc") == "online"
    await radio.handle_ws_message(ws_user_phone, {"type": "presence", "listening": True})
    assert radio.get_user_presence("user_abc") == "listening"
    await radio.unregister_ws(ws_dup_tab)
    await radio.unregister_ws(ws_other_guest)
    await radio.unregister_ws(ws_user_pc)
    await radio.unregister_ws(ws_user_phone)
    assert radio.listeners_count == 1
    assert radio.get_user_presence("user_abc") == "offline"

    # Speed up track duration clamping ONLY for this timer test
    monkeypatch.setattr("backend.services.radio.normalize_playable_duration", lambda _d: 0.05)

    await radio.play_next()
    first_id = radio.current["id"]
    sent_messages.clear()

    # Wait for natural timer expiry -> play_next() -> broadcast_state()
    await asyncio.sleep(0.2)
    await radio.stop()

    state_msgs = [m for m in sent_messages if m.get("type") == "state"]
    assert len(state_msgs) >= 1, "Timer expiry failed to broadcast next track state!"
    assert state_msgs[0]["current"]["id"] in {t1.id, t2.id}
    assert state_msgs[0]["current"]["id"] != first_id


@pytest.mark.asyncio
async def test_admin_cooldown_endpoints_and_live_expiry_map(test_env):
    sf = test_env["session_factory"]
    radio = test_env["radio"]
    client = test_env["client"]

    # Guests cannot access cooldown admin endpoints
    assert (await client.get("/api/admin/radio/cooldowns")).status_code in {401, 403}

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    async with sf() as s:
        anime = Anime(title="JoJo")
        s.add(anime)
        await s.flush()
        t1, _ = await upsert_anime_track(s, anime_id=anime.id, title="Track A", primary_artist="Coda")
        t2, _ = await upsert_anime_track(s, anime_id=anime.id, title="Track B", primary_artist="Yes")
        await s.commit()

    await radio.play_next()
    first_id = radio.current["id"]
    state = await radio.build_state_payload()
    assert first_id in state["cooldowns"]
    assert state["cooldownSeconds"] == 600

    # Admin reads overview
    r_get = await client.get("/api/admin/radio/cooldowns", headers=headers)
    assert r_get.status_code == 200
    body = r_get.json()
    assert body["cooldownSeconds"] == 600
    assert any(item["trackId"] == first_id and item["remainingSeconds"] > 0 for item in body["items"])

    # Admin updates global cooldown duration to 180s
    r_cfg = await client.put("/api/admin/radio/cooldown-settings", json={"cooldownSeconds": 180}, headers=headers)
    assert r_cfg.status_code == 200
    assert r_cfg.json()["cooldownSeconds"] == 180

    # Admin sets custom remaining cooldown for specific track to 90s
    r_set = await client.put(f"/api/admin/radio/cooldowns/{t2.id}", json={"remainingSeconds": 90}, headers=headers)
    assert r_set.status_code == 200
    assert 80 <= radio.get_cooldown_remaining(t2.id) <= 95

    # Admin clears single track cooldown
    r_del = await client.delete(f"/api/admin/radio/cooldowns/{t2.id}", headers=headers)
    assert r_del.status_code == 200
    assert radio.get_cooldown_remaining(t2.id) == 0

    # Admin clears all cooldowns
    r_all = await client.delete("/api/admin/radio/cooldowns", headers=headers)
    assert r_all.status_code == 200
    assert r_all.json()["items"] == []
    assert radio.get_cooldown_track_ids() == []

    # Anime/title cooldown is active and blocks ordering another track from the same anime
    other_id = t1.id if first_id == t2.id else t2.id
    assert anime.id in state["animeCooldowns"]
    assert state["animeCooldownSeconds"] == 300
    with pytest.raises(RadioError, match="тайтлу"):
        await radio.request_track(client_id="cli_cd_anime_1", client_ip="10.0.0.9", track_id=other_id, nick="Tester")

    # Admin updates anime cooldown setting & custom remaining time, then clears it
    r_acfg = await client.put("/api/admin/radio/cooldown-settings", json={"animeCooldownSeconds": 120}, headers=headers)
    assert r_acfg.status_code == 200
    assert r_acfg.json()["animeCooldownSeconds"] == 120

    r_aset = await client.put(f"/api/admin/radio/anime-cooldowns/{anime.id}", json={"remainingSeconds": 45}, headers=headers)
    assert r_aset.status_code == 200
    assert 35 <= radio.get_anime_cooldown_remaining(anime.id) <= 50

    r_adel = await client.delete(f"/api/admin/radio/anime-cooldowns/{anime.id}", headers=headers)
    assert r_adel.status_code == 200
    assert radio.get_anime_cooldown_remaining(anime.id) == 0

    # Now other_id from the same anime can be ordered cleanly
    await radio.request_track(client_id="cli_cd_anime_1", client_ip="10.0.0.9", track_id=other_id, nick="Tester")


@pytest.mark.asyncio
async def test_admin_pause_and_resume_broadcast_keeps_queue_open(test_env):
    sf = test_env["session_factory"]
    radio = test_env["radio"]
    client = test_env["client"]

    # Guests cannot pause or resume broadcast
    assert (await client.post("/api/admin/radio/pause")).status_code in {401, 403}
    assert (await client.post("/api/admin/radio/resume")).status_code in {401, 403}

    async with sf() as s:
        anime1 = Anime(title="Anime One")
        anime2 = Anime(title="Anime Two")
        s.add_all([anime1, anime2])
        await s.flush()
        t1, _ = await upsert_anime_track(s, anime_id=anime1.id, title="Song One", primary_artist="Artist A")
        t2, _ = await upsert_anime_track(s, anime_id=anime2.id, title="Song Two", primary_artist="Artist B")
        await s.commit()

    radio._started = True
    await radio.play_next()
    assert radio.current is not None
    playing_id = radio.current["id"]
    queued_track = t2 if playing_id == t1.id else t1

    # Admin logs in and pauses broadcast
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    r_pause = await client.post("/api/admin/radio/pause", headers=headers)
    assert r_pause.status_code == 200
    assert r_pause.json()["broadcastPaused"] is True
    assert radio.broadcast_paused is True
    assert radio.current is None

    state_paused = await radio.build_state_payload()
    assert state_paused["broadcastPaused"] is True
    assert state_paused["current"] is None

    # Skipping while paused returns 409; catalog changes do not auto-start random playback
    r_skip = await client.post("/api/admin/radio/skip", headers=headers)
    assert r_skip.status_code == 409
    await radio.on_catalog_changed("test while paused")
    assert radio.current is None

    # Listeners can still order tracks into the queue while paused without auto-starting playback
    await radio.request_track(
        client_id="cli_paused_listener_1",
        client_ip="10.0.0.12",
        track_id=queued_track.id,
        nick="Listener1",
    )
    assert radio.current is None
    state_with_order = await radio.build_state_payload()
    assert len(state_with_order["queue"]) == 1
    assert state_with_order["queue"][0]["id"] == queued_track.id

    # Admin resumes broadcast -> immediately plays the queued user order!
    r_resume = await client.post("/api/admin/radio/resume", headers=headers)
    assert r_resume.status_code == 200
    assert r_resume.json()["broadcastPaused"] is False
    assert radio.broadcast_paused is False
    assert radio.current is not None
    assert radio.current["id"] == queued_track.id
    assert radio.current["requestedBy"] == "Listener1"


@pytest.mark.asyncio
async def test_transient_ytm_failure_never_poisons_status_and_tv_audio_stays_in_pool(test_env, monkeypatch):
    from backend.services.catalog import load_track_with_relations
    from backend.services.ytm import YTMTransientError

    sf = test_env["session_factory"]
    radio = test_env["radio"]
    ytm = test_env["ytm"]

    async with sf() as s:
        anime = Anime(title="JoJo")
        s.add(anime)
        await s.flush()
        t_saved, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="BROKEN GAMES",
            primary_artist="FZMZ",
            link_youtube_music="https://music.youtube.com/watch?v=k6FdQMCiPME",
            tv_audio="wvadob.mp3",
            tv_video_duration=87.12,
            duration=236.0,
        )
        t_unsearched, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="We Are!",
            primary_artist="Hiroshi Kitadani",
        )
        t_tv_only, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="TV Only Track",
            primary_artist="Artist",
            tv_audio="abc123.mp3",
            tv_video_duration=89.0,
        )
        t_tv_only.ytm_status = "not_found"
        await s.commit()

    # 1. Pool must include ytm_status="not_found" tracks that have tv_audio fallback
    async with sf() as s:
        pool = await radio._load_playable_pool(s)
        pool_ids = {tr.id for tr in pool}
        assert t_saved.id in pool_ids
        assert t_unsearched.id in pool_ids
        assert t_tv_only.id in pool_ids

    # 2. Transient extract_stream_info failure on saved ytm_video_id must NOT mark not_found or overwrite duration
    orig_extract = ytm.extract_stream_info

    async def _fail_extract(_vid: str, *, force: bool = False):
        return None

    monkeypatch.setattr(ytm, "extract_stream_info", _fail_extract)

    async with sf() as s:
        db_saved = await load_track_with_relations(s, t_saved.id)
        assert db_saved is not None
        ok, mutated = await radio._ensure_track_playable(s, db_saved)
        assert ok is False
        assert mutated is False
        assert db_saved.ytm_status == "resolved"
        assert db_saved.duration == 236.0

    # 3. Transient error in resolve_track must NOT mark unsearched track as not_found
    async def _fail_resolve(**_kwargs):
        raise YTMTransientError("network down")

    monkeypatch.setattr(ytm, "resolve_track", _fail_resolve)

    async with sf() as s:
        db_unsearched = await load_track_with_relations(s, t_unsearched.id)
        assert db_unsearched is not None
        ok, mutated = await radio._ensure_track_playable(s, db_unsearched)
        assert ok is False
        assert mutated is False
        assert db_unsearched.ytm_status == "unsearched"

    # 4. If all candidates fail transiently while started, play_next schedules a retry timer instead of dying
    async with sf() as s:
        db_tv = (await s.execute(select(Track).where(Track.id == t_tv_only.id))).scalar_one()
        db_tv.tv_audio = None
        # With failover enabled, the saved video would also have a valid TV fallback.
        (await s.get(Track, t_saved.id)).tv_audio = None
        await s.commit()

    radio._started = True
    await radio.play_next()
    assert radio.current is None
    assert radio._timer_task is not None and not radio._timer_task.done()
    await radio.stop()

    # Restore extract_stream_info cleanly
    monkeypatch.setattr(ytm, "extract_stream_info", orig_extract)


@pytest.mark.asyncio
async def test_state_snapshot_personalizes_live_reactions_without_name_error(test_env):
    from backend.services.radio import LIVE_REACTION_EMOJIS

    radio = test_env["radio"]
    emoji = LIVE_REACTION_EMOJIS[0]
    radio.current = {"id": "trk_rx_1", "title": "Reaction Song", "startedAt": 1700000000000, "duration": 180.0}
    radio._live_track_key = "trk_rx_1:1700000000000"
    radio._live_track_reactions = {emoji: {"u:user_a"}}

    snap = await radio._build_state_snapshot()
    owner_view = snap.for_listener(client_id="cli_a", user_id="user_a")
    other_view = snap.for_listener(client_id="cli_b", user_id="user_b")

    assert owner_view["liveReactions"]["counts"][emoji] == 1
    assert owner_view["liveReactions"]["mine"] == [emoji]
    assert other_view["liveReactions"]["counts"][emoji] == 1
    assert other_view["liveReactions"]["mine"] == []
