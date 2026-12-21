"""Tests for admin log buffer, secret redaction, Telegram error alert cooldown, and media DB session release."""

from __future__ import annotations

import logging

import pytest

from backend.config import settings
from backend.db.models import Anime, Track
from backend.services.logs import LogService, _format_telegram_alert, log_service, redact_secrets


def test_redact_secrets_strips_tokens_and_passwords():
    raw = (
        "POST https://api.telegram.org/bot123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ1234/sendMessage "
        "Authorization: Bearer super_secret_jwt password=my_pass token=tok_abc"
    )
    redacted = redact_secrets(raw)
    assert "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234" not in redacted
    assert "super_secret_jwt" not in redacted
    assert "my_pass" not in redacted
    assert "tok_abc" not in redacted
    assert "bot123456:***" in redacted


def test_log_service_query_filter_and_export():
    svc = LogService(max_entries=100)
    svc.record(level="INFO", logger_name="sakuradio", message="Started OK", notify_telegram=False)
    svc.record(level="WARNING", logger_name="backend.radio", message="Retry scheduled", notify_telegram=False)
    svc.record(
        level="ERROR",
        logger_name="backend.media",
        message="QueuePool limit reached",
        traceback_text="Traceback (most recent call last):\n  TimeoutError",
        notify_telegram=False,
    )

    all_res = svc.query(level="ALL")
    assert all_res["stats"]["total"] == 3
    assert all_res["stats"]["counts"]["ERROR"] == 1
    assert all_res["stats"]["counts"]["WARNING"] == 1
    assert all_res["items"][0]["level"] == "ERROR"  # newest first

    err_res = svc.query(level="ERRORS")
    assert err_res["matched"] == 1
    assert "QueuePool" in err_res["items"][0]["message"]

    q_res = svc.query(q="retry")
    assert q_res["matched"] == 1
    assert q_res["items"][0]["level"] == "WARNING"

    exported = svc.export_text(level="ERRORS")
    assert "QueuePool limit reached" in exported
    assert "TimeoutError" in exported

    alert_text = _format_telegram_alert(err_res["items"][0], suppressed_count=4)
    assert "ERROR" in alert_text
    assert "Повторів приховано: 4" in alert_text
    assert "TimeoutError" in alert_text


@pytest.mark.asyncio
async def test_log_service_telegram_cooldown_and_delivery(monkeypatch):
    svc = LogService(max_entries=100)
    monkeypatch.setattr(settings, "error_telegram_enabled", True)
    monkeypatch.setattr(settings, "error_telegram_bot_token", "123:TESTTOKEN1234567890")
    monkeypatch.setattr(settings, "error_telegram_chat_id", "-100123456")
    monkeypatch.setattr(settings, "error_telegram_min_level", "ERROR")
    monkeypatch.setattr(settings, "error_telegram_cooldown_seconds", 60)

    sent_messages: list[str] = []

    async def fake_send(text: str):
        sent_messages.append(text)
        return True, None

    monkeypatch.setattr(svc, "_send_telegram_text", fake_send)
    await svc.start_telegram_worker()
    try:
        svc.record(level="WARNING", logger_name="app", message="Ignored warning")
        svc.record(level="ERROR", logger_name="app", message="QueuePool timeout for 11111111-1111-1111-1111-111111111111")
        svc.record(level="ERROR", logger_name="app", message="QueuePool timeout for 22222222-2222-2222-2222-222222222222")
        svc.record(level="ERROR", logger_name="app", message="Different failure")
        await svc._tg_queue.join()
    finally:
        await svc.stop_telegram_worker()

    # Warning skipped, duplicate QueuePool error suppressed -> 2 alerts sent
    assert len(sent_messages) == 2
    st = svc.query()["stats"]["telegram"]
    assert st["sentCount"] == 2
    assert st["suppressedCount"] == 1


@pytest.mark.asyncio
async def test_admin_logs_endpoints_auth_and_actions(test_env, monkeypatch):
    client = test_env["client"]
    # Requires admin auth
    assert (await client.get("/api/admin/logs")).status_code == 401

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    log_service.clear()
    log_service.record(level="ERROR", logger_name="test.logs", message="Sample boom error", notify_telegram=False)

    r_list = await client.get("/api/admin/logs?level=ERRORS", headers=headers)
    assert r_list.status_code == 200
    payload = r_list.json()
    assert payload["ok"] is True
    assert payload["matched"] == 1
    assert payload["items"][0]["message"] == "Sample boom error"
    assert "system" in payload

    r_exp = await client.get("/api/admin/logs/export?level=ERRORS", headers=headers)
    assert r_exp.status_code == 200
    assert "Sample boom error" in r_exp.text
    assert "attachment" in r_exp.headers.get("content-disposition", "")

    async def fake_tg_test():
        return {"ok": True, "error": None}

    monkeypatch.setattr(log_service, "send_test_telegram", fake_tg_test)
    r_test = await client.post("/api/admin/logs/test-telegram", headers=headers)
    assert r_test.status_code == 200

    r_clr = await client.delete("/api/admin/logs", headers=headers)
    assert r_clr.status_code == 200
    after_clr = (await client.get("/api/admin/logs", headers=headers)).json()
    assert after_clr["stats"]["total"] == 0
    assert after_clr["stats"]["counts"]["ERROR"] == 0


@pytest.mark.asyncio
async def test_media_endpoint_closes_db_session_before_streaming(test_env, monkeypatch):
    import backend.routers.media as media_router
    from fastapi.responses import PlainTextResponse

    client = test_env["client"]
    sf = test_env["session_factory"]

    async with sf() as s:
        anime = Anime(title="Pool Test Anime")
        s.add(anime)
        await s.flush()
        tr = Track(
            anime_id=anime.id,
            title="Pool Test Track",
            type="OP",
            ytm_video_id="dQw4w9WgXcQ",
            ytm_status="resolved",
        )
        s.add(tr)
        await s.commit()
        tid = tr.id

    observed_in_tx: list[bool] = []
    orig_get_session = test_env["app"].dependency_overrides

    from backend.db.database import get_session

    captured_session = []

    async def spy_session():
        async with sf() as s:
            captured_session.append(s)
            yield s

    orig_override = orig_get_session[get_session]
    orig_get_session[get_session] = spy_session

    async def fake_proxy(request, video_id, *, kind="audio"):
        observed_in_tx.append(captured_session[-1].in_transaction())
        return PlainTextResponse("ok")

    monkeypatch.setattr(media_router, "_proxy_ytm_stream", fake_proxy)
    try:
        res = await client.get(f"/audio/track/{tid}")
        assert res.status_code == 200
        assert observed_in_tx == [False]
    finally:
        orig_get_session[get_session] = orig_override


def test_default_live_stream_disabled_in_env_example():
    from pathlib import Path

    env_ex = Path("C:/Bryan/Projects/SakuraDio/.env.example").read_text(encoding="utf-8")
    assert "LIVE_STREAM_ENABLED=false" in env_ex
    assert "ERROR_TELEGRAM_ENABLED=true" in env_ex


def test_benign_windows_proactor_reset_is_filtered():
    from backend.services.logs import AdminBufferLogHandler

    svc = LogService(max_entries=50)
    handler = AdminBufferLogHandler(svc)

    # Harmless WinError 10054 disconnect noise -> skipped
    benign = logging.LogRecord(
        name="asyncio",
        level=logging.ERROR,
        pathname="proactor_events.py",
        lineno=166,
        msg="Exception in callback _ProactorBasePipeTransport._call_connection_lost()",
        args=(),
        exc_info=(ConnectionResetError, ConnectionResetError("[WinError 10054]"), None),
    )
    handler.emit(benign)
    assert svc.query()["stats"]["total"] == 0

    # Real asyncio error -> still captured
    real_err = logging.LogRecord(
        name="asyncio",
        level=logging.ERROR,
        pathname="tasks.py",
        lineno=10,
        msg="Task exception was never retrieved",
        args=(),
        exc_info=(RuntimeError, RuntimeError("real failure"), None),
    )
    handler.emit(real_err)
    assert svc.query()["stats"]["total"] == 1


def test_playback_logs_toggle_hides_routine_info_only():
    svc = LogService(max_entries=50)
    svc.record(level="INFO", logger_name="backend.services.radio", message="Now playing: MAGIC — Rina Aiuchi", notify_telegram=False)
    svc.record(level="INFO", logger_name="backend.services.ytm", message="YTM strict match accepted abc123 ('MAGIC')", notify_telegram=False)
    svc.record(level="INFO", logger_name="backend.services.radio", message="Auto-resolved YTM for track 123", notify_telegram=False)
    svc.record(level="WARNING", logger_name="backend.services.radio", message="Now playing: warning test", notify_telegram=False)
    svc.record(level="INFO", logger_name="sakuradio", message="Started OK", notify_telegram=False)

    shown = svc.query(include_playback=True)
    assert shown["matched"] == 5
    assert shown["stats"]["hiddenPlayback"] == 0

    hidden = svc.query(include_playback=False)
    assert hidden["stats"]["total"] == 5  # still logged in buffer
    assert hidden["matched"] == 2  # warning + non-playback INFO remain visible
    assert hidden["stats"]["hiddenPlayback"] == 3
