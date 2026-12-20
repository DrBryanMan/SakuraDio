"""Authentication endpoints: local user registration/login, Hikka OAuth, and fallback admin login."""

from __future__ import annotations

import logging
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.config import settings
from backend.db.database import get_session
from backend.db.models import User
from backend.schemas.api import HikkaExchangeRequest, LoginRequest, RegisterRequest
from backend.services.playlists import get_liked_playlist_ids, get_my_playlists_summary
from backend.services.radio import radio_engine
from backend.services.security import (
    SESSION_COOKIE_NAME,
    create_session_token,
    extract_session,
    get_client_ip,
    is_https_request,
    rate_limiter,
    verify_admin_credentials,
)
from backend.services.users import (
    authenticate_local_user,
    build_hikka_authorize_url,
    exchange_hikka_oauth_code,
    get_favorite_artist_ids,
    get_favorite_track_ids,
    hikka_oauth_enabled,
    link_hikka_to_user,
    register_local_user,
    serialize_user_brief,
    upsert_hikka_user,
)
from backend.services.rewards import bind_referrer, ensure_referral_code, grant_hikka_bonus

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/auth", tags=["auth"])


def _set_session_cookie(request: Request, response: Response, token: str) -> None:
    secure = is_https_request(request)
    same_site = "none" if secure else "lax"
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=settings.session_ttl_seconds,
        httponly=True,
        secure=secure,
        samesite=same_site,
        path="/",
    )


async def _issue_user_session(
    request: Request,
    response: Response,
    session: AsyncSession,
    user: User,
) -> dict:
    if not user.referral_code:
        await ensure_referral_code(session, user)
        await session.commit()
    token, csrf_token = create_session_token(role=user.role, user_id=user.id)
    _set_session_cookie(request, response, token)
    fav_ids = await get_favorite_track_ids(session, user.id)
    fav_artist_ids = await get_favorite_artist_ids(session, user.id)
    my_playlists = await get_my_playlists_summary(session, user.id, is_admin=(user.role == "admin"))
    liked_playlist_ids = await get_liked_playlist_ids(session, user.id)
    presence = radio_engine.get_user_presence(user.id)
    return {
        "ok": True,
        "isAdmin": user.role == "admin",
        "isPremium": bool(serialize_user_brief(user, include_private=True).get("premiumTier") or user.role == "admin"),
        "user": serialize_user_brief(user, presence=presence, include_private=True),
        "favoriteTrackIds": fav_ids,
        "favoriteArtistIds": fav_artist_ids,
        "myPlaylists": my_playlists,
        "likedPlaylistIds": liked_playlist_ids,
        "csrfToken": csrf_token,
        "bearerToken": token,
    }


@router.post("/register", status_code=201)
async def register(
    body: RegisterRequest,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_session),
) -> dict:
    ip = get_client_ip(request)
    rate_limiter.enforce(
        f"register:{ip}",
        limit=6,
        window_seconds=300,
        message="Занадто багато реєстрацій. Зачекайте кілька хвилин.",
    )
    user = await register_local_user(session, username=body.username, password=body.password)
    await bind_referrer(session, user, body.referralCode)
    await session.commit()
    logger.info("Registered new participant '%s' from %s", user.username, ip)
    return await _issue_user_session(request, response, session, user)


@router.post("/login")
async def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_session),
) -> dict:
    ip = get_client_ip(request)
    rate_limiter.enforce(
        f"login:{ip}",
        limit=12,
        window_seconds=300,
        message="Занадто багато спроб входу. Зачекайте 5 хвилин.",
    )

    # 1. Try local registered user account when username + password provided
    if body.username.strip() and body.password:
        user = await authenticate_local_user(session, username=body.username, password=body.password)
        if user is not None:
            await session.commit()
            logger.info("Participant '%s' logged in from %s", user.username, ip)
            return await _issue_user_session(request, response, session, user)

    # 2. Fallback to env-based admin credentials (ADMIN_PASSWORD / ADMIN_TOKEN)
    if verify_admin_credentials(body.username, body.password, body.token):
        token, csrf_token = create_session_token(role="admin", user_id=None)
        _set_session_cookie(request, response, token)
        my_playlists = await get_my_playlists_summary(session, None, is_admin=True)
        logger.info("Admin logged in via env credentials from %s", ip)
        return {
            "ok": True,
            "isAdmin": True,
            "isPremium": True,
            "user": None,
            "favoriteTrackIds": [],
            "favoriteArtistIds": [],
            "myPlaylists": my_playlists,
            "likedPlaylistIds": [],
            "csrfToken": csrf_token,
            "bearerToken": token,
        }

    logger.warning("Failed login attempt from %s", ip)
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Невірний нікнейм, пароль або токен",
    )


@router.post("/logout")
async def logout(request: Request, response: Response) -> dict:
    secure = is_https_request(request)
    same_site = "none" if secure else "lax"
    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        path="/",
        secure=secure,
        samesite=same_site,
    )
    return {"ok": True, "isAdmin": False, "isPremium": False, "user": None}


@router.get("/hikka/config")
async def hikka_oauth_config() -> dict:
    return {
        "enabled": hikka_oauth_enabled(),
        "authorizeUrl": build_hikka_authorize_url(),
        "callbackUrl": f"{settings.callback_url}/api/auth/hikka/callback" if settings.callback_url else None,
    }


@router.post("/hikka/exchange")
async def hikka_oauth_exchange(
    body: HikkaExchangeRequest,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_session),
) -> dict:
    ip = get_client_ip(request)
    rate_limiter.enforce(f"hikka_oauth:{ip}", limit=15, window_seconds=300)

    hikka_profile = await exchange_hikka_oauth_code(body.requestReference)

    # If user is already logged in, link Hikka to their current account!
    cur_payload, _ = extract_session(request)
    if cur_payload and cur_payload.get("uid"):
        current_user = await session.get(User, str(cur_payload["uid"]))
        if current_user is not None:
            was_linked = bool(current_user.hikka_reference)
            user = await link_hikka_to_user(session, current_user, hikka_profile)
            await grant_hikka_bonus(session, user)
            await session.commit()
            logger.info("Linked Hikka '@%s' to user '%s'", user.hikka_username, user.username)
            data = await _issue_user_session(request, response, session, user)
            data["linked"] = True
            data["reauthorized"] = was_linked
            return data

    existing_hikka_user = (await session.execute(
        select(User.id).where(User.hikka_reference == hikka_profile["reference"])
    )).scalar_one_or_none()
    user = await upsert_hikka_user(session, hikka_profile)
    if existing_hikka_user is None:
        await bind_referrer(session, user, body.referralCode)
    await session.commit()
    logger.info("Hikka OAuth login for '%s' (@%s) from %s", user.username, user.hikka_username, ip)
    return await _issue_user_session(request, response, session, user)


@router.get("/hikka/callback")
async def hikka_oauth_callback(
    request: Request,
    reference: str = Query(default="", max_length=128),
    session: AsyncSession = Depends(get_session),
) -> RedirectResponse:
    """Direct backend redirect endpoint option for Hikka OAuth App settings."""
    target_base = settings.callback_url or settings.public_app_url or ""
    if not reference.strip():
        return RedirectResponse(url=f"{target_base}/?auth_error=missing_reference", status_code=302)
    try:
        hikka_profile = await exchange_hikka_oauth_code(reference.strip())
        cur_payload, _ = extract_session(request)
        user: User | None = None
        if cur_payload and cur_payload.get("uid"):
            existing = await session.get(User, str(cur_payload["uid"]))
            if existing is not None:
                user = await link_hikka_to_user(session, existing, hikka_profile)
                await grant_hikka_bonus(session, user)
        if user is None:
            user = await upsert_hikka_user(session, hikka_profile)
        await session.commit()

        token, _ = create_session_token(role=user.role, user_id=user.id)
        redir = RedirectResponse(url=f"{target_base}/profile", status_code=302)
        _set_session_cookie(request, redir, token)
        return redir
    except HTTPException as exc:
        msg = quote(str(exc.detail or "Помилка входу через Hikka"))
        return RedirectResponse(url=f"{target_base}/?auth_error={msg}", status_code=302)
