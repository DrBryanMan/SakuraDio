"""Concurrency, restart, source selection and administrative controls."""
import asyncio
import time

import pytest
from sqlalchemy import func, select
from fastapi import HTTPException

from backend.db.models import (Anime, ListeningTime, PlayLog, QueueItem,
                               RewardLedger, Track, User)
from backend.services import import_jobs
from backend.services.radio import RadioEngine
from backend.services.rewards import add_ledger, refund_tracks
from backend.services.resilience import Circuit

pytestmark = pytest.mark.asyncio


async def admin_headers(client):
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    return {"X-CSRF-Token": login.json()["csrfToken"]}


async def seed(env):
    async with env["session_factory"]() as session:
        anime = Anime(title="Series")
        user = User(username="Author", username_normalized="author", blossom_balance=2)
        session.add_all([anime, user])
        await session.flush()
        song = Track(anime_id=anime.id, title="Song", ytm_video_id="TestVideo01",
                     ytm_status="resolved", duration=195)
        session.add(song)
        await session.commit()
        return user.id, song.id


async def order(radio, uid, tid, **kwargs):
    await radio.request_track(client_id="client-" + uid, client_ip="127.0.0.1", track_id=tid,
                              user_id=uid, nick="Author", **kwargs)


async def test_slow_probe_outside_lock_and_coalesced(test_env, monkeypatch):
    uid, tid = await seed(test_env)
    r = test_env["radio"]
    entered, release = asyncio.Event(), asyncio.Event()
    calls = []
    async def slow(vid):
        calls.append(vid)
        entered.set()
        await release.wait()
        return {"duration": 195}
    monkeypatch.setattr(test_env["ytm"], "extract_stream_info", slow)
    task = asyncio.create_task(order(r, uid, tid))
    await asyncio.wait_for(entered.wait(), 2)
    second = asyncio.create_task(r._probe(tid))
    await asyncio.wait_for(r.pause_broadcast(), 1)
    release.set()
    await asyncio.gather(task, second)
    assert len(calls) == 1
    assert not r.current


async def test_technical_refund_and_author_withdrawal(test_env):
    uid, tid = await seed(test_env)
    r = test_env["radio"]
    await r.request_track(client_id="guest-client", client_ip="127.0.0.1", nick="One",
                          track_id=tid, target="friend", message="private dedication")
    await order(r, uid, tid, blossom=True)
    await r.unvote(client_id="guest-client")
    q = (await r.build_state_payload())["queue"][0]
    assert q["requestedBy"] == "Author" and not q["target"] and not q["message"]
    async with test_env["session_factory"]() as s:
        await refund_tracks(s, [tid])
        await refund_tracks(s, [tid])
        await s.commit()
    result = await test_env["client"].delete(f"/api/tracks/{tid}", headers=await admin_headers(test_env["client"]))
    assert result.status_code == 200, result.text
    async with test_env["session_factory"]() as s:
        assert (await s.get(User, uid)).blossom_balance == 2
        assert await s.scalar(select(func.count(RewardLedger.id))) == 2


async def test_playback_failure_refunds_queue(test_env):
    uid, tid = await seed(test_env)
    r = test_env["radio"]
    await order(r, uid, tid, blossom=True)
    test_env["ytm"].stream_map["TestVideo01"] = None
    await r.play_next()
    async with test_env["session_factory"]() as s:
        assert (await s.get(User, uid)).blossom_balance == 2
        assert not await s.scalar(select(QueueItem.id))


async def test_atomic_debits(test_env):
    uid, _ = await seed(test_env)
    async def debit():
        async with test_env["session_factory"]() as s:
            user = await s.get(User, uid)
            try:
                await add_ledger(s, user, "test", blossom_delta=-2)
                await s.commit()
                return True
            except HTTPException:
                return False
    assert sum(await asyncio.gather(debit(), debit())) == 1
    async with test_env["session_factory"]() as s:
        assert (await s.get(User, uid)).blossom_balance == 0
        assert await s.scalar(select(func.count(RewardLedger.id))) == 1


async def test_restore_same_play_without_recharging(test_env):
    uid, tid = await seed(test_env)
    r = test_env["radio"]
    await order(r, uid, tid, message="Hello", blossom=True)
    await r.play_next()
    await r.set_track_cooldown(tid, 456)
    other = RadioEngine(test_env["session_factory"], test_env["ytm"])
    await other.start()
    try:
        assert other.current["playLogId"] == r.current["playLogId"]
        assert other.current["startedAt"] == r.current["startedAt"]
        assert other.current["message"] == "Hello"
        assert other.get_cooldown_remaining(tid) > 450
        async with test_env["session_factory"]() as s:
            assert await s.scalar(select(func.count(PlayLog.id))) == 1
            assert (await s.get(User, uid)).blossom_balance == 1
        await other.pause_broadcast()
    finally:
        await other.stop()
    await r.start()
    assert r.broadcast_paused and r.current is None


async def test_meter_counts_union_and_qualifies(test_env):
    uid, tid = await seed(test_env)
    r = test_env["radio"]
    await r.play_next()
    start = r.current["startedAt"] / 1000
    clients = [dict(userId=uid, listening=True, heardUntil=start+40)] * 2
    clock = r._hearing
    clock.sync(clients, r.current, start)
    clock.sync(clients[1:], r.current, start+10)
    clock.sync([], None, start+35)
    await r.flush_listening()
    await r.flush_listening()
    async with test_env["session_factory"]() as s:
        row = await s.scalar(select(ListeningTime))
        assert row.milliseconds == 35000 and row.qualified


async def test_alternate_then_tv_source(test_env):
    _, tid = await seed(test_env)
    r = test_env["radio"]
    c = test_env["client"]
    url = f"/api/tracks/{tid}/alternatives"
    res = await c.put(url, json=["AltVideo001"], headers=await admin_headers(test_env["client"]))
    assert res.status_code == 200, res.text
    test_env["ytm"].stream_map.update(TestVideo01=None, AltVideo001={"duration": 201})
    await r.play_next()
    assert r.current["ytmVideoId"] == "AltVideo001" and r.current["duration"] == 201
    async with test_env["session_factory"]() as s:
        track = await s.get(Track, tid)
        track.tv_audio, track.tv_video_duration = "abc123.mp3", 90
        await s.commit()
    test_env["ytm"].stream_map["AltVideo001"] = None
    await r.play_next()
    assert r.current["audioSource"] == "anisongdb" and r.current["duration"] == 90
    assert (await c.get(url, headers=await admin_headers(test_env["client"]))).json()[0]["failures"] == 1


async def test_catalog_patch_and_status(test_env):
    _, tid = await seed(test_env)
    r, c = test_env["radio"], test_env["client"]
    base = (await c.get("/api/catalog")).json()
    async with test_env["session_factory"]() as s:
        (await s.get(Track, tid)).title = "New"
        await s.commit()
    await r.on_catalog_changed()
    patch = (await c.get("/api/catalog/changes", params={"since": base["catalogVersion"]})).json()
    assert patch["changes"]["animes"]["updated"][0]["tracks"][0]["title"] == "New"
    assert "animes" in (await c.get("/api/catalog/changes?since=0")).json()
    assert (await c.get("/api/admin/status")).status_code in (401, 403)
    status = (await c.get("/api/admin/status", headers=await admin_headers(test_env["client"]))).json()
    assert "YTM" in status["sources"] and status["balanceMismatches"] == 1


async def test_track_edits_refresh_only_affected_rows(test_env, monkeypatch):
    from backend.routers import public
    from backend.services.catalog import load_full_catalog
    from backend.db.models import Artist, ArtistRelease, TrackArtist

    _, tid = await seed(test_env)
    c, sf = test_env["client"], test_env["session_factory"]
    headers = await admin_headers(c)
    async with sf() as s:
        artist = Artist(name="Old", name_normalized="old")
        other = Anime(title="Hidden songs")
        s.add_all([artist, other])
        await s.flush()
        release = ArtistRelease(artist_id=artist.id, title="Single")
        hidden = Track(anime_id=other.id, title="Hidden", is_banned=True, ban_visible=False)
        s.add_all([hidden, release])
        await s.flush()
        song = Track(release_id=release.id, title="Album track")
        s.add_all([song, TrackArtist(track_id=tid, artist_id=artist.id, position=0),
                   TrackArtist(track_id=hidden.id, artist_id=artist.id, position=0)])
        await s.commit()
    base = (await c.get("/api/catalog")).json()
    reads = []
    async def traced(session, **kwargs):
        reads.append(kwargs.get("track_ids"))
        return await load_full_catalog(session, **kwargs)
    monkeypatch.setattr(public, "load_full_catalog", traced)
    async def cached_stream(vid, *, force=False):
        assert not force
        return {"duration": 201}
    monkeypatch.setattr(test_env["ytm"], "extract_stream_info", cached_stream)
    for track_id, body in [(tid, {"artist": "A new artist", "videoId": "NewVideo001"}),
                           (song.id, {"title": "Edited"})]:
        res = await c.post(f"/api/tracks/{track_id}/ytm-version", headers=headers, json=body)
        assert res.status_code == 200, res.text
    params = {"since": base["catalogVersion"]}
    delta = (await c.get("/api/catalog/changes", params=params)).json()
    assert len(delta["changes"]["animes"]["updated"]) == 1
    assert delta["changes"]["releases"]["updated"][0]["tracks"][0]["title"] == "Edited"
    assert [art["trackIds"] for art in delta["changes"]["artists"]["updated"]] == [[tid], []]
    assert (await c.get("/api/catalog/changes", params=params)).json() == delta
    updated = (await c.get("/api/catalog")).json()
    assert reads == [{tid, song.id}]
    async with sf() as s:
        assert updated == {"catalogVersion": delta["catalogVersion"], **await load_full_catalog(s)}
    test_env["radio"].invalidate_catalog()
    await c.get("/api/catalog")
    assert reads[-1] is None


async def test_order_preparation_is_read_only_and_reuses_success(test_env, monkeypatch):
    uid, tid = await seed(test_env)
    r = test_env["radio"]
    calls = []
    async def extract(vid):
        calls.append(vid)
        return {"duration": 201}
    monkeypatch.setattr(test_env["ytm"], "extract_stream_info", extract)
    r._prepare_order(tid)
    r._prepare_order(tid)
    await r._order_warmups[tid]
    async with test_env["session_factory"]() as s:
        assert (await s.get(Track, tid)).duration == 195
        assert not await s.scalar(select(QueueItem.id))
    await order(r, uid, tid)
    assert calls == ["TestVideo01"]
    assert (await r.build_state_payload())["queue"][0]["duration"] == 201


async def test_preparation_expires_on_edit_and_queue_wins_over_auto(test_env):
    uid, tid = await seed(test_env)
    r = test_env["radio"]
    r._prepare_order(tid)
    await r._order_warmups[tid]
    async with test_env["session_factory"]() as s:
        (await s.get(Track, tid)).ytm_video_id = "NewVideo001"
        await s.commit()
    r.invalidate_catalog(track_ids=[tid])
    assert (await r._order_probe(tid)).video == "NewVideo001"
    await r.play_next()
    await r._prefetch_upcoming()
    assert r._upcoming_track_id == tid
    async with test_env["session_factory"]() as s:
        song = Track(title="Ordered", ytm_video_id="OtherSong01", ytm_status="resolved", duration=195)
        s.add(song)
        await s.commit()
    r.invalidate_catalog()
    await order(r, uid, song.id)
    await r.play_next()
    assert r.current["id"] == song.id


async def test_job_resumes_without_repeating_committed_items(test_env, monkeypatch):
    c, r, sf = test_env["client"], test_env["radio"], test_env["session_factory"]
    seen = []
    async def fake(s, mid, **kwargs):
        seen.append(mid)
        s.add(Anime(title=str(mid)))
        await s.flush()
        if mid == 2:
            raise ValueError("bad item")
        return {"malId": mid}
    monkeypatch.setattr(import_jobs, "import_mal_id_full", fake)
    headers = await admin_headers(c)
    path = "/api/admin/imports"
    response = await c.post(path, headers=headers, json={"malIds": [1, 2, 3]})
    assert response.status_code == 202, response.text
    url = path + "/" + response.json()["id"]
    await import_jobs.process_one(sf, r)
    await c.post(url + "/pause", headers=headers)
    assert not await import_jobs.process_one(sf, r)
    await c.post(url + "/resume", headers=headers)
    while await import_jobs.process_one(sf, r):
        pass
    data = (await c.get(url, headers=headers)).json()
    assert data["failed"] == 1 and data["done"] == 3 and seen == [1, 2, 3]
    async with sf() as s:
        assert await s.scalar(select(func.count(Anime.id))) == 2
    retry = (await c.post(url + "/retry", headers=headers)).json()
    assert retry["total"] == 1
    await c.post(path + "/" + retry["id"] + "/cancel", headers=headers)
    assert not await import_jobs.process_one(sf, r)


async def test_breaker_allows_one_probe():
    b = Circuit(threshold=2)
    for _ in range(2):
        assert b.enter()
        b.finish(False, .01)
    assert not b.enter()
    b.until = time.monotonic() - 1
    assert b.enter() and not b.enter()
    b.finish(True, .01)
    assert b.status()["state"] == "ok"


class Socket:
    def __init__(self):
        self.received = []

    async def send_json(self, data):
        self.received.append(data)

    async def close(self):
        pass


async def test_resync_and_private_discovery(test_env):
    c, r, sf = test_env["client"], test_env["radio"], test_env["session_factory"]
    uid, tid = await seed(test_env)
    await order(r, uid, tid)
    await r.play_next()
    login = (await c.post("/api/auth/register", json={"username": "Fan123", "password": "pass12345"})).json()
    listener = login["user"]["id"]
    headers = {"X-CSRF-Token": login["csrfToken"]}
    ws = Socket()
    await r.register_ws(ws, client_id="cli-fan12345", client_ip="127.0.0.1", user_id=listener)
    await r.handle_ws_message(ws, {"type": "presence", "listening": True})
    await r.handle_ws_message(ws, {"type": "resync"})
    assert [m["sequence"] for m in ws.received] == list(range(1, len(ws.received) + 1))
    assert [m["type"] for m in ws.received[-3:]] == ["chat_history", "state", "rewards_changed"]
    assert ws.received[-2]["stateRevision"] > 0
    assert "meterId" not in ws.received[-2]["current"]
    url = f"/api/me/favorites/{tid}"
    for method in ("POST", "POST", "DELETE", "POST"):
        response = await c.request(method, url, headers=headers)
        assert response.status_code == 200, response.text
    own = (await c.get("/api/users/Fan123")).json()
    assert own["discoveries"]["topAuthor"] == {"username": "Author", "count": 1}
    assert own["favorites"][0]["discoveredVia"] == "Author"
    assert (await c.get("/api/users/Author")).json()["discoveries"] is None
    from backend.db.models import UserNotification
    from backend.services.discoveries import summary
    async with sf() as s:
        notifications = (await s.scalars(select(UserNotification).where(
            UserNotification.kind == "discovery"))).all()
        assert len(notifications) == 1
        note = notifications[0]
        assert note.user_id == uid and not note.actor_username and "Fan123" not in note.body
        d = await summary(s, uid, [])
        assert d["people"] == d["songs"] == d["additions"] == 1
        assert d["topSong"]["title"] == "Song"
    c.cookies.clear()
    public = (await c.get("/api/users/Fan123")).json()
    assert not public["discoveries"] and "discoveredVia" not in public["favorites"][0]


async def test_no_discovery_for_inactive_player_or_self(test_env):
    c, r, sf = test_env["client"], test_env["radio"], test_env["session_factory"]
    uid, tid = await seed(test_env)
    await order(r, uid, tid)
    await r.play_next()
    login = (await c.post("/api/auth/register", json={"username": "Fan456", "password": "pass12345"})).json()
    response = await c.post(f"/api/me/favorites/{tid}", headers={"X-CSRF-Token": login["csrfToken"]})
    assert response.status_code == 200
    from backend.services.discoveries import credit
    from backend.db.models import Discovery
    async with sf() as s:
        assert not await credit(s, uid, uid, {"id": tid})
        assert not await s.scalar(select(Discovery.listener_id))


async def test_tv_preload_cannot_replace_live_ytm_or_poison_retry(test_env, monkeypatch):
    from backend.routers import media
    from fastapi import Response

    _, tid = await seed(test_env)
    r, c = test_env["radio"], test_env["client"]
    async with test_env["session_factory"]() as s:
        tr = await s.get(Track, tid)
        tr.tv_audio, tr.tv_video_duration = "short.mp3", 90
        await s.commit()

    async def tv(*args, **kwargs):
        return Response(b"short")

    async def unavailable(*args, **kwargs):
        raise HTTPException(502, "temporary error")

    monkeypatch.setattr(media, "_proxy_amq_media", tv)
    monkeypatch.setattr(media, "_proxy_ytm_stream", unavailable)
    url = f"/audio/track/{tid}?rev=1&recording="
    full = url + "ytm:TestVideo01"
    assert (await c.get(full)).status_code == 502  # queue preload without a chosen source
    r._upcoming_preview = {"id": tid, "audioSource": "ytm", "ytmVideoId": "TestVideo01"}
    assert (await c.get(full)).status_code == 502
    r._upcoming_preview = {"id": tid, "audioSource": "anisongdb"}
    short = await c.get(url + "anisongdb")
    assert short.content == b"short" and short.headers["cache-control"] == "no-store"
    await r.play_next()
    assert r.current["audioSource"] == "ytm"
    assert (await c.get(url + "anisongdb")).status_code == 409
    assert (await c.get(full)).status_code == 502
    assert r.current["audioSource"] == "anisongdb" and r.current["duration"] == 90
    assert (await c.get(url + "anisongdb")).content == b"short"


async def test_concurrent_stream_failover_keeps_play_and_start(test_env):
    uid, tid = await seed(test_env)
    r = test_env["radio"]
    c = test_env["client"]
    await c.put(f"/api/tracks/{tid}/alternatives", json=["AltVideo001"], headers=await admin_headers(c))
    await order(r, uid, tid, blossom=True)
    await r.play_next()
    original = r.current
    await asyncio.gather(*(r.failover(original, "TestVideo01") for _ in range(3)))
    assert r.current["ytmVideoId"] == "AltVideo001"
    assert r.current["startedAt"] == original["startedAt"]
    assert r.current["streamRevision"] > original["streamRevision"]
    assert r.current["playLogId"] == original["playLogId"]
    async with test_env["session_factory"]() as s:
        assert (await s.get(User, uid)).blossom_balance == 1
        assert await s.scalar(select(func.count(PlayLog.id))) == 1
