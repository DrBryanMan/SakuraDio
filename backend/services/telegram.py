"""Telegram bot account linking, command handling, and personal notification delivery."""

from __future__ import annotations

import asyncio
import html
import json
import logging
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.config import settings
from backend.db.database import async_session_factory
from backend.db.models import User, utcnow
from backend.services.notifications import VALID_NOTIFICATION_KINDS

logger = logging.getLogger(__name__)

TELEGRAM_LINK_TTL_SECONDS = 15 * 60
_TELEGRAM_MAX_LEN = 3800
_TELEGRAM_QUEUE_SIZE = 200
_LINK_PREFIX = "link_"

NOTIFICATION_KIND_EMOJI: dict[str, str] = {
    "discovery": "🌱",
    "order_playing": "🎵",
    "order_next": "⏳",
    "dedication": "💌",
    "follow": "👤",
    "wall_post": "💬",
    "chat_mention": "@",
    "achievement": "🏆",
    "system": "🔔",
}

NOTIFICATION_CHANNELS: tuple[str, ...] = ("local", "browser", "telegram")
ORDERED_NOTIFICATION_KINDS: tuple[str, ...] = (
    "discovery",
    "order_playing",
    "order_next",
    "dedication",
    "chat_mention",
    "follow",
    "wall_post",
    "achievement",
    "system",
)


def _dt_to_ms(dt: datetime | None) -> int | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


def _ensure_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def is_telegram_bot_configured() -> bool:
    return bool(settings.effective_telegram_bot_token)


def default_notification_prefs() -> dict[str, Any]:
    return {
        "localEnabled": True,
        "telegramEnabled": True,
        "channels": {
            kind: {"local": True, "browser": True, "telegram": True}
            for kind in ORDERED_NOTIFICATION_KINDS
        },
    }


def normalize_notification_prefs(raw: dict[str, Any] | str | None) -> dict[str, Any]:
    """Normalize notification preference payload (supports legacy flat kind->bool format)."""
    src: dict[str, Any] = {}
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                src = parsed
        except (TypeError, ValueError):
            src = {}
    elif isinstance(raw, dict):
        src = raw

    raw_channels = src.get("channels") if isinstance(src.get("channels"), dict) else None
    channels: dict[str, dict[str, bool]] = {}
    for kind in ORDERED_NOTIFICATION_KINDS:
        if raw_channels is not None and isinstance(raw_channels.get(kind), dict):
            entry = raw_channels[kind]
            channels[kind] = {
                ch: entry.get(ch) is not False
                for ch in NOTIFICATION_CHANNELS
            }
        elif kind in src and isinstance(src[kind], bool):
            # Legacy flat mapping compatibility
            val = bool(src[kind])
            channels[kind] = {ch: val for ch in NOTIFICATION_CHANNELS}
        else:
            channels[kind] = {ch: True for ch in NOTIFICATION_CHANNELS}

    return {
        "localEnabled": src.get("localEnabled") is not False,
        "telegramEnabled": src.get("telegramEnabled") is not False,
        "channels": channels,
    }


def parse_user_notification_prefs(user: User) -> dict[str, Any]:
    return normalize_notification_prefs(user.notification_prefs_json)


def serialize_telegram_status(user: User) -> dict[str, Any]:
    return {
        "hasTelegram": bool(user.telegram_chat_id),
        "telegramUsername": user.telegram_username,
        "telegramLinkedAt": _dt_to_ms(user.telegram_linked_at),
    }


def should_send_telegram_notification(user: User | None, kind: str) -> bool:
    if not settings.telegram_notifications_enabled or not is_telegram_bot_configured():
        return False
    if user is None or not user.telegram_chat_id:
        return False
    prefs = parse_user_notification_prefs(user)
    if not prefs.get("telegramEnabled", True):
        return False
    clean_kind = kind if kind in VALID_NOTIFICATION_KINDS else "system"
    kind_cfg = prefs.get("channels", {}).get(clean_kind) or {}
    return kind_cfg.get("telegram", True) is not False


def format_telegram_notification_html(notif: dict[str, Any]) -> str:
    kind = str(notif.get("kind") or "system")
    emoji = NOTIFICATION_KIND_EMOJI.get(kind, "🔔")
    title = html.escape(str(notif.get("title") or "Сповіщення sakuradio.").strip())
    body = html.escape(str(notif.get("body") or "").strip())

    lines = [f"{emoji} <b>{title}</b>"]
    if body:
        lines.append(body)

    rel_link = str(notif.get("link") or "").strip()
    base_url = (settings.callback_url or settings.public_app_url or "").rstrip("/")
    if base_url and rel_link.startswith("/"):
        safe_url = html.escape(f"{base_url}{rel_link}", quote=True)
        lines.append(f'<a href="{safe_url}">Відкрити в sakuradio.</a>')

    text = "\n".join(lines)
    if len(text) > _TELEGRAM_MAX_LEN:
        text = text[: _TELEGRAM_MAX_LEN - 1] + "…"
    return text


_cached_bot_username: str | None = None
_cached_bot_token_sig: str | None = None


def get_cached_bot_username() -> str | None:
    if settings.telegram_bot_username:
        return settings.telegram_bot_username
    token = settings.effective_telegram_bot_token
    if token and _cached_bot_token_sig == token and _cached_bot_username:
        return _cached_bot_username
    return None


def reset_bot_username_cache() -> None:
    global _cached_bot_username, _cached_bot_token_sig
    _cached_bot_username = None
    _cached_bot_token_sig = None


_shared_telegram_client: httpx.AsyncClient | None = None


def _get_shared_telegram_client() -> httpx.AsyncClient:
    global _shared_telegram_client
    if _shared_telegram_client is None or _shared_telegram_client.is_closed:
        _shared_telegram_client = httpx.AsyncClient(
            timeout=httpx.Timeout(connect=10.0, read=15.0, write=15.0, pool=10.0),
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        )
    return _shared_telegram_client


async def close_telegram_http_client() -> None:
    global _shared_telegram_client
    if _shared_telegram_client is not None and not _shared_telegram_client.is_closed:
        await _shared_telegram_client.aclose()
    _shared_telegram_client = None


async def _telegram_api_call(
    method: str,
    *,
    json_body: dict[str, Any] | None = None,
    params: dict[str, Any] | None = None,
    timeout: float = 12.0,
    client: httpx.AsyncClient | None = None,
) -> tuple[bool, dict[str, Any] | None, int | None, str | None]:
    token = settings.effective_telegram_bot_token
    if not token:
        return False, None, None, "Telegram-бота не налаштовано на сервері"
    url = f"https://api.telegram.org/bot{token}/{method}"

    async def _do(http_client: httpx.AsyncClient) -> httpx.Response:
        if json_body is not None:
            return await http_client.post(url, json=json_body, timeout=timeout)
        return await http_client.get(url, params=params, timeout=timeout)

    try:
        http_client = client if client is not None else _get_shared_telegram_client()
        resp = await _do(http_client)
        data: dict[str, Any] | None = None
        try:
            parsed = resp.json()
            if isinstance(parsed, dict):
                data = parsed
        except Exception:
            data = None
        if resp.status_code == 200 and data and data.get("ok"):
            return True, data, resp.status_code, None
        desc = str((data or {}).get("description") or f"HTTP {resp.status_code}")
        return False, data, resp.status_code, desc
    except Exception as exc:
        return False, None, None, str(exc)


async def resolve_bot_username(*, force: bool = False) -> str | None:
    global _cached_bot_username, _cached_bot_token_sig
    if settings.telegram_bot_username:
        return settings.telegram_bot_username
    token = settings.effective_telegram_bot_token
    if not token:
        return None
    if not force and _cached_bot_token_sig == token and _cached_bot_username:
        return _cached_bot_username
    ok, data, _status, err = await _telegram_api_call("getMe", timeout=10.0)
    if ok and data:
        uname = str((data.get("result") or {}).get("username") or "").strip().lstrip("@")
        if uname:
            _cached_bot_username = uname
            _cached_bot_token_sig = token
            return uname
    if err:
        logger.warning("Failed to resolve Telegram bot username via getMe: %s", err)
    return None


async def send_telegram_message(
    chat_id: str,
    text: str,
    *,
    parse_mode: str | None = "HTML",
    disable_web_page_preview: bool = True,
    client: httpx.AsyncClient | None = None,
) -> tuple[bool, int | None, str | None]:
    payload: dict[str, Any] = {
        "chat_id": str(chat_id),
        "text": str(text)[:_TELEGRAM_MAX_LEN],
        "disable_web_page_preview": bool(disable_web_page_preview),
    }
    if parse_mode:
        payload["parse_mode"] = parse_mode
    ok, _data, status_code, err = await _telegram_api_call(
        "sendMessage", json_body=payload, timeout=12.0, client=client
    )
    return ok, status_code, err


async def create_telegram_link_session(session: AsyncSession, user: User) -> dict[str, Any]:
    """Generate a one-time deep-link token for attaching a Telegram account to `user`."""
    token = secrets.token_urlsafe(18)
    expires_at = utcnow() + timedelta(seconds=TELEGRAM_LINK_TTL_SECONDS)
    user.telegram_link_token = token
    user.telegram_link_expires_at = expires_at
    await session.flush()

    bot_username = await resolve_bot_username()
    start_param = f"{_LINK_PREFIX}{token}"
    link_url = f"https://t.me/{bot_username}?start={start_param}" if bot_username else None
    return {
        "botUsername": bot_username,
        "linkUrl": link_url,
        "startCommand": f"/start {start_param}",
        "expiresAt": _dt_to_ms(expires_at),
    }


async def unlink_telegram_account(session: AsyncSession, user: User) -> None:
    user.telegram_chat_id = None
    user.telegram_username = None
    user.telegram_linked_at = None
    user.telegram_link_token = None
    user.telegram_link_expires_at = None
    await session.flush()


async def send_test_telegram_notification(user: User) -> tuple[bool, str | None]:
    if not user.telegram_chat_id:
        return False, "Telegram не прив'язано до цього профілю"
    if not is_telegram_bot_configured():
        return False, "Telegram-бота не налаштовано на сервері"
    text = format_telegram_notification_html(
        {
            "kind": "system",
            "title": "sakuradio. — Тестове сповіщення",
            "body": f"Привіт, {user.username}! Якщо ти бачиш це повідомлення, сповіщення у Telegram працюють.",
            "link": "/settings#settings-app",
        }
    )
    ok, _status, err = await send_telegram_message(user.telegram_chat_id, text)
    if not ok:
        return False, err or "Не вдалося надіслати повідомлення у Telegram"
    return True, None


async def process_telegram_update(
    session: AsyncSession,
    update: dict[str, Any],
    *,
    send_reply: bool = True,
) -> dict[str, Any] | None:
    """Process a single Telegram Bot API update (supports /start, /unlink, /status, /help)."""
    message = update.get("message")
    if not isinstance(message, dict):
        return None
    chat = message.get("chat")
    if not isinstance(chat, dict):
        return None
    chat_id_raw = chat.get("id")
    if chat_id_raw is None:
        return None
    chat_id = str(chat_id_raw).strip()
    chat_type = str(chat.get("type") or "").strip().lower()
    raw_text = str(message.get("text") or "").strip()
    if not raw_text.startswith("/"):
        return None

    parts = raw_text.split(maxsplit=1)
    cmd = parts[0].split("@", 1)[0].lower()
    arg = parts[1].strip() if len(parts) > 1 else ""

    from_user = message.get("from") if isinstance(message.get("from"), dict) else {}
    tg_username = str(from_user.get("username") or chat.get("username") or "").strip().lstrip("@")[:64] or None

    async def reply(text: str) -> None:
        if send_reply:
            await send_telegram_message(chat_id, text)

    if cmd == "/start" and arg.startswith(_LINK_PREFIX):
        if chat_type != "private":
            await reply("Щоб прив'язати акаунт sakuradio. — напиши мені в особисті повідомлення.")
            return None
        token = arg[len(_LINK_PREFIX) :].strip()
        if not token:
            await reply("Некоректне посилання прив'язки. Згенеруй нове в налаштуваннях sakuradio.")
            return None

        target = (
            await session.execute(select(User).where(User.telegram_link_token == token))
        ).scalar_one_or_none()
        now = utcnow()
        if target is None or target.telegram_link_expires_at is None or _ensure_utc(target.telegram_link_expires_at) <= now:
            await reply("Посилання прив'язки недійсне або застаріло. Згенеруй нове в налаштуваннях sakuradio.")
            return None

        existing_owner = (
            await session.execute(select(User).where(User.telegram_chat_id == chat_id))
        ).scalar_one_or_none()
        if existing_owner is not None and existing_owner.id != target.id:
            await reply(
                f"Цей Telegram вже прив'язано до іншого профілю sakuradio. ({html.escape(existing_owner.username)}). "
                "Спочатку відв'яжи його командою /unlink або в налаштуваннях сайту."
            )
            return None

        target.telegram_chat_id = chat_id
        target.telegram_username = tg_username
        target.telegram_linked_at = now
        target.telegram_link_token = None
        target.telegram_link_expires_at = None
        await session.commit()

        await reply(
            f"✅ Профіль sakuradio. <b>{html.escape(target.username)}</b> успішно прив'язано!\n\n"
            "Тепер ти отримуватимеш сюди вибрані сповіщення. "
            "Керувати типами сповіщень можна в налаштуваннях сайту.\n"
            "Команди: /status, /unlink, /help"
        )
        return {
            "action": "linked",
            "userId": target.id,
            **serialize_telegram_status(target),
        }

    if cmd == "/start":
        existing = (
            await session.execute(select(User).where(User.telegram_chat_id == chat_id))
        ).scalar_one_or_none()
        if existing is not None:
            await reply(
                f"🌸 Привіт! Цей Telegram прив'язано до профілю <b>{html.escape(existing.username)}</b>.\n"
                "Команди: /status — статус, /unlink — відв'язати."
            )
        else:
            await reply(
                "🌸 Привіт! Я бот сповіщень <b>sakuradio.</b>.\n"
                "Щоб отримувати сповіщення про замовлення, присвяти, згадки в чаті та підписки, "
                "відкрий <b>Налаштування → Сповіщення</b> на сайті та натисни «Прив'язати Telegram»."
            )
        return None

    if cmd == "/status":
        existing = (
            await session.execute(select(User).where(User.telegram_chat_id == chat_id))
        ).scalar_one_or_none()
        if existing is None:
            await reply("Цей Telegram ще не прив'язано до жодного профілю sakuradio.")
            return None
        prefs = parse_user_notification_prefs(existing)
        enabled_label = "увімкнені" if prefs.get("telegramEnabled", True) else "вимкнені"
        await reply(
            f"🌸 Профіль: <b>{html.escape(existing.username)}</b>\n"
            f"Telegram-сповіщення: <b>{enabled_label}</b>"
        )
        return None

    if cmd == "/unlink":
        existing = (
            await session.execute(select(User).where(User.telegram_chat_id == chat_id))
        ).scalar_one_or_none()
        if existing is None:
            await reply("Цей Telegram не прив'язано до жодного профілю sakuradio.")
            return None
        uname = existing.username
        uid = existing.id
        await unlink_telegram_account(session, existing)
        await session.commit()
        await reply(f"Telegram відв'язано від профілю <b>{html.escape(uname)}</b>.")
        return {
            "action": "unlinked",
            "userId": uid,
            "hasTelegram": False,
            "telegramUsername": None,
            "telegramLinkedAt": None,
        }

    if cmd == "/help":
        await reply(
            "🌸 <b>sakuradio. Bot</b>\n"
            "/start — почати або завершити прив'язку\n"
            "/status — перевірити прив'язаний профіль\n"
            "/unlink — відв'язати Telegram від профілю"
        )
        return None

    return None


class TelegramBotWorker:
    """Background worker for outbound Telegram notifications and optional long-polling updates."""

    def __init__(self) -> None:
        self._queue: asyncio.Queue[tuple[str, dict[str, Any]]] | None = None
        self._sender_task: asyncio.Task[None] | None = None
        self._poll_task: asyncio.Task[None] | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._offset: int = 0
        self._conflict_logged = False

    async def start(self) -> None:
        if not is_telegram_bot_configured():
            return
        self._loop = asyncio.get_running_loop()
        if self._sender_task is None or self._sender_task.done():
            self._queue = asyncio.Queue(maxsize=_TELEGRAM_QUEUE_SIZE)
            self._sender_task = asyncio.create_task(self._sender_loop())
        if settings.telegram_polling_enabled and (self._poll_task is None or self._poll_task.done()):
            self._poll_task = asyncio.create_task(self._polling_loop())

    async def stop(self) -> None:
        tasks = [t for t in (self._poll_task, self._sender_task) if t is not None]
        for t in tasks:
            t.cancel()
        for t in tasks:
            try:
                await t
            except asyncio.CancelledError:
                pass
        self._poll_task = None
        self._sender_task = None
        self._queue = None
        self._loop = None

    def enqueue_notification(self, user_id: str | None, payload: dict[str, Any] | None) -> bool:
        if (
            not user_id
            or not payload
            or not settings.telegram_notifications_enabled
            or not is_telegram_bot_configured()
            or self._queue is None
        ):
            return False
        try:
            self._queue.put_nowait((str(user_id), dict(payload)))
            return True
        except asyncio.QueueFull:
            logger.debug("Telegram notification queue full; dropping notification for %s", user_id)
            return False

    async def _sender_loop(self) -> None:
        assert self._queue is not None
        async with httpx.AsyncClient(timeout=12.0) as http_client:
            while True:
                user_id, payload = await self._queue.get()
                try:
                    if not settings.telegram_notifications_enabled:
                        continue
                    async with async_session_factory() as session:
                        user = await session.get(User, user_id)
                        if not should_send_telegram_notification(user, str(payload.get("kind") or "system")):
                            continue
                        chat_id = str(user.telegram_chat_id)  # type: ignore[union-attr]
                    text = format_telegram_notification_html(payload)
                    ok, status_code, err = await send_telegram_message(chat_id, text, client=http_client)
                    if not ok:
                        if status_code == 403:
                            logger.warning("Telegram user %s blocked the bot (403); skipping notification", user_id)
                        else:
                            logger.warning("Telegram notification send failed for %s: %s", user_id, err)
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    logger.warning("Telegram sender loop error for %s: %s", user_id, exc)
                finally:
                    self._queue.task_done()
                await asyncio.sleep(0.05)

    async def _polling_loop(self) -> None:
        backoff = 2.0
        try:
            await resolve_bot_username()
        except Exception:
            pass
        logger.info("Telegram bot polling worker started")
        async with httpx.AsyncClient(timeout=35.0) as http_client:
            while True:
                try:
                    ok, data, status_code, err = await _telegram_api_call(
                        "getUpdates",
                        params={
                            "offset": self._offset,
                            "timeout": 25,
                            "allowed_updates": json.dumps(["message"]),
                        },
                        timeout=35.0,
                        client=http_client,
                    )
                    if not ok:
                        if status_code == 409:
                            if not self._conflict_logged:
                                logger.warning(
                                    "Telegram getUpdates conflict (409): another poller or webhook is active (%s). Retrying in 30s.",
                                    err,
                                )
                                self._conflict_logged = True
                            await asyncio.sleep(30.0)
                        else:
                            logger.debug("Telegram getUpdates failed (%s): %s", status_code, err)
                            await asyncio.sleep(backoff)
                            backoff = min(30.0, backoff * 1.5)
                        continue

                    self._conflict_logged = False
                    backoff = 2.0
                    updates = (data or {}).get("result") or []
                    for upd in updates:
                        if not isinstance(upd, dict):
                            continue
                        upd_id = upd.get("update_id")
                        if isinstance(upd_id, int) and upd_id >= self._offset:
                            self._offset = upd_id + 1
                        try:
                            async with async_session_factory() as session:
                                event = await process_telegram_update(session, upd)
                            if event and event.get("userId"):
                                from backend.services.radio import radio_engine

                                await radio_engine.send_to_user(
                                    str(event["userId"]),
                                    {"type": "telegram_status", **event},
                                )
                        except Exception:
                            logger.exception("Failed processing Telegram update %s", upd_id)
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    logger.warning("Telegram polling loop error: %s", exc)
                    await asyncio.sleep(backoff)
                    backoff = min(30.0, backoff * 1.5)


telegram_bot_worker = TelegramBotWorker()


def enqueue_telegram_notification(user_id: str | None, payload: dict[str, Any] | None) -> bool:
    return telegram_bot_worker.enqueue_notification(user_id, payload)
