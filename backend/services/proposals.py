"""Song proposal submission, voting, and moderation workflows."""

from __future__ import annotations

import logging
from typing import Any

from fastapi import HTTPException, UploadFile
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from backend.db.models import Anime, AudioFile, ProposalVote, SongProposal, utcnow
from backend.services.catalog import (
    delete_audio_file_record,
    move_audio_pending_to_library,
    save_uploaded_audio,
    upsert_anime_track,
)
from backend.services.security import clean_optional_str, validate_optional_url
from backend.services.ytm import extract_video_id

logger = logging.getLogger(__name__)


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
    file: UploadFile | None = None,
) -> dict[str, Any]:
    clean_title = clean_optional_str(title, 60)
    clean_artist = clean_optional_str(artist, 60)
    if not clean_title or not clean_artist:
        raise HTTPException(status_code=400, detail="Назва пісні та виконавець обов'язкові")

    clean_nick = clean_optional_str(nick, 30) or "Анонім"
    clean_anime = clean_optional_str(anime, 100)
    clean_ytm = validate_optional_url(link_youtube_music, 150)
    clean_sp = validate_optional_url(link_spotify, 150)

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
