"""Playlists service: CRUD, track ordering, cloning, likes, official collections, and broadcast helpers."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException, UploadFile
from sqlalchemy import desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from backend.db.models import Playlist, PlaylistLike, PlaylistTrack, Track, TrackArtist, User, UserFavorite, utcnow
from backend.services.catalog import save_uploaded_image, serialize_track
from backend.services.security import clean_optional_str, validate_optional_url

MAX_PLAYLISTS_PER_USER = 25
MAX_TRACKS_PER_PLAYLIST = 200
PLAYLIST_TITLE_MIN = 2
PLAYLIST_TITLE_MAX = 60
PLAYLIST_DESC_MAX = 240


def _dt_to_ms(dt: datetime | None) -> int | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


def validate_playlist_title(raw: str | None) -> str:
    cleaned = " ".join(str(raw or "").strip().split())
    if len(cleaned) < PLAYLIST_TITLE_MIN or len(cleaned) > PLAYLIST_TITLE_MAX:
        raise HTTPException(
            status_code=400,
            detail=f"Назва плейлиста має містити від {PLAYLIST_TITLE_MIN} до {PLAYLIST_TITLE_MAX} символів",
        )
    return cleaned


def validate_playlist_description(raw: str | None) -> str | None:
    if raw is None:
        return None
    return clean_optional_str(raw, PLAYLIST_DESC_MAX)


def can_view_playlist(playlist: Playlist, *, user_id: str | None, is_admin: bool) -> bool:
    if playlist.is_public:
        return True
    if user_id and playlist.owner_user_id == user_id:
        return True
    if is_admin and (playlist.is_official or playlist.owner_user_id is None):
        return True
    return False


def can_edit_playlist(playlist: Playlist, *, user_id: str | None, is_admin: bool) -> bool:
    if user_id and playlist.owner_user_id == user_id:
        return True
    if is_admin and (playlist.is_official or playlist.owner_user_id is None):
        return True
    return False


def can_moderate_playlist(playlist: Playlist, *, user_id: str | None, is_admin: bool) -> bool:
    return can_edit_playlist(playlist, user_id=user_id, is_admin=is_admin) or (is_admin and playlist.is_public)


def can_delete_playlist(playlist: Playlist, *, user_id: str | None, is_admin: bool) -> bool:
    if user_id and playlist.owner_user_id == user_id:
        return True
    if is_admin and (playlist.is_public or playlist.is_official or playlist.owner_user_id is None):
        return True
    return False


def _playlist_load_options(*, include_track_details: bool = False):
    opts = [
        selectinload(Playlist.owner),
        selectinload(Playlist.likes),
    ]
    if include_track_details:
        opts.append(
            selectinload(Playlist.items)
            .selectinload(PlaylistTrack.track)
            .selectinload(Track.anime)
        )
        opts.append(
            selectinload(Playlist.items)
            .selectinload(PlaylistTrack.track)
            .selectinload(Track.audio_file)
        )
        opts.append(
            selectinload(Playlist.items)
            .selectinload(PlaylistTrack.track)
            .selectinload(Track.artist_links)
            .selectinload(TrackArtist.artist)
        )
    else:
        opts.append(
            selectinload(Playlist.items)
            .selectinload(PlaylistTrack.track)
            .selectinload(Track.anime)
        )
    return opts


def _extract_preview_posters(items: list[PlaylistTrack], limit: int = 4) -> list[str]:
    posters: list[str] = []
    seen: set[str] = set()
    for item in items:
        tr = item.track
        if not tr or not tr.anime or not tr.anime.poster:
            continue
        p = str(tr.anime.poster).strip()
        if not p or p in seen:
            continue
        seen.add(p)
        posters.append(p)
        if len(posters) >= limit:
            break
    return posters


def serialize_playlist_summary(
    playlist: Playlist,
    *,
    current_user_id: str | None = None,
    is_admin: bool = False,
    active_playlist_id: str | None = None,
) -> dict[str, Any]:
    valid_items = sorted(
        (it for it in (playlist.items or []) if it.track is not None and not it.track.is_banned),
        key=lambda it: (it.position, it.added_at),
    )
    total_duration = sum(float(it.track.duration or 0.0) for it in valid_items if it.track)
    owner_obj = None
    owner_username = None
    if playlist.owner is not None:
        owner_username = playlist.owner.username
        owner_obj = {
            "id": playlist.owner.id,
            "username": playlist.owner.username,
            "avatar": playlist.owner.avatar,
            "role": playlist.owner.role,
        }
    likes = playlist.likes or []
    is_liked = bool(current_user_id and any(lk.user_id == current_user_id for lk in likes))
    return {
        "id": playlist.id,
        "title": playlist.title,
        "description": playlist.description,
        "cover": playlist.cover,
        "isPublic": bool(playlist.is_public),
        "isOfficial": bool(playlist.is_official),
        "owner": owner_obj,
        "ownerUsername": owner_username,
        "tracksCount": len(valid_items),
        "totalDuration": round(total_duration, 1),
        "previewPosters": _extract_preview_posters(valid_items, limit=4),
        "likesCount": len(likes),
        "isLiked": is_liked,
        "isOwner": bool(current_user_id and playlist.owner_user_id == current_user_id),
        "canEdit": can_edit_playlist(playlist, user_id=current_user_id, is_admin=is_admin),
        "canModerate": can_moderate_playlist(playlist, user_id=current_user_id, is_admin=is_admin),
        "canDelete": can_delete_playlist(playlist, user_id=current_user_id, is_admin=is_admin),
        "isActiveBroadcast": bool(active_playlist_id and playlist.id == active_playlist_id),
        "createdAt": _dt_to_ms(playlist.created_at),
        "updatedAt": _dt_to_ms(playlist.updated_at),
    }


def serialize_playlist_detail(
    playlist: Playlist,
    *,
    current_user_id: str | None = None,
    is_admin: bool = False,
    active_playlist_id: str | None = None,
) -> dict[str, Any]:
    summary = serialize_playlist_summary(
        playlist,
        current_user_id=current_user_id,
        is_admin=is_admin,
        active_playlist_id=active_playlist_id,
    )
    valid_items = sorted(
        (it for it in (playlist.items or []) if it.track is not None and not it.track.is_banned),
        key=lambda it: (it.position, it.added_at),
    )
    tracks: list[dict[str, Any]] = []
    for idx, item in enumerate(valid_items):
        ser = serialize_track(item.track)
        tracks.append(
            {
                **ser,
                "position": idx,
                "addedAt": _dt_to_ms(item.added_at),
            }
        )
    return {
        **summary,
        "tracks": tracks,
    }


async def load_playlist_with_relations(
    session: AsyncSession,
    playlist_id: str,
    *,
    include_track_details: bool = True,
    populate_existing: bool = False,
) -> Playlist | None:
    stmt = (
        select(Playlist)
        .where(Playlist.id == playlist_id)
        .options(*_playlist_load_options(include_track_details=include_track_details))
    )
    if populate_existing:
        stmt = stmt.execution_options(populate_existing=True)
    return (await session.execute(stmt)).scalar_one_or_none()


async def get_my_playlists_summary(
    session: AsyncSession,
    user_id: str | None,
    *,
    is_admin: bool = False,
) -> list[dict[str, Any]]:
    """Compact summary of editable playlists with trackIds for quick picker & icon states."""
    if not user_id and not is_admin:
        return []
    conds = []
    if user_id:
        conds.append(Playlist.owner_user_id == user_id)
    if is_admin:
        conds.append(Playlist.owner_user_id.is_(None))
        conds.append(Playlist.is_official.is_(True))
    stmt = (
        select(Playlist)
        .where(or_(*conds))
        .options(selectinload(Playlist.items).selectinload(PlaylistTrack.track))
        .order_by(desc(Playlist.updated_at))
    )
    rows = (await session.execute(stmt)).scalars().all()
    out: list[dict[str, Any]] = []
    for pl in rows:
        ordered = sorted(
            (it for it in (pl.items or []) if it.track is not None and not it.track.is_banned),
            key=lambda it: (it.position, it.added_at),
        )
        tids = [it.track_id for it in ordered]
        out.append(
            {
                "id": pl.id,
                "title": pl.title,
                "isPublic": bool(pl.is_public),
                "isOfficial": bool(pl.is_official),
                "tracksCount": len(tids),
                "trackIds": tids,
            }
        )
    return out


async def get_liked_playlist_ids(session: AsyncSession, user_id: str | None) -> list[str]:
    if not user_id:
        return []
    rows = (
        await session.execute(
            select(PlaylistLike.playlist_id)
            .where(PlaylistLike.user_id == user_id)
            .order_by(desc(PlaylistLike.created_at))
        )
    ).scalars().all()
    return [str(pid) for pid in rows]


async def list_playlists(
    session: AsyncSession,
    *,
    scope: str = "all",
    q: str = "",
    sort: str = "updated",
    current_user_id: str | None = None,
    is_admin: bool = False,
    active_playlist_id: str | None = None,
) -> list[dict[str, Any]]:
    scope_clean = (scope or "all").strip().lower()
    stmt = select(Playlist).options(*_playlist_load_options(include_track_details=False))

    if scope_clean == "official":
        if is_admin:
            stmt = stmt.where(Playlist.is_official.is_(True))
        else:
            stmt = stmt.where(Playlist.is_official.is_(True), Playlist.is_public.is_(True))
    elif scope_clean == "mine":
        if not current_user_id and not is_admin:
            return []
        conds = []
        if current_user_id:
            conds.append(Playlist.owner_user_id == current_user_id)
        if is_admin:
            conds.append(Playlist.owner_user_id.is_(None))
            conds.append(Playlist.is_official.is_(True))
        stmt = stmt.where(or_(*conds))
    elif scope_clean == "liked":
        if not current_user_id:
            return []
        liked_subq = select(PlaylistLike.playlist_id).where(PlaylistLike.user_id == current_user_id)
        stmt = stmt.where(Playlist.id.in_(liked_subq))
    else:
        # "all" -> public playlists (+ own official if admin)
        if is_admin:
            stmt = stmt.where(or_(Playlist.is_public.is_(True), Playlist.is_official.is_(True)))
        else:
            stmt = stmt.where(Playlist.is_public.is_(True))

    rows = (await session.execute(stmt)).scalars().all()

    visible = [
        pl
        for pl in rows
        if can_view_playlist(pl, user_id=current_user_id, is_admin=is_admin)
    ]

    summaries = [
        serialize_playlist_summary(
            pl,
            current_user_id=current_user_id,
            is_admin=is_admin,
            active_playlist_id=active_playlist_id,
        )
        for pl in visible
    ]

    needle = " ".join((q or "").strip().lower().split())
    if needle:
        summaries = [
            item
            for item in summaries
            if needle in (item["title"] or "").lower()
            or needle in (item["description"] or "").lower()
            or needle in (item["ownerUsername"] or "").lower()
        ]

    sort_clean = (sort or "updated").strip().lower()
    if sort_clean == "popular":
        summaries.sort(
            key=lambda it: (
                0 if it["isActiveBroadcast"] else 1,
                -int(it["likesCount"]),
                -int(it["tracksCount"]),
                -(it["updatedAt"] or 0),
            )
        )
    elif sort_clean == "tracks":
        summaries.sort(
            key=lambda it: (
                0 if it["isActiveBroadcast"] else 1,
                -int(it["tracksCount"]),
                -int(it["likesCount"]),
                -(it["updatedAt"] or 0),
            )
        )
    elif sort_clean == "title":
        summaries.sort(key=lambda it: (str(it["title"] or "").casefold(), -(it["updatedAt"] or 0)))
    else:
        # Default: active broadcast first, then official pinned (on "all"), then recently updated
        summaries.sort(
            key=lambda it: (
                0 if it["isActiveBroadcast"] else 1,
                0 if (scope_clean == "all" and it["isOfficial"]) else 1,
                -(it["updatedAt"] or 0),
            )
        )

    return summaries


async def get_user_playlists_for_profile(
    session: AsyncSession,
    target_user_id: str,
    *,
    current_user_id: str | None = None,
    is_admin: bool = False,
    active_playlist_id: str | None = None,
) -> list[dict[str, Any]]:
    is_self = bool(current_user_id and current_user_id == target_user_id)
    stmt = (
        select(Playlist)
        .where(Playlist.owner_user_id == target_user_id)
        .options(*_playlist_load_options(include_track_details=False))
        .order_by(desc(Playlist.updated_at))
    )
    if not is_self:
        stmt = stmt.where(Playlist.is_public.is_(True))
    rows = (await session.execute(stmt)).scalars().all()
    return [
        serialize_playlist_summary(
            pl,
            current_user_id=current_user_id,
            is_admin=is_admin,
            active_playlist_id=active_playlist_id,
        )
        for pl in rows
    ]


async def get_user_liked_playlists_for_profile(
    session: AsyncSession,
    target_user_id: str,
    *,
    current_user_id: str | None = None,
    is_admin: bool = False,
    active_playlist_id: str | None = None,
) -> list[dict[str, Any]]:
    stmt = (
        select(Playlist)
        .join(PlaylistLike, PlaylistLike.playlist_id == Playlist.id)
        .where(PlaylistLike.user_id == target_user_id)
        .options(*_playlist_load_options(include_track_details=False))
        .order_by(desc(PlaylistLike.created_at))
    )
    rows = (await session.execute(stmt)).scalars().all()
    return [
        serialize_playlist_summary(
            pl,
            current_user_id=current_user_id,
            is_admin=is_admin,
            active_playlist_id=active_playlist_id,
        )
        for pl in rows
        if can_view_playlist(pl, user_id=current_user_id, is_admin=is_admin)
    ]


async def _resolve_cover_value(
    session: AsyncSession,
    *,
    cover_url: str | None = None,
    cover_file: UploadFile | None = None,
) -> str | None:
    if cover_file is not None and getattr(cover_file, "filename", None):
        return await save_uploaded_image(session, cover_file)
    if cover_url is not None:
        cleaned = cover_url.strip()
        if not cleaned:
            return None
        if cleaned.startswith("/media/"):
            return cleaned[:1000]
        return validate_optional_url(cleaned, 1000)
    return None


async def _append_unique_tracks(
    session: AsyncSession,
    playlist: Playlist,
    track_ids: list[str],
    *,
    added_by_user_id: str | None,
) -> tuple[int, list[str]]:
    if not track_ids:
        return 0, []

    existing_rows = (
        await session.execute(
            select(PlaylistTrack)
            .where(PlaylistTrack.playlist_id == playlist.id)
            .order_by(PlaylistTrack.position.asc())
        )
    ).scalars().all()
    existing_ids = {row.track_id for row in existing_rows}
    next_pos = max((row.position for row in existing_rows), default=-1) + 1

    # Deduplicate incoming while preserving order
    wanted: list[str] = []
    seen_wanted: set[str] = set()
    for raw_tid in track_ids:
        tid = str(raw_tid or "").strip()
        if not tid or tid in existing_ids or tid in seen_wanted:
            continue
        seen_wanted.add(tid)
        wanted.append(tid)

    if not wanted:
        return 0, []

    if len(existing_ids) + len(wanted) > MAX_TRACKS_PER_PLAYLIST:
        raise HTTPException(
            status_code=400,
            detail=f"У плейлисті може бути щонайбільше {MAX_TRACKS_PER_PLAYLIST} треків",
        )

    valid_track_ids = set(
        (
            await session.execute(
                select(Track.id).where(Track.id.in_(wanted), Track.is_banned.is_(False))
            )
        ).scalars().all()
    )
    added_ids: list[str] = []
    for tid in wanted:
        if tid not in valid_track_ids:
            continue
        session.add(
            PlaylistTrack(
                playlist_id=playlist.id,
                track_id=tid,
                position=next_pos,
                added_by_user_id=added_by_user_id,
            )
        )
        next_pos += 1
        added_ids.append(tid)

    if added_ids:
        playlist.updated_at = utcnow()
        await session.flush()
    return len(added_ids), added_ids


async def create_playlist(
    session: AsyncSession,
    *,
    owner_user_id: str | None,
    is_admin: bool,
    title: str,
    description: str | None = None,
    is_public: bool = True,
    is_official: bool = False,
    cover_url: str | None = None,
    cover_file: UploadFile | None = None,
    track_ids: list[str] | None = None,
    from_favorites: bool = False,
) -> Playlist:
    if not owner_user_id and not is_admin:
        raise HTTPException(status_code=401, detail="Потрібен вхід у профіль учасника")

    clean_title = validate_playlist_title(title)
    clean_desc = validate_playlist_description(description)

    # Non-admin users have a per-user playlist quota
    if owner_user_id and not is_admin:
        owned_count = (
            await session.execute(
                select(func.count(Playlist.id)).where(Playlist.owner_user_id == owner_user_id)
            )
        ).scalar_one()
        if int(owned_count or 0) >= MAX_PLAYLISTS_PER_USER:
            raise HTTPException(
                status_code=400,
                detail=f"Досягнуто ліміт ({MAX_PLAYLISTS_PER_USER} плейлистів). Видаліть старий, щоб створити новий.",
            )

    official_flag = bool(is_official) if is_admin else False
    # Env-admin without user_id always creates official playlists
    if owner_user_id is None and is_admin:
        official_flag = True

    cover_val = await _resolve_cover_value(session, cover_url=cover_url, cover_file=cover_file)

    pl = Playlist(
        owner_user_id=owner_user_id,
        title=clean_title,
        description=clean_desc,
        cover=cover_val,
        is_public=bool(is_public),
        is_official=official_flag,
    )
    session.add(pl)
    await session.flush()

    initial_ids: list[str] = []
    if from_favorites and owner_user_id:
        fav_rows = (
            await session.execute(
                select(UserFavorite.track_id)
                .join(Track, Track.id == UserFavorite.track_id)
                .where(UserFavorite.user_id == owner_user_id, Track.is_banned.is_(False))
                .order_by(desc(UserFavorite.created_at))
                .limit(MAX_TRACKS_PER_PLAYLIST)
            )
        ).scalars().all()
        initial_ids.extend(str(tid) for tid in fav_rows)

    if track_ids:
        initial_ids.extend(track_ids)

    if initial_ids:
        await _append_unique_tracks(
            session,
            pl,
            initial_ids[:MAX_TRACKS_PER_PLAYLIST],
            added_by_user_id=owner_user_id,
        )

    reloaded = await load_playlist_with_relations(session, pl.id, include_track_details=True, populate_existing=True)
    assert reloaded is not None
    return reloaded


async def update_playlist(
    session: AsyncSession,
    playlist: Playlist,
    *,
    acting_user_id: str | None,
    is_admin: bool,
    title: str | None = None,
    description: str | None = None,
    description_provided: bool = False,
    is_public: bool | None = None,
    is_official: bool | None = None,
    cover_url: str | None = None,
    cover_url_provided: bool = False,
    cover_file: UploadFile | None = None,
    clear_cover: bool = False,
) -> Playlist:
    editable = can_edit_playlist(playlist, user_id=acting_user_id, is_admin=is_admin)
    moderatable = can_moderate_playlist(playlist, user_id=acting_user_id, is_admin=is_admin)
    if not editable and not moderatable:
        raise HTTPException(status_code=403, detail="Немає прав на редагування цього плейлиста")

    if editable:
        if title is not None:
            playlist.title = validate_playlist_title(title)
        if description_provided:
            playlist.description = validate_playlist_description(description)
        if clear_cover:
            playlist.cover = None
        elif cover_file is not None and getattr(cover_file, "filename", None):
            playlist.cover = await save_uploaded_image(session, cover_file)
        elif cover_url_provided:
            playlist.cover = await _resolve_cover_value(session, cover_url=cover_url)
    elif title is not None or description_provided or clear_cover or cover_file is not None or cover_url_provided:
        raise HTTPException(status_code=403, detail="Модератор може змінювати лише видимість або статус чужого плейлиста")

    if is_public is not None:
        playlist.is_public = bool(is_public)
    if is_official is not None:
        if not is_admin:
            raise HTTPException(status_code=403, detail="Лише адміністратор може змінювати статус «Офіційний»")
        playlist.is_official = bool(is_official)

    playlist.updated_at = utcnow()
    await session.flush()
    reloaded = await load_playlist_with_relations(session, playlist.id, include_track_details=True, populate_existing=True)
    assert reloaded is not None
    return reloaded


async def add_tracks_to_playlist(
    session: AsyncSession,
    playlist: Playlist,
    *,
    acting_user_id: str | None,
    is_admin: bool,
    track_ids: list[str],
) -> tuple[Playlist, int]:
    if not can_edit_playlist(playlist, user_id=acting_user_id, is_admin=is_admin):
        raise HTTPException(status_code=403, detail="Немає прав на зміну треків у цьому плейлисті")
    if not track_ids:
        raise HTTPException(status_code=400, detail="Не вказано треки для додавання")
    added_count, _ = await _append_unique_tracks(
        session,
        playlist,
        track_ids,
        added_by_user_id=acting_user_id,
    )
    reloaded = await load_playlist_with_relations(session, playlist.id, include_track_details=True, populate_existing=True)
    assert reloaded is not None
    return reloaded, added_count


async def remove_track_from_playlist(
    session: AsyncSession,
    playlist: Playlist,
    *,
    acting_user_id: str | None,
    is_admin: bool,
    track_id: str,
) -> tuple[Playlist, bool]:
    if not can_edit_playlist(playlist, user_id=acting_user_id, is_admin=is_admin):
        raise HTTPException(status_code=403, detail="Немає прав на зміну треків у цьому плейлисті")

    existing = await session.get(PlaylistTrack, {"playlist_id": playlist.id, "track_id": track_id})
    if existing is None:
        reloaded = await load_playlist_with_relations(session, playlist.id, include_track_details=True, populate_existing=True)
        assert reloaded is not None
        return reloaded, False

    await session.delete(existing)
    await session.flush()

    remaining = (
        await session.execute(
            select(PlaylistTrack)
            .where(PlaylistTrack.playlist_id == playlist.id)
            .order_by(PlaylistTrack.position.asc(), PlaylistTrack.added_at.asc())
        )
    ).scalars().all()
    for idx, row in enumerate(remaining):
        row.position = idx
    playlist.updated_at = utcnow()
    await session.flush()

    reloaded = await load_playlist_with_relations(session, playlist.id, include_track_details=True, populate_existing=True)
    assert reloaded is not None
    return reloaded, True


async def reorder_playlist_tracks(
    session: AsyncSession,
    playlist: Playlist,
    *,
    acting_user_id: str | None,
    is_admin: bool,
    track_ids: list[str],
) -> Playlist:
    if not can_edit_playlist(playlist, user_id=acting_user_id, is_admin=is_admin):
        raise HTTPException(status_code=403, detail="Немає прав на зміну порядку треків")

    rows = (
        await session.execute(
            select(PlaylistTrack)
            .where(PlaylistTrack.playlist_id == playlist.id)
            .order_by(PlaylistTrack.position.asc(), PlaylistTrack.added_at.asc())
        )
    ).scalars().all()
    by_tid = {row.track_id: row for row in rows}

    ordered_rows: list[PlaylistTrack] = []
    seen: set[str] = set()
    for tid in track_ids:
        key = str(tid or "").strip()
        if key in by_tid and key not in seen:
            seen.add(key)
            ordered_rows.append(by_tid[key])
    for row in rows:
        if row.track_id not in seen:
            ordered_rows.append(row)

    for idx, row in enumerate(ordered_rows):
        row.position = idx
    playlist.updated_at = utcnow()
    await session.flush()

    reloaded = await load_playlist_with_relations(session, playlist.id, include_track_details=True, populate_existing=True)
    assert reloaded is not None
    return reloaded


async def clone_playlist(
    session: AsyncSession,
    source: Playlist,
    *,
    acting_user_id: str | None,
    is_admin: bool,
) -> Playlist:
    if not acting_user_id and not is_admin:
        raise HTTPException(status_code=401, detail="Потрібен вхід у профіль учасника")
    if not can_view_playlist(source, user_id=acting_user_id, is_admin=is_admin):
        raise HTTPException(status_code=404, detail="Плейлист не знайдено")

    ordered_items = sorted(source.items or [], key=lambda it: (it.position, it.added_at))
    track_ids = [it.track_id for it in ordered_items if it.track is not None and not it.track.is_banned]
    suffix = " (копія)"
    base_title = source.title.strip()
    if len(base_title) + len(suffix) > PLAYLIST_TITLE_MAX:
        base_title = base_title[: PLAYLIST_TITLE_MAX - len(suffix)].rstrip()
    copy_title = f"{base_title}{suffix}"

    return await create_playlist(
        session,
        owner_user_id=acting_user_id,
        is_admin=is_admin,
        title=copy_title,
        description=source.description,
        is_public=True,
        is_official=False,
        cover_url=source.cover,
        track_ids=track_ids,
    )


async def set_playlist_like(
    session: AsyncSession,
    playlist: Playlist,
    *,
    user_id: str,
    liked: bool,
) -> tuple[bool, int]:
    if not playlist.is_public and playlist.owner_user_id != user_id:
        raise HTTPException(status_code=404, detail="Плейлист не знайдено")
    existing = await session.get(PlaylistLike, {"playlist_id": playlist.id, "user_id": user_id})
    if liked and existing is None:
        session.add(PlaylistLike(playlist_id=playlist.id, user_id=user_id))
        await session.flush()
    elif not liked and existing is not None:
        await session.delete(existing)
        await session.flush()

    count = (
        await session.execute(
            select(func.count(PlaylistLike.user_id)).where(PlaylistLike.playlist_id == playlist.id)
        )
    ).scalar_one()
    return bool(liked), int(count or 0)


async def load_playlist_broadcast_info(
    session: AsyncSession,
    playlist_id: str,
    *,
    mode: str,
) -> tuple[dict[str, Any] | None, list[str]]:
    """Load lightweight broadcast metadata and ordered track IDs for RadioEngine."""
    pl = await load_playlist_with_relations(session, playlist_id, include_track_details=False)
    if pl is None:
        return None, []
    valid_items = sorted(
        (it for it in (pl.items or []) if it.track is not None and not it.track.is_banned),
        key=lambda it: (it.position, it.added_at),
    )
    track_ids = [it.track_id for it in valid_items]
    info = {
        "id": pl.id,
        "title": pl.title,
        "mode": "sequential" if mode == "sequential" else "shuffle",
        "tracksCount": len(track_ids),
        "isOfficial": bool(pl.is_official),
        "ownerUsername": pl.owner.username if pl.owner else None,
        "cover": pl.cover,
        "previewPosters": _extract_preview_posters(valid_items, limit=4),
    }
    return info, track_ids
