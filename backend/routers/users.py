"""Participant profile, local credentials, Hikka linking, and Favorites REST endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.database import get_session
from backend.db.models import User
from backend.schemas.api import (
    HikkaWatchlistSettingsRequest,
    HikkaWatchlistUpdateRequest,
    PromoRedeemRequest,
)
from backend.services.hikka_watchlist import (
    apply_hikka_watchlist_status,
    handle_favorite_watchlist_check,
    load_my_hikka_watchlist,
)
from backend.services.radio import radio_engine
from backend.services.security import extract_session, rate_limiter, require_user
from backend.services.users import (
    add_favorite_track,
    build_user_profile_payload,
    get_favorite_track_ids,
    get_favorite_tracks,
    get_user_by_username,
    list_users_with_stats,
    normalize_hikka_watchlist_mode,
    remove_favorite_track,
    serialize_user_brief,
    unlink_hikka_from_user,
    update_user_profile,
)
from backend.services.rewards import exchange_petals_for_premium, redeem_promo

router = APIRouter(prefix="/api", tags=["users"])


@router.get("/me/referrals")
async def list_my_referrals(
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=20, ge=1, le=50),
    payload: dict = Depends(require_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"])
    total = (await session.execute(select(func.count()).select_from(User).where(User.referred_by_user_id == user_id))).scalar_one()
    users = (await session.execute(
        select(User).where(User.referred_by_user_id == user_id)
        .order_by(User.created_at.desc(), User.id.desc()).offset(offset).limit(limit)
    )).scalars().all()
    return {
        "total": total,
        "items": [{"username": user.username, "rewarded": user.referral_rewarded_at is not None} for user in users],
        "hasMore": offset + len(users) < total,
    }


@router.post("/me/premium/exchange")
async def exchange_my_petals(
    payload: dict = Depends(require_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user = await exchange_petals_for_premium(session, str(payload["uid"]))
    await session.commit()
    return {"ok": True, "user": serialize_user_brief(user, include_private=True)}


@router.post("/me/promo")
async def redeem_my_promo(
    body: PromoRedeemRequest,
    payload: dict = Depends(require_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user = await session.get(User, str(payload["uid"]))
    if not user:
        raise HTTPException(status_code=404, detail="Профіль не знайдено")
    promo = await redeem_promo(session, user, body.code)
    await session.commit()
    return {"ok": True, "promo": {"title": promo.title, "code": promo.code}, "user": serialize_user_brief(user, include_private=True)}


@router.get("/users")
async def list_users_leaderboard(
    session: AsyncSession = Depends(get_session),
) -> dict:
    return await list_users_with_stats(session, presence_lookup=radio_engine.get_user_presence)


@router.get("/users/{username}")
async def get_public_profile(
    username: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict:
    user = await get_user_by_username(session, username)
    if not user:
        raise HTTPException(status_code=404, detail="Профіль користувача не знайдено")

    viewer_payload, _ = extract_session(request)
    viewer_user_id = str(viewer_payload["uid"]) if viewer_payload and viewer_payload.get("uid") else None
    viewer_is_admin = bool(viewer_payload and viewer_payload.get("role") == "admin")

    sorted_queue = await radio_engine.load_sorted_queue(session)
    presence = radio_engine.get_user_presence(user.id)
    return await build_user_profile_payload(
        session,
        user,
        presence=presence,
        current_track=radio_engine.current,
        sorted_queue=sorted_queue,
        viewer_user_id=viewer_user_id,
        viewer_is_admin=viewer_is_admin,
        active_playlist_id=radio_engine.active_playlist_id,
    )


@router.put("/me/profile")
async def update_my_profile(
    request: Request,
    payload: dict = Depends(require_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user = await session.get(User, str(payload["uid"]))
    if not user:
        raise HTTPException(status_code=404, detail="Профіль не знайдено")

    content_type = (request.headers.get("content-type") or "").lower()
    if "multipart/form-data" in content_type:
        form = await request.form()
        username_raw = form.get("username")
        nick_source_raw = form.get("nickSource")
        login_raw = form.get("login")
        avatar_raw = form.get("avatar")
        cover_raw = form.get("cover")
        clear_avatar = str(form.get("clearAvatar") or "").lower() in {"1", "true", "yes"}
        cur_pass = form.get("currentPassword")
        new_pass = form.get("newPassword")
        avatar_file = form.get("avatarFile")
        upload = avatar_file if hasattr(avatar_file, "filename") and avatar_file.filename else None

        await update_user_profile(
            session,
            user,
            username=str(username_raw) if username_raw is not None else None,
            nick_source=str(nick_source_raw) if nick_source_raw is not None else None,
            login=str(login_raw) if login_raw is not None else None,
            avatar_url=str(avatar_raw) if avatar_raw is not None else None,
            avatar_file=upload,
            clear_avatar=clear_avatar,
            cover_url=str(cover_raw) if cover_raw is not None else None,
            current_password=str(cur_pass) if cur_pass is not None else None,
            new_password=str(new_pass) if new_pass is not None else None,
        )
    else:
        body = await request.json()
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="Некоректні дані профілю")
        await update_user_profile(
            session,
            user,
            username=body.get("username"),
            nick_source=body.get("nickSource"),
            login=body.get("login"),
            avatar_url=body.get("avatar"),
            clear_avatar=bool(body.get("clearAvatar")),
            cover_url=body.get("cover"),
            current_password=body.get("currentPassword"),
            new_password=body.get("newPassword"),
        )

    await session.commit()
    await radio_engine.refresh_user_room_profile(
        user.id,
        username=user.username,
        avatar=user.avatar,
        role=user.role,
    )
    presence = radio_engine.get_user_presence(user.id)
    return {"ok": True, "user": serialize_user_brief(user, presence=presence, include_private=True)}


@router.delete("/me/hikka")
async def unlink_my_hikka(
    payload: dict = Depends(require_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user = await session.get(User, str(payload["uid"]))
    if not user:
        raise HTTPException(status_code=404, detail="Профіль не знайдено")
    await unlink_hikka_from_user(session, user)
    await session.commit()
    await radio_engine.refresh_user_room_profile(
        user.id,
        username=user.username,
        avatar=user.avatar,
        role=user.role,
    )
    presence = radio_engine.get_user_presence(user.id)
    return {"ok": True, "user": serialize_user_brief(user, presence=presence, include_private=True)}


@router.get("/me/hikka/watchlist")
async def get_my_hikka_watchlist(
    watchStatus: str | None = Query(default=None, max_length=24),
    page: int = Query(default=1, ge=1, le=500),
    size: int = Query(default=50, ge=1, le=100),
    payload: dict = Depends(require_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"])
    rate_limiter.enforce(f"hikka_wl_list:{user_id}", limit=30, window_seconds=60)
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Профіль не знайдено")
    return await load_my_hikka_watchlist(
        session,
        user,
        watch_status=watchStatus,
        page=page,
        size=size,
    )


@router.put("/me/hikka/watchlist/settings")
async def update_my_hikka_watchlist_settings(
    body: HikkaWatchlistSettingsRequest,
    payload: dict = Depends(require_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user = await session.get(User, str(payload["uid"]))
    if not user:
        raise HTTPException(status_code=404, detail="Профіль не знайдено")
    user.hikka_watchlist_mode = normalize_hikka_watchlist_mode(body.mode)
    await session.commit()
    presence = radio_engine.get_user_presence(user.id)
    return {
        "ok": True,
        "mode": user.hikka_watchlist_mode,
        "user": serialize_user_brief(user, presence=presence, include_private=True),
    }


@router.post("/me/hikka/watchlist/on-favorite/{track_id}")
async def check_hikka_watchlist_on_favorite(
    track_id: str,
    payload: dict = Depends(require_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"])
    rate_limiter.enforce(f"hikka_wl_check:{user_id}", limit=60, window_seconds=60)
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Профіль не знайдено")
    result = await handle_favorite_watchlist_check(session, user, track_id)
    await session.commit()
    if result.get("needsReauth"):
        presence = radio_engine.get_user_presence(user.id)
        result["user"] = serialize_user_brief(user, presence=presence, include_private=True)
    return result


@router.put("/me/hikka/watchlist/anime/{slug}")
async def update_my_hikka_watchlist_anime(
    slug: str,
    body: HikkaWatchlistUpdateRequest,
    payload: dict = Depends(require_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"])
    rate_limiter.enforce(f"hikka_wl_write:{user_id}", limit=30, window_seconds=60)
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Профіль не знайдено")
    result = await apply_hikka_watchlist_status(
        session,
        user,
        slug,
        target_status=body.status,
        watchlist_mode=body.watchlistMode,
    )
    await session.commit()
    presence = radio_engine.get_user_presence(user.id)
    result["user"] = serialize_user_brief(user, presence=presence, include_private=True)
    return result


@router.get("/me/favorites")
async def list_my_favorites(
    payload: dict = Depends(require_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"])
    items = await get_favorite_tracks(session, user_id)
    return {
        "trackIds": [it["id"] for it in items],
        "items": items,
    }


@router.post("/me/favorites/{track_id}")
async def favorite_track(
    track_id: str,
    payload: dict = Depends(require_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"])
    item = await add_favorite_track(session, user_id, track_id)
    await session.commit()
    ids = await get_favorite_track_ids(session, user_id)
    return {"ok": True, "item": item, "favoriteTrackIds": ids}


@router.delete("/me/favorites/{track_id}")
async def unfavorite_track(
    track_id: str,
    payload: dict = Depends(require_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    user_id = str(payload["uid"])
    await remove_favorite_track(session, user_id, track_id)
    await session.commit()
    ids = await get_favorite_track_ids(session, user_id)
    return {"ok": True, "favoriteTrackIds": ids}
