"""Tests for GET /api/integrations/hikka/users/{hikka_reference} and shared activeOrder logic."""

from __future__ import annotations

import json
import time
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from backend.config import settings
from backend.db.models import Anime, Artist, QueueItem, QueueVote, RequestLog, Track, TrackArtist, User


@pytest.mark.asyncio
async def test_hikka_user_integration_not_found_and_validation(test_env):
    client = test_env["client"]

    res_404 = await client.get("/api/integrations/hikka/users/nonexistent-ref")
    assert res_404.status_code == 404

    res_too_long = await client.get(f"/api/integrations/hikka/users/{'a' * 65}")
    assert res_too_long.status_code == 400


@pytest.mark.asyncio
async def test_hikka_user_integration_full_payload_and_weighted_votes(test_env, monkeypatch):
    client = test_env["client"]
    radio = test_env["radio"]
    session_factory = test_env["session_factory"]
    monkeypatch.setattr(settings, "public_app_url", "https://sakuradio.okashi.ceo")

    async with session_factory() as session:
        anime = Anime(
            title="Sousou no Frieren",
            title_ua="Фрірен, яка проводжає в останню путь",
            hikka_slug="sousou-no-frieren",
            mal_id=52991,
            poster="https://cdn.example.invalid/frieren.jpg",
        )
        artist = Artist(name="YOASOBI", name_normalized="yoasobi")
        session.add_all([anime, artist])
        await session.flush()

        track = Track(
            anime_id=anime.id,
            title="Yuusha",
            type="OP",
            type_number=1,
            duration=195.0,
            ytm_video_id="dQw4w9WgXcQ",
            ytm_status="found",
        )
        session.add(track)
        await session.flush()
        session.add(TrackArtist(track_id=track.id, artist_id=artist.id, position=0))

        user = User(
            username="SakuraListener",
            username_normalized="sakuralistener",
            login="sakura_login",
            login_normalized="sakura_login",
            password_hash="hashed_secret",
            hikka_reference="hikka-ref-12345",
            hikka_username="hikka_nick",
            pinned_track_id=track.id,
            blossom_balance=500,
        )
        other_user = User(
            username="Supporter",
            username_normalized="supporter",
        )
        session.add_all([user, other_user])
        await session.flush()

        q_item = QueueItem(track_id=track.id, target="Друзям", message="Топ опенинг!")
        session.add(q_item)
        await session.flush()
        session.add_all(
            [
                QueueVote(
                    queue_item_id=q_item.id,
                    client_id="cid_1",
                    user_id=user.id,
                    nick=user.username,
                    weight=2,
                    is_blossom=True,
                ),
                QueueVote(
                    queue_item_id=q_item.id,
                    client_id="cid_2",
                    user_id=other_user.id,
                    nick=other_user.username,
                    weight=1,
                    is_blossom=False,
                ),
            ]
        )

        session.add_all(
            [
                RequestLog(
                    user_id=user.id,
                    nick=user.username,
                    track_id=track.id,
                    track_title=track.title,
                    artist_display=artist.name,
                    anime_id=anime.id,
                    anime_title=anime.title_ua,
                    target="Друзям",
                    message="Топ опенинг!",
                    event_type="order",
                ),
                RequestLog(
                    user_id=user.id,
                    nick=user.username,
                    track_id=track.id,
                    track_title=track.title,
                    artist_display=artist.name,
                    anime_id=anime.id,
                    anime_title=anime.title_ua,
                    event_type="played",
                ),
            ]
        )
        await session.commit()
        user_id = user.id
        anime_id = anime.id
        track_id = track.id

    # 1. Queued activeOrder: weighted votesCount=3 (2+1), includes hikkaSlug & malId
    res = await client.get("/api/integrations/hikka/users/hikka-ref-12345")
    assert res.status_code == 200
    assert res.headers.get("cache-control") == "public, max-age=5"
    data = res.json()

    assert data["linked"] is True
    assert data["user"]["username"] == "SakuraListener"
    assert data["user"]["profileUrl"] == "https://sakuradio.okashi.ceo/u/SakuraListener"
    assert "level" in data["user"]
    # No private/internal fields leaked
    assert "id" not in data["user"]
    assert "login" not in data["user"]
    assert "hikkaReference" not in data["user"]
    assert "hikka_reference" not in data["user"]
    assert "blossomBalance" not in data["user"]

    active = data["activeOrder"]
    assert active["status"] == "queued"
    assert active["position"] == 1
    assert active["votesCount"] == 3
    assert active["isRequester"] is True
    assert active["hikkaSlug"] == "sousou-no-frieren"
    assert active["malId"] == 52991
    assert active["duration"] == 195.0
    assert active["target"] == "Друзям"
    assert active["message"] == "Топ опенинг!"

    # Main public profile uses the exact same weighted votesCount
    res_prof = await client.get("/api/users/SakuraListener")
    assert res_prof.status_code == 200
    assert res_prof.json()["activeOrder"]["votesCount"] == 3
    assert res_prof.json()["activeOrder"]["hikkaSlug"] == "sousou-no-frieren"

    assert len(data["recentOrders"]) == 1
    assert data["recentOrders"][0]["hikkaSlug"] == "sousou-no-frieren"
    assert data["recentOrders"][0]["malId"] == 52991
    assert data["pinnedTrack"]["hikkaSlug"] == "sousou-no-frieren"
    assert data["topOrderedAnimes"][0]["hikkaSlug"] == "sousou-no-frieren"
    assert data["topOrderedAnimes"][0]["ordersCount"] == 1
    assert data["stats"]["ordersCount"] == 1
    assert data["stats"]["playedOrdersCount"] == 1
    assert isinstance(data["stats"]["orderStreak"], int)
    assert data["stats"]["orderStreak"] == 1
    assert "rank" not in data["stats"]
    assert data["radio"]["listenUrl"] == "https://sakuradio.okashi.ceo"

    # Private serialize_user_brief exposes hikkaReference for /api/session auto-fill on /share/hikka
    from backend.services.users import serialize_user_brief

    async with session_factory() as session:
        u_self = (await session.execute(select(User).where(User.id == user_id))).scalar_one()
        assert serialize_user_brief(u_self, include_private=True)["hikkaReference"] == "hikka-ref-12345"
        assert "hikkaReference" not in serialize_user_brief(u_self, include_private=False)

    # 2. Playing activeOrder: includes elapsed, hikkaSlug, malId looked up via animeId
    radio.current = {
        "id": track_id,
        "animeId": anime_id,
        "animeTitle": "Фрірен, яка проводжає в останню путь",
        "animePoster": "https://cdn.example.invalid/frieren.jpg",
        "title": "Yuusha",
        "artistDisplay": "YOASOBI",
        "typeLabel": "OP1",
        "requestedByUserId": user_id,
        "startedAt": int(time.time() * 1000) - 12_500,
        "duration": 195.0,
        "target": "Для чату",
        "message": "Вмикаємо!",
    }
    res_playing = await client.get("/api/integrations/hikka/users/hikka-ref-12345")
    assert res_playing.status_code == 200
    playing_order = res_playing.json()["activeOrder"]
    assert playing_order["status"] == "playing"
    assert playing_order["hikkaSlug"] == "sousou-no-frieren"
    assert playing_order["malId"] == 52991
    assert playing_order["elapsed"] >= 10.0

    # 3. Privacy flags are gated by Blossom rank (matching /api/users/{username})
    async with session_factory() as session:
        u = (await session.execute(select(User).where(User.id == user_id))).scalar_one()
        u.privacy_json = json.dumps({"hidePresence": True, "hideHistory": True, "hideFavorites": True})
        await session.commit()

    res_non_blossom = await client.get("/api/integrations/hikka/users/hikka-ref-12345")
    assert res_non_blossom.status_code == 200
    assert res_non_blossom.json()["user"]["presence"] == "offline"
    assert res_non_blossom.json()["historyHidden"] is False

    async with session_factory() as session:
        u = (await session.execute(select(User).where(User.id == user_id))).scalar_one()
        u.premium_tier = "sakura"
        u.premium_expires_at = datetime.now(timezone.utc) + timedelta(days=7)
        await session.commit()

    res_priv = await client.get("/api/integrations/hikka/users/hikka-ref-12345")
    assert res_priv.status_code == 200
    priv_data = res_priv.json()
    assert priv_data["user"]["presence"] == "hidden"
    assert priv_data["user"]["lastSeenAt"] is None
    assert priv_data["historyHidden"] is True
    assert priv_data["favoritesHidden"] is True
    assert priv_data["recentOrders"] == []
