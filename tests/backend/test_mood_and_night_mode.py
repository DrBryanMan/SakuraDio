"""Unit & API tests for audio mood analysis and 3-phase Night Mode."""

from __future__ import annotations

from datetime import datetime, timezone

import numpy as np
import pytest

from backend.db.models import Anime, Track
from backend.services.mood import analyze_pcm_samples, analyze_track_mood, classify_energy_to_mood
from backend.services.radio import RadioEngine, RadioError, compute_night_mode_state


def test_analyze_pcm_samples_distinguishes_calm_vs_intense():
    sr = 16000
    t = np.linspace(0.0, 5.0, sr * 5, endpoint=False, dtype=np.float32)

    # Soft low-frequency piano-like sine wave with gentle amplitude modulation -> calm
    calm_env = 0.06 + 0.04 * np.sin(2.0 * np.pi * 0.4 * t)
    calm_pcm = (calm_env * np.sin(2.0 * np.pi * 330.0 * t)).astype(np.float32)
    calm_res = analyze_pcm_samples(calm_pcm, sample_rate=sr)
    assert calm_res["mood"] == "calm"
    assert calm_res["energy"] <= 0.36

    # Loud clipped broadband noise + high-frequency bursts -> intense
    rng = np.random.default_rng(42)
    intense_pcm = np.clip(rng.normal(0.0, 0.9, size=sr * 5), -0.98, 0.98).astype(np.float32)
    intense_res = analyze_pcm_samples(intense_pcm, sample_rate=sr)
    assert intense_res["mood"] in {"energetic", "intense"}
    assert intense_res["energy"] > calm_res["energy"] + 0.45
    assert classify_energy_to_mood(0.25) == "calm"
    assert classify_energy_to_mood(0.48) == "balanced"
    assert classify_energy_to_mood(0.68) == "energetic"
    assert classify_energy_to_mood(0.85) == "intense"


def test_mood_uses_live_stream_ffmpeg_resolver(monkeypatch, tmp_path):
    from backend.config import settings
    from backend.services.mood import resolve_ffmpeg_bin

    fake_ffmpeg = tmp_path / "custom-ffmpeg.exe"
    fake_ffmpeg.write_bytes(b"fake")
    monkeypatch.setattr(settings, "ffmpeg_path", str(fake_ffmpeg))
    assert resolve_ffmpeg_bin() == str(fake_ffmpeg)


def test_compute_night_mode_state_three_phases():
    # Europe/Kyiv in winter (Jan 15) is UTC+2
    # 22:59 Kyiv = 20:59 UTC -> day
    st_day = compute_night_mode_state(
        datetime(2026, 1, 15, 20, 59, tzinfo=timezone.utc),
        enabled=True,
        start_hour=23,
        end_hour=7,
        transition_minutes=60,
        policy="block_energetic",
        timezone_name="Europe/Kyiv",
    )
    assert st_day["phase"] == "day"
    assert st_day["isNight"] is False

    # 23:30 Kyiv = 21:30 UTC -> transition_start (first hour)
    st_t1 = compute_night_mode_state(
        datetime(2026, 1, 15, 21, 30, tzinfo=timezone.utc),
        enabled=True,
        start_hour=23,
        end_hour=7,
        transition_minutes=60,
        policy="block_energetic",
        timezone_name="Europe/Kyiv",
    )
    assert st_t1["phase"] == "transition_start"
    assert st_t1["isNight"] is True
    assert st_t1["deepNightUntil"] == "06:00"

    # 02:15 Kyiv = 00:15 UTC -> deep_night
    st_deep = compute_night_mode_state(
        datetime(2026, 1, 16, 0, 15, tzinfo=timezone.utc),
        enabled=True,
        start_hour=23,
        end_hour=7,
        transition_minutes=60,
        policy="block_energetic",
        timezone_name="Europe/Kyiv",
    )
    assert st_deep["phase"] == "deep_night"
    assert st_deep["isNight"] is True
    assert st_deep["restrictedMoods"] == ["energetic", "intense"]

    # 06:20 Kyiv = 04:20 UTC -> transition_end (last hour)
    st_t2 = compute_night_mode_state(
        datetime(2026, 1, 16, 4, 20, tzinfo=timezone.utc),
        enabled=True,
        start_hour=23,
        end_hour=7,
        transition_minutes=60,
        policy="block_intense",
        timezone_name="Europe/Kyiv",
    )
    assert st_t2["phase"] == "transition_end"
    assert st_t2["isNight"] is True
    assert st_t2["restrictedMoods"] == ["intense"]

    # 07:00 Kyiv = 05:00 UTC -> day
    st_morning = compute_night_mode_state(
        datetime(2026, 1, 16, 5, 0, tzinfo=timezone.utc),
        enabled=True,
        start_hour=23,
        end_hour=7,
        transition_minutes=60,
        policy="block_energetic",
        timezone_name="Europe/Kyiv",
    )
    assert st_morning["phase"] == "day"
    assert st_morning["isNight"] is False


@pytest.mark.asyncio
async def test_night_mode_blocks_deep_night_orders_and_filters_autodj(test_env, monkeypatch):
    sf = test_env["session_factory"]
    engine = RadioEngine(session_factory=sf, ytm=test_env["ytm"])
    engine.night_mode_enabled = True
    engine.night_mode_start_hour = 23
    engine.night_mode_end_hour = 7
    engine.night_mode_transition_minutes = 60
    engine.night_mode_policy = "block_energetic"

    async with sf() as s:
        anime = Anime(title="Night Test Anime")
        s.add(anime)
        await s.flush()
        calm_tracks = [
            Track(anime_id=anime.id, title=f"Calm Ballad {i}", type="ED", ytm_video_id=f"calmVid000{i}", ytm_status="resolved", mood="calm", energy=0.22)
            for i in range(3)
        ]
        intense_track = Track(
            anime_id=anime.id,
            title="Hardcore Metal OP",
            type="OP",
            ytm_video_id="metalVid001",
            ytm_status="resolved",
            mood="intense",
            energy=0.93,
        )
        s.add_all([*calm_tracks, intense_track])
        await s.commit()
        calm_id = calm_tracks[0].id
        intense_id = intense_track.id

    # Force deep_night phase
    monkeypatch.setattr(
        engine,
        "get_night_mode_state",
        lambda now_utc=None: compute_night_mode_state(
            datetime(2026, 1, 16, 0, 15, tzinfo=timezone.utc),
            enabled=True,
            start_hour=23,
            end_hour=7,
            transition_minutes=60,
            policy="block_energetic",
            timezone_name="Europe/Kyiv",
        ),
    )

    async def fake_playable(session, tr):
        return True, False

    monkeypatch.setattr(engine, "_ensure_track_playable", fake_playable)

    # 1. Ordering intense track in deep_night raises RadioError with humorous message
    with pytest.raises(RadioError) as exc_info:
        await engine.request_track(
            client_id="c-night-1",
            client_ip="127.0.0.1",
            track_id=intense_id,
            nick="NightOwl",
        )
    assert exc_info.value.message

    # 2. Ordering calm track in deep_night succeeds
    res = await engine.request_track(
        client_id="c-night-2",
        client_ip="127.0.0.1",
        track_id=calm_id,
        nick="CalmListener",
    )
    assert res["ok"] is True

    # 3. Auto-DJ in night mode picks strictly from calm tracks
    async with sf() as s:
        pool = (await s.execute(Track.__table__.select())).fetchall()
        assert len(pool) == 4
        from sqlalchemy import select
        orm_pool = list((await s.execute(select(Track))).scalars().all())
        for _ in range(6):
            picked, _ = await engine._pick_auto_next_track(s, orm_pool, advance_cursor=False)
            assert picked is not None
            assert picked.mood == "calm"


@pytest.mark.asyncio
async def test_admin_night_mode_and_mood_lock_endpoints(test_env):
    client = test_env["client"]
    sf = test_env["session_factory"]
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    async with sf() as s:
        anime = Anime(title="Mood Lock Anime")
        s.add(anime)
        await s.flush()
        tr = Track(anime_id=anime.id, title="Soft ED", type="ED")
        s.add(tr)
        await s.commit()
        track_id = tr.id
        anime_id = anime.id

    # Manual mood update locks mood
    r_upd = await client.put(
        f"/api/tracks/{track_id}",
        json={"animeId": anime_id, "title": "Soft ED", "mood": "calm"},
        headers=headers,
    )
    assert r_upd.status_code == 200
    assert r_upd.json()["item"]["mood"] == "calm"
    assert r_upd.json()["item"]["moodLocked"] is True

    # Auto analyzer skips mood_locked track when force=False
    async with sf() as s:
        tr_db = await s.get(Track, track_id)
        assert tr_db is not None
        res_skip = await analyze_track_mood(s, tr_db, force=False)
        assert res_skip is not None and res_skip["skipped"] is True

    # Update Night Mode settings via admin API
    r_nm = await client.put(
        "/api/admin/night-mode",
        json={"enabled": True, "startHour": 22, "endHour": 6, "transitionMinutes": 60, "policy": "block_intense"},
        headers=headers,
    )
    assert r_nm.status_code == 200
    nm = r_nm.json()["nightMode"]
    assert nm["enabled"] is True
    assert nm["startHour"] == 22
    assert nm["endHour"] == 6
    assert nm["policy"] == "block_intense"

    # Mood status endpoint reports counts accurately
    r_st = await client.get("/api/admin/mood/status", headers=headers)
    assert r_st.status_code == 200
    assert r_st.json()["counts"]["calm"] == 1
