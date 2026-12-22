"""Tests for local YTM audit CLI script (chromagram matching + metadata lookup + find_best_candidate)."""

from __future__ import annotations

import numpy as np
import pytest

from backend.services.ytm import YTMService
from scripts.audit_ytm_matches import CHROMA_SR, compare_chromagrams, compute_chromagram


def _make_chord(freq_hz: float, dur_sec: float, sr: int = CHROMA_SR) -> np.ndarray:
    t = np.linspace(0.0, dur_sec, int(sr * dur_sec), endpoint=False, dtype=np.float32)
    return (0.4 * np.sin(2.0 * np.pi * freq_hz * t) + 0.25 * np.sin(2.0 * np.pi * (freq_hz * 1.25) * t)).astype(
        np.float32
    )


def test_chromagram_matches_clip_inside_longer_song_and_rejects_different_audio():
    # Build a synthetic 30s "full song" with 3 distinct harmonic sections
    sec_a = _make_chord(220.0, 10.0)  # A major
    sec_b = _make_chord(329.63, 12.0)  # E major
    sec_c = _make_chord(261.63, 8.0)  # C major
    full_song = np.concatenate([sec_a, sec_b, sec_c])

    # TV clip is section B (starts at ~10s inside the full song)
    full_ch = compute_chromagram(full_song, CHROMA_SR)
    clip_ch = compute_chromagram(sec_b, CHROMA_SR)
    score_same, offset_sec = compare_chromagrams(clip_ch, full_ch)
    assert score_same > 0.92
    assert 8.0 <= offset_sec <= 12.0

    # Completely different melody/harmony (D# / F# / G# dissonant chords)
    other_clip = np.concatenate([_make_chord(311.13, 6.0), _make_chord(369.99, 6.0)])
    other_ch = compute_chromagram(other_clip, CHROMA_SR)
    score_diff, _ = compare_chromagrams(other_ch, full_ch)
    assert score_diff < 0.72
    assert score_same > score_diff + 0.2


def test_get_song_metadata_parses_playability_and_type(monkeypatch):
    svc = YTMService()

    class FakeClient:
        def get_song(self, vid):
            if vid == "badVid00001":
                return {"playabilityStatus": {"status": "UNPLAYABLE"}}
            return {
                "playabilityStatus": {"status": "OK"},
                "videoDetails": {
                    "title": "I'm ALIVE!",
                    "author": "BECCA",
                    "lengthSeconds": "195",
                    "musicVideoType": "MUSIC_VIDEO_TYPE_ATV",
                },
            }

    monkeypatch.setattr(svc, "_get_ytm", lambda: FakeClient())
    meta = svc._get_song_metadata_sync("goodVid0001")
    assert meta is not None
    assert meta["title"] == "I'm ALIVE!"
    assert meta["artist"] == "BECCA"
    assert meta["duration"] == 195
    assert meta["type"] == "song"
    assert svc._get_song_metadata_sync("badVid00001") is None


@pytest.mark.asyncio
async def test_find_best_candidate_excludes_old_video_id(monkeypatch):
    svc = YTMService()

    async def fake_search(q, search_filter="songs", limit=5, raise_on_error=False):
        return [
            {"id": "oldVid00001", "title": "I'm ALIVE!", "artist": "BECCA", "duration": 195, "type": "song"},
            {"id": "newVid00002", "title": "I'm ALIVE!", "artist": "BECCA - Topic", "duration": 196, "type": "song"},
        ]

    monkeypatch.setattr(svc, "search", fake_search)
    picked, sc = await svc.find_best_candidate(
        "I'm ALIVE!",
        "BECCA",
        "Kuroshitsuji",
        exclude_video_ids={"oldVid00001"},
    )
    assert picked is not None
    assert picked["id"] == "newVid00002"
    assert sc >= 1.0


@pytest.mark.asyncio
async def test_admin_ytm_audit_api_endpoints(test_env, monkeypatch):
    from backend.db.models import Anime, Track
    from backend.services.ytm_audit import ytm_audit_runner

    client = test_env["client"]
    sf = test_env["session_factory"]

    assert (await client.get("/api/admin/ytm-audit/status")).status_code == 401
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    async with sf() as s:
        anime = Anime(title="Audit Anime")
        s.add(anime)
        await s.flush()
        tr = Track(
            anime_id=anime.id,
            title="I'm ALIVE!",
            type="ED",
            ytm_video_id="badVid00001",
            ytm_status="resolved",
        )
        s.add(tr)
        await s.commit()
        tid = tr.id

    # Seed one flagged item with a suggested replacement and test apply + status + auth
    ytm_audit_runner._items = [
        {
            "trackId": tid,
            "animeId": anime.id,
            "title": "I'm ALIVE!",
            "artist": "BECCA",
            "anime": "Audit Anime",
            "hasTvAudio": False,
            "reasons": ["wrong_metadata"],
            "currentVideoId": "badVid00001",
            "currentUrl": "https://music.youtube.com/watch?v=badVid00001",
            "currentYtmTitle": "Wrong Song",
            "currentYtmArtist": "Random",
            "currentMetaScore": None,
            "currentAudioScore": None,
            "currentAudioOffsetSec": None,
            "suggestedVideoId": "goodVid0001",
            "suggestedUrl": "https://music.youtube.com/watch?v=goodVid0001",
            "suggestedTitle": "I'm ALIVE!",
            "suggestedArtist": "BECCA",
            "suggestedScore": 1.08,
            "suggestedAudioScore": None,
            "action": "replace",
        }
    ]

    r_st = await client.get("/api/admin/ytm-audit/status", headers=headers)
    assert r_st.status_code == 200
    assert r_st.json()["suspiciousCount"] == 1
    assert r_st.json()["withSuggestion"] == 1

    r_apply = await client.post(
        "/api/admin/ytm-audit/apply",
        json={"trackId": tid, "videoId": "goodVid0001"},
        headers=headers,
    )
    assert r_apply.status_code == 200
    async with sf() as s:
        updated = await s.get(Track, tid)
        assert updated is not None
        assert updated.ytm_video_id == "goodVid0001"
        assert updated.ytm_status == "resolved"

    assert (await client.get("/api/admin/ytm-audit/status", headers=headers)).json()["suspiciousCount"] == 0

    r_nf = await client.post("/api/admin/ytm-audit/mark-not-found", json={"trackId": tid}, headers=headers)
    assert r_nf.status_code == 200
    async with sf() as s:
        nf_tr = await s.get(Track, tid)
        assert nf_tr is not None
        assert nf_tr.ytm_video_id is None
        assert nf_tr.ytm_status == "not_found"

    # Verify cache invalidation & clear endpoint
    from backend.services.ytm_audit import ytm_verified_store

    ytm_verified_store.mark_verified(tid, "vidCheck001", source="ok", meta_score=1.0, audio_checked=False)
    assert ytm_verified_store.is_verified(tid, "vidCheck001", require_audio=False) is True
    # Changed videoId invalidates automatically
    assert ytm_verified_store.is_verified(tid, "vidOther002", require_audio=False) is False
    # Audio audit re-checks metadata-only entries when track has tv_audio
    assert ytm_verified_store.is_verified(tid, "vidCheck001", require_audio=True, has_tv_audio=True) is False
    # Manual admin approval skips even audio audit until videoId changes or cleared
    ytm_verified_store.mark_verified(tid, "vidCheck001", source="dismissed")
    assert ytm_verified_store.is_verified(tid, "vidCheck001", require_audio=True, has_tv_audio=True) is True

    r_clear = await client.delete("/api/admin/ytm-audit/verified", headers=headers)
    assert r_clear.status_code == 200
    assert r_clear.json()["cleared"] >= 1
    assert ytm_verified_store.count() == 0


@pytest.mark.asyncio
async def test_resume_after_restart_preserves_options_and_inbox(test_env, monkeypatch):
    from backend.services import ytm_audit as audit
    from backend.db.models import Track

    sf = test_env["session_factory"]
    async with sf() as s:
        tracks = [Track(title=f"Song {i}", ytm_video_id=f"Video00000{i}") for i in range(4)]
        s.add_all(tracks)
        await s.commit()
    audit.ytm_verified_store.mark_verified(tracks[3].id, tracks[3].ytm_video_id, source="manual")
    calls = []
    async def inspect(track, **options):
        calls.append((track.id, options))
        if len(calls) == 1:
            runner.request_stop()
            return {"trackId": track.id, "title": track.title, "currentVideoId": track.ytm_video_id,
                    "suggestedVideoId": "Suggest0001", "suggestedAudioScore": .93}, {}
        return None, {"videoId": track.ytm_video_id, "audioChecked": len(calls) == 2}

    monkeypatch.setattr(audit, "resolve_ffmpeg_bin", lambda: "fake")
    monkeypatch.setattr(audit, "inspect_single_track_detailed", inspect)
    runner = audit.ytm_audit_runner
    await runner.start(sf, anime="Song", audio=True, audio_threshold=.71, limit=3)
    await runner._task
    restored = audit.YtmAuditRunner()
    status = restored.get_status()
    assert status["canResume"] and status["processed"] == 1 and status["total"] == 3
    assert status["items"][0]["suggestedAudioScore"] == .93
    assert status["anime"] == "Song" and status["limit"] == 3
    await restored.start(sf, resume=True)
    await restored._task
    assert len(calls) == len(set(tid for tid, _ in calls)) == 3
    assert all(opts == dict(audio=True, audio_threshold=.71, suggest=True) for _, opts in calls)
    status = restored.get_status()
    assert not status["canResume"] and status["processed"] == 3
    assert status["verifiedCounts"] == {"audio": 1, "metadata": 1, "manual": 1}
    result = await restored.start(sf)
    assert not result["started"] and result["skippedPending"] == 1 and result["skippedVerified"] == 3
    assert result["suspiciousCount"] == 1 and len(calls) == 3
    await restored.recheck(sf, calls[0][0], audio=False, threshold=.58, suggest=False)
    assert len(calls) == 4 and calls[-1][0] == calls[0][0]
    assert not audit.YtmAuditRunner().get_status()["items"]


@pytest.mark.asyncio
async def test_audit_interrupted_in_flight_and_stale_replacement(test_env, monkeypatch):
    import asyncio
    from backend.services import ytm_audit as audit
    from backend.db.models import Track

    sf, client = test_env["session_factory"], test_env["client"]
    async with sf() as s:
        track = Track(title="One", ytm_video_id="Video000001")
        s.add(track)
        await s.commit()
    started = asyncio.Event()
    async def inspect(row, **options):
        if not started.is_set():
            started.set()
            await asyncio.Event().wait()
        return {"trackId": row.id, "currentVideoId": row.ytm_video_id, "suggestedVideoId": "Suggest0001"}, {}

    monkeypatch.setattr(audit, "inspect_single_track_detailed", inspect)
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}
    base = "/api/admin/ytm-audit/"
    async def post(action, **payload):
        return await client.post(base + action, json=payload, headers=headers)

    assert (await post("start", force=True)).json()["started"]
    await asyncio.wait_for(started.wait(), 2)
    assert (await post("recheck", trackId=track.id)).status_code == 409
    await audit.ytm_audit_runner.shutdown()
    runner = audit.YtmAuditRunner()
    monkeypatch.setattr(audit, "ytm_audit_runner", runner)
    assert runner.get_status()["processed"] == 0
    assert (await post("start", resume=True)).json()["started"]
    await runner._task
    assert (await post("recheck", trackId=track.id)).json()["item"]["suggestedVideoId"] == "Suggest0001"
    assert len(runner.get_status()["items"]) == 1
    async with sf() as s:
        (await s.get(Track, track.id)).ytm_video_id = "Updated0001"
        await s.commit()
    assert (await post("apply", trackId=track.id, videoId="Suggest0001")).status_code == 409
    assert (await post("apply-all")).json()["applied"] == 0
    status = (await client.get(base + "status", headers=headers)).json()
    assert not status["items"]
    assert (await post("recheck", trackId=track.id)).status_code == 200
    assert (await post("dismiss", trackId=track.id, currentVideoId="Updated0001")).json()["removed"]
    assert not audit.YtmAuditRunner().get_status()["items"]
