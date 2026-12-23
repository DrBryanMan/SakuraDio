from datetime import datetime, timezone

import pytest
from sqlalchemy import func, select

from backend.db.models import (
    Anime, GuestClientId, GuestProfile, RewardLedger, Track, TrackReport, TrackReviewVote, User, UserNotification,
)
from backend.services.security import create_session_token

pytestmark = pytest.mark.asyncio
ADMIN = {"Authorization": "Bearer tok_test_admin"}
GUEST = {"X-Client-Id": "guest_0001"}
OTHER = {"X-Client-Id": "guest_0002"}


async def seed(env):
    async with env["session_factory"]() as s:
        anime = Anime(title="Test anime")
        track = Track(anime=anime, title="Song", ytm_video_id="OldVideo001", ytm_status="resolved")
        s.add(track)
        await s.commit()
    path = f"/api/tracks/{track.id}"
    data = (await env["client"].get(path + "/review", headers=GUEST)).json()["track"]
    return path, data


async def queue(client, headers=ADMIN):
    res = await client.get("/api/track-reviews", headers=headers)
    assert res.status_code == 200, res.text
    return res.json()["items"]


async def reporter(env):
    async with env["session_factory"]() as session:
        user = User(username="Listener", username_normalized="listener", blossom_balance=3)
        session.add(user)
        await session.commit()
    token, _ = create_session_token(role="user", user_id=user.id)
    return user.id, {"Authorization": f"Bearer {token}"}


async def test_reports_include_author_and_utc_time_per_submission(test_env):
    path, track = await seed(test_env)
    client = test_env["client"]
    uid, headers = await reporter(test_env)
    async with test_env["session_factory"]() as session:
        guest = GuestProfile(current_nick="Мандрівник")
        session.add(GuestClientId(client_id=GUEST["X-Client-Id"], guest=guest))
        await session.commit()

    before = datetime.now(timezone.utc)
    for label, sender in [("member", headers), ("named", GUEST), ("anonymous", OTHER), ("admin", ADMIN)]:
        body = {"version": track["reviewVersion"], "note": label}
        assert (await client.post(path + "/reports", headers=sender, json=body)).status_code == 201
    item, = await queue(client)
    rows = {row["note"]: row for row in item["reports"]}
    assert rows["member"]["author"] == {"name": "Listener", "username": "Listener"}
    assert rows["named"]["author"] == {"name": "Гість · Мандрівник", "username": None}
    assert rows["anonymous"]["author"] == {"name": "Гість", "username": None}
    assert rows["admin"]["author"] == {"name": "Адміністратор", "username": None}
    for row in rows.values():
        assert before <= datetime.fromisoformat(row["createdAt"]) <= datetime.now(timezone.utc)
        assert uid not in str(row) and "guest_000" not in str(row)
    own, = await queue(client, headers)
    assert own["reports"] == [rows["member"]]


async def test_approved_correction_credits_author_once_and_updates_history(test_env, monkeypatch):
    path, track = await seed(test_env)
    client = test_env["client"]
    uid, headers = await reporter(test_env)
    messages = []

    async def capture(user_id, payload):
        messages.append((user_id, payload))

    monkeypatch.setattr(test_env["radio"], "send_to_user", capture)
    body = {"version": track["reviewVersion"], "title": "Correct", "artist": "New Artist"}
    assert (await client.post(path + "/reports", headers=headers, json=body)).status_code == 201
    report = (await queue(client, headers))[0]["reports"][0]
    assert not report["rewarded"]
    url = f"/api/track-reports/{report['id']}/approve"
    assert (await client.post(url, headers=ADMIN)).status_code == 200
    assert (await client.post(url, headers=ADMIN)).status_code == 409
    assert (await queue(client, headers))[0]["reports"][0]["rewarded"]
    history = await client.get("/api/admin/track-reports?status=approved", headers=ADMIN)
    archived, = history.json()["items"][0]["reports"]
    assert archived["rewarded"] and archived["author"]["username"] == "Listener"
    assert archived["changes"] == {"title": "Correct", "artist": "New Artist"}
    assert [(recipient, msg["type"]) for recipient, msg in messages] == [
        (uid, "rewards_changed"), (uid, "notification"),
    ]
    async with test_env["session_factory"]() as session:
        assert (await session.get(User, uid)).blossom_balance == 4
        entry, = await session.scalars(select(RewardLedger))
        assert entry.user_id == uid and entry.blossom_delta == 1
        assert entry.operation == "track_correction:" + report["id"]
        notification, = await session.scalars(select(UserNotification))
        assert notification.user_id == uid and "Correct" in notification.body
        assert notification.link == "/requests?tab=reports"


async def test_admin_history_separates_decisions_from_queue_and_private_reports(test_env):
    path, track = await seed(test_env)
    client = test_env["client"]
    _, member = await reporter(test_env)
    for headers, note in [(GUEST, "handled"), (member, "declined"), (OTHER, "waiting")]:
        body = {"version": track["reviewVersion"], "note": note}
        assert (await client.post(path + "/reports", json=body, headers=headers)).status_code == 201
    reports = {row["note"]: row["id"] for row in (await queue(client))[0]["reports"]}
    for note, decision in [("handled", "approve"), ("declined", "reject")]:
        url = f"/api/track-reports/{reports[note]}/{decision}"
        assert (await client.post(url, headers=ADMIN)).status_code == 200
    await client.put(path + "/vote", headers=GUEST, json={"version": track["reviewVersion"], "correct": False})
    item, = await queue(client)
    assert item["negative"] == 1 and [r["note"] for r in item["reports"]] == ["waiting"]

    url = "/api/admin/track-reports"
    for status, note in [("approved", "handled"), ("rejected", "declined")]:
        resp = await client.get(url, headers=ADMIN, params={"status": status})
        assert resp.status_code == 200 and resp.headers["cache-control"] == "private, no-store"
        data = resp.json()
        assert data["total"] == 1 and data["pages"] == data["page"] == 1
        item, = data["items"]
        row, = item["reports"]
        assert row["id"] == reports[note] and row["status"] == status
        assert "negative" not in item and "positive" not in item
    for headers in [GUEST, member]:
        assert (await client.get(url + "?status=approved", headers=headers)).status_code in (401, 403)
    assert (await client.get(url + "?status=pending", headers=ADMIN)).status_code == 422
    assert (await client.get(url + "?status=approved&page=0", headers=ADMIN)).status_code == 422


async def test_history_pages_count_individual_reports_even_on_the_same_track(test_env):
    _, track = await seed(test_env)
    async with test_env["session_factory"]() as session:
        session.add_all(TrackReport(
            id=f"report-{n:02}", track_id=track["id"], version=track["reviewVersion"], status="approved",
            reporter="guest:guest_0001", changes="{}", note=str(n), created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
        ) for n in range(27))
        await session.commit()
    notes = []
    for page in (1, 2):
        resp = await test_env["client"].get(f"/api/admin/track-reports?status=approved&page={page}", headers=ADMIN)
        data = resp.json()
        assert data["page"] == page and data["pages"] == 2 and data["total"] == 27
        notes.extend(int(row["note"]) for item in data["items"] for row in item["reports"])
    assert notes == list(reversed(range(27)))
    assert not await queue(test_env["client"])


async def test_correction_and_reward_roll_back_together(test_env, monkeypatch):
    from fastapi import HTTPException
    from backend.services import track_reviews

    path, track = await seed(test_env)
    client = test_env["client"]
    uid, headers = await reporter(test_env)
    body = {"version": track["reviewVersion"], "youtubeMusic": "https://youtu.be/NewVideo001"}
    await client.post(path + "/reports", headers=headers, json=body)
    report = (await queue(client))[0]["reports"][0]
    url = f"/api/track-reports/{report['id']}/approve"

    async def fail_after_credit(*args, **kwargs):
        raise HTTPException(503, "Test failure before commit")

    with monkeypatch.context() as patch:
        patch.setattr(track_reviews, "create_notification", fail_after_credit)
        assert (await client.post(url, headers=ADMIN)).status_code == 503
    item, = await queue(client, headers)
    assert item["track"]["ytmVideoId"] == "OldVideo001"
    assert item["reports"][0]["status"] == "pending" and not item["reports"][0]["rewarded"]
    async with test_env["session_factory"]() as session:
        assert (await session.get(User, uid)).blossom_balance == 3
    assert (await client.post(url, headers=ADMIN)).status_code == 200
    async with test_env["session_factory"]() as session:
        assert (await session.get(User, uid)).blossom_balance == 4
        assert (await session.get(Track, track["id"])).ytm_video_id == "NewVideo001"


@pytest.mark.parametrize("case", ["guest", "admin", "note", "reject", "self", "bad_stream", "stale"])
async def test_no_correction_reward_without_eligible_approval(test_env, case):
    path, track = await seed(test_env)
    client = test_env["client"]
    uid, headers = await reporter(test_env)
    moderator = ADMIN
    if case == "self":
        token, _ = create_session_token(role="admin", user_id=uid)
        moderator = {"Authorization": f"Bearer {token}"}
    sender = {"guest": GUEST, "admin": ADMIN}.get(case, headers)
    body = {"version": track["reviewVersion"], "note": "Wrong song"}
    if case != "note":
        body["title"] = "Changed"
    if case == "bad_stream":
        body["youtubeMusic"] = "https://youtu.be/NewVideo001"
        test_env["ytm"].stream_map["NewVideo001"] = None
    assert (await client.post(path + "/reports", headers=sender, json=body)).status_code == 201
    report = (await queue(client))[0]["reports"][0]
    if case == "stale":
        await client.post(path + "/ytm-version", headers=ADMIN, json={"title": "Another edit"})
    decision = "reject" if case == "reject" else "approve"
    response = await client.post(f"/api/track-reports/{report['id']}/{decision}", headers=moderator)
    assert response.status_code == {"bad_stream": 422, "stale": 409}.get(case, 200), response.text
    async with test_env["session_factory"]() as session:
        assert (await session.get(User, uid)).blossom_balance == 3
        assert not await session.scalar(select(RewardLedger.id))
        assert not await session.scalar(select(UserNotification.id))


async def test_votes_are_per_listener_and_version_and_only_admin_can_verify(test_env):
    client = test_env["client"]
    path, track = await seed(test_env)
    version = {"version": track["reviewVersion"]}
    token, _ = create_session_token(role="user", user_id="registered")
    user = {"Authorization": f"Bearer {token}"}
    assert (await client.post(path + "/verify", headers=user, json=version)).status_code == 401
    for headers, correct in [(user | GUEST, True), (user | OTHER, False), (GUEST, True), (GUEST, True)]:
        res = await client.put(path + "/vote", headers=headers, json={**version, "correct": correct})
        assert res.status_code == 200, res.text
    assert (await client.get(path + "/review", headers=user)).json()["myVote"] is False
    assert await queue(client, GUEST) == []
    item, = await queue(client)
    assert (item["positive"], item["negative"]) == (1, 1)
    assert (await client.post(path + "/verify", headers=ADMIN, json=version)).status_code == 200
    assert await queue(client) == []
    assert (await client.get(path + "/review", headers=user)).json()["track"]["verified"]
    res = await client.put(path + "/vote", headers=OTHER, json={**version, "correct": False})
    assert res.status_code == 409
    res = await client.post(path + "/ytm-version", json={"videoId": "NewVideo001"}, headers=ADMIN)
    assert res.status_code == 200
    updated = (await client.get(path + "/review", headers=user)).json()
    assert not updated["track"]["verified"] and updated["myVote"] is None
    assert await queue(client) == []
    assert (await client.post(path + "/verify", headers=ADMIN, json=version)).status_code == 409


async def test_report_approval_checks_stream_updates_existing_track_and_preserves_identity(test_env):
    client = test_env["client"]
    path, track = await seed(test_env)
    body = dict(version=track["reviewVersion"], title="Correct", artist="One, Two", album="Album",
                type="OST", episode=2, part=1, partLabel="Test",
                youtubeMusic="https://youtu.be/NewVideo001?t=9", note="Wrong version",
                spotify="https://open.spotify.com/track/1234567890123456789012")
    assert (await client.post(path + "/reports", headers=GUEST, json=body)).status_code == 201
    assert (await client.post(path + "/reports", headers=GUEST, json=body)).status_code == 409
    assert await queue(client, OTHER) == []
    item, = await queue(client)
    assert item["track"]["title"] == "Song"
    url = "/api/track-reports/" + item["reports"][0]["id"] + "/approve"
    assert (await client.post(url, headers=GUEST)).status_code == 401
    test_env["ytm"].stream_map["NewVideo001"] = None
    assert (await client.post(url, headers=ADMIN)).status_code == 422
    assert (await queue(client))[0]["track"]["title"] == "Song"
    test_env["ytm"].stream_map.clear()
    res = await client.post(url, headers=ADMIN)
    assert res.status_code == 200, res.text
    assert (await client.post(url, headers=ADMIN)).status_code == 409
    assert await queue(client) == []
    item, = await queue(client, GUEST)
    assert item["reports"][0]["status"] == "approved"
    data = item["track"]
    assert data["verified"] and data["id"] == track["id"] and data["animeId"] == track["animeId"]
    assert data["title"] == "Correct" and data["artists"] == ["One", "Two"] and data["album"] == "Album"
    assert data["episode"] == 2 and data["type"] == "OST" and data["partLabel"] == "Test"
    assert data["ytmVideoId"] == "NewVideo001" and data["duration"] == 195
    assert data["links"]["spotify"] == body["spotify"]
    async with test_env["session_factory"]() as s:
        assert await s.scalar(select(func.count()).select_from(Track)) == 1


async def test_invalid_stale_and_rejected_reports(test_env):
    client = test_env["client"]
    path, track = await seed(test_env)
    version = {"version": track["reviewVersion"]}
    res = await client.post("/api/tracks/missing/reports", headers=GUEST, json={**version, "note": "x"})
    assert res.status_code == 404
    for fields in [{}, {"title": "Song"}, {"youtubeMusic": "https://notyoutube.com/watch?v=NewVideo001"},
                   {"spotify": "javascript:alert(1)"}]:
        res = await client.post(path + "/reports", headers=GUEST, json={**version, **fields})
        assert res.status_code == 400
    await client.put(path + "/vote", headers=OTHER, json={**version, "correct": False})
    await client.post(path + "/reports", headers=GUEST, json={**version, "title": "Wrong"})
    await client.post(path + "/ytm-version", headers=ADMIN, json={"title": "Edited"})
    item, = await queue(client)
    report, = item["reports"]
    assert report["stale"] and item["negative"] == 0
    url = "/api/track-reports/" + report["id"]
    assert (await client.post(url + "/approve", headers=ADMIN)).status_code == 409
    assert (await client.post(url + "/reject", headers=ADMIN)).status_code == 200
    assert (await queue(client, GUEST))[0]["reports"][0]["status"] == "rejected"
    assert (await client.get(path + "/review", headers=GUEST)).json()["track"]["title"] == "Edited"
    assert (await client.delete(path, headers=ADMIN)).status_code == 200
    async with test_env["session_factory"]() as s:
        for model in (TrackReviewVote, TrackReport):
            assert not await s.scalar(select(func.count()).select_from(model))


async def test_verified_tracks_can_still_be_reported_without_replacement(test_env):
    from backend.services.playback import Probe
    from backend.services.catalog import load_track_with_relations

    client = test_env["client"]
    path, track = await seed(test_env)
    version = {"version": track["reviewVersion"]}
    await client.post(path + "/verify", headers=ADMIN, json=version)
    async with test_env["session_factory"]() as session:
        saved = await load_track_with_relations(session, track["id"])
        alternate = Probe((), source="ytm", video="NewVideo001").serialize(saved)
        assert alternate["alternatePlayback"] and not alternate["verified"]
    report = {**version, "note": "Wrong backup", "playedVideoId": alternate["ytmVideoId"]}
    res = await client.post(path + "/reports", headers=GUEST, json=report)
    assert res.status_code == 201
    item, = await queue(client)
    row, = item["reports"]
    assert item["track"]["verified"] and row["playedVideoId"] == "NewVideo001"
    assert (await client.post(f"/api/track-reports/{row['id']}/approve", headers=ADMIN)).status_code == 200
    assert not await queue(client)
    current = (await client.get(path + "/review", headers=GUEST)).json()["track"]
    assert current["ytmVideoId"] == "OldVideo001" and current["verified"]


async def test_second_moderator_cannot_overwrite_changes_during_lookup(test_env, monkeypatch):
    client = test_env["client"]
    path, track = await seed(test_env)
    body = {"version": track["reviewVersion"], "youtubeMusic": "https://youtu.be/NewVideo001"}
    await client.post(path + "/reports", headers=GUEST, json=body)
    row = (await queue(client))[0]["reports"][0]

    async def edit_during_lookup(vid):
        async with test_env["session_factory"]() as session:
            (await session.get(Track, track["id"])).title = "Changed in another tab"
            await session.commit()
        return {"duration": 120}

    monkeypatch.setattr(test_env["ytm"], "extract_stream_info", edit_during_lookup)
    assert (await client.post(f"/api/track-reports/{row['id']}/approve", headers=ADMIN)).status_code == 409
    item, = await queue(client)
    assert item["track"]["ytmVideoId"] == "OldVideo001" and item["reports"][0]["stale"]


async def test_admin_can_unverify_and_browse_votes_and_verified_tracks(test_env):
    client = test_env["client"]
    path, track = await seed(test_env)
    ver = track["reviewVersion"]

    assert (await client.put(path + "/vote", headers=GUEST, json={"version": ver, "correct": True})).status_code == 200
    assert (await client.put(path + "/vote", headers=OTHER, json={"version": ver, "correct": False})).status_code == 200

    votes_res = await client.get("/api/admin/track-verifications?kind=votes", headers=ADMIN)
    assert votes_res.status_code == 200
    votes_data = votes_res.json()
    assert votes_data["total"] == 1
    assert votes_data["items"][0]["positive"] == 1
    assert votes_data["items"][0]["negative"] == 1
    assert votes_data["items"][0]["track"]["verified"] is False

    # Verify track -> appears in verified list
    assert (await client.post(path + "/verify", headers=ADMIN, json={"version": ver})).status_code == 200
    verified_res = await client.get("/api/admin/track-verifications?kind=verified&q=Song", headers=ADMIN)
    assert verified_res.status_code == 200
    verified_data = verified_res.json()
    assert verified_data["total"] == 1
    assert verified_data["items"][0]["track"]["verified"] is True

    # Non-admin cannot unverify
    assert (await client.delete(path + "/verify", headers=GUEST)).status_code in (401, 403)

    # Admin unverifies -> disappears from verified list and review shows verified=False
    unverify_res = await client.delete(path + "/verify", headers=ADMIN)
    assert unverify_res.status_code == 200
    assert (await client.get(path + "/review", headers=GUEST)).json()["track"]["verified"] is False
    after_res = await client.get("/api/admin/track-verifications?kind=verified", headers=ADMIN)
    assert after_res.json()["total"] == 0


async def test_admin_can_verify_and_unverify_track_mood(test_env):
    client = test_env["client"]
    path, track = await seed(test_env)

    # Cannot verify mood when track has no mood yet
    assert (await client.post(path + "/verify-mood", headers=ADMIN)).status_code == 400

    # Set auto-detected mood (mood_locked=False)
    async with test_env["session_factory"]() as session:
        tr = await session.get(Track, track["id"])
        tr.mood = "energetic"
        tr.mood_locked = False
        await session.commit()

    # Non-admin cannot verify mood
    assert (await client.post(path + "/verify-mood", headers=GUEST)).status_code in (401, 403)

    # Admin verifies mood -> moodLocked becomes True
    res = await client.post(path + "/verify-mood", headers=ADMIN)
    assert res.status_code == 200
    assert res.json()["moodLocked"] is True
    assert (await client.get(path + "/review", headers=GUEST)).json()["track"]["moodLocked"] is True

    # Admin unverifies mood -> moodLocked becomes False, mood value stays
    res2 = await client.delete(path + "/verify-mood", headers=ADMIN)
    assert res2.status_code == 200
    assert res2.json()["moodLocked"] is False
    data = (await client.get(path + "/review", headers=GUEST)).json()["track"]
    assert data["mood"] == "energetic" and data["moodLocked"] is False


async def test_mood_report_is_separate_from_track_report_and_applies_verified_mood(test_env):
    client = test_env["client"]
    path, track = await seed(test_env)
    uid, member = await reporter(test_env)
    version = track["reviewVersion"]
    async with test_env["session_factory"]() as session:
        tr = await session.get(Track, track["id"])
        tr.mood, tr.mood_locked = "calm", False
        await session.commit()

    bad = {"version": version, "kind": "mood", "mood": "nonsense"}
    assert (await client.post(path + "/reports", headers=member, json=bad)).status_code == 400
    assert (await client.post(path + "/reports", headers=member, json={"version": version, "kind": "mood"})).status_code == 400

    body = {"version": version, "kind": "mood", "mood": "intense", "note": "Звучить жорстко"}
    assert (await client.post(path + "/reports", headers=member, json=body)).status_code == 201
    assert (await client.post(path + "/reports", headers=member, json=body)).status_code == 409
    # A regular report on the same version does not collide with the mood report.
    plain = {"version": version, "note": "Wrong title"}
    assert (await client.post(path + "/reports", headers=member, json=plain)).status_code == 201

    item, = await queue(client)
    kinds = {row["kind"]: row for row in item["reports"]}
    assert set(kinds) == {"mood", "track"}
    assert kinds["mood"]["changes"] == {"mood": "intense"} and not kinds["mood"]["stale"]

    assert (await client.post(f"/api/track-reports/{kinds['mood']['id']}/approve", headers=ADMIN)).status_code == 200
    data = (await client.get(path + "/review", headers=GUEST)).json()["track"]
    assert data["mood"] == "intense" and data["moodLocked"] is True
    async with test_env["session_factory"]() as session:
        assert (await session.get(User, uid)).blossom_balance == 4
