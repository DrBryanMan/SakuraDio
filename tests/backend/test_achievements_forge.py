"""Tests for Admin Achievements Forge: CRUD, 5-tier validation, SVG sanitization, and manual grant."""

from __future__ import annotations

import pytest


@pytest.mark.asyncio
async def test_achievements_forge_crud_and_svg_upload(test_env):
    client = test_env["client"]
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    # 1. Initial list returns registry & empty items
    res = await client.get("/api/admin/achievements", headers=headers)
    assert res.status_code == 200
    data = res.json()
    assert data["items"] == []
    assert len(data["metrics"]) >= 15
    assert len(data["customHandlers"]) >= 8

    # 2. Upload SVG with XSS payload -> sanitizer strips <script> and onclick
    dirty_svg = (
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" onclick="alert(1)">'
        b"<script>alert('xss')</script>"
        b'<circle cx="32" cy="32" r="20" fill="#f43f5e" onmouseover="evil()"/>'
        b"</svg>"
    )
    up = await client.post(
        "/api/admin/achievements/upload-svg",
        headers=headers,
        files={"file": ("ruby.svg", dirty_svg, "image/svg+xml")},
    )
    assert up.status_code == 200
    icon_url = up.json()["icon"]
    assert icon_url.startswith("/media/")

    # Serve sanitized SVG and verify CSP header + stripped script/event handlers
    served = await client.get(icon_url)
    assert served.status_code == 200
    assert "sandbox" in served.headers.get("content-security-policy", "")
    assert b"<script" not in served.content.lower()
    assert b"onclick" not in served.content.lower()
    assert b"onmouseover" not in served.content.lower()
    assert b"<circle" in served.content

    # Reject SVG with DOCTYPE / ENTITY (XXE)
    xxe_svg = b'<!DOCTYPE svg [<!ENTITY xxe "boom">]><svg xmlns="http://www.w3.org/2000/svg"></svg>'
    bad_up = await client.post(
        "/api/admin/achievements/upload-svg",
        headers=headers,
        files={"file": ("bad.svg", xxe_svg, "image/svg+xml")},
    )
    assert bad_up.status_code == 400

    # 3. Create 5-tier achievement (Bronze -> Silver -> Gold -> Ruby -> Diamond)
    payload = {
        "id": "voice_of_air",
        "title": "Голос етеру",
        "description": "Замовлення прозвучали в етері.",
        "category": "radio",
        "icon": icon_url,
        "rarity": "epic",
        "isSecret": False,
        "status": "published",
        "sortOrder": 10,
        "triggerMode": "metric",
        "metricKey": "orders_played",
        "params": {},
        "tiers": [
            {"target": 5, "rewardPetals": 1, "label": "Бронза"},
            {"target": 25, "rewardPetals": 2, "label": "Срібло"},
            {"target": 100, "rewardPetals": 4, "label": "Золото"},
            {"target": 300, "rewardPetals": 6, "label": "Рубін"},
            {"target": 1000, "rewardPetals": 10, "label": "Алмаз"},
        ],
    }
    created = await client.post("/api/admin/achievements", headers=headers, json=payload)
    assert created.status_code == 201
    item = created.json()["item"]
    assert item["id"] == "voice_of_air"
    assert len(item["tiers"]) == 5
    assert item["icon"] == icon_url

    # Duplicate slug -> 409
    dup = await client.post("/api/admin/achievements", headers=headers, json=payload)
    assert dup.status_code == 409

    # Non-monotonic tier targets -> 400
    bad_tiers = dict(payload, id="bad_tiers", tiers=[{"target": 10, "rewardPetals": 1}, {"target": 5, "rewardPetals": 2}])
    bad_res = await client.post("/api/admin/achievements", headers=headers, json=bad_tiers)
    assert bad_res.status_code == 400

    # 4. Update achievement
    updated = await client.put(
        "/api/admin/achievements/voice_of_air",
        headers=headers,
        json=dict(payload, title="Голос етеру v2", rarity="legendary"),
    )
    assert updated.status_code == 200
    assert updated.json()["item"]["title"] == "Голос етеру v2"
    assert updated.json()["item"]["rarity"] == "legendary"

    # 5. Delete achievement
    deleted = await client.delete("/api/admin/achievements/voice_of_air", headers=headers)
    assert deleted.status_code == 200
    after = await client.get("/api/admin/achievements", headers=headers)
    assert after.json()["items"] == []


@pytest.mark.asyncio
async def test_manual_achievement_grant_awards_petals_idempotently(test_env):
    client = test_env["client"]

    # Register a user
    reg = await client.post("/api/auth/register", json={"username": "RubyTester", "password": "password123"})
    assert reg.status_code == 201
    user_id = reg.json()["user"]["id"]

    # Log in as admin
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    # Create manual achievement with 2 tiers (1 + 2 = 3 petals total)
    res = await client.post(
        "/api/admin/achievements",
        headers=headers,
        json={
            "id": "beta_pioneer",
            "title": "Першопроходець",
            "category": "events",
            "rarity": "legendary",
            "status": "published",
            "triggerMode": "manual",
            "tiers": [
                {"target": 1, "rewardPetals": 2, "label": "Бронза"},
                {"target": 2, "rewardPetals": 3, "label": "Срібло"},
            ],
        },
    )
    assert res.status_code == 201

    # Grant tier 1 -> +2 petals
    g1 = await client.post(
        "/api/admin/achievements/beta_pioneer/grant",
        headers=headers,
        json={"userId": user_id, "tier": 1},
    )
    assert g1.status_code == 200
    assert g1.json()["petalsAwarded"] == 2

    # Grant tier 1 again -> idempotent (+0 petals)
    g1_again = await client.post(
        "/api/admin/achievements/beta_pioneer/grant",
        headers=headers,
        json={"userId": user_id, "tier": 1},
    )
    assert g1_again.status_code == 200
    assert g1_again.json()["petalsAwarded"] == 0

    # Upgrade to tier 2 -> +3 petals
    g2 = await client.post(
        "/api/admin/achievements/beta_pioneer/grant",
        headers=headers,
        json={"userId": user_id, "tier": 2},
    )
    assert g2.status_code == 200
    assert g2.json()["petalsAwarded"] == 3
    assert g2.json()["unlockedTier"] == 2
