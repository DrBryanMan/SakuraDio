"""Continuous MP3 live radio stream hub (2-stage FFmpeg pipeline + ICY metadata + playlist builders)."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import shutil
import time
from pathlib import Path
from typing import Any, AsyncIterator
from xml.sax.saxutils import escape as xml_escape

from backend.config import settings
from backend.db.database import async_session_factory
from backend.services.catalog import audio_file_disk_path, load_track_with_relations
from backend.services.ytm import extract_video_id, ytm_service

logger = logging.getLogger(__name__)

PCM_SAMPLE_RATE = 44100
PCM_CHANNELS = 2
PCM_BYTES_PER_SAMPLE = 2
PCM_BYTES_PER_SEC = PCM_SAMPLE_RATE * PCM_CHANNELS * PCM_BYTES_PER_SAMPLE  # 176400 B/s
PCM_CHUNK_DURATION = 0.1  # 100ms
PCM_SILENCE_CHUNK = bytes(int(PCM_BYTES_PER_SEC * PCM_CHUNK_DURATION))
MP3_READ_SIZE = 4096
# Retry back-off for the PCM feeder: without it a track that cannot be resolved (yt-dlp failing) or whose
# audio ends before RadioEngine advances makes the feeder re-run yt-dlp / respawn ffmpeg several times a second.
FEEDER_RETRY_MIN_SEC = 0.5
FEEDER_RETRY_MAX_SEC = 15.0
SUBSCRIBER_QUEUE_SIZE = 64
ICY_METAINT = 16000
STATION_NAME = "sakuradio. - Anime Online Radio"
STATION_GENRE = "Anime, J-Pop, OST"
AMQ_CDN_PRIMARY = "https://eudist.animemusicquiz.com"


def format_stream_title(current: dict[str, Any] | None, *, paused: bool = False) -> str:
    """Build clean ICY StreamTitle string from RadioEngine.current dict."""
    if paused or not current:
        return "sakuradio. — Етер на паузі" if paused else STATION_NAME
    artist = str(current.get("artistDisplay") or "").strip()
    title = str(current.get("title") or "").strip()
    anime = str(current.get("animeTitle") or "").strip()
    base = f"{artist} - {title}" if (artist and title) else (title or artist or STATION_NAME)
    if anime and anime.lower() not in base.lower():
        full = f"{base} ({anime})"
    else:
        full = base
    # ICY StreamTitle cannot contain single quotes cleanly or control chars
    return full.replace("'", "’").replace("\r", " ").replace("\n", " ").strip()[:240]


def encode_icy_metadata(stream_title: str) -> bytes:
    """Encode an ICY metadata block (1 length byte + 16-byte padded UTF-8 payload)."""
    clean = stream_title.replace("'", "’").replace("\r", " ").replace("\n", " ").strip()
    if not clean:
        return b"\x00"
    payload = f"StreamTitle='{clean}';".encode("utf-8")
    # Max ICY block payload is 255 * 16 = 4080 bytes
    if len(payload) > 4080:
        payload = payload[:4078] + b"';"
    blocks = (len(payload) + 15) // 16
    padded = payload.ljust(blocks * 16, b"\x00")
    return bytes([blocks]) + padded


async def icy_metadata_stream(
    audio_chunks: AsyncIterator[bytes],
    get_title: Any,
    metaint: int = ICY_METAINT,
) -> AsyncIterator[bytes]:
    """Multiplex raw MP3 audio chunks with ICY metadata blocks every `metaint` bytes."""
    until_meta = metaint
    last_sent_title: str | None = None

    async for chunk in audio_chunks:
        if not chunk:
            continue
        view = memoryview(chunk)
        offset = 0
        total = len(view)
        while offset < total:
            take = min(until_meta, total - offset)
            yield bytes(view[offset : offset + take])
            offset += take
            until_meta -= take
            if until_meta == 0:
                current_title = str(get_title() or STATION_NAME)
                if current_title != last_sent_title:
                    yield encode_icy_metadata(current_title)
                    last_sent_title = current_title
                else:
                    yield b"\x00"
                until_meta = metaint


def build_m3u_playlist(stream_url: str, *, station_name: str = STATION_NAME) -> str:
    return f"#EXTM3U\n#EXTINF:-1,{station_name}\n{stream_url}\n"


def build_pls_playlist(stream_url: str, *, station_name: str = STATION_NAME) -> str:
    return (
        "[playlist]\n"
        "NumberOfEntries=1\n"
        f"File1={stream_url}\n"
        f"Title1={station_name}\n"
        "Length1=-1\n"
        "Version=2\n"
    )


def build_xspf_playlist(
    stream_url: str,
    *,
    station_name: str = STATION_NAME,
    site_url: str = "",
) -> str:
    safe_title = xml_escape(station_name)
    safe_loc = xml_escape(stream_url)
    info_tag = f"\n      <info>{xml_escape(site_url)}</info>" if site_url else ""
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<playlist version="1" xmlns="http://xspf.org/ns/0/">\n'
        f"  <title>{safe_title}</title>\n"
        "  <trackList>\n"
        "    <track>\n"
        f"      <location>{safe_loc}</location>\n"
        f"      <title>{safe_title}</title>{info_tag}\n"
        "    </track>\n"
        "  </trackList>\n"
        "</playlist>\n"
    )


class LiveStreamHub:
    """Lazy-started single-encoder continuous MP3 broadcast hub synced with RadioEngine."""

    def __init__(self) -> None:
        self._subscribers: set[asyncio.Queue[bytes | None]] = set()
        self._lock = asyncio.Lock()
        self._running = False
        self._stop_event = asyncio.Event()
        self._track_changed = asyncio.Event()
        self._encoder_proc: asyncio.subprocess.Process | None = None
        self._decoder_proc: asyncio.subprocess.Process | None = None
        self._feeder_task: asyncio.Task[Any] | None = None
        self._reader_task: asyncio.Task[Any] | None = None
        self._idle_task: asyncio.Task[Any] | None = None
        self._current_title: str = STATION_NAME
        self._active_track_key: tuple[bool, str | None, int | None] | None = None
        self._radio_engine: Any = None

    def bind_radio_engine(self, engine: Any) -> None:
        self._radio_engine = engine
        self._sync_title()

    @property
    def listeners_count(self) -> int:
        return len(self._subscribers)

    @property
    def current_title(self) -> str:
        return self._current_title

    _ffmpeg_cache: tuple[str, str | None, float] | None = None
    _FFMPEG_CACHE_TTL_SEC = 60.0

    @classmethod
    def resolve_ffmpeg_bin(cls) -> str | None:
        """Locate ffmpeg binary via FFMPEG_PATH, PATH, or common Windows install locations (cached 60s)."""
        configured = getattr(settings, "ffmpeg_path", "").strip()
        now = time.monotonic()
        cached = cls._ffmpeg_cache
        if cached is not None and cached[0] == configured and (now - cached[2]) < cls._FFMPEG_CACHE_TTL_SEC:
            return cached[1]

        result: str | None = None
        if configured:
            if Path(configured).is_file():
                result = configured
            else:
                result = shutil.which(configured)

        if result is None:
            result = shutil.which("ffmpeg")

        if result is None and os.name == "nt":
            local_app = os.environ.get("LOCALAPPDATA", "")
            user_prof = os.environ.get("USERPROFILE", "")
            prog_data = os.environ.get("ProgramData", "")
            candidates = [
                Path(local_app) / "Microsoft" / "WinGet" / "Links" / "ffmpeg.exe" if local_app else None,
                Path("C:/ffmpeg/bin/ffmpeg.exe"),
                Path("C:/Program Files/ffmpeg/bin/ffmpeg.exe"),
                Path(user_prof) / "scoop" / "shims" / "ffmpeg.exe" if user_prof else None,
                Path(prog_data) / "chocolatey" / "bin" / "ffmpeg.exe" if prog_data else None,
            ]
            for cand in candidates:
                if cand and cand.is_file():
                    result = str(cand)
                    break

        cls._ffmpeg_cache = (configured, result, now)
        return result

    @classmethod
    def ffmpeg_available(cls) -> bool:
        return cls.resolve_ffmpeg_bin() is not None

    def _sync_title(self) -> None:
        if self._radio_engine is None:
            self._current_title = STATION_NAME
            return
        self._current_title = format_stream_title(
            self._radio_engine.current,
            paused=bool(self._radio_engine.broadcast_paused),
        )

    def _current_track_key(self) -> tuple[bool, str | None, int | None]:
        if self._radio_engine is None:
            return (True, None, None)
        paused = bool(self._radio_engine.broadcast_paused)
        cur = self._radio_engine.current
        if paused or not cur or not cur.get("id"):
            return (True, None, None)
        return (False, str(cur["id"]), int(cur.get("streamRevision") or cur.get("startedAt") or 0))

    def notify_state_changed(self) -> None:
        """Called by RadioEngine on state broadcast; only interrupts decoder when track/pause actually changes."""
        self._sync_title()
        new_key = self._current_track_key()
        if new_key != self._active_track_key:
            self._active_track_key = new_key
            self._track_changed.set()

    async def subscribe(self) -> asyncio.Queue[bytes | None]:
        """Register a new external stream listener and lazily start FFmpeg pipeline."""
        async with self._lock:
            if len(self._subscribers) >= settings.live_stream_max_listeners:
                raise RuntimeError("Досягнуто ліміту одночасних слухачів зовнішнього стріму")
            if not self.ffmpeg_available():
                raise FileNotFoundError("ffmpeg не знайдено на сервері")

            if self._idle_task and not self._idle_task.done():
                self._idle_task.cancel()
                self._idle_task = None

            q: asyncio.Queue[bytes | None] = asyncio.Queue(maxsize=SUBSCRIBER_QUEUE_SIZE)
            self._subscribers.add(q)

            if not self._running:
                await self._start_pipeline_locked()
            return q

    async def unsubscribe(self, q: asyncio.Queue[bytes | None]) -> None:
        async with self._lock:
            self._subscribers.discard(q)
            if not self._subscribers and self._running:
                if self._idle_task and not self._idle_task.done():
                    self._idle_task.cancel()
                self._idle_task = asyncio.create_task(self._idle_shutdown_after_delay())

    async def _idle_shutdown_after_delay(self) -> None:
        try:
            await asyncio.sleep(settings.live_stream_idle_timeout)
        except asyncio.CancelledError:
            return
        async with self._lock:
            if not self._subscribers and self._running:
                logger.info("LiveStreamHub idle for %ds — stopping FFmpeg encoder", settings.live_stream_idle_timeout)
                await self._stop_pipeline_locked()

    async def stop(self) -> None:
        """Gracefully stop encoder, decoder, and disconnect all listeners."""
        async with self._lock:
            if self._idle_task and not self._idle_task.done():
                self._idle_task.cancel()
                self._idle_task = None
            await self._stop_pipeline_locked()
            for q in list(self._subscribers):
                with contextlib.suppress(asyncio.QueueFull):
                    q.put_nowait(None)
            self._subscribers.clear()

    async def _start_pipeline_locked(self) -> None:
        self._stop_event.clear()
        self._track_changed.clear()
        self._sync_title()

        ffmpeg_bin = self.resolve_ffmpeg_bin()
        if not ffmpeg_bin:
            raise FileNotFoundError("ffmpeg не знайдено на сервері")

        bitrate = f"{settings.live_stream_bitrate}k"
        self._encoder_proc = await asyncio.create_subprocess_exec(
            ffmpeg_bin,
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "s16le",
            "-ar",
            str(PCM_SAMPLE_RATE),
            "-ac",
            str(PCM_CHANNELS),
            "-i",
            "pipe:0",
            "-c:a",
            "libmp3lame",
            "-b:a",
            bitrate,
            "-ar",
            str(PCM_SAMPLE_RATE),
            "-ac",
            str(PCM_CHANNELS),
            "-f",
            "mp3",
            "pipe:1",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        self._running = True
        self._reader_task = asyncio.create_task(self._encoder_reader_loop())
        self._feeder_task = asyncio.create_task(self._pcm_feeder_loop())
        logger.info("LiveStreamHub started continuous MP3 encoder (%s)", bitrate)

    async def _stop_pipeline_locked(self) -> None:
        self._running = False
        self._stop_event.set()
        self._track_changed.set()

        await self._terminate_proc(self._decoder_proc)
        self._decoder_proc = None

        if self._feeder_task:
            self._feeder_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._feeder_task
            self._feeder_task = None

        if self._encoder_proc and self._encoder_proc.stdin:
            with contextlib.suppress(Exception):
                self._encoder_proc.stdin.close()
        await self._terminate_proc(self._encoder_proc)
        self._encoder_proc = None

        if self._reader_task:
            self._reader_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._reader_task
            self._reader_task = None

    @staticmethod
    async def _terminate_proc(proc: asyncio.subprocess.Process | None) -> None:
        if proc is None or proc.returncode is not None:
            return
        with contextlib.suppress(ProcessLookupError):
            proc.terminate()
        try:
            await asyncio.wait_for(proc.wait(), timeout=2.0)
        except asyncio.TimeoutError:
            with contextlib.suppress(ProcessLookupError):
                proc.kill()
            with contextlib.suppress(Exception):
                await proc.wait()

    async def _encoder_reader_loop(self) -> None:
        """Read encoded MP3 frames from master FFmpeg and fan out to all subscribers."""
        proc = self._encoder_proc
        if not proc or not proc.stdout:
            return
        try:
            while not self._stop_event.is_set():
                chunk = await proc.stdout.read(MP3_READ_SIZE)
                if not chunk:
                    break
                stale: list[asyncio.Queue[bytes | None]] = []
                for q in list(self._subscribers):
                    try:
                        q.put_nowait(chunk)
                    except asyncio.QueueFull:
                        # Drop oldest frame or disconnect stalled client
                        with contextlib.suppress(asyncio.QueueEmpty):
                            q.get_nowait()
                        try:
                            q.put_nowait(chunk)
                        except asyncio.QueueFull:
                            stale.append(q)
                for q in stale:
                    self._subscribers.discard(q)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("LiveStreamHub encoder reader failed: %s", exc)

    async def _write_pcm(self, data: bytes) -> bool:
        proc = self._encoder_proc
        if not proc or not proc.stdin or proc.returncode is not None:
            return False
        try:
            proc.stdin.write(data)
            await proc.stdin.drain()
            return True
        except Exception:
            return False

    async def _resolve_track_input(self, track_id: str) -> tuple[str, dict[str, str]] | None:
        """Resolve local path, YTM stream URL + headers, or AMQ CDN URL for a track."""
        async with async_session_factory() as session:
            track = await load_track_with_relations(session, track_id)
            if not track or getattr(track, "is_banned", False):
                return None

            current = getattr(self._radio_engine, "current", None) or {}
            selected = current if current.get("id") == track_id else {}
            if track.audio_file_id and track.audio_file and selected.get("audioSource") in (None, "local"):
                path = audio_file_disk_path(track.audio_file)
                if path.exists():
                    return str(path), {}

            video_id = track.ytm_video_id or extract_video_id(track.link_youtube_music)
            if selected.get("audioSource") == "anisongdb":
                video_id = None
            elif selected.get("ytmVideoId"):
                video_id = selected["ytmVideoId"]
            await session.close()
            tried_ytm = False
            if video_id and (track.ytm_status != "not_found" or selected.get("ytmVideoId")):
                tried_ytm = True
                info = await ytm_service.extract_stream_info(video_id)
                if info and info.get("url"):
                    return str(info["url"]), dict(info.get("headers") or {})

            if tried_ytm and selected.get("ytmVideoId") and hasattr(self._radio_engine, "failover"):
                await self._radio_engine.failover(current, video_id)
                if self._radio_engine.current is not current:
                    return None
            if track.tv_audio:
                return (
                    f"{AMQ_CDN_PRIMARY}/{track.tv_audio}",
                    {"User-Agent": "SakuraDio/2.0 (Anime Online Radio)"},
                )

            # Last resort only if YTM was skipped above; repeating a failed extraction just burns CPU.
            if video_id and not tried_ytm:
                info = await ytm_service.extract_stream_info(video_id)
                if info and info.get("url"):
                    return str(info["url"]), dict(info.get("headers") or {})
        return None

    @staticmethod
    def _feeder_retry_delay(fails: int) -> float:
        """Exponential back-off: 0.1s (normal track-end gap), then 0.5s, 1s, 2s, 4s, 8s, capped at 15s."""
        if fails <= 0:
            return PCM_CHUNK_DURATION
        return min(FEEDER_RETRY_MAX_SEC, FEEDER_RETRY_MIN_SEC * (2 ** (fails - 1)))

    async def _write_silence_for(self, seconds: float) -> bool:
        """Feed real-time-paced silence for `seconds`, waking early on track change / stop.

        Returns False when the encoder pipe is gone (caller should stop the feeder).
        """
        deadline = time.monotonic() + max(0.0, seconds)
        while not self._stop_event.is_set() and not self._track_changed.is_set():
            if not await self._write_pcm(PCM_SILENCE_CHUNK):
                return False
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            try:
                await asyncio.wait_for(self._track_changed.wait(), timeout=min(PCM_CHUNK_DURATION, remaining))
            except asyncio.TimeoutError:
                pass
        return True

    async def _pcm_feeder_loop(self) -> None:
        """Continuously feed paced PCM from the active RadioEngine track (or silence) into master encoder."""
        play_key: tuple[str, int] | None = None
        fails = 0  # consecutive attempts for this play that produced no audio (drives back-off)
        try:
            while not self._stop_event.is_set():
                self._track_changed.clear()
                self._sync_title()
                self._active_track_key = self._current_track_key()

                engine = self._radio_engine
                current = engine.current if engine else None
                paused = bool(engine.broadcast_paused) if engine else True

                if paused or not current or not current.get("id"):
                    ok = await self._write_pcm(PCM_SILENCE_CHUNK)
                    if not ok:
                        break
                    try:
                        await asyncio.wait_for(self._track_changed.wait(), timeout=PCM_CHUNK_DURATION)
                    except asyncio.TimeoutError:
                        pass
                    continue

                track_id = str(current["id"])
                started_at_ms = int(current.get("startedAt") or int(time.time() * 1000))
                if play_key != (track_id, started_at_ms):
                    play_key = (track_id, started_at_ms)
                    fails = 0
                resolved = await self._resolve_track_input(track_id)
                if not resolved:
                    fails += 1
                    if not await self._write_silence_for(self._feeder_retry_delay(fails)):
                        break
                    continue

                src_url, headers = resolved
                ffmpeg_bin = self.resolve_ffmpeg_bin() or "ffmpeg"
                elapsed = max(0.0, (time.time() * 1000.0 - started_at_ms) / 1000.0)
                cmd = [ffmpeg_bin, "-hide_banner", "-loglevel", "error", "-re"]
                if src_url.startswith(("http://", "https://")):
                    cmd.extend(["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "3"])
                    if headers:
                        header_blob = "".join(f"{k}: {v}\r\n" for k, v in headers.items() if k and v)
                        if header_blob:
                            cmd.extend(["-headers", header_blob])
                if elapsed > 0.5:
                    cmd.extend(["-ss", f"{elapsed:.2f}"])
                cmd.extend(
                    [
                        "-i",
                        src_url,
                        "-vn",
                        "-f",
                        "s16le",
                        "-ar",
                        str(PCM_SAMPLE_RATE),
                        "-ac",
                        str(PCM_CHANNELS),
                        "pipe:1",
                    ]
                )

                decoder = await asyncio.create_subprocess_exec(
                    *cmd,
                    stdin=asyncio.subprocess.DEVNULL,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.DEVNULL,
                )
                self._decoder_proc = decoder
                produced_bytes = 0
                encoder_alive = True

                async def _pump_decoder_pcm() -> tuple[int, bool]:
                    nonlocal produced_bytes
                    assert decoder.stdout is not None
                    chunk_size = len(PCM_SILENCE_CHUNK)
                    while not self._stop_event.is_set() and not self._track_changed.is_set():
                        pcm = await decoder.stdout.read(chunk_size)
                        if not pcm:
                            return produced_bytes, True
                        produced_bytes += len(pcm)
                        if not await self._write_pcm(pcm):
                            return produced_bytes, False
                    return produced_bytes, True

                pump_task = asyncio.create_task(_pump_decoder_pcm())
                change_task = asyncio.create_task(self._track_changed.wait())
                try:
                    done, _ = await asyncio.wait(
                        {pump_task, change_task},
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    if change_task in done or self._track_changed.is_set() or self._stop_event.is_set():
                        pump_task.cancel()
                        with contextlib.suppress(asyncio.CancelledError):
                            await pump_task
                    elif pump_task in done:
                        with contextlib.suppress(asyncio.CancelledError):
                            _, encoder_alive = pump_task.result()
                        if not encoder_alive:
                            return
                finally:
                    for task in (pump_task, change_task):
                        if not task.done():
                            task.cancel()
                            with contextlib.suppress(asyncio.CancelledError):
                                await task
                    await self._terminate_proc(decoder)
                    if self._decoder_proc is decoder:
                        self._decoder_proc = None

                # Decoder ended before RadioEngine advanced (short file, duration mismatch, dropped connection).
                # Feed silence and retry with exponential back-off; a run that produced >= 1s of audio resets it.
                if not self._stop_event.is_set() and not self._track_changed.is_set():
                    fails = 0 if produced_bytes >= PCM_BYTES_PER_SEC else fails + 1
                    if not await self._write_silence_for(self._feeder_retry_delay(fails)):
                        break
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.exception("LiveStreamHub PCM feeder failed: %s", exc)


live_stream_hub = LiveStreamHub()
