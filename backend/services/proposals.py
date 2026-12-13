"""Song proposal submission, voting, and moderation workflows."""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any

from fastapi import HTTPException, UploadFile
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from backend.db.models import (
    Anime,
    AnimeProposal,
    AnimeProposalVote,
    AudioFile,
    ProposalVote,
    SongProposal,
    utcnow,
)
from backend.services.animethemes import fetch_anime_by_mal_id
from backend.services.catalog import (
    delete_audio_file_record,
    import_anime_from_animethemes_entry,
    import_mal_id_full,
    move_audio_pending_to_library,
    save_uploaded_audio,
    upsert_anime_track,
)
from backend.services.hikka import fetch_hikka_anime, fetch_hikka_anime_detail
from backend.services.security import clean_optional_str, validate_optional_url
from backend.services.ytm import extract_video_id

logger = logging.getLogger(__name__)

_MAL_URL_RE = re.compile(r"myanimelist\.net/anime/(\d+)", re.IGNORECASE)
_HIKKA_URL_RE = re.compile(r"hikka\.io/anime/([A-Za-z0-9][A-Za-z0-9_-]{1,200})", re.IGNORECASE)
_HIKKA_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{1,200}$")


def serialize_proposal(proposal: SongProposal, client_id: str | None = None) -> dict[str, Any]:
    if proposal.status == "pending":
        votes_count = len(proposal.votes or [])
    else:
        votes_count = (
            proposal.frozen_votes_count
            if proposal.frozen_votes_count is not None
            else len(proposal.votes or [])
        )
    has_voted = bool(
        client_id and any(v.client_id == client_id for v in (proposal.votes or []))
    )
    return {
        "id": proposal.id,
        "nick": proposal.nick,
        "title": proposal.title,
        "artist": proposal.artist,
        "anime": proposal.anime,
        "linkYoutubeMusic": proposal.link_youtube_music,
        "linkSpotify": proposal.link_spotify,
        "note": proposal.note,
        "audioFileId": proposal.audio_file_id,
        "hasFile": bool(proposal.audio_file_id),
        "fileName": proposal.audio_file.original_name if proposal.audio_file else None,
        "status": proposal.status,
        "rejectReason": proposal.reject_reason,
        "votesCount": votes_count,
        "hasVoted": has_voted,
        "boundTrackId": proposal.bound_track_id,
        "createdAt": proposal.created_at.isoformat() if proposal.created_at else None,
        "moderatedAt": proposal.moderated_at.isoformat() if proposal.moderated_at else None,
    }


async def list_proposals(
    session: AsyncSession,
    *,
    status_filter: str = "all",
    client_id: str | None = None,
) -> list[dict[str, Any]]:
    stmt = select(SongProposal).options(
        selectinload(SongProposal.votes),
        selectinload(SongProposal.audio_file),
    )
    if status_filter in {"pending", "approved", "rejected"}:
        stmt = stmt.where(SongProposal.status == status_filter)

    rows = (await session.execute(stmt)).scalars().all()
    items = [serialize_proposal(p, client_id=client_id) for p in rows]
    items.sort(key=lambda item: (-item["votesCount"], item["createdAt"] or ""), reverse=False)
    return items


async def create_proposal(
    session: AsyncSession,
    *,
    client_id: str | None,
    nick: str,
    title: str,
    artist: str,
    anime: str | None = None,
    link_youtube_music: str | None = None,
    link_spotify: str | None = None,
    note: str | None = None,
    file: UploadFile | None = None,
) -> dict[str, Any]:
    clean_title = clean_optional_str(title, 60)
    clean_artist = clean_optional_str(artist, 60)
    clean_anime = clean_optional_str(anime, 100)
    if not clean_title or not clean_artist or not clean_anime:
        raise HTTPException(status_code=400, detail="Назва пісні, виконавець та аніме обов'язкові")

    clean_nick = clean_optional_str(nick, 30) or "Анонім"
    clean_ytm = validate_optional_url(link_youtube_music, 150)
    clean_sp = validate_optional_url(link_spotify, 150)
    clean_note = clean_optional_str(note, 200)

    audio_file: AudioFile | None = None
    if file is not None and file.filename:
        audio_file = await save_uploaded_audio(session, file, status="pending")

    proposal = SongProposal(
        client_id=client_id,
        nick=clean_nick,
        title=clean_title,
        artist=clean_artist,
        anime=clean_anime,
        link_youtube_music=clean_ytm,
        link_spotify=clean_sp,
        note=clean_note,
        audio_file_id=audio_file.id if audio_file else None,
        status="pending",
    )
    session.add(proposal)
    await session.flush()

    if client_id:
        session.add(ProposalVote(proposal_id=proposal.id, client_id=client_id))
        await session.flush()

    reloaded = (
        await session.execute(
            select(SongProposal)
            .where(SongProposal.id == proposal.id)
            .options(selectinload(SongProposal.votes), selectinload(SongProposal.audio_file))
        )
    ).scalar_one()
    return serialize_proposal(reloaded, client_id=client_id)


async def vote_proposal(
    session: AsyncSession,
    *,
    proposal_id: str,
    client_id: str,
    vote: bool,
) -> dict[str, Any]:
    proposal = (
        await session.execute(
            select(SongProposal)
            .where(SongProposal.id == proposal_id)
            .options(selectinload(SongProposal.votes), selectinload(SongProposal.audio_file))
        )
    ).scalar_one_or_none()
    if not proposal:
        raise HTTPException(status_code=404, detail="Пропозицію не знайдено")
    if proposal.status != "pending":
        raise HTTPException(status_code=400, detail="Голосувати можна лише за заявки в очікуванні")

    existing = await session.get(ProposalVote, (proposal_id, client_id))
    if vote and existing is None:
        session.add(ProposalVote(proposal_id=proposal_id, client_id=client_id))
        await session.flush()
    elif not vote and existing is not None:
        await session.delete(existing)
        await session.flush()

    await session.refresh(proposal, attribute_names=["votes"])
    return serialize_proposal(proposal, client_id=client_id)


async def approve_proposal(session: AsyncSession, proposal_id: str) -> tuple[dict[str, Any], bool]:
    """Approve proposal: freeze votes, promote pending file, and auto-create track if anime matches."""
    proposal = (
        await session.execute(
            select(SongProposal)
            .where(SongProposal.id == proposal_id)
            .options(selectinload(SongProposal.votes), selectinload(SongProposal.audio_file))
        )
    ).scalar_one_or_none()
    if not proposal:
        raise HTTPException(status_code=404, detail="Пропозицію не знайдено")
    if proposal.status != "pending":
        raise HTTPException(status_code=400, detail="Пропозиція вже пройшла модерацію")

    proposal.frozen_votes_count = len(proposal.votes or [])
    proposal.status = "approved"
    proposal.moderated_at = utcnow()

    catalog_changed = False
    if proposal.audio_file is not None:
        await move_audio_pending_to_library(session, proposal.audio_file)
        catalog_changed = True

    # Try matching an existing Anime by Ukrainian or original title (Unicode case-insensitive)
    matched_anime: Anime | None = None
    if proposal.anime:
        needle = proposal.anime.strip().casefold()
        all_animes = (await session.execute(select(Anime))).scalars().all()
        for candidate in all_animes:
            if candidate.title.strip().casefold() == needle or (
                candidate.title_ua and candidate.title_ua.strip().casefold() == needle
            ):
                matched_anime = candidate
                break

    has_ytm_link = bool(extract_video_id(proposal.link_youtube_music))
    if matched_anime is not None and (proposal.audio_file_id is not None or has_ytm_link):
        track, _ = await upsert_anime_track(
            session,
            anime_id=matched_anime.id,
            title=proposal.title,
            primary_artist=proposal.artist,
            track_type="OST",
            link_youtube_music=proposal.link_youtube_music,
            link_spotify=proposal.link_spotify,
            audio_file_id=proposal.audio_file_id,
        )
        proposal.bound_track_id = track.id
        catalog_changed = True
        logger.info("Proposal %s approved and bound to track %s", proposal.id, track.id)
    else:
        logger.info("Proposal %s approved (anime matched=%s)", proposal.id, bool(matched_anime))

    await session.flush()
    return serialize_proposal(proposal), catalog_changed


async def reject_proposal(
    session: AsyncSession,
    proposal_id: str,
    reason: str | None = None,
) -> dict[str, Any]:
    proposal = (
        await session.execute(
            select(SongProposal)
            .where(SongProposal.id == proposal_id)
            .options(selectinload(SongProposal.votes), selectinload(SongProposal.audio_file))
        )
    ).scalar_one_or_none()
    if not proposal:
        raise HTTPException(status_code=404, detail="Пропозицію не знайдено")
    if proposal.status != "pending":
        raise HTTPException(status_code=400, detail="Пропозиція вже пройшла модерацію")

    proposal.frozen_votes_count = len(proposal.votes or [])
    proposal.status = "rejected"
    proposal.reject_reason = clean_optional_str(reason, 200) or "Без причини"
    proposal.moderated_at = utcnow()

    if proposal.audio_file is not None and proposal.audio_file.status == "pending":
        af = proposal.audio_file
        proposal.audio_file_id = None
        await session.flush()
        await delete_audio_file_record(session, af)

    await session.flush()
    logger.info("Proposal %s rejected: %s", proposal.id, proposal.reject_reason)
    return serialize_proposal(proposal)


async def delete_proposal(session: AsyncSession, proposal_id: str) -> None:
    proposal = (
        await session.execute(
            select(SongProposal)
            .where(SongProposal.id == proposal_id)
            .options(selectinload(SongProposal.audio_file))
        )
    ).scalar_one_or_none()
    if not proposal:
        raise HTTPException(status_code=404, detail="Пропозицію не знайдено")
    if proposal.status == "pending":
        raise HTTPException(status_code=400, detail="Не можна видалити заявку, яка ще очікує модерації")

    leftover_file = proposal.audio_file
    await session.delete(proposal)
    await session.flush()

    if leftover_file is not None and leftover_file.status == "pending":
        await delete_audio_file_record(session, leftover_file)


# ── Anime Title Proposals (by MAL ID or Hikka slug) ──────────────────────────


def parse_anime_lookup_query(raw: str) -> tuple[int | None, str | None]:
    """Parse a user input into (mal_id, hikka_slug). Accepts IDs, slugs, MAL URLs, or Hikka URLs."""
    cleaned = str(raw or "").strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="Вкажіть MAL ID або Hikka slug аніме")

    if cleaned.isdigit():
        val = int(cleaned)
        if val <= 0 or val > 10_000_000:
            raise HTTPException(status_code=400, detail="MAL ID має бути коректним додатним числом")
        return val, None

    m_mal = _MAL_URL_RE.search(cleaned)
    if m_mal:
        val = int(m_mal.group(1))
        if val <= 0:
            raise HTTPException(status_code=400, detail="MAL ID має бути коректним додатним числом")
        return val, None

    m_hikka = _HIKKA_URL_RE.search(cleaned)
    if m_hikka:
        return None, m_hikka.group(1).strip()

    if _HIKKA_SLUG_RE.match(cleaned):
        return None, cleaned

    raise HTTPException(
        status_code=400,
        detail="Вкажіть коректний MAL ID (напр. 1535), Hikka slug або посилання на MAL / Hikka",
    )


async def lookup_anime_for_proposal(session: AsyncSession, raw_query: str) -> dict[str, Any]:
    """Resolve anime metadata & themes preview by MAL ID or Hikka slug and check catalog/queue duplicates."""
    mal_id, hikka_slug = parse_anime_lookup_query(raw_query)

    hikka_data: dict[str, Any] | None = None
    at_data: dict[str, Any] | None = None

    if hikka_slug:
        hikka_data = await fetch_hikka_anime_detail(hikka_slug)
        if not hikka_data:
            raise HTTPException(status_code=404, detail="Аніме з таким Hikka slug не знайдено")
        resolved_mal = hikka_data.get("malId")
        if resolved_mal:
            mal_id = int(resolved_mal)
            at_data = await fetch_anime_by_mal_id(mal_id)
    elif mal_id is not None:
        hikka_data, at_data = await asyncio.gather(
            fetch_hikka_anime(mal_id),
            fetch_anime_by_mal_id(mal_id),
        )
        if not hikka_data and not at_data:
            raise HTTPException(status_code=404, detail=f"Аніме з MAL ID {mal_id} не знайдено на Hikka та AnimeThemes")

    resolved_mal_id = (
        int(hikka_data["malId"])
        if hikka_data and hikka_data.get("malId")
        else (int(at_data["malId"]) if at_data and at_data.get("malId") else mal_id)
    )
    resolved_slug = (hikka_data.get("hikkaSlug") if hikka_data else None) or hikka_slug
    title = (
        (hikka_data.get("title") if hikka_data else None)
        or (at_data.get("title") if at_data else None)
        or f"MAL #{resolved_mal_id}"
    )
    title_ua = hikka_data.get("titleUa") if hikka_data else None
    title_ja = hikka_data.get("titleJa") if hikka_data else None
    poster = (hikka_data.get("poster") if hikka_data else None) or (at_data.get("poster") if at_data else None)
    year = (hikka_data.get("year") if hikka_data else None) or (at_data.get("year") if at_data else None)
    season = (hikka_data.get("season") if hikka_data else None) or (at_data.get("season") if at_data else None)

    raw_themes = (
        (at_data.get("themes") if at_data and at_data.get("themes") else None)
        or (hikka_data.get("themes") if hikka_data else None)
        or []
    )
    themes_preview = [
        {
            "type": th.get("type") or "OST",
            "typeNumber": th.get("typeNumber"),
            "title": th.get("title") or "",
            "artists": list(th.get("artists") or []),
        }
        for th in raw_themes
        if th.get("title")
    ]

    # Check if already in catalog
    anime_conds = []
    if resolved_mal_id is not None:
        anime_conds.append(Anime.mal_id == resolved_mal_id)
    if resolved_slug:
        anime_conds.append(Anime.hikka_slug == resolved_slug)
    existing_anime: Anime | None = None
    if anime_conds:
        existing_anime = (await session.execute(select(Anime).where(or_(*anime_conds)))).scalars().first()

    # Check if already pending in anime_proposals
    prop_conds = []
    if resolved_mal_id is not None:
        prop_conds.append(AnimeProposal.mal_id == resolved_mal_id)
    if resolved_slug:
        prop_conds.append(AnimeProposal.hikka_slug == resolved_slug)
    existing_prop: AnimeProposal | None = None
    if prop_conds:
        existing_prop = (
            await session.execute(
                select(AnimeProposal).where(AnimeProposal.status == "pending", or_(*prop_conds))
            )
        ).scalars().first()

    return {
        "malId": resolved_mal_id,
        "hikkaSlug": resolved_slug,
        "title": str(title).strip()[:255],
        "titleUa": str(title_ua).strip()[:255] if title_ua else None,
        "titleJa": str(title_ja).strip()[:255] if title_ja else None,
        "displayTitle": (str(title_ua).strip() if title_ua else str(title).strip())[:255],
        "poster": poster,
        "year": int(year) if year is not None else None,
        "season": str(season).strip().lower() if season else None,
        "themesCount": len(themes_preview),
        "themesPreview": themes_preview,
        "alreadyInCatalog": existing_anime is not None,
        "existingAnimeId": existing_anime.id if existing_anime else None,
        "existingProposalId": existing_prop.id if existing_prop else None,
    }


def serialize_anime_proposal(proposal: AnimeProposal, client_id: str | None = None) -> dict[str, Any]:
    if proposal.status == "pending":
        votes_count = len(proposal.votes or [])
    else:
        votes_count = (
            proposal.frozen_votes_count
            if proposal.frozen_votes_count is not None
            else len(proposal.votes or [])
        )
    has_voted = bool(
        client_id and any(v.client_id == client_id for v in (proposal.votes or []))
    )
    return {
        "id": proposal.id,
        "nick": proposal.nick,
        "malId": proposal.mal_id,
        "hikkaSlug": proposal.hikka_slug,
        "title": proposal.title,
        "titleUa": proposal.title_ua,
        "titleJa": proposal.title_ja,
        "displayTitle": proposal.title_ua or proposal.title,
        "poster": proposal.poster,
        "year": proposal.year,
        "season": proposal.season,
        "themesCount": int(proposal.themes_count or 0),
        "note": proposal.note,
        "status": proposal.status,
        "rejectReason": proposal.reject_reason,
        "votesCount": votes_count,
        "hasVoted": has_voted,
        "boundAnimeId": proposal.bound_anime_id,
        "createdAt": proposal.created_at.isoformat() if proposal.created_at else None,
        "moderatedAt": proposal.moderated_at.isoformat() if proposal.moderated_at else None,
    }


async def list_anime_proposals(
    session: AsyncSession,
    *,
    status_filter: str = "all",
    client_id: str | None = None,
) -> list[dict[str, Any]]:
    stmt = select(AnimeProposal).options(selectinload(AnimeProposal.votes))
    if status_filter in {"pending", "approved", "rejected"}:
        stmt = stmt.where(AnimeProposal.status == status_filter)
    rows = (await session.execute(stmt)).scalars().all()
    items = [serialize_anime_proposal(p, client_id=client_id) for p in rows]
    items.sort(key=lambda item: (-item["votesCount"], item["createdAt"] or ""), reverse=False)
    return items


async def create_anime_proposal(
    session: AsyncSession,
    *,
    client_id: str | None,
    user_id: str | None = None,
    nick: str,
    query: str,
    note: str | None = None,
) -> dict[str, Any]:
    preview = await lookup_anime_for_proposal(session, query)
    if preview["alreadyInCatalog"]:
        raise HTTPException(status_code=409, detail="Це аніме вже є в каталозі!")
    if preview["existingProposalId"]:
        raise HTTPException(
            status_code=409,
            detail="Запит на це аніме вже є в черзі — проголосуйте за нього!",
        )

    clean_nick = clean_optional_str(nick, 30) or "Анонім"
    clean_note = clean_optional_str(note, 200)

    proposal = AnimeProposal(
        client_id=client_id,
        user_id=user_id,
        nick=clean_nick,
        mal_id=preview["malId"],
        hikka_slug=preview["hikkaSlug"],
        title=preview["title"],
        title_ua=preview["titleUa"],
        title_ja=preview["titleJa"],
        poster=preview["poster"],
        year=preview["year"],
        season=preview["season"],
        themes_count=int(preview["themesCount"] or 0),
        note=clean_note,
        status="pending",
    )
    session.add(proposal)
    await session.flush()

    if client_id:
        session.add(AnimeProposalVote(proposal_id=proposal.id, client_id=client_id))
        await session.flush()

    reloaded = (
        await session.execute(
            select(AnimeProposal)
            .where(AnimeProposal.id == proposal.id)
            .options(selectinload(AnimeProposal.votes))
        )
    ).scalar_one()
    return serialize_anime_proposal(reloaded, client_id=client_id)


async def vote_anime_proposal(
    session: AsyncSession,
    *,
    proposal_id: str,
    client_id: str,
    vote: bool,
) -> dict[str, Any]:
    proposal = (
        await session.execute(
            select(AnimeProposal)
            .where(AnimeProposal.id == proposal_id)
            .options(selectinload(AnimeProposal.votes))
        )
    ).scalar_one_or_none()
    if not proposal:
        raise HTTPException(status_code=404, detail="Запит на аніме не знайдено")
    if proposal.status != "pending":
        raise HTTPException(status_code=400, detail="Голосувати можна лише за запити в очікуванні")

    existing = await session.get(AnimeProposalVote, (proposal_id, client_id))
    if vote and existing is None:
        session.add(AnimeProposalVote(proposal_id=proposal_id, client_id=client_id))
        await session.flush()
    elif not vote and existing is not None:
        await session.delete(existing)
        await session.flush()

    await session.refresh(proposal, attribute_names=["votes"])
    return serialize_anime_proposal(proposal, client_id=client_id)


async def approve_anime_proposal(
    session: AsyncSession,
    proposal_id: str,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Approve an anime title request and immediately import/parse it via the admin importer pipeline."""
    proposal = (
        await session.execute(
            select(AnimeProposal)
            .where(AnimeProposal.id == proposal_id)
            .options(selectinload(AnimeProposal.votes))
        )
    ).scalar_one_or_none()
    if not proposal:
        raise HTTPException(status_code=404, detail="Запит на аніме не знайдено")
    if proposal.status != "pending":
        raise HTTPException(status_code=400, detail="Запит уже пройшов модерацію")

    if proposal.mal_id is not None:
        import_res = await import_mal_id_full(session, int(proposal.mal_id), import_themes=True)
    else:
        entry: dict[str, Any] = {
            "malId": proposal.mal_id,
            "hikkaSlug": proposal.hikka_slug,
            "title": proposal.title,
            "titleUa": proposal.title_ua,
            "titleJa": proposal.title_ja,
            "poster": proposal.poster,
            "source": "hikka",
            "themes": [],
        }
        if proposal.hikka_slug:
            det = await fetch_hikka_anime_detail(proposal.hikka_slug)
            if det:
                entry = {
                    **entry,
                    "malId": det.get("malId") or entry["malId"],
                    "title": det.get("title") or entry["title"],
                    "titleUa": det.get("titleUa") or entry["titleUa"],
                    "titleJa": det.get("titleJa") or entry["titleJa"],
                    "poster": det.get("poster") or entry["poster"],
                    "themes": det.get("themes") or [],
                }
        import_res = await import_anime_from_animethemes_entry(session, entry, enrich_hikka=True)

    proposal.frozen_votes_count = len(proposal.votes or [])
    proposal.status = "approved"
    proposal.moderated_at = utcnow()
    proposal.bound_anime_id = import_res.get("animeId")
    await session.flush()

    logger.info(
        "Anime proposal %s approved and imported as anime %s (+%s tracks)",
        proposal.id,
        proposal.bound_anime_id,
        import_res.get("tracksAdded", 0),
    )
    return serialize_anime_proposal(proposal), import_res


async def reject_anime_proposal(
    session: AsyncSession,
    proposal_id: str,
    reason: str | None = None,
) -> dict[str, Any]:
    proposal = (
        await session.execute(
            select(AnimeProposal)
            .where(AnimeProposal.id == proposal_id)
            .options(selectinload(AnimeProposal.votes))
        )
    ).scalar_one_or_none()
    if not proposal:
        raise HTTPException(status_code=404, detail="Запит на аніме не знайдено")
    if proposal.status != "pending":
        raise HTTPException(status_code=400, detail="Запит уже пройшов модерацію")

    proposal.frozen_votes_count = len(proposal.votes or [])
    proposal.status = "rejected"
    proposal.reject_reason = clean_optional_str(reason, 200) or "Без причини"
    proposal.moderated_at = utcnow()
    await session.flush()
    logger.info("Anime proposal %s rejected: %s", proposal.id, proposal.reject_reason)
    return serialize_anime_proposal(proposal)


async def delete_anime_proposal(session: AsyncSession, proposal_id: str) -> None:
    proposal = await session.get(AnimeProposal, proposal_id)
    if not proposal:
        raise HTTPException(status_code=404, detail="Запит на аніме не знайдено")
    if proposal.status == "pending":
        raise HTTPException(status_code=400, detail="Не можна видалити запит, який ще очікує модерації")
    await session.delete(proposal)
    await session.flush()
