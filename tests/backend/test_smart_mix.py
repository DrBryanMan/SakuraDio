"""Tests for room-aware Smart Mix scoring, privacy toggles, RadioEngine integration, and admin API."""

from __future__ import annotations

import json
import random

import pytest
from httpx import ASGITransport, AsyncClient

from backend.config import settings
from backend.db.database import async_session_factory, init_db
from datetime import timedelta

from backend.db.models import (
    Anime,
    Artist,
    RequestLog,
    Track,
    TrackArtist,
    User,
    UserFavorite,
    UserFavoriteArtist,
    utcnow,
)
from backend.main import app
from backend.services.playback import build_pool
from backend.services.profile_extras import effective_privacy, parse_privacy, validate_privacy
from backend.services.radio import RadioEngine
from backend.services.smart_mix import (
    ListenerTaste,
    build_meta_index_from_rows,
    build_room_taste_profile,
    load_catalog_meta_index,
    load_room_taste_profile,
    pick_smart_candidate,
    score_candidates,
    smart_mix_cache,
)
from backend.services.users import add_favorite_track, remove_favorite_track


async def _seed_catalog(session):
    anime_rock = Anime(
        id="a_rock",
        title="Rock Show",
        genres_json=json.dumps(["Rock", "Action"]),
        studio="Trigger",
        year=2022,
    )
    anime_calm = Anime(
        id="a_calm",
        title="Calm Show",
        genres_json=json.dumps(["Slice of Life", "Music"]),
        studio="Kyoto Animation",
        year=2018,
    )
    anime_jazz = Anime(
        id="a_jazz",
        title="Jazz Show",
        genres_json=json.dumps(["Drama", "Music"]),
        studio="MAPPA",
        year=2021,
    )
    session.add_all([anime_rock, anime_calm, anime_jazz])

    ar_lisa = Artist(id="ar_lisa", name="LiSA", name_normalized="lisa")
    ar_aimer = Artist(id="ar_aimer", name="Aimer", name_normalized="aimer")
    ar_calm = Artist(id="ar_calm", name="Yuki", name_normalized="yuki")
    session.add_all([ar_lisa, ar_aimer, ar_calm])

    tracks = [
        Track(id="t_r1", anime_id="a_rock", title="Rock 1", mood="energetic", ytm_status="resolved", ytm_video_id="vid_r1", tv_audio="r1.mp3"),
        Track(id="t_r2", anime_id="a_rock", title="Rock 2", mood="energetic", ytm_status="resolved", ytm_video_id="vid_r2", tv_audio="r2.mp3"),
        Track(id="t_c1", anime_id="a_calm", title="Calm 1", mood="calm", ytm_status="resolved", ytm_video_id="vid_c1", tv_audio="c1.mp3"),
        Track(id="t_c2", anime_id="a_calm", title="Calm 2", mood="calm", ytm_status="resolved", ytm_video_id="vid_c2", tv_audio="c2.mp3"),
        Track(id="t_j1", anime_id="a_jazz", title="Jazz 1", mood="calm", ytm_status="resolved", ytm_video_id="vid_j1", tv_audio="j1.mp3"),
        Track(id="t_shared", anime_id="a_calm", title="Shared Fav", mood="balanced", ytm_status="resolved", ytm_video_id="vid_s1", tv_audio="s1.mp3"),
    ]
    session.add_all(tracks)
    session.add_all([
        TrackArtist(track_id="t_r1", artist_id="ar_lisa", position=0),
        TrackArtist(track_id="t_r2", artist_id="ar_lisa", position=0),
        TrackArtist(track_id="t_c1", artist_id="ar_calm", position=0),
        TrackArtist(track_id="t_c2", artist_id="ar_calm", position=0),
        TrackArtist(track_id="t_j1", artist_id="ar_aimer", position=0),
        TrackArtist(track_id="t_shared", artist_id="ar_aimer", position=0),
    ])
    await session.flush()


def test_fairness_one_listener_one_vote():
    # User 1 has 50 rock tracks; User 2 has 1 calm track.
    # Both genres should carry equal per-listener weight in avg_genres.
    anime_rows = [
        ("a_r", json.dumps(["Rock"]), "Trigger", 2022),
        ("a_c", json.dumps(["Ambient"]), "KyoAni", 2019),
    ]
    track_rows = [(f"tr_{i}", "a_r", "energetic") for i in range(50)] + [("tc_0", "a_c", "calm")]
    meta = build_meta_index_from_rows(
        anime_rows=anime_rows,
        track_rows=track_rows,
        track_artist_rows=[],
        artist_rows=[],
    )
    l1 = ListenerTaste(
        user_id="u1",
        fav_tracks=frozenset(f"tr_{i}" for i in range(50)),
        genre_weights={"rock": 1.0},
    )
    l2 = ListenerTaste(
        user_id="u2",
        fav_tracks=frozenset({"tc_0"}),
        genre_weights={"ambient": 1.0},
    )
    profile = build_room_taste_profile(meta_index=meta, listeners=[l1, l2])
    assert profile.listener_count == 2
    assert profile.avg_genres["rock"] == pytest.approx(0.5)
    assert profile.avg_genres["ambient"] == pytest.approx(0.5)


def test_overlap_outranks_single_favorite_and_hides_usernames():
    meta = build_meta_index_from_rows(
        anime_rows=[("a1", json.dumps(["Rock"]), "Studio A", 2020)],
        track_rows=[("t_one", "a1", "energetic"), ("t_two", "a1", "energetic"), ("t_new", "a1", "energetic")],
        track_artist_rows=[("t_new", "ar1")],
        artist_rows=[("ar1", "LiSA")],
    )
    l1 = ListenerTaste(user_id="u1", fav_tracks=frozenset({"t_one", "t_two"}), fav_artists=frozenset({"ar1"}))
    l2 = ListenerTaste(user_id="u2", fav_tracks=frozenset({"t_two"}))
    profile = build_room_taste_profile(meta_index=meta, listeners=[l1, l2])

    scored = score_candidates(["t_one", "t_two", "t_new"], meta, profile)
    assert scored[0].track_id == "t_two"
    assert scored[0].score > scored[1].score
    assert scored[0].reason is not None
    assert scored[0].reason["kind"] == "overlap"
    assert "u1" not in scored[0].reason["label"]
    assert "u2" not in scored[0].reason["label"]


def test_three_bucket_picker_discovery_and_wildcard():
    meta = build_meta_index_from_rows(
        anime_rows=[("a1", json.dumps(["Music"]), "KyoAni", 2020)],
        track_rows=[("t_fav", "a1", "calm"), ("t_disc", "a1", "calm")],
        track_artist_rows=[("t_disc", "ar1")],
        artist_rows=[("ar1", "Aimer")],
    )
    l1 = ListenerTaste(user_id="u1", fav_tracks=frozenset({"t_fav"}), fav_artists=frozenset({"ar1"}))
    profile = build_room_taste_profile(meta_index=meta, listeners=[l1])
    scored = score_candidates(["t_fav", "t_disc"], meta, profile)

    class _FixedRng(random.Random):
        def __init__(self, val: float):
            super().__init__(0)
            self._val = val

        def random(self) -> float:
            return self._val

    wildcard_pick = pick_smart_candidate(scored, listener_count=1, exploration=0.3, rng=_FixedRng(0.01))
    assert wildcard_pick is not None and wildcard_pick.bucket_kind == "wildcard"
    assert wildcard_pick.reason["kind"] == "discovery"

    discovery_pick = pick_smart_candidate(scored, listener_count=1, exploration=0.3, rng=_FixedRng(0.20))
    assert discovery_pick is not None and discovery_pick.bucket_kind == "discovery"
    assert discovery_pick.track_id == "t_disc"

    hit_pick = pick_smart_candidate(scored, listener_count=1, exploration=0.3, rng=_FixedRng(0.85))
    assert hit_pick is not None and hit_pick.bucket_kind == "hit"


def test_privacy_smart_mix_opt_out_is_free_and_preserved():
    user = User(id="u_free", username="FreeUser", username_normalized="freeuser", blossom_balance=0)
    # Free users CAN toggle smartMixOptOut without Blossom Sakura
    validated = validate_privacy({"smartMixOptOut": True}, user=user)
    assert validated["smartMixOptOut"] is True
    assert validated["hidePresence"] is False

    user.privacy_json = json.dumps(validated)
    eff = effective_privacy(user)
    assert eff["smartMixOptOut"] is True
    assert eff["hidePresence"] is False

    # Preserves smartMixOptOut when omitted from subsequent payload
    validated2 = validate_privacy({"hidePresence": False, "hideHistory": False, "hideFavorites": False}, user=user)
    assert validated2["smartMixOptOut"] is True

    # Blossom-gated flags still require Blossom Sakura
    with pytest.raises(Exception):
        validate_privacy({"hidePresence": True}, user=user)

    assert parse_privacy(None)["smartMixOptOut"] is False


@pytest.mark.asyncio
async def test_load_room_taste_profile_respects_all_privacy_flags(test_env):
    smart_mix_cache.invalidate_all()
    async with test_env["session_factory"]() as session:
        await _seed_catalog(session)
        u_ok = User(id="u_ok", username="OkUser", username_normalized="okuser", blossom_balance=100)
        u_opt_out = User(
            id="u_opt",
            username="OptOut",
            username_normalized="optout",
            privacy_json=json.dumps({"smartMixOptOut": True}),
        )
        future_exp = utcnow() + timedelta(days=30)
        u_hide_pres = User(
            id="u_pres",
            username="HidePres",
            username_normalized="hidepres",
            role="premium",
            premium_tier="sakura",
            premium_expires_at=future_exp,
            privacy_json=json.dumps({"hidePresence": True}),
        )
        u_hide_fav = User(
            id="u_hfav",
            username="HideFav",
            username_normalized="hidefav",
            role="premium",
            premium_tier="sakura",
            premium_expires_at=future_exp,
            privacy_json=json.dumps({"hideFavorites": True}),
        )
        u_hide_hist = User(
            id="u_hhist",
            username="HideHist",
            username_normalized="hidehist",
            role="premium",
            premium_tier="sakura",
            premium_expires_at=future_exp,
            privacy_json=json.dumps({"hideHistory": True}),
        )
        session.add_all([u_ok, u_opt_out, u_hide_pres, u_hide_fav, u_hide_hist])
        await session.flush()

        session.add_all([
            UserFavorite(user_id="u_ok", track_id="t_c1"),
            UserFavorite(user_id="u_opt", track_id="t_r1"),
            UserFavorite(user_id="u_pres", track_id="t_r2"),
            UserFavorite(user_id="u_hfav", track_id="t_shared"),
            UserFavorite(user_id="u_hhist", track_id="t_j1"),
            UserFavoriteArtist(user_id="u_hfav", artist_id="ar_lisa"),
            RequestLog(track_id="t_c2", anime_id="a_calm", track_title="Calm 2", artist_display="Yuki", anime_title="Calm Show", nick="HideFav", user_id="u_hfav", event_type="order"),
            RequestLog(track_id="t_r1", anime_id="a_rock", track_title="Rock 1", artist_display="LiSA", anime_title="Rock Show", nick="HideHist", user_id="u_hhist", event_type="order"),
        ])
        await session.commit()

        meta = await load_catalog_meta_index(session)
        profile = await load_room_taste_profile(
            session,
            {"u_ok", "u_opt", "u_pres", "u_hfav", "u_hhist"},
            meta,
        )
        assert "u_ok" in profile.active_user_ids
        assert "u_opt" not in profile.active_user_ids
        assert "u_pres" not in profile.active_user_ids
        # u_hfav contributes RequestLog (t_c2) but NOT UserFavorite (t_shared) or UserFavoriteArtist (ar_lisa)
        assert profile.track_fav_counts["t_c1"] == 1
        assert profile.track_fav_counts["t_r1"] == 0
        assert profile.track_fav_counts["t_r2"] == 0
        assert profile.track_fav_counts["t_shared"] == 0
        assert profile.recent_track_scores.get("t_c2", 0.0) > 0.0
        # u_hhist contributes UserFavorite (t_j1) but NOT RequestLog (t_r1)
        assert profile.track_fav_counts["t_j1"] == 1
        assert profile.recent_track_scores.get("t_r1", 0.0) == 0.0


@pytest.mark.asyncio
async def test_radio_engine_smart_mix_integration_and_cache_invalidation(test_env):
    smart_mix_cache.invalidate_all()
    sf = test_env["session_factory"]
    async with sf() as session:
        await _seed_catalog(session)
        u1 = User(id="u1", username="Alice", username_normalized="alice")
        session.add(u1)
        await session.flush()
        await add_favorite_track(session, "u1", "t_c1")
        await session.commit()

    engine = test_env["radio"]
    engine.auto_mix_mode = "smart_mix"
    engine.smart_mix_show_reason = True
    engine.smart_mix_exploration = 0.0  # force hit bucket deterministically
    engine.night_mode_enabled = False
    engine._clients[object()] = {"userId": "u1", "listening": True, "clientId": "c1"}  # type: ignore[index]

    async def _always_ok(_track):
        return True, False

    async with sf() as session:
        pool = await build_pool(session)
        reason_out: dict = {}
        picked, _ = await engine._pick_auto_next_track(
            session,
            pool,
            advance_cursor=False,
            check=_always_ok,
            reason_out=reason_out,
        )
        assert picked is not None
        assert reason_out.get("value") is not None
        assert reason_out["value"]["label"]

    # Removing favorite invalidates smart mix cache cleanly
    async with sf() as session:
        await remove_favorite_track(session, "u1", "t_c1")
        await session.commit()
    assert len(smart_mix_cache._profile_cache) == 0

    # Guest-only room falls back cleanly with no pickReason
    engine._clients.clear()
    engine._clients[object()] = {"userId": None, "listening": True, "clientId": "guest1"}  # type: ignore[index]
    async with sf() as session:
        pool = await build_pool(session)
        reason_out = {}
        picked, _ = await engine._pick_auto_next_track(
            session,
            pool,
            advance_cursor=False,
            check=_always_ok,
            reason_out=reason_out,
        )
        assert picked is not None
        assert reason_out == {}


@pytest.mark.asyncio
async def test_admin_smart_mix_endpoints(test_env):
    client = test_env["client"]
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    csrf = login.json()["csrfToken"]
    headers = {"X-CSRF-Token": csrf}

    r_get = await client.get("/api/admin/smart-mix", headers=headers)
    assert r_get.status_code == 200
    assert r_get.json()["smartMix"]["mode"] in {"random", "smart_mix"}

    r_put = await client.put(
        "/api/admin/smart-mix",
        json={"mode": "smart_mix", "exploration": 0.45, "showReason": False},
        headers=headers,
    )
    assert r_put.status_code == 200
    sm = r_put.json()["smartMix"]
    assert sm["mode"] == "smart_mix"
    assert sm["enabled"] is True
    assert sm["exploration"] == pytest.approx(0.45)
    assert sm["showReason"] is False
