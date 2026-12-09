"""Guest (anonymous) identity persistence, nick-change cooldowns, similarity validation, and avatar colors."""

from __future__ import annotations

import hashlib
import math
import re
from collections import Counter
from collections.abc import Iterable
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from backend.db.models import (
    ChatMessage,
    GuestClientId,
    GuestIp,
    GuestNickHistory,
    GuestProfile,
    QueueVote,
    utcnow,
)
from backend.services.users import is_username_taken

ANONYMOUS_NICKS = frozenset({"", "анонім", "anonymous"})
GUEST_RESERVED_NICKS = frozenset({"admin", "system", "sakuradio", "me", "profile", "users"})
GUEST_NICK_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f<>\"'\\/@]")
_NON_ALNUM_RE = re.compile(r"[\W_]+", re.UNICODE)

GUEST_MAX_NICK_LEN = 30
GUEST_MIN_NICK_LEN = 2
GUEST_NICK_COOLDOWN_SECONDS = 4 * 3600  # 4 hours between nick changes
GUEST_SAME_NICK_COOLDOWN_SECONDS = 24 * 3600  # 24 hours before returning to same/similar nick
GUEST_MIN_NICK_DIFF_RATIO = 0.50  # Strictly > 50% difference required
MAX_GUEST_NICK_CHANGES_PER_IP_4H = 4  # Allows friends on shared NAT/Wi-Fi while blocking abuse
_LOCAL_IPS = frozenset({"", "unknown", "127.0.0.1", "::1"})
_HUE_CANDIDATES = tuple(range(0, 360, 10))  # 36 perceptually spaced OKLCH hues


class GuestNickError(Exception):
    """Domain validation error for guest nickname changes with an HTTP-compatible status code."""

    def __init__(self, message: str, *, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _dt_to_ms(dt: datetime | None) -> int | None:
    aware = _as_utc(dt)
    if aware is None:
        return None
    return int(aware.timestamp() * 1000)


def is_anonymous_nick(nick: str | None) -> bool:
    return str(nick or "").strip().casefold() in ANONYMOUS_NICKS


def normalize_guest_ip(ip: str | None) -> str | None:
    cleaned = str(ip or "").strip()[:64]
    if not cleaned or cleaned.lower() == "unknown":
        return None
    return cleaned


def clean_guest_nick_input(raw: str | None) -> str:
    return re.sub(r"\s+", " ", str(raw or "").strip())[:GUEST_MAX_NICK_LEN]


def normalize_nick_for_similarity(raw: str) -> str:
    """Casefold and strip non-alphanumeric separators so case/punctuation tweaks cannot evade similarity checks."""
    text = str(raw or "").strip().casefold()
    stripped = _NON_ALNUM_RE.sub("", text)
    return stripped or text


def longest_common_substring_len(a: str, b: str) -> int:
    """Compute length of the longest contiguous common substring in O(min(m, n)) space."""
    if not a or not b:
        return 0
    if len(a) < len(b):
        a, b = b, a
    prev = [0] * (len(b) + 1)
    best = 0
    for ch_a in a:
        curr = [0] * (len(b) + 1)
        for j, ch_b in enumerate(b, start=1):
            if ch_a == ch_b:
                val = prev[j - 1] + 1
                curr[j] = val
                if val > best:
                    best = val
        prev = curr
    return best


def nick_difference_ratio(old_nick: str, new_nick: str) -> float:
    """Return difference ratio in [0.0, 1.0] based on longest contiguous common substring (case-insensitive).

    Examples:
    - 'SakuraFan' -> 'NarutoFan': common contiguous chunk is 'fan' (3/9) -> diff = 0.667 (> 0.50, allowed)
    - 'SakuraFan' -> 'sakurafan': identical after casefold (9/9) -> diff = 0.000 (<= 0.50, blocked)
    - 'SakuraFan' -> 'SakuraFan1': common 'sakurafan' (9/10) -> diff = 0.100 (<= 0.50, blocked)
    """
    a = normalize_nick_for_similarity(old_nick)
    b = normalize_nick_for_similarity(new_nick)
    max_len = max(len(a), len(b))
    if max_len == 0:
        return 0.0
    lcs = longest_common_substring_len(a, b)
    return 1.0 - (lcs / max_len)


def format_remaining_uk(seconds: int) -> str:
    total_mins = max(1, int(math.ceil(max(0, seconds) / 60.0)))
    hours, mins = divmod(total_mins, 60)
    if hours > 0 and mins > 0:
        return f"{hours} год {mins} хв"
    if hours > 0:
        return f"{hours} год"
    return f"{mins} хв"


def _circular_hue_distance(h1: int, h2: int) -> int:
    diff = abs(h1 - h2) % 360
    return min(diff, 360 - diff)


def pick_distinct_avatar_hue(existing_hues: Iterable[int], *, seed: str = "") -> int:
    """Pick an OKLCH hue (0..350 step 10) maximizing angular distance from already-assigned guest hues."""
    used = [int(h) % 360 for h in existing_hues if h is not None]
    seed_idx = int(hashlib.sha256(seed.encode("utf-8")).hexdigest()[:8], 16) % len(_HUE_CANDIDATES)
    if not used:
        return _HUE_CANDIDATES[seed_idx]

    counts = Counter(used)
    min_usage = min(counts.get(h, 0) for h in _HUE_CANDIDATES)
    least_used = [h for h in _HUE_CANDIDATES if counts.get(h, 0) == min_usage]

    best_hue = least_used[0]
    best_score = (-1, -1)
    for idx, hue in enumerate(least_used):
        min_dist = min(_circular_hue_distance(hue, u) for u in used)
        # Deterministic tie-breaker rotated by seed so newly created guests vary nicely
        tie = -((idx - seed_idx) % len(least_used))
        score = (min_dist, tie)
        if score > best_score:
            best_score = score
            best_hue = hue
    return best_hue


def serialize_guest_brief(guest: GuestProfile | None, *, now: datetime | None = None) -> dict[str, Any] | None:
    if guest is None:
        return None
    ts = _as_utc(now) or utcnow()
    last_changed = _as_utc(guest.last_nick_changed_at)
    next_change_dt: datetime | None = None
    if last_changed is not None:
        candidate = last_changed + timedelta(seconds=GUEST_NICK_COOLDOWN_SECONDS)
        if candidate > ts:
            next_change_dt = candidate
    return {
        "nick": guest.current_nick or "",
        "avatarHue": int(guest.avatar_hue) % 360,
        "lastNickChangedAt": _dt_to_ms(last_changed),
        "nextNickChangeAt": _dt_to_ms(next_change_dt),
    }


async def get_guest_client_ids(session: AsyncSession, guest_id: str) -> list[str]:
    rows = (
        await session.execute(select(GuestClientId.client_id).where(GuestClientId.guest_id == guest_id))
    ).scalars().all()
    return [str(cid) for cid in rows if cid]


async def get_guest_id_for_client(session: AsyncSession, client_id: str | None) -> str | None:
    clean_cid = (client_id or "").strip()
    if not clean_cid:
        return None
    return (
        await session.execute(select(GuestClientId.guest_id).where(GuestClientId.client_id == clean_cid))
    ).scalar_one_or_none()


async def _upsert_guest_ip(
    session: AsyncSession,
    guest_id: str,
    clean_ip: str | None,
    ts: datetime,
) -> None:
    if not clean_ip:
        return
    existing = await session.get(GuestIp, {"guest_id": guest_id, "ip_address": clean_ip})
    if existing is None:
        try:
            async with session.begin_nested():
                session.add(
                    GuestIp(
                        guest_id=guest_id,
                        ip_address=clean_ip,
                        first_seen_at=ts,
                        last_seen_at=ts,
                    )
                )
                await session.flush()
        except IntegrityError:
            existing = await session.get(GuestIp, {"guest_id": guest_id, "ip_address": clean_ip})
            if existing is not None:
                existing.last_seen_at = ts
    else:
        existing.last_seen_at = ts


async def _find_guest_by_ip_and_nick(
    session: AsyncSession,
    *,
    clean_ip: str,
    candidate_nick: str,
    exclude_guest_id: str | None = None,
) -> GuestProfile | None:
    """Match a returning guest with a new client_id when their IP and nick (or nick history) match."""
    cand_norm = candidate_nick.casefold()
    ip_stmt = select(GuestIp.guest_id).where(GuestIp.ip_address == clean_ip)
    if exclude_guest_id:
        ip_stmt = ip_stmt.where(GuestIp.guest_id != exclude_guest_id)
    ip_guest_ids = (await session.execute(ip_stmt)).scalars().all()
    if not ip_guest_ids:
        return None

    # 1. Exact current_nick match on this IP
    exact_current = (
        await session.execute(
            select(GuestProfile)
            .where(
                GuestProfile.id.in_(ip_guest_ids),
                GuestProfile.current_nick_normalized == cand_norm,
            )
            .order_by(GuestProfile.last_seen_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if exact_current is not None:
        return exact_current

    # 2. Exact match in nick history for any guest seen from this IP
    hist_guest_id = (
        await session.execute(
            select(GuestNickHistory.guest_id)
            .where(
                GuestNickHistory.guest_id.in_(ip_guest_ids),
                GuestNickHistory.nick_normalized == cand_norm,
            )
            .order_by(GuestNickHistory.changed_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if hist_guest_id is not None:
        matched = await session.get(GuestProfile, hist_guest_id)
        if matched is not None:
            return matched

    # 3. High-similarity (<= 50% difference) match against a profile's current_nick on this IP
    profiles = (
        await session.execute(
            select(GuestProfile)
            .where(
                GuestProfile.id.in_(ip_guest_ids),
                GuestProfile.current_nick.is_not(None),
            )
            .order_by(GuestProfile.last_seen_at.desc())
        )
    ).scalars().all()
    for prof in profiles:
        if prof.current_nick and nick_difference_ratio(prof.current_nick, candidate_nick) <= GUEST_MIN_NICK_DIFF_RATIO:
            return prof

    return None


async def resolve_or_create_guest(
    session: AsyncSession,
    *,
    client_id: str,
    client_ip: str | None = None,
    candidate_nick: str | None = None,
    now: datetime | None = None,
) -> GuestProfile:
    """Resolve an existing GuestProfile by client_id or (IP + nick match), or create a new one with a distinct hue."""
    clean_cid = (client_id or "").strip()[:64]
    if not clean_cid:
        raise GuestNickError("Відсутній ідентифікатор клієнта", status_code=400)

    ts = _as_utc(now) or utcnow()
    clean_ip = normalize_guest_ip(client_ip)
    clean_nick = clean_guest_nick_input(candidate_nick)

    link = (
        await session.execute(
            select(GuestClientId)
            .where(GuestClientId.client_id == clean_cid)
            .options(selectinload(GuestClientId.guest))
        )
    ).scalar_one_or_none()

    if link is not None and link.guest is not None:
        guest = link.guest
        # If this client_id only has a fresh unnamed anonymous profile and now supplies a nick
        # matching an existing guest from the same IP, merge into the original GuestProfile.
        if (
            clean_ip
            and not is_anonymous_nick(clean_nick)
            and guest.current_nick is None
            and guest.last_nick_changed_at is None
        ):
            matched = await _find_guest_by_ip_and_nick(
                session,
                clean_ip=clean_ip,
                candidate_nick=clean_nick,
                exclude_guest_id=guest.id,
            )
            if matched is not None:
                temp_id = guest.id
                await session.execute(
                    update(ChatMessage).where(ChatMessage.guest_id == temp_id).values(guest_id=matched.id)
                )
                await session.execute(
                    update(GuestClientId).where(GuestClientId.guest_id == temp_id).values(guest_id=matched.id)
                )
                temp_ips = (
                    await session.execute(select(GuestIp.ip_address).where(GuestIp.guest_id == temp_id))
                ).scalars().all()
                for tip in temp_ips:
                    await _upsert_guest_ip(session, matched.id, tip, ts)
                await session.delete(guest)
                await session.flush()
                guest = matched

        link.last_seen_at = ts
        if clean_ip:
            link.last_ip = clean_ip
        guest.last_seen_at = ts
        await _upsert_guest_ip(session, guest.id, clean_ip, ts)
        await session.flush()
        return guest

    guest: GuestProfile | None = None
    if clean_ip and not is_anonymous_nick(clean_nick):
        guest = await _find_guest_by_ip_and_nick(
            session,
            clean_ip=clean_ip,
            candidate_nick=clean_nick,
        )

    created_new_profile = False
    if guest is None:
        existing_hues = (await session.execute(select(GuestProfile.avatar_hue))).scalars().all()
        hue = pick_distinct_avatar_hue(existing_hues, seed=clean_cid)
        guest = GuestProfile(
            current_nick=None,
            current_nick_normalized=None,
            avatar_hue=hue,
            last_nick_changed_at=None,
            first_seen_at=ts,
            last_seen_at=ts,
        )
        session.add(guest)
        await session.flush()
        created_new_profile = True
    else:
        guest.last_seen_at = ts

    try:
        async with session.begin_nested():
            session.add(
                GuestClientId(
                    client_id=clean_cid,
                    guest_id=guest.id,
                    last_ip=clean_ip,
                    created_at=ts,
                    last_seen_at=ts,
                )
            )
            await session.flush()
    except IntegrityError:
        # Concurrent first-load request (e.g., GET /api/session + WS /ws) already inserted this client_id
        if created_new_profile:
            await session.delete(guest)
            await session.flush()
        existing_link = (
            await session.execute(
                select(GuestClientId)
                .where(GuestClientId.client_id == clean_cid)
                .options(selectinload(GuestClientId.guest))
            )
        ).scalar_one()
        guest = existing_link.guest
        existing_link.last_seen_at = ts
        if clean_ip:
            existing_link.last_ip = clean_ip
        guest.last_seen_at = ts

    await _upsert_guest_ip(session, guest.id, clean_ip, ts)
    await session.flush()
    return guest


async def _sync_guest_messages_and_votes(
    session: AsyncSession,
    *,
    guest: GuestProfile,
    client_ids: list[str],
    display_nick: str,
) -> tuple[list[str], bool]:
    """Propagate guest's current nick & guest_id to all their guest chat messages and active queue votes."""
    filters = [ChatMessage.guest_id == guest.id]
    if client_ids:
        filters.append(ChatMessage.client_id.in_(client_ids))

    msg_rows = (
        await session.execute(
            select(ChatMessage).where(
                ChatMessage.user_id.is_(None),
                or_(*filters),
            )
        )
    ).scalars().all()

    updated_msg_ids: list[str] = []
    for row in msg_rows:
        changed_row = False
        if row.guest_id != guest.id:
            row.guest_id = guest.id
            changed_row = True
        if row.nick != display_nick:
            row.nick = display_nick
            changed_row = True
        if changed_row:
            updated_msg_ids.append(row.id)

    queue_updated = False
    if client_ids:
        vote_rows = (
            await session.execute(
                select(QueueVote).where(
                    QueueVote.user_id.is_(None),
                    QueueVote.client_id.in_(client_ids),
                )
            )
        ).scalars().all()
        for vote in vote_rows:
            if vote.nick != display_nick:
                vote.nick = display_nick
                queue_updated = True

    if updated_msg_ids or queue_updated:
        await session.flush()

    return updated_msg_ids, queue_updated


async def change_guest_nick(
    session: AsyncSession,
    *,
    client_id: str,
    client_ip: str | None = None,
    new_nick_raw: str = "",
    now: datetime | None = None,
) -> dict[str, Any]:
    """Validate and apply a guest nickname change with 4h/24h cooldowns, >50% diff check, and full chat sync."""
    ts = _as_utc(now) or utcnow()
    clean_ip = normalize_guest_ip(client_ip)
    cleaned = clean_guest_nick_input(new_nick_raw)

    if is_anonymous_nick(cleaned):
        target_nick: str | None = None
        target_norm: str | None = None
        target_display = "Анонім"
    else:
        if len(cleaned) < GUEST_MIN_NICK_LEN or len(cleaned) > GUEST_MAX_NICK_LEN:
            raise GuestNickError(
                f"Нікнейм має містити від {GUEST_MIN_NICK_LEN} до {GUEST_MAX_NICK_LEN} символів",
                status_code=400,
            )
        if GUEST_NICK_CONTROL_RE.search(cleaned):
            raise GuestNickError("Нікнейм містить недопустимі символи", status_code=400)
        norm = cleaned.casefold()
        if norm in GUEST_RESERVED_NICKS:
            raise GuestNickError("Цей нікнейм зарезервований системою", status_code=400)
        if await is_username_taken(session, cleaned):
            raise GuestNickError(
                "Цей нікнейм належить зареєстрованому учаснику. Оберіть інший або увійдіть у профіль.",
                status_code=409,
            )
        target_nick = cleaned
        target_norm = norm
        target_display = cleaned

    guest = await resolve_or_create_guest(
        session,
        client_id=client_id,
        client_ip=clean_ip,
        candidate_nick=target_nick,
        now=ts,
    )
    client_ids = await get_guest_client_ids(session, guest.id)

    # Idempotent no-op when setting the exact same nick already active on the profile
    if (guest.current_nick or None) == target_nick:
        updated_msg_ids, queue_updated = await _sync_guest_messages_and_votes(
            session,
            guest=guest,
            client_ids=client_ids,
            display_nick=target_display,
        )
        return {
            "guest": guest,
            "clientIds": client_ids,
            "updatedMessageIds": updated_msg_ids,
            "queueUpdated": queue_updated,
            "changed": False,
            "displayNick": target_display,
        }

    # 1. General 4-hour cooldown between nick changes
    last_changed = _as_utc(guest.last_nick_changed_at)
    if last_changed is not None:
        elapsed = (ts - last_changed).total_seconds()
        if elapsed < GUEST_NICK_COOLDOWN_SECONDS:
            remaining = max(1, int(math.ceil(GUEST_NICK_COOLDOWN_SECONDS - elapsed)))
            raise GuestNickError(
                f"Змінювати нік можна не частіше ніж раз на 4 години. Спробуйте через {format_remaining_uk(remaining)}.",
                status_code=429,
            )

    # 2. Anti-abuse IP limit across different client_ids on the same non-local IP within 4 hours
    if clean_ip and clean_ip not in _LOCAL_IPS:
        cutoff_4h = ts - timedelta(seconds=GUEST_NICK_COOLDOWN_SECONDS)
        other_ip_changes = int(
            (
                await session.execute(
                    select(func.count(GuestNickHistory.id)).where(
                        GuestNickHistory.ip_address == clean_ip,
                        GuestNickHistory.guest_id != guest.id,
                        GuestNickHistory.changed_at >= cutoff_4h,
                    )
                )
            ).scalar_one()
            or 0
        )
        if other_ip_changes >= MAX_GUEST_NICK_CHANGES_PER_IP_4H:
            raise GuestNickError(
                "Занадто багато змін ніку з вашої мережі за останні 4 години. Спробуйте пізніше.",
                status_code=429,
            )

    # 3. > 50% difference requirement against current nick (case-insensitive, contiguous-substring-based)
    if guest.current_nick and target_nick is not None:
        diff_ratio = nick_difference_ratio(guest.current_nick, target_nick)
        if diff_ratio <= GUEST_MIN_NICK_DIFF_RATIO:
            raise GuestNickError(
                "Новий нік занадто схожий на поточний (потрібно понад 50% відмінностей без урахування регістру).",
                status_code=400,
            )

    # 4. 24-hour cooldown before returning to the same or too-similar nick from history
    if target_nick is not None:
        cutoff_24h = ts - timedelta(seconds=GUEST_SAME_NICK_COOLDOWN_SECONDS)
        recent_history = (
            await session.execute(
                select(GuestNickHistory)
                .where(
                    GuestNickHistory.guest_id == guest.id,
                    GuestNickHistory.changed_at >= cutoff_24h,
                )
                .order_by(GuestNickHistory.changed_at.desc())
            )
        ).scalars().all()
        for entry in recent_history:
            if is_anonymous_nick(entry.nick):
                continue
            if entry.nick_normalized == target_norm or (
                nick_difference_ratio(entry.nick, target_nick) <= GUEST_MIN_NICK_DIFF_RATIO
            ):
                entry_ts = _as_utc(entry.changed_at) or ts
                elapsed_24 = (ts - entry_ts).total_seconds()
                remaining_24 = max(1, int(math.ceil(GUEST_SAME_NICK_COOLDOWN_SECONDS - elapsed_24)))
                raise GuestNickError(
                    f"На цей або дуже схожий нік можна повернутися не частіше ніж раз на добу. Спробуйте через {format_remaining_uk(remaining_24)}.",
                    status_code=429,
                )

    # Commit the guest profile mutation & history log
    guest.current_nick = target_nick
    guest.current_nick_normalized = target_norm
    guest.last_nick_changed_at = ts
    guest.last_seen_at = ts

    session.add(
        GuestNickHistory(
            guest_id=guest.id,
            nick=target_display,
            nick_normalized=target_display.casefold(),
            ip_address=clean_ip,
            client_id=client_id.strip()[:64],
            changed_at=ts,
        )
    )
    await session.flush()

    updated_msg_ids, queue_updated = await _sync_guest_messages_and_votes(
        session,
        guest=guest,
        client_ids=client_ids,
        display_nick=target_display,
    )

    return {
        "guest": guest,
        "clientIds": client_ids,
        "updatedMessageIds": updated_msg_ids,
        "queueUpdated": queue_updated,
        "changed": True,
        "displayNick": target_display,
    }
