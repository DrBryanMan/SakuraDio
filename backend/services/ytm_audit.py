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
from sqlalchemy.orm import selectinload

from backend.config import settings
from backend.db.models import Anime, Track, TrackArtist
from backend.services.catalog import review_version
from backend.services.mood import extract_audio_pcm_slice, resolve_ffmpeg_bin
from backend.services.radio_settings import load_json_dict, write_json_atomic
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

    def breakdown(self, bindings, manual_ids):
        counts = {"metadata": 0, "audio": 0, "manual": len(manual_ids)}
        with self._lock:
            self._ensure_loaded_locked()
            for tid, entry in self._entries.items():
                if tid in manual_ids or (bindings is not None and bindings.get(tid) != entry.get("videoId")):
                    continue
                if entry.get("source") in {"manual", "dismissed", "replaced"}:
                    counts["manual"] += 1
                else:
                    counts["audio" if entry.get("audioChecked") else "metadata"] += 1
        return counts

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
    """One resumable scan and a separate inbox of unresolved bindings."""

    def __init__(self) -> None:
        self._task: asyncio.Task[None] | None = None
        self._actions = asyncio.Lock()
        self._writer = asyncio.Lock()
        self._stop_requested = False
        self._path = settings.media_dir.parent / "ytm_audit_state.json"
        self._catalog_version = None
        self._bindings = None
        self._manual_ids: set[str] = set()
        self._items: list[dict[str, Any]] = []
        self._remaining: list[str] = []
        self._state = {
            "total": 0, "processed": 0, "skippedVerified": 0, "skippedPending": 0,
            "okCount": 0, "errors": 0, "currentTrackTitle": None,
            "anime": "", "limit": 0, "audio": False, "audioThreshold": 0.58,
            "suggest": True, "force": False, "startedAt": None, "finishedAt": None,
            "stopped": False,
        }
        saved = load_json_dict(self._path)
        if (saved.get("format") == 1 and isinstance(saved.get("state"), dict)
                and isinstance(saved.get("remaining"), list) and isinstance(saved.get("items"), list)
                and all(isinstance(tid, str) for tid in saved["remaining"])
                and all(isinstance(i, dict) and i.get("trackId") for i in saved["items"])):
            self._items = saved["items"]
            self._remaining = saved["remaining"]
            self._state.update(saved["state"])
            self._state.update(stopped=bool(self._remaining), currentTrackTitle=None)

    async def save(self):
        async with self._writer:
            snapshot = {"format": 1, "items": list(self._items),
                        "remaining": list(self._remaining), "state": dict(self._state)}
            write = asyncio.create_task(asyncio.to_thread(write_json_atomic, self._path, snapshot, indent=None))
            try:
                await asyncio.shield(write)
            except asyncio.CancelledError:
                # Do not let an older write replace the last shutdown checkpoint.
                await write
                raise

    @staticmethod
    def _query():
        return select(Track).options(
            selectinload(Track.anime),
            selectinload(Track.artist_links).selectinload(TrackArtist.artist),
        )

    @staticmethod
    def matches(item, track) -> bool:
        return bool(track and not track.is_banned and track.ytm_video_id
                    and track.ytm_video_id == item.get("currentVideoId")
                    and (not item.get("reviewVersion") or item["reviewVersion"] == review_version(track)))

    async def refresh_catalog(self, session, version):
        """Validate restored findings once per catalog change, not on every status poll."""
        if version is not None and self._catalog_version == version:
            return
        rows = await session.execute(select(Track.id, Track.ytm_video_id, Track.verified_version).where(
            Track.is_banned.is_(False), Track.ytm_video_id.is_not(None)))
        bindings = {}
        inspect_ids = {item["trackId"] for item in self._items}
        for tid, vid, verified in rows:
            bindings[tid] = vid
            if verified:
                inspect_ids.add(tid)
        tracks = {}
        if inspect_ids:
            tracks = {tr.id: tr for tr in await session.scalars(self._query().where(Track.id.in_(inspect_ids)))}
        self._bindings = bindings
        self._manual_ids = {tr.id for tr in tracks.values() if tr.id in bindings and not tr.audio_file_id
                            and tr.verified_version and tr.verified_version == review_version(tr)}
        self._catalog_version = version
        stale = {i["trackId"] for i in self._items if i["trackId"] in inspect_ids
                 and (not self.matches(i, tracks.get(i["trackId"]))
                      or (i["trackId"] in self._manual_ids and not i.get("alreadyApproved")))}
        if stale:
            self._items = [i for i in self._items if i["trackId"] not in stale]
            await self.save()

    def is_running(self) -> bool:
        return self._task is not None and not self._task.done()

    def get_status(self) -> dict[str, Any]:
        return {
            **self._state,
            "running": self.is_running(),
            "canResume": bool(self._remaining) and not self.is_running(),
            "ffmpegAvailable": resolve_ffmpeg_bin() is not None,
            "verifiedTotal": ytm_verified_store.count(),
            "verifiedCounts": ytm_verified_store.breakdown(self._bindings, self._manual_ids),
            "suspiciousCount": len(self._items),
            "withSuggestion": len(self.get_items_with_suggestions()),
            "items": list(self._items),
        }

    def request_stop(self) -> bool:
        if not self.is_running():
            return False
        self._stop_requested = True
        return True

    async def shutdown(self):
        if self.is_running():
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)

    def remove_item(self, track_id: str) -> dict[str, Any] | None:
        for idx, item in enumerate(self._items):
            if item.get("trackId") == track_id:
                return self._items.pop(idx)
        return None

    def get_items_with_suggestions(self) -> list[dict[str, Any]]:
        return [it for it in self._items if it.get("suggestedVideoId")]

    def _verified(self, tr, audio):
        return tr.id in self._manual_ids or ytm_verified_store.is_verified(
            tr.id, tr.ytm_video_id, require_audio=audio, has_tv_audio=bool(tr.tv_audio)
        )

    @staticmethod
    def _check_audio(audio):
        if audio and resolve_ffmpeg_bin() is None:
            raise RuntimeError("ffmpeg недоступний на сервері — перевірка аудіо неможлива")

    async def start(self, session_factory, *, limit=0, anime="", audio=False, audio_threshold=0.58,
                    suggest=True, force=False, resume=False):
        async with self._actions:
            if self.is_running():
                return {"started": False, "alreadyRunning": True, **self.get_status()}
            if resume and not self._remaining:
                raise ValueError("Немає призупиненого аудиту")
            self._check_audio(self._state["audio"] if resume else audio)
            async with session_factory() as session:
                await self.refresh_catalog(session, None)
                if not resume:
                    stmt = (select(Track.id, Track.title, Track.tv_audio, Track.ytm_video_id,
                                   Anime.title.label("anime"), Anime.title_ua)
                            .outerjoin(Anime, Track.anime_id == Anime.id)
                            .where(Track.is_banned.is_(False), Track.ytm_video_id.is_not(None))
                            .order_by(Track.created_at, Track.id))
                    tracks = (await session.execute(stmt)).all()

            if not resume:
                pending = {item["trackId"] for item in self._items}
                skipped = held = 0
                queue = []
                needle = anime.strip().casefold()
                for tr in tracks:
                    if needle and not any(needle in (s or "").casefold() for s in (tr.title, tr.anime, tr.title_ua)):
                        continue
                    if not force and tr.id in pending:
                        held += 1
                    elif not force and self._verified(tr, audio):
                        skipped += 1
                    else:
                        queue.append(tr.id)
                self._remaining = queue[:limit] if limit else queue
                self._state = {
                    "total": len(self._remaining), "processed": 0, "skippedVerified": skipped,
                    "skippedPending": held, "okCount": 0, "errors": 0, "currentTrackTitle": None,
                    "anime": anime, "limit": limit, "audio": audio, "audioThreshold": audio_threshold,
                    "suggest": suggest, "force": force, "startedAt": datetime.now(timezone.utc).isoformat(),
                }
            self._stop_requested = False
            self._state.pop("saveError", None)
            self._state.update(stopped=False, finishedAt=None if self._remaining else datetime.now(timezone.utc).isoformat())
            await self.save()
            if self._remaining:
                self._task = asyncio.create_task(self._worker(session_factory))
            return {"started": bool(self._remaining), "alreadyRunning": False, **self.get_status()}

    async def _inspect(self, factory, tid, *, audio, threshold, suggest, single=False):
        async with factory() as session:
            track = await session.scalar(self._query().where(Track.id == tid))
        if not track or track.is_banned or not track.ytm_video_id:
            if single:
                raise ValueError("Трек не має доступної YTM-прив’язки")
            return False, None
        if not single:
            self._state["currentTrackTitle"] = track.title
            if not self._state["force"] and (
                self._verified(track, audio) or any(i["trackId"] == tid for i in self._items)
            ):
                return False, None
        version = review_version(track)
        previous = next((i for i in self._items if i["trackId"] == tid), None)
        flagged, details = await inspect_single_track_detailed(
            track, audio=audio, audio_threshold=threshold, suggest=suggest,
        )
        # An admin may edit or approve the binding during the external requests.
        async with factory() as session:
            current = await session.scalar(self._query().where(Track.id == tid))
        if (not current or current.is_banned or review_version(current) != version
                or current.verified_version != track.verified_version
                or (previous is not None and previous not in self._items)):
            if single:
                raise ValueError("Трек змінився під час перевірки. Оновіть список.")
            return False, None
        self.remove_item(tid)
        if flagged:
            flagged.update(reviewVersion=version, checkedAt=datetime.now(timezone.utc).isoformat(),
                           alreadyApproved=track.verified_version == version,
                           audioThreshold=threshold if audio else None)
            self._items.append(flagged)
            ytm_verified_store.unmark(tid)
        elif details.get("videoId"):
            ytm_verified_store.mark_verified(
                tid, details["videoId"], source="audio_ok" if details.get("audioChecked") else "ok",
                meta_score=details.get("metaScore"), audio_score=details.get("audioScore"),
                audio_checked=bool(details.get("audioChecked")), save=False,
            )
            await asyncio.to_thread(ytm_verified_store.flush)
        return True, flagged

    async def recheck(self, factory, tid, *, audio, threshold, suggest):
        async with self._actions:
            if self.is_running():
                raise ValueError("Спочатку призупиніть аудит")
            self._check_audio(audio)
            _, flagged = await self._inspect(factory, tid, audio=audio, threshold=threshold,
                                             suggest=suggest, single=True)
            await self.save()
            return flagged

    async def _worker(self, factory):
        try:
            while self._remaining and not self._stop_requested:
                tid = self._remaining[0]
                try:
                    checked, flagged = await self._inspect(
                        factory, tid, audio=self._state["audio"], threshold=self._state["audioThreshold"],
                        suggest=self._state["suggest"],
                    )
                    if checked and not flagged:
                        self._state["okCount"] += 1
                except Exception as exc:
                    logger.warning("YTM audit error for track %s: %s", tid, exc)
                    self._state["errors"] += 1
                self._remaining.pop(0)
                self._state["processed"] += 1
                self._state["currentTrackTitle"] = None
                await self.save()
                if self._remaining and not self._stop_requested:
                    await asyncio.sleep(0.15)
        except OSError:
            logger.exception("Could not save audit progress")
            self._state["saveError"] = True
        finally:
            self._state.update(stopped=bool(self._remaining), currentTrackTitle=None,
                               finishedAt=datetime.now(timezone.utc).isoformat())
            try:
                await self.save()
            except OSError:
                self._state["saveError"] = True
                logger.exception("Could not save final audit progress")


ytm_audit_runner = YtmAuditRunner()
