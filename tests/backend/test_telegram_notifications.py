"""Tests for Telegram account linking, bot command handling, and per-channel notification prefs."""

from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import select

from backend.config import settings
from backend.db.models import User, utcnow
from backend.services.telegram import (
    format_telegram_notification_html,
    normalize_notification_prefs,
    process_telegram_update,
    reset_bot_username_cache,
    should_send_telegram_notification,
)


async def _register(client, username: str, password: str = "pass12345"):
    resp = await client.post("/api/auth/register", json={"username": username, "password": password})
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_normalize_notification_prefs_defaults_and_legacy():
    defaults = normalize_notification_prefs(None)
    assert defaults["localEnabled"] is True
    assert defaults["telegramEnabled"] is True
    assert defaults["channels"]["order_playing"] == {"local": True, "browser": True, "telegram": True}

    legacy = normalize_notification_prefs({"order_next": False, "follow": True})
    assert legacy["channels"]["order_next"] == {"local": False, "browser": False, "telegram": False}
    assert legacy["channels"]["follow"] == {"local": True, "browser": True, "telegram": True}
    assert legacy["channels"]["order_playing"] == {"local": True, "browser": True, "telegram": True}

    custom = normalize_notification_prefs(
        {
            "localEnabled": False,
            "telegramEnabled": True,
            "channels": {
                "dedication": {"local": False, "browser": True, "telegram": False},
            },
        }
    )
    assert custom["localEnabled"] is False
    assert custom["channels"]["dedication"] == {"local": False, "browser": True, "telegram": False}


def test_format_telegram_notification_html_escapes_and_links(monkeypatch):
    monkeypatch.setattr(settings, "callback_url", "https://sakuradio.example")
    html_text = format_telegram_notification_html(
        {
            "kind": "chat_mention",
            "title": "<Admin> згадав тебе",
            "body": "Привіт & як справи?",
            "link": "/chat",
        }
    )
    assert "&lt;Admin&gt;" in html_text
    assert "Привіт &amp; як справи?" in html_text
    assert 'href="https://sakuradio.example/chat"' in html_text


@pytest.mark.asyncio
async def test_telegram_link_flow_and_prefs(test_env, monkeypatch):
    client = test_env["client"]
    session_maker = test_env["session_factory"]

    monkeypatch.setattr(settings, "telegram_bot_token", "123456:TEST_TOKEN")
    monkeypatch.setattr(settings, "telegram_bot_username", "SakuraDioTestBot")
    monkeypatch.setattr(settings, "telegram_notifications_enabled", True)
    reset_bot_username_cache()

    reg = await _register(client, "TgListener")
    csrf = reg["csrfToken"]
    headers = {"X-CSRF-Token": csrf}

    # /api/session exposes bot availability
    sess = (await client.get("/api/session")).json()
    assert sess["telegramBotEnabled"] is True
    assert sess["telegramBotUsername"] == "SakuraDioTestBot"
    assert sess["user"]["hasTelegram"] is False

    # Create deep-link token
    link_resp = await client.post("/api/me/telegram/link", headers=headers)
    assert link_resp.status_code == 200, link_resp.text
    link_data = link_resp.json()
    assert link_data["botUsername"] == "SakuraDioTestBot"
    assert link_data["linkUrl"].startswith("https://t.me/SakuraDioTestBot?start=link_")
    start_cmd = link_data["startCommand"]

    # Group chat link attempt is rejected
    async with session_maker() as session:
        grp_event = await process_telegram_update(
            session,
            {
                "message": {
                    "chat": {"id": -100999, "type": "group"},
                    "from": {"username": "tguser"},
                    "text": start_cmd,
                }
            },
            send_reply=False,
        )
        assert grp_event is None

    # Private chat link succeeds
    async with session_maker() as session:
        evt = await process_telegram_update(
            session,
            {
                "message": {
                    "chat": {"id": 555001, "type": "private"},
                    "from": {"username": "sakura_fan"},
                    "text": start_cmd,
                }
            },
            send_reply=False,
        )
        assert evt is not None
        assert evt["action"] == "linked"
        assert evt["hasTelegram"] is True
        assert evt["telegramUsername"] == "sakura_fan"

    # Token cannot be reused
    async with session_maker() as session:
        reuse = await process_telegram_update(
            session,
            {
                "message": {
                    "chat": {"id": 555002, "type": "private"},
                    "from": {"username": "other_fan"},
                    "text": start_cmd,
                }
            },
            send_reply=False,
        )
        assert reuse is None

    # Per-channel notification preferences persist and govern Telegram delivery
    upd = await client.put(
        "/api/me/notifications/prefs",
        headers=headers,
        json={
            "telegramEnabled": True,
            "channels": {
                "order_next": {"local": True, "browser": True, "telegram": False},
                "dedication": {"local": False, "browser": False, "telegram": True},
            },
        },
    )
    assert upd.status_code == 200, upd.text
    prefs = upd.json()["prefs"]
    assert prefs["channels"]["order_next"] == {"local": True, "browser": True, "telegram": False}
    assert prefs["channels"]["dedication"] == {"local": False, "browser": False, "telegram": True}

    async with session_maker() as session:
        user = (await session.execute(select(User).where(User.username == "TgListener"))).scalar_one()
        assert should_send_telegram_notification(user, "order_next") is False
        assert should_send_telegram_notification(user, "dedication") is True
        assert should_send_telegram_notification(user, "order_playing") is True

    # Master Telegram switch off blocks all kinds
    await client.put("/api/me/notifications/prefs", headers=headers, json={"telegramEnabled": False})
    async with session_maker() as session:
        user = (await session.execute(select(User).where(User.username == "TgListener"))).scalar_one()
        assert should_send_telegram_notification(user, "dedication") is False

    # Re-enable and verify another user cannot claim same Telegram chat_id
    other_reg = await _register(client, "OtherUser")
    other_link = (await client.post("/api/me/telegram/link", headers={"X-CSRF-Token": other_reg["csrfToken"]})).json()
    async with session_maker() as session:
        conflict = await process_telegram_update(
            session,
            {
                "message": {
                    "chat": {"id": 555001, "type": "private"},
                    "from": {"username": "sakura_fan"},
                    "text": other_link["startCommand"],
                }
            },
            send_reply=False,
        )
        assert conflict is None

    # /unlink command detaches the linked account
    async with session_maker() as session:
        unlinked = await process_telegram_update(
            session,
            {
                "message": {
                    "chat": {"id": 555001, "type": "private"},
                    "from": {"username": "sakura_fan"},
                    "text": "/unlink",
                }
            },
            send_reply=False,
        )
        assert unlinked is not None
        assert unlinked["action"] == "unlinked"
        assert unlinked["hasTelegram"] is False

    # Expired token is rejected
    async with session_maker() as session:
        u = (await session.execute(select(User).where(User.username == "OtherUser"))).scalar_one()
        u.telegram_link_expires_at = utcnow() - timedelta(minutes=1)
        await session.commit()
        expired = await process_telegram_update(
            session,
            {
                "message": {
                    "chat": {"id": 555001, "type": "private"},
                    "from": {"username": "sakura_fan"},
                    "text": other_link["startCommand"],
                }
            },
            send_reply=False,
        )
        assert expired is None
