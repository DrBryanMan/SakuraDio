"""Public REST API endpoints."""

from __future__ import annotations

import json
import asyncio
from collections import OrderedDict
import logging

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from backend.config import settings
from backend.db.database import get_session
from backend.db.models import Anime, Artist, TrackReviewVote, User
from backend.schemas.api import (
    AnimeProposalCreateRequest,
    GuestNickUpdateRequest,
    ProposalVoteRequest,
    TrackReportRequest,
    TrackVoteRequest,
)
from backend.services import track_reviews
from backend.services.catalog import load_full_catalog, normalize_name, serialize_track
from backend.services.chat import load_registered_mention_users
from backend.services.guests import (
    GuestNickError,
    resolve_or_create_guest,
    serialize_guest_brief,
)
from backend.services.hikka import fetch_hikka_anime, fetch_hikka_franchise
from backend.services.playlists import get_liked_playlist_ids, get_my_playlists_summary
from backend.services.proposals import (
    create_anime_proposal,
    create_proposal,
    list_anime_proposals,
    list_proposals,
    lookup_anime_for_proposal,
    vote_anime_proposal,
    vote_proposal,
)
from backend.services.radio import radio_engine
from backend.services.security import (
    SESSION_COOKIE_NAME,
    create_session_token,
    extract_admin_session,
    extract_session,
    get_client_id_from_request,
    get_client_ip,
    is_https_request,
    rate_limiter,
)
from backend.services.stats import get_full_stats
from backend.services.users import (
    get_favorite_artist_ids,
    get_favorite_track_ids,
    hikka_oauth_enabled,
    serialize_user_brief,
    sync_admin_role_from_env,
)
from backend.services.ytm import ytm_service

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["public"])


@router.get("/health")
async def health(session: AsyncSession = Depends(get_session)) -> dict:
    from sqlalchemy import text
    from backend.services.resilience import circuits
    from backend.services.telegram import telegram_bot_worker

    state = circuits["YTM"].status()["state"]
    db_ok = True
    try:
        await session.execute(text("SELECT 1"))
    except Exception:
        db_ok = False
    tg_task = getattr(telegram_bot_worker, "_polling_task", None) or getattr(
        telegram_bot_worker, "_sender_task", None
    )
    tg_ok = bool(
        not getattr(telegram_bot_worker, "_running", False)
        or (tg_task is not None and not tg_task.done())
    )
    return {
        "ok": db_ok,
        "service": "sakuradio.",
        "dbOk": db_ok,
        "radioRunning": bool(getattr(radio_engine, "_started", False)),
        "telegramWorkerOk": tg_ok,
        "poolSize": radio_engine.pool_size,
        "listenersCount": radio_engine.listeners_count,
        "catalogVersion": radio_engine.catalog_version,
        "ytmReady": None if state == "unknown" else state == "ok",
    }


@router.get("/session")
async def session_info(
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_session),
) -> dict:
    payload, mode = extract_session(request)
    user_obj = None
    fav_ids: list[str] = []
    fav_artist_ids: list[str] = []
    my_playlists: list[dict] = []
    liked_playlist_ids: list[str] = []
    is_admin = bool(payload and payload.get("role") == "admin")
    is_premium = bool(payload and payload.get("role") in {"premium", "admin"})
    csrf_token = payload.get("csrf") if payload else None
    new_bearer = None

    if payload and payload.get("uid"):
        user = await session.get(User, str(payload["uid"]))
        if user is not None:
            promoted = sync_admin_role_from_env(user)
            from backend.services.rewards import active_premium_tier, ensure_referral_code
            needs_referral_code = not user.referral_code
            if needs_referral_code:
                await ensure_referral_code(session, user)
            if promoted or needs_referral_code:
                await session.commit()
            is_admin = user.role == "admin"
            is_premium = bool(is_admin or active_premium_tier(user))
            # If user's DB role changed (e.g., promoted via ADMIN_HIKKA_USERNAME or premium), refresh signed token immediately!
            if payload.get("role") != user.role:
                new_token, csrf_token = create_session_token(role=user.role, user_id=user.id)
                secure = is_https_request(request)
                response.set_cookie(
                    key=SESSION_COOKIE_NAME,
                    value=new_token,
                    max_age=settings.session_ttl_seconds,
                    httponly=True,
                    secure=secure,
                    samesite="none" if secure else "lax",
                    path="/",
                )
                new_bearer = new_token
            presence = radio_engine.get_user_presence(user.id)
            user_obj = serialize_user_brief(user, presence=presence, include_private=True)
            fav_ids = await get_favorite_track_ids(session, user.id)
            fav_artist_ids = await get_favorite_artist_ids(session, user.id)
            my_playlists = await get_my_playlists_summary(session, user.id, is_admin=is_admin)
            liked_playlist_ids = await get_liked_playlist_ids(session, user.id)
        else:
            payload = None
            is_admin = False
            is_premium = False
            csrf_token = None
    elif is_admin:
        is_premium = True
        my_playlists = await get_my_playlists_summary(session, None, is_admin=True)

    guest_obj = None
    if user_obj is None and not is_admin:
        client_id = get_client_id_from_request(request)
        if client_id:
            guest_row = await resolve_or_create_guest(
                session,
                client_id=client_id,
                client_ip=get_client_ip(request),
            )
            await session.commit()
            guest_obj = serialize_guest_brief(guest_row)

    from backend.services.telegram import get_cached_bot_username, is_telegram_bot_configured

    res: dict = {
        "isAdmin": is_admin,
        "isPremium": is_premium,
        "betaFreeBlossom": radio_engine.beta_free_blossom,
        "holidayTimerStyle": radio_engine.holiday_timer_style,
        "holidayTimer": radio_engine.get_holiday_timer_config(),
        "authMode": mode if payload else "none",
        "csrfToken": csrf_token,
        "requiresUsername": bool(settings.admin_username),
        "user": user_obj,
        "guest": guest_obj,
        "favoriteTrackIds": fav_ids,
        "favoriteArtistIds": fav_artist_ids,
        "myPlaylists": my_playlists,
        "likedPlaylistIds": liked_playlist_ids,
        "hikkaOAuthEnabled": hikka_oauth_enabled(),
        "telegramBotEnabled": is_telegram_bot_configured(),
        "telegramBotUsername": get_cached_bot_username(),
    }
    if new_bearer:
        res["bearerToken"] = new_bearer
    return res


@router.put("/guest/nick")
async def update_guest_nick_endpoint(
    body: GuestNickUpdateRequest,
    request: Request,
) -> dict:
    sess_payload, _ = extract_session(request)
    if sess_payload and sess_payload.get("uid"):
        raise HTTPException(
            status_code=400,
            detail="Авторизовані учасники змінюють нікнейм у налаштуваннях профілю",
        )
    client_id = get_client_id_from_request(request)
    if not client_id:
        raise HTTPException(status_code=400, detail="Відсутній ідентифікатор клієнта")

    ip = get_client_ip(request)
    rate_limiter.enforce(f"guest_nick:{ip}", limit=20, window_seconds=60)
    try:
        return await radio_engine.apply_guest_nick_change(
            client_id=client_id,
            client_ip=ip,
            nick=body.nick,
        )
    except GuestNickError as err:
        raise HTTPException(status_code=err.status_code, detail=err.message) from err


_catalog_cache_key: tuple[int, int, int] | None = None
_catalog_rows: dict[str, dict[str, bytes]] = {}
_catalog_cache_bytes: bytes | None = None
_catalog_http_rev: int = 0


def _invalidate_catalog_http_cache() -> None:
    global _catalog_cache_key, _catalog_cache_bytes, _catalog_http_rev
    _catalog_cache_key = None
    _catalog_cache_bytes = None
    _catalog_http_rev += 1
    radio_engine.invalidate_catalog()


_catalog_versions = OrderedDict()
_catalog_lock = asyncio.Lock()


async def _catalog_snapshot(session):
    global _catalog_cache_key, _catalog_cache_bytes, _catalog_rows
    async with _catalog_lock:
        version = int(radio_engine.catalog_version)
        key = (id(session.bind), version, _catalog_http_rev)
        if _catalog_cache_key != key:
            edits = None
            if _catalog_cache_key and _catalog_cache_key[0] == key[0]:
                edits = radio_engine.catalog_edits_since(_catalog_cache_key[1])
            if edits is None:
                data = await load_full_catalog(session)
                rows = {group: {} for group in data}
            else:
                track_ids, artist_ids = edits
                data = await load_full_catalog(session, track_ids=track_ids, artist_ids=artist_ids)
                rows = {group: entries.copy() for group, entries in _catalog_rows.items()}
            # Keep each row encoded once. A delta never needs to parse the entire catalog.
            for group, items in data.items():
                for item in items:
                    rows[group][item["id"]] = json.dumps(
                        item, ensure_ascii=False, separators=(",", ":")
                    ).encode()
            if edits and len(rows["artists"]) != len(_catalog_rows["artists"]):
                # New artists must follow the same order as the full SQL query.
                ordered = await session.scalars(select(Artist.id).order_by(Artist.name.asc()))
                rows["artists"] = {aid: rows["artists"][aid] for aid in ordered if aid in rows["artists"]}
            _catalog_versions[key[:2]] = {
                group: {rid: hash(encoded) for rid, encoded in entries.items()}
                for group, entries in rows.items()
            }
            while len(_catalog_versions) > 8:
                _catalog_versions.popitem(last=False)
            _catalog_rows = rows
            _catalog_cache_key, _catalog_cache_bytes = key, None
        return key, _catalog_rows


def _catalog_body(version: int) -> bytes:
    global _catalog_cache_bytes
    if _catalog_cache_bytes is None:
        sections = [b'"catalogVersion":' + str(version).encode()]
        for group, entries in _catalog_rows.items():
            sections.append(json.dumps(group).encode() + b':[' + b','.join(entries.values()) + b']')
        _catalog_cache_bytes = b'{' + b','.join(sections) + b'}'
    return _catalog_cache_bytes


@router.get("/catalog")
async def get_catalog(request: Request, session: AsyncSession = Depends(get_session)) -> Response:
    key, _ = await _catalog_snapshot(session)
    etag = f'W/"catalog-{key[1]}-{key[2]}"'
    headers = {"ETag": etag, "Cache-Control": "no-cache"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return Response(content=_catalog_body(key[1]), media_type="application/json", headers=headers)


@router.get("/catalog/changes")
async def catalog_changes(since: int, session: AsyncSession = Depends(get_session)):
    key, encoded = await _catalog_snapshot(session)
    old = _catalog_versions.get((key[0], since))
    if old is None:
        return Response(content=_catalog_body(key[1]), media_type="application/json")
    current = _catalog_versions[key[:2]]
    changes = {}
    for group, rows in current.items():
        before = old[group]
        if before == rows and list(before) == list(rows):
            continue
        changes[group] = dict(updated=[json.loads(encoded[group][rid]) for rid in rows if before.get(rid) != rows[rid]],
                              deleted=list(before.keys() - rows.keys()),
                              order=list(rows) if list(before) != list(rows) else None)
    return {"catalogVersion": key[1], "base": since, "changes": changes}


@router.get("/catalog/animes/{anime_id}/franchise")
async def get_catalog_anime_franchise(
    anime_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict:
    """Return catalog anime IDs belonging to the same Hikka franchise, in chronological order."""
    ip = get_client_ip(request)
    rate_limiter.enforce(f"catalog_franchise:{ip}", limit=40, window_seconds=60)

    seed = await session.get(Anime, anime_id)
    if not seed:
        raise HTTPException(status_code=404, detail="Тайтл не знайдено")

    seed_title = seed.title_ua or seed.title
    if seed.has_franchise is False:
        return {
            "animeId": seed.id,
            "seedTitle": seed_title,
            "hasFranchise": False,
            "matchedAnimeIds": [seed.id],
            "matchedCount": 1,
            "totalInFranchise": 0,
        }

    resolved_slug = (seed.hikka_slug or "").strip() or None
    slug_updated = False
    if not resolved_slug and seed.mal_id is not None:
        basic = await fetch_hikka_anime(int(seed.mal_id))
        resolved_slug = (basic.get("hikkaSlug") or "").strip() if basic else None
        if resolved_slug and not seed.hikka_slug:
            seed.hikka_slug = resolved_slug
            slug_updated = True

    if not resolved_slug:
        return {
            "animeId": seed.id,
            "seedTitle": seed_title,
            "hasFranchise": False,
            "matchedAnimeIds": [seed.id],
            "matchedCount": 1,
            "totalInFranchise": 0,
        }

    try:
        res = await fetch_hikka_franchise(resolved_slug, enrich_themes=False)
    except Exception as exc:
        logger.warning("Catalog franchise fetch failed for %s: %s", resolved_slug, exc)
        raise HTTPException(
            status_code=502,
            detail="Не вдалося завантажити франшизу з Hikka (спробуйте ще раз пізніше)",
        ) from exc

    franchise_items = res.get("items") or []
    has_franchise = bool(res.get("hasFranchise")) and len(franchise_items) > 0
    if not has_franchise:
        if seed.has_franchise is not False or slug_updated:
            seed.has_franchise = False
            await session.commit()
            _invalidate_catalog_http_cache()
        return {
            "animeId": seed.id,
            "seedTitle": seed_title,
            "hasFranchise": False,
            "matchedAnimeIds": [seed.id],
            "matchedCount": 1,
            "totalInFranchise": 0,
        }

    rows = (
        await session.execute(select(Anime.id, Anime.mal_id, Anime.hikka_slug, Anime.title))
    ).all()
    by_mal: dict[int, str] = {}
    by_slug: dict[str, str] = {}
    by_title: dict[str, str] = {}
    for row_id, row_mal, row_slug, row_title in rows:
        aid = str(row_id)
        if row_mal is not None:
            by_mal[int(row_mal)] = aid
        if row_slug:
            by_slug[str(row_slug).strip().lower()] = aid
        if row_title:
            by_title[normalize_name(str(row_title))] = aid

    matched_ids: list[str] = []
    seen_ids: set[str] = set()
    for item in franchise_items:
        mid = item.get("malId")
        islug = str(item.get("hikkaSlug") or "").strip().lower()
        ititle = normalize_name(str(item.get("title") or ""))
        found_id = None
        if mid is not None:
            found_id = by_mal.get(int(mid))
        if found_id is None and islug:
            found_id = by_slug.get(islug)
        if found_id is None and ititle:
            found_id = by_title.get(ititle)
        if found_id and found_id not in seen_ids:
            seen_ids.add(found_id)
            matched_ids.append(found_id)

    if seed.id not in seen_ids:
        matched_ids.insert(0, seed.id)

    db_changed = slug_updated or seed.has_franchise is not True
    seed.has_franchise = True
    if matched_ids:
        upd_res = await session.execute(
            update(Anime)
            .where(Anime.id.in_(matched_ids), Anime.has_franchise.is_not(True))
            .values(has_franchise=True)
        )
        if (upd_res.rowcount or 0) > 0:
            db_changed = True
    if db_changed:
        await session.commit()
        _invalidate_catalog_http_cache()

    return {
        "animeId": seed.id,
        "seedTitle": seed_title,
        "hasFranchise": True,
        "matchedAnimeIds": matched_ids,
        "matchedCount": len(matched_ids),
        "totalInFranchise": int(res.get("total") or len(franchise_items)),
    }


@router.get("/stats")
async def get_stats(session: AsyncSession = Depends(get_session)) -> dict:
    return await get_full_stats(session)


@router.get("/chat/messages")
async def get_chat_messages(
    request: Request,
    limit: int = Query(default=80, ge=1, le=200),
) -> dict:
    client_id = get_client_id_from_request(request)
    sess_payload, _ = extract_session(request)
    user_id = str(sess_payload["uid"]) if sess_payload and sess_payload.get("uid") else None
    payload = await radio_engine.get_chat_history_payload(
        client_id=client_id,
        user_id=user_id,
        limit=limit,
    )
    return {
        "messages": payload["messages"],
        "pinnedMessage": payload.get("pinnedMessage"),
        "roomUsers": payload["roomUsers"],
        "anonymousCount": payload["anonymousCount"],
        "listenersCount": payload["listenersCount"],
    }


@router.post("/chat/messages/{message_id}/reactions")
async def toggle_chat_reaction_endpoint(
    message_id: str,
    request: Request,
) -> dict:
    from backend.services.radio import RadioError

    client_id = get_client_id_from_request(request)
    sess_payload, _ = extract_session(request)
    user_id = str(sess_payload["uid"]) if sess_payload and sess_payload.get("uid") else None
    try:
        body = await request.json()
    except Exception:
        body = {}
    emoji = str((body or {}).get("emoji") or "").strip()
    nick = str((body or {}).get("nick") or "").strip()
    try:
        return await radio_engine.react_chat_message(
            message_id=message_id,
            emoji=emoji,
            client_id=client_id,
            user_id=user_id,
            nick=nick,
        )
    except RadioError as err:
        raise HTTPException(status_code=400, detail=err.message) from err


@router.post("/chat/messages/{message_id}/pin")
async def pin_chat_message_endpoint(
    message_id: str,
    request: Request,
) -> dict:
    from backend.services.radio import RadioError

    sess_payload, _ = extract_session(request)
    is_admin = bool(sess_payload and sess_payload.get("role") == "admin")
    if not is_admin:
        raise HTTPException(status_code=403, detail="Закріплювати повідомлення можуть лише адміністратори")
    try:
        body = await request.json()
    except Exception:
        body = {}
    pinned = bool((body or {}).get("pinned", True))
    try:
        return await radio_engine.pin_chat_message(
            message_id=message_id,
            pinned=pinned,
            is_admin=True,
        )
    except RadioError as err:
        raise HTTPException(status_code=400, detail=err.message) from err


@router.get("/chat/mention-users")
async def get_chat_mention_users(
    session: AsyncSession = Depends(get_session),
) -> dict:
    users = await load_registered_mention_users(session)
    return {"users": users}


@router.get("/ytm/search")
async def search_youtube_music(
    request: Request,
    q: str = Query(default="", max_length=150),
    filter: str = Query(default="songs"),
    limit: int = Query(default=10, ge=1, le=20),
) -> dict:
    ip = get_client_ip(request)
    rate_limiter.enforce(f"ytm_search:{ip}", limit=25, window_seconds=60)
    if not q.strip():
        return {"items": []}
    items = await ytm_service.search(q.strip(), search_filter=filter, limit=limit)
    return {"items": items}


@router.get("/track-reviews")
async def track_review_list(request: Request, response: Response, session: AsyncSession = Depends(get_session)) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    actor = track_reviews.listener_key(request)
    return {"items": await track_reviews.list_reviews(session, actor)}


@router.get("/tracks/{track_id}/review")
async def track_review(track_id: str, request: Request, response: Response,
                       session: AsyncSession = Depends(get_session)) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    actor = track_reviews.listener_key(request)
    data = serialize_track(await track_reviews.review_track(session, track_id))
    vote = await session.get(TrackReviewVote, (track_id, actor))
    return {"track": data, "myVote": vote.correct if vote and vote.version == data["reviewVersion"] else None}


@router.put("/tracks/{track_id}/vote")
async def track_vote(track_id: str, body: TrackVoteRequest, request: Request,
                     session: AsyncSession = Depends(get_session)) -> dict:
    rate_limiter.enforce(f"track_vote:{get_client_ip(request)}", limit=30, window_seconds=60)
    await track_reviews.vote(session, track_id, track_reviews.listener_key(request), body)
    return {"ok": True}


@router.post("/tracks/{track_id}/reports", status_code=201)
async def report_track(track_id: str, body: TrackReportRequest, request: Request,
                       session: AsyncSession = Depends(get_session)) -> dict:
    rate_limiter.enforce(f"track_report:{get_client_ip(request)}", limit=8, window_seconds=300)
    await track_reviews.submit_report(session, track_id, track_reviews.listener_key(request), body)
    return {"ok": True}


@router.get("/proposals")
async def get_proposals(
    request: Request,
    status: str = Query(default="all"),
    session: AsyncSession = Depends(get_session),
) -> dict:
    client_id = get_client_id_from_request(request)
    items = await list_proposals(session, status_filter=status, client_id=client_id)
    return {"items": items}


@router.post("/proposals", status_code=201)
async def submit_proposal(
    request: Request,
    nick: str = Form(default="Анонім"),
    title: str = Form(...),
    artist: str = Form(...),
    anime: str = Form(...),
    linkYoutubeMusic: str | None = Form(default=None),
    linkSpotify: str | None = Form(default=None),
    note: str | None = Form(default=None),
    file: UploadFile | None = File(default=None),
    session: AsyncSession = Depends(get_session),
) -> dict:
    ip = get_client_ip(request)
    client_id = get_client_id_from_request(request)
    sess_payload, _ = extract_session(request)
    user_id = str(sess_payload["uid"]) if sess_payload and sess_payload.get("uid") else None
    effective_nick = nick
    if user_id:
        user_row = await session.get(User, user_id)
        if user_row:
            effective_nick = user_row.username
    rate_limiter.enforce(
        f"proposal_create:{ip}",
        limit=8,
        window_seconds=300,
        message="Занадто багато заявок за короткий час. Спробуйте за кілька хвилин.",
    )
    item = await create_proposal(
        session,
        client_id=client_id,
        nick=effective_nick,
        title=title,
        artist=artist,
        anime=anime,
        link_youtube_music=linkYoutubeMusic,
        link_spotify=linkSpotify,
        note=note,
        file=file,
    )
    await session.commit()
    return {"ok": True, "item": item}


@router.post("/proposals/{proposal_id}/vote")
async def vote_on_proposal(
    proposal_id: str,
    body: ProposalVoteRequest,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict:
    admin_payload, _ = extract_admin_session(request)
    if admin_payload is not None:
        raise HTTPException(status_code=403, detail="Адміністратор модерує заявки, а не голосує за них")

    client_id = get_client_id_from_request(request)
    if not client_id:
        raise HTTPException(status_code=400, detail="Відсутній ідентифікатор клієнта")

    ip = get_client_ip(request)
    rate_limiter.enforce(f"proposal_vote:{ip}", limit=30, window_seconds=60)
    item = await vote_proposal(
        session,
        proposal_id=proposal_id,
        client_id=client_id,
        vote=body.vote,
    )
    await session.commit()
    return {"ok": True, "item": item}


# ── Anime Title Proposals (public lookup, submit, vote) ──────────────────────


@router.get("/anime-proposals")
async def get_anime_proposals(
    request: Request,
    status: str = Query(default="all"),
    session: AsyncSession = Depends(get_session),
) -> dict:
    client_id = get_client_id_from_request(request)
    items = await list_anime_proposals(session, status_filter=status, client_id=client_id)
    return {"items": items}


@router.get("/anime-proposals/lookup")
async def lookup_anime_proposal(
    request: Request,
    q: str = Query(min_length=1, max_length=300),
    session: AsyncSession = Depends(get_session),
) -> dict:
    ip = get_client_ip(request)
    rate_limiter.enforce(
        f"anime_proposal_lookup:{ip}",
        limit=25,
        window_seconds=60,
        message="Занадто багато пошукових запитів. Спробуйте за хвилину.",
    )
    preview = await lookup_anime_for_proposal(session, q)
    return {"ok": True, "item": preview}


@router.post("/anime-proposals", status_code=201)
async def submit_anime_proposal(
    body: AnimeProposalCreateRequest,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict:
    ip = get_client_ip(request)
    client_id = get_client_id_from_request(request)
    sess_payload, _ = extract_session(request)
    user_id = str(sess_payload["uid"]) if sess_payload and sess_payload.get("uid") else None
    effective_nick = body.nick or "Анонім"
    if user_id:
        user_row = await session.get(User, user_id)
        if user_row:
            effective_nick = user_row.username
    rate_limiter.enforce(
        f"anime_proposal_create:{ip}",
        limit=8,
        window_seconds=300,
        message="Занадто багато запитів за короткий час. Спробуйте за кілька хвилин.",
    )
    item = await create_anime_proposal(
        session,
        client_id=client_id,
        user_id=user_id,
        nick=effective_nick,
        query=body.query,
        note=body.note,
    )
    await session.commit()
    return {"ok": True, "item": item}


@router.post("/anime-proposals/{proposal_id}/vote")
async def vote_on_anime_proposal(
    proposal_id: str,
    body: ProposalVoteRequest,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict:
    admin_payload, _ = extract_admin_session(request)
    if admin_payload is not None:
        raise HTTPException(
            status_code=403,
            detail="Адміністратор не може голосувати за запити — вийдіть з адмін-режиму або увійдіть як слухач",
        )
    client_id = get_client_id_from_request(request)
    ip = get_client_ip(request)
    rate_limiter.enforce(f"anime_proposal_vote:{ip}", limit=30, window_seconds=60)
    item = await vote_anime_proposal(
        session,
        proposal_id=proposal_id,
        client_id=client_id,
        vote=body.vote,
    )
    await session.commit()
    return {"ok": True, "item": item}
