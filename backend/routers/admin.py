"""Admin REST API endpoints (proposals moderation, anime/track/artist/file CRUD, YTM version switching)."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import gzip
import json
import logging
from typing import Any, Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from sqlalchemy import delete, or_, select, func, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import selectinload

from backend.db.database import get_session
from backend.db.models import Anime, Artist, ArtistRelease, AudioCandidate, AudioFile, PromoCampaign, RewardLedger, Track, TrackArtist, User
from backend.schemas.api import (
    ActivePlaylistRequest,
    AnimeHikkaCreateRequest,
    ArtistLinkTrackRequest,
    ArtistReleaseCreateRequest,
    ArtistReleaseUpdateRequest,
    ArtistYtmSourceRequest,
    CooldownSettingsRequest,
    FileRenameRequest,
    MoodAnalyzeBatchRequest,
    NightModeSettingsRequest,
    SmartMixSettingsRequest,
    VoteSkipSettingsRequest,
    ProposalRejectRequest,
    TrackBanRequest,
    TrackBindFileRequest,
    TrackCooldownRequest,
    TrackUpsertRequest,
    TrackReviewRequest,
    TrackYtmVersionRequest,
    AdminBlossomRequest,
    AdminPremiumRequest,
    AchievementDefinitionUpsertRequest,
    AchievementManualGrantRequest,
    BetaBlossomRequest,
    HolidayTimerStyleRequest,
    LevelsConfigRequest,
    PromoCampaignRequest,
    ReleaseTrackInput,
)
from backend.services import track_reviews
from backend.services.animethemes import fetch_anime_by_mal_id
from backend.services.audio_meta import normalize_playable_duration
from backend.services.catalog import (
    VALID_ANIME_SEASONS,
    apply_anime_external_metadata,
    apply_artist_external_metadata,
    ban_track_visible,
    create_release_track,
    delete_audio_file_record,
    dump_genres_json,
    enrich_anime_metadata,
    enrich_artist_metadata,
    fetch_anime_external_metadata,
    fetch_artist_external_metadata,
    get_or_create_artist,
    get_unbound_overview,
    load_release_with_relations,
    load_track_with_relations,
    normalize_name,
    normalize_track_fields,
    replace_track_artists,
    remove_ignored_matching,
    rename_audio_file,
    resolve_artist_list,
    save_uploaded_audio,
    save_uploaded_image,
    serialize_anime,
    serialize_artist,
    serialize_artist_release,
    serialize_audio_file,
    serialize_track,
    set_track_artists,
    set_track_recording,
    sync_themes_into_anime,
    unban_track_visible,
    upsert_anime_track,
)
from backend.services.proposals import (
    approve_anime_proposal,
    approve_proposal,
    delete_anime_proposal,
    delete_proposal,
    reject_anime_proposal,
    reject_proposal,
)
from backend.services.radio import radio_engine
from backend.services.security import clean_optional_str, require_admin, validate_optional_url
from backend.services.ytm import extract_video_id, extract_ytm_channel_id, ytm_service, ytm_watch_url
from backend.services.rewards import add_ledger, refund_tracks, grant_premium, premium_payload
from backend.services.achievements import (
    CUSTOM_HANDLERS,
    METRIC_REGISTRY,
    create_achievement_definition,
    delete_achievement_definition,
    grant_manual_achievement,
    list_achievement_definitions,
    save_uploaded_achievement_svg,
    update_achievement_definition,
)
from backend.services.levels import XP_WEIGHTS, load_levels_config, save_levels_config

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["admin"], dependencies=[Depends(require_admin)])


def _promo_payload(promo: PromoCampaign) -> dict:
    return {"id": promo.id, "code": promo.code, "title": promo.title, "blossomAmount": promo.blossom_amount, "premiumTier": promo.premium_tier, "premiumDays": promo.premium_days, "maxRedemptions": promo.max_redemptions, "startsAt": int(promo.starts_at.timestamp() * 1000) if promo.starts_at else None, "endsAt": int(promo.ends_at.timestamp() * 1000) if promo.ends_at else None, "isActive": promo.is_active}


@router.get("/admin/rewards/users")
async def admin_reward_users(q: str = "", session: AsyncSession = Depends(get_session)) -> dict:
    stmt = select(User).order_by(User.created_at.desc()).limit(100)
    if q.strip():
        stmt = stmt.where(User.username.ilike(f"%{q.strip()}%"))
    users = (await session.execute(stmt)).scalars().all()
    return {"items": [{"id": u.id, "username": u.username, "avatar": u.avatar, **premium_payload(u)} for u in users]}


@router.put("/admin/rewards/users/{user_id}/premium")
async def admin_grant_premium(user_id: str, body: AdminPremiumRequest, session: AsyncSession = Depends(get_session)) -> dict:
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Користувача не знайдено")
    await grant_premium(session, user, body.tier.lower(), body.days)
    await session.commit()
    await radio_engine.send_to_user(user.id, {"type": "rewards_changed"})
    return {"ok": True, "user": {"id": user.id, "username": user.username, **premium_payload(user)}}


@router.delete("/admin/rewards/users/{user_id}/premium")
async def admin_revoke_premium(user_id: str, session: AsyncSession = Depends(get_session)) -> dict:
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Користувача не знайдено")
    user.premium_tier, user.premium_expires_at = None, None
    await add_ledger(session, user, "admin_premium_revoke", note="Premium відкликано")
    await session.commit()
    await radio_engine.send_to_user(user.id, {"type": "rewards_changed"})
    return {"ok": True}


@router.post("/admin/rewards/users/{user_id}/blossom")
async def admin_adjust_blossom(user_id: str, body: AdminBlossomRequest, session: AsyncSession = Depends(get_session)) -> dict:
    if body.amount == 0:
        raise HTTPException(status_code=400, detail="Вкажіть ненульову кількість пелюсток")
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Користувача не знайдено")
    if body.amount < 0 and user.blossom_balance < -body.amount:
        raise HTTPException(status_code=400, detail="Недостатньо пелюсток на балансі")
    await add_ledger(session, user, "admin_blossom", blossom_delta=body.amount, note=body.reason)
    await session.commit()
    await radio_engine.send_to_user(user.id, {"type": "rewards_changed"})
    return {"ok": True, "blossomBalance": user.blossom_balance}


@router.get("/admin/rewards/promos")
async def admin_list_promos(session: AsyncSession = Depends(get_session)) -> dict:
    promos = (await session.execute(select(PromoCampaign).order_by(PromoCampaign.created_at.desc()))).scalars().all()
    return {"items": [_promo_payload(p) for p in promos]}


@router.post("/admin/rewards/promos")
async def admin_create_promo(body: PromoCampaignRequest, session: AsyncSession = Depends(get_session)) -> dict:
    tier = body.premiumTier.lower() if body.premiumTier else None
    if not body.blossomAmount and not (tier and body.premiumDays):
        raise HTTPException(status_code=400, detail="Вкажіть кількість пелюсток або Premium-винагороду")
    promo = PromoCampaign(code=body.code.strip().upper(), title=body.title.strip(), blossom_amount=body.blossomAmount, premium_tier=tier, premium_days=body.premiumDays, max_redemptions=body.maxRedemptions, starts_at=datetime.fromtimestamp(body.startsAt / 1000, tz=timezone.utc) if body.startsAt else None, ends_at=datetime.fromtimestamp(body.endsAt / 1000, tz=timezone.utc) if body.endsAt else None, is_active=body.isActive)
    session.add(promo)
    await session.commit()
    return {"ok": True, "item": _promo_payload(promo)}


# ── Proposals moderation ──────────────────────────────────────────────────────
@router.post("/tracks/{track_id}/verify")
async def verify_track(track_id: str, body: TrackReviewRequest,
                       session: AsyncSession = Depends(get_session)) -> dict:
    await session.execute(text("BEGIN IMMEDIATE"))
    track = await track_reviews.review_track(session, track_id, body.version)
    changed = track.verified_version != body.version
    track.verified_version = body.version
    await session.commit()
    if changed:
        await radio_engine.on_track_verified(track_id, body.version)
    return {"ok": True, "catalogVersion": radio_engine.catalog_version}


@router.delete("/tracks/{track_id}/verify")
async def unverify_track(track_id: str, session: AsyncSession = Depends(get_session)) -> dict:
    await session.execute(text("BEGIN IMMEDIATE"))
    track = await track_reviews.review_track(session, track_id)
    changed = track.verified_version is not None
    track.verified_version = None
    await session.commit()
    if changed:
        await radio_engine.on_track_verified(track_id, None)
    return {"ok": True, "catalogVersion": radio_engine.catalog_version}


@router.post("/tracks/{track_id}/verify-mood")
async def verify_track_mood(track_id: str, session: AsyncSession = Depends(get_session)) -> dict:
    await session.execute(text("BEGIN IMMEDIATE"))
    track = await track_reviews.review_track(session, track_id)
    if not track.mood:
        raise HTTPException(status_code=400, detail="Спочатку визначте або задайте настрій треку")
    changed = not bool(track.mood_locked)
    track.mood_locked = True
    await session.commit()
    if changed:
        await radio_engine.on_track_mood_verified(track_id, True)
    return {"ok": True, "mood": track.mood, "moodLocked": True, "catalogVersion": radio_engine.catalog_version}


@router.delete("/tracks/{track_id}/verify-mood")
async def unverify_track_mood(track_id: str, session: AsyncSession = Depends(get_session)) -> dict:
    await session.execute(text("BEGIN IMMEDIATE"))
    track = await track_reviews.review_track(session, track_id)
    changed = bool(track.mood_locked)
    track.mood_locked = False
    await session.commit()
    if changed:
        await radio_engine.on_track_mood_verified(track_id, False)
    return {"ok": True, "mood": track.mood, "moodLocked": False, "catalogVersion": radio_engine.catalog_version}


@router.get("/admin/track-reports")
async def track_report_history(
    status: Literal["approved", "rejected"],
    page: int = Query(1, ge=1),
    session: AsyncSession = Depends(get_session),
) -> JSONResponse:
    data = await track_reviews.admin_report_history(session, status, page)
    return JSONResponse(data, headers={"Cache-Control": "private, no-store"})


@router.get("/admin/track-verifications")
async def track_verifications_list(
    kind: Literal["votes", "verified"] = Query("votes"),
    page: int = Query(1, ge=1),
    q: str = Query("", max_length=120),
    session: AsyncSession = Depends(get_session),
) -> JSONResponse:
    data = await track_reviews.admin_verifications(session, kind, page, q=q)
    return JSONResponse(data, headers={"Cache-Control": "private, no-store"})


@router.post("/track-reports/{report_id}/approve")
async def approve_track_report(report_id: str, session: AsyncSession = Depends(get_session),
                               admin: dict = Depends(require_admin)) -> dict:
    result = await track_reviews.moderate_report(session, report_id, True, ytm_service, moderator_id=admin.get("uid"))
    if result:
        track, swap, artist_ids, reward = result
        if swap:
            await radio_engine.hot_swap_track_version(track.id, artist_ids=artist_ids)
        else:
            await radio_engine.on_catalog_changed(
                f"track corrected {track.id}", track_ids=[track.id], artist_ids=artist_ids,
            )
        if reward:
            author_id, notification = reward
            await radio_engine.send_to_user(author_id, {"type": "rewards_changed"})
            await radio_engine.send_to_user(author_id, {"type": "notification", "notification": notification})
    return {"ok": True, "catalogVersion": radio_engine.catalog_version}


@router.post("/track-reports/{report_id}/reject")
async def reject_track_report(report_id: str, session: AsyncSession = Depends(get_session)) -> dict:
    await track_reviews.moderate_report(session, report_id, False, ytm_service)
    return {"ok": True}


@router.post("/proposals/{proposal_id}/approve")
async def admin_approve_proposal(
    proposal_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    item, catalog_changed = await approve_proposal(session, proposal_id)
    await session.commit()
    if catalog_changed:
        await radio_engine.on_catalog_changed(f"proposal approved {proposal_id}")
    return {"ok": True, "item": item}


@router.post("/proposals/{proposal_id}/reject")
async def admin_reject_proposal(
    proposal_id: str,
    body: ProposalRejectRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    item = await reject_proposal(session, proposal_id, body.reason)
    await session.commit()
    return {"ok": True, "item": item}


@router.delete("/proposals/{proposal_id}")
async def admin_delete_proposal(
    proposal_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    await delete_proposal(session, proposal_id)
    await session.commit()
    return {"ok": True}


# ── Anime Title Proposals moderation ─────────────────────────────────────────
@router.post("/anime-proposals/{proposal_id}/approve")
async def admin_approve_anime_proposal(
    proposal_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    item, import_res = await approve_anime_proposal(session, proposal_id)
    await session.commit()
    await radio_engine.on_catalog_changed(f"anime proposal approved {proposal_id}")
    return {"ok": True, "item": item, "imported": import_res}


@router.post("/anime-proposals/{proposal_id}/reject")
async def admin_reject_anime_proposal(
    proposal_id: str,
    body: ProposalRejectRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    item = await reject_anime_proposal(session, proposal_id, body.reason)
    await session.commit()
    return {"ok": True, "item": item}


@router.delete("/anime-proposals/{proposal_id}")
async def admin_delete_anime_proposal(
    proposal_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    await delete_anime_proposal(session, proposal_id)
    await session.commit()
    return {"ok": True}


# ── Animes CRUD ───────────────────────────────────────────────────────────────
@router.post("/animes", status_code=201)
async def create_anime_from_hikka(
    body: AnimeHikkaCreateRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    if body.malId is not None:
        existing = (
            await session.execute(select(Anime).where(Anime.mal_id == body.malId))
        ).scalar_one_or_none()
        if existing:
            raise HTTPException(
                status_code=409,
                detail=f"Аніме з MAL ID {body.malId} уже є в каталозі («{existing.title_ua or existing.title}»)",
            )

    poster_url = validate_optional_url(body.poster, 1000) if body.poster and not body.poster.startswith("/media/") else body.poster
    anime = Anime(
        mal_id=body.malId,
        hikka_slug=clean_optional_str(body.hikkaSlug, 255),
        title=body.title.strip()[:255],
        title_ja=clean_optional_str(body.titleJa, 255),
        title_ua=clean_optional_str(body.titleUa, 255),
        poster=poster_url,
    )
    session.add(anime)
    await session.flush()

    sync_info = {"tracksAdded": 0, "tracksUpdated": 0, "tracksSkippedIgnored": 0}
    if body.importThemes and body.malId:
        at_data = await fetch_anime_by_mal_id(body.malId)
        if at_data:
            sync_info = await sync_themes_into_anime(session, anime, at_data)

    try:
        await enrich_anime_metadata(session, anime, force=False)
    except Exception as exc:
        logger.debug("Best-effort anime metadata enrich skipped on create %s: %s", anime.id, exc)

    await remove_ignored_matching(
        session,
        mal_id=anime.mal_id,
        hikka_slug=anime.hikka_slug,
        animethemes_id=anime.animethemes_id,
    )
    await session.commit()
    await radio_engine.on_catalog_changed(f"anime created {anime.id}")

    reloaded = (
        await session.execute(
            select(Anime)
            .where(Anime.id == anime.id)
            .options(
                selectinload(Anime.tracks).selectinload(Track.artist_links).selectinload(TrackArtist.artist),
                selectinload(Anime.tracks).selectinload(Track.audio_file),
            )
        )
    ).scalar_one()
    return {"ok": True, "item": serialize_anime(reloaded), "themesSync": sync_info}


@router.post("/animes/manual", status_code=201)
async def create_anime_manual(
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict:
    form = await request.form()
    title = str(form.get("title") or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="Оригінальна назва аніме обов'язкова")
    title_ja = clean_optional_str(str(form.get("titleJa") or ""), 255)
    title_ua = clean_optional_str(str(form.get("titleUa") or ""), 255)
    poster_val: str | None = None

    upload = form.get("poster") or form.get("file")
    if isinstance(upload, UploadFile) and upload.filename:
        poster_val = await save_uploaded_image(session, upload)
    else:
        raw_poster_url = str(form.get("posterUrl") or "").strip()
        if raw_poster_url:
            poster_val = validate_optional_url(raw_poster_url, 1000)

    anime = Anime(title=title[:255], title_ja=title_ja, title_ua=title_ua, poster=poster_val)
    session.add(anime)
    await session.commit()
    await radio_engine.on_catalog_changed(f"anime manual created {anime.id}")
    return {"ok": True, "item": serialize_anime(anime, include_tracks=False)}


def _parse_image_ref(raw_val: Any) -> str | None:
    p = str(raw_val or "").strip()
    if not p:
        return None
    if p.startswith("/media/"):
        return p
    return validate_optional_url(p, 1000)


def _parse_optional_int(raw_val: Any, label: str, min_v: int, max_v: int) -> int | None:
    if raw_val is None:
        return None
    s = str(raw_val).strip()
    if not s:
        return None
    try:
        val = int(s)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Поле «{label}» має бути цілим числом") from exc
    if val < min_v or val > max_v:
        raise HTTPException(status_code=400, detail=f"Поле «{label}» має бути в межах {min_v}–{max_v}")
    return val


def _parse_optional_score(raw_val: Any) -> float | None:
    if raw_val is None:
        return None
    s = str(raw_val).strip().replace(",", ".")
    if not s:
        return None
    try:
        val = float(s)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Поле «Оцінка» має бути числом") from exc
    if val < 0 or val > 10:
        raise HTTPException(status_code=400, detail="Оцінка має бути в межах від 0 до 10")
    return round(val, 2)


def _apply_anime_meta_fields(anime: Anime, payload: dict[str, Any]) -> None:
    if "year" in payload:
        anime.year = _parse_optional_int(payload.get("year"), "Рік", 1900, 2100)
    if "season" in payload:
        s = str(payload.get("season") or "").strip().lower()
        if s and s not in VALID_ANIME_SEASONS:
            raise HTTPException(status_code=400, detail="Невідомий сезон (очікується winter/spring/summer/fall)")
        anime.season = s or None
    if "mediaType" in payload:
        mt = str(payload.get("mediaType") or "").strip().lower()
        anime.media_type = mt[:20] if mt else None
    if "status" in payload:
        st = str(payload.get("status") or "").strip().lower()
        anime.status = st[:24] if st else None
    if "episodes" in payload:
        anime.episodes = _parse_optional_int(payload.get("episodes"), "Епізоди", 1, 10000)
    if "score" in payload:
        anime.score = _parse_optional_score(payload.get("score"))
    if "studio" in payload:
        anime.studio = clean_optional_str(payload.get("studio"), 200)
    if "genres" in payload:
        anime.genres_json = dump_genres_json(payload.get("genres"))


@router.put("/animes/{anime_id}")
async def update_anime(
    anime_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict:
    anime = await session.get(Anime, anime_id)
    if not anime:
        raise HTTPException(status_code=404, detail="Аніме не знайдено")

    content_type = request.headers.get("content-type", "")
    if "multipart/form-data" in content_type:
        form = await request.form()
        title = str(form.get("title") or "").strip()
        if not title:
            raise HTTPException(status_code=400, detail="Назва аніме обов'язкова")
        anime.title = title[:255]
        if "titleJa" in form:
            anime.title_ja = clean_optional_str(str(form.get("titleJa") or ""), 255)
        anime.title_ua = clean_optional_str(str(form.get("titleUa") or ""), 255)
        poster_up = form.get("posterFile") or form.get("file")
        if isinstance(poster_up, UploadFile) and poster_up.filename:
            anime.poster = await save_uploaded_image(session, poster_up)
        elif "poster" in form:
            anime.poster = _parse_image_ref(form.get("poster"))

        banner_up = form.get("bannerFile")
        if isinstance(banner_up, UploadFile) and banner_up.filename:
            anime.banner = await save_uploaded_image(session, banner_up)
        elif "banner" in form:
            anime.banner = _parse_image_ref(form.get("banner"))

        meta_payload = {
            k: form.get(k)
            for k in ("year", "season", "mediaType", "status", "episodes", "score", "studio", "genres")
            if k in form
        }
        _apply_anime_meta_fields(anime, meta_payload)
    else:
        data = await request.json()
        title = str(data.get("title") or "").strip()
        if not title:
            raise HTTPException(status_code=400, detail="Назва аніме обов'язкова")
        anime.title = title[:255]
        if "titleJa" in data:
            anime.title_ja = clean_optional_str(data.get("titleJa"), 255)
        anime.title_ua = clean_optional_str(data.get("titleUa"), 255)
        if "poster" in data:
            anime.poster = _parse_image_ref(data.get("poster"))
        if "banner" in data:
            anime.banner = _parse_image_ref(data.get("banner"))
        _apply_anime_meta_fields(anime, data)

    await session.commit()
    await radio_engine.on_catalog_changed(f"anime updated {anime.id}")
    return {"ok": True, "item": serialize_anime(anime, include_tracks=False)}


@router.post("/animes/{anime_id}/sync-metadata")
async def sync_single_anime_metadata(
    anime_id: str,
    force: bool = Query(default=True),
    session: AsyncSession = Depends(get_session),
) -> dict:
    anime = (
        await session.execute(
            select(Anime)
            .where(Anime.id == anime_id)
            .options(
                selectinload(Anime.tracks).selectinload(Track.artist_links).selectinload(TrackArtist.artist),
                selectinload(Anime.tracks).selectinload(Track.audio_file),
            )
        )
    ).scalar_one_or_none()
    if not anime:
        raise HTTPException(status_code=404, detail="Аніме не знайдено")

    updated = await enrich_anime_metadata(session, anime, force=force)
    if updated:
        await session.commit()
        await session.refresh(anime)
        await radio_engine.on_catalog_changed(f"anime metadata synced {anime.id}")
    return {"ok": True, "updated": updated, "item": serialize_anime(anime)}


@router.post("/admin/animes/sync-metadata-missing")
async def sync_missing_anime_metadata(
    force: bool = Query(default=False),
    session: AsyncSession = Depends(get_session),
) -> dict:
    stmt = select(Anime).order_by(Anime.title.asc())
    if not force:
        stmt = stmt.where(
            or_(
                Anime.title_ja.is_(None),
                Anime.genres_json.is_(None),
                Anime.year.is_(None),
                Anime.studio.is_(None),
                Anime.has_franchise.is_(None),
            )
        )
    animes = list((await session.execute(stmt)).scalars().all())
    if not animes:
        return {"ok": True, "processed": 0, "updated": 0, "failed": 0}

    sem = asyncio.Semaphore(4)

    async def _fetch_one(a: Anime) -> tuple[Anime, dict[str, Any] | None]:
        async with sem:
            try:
                data = await fetch_anime_external_metadata(
                    title=a.title,
                    title_ua=a.title_ua,
                    mal_id=a.mal_id,
                    hikka_slug=a.hikka_slug,
                )
                return a, data
            except Exception as exc:
                logger.warning("Bulk anime metadata fetch failed for %s: %s", a.id, exc)
                return a, None

    fetched_pairs = await asyncio.gather(*(_fetch_one(a) for a in animes))

    existing_mal_ids = {
        int(mid)
        for mid in (await session.execute(select(Anime.mal_id).where(Anime.mal_id.is_not(None)))).scalars().all()
        if mid is not None
    }

    updated = 0
    failed = 0
    for anime, data in fetched_pairs:
        if data is None:
            failed += 1
            continue
        cand_mal = data.get("malId")
        allow_mal = False
        if anime.mal_id is None and cand_mal is not None and int(cand_mal) not in existing_mal_ids:
            allow_mal = True
            existing_mal_ids.add(int(cand_mal))
        if apply_anime_external_metadata(anime, data, force=force, allow_mal_id=allow_mal):
            updated += 1

    if updated > 0:
        await session.commit()
        await radio_engine.on_catalog_changed(f"bulk anime metadata synced ({updated})")

    return {"ok": True, "processed": len(animes), "updated": updated, "failed": failed}


@router.post("/admin/animes/delete-without-ost")
async def delete_animes_without_ost(
    payload: dict[str, Any] | None = None,
    session: AsyncSession = Depends(get_session),
) -> dict:
    """Bulk-delete animes that have zero tracks in DB (optionally scoped to provided animeIds)."""
    has_any_track = select(Track.id).where(Track.anime_id == Anime.id).exists()
    stmt = delete(Anime).where(~has_any_track)
    raw_ids = payload.get("animeIds") if isinstance(payload, dict) else None
    if isinstance(raw_ids, list):
        clean_ids = [str(x).strip() for x in raw_ids if str(x or "").strip()]
        if not clean_ids:
            return {"ok": True, "deleted": 0}
        stmt = stmt.where(Anime.id.in_(clean_ids))

    result = await session.execute(stmt)
    deleted_count = int(result.rowcount or 0)
    if deleted_count > 0:
        await session.commit()
        await radio_engine.on_catalog_changed(f"bulk deleted {deleted_count} animes without OST")
    return {"ok": True, "deleted": deleted_count}


@router.delete("/animes/{anime_id}")
async def delete_anime(
    anime_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    anime = await session.get(Anime, anime_id)
    if not anime:
        raise HTTPException(status_code=404, detail="Аніме не знайдено")
    await refund_tracks(session, select(Track.id).where(Track.anime_id == anime.id))
    await session.delete(anime)
    await session.commit()
    await radio_engine.notify_refunds(session)
    await radio_engine.on_catalog_changed(f"anime deleted {anime_id}")
    return {"ok": True}


# ── Tracks CRUD, file binding & YTM version switching ────────────────────────
@router.post("/animes/{anime_id}/tracks", status_code=201)
async def create_or_upsert_track(
    anime_id: str,
    body: TrackUpsertRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    track, created = await upsert_anime_track(
        session,
        anime_id=anime_id,
        title=body.title,
        primary_artist=body.artist,
        extra_artists=body.extraArtists,
        artist_ids=body.artistIds,
        track_type=body.type,
        type_number=body.typeNumber,
        episode=body.episode,
        part=body.part,
        part_label=body.partLabel,
        album=body.album,
        link_youtube_music=body.linkYoutubeMusic,
        link_spotify=body.linkSpotify,
        audio_file_id=body.audioFileId,
        unban_if_matched=True,
    )
    await session.commit()
    await radio_engine.on_catalog_changed(f"track {'created' if created else 'upserted'} {track.id}")
    return {"ok": True, "created": created, "item": serialize_track(track)}


@router.put("/tracks/{track_id}")
async def update_track(
    track_id: str,
    body: TrackUpsertRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    track = await load_track_with_relations(session, track_id)
    if not track:
        raise HTTPException(status_code=404, detail="Трек не знайдено")

    original_anime_id = track.anime_id
    artist_ids = {link.artist_id for link in track.artist_links}
    if body.animeId and body.animeId != track.anime_id:
        target_anime = await session.get(Anime, body.animeId)
        if not target_anime:
            raise HTTPException(status_code=404, detail="Обране аніме не знайдено")
        track.anime_id = target_anime.id

    norm = normalize_track_fields(
        track_type=body.type,
        type_number=body.typeNumber,
        episode=body.episode,
        part=body.part,
        part_label=body.partLabel,
        album=body.album,
        link_youtube_music=body.linkYoutubeMusic,
        link_spotify=body.linkSpotify,
    )
    track.title = body.title.strip()[:255]
    track.type = norm["type"]
    track.type_number = norm["type_number"]
    track.episode = norm["episode"]
    track.part = norm["part"]
    track.part_label = norm["part_label"]
    track.album = norm["album"]

    old_ytm_link = track.link_youtube_music
    track.link_youtube_music = norm["link_youtube_music"]
    track.link_spotify = norm["link_spotify"]

    if norm["link_youtube_music"] != old_ytm_link:
        new_vid = extract_video_id(norm["link_youtube_music"])
        if new_vid:
            track.ytm_video_id = new_vid
            track.ytm_status = "resolved"
        elif not norm["link_youtube_music"]:
            track.ytm_video_id = None
            track.ytm_status = "unsearched"

    artists = await resolve_artist_list(
        session,
        primary_artist=body.artist,
        extra_artists=body.extraArtists,
        artist_ids=body.artistIds,
    )
    await set_track_artists(session, track, artists)

    if "mood" in body.model_fields_set or "moodLocked" in body.model_fields_set:
        from backend.services.mood import normalize_mood

        if "mood" in body.model_fields_set:
            if body.mood is None or not str(body.mood).strip():
                track.mood = None
                track.mood_locked = False
            else:
                norm_mood = normalize_mood(body.mood)
                if norm_mood is None:
                    raise HTTPException(status_code=400, detail="Непідтримуване значення настрою треку")
                track.mood = norm_mood
                track.mood_locked = True if body.moodLocked is None else bool(body.moodLocked)
        elif body.moodLocked is not None:
            track.mood_locked = bool(body.moodLocked)

    await session.commit()
    reloaded = await load_track_with_relations(session, track.id)
    assert reloaded is not None
    artist_ids.update(link.artist_id for link in reloaded.artist_links)
    await radio_engine.on_catalog_changed(
        f"track updated {track.id}",
        track_ids=[track.id] if original_anime_id == track.anime_id else (),
        artist_ids=artist_ids,
    )
    return {"ok": True, "item": serialize_track(reloaded), "catalogVersion": radio_engine.catalog_version}


@router.delete("/tracks/{track_id}")
async def delete_track(
    track_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    track = await session.get(Track, track_id)
    if not track:
        raise HTTPException(status_code=404, detail="Трек не знайдено")
    await refund_tracks(session, [track.id])
    await session.delete(track)
    await session.commit()
    await radio_engine.notify_refunds(session)
    await radio_engine.on_catalog_changed(f"track deleted {track_id}")
    return {"ok": True}


@router.post("/tracks/{track_id}/ban")
async def ban_catalog_track(
    track_id: str,
    body: TrackBanRequest | None = None,
    session: AsyncSession = Depends(get_session),
) -> dict:
    reason = body.reason if body else None
    item = await ban_track_visible(session, track_id, reason=reason)
    await session.commit()
    await radio_engine.notify_refunds(session)
    await radio_engine.on_catalog_changed(f"track banned {track_id}")
    return {"ok": True, "item": item}


@router.delete("/tracks/{track_id}/ban")
async def unban_catalog_track(
    track_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    item = await unban_track_visible(session, track_id)
    await session.commit()
    await radio_engine.on_catalog_changed(f"track unbanned {track_id}")
    return {"ok": True, "item": item}


@router.post("/tracks/{track_id}/bind-file")
async def bind_file_to_track(
    track_id: str,
    body: TrackBindFileRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    track = await load_track_with_relations(session, track_id)
    if not track:
        raise HTTPException(status_code=404, detail="Трек не знайдено")

    af = await session.get(AudioFile, body.fileId)
    if not af or af.status != "library":
        raise HTTPException(status_code=404, detail="Аудіофайл у бібліотеці не знайдено")

    other = (
        await session.execute(
            select(Track).where(Track.audio_file_id == af.id, Track.id != track.id)
        )
    ).scalar_one_or_none()
    if other:
        raise HTTPException(status_code=409, detail="Цей файл уже прив'язано до іншого треку")

    track.audio_file_id = af.id
    track.duration = normalize_playable_duration(af.duration)
    await session.commit()

    reloaded = await load_track_with_relations(session, track.id)
    assert reloaded is not None
    await radio_engine.on_catalog_changed(f"file bound to track {track.id}")
    return {"ok": True, "item": serialize_track(reloaded)}


@router.delete("/tracks/{track_id}/bind-file")
async def unbind_file_from_track(
    track_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    track = await load_track_with_relations(session, track_id)
    if not track:
        raise HTTPException(status_code=404, detail="Трек не знайдено")
    track.audio_file_id = None
    await session.commit()

    reloaded = await load_track_with_relations(session, track.id)
    assert reloaded is not None
    await radio_engine.on_catalog_changed(f"file unbound from track {track.id}")
    return {"ok": True, "item": serialize_track(reloaded)}


@router.post("/tracks/{track_id}/ytm-version")
async def replace_track_ytm_version(
    track_id: str,
    body: TrackYtmVersionRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    """Admin-only: replace YouTube Music version and/or fix track title/artists, updating live air if playing."""
    raw_version = (body.videoId or body.url or "").strip()
    raw_clip = (body.clipVideoId or body.clipUrl or "").strip()
    has_clip_update = bool(raw_clip or body.clearClip)
    has_title_update = body.title is not None and bool(body.title.strip())
    has_artist_update = body.artist is not None

    if not raw_version and not has_clip_update and not has_title_update and not has_artist_update:
        raise HTTPException(
            status_code=400,
            detail="Вкажіть коректний YouTube / YouTube Music ID, посилання на кліп або нові метадані треку",
        )

    if raw_version or raw_clip:
        if not await session.scalar(select(Track.id).where(Track.id == track_id)):
            raise HTTPException(status_code=404, detail="Трек не знайдено")
        # Release the DB connection during network I/O. Preview and save can share the same stream.
        await session.rollback()

    version_changed = bool(raw_version)
    if raw_version:
        vid = extract_video_id(raw_version)
        if not vid:
            raise HTTPException(status_code=400, detail="Вкажіть коректний YouTube / YouTube Music ID або посилання")

        stream = await ytm_service.extract_stream_info(vid)
        if not stream:
            raise HTTPException(
                status_code=422,
                detail="Не вдалося отримати аудіопотік для цієї версії на YouTube. Оберіть інший варіант.",
            )

    if raw_clip and not body.clearClip:
        clip_vid = extract_video_id(raw_clip)
        if not clip_vid:
            raise HTTPException(status_code=400, detail="Вкажіть коректний YouTube ID або посилання на кліп")
        if not await ytm_service.extract_video_stream_info(clip_vid):
            raise HTTPException(
                status_code=422,
                detail="Не вдалося отримати відеопотік для обраного кліпу на YouTube. Оберіть інший варіант.",
            )

    track = await load_track_with_relations(session, track_id)
    if not track:
        raise HTTPException(status_code=404, detail="Трек не знайдено")
    if raw_version:
        set_track_recording(track, vid, stream)

    clip_changed = False
    if body.clearClip:
        if track.ytm_clip_video_id is not None:
            ytm_service.invalidate_stream(track.ytm_clip_video_id)
            track.ytm_clip_video_id = None
            clip_changed = True
    elif raw_clip:
        if track.ytm_clip_video_id != clip_vid:
            old_clip = track.ytm_clip_video_id
            if old_clip and old_clip != track.ytm_video_id:
                ytm_service.invalidate_stream(old_clip)
            track.ytm_clip_video_id = clip_vid
            clip_changed = True

    meta_changed = False
    if has_title_update and body.title is not None:
        new_title = body.title.strip()[:255]
        if new_title != track.title:
            track.title = new_title
            meta_changed = True

    artist_ids = set()
    if has_artist_update:
        artist_ids = await replace_track_artists(session, track, body.artist)
        meta_changed = True

    await session.commit()

    reloaded = await load_track_with_relations(session, track.id)
    assert reloaded is not None
    if version_changed and not track.audio_file_id:
        await radio_engine.hot_swap_track_version(track.id, artist_ids=artist_ids)
    elif version_changed or meta_changed or clip_changed:
        await radio_engine.on_catalog_changed(
            f"track metadata/clip updated {track.id}", track_ids=[track.id], artist_ids=artist_ids
        )
    logger.info(
        "Admin updated track %s (version=%s, clip=%s, meta=%s)",
        track.id,
        track.ytm_video_id if version_changed else "unchanged",
        track.ytm_clip_video_id if clip_changed else "unchanged",
        meta_changed,
    )
    return {"ok": True, "item": serialize_track(reloaded), "catalogVersion": radio_engine.catalog_version}


@router.delete("/tracks/{track_id}/ytm-version")
async def clear_track_ytm_version(
    track_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    """Reset track YTM mapping back to auto-search."""
    track = await load_track_with_relations(session, track_id)
    if not track:
        raise HTTPException(status_code=404, detail="Трек не знайдено")
    if track.ytm_video_id:
        ytm_service.invalidate_stream(track.ytm_video_id)
    track.ytm_video_id = None
    track.link_youtube_music = None
    track.ytm_status = "unsearched"
    await session.commit()

    reloaded = await load_track_with_relations(session, track.id)
    assert reloaded is not None
    await radio_engine.on_catalog_changed(f"ytm version reset {track.id}", track_ids=[track.id])
    return {"ok": True, "item": serialize_track(reloaded)}


# ── Artists CRUD ──────────────────────────────────────────────────────────────
@router.get("/artists")
async def list_artists(session: AsyncSession = Depends(get_session)) -> dict:
    artists = (
        await session.execute(
            select(Artist).options(selectinload(Artist.track_links)).order_by(Artist.name.asc())
        )
    ).scalars().all()
    return {
        "items": [
            serialize_artist(a, track_ids=[lnk.track_id for lnk in a.track_links])
            for a in artists
        ]
    }


@router.post("/artists", status_code=201)
async def create_artist(
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict:
    content_type = request.headers.get("content-type", "")
    name = ""
    alias: str | None = None
    photo: str | None = None

    if "multipart/form-data" in content_type:
        form = await request.form()
        name = str(form.get("name") or "").strip()
        alias = clean_optional_str(str(form.get("alias") or ""), 200)
        upload = form.get("photoFile") or form.get("file")
        if isinstance(upload, UploadFile) and upload.filename:
            photo = await save_uploaded_image(session, upload)
        else:
            raw_photo = str(form.get("photo") or "").strip()
            if raw_photo:
                photo = raw_photo if raw_photo.startswith("/media/") else validate_optional_url(raw_photo, 1000)
    else:
        data = await request.json()
        name = str(data.get("name") or "").strip()
        alias = clean_optional_str(data.get("alias"), 200)
        raw_photo = str(data.get("photo") or "").strip()
        if raw_photo:
            photo = raw_photo if raw_photo.startswith("/media/") else validate_optional_url(raw_photo, 1000)

    if not name:
        raise HTTPException(status_code=400, detail="Ім'я виконавця обов'язкове")

    artist, created = await get_or_create_artist(
        session, name, alias=alias, photo=photo, match_alias=True
    )
    await session.commit()
    if created:
        await radio_engine.on_catalog_changed(f"artist created {artist.id}")
    return {"ok": True, "created": created, "item": serialize_artist(artist)}


@router.put("/artists/{artist_id}")
async def update_artist(
    artist_id: str,
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict:
    artist = await session.get(Artist, artist_id)
    if not artist:
        raise HTTPException(status_code=404, detail="Виконавця не знайдено")

    content_type = request.headers.get("content-type", "")
    photo_update: Any = ...
    banner_update: Any = ...
    if "multipart/form-data" in content_type:
        form = await request.form()
        name = str(form.get("name") or "").strip()
        alias = clean_optional_str(str(form.get("alias") or ""), 200)
        upload = form.get("photoFile") or form.get("file")
        if isinstance(upload, UploadFile) and upload.filename:
            photo_update = await save_uploaded_image(session, upload)
        elif "photo" in form:
            photo_update = _parse_image_ref(form.get("photo"))

        banner_up = form.get("bannerFile")
        if isinstance(banner_up, UploadFile) and banner_up.filename:
            banner_update = await save_uploaded_image(session, banner_up)
        elif "banner" in form:
            banner_update = _parse_image_ref(form.get("banner"))

        extra_fields: dict[str, Any] = {
            k: form.get(k)
            for k in ("bio", "subscribers", "linkYoutubeMusic", "linkSpotify")
            if k in form
        }
    else:
        data = await request.json()
        name = str(data.get("name") or "").strip()
        alias = clean_optional_str(data.get("alias"), 200)
        if "photo" in data:
            photo_update = _parse_image_ref(data.get("photo"))
        if "banner" in data:
            banner_update = _parse_image_ref(data.get("banner"))
        extra_fields = data

    if not name:
        raise HTTPException(status_code=400, detail="Ім'я виконавця обов'язкове")

    new_norm = normalize_name(name)
    collision = (
        await session.execute(
            select(Artist.id).where(Artist.name_normalized == new_norm, Artist.id != artist.id)
        )
    ).scalar_one_or_none()
    if collision:
        raise HTTPException(status_code=409, detail="Виконавець із таким ім'ям уже існує")

    artist.name = name[:200]
    artist.name_normalized = new_norm[:200]
    artist.alias = alias
    if photo_update is not ...:
        artist.photo = photo_update
    if banner_update is not ...:
        artist.banner = banner_update
    if "bio" in extra_fields:
        artist.bio = clean_optional_str(extra_fields.get("bio"), 3000)
    if "subscribers" in extra_fields:
        artist.subscribers = clean_optional_str(extra_fields.get("subscribers"), 40)
    if "linkYoutubeMusic" in extra_fields:
        new_ytm_link = validate_optional_url(extra_fields.get("linkYoutubeMusic"), 500)
        artist.link_youtube_music = new_ytm_link
        extracted_cid = extract_ytm_channel_id(new_ytm_link)
        if extracted_cid:
            artist.ytm_channel_id = extracted_cid
        elif not new_ytm_link:
            artist.ytm_channel_id = None
    if "linkSpotify" in extra_fields:
        artist.link_spotify = validate_optional_url(extra_fields.get("linkSpotify"), 500)

    await session.commit()
    await radio_engine.on_catalog_changed(f"artist updated {artist.id}", artist_ids={artist.id})
    return {"ok": True, "item": serialize_artist(artist)}


@router.get("/admin/ytm/search-artists")
async def search_ytm_artists(
    q: str = Query(min_length=1, max_length=200),
    limit: int = Query(default=10, ge=1, le=20),
) -> dict:
    items = await ytm_service.search_artists(q.strip(), limit=limit)
    return {"items": items}


@router.get("/artists/{artist_id}/ytm-candidates")
async def get_artist_ytm_candidates(
    artist_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    artist = (
        await session.execute(
            select(Artist)
            .where(Artist.id == artist_id)
            .options(selectinload(Artist.track_links).selectinload(TrackArtist.track))
        )
    ).scalar_one_or_none()
    if not artist:
        raise HTTPException(status_code=404, detail="Виконавця не знайдено")

    artist_name = artist.name
    artist_alias = artist.alias
    current_channel_id = artist.ytm_channel_id or extract_ytm_channel_id(artist.link_youtube_music)

    # Prefer non-banned tracks with verified YTM video IDs
    linked_tracks = [lnk.track for lnk in artist.track_links if lnk.track is not None and lnk.track.ytm_video_id]
    linked_tracks.sort(key=lambda tr: (bool(tr.is_banned), tr.ytm_status != "found"))
    video_ids = [tr.ytm_video_id for tr in linked_tracks[:6] if tr.ytm_video_id]

    await session.rollback()

    from_tracks_res, search_res = await asyncio.gather(
        ytm_service.detect_artist_channels_from_tracks(
            video_ids,
            expected_name=artist_name,
            expected_alias=artist_alias,
        )
        if video_ids
        else asyncio.sleep(0, result=[]),
        ytm_service.search_artists(artist_name, limit=8),
        return_exceptions=True,
    )

    from_tracks = from_tracks_res if isinstance(from_tracks_res, list) else []
    search_items = search_res if isinstance(search_res, list) else []

    merged: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for item in (*from_tracks, *search_items):
        cid = str(item.get("channelId") or "").strip()
        if not cid or cid in seen_ids:
            continue
        seen_ids.add(cid)
        merged.append(item)

    return {"items": merged, "currentChannelId": current_channel_id}


@router.post("/artists/{artist_id}/ytm-source")
async def replace_artist_ytm_source(
    artist_id: str,
    body: ArtistYtmSourceRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    raw = (body.channelId or body.url or "").strip()
    if not raw:
        raise HTTPException(
            status_code=400,
            detail="Вкажіть посилання на канал YouTube / YouTube Music, @handle або Channel ID (UC...)",
        )

    artist = await session.get(Artist, artist_id)
    if not artist:
        raise HTTPException(status_code=404, detail="Виконавця не знайдено")
    artist_name = artist.name
    artist_alias = artist.alias
    await session.rollback()

    channel_id = await ytm_service.resolve_artist_channel_id(raw)
    if not channel_id:
        raise HTTPException(
            status_code=400,
            detail="Не вдалося розпізнати канал. Вкажіть URL виду music.youtube.com/channel/UC..., youtube.com/@handle або Channel ID.",
        )

    fetched = await fetch_artist_external_metadata(
        artist_name,
        alias=artist_alias,
        ytm_channel_id=channel_id,
        include_hikka=body.includeHikka,
    )
    if not fetched.get("ytmFound"):
        raise HTTPException(
            status_code=422,
            detail="Не вдалося отримати дані виконавця з YouTube Music за цим посиланням. Оберіть інший варіант.",
        )

    artist = (
        await session.execute(
            select(Artist).where(Artist.id == artist_id).options(selectinload(Artist.track_links))
        )
    ).scalar_one_or_none()
    if not artist:
        raise HTTPException(status_code=404, detail="Виконавця не знайдено")

    track_ids = [lnk.track_id for lnk in artist.track_links]
    updated = apply_artist_external_metadata(
        artist,
        fetched,
        force=True,
        replace_source=True,
        overwrite_manual_media=body.overwriteManualMedia,
    )
    await session.commit()
    await radio_engine.on_catalog_changed(
        f"artist ytm source replaced {artist.id}",
        artist_ids={artist.id},
    )
    logger.info("Admin replaced artist %s YTM source -> %s", artist.id, artist.ytm_channel_id)
    return {
        "ok": True,
        "updated": updated,
        "item": serialize_artist(artist, track_ids=track_ids),
        "catalogVersion": radio_engine.catalog_version,
    }


@router.post("/artists/{artist_id}/sync-metadata")
async def sync_single_artist_metadata(
    artist_id: str,
    force: bool = Query(default=True),
    session: AsyncSession = Depends(get_session),
) -> dict:
    artist = (
        await session.execute(
            select(Artist).where(Artist.id == artist_id).options(selectinload(Artist.track_links))
        )
    ).scalar_one_or_none()
    if not artist:
        raise HTTPException(status_code=404, detail="Виконавця не знайдено")

    track_ids = [lnk.track_id for lnk in artist.track_links]
    updated = await enrich_artist_metadata(session, artist, force=force)
    if updated:
        await session.commit()
        await radio_engine.on_catalog_changed(f"artist metadata synced {artist.id}", artist_ids={artist.id})
    return {
        "ok": True,
        "updated": updated,
        "item": serialize_artist(artist, track_ids=track_ids),
    }


@router.post("/admin/artists/sync-metadata-missing")
async def sync_missing_artist_metadata(
    force: bool = Query(default=False),
    session: AsyncSession = Depends(get_session),
) -> dict:
    stmt = select(Artist).order_by(Artist.name.asc())
    if not force:
        stmt = stmt.where(
            or_(
                Artist.photo.is_(None),
                Artist.banner.is_(None),
                Artist.bio.is_(None),
            )
        )
    artists = list((await session.execute(stmt)).scalars().all())
    if not artists:
        return {"ok": True, "processed": 0, "updated": 0, "failed": 0}

    sem = asyncio.Semaphore(3)

    async def _fetch_one(art: Artist) -> tuple[Artist, dict[str, Any] | None]:
        async with sem:
            try:
                cid = art.ytm_channel_id or extract_ytm_channel_id(art.link_youtube_music)
                kwargs: dict[str, Any] = {"alias": art.alias}
                if cid:
                    kwargs["ytm_channel_id"] = cid
                data = await fetch_artist_external_metadata(art.name, **kwargs)
                return art, data
            except Exception as exc:
                logger.warning("Bulk artist metadata fetch failed for %s: %s", art.id, exc)
                return art, None

    fetched_pairs = await asyncio.gather(*(_fetch_one(a) for a in artists))

    updated = 0
    failed = 0
    for artist, data in fetched_pairs:
        if data is None:
            failed += 1
            continue
        if apply_artist_external_metadata(artist, data, force=force):
            updated += 1

    if updated > 0:
        await session.commit()
        await radio_engine.on_catalog_changed(f"bulk artist metadata synced ({updated})")

    return {"ok": True, "processed": len(artists), "updated": updated, "failed": failed}


@router.delete("/artists/{artist_id}")
async def delete_artist(
    artist_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    artist = await session.get(Artist, artist_id)
    if not artist:
        raise HTTPException(status_code=404, detail="Виконавця не знайдено")

    # Remove artist from all tracks (preserving remaining artists)
    await session.execute(delete(TrackArtist).where(TrackArtist.artist_id == artist_id))
    await refund_tracks(session, select(Track.id).join(ArtistRelease, Track.release_id == ArtistRelease.id).where(ArtistRelease.artist_id == artist.id))
    await session.delete(artist)
    await session.commit()
    await radio_engine.notify_refunds(session)
    await radio_engine.on_catalog_changed(f"artist deleted {artist_id}")
    return {"ok": True}


@router.post("/artists/{artist_id}/link-track")
async def link_artist_to_track(
    artist_id: str,
    body: ArtistLinkTrackRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    artist = await session.get(Artist, artist_id)
    if not artist:
        raise HTTPException(status_code=404, detail="Виконавця не знайдено")

    track = await load_track_with_relations(session, body.trackId)
    if not track:
        raise HTTPException(status_code=404, detail="Трек не знайдено")

    if any(lnk.artist_id == artist_id for lnk in track.artist_links):
        return {"ok": True, "alreadyLinked": True, "item": serialize_track(track)}

    next_pos = max((lnk.position for lnk in track.artist_links), default=-1) + 1
    session.add(TrackArtist(track_id=track.id, artist_id=artist.id, position=next_pos))
    await session.commit()

    reloaded = await load_track_with_relations(session, track.id)
    assert reloaded is not None
    await radio_engine.on_catalog_changed(f"artist {artist.id} linked to track {track.id}")
    return {"ok": True, "alreadyLinked": False, "item": serialize_track(reloaded)}


# ── Artist Releases (Singles & Albums) ───────────────────────────────────────
_VALID_RELEASE_TYPES = {"single", "album", "ep"}


@router.get("/admin/ytm/search-songs")
async def search_ytm_songs_for_release(
    q: str = Query(min_length=1, max_length=200),
    limit: int = Query(default=10, ge=1, le=20),
) -> dict:
    items = await ytm_service.search_songs(q.strip(), limit=limit)
    return {"items": items}


@router.get("/artists/{artist_id}/ytm-discography")
async def get_artist_ytm_discography(
    artist_id: str,
    q: str | None = Query(default=None, max_length=200),
    session: AsyncSession = Depends(get_session),
) -> dict:
    artist = await session.get(Artist, artist_id)
    if not artist:
        raise HTTPException(status_code=404, detail="Виконавця не знайдено")

    custom_q = (q or "").strip()
    channel_id = None if custom_q else (artist.ytm_channel_id or extract_ytm_channel_id(artist.link_youtube_music))

    data = await ytm_service.get_artist_discography(
        channel_id=channel_id,
        name=custom_q or artist.name,
        alias=None if custom_q else artist.alias,
    )

    if data.get("channelId") and not custom_q and not artist.ytm_channel_id:
        artist.ytm_channel_id = str(data["channelId"])[:64]
        if not artist.link_youtube_music:
            artist.link_youtube_music = f"https://music.youtube.com/channel/{artist.ytm_channel_id}"
        await session.commit()

    existing_bids = set(
        (
            await session.execute(
                select(ArtistRelease.ytm_browse_id).where(
                    ArtistRelease.artist_id == artist.id,
                    ArtistRelease.ytm_browse_id.is_not(None),
                )
            )
        ).scalars().all()
    )
    for bucket in ("albums", "singles"):
        for item in data.get(bucket) or []:
            item["alreadyAdded"] = bool(item.get("browseId") and item["browseId"] in existing_bids)

    return data


@router.post("/artists/{artist_id}/releases", status_code=201)
async def create_artist_release(
    artist_id: str,
    body: ArtistReleaseCreateRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    artist = await session.get(Artist, artist_id)
    if not artist:
        raise HTTPException(status_code=404, detail="Виконавця не знайдено")

    cleaned_title = body.title.strip()[:255]
    if not cleaned_title:
        raise HTTPException(status_code=400, detail="Назва релізу обов'язкова")

    rel_type = body.releaseType.strip().lower()
    if rel_type not in _VALID_RELEASE_TYPES:
        rel_type = "single"

    cover = validate_optional_url(body.cover, 1000) if body.cover else None
    release = ArtistRelease(
        artist_id=artist.id,
        title=cleaned_title,
        release_type=rel_type,
        year=body.year,
        cover=cover,
        ytm_browse_id=clean_optional_str(body.ytmBrowseId, 64),
    )
    session.add(release)
    await session.flush()

    if not body.tracks:
        raise HTTPException(status_code=400, detail="Додайте хоча б один трек до релізу")

    for idx, tr_in in enumerate(body.tracks, start=1):
        await create_release_track(
            session,
            release=release,
            primary_artist=artist,
            title=tr_in.title,
            track_number=tr_in.trackNumber or idx,
            duration=tr_in.duration,
            link_youtube_music=tr_in.linkYoutubeMusic,
            link_spotify=tr_in.linkSpotify,
            ytm_video_id=tr_in.ytmVideoId,
            audio_file_id=tr_in.audioFileId,
            extra_artists=tr_in.extraArtists,
        )

    await session.commit()
    loaded = await load_release_with_relations(session, release.id)
    assert loaded is not None
    await radio_engine.on_catalog_changed(f"release created {release.id}")
    return {"ok": True, "item": serialize_artist_release(loaded)}


@router.put("/releases/{release_id}")
async def update_artist_release(
    release_id: str,
    body: ArtistReleaseUpdateRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    release = await load_release_with_relations(session, release_id)
    if not release:
        raise HTTPException(status_code=404, detail="Реліз не знайдено")

    cleaned_title = body.title.strip()[:255]
    if not cleaned_title:
        raise HTTPException(status_code=400, detail="Назва релізу обов'язкова")

    rel_type = body.releaseType.strip().lower()
    if rel_type not in _VALID_RELEASE_TYPES:
        rel_type = release.release_type

    release.title = cleaned_title
    release.release_type = rel_type
    release.year = body.year
    if body.cover is not None:
        release.cover = validate_optional_url(body.cover, 1000) if body.cover.strip() else None

    for tr in release.tracks or []:
        tr.album = cleaned_title[:200]

    await session.commit()
    loaded = await load_release_with_relations(session, release.id)
    assert loaded is not None
    await radio_engine.on_catalog_changed(f"release updated {release.id}")
    return {"ok": True, "item": serialize_artist_release(loaded)}


@router.post("/releases/{release_id}/tracks", status_code=201)
async def add_track_to_release(
    release_id: str,
    body: ReleaseTrackInput,
    session: AsyncSession = Depends(get_session),
) -> dict:
    release = await load_release_with_relations(session, release_id)
    if not release or not release.artist:
        raise HTTPException(status_code=404, detail="Реліз не знайдено")

    next_num = max((t.track_number or 0 for t in (release.tracks or [])), default=0) + 1
    track = await create_release_track(
        session,
        release=release,
        primary_artist=release.artist,
        title=body.title,
        track_number=body.trackNumber or next_num,
        duration=body.duration,
        link_youtube_music=body.linkYoutubeMusic,
        link_spotify=body.linkSpotify,
        ytm_video_id=body.ytmVideoId,
        audio_file_id=body.audioFileId,
        extra_artists=body.extraArtists,
    )
    await session.commit()
    loaded = await load_track_with_relations(session, track.id)
    assert loaded is not None
    await radio_engine.on_catalog_changed(f"release track added {track.id}")
    return {"ok": True, "item": serialize_track(loaded)}


@router.delete("/releases/{release_id}")
async def delete_artist_release(
    release_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    release = await session.get(ArtistRelease, release_id)
    if not release:
        raise HTTPException(status_code=404, detail="Реліз не знайдено")
    await refund_tracks(session, select(Track.id).where(Track.release_id == release.id))
    await session.delete(release)
    await session.commit()
    await radio_engine.notify_refunds(session)
    await radio_engine.on_catalog_changed(f"release deleted {release_id}")
    return {"ok": True}


# ── Files & Unbound ───────────────────────────────────────────────────────────
@router.get("/files/unbound")
async def list_unbound(session: AsyncSession = Depends(get_session)) -> dict:
    return await get_unbound_overview(session)


@router.post("/files", status_code=201)
async def upload_library_file(
    file: UploadFile = File(...),
    session: AsyncSession = Depends(get_session),
) -> dict:
    af = await save_uploaded_audio(session, file, status="library")
    await session.commit()
    return {"ok": True, "item": serialize_audio_file(af)}


@router.post("/files/{file_id}/rename")
async def admin_rename_file(
    file_id: str,
    body: FileRenameRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    af = await rename_audio_file(session, file_id, body.newName)
    await session.commit()
    await radio_engine.on_catalog_changed(f"file renamed {file_id}")
    return {"ok": True, "item": serialize_audio_file(af)}


@router.delete("/files/{file_id}")
async def admin_delete_file(
    file_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    af = await session.get(AudioFile, file_id)
    if not af:
        raise HTTPException(status_code=404, detail="Файл не знайдено")

    bound_track = (
        await session.execute(select(Track.id).where(Track.audio_file_id == file_id))
    ).scalar_one_or_none()
    if bound_track:
        raise HTTPException(
            status_code=409,
            detail="Неможливо видалити файл, прив'язаний до треку. Спочатку відв'яжіть його.",
        )

    await delete_audio_file_record(session, af)
    await session.commit()
    return {"ok": True}


# ── Admin broadcast utility ───────────────────────────────────────────────────
@router.post("/admin/radio/skip")
async def admin_skip_track() -> dict:
    if radio_engine.broadcast_paused:
        raise HTTPException(status_code=409, detail="Етер зупинено. Спочатку запустіть етер.")
    await radio_engine.play_next()
    return {"ok": True}


@router.post("/admin/radio/pause")
async def admin_pause_broadcast() -> dict:
    paused = await radio_engine.pause_broadcast()
    return {"ok": True, "broadcastPaused": paused}


@router.post("/admin/radio/resume")
async def admin_resume_broadcast() -> dict:
    paused = await radio_engine.resume_broadcast()
    return {"ok": True, "broadcastPaused": paused}


@router.put("/admin/radio/active-playlist")
async def admin_set_active_playlist(body: ActivePlaylistRequest) -> dict:
    from backend.services.radio import RadioError

    try:
        active = await radio_engine.set_active_playlist(body.playlistId, mode=body.mode)
    except RadioError as err:
        raise HTTPException(status_code=400, detail=err.message)
    return {"ok": True, "activePlaylist": active}


@router.get("/admin/radio/cooldowns")
async def admin_get_cooldowns() -> dict:
    return await radio_engine.get_cooldowns_overview()


@router.put("/admin/radio/cooldown-settings")
async def admin_update_cooldown_settings(body: CooldownSettingsRequest) -> dict:
    await radio_engine.set_cooldown_settings(
        cooldown_seconds=body.cooldownSeconds,
        anime_cooldown_seconds=body.animeCooldownSeconds,
    )
    return {"ok": True, **(await radio_engine.get_cooldowns_overview())}


@router.put("/admin/settings/beta-blossom")
async def admin_set_beta_blossom(body: BetaBlossomRequest) -> dict:
    enabled = await radio_engine.set_beta_free_blossom(body.enabled)
    return {"ok": True, "betaFreeBlossom": enabled}


@router.put("/admin/settings/holiday-timer")
async def admin_set_holiday_timer(body: HolidayTimerStyleRequest) -> dict:
    fields = body.model_fields_set
    kwargs: dict = {}
    if "enabled" in fields and body.enabled is not None:
        kwargs["enabled"] = body.enabled
    if "style" in fields and body.style is not None:
        kwargs["style"] = body.style
    if "preset" in fields and body.preset is not None:
        kwargs["preset"] = body.preset
    if "targetAt" in fields:
        kwargs["target_at"] = body.targetAt
    if "targetLabel" in fields:
        kwargs["target_label"] = body.targetLabel
    if "celebrationText" in fields:
        kwargs["celebration_text"] = body.celebrationText
    if "autoSchedule" in fields and body.autoSchedule is not None:
        kwargs["auto_schedule"] = body.autoSchedule
    if "autoLeadDays" in fields and body.autoLeadDays is not None:
        kwargs["auto_lead_days"] = body.autoLeadDays
    if "autoPresets" in fields and body.autoPresets is not None:
        kwargs["auto_presets"] = body.autoPresets
    cfg = await radio_engine.update_holiday_timer_config(**kwargs)
    return {"ok": True, "holidayTimerStyle": cfg["style"], "holidayTimer": cfg}


@router.get("/admin/night-mode")
async def admin_get_night_mode() -> dict:
    return {"ok": True, "nightMode": radio_engine.get_night_mode_state()}


@router.put("/admin/night-mode")
async def admin_update_night_mode(body: NightModeSettingsRequest) -> dict:
    state = await radio_engine.set_night_mode_settings(
        enabled=body.enabled,
        start_hour=body.startHour,
        end_hour=body.endHour,
        transition_minutes=body.transitionMinutes,
        policy=body.policy,
        timezone_name=body.timezone,
    )
    return {"ok": True, "nightMode": state}


@router.get("/admin/smart-mix")
async def admin_get_smart_mix() -> dict:
    return {"ok": True, "smartMix": radio_engine.get_smart_mix_config()}


@router.put("/admin/smart-mix")
async def admin_update_smart_mix(body: SmartMixSettingsRequest) -> dict:
    cfg = await radio_engine.set_smart_mix_settings(
        mode=body.mode,
        exploration=body.exploration,
        show_reason=body.showReason,
    )
    return {"ok": True, "smartMix": cfg}


@router.get("/admin/voteskip")
async def admin_get_voteskip() -> dict:
    return {"ok": True, "voteSkip": radio_engine.get_voteskip_config()}


@router.put("/admin/voteskip")
async def admin_update_voteskip(body: VoteSkipSettingsRequest) -> dict:
    cfg = await radio_engine.set_voteskip_settings(
        enabled=body.enabled,
        ratio=body.ratio,
        min_age_sec=body.minAgeSec,
        cooldown_sec=body.cooldownSec,
        allow_solo=body.allowSolo,
        solo_cooldown_sec=body.soloCooldownSec,
        solo_max_per_hour=body.soloMaxPerHour,
    )
    return {"ok": True, "voteSkip": cfg}


@router.get("/admin/mood/status")
async def admin_get_mood_status(session: AsyncSession = Depends(get_session)) -> dict:
    from backend.services.mood import mood_batch_runner

    return {"ok": True, **(await mood_batch_runner.get_status(session))}


@router.post("/admin/mood/analyze-batch")
async def admin_start_mood_batch(body: MoodAnalyzeBatchRequest) -> dict:
    from backend.db.database import async_session_factory
    from backend.services.mood import mood_batch_runner

    async def _on_done() -> None:
        await radio_engine.on_catalog_changed("mood batch analysis completed")

    try:
        res = await mood_batch_runner.start(
            async_session_factory,
            force=body.force,
            limit=body.limit,
            on_finished=_on_done,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"ok": True, **res}


@router.post("/admin/mood/analyze-stop")
async def admin_stop_mood_batch() -> dict:
    from backend.services.mood import mood_batch_runner

    stopped = mood_batch_runner.request_stop()
    return {"ok": True, "stopRequested": stopped}


@router.post("/tracks/{track_id}/analyze-mood")
async def admin_analyze_single_track_mood(
    track_id: str,
    force: bool = True,
    session: AsyncSession = Depends(get_session),
) -> dict:
    from backend.services.mood import analyze_track_mood

    track = await load_track_with_relations(session, track_id)
    if not track:
        raise HTTPException(status_code=404, detail="Трек не знайдено")

    res = await analyze_track_mood(session, track, force=force)
    if res is None:
        raise HTTPException(
            status_code=422,
            detail="Не вдалося проаналізувати аудіо цього треку (немає доступного джерела або ffmpeg)",
        )
    await session.commit()
    reloaded = await load_track_with_relations(session, track.id)
    assert reloaded is not None
    await radio_engine.on_catalog_changed(f"track mood analyzed {track.id}")
    return {"ok": True, **res, "item": serialize_track(reloaded)}


@router.put("/admin/radio/cooldowns/{track_id}")
async def admin_update_track_cooldown(track_id: str, body: TrackCooldownRequest) -> dict:
    await radio_engine.set_track_cooldown(track_id, body.remainingSeconds)
    return {"ok": True, **(await radio_engine.get_cooldowns_overview())}


@router.delete("/admin/radio/cooldowns/{track_id}")
async def admin_clear_track_cooldown(track_id: str) -> dict:
    await radio_engine.set_track_cooldown(track_id, 0)
    return {"ok": True, **(await radio_engine.get_cooldowns_overview())}


@router.delete("/admin/radio/cooldowns")
async def admin_clear_all_cooldowns() -> dict:
    cleared = await radio_engine.clear_all_cooldowns()
    return {"ok": True, "cleared": cleared, **(await radio_engine.get_cooldowns_overview())}


@router.put("/admin/radio/anime-cooldowns/{anime_id}")
async def admin_update_anime_cooldown(anime_id: str, body: TrackCooldownRequest) -> dict:
    await radio_engine.set_anime_cooldown(anime_id, body.remainingSeconds)
    return {"ok": True, **(await radio_engine.get_cooldowns_overview())}


@router.delete("/admin/radio/anime-cooldowns/{anime_id}")
async def admin_clear_anime_cooldown(anime_id: str) -> dict:
    await radio_engine.set_anime_cooldown(anime_id, 0)
    return {"ok": True, **(await radio_engine.get_cooldowns_overview())}


@router.delete("/admin/radio/anime-cooldowns")
async def admin_clear_all_anime_cooldowns() -> dict:
    cleared = await radio_engine.clear_all_anime_cooldowns()
    return {"ok": True, "cleared": cleared, **(await radio_engine.get_cooldowns_overview())}


@router.delete("/admin/chat/messages/{message_id}")
async def admin_delete_chat_message(message_id: str) -> dict:
    from backend.services.radio import RadioError

    try:
        await radio_engine.delete_chat_message(message_id=message_id, is_admin=True)
    except RadioError as err:
        raise HTTPException(status_code=404, detail=err.message)
    return {"ok": True, "id": message_id}


@router.delete("/admin/stats")
async def admin_reset_stats() -> dict:
    deleted = await radio_engine.reset_statistics()
    return {"ok": True, **deleted}


# ── Achievements Forge (/admin -> Досягнення) ────────────────────────────────


@router.get("/admin/achievements")
async def admin_list_achievements(session: AsyncSession = Depends(get_session)) -> dict:
    items = await list_achievement_definitions(session)
    return {
        "items": items,
        "metrics": METRIC_REGISTRY,
        "customHandlers": CUSTOM_HANDLERS,
    }


@router.post("/admin/achievements", status_code=201)
async def admin_create_achievement(
    body: AchievementDefinitionUpsertRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    item = await create_achievement_definition(session, body.model_dump())
    await session.commit()
    return {"ok": True, "item": item}


@router.put("/admin/achievements/{achievement_id}")
async def admin_update_achievement(
    achievement_id: str,
    body: AchievementDefinitionUpsertRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    item = await update_achievement_definition(session, achievement_id, body.model_dump())
    await session.commit()
    return {"ok": True, "item": item}


@router.delete("/admin/achievements/{achievement_id}")
async def admin_delete_achievement(
    achievement_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    await delete_achievement_definition(session, achievement_id)
    await session.commit()
    return {"ok": True, "id": achievement_id}


@router.post("/admin/achievements/upload-svg")
async def admin_upload_achievement_svg(
    file: UploadFile = File(...),
    session: AsyncSession = Depends(get_session),
) -> dict:
    url = await save_uploaded_achievement_svg(session, file)
    await session.commit()
    return {"ok": True, "icon": url}


@router.post("/admin/achievements/{achievement_id}/grant")
async def admin_grant_achievement(
    achievement_id: str,
    body: AchievementManualGrantRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    res = await grant_manual_achievement(
        session,
        user_id=body.userId,
        achievement_id=achievement_id,
        tier=body.tier,
    )
    await session.commit()
    if res.get("petalsAwarded", 0) > 0:
        await radio_engine.send_to_user(body.userId, {"type": "rewards_changed"})
    return {"ok": True, **res}


@router.get("/admin/levels-config")
async def admin_get_levels_config() -> dict:
    return {
        "ok": True,
        "config": load_levels_config(),
        "xpWeights": XP_WEIGHTS,
    }


@router.put("/admin/levels-config")
async def admin_update_levels_config(body: LevelsConfigRequest) -> dict:
    saved = save_levels_config(
        body.maxLevel,
        [{"minLevel": item.minLevel, "title": item.title} for item in body.titles],
    )
    return {
        "ok": True,
        "config": saved,
        "xpWeights": XP_WEIGHTS,
    }


@router.get("/admin/logs")
async def admin_get_logs(
    level: str = Query(default="ALL"),
    q: str = Query(default=""),
    limit: int = Query(default=200, ge=1, le=1000),
    sinceId: int = Query(default=0, ge=0),
    includePlayback: bool = Query(default=True),
) -> dict:
    from backend.config import settings
    from backend.services.live_stream import live_stream_hub
    from backend.services.logs import log_service

    data = log_service.query(
        level=level,
        q=q,
        limit=limit,
        since_id=sinceId,
        include_playback=includePlayback,
    )
    db_url = settings.database_url.split("://", 1)[0] if "://" in settings.database_url else "unknown"
    data["system"] = {
        "poolSize": radio_engine.pool_size,
        "listenersCount": radio_engine.listeners_count,
        "liveStreamEnabled": bool(settings.live_stream_enabled),
        "liveStreamListeners": live_stream_hub.listeners_count,
        "ffmpegAvailable": live_stream_hub.ffmpeg_available(),
        "dbDialect": db_url,
        "logLevel": settings.log_level,
    }
    return {"ok": True, **data}


@router.delete("/admin/logs")
async def admin_clear_logs() -> dict:
    from backend.services.logs import log_service

    cleared = log_service.clear()
    return {"ok": True, "cleared": cleared}


@router.post("/admin/logs/test-telegram")
async def admin_test_logs_telegram() -> dict:
    from backend.services.logs import log_service

    res = await log_service.send_test_telegram()
    if not res.get("ok"):
        raise HTTPException(
            status_code=502,
            detail=res.get("error") or "Не вдалося надіслати тестове повідомлення у Telegram",
        )
    return {"ok": True}


@router.get("/admin/logs/export")
async def admin_export_logs(
    level: str = Query(default="ALL"),
    q: str = Query(default=""),
    includePlayback: bool = Query(default=True),
) -> PlainTextResponse:
    from backend.services.logs import log_service

    body = log_service.export_text(level=level, q=q, include_playback=includePlayback)
    return PlainTextResponse(
        content=body,
        media_type="text/plain; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="sakuradio.log"',
            "Cache-Control": "no-store",
        },
    )


# ── Admin YTM Match Audit (metadata + optional chromagram audio check) ───────


@router.get("/admin/ytm-audit/status")
async def admin_ytm_audit_status(session: AsyncSession = Depends(get_session)) -> dict:
    from backend.services.ytm_audit import ytm_audit_runner

    await ytm_audit_runner.refresh_catalog(session, radio_engine.catalog_version)
    return {"ok": True, **ytm_audit_runner.get_status()}


@router.post("/admin/ytm-audit/start")
async def admin_ytm_audit_start(body: dict[str, Any] | None = None,
                                session: AsyncSession = Depends(get_session)) -> dict:
    from backend.services.ytm_audit import ytm_audit_runner

    payload = body or {}
    try:
        limit = max(0, min(int(payload.get("limit") or 0), 2000))
    except (TypeError, ValueError):
        limit = 0
    anime = str(payload.get("anime") or "").strip()[:120]
    audio = bool(payload.get("audio", False))
    try:
        audio_threshold = max(0.2, min(0.95, float(payload.get("audioThreshold") or 0.58)))
    except (TypeError, ValueError):
        audio_threshold = 0.58
    suggest = bool(payload.get("suggest", True))
    force = bool(payload.get("force", False))

    try:
        res = await ytm_audit_runner.start(
            async_sessionmaker(session.bind, expire_on_commit=False),
            limit=limit,
            anime=anime,
            audio=audio,
            audio_threshold=audio_threshold,
            suggest=suggest,
            force=force,
            resume=bool(payload.get("resume")),
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"ok": True, **res}


@router.post("/admin/ytm-audit/recheck")
async def admin_ytm_audit_recheck(body: dict[str, Any], session: AsyncSession = Depends(get_session)) -> dict:
    from backend.services.ytm_audit import ytm_audit_runner

    tid = str(body.get("trackId") or "").strip()
    if not tid:
        raise HTTPException(status_code=400, detail="Потрібен trackId")
    try:
        threshold = max(0.2, min(0.95, float(body.get("audioThreshold") or 0.58)))
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="Некоректний поріг аудіо")
    try:
        item = await ytm_audit_runner.recheck(
            async_sessionmaker(session.bind, expire_on_commit=False), tid, audio=bool(body.get("audio")),
            threshold=threshold, suggest=bool(body.get("suggest", True)),
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"ok": True, "item": item}


@router.post("/admin/ytm-audit/stop")
async def admin_ytm_audit_stop() -> dict:
    from backend.services.ytm_audit import ytm_audit_runner

    return {"ok": True, "stopRequested": ytm_audit_runner.request_stop()}


@router.post("/admin/ytm-audit/apply")
async def admin_ytm_audit_apply(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
) -> dict:
    from backend.services.ytm_audit import ytm_audit_runner, ytm_verified_store

    track_id = str(body.get("trackId") or "").strip()
    video_id = extract_video_id(str(body.get("videoId") or ""))
    if not track_id or not video_id:
        raise HTTPException(status_code=400, detail="Потрібні коректні trackId та videoId")

    await session.execute(text("BEGIN IMMEDIATE"))
    track = await load_track_with_relations(session, track_id)
    candidate = next((i for i in ytm_audit_runner.get_items_with_suggestions()
                      if i["trackId"] == track_id and i["suggestedVideoId"] == video_id), None)
    if not candidate or not ytm_audit_runner.matches(candidate, track):
        raise HTTPException(status_code=409, detail="Пропозиція застаріла. Оновіть список.")

    if track.ytm_video_id:
        ytm_service.invalidate_stream(track.ytm_video_id)
    ytm_service.invalidate_stream(video_id)
    track.ytm_video_id = video_id
    track.link_youtube_music = ytm_watch_url(video_id)
    track.ytm_status = "resolved"
    await session.commit()
    removed = ytm_audit_runner.remove_item(track_id) or {}
    ytm_verified_store.mark_verified(
        track_id,
        video_id,
        source="replaced",
        meta_score=removed.get("suggestedScore"),
        audio_score=removed.get("suggestedAudioScore"),
        audio_checked=removed.get("suggestedAudioScore") is not None,
    )
    await ytm_audit_runner.save()
    await radio_engine.on_catalog_changed(f"ytm audit replaced {track_id}", track_ids=[track_id])
    return {"ok": True, "trackId": track_id, "videoId": video_id}


@router.post("/admin/ytm-audit/apply-all")
async def admin_ytm_audit_apply_all(
    body: dict[str, Any] | None = None,
    session: AsyncSession = Depends(get_session),
) -> dict:
    from backend.services.ytm_audit import ytm_audit_runner, ytm_verified_store

    candidates = ytm_audit_runner.get_items_with_suggestions()
    expected = (body or {}).get("suggestions")
    if expected is not None and expected != {i["trackId"]: i["suggestedVideoId"] for i in candidates}:
        raise HTTPException(status_code=409, detail="Список замін змінився. Оновіть його перед підтвердженням.")
    await session.execute(text("BEGIN IMMEDIATE"))
    tracks = {tr.id: tr for tr in await session.scalars(
        select(Track).where(Track.id.in_([i["trackId"] for i in candidates]))
        .options(selectinload(Track.artist_links).selectinload(TrackArtist.artist))
    )}
    applied = []
    for item in candidates:
        tid = str(item.get("trackId") or "").strip()
        vid = extract_video_id(str(item.get("suggestedVideoId") or ""))
        if not tid or not vid:
            continue
        track = tracks.get(tid)
        if not ytm_audit_runner.matches(item, track):
            continue
        if track.ytm_video_id:
            ytm_service.invalidate_stream(track.ytm_video_id)
        ytm_service.invalidate_stream(vid)
        track.ytm_video_id = vid
        track.link_youtube_music = ytm_watch_url(vid)
        track.ytm_status = "resolved"
        applied.append((tid, vid, item))
    await session.commit()
    for tid, vid, item in applied:
        ytm_audit_runner.remove_item(tid)
        ytm_verified_store.mark_verified(
            tid,
            vid,
            source="replaced",
            meta_score=item.get("suggestedScore"),
            audio_score=item.get("suggestedAudioScore"),
            audio_checked=item.get("suggestedAudioScore") is not None,
            save=False,
        )
    if applied:
        ytm_verified_store.flush()
        await ytm_audit_runner.save()
        await radio_engine.on_catalog_changed(f"ytm audit apply-all ({len(applied)} tracks)",
                                              track_ids=[tid for tid, _, _ in applied])
    return {"ok": True, "applied": len(applied), "skipped": len(candidates) - len(applied)}


@router.post("/admin/ytm-audit/mark-not-found")
async def admin_ytm_audit_mark_not_found(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
) -> dict:
    from backend.services.ytm_audit import ytm_audit_runner, ytm_verified_store

    track_id = str(body.get("trackId") or "").strip()
    if not track_id:
        raise HTTPException(status_code=400, detail="Потрібен trackId")

    await session.execute(text("BEGIN IMMEDIATE"))
    track = await session.get(Track, track_id)
    if not track:
        raise HTTPException(status_code=404, detail="Трек не знайдено")
    if body.get("currentVideoId") and body["currentVideoId"] != track.ytm_video_id:
        raise HTTPException(status_code=409, detail="Версія треку змінилась. Оновіть список.")

    if track.ytm_video_id:
        ytm_service.invalidate_stream(track.ytm_video_id)
    track.ytm_video_id = None
    track.link_youtube_music = None
    track.ytm_status = "not_found"
    await session.commit()
    ytm_audit_runner.remove_item(track_id)
    ytm_verified_store.unmark(track_id)
    await ytm_audit_runner.save()
    await radio_engine.on_catalog_changed(f"ytm audit marked not_found {track_id}", track_ids=[track_id])
    return {"ok": True, "trackId": track_id}


@router.post("/admin/ytm-audit/dismiss")
async def admin_ytm_audit_dismiss(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
) -> dict:
    from backend.services.ytm_audit import ytm_audit_runner, ytm_verified_store

    track_id = str(body.get("trackId") or "").strip()
    source = str(body.get("source") or "dismissed").strip()
    if source not in {"dismissed", "manual"}:
        source = "dismissed"
    track = await session.get(Track, track_id)
    if not track or not track.ytm_video_id or (
        body.get("currentVideoId") and body["currentVideoId"] != track.ytm_video_id
    ):
        raise HTTPException(status_code=409, detail="Версія треку змінилась. Оновіть список.")
    removed = ytm_audit_runner.remove_item(track_id)
    ytm_verified_store.mark_verified(track_id, track.ytm_video_id, source=source)
    await ytm_audit_runner.save()
    return {"ok": True, "removed": removed is not None}


@router.delete("/admin/ytm-audit/verified")
async def admin_ytm_audit_clear_verified() -> dict:
    from backend.services.ytm_audit import ytm_verified_store

    cleared = ytm_verified_store.clear()
    return {"ok": True, "cleared": cleared}


# ── Admin Manual Backups & Selective Catalog Sync (Local <-> Prod) ──────────


@router.get("/admin/backups")
async def admin_list_backups() -> dict:
    from backend.services.backups import backup_capabilities, list_backups

    return {
        "ok": True,
        "capabilities": backup_capabilities(),
        "items": list_backups(),
    }


@router.post("/admin/backups/run")
async def admin_run_backup(body: dict[str, Any] | None = None) -> dict:
    from backend.services.backups import trigger_backup_now

    payload = body or {}
    send_tg = bool(payload.get("sendTelegram", True))
    try:
        created = await trigger_backup_now(send_telegram=send_tg)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Manual backup failed")
        raise HTTPException(status_code=500, detail=f"Помилка створення бекапу: {exc}") from exc
    return {"ok": True, "backup": created}


@router.get("/admin/backups/{filename}")
async def admin_download_backup(filename: str) -> FileResponse:
    from backend.services.backups import resolve_backup_path

    try:
        path = resolve_backup_path(filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return FileResponse(
        path=str(path),
        media_type="application/gzip",
        filename=path.name,
        headers={"Cache-Control": "no-store"},
    )


@router.get("/admin/sync/export-catalog")
async def admin_export_catalog_sync(session: AsyncSession = Depends(get_session)) -> JSONResponse:
    from backend.services.backups import export_catalog_sync_payload

    data = await export_catalog_sync_payload(session)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    return JSONResponse(
        content=data,
        headers={
            "Content-Disposition": f'attachment; filename="sakuradio-catalog-{stamp}.json"',
            "Cache-Control": "no-store",
        },
    )


async def _read_sync_json_body(request: Request) -> dict[str, Any]:
    raw_body = await request.body()
    payload_enc = (request.headers.get("x-payload-encoding") or "").strip().lower()
    content_enc = (request.headers.get("content-encoding") or "").strip().lower()
    try:
        if "gzip" in payload_enc or "gzip" in content_enc:
            raw_body = await asyncio.to_thread(gzip.decompress, raw_body)
        body = await asyncio.to_thread(json.loads, raw_body.decode("utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Некоректне тіло запиту синхронізації: {exc}") from exc
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Очікується JSON-об'єкт")
    return body


@router.get("/admin/sync/manifest")
async def admin_sync_manifest(session: AsyncSession = Depends(get_session)) -> dict:
    from backend.services.backups import build_catalog_sync_manifest

    return await build_catalog_sync_manifest(session)


@router.post("/admin/sync/export-delta")
async def admin_sync_export_delta(
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict:
    from backend.services.backups import export_catalog_delta_payload

    body = await _read_sync_json_body(request)
    manifest = body.get("manifest")
    if not isinstance(manifest, dict):
        raise HTTPException(status_code=400, detail="Очікується об'єкт manifest")
    return await export_catalog_delta_payload(
        session,
        manifest,
        apply_ytm=bool(body.get("applyYtm", True)),
        apply_mood=bool(body.get("applyMood", True)),
        apply_verified=bool(body.get("applyVerified", True)),
        apply_verification=bool(body.get("applyVerification", True)),
        create_missing=bool(body.get("createMissing", False)),
    )


@router.post("/admin/sync/import-catalog")
async def admin_import_catalog_sync(
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict:
    from backend.services.backups import import_catalog_sync_payload

    body = await _read_sync_json_body(request)

    data = body.get("data")
    dry_run = bool(body.get("dryRun", True))
    apply_ytm = bool(body.get("applyYtm", True))
    apply_mood = bool(body.get("applyMood", True))
    apply_verified = bool(body.get("applyVerified", True))
    apply_verification = bool(body.get("applyVerification", True))
    create_missing = bool(body.get("createMissing", False))
    try:
        res = await import_catalog_sync_payload(
            session,
            data,
            dry_run=dry_run,
            apply_ytm=apply_ytm,
            apply_mood=apply_mood,
            apply_verified=apply_verified,
            apply_verification=apply_verification,
            create_missing=create_missing,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    any_change = (
        res["ytmChanged"]
        or res["moodChanged"]
        or res.get("verificationChanged", 0)
        or res["animesCreated"]
        or res["artistsCreated"]
        or res["releasesCreated"]
        or res["tracksCreated"]
    )
    if not dry_run and any_change:
        await radio_engine.on_catalog_changed(
            f"catalog sync import (+{res['tracksCreated']} tracks, ytm={res['ytmChanged']}, mood={res['moodChanged']}, ver={res.get('verificationChanged', 0)})"
        )
    return {"ok": True, **res}


@router.post("/admin/sync/remote/pull")
async def admin_remote_sync_pull(
    body: dict[str, Any] | None = None,
    session: AsyncSession = Depends(get_session),
) -> dict:
    from backend.services.backups import pull_catalog_from_remote

    payload = body or {}
    dry_run = bool(payload.get("dryRun", True))
    try:
        res = await pull_catalog_from_remote(
            session,
            remote_url=str(payload.get("remoteUrl") or "").strip() or None,
            admin_token=str(payload.get("adminToken") or "").strip() or None,
            dry_run=dry_run,
            apply_ytm=bool(payload.get("applyYtm", True)),
            apply_mood=bool(payload.get("applyMood", True)),
            apply_verified=bool(payload.get("applyVerified", True)),
            apply_verification=bool(payload.get("applyVerification", True)),
            create_missing=bool(payload.get("createMissing", False)),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    any_change = (
        res["ytmChanged"]
        or res["moodChanged"]
        or res.get("verificationChanged", 0)
        or res["animesCreated"]
        or res["artistsCreated"]
        or res["releasesCreated"]
        or res["tracksCreated"]
    )
    if not dry_run and any_change:
        await radio_engine.on_catalog_changed(
            f"remote sync pull (+{res['tracksCreated']} tracks, ytm={res['ytmChanged']}, mood={res['moodChanged']}, ver={res.get('verificationChanged', 0)})"
        )
    return {"ok": True, **res}


@router.post("/admin/sync/remote/push")
async def admin_remote_sync_push(
    body: dict[str, Any] | None = None,
    session: AsyncSession = Depends(get_session),
) -> dict:
    from backend.services.backups import push_catalog_to_remote

    payload = body or {}
    try:
        res = await push_catalog_to_remote(
            session,
            remote_url=str(payload.get("remoteUrl") or "").strip() or None,
            admin_token=str(payload.get("adminToken") or "").strip() or None,
            dry_run=bool(payload.get("dryRun", True)),
            apply_ytm=bool(payload.get("applyYtm", True)),
            apply_mood=bool(payload.get("applyMood", True)),
            apply_verified=bool(payload.get("applyVerified", True)),
            apply_verification=bool(payload.get("applyVerification", True)),
            create_missing=bool(payload.get("createMissing", False)),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"ok": True, **res}


@router.post("/admin/sync/remote/start", status_code=202)
async def admin_remote_sync_start(
    body: dict[str, Any] | None = None,
    session: AsyncSession = Depends(get_session),
) -> dict:
    from backend.services.backups import (
        _resolve_remote_credentials,
        create_remote_sync_job,
        pull_catalog_from_remote,
        push_catalog_to_remote,
        update_remote_sync_job,
    )

    payload = body or {}
    direction = str(payload.get("direction") or "").strip().lower()
    if direction not in {"pull", "push"}:
        raise HTTPException(status_code=400, detail="Невідомий напрямок синхронізації")

    remote_url = str(payload.get("remoteUrl") or "").strip() or None
    admin_token = str(payload.get("adminToken") or "").strip() or None
    try:
        _resolve_remote_credentials(remote_url, admin_token)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    dry_run = bool(payload.get("dryRun", True))
    apply_ytm = bool(payload.get("applyYtm", True))
    apply_mood = bool(payload.get("applyMood", True))
    apply_verified = bool(payload.get("applyVerified", True))
    apply_verification = bool(payload.get("applyVerification", True))
    create_missing = bool(payload.get("createMissing", False))

    job = create_remote_sync_job(direction, dry_run)
    job_id = job["id"]
    session_factory = async_sessionmaker(bind=session.bind, expire_on_commit=False, class_=AsyncSession)

    async def _runner() -> None:
        def _on_prog(stage: str, message: str, percent: int | None) -> None:
            update_remote_sync_job(job_id, stage=stage, message=message, percent=percent)

        try:
            async with session_factory() as bg_session:
                if direction == "pull":
                    res = await pull_catalog_from_remote(
                        bg_session,
                        remote_url=remote_url,
                        admin_token=admin_token,
                        dry_run=dry_run,
                        apply_ytm=apply_ytm,
                        apply_mood=apply_mood,
                        apply_verified=apply_verified,
                        apply_verification=apply_verification,
                        create_missing=create_missing,
                        on_progress=_on_prog,
                    )
                    any_change = (
                        res["ytmChanged"]
                        or res["moodChanged"]
                        or res.get("verificationChanged", 0)
                        or res["animesCreated"]
                        or res["artistsCreated"]
                        or res["releasesCreated"]
                        or res["tracksCreated"]
                    )
                    if not dry_run and any_change:
                        await radio_engine.on_catalog_changed(
                            f"remote sync pull (+{res['tracksCreated']} tracks, ytm={res['ytmChanged']}, mood={res['moodChanged']}, ver={res.get('verificationChanged', 0)})"
                        )
                else:
                    res = await push_catalog_to_remote(
                        bg_session,
                        remote_url=remote_url,
                        admin_token=admin_token,
                        dry_run=dry_run,
                        apply_ytm=apply_ytm,
                        apply_mood=apply_mood,
                        apply_verified=apply_verified,
                        apply_verification=apply_verification,
                        create_missing=create_missing,
                        on_progress=_on_prog,
                    )
            update_remote_sync_job(
                job_id,
                state="done",
                stage="done",
                message="Синхронізацію завершено",
                percent=100,
                result={"ok": True, **res},
            )
        except Exception as exc:
            logger.warning("Remote sync job %s failed: %s", job_id, exc)
            update_remote_sync_job(
                job_id,
                state="error",
                stage="error",
                message=str(exc),
                percent=None,
                error=str(exc),
            )

    asyncio.create_task(_runner())
    return {"ok": True, **job}


@router.get("/admin/sync/remote/status/{job_id}")
async def admin_remote_sync_status(job_id: str) -> dict:
    from backend.services.backups import get_remote_sync_job

    job = get_remote_sync_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Завдання синхронізації не знайдено")
    return job


@router.get("/tracks/{track_id}/alternatives")
async def alternatives(track_id: str, session: AsyncSession = Depends(get_session)):
    rows = await session.scalars(select(AudioCandidate).where(AudioCandidate.track_id == track_id)
                                 .order_by(AudioCandidate.priority))
    return [dict(videoId=r.video_id, failures=r.failures, checkedAt=r.checked_at,
                 available=r.available) for r in rows]


@router.put("/tracks/{track_id}/alternatives")
async def save_alternatives(track_id: str, body: list[str], session: AsyncSession = Depends(get_session)):
    track = await session.get(Track, track_id)
    if not track:
        raise HTTPException(404, "Трек не знайдено")
    vids = list(dict.fromkeys(extract_video_id(raw.strip()) for raw in body))
    if len(vids) > 3 or any(not vid or vid == track.ytm_video_id for vid in vids):
        raise HTTPException(422, "Вкажіть до трьох коректних резервних ID, відмінних від основного")
    await session.execute(delete(AudioCandidate).where(AudioCandidate.track_id == track_id,
                                                       AudioCandidate.video_id.not_in(vids)))
    for i, vid in enumerate(vids):
        row = await session.get(AudioCandidate, (track_id, vid))
        if not row:
            row = AudioCandidate(track_id=track_id, video_id=vid)
            session.add(row)
        row.priority = i + 1
    await session.commit()
    await radio_engine.on_catalog_changed("backup audio changed")
    return await alternatives(track_id, session)


@router.get("/admin/status")
async def system_status(session: AsyncSession = Depends(get_session)):
    import time
    import shutil
    from backend.config import settings
    from backend.services.backups import list_backups
    from backend.services.live_stream import live_stream_hub
    from backend.services.resilience import circuits, resident_mb
    from backend.db.models import ImportJob

    start = time.monotonic()
    await session.scalar(select(1))
    latency = round((time.monotonic() - start) * 1000, 1)
    sums = select(RewardLedger.user_id, func.sum(RewardLedger.blossom_delta).label("n")).group_by(
        RewardLedger.user_id).subquery()
    mismatch = await session.scalar(select(func.count()).select_from(User).outerjoin(
        sums, sums.c.user_id == User.id).where(User.blossom_balance != func.coalesce(sums.c.n, 0)))
    jobs = await session.scalar(select(func.count()).select_from(ImportJob).where(
        ImportJob.state.in_(("running", "queued"))))
    disk = shutil.disk_usage(settings.media_dir)
    backups = await asyncio.to_thread(list_backups)
    engine = radio_engine
    return dict(uptime=int(time.monotonic() - engine.boot), dbMs=latency,
                diskPercent=round(100 * disk.used / disk.total, 1),
                ffmpeg=live_stream_hub.ffmpeg_available(), lastBackup=backups[0]["createdAtMs"] if backups else None,
                broadcast="paused" if engine.broadcast_paused else "playing" if engine.current else "idle",
                listeners=engine.listeners_count, connections=engine.connections, failedSources=engine.failures,
                activeJobs=jobs, balanceMismatches=mismatch, memoryMb=resident_mb(),
                reconnects=sum(ts > time.monotonic() - 60 for ts in engine.reconnect_times),
                timings={key: round(sum(values) * 1000 / len(values)) if values else None
                         for key, values in engine.metrics.items()},
                sources={key: breaker.status() for key, breaker in circuits.items()})
