"""Resolve media without holding the queue lock or an open database transaction."""
from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field

from sqlalchemy import select, update

from backend.db.models import AudioCandidate, Track, utcnow
from backend.services.audio_meta import normalize_playable_duration
from backend.services.catalog import audio_file_disk_path, load_track_with_relations, serialize_track
from backend.services.resilience import shared
from backend.services.ytm import YTMTransientError

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class PoolEntry:
    id: str
    anime_id: str | None
    mood: str | None


async def build_pool(session):
    # Actual file existence is checked only for candidates, not for every song.
    viable = (Track.audio_file_id.is_not(None) | (Track.ytm_status != "not_found")
              | Track.tv_audio.is_not(None) | Track.id.in_(select(AudioCandidate.track_id)))
    rows = await session.execute(select(Track.id, Track.anime_id, Track.mood)
                                 .where(Track.is_banned.is_(False), viable))
    return tuple(PoolEntry(*row) for row in rows)


def fingerprint(track):
    return (track.id, track.title, track.audio_file_id, track.ytm_video_id,
            track.ytm_status, track.tv_audio, track.is_banned)


@dataclass
class Probe:
    signature: tuple
    source: str = ""
    duration: float = 0
    video: str | None = None
    resolved: dict | None = None
    missing: bool = False
    checks: dict = field(default_factory=dict)

    def matches(self, track):
        return track is not None and self.signature == fingerprint(track)

    def serialize(self, track):
        item = serialize_track(track)
        item.update(duration=self.duration, audioSource=self.source, playable=True,
                    audioUrl=f"/audio/track/{track.id}", ytmVideoId=self.video)
        if self.source != "local":
            item["audioFileId"] = None
        mark_alternate_playback(item, track)
        return item

    async def apply(self, session, track):
        for vid, ok in self.checks.items():
            await session.execute(update(AudioCandidate).where(
                AudioCandidate.track_id == track.id, AudioCandidate.video_id == vid
            ).values(available=ok, checked_at=utcnow(),
                     failures=AudioCandidate.failures + int(not ok)))
        before = (track.duration, track.ytm_status, track.ytm_video_id)
        if self.resolved:
            track.ytm_video_id = self.video
            track.link_youtube_music = self.resolved["url"]
        if self.video and self.video == track.ytm_video_id:
            track.ytm_status = "resolved"
            if abs(self.duration - (track.duration or 0)) > 1.5:
                track.duration = self.duration
        elif self.missing:
            track.ytm_status = "not_found"
            if self.source:
                track.duration = self.duration
        return before != (track.duration, track.ytm_status, track.ytm_video_id)


def mark_alternate_playback(item, track):
    """A listener hearing a fallback cannot vouch for the catalog's primary recording."""
    alternate = (item.get("audioFileId") != track.audio_file_id or
                 (not item.get("audioFileId") and item.get("ytmVideoId") != track.ytm_video_id))
    item["alternatePlayback"] = alternate
    if alternate:
        item["verified"] = False


async def inspect_source(ytm, track, alternatives, *, allow_tv=True, excluded=()):
    result = Probe(fingerprint(track))
    if track.is_banned:
        return result
    if track.audio_file and audio_file_disk_path(track.audio_file).is_file():
        result.source = "local"
        result.duration = normalize_playable_duration(track.audio_file.duration or track.duration)
        return result

    for vid in dict.fromkeys([track.ytm_video_id, *alternatives]):
        if not vid or vid in excluded:
            continue
        try:
            stream = await asyncio.wait_for(ytm.extract_stream_info(vid), 3 if alternatives else 5)
        except (TimeoutError, YTMTransientError):
            stream = None
        if vid in alternatives:
            result.checks[vid] = bool(stream)
        if stream:
            result.source, result.video = "ytm", vid
            result.duration = normalize_playable_duration(stream.get("duration") or track.duration)
            return result

    if not excluded and not track.ytm_video_id and track.ytm_status != "not_found":
        data = serialize_track(track)
        try:
            resolved = await asyncio.wait_for(ytm.resolve_track(
                title=track.title, artist_display=data["artistDisplay"],
                anime_title=data["animeOriginalTitle"] or data["animeTitle"]), 9)
            if resolved:
                result.resolved = resolved
                result.source, result.video = "ytm", resolved["videoId"]
                result.duration = normalize_playable_duration(resolved["duration"])
                return result
            result.missing = True
        except (YTMTransientError, TimeoutError):
            pass
    if track.tv_audio and (allow_tv or result.missing or track.ytm_status == "not_found"):
        result.source = "anisongdb"
        result.duration = normalize_playable_duration(track.tv_video_duration or track.duration)
    return result


async def probe_track(factory, ytm, tid, version, excluded=()):
    async def resolve():
        async with factory() as session:
            track = await load_track_with_relations(session, tid)
            if not track:
                return None
            ids = list(await session.scalars(select(AudioCandidate.video_id).where(
                AudioCandidate.track_id == tid).order_by(AudioCandidate.priority)))
        return await inspect_source(ytm, track, ids, excluded=excluded)
    try:
        return await asyncio.wait_for(shared((factory, tid, version, excluded), resolve), timeout=15)
    except TimeoutError:
        logger.warning("Audio resolution timed out for %s", tid)
        return None
