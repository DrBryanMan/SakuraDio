"""Audio mood & energy analysis via ffmpeg + numpy DSP, plus background batch runner."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone
from typing import Any

import numpy as np
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import selectinload

from backend.db.models import AudioFile, Track, TrackArtist
from backend.services.catalog import audio_file_disk_path
from backend.services.live_stream import LiveStreamHub
from backend.services.theme_sources import sanitize_tv_audio_filename
from backend.services.ytm import extract_video_id, ytm_service

logger = logging.getLogger(__name__)

VALID_MOODS = ("calm", "balanced", "energetic", "intense")
_AMQ_AUDIO_MIRRORS = (
    "https://eudist.animemusicquiz.com",
    "https://naedist.animemusicquiz.com",
)
_AMQ_HEADERS = {"User-Agent": "SakuraDio/2.0 (Anime Online Radio)"}
_SAMPLE_RATE = 16000
_CLIP_SECONDS = 45
_FFMPEG_TIMEOUT_SEC = 25.0


def resolve_ffmpeg_bin() -> str | None:
    """Locate ffmpeg binary using the same FFMPEG_PATH / PATH / Windows resolver as LiveStreamHub."""
    return LiveStreamHub.resolve_ffmpeg_bin()


def normalize_mood(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = str(value).strip().lower()
    return cleaned if cleaned in VALID_MOODS else None


def classify_energy_to_mood(energy: float) -> str:
    val = max(0.0, min(1.0, float(energy)))
    if val <= 0.36:
        return "calm"
    if val <= 0.58:
        return "balanced"
    if val <= 0.76:
        return "energetic"
    return "intense"


def analyze_pcm_samples(
    samples: np.ndarray,
    sample_rate: int = _SAMPLE_RATE,
) -> dict[str, Any]:
    """Compute acoustic energy (0..1), estimated BPM, and mood label from mono float32 PCM samples.

    Uses loudness-invariant spectral & dynamic features calibrated for ReplayGain/YTM-normalized anime audio.
    """
    arr = np.asarray(samples, dtype=np.float32).reshape(-1)
    if arr.size < 2048:
        raise ValueError("Not enough audio samples for mood analysis")

    # Remove DC offset
    arr = arr - float(np.mean(arr))
    peak = float(np.max(np.abs(arr)))
    if peak < 1e-6:
        return {"energy": 0.05, "bpm": None, "mood": "calm"}

    frame_len = 2048
    hop = 512
    num_frames = 1 + (arr.size - frame_len) // hop
    if num_frames < 4:
        raise ValueError("Audio clip too short for framed DSP analysis")

    # Build strided frame view without copying the entire buffer
    stride = arr.strides[0]
    frames = np.lib.stride_tricks.as_strided(
        arr,
        shape=(num_frames, frame_len),
        strides=(hop * stride, stride),
    )

    # 1. RMS loudness & dynamic range
    frame_rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12)
    rms_mean = float(np.mean(frame_rms))
    rms_db = float(20.0 * np.log10(max(rms_mean, 1e-6)))

    # Filter out near-silent frames before measuring dynamic range
    active_rms = frame_rms[frame_rms > (rms_mean * 0.15)]
    if active_rms.size >= 8:
        p90_db = float(20.0 * np.log10(max(float(np.percentile(active_rms, 90)), 1e-6)))
        p20_db = float(20.0 * np.log10(max(float(np.percentile(active_rms, 20)), 1e-6)))
        dr_db = max(0.0, p90_db - p20_db)
    else:
        dr_db = 8.0
    comp_score = float(np.clip((9.5 - dr_db) / 7.5, 0.0, 1.0))

    # 2. Zero-Crossing Rate (percussiveness / distortion / high-freq noisiness)
    signs = np.signbit(frames)
    zcr_per_frame = np.mean(signs[:, 1:] != signs[:, :-1], axis=1)
    zcr_mean = float(np.mean(zcr_per_frame))
    zcr_score = float(np.clip((zcr_mean - 0.075) / 0.135, 0.0, 1.0))

    # 3. Spectral Centroid, High-Frequency Energy Ratio, Spectral Flatness & Spectral Flux
    window = np.hanning(frame_len).astype(np.float32)
    spec = np.abs(np.fft.rfft(frames * window, axis=1))
    freqs = np.fft.rfftfreq(frame_len, d=1.0 / float(sample_rate)).astype(np.float32)

    mag_sum = np.sum(spec, axis=1) + 1e-9
    centroids = np.sum(spec * freqs[None, :], axis=1) / mag_sum
    centroid_hz = float(np.median(centroids))
    centroid_score = float(np.clip((centroid_hz - 1250.0) / 1400.0, 0.0, 1.0))

    power = spec * spec
    total_power = np.sum(power, axis=1) + 1e-12
    hf_mask = freqs >= 2800.0
    hf_ratio = float(np.median(np.sum(power[:, hf_mask], axis=1) / total_power))
    hf_score = float(np.clip((hf_ratio - 0.012) / 0.115, 0.0, 1.0))

    # Spectral flatness (geometric mean / arithmetic mean): tonal ballads ~0.25..0.40, dense rock/metal ~0.50..0.65+
    flatness = np.exp(np.mean(np.log(spec + 1e-9), axis=1)) / (np.mean(spec, axis=1) + 1e-9)
    flat_med = float(np.median(flatness))
    flat_score = float(np.clip((flat_med - 0.24) / 0.34, 0.0, 1.0))

    # Normalize each frame's magnitude spectrum before computing positive spectral flux
    norm_spec = spec / (np.linalg.norm(spec, axis=1, keepdims=True) + 1e-9)
    flux = np.sum(np.maximum(0.0, norm_spec[1:] - norm_spec[:-1]), axis=1)
    flux_mean = float(np.mean(flux)) if flux.size else 0.0
    flux_score = float(np.clip((flux_mean - 2.0) / 2.3, 0.0, 1.0))

    # 4. Lightweight BPM estimation via FFT autocorrelation on spectral-flux onset envelope
    bpm: float | None = None
    if flux.size >= 120:
        env = flux - float(np.mean(flux))
        env_std = float(np.std(env))
        if env_std > 1e-6:
            env = env / env_std
            n_fft = 1 << (2 * env.size - 1).bit_length()
            spec_env = np.fft.rfft(env, n=n_fft)
            ac = np.fft.irfft(spec_env * np.conj(spec_env), n=n_fft)[: env.size]
            frames_per_sec = float(sample_rate) / float(hop)
            min_lag = max(1, int(round(frames_per_sec * 60.0 / 190.0)))
            max_lag = min(ac.size - 1, int(round(frames_per_sec * 60.0 / 60.0)))
            if max_lag > min_lag and ac[0] > 0:
                sub = ac[min_lag : max_lag + 1]
                best_idx = int(np.argmax(sub))
                if sub[best_idx] > 0.12 * ac[0]:
                    lag = min_lag + best_idx
                    est_bpm = round(60.0 * frames_per_sec / float(lag), 1)
                    if 60.0 <= est_bpm <= 190.0:
                        bpm = est_bpm

    energy = (
        0.24 * flat_score
        + 0.24 * flux_score
        + 0.20 * centroid_score
        + 0.14 * hf_score
        + 0.10 * zcr_score
        + 0.08 * comp_score
    )
    # Gently damp whisper-quiet ambient/piano pieces without penalizing ReplayGain-normalized rock (-17 dBFS)
    if rms_db < -22.0:
        quiet_damp = float(np.clip((-22.0 - rms_db) / 14.0, 0.0, 1.0)) * 0.14
        energy = max(0.0, energy - quiet_damp)

    energy_rounded = round(float(np.clip(energy, 0.0, 1.0)), 3)
    return {
        "energy": energy_rounded,
        "bpm": bpm,
        "mood": classify_energy_to_mood(energy_rounded),
    }


async def extract_audio_pcm_slice(
    source: str,
    *,
    duration: float = 180.0,
    headers: dict[str, str] | None = None,
    clip_seconds: int = _CLIP_SECONDS,
    sample_rate: int = _SAMPLE_RATE,
) -> np.ndarray:
    """Decode a middle slice of an audio file or HTTP URL into mono float32 PCM via ffmpeg."""
    ffmpeg_bin = resolve_ffmpeg_bin()
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg не знайдено в системі")

    is_http = source.startswith(("http://", "https://"))
    seek_sec = 0.0
    if duration and duration > clip_seconds + 12:
        seek_sec = max(0.0, min(duration * 0.28, duration - clip_seconds - 5.0))

    cmd: list[str] = [ffmpeg_bin, "-nostdin", "-hide_banner", "-loglevel", "error"]
    if is_http:
        cmd.extend(["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "2"])
        if headers:
            header_blob = "".join(f"{k}: {v}\r\n" for k, v in headers.items() if k and v)
            if header_blob:
                cmd.extend(["-headers", header_blob])
    if seek_sec > 1.0:
        cmd.extend(["-ss", f"{seek_sec:.1f}"])
    cmd.extend(
        [
            "-i",
            source,
            "-t",
            str(int(clip_seconds)),
            "-vn",
            "-ac",
            "1",
            "-ar",
            str(int(sample_rate)),
            "-f",
            "f32le",
            "pipe:1",
        ]
    )

    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout_bytes, stderr_bytes = await asyncio.wait_for(proc.communicate(), timeout=_FFMPEG_TIMEOUT_SEC)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        raise RuntimeError("Таймаут ffmpeg під час аналізу аудіо") from None

    if proc.returncode != 0 and len(stdout_bytes) < 4 * 4096:
        err_msg = stderr_bytes.decode("utf-8", errors="ignore").strip()[:200]
        raise RuntimeError(f"ffmpeg завершився з кодом {proc.returncode}: {err_msg}")

    trimmed_len = (len(stdout_bytes) // 4) * 4
    if trimmed_len < 4 * 2048:
        raise RuntimeError("Отримано замало аудіоданих для аналізу")

    return np.frombuffer(stdout_bytes[:trimmed_len], dtype="<f4").copy()


async def _iter_track_audio_sources(
    session: AsyncSession,
    track: Track,
):
    """Lazily yield (source_path_or_url, approx_duration, headers) in fastest-first order.

    Avoids calling yt-dlp unless local file and AMQ TV-audio are absent or fail.
    """
    yielded_any = False

    if track.audio_file_id:
        af = await session.get(AudioFile, track.audio_file_id)
        if af and af.filename:
            try:
                local_path = audio_file_disk_path(af)
                if local_path.is_file():
                    yielded_any = True
                    yield (str(local_path), float(track.duration or af.duration or 180.0), {})
            except Exception as exc:
                logger.debug("Local audio path resolve failed for %s: %s", track.id, exc)

    safe_tv = sanitize_tv_audio_filename(track.tv_audio)
    if safe_tv:
        tv_dur = float(track.tv_video_duration or 90.0)
        for mirror in _AMQ_AUDIO_MIRRORS:
            yielded_any = True
            yield (f"{mirror}/{safe_tv}", tv_dur, dict(_AMQ_HEADERS))

    video_id = track.ytm_video_id or extract_video_id(track.link_youtube_music)
    if video_id:
        try:
            info = await ytm_service.extract_stream_info(video_id)
            if info and info.get("url"):
                yielded_any = True
                yield (
                    str(info["url"]),
                    float(track.duration or info.get("duration") or 180.0),
                    dict(info.get("headers") or {}),
                )
        except Exception as exc:
            logger.debug("YTM stream resolve for mood analysis failed (%s): %s", track.id, exc)
    elif not yielded_any and track.ytm_status == "unsearched":
        try:
            loaded = (
                await session.execute(
                    select(Track)
                    .where(Track.id == track.id)
                    .options(
                        selectinload(Track.anime),
                        selectinload(Track.artist_links).selectinload(TrackArtist.artist),
                    )
                )
            ).scalar_one_or_none()
            if loaded is not None:
                ordered = sorted(loaded.artist_links or [], key=lambda lnk: lnk.position)
                artist_display = ", ".join(lnk.artist.name for lnk in ordered if lnk.artist)
                anime_title = loaded.anime.title if loaded.anime else ""
                resolved = await ytm_service.resolve_track(loaded.title, artist_display, anime_title)
                if resolved and resolved.get("url"):
                    if resolved.get("videoId"):
                        track.ytm_video_id = str(resolved["videoId"])
                        track.ytm_status = "resolved"
                    if resolved.get("duration") and float(resolved["duration"]) >= 30.0:
                        track.duration = float(resolved["duration"])
                    yield (
                        str(resolved["url"]),
                        float(track.duration or resolved.get("duration") or 180.0),
                        dict(resolved.get("headers") or {}),
                    )
        except Exception as exc:
            logger.debug("YTM auto-resolve for mood analysis failed (%s): %s", track.id, exc)


async def analyze_track_mood(
    session: AsyncSession,
    track: Track,
    *,
    force: bool = False,
) -> dict[str, Any] | None:
    """Analyze a track's audio mood/energy and update its DB fields (unless mood_locked and not force)."""
    if track.mood_locked and not force:
        return {
            "trackId": track.id,
            "mood": track.mood,
            "energy": track.energy,
            "bpm": track.bpm,
            "skipped": True,
            "reason": "locked",
        }

    tried_any = False
    last_err: Exception | None = None
    async for src, dur, hdrs in _iter_track_audio_sources(session, track):
        tried_any = True
        try:
            pcm = await extract_audio_pcm_slice(src, duration=dur, headers=hdrs)
            metrics = await asyncio.to_thread(analyze_pcm_samples, pcm, _SAMPLE_RATE)
            track.mood = metrics["mood"]
            track.energy = metrics["energy"]
            track.bpm = metrics["bpm"]
            track.mood_analyzed_at = datetime.now(timezone.utc)
            if force:
                track.mood_locked = False
            return {
                "trackId": track.id,
                "mood": track.mood,
                "energy": track.energy,
                "bpm": track.bpm,
                "skipped": False,
            }
        except Exception as exc:
            last_err = exc
            continue

    if tried_any:
        logger.warning("Mood analysis failed for track %s (%s): %s", track.id, track.title, last_err)
    return None


class MoodBatchRunner:
    """Background batch analyzer for computing mood/energy across unanalyzed tracks."""

    def __init__(self) -> None:
        self._task: asyncio.Task | None = None
        self._stop_requested: bool = False
        self._state: dict[str, Any] = {
            "running": False,
            "total": 0,
            "processed": 0,
            "succeeded": 0,
            "failed": 0,
            "currentTrackTitle": None,
            "startedAt": None,
            "finishedAt": None,
        }

    def is_running(self) -> bool:
        return bool(self._task is not None and not self._task.done())

    async def get_status(self, session: AsyncSession) -> dict[str, Any]:
        rows = (
            await session.execute(
                select(Track.mood, func.count(Track.id))
                .where(Track.is_banned.is_(False))
                .group_by(Track.mood)
            )
        ).all()
        counts: dict[str, int] = {m: 0 for m in VALID_MOODS}
        unanalyzed = 0
        for mood_val, cnt in rows:
            if mood_val in counts:
                counts[str(mood_val)] = int(cnt)
            else:
                unanalyzed += int(cnt)
        total_tracks = sum(counts.values()) + unanalyzed
        return {
            **self._state,
            "running": self.is_running(),
            "ffmpegAvailable": resolve_ffmpeg_bin() is not None,
            "counts": {
                **counts,
                "unanalyzed": unanalyzed,
                "total": total_tracks,
            },
        }

    def request_stop(self) -> bool:
        if not self.is_running():
            return False
        self._stop_requested = True
        return True

    async def start(
        self,
        session_factory: async_sessionmaker[AsyncSession],
        *,
        force: bool = False,
        limit: int = 500,
        on_finished: Any = None,
    ) -> dict[str, Any]:
        if self.is_running():
            return {"started": False, "alreadyRunning": True, **self._state}

        if resolve_ffmpeg_bin() is None:
            raise RuntimeError("ffmpeg недоступний на сервері — аналіз аудіо неможливий")

        async with session_factory() as s:
            stmt = select(Track.id).where(Track.is_banned.is_(False))
            if force:
                stmt = stmt.where(Track.mood_locked.is_(False))
            else:
                stmt = stmt.where(Track.mood.is_(None), Track.mood_locked.is_(False))
            stmt = stmt.limit(max(1, min(int(limit or 500), 2000)))
            track_ids = list((await s.execute(stmt)).scalars().all())

        self._stop_requested = False
        self._state = {
            "running": bool(track_ids),
            "total": len(track_ids),
            "processed": 0,
            "succeeded": 0,
            "failed": 0,
            "currentTrackTitle": None,
            "startedAt": datetime.now(timezone.utc).isoformat(),
            "finishedAt": None if track_ids else datetime.now(timezone.utc).isoformat(),
        }

        if not track_ids:
            return {"started": False, "alreadyRunning": False, **self._state}

        async def _worker() -> None:
            # Keep manual batch mood analysis single-threaded to avoid spiking CPU on low-core servers.
            sem = asyncio.Semaphore(1)

            async def _process_one(tid: str) -> None:
                if self._stop_requested:
                    return
                async with sem:
                    if self._stop_requested:
                        return
                    try:
                        async with session_factory() as s:
                            tr = await s.get(Track, tid)
                            if tr is None or tr.is_banned:
                                self._state["processed"] += 1
                                return
                            self._state["currentTrackTitle"] = tr.title
                            res = await analyze_track_mood(s, tr, force=force)
                            if res is not None and not res.get("skipped"):
                                await s.commit()
                                self._state["succeeded"] += 1
                            else:
                                self._state["failed"] += 1
                    except Exception as exc:
                        logger.warning("Batch mood analysis error for %s: %s", tid, exc)
                        self._state["failed"] += 1
                    finally:
                        self._state["processed"] += 1

            try:
                await asyncio.gather(*(_process_one(tid) for tid in track_ids))
            finally:
                self._state["running"] = False
                self._state["currentTrackTitle"] = None
                self._state["finishedAt"] = datetime.now(timezone.utc).isoformat()
                if callable(on_finished) and self._state["succeeded"] > 0:
                    try:
                        await on_finished()
                    except Exception as exc:
                        logger.debug("Mood batch on_finished callback error: %s", exc)

        self._task = asyncio.create_task(_worker())
        return {"started": True, "alreadyRunning": False, **self._state}


mood_batch_runner = MoodBatchRunner()
