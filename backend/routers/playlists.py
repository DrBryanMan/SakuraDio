"""Playlists REST API endpoints (CRUD, tracks management, likes, cloning, and chat sharing)."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.database import get_session
from backend.db.models import Playlist
from backend.schemas.api import (
    PlaylistShareChatRequest,
    PlaylistTracksAddRequest,
    PlaylistTracksReorderRequest,
)
from backend.services.playlists import (
    add_tracks_to_playlist,
    can_delete_playlist,
    can_view_playlist,
    clone_playlist,
    create_playlist,
    get_liked_playlist_ids,
    get_my_playlists_summary,
    list_playlists,
    load_playlist_with_relations,
    remove_track_from_playlist,
    reorder_playlist_tracks,
    serialize_playlist_detail,
    serialize_playlist_summary,
    set_playlist_like,
    update_playlist,
)
from backend.services.radio import RadioError, radio_engine
from backend.services.security import (
    extract_session,
    get_client_id_from_request,
    get_client_ip,
    rate_limiter,
    require_authenticated,
    require_user,
)

router = APIRouter(prefix="/api", tags=["playlists"])


def _session_actor(request: Request) -> tuple[str | None, bool]:
    payload, _ = extract_session(request)
    if not payload:
        return None, False
    uid = str(payload["uid"]) if payload.get("uid") else None
    is_admin = payload.get("role") == "admin"
    return uid, is_admin


def _parse_bool_flag(raw: Any, default: bool = False) -> bool:
    if raw is None:
        return default
    if isinstance(raw, bool):
        return raw
    s = str(raw).strip().lower()
    if s in {"1", "true", "yes", "on"}:
        return True
    if s in {"0", "false", "no", "off"}:
        return False
    return default


@router.get("/playlists")
async def api_list_playlists(
    request: Request,
    scope: str = Query(default="all", max_length=20),
    q: str = Query(default="", max_length=100),
    sort: str = Query(default="updated", max_length=20),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id, is_admin = _session_actor(request)
    items = await list_playlists(
        session,
        scope=scope,
        q=q,
        sort=sort,
        current_user_id=user_id,
        is_admin=is_admin,
        active_playlist_id=radio_engine.active_playlist_id,
    )
    return {
        "items": items,
        "activePlaylist": radio_engine._active_playlist_info,
    }


@router.get("/me/playlists")
async def api_my_playlists(
    payload: dict = Depends(require_authenticated),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"]) if payload.get("uid") else None
    is_admin = payload.get("role") == "admin"
    items = await get_my_playlists_summary(session, user_id, is_admin=is_admin)
    liked_ids = await get_liked_playlist_ids(session, user_id)
    return {
        "items": items,
        "likedPlaylistIds": liked_ids,
    }


@router.get("/playlists/{playlist_id}")
async def api_get_playlist(
    playlist_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id, is_admin = _session_actor(request)
    pl = await load_playlist_with_relations(session, playlist_id, include_track_details=True)
    if pl is None or not can_view_playlist(pl, user_id=user_id, is_admin=is_admin):
        raise HTTPException(status_code=404, detail="Плейлист не знайдено")
    return {
        "item": serialize_playlist_detail(
            pl,
            current_user_id=user_id,
            is_admin=is_admin,
            active_playlist_id=radio_engine.active_playlist_id,
        )
    }


@router.post("/playlists", status_code=201)
async def api_create_playlist(
    request: Request,
    payload: dict = Depends(require_authenticated),
    session: AsyncSession = Depends(get_session),
) -> dict:
    ip = get_client_ip(request)
    rate_limiter.enforce(
        f"playlist:create:{ip}",
        limit=20,
        window_seconds=300,
        message="Занадто багато створених плейлистів. Зачекайте кілька хвилин.",
    )
    user_id = str(payload["uid"]) if payload.get("uid") else None
    is_admin = payload.get("role") == "admin"

    content_type = (request.headers.get("content-type") or "").lower()
    if "multipart/form-data" in content_type:
        form = await request.form()
        title = str(form.get("title") or "")
        desc_raw = form.get("description")
        description = str(desc_raw) if desc_raw is not None else None
        is_public = _parse_bool_flag(form.get("isPublic"), True)
        is_official = _parse_bool_flag(form.get("isOfficial"), False)
        from_favorites = _parse_bool_flag(form.get("fromFavorites"), False)
        cover_raw = form.get("cover")
        cover_url = str(cover_raw) if cover_raw is not None else None
        cover_file_raw = form.get("coverFile")
        cover_file = (
            cover_file_raw
            if isinstance(cover_file_raw, UploadFile) and cover_file_raw.filename
            else None
        )
        track_ids: list[str] | None = None
        tids_raw = form.get("trackIds")
        if tids_raw:
            try:
                parsed = json.loads(str(tids_raw))
                if isinstance(parsed, list):
                    track_ids = [str(x) for x in parsed]
            except Exception:
                track_ids = [s.strip() for s in str(tids_raw).split(",") if s.strip()]
    else:
        body = await request.json()
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="Некоректні дані плейлиста")
        title = str(body.get("title") or "")
        description = body.get("description")
        is_public = _parse_bool_flag(body.get("isPublic"), True)
        is_official = _parse_bool_flag(body.get("isOfficial"), False)
        from_favorites = _parse_bool_flag(body.get("fromFavorites"), False)
        cover_url = body.get("cover")
        cover_file = None
        raw_tids = body.get("trackIds")
        track_ids = [str(x) for x in raw_tids] if isinstance(raw_tids, list) else None

    pl = await create_playlist(
        session,
        owner_user_id=user_id,
        is_admin=is_admin,
        title=title,
        description=description,
        is_public=is_public,
        is_official=is_official,
        cover_url=cover_url,
        cover_file=cover_file,
        track_ids=track_ids,
        from_favorites=from_favorites,
    )
    await session.commit()
    my_playlists = await get_my_playlists_summary(session, user_id, is_admin=is_admin)
    return {
        "ok": True,
        "item": serialize_playlist_detail(
            pl,
            current_user_id=user_id,
            is_admin=is_admin,
            active_playlist_id=radio_engine.active_playlist_id,
        ),
        "myPlaylists": my_playlists,
    }


@router.put("/playlists/{playlist_id}")
async def api_update_playlist(
    playlist_id: str,
    request: Request,
    payload: dict = Depends(require_authenticated),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"]) if payload.get("uid") else None
    is_admin = payload.get("role") == "admin"
    pl = await load_playlist_with_relations(session, playlist_id, include_track_details=False)
    if pl is None:
        raise HTTPException(status_code=404, detail="Плейлист не знайдено")

    content_type = (request.headers.get("content-type") or "").lower()
    if "multipart/form-data" in content_type:
        form = await request.form()
        title = str(form.get("title")) if "title" in form else None
        description_provided = "description" in form
        description = str(form.get("description")) if description_provided else None
        is_public = _parse_bool_flag(form.get("isPublic")) if "isPublic" in form else None
        is_official = _parse_bool_flag(form.get("isOfficial")) if "isOfficial" in form else None
        clear_cover = _parse_bool_flag(form.get("clearCover"), False)
        cover_url_provided = "cover" in form
        cover_url = str(form.get("cover")) if cover_url_provided else None
        cover_file_raw = form.get("coverFile")
        cover_file = (
            cover_file_raw
            if isinstance(cover_file_raw, UploadFile) and cover_file_raw.filename
            else None
        )
    else:
        body = await request.json()
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="Некоректні дані плейлиста")
        title = str(body["title"]) if "title" in body and body["title"] is not None else None
        description_provided = "description" in body
        description = body.get("description") if description_provided else None
        is_public = _parse_bool_flag(body["isPublic"]) if "isPublic" in body and body["isPublic"] is not None else None
        is_official = (
            _parse_bool_flag(body["isOfficial"])
            if "isOfficial" in body and body["isOfficial"] is not None
            else None
        )
        clear_cover = _parse_bool_flag(body.get("clearCover"), False)
        cover_url_provided = "cover" in body
        cover_url = body.get("cover") if cover_url_provided else None
        cover_file = None

    updated = await update_playlist(
        session,
        pl,
        acting_user_id=user_id,
        is_admin=is_admin,
        title=title,
        description=description,
        description_provided=description_provided,
        is_public=is_public,
        is_official=is_official,
        cover_url=cover_url,
        cover_url_provided=cover_url_provided,
        cover_file=cover_file,
        clear_cover=clear_cover,
    )
    await session.commit()
    await radio_engine.refresh_active_playlist_info(playlist_id_hint=playlist_id)
    my_playlists = await get_my_playlists_summary(session, user_id, is_admin=is_admin)
    return {
        "ok": True,
        "item": serialize_playlist_detail(
            updated,
            current_user_id=user_id,
            is_admin=is_admin,
            active_playlist_id=radio_engine.active_playlist_id,
        ),
        "myPlaylists": my_playlists,
    }


@router.delete("/playlists/{playlist_id}")
async def api_delete_playlist(
    playlist_id: str,
    payload: dict = Depends(require_authenticated),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"]) if payload.get("uid") else None
    is_admin = payload.get("role") == "admin"
    pl = await session.get(Playlist, playlist_id)
    if pl is None:
        raise HTTPException(status_code=404, detail="Плейлист не знайдено")
    if not can_delete_playlist(pl, user_id=user_id, is_admin=is_admin):
        raise HTTPException(status_code=403, detail="Немає прав на видалення цього плейлиста")

    await session.delete(pl)
    await session.commit()
    await radio_engine.refresh_active_playlist_info(playlist_id_hint=playlist_id)
    my_playlists = await get_my_playlists_summary(session, user_id, is_admin=is_admin)
    return {"ok": True, "myPlaylists": my_playlists}


@router.post("/playlists/{playlist_id}/tracks")
async def api_add_playlist_tracks(
    playlist_id: str,
    body: PlaylistTracksAddRequest,
    payload: dict = Depends(require_authenticated),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"]) if payload.get("uid") else None
    is_admin = payload.get("role") == "admin"
    pl = await load_playlist_with_relations(session, playlist_id, include_track_details=False)
    if pl is None:
        raise HTTPException(status_code=404, detail="Плейлист не знайдено")

    tids: list[str] = []
    if body.trackId:
        tids.append(body.trackId)
    if body.trackIds:
        tids.extend(body.trackIds)

    updated, added_count = await add_tracks_to_playlist(
        session,
        pl,
        acting_user_id=user_id,
        is_admin=is_admin,
        track_ids=tids,
    )
    await session.commit()
    await radio_engine.refresh_active_playlist_info(playlist_id_hint=playlist_id)
    my_playlists = await get_my_playlists_summary(session, user_id, is_admin=is_admin)
    return {
        "ok": True,
        "addedCount": added_count,
        "item": serialize_playlist_detail(
            updated,
            current_user_id=user_id,
            is_admin=is_admin,
            active_playlist_id=radio_engine.active_playlist_id,
        ),
        "myPlaylists": my_playlists,
    }


@router.delete("/playlists/{playlist_id}/tracks/{track_id}")
async def api_remove_playlist_track(
    playlist_id: str,
    track_id: str,
    payload: dict = Depends(require_authenticated),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"]) if payload.get("uid") else None
    is_admin = payload.get("role") == "admin"
    pl = await load_playlist_with_relations(session, playlist_id, include_track_details=False)
    if pl is None:
        raise HTTPException(status_code=404, detail="Плейлист не знайдено")

    updated, removed = await remove_track_from_playlist(
        session,
        pl,
        acting_user_id=user_id,
        is_admin=is_admin,
        track_id=track_id,
    )
    await session.commit()
    await radio_engine.refresh_active_playlist_info(playlist_id_hint=playlist_id)
    my_playlists = await get_my_playlists_summary(session, user_id, is_admin=is_admin)
    return {
        "ok": True,
        "removed": removed,
        "item": serialize_playlist_detail(
            updated,
            current_user_id=user_id,
            is_admin=is_admin,
            active_playlist_id=radio_engine.active_playlist_id,
        ),
        "myPlaylists": my_playlists,
    }


@router.put("/playlists/{playlist_id}/tracks/reorder")
async def api_reorder_playlist_tracks(
    playlist_id: str,
    body: PlaylistTracksReorderRequest,
    payload: dict = Depends(require_authenticated),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"]) if payload.get("uid") else None
    is_admin = payload.get("role") == "admin"
    pl = await load_playlist_with_relations(session, playlist_id, include_track_details=False)
    if pl is None:
        raise HTTPException(status_code=404, detail="Плейлист не знайдено")

    updated = await reorder_playlist_tracks(
        session,
        pl,
        acting_user_id=user_id,
        is_admin=is_admin,
        track_ids=body.trackIds,
    )
    await session.commit()
    my_playlists = await get_my_playlists_summary(session, user_id, is_admin=is_admin)
    return {
        "ok": True,
        "item": serialize_playlist_detail(
            updated,
            current_user_id=user_id,
            is_admin=is_admin,
            active_playlist_id=radio_engine.active_playlist_id,
        ),
        "myPlaylists": my_playlists,
    }


@router.post("/playlists/{playlist_id}/clone", status_code=201)
async def api_clone_playlist(
    playlist_id: str,
    payload: dict = Depends(require_authenticated),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"]) if payload.get("uid") else None
    is_admin = payload.get("role") == "admin"
    source = await load_playlist_with_relations(session, playlist_id, include_track_details=False)
    if source is None:
        raise HTTPException(status_code=404, detail="Плейлист не знайдено")

    cloned = await clone_playlist(
        session,
        source,
        acting_user_id=user_id,
        is_admin=is_admin,
    )
    await session.commit()
    my_playlists = await get_my_playlists_summary(session, user_id, is_admin=is_admin)
    return {
        "ok": True,
        "item": serialize_playlist_detail(
            cloned,
            current_user_id=user_id,
            is_admin=is_admin,
            active_playlist_id=radio_engine.active_playlist_id,
        ),
        "myPlaylists": my_playlists,
    }


@router.post("/playlists/{playlist_id}/like")
async def api_like_playlist(
    playlist_id: str,
    payload: dict = Depends(require_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"])
    pl = await session.get(Playlist, playlist_id)
    if pl is None:
        raise HTTPException(status_code=404, detail="Плейлист не знайдено")
    liked, count = await set_playlist_like(session, pl, user_id=user_id, liked=True)
    await session.commit()
    liked_ids = await get_liked_playlist_ids(session, user_id)
    return {"ok": True, "isLiked": liked, "likesCount": count, "likedPlaylistIds": liked_ids}


@router.delete("/playlists/{playlist_id}/like")
async def api_unlike_playlist(
    playlist_id: str,
    payload: dict = Depends(require_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"])
    pl = await session.get(Playlist, playlist_id)
    if pl is None:
        raise HTTPException(status_code=404, detail="Плейлист не знайдено")
    liked, count = await set_playlist_like(session, pl, user_id=user_id, liked=False)
    await session.commit()
    liked_ids = await get_liked_playlist_ids(session, user_id)
    return {"ok": True, "isLiked": liked, "likesCount": count, "likedPlaylistIds": liked_ids}


@router.post("/playlists/{playlist_id}/share-chat")
async def api_share_playlist_to_chat(
    playlist_id: str,
    body: PlaylistShareChatRequest,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id, is_admin = _session_actor(request)
    pl = await load_playlist_with_relations(session, playlist_id, include_track_details=False)
    if pl is None or not can_view_playlist(pl, user_id=user_id, is_admin=is_admin):
        raise HTTPException(status_code=404, detail="Плейлист не знайдено")
    if not pl.is_public:
        raise HTTPException(status_code=400, detail="Приватний плейлист не можна надіслати в спільний чат")

    summary = serialize_playlist_summary(
        pl,
        current_user_id=user_id,
        is_admin=is_admin,
        active_playlist_id=radio_engine.active_playlist_id,
    )
    client_id = get_client_id_from_request(request) or "guest_playlist_share"
    client_ip = get_client_ip(request)
    try:
        return await radio_engine.share_playlist_to_chat(
            playlist_summary=summary,
            client_id=client_id,
            client_ip=client_ip,
            nick=body.nick or "",
            user_id=user_id,
            comment=body.comment or "",
        )
    except RadioError as err:
        raise HTTPException(status_code=400, detail=err.message)
