"""Application settings loaded from environment variables and .env."""

from __future__ import annotations

import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(PROJECT_ROOT / ".env")


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _env_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        return int(raw.strip())
    except ValueError:
        return default


def _load_or_create_secret(storage_root: Path) -> str:
    env_secret = os.getenv("SESSION_SECRET", "").strip()
    if env_secret:
        return env_secret
    storage_root.mkdir(parents=True, exist_ok=True)
    secret_file = storage_root / ".session_secret"
    if secret_file.exists():
        stored = secret_file.read_text(encoding="utf-8").strip()
        if stored:
            return stored
    generated = secrets.token_hex(32)
    secret_file.write_text(generated, encoding="utf-8")
    return generated


def _resolve_path(raw_path: str) -> Path:
    path = Path(raw_path)
    if not path.is_absolute():
        path = (PROJECT_ROOT / path).resolve()
    return path


def _resolve_database_url(raw_url: str) -> str:
    if raw_url.startswith("sqlite+aiosqlite:///./"):
        rel = raw_url.removeprefix("sqlite+aiosqlite:///./")
        abs_path = (PROJECT_ROOT / rel).resolve()
        abs_path.parent.mkdir(parents=True, exist_ok=True)
        return f"sqlite+aiosqlite:///{abs_path.as_posix()}"
    return raw_url


@dataclass
class Settings:
    host: str = field(default_factory=lambda: os.getenv("HOST", "127.0.0.1").strip() or "127.0.0.1")
    port: int = field(default_factory=lambda: _env_int("PORT", 8000))
    database_url: str = field(
        default_factory=lambda: _resolve_database_url(
            os.getenv("DATABASE_URL", "sqlite+aiosqlite:///./storage/sakuradio.db").strip()
        )
    )
    media_dir: Path = field(
        default_factory=lambda: _resolve_path(os.getenv("MEDIA_DIR", "./storage/media").strip())
    )
    static_dir: Path = field(default_factory=lambda: (PROJECT_ROOT / "docs").resolve())
    admin_username: str = field(default_factory=lambda: os.getenv("ADMIN_USERNAME", "").strip())
    admin_password: str = field(default_factory=lambda: os.getenv("ADMIN_PASSWORD", "changeme").strip())
    admin_token: str = field(default_factory=lambda: os.getenv("ADMIN_TOKEN", "").strip())
    admin_hikka_username: str = field(default_factory=lambda: os.getenv("ADMIN_HIKKA_USERNAME", "").strip())
    hikka_client_reference: str = field(default_factory=lambda: os.getenv("HIKKA_CLIENT_REFERENCE", "").strip())
    hikka_client_secret: str = field(default_factory=lambda: os.getenv("HIKKA_CLIENT_SECRET", "").strip())
    public_app_url: str = field(default_factory=lambda: os.getenv("PUBLIC_APP_URL", "").strip().rstrip("/"))
    # Публічна адреса для Hikka OAuth (напр. https://sakuradio.okashi.ceo). Пріоритетніша за PUBLIC_APP_URL.
    callback_url: str = field(default_factory=lambda: os.getenv("CALLBACK_URL", "").strip().rstrip("/"))
    session_secret: str = field(
        default_factory=lambda: _load_or_create_secret((PROJECT_ROOT / "storage").resolve())
    )
    session_ttl_seconds: int = field(default_factory=lambda: _env_int("SESSION_TTL_SECONDS", 7 * 86400))
    chat_retention_days: int = field(default_factory=lambda: max(1, _env_int("CHAT_RETENTION_DAYS", 7)))
    # 0 disables automatic PlayLog/RequestLog pruning so existing history is never purged unexpectedly.
    history_retention_days: int = field(default_factory=lambda: max(0, _env_int("HISTORY_RETENTION_DAYS", 0)))
    cors_origins_raw: str = field(default_factory=lambda: os.getenv("CORS_ORIGINS", "*").strip() or "*")
    trust_proxy_headers: bool = field(default_factory=lambda: _env_bool("TRUST_PROXY_HEADERS", True))
    cooldown_seconds: int = field(default_factory=lambda: _env_int("COOLDOWN_SECONDS", 600))
    anime_cooldown_seconds: int = field(default_factory=lambda: _env_int("ANIME_COOLDOWN_SECONDS", 300))
    min_duration_seconds: float = 10.0
    fallback_duration_seconds: float = 180.0
    max_audio_size_bytes: int = field(
        default_factory=lambda: _env_int("MAX_AUDIO_SIZE_MB", 30) * 1024 * 1024
    )
    max_image_size_bytes: int = field(
        default_factory=lambda: _env_int("MAX_IMAGE_SIZE_MB", 10) * 1024 * 1024
    )
    log_level: str = field(default_factory=lambda: os.getenv("LOG_LEVEL", "INFO").strip().upper())
    log_buffer_size: int = field(
        default_factory=lambda: max(100, min(5000, _env_int("LOG_BUFFER_SIZE", 1000)))
    )
    log_file_enabled: bool = field(default_factory=lambda: _env_bool("LOG_FILE_ENABLED", True))
    backup_telegram_bot_token: str = field(default_factory=lambda: os.getenv("BACKUP_TELEGRAM_BOT_TOKEN", "").strip())
    backup_telegram_chat_id: str = field(default_factory=lambda: os.getenv("BACKUP_TELEGRAM_CHAT_ID", "").strip())
    remote_sync_url: str = field(default_factory=lambda: os.getenv("REMOTE_SYNC_URL", "").strip().rstrip("/"))
    remote_sync_admin_token: str = field(default_factory=lambda: os.getenv("REMOTE_SYNC_ADMIN_TOKEN", "").strip())
    telegram_bot_token: str = field(default_factory=lambda: os.getenv("TELEGRAM_BOT_TOKEN", "").strip())
    telegram_bot_username: str = field(
        default_factory=lambda: os.getenv("TELEGRAM_BOT_USERNAME", "").strip().lstrip("@")
    )
    telegram_notifications_enabled: bool = field(
        default_factory=lambda: _env_bool("TELEGRAM_NOTIFICATIONS_ENABLED", True)
    )
    telegram_polling_enabled: bool = field(
        default_factory=lambda: _env_bool("TELEGRAM_POLLING_ENABLED", True)
    )
    error_telegram_enabled: bool = field(default_factory=lambda: _env_bool("ERROR_TELEGRAM_ENABLED", True))
    error_telegram_bot_token: str = field(default_factory=lambda: os.getenv("ERROR_TELEGRAM_BOT_TOKEN", "").strip())
    error_telegram_chat_id: str = field(default_factory=lambda: os.getenv("ERROR_TELEGRAM_CHAT_ID", "").strip())
    error_telegram_min_level: str = field(
        default_factory=lambda: os.getenv("ERROR_TELEGRAM_MIN_LEVEL", "ERROR").strip().upper() or "ERROR"
    )
    error_telegram_cooldown_seconds: int = field(
        default_factory=lambda: max(0, min(3600, _env_int("ERROR_TELEGRAM_COOLDOWN_SECONDS", 60)))
    )
    live_stream_enabled: bool = field(default_factory=lambda: _env_bool("LIVE_STREAM_ENABLED", False))
    ffmpeg_path: str = field(default_factory=lambda: os.getenv("FFMPEG_PATH", "").strip())
    live_stream_bitrate: int = field(
        default_factory=lambda: max(96, min(320, _env_int("LIVE_STREAM_BITRATE", 192)))
    )
    live_stream_max_listeners: int = field(
        default_factory=lambda: max(1, min(500, _env_int("LIVE_STREAM_MAX_LISTENERS", 50)))
    )
    live_stream_idle_timeout: int = field(
        default_factory=lambda: max(5, min(300, _env_int("LIVE_STREAM_IDLE_TIMEOUT", 30)))
    )

    @property
    def effective_telegram_bot_token(self) -> str:
        return self.telegram_bot_token or self.backup_telegram_bot_token

    @property
    def effective_error_telegram_bot_token(self) -> str:
        return self.error_telegram_bot_token or self.backup_telegram_bot_token

    @property
    def effective_error_telegram_chat_id(self) -> str:
        return self.error_telegram_chat_id or self.backup_telegram_chat_id

    @property
    def logs_dir(self) -> Path:
        return self.media_dir.parent / "logs"

    @property
    def library_dir(self) -> Path:
        return self.media_dir / "library"

    @property
    def pending_dir(self) -> Path:
        return self.media_dir / "pending"

    @property
    def images_dir(self) -> Path:
        return self.media_dir / "images"

    @property
    def cors_origins(self) -> list[str]:
        if self.cors_origins_raw == "*":
            return ["*"]
        return [o.strip().rstrip("/") for o in self.cors_origins_raw.split(",") if o.strip()]

    def ensure_dirs(self) -> None:
        self.library_dir.mkdir(parents=True, exist_ok=True)
        self.pending_dir.mkdir(parents=True, exist_ok=True)
        self.images_dir.mkdir(parents=True, exist_ok=True)


settings = Settings()
