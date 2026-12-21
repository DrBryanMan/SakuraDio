"""Bounded LRU temporary disk cache for YouTube Music audio streams."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import stat
import time
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx

from backend.config import settings

logger = logging.getLogger(__name__)

_SAFE_VID_RE = re.compile(r"^[A-Za-z0-9_-]{6,64}$")
DEFAULT_MAX_FILES = 12
DEFAULT_MAX_BYTES = 160 * 1024 * 1024  # 160 MiB
DEFAULT_MAX_SINGLE_BYTES = 40 * 1024 * 1024  # 40 MiB per track
DEFAULT_TTL_SEC = 3 * 3600  # 3 hours
_CHUNK_SIZE = 64 * 1024


class YtmAudioCache:
    """Stores recently streamed YTM audio tracks on disk to avoid N parallel googlevideo requests."""

    def __init__(
        self,
        *,
        max_files: int = DEFAULT_MAX_FILES,
        max_bytes: int = DEFAULT_MAX_BYTES,
        max_single_bytes: int = DEFAULT_MAX_SINGLE_BYTES,
        ttl_seconds: float = DEFAULT_TTL_SEC,
    ) -> None:
        self.max_files = max(1, int(max_files))
        self.max_bytes = max(1024 * 1024, int(max_bytes))
        self.max_single_bytes = max(1024, int(max_single_bytes))
        self.ttl_seconds = max(1.0, float(ttl_seconds))
        self._inflight: dict[str, asyncio.Task[None]] = {}

    @property
    def cache_dir(self) -> Path:
        return settings.media_dir / ".ytm_cache"

    def _paths(self, video_id: str) -> tuple[Path, Path] | None:
        cleaned = str(video_id or "").strip()
        if not _SAFE_VID_RE.match(cleaned):
            return None
        base = self.cache_dir
        return base / f"{cleaned}.audio", base / f"{cleaned}.json"

    def get_cached(self, video_id: str) -> tuple[Path, str] | None:
        paths = self._paths(video_id)
        if paths is None:
            return None
        data_path, meta_path = paths
        try:
            st = data_path.stat()
            if not stat.S_ISREG(st.st_mode) or st.st_size <= 0:
                return None
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            ts = float(meta.get("ts") or 0.0)
            if (time.time() - ts) >= self.ttl_seconds:
                self.invalidate(video_id)
                return None
            content_type = str(meta.get("content_type") or "audio/mp4")
        except (OSError, ValueError, TypeError):
            return None
        # Touch mtime for LRU ordering (best-effort)
        try:
            now = time.time()
            os.utime(data_path, (now, now))
        except OSError:
            pass
        return data_path, content_type

    def invalidate(self, video_id: str) -> None:
        paths = self._paths(video_id)
        if paths is None:
            return
        for p in paths:
            try:
                p.unlink(missing_ok=True)
            except OSError:
                # Windows may briefly lock a file currently being streamed (WinError 32).
                pass

    def prune(self) -> None:
        base = self.cache_dir
        if not base.exists():
            return
        now = time.time()
        entries: list[tuple[float, int, Path, Path]] = []
        try:
            candidates = list(base.glob("*.audio"))
        except OSError:
            return
        for data_path in candidates:
            meta_path = data_path.with_suffix(".json")
            try:
                st = data_path.stat()
                if not stat.S_ISREG(st.st_mode):
                    continue
                expired = False
                if meta_path.exists():
                    try:
                        meta = json.loads(meta_path.read_text(encoding="utf-8"))
                        expired = (now - float(meta.get("ts") or 0.0)) >= self.ttl_seconds
                    except (OSError, ValueError, TypeError):
                        expired = True
                else:
                    expired = (now - st.st_mtime) >= self.ttl_seconds
                if expired:
                    for p in (data_path, meta_path):
                        try:
                            p.unlink(missing_ok=True)
                        except OSError:
                            pass
                    continue
                entries.append((st.st_mtime, st.st_size, data_path, meta_path))
            except OSError:
                continue

        entries.sort(key=lambda item: item[0])  # oldest first
        total_bytes = sum(item[1] for item in entries)
        while entries and (len(entries) > self.max_files or total_bytes > self.max_bytes):
            _, size, data_path, meta_path = entries.pop(0)
            removed = False
            try:
                data_path.unlink(missing_ok=True)
                removed = True
            except OSError:
                # Leave locked files accounted for until next prune
                pass
            if removed:
                total_bytes -= size
                try:
                    meta_path.unlink(missing_ok=True)
                except OSError:
                    pass

    async def fill_from_upstream(
        self,
        video_id: str,
        stream_info: dict[str, Any],
        client: httpx.AsyncClient,
    ) -> bool:
        """Download a single track into the cache atomically. Returns True on success."""
        paths = self._paths(video_id)
        url = str(stream_info.get("url") or "").strip()
        if paths is None or not url.startswith(("http://", "https://")):
            return False
        data_path, meta_path = paths
        if self.get_cached(video_id) is not None:
            return True

        base = self.cache_dir
        try:
            base.mkdir(parents=True, exist_ok=True)
        except OSError:
            return False

        tmp_data = base / f".{video_id}.{os.getpid()}.{uuid4().hex[:8]}.audio.tmp"
        tmp_meta = base / f".{video_id}.{os.getpid()}.{uuid4().hex[:8]}.json.tmp"
        req_headers = dict(stream_info.get("headers") or {})
        req_headers.pop("Range", None)
        req_headers.pop("range", None)
        total = 0
        try:
            async with client.stream("GET", url, headers=req_headers) as resp:
                if resp.status_code != 200:
                    return False
                cl_raw = resp.headers.get("content-length")
                if cl_raw and cl_raw.isdigit() and int(cl_raw) > self.max_single_bytes:
                    return False
                content_type = (
                    resp.headers.get("content-type")
                    or str(stream_info.get("content_type") or "audio/mp4")
                )
                with tmp_data.open("wb") as fh:
                    async for chunk in resp.aiter_bytes(chunk_size=_CHUNK_SIZE):
                        if not chunk:
                            continue
                        total += len(chunk)
                        if total > self.max_single_bytes:
                            raise ValueError("YTM stream exceeds cache size limit")
                        fh.write(chunk)
                    fh.flush()
            if total <= 0:
                return False
            meta_payload = {
                "content_type": content_type,
                "size": total,
                "ts": time.time(),
            }
            tmp_meta.write_text(json.dumps(meta_payload), encoding="utf-8")
            os.replace(tmp_data, data_path)
            os.replace(tmp_meta, meta_path)
            self.prune()
            return True
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.debug("YTM audio cache fill skipped for %s: %s", video_id, exc)
            return False
        finally:
            for p in (tmp_data, tmp_meta):
                try:
                    p.unlink(missing_ok=True)
                except OSError:
                    pass

    def schedule_fill(
        self,
        video_id: str,
        stream_info: dict[str, Any],
        client: httpx.AsyncClient,
    ) -> bool:
        """Schedule a deduplicated background fill for `video_id`."""
        if not video_id or self._paths(video_id) is None:
            return False
        if video_id in self._inflight or self.get_cached(video_id) is not None:
            return False
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return False

        async def _run() -> None:
            await self.fill_from_upstream(video_id, stream_info, client)

        task = loop.create_task(_run())
        self._inflight[video_id] = task

        def _done(t: asyncio.Task[None]) -> None:
            if self._inflight.get(video_id) is t:
                self._inflight.pop(video_id, None)
            if not t.cancelled():
                t.exception()

        task.add_done_callback(_done)
        return True

    async def close(self) -> None:
        tasks = list(self._inflight.values())
        self._inflight.clear()
        for t in tasks:
            t.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)


ytm_audio_cache = YtmAudioCache()
