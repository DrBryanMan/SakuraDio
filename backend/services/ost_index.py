"""Persistent disk-backed cache for Admin OST Overview (Hikka browse index + OST status & themes).

Eliminates repeated Hikka / AnisongDB scans across page flips and server restarts:
- Stores compact raw Hikka browse pages (`indexes`) for 24h on disk (`storage/ost_overview_cache.json.gz`).
- Stores per-anime OST enrichment results (`themes_by_key`) with smart age-based TTLs:
  - Older anime with 0 OSTs: 30 days (never re-probed on every page flip or restart)
  - Older anime with OSTs: 14 days
  - Recent / ongoing / undated anime: 24 hours
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import gzip
import json
import logging
import os
from pathlib import Path
import time
from typing import Any

from backend.config import settings
from backend.services.hikka import _format_hikka_browse_entry, normalize_hikka_anime

logger = logging.getLogger(__name__)

CACHE_SCHEMA_VERSION = 1
INDEX_DISK_TTL_SEC = 24 * 3600.0
RECENT_THEMES_TTL_SEC = 24 * 3600.0
KNOWN_WITH_OST_TTL_SEC = 14 * 86400.0
KNOWN_EMPTY_OLD_TTL_SEC = 30 * 86400.0
MAX_PERSISTED_INDEXES = 8

_COMPACT_RAW_KEYS = (
    "mal_id",
    "slug",
    "title_en",
    "title_ja",
    "title_original",
    "title_ua",
    "image",
    "poster",
    "year",
    "season",
    "media_type",
    "score",
    "scored_by",
    "status",
    "episodes_total",
    "episodes_released",
    "studios",
    "genres",
    "_enriched",
)


def compact_raw_hikka_item(raw: dict[str, Any]) -> dict[str, Any]:
    """Keep only browse-relevant fields so 30k entries fit in ~4 MB RAM / ~1 MB gzipped."""
    out: dict[str, Any] = {}
    for k in _COMPACT_RAW_KEYS:
        val = raw.get(k)
        if val is not None:
            out[k] = val
    return out


def ost_item_cache_key(slug: str | None, mal_id: int | None) -> str:
    cleaned_slug = str(slug or "").strip().lower()
    if cleaned_slug:
        return f"s:{cleaned_slug}"
    if mal_id is not None:
        try:
            return f"m:{int(mal_id)}"
        except (TypeError, ValueError):
            pass
    return ""


def _theme_entry_ttl(entry: dict[str, Any], cur_year: int) -> float:
    yr = entry.get("year")
    try:
        yr_int = int(yr) if yr is not None else None
    except (TypeError, ValueError):
        yr_int = None
    if yr_int is None or yr_int >= cur_year - 1:
        return RECENT_THEMES_TTL_SEC
    if entry.get("hasOst"):
        return KNOWN_WITH_OST_TTL_SEC
    return KNOWN_EMPTY_OLD_TTL_SEC


class OstOverviewPersistentCache:
    """Thread/async-safe in-memory + gzipped-JSON persistent cache bound to `settings.media_dir.parent`."""

    def __init__(self) -> None:
        self._loaded_path: Path | None = None
        self.themes: dict[str, dict[str, Any]] = {}
        self.indexes: dict[str, dict[str, Any]] = {}
        self._dirty = False
        self._save_task: asyncio.Task[None] | None = None
        self._write_lock = asyncio.Lock()

    def cache_path(self) -> Path:
        return settings.media_dir.parent / "ost_overview_cache.json.gz"

    def ensure_loaded(self) -> None:
        path = self.cache_path()
        if self._loaded_path == path:
            return
        self._loaded_path = path
        if self._save_task is not None and not self._save_task.done():
            self._save_task.cancel()
        self._save_task = None
        self.themes = {}
        self.indexes = {}
        self._dirty = False
        if not path.exists():
            return
        try:
            raw_bytes = gzip.decompress(path.read_bytes())
            data = json.loads(raw_bytes.decode("utf-8"))
            if not isinstance(data, dict) or data.get("version") != CACHE_SCHEMA_VERSION:
                return
            now = time.time()
            cur_yr = datetime.now(timezone.utc).year

            raw_themes = data.get("themes")
            if isinstance(raw_themes, dict):
                for k, v in raw_themes.items():
                    if not isinstance(v, dict):
                        continue
                    ts = float(v.get("ts") or 0)
                    if now - ts <= _theme_entry_ttl(v, cur_yr):
                        self.themes[str(k)] = v

            raw_indexes = data.get("indexes")
            if isinstance(raw_indexes, dict):
                for ik, iv in raw_indexes.items():
                    if not isinstance(iv, dict):
                        continue
                    ts = float(iv.get("ts") or 0)
                    if now - ts > INDEX_DISK_TTL_SEC:
                        continue
                    pages_raw = iv.get("pages")
                    if not isinstance(pages_raw, dict):
                        continue
                    pages_int: dict[int, list[dict[str, Any]]] = {}
                    for pk, pv in pages_raw.items():
                        try:
                            p_num = int(pk)
                        except (TypeError, ValueError):
                            continue
                        if isinstance(pv, list):
                            pages_int[p_num] = pv
                    if pages_int:
                        self.indexes[str(ik)] = {
                            "ts": ts,
                            "rawTotal": int(iv.get("rawTotal") or 0),
                            "rawPages": int(iv.get("rawPages") or 1),
                            "pages": pages_int,
                        }
            logger.info(
                "[OST кеш] Завантажено з диска: %d статусів OST, %d індексів (%s)",
                len(self.themes),
                len(self.indexes),
                path.name,
            )
        except Exception as exc:
            logger.warning("Failed to load OST overview disk cache %s: %s", path, exc)

    def get_theme_entry(self, slug: str | None, mal_id: int | None) -> dict[str, Any] | None:
        self.ensure_loaded()
        key = ost_item_cache_key(slug, mal_id)
        if not key:
            return None
        entry = self.themes.get(key)
        if entry is None and slug and mal_id is not None:
            entry = self.themes.get(f"m:{int(mal_id)}")
        if entry is None:
            return None
        cur_yr = datetime.now(timezone.utc).year
        if time.time() - float(entry.get("ts") or 0) > _theme_entry_ttl(entry, cur_yr):
            self.themes.pop(key, None)
            return None
        return entry

    def put_enriched_item(self, item: dict[str, Any], *, detail_checked: bool = False) -> None:
        self.ensure_loaded()
        slug = item.get("hikkaSlug") or item.get("slug")
        mal_id = item.get("malId")
        key = ost_item_cache_key(slug, mal_id)
        if not key:
            return
        themes = item.get("themes") or []
        has_ost = int(item.get("themesCount") if item.get("themesCount") is not None else len(themes)) > 0
        prev = self.themes.get(key)
        self.themes[key] = {
            "hasOst": has_ost,
            "themes": [dict(th, artists=list(th.get("artists") or [])) for th in themes],
            "hasFranchise": (
                item.get("hasFranchise")
                if item.get("hasFranchise") is not None
                else (prev.get("hasFranchise") if prev else None)
            ),
            "source": item.get("source") or "hikka",
            "poster": item.get("poster"),
            "titleUa": item.get("titleUa"),
            "titleJa": item.get("titleJa"),
            "year": item.get("year"),
            "detailChecked": bool(
                detail_checked
                or item.get("source") == "hikka"
                or (prev and prev.get("detailChecked"))
            ),
            "ts": time.time(),
        }
        self._dirty = True

    def build_entry_from_cached(self, lite: dict[str, Any], cached: dict[str, Any]) -> dict[str, Any]:
        raw = lite["raw"]
        norm = normalize_hikka_anime(raw)
        if not norm.get("poster") and cached.get("poster"):
            norm["poster"] = cached["poster"]
        if not norm.get("titleUa") and cached.get("titleUa"):
            norm["titleUa"] = cached["titleUa"]
        if not norm.get("titleJa") and cached.get("titleJa"):
            norm["titleJa"] = cached["titleJa"]
        themes = [dict(th, artists=list(th.get("artists") or [])) for th in (cached.get("themes") or [])]
        return _format_hikka_browse_entry(
            norm,
            raw,
            themes,
            has_franchise=cached.get("hasFranchise"),
            source=str(cached.get("source") or "hikka"),
        )

    def get_persisted_index(self, key: str) -> dict[str, Any] | None:
        self.ensure_loaded()
        saved = self.indexes.get(key)
        if not saved:
            return None
        if time.time() - float(saved.get("ts") or 0) > INDEX_DISK_TTL_SEC:
            self.indexes.pop(key, None)
            return None
        return saved

    def put_persisted_index(self, key: str, entry: dict[str, Any]) -> None:
        self.ensure_loaded()
        if entry["filters"].get("query"):
            return
        if len(self.indexes) >= MAX_PERSISTED_INDEXES and key not in self.indexes:
            oldest_k = min(self.indexes, key=lambda k: float(self.indexes[k].get("ts") or 0))
            self.indexes.pop(oldest_k, None)
        self.indexes[key] = {
            "ts": float(entry.get("wallTs") or time.time()),
            "rawTotal": int(entry.get("rawTotal") or 0),
            "rawPages": int(entry.get("rawPages") or 1),
            "pages": {
                p: [
                    {
                        "malId": lt.get("malId"),
                        "hikkaSlug": lt.get("hikkaSlug"),
                        "title": lt.get("title"),
                        "mediaType": lt.get("mediaType"),
                        "raw": lt.get("raw") or {},
                    }
                    for lt in lites
                ]
                for p, lites in entry["pages"].items()
            },
        }
        self._dirty = True

    def invalidate(self, *, full: bool = False) -> dict[str, int]:
        """Clear persisted browse lists and recent (or all, when full=True) theme entries."""
        self.ensure_loaded()
        cleared_indexes = len(self.indexes)
        self.indexes.clear()
        cleared_themes = 0
        if full:
            cleared_themes = len(self.themes)
            self.themes.clear()
        else:
            cur_yr = datetime.now(timezone.utc).year
            drop_keys = []
            for k, v in self.themes.items():
                yr = v.get("year")
                try:
                    yr_int = int(yr) if yr is not None else None
                except (TypeError, ValueError):
                    yr_int = None
                if yr_int is None or yr_int >= cur_yr - 1:
                    drop_keys.append(k)
            for k in drop_keys:
                self.themes.pop(k, None)
            cleared_themes = len(drop_keys)
        self._dirty = True
        self.schedule_save(delay=0.2)
        return {"clearedIndexes": cleared_indexes, "clearedThemes": cleared_themes}

    def stats(self) -> dict[str, int]:
        self.ensure_loaded()
        with_ost = sum(1 for v in self.themes.values() if v.get("hasOst"))
        return {
            "totalChecked": len(self.themes),
            "withOst": with_ost,
            "withoutOst": len(self.themes) - with_ost,
            "persistedIndexes": len(self.indexes),
        }

    def schedule_save(self, delay: float = 2.5) -> None:
        if not self._dirty:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if (
            self._save_task is not None
            and not self._save_task.done()
            and self._save_task.get_loop() is loop
        ):
            return
        self._save_task = loop.create_task(self._delayed_save(delay))

    async def _delayed_save(self, delay: float) -> None:
        try:
            await asyncio.sleep(delay)
            await self.flush()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Delayed OST cache save failed: %s", exc)

    async def flush(self) -> None:
        if not self._dirty:
            return
        async with self._write_lock:
            if not self._dirty:
                return
            path = self.cache_path()
            payload = {
                "version": CACHE_SCHEMA_VERSION,
                "savedAt": int(time.time()),
                "themes": dict(self.themes),
                "indexes": dict(self.indexes),
            }
            self._dirty = False

            def _write_sync() -> None:
                path.parent.mkdir(parents=True, exist_ok=True)
                raw_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                compressed = gzip.compress(raw_json, compresslevel=5)
                tmp_path = path.with_suffix(".tmp")
                tmp_path.write_bytes(compressed)
                os.replace(tmp_path, path)

            await asyncio.to_thread(_write_sync)


ost_overview_cache = OstOverviewPersistentCache()
