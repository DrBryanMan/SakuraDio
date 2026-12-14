"""Tests for hybrid participant accounts, Hikka OAuth, Favorites, Profiles, and nick protection."""

from __future__ import annotations

from urllib.parse import parse_qs, urlsplit

import pytest
from httpx import ASGITransport, AsyncClient

from backend.config import settings
from backend.db.models import Anime
from backend.services.catalog import upsert_anime_track
from backend.services.radio import RadioError
from backend.services.users import build_hikka_authorize_url


def test_hikka_oauth_config_requests_profile_and_watchlist_scopes(monkeypatch):
    monkeypatch.setattr(settings, "hikka_client_reference", "test-client")
    monkeypatch.setattr(settings, "hikka_client_secret", "test-secret")

    url = urlsplit(build_hikka_authorize_url())
    assert (url.scheme, url.netloc, url.path) == ("https", "hikka.io", "/oauth")
    assert parse_qs(url.query) == {
        "reference": ["test-client"],
        "scope": ["read:user-details,read:watchlist,update:watchlist"],
    }


@pytest.mark.asyncio
async def test_register_login_profile_favorites_and_nick_protection(test_env):
    app = test_env["app"]
    sf = test_env["session_factory"]
    radio = test_env["radio"]

    async with sf() as s:
        anime = Anime(title="Steins;Gate", title_ua="Брама Штайна")
        s.add(anime)
        await s.flush()
        track, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="Hacking to the Gate",
            primary_artist="Kanako Ito",
            track_type="OP",
            type_number=1,
        )
        await s.commit()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Guest cannot favorite tracks
        r_guest_fav = await client.post(f"/api/me/favorites/{track.id}")
        assert r_guest_fav.status_code == 401

        # 2. Register local participant
        r_reg = await client.post(
            "/api/auth/register",
            json={"username": "Окабе", "password": "secretpassword"},
        )
        assert r_reg.status_code == 201
        reg_data = r_reg.json()
        assert reg_data["user"]["username"] == "Окабе"
        assert reg_data["isAdmin"] is False
        csrf = reg_data["csrfToken"]
        user_id = reg_data["user"]["id"]

        # Duplicate username (case-insensitive Cyrillic) rejected
        r_dup = await client.post(
            "/api/auth/register",
            json={"username": "окабе", "password": "anotherpassword"},
        )
        assert r_dup.status_code == 409

        # 3. Guest cannot impersonate registered participant's nick in radio requests
        with pytest.raises(RadioError, match="належить зареєстрованому учаснику"):
            await radio.request_track(
                client_id="cli_guest_impostor",
                client_ip="127.0.0.1",
                track_id=track.id,
                nick="окабе",
            )

        # 4. Participant requests track -> appears in activeOrder (queued) & recentOrders
        await radio.request_track(
            client_id="cli_okabe_device1",
            client_ip="127.0.0.1",
            track_id=track.id,
            nick="ignored_nick",
            user_id=user_id,
            target="Курісу",
            message="El Psy Kongroo",
        )

        # 5. Favorite track (requires CSRF with cookie)
        r_fav_no_csrf = await client.post(f"/api/me/favorites/{track.id}")
        assert r_fav_no_csrf.status_code == 403
        r_fav = await client.post(
            f"/api/me/favorites/{track.id}",
            headers={"X-CSRF-Token": csrf},
        )
        assert r_fav.status_code == 200
        assert track.id in r_fav.json()["favoriteTrackIds"]

        # 6. Public profile shows activeOrder (queued), recentOrders (orders only), recentVotes (votes only), and favorites
        r_prof = await client.get("/api/users/Окабе")
        assert r_prof.status_code == 200
        prof = r_prof.json()
        assert prof["user"]["username"] == "Окабе"
        assert prof["activeOrder"]["status"] == "queued"
        assert prof["activeOrder"]["position"] == 1
        assert prof["activeOrder"]["target"] == "Курісу"
        assert len(prof["recentOrders"]) == 1
        assert prof["recentOrders"][0]["eventType"] == "order"
        assert len(prof["recentVotes"]) == 0
        assert prof["stats"]["directOrdersCount"] == 1
        assert prof["stats"]["votesCount"] == 0
        assert prof["stats"]["ordersCount"] == 1
        assert prof["stats"]["uniqueAnimesCount"] == 1
        assert len(prof["topOrderedAnimes"]) == 1
        assert prof["topOrderedAnimes"][0]["ordersCount"] == 1
        assert prof["topOrderedAnimes"][0]["uniqueTracksCount"] == 1
        assert len(prof["favorites"]) == 1
        assert prof["favorites"][0]["id"] == track.id

        # 6b. A second user voting to support an existing queued track goes into recentVotes, not recentOrders
        async with sf() as s:
            from backend.services.users import register_local_user

            supporter = await register_local_user(s, username="Курісу", password="password123")
            supporter_id = supporter.id
            await s.commit()

        await radio.request_track(
            client_id="cli_kurisu_device1",
            client_ip="127.0.0.2",
            track_id=track.id,
            nick="Курісу",
            user_id=supporter_id,
        )
        r_sup_prof = await client.get("/api/users/Курісу")
        assert r_sup_prof.status_code == 200
        sup_prof = r_sup_prof.json()
        assert len(sup_prof["recentOrders"]) == 0
        assert len(sup_prof["recentVotes"]) == 1
        assert sup_prof["recentVotes"][0]["eventType"] == "vote"
        assert sup_prof["stats"]["directOrdersCount"] == 0
        assert sup_prof["stats"]["votesCount"] == 1
        assert sup_prof["stats"]["ordersCount"] == 1

        # 7. When track starts playing, activeOrder switches to status='playing'
        await radio.play_next()
        r_prof2 = await client.get("/api/users/Окабе")
        assert r_prof2.json()["activeOrder"]["status"] == "playing"

        # 8. Update profile username & remove favorite
        r_upd = await client.put(
            "/api/me/profile",
            json={"username": "HououinKyouma"},
            headers={"X-CSRF-Token": csrf},
        )
        assert r_upd.status_code == 200
        assert r_upd.json()["user"]["username"] == "HououinKyouma"

        r_unfav = await client.delete(
            f"/api/me/favorites/{track.id}",
            headers={"X-CSRF-Token": csrf},
        )
        assert r_unfav.status_code == 200
        assert r_unfav.json()["favoriteTrackIds"] == []

        # 9. Logout and log back in with new username + password
        await client.post("/api/auth/logout")
        r_sess = await client.get("/api/session")
        assert r_sess.json()["user"] is None

        r_login = await client.post(
            "/api/auth/login",
            json={"username": "hououinkyouma", "password": "secretpassword"},
        )
        assert r_login.status_code == 200
        assert r_login.json()["user"]["username"] == "HououinKyouma"


@pytest.mark.asyncio
async def test_hikka_oauth_exchange_and_admin_auto_role(test_env, monkeypatch):
    app = test_env["app"]

    async def fake_exchange(ref: str) -> dict:
        assert ref == "ref-1234-5678"
        return {
            "reference": "hikka-uuid-999",
            "username": "SakuraBoss",
            "avatar": "https://cdn.hikka.io/uploads/sakura/avatar.jpg",
            "cover": "https://cdn.hikka.io/uploads/sakura/cover.jpg",
        }

    monkeypatch.setattr("backend.routers.auth.exchange_hikka_oauth_code", fake_exchange)
    monkeypatch.setattr(settings, "admin_hikka_username", "@sakuraboss")

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r_ex = await client.post("/api/auth/hikka/exchange", json={"requestReference": "ref-1234-5678"})
        assert r_ex.status_code == 200
        data = r_ex.json()
        csrf = data["csrfToken"]
        assert data["user"]["username"] == "SakuraBoss"
        assert data["user"]["hasHikka"] is True
        assert data["user"]["hasPassword"] is False
        assert data["user"]["nickSource"] == "hikka"
        assert data["isAdmin"] is True  # Auto-granted via ADMIN_HIKKA_USERNAME (even with @)!

        # Cannot unlink Hikka before setting local login/password
        r_unlink_fail = await client.delete("/api/me/hikka", headers={"X-CSRF-Token": csrf})
        assert r_unlink_fail.status_code == 400

        # Hikka user creates local login + password AND sets a custom display nick
        r_cred = await client.put(
            "/api/me/profile",
            json={
                "login": "sakura_local",
                "newPassword": "localpass123",
                "nickSource": "custom",
                "username": "MyCustomNick",
            },
            headers={"X-CSRF-Token": csrf},
        )
        assert r_cred.status_code == 200
        u_cred = r_cred.json()["user"]
        assert u_cred["username"] == "MyCustomNick"
        assert u_cred["customUsername"] == "MyCustomNick"
        assert u_cred["nickSource"] == "custom"
        assert u_cred["login"] == "sakura_local"
        assert u_cred["hasPassword"] is True

        # Switch back to Hikka nick and back to preserved custom nick seamlessly!
        r_sw_hikka = await client.put(
            "/api/me/profile",
            json={"nickSource": "hikka"},
            headers={"X-CSRF-Token": csrf},
        )
        assert r_sw_hikka.status_code == 200
        assert r_sw_hikka.json()["user"]["username"] == "SakuraBoss"
        assert r_sw_hikka.json()["user"]["customUsername"] == "MyCustomNick"

        r_sw_custom = await client.put(
            "/api/me/profile",
            json={"nickSource": "custom"},
            headers={"X-CSRF-Token": csrf},
        )
        assert r_sw_custom.status_code == 200
        assert r_sw_custom.json()["user"]["username"] == "MyCustomNick"

        # Logout and log back in using the newly created local login + password!
        await client.post("/api/auth/logout")
        r_local_in = await client.post(
            "/api/auth/login",
            json={"username": "sakura_local", "password": "localpass123"},
        )
        assert r_local_in.status_code == 200
        assert r_local_in.json()["user"]["username"] == "MyCustomNick"
        assert r_local_in.json()["isAdmin"] is True

        # Now unlinking Hikka succeeds cleanly because local login+password exist
        csrf2 = r_local_in.json()["csrfToken"]
        r_unlink_ok = await client.delete("/api/me/hikka", headers={"X-CSRF-Token": csrf2})
        assert r_unlink_ok.status_code == 200
        assert r_unlink_ok.json()["user"]["hasHikka"] is False

        # Re-link Hikka to an existing local user while logged in!
        r_relink = await client.post(
            "/api/auth/hikka/exchange",
            json={"requestReference": "ref-1234-5678"},
        )
        assert r_relink.status_code == 200
        assert r_relink.json()["linked"] is True
        assert r_relink.json()["user"]["hasHikka"] is True
        assert r_relink.json()["user"]["username"] == "MyCustomNick"  # Preserves local nick!


@pytest.mark.asyncio
async def test_backfill_legacy_order_events_separates_own_orders_from_support_votes(test_env):
    from datetime import datetime, timedelta, timezone
    from sqlalchemy import select
    from backend.db.models import RequestLog
    from backend.services.stats import backfill_legacy_order_events
    from backend.services.users import register_local_user

    sf = test_env["session_factory"]
    t0 = datetime(2026, 12, 6, 10, 0, tzinfo=timezone.utc)

    async with sf() as s:
        u1 = await register_local_user(s, username="OrderAuthor", password="password123")
        u2 = await register_local_user(s, username="VoteSupporter", password="password123")
        await s.flush()

        # Legacy order (stored as 'vote' + later 'played' by u1)
        r_own_order = RequestLog(
            track_id=None,
            track_title="Track A",
            artist_display="Artist A",
            anime_title="Anime A",
            nick=u1.username,
            user_id=u1.id,
            event_type="vote",
            requested_at=t0,
        )
        # Support vote by u2 on the same track (no 'played' for u2)
        r_support_vote = RequestLog(
            track_id=None,
            track_title="Track A",
            artist_display="Artist A",
            anime_title="Anime A",
            nick=u2.username,
            user_id=u2.id,
            event_type="vote",
            requested_at=t0 + timedelta(seconds=10),
        )
        # Played record attributed to u1
        r_played = RequestLog(
            track_id=None,
            track_title="Track A",
            artist_display="Artist A",
            anime_title="Anime A",
            nick=u1.username,
            user_id=u1.id,
            event_type="played",
            requested_at=t0 + timedelta(seconds=30),
        )
        s.add_all([r_own_order, r_support_vote, r_played])
        await s.commit()

        changed = await backfill_legacy_order_events(s)
        await s.commit()
        assert changed == 1

        # Idempotent on second run
        assert await backfill_legacy_order_events(s) == 0

        refreshed = (await s.execute(select(RequestLog).order_by(RequestLog.id.asc()))).scalars().all()
        assert [r.event_type for r in refreshed] == ["order", "vote", "played"]
