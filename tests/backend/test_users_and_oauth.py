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



@pytest.mark.asyncio
async def test_profile_v2_customization_blossom_gating_follows_wall_history_and_levels(test_env):
    from datetime import timedelta
    from backend.db.models import ListenLog, PlayLog, RequestLog, User, utcnow
    from backend.services.rewards import grant_premium

    app = test_env["app"]
    sf = test_env["session_factory"]

    async with sf() as s:
        a1 = Anime(title="Sousou no Frieren", title_ua="Фрірен")
        a2 = Anime(title="Steins;Gate", title_ua="Брама Штайна")
        s.add_all([a1, a2])
        await s.flush()
        tr1, _ = await upsert_anime_track(
            s,
            anime_id=a1.id,
            title="Anytime Anywhere",
            primary_artist="milet",
            track_type="ED",
            type_number=1,
            duration=231.0,
        )
        tr2, _ = await upsert_anime_track(
            s,
            anime_id=a2.id,
            title="Hacking to the Gate",
            primary_artist="Kanako Ito",
            track_type="OP",
            type_number=1,
            duration=255.0,
        )
        await s.commit()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c1, AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as c2:
        r1 = await c1.post("/api/auth/register", json={"username": "SakuraFan", "password": "password123"})
        assert r1.status_code == 201
        csrf1 = r1.json()["csrfToken"]
        uid1 = r1.json()["user"]["id"]

        r2 = await c2.post("/api/auth/register", json={"username": "AoiListener", "password": "password123"})
        assert r2.status_code == 201
        csrf2 = r2.json()["csrfToken"]
        uid2 = r2.json()["user"]["id"]

        # 1. Free user cannot set Blossom profileAccentHue, privacy, or Blossom banner presets
        r_hue_denied = await c1.put(
            "/api/me/profile",
            json={"profileAccentHue": 220},
            headers={"X-CSRF-Token": csrf1},
        )
        assert r_hue_denied.status_code == 403

        r_priv_denied = await c1.put(
            "/api/me/profile",
            json={"privacy": {"hideHistory": True}},
            headers={"X-CSRF-Token": csrf1},
        )
        assert r_priv_denied.status_code == 403

        r_banner_denied = await c1.put(
            "/api/me/profile",
            json={"coverPreset": "sakura-tree"},
            headers={"X-CSRF-Token": csrf1},
        )
        assert r_banner_denied.status_code == 403

        # 2. Free user CAN set bio, gender, socialLinks, coverLayout, coverPosition, pinnedTrackId
        r_basic = await c1.put(
            "/api/me/profile",
            json={
                "bio": "Люблю аніме-ендинги 🌸",
                "gender": "male",
                "coverLayout": "classic",
                "coverPosition": "35% 18%",
                "socialLinks": {"telegram": "@sakurafan", "discord": "sakura.dio", "anilist": "sakurafan"},
                "pinnedTrackId": tr1.id,
            },
            headers={"X-CSRF-Token": csrf1},
        )
        assert r_basic.status_code == 200
        u1_data = r_basic.json()["user"]
        assert u1_data["bio"] == "Люблю аніме-ендинги 🌸"
        assert u1_data["gender"] == "male"
        assert u1_data["coverLayout"] == "classic"
        assert u1_data["coverPosition"] == "35% 18%"
        assert u1_data["socialLinks"]["telegram"] == "@sakurafan"
        assert u1_data["pinnedTrackId"] == tr1.id

        # Invalid coverPosition is rejected; empty string resets to auto (None)
        r_pos_bad = await c1.put(
            "/api/me/profile",
            json={"coverPosition": "150% 20%"},
            headers={"X-CSRF-Token": csrf1},
        )
        assert r_pos_bad.status_code == 400
        r_pos_reset = await c1.put(
            "/api/me/profile",
            json={"coverPosition": ""},
            headers={"X-CSRF-Token": csrf1},
        )
        assert r_pos_reset.status_code == 200
        assert r_pos_reset.json()["user"]["coverPosition"] is None

        # 3. Top-3 Showcase requires anime to have a liked track
        r_show_fail = await c1.put(
            "/api/me/profile",
            json={"showcaseAnimeIds": [a1.id]},
            headers={"X-CSRF-Token": csrf1},
        )
        assert r_show_fail.status_code == 400

        # Favorite tr1 -> now a1 is allowed on showcase
        assert (await c1.post(f"/api/me/favorites/{tr1.id}", headers={"X-CSRF-Token": csrf1})).status_code == 200
        r_show_ok = await c1.put(
            "/api/me/profile",
            json={"showcaseAnimeIds": [a1.id]},
            headers={"X-CSRF-Token": csrf1},
        )
        assert r_show_ok.status_code == 200
        assert r_show_ok.json()["user"]["showcaseAnimeIds"] == [a1.id]

        # 4. Blossom tier gating across Sakura -> Peony -> Lotus
        async with sf() as s:
            u1_db = await s.get(User, uid1)
            await grant_premium(s, u1_db, "sakura", 30)
            await s.commit()

        # Sakura allows hue, privacy, sakura-tree, but NOT Peony sakura-detailed
        r_sak = await c1.put(
            "/api/me/profile",
            json={
                "profileAccentHue": 280,
                "coverPreset": "sakura-tree",
                "privacy": {"hidePresence": True, "hideHistory": False, "hideFavorites": False},
            },
            headers={"X-CSRF-Token": csrf1},
        )
        assert r_sak.status_code == 200
        assert r_sak.json()["user"]["profileAccentHue"] == 280
        assert r_sak.json()["user"]["coverPreset"] == "sakura-tree"

        r_peony_denied = await c1.put(
            "/api/me/profile",
            json={"coverPreset": "sakura-detailed"},
            headers={"X-CSRF-Token": csrf1},
        )
        assert r_peony_denied.status_code == 403

        # Upgrade to Lotus -> allows Araki & Frieren presets
        async with sf() as s:
            u1_db = await s.get(User, uid1)
            await grant_premium(s, u1_db, "lotus", 30)
            await s.commit()

        r_lotus_ok = await c1.put(
            "/api/me/profile",
            json={"coverPreset": "araki-frieren", "coverLayout": "full"},
            headers={"X-CSRF-Token": csrf1},
        )
        assert r_lotus_ok.status_code == 200
        assert r_lotus_ok.json()["user"]["coverPreset"] == "araki-frieren"
        assert r_lotus_ok.json()["user"]["coverLayout"] == "full"

        # 5. Follows & Mutuals + /api/users myFollowingIds
        assert (await c1.post("/api/users/SakuraFan/follow", headers={"X-CSRF-Token": csrf1})).status_code == 400
        r_f1 = await c1.post("/api/users/AoiListener/follow", headers={"X-CSRF-Token": csrf1})
        assert r_f1.status_code == 200
        assert r_f1.json()["isFollowing"] is True
        assert r_f1.json()["isMutual"] is False

        r_f2 = await c2.post("/api/users/SakuraFan/follow", headers={"X-CSRF-Token": csrf2})
        assert r_f2.status_code == 200
        assert r_f2.json()["isMutual"] is True

        r_users = await c1.get("/api/users")
        assert r_users.status_code == 200
        assert uid2 in r_users.json()["myFollowingIds"]
        assert uid2 in r_users.json()["myFollowerIds"]

        r_flist = await c1.get("/api/users/SakuraFan/follows?tab=followers")
        assert r_flist.status_code == 200
        assert r_flist.json()["total"] == 1
        assert r_flist.json()["items"][0]["username"] == "AoiListener"
        assert r_flist.json()["items"][0]["isMutual"] is True

        # 6. Seed RequestLog + ListenLog for streak, heatmap, dedications on wall, history, and XP
        now = utcnow()
        async with sf() as s:
            s.add_all(
                [
                    RequestLog(
                        track_id=tr1.id,
                        anime_id=a1.id,
                        track_title=tr1.title,
                        artist_display="milet",
                        anime_title=a1.title_ua,
                        nick="SakuraFan",
                        user_id=uid1,
                        target="AoiListener",
                        message="Гарного вечора!",
                        event_type="order",
                        requested_at=now,
                    ),
                    RequestLog(
                        track_id=tr1.id,
                        anime_id=a1.id,
                        track_title=tr1.title,
                        artist_display="milet",
                        anime_title=a1.title_ua,
                        nick="SakuraFan",
                        user_id=uid1,
                        event_type="order",
                        requested_at=now - timedelta(days=1),
                    ),
                    RequestLog(
                        track_id=tr2.id,
                        anime_id=a2.id,
                        track_title=tr2.title,
                        artist_display="Kanako Ito",
                        anime_title=a2.title_ua,
                        nick="AoiListener",
                        user_id=uid2,
                        target="SakuraFan",
                        message="Тримай трек на стіну!",
                        event_type="order",
                        requested_at=now,
                    ),
                ]
            )
            plog = PlayLog(
                track_id=tr1.id,
                track_title=tr1.title,
                artist_display="milet",
                anime_id=a1.id,
                anime_title=a1.title_ua,
                requested_by="SakuraFan",
                requested_by_user_id=uid1,
                played_at=now,
            )
            s.add(plog)
            await s.flush()
            s.add(ListenLog(play_log_id=plog.id, user_id=uid1, track_id=tr1.id, anime_id=a1.id, listened_at=now))
            await s.commit()

        # 7. Wall posts + automatic received dedications on wall
        r_wp = await c2.post(
            "/api/users/SakuraFan/wall",
            json={"text": "Крутий профіль!"},
            headers={"X-CSRF-Token": csrf2},
        )
        assert r_wp.status_code == 201
        post_id = r_wp.json()["item"]["id"]

        r_wall = await c1.get("/api/users/SakuraFan/wall?kind=all")
        assert r_wall.status_code == 200
        wdata = r_wall.json()
        assert wdata["counts"]["post"] == 1
        assert wdata["counts"]["dedication"] == 1
        assert {it["kind"] for it in wdata["items"]} == {"post", "dedication"}

        # Owner can delete post on their wall
        assert (
            await c1.delete(f"/api/users/SakuraFan/wall/{post_id}", headers={"X-CSRF-Token": csrf1})
        ).status_code == 200

        # 8. Dedicated History endpoint + dedication filter
        r_hist = await c1.get("/api/users/SakuraFan/history?eventType=dedication")
        assert r_hist.status_code == 200
        hdata = r_hist.json()
        assert hdata["counts"]["dedication"] == 1
        assert len(hdata["items"]) == 1
        assert hdata["items"][0]["target"] == "AoiListener"

        # 9. Full profile payload + Hovercard + Privacy enforcement
        r_prof = await c2.get("/api/users/SakuraFan")
        assert r_prof.status_code == 200
        pdata = r_prof.json()
        assert pdata["user"]["presence"] == "hidden"  # hidePresence is active for c2
        assert pdata["orderStreak"]["current"] == 2
        assert pdata["orderStreak"]["activeToday"] is True
        assert len(pdata["activityHeatmap"]["days"]) == 365
        assert pdata["stats"]["totalListenSeconds"] == 231
        assert pdata["stats"]["rank"] == 1
        assert pdata["levelInfo"]["xp"] >= 33
        assert len(pdata["showcaseAnimes"]) == 1
        assert pdata["showcaseAnimes"][0]["likedTracks"][0]["id"] == tr1.id
        assert len(pdata["topOrderedArtists"]) == 1
        assert pdata["topOrderedArtists"][0]["name"] == "milet"

        r_card = await c2.get("/api/users/SakuraFan/card")
        assert r_card.status_code == 200
        assert r_card.json()["pinnedTrack"]["id"] == tr1.id
        assert r_card.json()["social"]["isMutual"] is True

        # Enable hideHistory -> c2 gets 403 on /history, owner c1 still gets 200
        await c1.put(
            "/api/me/profile",
            json={"privacy": {"hidePresence": True, "hideHistory": True, "hideFavorites": True}},
            headers={"X-CSRF-Token": csrf1},
        )
        assert (await c2.get("/api/users/SakuraFan/history")).status_code == 403
        assert (await c1.get("/api/users/SakuraFan/history")).status_code == 200
        r_prof_hidden = await c2.get("/api/users/SakuraFan")
        assert r_prof_hidden.json()["historyHidden"] is True
        assert r_prof_hidden.json()["favoritesHidden"] is True
        assert r_prof_hidden.json()["favorites"] == []


@pytest.mark.asyncio
async def test_notification_center_follow_wall_read_and_clear(test_env):
    """Notification Center persists follow/wall events, tracks unread count, marks read, and clears."""
    app = test_env["app"]

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c1, AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as c2:
        r1 = await c1.post("/api/auth/register", json={"username": "NotifOwner", "password": "Password123!"})
        assert r1.status_code == 201
        csrf1 = r1.json()["csrfToken"]

        r2 = await c2.post("/api/auth/register", json={"username": "NotifFan", "password": "Password123!"})
        assert r2.status_code == 201
        csrf2 = r2.json()["csrfToken"]

        # Follow + wall post from c2 -> generates 2 notifications for c1
        assert (await c2.post("/api/users/NotifOwner/follow", headers={"X-CSRF-Token": csrf2})).status_code == 200
        assert (
            await c2.post(
                "/api/users/NotifOwner/wall",
                json={"text": "Привіт з тесту сповіщень!"},
                headers={"X-CSRF-Token": csrf2},
            )
        ).status_code == 201

        r_list = await c1.get("/api/me/notifications")
        assert r_list.status_code == 200
        data = r_list.json()
        assert data["unreadCount"] == 2
        kinds = [it["kind"] for it in data["items"]]
        assert "follow" in kinds and "wall_post" in kinds

        # Mark single notification read
        first_id = data["items"][0]["id"]
        r_read_one = await c1.post(
            "/api/me/notifications/read",
            json={"id": first_id},
            headers={"X-CSRF-Token": csrf1},
        )
        assert r_read_one.status_code == 200
        assert r_read_one.json()["unreadCount"] == 1

        r_unread = await c1.get("/api/me/notifications?unreadOnly=true")
        assert r_unread.status_code == 200
        assert len(r_unread.json()["items"]) == 1

        # Mark all read + clear read
        r_read_all = await c1.post("/api/me/notifications/read", headers={"X-CSRF-Token": csrf1})
        assert r_read_all.status_code == 200
        assert r_read_all.json()["unreadCount"] == 0

        r_clear = await c1.delete("/api/me/notifications", headers={"X-CSRF-Token": csrf1})
        assert r_clear.status_code == 200
        assert r_clear.json()["deleted"] == 2
        assert (await c1.get("/api/me/notifications")).json()["items"] == []
