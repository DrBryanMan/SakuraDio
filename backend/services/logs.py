"""In-memory ring buffer logging, optional JSONL persistence, and rate-limited Telegram error alerts."""

from __future__ import annotations

import asyncio
import json
import logging
import queue as queue_mod
import re
import threading
import time
import traceback as tb_module
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx

from backend.config import settings

INTERNAL_LOGGER_NAME = "sakuradio.logs_internal"
_internal_logger = logging.getLogger(INTERNAL_LOGGER_NAME)
_KYIV_TZ = ZoneInfo("Europe/Kyiv")

_LEVEL_RANK = {
    "DEBUG": logging.DEBUG,
    "INFO": logging.INFO,
    "WARNING": logging.WARNING,
    "ERROR": logging.ERROR,
    "CRITICAL": logging.CRITICAL,
}

_BOT_TOKEN_RE = re.compile(r"(bot\d+:)([A-Za-z0-9_-]{16,})")
_BEARER_RE = re.compile(r"(?i)(authorization['\"]?\s*[:=]\s*['\"]?bearer\s+)[^\s'\",;]+")
_SECRET_KV_RE = re.compile(
    r"(?i)((?:password|secret|token|cookie|api_key|client_secret)['\"]?\s*[:=]\s*['\"]?)([^\s'\",;&]+)"
)
_UUID_RE = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.IGNORECASE)
_NUM_RE = re.compile(r"\b\d{4,}\b")
_SIG_URL_RE = re.compile(r"https?://\S+")

_MAX_MESSAGE_LEN = 2000
_MAX_TRACEBACK_LEN = 8000
_MAX_FILE_BYTES = 2 * 1024 * 1024  # 2 MiB per file (with 1 backup = max 4 MiB)
_TELEGRAM_MAX_LEN = 3800
_TELEGRAM_QUEUE_SIZE = 50


_PLAYBACK_LOG_PREFIXES = (
    "Now playing:",
    "YTM strict match accepted ",
    "Auto-resolved YTM for track ",
)


def _is_playback_log(entry: dict[str, Any]) -> bool:
    """Identify routine INFO playback / auto-resolve entries so UI can toggle them cleanly."""
    if entry.get("level") != "INFO":
        return False
    msg = str(entry.get("message") or "")
    return msg.startswith(_PLAYBACK_LOG_PREFIXES)


def _is_benign_proactor_reset(record: logging.LogRecord) -> bool:
    """Ignore harmless Windows ProactorEventLoop socket shutdown noise when a client disconnects abruptly."""
    if record.name != "asyncio":
        return False
    msg = record.getMessage()
    if "_ProactorBasePipeTransport._call_connection_lost" not in msg:
        return False
    exc_val = record.exc_info[1] if record.exc_info else None
    if isinstance(exc_val, ConnectionResetError):
        return True
    tb_str = str(record.exc_text or "")
    return "ConnectionResetError" in tb_str or "WinError 10054" in tb_str


def redact_secrets(text: str) -> str:
    if not text:
        return text
    cleaned = _BOT_TOKEN_RE.sub(r"\1***", text)
    cleaned = _BEARER_RE.sub(r"\1***", cleaned)
    cleaned = _SECRET_KV_RE.sub(r"\1***", cleaned)
    return cleaned


def _truncate(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    return text[: max(0, limit - 24)] + "\n… [truncated]"


def _build_signature(logger_name: str, level: str, message: str) -> str:
    first_line = (message or "").splitlines()[0] if message else ""
    norm = _SIG_URL_RE.sub("<url>", first_line)
    norm = _UUID_RE.sub("<uuid>", norm)
    norm = _NUM_RE.sub("<n>", norm)
    return f"{level}|{logger_name}|{norm[:180]}"


def _format_telegram_alert(entry: dict[str, Any], *, suppressed_count: int = 0) -> str:
    level = entry["level"]
    emoji = "🚨" if level == "CRITICAL" else ("🔴" if level == "ERROR" else "⚠️")
    ts_utc = datetime.fromtimestamp(entry["tsMs"] / 1000.0, tz=timezone.utc)
    ts_kyiv = ts_utc.astimezone(_KYIV_TZ).strftime("%Y-%m-%d %H:%M:%S %Z")
    lines = [
        f"{emoji} sakuradio. · {level}",
        f"🕒 {ts_kyiv}",
        f"📦 {entry['logger']}",
    ]
    if suppressed_count > 0:
        lines.append(f"🔁 Повторів приховано: {suppressed_count}")
    lines.append("")
    lines.append(str(entry["message"] or ""))
    tb_text = str(entry.get("traceback") or "").strip()
    if tb_text:
        # Keep the tail of traceback (where the actual exception & frame live).
        budget = max(400, _TELEGRAM_MAX_LEN - len("\n".join(lines)) - 40)
        if len(tb_text) > budget:
            tb_text = "…\n" + tb_text[-budget:]
        lines.append("")
        lines.append(tb_text)
    full = "\n".join(lines)
    if len(full) > _TELEGRAM_MAX_LEN:
        full = full[: _TELEGRAM_MAX_LEN - 20] + "\n… [truncated]"
    return full


class LogService:
    """Thread-safe bounded log store with optional JSONL persistence and Telegram alert queue."""

    def __init__(self, max_entries: int = 1000) -> None:
        self._lock = threading.Lock()
        self._max_entries = max(100, max_entries)
        self._entries: deque[dict[str, Any]] = deque(maxlen=self._max_entries)
        self._next_id = 1
        self._started_at = time.time()
        self._file_loaded = False
        self._disk_queue: queue_mod.Queue[dict[str, Any] | None] = queue_mod.Queue(maxsize=2000)
        self._disk_thread: threading.Thread | None = None
        self._disk_thread_lock = threading.Lock()
        self._disk_stop = threading.Event()

        # Telegram alert state
        self._tg_loop: asyncio.AbstractEventLoop | None = None
        self._tg_queue: asyncio.Queue[tuple[dict[str, Any], int]] | None = None
        self._tg_task: asyncio.Task[None] | None = None
        self._tg_last_sent_by_sig: dict[str, float] = {}
        self._tg_suppressed_by_sig: dict[str, int] = {}
        self._tg_sent_count = 0
        self._tg_suppressed_count = 0
        self._tg_failed_count = 0
        self._tg_last_sent_at: str | None = None
        self._tg_last_error: str | None = None

    def reconfigure_buffer_size(self, max_entries: int) -> None:
        size = max(100, int(max_entries or 1000))
        with self._lock:
            if size == self._max_entries:
                return
            self._max_entries = size
            self._entries = deque(self._entries, maxlen=size)

    @property
    def _log_file_path(self) -> Path:
        return settings.logs_dir / "app.jsonl"

    @property
    def _backup_log_file_path(self) -> Path:
        return settings.logs_dir / "app.jsonl.1"

    @staticmethod
    def _read_tail_lines(path: Path, count: int, *, chunk_size: int = 16 * 1024) -> list[str]:
        """Read the last `count` lines of a UTF-8 file from EOF without loading the entire file."""
        target = max(1, count)
        try:
            with path.open("rb") as fh:
                fh.seek(0, 2)
                pos = fh.tell()
                if pos <= 0:
                    return []
                chunks: list[bytes] = []
                newlines = 0
                while pos > 0 and newlines <= target:
                    read_len = min(chunk_size, pos)
                    pos -= read_len
                    fh.seek(pos)
                    data = fh.read(read_len)
                    chunks.append(data)
                    newlines += data.count(b"\n")
                raw = b"".join(reversed(chunks))
        except OSError:
            return []
        lines = raw.decode("utf-8", errors="ignore").splitlines()
        return lines[-target:]

    def load_from_disk(self, limit: int = 300) -> int:
        if not settings.log_file_enabled:
            return 0
        with self._lock:
            if self._file_loaded:
                return 0
            self._file_loaded = True
            path = self._log_file_path
            if not path.is_file():
                return 0
            raw_lines = self._read_tail_lines(path, max(1, min(limit, self._max_entries)))
            loaded: list[dict[str, Any]] = []
            for raw in raw_lines:
                raw = raw.strip()
                if not raw:
                    continue
                try:
                    item = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                if not isinstance(item, dict) or not item.get("message"):
                    continue
                entry = {
                    "id": self._next_id,
                    "ts": str(item.get("ts") or ""),
                    "tsMs": int(item.get("tsMs") or 0),
                    "level": str(item.get("level") or "INFO").upper(),
                    "logger": str(item.get("logger") or "sakuradio"),
                    "message": str(item.get("message") or ""),
                    "traceback": str(item.get("traceback") or "") or None,
                }
                self._next_id += 1
                loaded.append(entry)
            self._entries.extend(loaded)
            return len(loaded)

    def _write_disk_entry(self, entry: dict[str, Any]) -> None:
        try:
            path = self._log_file_path
            path.parent.mkdir(parents=True, exist_ok=True)
            if path.exists() and path.stat().st_size >= _MAX_FILE_BYTES:
                backup = self._backup_log_file_path
                if backup.exists():
                    backup.unlink()
                path.replace(backup)
            line = json.dumps(entry, ensure_ascii=False) + "\n"
            with path.open("a", encoding="utf-8") as fh:
                fh.write(line)
        except OSError:
            pass

    def _disk_writer_loop(self) -> None:
        while True:
            try:
                item = self._disk_queue.get(timeout=0.5)
            except queue_mod.Empty:
                if self._disk_stop.is_set():
                    break
                continue
            try:
                if item is None:
                    break
                if settings.log_file_enabled:
                    self._write_disk_entry(item)
            finally:
                self._disk_queue.task_done()

    def _ensure_disk_writer_started(self) -> None:
        if not settings.log_file_enabled:
            return
        with self._disk_thread_lock:
            if self._disk_thread is not None and self._disk_thread.is_alive():
                return
            self._disk_stop.clear()
            t = threading.Thread(target=self._disk_writer_loop, name="sakuradio-log-writer", daemon=True)
            t.start()
            self._disk_thread = t

    def _enqueue_disk_entry(self, entry: dict[str, Any]) -> None:
        if not settings.log_file_enabled:
            return
        self._ensure_disk_writer_started()
        try:
            self._disk_queue.put_nowait(entry)
        except queue_mod.Full:
            # Drop oldest/newest silently rather than stalling request threads
            pass

    def flush_disk_writer(self, timeout: float = 2.0) -> None:
        deadline = time.monotonic() + max(0.1, timeout)
        while not self._disk_queue.empty() and time.monotonic() < deadline:
            time.sleep(0.01)

    def stop_disk_writer(self, timeout: float = 2.0) -> None:
        with self._disk_thread_lock:
            t = self._disk_thread
            if t is None or not t.is_alive():
                self._disk_thread = None
                return
            self._disk_stop.set()
            try:
                self._disk_queue.put_nowait(None)
            except queue_mod.Full:
                pass
        t.join(timeout=timeout)
        with self._disk_thread_lock:
            if self._disk_thread is t and not t.is_alive():
                self._disk_thread = None

    def record(
        self,
        *,
        level: str,
        logger_name: str,
        message: str,
        traceback_text: str | None = None,
        created_ts: float | None = None,
        notify_telegram: bool = True,
    ) -> dict[str, Any]:
        lvl = str(level or "INFO").upper()
        if lvl not in _LEVEL_RANK:
            lvl = "INFO"
        now_ts = float(created_ts if created_ts is not None else time.time())
        ts_ms = int(now_ts * 1000)
        ts_iso = datetime.fromtimestamp(now_ts, tz=timezone.utc).isoformat()
        clean_msg = _truncate(redact_secrets(str(message or "")), _MAX_MESSAGE_LEN)
        clean_tb = (
            _truncate(redact_secrets(str(traceback_text)), _MAX_TRACEBACK_LEN)
            if traceback_text
            else None
        )

        with self._lock:
            entry = {
                "id": self._next_id,
                "ts": ts_iso,
                "tsMs": ts_ms,
                "level": lvl,
                "logger": str(logger_name or "sakuradio")[:120],
                "message": clean_msg,
                "traceback": clean_tb,
            }
            self._next_id += 1
            self._entries.append(entry)

        self._enqueue_disk_entry(entry)
        if notify_telegram:
            self._maybe_enqueue_telegram(entry)
        return entry

    def _telegram_configured(self) -> bool:
        return bool(
            settings.effective_error_telegram_bot_token
            and settings.effective_error_telegram_chat_id
        )

    def _min_telegram_rank(self) -> int:
        raw = str(settings.error_telegram_min_level or "ERROR").strip().upper()
        return _LEVEL_RANK.get(raw, logging.ERROR)

    def _maybe_enqueue_telegram(self, entry: dict[str, Any]) -> None:
        if not settings.error_telegram_enabled or not self._telegram_configured():
            return
        if entry["logger"] == INTERNAL_LOGGER_NAME:
            return
        entry_rank = _LEVEL_RANK.get(entry["level"], logging.INFO)
        if entry_rank < self._min_telegram_rank():
            return

        loop = self._tg_loop
        queue = self._tg_queue
        if loop is None or queue is None or loop.is_closed():
            return

        sig = _build_signature(entry["logger"], entry["level"], entry["message"])
        cooldown = max(0, int(settings.error_telegram_cooldown_seconds or 0))
        now = time.monotonic()

        with self._lock:
            last_ts = self._tg_last_sent_by_sig.get(sig)
            if cooldown > 0 and last_ts is not None and (now - last_ts) < cooldown:
                self._tg_suppressed_by_sig[sig] = self._tg_suppressed_by_sig.get(sig, 0) + 1
                self._tg_suppressed_count += 1
                return
            suppressed = self._tg_suppressed_by_sig.pop(sig, 0)
            self._tg_last_sent_by_sig[sig] = now
            # Bound signature cache size
            if len(self._tg_last_sent_by_sig) > 300:
                cutoff = now - max(cooldown, 300)
                stale = [k for k, ts in self._tg_last_sent_by_sig.items() if ts < cutoff]
                for k in stale[:150]:
                    self._tg_last_sent_by_sig.pop(k, None)
                    self._tg_suppressed_by_sig.pop(k, None)

        def _put() -> None:
            try:
                queue.put_nowait((entry, suppressed))
            except asyncio.QueueFull:
                with self._lock:
                    self._tg_suppressed_count += 1

        try:
            running_loop = asyncio.get_running_loop()
        except RuntimeError:
            running_loop = None

        if running_loop is loop:
            _put()
        else:
            try:
                loop.call_soon_threadsafe(_put)
            except RuntimeError:
                pass

    async def start_telegram_worker(self) -> None:
        if self._tg_task is not None and not self._tg_task.done():
            return
        self._tg_loop = asyncio.get_running_loop()
        self._tg_queue = asyncio.Queue(maxsize=_TELEGRAM_QUEUE_SIZE)
        self._tg_task = asyncio.create_task(self._telegram_sender_loop())

    async def stop_telegram_worker(self) -> None:
        task = self._tg_task
        self._tg_task = None
        if task is not None and not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
        self._tg_queue = None
        self._tg_loop = None

    async def _send_telegram_text(self, text: str) -> tuple[bool, str | None]:
        token = settings.effective_error_telegram_bot_token
        chat_id = settings.effective_error_telegram_chat_id
        if not token or not chat_id:
            return False, "Не задано token або chat_id Telegram-бота"
        url = f"https://api.telegram.org/bot{token}/sendMessage"
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.post(
                    url,
                    data={
                        "chat_id": chat_id,
                        "text": text[:_TELEGRAM_MAX_LEN],
                        "disable_web_page_preview": "true",
                    },
                )
                if resp.status_code >= 400:
                    err = redact_secrets(f"HTTP {resp.status_code}: {resp.text[:240]}")
                    return False, err
            return True, None
        except Exception as exc:
            return False, redact_secrets(str(exc)[:240])

    async def _telegram_sender_loop(self) -> None:
        queue = self._tg_queue
        if queue is None:
            return
        while True:
            entry, suppressed = await queue.get()
            try:
                text = _format_telegram_alert(entry, suppressed_count=suppressed)
                ok, err = await self._send_telegram_text(text)
                with self._lock:
                    if ok:
                        self._tg_sent_count += 1
                        self._tg_last_sent_at = datetime.now(timezone.utc).isoformat()
                        self._tg_last_error = None
                    else:
                        self._tg_failed_count += 1
                        self._tg_last_error = err
                if not ok:
                    _internal_logger.warning("Failed to send error alert to Telegram: %s", err)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                with self._lock:
                    self._tg_failed_count += 1
                    self._tg_last_error = redact_secrets(str(exc)[:240])
            finally:
                queue.task_done()
                # Gentle pacing so bursts never trip Telegram rate limits
                await asyncio.sleep(0.5)

    async def send_test_telegram(self) -> dict[str, Any]:
        ts_kyiv = datetime.now(timezone.utc).astimezone(_KYIV_TZ).strftime("%Y-%m-%d %H:%M:%S %Z")
        text = (
            "✅ sakuradio. · Тест сповіщень про помилки\n"
            f"🕒 {ts_kyiv}\n"
            f"Мін. рівень: {settings.error_telegram_min_level}\n"
            f"Cooldown дублікатів: {settings.error_telegram_cooldown_seconds}с"
        )
        ok, err = await self._send_telegram_text(text)
        with self._lock:
            if ok:
                self._tg_sent_count += 1
                self._tg_last_sent_at = datetime.now(timezone.utc).isoformat()
                self._tg_last_error = None
            else:
                self._tg_failed_count += 1
                self._tg_last_error = err
        return {"ok": ok, "error": err}

    def query(
        self,
        *,
        level: str = "ALL",
        q: str = "",
        limit: int = 200,
        since_id: int = 0,
        include_playback: bool = True,
    ) -> dict[str, Any]:
        lvl_filter = str(level or "ALL").strip().upper()
        needle = str(q or "").strip().lower()
        safe_limit = max(1, min(int(limit or 200), 1000))

        with self._lock:
            snapshot = list(self._entries)
            tg_stats = {
                "configured": self._telegram_configured(),
                "enabled": bool(settings.error_telegram_enabled),
                "minLevel": str(settings.error_telegram_min_level or "ERROR").upper(),
                "cooldownSeconds": int(settings.error_telegram_cooldown_seconds or 0),
                "sentCount": self._tg_sent_count,
                "suppressedCount": self._tg_suppressed_count,
                "failedCount": self._tg_failed_count,
                "lastSentAt": self._tg_last_sent_at,
                "lastError": self._tg_last_error,
            }
            latest_id = self._next_id - 1

        counts = {"CRITICAL": 0, "ERROR": 0, "WARNING": 0, "INFO": 0, "DEBUG": 0}
        items: list[dict[str, Any]] = []
        matched = 0
        hidden_playback = 0

        min_rank: int | None = None
        if lvl_filter == "ERRORS":
            min_rank = logging.ERROR
        elif lvl_filter == "WARNINGS":
            min_rank = logging.WARNING
        elif lvl_filter in _LEVEL_RANK:
            min_rank = _LEVEL_RANK[lvl_filter]

        # Iterate newest-first and collect at most `safe_limit` matching items while computing counts.
        for entry in reversed(snapshot):
            lvl = entry["level"]
            if lvl in counts:
                counts[lvl] += 1
            if since_id and entry["id"] <= since_id:
                continue
            if not include_playback and _is_playback_log(entry):
                hidden_playback += 1
                continue
            if min_rank is not None:
                entry_rank = _LEVEL_RANK.get(lvl, logging.INFO)
                if lvl_filter in {"ERRORS", "WARNINGS"}:
                    if entry_rank < min_rank:
                        continue
                elif lvl != lvl_filter:
                    continue
            if needle:
                hay = f"{entry['logger']} {entry['message']} {entry.get('traceback') or ''}".lower()
                if needle not in hay:
                    continue
            matched += 1
            if len(items) < safe_limit:
                items.append(entry)

        return {
            "items": items,
            "latestId": latest_id,
            "matched": matched,
            "stats": {
                "total": len(snapshot),
                "maxBuffer": self._max_entries,
                "hiddenPlayback": hidden_playback,
                "counts": counts,
                "telegram": tg_stats,
                "uptimeSec": int(max(0.0, time.time() - self._started_at)),
            },
        }

    def export_text(self, *, level: str = "ALL", q: str = "", include_playback: bool = True) -> str:
        data = self.query(level=level, q=q, limit=self._max_entries, include_playback=include_playback)
        lines: list[str] = []
        for item in reversed(data["items"]):
            lines.append(f"{item['ts']} {item['level']:<8} [{item['logger']}] {item['message']}")
            if item.get("traceback"):
                lines.append(item["traceback"])
        return "\n".join(lines) + ("\n" if lines else "")

    def clear(self) -> int:
        self.flush_disk_writer(timeout=1.0)
        with self._lock:
            removed = len(self._entries)
            self._entries.clear()
            if settings.log_file_enabled:
                for path in (self._log_file_path, self._backup_log_file_path):
                    try:
                        if path.exists():
                            path.unlink()
                    except OSError:
                        pass
        return removed


class AdminBufferLogHandler(logging.Handler):
    """Logging handler forwarding Python log records into `LogService`."""

    def __init__(self, service: LogService) -> None:
        super().__init__(level=logging.INFO)
        self._service = service

    def emit(self, record: logging.LogRecord) -> None:
        if record.name == INTERNAL_LOGGER_NAME:
            return
        # Skip noisy httpx INFO access logs (e.g. every AMQ/googlevideo 206 URL) so the ring buffer keeps app logs & warnings/errors.
        if record.name == "httpx" and record.levelno < logging.WARNING:
            return
        if _is_benign_proactor_reset(record):
            return
        try:
            msg = record.getMessage()
            tb_text: str | None = None
            if record.exc_info:
                tb_text = "".join(tb_module.format_exception(*record.exc_info))
            elif record.exc_text:
                tb_text = str(record.exc_text)
            self._service.record(
                level=record.levelname,
                logger_name=record.name,
                message=msg,
                traceback_text=tb_text,
                created_ts=record.created,
                notify_telegram=True,
            )
        except Exception:
            self.handleError(record)


log_service = LogService(max_entries=settings.log_buffer_size)
_handler_instance: AdminBufferLogHandler | None = None


def install_log_handler() -> AdminBufferLogHandler:
    """Attach the admin buffer handler once to root and non-propagating uvicorn error loggers."""
    global _handler_instance
    log_service.reconfigure_buffer_size(settings.log_buffer_size)
    log_service.load_from_disk()
    if _handler_instance is None:
        _handler_instance = AdminBufferLogHandler(log_service)

    root = logging.getLogger()
    if _handler_instance not in root.handlers:
        root.addHandler(_handler_instance)

    # Uvicorn sets propagate=False on uvicorn.error (where ASGI 500 tracebacks are logged).
    uv_err = logging.getLogger("uvicorn.error")
    if not uv_err.propagate and _handler_instance not in uv_err.handlers:
        uv_err.addHandler(_handler_instance)

    # Prevent internal logger from propagating back into our own handler (anti-recursion).
    _internal_logger.propagate = False
    if not _internal_logger.handlers:
        sh = logging.StreamHandler()
        sh.setFormatter(logging.Formatter("%(asctime)s %(levelname)-7s [%(name)s] %(message)s"))
        _internal_logger.addHandler(sh)
    return _handler_instance
