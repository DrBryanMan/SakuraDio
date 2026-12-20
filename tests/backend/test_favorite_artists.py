"""Tests for favorite artist pages and level XP weights exposed in profiles."""

from __future__ import annotations

import pytest
from httpx import ASGITransport, AsyncClient

from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from backend.db.models import Anime, Artist, ArtistRelease, Track, User
from backend.services.catalog import upsert_anime_track
from backend.services.levels import XP_WEIGHTS


@pytest.mark.asyncio
async def test_favorite_artists_lifecycle_privacy_and_xp_weights(test_env):
    app = test_env["app"]
    sf = test_env["session_factory"]

    async with sf() as s:
        anime = Anime(title="Cowboy Bebop", title_ua="Ковбой Бібоп")
        s.add(anime)
        await s.flush()
        track, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="Tank!",
            primary_artist="Seatbelts",
            track_type="OP",
            type_number=1,
        )
        artist = (await s.execute(select(Artist).where(Artist.name == "Seatbelts"))).scalar_one()
        rel = ArtistRelease(artist_id=artist.id, title="Cowboy Bebop OST", release_type="album", year=1998)
        s.add(rel)
        await s.flush()
        s.add(Track(release_id=rel.id, title="Space Lion", track_number=1, duration=430.0))
        await s.commit()
        artist_id = artist.id

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Guest cannot favorite an artist
        r_guest = await client.post(f"/api/me/favorite-artists/{artist_id}")
        assert r_guest.status_code == 401

        # Register user A
        r_reg = await client.post(
            "/api/auth/register",
            json={"username": "Спайк", "password": "secretpassword"},
        )
        assert r_reg.status_code == 201
        data_a = r_reg.json()
        assert data_a["favoriteArtistIds"] == []
        csrf_a = data_a["csrfToken"]

        # 404 on unknown artist
        r_404 = await client.post(
            "/api/me/favorite-artists/nonexistent-artist-id",
            headers={"X-CSRF-Token": csrf_a},
        )
        assert r_404.status_code == 404

        # CSRF enforced
        r_no_csrf = await client.post(f"/api/me/favorite-artists/{artist_id}")
        assert r_no_csrf.status_code == 403

        # Add + idempotent second add
        r_add = await client.post(
            f"/api/me/favorite-artists/{artist_id}",
            headers={"X-CSRF-Token": csrf_a},
        )
        assert r_add.status_code == 200
        assert r_add.json()["favoriteArtistIds"] == [artist_id]

        r_add_dup = await client.post(
            f"/api/me/favorite-artists/{artist_id}",
            headers={"X-CSRF-Token": csrf_a},
        )
        assert r_add_dup.status_code == 200
        assert r_add_dup.json()["favoriteArtistIds"] == [artist_id]

        # Session includes favoriteArtistIds
        r_sess = await client.get("/api/session")
        assert r_sess.status_code == 200
        assert r_sess.json()["favoriteArtistIds"] == [artist_id]

        # /api/me/favorite-artists returns enriched artist info
        r_list = await client.get("/api/me/favorite-artists")
        assert r_list.status_code == 200
        items = r_list.json()["items"]
        assert len(items) == 1
        assert items[0]["id"] == artist_id
        assert items[0]["tracksCount"] == 1
        assert items[0]["releasesCount"] == 1
        assert isinstance(items[0]["favoritedAt"], int)

        # Profile includes favoriteArtists, stats count, and levelInfo.weights
        r_prof = await client.get("/api/users/Спайк")
        assert r_prof.status_code == 200
        prof = r_prof.json()
        assert prof["stats"]["favoriteArtistsCount"] == 1
        assert len(prof["favoriteArtists"]) == 1
        assert prof["levelInfo"]["weights"] == XP_WEIGHTS

        # Privacy: hideFavorites (Blossom perk) hides favoriteArtists from anonymous viewers
        async with sf() as s:
            u = await s.get(User, data_a["user"]["id"])
            u.premium_tier = "sakura"
            u.premium_expires_at = datetime.now(timezone.utc) + timedelta(days=30)
            await s.commit()

        r_priv = await client.put(
            "/api/me/profile",
            json={"privacy": {"hideFavorites": True}},
            headers={"X-CSRF-Token": csrf_a},
        )
        assert r_priv.status_code == 200

        # Owner still sees them
        r_prof_own = await client.get("/api/users/Спайк")
        assert len(r_prof_own.json()["favoriteArtists"]) == 1

        # Remove favorite artist
        r_del = await client.delete(
            f"/api/me/favorite-artists/{artist_id}",
            headers={"X-CSRF-Token": csrf_a},
        )
        assert r_del.status_code == 200
        assert r_del.json()["favoriteArtistIds"] == []

        # Re-add and verify anonymous viewer respects hideFavorites
        await client.post(
            f"/api/me/favorite-artists/{artist_id}",
            headers={"X-CSRF-Token": csrf_a},
        )

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as anon:
        r_prof_anon = await anon.get("/api/users/Спайк")
        assert r_prof_anon.status_code == 200
        assert r_prof_anon.json()["favoritesHidden"] is True
        assert r_prof_anon.json()["favoriteArtists"] == []
