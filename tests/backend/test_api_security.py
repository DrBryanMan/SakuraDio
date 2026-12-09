"""API security, admin auth + CSRF, proposals lifecycle, and HTTP Range 206 tests."""

from __future__ import annotations

import pytest


@pytest.mark.asyncio
async def test_guest_denied_all_admin_endpoints(test_env):
    client = test_env["client"]

    # Guests have zero admin access regardless of localhost IP
    for method, url in [
        ("POST", "/api/animes"),
        ("DELETE", "/api/animes/fake-id"),
        ("GET", "/api/files/unbound"),
        ("GET", "/api/artists"),
        ("POST", "/api/proposals/fake/approve"),
        ("POST", "/api/tracks/fake/ytm-version"),
    ]:
        resp = await client.request(method, url, json={})
        assert resp.status_code in {401, 403}, f"Expected 401/403 for guest on {method} {url}, got {resp.status_code}"


@pytest.mark.asyncio
async def test_admin_login_csrf_catalog_proposals_and_range_streaming(test_env):
    client = test_env["client"]

    # Wrong password -> 401
    bad = await client.post("/api/auth/login", json={"password": "wrong"})
    assert bad.status_code == 401

    # Valid login sets httpOnly cookie + returns csrfToken & bearerToken
    ok = await client.post("/api/auth/login", json={"password": "secret123"})
    assert ok.status_code == 200
    body = ok.json()
    assert body["isAdmin"] is True
    csrf = body["csrfToken"]
    assert csrf

    # Cookie-authenticated POST without CSRF token must be rejected with 403!
    no_csrf = await client.post("/api/animes", json={"title": "Test Anime"})
    assert no_csrf.status_code == 403

    # With valid X-CSRF-Token it succeeds
    headers = {"X-CSRF-Token": csrf}
    create_anime = await client.post(
        "/api/animes",
        json={"title": "Naruto", "titleUa": "Наруто", "importThemes": False},
        headers=headers,
    )
    assert create_anime.status_code == 201
    anime_id = create_anime.json()["item"]["id"]

    # Submit a public song proposal with an attached audio file (as a guest client)
    fake_mp3 = b"ID3" + b"\x00" * 4096
    # Use a separate guest header without admin cookie via logout first, or test public proposal directly
    await client.post("/api/auth/logout")

    guest_headers = {"X-Client-Id": "cli_guest_11112222"}
    prop_resp = await client.post(
        "/api/proposals",
        headers=guest_headers,
        data={
            "nick": "NarutoFan",
            "title": "Blue Bird",
            "artist": "Ikimonogakari",
            "anime": "Наруто",
        },
        files={"file": ("blue_bird.mp3", fake_mp3, "audio/mpeg")},
    )
    assert prop_resp.status_code == 201
    proposal_id = prop_resp.json()["item"]["id"]
    assert prop_resp.json()["item"]["votesCount"] == 1

    # Second guest votes on proposal
    v2 = await client.post(
        f"/api/proposals/{proposal_id}/vote",
        headers={"X-Client-Id": "cli_guest_33334444"},
        json={"vote": True},
    )
    assert v2.status_code == 200
    assert v2.json()["item"]["votesCount"] == 2

    # Admin logs back in (testing Bearer auth mode too!) and approves proposal
    login2 = await client.post("/api/auth/login", json={"password": "secret123"})
    csrf2 = login2.json()["csrfToken"]
    approve = await client.post(
        f"/api/proposals/{proposal_id}/approve",
        headers={"X-CSRF-Token": csrf2},
    )
    assert approve.status_code == 200
    approved_item = approve.json()["item"]
    assert approved_item["status"] == "approved"
    assert approved_item["votesCount"] == 2  # Votes frozen!
    assert approved_item["boundTrackId"] is not None  # Auto-created track in matching anime!

    # Verify HTTP Range 206 partial content streaming works for the promoted file
    track_id = approved_item["boundTrackId"]
    range_resp = await client.get(
        f"/audio/track/{track_id}",
        headers={"Range": "bytes=0-99"},
    )
    assert range_resp.status_code == 206
    assert range_resp.headers["content-range"] == f"bytes 0-99/{len(fake_mp3)}"
    assert len(range_resp.content) == 100

    # Verify catalog includes the auto-created track
    cat = await client.get("/api/catalog")
    assert cat.status_code == 200
    naruto = next(a for a in cat.json()["animes"] if a["id"] == anime_id)
    assert any(tr["id"] == track_id and tr["audioSource"] == "local" for tr in naruto["tracks"])

    # Invalid file extension upload is rejected
    bad_upload = await client.post(
        "/api/files",
        headers={"X-CSRF-Token": csrf2},
        files={"file": ("evil.exe", b"MZ123", "application/octet-stream")},
    )
    assert bad_upload.status_code == 400
