"""Play history and request statistics aggregation."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import delete, desc, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.models import Anime, ListenLog, PlayLog, RequestLog, User, utcnow

MAX_RECENT_REQUESTS = 10
MAX_RECENT_PLAYS = 12
QUEUE_ACTION_EVENTS = ("order", "vote")


def _dt_to_ms(dt: datetime | None) -> int:
    if dt is None:
        return 0
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


async def record_play(
    session: AsyncSession,
    *,
    track_data: dict[str, Any],
    requested_by: str | None = None,
    requested_by_user_id: str | None = None,
) -> PlayLog:
    entry = PlayLog(
        track_id=track_data["id"],
        track_title=track_data["title"],
        artist_display=track_data["artistDisplay"],
        anime_id=track_data.get("animeId"),
        anime_title=track_data.get("animeTitle") or "",
        anime_poster=track_data.get("animePoster"),
        requested_by=requested_by,
        requested_by_user_id=requested_by_user_id,
        played_at=utcnow(),
    )
    session.add(entry)
    await session.flush()
    return entry


async def record_request_event(
    session: AsyncSession,
    *,
    track_data: dict[str, Any],
    nick: str,
    user_id: str | None = None,
    target: str | None = None,
    message: str | None = None,
    event_type: str = "vote",
) -> RequestLog:
    entry = RequestLog(
        track_id=track_data["id"],
        anime_id=track_data.get("animeId"),
        track_title=track_data["title"],
        artist_display=track_data["artistDisplay"],
        anime_title=track_data.get("animeTitle") or "",
        nick=nick or "Анонім",
        user_id=user_id,
        target=target,
        message=message,
        event_type=event_type,
        requested_at=utcnow(),
    )
    session.add(entry)
    await session.flush()
    return entry


async def record_user_listens(
    session: AsyncSession,
    *,
    play_log_id: int,
    user_ids: Iterable[str],
    track_id: str | None = None,
    anime_id: str | None = None,
) -> int:
    """Record unique user listens for a non-random PlayLog entry (idempotent per play_log_id + user_id)."""
    if not play_log_id:
        return 0
    unique_ids = list(dict.fromkeys(str(uid).strip() for uid in user_ids if uid and str(uid).strip()))
    if not unique_ids:
        return 0

    existing_rows = (
        await session.execute(
            select(ListenLog.user_id).where(
                ListenLog.play_log_id == play_log_id,
                ListenLog.user_id.in_(unique_ids),
            )
        )
    ).scalars().all()
    existing_set = {str(uid) for uid in existing_rows}
    missing_ids = [uid for uid in unique_ids if uid not in existing_set]
    if not missing_ids:
        return 0

    now = utcnow()
    entries = [
        ListenLog(
            play_log_id=play_log_id,
            user_id=uid,
            track_id=track_id,
            anime_id=anime_id,
            listened_at=now,
        )
        for uid in missing_ids
    ]
    try:
        async with session.begin_nested():
            session.add_all(entries)
            await session.flush()
        return len(entries)
    except IntegrityError:
        # Rare race condition: insert individually so non-conflicting rows still succeed
        inserted = 0
        for uid in missing_ids:
            try:
                async with session.begin_nested():
                    session.add(
                        ListenLog(
                            play_log_id=play_log_id,
                            user_id=uid,
                            track_id=track_id,
                            anime_id=anime_id,
                            listened_at=now,
                        )
                    )
                    await session.flush()
                inserted += 1
            except IntegrityError:
                pass
        return inserted


async def remove_pending_vote_request_log(
    session: AsyncSession,
    *,
    track_id: str | None,
    user_id: str | None,
    nick: str | None,
) -> bool:
    """Delete the latest 'order'/'vote' RequestLog entry when a user cancels an active queue vote."""
    if not track_id:
        return False
    clean_nick = (nick or "").strip() or "Анонім"
    stmt = select(RequestLog).where(
        RequestLog.track_id == track_id,
        RequestLog.event_type.in_(QUEUE_ACTION_EVENTS),
    )
    if user_id:
        stmt = stmt.where(RequestLog.user_id == user_id)
    else:
        stmt = stmt.where(RequestLog.user_id.is_(None), RequestLog.nick == clean_nick)
    row = (
        await session.execute(stmt.order_by(desc(RequestLog.requested_at), desc(RequestLog.id)).limit(1))
    ).scalar_one_or_none()
    if row is None:
        return False
    await session.delete(row)
    await session.flush()
    return True


async def reset_all_stats(session: AsyncSession) -> dict[str, int]:
    """Delete all play, request, and listening statistics without touching catalog, users, favorites, or chat."""
    res_listens = await session.execute(delete(ListenLog))
    res_requests = await session.execute(delete(RequestLog))
    res_plays = await session.execute(delete(PlayLog))
    await session.flush()
    return {
        "deletedListens": int(res_listens.rowcount or 0),
        "deletedRequests": int(res_requests.rowcount or 0),
        "deletedPlays": int(res_plays.rowcount or 0),
    }


async def backfill_legacy_order_events(session: AsyncSession) -> int:
    """Reclassify legacy `vote` RequestLog rows that were actually the requester's own orders -> `order`.

    Idempotent: safe to call on every startup.
    """
    rows = (
        await session.execute(
            select(RequestLog).order_by(RequestLog.requested_at.asc(), RequestLog.id.asc())
        )
    ).scalars().all()
    if not rows:
        return 0

    updated = 0
    open_by_actor: dict[tuple[str, str], list[RequestLog]] = defaultdict(list)

    for row in rows:
        if row.event_type == "vote" and (row.target or row.message):
            row.event_type = "order"
            updated += 1

        track_key = str(row.track_id or row.track_title or "")
        actor_key = f"u:{row.user_id}" if row.user_id else f"g:{(row.nick or '').strip().lower()}"
        pair = (track_key, actor_key)

        if row.event_type in QUEUE_ACTION_EVENTS:
            open_by_actor[pair].append(row)
        elif row.event_type == "played":
            stack = open_by_actor.get(pair)
            if stack:
                prev = stack.pop()
                if prev.event_type == "vote":
                    prev.event_type = "order"
                    updated += 1

    if updated:
        await session.flush()
    return updated


async def get_state_stats_summary(session: AsyncSession) -> dict[str, Any]:
    """Build lightweight stats block included in WebSocket `state` messages."""
    recent_req_rows = (
        await session.execute(
            select(RequestLog)
            .where(RequestLog.event_type == "played")
            .order_by(desc(RequestLog.requested_at))
            .limit(MAX_RECENT_REQUESTS)
        )
    ).scalars().all()

    recent_play_rows = (
        await session.execute(
            select(PlayLog).order_by(desc(PlayLog.played_at)).limit(MAX_RECENT_PLAYS)
        )
    ).scalars().all()

    counts_rows = (
        await session.execute(
            select(RequestLog.track_id, func.count(RequestLog.id))
            .where(RequestLog.event_type.in_(QUEUE_ACTION_EVENTS), RequestLog.track_id.is_not(None))
            .group_by(RequestLog.track_id)
        )
    ).all()

    play_counts_rows = (
        await session.execute(
            select(PlayLog.track_id, func.count(PlayLog.id))
            .where(PlayLog.requested_by.is_not(None), PlayLog.track_id.is_not(None))
            .group_by(PlayLog.track_id)
        )
    ).all()

    registered_users_count = int(
        (await session.execute(select(func.count(User.id)))).scalar() or 0
    )

    week_ago = utcnow() - timedelta(days=7)
    top_listen_row = (
        await session.execute(
            select(ListenLog.user_id, func.count(ListenLog.id).label("cnt"))
            .where(ListenLog.listened_at >= week_ago)
            .group_by(ListenLog.user_id)
            .order_by(desc("cnt"))
            .limit(1)
        )
    ).first()
    if top_listen_row is None:
        top_listen_row = (
            await session.execute(
                select(ListenLog.user_id, func.count(ListenLog.id).label("cnt"))
                .group_by(ListenLog.user_id)
                .order_by(desc("cnt"))
                .limit(1)
            )
        ).first()

    user_ids = {
        uid
        for uid in [
            *(r.user_id for r in recent_req_rows),
            *(p.requested_by_user_id for p in recent_play_rows),
            top_listen_row[0] if top_listen_row else None,
        ]
        if uid
    }
    users_by_id: dict[str, User] = {}
    if user_ids:
        u_rows = (await session.execute(select(User).where(User.id.in_(user_ids)))).scalars().all()
        users_by_id = {u.id: u for u in u_rows}

    top_listener = None
    if top_listen_row and top_listen_row[0] in users_by_id:
        tl_user = users_by_id[top_listen_row[0]]
        top_listener = {
            "username": tl_user.username,
            "avatar": tl_user.avatar,
            "tracksListened": int(top_listen_row[1] or 0),
        }

    return {
        "recentRequests": [
            {
                "trackId": r.track_id,
                "title": r.track_title,
                "artist": r.artist_display,
                "animeId": r.anime_id,
                "animeTitle": r.anime_title,
                "requestedBy": users_by_id[r.user_id].username if r.user_id and r.user_id in users_by_id else r.nick,
                "requestedByUsername": users_by_id[r.user_id].username if r.user_id and r.user_id in users_by_id else None,
                "requestedByAvatar": users_by_id[r.user_id].avatar if r.user_id and r.user_id in users_by_id else None,
                "target": r.target,
                "message": r.message,
                "requestedAt": _dt_to_ms(r.requested_at),
            }
            for r in recent_req_rows
        ],
        "recentPlays": [
            {
                "trackId": p.track_id,
                "title": p.track_title,
                "artist": p.artist_display,
                "animeId": p.anime_id,
                "animeTitle": p.anime_title,
                "animePoster": p.anime_poster,
                "requestedBy": (
                    users_by_id[p.requested_by_user_id].username
                    if p.requested_by_user_id and p.requested_by_user_id in users_by_id
                    else p.requested_by
                ),
                "requestedByUsername": (
                    users_by_id[p.requested_by_user_id].username
                    if p.requested_by_user_id and p.requested_by_user_id in users_by_id
                    else None
                ),
                "requestedByAvatar": (
                    users_by_id[p.requested_by_user_id].avatar
                    if p.requested_by_user_id and p.requested_by_user_id in users_by_id
                    else None
                ),
                "playedAt": _dt_to_ms(p.played_at),
            }
            for p in recent_play_rows
        ],
        "trackRequestCounts": {str(tid): int(cnt) for tid, cnt in counts_rows if tid},
        "trackPlayCounts": {str(tid): int(cnt) for tid, cnt in play_counts_rows if tid},
        "registeredUsersCount": registered_users_count,
        "topListener": top_listener,
    }


async def get_full_stats(session: AsyncSession) -> dict[str, Any]:
    """Return full aggregated non-random statistics for /api/stats (tracks, animes, top requesters)."""
    summary = await get_state_stats_summary(session)

    vote_rows = (
        await session.execute(
            select(RequestLog)
            .where(RequestLog.event_type.in_(QUEUE_ACTION_EVENTS))
            .order_by(desc(RequestLog.requested_at))
        )
    ).scalars().all()

    # Non-random play counts per track & anime
    played_track_rows = (
        await session.execute(
            select(PlayLog.track_id, func.count(PlayLog.id))
            .where(PlayLog.requested_by.is_not(None), PlayLog.track_id.is_not(None))
            .group_by(PlayLog.track_id)
        )
    ).all()
    track_play_counts = {str(tid): int(cnt) for tid, cnt in played_track_rows if tid}

    played_anime_rows = (
        await session.execute(
            select(PlayLog.anime_id, func.count(PlayLog.id))
            .where(PlayLog.requested_by.is_not(None), PlayLog.anime_id.is_not(None))
            .group_by(PlayLog.anime_id)
        )
    ).all()
    anime_play_counts = {str(aid): int(cnt) for aid, cnt in played_anime_rows if aid}

    total_played_orders = int(
        (
            await session.execute(
                select(func.count(PlayLog.id)).where(PlayLog.requested_by.is_not(None))
            )
        ).scalar_one()
        or 0
    )

    # Non-random listening counts per track and total
    listen_track_rows = (
        await session.execute(
            select(ListenLog.track_id, func.count(ListenLog.id))
            .where(ListenLog.track_id.is_not(None))
            .group_by(ListenLog.track_id)
        )
    ).all()
    track_listen_counts = {str(tid): int(cnt) for tid, cnt in listen_track_rows if tid}

    total_listens = int(
        (await session.execute(select(func.count(ListenLog.id)))).scalar_one() or 0
    )

    user_ids = {str(row.user_id) for row in vote_rows if row.user_id}
    users_by_id: dict[str, User] = {}
    if user_ids:
        u_rows = (await session.execute(select(User).where(User.id.in_(user_ids)))).scalars().all()
        users_by_id = {u.id: u for u in u_rows}

    anime_ids = {str(row.anime_id) for row in vote_rows if row.anime_id}
    posters_by_anime: dict[str, str | None] = {}
    if anime_ids:
        a_rows = (await session.execute(select(Anime).where(Anime.id.in_(anime_ids)))).scalars().all()
        posters_by_anime = {a.id: a.poster for a in a_rows}

    track_agg: dict[str, dict[str, Any]] = {}
    anime_agg: dict[str, dict[str, Any]] = {}
    track_req_map: dict[str, dict[str, dict[str, Any]]] = defaultdict(dict)
    anime_req_map: dict[str, dict[str, dict[str, Any]]] = defaultdict(dict)

    for row in vote_rows:
        ts_ms = _dt_to_ms(row.requested_at)
        linked_user = users_by_id.get(str(row.user_id)) if row.user_id else None
        if linked_user is not None:
            req_key = f"u:{linked_user.id}"
            nick_val = linked_user.username
            username_val: str | None = linked_user.username
            avatar_val: str | None = linked_user.avatar
        else:
            raw_nick = (row.nick or "Анонім").strip() or "Анонім"
            req_key = f"g:{raw_nick.lower()}"
            nick_val = raw_nick
            username_val = None
            avatar_val = None

        aid_str = str(row.anime_id) if row.anime_id else None
        anime_poster = posters_by_anime.get(aid_str) if aid_str else None

        if row.track_id:
            tid = str(row.track_id)
            if tid not in track_agg:
                track_agg[tid] = {
                    "trackId": tid,
                    "title": row.track_title,
                    "artist": row.artist_display,
                    "animeId": row.anime_id,
                    "animeTitle": row.anime_title,
                    "animePoster": anime_poster,
                    "totalRequests": 0,
                    "totalPlays": track_play_counts.get(tid, 0),
                    "totalListens": track_listen_counts.get(tid, 0),
                    "lastRequestedAt": ts_ms,
                }
            track_agg[tid]["totalRequests"] += 1
            track_agg[tid]["lastRequestedAt"] = max(track_agg[tid]["lastRequestedAt"], ts_ms)

            req_entry = track_req_map[tid].get(req_key)
            if req_entry is None:
                req_entry = {
                    "nick": nick_val,
                    "username": username_val,
                    "avatar": avatar_val,
                    "count": 0,
                    "lastRequestedAt": ts_ms,
                }
                track_req_map[tid][req_key] = req_entry
            req_entry["count"] += 1
            req_entry["lastRequestedAt"] = max(req_entry["lastRequestedAt"], ts_ms)

        anime_key = str(row.anime_id or row.anime_title or "unknown")
        if anime_key not in anime_agg:
            anime_agg[anime_key] = {
                "animeId": row.anime_id,
                "animeTitle": row.anime_title,
                "animePoster": anime_poster,
                "totalRequests": 0,
                "totalPlays": anime_play_counts.get(aid_str, 0) if aid_str else 0,
                "lastRequestedAt": ts_ms,
            }
        anime_agg[anime_key]["totalRequests"] += 1
        anime_agg[anime_key]["lastRequestedAt"] = max(anime_agg[anime_key]["lastRequestedAt"], ts_ms)

        a_req = anime_req_map[anime_key].get(req_key)
        if a_req is None:
            a_req = {
                "nick": nick_val,
                "username": username_val,
                "avatar": avatar_val,
                "count": 0,
                "lastRequestedAt": ts_ms,
            }
            anime_req_map[anime_key][req_key] = a_req
        a_req["count"] += 1
        a_req["lastRequestedAt"] = max(a_req["lastRequestedAt"], ts_ms)

    def _sort_requesters(req_dict: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
        return sorted(
            req_dict.values(),
            key=lambda x: (-x["count"], -x["lastRequestedAt"], x["nick"].lower()),
        )[:10]

    tracks_out = []
    for tid, item in track_agg.items():
        tracks_out.append({**item, "requesters": _sort_requesters(track_req_map[tid])})
    tracks_out.sort(key=lambda x: (-x["totalRequests"], -x["lastRequestedAt"], x["title"].lower()))

    animes_out = []
    for akey, item in anime_agg.items():
        animes_out.append({**item, "requesters": _sort_requesters(anime_req_map[akey])})
    animes_out.sort(key=lambda x: (-x["totalRequests"], -x["lastRequestedAt"], x["animeTitle"].lower()))

    return {
        **summary,
        "totalOrders": len(vote_rows),
        "totalPlayedOrders": total_played_orders,
        "totalListens": total_listens,
        "tracks": tracks_out,
        "animes": animes_out,
    }
