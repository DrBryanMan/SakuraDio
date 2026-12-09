"""Short 30-second audio preview resolver (iTunes Search API -> Deezer API fallback) with caching."""

from __future__ import annotations

import logging
import time
from typing import Any
from urllib.parse import urlparse

import httpx

logger = logging.getLogger(__name__)

ITUNES_SEARCH_URL = "https://itunes.apple.com/search"
DEEZER_SEARCH_URL = "https://api.deezer.com/search"
HTTP_HEADERS = {
    "User-Agent": "SakuraDio/2.0 (Anime Online Radio)",
    "Accept": "application/json",
}

_ALLOWED_PREVIEW_HOST_SUFFIXES = (
    ".mzstatic.com",
    ".apple.com",
    ".dzcdn.net",
    ".deezer.com",
)
_CACHE_TTL_SEC = 24 * 3600.0
_CACHE_NEGATIVE_TTL_SEC = 10 * 60.0
_CACHE_MAX_SIZE = 1000
_preview_cache: dict[str, tuple[float, float, dict[str, str] | None]] = {}


def clear_preview_cache() -> None:
    """Clear in-memory preview URL cache (primarily for tests)."""
    _preview_cache.clear()


def is_allowed_preview_url(raw_url: str | None) -> bool:
    """Strict host allowlist to prevent SSRF when proxying third-party 30s preview streams."""
    if not raw_url:
        return False
    try:
        parsed = urlparse(raw_url.strip())
    except Exception:
        return False
    if parsed.scheme != "https" or not parsed.hostname:
        return False
    host = parsed.hostname.lower()
    return any(host.endswith(suffix) for suffix in _ALLOWED_PREVIEW_HOST_SUFFIXES)


def _cache_get(key: str) -> tuple[bool, dict[str, str] | None]:
    entry = _preview_cache.get(key)
    if entry is None:
        return False, None
    ts, ttl, val = entry
    if time.monotonic() - ts > ttl:
        _preview_cache.pop(key, None)
        return False, None
    return True, val


def _cache_set(key: str, val: dict[str, str] | None) -> None:
    if len(_preview_cache) >= _CACHE_MAX_SIZE:
        evict_count = max(1, _CACHE_MAX_SIZE // 5)
        for old_k in list(_preview_cache.keys())[:evict_count]:
            _preview_cache.pop(old_k, None)
    ttl = _CACHE_TTL_SEC if val is not None else _CACHE_NEGATIVE_TTL_SEC
    _preview_cache[key] = (time.monotonic(), ttl, val)


async def _lookup_itunes(client: httpx.AsyncClient, term: str) -> dict[str, str] | None:
    try:
        resp = await client.get(
            ITUNES_SEARCH_URL,
            params={"term": term, "entity": "song", "limit": "5"},
        )
        if resp.status_code != 200:
            return None
        data = resp.json()
        for item in data.get("results") or []:
            url = str(item.get("previewUrl") or "").strip()
            if is_allowed_preview_url(url):
                return {"url": url, "content_type": "audio/mp4", "source": "itunes"}
    except Exception as exc:
        logger.debug("iTunes preview lookup failed for %r: %s", term, exc)
    return None


async def _lookup_deezer(client: httpx.AsyncClient, term: str) -> dict[str, str] | None:
    try:
        resp = await client.get(
            DEEZER_SEARCH_URL,
            params={"q": term, "limit": "5"},
        )
        if resp.status_code != 200:
            return None
        data = resp.json()
        for item in data.get("data") or []:
            url = str(item.get("preview") or "").strip()
            if is_allowed_preview_url(url):
                return {"url": url, "content_type": "audio/mpeg", "source": "deezer"}
    except Exception as exc:
        logger.debug("Deezer preview lookup failed for %r: %s", term, exc)
    return None


async def resolve_external_preview_url(
    track_id: str,
    *,
    title: str,
    artist_display: str = "",
) -> dict[str, str] | None:
    """Resolve a 30-second preview stream URL from iTunes or Deezer for tracks lacking AnisongDB audio."""
    hit, cached = _cache_get(track_id)
    if hit:
        return cached

    clean_artist = artist_display.strip() if artist_display and artist_display.strip() != "Невідомий" else ""
    clean_title = title.strip()
    if not clean_title:
        return None
    term = f"{clean_artist} {clean_title}".strip()

    async with httpx.AsyncClient(timeout=8.0, headers=HTTP_HEADERS, follow_redirects=True) as client:
        found = await _lookup_itunes(client, term)
        if found is None:
            found = await _lookup_deezer(client, term)
        if found is None and clean_artist:
            found = await _lookup_itunes(client, clean_title)

    _cache_set(track_id, found)
    return found
