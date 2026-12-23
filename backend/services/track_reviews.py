"""Version-specific listener feedback and moderated edits to existing tracks."""
from __future__ import annotations

import json
import re
from datetime import timezone
from urllib.parse import urlsplit

from fastapi import HTTPException, Request
from sqlalchemy import case, func, or_, select, text
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from backend.db.models import (
    GuestClientId, GuestProfile, RewardLedger, Track, TrackArtist, TrackReport, TrackReviewVote as Vote, User,
)
from backend.schemas.api import TrackReportRequest
from backend.services.catalog import (
    load_track_with_relations, parse_artist_names_csv, replace_track_artists,
    review_version, serialize_track, set_track_recording,
)
from backend.services.notifications import create_notification
from backend.services.rewards import add_ledger
from backend.services.security import (
    extract_admin_session, extract_session, get_client_id_from_request, require_admin, require_user,
)
from backend.services.ytm import YTMTransientError, extract_video_id, ytm_watch_url

CORRECTION_OPERATION = "track_correction:"


def listener_key(request: Request) -> str:
    admin, _ = extract_admin_session(request)
    if admin:
        return "admin:" + str(require_admin(request).get("uid") or "env")
    payload, _ = extract_session(request)
    if payload:
        return "user:" + str(require_user(request)["uid"])
    client_id = get_client_id_from_request(request)
    if not client_id:
        raise HTTPException(400, "Відсутній ідентифікатор слухача")
    return "guest:" + client_id


async def review_track(session: AsyncSession, track_id: str, version: str | None = None) -> Track:
    track = await load_track_with_relations(session, track_id)
    if not track or (track.is_banned and not track.ban_visible):
        raise HTTPException(404, "Трек не знайдено в каталозі")
    if version and review_version(track) != version:
        raise HTTPException(409, "Трек уже змінився. Перегляньте оновлені дані.")
    return track


async def vote(session, track_id, voter, body):
    if voter.startswith("admin:"):
        raise HTTPException(403, "Адміністратор підтверджує трек напряму")
    await session.execute(text("BEGIN IMMEDIATE"))
    track = await review_track(session, track_id, body.version)
    if track.verified_version == body.version:
        raise HTTPException(409, "Адміністратор уже підтвердив цю версію")
    values = dict(version=body.version, correct=body.correct)
    stmt = insert(Vote).values(track_id=track_id, voter=voter, **values)
    await session.execute(stmt.on_conflict_do_update(index_elements=[Vote.track_id, Vote.voter], set_=values))
    await session.commit()


def proposed_mood_changes(track: Track, body: TrackReportRequest) -> dict:
    from backend.services.mood import normalize_mood

    changes = {}
    if body.mood and body.mood.strip():
        mood = normalize_mood(body.mood)
        if mood is None:
            raise HTTPException(400, "Непідтримуване значення настрою")
        if mood == track.mood and track.mood_locked:
            raise HTTPException(400, "Цей настрій уже верифіковано")
        if mood != track.mood:
            changes["mood"] = mood
    if not changes and not body.note.strip():
        raise HTTPException(400, "Оберіть інший настрій або опишіть проблему")
    return changes


def proposed_changes(track: Track, body: TrackReportRequest) -> dict:
    if body.kind == "mood":
        return proposed_mood_changes(track, body)
    changes = {}
    if body.youtubeMusic.strip():
        raw = body.youtubeMusic.strip()
        try:
            url = urlsplit(raw)
            valid = url.scheme in {"http", "https"} and url.hostname in {
                "youtube.com", "www.youtube.com", "music.youtube.com", "m.youtube.com", "youtu.be",
            }
        except ValueError:
            valid = False
        vid = extract_video_id(raw) if valid else None
        if not vid:
            raise HTTPException(400, "Вкажіть посилання на трек у YouTube або YouTube Music")
        if vid != track.ytm_video_id:
            changes["youtubeMusic"] = ytm_watch_url(vid)
    if body.spotify.strip():
        match = re.fullmatch(r"https://open\.spotify\.com/(?:intl-[\w-]+/)?track/([a-zA-Z0-9]{22})(?:\?.*)?",
                             body.spotify.strip())
        if not match:
            raise HTTPException(400, "Вкажіть посилання на трек у Spotify")
        link = f"https://open.spotify.com/track/{match[1]}"
        if link != (track.link_spotify or "").split("?")[0]:
            changes["spotify"] = link
    if body.title.strip() and body.title.strip() != track.title:
        changes["title"] = body.title.strip()
    if body.album.strip() and body.album.strip() != track.album:
        changes["album"] = body.album.strip()
    if body.type and body.type != track.type:
        changes["type"] = body.type
    kind = body.type or track.type
    if body.typeNumber is not None and body.typeNumber != track.type_number:
        if kind not in {"OP", "ED"}:
            raise HTTPException(400, "Номер теми можна вказати лише для OP або ED")
        changes["typeNumber"] = body.typeNumber
    if body.episode is not None and body.episode != track.episode:
        if kind != "OST":
            raise HTTPException(400, "Епізод можна вказати лише для OST")
        changes["episode"] = body.episode
    if body.part is not None and body.part != track.part:
        changes["part"] = body.part
    if body.partLabel.strip() and body.partLabel.strip() != track.part_label:
        changes["partLabel"] = body.partLabel.strip()
    if body.artist.strip():
        names = parse_artist_names_csv(body.artist)
        if not names or any(len(name) > 200 for name in names):
            raise HTTPException(400, "Перевірте імена виконавців")
        if names != [link.artist.name for link in track.artist_links]:
            changes["artist"] = ", ".join(names)
    if not changes and not body.note.strip():
        raise HTTPException(400, "Опишіть проблему або запропонуйте зміни")
    return changes


async def submit_report(session, track_id, reporter, body):
    await session.execute(text("BEGIN IMMEDIATE"))
    track = await review_track(session, track_id, body.version)
    changes = proposed_changes(track, body)
    stmt = insert(TrackReport).values(
        track_id=track.id, reporter=reporter, version=body.version, changes=json.dumps(changes),
        note=body.note.strip(), played_video_id=None if body.kind == "mood" else body.playedVideoId,
        kind=body.kind,
    ).on_conflict_do_nothing()
    if not (await session.execute(stmt)).rowcount:
        raise HTTPException(409, "Ваша скарга на цю версію вже на розгляді")
    await session.commit()


def _report_author(reporter: str, username: str | None, guest_nick: str | None) -> dict:
    if username:
        return {"name": username, "username": username}
    if reporter.startswith("guest:"):
        name = f"Гість · {guest_nick}" if guest_nick else "Гість"
    elif reporter.startswith("admin:"):
        name = "Адміністратор"
    else:
        name = "Видалений профіль"
    return {"name": name, "username": None}


def _report_query():
    # Split the stored key on the report side so the joined primary keys stay indexed.
    reporter = TrackReport.reporter
    user_id = case(
        (reporter.startswith("user:"), func.substr(reporter, len("user:") + 1)),
        (reporter.startswith("admin:"), func.substr(reporter, len("admin:") + 1)),
    )
    client_id = case((reporter.startswith("guest:"), func.substr(reporter, len("guest:") + 1)))
    return (
        select(TrackReport, RewardLedger.id.is_not(None), User.username, GuestProfile.current_nick)
        .outerjoin(RewardLedger, RewardLedger.operation == CORRECTION_OPERATION + TrackReport.id)
        .outerjoin(User, User.id == user_id)
        .outerjoin(GuestClientId, GuestClientId.client_id == client_id)
        .outerjoin(GuestProfile, GuestProfile.id == GuestClientId.guest_id)
        .order_by(TrackReport.created_at.desc(), TrackReport.id.desc())
    )


async def list_reviews(session: AsyncSession, actor: str) -> list[dict]:
    admin = actor.startswith("admin:")
    reports = _report_query()
    if admin:
        reports = reports.where(TrackReport.status == "pending")
    else:
        reports = reports.where(TrackReport.reporter == actor).limit(50)
    return await _review_items(session, reports, include_votes=admin)


async def admin_report_history(session: AsyncSession, status: str, page: int) -> dict:
    page_size = 25
    condition = TrackReport.status == status
    total = await session.scalar(select(func.count()).select_from(TrackReport).where(condition))
    pages = max(1, (total + page_size - 1) // page_size)
    page = min(page, pages)
    reports = _report_query().where(condition).offset((page - 1) * page_size).limit(page_size)
    items = await _review_items(session, reports, history=True)
    return {"items": items, "total": total, "page": page, "pages": pages}


async def admin_verifications(session: AsyncSession, kind: str, page: int, q: str = "") -> dict:
    page_size = 25
    needle = q.strip().lower()

    vote_rows = await session.execute(
        select(Vote.track_id, Vote.version, Vote.correct, func.count())
        .group_by(Vote.track_id, Vote.version, Vote.correct)
    )
    vote_counts: dict[tuple[str, str, bool], int] = {}
    voted_track_ids: set[str] = set()
    for tid, ver, correct, cnt in vote_rows:
        vote_counts[(tid, ver, bool(correct))] = int(cnt)
        voted_track_ids.add(tid)

    if kind == "verified":
        query = select(Track).where(Track.verified_version.is_not(None))
    else:
        if not voted_track_ids:
            return {"items": [], "total": 0, "page": 1, "pages": 1}
        query = select(Track).where(Track.id.in_(voted_track_ids))

    tracks = await session.scalars(
        query.options(
            selectinload(Track.anime),
            selectinload(Track.release),
            selectinload(Track.audio_file),
            selectinload(Track.artist_links).selectinload(TrackArtist.artist),
        )
    )

    matched = []
    for track in tracks:
        if track.is_banned and not track.ban_visible:
            continue
        data = serialize_track(track)
        ver = data["reviewVersion"]
        positive = vote_counts.get((track.id, ver, True), 0)
        negative = vote_counts.get((track.id, ver, False), 0)
        if kind == "verified":
            if not data["verified"]:
                continue
        else:
            if positive + negative == 0:
                continue
        if needle:
            haystack = " ".join(
                filter(
                    None,
                    [
                        data.get("title"),
                        data.get("artistDisplay"),
                        data.get("animeTitle"),
                        data.get("animeOriginalTitle"),
                        data.get("releaseTitle"),
                    ],
                )
            ).lower()
            if needle not in haystack:
                continue
        matched.append(
            {
                "track": data,
                "reports": [],
                "positive": positive,
                "negative": negative,
                "totalVotes": positive + negative,
            }
        )

    if kind == "verified":
        matched.sort(key=lambda it: (it["track"].get("animeTitle") or "", it["track"].get("title") or ""))
    else:
        matched.sort(key=lambda it: (-it["totalVotes"], -it["negative"], it["track"].get("title") or ""))

    total = len(matched)
    pages = max(1, (total + page_size - 1) // page_size)
    page = min(page, pages)
    start = (page - 1) * page_size
    return {"items": matched[start : start + page_size], "total": total, "page": page, "pages": pages}


async def _review_items(session: AsyncSession, reports, *, include_votes=False, history=False) -> list[dict]:
    grouped = {}
    for report, rewarded, username, nick in await session.execute(reports):
        author = _report_author(report.reporter, username, nick)
        grouped.setdefault(report.track_id, []).append((report, rewarded, author))

    counts = {}
    if include_votes:
        # Don't hydrate every previously disputed recording on every moderation visit.
        totals = (
            select(Vote.track_id, Vote.version, Vote.correct, func.count())
            .join(Track, Track.id == Vote.track_id)
            .where(or_(Track.verified_version.is_(None), Track.verified_version != Vote.version,
                       Track.id.in_(grouped.keys())))
            .group_by(Vote.track_id, Vote.version, Vote.correct)
        )
        for tid, version, correct, count in await session.execute(totals):
            counts[tid, version, correct] = count
            if not correct:
                grouped.setdefault(tid, [])
    if not grouped:
        return []
    tracks = await session.scalars(select(Track).where(Track.id.in_(grouped.keys())).options(
        selectinload(Track.anime), selectinload(Track.release), selectinload(Track.audio_file),
        selectinload(Track.artist_links).selectinload(TrackArtist.artist),
    ))
    by_id = {track.id: track for track in tracks}
    items = []
    for tid, rows in grouped.items():
        track = by_id.get(tid)
        if not track or (not history and track.is_banned and not track.ban_visible):
            continue
        data = serialize_track(track)
        version = data["reviewVersion"]
        negative = counts.get((tid, version, False), 0)
        if not rows and (data["verified"] or not negative):
            continue
        item = {"track": data, "reports": [
            {"id": row.id, "kind": row.kind or "track", "changes": json.loads(row.changes), "note": row.note,
             "status": row.status, "stale": row.kind != "mood" and row.version != version,
             "playedVideoId": row.played_video_id,
             "createdAt": row.created_at.replace(tzinfo=timezone.utc).isoformat(),
             "author": author, "rewarded": rewarded}
            for row, rewarded, author in rows
        ]}
        if include_votes:
            item.update(positive=counts.get((tid, version, True), 0), negative=negative)
        items.append(item)
    if include_votes:
        items.sort(key=lambda item: item["negative"], reverse=True)
    return items


async def _reward_correction(session, report: TrackReport, track: Track, moderator_id: str | None):
    if not report.reporter.startswith("user:"):
        return None
    if report.kind != "mood" and track.verified_version == report.version:
        return None
    author_id = report.reporter.removeprefix("user:")
    if author_id == moderator_id:
        return None
    author = await session.get(User, author_id)
    what = "настрою треку" if report.kind == "mood" else "треку"
    if not author or not await add_ledger(
        session, author, "track_correction", blossom_delta=1,
        note=f"Виправлення {what} «{track.title}»", operation=CORRECTION_OPERATION + report.id,
    ):
        return None
    notification = await create_notification(
        session, user_id=author.id, kind="system", title="Ви отримали 1 пелюстку",
        body=f"Адміністратор схвалив ваше виправлення {what} «{track.title}».",
        link="/requests?tab=reports",
    )
    return author.id, notification


async def _apply_mood_report(session, report: TrackReport, moderator_id: str | None):
    changes = json.loads(report.changes)
    track = await review_track(session, report.track_id)
    if "mood" in changes:
        track.mood = changes["mood"]
        track.mood_locked = True
    reward = await _reward_correction(session, report, track, moderator_id) if changes else None
    await session.commit()
    if not changes:
        return None
    return track, False, set(), reward


async def moderate_report(session, report_id, approve, ytm, *, moderator_id=None):
    report = await session.get(TrackReport, report_id)
    if not report:
        raise HTTPException(404, "Скаргу не знайдено")
    if report.status != "pending":
        raise HTTPException(409, "Скаргу вже розглянуто")
    changes = json.loads(report.changes) if approve else {}
    vid = extract_video_id(changes.get("youtubeMusic"))
    # Never hold a write lock during YouTube I/O. Reload and check both records afterwards.
    await session.rollback()
    if vid:
        try:
            stream = await ytm.extract_stream_info(vid)
        except YTMTransientError as exc:
            raise HTTPException(503, "YouTube тимчасово недоступний. Спробуйте пізніше.") from exc
        if not stream:
            raise HTTPException(422, "Не вдалося відтворити запропонований трек на YouTube")

    await session.execute(text("BEGIN IMMEDIATE"))
    report = await session.get(TrackReport, report_id, populate_existing=True)
    if not report or report.status != "pending":
        raise HTTPException(409, "Скаргу вже розглянуто або видалено")
    report.status = "approved" if approve else "rejected"
    if approve and report.kind == "mood":
        return await _apply_mood_report(session, report, moderator_id)
    affected = set()
    if changes:
        track = await review_track(session, report.track_id, report.version)
        if vid:
            set_track_recording(track, vid, stream)
        if "spotify" in changes:
            track.link_spotify = changes["spotify"]
        if "title" in changes:
            track.title = changes["title"]
        if "album" in changes:
            track.album = changes["album"]
        if "type" in changes:
            track.type = changes["type"]
            if track.type == "OST":
                track.type_number = None
            else:
                track.episode = None
        if "typeNumber" in changes:
            track.type_number = changes["typeNumber"]
        if "episode" in changes:
            track.episode = changes["episode"]
        if "part" in changes:
            track.part = changes["part"]
        if "partLabel" in changes:
            track.part_label = changes["partLabel"]
        if "artist" in changes:
            affected = await replace_track_artists(session, track, changes["artist"])
        await session.flush()
        track = await review_track(session, track.id)
        track.verified_version = review_version(track)
        reward = await _reward_correction(session, report, track, moderator_id)
    await session.commit()
    if not changes:
        return None
    return track, bool(vid and not track.audio_file_id), affected, reward
