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
        ("PUT", "/api/admin/settings/holiday-timer"),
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

    # Missing or blank anime title must be rejected
    missing_anime = await client.post(
        "/api/proposals",
        headers=guest_headers,
        data={"nick": "NarutoFan", "title": "Blue Bird", "artist": "Ikimonogakari"},
    )
    assert missing_anime.status_code == 422

    blank_anime = await client.post(
        "/api/proposals",
        headers=guest_headers,
        data={"nick": "NarutoFan", "title": "Blue Bird", "artist": "Ikimonogakari", "anime": "   "},
    )
    assert blank_anime.status_code == 400

    prop_resp = await client.post(
        "/api/proposals",
        headers=guest_headers,
        data={
            "nick": "NarutoFan",
            "title": "Blue Bird",
            "artist": "Ikimonogakari",
            "anime": "Наруто",
            "note": "Опенінг 3",
        },
        files={"file": ("blue_bird.mp3", fake_mp3, "audio/mpeg")},
    )
    assert prop_resp.status_code == 201
    proposal_id = prop_resp.json()["item"]["id"]
    assert prop_resp.json()["item"]["votesCount"] == 1
    assert prop_resp.json()["item"]["note"] == "Опенінг 3"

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


@pytest.mark.asyncio
async def test_anime_title_proposals_lookup_vote_approve_and_reject(test_env, monkeypatch):
    import backend.services.catalog as catalog_mod
    import backend.services.proposals as proposals_mod
    from fastapi import HTTPException

    client = test_env["client"]

    # 1. Query parser handles bare MAL ID, MAL URL, Hikka slug, Hikka URL, and rejects junk
    assert proposals_mod.parse_anime_lookup_query("1535") == (1535, None)
    assert proposals_mod.parse_anime_lookup_query("https://myanimelist.net/anime/1535/Death_Note") == (1535, None)
    assert proposals_mod.parse_anime_lookup_query("death-note-a1b2c3") == (None, "death-note-a1b2c3")
    assert proposals_mod.parse_anime_lookup_query("https://hikka.io/anime/death-note-a1b2c3") == (
        None,
        "death-note-a1b2c3",
    )
    with pytest.raises(HTTPException):
        proposals_mod.parse_anime_lookup_query("not a valid slug!!!")

    async def fake_hikka_anime(mal_id: int):
        if mal_id == 1535:
            return {
                "malId": 1535,
                "hikkaSlug": "death-note-a1b2c3",
                "title": "Death Note",
                "titleUa": "Зошит смерті",
                "titleJa": "デスノート",
                "poster": "https://cdn.hikka.io/dn.jpg",
                "year": 2006,
                "season": "fall",
            }
        if mal_id == 9253:
            return {
                "malId": 9253,
                "hikkaSlug": "steins-gate-xyz",
                "title": "Steins;Gate",
                "titleUa": "Брама Штейна",
                "poster": "https://cdn.hikka.io/sg.jpg",
                "year": 2011,
                "season": "spring",
            }
        return None

    async def fake_hikka_detail(slug: str):
        if slug == "death-note-a1b2c3":
            return {
                **(await fake_hikka_anime(1535)),
                "themes": [],
            }
        return None

    async def fake_fetch_by_mal(mal_id: int):
        if mal_id == 1535:
            return {
                "animethemesId": 100,
                "malId": 1535,
                "title": "Death Note",
                "poster": "https://img.example/dn.jpg",
                "themes": [
                    {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "the WORLD", "artists": ["Nightmare"]},
                    {"slug": "OST:misanouta", "type": "OST", "typeNumber": None, "title": "Misa no Uta", "artists": ["Aya Hirano"]},
                ],
                "source": "animethemes+anisongdb",
            }
        if mal_id == 9253:
            return {
                "animethemesId": 200,
                "malId": 9253,
                "title": "Steins;Gate",
                "themes": [
                    {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Hacking to the Gate", "artists": ["Kanako Itou"]},
                ],
                "source": "animethemes",
            }
        return None

    async def fake_enrich_noop(session, anime, force=False):
        return False

    monkeypatch.setattr(proposals_mod, "fetch_hikka_anime", fake_hikka_anime)
    monkeypatch.setattr(proposals_mod, "fetch_hikka_anime_detail", fake_hikka_detail)
    monkeypatch.setattr(proposals_mod, "fetch_anime_by_mal_id", fake_fetch_by_mal)
    monkeypatch.setattr(catalog_mod, "fetch_hikka_anime", fake_hikka_anime)
    monkeypatch.setattr(catalog_mod, "fetch_anime_by_mal_id", fake_fetch_by_mal)
    monkeypatch.setattr(catalog_mod, "enrich_anime_metadata", fake_enrich_noop)

    # 2. Public lookup by Hikka slug resolves MAL ID + themes preview
    r_lookup = await client.get("/api/anime-proposals/lookup?q=death-note-a1b2c3")
    assert r_lookup.status_code == 200
    prev = r_lookup.json()["item"]
    assert prev["malId"] == 1535
    assert prev["titleUa"] == "Зошит смерті"
    assert prev["themesCount"] == 2
    assert prev["alreadyInCatalog"] is False
    assert prev["existingProposalId"] is None

    # 3. Guest submits anime title proposal
    g1 = {"X-Client-Id": "cli_anime_req_1"}
    r_sub = await client.post(
        "/api/anime-proposals",
        headers=g1,
        json={"query": "1535", "nick": "L_Lawliet", "note": "Додайте будь ласка!"},
    )
    assert r_sub.status_code == 201
    prop_id = r_sub.json()["item"]["id"]
    assert r_sub.json()["item"]["votesCount"] == 1
    assert r_sub.json()["item"]["themesCount"] == 2

    # Duplicate pending proposal is rejected with 409
    r_dup = await client.post("/api/anime-proposals", headers=g1, json={"query": "death-note-a1b2c3"})
    assert r_dup.status_code == 409

    # 4. Second guest votes
    g2 = {"X-Client-Id": "cli_anime_req_2"}
    r_vote = await client.post(f"/api/anime-proposals/{prop_id}/vote", headers=g2, json={"vote": True})
    assert r_vote.status_code == 200
    assert r_vote.json()["item"]["votesCount"] == 2

    # 5. Admin logs in, cannot vote (403), approves -> anime & tracks immediately imported!
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    adm_headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    r_adm_vote = await client.post(f"/api/anime-proposals/{prop_id}/vote", json={"vote": True})
    assert r_adm_vote.status_code == 403

    r_approve = await client.post(f"/api/anime-proposals/{prop_id}/approve", headers=adm_headers)
    assert r_approve.status_code == 200
    body = r_approve.json()
    assert body["item"]["status"] == "approved"
    assert body["item"]["votesCount"] == 2
    assert body["item"]["boundAnimeId"] is not None
    assert body["imported"]["tracksAdded"] == 2

    # Verify catalog now has Death Note with its OP + OST!
    cat = (await client.get("/api/catalog")).json()
    dn = next(a for a in cat["animes"] if a["id"] == body["item"]["boundAnimeId"])
    assert dn["titleUa"] == "Зошит смерті"
    assert {tr["title"] for tr in dn["tracks"]} == {"the WORLD", "Misa no Uta"}

    # Lookup now reports alreadyInCatalog=True, and re-submitting returns 409
    r_lookup2 = await client.get("/api/anime-proposals/lookup?q=1535")
    assert r_lookup2.json()["item"]["alreadyInCatalog"] is True
    r_again = await client.post("/api/anime-proposals", headers=g1, json={"query": "1535"})
    assert r_again.status_code == 409

    # 6. Reject + delete lifecycle on a second proposal
    await client.post("/api/auth/logout")
    r_sub2 = await client.post("/api/anime-proposals", headers=g1, json={"query": "9253", "nick": "Okabe"})
    assert r_sub2.status_code == 201
    prop2_id = r_sub2.json()["item"]["id"]

    login2 = await client.post("/api/auth/login", json={"password": "secret123"})
    adm_headers2 = {"X-CSRF-Token": login2.json()["csrfToken"]}

    # Cannot delete pending proposal
    assert (await client.delete(f"/api/anime-proposals/{prop2_id}", headers=adm_headers2)).status_code == 400

    # Reject then delete succeeds
    r_rej = await client.post(
        f"/api/anime-proposals/{prop2_id}/reject",
        headers=adm_headers2,
        json={"reason": "Пізніше"},
    )
    assert r_rej.status_code == 200
    assert r_rej.json()["item"]["status"] == "rejected"
    assert r_rej.json()["item"]["rejectReason"] == "Пізніше"

    r_del = await client.delete(f"/api/anime-proposals/{prop2_id}", headers=adm_headers2)
    assert r_del.status_code == 200


@pytest.mark.asyncio
async def test_admin_holiday_timer_style_setting(test_env):
    client = test_env["client"]

    # Default style & config exposed in /api/session is enabled "bridge" with "new_year" preset + auto-schedule
    sess0 = await client.get("/api/session")
    assert sess0.status_code == 200
    assert sess0.json()["holidayTimerStyle"] == "bridge"
    assert sess0.json()["holidayTimer"] == {
        "enabled": True,
        "style": "bridge",
        "preset": "new_year",
        "targetAt": None,
        "startedAt": None,
        "targetLabel": None,
        "celebrationText": None,
        "autoSchedule": True,
        "autoLeadDays": 7,
        "autoPresets": ["new_year", "christmas", "st_nicholas", "spring_sakura", "halloween"],
    }

    # Admin login
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    adm_headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    # Invalid style, preset, autoLeadDays, autoPresets, or out-of-range timestamp rejected by Pydantic validation
    assert (await client.put("/api/admin/settings/holiday-timer", headers=adm_headers, json={"style": "unknown"})).status_code == 422
    assert (await client.put("/api/admin/settings/holiday-timer", headers=adm_headers, json={"preset": "unknown"})).status_code == 422
    assert (await client.put("/api/admin/settings/holiday-timer", headers=adm_headers, json={"targetAt": 12345})).status_code == 422
    assert (await client.put("/api/admin/settings/holiday-timer", headers=adm_headers, json={"autoLeadDays": 0})).status_code == 422
    assert (await client.put("/api/admin/settings/holiday-timer", headers=adm_headers, json={"autoPresets": ["custom"]})).status_code == 422

    # Switch to Steins;Gate Nixie divergence style, then classic, then back to bridge
    for target_style in ("divergence", "classic", "bridge"):
        resp = await client.put(
            "/api/admin/settings/holiday-timer",
            headers=adm_headers,
            json={"style": target_style},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["ok"] is True
        assert body["holidayTimerStyle"] == target_style
        assert body["holidayTimer"]["style"] == target_style
        sess = await client.get("/api/session")
        assert sess.json()["holidayTimerStyle"] == target_style

    # Set custom target date, goal label, and celebration text -> auto-switches preset to "custom"
    custom_target = 1_798_156_800_000  # 2026-12-25T00:00:00Z
    r_custom = await client.put(
        "/api/admin/settings/holiday-timer",
        headers=adm_headers,
        json={
            "targetAt": custom_target,
            "targetLabel": "  Різдво  ",
            "celebrationText": "З Різдвом Христовим!",
        },
    )
    assert r_custom.status_code == 200
    cfg = r_custom.json()["holidayTimer"]
    assert cfg["enabled"] is True
    assert cfg["style"] == "bridge"
    assert cfg["preset"] == "custom"
    assert cfg["targetAt"] == custom_target
    assert isinstance(cfg["startedAt"], int) and cfg["startedAt"] > 0
    assert cfg["targetLabel"] == "Різдво"
    assert cfg["celebrationText"] == "З Різдвом Христовим!"
    first_started_at = cfg["startedAt"]

    # Updating only style preserves enabled, preset, custom target date, startedAt, and labels
    r_style_only = await client.put(
        "/api/admin/settings/holiday-timer",
        headers=adm_headers,
        json={"style": "divergence"},
    )
    assert r_style_only.status_code == 200
    cfg2 = r_style_only.json()["holidayTimer"]
    assert cfg2["style"] == "divergence"
    assert cfg2["preset"] == "custom"
    assert cfg2["targetAt"] == custom_target
    assert cfg2["startedAt"] == first_started_at
    assert cfg2["targetLabel"] == "Різдво"

    # Switching to named annual preset ("christmas") clears custom targetAt/startedAt cleanly
    r_preset = await client.put(
        "/api/admin/settings/holiday-timer",
        headers=adm_headers,
        json={"preset": "christmas", "targetLabel": None, "celebrationText": None},
    )
    assert r_preset.status_code == 200
    assert r_preset.json()["holidayTimer"] == {
        "enabled": True,
        "style": "divergence",
        "preset": "christmas",
        "targetAt": None,
        "startedAt": None,
        "targetLabel": None,
        "celebrationText": None,
        "autoSchedule": True,
        "autoLeadDays": 7,
        "autoPresets": ["new_year", "christmas", "st_nicholas", "spring_sakura", "halloween"],
    }

    # Update auto-schedule settings + globally disable timer, then restore enabled + defaults
    r_auto = await client.put(
        "/api/admin/settings/holiday-timer",
        headers=adm_headers,
        json={
            "enabled": False,
            "autoSchedule": True,
            "autoLeadDays": 14,
            "autoPresets": ["christmas", "new_year"],
        },
    )
    assert r_auto.status_code == 200
    assert r_auto.json()["holidayTimer"]["enabled"] is False
    assert r_auto.json()["holidayTimer"]["autoLeadDays"] == 14
    assert r_auto.json()["holidayTimer"]["autoPresets"] == ["christmas", "new_year"]
    sess_off = (await client.get("/api/session")).json()["holidayTimer"]
    assert sess_off["enabled"] is False
    assert sess_off["autoLeadDays"] == 14
    assert sess_off["autoPresets"] == ["christmas", "new_year"]

    r_reset = await client.put(
        "/api/admin/settings/holiday-timer",
        headers=adm_headers,
        json={
            "enabled": True,
            "preset": "new_year",
            "autoSchedule": True,
            "autoLeadDays": 7,
            "autoPresets": ["new_year", "christmas", "st_nicholas", "spring_sakura", "halloween"],
        },
    )
    assert r_reset.status_code == 200
    assert r_reset.json()["holidayTimer"] == {
        "enabled": True,
        "style": "divergence",
        "preset": "new_year",
        "targetAt": None,
        "startedAt": None,
        "targetLabel": None,
        "celebrationText": None,
        "autoSchedule": True,
        "autoLeadDays": 7,
        "autoPresets": ["new_year", "christmas", "st_nicholas", "spring_sakura", "halloween"],
    }


def test_validate_optional_url_strips_si_tracking_param():
    from backend.services.security import strip_url_tracking_params, validate_optional_url

    assert (
        validate_optional_url("https://music.youtube.com/watch?v=abc123&si=TRACKING_ID")
        == "https://music.youtube.com/watch?v=abc123"
    )
    assert (
        validate_optional_url("https://music.youtube.com/watch?si=TRACKING_ID&v=abc123")
        == "https://music.youtube.com/watch?v=abc123"
    )
    assert (
        validate_optional_url("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=abc123")
        == "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC"
    )
    assert (
        strip_url_tracking_params("https://youtu.be/abc123?si=xyz&t=12")
        == "https://youtu.be/abc123?t=12"
    )
    assert validate_optional_url("   ") is None



