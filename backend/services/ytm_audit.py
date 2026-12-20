"""Reusable YTM match audit logic: chromagram audio check + background runner for Admin UI."""

from __future__ import annotations

import asyncio
import json
import logging
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import selectinload

from backend.config import settings
from backend.db.models import Track, TrackArtist
from backend.services.mood import extract_audio_pcm_slice, resolve_ffmpeg_bin
from backend.services.theme_sources import sanitize_tv_audio_filename
from backend.services.ytm import (
    extract_video_id,
    score_ytm_candidate,
    ytm_service,
    ytm_watch_url,
)

logger = logging.getLogger(__name__)

AMQ_MIRRORS = (
    "https://eudist.animemusicquiz.com",
    "https://naedist.animemusicquiz.com",
)
AMQ_HEADERS = {"User-Agent": "SakuraDio/2.0 (Anime Online Radio)"}
CHROMA_SR = 11025
CHROMA_FRAME = 2048
CHROMA_HOP = 1024


def compute_chromagram(samples: np.ndarray, sample_rate: int = CHROMA_SR) -> np.ndarray:
    """Compute L2-normalized 12-bin chromagram (T, 12) from mono float32 PCM samples."""
    arr = np.asarray(samples, dtype=np.float32).reshape(-1)
    if arr.size < CHROMA_FRAME:
        return np.zeros((0, 12), dtype=np.float32)

    num_frames = 1 + (arr.size - CHROMA_FRAME) // CHROMA_HOP
    stride = arr.strides[0]
    frames = np.lib.stride_tricks.as_strided(
        arr,
        shape=(num_frames, CHROMA_FRAME),
        strides=(CHROMA_HOP * stride, stride),
    )
    window = np.hanning(CHROMA_FRAME).astype(np.float32)
    spec = np.abs(np.fft.rfft(frames * window, axis=1))
    freqs = np.fft.rfftfreq(CHROMA_FRAME, d=1.0 / float(sample_rate))

    valid = (freqs >= 65.0) & (freqs <= 2100.0)
    valid_freqs = freqs[valid]
    pitch_classes = (np.rint(12.0 * np.log2(valid_freqs / 440.0)).astype(np.int32) + 9) % 12

    spec_valid = spec[:, valid]
    chroma = np.zeros((num_frames, 12), dtype=np.float32)
    for pc in range(12):
        mask = pitch_classes == pc
        if np.any(mask):
            chroma[:, pc] = np.sum(spec_valid[:, mask], axis=1)

    norms = np.linalg.norm(chroma, axis=1, keepdims=True)
    chroma = np.divide(chroma, norms, out=np.zeros_like(chroma), where=norms > 1e-8)
    return chroma


def compare_chromagrams(
    query_chroma: np.ndarray,
    target_chroma: np.ndarray,
    *,
    window_frames: int = 86,
) -> tuple[float, float]:
    """Compare a short TV-size chromagram against a full-song chromagram via multi-window cosine matching.

    Returns (similarity_0_to_1, best_offset_seconds).
    `window_frames=86` is ~8 seconds at SR=11025 / hop=1024.
    """
    q_len = query_chroma.shape[0]
    t_len = target_chroma.shape[0]
    if q_len < 16 or t_len < 16:
        return 0.0, 0.0

    sim_mat = np.clip(query_chroma @ target_chroma.T, 0.0, 1.0)
    win = min(window_frames, q_len, t_len)
    if win < 16:
        return 0.0, 0.0

    step = max(8, win // 2)
    win_scores: list[float] = []
    best_global_score = 0.0
    best_offset_frames = 0

    for start in range(0, max(1, q_len - win + 1), step):
        sub = sim_mat[start : start + win, :]
        max_lag = t_len - win
        if max_lag < 0:
            break
        diag_sums = np.zeros(max_lag + 1, dtype=np.float32)
        for j in range(win):
            diag_sums += sub[j, j : j + max_lag + 1]
        diag_means = diag_sums / float(win)
        idx = int(np.argmax(diag_means))
        score = float(diag_means[idx])
        win_scores.append(score)
        if score > best_global_score:
            best_global_score = score
            best_offset_frames = idx

    if not win_scores:
        return 0.0, 0.0

    win_scores.sort(reverse=True)
    top_k = win_scores[: max(1, min(3, len(win_scores)))]
    final_score = round(float(np.mean(top_k)), 3)
    fps = float(CHROMA_SR) / float(CHROMA_HOP)
    return final_score, round(best_offset_frames / fps, 1)


async def fetch_tv_audio_pcm(tv_audio: str, duration_hint: float = 90.0) -> np.ndarray | None:
    safe_tv = sanitize_tv_audio_filename(tv_audio)
    if not safe_tv:
        return None
    for mirror in AMQ_MIRRORS:
        try:
            return await extract_audio_pcm_slice(
                f"{mirror}/{safe_tv}",
                duration=duration_hint,
                headers=dict(AMQ_HEADERS),
                clip_seconds=35,
                sample_rate=CHROMA_SR,
            )
        except Exception:
            continue
    return None


async def fetch_ytm_audio_pcm(video_id: str) -> np.ndarray | None:
    info = await ytm_service.extract_stream_info(video_id)
    if not info or not info.get("url"):
        return None
    try:
        return await extract_audio_pcm_slice(
            str(info["url"]),
            duration=0.0,
            headers=dict(info.get("headers") or {}),
            clip_seconds=120,
            sample_rate=CHROMA_SR,
        )
    except Exception:
        return None


def track_artist_and_anime(track: Track) -> tuple[str, str]:
    ordered = sorted(track.artist_links or [], key=lambda lnk: lnk.position)
    artist_display = ", ".join(lnk.artist.name for lnk in ordered if lnk.artist)
    anime_title = ""
    if track.anime:
        anime_title = str(track.anime.title or track.anime.title_ua or "").strip()
    return artist_display, anime_title


async def inspect_single_track_detailed(
    track: Track,
    *,
    audio: bool = False,
    audio_threshold: float = 0.58,
    suggest: bool = True,
) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    """Audit a single Track against YTM metadata (and optional chromagram audio).

    Returns `(flagged_item_or_none, check_details)` where `check_details` carries
    `videoId`, `metaScore`, `audioScore`, `audioChecked` so callers can record verified tracks.
    """
    vid = extract_video_id(track.ytm_video_id) or str(track.ytm_video_id or "").strip()
    if not vid:
        return None, {"videoId": None, "metaScore": None, "audioScore": None, "audioChecked": False}
    artist_display, anime_title = track_artist_and_anime(track)
    meta = await ytm_service.get_song_metadata(vid)
    reasons: list[str] = []
    meta_score: float | None = None
    audio_score: float | None = None
    audio_offset: float | None = None
    audio_checked = False

    if meta is None:
        reasons.append("unavailable")
    else:
        meta_score = score_ytm_candidate(
            meta,
            title=track.title,
            artist_display=artist_display,
            anime_title=anime_title,
        )
        if meta_score is None:
            reasons.append("wrong_metadata")

    tv_chroma_cached: np.ndarray | None = None
    if audio and track.tv_audio and "unavailable" not in reasons:
        tv_pcm = await fetch_tv_audio_pcm(track.tv_audio, duration_hint=float(track.tv_video_duration or 90.0))
        if tv_pcm is not None:
            tv_chroma_cached = await asyncio.to_thread(compute_chromagram, tv_pcm, CHROMA_SR)
            ytm_pcm = await fetch_ytm_audio_pcm(vid)
            if ytm_pcm is not None:
                ytm_chroma = await asyncio.to_thread(compute_chromagram, ytm_pcm, CHROMA_SR)
                audio_score, audio_offset = await asyncio.to_thread(compare_chromagrams, tv_chroma_cached, ytm_chroma)
                audio_checked = True
                if audio_score < audio_threshold:
                    reasons.append("low_audio_match")

    details = {
        "videoId": vid,
        "metaScore": meta_score,
        "audioScore": audio_score,
        "audioChecked": audio_checked,
    }
    if not reasons:
        return None, details

    item: dict[str, Any] = {
        "trackId": track.id,
        "animeId": track.anime_id,
        "title": track.title,
        "artist": artist_display,
        "anime": anime_title,
        "hasTvAudio": bool(track.tv_audio),
        "reasons": reasons,
        "currentVideoId": vid,
        "currentUrl": ytm_watch_url(vid),
        "currentYtmTitle": meta.get("title") if meta else None,
        "currentYtmArtist": meta.get("artist") if meta else None,
        "currentMetaScore": meta_score,
        "currentAudioScore": audio_score,
        "currentAudioOffsetSec": audio_offset,
        "suggestedVideoId": None,
        "suggestedUrl": None,
        "suggestedTitle": None,
        "suggestedArtist": None,
        "suggestedScore": None,
        "suggestedAudioScore": None,
        "action": "manual_review",
    }

    if suggest:
        try:
            cand, sc = await ytm_service.find_best_candidate(
                title=track.title,
                artist_display=artist_display,
                anime_title=anime_title,
                exclude_video_ids={vid},
            )
        except Exception as exc:
            cand, sc = None, 0.0
            item["suggestError"] = str(exc)

        if cand is not None:
            cand_vid = str(cand["id"])
            accept_suggestion = True
            if audio and track.tv_audio:
                if tv_chroma_cached is None:
                    tv_pcm = await fetch_tv_audio_pcm(track.tv_audio, duration_hint=float(track.tv_video_duration or 90.0))
                    if tv_pcm is not None:
                        tv_chroma_cached = await asyncio.to_thread(compute_chromagram, tv_pcm, CHROMA_SR)
                cand_pcm = await fetch_ytm_audio_pcm(cand_vid)
                if tv_chroma_cached is not None and cand_pcm is not None:
                    c_ch = await asyncio.to_thread(compute_chromagram, cand_pcm, CHROMA_SR)
                    c_score, _ = await asyncio.to_thread(compare_chromagrams, tv_chroma_cached, c_ch)
                    item["suggestedAudioScore"] = c_score
                    if c_score < audio_threshold:
                        accept_suggestion = False

            if accept_suggestion:
                item["suggestedVideoId"] = cand_vid
                item["suggestedUrl"] = ytm_watch_url(cand_vid)
                item["suggestedTitle"] = cand.get("title")
                item["suggestedArtist"] = cand.get("artist")
                item["suggestedScore"] = sc
                item["action"] = "replace"

    return item, details


async def inspect_single_track(
    track: Track,
    *,
    audio: bool = False,
    audio_threshold: float = 0.58,
    suggest: bool = True,
) -> dict[str, Any] | None:
    """Audit a single Track and return a suspicious-item dict if flagged, else None."""
    item, _ = await inspect_single_track_detailed(
        track,
        audio=audio,
        audio_threshold=audio_threshold,
        suggest=suggest,
    )
    return item


class YtmVerifiedStore:
    """Lightweight JSON store of verified/approved YTM track bindings (no DB migration required).

    Automatically invalidates an entry when a track's `ytm_video_id` changes.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._loaded_path: str | None = None
        self._entries: dict[str, dict[str, Any]] = {}

    @staticmethod
    def _path() -> Path:
        return settings.media_dir.parent / "ytm_audit_verified.json"

    def _ensure_loaded_locked(self) -> None:
        path = self._path()
        key = str(path)
        if self._loaded_path == key:
            return
        self._loaded_path = key
        self._entries = {}
        if not path.is_file():
            return
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                self._entries = {str(k): dict(v) for k, v in raw.items() if isinstance(v, dict)}
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("Failed to load YTM verified cache: %s", exc)

    def _save_locked(self) -> None:
        path = self._path()
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(self._entries, ensure_ascii=False, indent=2), encoding="utf-8")
            tmp.replace(path)
        except OSError as exc:
            logger.warning("Failed to save YTM verified cache: %s", exc)

    def count(self) -> int:
        with self._lock:
            self._ensure_loaded_locked()
            return len(self._entries)

    def is_verified(
        self,
        track_id: str,
        video_id: str | None,
        *,
        require_audio: bool = False,
        has_tv_audio: bool = False,
    ) -> bool:
        clean_vid = extract_video_id(video_id) or str(video_id or "").strip()
        if not track_id or not clean_vid:
            return False
        with self._lock:
            self._ensure_loaded_locked()
            entry = self._entries.get(track_id)
            if not entry or str(entry.get("videoId") or "") != clean_vid:
                return False
            source = str(entry.get("source") or "ok")
            # Manual admin approvals/replacements are always respected until videoId changes or cache is cleared
            if source in {"dismissed", "replaced", "manual"}:
                return True
            if require_audio and has_tv_audio:
                return bool(entry.get("audioChecked"))
            return True

    def mark_verified(
        self,
        track_id: str,
        video_id: str,
        *,
        source: str = "ok",
        meta_score: float | None = None,
        audio_score: float | None = None,
        audio_checked: bool = False,
        save: bool = True,
    ) -> None:
        clean_vid = extract_video_id(video_id) or str(video_id or "").strip()
        if not track_id or not clean_vid:
            return
        with self._lock:
            self._ensure_loaded_locked()
            prev = self._entries.get(track_id) or {}
            same_vid = str(prev.get("videoId") or "") == clean_vid
            self._entries[track_id] = {
                "videoId": clean_vid,
                "source": source,
                "metaScore": meta_score if meta_score is not None else (prev.get("metaScore") if same_vid else None),
                "audioScore": audio_score if audio_score is not None else (prev.get("audioScore") if same_vid else None),
                "audioChecked": bool(audio_checked or (same_vid and prev.get("audioChecked"))),
                "verifiedAt": datetime.now(timezone.utc).isoformat(),
            }
            if save:
                self._save_locked()

    def flush(self) -> None:
        with self._lock:
            self._ensure_loaded_locked()
            self._save_locked()

    def unmark(self, track_id: str) -> None:
        with self._lock:
            self._ensure_loaded_locked()
            if track_id in self._entries:
                self._entries.pop(track_id, None)
                self._save_locked()

    def clear(self) -> int:
        with self._lock:
            self._ensure_loaded_locked()
            removed = len(self._entries)
            self._entries.clear()
            path = self._path()
            try:
                if path.exists():
                    path.unlink()
            except OSError:
                pass
            return removed


ytm_verified_store = YtmVerifiedStore()


class YtmAuditRunner:
    """In-memory background runner for manual YTM match audits triggered from Admin UI."""

    def __init__(self) -> None:
        self._task: asyncio.Task[None] | None = None
        self._stop_requested = False
        self._items: list[dict[str, Any]] = []
        self._state: dict[str, Any] = {
            "running": False,
            "total": 0,
            "processed": 0,
            "skippedVerified": 0,
            "okCount": 0,
            "suspiciousCount": 0,
            "withSuggestion": 0,
            "errors": 0,
            "currentTrackTitle": None,
            "audio": False,
            "audioThreshold": 0.58,
            "suggest": True,
            "force": False,
            "startedAt": None,
            "finishedAt": None,
            "stopped": False,
        }

    def is_running(self) -> bool:
        return bool(self._task is not None and not self._task.done())

    def get_status(self) -> dict[str, Any]:
        with_sug = sum(1 for x in self._items if x.get("suggestedVideoId"))
        return {
            **self._state,
            "running": self.is_running(),
            "ffmpegAvailable": resolve_ffmpeg_bin() is not None,
            "verifiedTotal": ytm_verified_store.count(),
            "suspiciousCount": len(self._items),
            "withSuggestion": with_sug,
            "items": list(self._items),
        }

    def request_stop(self) -> bool:
        if not self.is_running():
            return False
        self._stop_requested = True
        return True

    def remove_item(self, track_id: str) -> dict[str, Any] | None:
        for idx, item in enumerate(self._items):
            if item.get("trackId") == track_id:
                return self._items.pop(idx)
        return None

    def get_items_with_suggestions(self) -> list[dict[str, Any]]:
        return [it for it in self._items if it.get("suggestedVideoId")]

    async def start(
        self,
        session_factory: async_sessionmaker[AsyncSession],
        *,
        limit: int = 0,
        anime: str = "",
        audio: bool = False,
        audio_threshold: float = 0.58,
        suggest: bool = True,
        force: bool = False,
    ) -> dict[str, Any]:
        if self.is_running():
            return {"started": False, "alreadyRunning": True, **self.get_status()}

        if audio and resolve_ffmpeg_bin() is None:
            raise RuntimeError("ffmpeg недоступний на сервері — перевірка аудіо неможлива")

        async with session_factory() as s:
            stmt = (
                select(Track)
                .where(Track.is_banned.is_(False), Track.ytm_video_id.is_not(None))
                .options(
                    selectinload(Track.anime),
                    selectinload(Track.artist_links).selectinload(TrackArtist.artist),
                )
                .order_by(Track.created_at.asc())
            )
            tracks = list((await s.execute(stmt)).scalars().all())

        if anime.strip():
            needle = anime.strip().casefold()
            tracks = [
                tr
                for tr in tracks
                if needle in (tr.title or "").casefold()
                or (tr.anime and needle in f"{tr.anime.title or ''} {tr.anime.title_ua or ''}".casefold())
            ]

        skipped_verified = 0
        if not force:
            pending_tracks: list[Track] = []
            for tr in tracks:
                if ytm_verified_store.is_verified(
                    tr.id,
                    tr.ytm_video_id,
                    require_audio=bool(audio),
                    has_tv_audio=bool(tr.tv_audio),
                ):
                    skipped_verified += 1
                else:
                    pending_tracks.append(tr)
            tracks = pending_tracks

        if limit and limit > 0:
            tracks = tracks[: int(limit)]

        track_ids = [tr.id for tr in tracks]
        self._stop_requested = False
        self._items = []
        self._state = {
            "running": bool(track_ids),
            "total": len(track_ids),
            "processed": 0,
            "skippedVerified": skipped_verified,
            "okCount": 0,
            "suspiciousCount": 0,
            "withSuggestion": 0,
            "errors": 0,
            "currentTrackTitle": None,
            "audio": bool(audio),
            "audioThreshold": float(audio_threshold),
            "suggest": bool(suggest),
            "force": bool(force),
            "startedAt": datetime.now(timezone.utc).isoformat(),
            "finishedAt": None if track_ids else datetime.now(timezone.utc).isoformat(),
            "stopped": False,
        }

        if not track_ids:
            return {"started": False, "alreadyRunning": False, **self.get_status()}

        async def _worker() -> None:
            dirty_verified = False
            try:
                for tid in track_ids:
                    if self._stop_requested:
                        self._state["stopped"] = True
                        break
                    try:
                        async with session_factory() as s:
                            tr = (
                                await s.execute(
                                    select(Track)
                                    .where(Track.id == tid)
                                    .options(
                                        selectinload(Track.anime),
                                        selectinload(Track.artist_links).selectinload(TrackArtist.artist),
                                    )
                                )
                            ).scalar_one_or_none()
                        if tr is None or tr.is_banned or not tr.ytm_video_id:
                            continue
                        self._state["currentTrackTitle"] = tr.title
                        flagged, details = await inspect_single_track_detailed(
                            tr,
                            audio=bool(audio),
                            audio_threshold=float(audio_threshold),
                            suggest=bool(suggest),
                        )
                        if flagged is not None:
                            self._items.append(flagged)
                        else:
                            self._state["okCount"] += 1
                            if details.get("videoId"):
                                ytm_verified_store.mark_verified(
                                    tr.id,
                                    details["videoId"],
                                    source="audio_ok" if details.get("audioChecked") else "ok",
                                    meta_score=details.get("metaScore"),
                                    audio_score=details.get("audioScore"),
                                    audio_checked=bool(details.get("audioChecked")),
                                    save=False,
                                )
                                dirty_verified = True
                                if self._state["okCount"] % 10 == 0:
                                    ytm_verified_store.flush()
                                    dirty_verified = False
                    except Exception as exc:
                        logger.warning("YTM audit error for track %s: %s", tid, exc)
                        self._state["errors"] += 1
                    finally:
                        self._state["processed"] += 1
                    await asyncio.sleep(0.15)
            finally:
                if dirty_verified:
                    ytm_verified_store.flush()
                self._state["running"] = False
                self._state["currentTrackTitle"] = None
                self._state["finishedAt"] = datetime.now(timezone.utc).isoformat()

        self._task = asyncio.create_task(_worker())
        return {"started": True, "alreadyRunning": False, **self.get_status()}


ytm_audit_runner = YtmAuditRunner()
