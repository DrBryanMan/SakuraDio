"""Catalog CRUD, track normalization, artist deduplication, file management, and AnimeThemes syncing."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import shutil
from pathlib import Path
from typing import Any

from fastapi import HTTPException, UploadFile
from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from backend.config import settings
from backend.db.models import (
    Anime,
    Artist,
    ArtistRelease,
    AudioFile,
    IgnoredAnime,
    IgnoredTrack,
    MediaImage,
    QueueItem,
    Track,
    TrackArtist,
    utcnow,
)
from backend.services.animethemes import (
    fetch_anilist_anime_metadata,
    fetch_anilist_staff_photo,
    fetch_anime_by_mal_id,
)
from backend.services.audio_meta import (
    normalize_playable_duration,
    probe_audio_duration,
    save_upload_to_disk,
    validate_audio_upload_meta,
    validate_image_upload_meta,
)
from backend.services.hikka import (
    fetch_hikka_anime,
    fetch_hikka_anime_detail,
    search_hikka_anime,
    search_hikka_person_metadata,
)
from backend.services.security import (
    clean_optional_str,
    ensure_within_dir,
    sanitize_filename,
    validate_optional_url,
)
from backend.services.theme_sources import (
    canonical_title_key,
    sanitize_tv_audio_filename,
    sanitize_tv_video_filename,
    titles_match_fuzzy,
)
from backend.services.ytm import (
    extract_video_id,
    extract_ytm_channel_id,
    fetch_artist_metadata,
    ytm_service,
    ytm_watch_url,
)

logger = logging.getLogger(__name__)

VALID_TRACK_TYPES = {"OP", "ED", "OST"}


def normalize_name(value: str) -> str:
    return " ".join(value.strip().lower().split())


def canonical_track_key(title: str | None) -> str:
    """Canonical key for matching tracks across Hikka, AnisongDB, MAL, and local DB."""
    if not title:
        return ""
    canon = canonical_title_key(title)
    if canon:
        return canon[:255]
    return normalize_name(str(title))[:255]


def track_titles_match(
    title_a: str | None,
    title_b: str | None,
    *,
    canon_a: str | None = None,
    canon_b: str | None = None,
) -> bool:
    ka = canon_a if canon_a is not None else canonical_track_key(title_a)
    kb = canon_b if canon_b is not None else canonical_track_key(title_b)
    if not ka or not kb:
        return False
    return ka == kb or titles_match_fuzzy(ka, kb)


def ignored_track_matches_anime(
    row: IgnoredTrack,
    *,
    anime_id: str | None = None,
    mal_id: int | None = None,
    hikka_slug: str | None = None,
    animethemes_id: int | None = None,
    anime_title: str | None = None,
) -> bool:
    if anime_id and row.anime_id and row.anime_id == anime_id:
        return True
    if mal_id is not None and row.mal_id is not None:
        return int(row.mal_id) == int(mal_id)
    if hikka_slug and row.hikka_slug:
        if row.hikka_slug.strip().lower() == hikka_slug.strip().lower():
            return True
    if animethemes_id is not None and row.animethemes_id is not None:
        if int(row.animethemes_id) == int(animethemes_id):
            return True
    if anime_title and row.anime_title:
        if normalize_name(row.anime_title) == normalize_name(anime_title):
            return True
    return False


def theme_matches_ignored_track(
    theme_title: str | None,
    theme_slug: str | None,
    row: IgnoredTrack,
) -> bool:
    canon = canonical_track_key(theme_title)
    if canon and row.canonical_title:
        return track_titles_match(None, None, canon_a=canon, canon_b=row.canonical_title)
    if theme_slug and row.track_slug:
        return theme_slug.strip().lower() == row.track_slug.strip().lower()
    return False


def format_type_label(track_type: str | None, type_number: int | None) -> str:
    if not track_type:
        return ""
    if track_type in {"OP", "ED"} and type_number:
        return f"{track_type} {type_number}"
    return track_type


def format_part_title(part: int | None, part_label: str | None) -> str:
    if part and part_label:
        return f"Частина {part}: {part_label}"
    if part:
        return f"Частина {part}"
    if part_label:
        return part_label
    return ""


def normalize_track_fields(
    *,
    track_type: str | None = None,
    type_number: int | None = None,
    episode: int | None = None,
    part: int | None = None,
    part_label: str | None = None,
    album: str | None = None,
    link_youtube_music: str | None = None,
    link_spotify: str | None = None,
) -> dict[str, Any]:
    """Enforce domain normalization rules for track fields (PROMPT.md section 2.3)."""
    norm_type: str | None = None
    if track_type is not None and str(track_type).strip():
        candidate = str(track_type).strip().upper()
        if candidate not in VALID_TRACK_TYPES:
            raise HTTPException(status_code=400, detail="Тип треку має бути OP, ED, OST або порожнім")
        norm_type = candidate

    def _pos_int(val: Any, field_label: str) -> int | None:
        if val is None or val == "":
            return None
        try:
            num = int(val)
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=f"Поле «{field_label}» має бути цілим числом") from exc
        if num <= 0:
            raise HTTPException(status_code=400, detail=f"Поле «{field_label}» має бути додатним числом")
        return num

    norm_type_number = _pos_int(type_number, "Номер OP/ED") if norm_type in {"OP", "ED"} else None
    norm_episode = _pos_int(episode, "Епізод") if norm_type == "OST" else None
    norm_part = _pos_int(part, "Частина")
    norm_part_label = clean_optional_str(part_label, 200)
    norm_album = clean_optional_str(album, 200)
    norm_ytm = validate_optional_url(link_youtube_music, 500)
    norm_sp = validate_optional_url(link_spotify, 500)

    return {
        "type": norm_type,
        "type_number": norm_type_number,
        "episode": norm_episode,
        "part": norm_part,
        "part_label": norm_part_label,
        "album": norm_album,
        "link_youtube_music": norm_ytm,
        "link_spotify": norm_sp,
    }


def audio_file_disk_path(audio_file: AudioFile) -> Path:
    base = settings.library_dir if audio_file.status == "library" else settings.pending_dir
    return ensure_within_dir(base, base / audio_file.filename)


def serialize_audio_file(af: AudioFile) -> dict[str, Any]:
    return {
        "id": af.id,
        "filename": af.filename,
        "originalName": af.original_name,
        "mime": af.mime,
        "size": af.size,
        "duration": af.duration,
        "status": af.status,
        "uploadedAt": af.uploaded_at.isoformat() if af.uploaded_at else None,
        "streamUrl": f"/audio/file/{af.id}",
    }


_CYRILLIC_RE = re.compile(r"[А-Яа-яІіЇїЄєҐґ]")
VALID_ANIME_SEASONS = {"winter", "spring", "summer", "fall"}


def parse_genres_json(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except Exception:
        return []
    if not isinstance(parsed, list):
        return []
    out: list[str] = []
    for item in parsed:
        s = str(item or "").strip()
        if s and s not in out:
            out.append(s[:40])
    return out[:10]


def dump_genres_json(genres: list[str] | str | None) -> str | None:
    if genres is None:
        return None
    if isinstance(genres, str):
        raw_items = [part.strip() for part in genres.split(",")]
    else:
        raw_items = [str(part or "").strip() for part in genres]
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in raw_items:
        if not item:
            continue
        key = item.casefold()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(item[:40])
        if len(cleaned) >= 10:
            break
    return json.dumps(cleaned, ensure_ascii=False) if cleaned else None


def serialize_artist(artist: Artist, track_ids: list[str] | None = None) -> dict[str, Any]:
    data: dict[str, Any] = {
        "id": artist.id,
        "name": artist.name,
        "alias": artist.alias,
        "photo": artist.photo,
        "banner": artist.banner,
        "bio": artist.bio,
        "subscribers": artist.subscribers,
        "ytmChannelId": artist.ytm_channel_id,
        "links": {
            "youtubeMusic": artist.link_youtube_music,
            "spotify": artist.link_spotify,
        },
        "createdAt": artist.created_at.isoformat() if artist.created_at else None,
    }
    if track_ids is not None:
        data["trackIds"] = track_ids
    return data


def compute_review_version(
    *,
    track_id: str,
    anime_id: str | None,
    release_id: str | None,
    title: str,
    track_type: str | None,
    type_number: int | None,
    episode: int | None,
    part: int | None,
    part_label: str | None,
    album: str | None,
    audio_file_id: str | None,
    ytm_video_id: str | None,
    link_youtube_music: str | None,
    tv_audio: str | None,
    link_spotify: str | None,
    artists: list[tuple[str, str]],
) -> str:
    """Compute stable hash identifying a track's recording and core metadata for listener/admin reviews."""
    fields = (
        track_id, anime_id, release_id, title, track_type, type_number,
        episode, part, part_label, album, audio_file_id,
        ytm_video_id or extract_video_id(link_youtube_music), tv_audio,
        link_spotify, artists,
    )
    return hashlib.blake2s(json.dumps(fields, ensure_ascii=False).encode(), digest_size=16).hexdigest()


def review_version(track: Track) -> str:
    """Only changes to the recording or its identifying metadata invalidate listener feedback."""
    return compute_review_version(
        track_id=track.id,
        anime_id=track.anime_id,
        release_id=track.release_id,
        title=track.title,
        track_type=track.type,
        type_number=track.type_number,
        episode=track.episode,
        part=track.part,
        part_label=track.part_label,
        album=track.album,
        audio_file_id=track.audio_file_id,
        ytm_video_id=track.ytm_video_id,
        link_youtube_music=track.link_youtube_music,
        tv_audio=track.tv_audio,
        link_spotify=track.link_spotify,
        artists=[(link.artist_id, link.artist.name) for link in track.artist_links if link.artist],
    )


def serialize_track(
    track: Track,
    anime: Anime | None = None,
    release: ArtistRelease | None = None,
) -> dict[str, Any]:
    ordered_links = sorted(track.artist_links or [], key=lambda lnk: lnk.position)
    artist_ids = [lnk.artist_id for lnk in ordered_links]
    artist_names = [lnk.artist.name for lnk in ordered_links if lnk.artist is not None]
    artist_display = ", ".join(artist_names) if artist_names else "Невідомий"

    target_anime = anime or track.anime
    target_release = release or (track.release if track.release_id else None)
    if target_anime is not None:
        anime_display = target_anime.title_ua or target_anime.title
        anime_orig = target_anime.title
        anime_ja = target_anime.title_ja
        anime_poster = target_anime.poster
    elif target_release is not None:
        anime_display = target_release.title
        anime_orig = target_release.title
        anime_ja = None
        anime_poster = target_release.cover
    else:
        anime_display = ""
        anime_orig = ""
        anime_ja = None
        anime_poster = None

    if track.audio_file_id:
        audio_source = "local"
    elif track.ytm_video_id and track.ytm_status != "not_found":
        audio_source = "ytm"
    elif track.ytm_status == "not_found" and track.__dict__.get("alternate_video_id"):
        audio_source = "ytm"
    elif track.ytm_status == "not_found":
        audio_source = "anisongdb" if track.tv_audio else "none"
    elif track.ytm_video_id:
        audio_source = "ytm"
    else:
        audio_source = "auto"

    is_banned = bool(track.is_banned)
    playable = (not is_banned) and audio_source != "none"
    resolved_video_id = track.ytm_video_id or extract_video_id(track.link_youtube_music)
    resolved_clip_id = track.ytm_clip_video_id or resolved_video_id
    has_tv_video = (not is_banned) and bool(track.tv_video_hq or track.tv_video_mq)
    has_preview = (not is_banned) and bool(track.tv_audio or track.audio_file_id or resolved_video_id or track.title)
    version = review_version(track)

    return {
        "id": track.id,
        "reviewVersion": version,
        "verified": track.verified_version == version,
        "animeId": track.anime_id,
        "animeTitle": anime_display,
        "animeOriginalTitle": anime_orig,
        "animeTitleJa": anime_ja,
        "animePoster": anime_poster,
        "releaseId": track.release_id,
        "releaseTitle": target_release.title if target_release else None,
        "releaseType": target_release.release_type if target_release else None,
        "releaseYear": target_release.year if target_release else None,
        "trackNumber": track.track_number,
        "title": track.title,
        "artistIds": artist_ids,
        "artists": artist_names,
        "artistDisplay": artist_display,
        "type": track.type,
        "typeNumber": track.type_number,
        "typeLabel": format_type_label(track.type, track.type_number),
        "episode": track.episode,
        "part": track.part,
        "partLabel": track.part_label,
        "partTitle": format_part_title(track.part, track.part_label),
        "album": track.album or (target_release.title if target_release else None),
        "links": {
            "youtubeMusic": track.link_youtube_music,
            "spotify": track.link_spotify,
        },
        "ytmVideoId": track.ytm_video_id,
        "ytmClipVideoId": track.ytm_clip_video_id,
        "ytmStatus": track.ytm_status,
        "animethemesSlug": track.animethemes_slug,
        "audioFileId": track.audio_file_id,
        "audioFilename": track.audio_file.filename if track.audio_file else None,
        "audioSource": audio_source,
        "playable": playable,
        "audioUrl": f"/audio/track/{track.id}" if playable else None,
        "previewUrl": f"/audio/preview/{track.id}" if has_preview else None,
        "hasTvAudio": bool(track.tv_audio),
        "videoUrl": f"/video/track/{track.id}" if (not is_banned and resolved_clip_id) else None,
        "tvVideo": (
            {
                "url": f"/video/tv/{track.id}",
                "hq": bool(track.tv_video_hq),
                "mq": bool(track.tv_video_mq),
                "duration": track.tv_video_duration,
            }
            if has_tv_video
            else None
        ),
        "duration": normalize_playable_duration(track.duration),
        "mood": track.mood,
        "energy": round(float(track.energy), 3) if track.energy is not None else None,
        "bpm": round(float(track.bpm), 1) if track.bpm is not None else None,
        "moodLocked": bool(track.mood_locked),
        "isBanned": is_banned,
        "banVisible": bool(track.ban_visible) if is_banned else False,
        "bannedReason": track.banned_reason if is_banned else None,
        "bannedAt": track.banned_at.isoformat() if (is_banned and track.banned_at) else None,
    }


def serialize_anime(
    anime: Anime,
    include_tracks: bool = True,
    *,
    include_banned: bool = False,
) -> dict[str, Any]:
    data: dict[str, Any] = {
        "id": anime.id,
        "malId": anime.mal_id,
        "animethemesId": anime.animethemes_id,
        "hikkaSlug": anime.hikka_slug,
        "title": anime.title,
        "titleJa": anime.title_ja,
        "titleUa": anime.title_ua,
        "displayTitle": anime.title_ua or anime.title,
        "poster": anime.poster,
        "banner": anime.banner,
        "year": anime.year,
        "season": anime.season,
        "mediaType": anime.media_type,
        "status": anime.status,
        "episodes": anime.episodes,
        "score": anime.score,
        "studio": anime.studio,
        "genres": parse_genres_json(anime.genres_json),
        "hasFranchise": anime.has_franchise,
        "createdAt": anime.created_at.isoformat() if anime.created_at else None,
        "updatedAt": anime.updated_at.isoformat() if anime.updated_at else None,
    }
    if include_tracks:
        data["tracks"] = [
            serialize_track(t, anime=anime)
            for t in (anime.tracks or [])
            if include_banned or not t.is_banned or t.ban_visible
        ]
    return data


def serialize_artist_release(
    release: ArtistRelease,
    include_tracks: bool = True,
    *,
    include_banned: bool = False,
) -> dict[str, Any]:
    data: dict[str, Any] = {
        "id": release.id,
        "artistId": release.artist_id,
        "title": release.title,
        "releaseType": release.release_type,
        "year": release.year,
        "cover": release.cover,
        "ytmBrowseId": release.ytm_browse_id,
        "createdAt": release.created_at.isoformat() if release.created_at else None,
        "updatedAt": release.updated_at.isoformat() if release.updated_at else None,
    }
    if include_tracks:
        data["tracks"] = [
            serialize_track(t, release=release)
            for t in (release.tracks or [])
            if include_banned or not t.is_banned or t.ban_visible
        ]
    return data


async def load_full_catalog(
    session: AsyncSession,
    *,
    include_banned: bool = False,
    track_ids: set[str] | None = None,
    artist_ids: set[str] | None = None,
) -> dict[str, Any]:
    """Load complete rows, optionally restricted to parents and artists of edited tracks."""
    animes_stmt = (
        select(Anime)
        .options(
            selectinload(Anime.tracks).selectinload(Track.artist_links).selectinload(TrackArtist.artist),
            selectinload(Anime.tracks).selectinload(Track.audio_file),
        )
        .order_by(Anime.title.asc())
    )
    if track_ids is not None:
        animes_stmt = animes_stmt.where(Anime.id.in_(select(Track.anime_id).where(Track.id.in_(track_ids))))
    animes = (await session.execute(animes_stmt)).scalars().all()

    releases_stmt = (
        select(ArtistRelease)
        .options(
            selectinload(ArtistRelease.tracks).selectinload(Track.artist_links).selectinload(TrackArtist.artist),
            selectinload(ArtistRelease.tracks).selectinload(Track.audio_file),
        )
        .order_by(ArtistRelease.year.desc().nullslast(), ArtistRelease.title.asc())
    )
    if track_ids is not None:
        releases_stmt = releases_stmt.where(
            ArtistRelease.id.in_(select(Track.release_id).where(Track.id.in_(track_ids)))
        )
    releases = (await session.execute(releases_stmt)).scalars().all()

    hidden_banned_track_ids: set[str] = set()
    if track_ids is not None and artist_ids and not include_banned:
        # An artist may have hidden tracks outside the edited anime or release.
        hidden_banned_track_ids = set(await session.scalars(
            select(Track.id).where(Track.is_banned.is_(True), Track.ban_visible.is_(False))
        ))
    elif track_ids is None and not include_banned:
        for a in animes:
            for tr in a.tracks or []:
                if tr.is_banned and not tr.ban_visible:
                    hidden_banned_track_ids.add(tr.id)
        for rel in releases:
            for tr in rel.tracks or []:
                if tr.is_banned and not tr.ban_visible:
                    hidden_banned_track_ids.add(tr.id)

    artists_stmt = select(Artist).options(selectinload(Artist.track_links)).order_by(Artist.name.asc())
    if artist_ids is not None:
        artists_stmt = artists_stmt.where(Artist.id.in_(artist_ids))
    artists = (await session.execute(artists_stmt)).scalars().all() if artist_ids != set() else []

    return {
        "animes": [serialize_anime(a, include_tracks=True, include_banned=include_banned) for a in animes],
        "releases": [
            serialize_artist_release(r, include_tracks=True, include_banned=include_banned) for r in releases
        ],
        "artists": [
            serialize_artist(
                art,
                track_ids=[
                    lnk.track_id
                    for lnk in art.track_links
                    if include_banned or lnk.track_id not in hidden_banned_track_ids
                ],
            )
            for art in artists
        ],
    }


async def load_track_with_relations(session: AsyncSession, track_id: str) -> Track | None:
    stmt = (
        select(Track)
        .where(Track.id == track_id)
        .options(
            selectinload(Track.anime),
            selectinload(Track.release),
            selectinload(Track.audio_file),
            selectinload(Track.artist_links).selectinload(TrackArtist.artist),
        )
        .execution_options(populate_existing=True)
    )
    return (await session.execute(stmt)).scalar_one_or_none()


_YTM_ARTIST_SUFFIX_RE = re.compile(r"\s*-\s*topic$", re.IGNORECASE)


def parse_artist_names_csv(raw: str | None) -> list[str]:
    """Split comma-separated artist string, strip YouTube '- Topic' suffix, and skip placeholders."""
    if not raw:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for piece in str(raw).split(","):
        cleaned = _YTM_ARTIST_SUFFIX_RE.sub("", piece.strip()).strip()
        if not cleaned or cleaned.lower() == "невідомий":
            continue
        key = normalize_name(cleaned)
        if key and key not in seen:
            seen.add(key)
            out.append(cleaned)
    return out


async def get_or_create_artist(
    session: AsyncSession,
    name: str,
    *,
    alias: str | None = None,
    photo: str | None = None,
    match_alias: bool = False,
) -> tuple[Artist, bool]:
    """Find artist by case-insensitive name (or alias when match_alias=True) or create new."""
    cleaned = name.strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="Ім'я виконавця обов'язкове")
    norm = normalize_name(cleaned)

    existing = (
        await session.execute(select(Artist).where(Artist.name_normalized == norm))
    ).scalar_one_or_none()
    if existing:
        return existing, False

    if match_alias:
        artists_with_alias = (
            await session.execute(select(Artist).where(Artist.alias.is_not(None)))
        ).scalars().all()
        for art in artists_with_alias:
            if not art.alias:
                continue
            alias_parts = [p.strip() for p in re.split(r"[,;/]", art.alias) if p.strip()]
            if normalize_name(art.alias) == norm or any(normalize_name(p) == norm for p in alias_parts):
                return art, False

    artist = Artist(
        name=cleaned[:200],
        name_normalized=norm[:200],
        alias=clean_optional_str(alias, 200),
        photo=photo,
    )
    session.add(artist)
    await session.flush()
    return artist, True


async def resolve_artist_list(
    session: AsyncSession,
    primary_artist: str | None = None,
    extra_artists: list[str] | str | None = None,
    artist_ids: list[str] | None = None,
) -> list[Artist]:
    """Build ordered unique list of Artist ORM rows from names and/or IDs."""
    ordered: list[Artist] = []
    seen_ids: set[str] = set()

    if artist_ids:
        for aid in artist_ids:
            if not aid or aid in seen_ids:
                continue
            art = await session.get(Artist, aid)
            if art:
                ordered.append(art)
                seen_ids.add(art.id)

    names: list[str] = []
    if primary_artist and primary_artist.strip():
        names.append(primary_artist.strip())
    if isinstance(extra_artists, str):
        for piece in extra_artists.split(","):
            if piece.strip():
                names.append(piece.strip())
    elif isinstance(extra_artists, list):
        for piece in extra_artists:
            if piece and str(piece).strip():
                names.append(str(piece).strip())

    for n in names:
        art, _ = await get_or_create_artist(session, n, match_alias=True)
        if art.id not in seen_ids:
            ordered.append(art)
            seen_ids.add(art.id)

    return ordered


async def set_track_artists(session: AsyncSession, track: Track, artists: list[Artist]) -> None:
    existing_links = (
        await session.execute(select(TrackArtist).where(TrackArtist.track_id == track.id))
    ).scalars().all()
    for lnk in existing_links:
        await session.delete(lnk)
    await session.flush()

    for pos, artist in enumerate(artists):
        session.add(TrackArtist(track_id=track.id, artist_id=artist.id, position=pos))
    await session.flush()
    session.expire(track, ["artist_links"])


def set_track_recording(track: Track, video_id: str, stream: dict) -> None:
    track.ytm_video_id = video_id
    track.link_youtube_music = ytm_watch_url(video_id)
    track.ytm_status = "resolved"
    if not track.audio_file_id:
        track.duration = normalize_playable_duration(stream.get("duration"))


async def replace_track_artists(session: AsyncSession, track: Track, names: str) -> set[str]:
    affected = {link.artist_id for link in track.artist_links}
    artists = await resolve_artist_list(session, extra_artists=parse_artist_names_csv(names))
    affected.update(artist.id for artist in artists)
    await set_track_artists(session, track, artists)
    return affected


async def save_uploaded_image(session: AsyncSession, upload: UploadFile) -> str:
    """Save uploaded poster/photo image to media/images and return public /media/{id} URL."""
    ext, mime = validate_image_upload_meta(upload)
    img = MediaImage(filename="", mime=mime, size=0)
    session.add(img)
    await session.flush()

    safe_name = f"{img.id}{ext}"
    dest = ensure_within_dir(settings.images_dir, settings.images_dir / safe_name)
    size = await save_upload_to_disk(upload, dest, settings.max_image_size_bytes)
    img.filename = safe_name
    img.size = size
    await session.flush()
    return f"/media/{img.id}"


async def save_uploaded_audio(
    session: AsyncSession,
    upload: UploadFile,
    *,
    status: str = "library",
) -> AudioFile:
    """Validate and store an uploaded audio file into library or pending storage."""
    ext, mime = validate_audio_upload_meta(upload)
    original_name = Path(upload.filename or f"audio{ext}").name[:255]
    base_dir = settings.library_dir if status == "library" else settings.pending_dir

    safe_candidate = sanitize_filename(original_name, fallback_stem="track")
    if not safe_candidate.lower().endswith(ext):
        safe_candidate = f"{Path(safe_candidate).stem}{ext}"

    # Ensure unique filename in DB & disk
    final_name = safe_candidate
    counter = 1
    while True:
        exists_db = (
            await session.execute(select(AudioFile.id).where(AudioFile.filename == final_name))
        ).scalar_one_or_none()
        dest_candidate = ensure_within_dir(base_dir, base_dir / final_name)
        if not exists_db and not dest_candidate.exists():
            break
        stem = Path(safe_candidate).stem[:120]
        final_name = f"{stem}_{counter}{ext}"
        counter += 1

    dest = ensure_within_dir(base_dir, base_dir / final_name)
    size = await save_upload_to_disk(upload, dest, settings.max_audio_size_bytes)
    duration = await asyncio.to_thread(probe_audio_duration, dest)

    af = AudioFile(
        filename=final_name,
        original_name=original_name,
        mime=mime,
        size=size,
        duration=duration,
        status=status,
    )
    session.add(af)
    await session.flush()
    return af


async def move_audio_pending_to_library(session: AsyncSession, audio_file: AudioFile) -> AudioFile:
    """Promote a pending audio file to library status and move it on disk."""
    if audio_file.status == "library":
        return audio_file
    src = ensure_within_dir(settings.pending_dir, settings.pending_dir / audio_file.filename)
    dst = ensure_within_dir(settings.library_dir, settings.library_dir / audio_file.filename)
    settings.library_dir.mkdir(parents=True, exist_ok=True)
    if src.exists():
        shutil.move(str(src), str(dst))
    audio_file.status = "library"
    if not audio_file.duration or audio_file.duration < settings.min_duration_seconds:
        if dst.exists():
            audio_file.duration = await asyncio.to_thread(probe_audio_duration, dst)
    await session.flush()
    return audio_file


async def delete_audio_file_record(session: AsyncSession, audio_file: AudioFile) -> None:
    """Delete audio file from disk and database."""
    path = audio_file_disk_path(audio_file)
    await session.delete(audio_file)
    await session.flush()
    path.unlink(missing_ok=True)


async def rename_audio_file(session: AsyncSession, file_id: str, new_name_raw: str) -> AudioFile:
    af = await session.get(AudioFile, file_id)
    if not af:
        raise HTTPException(status_code=404, detail="Файл не знайдено")
    ext = Path(af.filename).suffix.lower()
    stripped = Path(new_name_raw.strip()).name
    if stripped.lower().endswith(ext):
        stem = stripped[: -len(ext)].strip()
    else:
        stem = stripped.strip()
    if not stem:
        raise HTTPException(status_code=400, detail="Нове ім'я файлу не може бути порожнім")

    new_filename = sanitize_filename(f"{stem}{ext}", fallback_stem="track")
    if not new_filename.lower().endswith(ext):
        new_filename = f"{Path(new_filename).stem}{ext}"

    if new_filename == af.filename:
        return af

    collision = (
        await session.execute(select(AudioFile.id).where(AudioFile.filename == new_filename))
    ).scalar_one_or_none()
    base_dir = settings.library_dir if af.status == "library" else settings.pending_dir
    src = ensure_within_dir(base_dir, base_dir / af.filename)
    dst = ensure_within_dir(base_dir, base_dir / new_filename)
    if collision or dst.exists():
        raise HTTPException(status_code=409, detail="Файл із такою назвою вже існує")

    if src.exists():
        src.rename(dst)
    af.filename = new_filename
    await session.flush()
    return af


async def upsert_anime_track(
    session: AsyncSession,
    *,
    anime_id: str,
    title: str,
    primary_artist: str | None = None,
    extra_artists: list[str] | str | None = None,
    artist_ids: list[str] | None = None,
    track_type: str | None = None,
    type_number: int | None = None,
    episode: int | None = None,
    part: int | None = None,
    part_label: str | None = None,
    album: str | None = None,
    link_youtube_music: str | None = None,
    link_spotify: str | None = None,
    audio_file_id: str | None = None,
    animethemes_slug: str | None = None,
    tv_video_hq: str | None = None,
    tv_video_mq: str | None = None,
    tv_audio: str | None = None,
    tv_video_duration: float | None = None,
    duration: float | None = None,
    sync_title_keys: set[str] | None = None,
    preserve_ytm_if_resolved: bool = False,
    unban_if_matched: bool = False,
) -> tuple[Track, bool]:
    """Create or upsert a track inside an anime (PROMPT.md section 5)."""
    anime = await session.get(Anime, anime_id)
    if not anime:
        raise HTTPException(status_code=404, detail="Аніме не знайдено")

    cleaned_title = title.strip()
    if not cleaned_title:
        raise HTTPException(status_code=400, detail="Назва треку обов'язкова")

    norm = normalize_track_fields(
        track_type=track_type,
        type_number=type_number,
        episode=episode,
        part=part,
        part_label=part_label,
        album=album,
        link_youtube_music=link_youtube_music,
        link_spotify=link_spotify,
    )
    artists = await resolve_artist_list(
        session,
        primary_artist=primary_artist,
        extra_artists=extra_artists,
        artist_ids=artist_ids,
    )
    primary_artist_id = artists[0].id if artists else None

    audio_file: AudioFile | None = None
    if audio_file_id:
        audio_file = await session.get(AudioFile, audio_file_id)
        if not audio_file or audio_file.status != "library":
            raise HTTPException(status_code=404, detail="Аудіофайл у бібліотеці не знайдено")
        # Check if bound to another track in another anime
        bound_other = (
            await session.execute(select(Track).where(Track.audio_file_id == audio_file_id))
        ).scalar_one_or_none()
        if bound_other and bound_other.anime_id != anime_id:
            raise HTTPException(status_code=409, detail="Цей файл уже прив'язано до іншого треку")

    # Upsert matching inside this anime
    existing_tracks = (
        await session.execute(
            select(Track)
            .where(Track.anime_id == anime_id)
            .options(selectinload(Track.artist_links))
        )
    ).scalars().all()

    matched: Track | None = None
    if audio_file_id:
        for tr in existing_tracks:
            if tr.audio_file_id == audio_file_id:
                matched = tr
                break

    if matched is None and animethemes_slug:
        slug_low = animethemes_slug.strip().lower()
        target_canon = canonical_title_key(cleaned_title)

        # Prefer canonical title match first so swapped OP/ED numbers (e.g. Death Note OP1/OP2)
        # or corrected artist names keep their original Track row, YTM mapping, and play history.
        if target_canon:
            title_candidates = [tr for tr in existing_tracks if canonical_title_key(tr.title) == target_canon]
            if title_candidates:
                exact_slug = next(
                    (tr for tr in title_candidates if tr.animethemes_slug and tr.animethemes_slug.strip().lower() == slug_low),
                    None,
                )
                same_type = next((tr for tr in title_candidates if tr.type == norm["type"]), None)
                matched = exact_slug or same_type or title_candidates[0]

        # Fall back to animethemes_slug when titles match fuzzily (e.g. version suffix on same slot)
        # or when the existing track's title isn't claimed by another incoming theme (numbered OP/ED only).
        if matched is None:
            allow_unmatched_slot_fallback = norm["type"] in {"OP", "ED"} and slug_low not in {"op", "ed", "ost"}
            for tr in existing_tracks:
                if tr.animethemes_slug and tr.animethemes_slug.strip().lower() == slug_low:
                    tr_canon = canonical_title_key(tr.title)
                    if titles_match_fuzzy(tr_canon, target_canon):
                        matched = tr
                        break
                    if not allow_unmatched_slot_fallback:
                        continue
                    if sync_title_keys and tr_canon and tr_canon != target_canon and tr_canon in sync_title_keys:
                        continue
                    matched = tr
                    break

    ytm_vid = extract_video_id(norm["link_youtube_music"])
    if matched is None and ytm_vid:
        for tr in existing_tracks:
            if tr.ytm_video_id and tr.ytm_video_id == ytm_vid:
                matched = tr
                break

    if matched is None:
        title_norm = normalize_name(cleaned_title)
        for tr in existing_tracks:
            if normalize_name(tr.title) != title_norm:
                continue
            tr_links = sorted(tr.artist_links or [], key=lambda l: l.position)
            tr_primary = tr_links[0].artist_id if tr_links else None
            if tr_primary == primary_artist_id or (not tr_primary and not primary_artist_id):
                matched = tr
                break
    clean_tv_hq = sanitize_tv_video_filename(tv_video_hq)
    clean_tv_mq = sanitize_tv_video_filename(tv_video_mq)
    clean_tv_audio = sanitize_tv_audio_filename(tv_audio)
    clean_tv_dur: float | None = None
    if tv_video_duration is not None:
        try:
            dval = float(tv_video_duration)
            if 5.0 <= dval <= 600.0:
                clean_tv_dur = round(dval, 2)
        except (TypeError, ValueError):
            clean_tv_dur = None

    created = matched is None
    if created:
        track = Track(
            anime_id=anime_id,
            title=cleaned_title[:255],
            type=norm["type"],
            type_number=norm["type_number"],
            episode=norm["episode"],
            part=norm["part"],
            part_label=norm["part_label"],
            album=norm["album"],
            link_youtube_music=norm["link_youtube_music"],
            link_spotify=norm["link_spotify"],
            ytm_video_id=ytm_vid,
            ytm_status="resolved" if ytm_vid else "unsearched",
            animethemes_slug=clean_optional_str(animethemes_slug, 100),
            tv_video_hq=clean_tv_hq,
            tv_video_mq=clean_tv_mq,
            tv_audio=clean_tv_audio,
            tv_video_duration=clean_tv_dur,
            audio_file_id=audio_file.id if audio_file else None,
            duration=normalize_playable_duration(audio_file.duration if audio_file else duration),
        )
        session.add(track)
        await session.flush()
    else:
        track = matched
        track.title = cleaned_title[:255]
        track.type = norm["type"]
        track.type_number = norm["type_number"]
        track.episode = norm["episode"]
        track.part = norm["part"]
        track.part_label = norm["part_label"]
        track.album = norm["album"]
        if norm["link_youtube_music"] is not None:
            has_existing_ytm = bool(track.ytm_video_id and track.ytm_status == "resolved")
            if not (preserve_ytm_if_resolved and has_existing_ytm):
                track.link_youtube_music = norm["link_youtube_music"]
                if ytm_vid:
                    track.ytm_video_id = ytm_vid
                    track.ytm_status = "resolved"
        if norm["link_spotify"] is not None:
            track.link_spotify = norm["link_spotify"]
        if animethemes_slug:
            track.animethemes_slug = clean_optional_str(animethemes_slug, 100)
        if clean_tv_hq:
            track.tv_video_hq = clean_tv_hq
        if clean_tv_mq:
            track.tv_video_mq = clean_tv_mq
        if clean_tv_audio:
            track.tv_audio = clean_tv_audio
        if clean_tv_dur is not None:
            track.tv_video_duration = clean_tv_dur
        if audio_file is not None:
            track.audio_file_id = audio_file.id
            track.duration = normalize_playable_duration(audio_file.duration)
        elif duration is not None and (not track.duration or track.duration == 180.0):
            track.duration = normalize_playable_duration(duration)
        if unban_if_matched and track.is_banned:
            track.is_banned = False
            track.banned_reason = None
            track.banned_at = None

    if unban_if_matched:
        await remove_ignored_tracks_matching(
            session,
            anime=anime,
            title=cleaned_title,
            track_slug=animethemes_slug,
        )

    if artists:
        await set_track_artists(session, track, artists)

    await session.flush()
    reloaded = await load_track_with_relations(session, track.id)
    assert reloaded is not None
    return reloaded, created


async def cleanup_orphan_artists(
    session: AsyncSession,
    *,
    candidate_ids: set[str] | None = None,
    preserve_customized: bool = True,
) -> int:
    """Delete Artist rows that have zero TrackArtist links (optionally scoped to candidate_ids)."""
    linked_ids_subq = select(TrackArtist.artist_id).distinct()
    stmt = select(Artist).where(Artist.id.not_in(linked_ids_subq))
    if candidate_ids is not None:
        if not candidate_ids:
            return 0
        stmt = stmt.where(Artist.id.in_(candidate_ids))
    if preserve_customized:
        stmt = stmt.where(
            Artist.alias.is_(None),
            Artist.photo.is_(None),
            Artist.banner.is_(None),
            Artist.bio.is_(None),
        )
    orphans = (await session.execute(stmt)).scalars().all()
    for art in orphans:
        await session.delete(art)
    if orphans:
        await session.flush()
    return len(orphans)


async def load_release_with_relations(session: AsyncSession, release_id: str) -> ArtistRelease | None:
    stmt = (
        select(ArtistRelease)
        .where(ArtistRelease.id == release_id)
        .options(
            selectinload(ArtistRelease.artist),
            selectinload(ArtistRelease.tracks).selectinload(Track.artist_links).selectinload(TrackArtist.artist),
            selectinload(ArtistRelease.tracks).selectinload(Track.audio_file),
        )
        .execution_options(populate_existing=True)
    )
    return (await session.execute(stmt)).scalar_one_or_none()


async def create_release_track(
    session: AsyncSession,
    *,
    release: ArtistRelease,
    primary_artist: Artist,
    title: str,
    track_number: int | None = None,
    duration: float | None = None,
    link_youtube_music: str | None = None,
    link_spotify: str | None = None,
    ytm_video_id: str | None = None,
    audio_file_id: str | None = None,
    extra_artists: list[str] | str | None = None,
) -> Track:
    """Create a track belonging to an ArtistRelease (no anime)."""
    cleaned_title = title.strip()[:255]
    if not cleaned_title:
        raise HTTPException(status_code=400, detail="Назва треку обов'язкова")

    norm = normalize_track_fields(
        track_type=None,
        type_number=None,
        episode=None,
        part=None,
        part_label=None,
        album=release.title,
        link_youtube_music=link_youtube_music,
        link_spotify=link_spotify,
    )

    audio_file: AudioFile | None = None
    if audio_file_id:
        audio_file = await session.get(AudioFile, audio_file_id)
        if not audio_file or audio_file.status != "library":
            raise HTTPException(status_code=404, detail="Аудіофайл у бібліотеці не знайдено")
        bound = (
            await session.execute(select(Track).where(Track.audio_file_id == audio_file_id))
        ).scalar_one_or_none()
        if bound:
            raise HTTPException(status_code=409, detail="Цей файл уже прив'язано до іншого треку")

    vid = (ytm_video_id or "").strip() or extract_video_id(norm["link_youtube_music"])
    ytm_url = norm["link_youtube_music"] or (f"https://music.youtube.com/watch?v={vid}" if vid else None)
    eff_duration = duration if duration and duration > 0 else (audio_file.duration if audio_file else None)

    track = Track(
        anime_id=None,
        release_id=release.id,
        track_number=track_number,
        title=cleaned_title,
        type=None,
        album=release.title[:200],
        link_youtube_music=ytm_url,
        link_spotify=norm["link_spotify"],
        ytm_video_id=vid or None,
        ytm_status="resolved" if vid else "unsearched",
        audio_file_id=audio_file.id if audio_file else None,
        duration=normalize_playable_duration(eff_duration),
    )
    session.add(track)
    await session.flush()

    extra = await resolve_artist_list(session, extra_artists=extra_artists)
    artists = [primary_artist, *[a for a in extra if a.id != primary_artist.id]]
    await set_track_artists(session, track, artists)
    return track


async def sync_themes_into_anime(
    session: AsyncSession,
    anime: Anime,
    parsed_animethemes: dict[str, Any],
) -> dict[str, Any]:
    """Merge parsed OP/ED songs and artists into an Anime without overwriting existing audio."""
    if parsed_animethemes.get("animethemesId") and not anime.animethemes_id:
        collision = (
            await session.execute(
                select(Anime.id).where(
                    Anime.animethemes_id == parsed_animethemes["animethemesId"],
                    Anime.id != anime.id,
                )
            )
        ).scalar_one_or_none()
        if not collision:
            anime.animethemes_id = int(parsed_animethemes["animethemesId"])
    if not anime.poster and parsed_animethemes.get("poster"):
        anime.poster = parsed_animethemes["poster"]

    prev_artist_rows = (
        await session.execute(
            select(TrackArtist.artist_id)
            .join(Track, Track.id == TrackArtist.track_id)
            .where(Track.anime_id == anime.id)
            .distinct()
        )
    ).scalars().all()
    previous_artist_ids = {str(aid) for aid in prev_artist_rows}

    themes = list(parsed_animethemes.get("themes") or [])
    sync_title_keys = {
        key for key in (canonical_title_key(th.get("title")) for th in themes) if key
    }

    ignored_rules = await find_ignored_tracks_for_anime(
        session,
        anime_id=anime.id,
        mal_id=anime.mal_id,
        hikka_slug=anime.hikka_slug,
        animethemes_id=anime.animethemes_id,
        anime_title=anime.title,
    )
    banned_tracks = (
        await session.execute(
            select(Track).where(Track.anime_id == anime.id, Track.is_banned.is_(True))
        )
    ).scalars().all()
    banned_track_keys = [
        (tr, canonical_track_key(tr.title), (tr.animethemes_slug or "").strip().lower())
        for tr in banned_tracks
    ]

    added = 0
    updated = 0
    skipped_ignored = 0
    added_titles: list[str] = []
    for theme in themes:
        th_title = str(theme.get("title") or "").strip()
        th_slug = clean_optional_str(theme.get("slug"), 100)
        th_canon = canonical_track_key(th_title)
        th_slug_low = (th_slug or "").strip().lower()

        matched_rule = next(
            (rule for rule in ignored_rules if theme_matches_ignored_track(th_title, th_slug, rule)),
            None,
        )
        if matched_rule is not None:
            if matched_rule.anime_id is None:
                matched_rule.anime_id = anime.id
            skipped_ignored += 1
            continue

        is_soft_banned = False
        for _btr, b_canon, b_slug_low in banned_track_keys:
            if th_canon and b_canon and track_titles_match(None, None, canon_a=th_canon, canon_b=b_canon):
                is_soft_banned = True
                break
            if not th_canon and th_slug_low and b_slug_low and th_slug_low == b_slug_low:
                is_soft_banned = True
                break
        if is_soft_banned:
            skipped_ignored += 1
            continue

        artists_list = theme.get("artists") or []
        primary = artists_list[0] if artists_list else None
        extras = artists_list[1:] if len(artists_list) > 1 else []
        _, was_created = await upsert_anime_track(
            session,
            anime_id=anime.id,
            title=theme["title"],
            primary_artist=primary,
            extra_artists=extras,
            track_type=theme.get("type"),
            type_number=theme.get("typeNumber"),
            part_label=theme.get("partLabel"),
            link_youtube_music=theme.get("youtubeMusic"),
            link_spotify=theme.get("spotify"),
            animethemes_slug=theme.get("slug"),
            tv_video_hq=theme.get("tvVideoHq"),
            tv_video_mq=theme.get("tvVideoMq"),
            tv_audio=theme.get("tvAudio"),
            tv_video_duration=theme.get("tvVideoDuration"),
            sync_title_keys=sync_title_keys,
            preserve_ytm_if_resolved=True,
        )
        if was_created:
            added += 1
            if len(added_titles) < 30:
                tp = str(theme.get("type") or "OST").upper()
                num = theme.get("typeNumber")
                tp_lbl = f"{tp} {num}" if tp in {"OP", "ED"} and num else tp
                art_str = ", ".join(str(a).strip() for a in artists_list if str(a).strip())
                label = f"{tp_lbl} · {theme['title']}"
                if art_str:
                    label = f"{label} — {art_str}"
                added_titles.append(label)
        else:
            updated += 1

    await cleanup_orphan_artists(session, candidate_ids=previous_artist_ids, preserve_customized=True)
    await session.flush()
    return {
        "tracksAdded": added,
        "tracksUpdated": updated,
        "tracksSkippedIgnored": skipped_ignored,
        "addedTrackTitles": added_titles,
    }


def serialize_ignored_anime(item: IgnoredAnime) -> dict[str, Any]:
    return {
        "id": item.id,
        "ignoredId": item.id,
        "malId": item.mal_id,
        "hikkaSlug": item.hikka_slug,
        "animethemesId": item.animethemes_id,
        "title": item.title,
        "titleUa": item.title_ua,
        "displayTitle": item.title_ua or item.title,
        "poster": item.poster,
        "year": item.year,
        "season": item.season,
        "themesCount": item.themes_count,
        "reason": item.reason,
        "ignoredAt": item.created_at.isoformat() if item.created_at else None,
        "status": "ignored",
    }


async def find_ignored_anime(
    session: AsyncSession,
    *,
    mal_id: int | None = None,
    hikka_slug: str | None = None,
    animethemes_id: int | None = None,
) -> IgnoredAnime | None:
    conditions = []
    if mal_id is not None:
        conditions.append(IgnoredAnime.mal_id == int(mal_id))
    if hikka_slug:
        conditions.append(IgnoredAnime.hikka_slug == hikka_slug.strip())
    if animethemes_id is not None:
        conditions.append(IgnoredAnime.animethemes_id == int(animethemes_id))
    if not conditions:
        return None
    return (await session.execute(select(IgnoredAnime).where(or_(*conditions)))).scalars().first()


async def upsert_ignored_anime(
    session: AsyncSession,
    *,
    title: str,
    mal_id: int | None = None,
    hikka_slug: str | None = None,
    animethemes_id: int | None = None,
    title_ua: str | None = None,
    poster: str | None = None,
    year: int | None = None,
    season: str | None = None,
    themes_count: int = 0,
    reason: str | None = None,
) -> tuple[IgnoredAnime, bool]:
    cleaned_title = title.strip()[:255]
    if not cleaned_title:
        raise HTTPException(status_code=400, detail="Назва аніме обов'язкова")

    clean_slug = clean_optional_str(hikka_slug, 255)
    clean_ua = clean_optional_str(title_ua, 255)
    clean_season = clean_optional_str(season, 20)
    clean_reason = clean_optional_str(reason, 200)
    safe_poster: str | None = None
    if poster:
        p = poster.strip()
        safe_poster = p if p.startswith("/media/") else validate_optional_url(p, 1000)

    existing = await find_ignored_anime(
        session,
        mal_id=mal_id,
        hikka_slug=clean_slug,
        animethemes_id=animethemes_id,
    )
    if existing is None:
        # Also check case-insensitive title when no external IDs were provided
        if mal_id is None and clean_slug is None and animethemes_id is None:
            norm = normalize_name(cleaned_title)
            all_ignored = (await session.execute(select(IgnoredAnime))).scalars().all()
            existing = next((x for x in all_ignored if normalize_name(x.title) == norm), None)

    if existing is not None:
        existing.title = cleaned_title
        if clean_ua:
            existing.title_ua = clean_ua
        if safe_poster:
            existing.poster = safe_poster
        if mal_id is not None and existing.mal_id is None:
            existing.mal_id = int(mal_id)
        if clean_slug and existing.hikka_slug is None:
            existing.hikka_slug = clean_slug
        if animethemes_id is not None and existing.animethemes_id is None:
            existing.animethemes_id = int(animethemes_id)
        if year is not None:
            existing.year = int(year)
        if clean_season:
            existing.season = clean_season
        if themes_count > 0:
            existing.themes_count = int(themes_count)
        if reason is not None:
            existing.reason = clean_reason
        await session.flush()
        return existing, False

    row = IgnoredAnime(
        mal_id=int(mal_id) if mal_id is not None else None,
        hikka_slug=clean_slug,
        animethemes_id=int(animethemes_id) if animethemes_id is not None else None,
        title=cleaned_title,
        title_ua=clean_ua,
        poster=safe_poster,
        year=int(year) if year is not None else None,
        season=clean_season,
        themes_count=max(0, int(themes_count or 0)),
        reason=clean_reason,
    )
    session.add(row)
    await session.flush()
    return row, True


async def remove_ignored_matching(
    session: AsyncSession,
    *,
    mal_id: int | None = None,
    hikka_slug: str | None = None,
    animethemes_id: int | None = None,
) -> int:
    """Remove any ignored_animes entries matching an imported/created anime."""
    conditions = []
    if mal_id is not None:
        conditions.append(IgnoredAnime.mal_id == int(mal_id))
    if hikka_slug:
        conditions.append(IgnoredAnime.hikka_slug == hikka_slug.strip())
    if animethemes_id is not None:
        conditions.append(IgnoredAnime.animethemes_id == int(animethemes_id))
    if not conditions:
        return 0
    result = await session.execute(delete(IgnoredAnime).where(or_(*conditions)))
    return int(result.rowcount or 0)


async def import_anime_from_animethemes_entry(
    session: AsyncSession,
    entry: dict[str, Any],
    *,
    enrich_hikka: bool = True,
) -> dict[str, Any]:
    """Create or update an anime from an AnimeThemes/Hikka entry, optionally enriching with Hikka UA metadata."""
    mal_id = entry.get("malId")
    at_id = entry.get("animethemesId")
    entry_title_ua = clean_optional_str(entry.get("titleUa"), 255)
    entry_title_ja = clean_optional_str(entry.get("titleJa"), 255)
    entry_hikka_slug = clean_optional_str(entry.get("hikkaSlug"), 255)

    need_hikka = bool(enrich_hikka and mal_id and not (entry_title_ua and entry_title_ja and entry_hikka_slug))
    hikka_data = await fetch_hikka_anime(int(mal_id)) if need_hikka else None

    anime: Anime | None = None
    if mal_id is not None:
        anime = (await session.execute(select(Anime).where(Anime.mal_id == int(mal_id)))).scalar_one_or_none()
    if anime is None and at_id is not None:
        anime = (
            await session.execute(select(Anime).where(Anime.animethemes_id == int(at_id)))
        ).scalar_one_or_none()
    if anime is None and entry_hikka_slug:
        anime = (
            await session.execute(select(Anime).where(Anime.hikka_slug == entry_hikka_slug))
        ).scalar_one_or_none()

    title = (hikka_data.get("title") if hikka_data else None) or entry.get("title") or f"MAL #{mal_id}"
    title_ja = (hikka_data.get("titleJa") if hikka_data else None) or entry_title_ja
    title_ua = (hikka_data.get("titleUa") if hikka_data else None) or entry_title_ua
    hikka_slug = (hikka_data.get("hikkaSlug") if hikka_data else None) or entry_hikka_slug
    poster = (hikka_data.get("poster") if hikka_data else None) or entry.get("poster")

    created_anime = anime is None
    if anime is None:
        anime = Anime(
            mal_id=int(mal_id) if mal_id is not None else None,
            animethemes_id=int(at_id) if at_id is not None else None,
            hikka_slug=hikka_slug,
            title=title[:255],
            title_ja=title_ja[:255] if title_ja else None,
            title_ua=title_ua[:255] if title_ua else None,
            poster=poster,
        )
        session.add(anime)
        await session.flush()
    else:
        if title_ja and not anime.title_ja:
            anime.title_ja = title_ja[:255]
        if title_ua and not anime.title_ua:
            anime.title_ua = title_ua[:255]
        if hikka_slug and not anime.hikka_slug:
            anime.hikka_slug = hikka_slug
        if poster and not anime.poster:
            anime.poster = poster

    # Apply any rich metadata already supplied on the overview/import entry (avoids redundant HTTP calls)
    inline_meta = {
        "year": entry.get("year"),
        "season": entry.get("season"),
        "mediaType": entry.get("mediaType"),
        "status": entry.get("animeStatus") or entry.get("status"),
        "episodes": entry.get("episodes"),
        "score": entry.get("score"),
        "studio": entry.get("studio"),
        "genres": entry.get("genres"),
        "hasFranchise": entry.get("hasFranchise"),
    }
    if any(v is not None for v in inline_meta.values()):
        apply_anime_external_metadata(anime, inline_meta, force=False, allow_mal_id=False)

    need_authoritative_themes = mal_id is not None and (
        not (entry.get("themes") or []) or str(entry.get("source") or "").strip().lower() == "hikka"
    )
    if need_authoritative_themes:
        fetched = (
            entry.get("_prefetchedThemes")
            if "_prefetchedThemes" in entry
            else await fetch_anime_by_mal_id(int(mal_id))
        )
        if fetched and fetched.get("themes"):
            entry = {**entry, "themes": fetched["themes"]}
            if not title_ua and fetched.get("titleUa"):
                title_ua = fetched["titleUa"]
                anime.title_ua = title_ua[:255]
            if not poster and fetched.get("poster"):
                poster = fetched["poster"]
                anime.poster = poster

    sync_res = await sync_themes_into_anime(session, anime, entry)
    try:
        if "_prefetchedMeta" in entry:
            pref_meta = entry.get("_prefetchedMeta")
            if isinstance(pref_meta, dict):
                apply_anime_external_metadata(anime, pref_meta, force=False, allow_mal_id=False)
        elif not (
            anime.genres_json
            and anime.year is not None
            and anime.studio
            and anime.episodes is not None
        ):
            await enrich_anime_metadata(session, anime, force=False)
    except Exception as exc:
        logger.debug("Best-effort anime metadata enrich skipped for %s: %s", anime.id, exc)
    await remove_ignored_matching(
        session,
        mal_id=anime.mal_id,
        hikka_slug=anime.hikka_slug,
        animethemes_id=anime.animethemes_id,
    )
    return {
        "animeId": anime.id,
        "title": anime.title_ua or anime.title,
        "malId": anime.mal_id,
        "animeCreated": created_anime,
        **sync_res,
    }


async def import_mal_id_full(
    session: AsyncSession,
    mal_id: int,
    *,
    import_themes: bool = True,
) -> dict[str, Any]:
    """Import an anime by MAL ID using Hikka + AnimeThemes.moe."""
    hikka_task = fetch_hikka_anime(mal_id)
    at_task = fetch_anime_by_mal_id(mal_id) if import_themes else asyncio.sleep(0, result=None)
    hikka_data, at_data = await asyncio.gather(hikka_task, at_task)

    if not hikka_data and not at_data:
        raise HTTPException(status_code=404, detail=f"Аніме з MAL ID {mal_id} не знайдено ні на Hikka, ні на AnimeThemes")

    anime = (await session.execute(select(Anime).where(Anime.mal_id == mal_id))).scalar_one_or_none()
    title = (hikka_data.get("title") if hikka_data else None) or (at_data.get("title") if at_data else None) or f"MAL #{mal_id}"
    title_ja = hikka_data.get("titleJa") if hikka_data else None
    title_ua = hikka_data.get("titleUa") if hikka_data else None
    hikka_slug = hikka_data.get("hikkaSlug") if hikka_data else None
    poster = (hikka_data.get("poster") if hikka_data else None) or (at_data.get("poster") if at_data else None)

    created_anime = anime is None
    if anime is None:
        anime = Anime(
            mal_id=mal_id,
            animethemes_id=at_data.get("animethemesId") if at_data else None,
            hikka_slug=hikka_slug,
            title=title[:255],
            title_ja=title_ja[:255] if title_ja else None,
            title_ua=title_ua[:255] if title_ua else None,
            poster=poster,
        )
        session.add(anime)
        await session.flush()
    else:
        if title_ja:
            anime.title_ja = title_ja[:255]
        if title_ua:
            anime.title_ua = title_ua[:255]
        if hikka_slug:
            anime.hikka_slug = hikka_slug
        if poster and not anime.poster:
            anime.poster = poster

    sync_res = {"tracksAdded": 0, "tracksUpdated": 0, "tracksSkippedIgnored": 0}
    if import_themes and at_data:
        sync_res = await sync_themes_into_anime(session, anime, at_data)

    try:
        await enrich_anime_metadata(session, anime, force=False)
    except Exception as exc:
        logger.debug("Best-effort anime metadata enrich skipped for MAL %s: %s", mal_id, exc)

    await remove_ignored_matching(
        session,
        mal_id=anime.mal_id,
        hikka_slug=anime.hikka_slug,
        animethemes_id=anime.animethemes_id,
    )
    return {
        "animeId": anime.id,
        "malId": mal_id,
        "title": anime.title_ua or anime.title,
        "animeCreated": created_anime,
        **sync_res,
    }


async def get_unbound_overview(session: AsyncSession) -> dict[str, Any]:
    """Return unbound library files, tracks without artist, and tracks not found on YTM."""
    # Files in library not referenced by any track
    bound_file_ids_subq = select(Track.audio_file_id).where(Track.audio_file_id.is_not(None))
    unbound_files = (
        await session.execute(
            select(AudioFile)
            .where(AudioFile.status == "library", AudioFile.id.not_in(bound_file_ids_subq))
            .order_by(AudioFile.uploaded_at.desc())
        )
    ).scalars().all()

    all_tracks = (
        await session.execute(
            select(Track).options(
                selectinload(Track.anime),
                selectinload(Track.audio_file),
                selectinload(Track.artist_links).selectinload(TrackArtist.artist),
            )
        )
    ).scalars().all()

    tracks_without_artist = [
        serialize_track(t)
        for t in all_tracks
        if not t.is_banned
        and not t.artist_links
        and (t.audio_file_id is not None or t.ytm_status != "not_found")
    ]
    tracks_not_found_ytm = [
        serialize_track(t)
        for t in all_tracks
        if not t.is_banned
        and t.audio_file_id is None
        and t.ytm_status == "not_found"
    ]

    return {
        "files": [serialize_audio_file(f) for f in unbound_files],
        "tracksWithoutArtist": tracks_without_artist,
        "tracksNotFoundOnYtm": tracks_not_found_ytm,
    }


# ── Ignored / Soft-Banned Tracks Service ─────────────────────────────────────

def _normalize_artists_display(raw: list[str] | str | None) -> str | None:
    if raw is None:
        return None
    if isinstance(raw, list):
        parts = [str(x).strip() for x in raw if x and str(x).strip()]
        text = ", ".join(parts)
    else:
        text = str(raw).strip()
    return clean_optional_str(text, 500)


def _split_artists_display(display: str | None) -> list[str]:
    if not display:
        return []
    return [p.strip() for p in str(display).split(",") if p.strip()]


def serialize_banned_track_entry(track: Track) -> dict[str, Any]:
    ordered_links = sorted(track.artist_links or [], key=lambda lnk: lnk.position)
    artists = [lnk.artist.name for lnk in ordered_links if lnk.artist is not None]
    anime = track.anime
    tr_type = str(track.type or "").upper() or None
    banned_at_dt = track.banned_at or track.updated_at or track.created_at
    has_saved_meta = bool(
        track.audio_file_id
        or track.ytm_video_id
        or track.ytm_clip_video_id
        or track.tv_video_hq
        or track.tv_video_mq
        or track.tv_audio
    )
    return {
        "id": track.id,
        "kind": "track",
        "trackId": track.id,
        "ignoredId": None,
        "animeId": track.anime_id,
        "malId": anime.mal_id if anime else None,
        "hikkaSlug": anime.hikka_slug if anime else None,
        "animethemesId": anime.animethemes_id if anime else None,
        "animeTitle": anime.title if anime else "",
        "animeTitleUa": anime.title_ua if anime else None,
        "animeDisplayTitle": (anime.title_ua or anime.title) if anime else "",
        "animePoster": anime.poster if anime else None,
        "slug": track.animethemes_slug or f"{tr_type or 'OST'}{track.type_number or ''}",
        "type": tr_type or "OST",
        "typeNumber": track.type_number,
        "typeLabel": format_type_label(tr_type, track.type_number) or "OST",
        "title": track.title,
        "artists": artists,
        "artistDisplay": ", ".join(artists) if artists else "Виконавець не вказаний",
        "reason": track.banned_reason,
        "bannedAt": banned_at_dt.isoformat() if banned_at_dt else None,
        "hasSavedMeta": has_saved_meta,
    }


def serialize_ignored_track_row(row: IgnoredTrack) -> dict[str, Any]:
    tr_type = str(row.track_type or "").upper() or None
    artists = _split_artists_display(row.artists_display)
    return {
        "id": row.id,
        "kind": "pre_import",
        "trackId": None,
        "ignoredId": row.id,
        "animeId": row.anime_id,
        "malId": row.mal_id,
        "hikkaSlug": row.hikka_slug,
        "animethemesId": row.animethemes_id,
        "animeTitle": row.anime_title,
        "animeTitleUa": row.anime_title_ua,
        "animeDisplayTitle": row.anime_title_ua or row.anime_title,
        "animePoster": row.anime_poster,
        "slug": row.track_slug or f"{tr_type or 'OST'}{row.type_number or ''}",
        "type": tr_type or "OST",
        "typeNumber": row.type_number,
        "typeLabel": format_type_label(tr_type, row.type_number) or "OST",
        "title": row.title,
        "artists": artists,
        "artistDisplay": row.artists_display or "Виконавець не вказаний",
        "reason": row.reason,
        "bannedAt": row.created_at.isoformat() if row.created_at else None,
        "hasSavedMeta": False,
    }


async def find_ignored_tracks_for_anime(
    session: AsyncSession,
    *,
    anime_id: str | None = None,
    mal_id: int | None = None,
    hikka_slug: str | None = None,
    animethemes_id: int | None = None,
    anime_title: str | None = None,
) -> list[IgnoredTrack]:
    conditions = []
    if anime_id:
        conditions.append(IgnoredTrack.anime_id == anime_id)
    if mal_id is not None:
        conditions.append(IgnoredTrack.mal_id == int(mal_id))
    if hikka_slug:
        conditions.append(IgnoredTrack.hikka_slug == hikka_slug.strip())
    if animethemes_id is not None:
        conditions.append(IgnoredTrack.animethemes_id == int(animethemes_id))

    if conditions:
        candidates = (
            await session.execute(select(IgnoredTrack).where(or_(*conditions)))
        ).scalars().all()
    else:
        candidates = (await session.execute(select(IgnoredTrack))).scalars().all()

    matched = [
        row
        for row in candidates
        if ignored_track_matches_anime(
            row,
            anime_id=anime_id,
            mal_id=mal_id,
            hikka_slug=hikka_slug,
            animethemes_id=animethemes_id,
            anime_title=anime_title,
        )
    ]

    if conditions and anime_title:
        norm_title = normalize_name(anime_title)
        title_only_rows = (
            await session.execute(
                select(IgnoredTrack).where(
                    IgnoredTrack.anime_id.is_(None),
                    IgnoredTrack.mal_id.is_(None),
                    IgnoredTrack.hikka_slug.is_(None),
                    IgnoredTrack.animethemes_id.is_(None),
                )
            )
        ).scalars().all()
        seen_ids = {r.id for r in matched}
        for row in title_only_rows:
            if row.id not in seen_ids and normalize_name(row.anime_title) == norm_title:
                matched.append(row)

    return matched


async def remove_ignored_tracks_matching(
    session: AsyncSession,
    *,
    anime: Anime,
    title: str | None,
    track_slug: str | None = None,
) -> int:
    rules = await find_ignored_tracks_for_anime(
        session,
        anime_id=anime.id,
        mal_id=anime.mal_id,
        hikka_slug=anime.hikka_slug,
        animethemes_id=anime.animethemes_id,
        anime_title=anime.title,
    )
    removed = 0
    for rule in rules:
        if theme_matches_ignored_track(title, track_slug, rule):
            await session.delete(rule)
            removed += 1
    if removed:
        await session.flush()
    return removed


async def _find_existing_anime_by_identity(
    session: AsyncSession,
    *,
    anime_id: str | None = None,
    mal_id: int | None = None,
    hikka_slug: str | None = None,
    animethemes_id: int | None = None,
    anime_title: str | None = None,
) -> Anime | None:
    if anime_id:
        anime = await session.get(Anime, anime_id)
        if anime is not None:
            return anime
    if mal_id is not None:
        anime = (await session.execute(select(Anime).where(Anime.mal_id == int(mal_id)))).scalar_one_or_none()
        if anime is not None:
            return anime
    if hikka_slug:
        anime = (
            await session.execute(select(Anime).where(Anime.hikka_slug == hikka_slug.strip()))
        ).scalar_one_or_none()
        if anime is not None:
            return anime
    if animethemes_id is not None:
        anime = (
            await session.execute(select(Anime).where(Anime.animethemes_id == int(animethemes_id)))
        ).scalar_one_or_none()
        if anime is not None:
            return anime
    if anime_title:
        norm = normalize_name(anime_title)
        all_animes = (await session.execute(select(Anime))).scalars().all()
        for a in all_animes:
            if normalize_name(a.title) == norm:
                return a
    return None


async def ignore_or_ban_track(
    session: AsyncSession,
    *,
    track_id: str | None = None,
    anime_id: str | None = None,
    mal_id: int | None = None,
    hikka_slug: str | None = None,
    animethemes_id: int | None = None,
    anime_title: str | None = None,
    anime_title_ua: str | None = None,
    anime_poster: str | None = None,
    track_slug: str | None = None,
    track_type: str | None = None,
    type_number: int | None = None,
    title: str | None = None,
    artists: list[str] | str | None = None,
    reason: str | None = None,
) -> tuple[dict[str, Any], bool, bool]:
    """Soft-ban an existing Track or upsert a pre-import IgnoredTrack rule.

    Returns (serialized_entry, created, catalog_mutated).
    """
    clean_reason = clean_optional_str(reason, 200)
    clean_slug = clean_optional_str(track_slug, 100)
    clean_hikka = clean_optional_str(hikka_slug, 255)
    clean_title = clean_optional_str(title, 255)

    # 1. Try matching an existing Track row (direct ID or by anime + track title/slug)
    target_track: Track | None = None
    if track_id:
        target_track = await load_track_with_relations(session, track_id)
        if target_track is None:
            raise HTTPException(status_code=404, detail="Трек не знайдено")

    matched_anime: Anime | None = target_track.anime if target_track else None
    if target_track is None:
        matched_anime = await _find_existing_anime_by_identity(
            session,
            anime_id=anime_id,
            mal_id=mal_id,
            hikka_slug=clean_hikka,
            animethemes_id=animethemes_id,
            anime_title=anime_title,
        )
        if matched_anime is not None and (clean_title or clean_slug):
            anime_tracks = (
                await session.execute(
                    select(Track)
                    .where(Track.anime_id == matched_anime.id)
                    .options(
                        selectinload(Track.anime),
                        selectinload(Track.audio_file),
                        selectinload(Track.artist_links).selectinload(TrackArtist.artist),
                    )
                )
            ).scalars().all()
            target_canon = canonical_track_key(clean_title)
            slug_low = (clean_slug or "").strip().lower()
            if target_canon:
                for tr in anime_tracks:
                    if track_titles_match(None, None, canon_a=canonical_track_key(tr.title), canon_b=target_canon):
                        target_track = tr
                        break
            if target_track is None and not target_canon and slug_low:
                for tr in anime_tracks:
                    if tr.animethemes_slug and tr.animethemes_slug.strip().lower() == slug_low:
                        target_track = tr
                        break

    if target_track is not None:
        was_banned = bool(target_track.is_banned)
        target_track.is_banned = True
        target_track.ban_visible = False
        if reason is not None or not was_banned:
            target_track.banned_reason = clean_reason
        if not was_banned or target_track.banned_at is None:
            target_track.banned_at = utcnow()

        if target_track.anime is not None:
            await remove_ignored_tracks_matching(
                session,
                anime=target_track.anime,
                title=target_track.title,
                track_slug=target_track.animethemes_slug,
            )
        await session.flush()
        return serialize_banned_track_entry(target_track), not was_banned, not was_banned

    # 2. Pre-import IgnoredTrack rule
    if not clean_title:
        raise HTTPException(status_code=400, detail="Назва треку обов'язкова")

    resolved_anime_title = (
        clean_optional_str(anime_title, 255)
        or (matched_anime.title if matched_anime else None)
        or clean_optional_str(anime_title_ua, 255)
    )
    if not resolved_anime_title:
        raise HTTPException(status_code=400, detail="Назва тайтлу обов'язкова")

    resolved_anime_id = matched_anime.id if matched_anime else clean_optional_str(anime_id, 64)
    resolved_mal_id = mal_id if mal_id is not None else (matched_anime.mal_id if matched_anime else None)
    resolved_hikka = clean_hikka or (matched_anime.hikka_slug if matched_anime else None)
    resolved_at_id = (
        animethemes_id
        if animethemes_id is not None
        else (matched_anime.animethemes_id if matched_anime else None)
    )
    resolved_ua = clean_optional_str(anime_title_ua, 255) or (matched_anime.title_ua if matched_anime else None)
    safe_poster: str | None = None
    raw_poster = anime_poster or (matched_anime.poster if matched_anime else None)
    if raw_poster:
        p = str(raw_poster).strip()
        safe_poster = p if p.startswith("/media/") else validate_optional_url(p, 1000)

    norm_type: str | None = None
    if track_type and str(track_type).strip():
        cand = str(track_type).strip().upper()
        if cand in VALID_TRACK_TYPES:
            norm_type = cand
    norm_num: int | None = None
    if type_number is not None and norm_type in {"OP", "ED"}:
        try:
            n = int(type_number)
            if n > 0:
                norm_num = n
        except (TypeError, ValueError):
            norm_num = None

    canon = canonical_track_key(clean_title)
    artists_disp = _normalize_artists_display(artists)

    existing_rules = await find_ignored_tracks_for_anime(
        session,
        anime_id=resolved_anime_id,
        mal_id=resolved_mal_id,
        hikka_slug=resolved_hikka,
        animethemes_id=resolved_at_id,
        anime_title=resolved_anime_title,
    )
    existing = next(
        (rule for rule in existing_rules if theme_matches_ignored_track(clean_title, clean_slug, rule)),
        None,
    )

    if existing is not None:
        if resolved_anime_id and existing.anime_id is None:
            existing.anime_id = resolved_anime_id
        if resolved_mal_id is not None and existing.mal_id is None:
            existing.mal_id = int(resolved_mal_id)
        if resolved_hikka and existing.hikka_slug is None:
            existing.hikka_slug = resolved_hikka
        if resolved_at_id is not None and existing.animethemes_id is None:
            existing.animethemes_id = int(resolved_at_id)
        if resolved_ua and not existing.anime_title_ua:
            existing.anime_title_ua = resolved_ua
        if safe_poster and not existing.anime_poster:
            existing.anime_poster = safe_poster
        if clean_slug and not existing.track_slug:
            existing.track_slug = clean_slug
        if norm_type and not existing.track_type:
            existing.track_type = norm_type
        if norm_num is not None and existing.type_number is None:
            existing.type_number = norm_num
        if artists_disp and not existing.artists_display:
            existing.artists_display = artists_disp
        if reason is not None:
            existing.reason = clean_reason
        await session.flush()
        return serialize_ignored_track_row(existing), False, False

    row = IgnoredTrack(
        anime_id=resolved_anime_id,
        mal_id=int(resolved_mal_id) if resolved_mal_id is not None else None,
        hikka_slug=resolved_hikka,
        animethemes_id=int(resolved_at_id) if resolved_at_id is not None else None,
        anime_title=resolved_anime_title,
        anime_title_ua=resolved_ua,
        anime_poster=safe_poster,
        track_slug=clean_slug,
        track_type=norm_type,
        type_number=norm_num,
        title=clean_title,
        canonical_title=canon,
        artists_display=artists_disp,
        reason=clean_reason,
    )
    session.add(row)
    await session.flush()
    return serialize_ignored_track_row(row), True, False


async def unignore_or_unban_track(
    session: AsyncSession,
    entry_id: str,
) -> tuple[str, bool]:
    """Remove an IgnoredTrack rule or unban a soft-banned Track.

    Returns (kind, catalog_mutated).
    """
    rule = await session.get(IgnoredTrack, entry_id)
    if rule is not None:
        await session.delete(rule)
        await session.flush()
        return "pre_import", False

    track = await load_track_with_relations(session, entry_id)
    if track is not None and track.is_banned:
        track.is_banned = False
        track.ban_visible = False
        track.banned_reason = None
        track.banned_at = None
        if track.anime is not None:
            await remove_ignored_tracks_matching(
                session,
                anime=track.anime,
                title=track.title,
                track_slug=track.animethemes_slug,
            )
        await session.flush()
        return "track", True

    raise HTTPException(status_code=404, detail="Запис у списку ігнорованих треків не знайдено")


async def ban_track_visible(
    session: AsyncSession,
    track_id: str,
    *,
    reason: str | None = None,
) -> dict[str, Any]:
    """Ban an existing catalog track while keeping it visible (non-interactive) in the catalog."""
    track = await load_track_with_relations(session, track_id)
    if track is None:
        raise HTTPException(status_code=404, detail="Трек не знайдено")
    clean_reason = clean_optional_str(reason, 200)
    track.is_banned = True
    track.ban_visible = True
    track.banned_reason = clean_reason
    if track.banned_at is None:
        track.banned_at = utcnow()
    from backend.services.rewards import refund_tracks
    await refund_tracks(session, [track.id])
    await session.execute(delete(QueueItem).where(QueueItem.track_id == track.id))
    await session.flush()
    return serialize_track(track)


async def unban_track_visible(
    session: AsyncSession,
    track_id: str,
) -> dict[str, Any]:
    """Lift a visible ban from an existing catalog track."""
    track = await load_track_with_relations(session, track_id)
    if track is None:
        raise HTTPException(status_code=404, detail="Трек не знайдено")
    track.is_banned = False
    track.ban_visible = False
    track.banned_reason = None
    track.banned_at = None
    await session.flush()
    return serialize_track(track)


async def list_all_ignored_tracks(session: AsyncSession) -> list[dict[str, Any]]:
    banned_tracks = (
        await session.execute(
            select(Track)
            .where(Track.is_banned.is_(True), Track.ban_visible.is_(False))
            .options(
                selectinload(Track.anime),
                selectinload(Track.audio_file),
                selectinload(Track.artist_links).selectinload(TrackArtist.artist),
            )
        )
    ).scalars().all()
    pre_import_rows = (
        await session.execute(select(IgnoredTrack).order_by(IgnoredTrack.created_at.desc()))
    ).scalars().all()

    items = [serialize_banned_track_entry(tr) for tr in banned_tracks] + [
        serialize_ignored_track_row(row) for row in pre_import_rows
    ]
    items.sort(key=lambda it: it.get("bannedAt") or "", reverse=True)
    return items


async def count_all_ignored_tracks(session: AsyncSession) -> int:
    banned_cnt = int(
        (
            await session.execute(
                select(func.count(Track.id)).where(Track.is_banned.is_(True), Track.ban_visible.is_(False))
            )
        ).scalar_one() or 0
    )
    pre_cnt = int((await session.execute(select(func.count(IgnoredTrack.id)))).scalar_one() or 0)
    return banned_cnt + pre_cnt


async def fetch_anime_external_metadata(
    title: str,
    title_ua: str | None = None,
    mal_id: int | None = None,
    hikka_slug: str | None = None,
) -> dict[str, Any]:
    """Fetch Hikka detail + AniList metadata concurrently without touching any SQLAlchemy session."""
    resolved_mal = mal_id
    resolved_slug = hikka_slug

    if not resolved_slug and not resolved_mal:
        for query in dict.fromkeys(q.strip() for q in (title, title_ua or "") if q and q.strip()):
            try:
                hits = await search_hikka_anime(query, limit=6)
            except Exception:
                hits = []
            norm_q = normalize_name(query)
            exact = next(
                (
                    h for h in hits
                    if normalize_name(h.get("title") or "") == norm_q
                    or normalize_name(h.get("titleJa") or "") == norm_q
                    or normalize_name(h.get("titleUa") or "") == norm_q
                ),
                None,
            )
            if exact:
                resolved_mal = exact.get("malId")
                resolved_slug = exact.get("hikkaSlug")
                break

    if not resolved_slug and resolved_mal:
        try:
            basic = await fetch_hikka_anime(int(resolved_mal))
            if basic:
                resolved_slug = basic.get("hikkaSlug") or resolved_slug
        except Exception:
            pass

    hikka_detail = None
    if resolved_slug:
        try:
            hikka_detail = await fetch_hikka_anime_detail(resolved_slug)
        except Exception:
            hikka_detail = None

    hikka = hikka_detail if isinstance(hikka_detail, dict) else {}
    if not resolved_mal and hikka.get("malId"):
        resolved_mal = int(hikka["malId"])

    needs_anilist_fallback = bool(
        resolved_mal
        and (
            not hikka
            or not hikka.get("genres")
            or hikka.get("year") is None
            or not hikka.get("studio")
            or hikka.get("episodes") is None
        )
    )
    anilist_data = None
    if needs_anilist_fallback and resolved_mal:
        try:
            anilist_data = await fetch_anilist_anime_metadata(int(resolved_mal))
        except Exception:
            anilist_data = None

    ani = anilist_data if isinstance(anilist_data, dict) else {}

    genres = hikka.get("genres") or ani.get("genres") or []
    return {
        "malId": resolved_mal or hikka.get("malId"),
        "hikkaSlug": resolved_slug or hikka.get("hikkaSlug"),
        "title": hikka.get("title"),
        "titleJa": hikka.get("titleJa"),
        "titleUa": hikka.get("titleUa"),
        "poster": hikka.get("poster"),
        "year": hikka.get("year") if hikka.get("year") is not None else ani.get("year"),
        "season": hikka.get("season") or ani.get("season"),
        "mediaType": hikka.get("mediaType") or ani.get("mediaType"),
        "status": hikka.get("status") or ani.get("status"),
        "episodes": hikka.get("episodes") if hikka.get("episodes") is not None else ani.get("episodes"),
        "score": hikka.get("score") if hikka.get("score") is not None else ani.get("score"),
        "studio": hikka.get("studio") or ani.get("studio"),
        "genres": genres,
        "hasFranchise": hikka.get("hasFranchise") if isinstance(hikka.get("hasFranchise"), bool) else None,
    }


def apply_anime_external_metadata(
    anime: Anime,
    fetched: dict[str, Any],
    *,
    force: bool = False,
    allow_mal_id: bool = True,
) -> bool:
    """Apply fetched external metadata onto an Anime ORM object. Returns True if anything changed."""
    changed = False

    def _set_if(attr: str, val: Any) -> None:
        nonlocal changed
        if val is None or val == "":
            return
        cur = getattr(anime, attr)
        if cur is None or cur == "" or force:
            if cur != val:
                setattr(anime, attr, val)
                changed = True

    if allow_mal_id and anime.mal_id is None and fetched.get("malId") is not None:
        anime.mal_id = int(fetched["malId"])
        changed = True

    _set_if("hikka_slug", clean_optional_str(fetched.get("hikkaSlug"), 255))
    _set_if("title_ja", clean_optional_str(fetched.get("titleJa"), 255))
    _set_if("title_ua", clean_optional_str(fetched.get("titleUa"), 255))

    poster_val = fetched.get("poster")
    if poster_val and isinstance(poster_val, str) and poster_val.startswith(("http://", "https://")):
        cur_poster = anime.poster
        if not (cur_poster and cur_poster.startswith("/media/")):
            if not cur_poster or force:
                if cur_poster != poster_val:
                    anime.poster = poster_val
                    changed = True

    _set_if("year", fetched.get("year"))
    raw_season = str(fetched.get("season") or "").strip().lower()
    _set_if("season", raw_season if raw_season in {"winter", "spring", "summer", "fall"} else None)
    _set_if("media_type", str(fetched.get("mediaType") or "").strip().lower() or None)
    _set_if("status", str(fetched.get("status") or "").strip().lower() or None)
    _set_if("episodes", fetched.get("episodes"))
    _set_if("score", fetched.get("score"))
    _set_if("studio", clean_optional_str(fetched.get("studio"), 200))

    genres_val = dump_genres_json(fetched.get("genres"))
    if genres_val:
        if not anime.genres_json or force:
            if anime.genres_json != genres_val:
                anime.genres_json = genres_val
                changed = True

    has_fr = fetched.get("hasFranchise")
    if isinstance(has_fr, bool):
        if anime.has_franchise is None or force or (has_fr and not anime.has_franchise):
            if anime.has_franchise != has_fr:
                anime.has_franchise = has_fr
                changed = True

    return changed


async def enrich_anime_metadata(
    session: AsyncSession,
    anime: Anime,
    *,
    force: bool = False,
) -> bool:
    """Fetch external Hikka/AniList metadata and safely apply it to an Anime row."""
    fetched = await fetch_anime_external_metadata(
        title=anime.title,
        title_ua=anime.title_ua,
        mal_id=anime.mal_id,
        hikka_slug=anime.hikka_slug,
    )
    allow_mal = False
    if anime.mal_id is None and fetched.get("malId") is not None:
        collision = (
            await session.execute(
                select(Anime.id).where(Anime.mal_id == int(fetched["malId"]), Anime.id != anime.id)
            )
        ).scalar_one_or_none()
        allow_mal = collision is None
    return apply_anime_external_metadata(anime, fetched, force=force, allow_mal_id=allow_mal)


async def fetch_artist_external_metadata(
    name: str,
    alias: str | None = None,
    *,
    ytm_channel_id: str | None = None,
    include_hikka: bool = True,
) -> dict[str, Any]:
    """Fetch artist metadata using waterfall: YTM (by channel_id if known, else search) -> Hikka `/people` -> AniList Staff."""
    resolved_cid = extract_ytm_channel_id(ytm_channel_id)
    ytm_coro = (
        ytm_service.fetch_artist_metadata_by_channel(resolved_cid)
        if resolved_cid
        else fetch_artist_metadata(name, alias=alias)
    )
    if include_hikka:
        ytm_res, hikka_res = await asyncio.gather(
            ytm_coro,
            search_hikka_person_metadata(name, alias=alias),
            return_exceptions=True,
        )
    else:
        ytm_res = await asyncio.gather(ytm_coro, return_exceptions=True)
        ytm_res = ytm_res[0]
        hikka_res = None

    ytm = ytm_res if isinstance(ytm_res, dict) else {}
    hikka = hikka_res if isinstance(hikka_res, dict) else {}

    photo = ytm.get("photo") or hikka.get("photo")
    if not photo and include_hikka:
        try:
            photo = await fetch_anilist_staff_photo(name, alias=alias)
        except Exception:
            photo = None

    hikka_bio = hikka.get("bio")
    ytm_bio = ytm.get("bio")

    return {
        "photo": photo,
        "banner": ytm.get("banner"),
        "bio": hikka_bio or ytm_bio,
        "bioUa": hikka_bio,
        "subscribers": ytm.get("subscribers"),
        "ytmChannelId": ytm.get("ytmChannelId"),
        "linkYoutubeMusic": ytm.get("linkYoutubeMusic"),
        "ytmFound": bool(ytm),
    }


def apply_artist_external_metadata(
    artist: Artist,
    fetched: dict[str, Any],
    *,
    force: bool = False,
    replace_source: bool = False,
    overwrite_manual_media: bool = False,
) -> bool:
    """Apply fetched artist metadata while preserving manual `/media/` uploads and Ukrainian bios (unless replacing source)."""
    changed = False

    for media_attr, key in (("photo", "photo"), ("banner", "banner")):
        raw_val = fetched.get(key)
        val = raw_val if (isinstance(raw_val, str) and raw_val.startswith(("http://", "https://"))) else None
        cur = getattr(artist, media_attr)
        if cur and cur.startswith("/media/") and not overwrite_manual_media:
            continue
        if replace_source:
            if cur != val:
                setattr(artist, media_attr, val)
                changed = True
        elif val and (not cur or force):
            if cur != val:
                setattr(artist, media_attr, val)
                changed = True

    incoming_bio = clean_optional_str(fetched.get("bio"), 3000)
    cur_bio = artist.bio or ""
    if replace_source:
        if artist.bio != incoming_bio:
            artist.bio = incoming_bio
            changed = True
    elif incoming_bio:
        cur_has_cyr = bool(_CYRILLIC_RE.search(cur_bio))
        inc_has_cyr = bool(_CYRILLIC_RE.search(incoming_bio))
        if not cur_bio:
            artist.bio = incoming_bio
            changed = True
        elif force and (not cur_has_cyr or inc_has_cyr) and cur_bio != incoming_bio:
            artist.bio = incoming_bio
            changed = True

    for attr, key, limit in (
        ("subscribers", "subscribers", 40),
        ("ytm_channel_id", "ytmChannelId", 64),
        ("link_youtube_music", "linkYoutubeMusic", 500),
    ):
        val = clean_optional_str(fetched.get(key), limit)
        cur = getattr(artist, attr)
        if replace_source:
            if cur != val:
                setattr(artist, attr, val)
                changed = True
        elif val and (not cur or force):
            if cur != val:
                setattr(artist, attr, val)
                changed = True

    return changed


async def enrich_artist_metadata(
    session: AsyncSession,  # kept symmetric with enrich_anime_metadata
    artist: Artist,
    *,
    force: bool = False,
) -> bool:
    channel_id = artist.ytm_channel_id or extract_ytm_channel_id(artist.link_youtube_music)
    kwargs: dict[str, Any] = {"alias": artist.alias}
    if channel_id:
        kwargs["ytm_channel_id"] = channel_id
    fetched = await fetch_artist_external_metadata(artist.name, **kwargs)
    return apply_artist_external_metadata(artist, fetched, force=force)
