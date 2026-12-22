"""YouTube Music search and yt-dlp cached audio stream resolution (inspired by LastMusic)."""

from __future__ import annotations

import asyncio
import difflib
import logging
import re
import threading
import time
import unicodedata
from collections import OrderedDict
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import yt_dlp
from ytmusicapi import YTMusic

from backend.services.audio_meta import normalize_playable_duration
from backend.services.resilience import protected, shared
from backend.services.theme_sources import person_names_match

logger = logging.getLogger(__name__)


class YTMTransientError(RuntimeError):
    """Raised when YouTube Music search or stream extraction fails transiently (network/yt-dlp)."""

STREAM_TTL_SEC = 3.5 * 3600  # googlevideo URLs live ~6h; refresh after 3.5h
STREAM_CACHE_MAX = 300
ALBUM_CACHE_TTL_SEC = 15 * 60
VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
ALBUM_BROWSE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,80}$")
CHANNEL_ID_RE = re.compile(r"^UC[A-Za-z0-9_-]{18,40}$")
HANDLE_RE = re.compile(r"^@[A-Za-z0-9._-]{2,64}$")
_YT_CANONICAL_CHANNEL_RE = re.compile(
    r'(?:youtube\.com/channel/|itemprop="identifier"\s+content=|"externalId"\s*:\s*")(?P<cid>UC[A-Za-z0-9_-]{18,40})'
)

_NOISE_BRACKETS_RE = re.compile(
    r"[\(\[\{]\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer|mv)|"
    r"lyrics?|mv|pv|hd|hq|4k|audio|video|eng(?:lish)?\s*sub|romaji|sub\s*esp|"
    r"full\s*(?:ver(?:sion)?|song)?|album\s*ver(?:sion)?|anime\s*ver(?:sion)?)\s*[\)\]\}]",
    re.IGNORECASE,
)
_ANY_BRACKET_RE = re.compile(r"[\(\[\{][^\)\]\}]*[\)\]\}]")
_NON_WORD_RE = re.compile(r"[^\w]+", re.UNICODE)
_WS_RE = re.compile(r"\s+")
_ARTIST_SPLIT_RE = re.compile(r"\s*(?:,|&|\bfeat\.?|\bft\.?|\bwith\b|\bx\b|/|\+|・|、)\s*", re.IGNORECASE)
_TOPIC_SUFFIX_RE = re.compile(r"\s*-\s*topic\s*$", re.IGNORECASE)

_BAD_VARIANT_KEYWORDS = (
    "cover",
    "karaoke",
    "nightcore",
    "instrumental",
    "off vocal",
    "piano",
    "guitar",
    "acoustic",
    "music box",
    "8-bit",
    "8bit",
    "chiptune",
    "slowed",
    "reverb",
    "sped up",
    "remix",
    "amv",
    "mad",
    "tv size",
    "tv-size",
    "short ver",
    "1 hour",
    "10 hour",
    "loop",
    "reaction",
    "live",
    "orchestra",
    "metal ver",
    "english ver",
)
_BAD_VARIANT_RE = re.compile(
    r"(?<!\w)(?:"
    + "|".join(re.escape(kw) for kw in _BAD_VARIANT_KEYWORDS)
    + r")(?!\w)",
    re.IGNORECASE,
)
_MIN_CANDIDATE_SCORE = 0.78
_MIN_TITLE_SCORE = 0.72
_MIN_ARTIST_SCORE = 0.55


def _norm_text(value: str | None) -> str:
    if not value:
        return ""
    s = unicodedata.normalize("NFKC", str(value)).casefold()
    s = s.replace("'", "").replace("’", "").replace("`", "")
    s = _NON_WORD_RE.sub(" ", s)
    return _WS_RE.sub(" ", s).strip()


def _strip_title_noise(value: str | None) -> str:
    if not value:
        return ""
    return _NOISE_BRACKETS_RE.sub(" ", str(value)).strip()


def _split_artist_names(value: str | None) -> list[str]:
    if not value:
        return []
    raw = _TOPIC_SUFFIX_RE.sub("", str(value).strip())
    if not raw or raw.casefold() in {"невідомий", "unknown", "various artists"}:
        return []
    out: list[str] = [raw]
    for part in _ARTIST_SPLIT_RE.split(raw):
        cleaned = _TOPIC_SUFFIX_RE.sub("", part.strip())
        if cleaned and cleaned not in out:
            out.append(cleaned)
    return out


def _contains_whole_phrase(haystack: str, needle: str) -> bool:
    if not haystack or not needle:
        return False
    return bool(re.search(rf"(?<!\w){re.escape(needle)}(?!\w)", haystack))


def _title_similarity(expected_title: str, cand_title: str) -> float:
    exp_norm = _norm_text(expected_title)
    if not exp_norm:
        return 0.0
    cand_clean = _strip_title_noise(cand_title)
    cand_norm = _norm_text(cand_clean)
    cand_raw_norm = _norm_text(cand_title)
    if not cand_raw_norm:
        return 0.0

    if exp_norm == cand_norm or exp_norm == cand_raw_norm:
        return 1.0

    # Also compare without any parenthetical suffix (e.g. "I'm ALIVE! (Single Version)")
    exp_base = _norm_text(_ANY_BRACKET_RE.sub(" ", expected_title))
    cand_base = _norm_text(_ANY_BRACKET_RE.sub(" ", cand_clean))
    if exp_base and cand_base and exp_base == cand_base:
        return 0.96

    # Handle "Artist - Title" format on YouTube videos
    if " - " in cand_clean:
        after_dash = _norm_text(cand_clean.split(" - ", 1)[1])
        after_dash_base = _norm_text(_ANY_BRACKET_RE.sub(" ", cand_clean.split(" - ", 1)[1]))
        if exp_norm == after_dash or (exp_base and exp_base == after_dash_base):
            return 0.96

    if len(exp_norm) >= 4 and (_contains_whole_phrase(cand_norm, exp_norm) or _contains_whole_phrase(cand_raw_norm, exp_norm)):
        # Give slightly lower score if candidate title has lots of extra unrelated words
        ratio = len(exp_norm) / max(len(cand_norm), 1)
        return 0.84 + 0.12 * min(1.0, ratio)

    # Token overlap + SequenceMatcher
    seq = max(
        difflib.SequenceMatcher(None, exp_norm, cand_norm).ratio(),
        difflib.SequenceMatcher(None, exp_base or exp_norm, cand_base or cand_norm).ratio(),
    )
    exp_toks = set(exp_norm.split())
    cand_toks = set(cand_norm.split())
    if exp_toks and cand_toks:
        overlap = len(exp_toks & cand_toks) / len(exp_toks)
        if overlap == 1.0 and len(exp_toks) >= 2:
            return max(seq, 0.88)
        return max(seq, 0.65 * overlap + 0.35 * seq)
    return seq


def _artist_similarity(expected_artists: list[str], cand_artist: str, cand_title: str) -> float:
    if not expected_artists:
        return 0.75  # No expected artist -> rely on title + anime match
    cand_parts = _split_artist_names(cand_artist)
    if cand_parts and person_names_match(expected_artists, cand_parts):
        return 1.0
    # Check each individual expected artist against candidate artists
    matched_count = 0
    for ea in expected_artists[1:] if len(expected_artists) > 1 else expected_artists:
        if cand_parts and person_names_match([ea], cand_parts):
            matched_count += 1
    if matched_count > 0:
        return 0.92

    # YouTube videos often put the artist in the video title: "BECCA - I'm ALIVE!"
    cand_title_norm = _norm_text(cand_title)
    cand_artist_norm = _norm_text(_TOPIC_SUFFIX_RE.sub("", cand_artist or ""))
    for ea in expected_artists:
        ea_norm = _norm_text(ea)
        if not ea_norm:
            continue
        if len(ea_norm) >= 3 and _contains_whole_phrase(cand_title_norm, ea_norm):
            return 0.85
        if len(ea_norm) >= 4 and cand_artist_norm and _contains_whole_phrase(cand_artist_norm, ea_norm):
            return 0.82
    return 0.0


def score_ytm_candidate(
    candidate: dict[str, Any],
    *,
    title: str,
    artist_display: str = "",
    anime_title: str = "",
) -> float | None:
    """Return match score [0..1+] if candidate reliably matches metadata, or None to reject."""
    cand_title = str(candidate.get("title") or "").strip()
    cand_artist = str(candidate.get("artist") or "").strip()
    if not cand_title or not candidate.get("id"):
        return None

    expected_artists = _split_artist_names(artist_display)
    title_score = _title_similarity(title, cand_title)
    if title_score < _MIN_TITLE_SCORE:
        return None

    # Reject derivative versions (cover, karaoke, nightcore, remix, etc.) using whole-word boundaries
    # so words like "alive" ("live"), "made" ("mad"), or "discover" ("cover") are never falsely rejected.
    exp_low = str(title or "").casefold()
    cand_low = cand_title.casefold()
    for match in _BAD_VARIANT_RE.finditer(cand_low):
        kw = match.group(0)
        if not re.search(rf"(?<!\w){re.escape(kw)}(?!\w)", exp_low):
            return None

    # Basic duration sanity (ignore tiny previews/clips or long compilations)
    raw_dur = int(candidate.get("duration") or 0)
    if raw_dur > 0 and (raw_dur < 45 or raw_dur > 720):
        return None

    artist_score = _artist_similarity(expected_artists, cand_artist, cand_title)
    if expected_artists and artist_score < _MIN_ARTIST_SCORE:
        # Allow fallback ONLY when candidate explicitly mentions the anime title AND title matches strongly
        anime_norm = _norm_text(_ANY_BRACKET_RE.sub(" ", anime_title))
        cand_title_norm = _norm_text(cand_title)
        if not (len(anime_norm) >= 4 and title_score >= 0.86 and _contains_whole_phrase(cand_title_norm, anime_norm)):
            return None
        artist_score = 0.65

    type_bonus = 0.08 if candidate.get("type") == "song" else 0.0
    total = (0.55 * title_score + 0.45 * artist_score) + type_bonus
    return round(total, 4) if total >= _MIN_CANDIDATE_SCORE else None


def pick_best_ytm_candidate(
    candidates: list[dict[str, Any]],
    *,
    title: str,
    artist_display: str = "",
    anime_title: str = "",
) -> tuple[dict[str, Any] | None, float]:
    best_item: dict[str, Any] | None = None
    best_score = 0.0
    for item in candidates or []:
        sc = score_ytm_candidate(
            item,
            title=title,
            artist_display=artist_display,
            anime_title=anime_title,
        )
        if sc is not None and sc > best_score:
            best_score = sc
            best_item = item
    return best_item, best_score


class BoundedLRUCache:
    """Thread-safe LRU cache with optional TTL."""

    def __init__(self, maxsize: int = 300, ttl: float | None = None) -> None:
        self.maxsize = max(1, maxsize)
        self.ttl = ttl
        self._data: OrderedDict[str, tuple[Any, float]] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: str, default: Any = None) -> Any:
        with self._lock:
            item = self._data.get(key)
            if item is None:
                return default
            value, ts = item
            if self.ttl is not None and (time.time() - ts) >= self.ttl:
                self._data.pop(key, None)
                return default
            self._data.move_to_end(key)
            return value

    def set(self, key: str, value: Any) -> None:
        with self._lock:
            now = time.time()
            if key in self._data:
                self._data.move_to_end(key)
            self._data[key] = (value, now)
            while len(self._data) > self.maxsize:
                self._data.popitem(last=False)

    def delete(self, key: str) -> None:
        with self._lock:
            self._data.pop(key, None)

    def snapshot_valid(self) -> dict[str, Any]:
        """Return shallow copy of all non-expired entries in LRU order."""
        now = time.time()
        with self._lock:
            out: dict[str, Any] = {}
            for key, (value, ts) in list(self._data.items()):
                if self.ttl is not None and (now - ts) >= self.ttl:
                    self._data.pop(key, None)
                    continue
                out[key] = value
            return out


def extract_video_id(raw: str | None) -> str | None:
    """Parse a YouTube/YouTube Music video ID from a URL or bare ID."""
    if not raw:
        return None
    cleaned = raw.strip()
    if VIDEO_ID_RE.match(cleaned):
        return cleaned
    try:
        parsed = urlparse(cleaned)
        host = (parsed.hostname or "").lower()
        if host in {"youtu.be"}:
            candidate = parsed.path.lstrip("/").split("/")[0]
            return candidate if VIDEO_ID_RE.match(candidate) else None
        if host.endswith("youtube.com"):
            qs = parse_qs(parsed.query)
            if "v" in qs and qs["v"]:
                candidate = qs["v"][0].strip()
                if VIDEO_ID_RE.match(candidate):
                    return candidate
            parts = [p for p in parsed.path.split("/") if p]
            if len(parts) >= 2 and parts[0] in {"shorts", "embed", "live"}:
                candidate = parts[1]
                if VIDEO_ID_RE.match(candidate):
                    return candidate
    except Exception:
        return None
    return None


def ytm_watch_url(video_id: str) -> str:
    return f"https://music.youtube.com/watch?v={video_id}"


def ytm_channel_url(channel_id: str) -> str:
    return f"https://music.youtube.com/channel/{channel_id}"


def extract_ytm_channel_id(raw: str | None) -> str | None:
    """Parse a YouTube/YouTube Music artist channel ID (`UC...`) from a URL or bare ID."""
    if not raw:
        return None
    cleaned = raw.strip()
    if CHANNEL_ID_RE.match(cleaned):
        return cleaned
    try:
        parsed = urlparse(cleaned)
        host = (parsed.hostname or "").lower()
        if host.endswith("youtube.com"):
            parts = [p for p in parsed.path.split("/") if p]
            if len(parts) >= 2 and parts[0] in {"channel", "browse"}:
                candidate = parts[1].strip()
                if CHANNEL_ID_RE.match(candidate):
                    return candidate
    except Exception:
        return None
    return None


def extract_ytm_handle(raw: str | None) -> str | None:
    """Parse a YouTube `@handle` from a URL or bare handle string."""
    if not raw:
        return None
    cleaned = raw.strip()
    if HANDLE_RE.match(cleaned):
        return cleaned
    try:
        parsed = urlparse(cleaned)
        host = (parsed.hostname or "").lower()
        if host.endswith("youtube.com"):
            parts = [p for p in parsed.path.split("/") if p]
            if parts and HANDLE_RE.match(parts[0]):
                return parts[0]
    except Exception:
        return None
    return None


def _upgrade_thumb(thumbnails: list[dict[str, Any]] | None) -> str | None:
    if not thumbnails:
        return None
    url = thumbnails[-1].get("url")
    if not url:
        return None
    return re.sub(r"=w\d+-h\d+", "=w544-h544", str(url))


def _pick_wide_banner_thumb(thumbnails: list[dict[str, Any]] | None) -> str | None:
    if not thumbnails:
        return None
    wide = [
        t for t in thumbnails
        if isinstance(t, dict) and t.get("url") and int(t.get("width") or 0) > int(t.get("height") or 0)
    ]
    pool = wide or [t for t in thumbnails if isinstance(t, dict) and t.get("url")]
    if not pool:
        return None
    best = max(pool, key=lambda t: (int(t.get("width") or 0), int(t.get("height") or 0)))
    return str(best.get("url") or "").strip() or None


class YTMService:
    """Async wrapper over ytmusicapi and yt-dlp with stream caching and deduplication."""

    def __init__(self) -> None:
        self._ytm_client: YTMusic | None = None
        self._ytm_init_lock = threading.Lock()
        self._stream_cache = BoundedLRUCache(maxsize=STREAM_CACHE_MAX, ttl=STREAM_TTL_SEC)
        self._album_search_cache = BoundedLRUCache(maxsize=150, ttl=ALBUM_CACHE_TTL_SEC)
        self._album_detail_cache = BoundedLRUCache(maxsize=150, ttl=ALBUM_CACHE_TTL_SEC)
        self._key_locks_guard = threading.Lock()
        self._key_locks: OrderedDict[str, threading.Lock] = OrderedDict()
        self._prefetch_tasks: dict[str, asyncio.Task[Any]] = {}
        self._stream_cache_loaded_for: str | None = None
        self._stream_cache_dirty = False
        self._stream_cache_last_save = 0.0

    def _stream_cache_path(self):
        from backend.config import settings

        return settings.media_dir.parent / "ytm_stream_cache.json"

    def _ensure_stream_cache_loaded(self) -> None:
        path = self._stream_cache_path()
        path_key = str(path)
        if self._stream_cache_loaded_for == path_key:
            return
        self._stream_cache_loaded_for = path_key
        from backend.services.radio_settings import load_json_dict

        raw = load_json_dict(path)
        now = time.time()
        for vid, entry in raw.items():
            if not isinstance(entry, dict):
                continue
            ts = entry.get("ts")
            if isinstance(ts, (int, float)) and (now - float(ts)) < STREAM_TTL_SEC and entry.get("url"):
                self._stream_cache.set(str(vid), entry)

    def flush_stream_cache(self, *, force: bool = True) -> None:
        if not force and not self._stream_cache_dirty:
            return
        now = time.monotonic()
        if not force and (now - self._stream_cache_last_save) < 10.0:
            return
        self._stream_cache_dirty = False
        self._stream_cache_last_save = now
        try:
            from backend.services.radio_settings import write_json_atomic

            payload = self._stream_cache.snapshot_valid()
            write_json_atomic(self._stream_cache_path(), payload, indent=None)
        except Exception as exc:
            logger.debug("Failed to persist ytm_stream_cache.json: %s", exc)

    def _get_ytm(self) -> YTMusic:
        if self._ytm_client is None:
            with self._ytm_init_lock:
                if self._ytm_client is None:
                    self._ytm_client = YTMusic()
        return self._ytm_client

    def _get_key_lock(self, key: str) -> threading.Lock:
        with self._key_locks_guard:
            if key in self._key_locks:
                self._key_locks.move_to_end(key)
                return self._key_locks[key]
            lock = threading.Lock()
            self._key_locks[key] = lock
            if len(self._key_locks) > 512:
                for k in list(self._key_locks.keys()):
                    if len(self._key_locks) <= 512:
                        break
                    if k != key and not self._key_locks[k].locked():
                        self._key_locks.pop(k, None)
            return lock

    def _search_sync(
        self,
        query_str: str,
        search_filter: str = "songs",
        limit: int = 10,
        *,
        raise_on_error: bool = False,
    ) -> list[dict[str, Any]]:
        if not query_str.strip():
            return []
        safe_filter = search_filter if search_filter in {"songs", "videos"} else "songs"
        safe_limit = max(1, min(int(limit or 10), 25))
        out: list[dict[str, Any]] = []
        try:
            results = self._get_ytm().search(query_str.strip(), filter=safe_filter, limit=safe_limit)
            for item in results or []:
                vid = item.get("videoId")
                if not vid:
                    continue
                artists_list = [
                    a.get("name")
                    for a in (item.get("artists") or [])
                    if isinstance(a, dict) and a.get("name")
                ]
                artist_name = ", ".join(artists_list)
                title = item.get("title") or ""
                duration = int(item.get("duration_seconds") or 0)
                out.append(
                    {
                        "id": vid,
                        "title": title,
                        "artist": artist_name,
                        "duration": duration,
                        "thumbnail": _upgrade_thumb(item.get("thumbnails")),
                        "type": "video" if safe_filter == "videos" else "song",
                        "url": ytm_watch_url(vid),
                    }
                )
        except Exception as exc:
            logger.warning("YTMusic search error for %r (%s): %s", query_str, safe_filter, exc)
            if raise_on_error:
                raise YTMTransientError(f"YTMusic search failed for {query_str!r}: {exc}") from exc
        return out

    def _ytdlp_search_first_sync(self, query_str: str, *, raise_on_error: bool = False) -> dict[str, Any] | None:
        if not query_str.strip():
            return None
        opts = {
            "quiet": True,
            "no_warnings": True,
            "extract_flat": True,
            "noplaylist": True,
        }
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(f"ytsearch1:{query_str.strip()}", download=False)
                entries = info.get("entries") or []
                first = entries[0] if entries else None
                if first and first.get("id"):
                    vid = str(first["id"])
                    return {
                        "id": vid,
                        "title": first.get("title") or "",
                        "artist": first.get("uploader") or first.get("channel") or "",
                        "duration": int(first.get("duration") or 0),
                        "thumbnail": first.get("thumbnail"),
                        "type": "video",
                        "url": ytm_watch_url(vid),
                    }
        except Exception as exc:
            logger.warning("yt-dlp ytsearch1 fallback failed for %r: %s", query_str, exc)
            if raise_on_error:
                raise YTMTransientError(f"yt-dlp search failed for {query_str!r}: {exc}") from exc
        return None

    def _extract_stream_sync(self, video_id: str, *, force: bool = False) -> dict[str, Any] | None:
        with self._get_key_lock(f"stream:{video_id}"):
            if not force:
                self._ensure_stream_cache_loaded()
                cached = self._stream_cache.get(video_id)
                if cached and (time.time() - cached["ts"] < STREAM_TTL_SEC):
                    return cached

            url = f"https://www.youtube.com/watch?v={video_id}"
            ydl_opts = {
                "quiet": True,
                "no_warnings": True,
                "noplaylist": True,
            }
            try:
                with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                    info = ydl.extract_info(url, download=False)
            except Exception as exc:
                logger.warning("yt-dlp extract_info failed for %s: %s", video_id, exc)
                return None

            formats = info.get("formats") or []
            https_fmts = [f for f in formats if f.get("protocol") == "https" and f.get("url")]
            if not https_fmts:
                https_fmts = [f for f in formats if f.get("url")]

            # Prefer audio-only m4a for fast HTTP Range seeking across all browsers
            aud_fmts = [f for f in https_fmts if f.get("acodec") != "none" and f.get("vcodec") == "none"]
            if not aud_fmts:
                aud_fmts = [f for f in https_fmts if f.get("acodec") != "none"]
            if not aud_fmts:
                return None

            aud_fmts.sort(key=lambda f: (f.get("ext") == "m4a", f.get("abr") or 0, f.get("tbr") or 0))
            best = aud_fmts[-1]
            ext = best.get("ext") or "m4a"
            content_type = "audio/mp4" if ext in {"m4a", "mp4"} else f"audio/{ext}"
            duration = normalize_playable_duration(info.get("duration"))
            base_headers = dict(info.get("http_headers") or {})

            # Pick best browser-friendly video stream (<= 720p H.264 MP4 preferred for fast seeking)
            vid_fmts = [f for f in https_fmts if f.get("vcodec") not in {None, "none"}]
            video_entry: dict[str, Any] | None = None
            if vid_fmts:
                cap_fmts = [f for f in vid_fmts if 0 < (f.get("height") or 0) <= 720] or vid_fmts
                cap_fmts.sort(
                    key=lambda f: (
                        str(f.get("vcodec") or "").startswith("avc1"),
                        f.get("ext") == "mp4",
                        f.get("height") or 0,
                        f.get("tbr") or 0,
                    )
                )
                best_v = cap_fmts[-1]
                v_ext = best_v.get("ext") or "mp4"
                video_entry = {
                    "url": best_v["url"],
                    "headers": dict(best_v.get("http_headers") or base_headers),
                    "content_type": "video/mp4" if v_ext == "mp4" else f"video/{v_ext}",
                }

            entry = {
                "videoId": video_id,
                "url": best["url"],
                "headers": dict(best.get("http_headers") or base_headers),
                "content_type": content_type,
                "video": video_entry,
                "duration": duration,
                "title": info.get("title") or "",
                "ts": time.time(),
            }
            self._stream_cache.set(video_id, entry)
            self._stream_cache_dirty = True
            self.flush_stream_cache(force=False)
            return entry

    def _search_albums_sync(self, query_str: str, limit: int = 8) -> list[dict[str, Any]]:
        cleaned = query_str.strip()
        if not cleaned:
            return []
        safe_limit = max(1, min(int(limit or 8), 20))
        cache_key = f"{cleaned.lower()}:{safe_limit}"
        cached = self._album_search_cache.get(cache_key)
        if cached is not None:
            return [dict(item, artists=list(item.get("artists") or [])) for item in cached]

        out: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        try:
            results = self._get_ytm().search(cleaned, filter="albums", limit=safe_limit)
            for item in results or []:
                if not isinstance(item, dict):
                    continue
                browse_id = str(item.get("browseId") or "").strip()
                if not browse_id or not ALBUM_BROWSE_ID_RE.match(browse_id) or browse_id in seen_ids:
                    continue
                title = str(item.get("title") or "").strip()
                if not title:
                    continue
                seen_ids.add(browse_id)
                artists_list = [
                    str(a.get("name")).strip()
                    for a in (item.get("artists") or [])
                    if isinstance(a, dict) and str(a.get("name") or "").strip()
                ]
                year_raw = str(item.get("year") or "").strip()
                year = year_raw if year_raw.isdigit() else None
                out.append(
                    {
                        "browseId": browse_id,
                        "title": title,
                        "artists": artists_list,
                        "artistDisplay": ", ".join(artists_list),
                        "year": year,
                        "thumbnail": _upgrade_thumb(item.get("thumbnails")),
                        "url": f"https://music.youtube.com/browse/{browse_id}",
                    }
                )
                if len(out) >= safe_limit:
                    break
            self._album_search_cache.set(cache_key, out)
        except Exception as exc:
            logger.warning("YTMusic album search error for %r: %s", cleaned, exc)
        return [dict(item, artists=list(item.get("artists") or [])) for item in out]

    def _get_album_tracks_sync(self, browse_id: str) -> dict[str, Any] | None:
        cleaned_id = str(browse_id or "").strip()
        if not cleaned_id or not ALBUM_BROWSE_ID_RE.match(cleaned_id):
            return None
        cached = self._album_detail_cache.get(cleaned_id)
        if cached is not None:
            return {
                **cached,
                "artists": list(cached.get("artists") or []),
                "tracks": [dict(tr, artists=list(tr.get("artists") or [])) for tr in (cached.get("tracks") or [])],
            }

        try:
            data = self._get_ytm().get_album(cleaned_id)
        except Exception as exc:
            logger.warning("YTMusic get_album failed for %s: %s", cleaned_id, exc)
            return None
        if not isinstance(data, dict):
            return None

        album_title = str(data.get("title") or "").strip()
        album_artists = [
            str(a.get("name")).strip()
            for a in (data.get("artists") or [])
            if isinstance(a, dict) and str(a.get("name") or "").strip()
        ]
        fallback_artists = [a for a in album_artists if a.lower() != "various artists"]
        year_raw = str(data.get("year") or "").strip()
        year = year_raw if year_raw.isdigit() else None
        thumbnail = _upgrade_thumb(data.get("thumbnails"))

        tracks: list[dict[str, Any]] = []
        for idx, tr in enumerate(data.get("tracks") or [], start=1):
            if not isinstance(tr, dict):
                continue
            tr_title = str(tr.get("title") or "").strip()
            if not tr_title:
                continue
            raw_vid = str(tr.get("videoId") or "").strip()
            vid = raw_vid if VIDEO_ID_RE.match(raw_vid) else None
            tr_artists = [
                str(a.get("name")).strip()
                for a in (tr.get("artists") or [])
                if isinstance(a, dict) and str(a.get("name") or "").strip()
            ]
            if not tr_artists and fallback_artists:
                tr_artists = list(fallback_artists)
            raw_dur = tr.get("duration_seconds")
            dur: int | None = None
            if raw_dur is not None:
                try:
                    d_int = int(raw_dur)
                    if d_int > 0:
                        dur = d_int
                except (TypeError, ValueError):
                    dur = None
            raw_num = tr.get("trackNumber")
            try:
                tr_num = int(raw_num) if raw_num is not None and int(raw_num) > 0 else idx
            except (TypeError, ValueError):
                tr_num = idx
            tracks.append(
                {
                    "trackNumber": tr_num,
                    "title": tr_title,
                    "artists": tr_artists,
                    "artistDisplay": ", ".join(tr_artists),
                    "videoId": vid,
                    "url": ytm_watch_url(vid) if vid else None,
                    "duration": dur,
                    "album": album_title or None,
                }
            )

        payload = {
            "browseId": cleaned_id,
            "title": album_title or cleaned_id,
            "artists": album_artists,
            "artistDisplay": ", ".join(album_artists),
            "year": year,
            "thumbnail": thumbnail,
            "url": f"https://music.youtube.com/browse/{cleaned_id}",
            "trackCount": len(tracks),
            "tracks": tracks,
        }
        self._album_detail_cache.set(cleaned_id, payload)
        return {
            **payload,
            "artists": list(payload["artists"]),
            "tracks": [dict(tr, artists=list(tr.get("artists") or [])) for tr in payload["tracks"]],
        }

    async def search(
        self,
        query_str: str,
        search_filter: str = "songs",
        limit: int = 10,
        *,
        raise_on_error: bool = False,
    ) -> list[dict[str, Any]]:
        try:
            return await protected("YTM", lambda: asyncio.to_thread(
                self._search_sync, query_str, search_filter, limit, raise_on_error=True),
                is_ok=lambda _: True)
        except (httpx.ConnectError, YTMTransientError) as exc:
            if raise_on_error:
                raise YTMTransientError(str(exc)) from exc
            return []

    async def search_albums(self, query_str: str, limit: int = 8) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._search_albums_sync, query_str, limit)

    async def get_album_tracks(self, browse_id: str) -> dict[str, Any] | None:
        return await asyncio.to_thread(self._get_album_tracks_sync, browse_id)

    async def extract_stream_info(self, video_id: str, *, force: bool = False) -> dict[str, Any] | None:
        self._ensure_stream_cache_loaded()
        if not force and (cached := self._stream_cache.get(video_id)) and time.time() - cached['ts'] < STREAM_TTL_SEC:
            return cached

        async def fetch():
            try:
                return await protected("YTM", lambda: asyncio.to_thread(
                    self._extract_stream_sync, video_id, force=force))
            except httpx.ConnectError:
                return None

        return await shared((self, video_id, force), fetch)

    async def extract_video_stream_info(self, video_id: str, *, force: bool = False) -> dict[str, Any] | None:
        entry = await self.extract_stream_info(video_id, force=force)
        if not entry:
            return None
        vid = entry.get("video")
        if not vid or not vid.get("url"):
            return None
        return {
            "videoId": video_id,
            "url": vid["url"],
            "headers": vid.get("headers") or {},
            "content_type": vid.get("content_type") or "video/mp4",
            "duration": entry.get("duration"),
        }

    @staticmethod
    def _build_artist_metadata_from_detail(
        browse_id: str,
        detail: dict[str, Any] | None,
        *,
        fallback_photo: str | None = None,
    ) -> dict[str, Any]:
        photo = fallback_photo
        banner: str | None = None
        bio: str | None = None
        subscribers: str | None = None
        name: str | None = None
        ytm_channel_id = browse_id

        if isinstance(detail, dict):
            banner = _pick_wide_banner_thumb(detail.get("thumbnails"))
            if not photo:
                photo = _upgrade_thumb(detail.get("thumbnails"))
            raw_name = str(detail.get("name") or "").strip()
            name = raw_name[:200] if raw_name else None
            raw_desc = str(detail.get("description") or "").strip()
            bio = raw_desc[:2500] if raw_desc else None
            raw_subs = str(detail.get("subscribers") or "").strip()
            subscribers = raw_subs[:40] if raw_subs else None
            if detail.get("channelId"):
                cand_cid = str(detail["channelId"]).strip()[:64]
                if CHANNEL_ID_RE.match(cand_cid):
                    ytm_channel_id = cand_cid

        return {
            "name": name,
            "photo": photo,
            "banner": banner,
            "bio": bio,
            "subscribers": subscribers,
            "ytmChannelId": ytm_channel_id,
            "linkYoutubeMusic": ytm_channel_url(ytm_channel_id),
        }

    def _fetch_artist_metadata_by_channel_sync(self, channel_id: str) -> dict[str, Any] | None:
        cid = extract_ytm_channel_id(channel_id)
        if not cid:
            return None
        try:
            detail = self._get_ytm().get_artist(cid)
        except Exception as exc:
            logger.warning("YTMusic get_artist failed for %s: %s", cid, exc)
            return None
        if not isinstance(detail, dict) or not (detail.get("name") or detail.get("channelId") or detail.get("thumbnails")):
            return None
        return self._build_artist_metadata_from_detail(cid, detail)

    async def fetch_artist_metadata_by_channel(self, channel_id: str) -> dict[str, Any] | None:
        return await asyncio.to_thread(self._fetch_artist_metadata_by_channel_sync, channel_id)

    async def resolve_artist_channel_id(self, raw: str | None) -> str | None:
        """Resolve a YTM/YT channel URL, bare `UC...` ID, or `@handle` into a `UC...` channel ID."""
        direct = extract_ytm_channel_id(raw)
        if direct:
            return direct
        handle = extract_ytm_handle(raw)
        if not handle:
            return None
        url = f"https://www.youtube.com/{handle}"
        try:
            async with httpx.AsyncClient(
                timeout=10.0,
                follow_redirects=True,
                headers={
                    "User-Agent": (
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
                    ),
                    "Accept-Language": "en-US,en;q=0.9",
                },
                cookies={"SOCS": "CAI"},
            ) as client:
                resp = await client.get(url)
                if resp.status_code != 200:
                    return None
                match = _YT_CANONICAL_CHANNEL_RE.search(resp.text)
                if match:
                    return match.group("cid")
        except Exception as exc:
            logger.warning("Failed to resolve YouTube handle %s: %s", handle, exc)
        return None

    def _search_artists_sync(self, query_str: str, limit: int = 10) -> list[dict[str, Any]]:
        cleaned = str(query_str or "").strip()
        if not cleaned:
            return []
        safe_limit = max(1, min(int(limit or 10), 20))
        try:
            results = self._get_ytm().search(cleaned, filter="artists", limit=safe_limit) or []
        except Exception as exc:
            logger.warning("YTMusic artist search failed for %r: %s", cleaned, exc)
            return []

        out: list[dict[str, Any]] = []
        seen: set[str] = set()
        for res in results:
            if not isinstance(res, dict):
                continue
            bid = str(res.get("browseId") or "").strip()
            if not bid or not CHANNEL_ID_RE.match(bid) or bid in seen:
                continue
            name = str(res.get("artist") or res.get("name") or "").strip()
            if not name:
                continue
            seen.add(bid)
            subs_raw = str(res.get("subscribers") or "").strip()
            out.append(
                {
                    "channelId": bid,
                    "name": name,
                    "photo": _upgrade_thumb(res.get("thumbnails")),
                    "subscribers": subs_raw[:40] if subs_raw else None,
                    "url": ytm_channel_url(bid),
                    "source": "search",
                }
            )
        return out

    async def search_artists(self, query_str: str, limit: int = 10) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._search_artists_sync, query_str, limit)

    def _detect_artist_channels_from_tracks_sync(
        self,
        video_ids: list[str],
        *,
        expected_name: str = "",
        expected_alias: str | None = None,
    ) -> list[dict[str, Any]]:
        ytm = self._get_ytm()
        queries = [str(x).strip() for x in (expected_name, expected_alias) if str(x or "").strip()]
        counts: dict[str, int] = {}
        matched_counts: dict[str, int] = {}
        names_by_cid: dict[str, str] = {}

        unique_vids: list[str] = []
        for vid in video_ids:
            v = str(vid or "").strip()
            if v and VIDEO_ID_RE.match(v) and v not in unique_vids:
                unique_vids.append(v)
            if len(unique_vids) >= 3:
                break

        for vid in unique_vids:
            try:
                wp = ytm.get_watch_playlist(videoId=vid, limit=1) or {}
            except Exception as exc:
                logger.debug("YTMusic get_watch_playlist failed for %s: %s", vid, exc)
                continue
            tracks = wp.get("tracks") or []
            if not tracks or not isinstance(tracks[0], dict):
                continue
            for art in tracks[0].get("artists") or []:
                if not isinstance(art, dict):
                    continue
                cid = str(art.get("id") or "").strip()
                aname = str(art.get("name") or "").strip()
                if not cid or not CHANNEL_ID_RE.match(cid):
                    continue
                counts[cid] = counts.get(cid, 0) + 1
                if aname and cid not in names_by_cid:
                    names_by_cid[cid] = aname
                if queries and aname and person_names_match(queries, [aname]):
                    matched_counts[cid] = matched_counts.get(cid, 0) + 1

        ranked_cids = sorted(
            counts.keys(),
            key=lambda c: (matched_counts.get(c, 0), counts[c]),
            reverse=True,
        )
        # If we have name-matched channels, prioritize those; otherwise take top 2
        if matched_counts:
            ranked_cids = [c for c in ranked_cids if matched_counts.get(c, 0) > 0][:2]
        else:
            ranked_cids = ranked_cids[:2]

        out: list[dict[str, Any]] = []
        for cid in ranked_cids:
            meta = self._fetch_artist_metadata_by_channel_sync(cid)
            out.append(
                {
                    "channelId": (meta or {}).get("ytmChannelId") or cid,
                    "name": (meta or {}).get("name") or names_by_cid.get(cid) or expected_name or cid,
                    "photo": (meta or {}).get("photo"),
                    "subscribers": (meta or {}).get("subscribers"),
                    "url": (meta or {}).get("linkYoutubeMusic") or ytm_channel_url(cid),
                    "source": "tracks",
                }
            )
        return out

    async def detect_artist_channels_from_tracks(
        self,
        video_ids: list[str],
        *,
        expected_name: str = "",
        expected_alias: str | None = None,
    ) -> list[dict[str, Any]]:
        return await asyncio.to_thread(
            self._detect_artist_channels_from_tracks_sync,
            video_ids,
            expected_name=expected_name,
            expected_alias=expected_alias,
        )

    def _fetch_artist_metadata_sync(self, name: str, alias: str | None = None) -> dict[str, Any] | None:
        queries: list[str] = []
        for cand in (name, alias):
            cleaned = str(cand or "").strip()
            if cleaned and cleaned not in queries:
                queries.append(cleaned)
        if not queries:
            return None

        ytm = self._get_ytm()
        matched_item: dict[str, Any] | None = None
        for q in queries:
            try:
                results = ytm.search(q, filter="artists", limit=5) or []
            except Exception as exc:
                logger.warning("YTMusic artist search failed for %r: %s", q, exc)
                continue
            for res in results:
                if not isinstance(res, dict):
                    continue
                cand_name = str(res.get("artist") or res.get("name") or "").strip()
                if cand_name and person_names_match(queries, [cand_name]):
                    matched_item = res
                    break
            if matched_item:
                break

        if not matched_item or not matched_item.get("browseId"):
            return None

        browse_id = str(matched_item["browseId"]).strip()
        fallback_photo = _upgrade_thumb(matched_item.get("thumbnails"))
        detail: dict[str, Any] | None = None
        try:
            raw_detail = ytm.get_artist(browse_id)
            if isinstance(raw_detail, dict):
                detail = raw_detail
        except Exception as exc:
            logger.warning("YTMusic get_artist failed for %s (%r): %s", browse_id, queries[0], exc)

        return self._build_artist_metadata_from_detail(browse_id, detail, fallback_photo=fallback_photo)

    async def fetch_artist_metadata(self, name: str, *, alias: str | None = None) -> dict[str, Any] | None:
        return await asyncio.to_thread(self._fetch_artist_metadata_sync, name, alias)

    def _get_artist_discography_sync(
        self,
        *,
        channel_id: str | None = None,
        name: str = "",
        alias: str | None = None,
    ) -> dict[str, Any]:
        ytm = self._get_ytm()
        cid = str(channel_id or "").strip() or None

        if not cid:
            queries = [str(x).strip() for x in (name, alias) if str(x or "").strip()]
            matched: dict[str, Any] | None = None
            for q in queries:
                try:
                    results = ytm.search(q, filter="artists", limit=5) or []
                except Exception as exc:
                    logger.warning("YTMusic artist search failed for %r: %s", q, exc)
                    continue
                for res in results:
                    if not isinstance(res, dict) or not res.get("browseId"):
                        continue
                    cand_name = str(res.get("artist") or res.get("name") or "").strip()
                    if cand_name and person_names_match(queries, [cand_name]):
                        matched = res
                        break
                if matched:
                    break
            if not matched and queries:
                # Fallback to first artist result if strict name match didn't trigger
                try:
                    results = ytm.search(queries[0], filter="artists", limit=1) or []
                    if results and isinstance(results[0], dict) and results[0].get("browseId"):
                        matched = results[0]
                except Exception:
                    matched = None
            if matched:
                cid = str(matched["browseId"]).strip()

        if not cid:
            return {"channelId": None, "artistName": name or alias or "", "albums": [], "singles": []}

        try:
            detail = ytm.get_artist(cid) or {}
        except Exception as exc:
            logger.warning("YTMusic get_artist failed for %s: %s", cid, exc)
            return {"channelId": cid, "artistName": name or alias or "", "albums": [], "singles": []}

        resolved_cid = str(detail.get("channelId") or cid).strip()[:64]
        artist_name = str(detail.get("name") or name or alias or "").strip()

        def _extract_section(sec: Any, default_type: str) -> list[dict[str, Any]]:
            if not isinstance(sec, dict):
                return []
            raw_list = sec.get("results") or []
            if sec.get("browseId") and sec.get("params"):
                try:
                    full = ytm.get_artist_albums(sec["browseId"], sec["params"])
                    if isinstance(full, list) and full:
                        raw_list = full
                except Exception as exc:
                    logger.warning("YTMusic get_artist_albums failed for %s: %s", cid, exc)

            out: list[dict[str, Any]] = []
            seen: set[str] = set()
            for item in raw_list:
                if not isinstance(item, dict):
                    continue
                bid = str(item.get("browseId") or "").strip()
                title = str(item.get("title") or "").strip()
                if not bid or not title or bid in seen:
                    continue
                seen.add(bid)
                raw_type = str(item.get("type") or "").strip()
                low_type = raw_type.lower()
                if "upcoming" in low_type:
                    continue
                if "ep" in low_type.split():
                    rel_type = "ep"
                elif "single" in low_type:
                    rel_type = "single"
                elif "album" in low_type:
                    rel_type = "album"
                else:
                    rel_type = default_type

                year_val: int | None = None
                raw_yr = item.get("year")
                if raw_yr is not None:
                    try:
                        year_val = int(str(raw_yr)[:4])
                    except (TypeError, ValueError):
                        year_val = None

                out.append(
                    {
                        "browseId": bid,
                        "title": title,
                        "releaseType": rel_type,
                        "rawType": raw_type or rel_type.upper(),
                        "year": year_val,
                        "cover": _upgrade_thumb(item.get("thumbnails")),
                    }
                )
            return out

        albums = _extract_section(detail.get("albums"), "album")
        singles = _extract_section(detail.get("singles"), "single")
        return {
            "channelId": resolved_cid,
            "artistName": artist_name,
            "albums": albums,
            "singles": singles,
        }

    async def get_artist_discography(
        self,
        *,
        channel_id: str | None = None,
        name: str = "",
        alias: str | None = None,
    ) -> dict[str, Any]:
        return await asyncio.to_thread(
            self._get_artist_discography_sync,
            channel_id=channel_id,
            name=name,
            alias=alias,
        )

    def invalidate_stream(self, video_id: str) -> None:
        self._stream_cache.delete(video_id)
        self._stream_cache_dirty = True
        try:
            from backend.services.media_cache import ytm_audio_cache

            ytm_audio_cache.invalidate(video_id)
        except Exception:
            pass

    def _get_song_metadata_sync(self, video_id: str) -> dict[str, Any] | None:
        clean_id = extract_video_id(video_id)
        if not clean_id:
            return None
        try:
            data = self._get_ytm().get_song(clean_id)
        except Exception as exc:
            logger.debug("YTMusic get_song failed for %s: %s", clean_id, exc)
            return None
        if not isinstance(data, dict):
            return None
        playability = data.get("playabilityStatus") or {}
        if str(playability.get("status") or "").upper() not in {"", "OK"}:
            return None
        details = data.get("videoDetails") or {}
        if not isinstance(details, dict):
            return None
        title = str(details.get("title") or "").strip()
        if not title:
            return None
        author = str(details.get("author") or "").strip()
        try:
            duration = int(details.get("lengthSeconds") or 0)
        except (TypeError, ValueError):
            duration = 0
        music_video_type = str(details.get("musicVideoType") or "")
        kind = "song" if "ATV" in music_video_type else "video"
        return {
            "id": clean_id,
            "title": title,
            "artist": author,
            "duration": duration,
            "type": kind,
            "url": ytm_watch_url(clean_id),
        }

    async def get_song_metadata(self, video_id: str) -> dict[str, Any] | None:
        return await asyncio.to_thread(self._get_song_metadata_sync, video_id)

    async def find_best_candidate(
        self,
        title: str,
        artist_display: str = "",
        anime_title: str = "",
        *,
        exclude_video_ids: set[str] | None = None,
    ) -> tuple[dict[str, Any] | None, float]:
        """Search YTM and return the highest-scoring strictly validated candidate (no stream extraction)."""
        clean_artist = artist_display.strip() if artist_display and artist_display.strip() != "Невідомий" else ""
        excluded = exclude_video_ids or set()
        queries: list[str] = []
        if clean_artist:
            queries.append(f"{clean_artist} {title}".strip())
        if anime_title.strip():
            queries.append(f"{title} {anime_title}".strip())
        if title.strip() and title.strip() not in queries:
            queries.append(title.strip())

        candidate: dict[str, Any] | None = None
        best_score = 0.0
        had_transient_error = False

        for search_filter in ("songs", "videos"):
            for q in queries:
                try:
                    items = await self.search(q, search_filter, limit=5, raise_on_error=True)
                except YTMTransientError:
                    had_transient_error = True
                    continue
                if excluded:
                    items = [it for it in items if it.get("id") not in excluded]
                if items:
                    picked, sc = pick_best_ytm_candidate(
                        items,
                        title=title,
                        artist_display=clean_artist,
                        anime_title=anime_title,
                    )
                    if picked is not None and sc > best_score:
                        candidate = picked
                        best_score = sc
                        if search_filter == "songs" and best_score >= 1.0:
                            break
            if candidate is not None:
                break

        if candidate is None and queries:
            try:
                raw_fb = await protected("YTM", lambda: asyncio.to_thread(
                    self._ytdlp_search_first_sync, queries[0], raise_on_error=True
                ), is_ok=lambda _: True)
                if raw_fb is not None and raw_fb.get("id") not in excluded:
                    picked, sc = pick_best_ytm_candidate(
                        [raw_fb],
                        title=title,
                        artist_display=clean_artist,
                        anime_title=anime_title,
                    )
                    if picked is not None:
                        candidate = picked
                        best_score = sc
            except (YTMTransientError, httpx.ConnectError):
                had_transient_error = True

        if candidate is None and had_transient_error:
            raise YTMTransientError(f"Transient YTM search failure for {title!r}")
        return candidate, best_score

    async def resolve_track(
        self,
        title: str,
        artist_display: str = "",
        anime_title: str = "",
    ) -> dict[str, Any] | None:
        """Find the best strictly validated YouTube Music audio stream for a catalog track.

        Rejects unrelated title-only / wrong-artist matches so callers send them to manual admin review.
        """
        clean_artist = artist_display.strip() if artist_display and artist_display.strip() != "Невідомий" else ""
        candidate, best_score = await self.find_best_candidate(
            title=title,
            artist_display=clean_artist,
            anime_title=anime_title,
        )
        if candidate is None:
            logger.info(
                "YTM strict match rejected all candidates for %r (artist=%r, anime=%r) -> manual review",
                title,
                clean_artist,
                anime_title,
            )
            return None

        vid = candidate["id"]
        stream = await self.extract_stream_info(vid)
        if not stream:
            raise YTMTransientError(f"Transient YTM stream extraction failure for {vid}")

        logger.info(
            "YTM strict match accepted %s (%r by %r, score=%.2f) for %r",
            vid,
            candidate.get("title"),
            candidate.get("artist"),
            best_score,
            title,
        )
        return {
            "videoId": vid,
            "url": ytm_watch_url(vid),
            "duration": normalize_playable_duration(stream.get("duration") or candidate.get("duration")),
            "stream": stream,
            "matchScore": best_score,
        }

    def schedule_prefetch(self, video_id: str) -> None:
        """Trigger deduplicated non-blocking stream extraction warmup."""
        if not video_id:
            return
        self._ensure_stream_cache_loaded()
        if self._stream_cache.get(video_id) is not None or video_id in self._prefetch_tasks:
            return

        async def _run() -> None:
            try:
                await self.extract_stream_info(video_id)
            except Exception as exc:
                logger.debug("Prefetch for %s ignored error: %s", video_id, exc)

        try:
            task = asyncio.get_running_loop().create_task(_run())
        except RuntimeError:
            return
        self._prefetch_tasks[video_id] = task

        def _done(t: asyncio.Task[Any]) -> None:
            if self._prefetch_tasks.get(video_id) is t:
                self._prefetch_tasks.pop(video_id, None)
            if not t.cancelled():
                t.exception()

        task.add_done_callback(_done)

    async def cancel_prefetches(self) -> None:
        tasks = list(self._prefetch_tasks.values())
        self._prefetch_tasks.clear()
        for t in tasks:
            t.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)


ytm_service = YTMService()


async def fetch_artist_metadata(name: str, *, alias: str | None = None) -> dict[str, Any] | None:
    """Convenience wrapper delegating to `ytm_service.fetch_artist_metadata`."""
    return await ytm_service.fetch_artist_metadata(name, alias=alias)
