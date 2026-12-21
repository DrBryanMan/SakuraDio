"""Authentication, CSRF protection, rate limiting, and input/file sanitization."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import re
import secrets
import time
from collections import deque
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from fastapi import HTTPException, Request, WebSocket, status

from backend.config import settings

logger = logging.getLogger(__name__)
SESSION_COOKIE_NAME = "sakuradio_session"
CLIENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
SAFE_FILENAME_RE = re.compile(r"[^\w.\-\u0400-\u04FF ()\[\]]+", re.UNICODE)


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def _sign(payload_b64: str) -> str:
    return hmac.new(
        settings.session_secret.encode("utf-8"),
        payload_b64.encode("ascii"),
        hashlib.sha256,
    ).hexdigest()


def _derive_secret_keys() -> tuple[bytes, bytes]:
    master = settings.session_secret.encode("utf-8")
    enc_key = hmac.new(master, b"sakuradio:token-enc:v1", hashlib.sha256).digest()
    mac_key = hmac.new(master, b"sakuradio:token-mac:v1", hashlib.sha256).digest()
    return enc_key, mac_key


def _hmac_keystream(enc_key: bytes, nonce: bytes, length: int) -> bytes:
    out = bytearray()
    counter = 0
    while len(out) < length:
        block = hmac.new(enc_key, nonce + counter.to_bytes(4, "big"), hashlib.sha256).digest()
        out.extend(block)
        counter += 1
    return bytes(out[:length])


def encrypt_secret_value(plaintext: str | None) -> str | None:
    """Encrypt a sensitive token at rest using Encrypt-then-MAC (HMAC-SHA256 CTR + MAC)."""
    if not plaintext:
        return None
    raw = plaintext.encode("utf-8")
    enc_key, mac_key = _derive_secret_keys()
    nonce = secrets.token_bytes(16)
    ks = _hmac_keystream(enc_key, nonce, len(raw))
    ct = bytes(a ^ b for a, b in zip(raw, ks))
    tag = hmac.new(mac_key, b"enc1:" + nonce + ct, hashlib.sha256).digest()
    return f"enc1${_b64url_encode(nonce)}${_b64url_encode(ct)}${_b64url_encode(tag)}"


def decrypt_secret_value(token_enc: str | None) -> str | None:
    """Verify MAC and decrypt a token encrypted with `encrypt_secret_value`."""
    if not token_enc or not isinstance(token_enc, str):
        return None
    parts = token_enc.split("$")
    if len(parts) != 4 or parts[0] != "enc1":
        return None
    try:
        nonce = _b64url_decode(parts[1])
        ct = _b64url_decode(parts[2])
        tag = _b64url_decode(parts[3])
    except Exception:
        return None
    if len(nonce) != 16 or len(tag) != 32:
        return None
    enc_key, mac_key = _derive_secret_keys()
    expected_tag = hmac.new(mac_key, b"enc1:" + nonce + ct, hashlib.sha256).digest()
    if not hmac.compare_digest(tag, expected_tag):
        return None
    ks = _hmac_keystream(enc_key, nonce, len(ct))
    raw = bytes(a ^ b for a, b in zip(ct, ks))
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return None


def verify_admin_credentials(
    username: str = "",
    password: str = "",
    token: str = "",
) -> bool:
    """Verify admin login credentials using constant-time comparisons."""
    cleaned_token = token.strip()
    if settings.admin_token and cleaned_token:
        if hmac.compare_digest(cleaned_token, settings.admin_token):
            return True

    if not settings.admin_password:
        return False

    cleaned_password = password.strip()
    if not cleaned_password:
        return False

    if settings.admin_username:
        cleaned_user = username.strip()
        user_ok = hmac.compare_digest(cleaned_user, settings.admin_username)
        pass_ok = hmac.compare_digest(cleaned_password, settings.admin_password)
        return user_ok and pass_ok

    return hmac.compare_digest(cleaned_password, settings.admin_password)


def hash_password(password: str) -> str:
    """Hash a user password with stdlib scrypt and random 16-byte salt."""
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt$16384$8$1${_b64url_encode(salt)}${_b64url_encode(dk)}"


def verify_password(password: str, stored_hash: str | None) -> bool:
    """Verify a password against a stored scrypt hash using constant-time comparison."""
    if not password or not stored_hash:
        return False
    try:
        parts = stored_hash.split("$")
        if len(parts) != 6 or parts[0] != "scrypt":
            return False
        n, r, p = int(parts[1]), int(parts[2]), int(parts[3])
        salt = _b64url_decode(parts[4])
        expected = _b64url_decode(parts[5])
        actual = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=n, r=r, p=p, dklen=len(expected))
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def create_session_token(*, role: str = "admin", user_id: str | None = None) -> tuple[str, str]:
    """Create a signed session token (for env-admin or registered user) and matching CSRF token."""
    now = int(time.time())
    csrf_token = secrets.token_urlsafe(24)
    payload: dict[str, Any] = {
        "sub": user_id if user_id else "admin",
        "role": "admin" if role == "admin" else "user",
        "uid": user_id,
        "iat": now,
        "exp": now + settings.session_ttl_seconds,
        "csrf": csrf_token,
    }
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signature = _sign(payload_b64)
    return f"{payload_b64}.{signature}", csrf_token


def decode_session_token(token: str | None) -> dict[str, Any] | None:
    """Decode and validate signature + expiration of a session token (admin or user)."""
    if not token or "." not in token:
        return None
    parts = token.split(".", 1)
    if len(parts) != 2:
        return None
    payload_b64, sig = parts
    expected = _sign(payload_b64)
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    except Exception:
        return None
    if not payload.get("sub"):
        return None
    if int(payload.get("exp", 0)) < int(time.time()):
        return None
    # Backwards compatibility for legacy admin tokens without explicit role field
    if "role" not in payload:
        payload["role"] = "admin" if payload.get("sub") == "admin" else "user"
    return payload


def extract_session(conn: Request | WebSocket) -> tuple[dict[str, Any] | None, str]:
    """Extract any valid session (user or admin) from httpOnly cookie, Authorization Bearer, or WS query token."""
    cookie_token = conn.cookies.get(SESSION_COOKIE_NAME)
    if cookie_token:
        payload = decode_session_token(cookie_token)
        if payload:
            return payload, "cookie"

    auth_header = conn.headers.get("Authorization", "")
    if auth_header.startswith("Bearer "):
        bearer_token = auth_header[7:].strip()
        payload = decode_session_token(bearer_token)
        if payload:
            return payload, "bearer"

    query_token = conn.query_params.get("token") if hasattr(conn, "query_params") else None
    if query_token:
        payload = decode_session_token(query_token.strip())
        if payload:
            logger.debug("Deprecated WebSocket query-parameter token auth used; prefer cookie or auth frame")
            return payload, "bearer"

    return None, "none"


def extract_admin_session(request: Request) -> tuple[dict[str, Any] | None, str]:
    """Extract an admin-privileged session (either env-admin, user with role='admin', or static ADMIN_TOKEN Bearer)."""
    payload, mode = extract_session(request)
    if payload and payload.get("role") == "admin":
        return payload, mode
    if settings.admin_token:
        auth_header = request.headers.get("Authorization", "")
        if auth_header.startswith("Bearer "):
            bearer_token = auth_header[7:].strip()
            if bearer_token and hmac.compare_digest(bearer_token, settings.admin_token):
                return {"sub": "admin", "role": "admin"}, "bearer"
    return None, "none"


def _enforce_csrf_if_cookie(request: Request, payload: dict[str, Any], mode: str) -> None:
    if mode == "cookie" and request.method.upper() not in {"GET", "HEAD", "OPTIONS"}:
        csrf_header = request.headers.get("X-CSRF-Token", "").strip()
        expected_csrf = str(payload.get("csrf", ""))
        if not csrf_header or not expected_csrf or not hmac.compare_digest(csrf_header, expected_csrf):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Недійсний CSRF-токен. Оновіть сторінку та спробуйте ще раз.",
            )


def require_user(request: Request) -> dict[str, Any]:
    """FastAPI dependency requiring an authenticated registered participant (with CSRF on mutations)."""
    payload, mode = extract_session(request)
    if not payload or not payload.get("uid"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Потрібен вхід у профіль учасника",
        )
    _enforce_csrf_if_cookie(request, payload, mode)
    return payload


def require_authenticated(request: Request) -> dict[str, Any]:
    """FastAPI dependency allowing either a registered participant or an env-admin (with CSRF on mutations)."""
    payload, mode = extract_session(request)
    if not payload or (not payload.get("uid") and payload.get("role") != "admin"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Потрібен вхід у профіль учасника",
        )
    _enforce_csrf_if_cookie(request, payload, mode)
    return payload


def require_admin(request: Request) -> dict[str, Any]:
    """FastAPI dependency enforcing admin authentication and CSRF checks on mutations."""
    payload, mode = extract_admin_session(request)
    if not payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Потрібна авторизація адміністратора",
        )
    _enforce_csrf_if_cookie(request, payload, mode)
    return payload


def get_client_ip(conn: Request | WebSocket) -> str:
    """Resolve client IP respecting reverse-proxy headers when configured."""
    if settings.trust_proxy_headers:
        cf_ip = conn.headers.get("CF-Connecting-IP")
        if cf_ip and cf_ip.strip():
            return cf_ip.strip()
        xff = conn.headers.get("X-Forwarded-For")
        if xff:
            first = xff.split(",")[0].strip()
            if first:
                return first
    client = getattr(conn, "client", None)
    return client.host if client and client.host else "unknown"


def is_https_request(request: Request) -> bool:
    if settings.trust_proxy_headers:
        proto = request.headers.get("X-Forwarded-Proto", "").split(",")[0].strip().lower()
        if proto == "https":
            return True
    return request.url.scheme == "https"


def validate_client_id(raw: str | None) -> str | None:
    if not raw:
        return None
    cleaned = raw.strip()
    if CLIENT_ID_RE.match(cleaned):
        return cleaned
    return None


def get_client_id_from_request(request: Request) -> str | None:
    return validate_client_id(request.headers.get("X-Client-Id"))


def sanitize_filename(original_name: str, fallback_stem: str = "file") -> str:
    """Strip directory components and dangerous characters while preserving extension."""
    base = Path(original_name or "").name
    stem = Path(base).stem.strip()
    ext = Path(base).suffix.lower()
    safe_stem = SAFE_FILENAME_RE.sub("_", stem).strip(" ._")
    if not safe_stem:
        safe_stem = fallback_stem
    safe_stem = safe_stem[:140]
    safe_ext = re.sub(r"[^a-z0-9.]", "", ext)[:12]
    return f"{safe_stem}{safe_ext}"


def ensure_within_dir(base_dir: Path, target_path: Path) -> Path:
    """Ensure resolved target path is strictly inside base_dir (blocks path traversal)."""
    resolved_base = base_dir.resolve()
    resolved_target = target_path.resolve()
    try:
        resolved_target.relative_to(resolved_base)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Неприпустимий шлях до файлу") from exc
    return resolved_target


_TRACKING_QUERY_PARAMS = frozenset({"si"})


def strip_url_tracking_params(url: str) -> str:
    """Remove tracking query parameters such as `si` from an HTTP(S) URL."""
    parsed = urlparse(url)
    if not parsed.query:
        return url
    filtered = [(k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True) if k.lower() not in _TRACKING_QUERY_PARAMS]
    new_query = urlencode(filtered, doseq=True)
    if new_query == parsed.query:
        return url
    return urlunparse(parsed._replace(query=new_query))


def validate_optional_url(raw: str | None, max_len: int = 500) -> str | None:
    """Validate optional HTTP(S) URL, strip tracking params like `si`, and normalize empty strings to None."""
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise HTTPException(status_code=400, detail="Некоректний формат URL (потрібен http:// або https://)")
    cleaned = strip_url_tracking_params(cleaned)
    if len(cleaned) > max_len:
        raise HTTPException(status_code=400, detail=f"Посилання занадто довге (макс. {max_len} символів)")
    return cleaned


def clean_optional_str(raw: str | None, max_len: int) -> str | None:
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    if len(cleaned) > max_len:
        raise HTTPException(status_code=400, detail=f"Текст перевищує ліміт у {max_len} символів")
    return cleaned


class SlidingWindowRateLimiter:
    """In-memory sliding window rate limiter keyed by clientId or IP with periodic TTL sweeps."""

    def __init__(self) -> None:
        self._buckets: dict[str, tuple[deque[float], float]] = {}
        self._last_sweep: float = 0.0

    def _sweep(self, now: float) -> None:
        self._last_sweep = now
        stale_keys = [
            k
            for k, (q, win) in self._buckets.items()
            if not q or (now - q[-1]) >= win
        ]
        for k in stale_keys:
            self._buckets.pop(k, None)

    def check(self, key: str, limit: int, window_seconds: float) -> bool:
        now = time.monotonic()
        if (now - self._last_sweep) >= 60.0 or len(self._buckets) > 1000:
            self._sweep(now)

        entry = self._buckets.get(key)
        if entry is None:
            if limit <= 0:
                return False
            self._buckets[key] = (deque([now]), window_seconds)
            return True

        bucket, prev_window = entry
        eff_window = max(prev_window, window_seconds) if window_seconds != prev_window else window_seconds
        cutoff = now - window_seconds
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= limit:
            if not bucket:
                self._buckets.pop(key, None)
            else:
                self._buckets[key] = (bucket, eff_window)
            return False
        bucket.append(now)
        self._buckets[key] = (bucket, eff_window)
        return True

    def enforce(self, key: str, limit: int, window_seconds: float, message: str | None = None) -> None:
        if not self.check(key, limit, window_seconds):
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=message or "Занадто багато запитів. Спробуйте трохи пізніше.",
            )

    def reset(self) -> None:
        self._buckets.clear()
        self._last_sweep = 0.0


rate_limiter = SlidingWindowRateLimiter()
