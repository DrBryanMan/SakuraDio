"""Participant accounts, Hikka OAuth exchange, local credentials, Favorites, and Profile aggregation."""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable
from datetime import datetime, timezone
import time
from typing import Any
from urllib.parse import quote, urlencode

import httpx
from fastapi import HTTPException, UploadFile
from sqlalchemy import case, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from backend.config import settings
from backend.db.models import (
    Anime,
    Artist,
    ArtistRelease,
    ListenLog,
    PlayLog,
    ProfileWallPost,
    QueueItem,
    RequestLog,
    Track,
    TrackArtist,
    User,
    UserFavorite,
    UserFavoriteArtist,
    UserFollow,
    utcnow,
)
from backend.services.catalog import (
    load_track_with_relations,
    save_uploaded_image,
    serialize_artist,
    serialize_track,
)
from backend.services.levels import compute_user_level_info
from backend.services.profile_extras import (
    compute_order_streak_and_heatmap,
    effective_cover_preset,
    effective_privacy,
    get_follow_state,
    load_showcase_animes,
    parse_privacy,
    parse_showcase_anime_ids,
    parse_social_links,
    user_blossom_rank,
    validate_bio,
    validate_cover_layout,
    validate_cover_position,
    validate_cover_preset,
    validate_gender,
    validate_privacy,
    validate_showcase_anime_ids,
    validate_social_links,
)
from backend.services.hikka import parse_hikka_unix_ts
from backend.services.security import (
    decrypt_secret_value,
    encrypt_secret_value,
    hash_password,
    validate_optional_url,
    verify_password,
)
from backend.services.stats import QUEUE_ACTION_EVENTS

logger = logging.getLogger(__name__)

HIKKA_API_BASE = "https://api.hikka.io"
HIKKA_OAUTH_PAGE = "https://hikka.io/oauth"
HIKKA_OAUTH_SCOPES = ("read:user-details", "read:watchlist", "update:watchlist")
VALID_HIKKA_WATCHLIST_MODES = {"always", "ask", "never"}
USERNAME_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f<>\"'\\/@]")
LOGIN_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f\s<>\"'\\/]")
RESERVED_USERNAMES = {"admin", "anonymous", "анонім", "system", "sakuradio", "me", "profile", "users"}
MAX_PROFILE_RECENT_ITEMS = 10


def _dt_to_ms(dt: datetime | None) -> int | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


def normalize_username(raw: str) -> str:
    return re.sub(r"\s+", " ", (raw or "").strip()).casefold()


def normalize_login(raw: str) -> str:
    return (raw or "").strip().casefold()


def validate_username(raw: str) -> tuple[str, str]:
    cleaned = re.sub(r"\s+", " ", (raw or "").strip())
    if len(cleaned) < 2 or len(cleaned) > 30:
        raise HTTPException(status_code=400, detail="Нікнейм має містити від 2 до 30 символів")
    if USERNAME_CONTROL_RE.search(cleaned):
        raise HTTPException(status_code=400, detail="Нікнейм містить недопустимі символи")
    norm = cleaned.casefold()
    if norm in RESERVED_USERNAMES:
        raise HTTPException(status_code=400, detail="Цей нікнейм зарезервований системою")
    return cleaned, norm


def validate_login(raw: str) -> tuple[str, str]:
    cleaned = (raw or "").strip()
    if len(cleaned) < 3 or len(cleaned) > 40:
        raise HTTPException(status_code=400, detail="Логін має містити від 3 до 40 символів")
    if LOGIN_CONTROL_RE.search(cleaned):
        raise HTTPException(status_code=400, detail="Логін не може містити пробілів або спецсимволів")
    norm = cleaned.casefold()
    if norm in RESERVED_USERNAMES:
        raise HTTPException(status_code=400, detail="Цей логін зарезервований системою")
    return cleaned, norm


def _parse_env_name_list(raw: str) -> set[str]:
    out: set[str] = set()
    for part in (raw or "").split(","):
        cleaned = part.strip().lstrip("@").strip().casefold()
        if cleaned:
            out.add(cleaned)
    return out


def should_grant_admin_role(*, username: str = "", login: str = "", hikka_username: str = "") -> bool:
    admin_users = _parse_env_name_list(settings.admin_username)
    if admin_users:
        if username and username.strip().casefold() in admin_users:
            return True
        if login and login.strip().casefold() in admin_users:
            return True
    admin_hikkas = _parse_env_name_list(settings.admin_hikka_username)
    if admin_hikkas and hikka_username and hikka_username.strip().lstrip("@").casefold() in admin_hikkas:
        return True
    return False


def sync_admin_role_from_env(user: User) -> bool:
    """Promote user to admin if their username/login/hikka_username matches .env config. Returns True if mutated."""
    if user.role != "admin" and should_grant_admin_role(
        username=user.username or "",
        login=user.login or "",
        hikka_username=user.hikka_username or "",
    ):
        user.role = "admin"
        return True
    return False


def hikka_oauth_enabled() -> bool:
    return bool(settings.hikka_client_reference and settings.hikka_client_secret)


def build_hikka_authorize_url() -> str | None:
    if not hikka_oauth_enabled():
        return None
    query = urlencode({"reference": settings.hikka_client_reference, "scope": ",".join(HIKKA_OAUTH_SCOPES)})
    return f"{HIKKA_OAUTH_PAGE}?{query}"


def parse_hikka_scopes(raw: str | list[str] | tuple[str, ...] | None) -> set[str]:
    if not raw:
        return set()
    if isinstance(raw, (list, tuple, set)):
        return {str(s).strip().lower() for s in raw if str(s or "").strip()}
    return {part.strip().lower() for part in str(raw).split(",") if part.strip()}


def has_hikka_watchlist_scopes(raw_scopes: str | list[str] | tuple[str, ...] | None) -> bool:
    scopes = parse_hikka_scopes(raw_scopes)
    if not scopes:
        return False
    if "all" in scopes or "watchlist" in scopes:
        return True
    return "read:watchlist" in scopes and "update:watchlist" in scopes


def get_valid_hikka_watchlist_token(user: User) -> str | None:
    """Return decrypted Hikka OAuth access token if linked and authorized for watchlist read+write.

    Hikka uses sliding token expiration (extended on every non-/auth/token/info API call),
    so we do not reject a stored token solely from a cached timestamp; upstream 401/403
    responses clear stale tokens via `clear_hikka_watchlist_token`.
    """
    if not user.hikka_reference or not user.hikka_access_token_enc:
        return None
    if not has_hikka_watchlist_scopes(user.hikka_token_scopes):
        return None
    return decrypt_secret_value(user.hikka_access_token_enc)


def clear_hikka_watchlist_token(user: User) -> None:
    user.hikka_access_token_enc = None
    user.hikka_token_expires_at = None
    user.hikka_token_scopes = None


def apply_hikka_oauth_token_to_user(user: User, hikka_profile: dict[str, Any]) -> None:
    access_token = str(hikka_profile.get("accessToken") or "").strip()
    if not access_token:
        return
    user.hikka_access_token_enc = encrypt_secret_value(access_token)
    user.hikka_token_expires_at = parse_hikka_unix_ts(hikka_profile.get("tokenExpiresAt"))
    scopes = sorted(parse_hikka_scopes(hikka_profile.get("tokenScopes")))
    user.hikka_token_scopes = ",".join(scopes)[:255] if scopes else None


def normalize_hikka_watchlist_mode(raw: str | None) -> str:
    cleaned = str(raw or "").strip().lower()
    if cleaned not in VALID_HIKKA_WATCHLIST_MODES:
        raise HTTPException(
            status_code=400,
            detail="Режим синхронізації Hikka має бути: always, ask або never",
        )
    return cleaned


async def exchange_hikka_oauth_code(request_reference: str) -> dict[str, Any]:
    """Exchange Hikka OAuth request_reference for access token, fetch /user/me, and inspect granted scopes."""
    if not hikka_oauth_enabled():
        raise HTTPException(
            status_code=503,
            detail="Вхід через Hikka не налаштований на сервері (вкажіть HIKKA_CLIENT_REFERENCE та HIKKA_CLIENT_SECRET у .env)",
        )
    ref = (request_reference or "").strip()
    if not ref:
        raise HTTPException(status_code=400, detail="Відсутній ідентифікатор запиту Hikka OAuth")

    try:
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
            tok_resp = await client.post(
                f"{HIKKA_API_BASE}/auth/token",
                json={"request_reference": ref, "client_secret": settings.hikka_client_secret},
                headers={"Accept": "application/json"},
            )
            if tok_resp.status_code != 200:
                logger.warning("Hikka /auth/token failed (%s): %s", tok_resp.status_code, tok_resp.text[:250])
                raise HTTPException(
                    status_code=401,
                    detail="Не вдалося підтвердити авторизацію Hikka (код застарів або недійсний)",
                )
            tok_data = tok_resp.json()
            secret = str(tok_data.get("secret") or "").strip()
            if not secret:
                raise HTTPException(status_code=502, detail="Hikka не повернула токен доступу")

            initial_expires_at = parse_hikka_unix_ts(tok_data.get("expiration"))
            token_expires_at = initial_expires_at

            # Calling /user/me both fetches profile data and triggers Hikka's sliding token extension
            me_resp = await client.get(
                f"{HIKKA_API_BASE}/user/me",
                headers={"auth": secret, "Accept": "application/json"},
            )
            if me_resp.status_code != 200:
                logger.warning("Hikka /user/me failed (%s): %s", me_resp.status_code, me_resp.text[:250])
                raise HTTPException(status_code=502, detail="Не вдалося отримати профіль користувача з Hikka")
            me = me_resp.json()

            granted_scopes: list[str] = list(HIKKA_OAUTH_SCOPES)
            try:
                info_resp = await client.get(
                    f"{HIKKA_API_BASE}/auth/token/info",
                    headers={"auth": secret, "Accept": "application/json"},
                )
                if info_resp.status_code == 200:
                    info_data = info_resp.json()
                    if isinstance(info_data, dict):
                        if isinstance(info_data.get("scope"), list) and info_data["scope"]:
                            granted_scopes = [str(s).strip() for s in info_data["scope"] if str(s or "").strip()]
                        # Always adopt the post-/user/me extended expiration returned by /auth/token/info
                        info_exp = parse_hikka_unix_ts(info_data.get("expiration"))
                        if info_exp is not None:
                            token_expires_at = info_exp
            except Exception as exc:
                logger.debug("Hikka /auth/token/info check skipped: %s", exc)

            now_ts = utcnow().timestamp()
            init_ttl = int(initial_expires_at.timestamp() - now_ts) if initial_expires_at else None
            ext_ttl = int(token_expires_at.timestamp() - now_ts) if token_expires_at else None
            logger.info(
                "Hikka OAuth token exchanged for @%s (initial_ttl=%ss, extended_ttl=%ss, scopes=%s)",
                str(me.get("username") or "?"),
                init_ttl,
                ext_ttl,
                ",".join(granted_scopes),
            )
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Hikka OAuth network error: %s", exc)
        raise HTTPException(status_code=502, detail="Помилка з'єднання з сервером Hikka") from exc

    hikka_ref = str(me.get("reference") or "").strip()
    if not hikka_ref:
        raise HTTPException(status_code=502, detail="Некоректна відповідь профілю Hikka")

    return {
        "reference": hikka_ref,
        "username": str(me.get("username") or "").strip() or f"hikka_{hikka_ref[:8]}",
        "avatar": validate_optional_url(me.get("avatar"), 1000),
        "cover": validate_optional_url(me.get("cover"), 1000),
        "accessToken": secret,
        "tokenExpiresAt": token_expires_at,
        "tokenScopes": granted_scopes,
    }


def serialize_user_brief(
    user: User,
    presence: str = "offline",
    *,
    include_private: bool = False,
    viewer_user_id: str | None = None,
    viewer_is_admin: bool = False,
) -> dict[str, Any]:
    from backend.services.rewards import premium_payload

    prem = premium_payload(user)
    blossom_rank = user_blossom_rank(user)
    is_premium = bool(prem["premiumTier"] or user.role == "admin")
    eff_priv = effective_privacy(user)
    can_see_private = bool(include_private or viewer_is_admin or (viewer_user_id and viewer_user_id == user.id))

    visible_presence = "hidden" if (eff_priv["hidePresence"] and not can_see_private) else presence
    visible_last_seen = None if (eff_priv["hidePresence"] and not can_see_private) else _dt_to_ms(user.last_seen_at)
    visible_hue = user.profile_accent_hue if (blossom_rank >= 1 and user.profile_accent_hue is not None) else None

    data: dict[str, Any] = {
        "id": user.id,
        "username": user.username,
        "role": user.role,
        "isAdmin": user.role == "admin",
        "isPremium": is_premium,
        "blossomRank": blossom_rank,
        "avatar": user.avatar,
        "cover": user.cover,
        "coverPreset": effective_cover_preset(user),
        "coverLayout": user.cover_layout if user.cover_layout in {"classic", "tall", "full"} else "tall",
        "coverPosition": user.cover_position,
        "bio": user.bio,
        "gender": user.gender,
        "socialLinks": parse_social_links(user.social_links_json),
        "pinnedTrackId": user.pinned_track_id,
        "showcaseAnimeIds": parse_showcase_anime_ids(user.showcase_anime_ids_json),
        "profileAccentHue": visible_hue,
        "wallEnabled": bool(user.wall_enabled),
        "privacy": eff_priv if can_see_private else {k: v for k, v in eff_priv.items() if k != "smartMixOptOut"},
        "hikkaUsername": user.hikka_username,
        "hasHikka": bool(user.hikka_reference),
        "hasPassword": bool(user.password_hash),
        "nickSource": user.nick_source or "custom",
        "customUsername": user.custom_username,
        "presence": visible_presence,
        "lastSeenAt": visible_last_seen,
        "createdAt": _dt_to_ms(user.created_at),
    }
    if include_private:
        from backend.services.telegram import parse_user_notification_prefs, serialize_telegram_status

        data["login"] = user.login
        data["hikkaReference"] = user.hikka_reference
        mode = user.hikka_watchlist_mode if user.hikka_watchlist_mode in VALID_HIKKA_WATCHLIST_MODES else "ask"
        data["hikkaWatchlistMode"] = mode
        data["hikkaWatchlistReady"] = get_valid_hikka_watchlist_token(user) is not None
        data["hikkaTokenExpiresAt"] = _dt_to_ms(user.hikka_token_expires_at)
        data["savedProfileAccentHue"] = user.profile_accent_hue
        data["savedCoverPreset"] = user.cover_preset
        data["savedPrivacy"] = parse_privacy(user.privacy_json)
        data.update(serialize_telegram_status(user))
        data["notificationPrefs"] = parse_user_notification_prefs(user)
    data.update(prem)
    return data


async def get_user_by_username(session: AsyncSession, username: str) -> User | None:
    norm = normalize_username(username)
    if not norm:
        return None
    return (await session.execute(select(User).where(User.username_normalized == norm))).scalar_one_or_none()


async def is_username_taken(session: AsyncSession, nick: str, *, exclude_user_id: str | None = None) -> bool:
    norm = normalize_username(nick)
    if not norm:
        return False
    stmt = select(User.id).where(User.username_normalized == norm)
    if exclude_user_id:
        stmt = stmt.where(User.id != exclude_user_id)
    return (await session.execute(stmt)).scalar_one_or_none() is not None


async def is_login_taken(session: AsyncSession, login_raw: str, *, exclude_user_id: str | None = None) -> bool:
    norm = normalize_login(login_raw)
    if not norm:
        return False
    stmt = select(User.id).where(or_(User.login_normalized == norm, User.username_normalized == norm))
    if exclude_user_id:
        stmt = stmt.where(User.id != exclude_user_id)
    return (await session.execute(stmt)).scalar_one_or_none() is not None


async def _pick_unique_username(
    session: AsyncSession, base_raw: str, *, exclude_user_id: str | None = None
) -> tuple[str, str]:
    cleaned = re.sub(r"[\x00-\x1f\x7f<>\"'\\/@]+", "", re.sub(r"\s+", " ", (base_raw or "").strip()))
    if len(cleaned) < 2:
        cleaned = "Listener"
    cleaned = cleaned[:26]
    if cleaned.casefold() in RESERVED_USERNAMES:
        cleaned = f"{cleaned}_user"[:26]
    candidate = cleaned
    suffix = 2
    while await is_username_taken(session, candidate, exclude_user_id=exclude_user_id):
        candidate = f"{cleaned[:24]}_{suffix}"
        suffix += 1
    return candidate, candidate.casefold()


async def register_local_user(session: AsyncSession, *, username: str, password: str) -> User:
    clean_name, norm = validate_username(username)
    if len(password or "") < 6:
        raise HTTPException(status_code=400, detail="Пароль має містити щонайменше 6 символів")
    if await is_username_taken(session, clean_name) or await is_login_taken(session, clean_name):
        raise HTTPException(status_code=409, detail="Цей нікнейм або логін уже зайнятий")

    role = "admin" if should_grant_admin_role(username=clean_name, login=clean_name) else "user"
    user = User(
        username=clean_name,
        username_normalized=norm,
        login=clean_name,
        login_normalized=normalize_login(clean_name),
        custom_username=clean_name,
        nick_source="custom",
        password_hash=hash_password(password),
        role=role,
        last_seen_at=utcnow(),
    )
    session.add(user)
    await session.flush()
    from backend.services.rewards import ensure_referral_code
    await ensure_referral_code(session, user)
    return user


async def authenticate_local_user(session: AsyncSession, *, username: str, password: str) -> User | None:
    norm_login = normalize_login(username)
    norm_user = normalize_username(username)
    if not norm_login:
        return None
    user = (
        await session.execute(
            select(User).where(
                or_(User.login_normalized == norm_login, User.username_normalized == norm_user)
            )
        )
    ).scalar_one_or_none()
    if not user or not user.password_hash:
        return None
    if not verify_password(password, user.password_hash):
        return None
    sync_admin_role_from_env(user)
    user.last_seen_at = utcnow()
    await session.flush()
    return user


async def upsert_hikka_user(session: AsyncSession, hikka_profile: dict[str, Any]) -> User:
    h_ref = hikka_profile["reference"]
    h_name = hikka_profile["username"]
    h_avatar = hikka_profile.get("avatar")
    h_cover = hikka_profile.get("cover")

    user = (await session.execute(select(User).where(User.hikka_reference == h_ref))).scalar_one_or_none()
    if user:
        user.hikka_username = h_name
        apply_hikka_oauth_token_to_user(user, hikka_profile)
        if not user.avatar and h_avatar:
            user.avatar = h_avatar
        if not user.cover and h_cover:
            user.cover = h_cover
        if user.nick_source == "hikka":
            clean_h, norm_h = await _pick_unique_username(session, h_name, exclude_user_id=user.id)
            user.username = clean_h
            user.username_normalized = norm_h
        sync_admin_role_from_env(user)
        user.last_seen_at = utcnow()
        await session.flush()
        from backend.services.rewards import grant_hikka_bonus
        await grant_hikka_bonus(session, user)
        return user

    clean_name, norm = await _pick_unique_username(session, h_name)
    role = "admin" if should_grant_admin_role(username=clean_name, hikka_username=h_name) else "user"
    user = User(
        username=clean_name,
        username_normalized=norm,
        login=None,
        login_normalized=None,
        custom_username=None,
        nick_source="hikka",
        password_hash=None,
        role=role,
        avatar=h_avatar,
        cover=h_cover,
        hikka_reference=h_ref,
        hikka_username=h_name,
        last_seen_at=utcnow(),
    )
    apply_hikka_oauth_token_to_user(user, hikka_profile)
    session.add(user)
    await session.flush()
    from backend.services.rewards import ensure_referral_code, grant_hikka_bonus
    await ensure_referral_code(session, user)
    await grant_hikka_bonus(session, user)
    return user


async def link_hikka_to_user(session: AsyncSession, user: User, hikka_profile: dict[str, Any]) -> User:
    h_ref = hikka_profile["reference"]
    h_name = hikka_profile["username"]
    other = (
        await session.execute(select(User).where(User.hikka_reference == h_ref, User.id != user.id))
    ).scalar_one_or_none()
    if other is not None:
        raise HTTPException(
            status_code=409,
            detail="Цей акаунт Hikka вже прив'язаний до іншого профілю sakuradio.",
        )
    # Preserve existing local nick as custom_username so user can freely switch between Hikka & Custom
    if not user.custom_username:
        user.custom_username = user.username
    user.hikka_reference = h_ref
    user.hikka_username = h_name
    apply_hikka_oauth_token_to_user(user, hikka_profile)
    if not user.avatar and hikka_profile.get("avatar"):
        user.avatar = hikka_profile["avatar"]
    if not user.cover and hikka_profile.get("cover"):
        user.cover = hikka_profile["cover"]
    sync_admin_role_from_env(user)
    await session.flush()
    return user


async def unlink_hikka_from_user(session: AsyncSession, user: User) -> User:
    if not user.hikka_reference:
        raise HTTPException(status_code=400, detail="Акаунт Hikka не прив'язаний")
    if not user.password_hash or not user.login:
        raise HTTPException(
            status_code=400,
            detail="Спочатку створіть локальний логін і пароль, щоб не втратити доступ до профілю",
        )
    if not user.custom_username:
        user.custom_username = user.username
    user.hikka_reference = None
    user.hikka_username = None
    clear_hikka_watchlist_token(user)
    user.nick_source = "custom"
    await session.flush()
    return user


async def update_user_profile(
    session: AsyncSession,
    user: User,
    *,
    username: str | None = None,
    nick_source: str | None = None,
    login: str | None = None,
    avatar_url: str | None = None,
    avatar_file: UploadFile | None = None,
    clear_avatar: bool = False,
    cover_url: str | None = None,
    cover_file: UploadFile | None = None,
    clear_cover: bool = False,
    cover_preset: Any = ...,
    cover_layout: str | None = None,
    cover_position: Any = ...,
    bio: Any = ...,
    gender: Any = ...,
    social_links: Any = ...,
    pinned_track_id: Any = ...,
    showcase_anime_ids: Any = ...,
    profile_accent_hue: Any = ...,
    wall_enabled: Any = ...,
    privacy: Any = ...,
    current_password: str | None = None,
    new_password: str | None = None,
) -> User:
    # 1. Nickname source & display username update
    if nick_source is not None:
        src = nick_source.strip().lower()
        if src not in {"hikka", "custom"}:
            raise HTTPException(status_code=400, detail="Некоректне джерело нікнейму")
        if src == "hikka":
            if not user.hikka_reference or not user.hikka_username:
                raise HTTPException(status_code=400, detail="Спочатку прив'яжіть акаунт Hikka")
            # Preserve custom username if user had one before switching
            if user.nick_source == "custom" and user.username:
                user.custom_username = user.username
            clean_h, norm_h = await _pick_unique_username(
                session, user.hikka_username, exclude_user_id=user.id
            )
            user.username = clean_h
            user.username_normalized = norm_h
            user.nick_source = "hikka"
        else:
            desired_custom = (username or "").strip() or (user.custom_username or "").strip() or user.username
            clean_name, norm = validate_username(desired_custom)
            if await is_username_taken(session, clean_name, exclude_user_id=user.id):
                raise HTTPException(status_code=409, detail="Цей нікнейм уже зайнятий")
            user.custom_username = clean_name
            user.username = clean_name
            user.username_normalized = norm
            user.nick_source = "custom"
    elif username is not None and username.strip():
        clean_name, norm = validate_username(username)
        if await is_username_taken(session, clean_name, exclude_user_id=user.id):
            raise HTTPException(status_code=409, detail="Цей нікнейм уже зайнятий")
        user.custom_username = clean_name
        user.username = clean_name
        user.username_normalized = norm
        user.nick_source = "custom"

    # 2. Local login / password setup or update
    if login is not None and login.strip():
        clean_login, norm_login = validate_login(login)
        if await is_login_taken(session, clean_login, exclude_user_id=user.id):
            raise HTTPException(status_code=409, detail="Цей логін уже використовується іншим учасником")
        user.login = clean_login
        user.login_normalized = norm_login

    if new_password is not None and new_password != "":
        if len(new_password) < 6:
            raise HTTPException(status_code=400, detail="Пароль має містити щонайменше 6 символів")
        if user.password_hash:
            if not current_password or not verify_password(current_password, user.password_hash):
                raise HTTPException(status_code=400, detail="Невірний поточний пароль")
        else:
            # Creating local credentials for a Hikka-only user: ensure login is set!
            if not user.login:
                fallback_login = re.sub(r"\s+", "_", user.username.strip())[:40]
                if len(fallback_login) < 3:
                    fallback_login = f"user_{user.id[:8]}"
                clean_login, norm_login = validate_login(fallback_login)
                if await is_login_taken(session, clean_login, exclude_user_id=user.id):
                    raise HTTPException(
                        status_code=409,
                        detail="Вкажіть унікальний логін для локального входу",
                    )
                user.login = clean_login
                user.login_normalized = norm_login
        user.password_hash = hash_password(new_password)

    # 3. Avatar & cover
    if avatar_file is not None and avatar_file.filename:
        user.avatar = await save_uploaded_image(session, avatar_file)
    elif clear_avatar:
        user.avatar = None
    elif avatar_url is not None:
        cleaned_av = avatar_url.strip()
        if not cleaned_av:
            user.avatar = None
        elif cleaned_av.startswith("/media/"):
            user.avatar = cleaned_av
        else:
            user.avatar = validate_optional_url(cleaned_av, 1000)

    if cover_file is not None and cover_file.filename:
        user.cover = await save_uploaded_image(session, cover_file)
    elif clear_cover:
        user.cover = None
    elif cover_url is not None:
        cleaned_cov = cover_url.strip()
        if not cleaned_cov:
            user.cover = None
        elif cleaned_cov.startswith("/media/"):
            user.cover = cleaned_cov
        else:
            user.cover = validate_optional_url(cleaned_cov, 1000)

    if cover_preset is not ...:
        user.cover_preset = validate_cover_preset(cover_preset, user=user)

    if cover_layout is not None and str(cover_layout).strip():
        user.cover_layout = validate_cover_layout(cover_layout)

    if cover_position is not ...:
        user.cover_position = validate_cover_position(cover_position)

    # 4. Bio, gender, social links, wall toggle
    if bio is not ...:
        user.bio = validate_bio(bio)

    if gender is not ...:
        user.gender = validate_gender(gender)

    if social_links is not ...:
        cleaned_links = validate_social_links(social_links)
        user.social_links_json = json.dumps(cleaned_links, ensure_ascii=False) if cleaned_links else None

    if wall_enabled is not ... and wall_enabled is not None:
        if isinstance(wall_enabled, bool):
            user.wall_enabled = wall_enabled
        else:
            user.wall_enabled = str(wall_enabled).strip().lower() in {"1", "true", "yes", "on"}

    # 5. Pinned signature track
    if pinned_track_id is not ...:
        cleaned_tid = str(pinned_track_id or "").strip()
        if not cleaned_tid:
            user.pinned_track_id = None
        else:
            tr = await session.get(Track, cleaned_tid)
            if not tr or tr.is_banned:
                raise HTTPException(status_code=404, detail="Обраний трек-візитівку не знайдено")
            user.pinned_track_id = tr.id

    # 6. Top-3 Favorite Animes Showcase (strictly from user's favorites)
    if showcase_anime_ids is not ...:
        valid_ids = await validate_showcase_anime_ids(session, user.id, showcase_anime_ids)
        user.showcase_anime_ids_json = json.dumps(valid_ids, ensure_ascii=False) if valid_ids else None

    # 7. Blossom Sakura+ perks: Personal Profile Accent Hue & Privacy
    if profile_accent_hue is not ...:
        raw_hue = "" if profile_accent_hue is None else str(profile_accent_hue).strip()
        if not raw_hue:
            user.profile_accent_hue = None
        else:
            if user_blossom_rank(user) < 1:
                raise HTTPException(
                    status_code=403,
                    detail="Персональний колір профілю доступний із рівня Blossom Sakura",
                )
            try:
                hue_int = int(raw_hue)
            except (TypeError, ValueError) as exc:
                raise HTTPException(status_code=400, detail="Некоректний відтінок кольору профілю") from exc
            if hue_int < 0 or hue_int > 359:
                raise HTTPException(status_code=400, detail="Відтінок кольору має бути в межах 0..359")
            user.profile_accent_hue = hue_int

    if privacy is not ...:
        cleaned_priv = validate_privacy(privacy, user=user)
        user.privacy_json = json.dumps(cleaned_priv, ensure_ascii=False)
        from backend.services.smart_mix import smart_mix_cache

        smart_mix_cache.invalidate_profiles(user.id)

    sync_admin_role_from_env(user)
    await session.flush()
    return user


async def get_favorite_track_ids(session: AsyncSession, user_id: str) -> list[str]:
    rows = (
        await session.execute(
            select(UserFavorite.track_id)
            .join(Track, Track.id == UserFavorite.track_id)
            .where(UserFavorite.user_id == user_id, Track.is_banned.is_(False))
            .order_by(desc(UserFavorite.created_at))
        )
    ).scalars().all()
    return [str(tid) for tid in rows]


async def get_favorite_tracks(session: AsyncSession, user_id: str) -> list[dict[str, Any]]:
    stmt = (
        select(UserFavorite)
        .where(UserFavorite.user_id == user_id)
        .options(
            selectinload(UserFavorite.track).selectinload(Track.anime),
            selectinload(UserFavorite.track).selectinload(Track.release),
            selectinload(UserFavorite.track).selectinload(Track.audio_file),
            selectinload(UserFavorite.track).selectinload(Track.artist_links).selectinload(TrackArtist.artist),
        )
        .order_by(desc(UserFavorite.created_at))
    )
    favs = (await session.execute(stmt)).scalars().all()
    out: list[dict[str, Any]] = []
    for fav in favs:
        if fav.track is None or fav.track.is_banned:
            continue
        ser = serialize_track(fav.track)
        out.append({**ser, "favoritedAt": _dt_to_ms(fav.created_at)})
    return out


async def add_favorite_track(session: AsyncSession, user_id: str, track_id: str) -> tuple[dict[str, Any], bool]:
    track = await load_track_with_relations(session, track_id)
    if not track or track.is_banned:
        raise HTTPException(status_code=404, detail="Трек не знайдено")
    from sqlalchemy.dialects.sqlite import insert
    added = await session.scalar(insert(UserFavorite).values(user_id=user_id, track_id=track_id)
                                 .on_conflict_do_nothing().returning(UserFavorite.track_id))
    if added:
        from backend.services.smart_mix import smart_mix_cache

        smart_mix_cache.invalidate_profiles(user_id)
    return serialize_track(track), bool(added)


async def remove_favorite_track(session: AsyncSession, user_id: str, track_id: str) -> bool:
    existing = await session.get(UserFavorite, {"user_id": user_id, "track_id": track_id})
    if existing is not None:
        await session.delete(existing)
        await session.flush()
        from backend.services.smart_mix import smart_mix_cache

        smart_mix_cache.invalidate_profiles(user_id)
        return True
    return False


async def get_favorite_artist_ids(session: AsyncSession, user_id: str) -> list[str]:
    rows = (
        await session.execute(
            select(UserFavoriteArtist.artist_id)
            .join(Artist, Artist.id == UserFavoriteArtist.artist_id)
            .where(UserFavoriteArtist.user_id == user_id)
            .order_by(desc(UserFavoriteArtist.created_at))
        )
    ).scalars().all()
    return [str(aid) for aid in rows]


async def get_favorite_artists(session: AsyncSession, user_id: str) -> list[dict[str, Any]]:
    favs = (
        await session.execute(
            select(UserFavoriteArtist)
            .where(UserFavoriteArtist.user_id == user_id)
            .options(selectinload(UserFavoriteArtist.artist))
            .order_by(desc(UserFavoriteArtist.created_at))
        )
    ).scalars().all()
    artist_ids = [fav.artist.id for fav in favs if fav.artist is not None]
    if not artist_ids:
        return []

    track_count_rows = (
        await session.execute(
            select(TrackArtist.artist_id, func.count(Track.id))
            .join(Track, Track.id == TrackArtist.track_id)
            .where(TrackArtist.artist_id.in_(artist_ids), Track.is_banned.is_(False))
            .group_by(TrackArtist.artist_id)
        )
    ).all()
    tracks_by_artist = {str(aid): int(cnt or 0) for aid, cnt in track_count_rows}

    release_count_rows = (
        await session.execute(
            select(ArtistRelease.artist_id, func.count(ArtistRelease.id))
            .where(ArtistRelease.artist_id.in_(artist_ids))
            .group_by(ArtistRelease.artist_id)
        )
    ).all()
    releases_by_artist = {str(aid): int(cnt or 0) for aid, cnt in release_count_rows}

    out: list[dict[str, Any]] = []
    for fav in favs:
        if fav.artist is None:
            continue
        ser = serialize_artist(fav.artist)
        out.append(
            {
                **ser,
                "tracksCount": tracks_by_artist.get(fav.artist.id, 0),
                "releasesCount": releases_by_artist.get(fav.artist.id, 0),
                "favoritedAt": _dt_to_ms(fav.created_at),
            }
        )
    return out


async def add_favorite_artist(session: AsyncSession, user_id: str, artist_id: str) -> dict[str, Any]:
    artist = await session.get(Artist, artist_id)
    if not artist:
        raise HTTPException(status_code=404, detail="Виконавця не знайдено")
    existing = await session.get(UserFavoriteArtist, {"user_id": user_id, "artist_id": artist_id})
    if existing is None:
        session.add(UserFavoriteArtist(user_id=user_id, artist_id=artist_id))
        await session.flush()
        from backend.services.smart_mix import smart_mix_cache

        smart_mix_cache.invalidate_profiles(user_id)
    return serialize_artist(artist)


async def remove_favorite_artist(session: AsyncSession, user_id: str, artist_id: str) -> bool:
    existing = await session.get(UserFavoriteArtist, {"user_id": user_id, "artist_id": artist_id})
    if existing is not None:
        await session.delete(existing)
        await session.flush()
        from backend.services.smart_mix import smart_mix_cache

        smart_mix_cache.invalidate_profiles(user_id)
        return True
    return False


async def _load_user_request_counts(session: AsyncSession, user_id: str) -> tuple[int, int, int, int, int, int]:
    """Return (direct_orders, direct_votes, total_orders, played_orders, unique_tracks, unique_animes)."""
    req_counts_row = (
        await session.execute(
            select(
                func.sum(case((RequestLog.event_type == "order", 1), else_=0)),
                func.sum(case((RequestLog.event_type == "vote", 1), else_=0)),
                func.sum(case((RequestLog.event_type == "played", 1), else_=0)),
                func.count(
                    func.distinct(
                        case((RequestLog.event_type.in_(QUEUE_ACTION_EVENTS), RequestLog.track_id), else_=None)
                    )
                ),
                func.count(
                    func.distinct(
                        case((RequestLog.event_type.in_(QUEUE_ACTION_EVENTS), RequestLog.anime_id), else_=None)
                    )
                ),
            ).where(RequestLog.user_id == user_id)
        )
    ).one()
    direct_orders = int(req_counts_row[0] or 0)
    direct_votes = int(req_counts_row[1] or 0)
    total_orders = direct_orders + direct_votes
    played_orders = int(req_counts_row[2] or 0)
    unique_tracks = int(req_counts_row[3] or 0)
    unique_animes = int(req_counts_row[4] or 0)
    return direct_orders, direct_votes, total_orders, played_orders, unique_tracks, unique_animes


async def _load_user_listen_metrics(session: AsyncSession, user_id: str) -> tuple[int, int, int, int, int]:
    """Return (total_listens, total_listen_seconds, measured_ms, starts, qualified)."""
    from backend.db.models import ListeningTime

    total_listens = int(
        (await session.scalar(select(func.count(ListenLog.id)).where(ListenLog.user_id == user_id))) or 0
    )
    ms, starts, qualified = (
        await session.execute(
            select(
                func.sum(ListeningTime.milliseconds),
                func.count(),
                func.sum(case((ListeningTime.qualified, 1), else_=0)),
            ).where(ListeningTime.user_id == user_id)
        )
    ).one()
    legacy = await session.scalar(
        select(func.sum(Track.duration))
        .select_from(ListenLog)
        .join(PlayLog, PlayLog.id == ListenLog.play_log_id)
        .join(Track, Track.id == ListenLog.track_id)
        .where(ListenLog.user_id == user_id, PlayLog.metered.is_(False))
    )
    total_listen_seconds = round((ms or 0) / 1000 + (legacy or 0))
    return total_listens, total_listen_seconds, int(ms or 0), int(starts or 0), int(qualified or 0)


async def build_active_order(
    session: AsyncSession,
    user_id: str,
    *,
    current_track: dict[str, Any] | None,
    sorted_queue: list[QueueItem],
    now_ms: int | None = None,
) -> dict[str, Any] | None:
    """Build normalized activeOrder (playing or queued) with Hikka/MAL IDs and weighted votesCount."""
    if now_ms is None:
        now_ms = int(time.time() * 1000)

    if current_track and current_track.get("requestedByUserId") == user_id:
        anime_id = current_track.get("animeId")
        hikka_slug = current_track.get("hikkaSlug")
        mal_id = current_track.get("malId")
        if anime_id and hikka_slug is None and mal_id is None:
            row = (
                await session.execute(
                    select(Anime.hikka_slug, Anime.mal_id).where(Anime.id == str(anime_id))
                )
            ).one_or_none()
            if row is not None:
                hikka_slug, mal_id = row[0], row[1]
        started_at = current_track.get("startedAt")
        elapsed = (
            round(max(0.0, (now_ms - int(started_at)) / 1000.0), 2)
            if started_at is not None
            else None
        )
        return {
            "status": "playing",
            "trackId": current_track.get("id"),
            "title": current_track.get("title"),
            "artistDisplay": current_track.get("artistDisplay"),
            "animeId": anime_id,
            "animeTitle": current_track.get("animeTitle"),
            "animePoster": current_track.get("animePoster"),
            "hikkaSlug": hikka_slug,
            "malId": int(mal_id) if mal_id is not None else None,
            "typeLabel": current_track.get("typeLabel"),
            "target": current_track.get("target"),
            "message": current_track.get("message"),
            "startedAt": started_at,
            "elapsed": elapsed,
            "duration": current_track.get("duration"),
        }

    for idx, q_item in enumerate(sorted_queue, start=1):
        if any(v.user_id == user_id for v in q_item.votes):
            ser = serialize_track(q_item.track)
            first_vote = min(q_item.votes, key=lambda v: v.voted_at)
            anime = q_item.track.anime if q_item.track else None
            return {
                "status": "queued",
                "position": idx,
                "votesCount": sum(int(v.weight or 1) for v in q_item.votes),
                "isRequester": first_vote.user_id == user_id,
                "trackId": ser["id"],
                "title": ser["title"],
                "artistDisplay": ser["artistDisplay"],
                "animeId": ser.get("animeId"),
                "animeTitle": ser["animeTitle"],
                "animePoster": ser["animePoster"],
                "hikkaSlug": anime.hikka_slug if anime else None,
                "malId": int(anime.mal_id) if (anime and anime.mal_id is not None) else None,
                "typeLabel": ser["typeLabel"],
                "target": q_item.target,
                "message": q_item.message,
                "duration": ser.get("duration"),
            }
    return None


async def build_user_profile_payload(
    session: AsyncSession,
    user: User,
    *,
    presence: str,
    current_track: dict[str, Any] | None,
    sorted_queue: list[QueueItem],
    viewer_user_id: str | None = None,
    viewer_is_admin: bool = False,
    active_playlist_id: str | None = None,
) -> dict[str, Any]:
    """Assemble full public/own profile payload: Overview (Active Order + Recent Orders), Favorites, Achievements."""
    active_order = await build_active_order(
        session,
        user.id,
        current_track=current_track,
        sorted_queue=sorted_queue,
    )

    async def _load_recent_requests(event_type: str) -> list[RequestLog]:
        return list(
            (
                await session.execute(
                    select(RequestLog)
                    .where(RequestLog.user_id == user.id, RequestLog.event_type == event_type)
                    .order_by(desc(RequestLog.requested_at), desc(RequestLog.id))
                    .limit(MAX_PROFILE_RECENT_ITEMS)
                )
            )
            .scalars()
            .all()
        )

    order_rows = await _load_recent_requests("order")
    vote_rows = await _load_recent_requests("vote")

    direct_orders, direct_votes, total_orders, played_orders, unique_tracks, unique_animes = (
        await _load_user_request_counts(session, user.id)
    )

    total_listens, total_listen_seconds, ms, starts, qualified = await _load_user_listen_metrics(session, user.id)

    # Leaderboard rank (matching /api/users primary ordering: ordersCount DESC, listensCount DESC)
    total_users_count = int(
        (await session.execute(select(func.count(User.id)))).scalar_one() or 0
    )
    user_rank: int | None = None
    if total_orders > 0 or total_listens > 0:
        all_ord_rows = (
            await session.execute(
                select(
                    RequestLog.user_id,
                    func.count(RequestLog.id),
                )
                .where(
                    RequestLog.user_id.is_not(None),
                    RequestLog.event_type.in_(QUEUE_ACTION_EVENTS),
                )
                .group_by(RequestLog.user_id)
            )
        ).all()
        ord_map = {str(uid): int(cnt or 0) for uid, cnt in all_ord_rows if uid}
        all_lis_rows = (
            await session.execute(
                select(ListenLog.user_id, func.count(ListenLog.id)).group_by(ListenLog.user_id)
            )
        ).all()
        lis_map = {str(uid): int(cnt or 0) for uid, cnt in all_lis_rows if uid}
        ahead = 0
        for uid_key in set(ord_map.keys()) | set(lis_map.keys()):
            if uid_key == user.id:
                continue
            o_k = ord_map.get(uid_key, 0)
            l_k = lis_map.get(uid_key, 0)
            if (o_k, l_k) > (total_orders, total_listens):
                ahead += 1
        user_rank = ahead + 1

    artist_cnt_expr = func.count(RequestLog.id).label("cnt")
    artist_tracks_expr = func.count(func.distinct(RequestLog.track_id)).label("tracks_cnt")
    artist_last_expr = func.max(RequestLog.requested_at).label("last_at")
    top_ordered_artist_rows = (
        await session.execute(
            select(
                Artist.id,
                Artist.name,
                Artist.alias,
                Artist.photo,
                artist_cnt_expr,
                artist_tracks_expr,
                artist_last_expr,
            )
            .select_from(RequestLog)
            .join(TrackArtist, TrackArtist.track_id == RequestLog.track_id)
            .join(Artist, Artist.id == TrackArtist.artist_id)
            .where(
                RequestLog.user_id == user.id,
                RequestLog.event_type.in_(QUEUE_ACTION_EVENTS),
                RequestLog.track_id.is_not(None),
            )
            .group_by(Artist.id, Artist.name, Artist.alias, Artist.photo)
            .order_by(desc(artist_cnt_expr), desc(artist_last_expr))
            .limit(10)
        )
    ).all()
    unique_artists = int(
        (
            await session.execute(
                select(func.count(func.distinct(TrackArtist.artist_id)))
                .select_from(RequestLog)
                .join(TrackArtist, TrackArtist.track_id == RequestLog.track_id)
                .where(
                    RequestLog.user_id == user.id,
                    RequestLog.event_type.in_(QUEUE_ACTION_EVENTS),
                    RequestLog.track_id.is_not(None),
                )
            )
        ).scalar_one()
        or 0
    )

    cnt_expr = func.count(RequestLog.id).label("cnt")
    last_expr = func.max(RequestLog.requested_at).label("last_at")
    top_ordered_rows = (
        await session.execute(
            select(
                RequestLog.track_id,
                func.max(RequestLog.track_title).label("title"),
                func.max(RequestLog.artist_display).label("artist"),
                func.max(RequestLog.anime_id).label("anime_id"),
                func.max(RequestLog.anime_title).label("anime_title"),
                cnt_expr,
                last_expr,
            )
            .where(
                RequestLog.user_id == user.id,
                RequestLog.event_type.in_(QUEUE_ACTION_EVENTS),
                RequestLog.track_id.is_not(None),
            )
            .group_by(RequestLog.track_id)
            .order_by(desc(cnt_expr), desc(last_expr))
            .limit(10)
        )
    ).all()

    anime_cnt_expr = func.count(RequestLog.id).label("cnt")
    anime_last_expr = func.max(RequestLog.requested_at).label("last_at")
    anime_tracks_expr = func.count(func.distinct(RequestLog.track_id)).label("tracks_cnt")
    top_ordered_anime_rows = (
        await session.execute(
            select(
                RequestLog.anime_id,
                func.max(RequestLog.anime_title).label("anime_title"),
                anime_cnt_expr,
                anime_tracks_expr,
                anime_last_expr,
            )
            .where(
                RequestLog.user_id == user.id,
                RequestLog.event_type.in_(QUEUE_ACTION_EVENTS),
                RequestLog.anime_id.is_not(None),
            )
            .group_by(RequestLog.anime_id)
            .order_by(desc(anime_cnt_expr), desc(anime_last_expr))
            .limit(10)
        )
    ).all()

    all_track_ids = list(
        {str(r.track_id) for r in order_rows if r.track_id}
        | {str(r.track_id) for r in vote_rows if r.track_id}
        | {str(r.track_id) for r in top_ordered_rows if r.track_id}
    )
    posters_by_track: dict[str, str | None] = {}
    animes_by_id: dict[str, Anime] = {}
    if all_track_ids:
        t_rows = (
            await session.execute(
                select(Track).where(Track.id.in_(all_track_ids)).options(selectinload(Track.anime))
            )
        ).scalars().all()
        for tr in t_rows:
            posters_by_track[tr.id] = tr.anime.poster if tr.anime else None
            if tr.anime:
                animes_by_id[tr.anime.id] = tr.anime

    missing_anime_ids = [
        str(r.anime_id)
        for r in top_ordered_anime_rows
        if r.anime_id and str(r.anime_id) not in animes_by_id
    ]
    if missing_anime_ids:
        a_rows = (await session.execute(select(Anime).where(Anime.id.in_(missing_anime_ids)))).scalars().all()
        for an in a_rows:
            animes_by_id[an.id] = an

    def _serialize_recent_req(r: RequestLog) -> dict[str, Any]:
        return {
            "id": r.id,
            "trackId": r.track_id,
            "title": r.track_title,
            "artist": r.artist_display,
            "animeTitle": r.anime_title,
            "animePoster": posters_by_track.get(r.track_id) if r.track_id else None,
            "target": r.target,
            "message": r.message,
            "eventType": r.event_type,
            "requestedAt": _dt_to_ms(r.requested_at),
        }

    recent_orders = [_serialize_recent_req(r) for r in order_rows]
    recent_votes = [_serialize_recent_req(r) for r in vote_rows]

    top_ordered_tracks = [
        {
            "trackId": str(r.track_id),
            "title": r.title or "",
            "artist": r.artist or "",
            "animeId": r.anime_id,
            "animeTitle": r.anime_title or "",
            "animePoster": posters_by_track.get(str(r.track_id)),
            "ordersCount": int(r.cnt or 0),
            "lastRequestedAt": _dt_to_ms(r.last_at),
        }
        for r in top_ordered_rows
    ]

    top_ordered_animes = []
    for r in top_ordered_anime_rows:
        aid = str(r.anime_id)
        an = animes_by_id.get(aid)
        top_ordered_animes.append(
            {
                "animeId": aid,
                "animeTitle": (an.title_ua or an.title) if an else (r.anime_title or ""),
                "animeOriginalTitle": an.title if an else "",
                "animeTitleJa": an.title_ja if an else None,
                "animePoster": an.poster if an else None,
                "ordersCount": int(r.cnt or 0),
                "uniqueTracksCount": int(r.tracks_cnt or 0),
                "lastRequestedAt": _dt_to_ms(r.last_at),
            }
        )

    from backend.services.playlists import (
        get_user_liked_playlists_for_profile,
        get_user_playlists_for_profile,
    )

    can_see_private = bool(viewer_is_admin or (viewer_user_id and viewer_user_id == user.id))
    eff_priv = effective_privacy(user)
    history_hidden = bool(eff_priv["hideHistory"] and not can_see_private)
    favorites_hidden = bool(eff_priv["hideFavorites"] and not can_see_private)

    all_favorites = await get_favorite_tracks(session, user.id)
    favorites_count = len(all_favorites)
    visible_favorites = [] if favorites_hidden else all_favorites
    from backend.services.discoveries import summary
    discoveries = await summary(session, user.id, visible_favorites) if viewer_user_id == user.id else None

    all_favorite_artists = await get_favorite_artists(session, user.id)
    favorite_artists_count = len(all_favorite_artists)
    visible_favorite_artists = [] if favorites_hidden else all_favorite_artists

    user_playlists = await get_user_playlists_for_profile(
        session,
        user.id,
        current_user_id=viewer_user_id,
        is_admin=viewer_is_admin,
        active_playlist_id=active_playlist_id,
    )
    liked_playlists = await get_user_liked_playlists_for_profile(
        session,
        user.id,
        current_user_id=viewer_user_id,
        is_admin=viewer_is_admin,
        active_playlist_id=active_playlist_id,
    )

    top_ordered_artists = [
        {
            "artistId": str(r.id),
            "name": r.name or "",
            "alias": r.alias,
            "photo": r.photo,
            "ordersCount": int(r.cnt or 0),
            "uniqueTracksCount": int(r.tracks_cnt or 0),
            "lastRequestedAt": _dt_to_ms(r.last_at),
        }
        for r in top_ordered_artist_rows
    ]

    pinned_track: dict[str, Any] | None = None
    if user.pinned_track_id:
        pinned_tr_obj = await load_track_with_relations(session, user.pinned_track_id)
        if pinned_tr_obj and not pinned_tr_obj.is_banned:
            pinned_track = serialize_track(pinned_tr_obj)

    showcase_ids = parse_showcase_anime_ids(user.showcase_anime_ids_json)
    showcase_animes = (
        []
        if favorites_hidden
        else await load_showcase_animes(session, user.id, showcase_ids)
    )

    order_streak, activity_heatmap = await compute_order_streak_and_heatmap(session, user.id)
    social = await get_follow_state(session, user.id, viewer_user_id)
    level_info = await compute_user_level_info(
        session,
        user.id,
        direct_orders=direct_orders,
        direct_votes=direct_votes,
        played_orders=played_orders,
        listens_count=total_listens,
    )

    wall_posts_cnt = int(
        (
            await session.execute(
                select(func.count(ProfileWallPost.id)).where(ProfileWallPost.profile_user_id == user.id)
            )
        ).scalar_one()
        or 0
    )
    wall_deds_cnt = int(
        (
            await session.execute(
                select(func.count(RequestLog.id)).where(
                    RequestLog.event_type == "order",
                    RequestLog.target.is_not(None),
                    func.lower(func.trim(RequestLog.target)) == user.username_normalized,
                )
            )
        ).scalar_one()
        or 0
    )

    return {
        "user": serialize_user_brief(
            user,
            presence=presence,
            viewer_user_id=viewer_user_id,
            viewer_is_admin=viewer_is_admin,
        ),
        "stats": {
            "ordersCount": int(total_orders or 0),
            "directOrdersCount": int(direct_orders or 0),
            "votesCount": int(direct_votes or 0),
            "playedOrdersCount": int(played_orders or 0),
            "listensCount": int(total_listens or 0),
            "totalListenSeconds": total_listen_seconds,
            "measuredSeconds": round((ms or 0) / 1000), "listeningStarts": starts, "qualifiedListens": int(qualified or 0),
            "uniqueTracksCount": int(unique_tracks or 0),
            "uniqueAnimesCount": int(unique_animes or 0),
            "uniqueArtistsCount": int(unique_artists or 0),
            "favoritesCount": favorites_count,
            "favoriteArtistsCount": favorite_artists_count,
            "playlistsCount": len(user_playlists),
            "likedPlaylistsCount": len(liked_playlists),
            "wallItemsCount": wall_posts_cnt + wall_deds_cnt,
            "achievementsCount": 0,
            "rank": user_rank,
            "totalUsers": total_users_count,
        },
        "levelInfo": level_info,
        "orderStreak": order_streak,
        "activityHeatmap": activity_heatmap,
        "social": social,
        "pinnedTrack": pinned_track,
        "showcaseAnimes": showcase_animes,
        "historyHidden": history_hidden,
        "favoritesHidden": favorites_hidden,
        "discoveries": discoveries,
        "activeOrder": active_order,
        "recentOrders": [] if history_hidden else recent_orders,
        "recentVotes": [] if history_hidden else recent_votes,
        "topOrderedTracks": top_ordered_tracks,
        "topOrderedAnimes": top_ordered_animes,
        "topOrderedArtists": top_ordered_artists,
        "favorites": visible_favorites,
        "favoriteArtists": visible_favorite_artists,
        "playlists": user_playlists,
        "likedPlaylists": liked_playlists,
        "achievements": [],
    }


async def build_hikka_user_integration_payload(
    session: AsyncSession,
    user: User,
    *,
    presence: str,
    current_track: dict[str, Any] | None,
    sorted_queue: list[QueueItem],
    broadcast_paused: bool,
    listeners_count: int,
    public_origin: str,
    recent_limit: int = 5,
) -> dict[str, Any]:
    """Lightweight public payload for Hikka profile integration lookup by hikka_reference."""
    eff_priv = effective_privacy(user)
    blossom_rank = user_blossom_rank(user)
    from backend.services.rewards import premium_payload

    prem = premium_payload(user)
    is_premium = bool(prem["premiumTier"] or user.role == "admin")
    history_hidden = bool(eff_priv["hideHistory"])
    favorites_hidden = bool(eff_priv["hideFavorites"])
    visible_presence = "hidden" if eff_priv["hidePresence"] else presence
    visible_last_seen = None if eff_priv["hidePresence"] else _dt_to_ms(user.last_seen_at)
    visible_hue = user.profile_accent_hue if (blossom_rank >= 1 and user.profile_accent_hue is not None) else None

    active_order = await build_active_order(
        session,
        user.id,
        current_track=current_track,
        sorted_queue=sorted_queue,
    )

    direct_orders, direct_votes, total_orders, played_orders, unique_tracks, unique_animes = (
        await _load_user_request_counts(session, user.id)
    )

    total_listens, total_listen_seconds, _, _, _ = await _load_user_listen_metrics(session, user.id)
    level_info = await compute_user_level_info(
        session,
        user.id,
        direct_orders=direct_orders,
        direct_votes=direct_votes,
        played_orders=played_orders,
        listens_count=total_listens,
    )
    order_streak, _ = await compute_order_streak_and_heatmap(session, user.id, include_heatmap=False)

    recent_rows: list[RequestLog] = []
    if not history_hidden and recent_limit > 0:
        recent_rows = list(
            (
                await session.execute(
                    select(RequestLog)
                    .where(RequestLog.user_id == user.id, RequestLog.event_type == "order")
                    .order_by(desc(RequestLog.requested_at), desc(RequestLog.id))
                    .limit(max(1, min(int(recent_limit), 10)))
                )
            )
            .scalars()
            .all()
        )

    anime_cnt_expr = func.count(RequestLog.id).label("cnt")
    anime_last_expr = func.max(RequestLog.requested_at).label("last_at")
    top_anime_rows = (
        await session.execute(
            select(
                RequestLog.anime_id,
                func.max(RequestLog.anime_title).label("anime_title"),
                anime_cnt_expr,
                anime_last_expr,
            )
            .where(
                RequestLog.user_id == user.id,
                RequestLog.event_type.in_(QUEUE_ACTION_EVENTS),
                RequestLog.anime_id.is_not(None),
            )
            .group_by(RequestLog.anime_id)
            .order_by(desc(anime_cnt_expr), desc(anime_last_expr))
            .limit(3)
        )
    ).all()

    track_ids_to_load = list({str(r.track_id) for r in recent_rows if r.track_id})
    animes_by_id: dict[str, Anime] = {}
    animes_by_track_id: dict[str, Anime] = {}
    if track_ids_to_load:
        t_rows = (
            await session.execute(
                select(Track).where(Track.id.in_(track_ids_to_load)).options(selectinload(Track.anime))
            )
        ).scalars().all()
        for tr in t_rows:
            if tr.anime:
                animes_by_id[tr.anime.id] = tr.anime
                animes_by_track_id[tr.id] = tr.anime

    missing_anime_ids = [
        str(r.anime_id) for r in top_anime_rows if r.anime_id and str(r.anime_id) not in animes_by_id
    ]
    if missing_anime_ids:
        a_rows = (await session.execute(select(Anime).where(Anime.id.in_(missing_anime_ids)))).scalars().all()
        for an in a_rows:
            animes_by_id[an.id] = an

    recent_orders: list[dict[str, Any]] = []
    for r in recent_rows:
        an = animes_by_track_id.get(str(r.track_id)) if r.track_id else None
        if an is None and r.anime_id:
            an = animes_by_id.get(str(r.anime_id))
        recent_orders.append(
            {
                "trackId": r.track_id,
                "title": r.track_title,
                "artistDisplay": r.artist_display,
                "animeId": r.anime_id or (an.id if an else None),
                "animeTitle": (an.title_ua or an.title) if an else r.anime_title,
                "animePoster": an.poster if an else None,
                "hikkaSlug": an.hikka_slug if an else None,
                "malId": int(an.mal_id) if (an and an.mal_id is not None) else None,
                "target": r.target,
                "message": r.message,
                "requestedAt": _dt_to_ms(r.requested_at),
            }
        )

    top_ordered_animes: list[dict[str, Any]] = []
    for r in top_anime_rows:
        aid = str(r.anime_id)
        an = animes_by_id.get(aid)
        top_ordered_animes.append(
            {
                "animeId": aid,
                "animeTitle": (an.title_ua or an.title) if an else (r.anime_title or ""),
                "animePoster": an.poster if an else None,
                "hikkaSlug": an.hikka_slug if an else None,
                "malId": int(an.mal_id) if (an and an.mal_id is not None) else None,
                "ordersCount": int(r.cnt or 0),
                "lastRequestedAt": _dt_to_ms(r.last_at),
            }
        )

    pinned_track: dict[str, Any] | None = None
    if user.pinned_track_id:
        pinned_tr_obj = await load_track_with_relations(session, user.pinned_track_id)
        if pinned_tr_obj and not pinned_tr_obj.is_banned:
            ser_pin = serialize_track(pinned_tr_obj)
            an_pin = pinned_tr_obj.anime
            pinned_track = {
                "id": ser_pin["id"],
                "title": ser_pin["title"],
                "artistDisplay": ser_pin["artistDisplay"],
                "typeLabel": ser_pin["typeLabel"],
                "animeId": ser_pin.get("animeId"),
                "animeTitle": ser_pin["animeTitle"],
                "animePoster": ser_pin["animePoster"],
                "hikkaSlug": an_pin.hikka_slug if an_pin else None,
                "malId": int(an_pin.mal_id) if (an_pin and an_pin.mal_id is not None) else None,
                "duration": ser_pin.get("duration"),
            }

    base_origin = public_origin.rstrip("/")
    profile_url = f"{base_origin}/u/{quote(user.username, safe='')}" if base_origin else f"/u/{quote(user.username, safe='')}"

    return {
        "linked": True,
        "user": {
            "username": user.username,
            "avatar": user.avatar,
            "profileUrl": profile_url,
            "presence": visible_presence,
            "lastSeenAt": visible_last_seen,
            "isPremium": is_premium,
            "blossomRank": blossom_rank,
            "profileAccentHue": visible_hue,
            "level": {
                "level": level_info["level"],
                "title": level_info["title"],
                "xp": level_info["xp"],
            },
        },
        "activeOrder": active_order,
        "recentOrders": recent_orders,
        "pinnedTrack": pinned_track,
        "topOrderedAnimes": top_ordered_animes,
        "stats": {
            "ordersCount": total_orders,
            "playedOrdersCount": played_orders,
            "listensCount": total_listens,
            "totalListenSeconds": total_listen_seconds,
            "uniqueAnimesCount": unique_animes,
            "uniqueTracksCount": unique_tracks,
            "orderStreak": int(order_streak.get("current") or 0) if isinstance(order_streak, dict) else int(order_streak or 0),
        },
        "historyHidden": history_hidden,
        "favoritesHidden": favorites_hidden,
        "radio": {
            "broadcastPaused": broadcast_paused,
            "listenersCount": listeners_count,
            "listenUrl": base_origin or "/",
        },
    }


async def list_users_with_stats(
    session: AsyncSession,
    *,
    presence_lookup: Callable[[str], str],
    viewer_user_id: str | None = None,
    viewer_is_admin: bool = False,
) -> dict[str, Any]:
    """Return all registered users with non-random order/listen counts and global summary."""
    users = (await session.execute(select(User))).scalars().all()

    req_agg_rows = (
        await session.execute(
            select(
                RequestLog.user_id,
                func.sum(case((RequestLog.event_type.in_(QUEUE_ACTION_EVENTS), 1), else_=0)),
                func.sum(case((RequestLog.event_type == "played", 1), else_=0)),
                func.max(case((RequestLog.event_type.in_(QUEUE_ACTION_EVENTS), RequestLog.requested_at), else_=None)),
            )
            .group_by(RequestLog.user_id)
        )
    ).all()
    orders_by_user: dict[str, tuple[int, int | None]] = {}
    played_by_user: dict[str, int] = {}
    total_orders = 0
    for uid, vote_cnt, played_cnt, last_dt in req_agg_rows:
        # Guest orders contribute to the summary but have no leaderboard row.
        total_orders += int(vote_cnt or 0)
        if not uid:
            continue
        uid_str = str(uid)
        orders_by_user[uid_str] = (int(vote_cnt or 0), _dt_to_ms(last_dt))
        played_by_user[uid_str] = int(played_cnt or 0)

    listen_rows = (
        await session.execute(
            select(ListenLog.user_id, func.count(ListenLog.id)).group_by(ListenLog.user_id)
        )
    ).all()
    listens_by_user = {str(uid): int(cnt or 0) for uid, cnt in listen_rows if uid}

    fav_rows = (
        await session.execute(
            select(UserFavorite.user_id, func.count(UserFavorite.track_id))
            .join(Track, Track.id == UserFavorite.track_id)
            .where(Track.is_banned.is_(False))
            .group_by(UserFavorite.user_id)
        )
    ).all()
    favs_by_user = {str(uid): int(cnt or 0) for uid, cnt in fav_rows if uid}

    total_played_orders = int(
        (
            await session.execute(
                select(func.count(PlayLog.id)).where(PlayLog.requested_by.is_not(None))
            )
        ).scalar_one()
        or 0
    )
    total_listens = sum(listens_by_user.values())

    items: list[dict[str, Any]] = []
    online_count = 0
    for u in users:
        presence = presence_lookup(u.id)
        brief = serialize_user_brief(
            u,
            presence=presence,
            viewer_user_id=viewer_user_id,
            viewer_is_admin=viewer_is_admin,
        )
        if brief["presence"] in {"listening", "online"}:
            online_count += 1
        orders_cnt, last_order_ms = orders_by_user.get(u.id, (0, None))
        items.append(
            {
                **brief,
                "ordersCount": orders_cnt,
                "playedOrdersCount": played_by_user.get(u.id, 0),
                "listensCount": listens_by_user.get(u.id, 0),
                "favoritesCount": favs_by_user.get(u.id, 0),
                "lastOrderAt": last_order_ms,
            }
        )

    my_following_ids: list[str] = []
    my_follower_ids: list[str] = []
    if viewer_user_id:
        my_following_ids = [
            str(uid)
            for uid in (
                await session.execute(
                    select(UserFollow.following_id).where(UserFollow.follower_id == viewer_user_id)
                )
            ).scalars().all()
        ]
        my_follower_ids = [
            str(uid)
            for uid in (
                await session.execute(
                    select(UserFollow.follower_id).where(UserFollow.following_id == viewer_user_id)
                )
            ).scalars().all()
        ]

    items.sort(
        key=lambda x: (
            -x["ordersCount"],
            -x["listensCount"],
            -x["playedOrdersCount"],
            str(x["username"]).casefold(),
        )
    )

    return {
        "items": items,
        "myFollowingIds": my_following_ids,
        "myFollowerIds": my_follower_ids,
        "summary": {
            "usersCount": len(items),
            "onlineCount": online_count,
            "totalOrders": total_orders,
            "totalPlayedOrders": total_played_orders,
            "totalListens": total_listens,
        },
    }
