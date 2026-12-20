"""Backend tests for playlists CRUD, permissions, likes, cloning, chat sharing, and thematic radio broadcast."""

from __future__ import annotations

import pytest
from sqlalchemy import select

from backend.db.models import Anime, PlaylistTrack, Track


async def _seed_catalog(session_factory):
    async with session_factory() as s:
        a1 = Anime(title="Anime Alpha", title_ua="Аніме Альфа", poster="https://img.example/a1.jpg")
        a2 = Anime(title="Anime Beta", title_ua="Аніме Бета", poster="https://img.example/a2.jpg")
        a3 = Anime(title="Anime Gamma", title_ua="Аніме Гамма", poster="https://img.example/a3.jpg")
        s.add_all([a1, a2, a3])
        await s.flush()

        t1 = Track(anime_id=a1.id, title="Track One", type="OP", type_number=1, duration=180.0, ytm_video_id="vid00000001", ytm_status="resolved")
        t2 = Track(anime_id=a1.id, title="Track Two", type="ED", type_number=1, duration=200.0, ytm_video_id="vid00000002", ytm_status="resolved")
        t3 = Track(anime_id=a2.id, title="Track Three", type="OST", duration=150.0, ytm_video_id="vid00000003", ytm_status="resolved")
        t4 = Track(anime_id=a3.id, title="Track Outside", type="OP", type_number=1, duration=210.0, ytm_video_id="vid00000004", ytm_status="resolved")
        s.add_all([t1, t2, t3, t4])
        await s.commit()
        return a1.id, a2.id, [t1.id, t2.id, t3.id, t4.id]


async def _register(client, username: str, password: str = "pass1234"):
    resp = await client.post("/api/auth/register", json={"username": username, "password": password})
    assert resp.status_code == 201, resp.text
    data = resp.json()
    client.cookies.clear()
    return {
        "Authorization": f"Bearer {data['bearerToken']}",
        "X-CSRF-Token": data["csrfToken"],
    }, data["user"]


async def _login_env_admin(client):
    resp = await client.post("/api/auth/login", json={"password": "secret123"})
    assert resp.status_code == 200, resp.text
    data = resp.json()
    client.cookies.clear()
    return {
        "Authorization": f"Bearer {data['bearerToken']}",
        "X-CSRF-Token": data["csrfToken"],
    }


@pytest.mark.asyncio
async def test_playlists_crud_permissions_likes_and_clone(test_env):
    client = test_env["client"]
    _, _, tids = await _seed_catalog(test_env["session_factory"])

    # Guest cannot create playlist
    r_guest = await client.post("/api/playlists", json={"title": "Guest List"})
    assert r_guest.status_code == 401

    # Register two users
    alice_hdr, alice = await _register(client, "AlicePl")
    bob_hdr, bob = await _register(client, "BobPl")

    # Alice favorites t1 & t2, then creates a playlist from favorites + extra track
    r_fav1 = await client.post(f"/api/me/favorites/{tids[0]}", headers=alice_hdr)
    assert r_fav1.status_code == 200
    r_fav2 = await client.post(f"/api/me/favorites/{tids[1]}", headers=alice_hdr)
    assert r_fav2.status_code == 200

    r_create = await client.post(
        "/api/playlists",
        headers=alice_hdr,
        json={
            "title": "Alice Mix",
            "description": "Best ops",
            "isPublic": True,
            "isOfficial": True,  # ignored for non-admin
            "fromFavorites": True,
            "trackIds": [tids[2], tids[0]],  # t0 is duplicate of favorite -> deduplicated
        },
    )
    assert r_create.status_code == 201, r_create.text
    pl = r_create.json()["item"]
    assert pl["title"] == "Alice Mix"
    assert pl["isOfficial"] is False
    assert pl["tracksCount"] == 3
    assert len(pl["previewPosters"]) == 2
    pl_id = pl["id"]

    # Alice creates a private playlist
    r_priv = await client.post(
        "/api/playlists",
        headers=alice_hdr,
        json={"title": "Secret Draft", "isPublic": False, "trackIds": [tids[0]]},
    )
    assert r_priv.status_code == 201
    priv_id = r_priv.json()["item"]["id"]

    # Guest and Bob cannot view Alice's private playlist, but Alice can
    assert (await client.get(f"/api/playlists/{priv_id}")).status_code == 404
    assert (await client.get(f"/api/playlists/{priv_id}", headers=bob_hdr)).status_code == 404
    assert (await client.get(f"/api/playlists/{priv_id}", headers=alice_hdr)).status_code == 200

    # Profile payload shows private playlists to self, only public to others
    r_prof_self = await client.get(f"/api/users/{alice['username']}", headers=alice_hdr)
    assert r_prof_self.status_code == 200
    assert len(r_prof_self.json()["playlists"]) == 2

    r_prof_bob = await client.get(f"/api/users/{alice['username']}", headers=bob_hdr)
    assert r_prof_bob.status_code == 200
    assert len(r_prof_bob.json()["playlists"]) == 1
    assert r_prof_bob.json()["playlists"][0]["id"] == pl_id

    # Bob cannot edit, add/remove tracks, reorder, or delete Alice's playlist
    assert (await client.put(f"/api/playlists/{pl_id}", headers=bob_hdr, json={"title": "Hacked"})).status_code == 403
    assert (
        await client.post(f"/api/playlists/{pl_id}/tracks", headers=bob_hdr, json={"trackId": tids[3]})
    ).status_code == 403
    assert (
        await client.delete(f"/api/playlists/{pl_id}/tracks/{tids[0]}", headers=bob_hdr)
    ).status_code == 403
    assert (
        await client.put(f"/api/playlists/{pl_id}/tracks/reorder", headers=bob_hdr, json={"trackIds": [tids[2]]})
    ).status_code == 403
    assert (await client.delete(f"/api/playlists/{pl_id}", headers=bob_hdr)).status_code == 403

    # Alice reorders and removes a track
    r_reord = await client.put(
        f"/api/playlists/{pl_id}/tracks/reorder",
        headers=alice_hdr,
        json={"trackIds": [tids[2], tids[0], tids[1]]},
    )
    assert r_reord.status_code == 200
    assert [tr["id"] for tr in r_reord.json()["item"]["tracks"]] == [tids[2], tids[0], tids[1]]

    r_rem = await client.delete(f"/api/playlists/{pl_id}/tracks/{tids[0]}", headers=alice_hdr)
    assert r_rem.status_code == 200
    assert [tr["id"] for tr in r_rem.json()["item"]["tracks"]] == [tids[2], tids[1]]
    assert [tr["position"] for tr in r_rem.json()["item"]["tracks"]] == [0, 1]

    # Bob likes and clones Alice's public playlist
    r_like = await client.post(f"/api/playlists/{pl_id}/like", headers=bob_hdr)
    assert r_like.status_code == 200
    assert r_like.json()["isLiked"] is True
    assert r_like.json()["likesCount"] == 1

    r_liked_list = await client.get("/api/playlists?scope=liked", headers=bob_hdr)
    assert r_liked_list.status_code == 200
    assert [p["id"] for p in r_liked_list.json()["items"]] == [pl_id]

    r_clone = await client.post(f"/api/playlists/{pl_id}/clone", headers=bob_hdr)
    assert r_clone.status_code == 201
    cloned = r_clone.json()["item"]
    assert cloned["title"] == "Alice Mix (копія)"
    assert cloned["ownerUsername"] == "BobPl"
    assert [tr["id"] for tr in cloned["tracks"]] == [tids[2], tids[1]]

    # Bob unlikes
    r_unlike = await client.delete(f"/api/playlists/{pl_id}/like", headers=bob_hdr)
    assert r_unlike.status_code == 200
    assert r_unlike.json()["likesCount"] == 0

    # Session endpoint exposes myPlaylists & likedPlaylistIds
    r_sess = await client.get("/api/session", headers=alice_hdr)
    assert r_sess.status_code == 200
    assert len(r_sess.json()["myPlaylists"]) == 2


@pytest.mark.asyncio
async def test_share_playlist_to_chat_and_admin_moderation(test_env):
    client = test_env["client"]
    _, _, tids = await _seed_catalog(test_env["session_factory"])
    alice_hdr, _ = await _register(client, "ShareUser")
    admin_hdr = await _login_env_admin(client)

    r_pub = await client.post(
        "/api/playlists",
        headers=alice_hdr,
        json={"title": "Friday Night OP", "isPublic": True, "trackIds": [tids[0], tids[1]]},
    )
    pub_id = r_pub.json()["item"]["id"]

    r_priv = await client.post(
        "/api/playlists",
        headers=alice_hdr,
        json={"title": "Private Only", "isPublic": False, "trackIds": [tids[0]]},
    )
    priv_id = r_priv.json()["item"]["id"]

    # Private playlist cannot be shared to chat
    r_bad_share = await client.post(
        f"/api/playlists/{priv_id}/share-chat",
        headers=alice_hdr,
        json={"comment": "Check this"},
    )
    assert r_bad_share.status_code == 400

    # Public playlist shares as kind="playlist" message in room chat
    r_share = await client.post(
        f"/api/playlists/{pub_id}/share-chat",
        headers=alice_hdr,
        json={"comment": "Топ підбірка на вечір!"},
    )
    assert r_share.status_code == 200, r_share.text
    msg = r_share.json()["message"]
    assert msg["kind"] == "playlist"
    assert msg["playlist"]["playlistId"] == pub_id
    assert msg["playlist"]["title"] == "Friday Night OP"
    assert msg["playlist"]["comment"] == "Топ підбірка на вечір!"

    r_chat = await client.get("/api/chat/messages")
    assert r_chat.status_code == 200
    assert any(m["kind"] == "playlist" and m["playlist"]["playlistId"] == pub_id for m in r_chat.json()["messages"])

    # Env-admin can create an official system playlist
    r_off = await client.post(
        "/api/playlists",
        headers=admin_hdr,
        json={"title": "sakuradio. Official", "isPublic": True, "trackIds": [tids[0], tids[2]]},
    )
    assert r_off.status_code == 201
    off_item = r_off.json()["item"]
    assert off_item["isOfficial"] is True
    assert off_item["owner"] is None

    # Admin can moderate Alice's public playlist visibility (e.g. hide it), but cannot rename it
    r_mod_bad = await client.put(f"/api/playlists/{pub_id}", headers=admin_hdr, json={"title": "Renamed"})
    assert r_mod_bad.status_code == 403
    r_mod_ok = await client.put(f"/api/playlists/{pub_id}", headers=admin_hdr, json={"isPublic": False})
    assert r_mod_ok.status_code == 200
    assert r_mod_ok.json()["item"]["isPublic"] is False


@pytest.mark.asyncio
async def test_thematic_broadcast_playlist_sequential_shuffle_and_fallback(test_env):
    client = test_env["client"]
    radio = test_env["radio"]
    _, _, tids = await _seed_catalog(test_env["session_factory"])
    admin_hdr = await _login_env_admin(client)

    # Create playlist with [t0, t1, t2] (excluding t3)
    r_pl = await client.post(
        "/api/playlists",
        headers=admin_hdr,
        json={"title": "Theme Broadcast", "isPublic": True, "trackIds": [tids[0], tids[1], tids[2]]},
    )
    assert r_pl.status_code == 201
    pl_id = r_pl.json()["item"]["id"]

    # Activate in sequential mode
    r_act = await client.put(
        "/api/admin/radio/active-playlist",
        headers=admin_hdr,
        json={"playlistId": pl_id, "mode": "sequential"},
    )
    assert r_act.status_code == 200, r_act.text
    assert r_act.json()["activePlaylist"]["id"] == pl_id
    assert r_act.json()["activePlaylist"]["mode"] == "sequential"

    # Sequential rotation plays t0 -> t1 -> t2 -> t0
    played_ids = []
    for _ in range(4):
        await radio.play_next()
        assert radio.current is not None
        played_ids.append(radio.current["id"])
    assert played_ids == [tids[0], tids[1], tids[2], tids[0]]

    # State payload exposes activePlaylist
    state = await radio.build_state_payload()
    assert state["activePlaylist"] is not None
    assert state["activePlaylist"]["id"] == pl_id

    # Queue request still takes priority over active playlist
    await radio.request_track(track_id=tids[3], client_id="cli_queue_prio_01", client_ip="127.0.0.1", nick="Listener")
    await radio.play_next()
    assert radio.current["id"] == tids[3]
    assert radio.current["requestedBy"] == "Listener"

    # Switch to shuffle mode -> only plays tracks inside the playlist
    r_shuf = await client.put(
        "/api/admin/radio/active-playlist",
        headers=admin_hdr,
        json={"playlistId": pl_id, "mode": "shuffle"},
    )
    assert r_shuf.status_code == 200
    for _ in range(5):
        await radio.play_next()
        assert radio.current["id"] in {tids[0], tids[1], tids[2]}

    # Deleting active playlist resets activePlaylist cleanly and falls back to full catalog
    r_del = await client.delete(f"/api/playlists/{pl_id}", headers=admin_hdr)
    assert r_del.status_code == 200
    assert radio.active_playlist_id is None
    assert (await radio.build_state_payload())["activePlaylist"] is None

    await radio.play_next()
    assert radio.current is not None
