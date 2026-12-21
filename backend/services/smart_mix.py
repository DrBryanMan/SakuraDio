"""Room-aware Smart Mix scoring engine (privacy-respecting, zero external API calls)."""

from __future__ import annotations

import logging
import math
import random
import time
from collections import Counter, defaultdict
from dataclasses import dataclass, field, replace
from datetime import timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.models import (
    Anime,
    Artist,
    ListenLog,
    RequestLog,
    Track,
    TrackArtist,
    User,
    UserFavorite,
    UserFavoriteArtist,
    utcnow,
)
from backend.services.catalog import parse_genres_json
from backend.services.profile_extras import effective_privacy

logger = logging.getLogger(__name__)

VALID_AUTO_MIX_MODES: tuple[str, ...] = ("random", "smart_mix")
DEFAULT_SMART_MIX_EXPLORATION = 0.30
RECENT_REQUEST_DAYS = 60
RECENT_LISTEN_HOURS = 48
META_CACHE_MAX_ENGINES = 8
PROFILE_CACHE_TTL_SEC = 45.0

# Scoring weights (transparent & easy to tune)
W_DIRECT_FAV = 3.0
W_OVERLAP = 1.5
W_ARTIST = 2.0
W_RECENT_REQ = 1.2
W_VIBE = 1.5
W_FATIGUE = 1.0

# Single-listener adjustment so one listener still discovers related tracks
SINGLE_LISTENER_FAV_SCALE = 0.55


@dataclass(frozen=True, slots=True)
class TrackMeta:
    track_id: str
    anime_id: str | None
    artist_ids: frozenset[str]
    genres: frozenset[str]
    studio: str | None
    decade: int | None
    mood: str | None


@dataclass(slots=True)
class CatalogMetaIndex:
    tracks: dict[str, TrackMeta] = field(default_factory=dict)
    anime_samples: dict[str, TrackMeta] = field(default_factory=dict)
    genre_labels: dict[str, str] = field(default_factory=dict)
    studio_labels: dict[str, str] = field(default_factory=dict)
    artist_names: dict[str, str] = field(default_factory=dict)


@dataclass(slots=True)
class ListenerTaste:
    user_id: str
    fav_tracks: frozenset[str] = field(default_factory=frozenset)
    fav_artists: frozenset[str] = field(default_factory=frozenset)
    recent_tracks: dict[str, float] = field(default_factory=dict)
    recent_animes: dict[str, float] = field(default_factory=dict)
    recent_listens: frozenset[str] = field(default_factory=frozenset)
    genre_weights: dict[str, float] = field(default_factory=dict)
    studio_weights: dict[str, float] = field(default_factory=dict)
    decade_weights: dict[str, float] = field(default_factory=dict)

    @property
    def has_positive_signals(self) -> bool:
        return bool(
            self.fav_tracks
            or self.fav_artists
            or self.recent_tracks
            or self.recent_animes
        )


@dataclass(slots=True)
class RoomTasteProfile:
    active_user_ids: frozenset[str] = field(default_factory=frozenset)
    listeners: list[ListenerTaste] = field(default_factory=list)
    avg_genres: dict[str, float] = field(default_factory=dict)
    avg_studios: dict[str, float] = field(default_factory=dict)
    avg_decades: dict[str, float] = field(default_factory=dict)
    track_fav_counts: Counter[str] = field(default_factory=Counter)
    artist_match_counts: Counter[str] = field(default_factory=Counter)
    recent_track_scores: dict[str, float] = field(default_factory=dict)
    recent_anime_scores: dict[str, float] = field(default_factory=dict)
    room_listen_counts: Counter[str] = field(default_factory=Counter)

    @property
    def listener_count(self) -> int:
        return len(self.listeners)

    @property
    def is_empty(self) -> bool:
        return self.listener_count == 0


@dataclass(slots=True)
class ScoredCandidate:
    track_id: str
    score: float
    bucket_kind: str  # hit | discovery | wildcard
    direct_fav_count: int
    artist_match_count: int
    recent_req_score: float
    vibe_score: float
    matched_artist_id: str | None = None
    matched_genre: str | None = None
    matched_studio: str | None = None
    reason: dict[str, Any] | None = None


def _norm_key(value: str | None) -> str | None:
    if not value:
        return None
    cleaned = " ".join(str(value).strip().lower().split())
    return cleaned or None


def _normalize_distribution(counts: Counter[Any]) -> dict[Any, float]:
    total = float(sum(counts.values()))
    if total <= 0.0:
        return {}
    return {k: float(v) / total for k, v in counts.items() if v > 0}


def _plural_listeners(count: int) -> str:
    n = abs(int(count))
    mod10, mod100 = n % 10, n % 100
    if mod10 == 1 and mod100 != 11:
        return "слухача"
    return "слухачів"


def _build_reason_payload(
    *,
    bucket_kind: str,
    listener_count: int,
    direct_fav_count: int,
    artist_match_count: int,
    recent_req_score: float,
    matched_artist_name: str | None,
    matched_genre_label: str | None,
    matched_studio_label: str | None,
    night_is_active: bool,
) -> dict[str, Any]:
    """Build privacy-safe Ukrainian explanation payload (never exposes usernames)."""
    if bucket_kind == "wildcard":
        return {
            "kind": "discovery",
            "label": "Несподіване відкриття для кімнати",
            "count": listener_count,
            "night": bool(night_is_active),
        }

    if direct_fav_count >= 2:
        label = (
            f"Нічний вайб · улюблене {direct_fav_count} {_plural_listeners(direct_fav_count)}"
            if night_is_active
            else f"З улюбленого {direct_fav_count} {_plural_listeners(direct_fav_count)} у кімнаті"
        )
        return {
            "kind": "overlap",
            "label": label,
            "count": direct_fav_count,
            "night": bool(night_is_active),
        }

    if direct_fav_count == 1:
        label = (
            "Нічний вайб · з улюбленого слухачів онлайн"
            if night_is_active
            else "З улюбленого слухачів у кімнаті"
        )
        return {
            "kind": "favorite",
            "label": label,
            "count": listener_count,
            "night": bool(night_is_active),
        }

    if artist_match_count >= 1 and matched_artist_name:
        if artist_match_count >= 2:
            label = f"Спільний фаворит кімнати · {matched_artist_name}"
        else:
            label = f"За смаком кімнати · {matched_artist_name}"
        return {
            "kind": "artist",
            "label": label,
            "count": artist_match_count,
            "seed": matched_artist_name,
            "night": bool(night_is_active),
        }

    if recent_req_score >= 0.35:
        return {
            "kind": "recent",
            "label": "З недавніх замовлень слухачів онлайн",
            "count": listener_count,
            "night": bool(night_is_active),
        }

    seed = matched_studio_label or matched_genre_label
    if seed:
        label = (
            f"Нічний вайб · {seed}"
            if night_is_active
            else f"Схожий вайб · {seed}"
        )
        return {
            "kind": "vibe",
            "label": label,
            "count": listener_count,
            "seed": seed,
            "night": bool(night_is_active),
        }

    return {
        "kind": "discovery",
        "label": "Нічний вайб для кімнати" if night_is_active else "Підібрано під смак кімнати",
        "count": listener_count,
        "night": bool(night_is_active),
    }


def _weighted_choice(items: list[ScoredCandidate], rng: random.Random) -> ScoredCandidate | None:
    if not items:
        return None
    if len(items) == 1:
        return items[0]
    min_score = min(it.score for it in items)
    offset = -min_score + 0.05 if min_score <= 0 else 0.0
    weights = [max(0.01, it.score + offset) ** 1.35 for it in items]
    return rng.choices(items, weights=weights, k=1)[0]


def build_meta_index_from_rows(
    *,
    anime_rows: list[tuple[str, str | None, str | None, int | None]],
    track_rows: list[tuple[str, str | None, str | None]],
    track_artist_rows: list[tuple[str, str]],
    artist_rows: list[tuple[str, str]],
) -> CatalogMetaIndex:
    """Build lightweight in-memory metadata index for fast pool scoring."""
    index = CatalogMetaIndex()
    anime_genres: dict[str, frozenset[str]] = {}
    anime_studio: dict[str, str | None] = {}
    anime_decade: dict[str, int | None] = {}

    for anime_id, genres_json, studio, year in anime_rows:
        parsed_genres = parse_genres_json(genres_json)
        norm_genres: list[str] = []
        for g in parsed_genres:
            gk = _norm_key(g)
            if gk:
                norm_genres.append(gk)
                index.genre_labels.setdefault(gk, str(g).strip())
        anime_genres[anime_id] = frozenset(norm_genres)
        st_key = _norm_key(studio)
        if st_key and studio:
            index.studio_labels.setdefault(st_key, str(studio).strip())
        anime_studio[anime_id] = st_key
        anime_decade[anime_id] = (int(year) // 10) * 10 if isinstance(year, int) and year >= 1950 else None

    for artist_id, name in artist_rows:
        if name:
            index.artist_names[artist_id] = str(name).strip()

    artists_by_track: dict[str, list[str]] = defaultdict(list)
    for track_id, artist_id in track_artist_rows:
        artists_by_track[track_id].append(artist_id)

    for track_id, anime_id, mood in track_rows:
        tm = TrackMeta(
            track_id=track_id,
            anime_id=anime_id,
            artist_ids=frozenset(artists_by_track.get(track_id, ())),
            genres=anime_genres.get(anime_id, frozenset()) if anime_id else frozenset(),
            studio=anime_studio.get(anime_id) if anime_id else None,
            decade=anime_decade.get(anime_id) if anime_id else None,
            mood=mood,
        )
        index.tracks[track_id] = tm
        if anime_id and anime_id not in index.anime_samples:
            index.anime_samples[anime_id] = tm
    return index


async def load_catalog_meta_index(session: AsyncSession) -> CatalogMetaIndex:
    anime_rows = list(
        (await session.execute(select(Anime.id, Anime.genres_json, Anime.studio, Anime.year))).all()
    )
    track_rows = list(
        (
            await session.execute(
                select(Track.id, Track.anime_id, Track.mood).where(Track.is_banned.is_(False))
            )
        ).all()
    )
    track_artist_rows = list(
        (await session.execute(select(TrackArtist.track_id, TrackArtist.artist_id))).all()
    )
    artist_rows = list((await session.execute(select(Artist.id, Artist.name))).all())
    return build_meta_index_from_rows(
        anime_rows=anime_rows,
        track_rows=track_rows,
        track_artist_rows=track_artist_rows,
        artist_rows=artist_rows,
    )


def _derive_user_vibe_distributions(
    *,
    meta_index: CatalogMetaIndex,
    fav_tracks: frozenset[str],
    recent_tracks: dict[str, float],
    recent_animes: dict[str, float],
) -> tuple[dict[str, float], dict[str, float], dict[str, float]]:
    genre_counts: Counter[str] = Counter()
    studio_counts: Counter[str] = Counter()
    decade_counts: Counter[int] = Counter()

    def _add_track_meta(tid: str, weight: float) -> None:
        meta = meta_index.tracks.get(tid)
        if not meta or weight <= 0.0:
            return
        for g in meta.genres:
            genre_counts[g] += weight
        if meta.studio:
            studio_counts[meta.studio] += weight
        if meta.decade is not None:
            decade_counts[meta.decade] += weight

    for tid in fav_tracks:
        _add_track_meta(tid, 1.0)
    for tid, w in recent_tracks.items():
        _add_track_meta(tid, min(1.0, w))

    # Fallback anime-level weight for recent requests whose track might be missing
    if recent_animes:
        for aid, w in recent_animes.items():
            sample = meta_index.anime_samples.get(aid)
            if not sample:
                continue
            for g in sample.genres:
                genre_counts[g] += 0.35 * min(1.0, w)
            if sample.studio:
                studio_counts[sample.studio] += 0.35 * min(1.0, w)
            if sample.decade is not None:
                decade_counts[sample.decade] += 0.35 * min(1.0, w)

    return (
        _normalize_distribution(genre_counts),
        _normalize_distribution(studio_counts),
        _normalize_distribution(decade_counts),
    )


def build_room_taste_profile(
    *,
    meta_index: CatalogMetaIndex,
    listeners: list[ListenerTaste],
) -> RoomTasteProfile:
    """Aggregate normalized per-listener tastes using 1 listener = 1 vote fairness."""
    active = [lt for lt in listeners if lt.has_positive_signals]
    if not active:
        return RoomTasteProfile()

    n = float(len(active))
    avg_genres: defaultdict[str, float] = defaultdict(float)
    avg_studios: defaultdict[str, float] = defaultdict(float)
    avg_decades: defaultdict[int, float] = defaultdict(float)
    track_fav_counts: Counter[str] = Counter()
    artist_match_counts: Counter[str] = Counter()
    recent_track_scores: defaultdict[str, float] = defaultdict(float)
    recent_anime_scores: defaultdict[str, float] = defaultdict(float)
    room_listen_counts: Counter[str] = Counter()

    for lt in active:
        for tid in lt.fav_tracks:
            track_fav_counts[tid] += 1

        # Combine explicit favorite artists + artists with >= 2 liked tracks
        inferred_artists: Counter[str] = Counter()
        for tid in lt.fav_tracks:
            meta = meta_index.tracks.get(tid)
            if meta:
                for aid in meta.artist_ids:
                    inferred_artists[aid] += 1
        matched_artists = set(lt.fav_artists)
        for aid, cnt in inferred_artists.items():
            if cnt >= 2:
                matched_artists.add(aid)
        for aid in matched_artists:
            artist_match_counts[aid] += 1

        for tid, w in lt.recent_tracks.items():
            recent_track_scores[tid] += min(1.0, w)
        for aid, w in lt.recent_animes.items():
            recent_anime_scores[aid] += min(1.0, w)
        for tid in lt.recent_listens:
            room_listen_counts[tid] += 1

        for g, w in lt.genre_weights.items():
            avg_genres[g] += w / n
        for s, w in lt.studio_weights.items():
            avg_studios[s] += w / n
        for d, w in lt.decade_weights.items():
            avg_decades[d] += w / n

    return RoomTasteProfile(
        active_user_ids=frozenset(lt.user_id for lt in active),
        listeners=active,
        avg_genres=dict(avg_genres),
        avg_studios=dict(avg_studios),
        avg_decades=dict(avg_decades),
        track_fav_counts=track_fav_counts,
        artist_match_counts=artist_match_counts,
        recent_track_scores=dict(recent_track_scores),
        recent_anime_scores=dict(recent_anime_scores),
        room_listen_counts=room_listen_counts,
    )


async def load_room_taste_profile(
    session: AsyncSession,
    listener_user_ids: set[str] | frozenset[str],
    meta_index: CatalogMetaIndex,
) -> RoomTasteProfile:
    """Load privacy-filtered listener tastes from DB (zero external network calls)."""
    if not listener_user_ids:
        return RoomTasteProfile()

    users = list(
        (await session.execute(select(User).where(User.id.in_(list(listener_user_ids))))).scalars().all()
    )
    if not users:
        return RoomTasteProfile()

    fav_allowed: set[str] = set()
    hist_allowed: set[str] = set()
    for user in users:
        priv = effective_privacy(user)
        # Fully skip users who opted out or hide their online presence (prevents presence leaks).
        if priv.get("smartMixOptOut") or priv.get("hidePresence"):
            continue
        if not priv.get("hideFavorites"):
            fav_allowed.add(user.id)
        if not priv.get("hideHistory"):
            hist_allowed.add(user.id)

    eligible = fav_allowed | hist_allowed
    if not eligible:
        return RoomTasteProfile()

    fav_tracks_by_user: dict[str, set[str]] = defaultdict(set)
    fav_artists_by_user: dict[str, set[str]] = defaultdict(set)
    if fav_allowed:
        for uid, tid in (
            await session.execute(
                select(UserFavorite.user_id, UserFavorite.track_id).where(
                    UserFavorite.user_id.in_(list(fav_allowed))
                )
            )
        ).all():
            fav_tracks_by_user[uid].add(tid)
        for uid, aid in (
            await session.execute(
                select(UserFavoriteArtist.user_id, UserFavoriteArtist.artist_id).where(
                    UserFavoriteArtist.user_id.in_(list(fav_allowed))
                )
            )
        ).all():
            fav_artists_by_user[uid].add(aid)

    recent_tracks_by_user: dict[str, dict[str, float]] = defaultdict(dict)
    recent_animes_by_user: dict[str, dict[str, float]] = defaultdict(dict)
    recent_listens_by_user: dict[str, set[str]] = defaultdict(set)
    if hist_allowed:
        now = utcnow()
        req_cutoff = now - timedelta(days=RECENT_REQUEST_DAYS)
        listen_cutoff = now - timedelta(hours=RECENT_LISTEN_HOURS)

        req_rows = (
            await session.execute(
                select(
                    RequestLog.user_id,
                    RequestLog.track_id,
                    RequestLog.anime_id,
                    RequestLog.event_type,
                    RequestLog.requested_at,
                ).where(
                    RequestLog.user_id.in_(list(hist_allowed)),
                    RequestLog.requested_at >= req_cutoff,
                    RequestLog.event_type.in_(("order", "vote")),
                )
            )
        ).all()
        for uid, tid, aid, ev_type, req_at in req_rows:
            if not uid:
                continue
            dt = req_at if req_at.tzinfo is not None else req_at.replace(tzinfo=now.tzinfo)
            age_days = max(0.0, (now - dt).total_seconds() / 86400.0)
            # Exponential decay with ~30 day half-life; orders weigh slightly more than votes
            base_w = 1.0 if ev_type == "order" else 0.7
            w = base_w * math.exp(-age_days / 35.0)
            if tid:
                prev = recent_tracks_by_user[uid].get(tid, 0.0)
                recent_tracks_by_user[uid][tid] = min(1.0, prev + w)
            if aid:
                prev_a = recent_animes_by_user[uid].get(aid, 0.0)
                recent_animes_by_user[uid][aid] = min(1.0, prev_a + w * 0.6)

        for uid, tid in (
            await session.execute(
                select(ListenLog.user_id, ListenLog.track_id).where(
                    ListenLog.user_id.in_(list(hist_allowed)),
                    ListenLog.listened_at >= listen_cutoff,
                    ListenLog.track_id.is_not(None),
                )
            )
        ).all():
            if uid and tid:
                recent_listens_by_user[uid].add(tid)

    listeners: list[ListenerTaste] = []
    for uid in eligible:
        ft = frozenset(fav_tracks_by_user.get(uid, ()))
        fa = frozenset(fav_artists_by_user.get(uid, ()))
        rt = dict(recent_tracks_by_user.get(uid, ()))
        ra = dict(recent_animes_by_user.get(uid, ()))
        rl = frozenset(recent_listens_by_user.get(uid, ()))
        gw, sw, dw = _derive_user_vibe_distributions(
            meta_index=meta_index,
            fav_tracks=ft,
            recent_tracks=rt,
            recent_animes=ra,
        )
        listeners.append(
            ListenerTaste(
                user_id=uid,
                fav_tracks=ft,
                fav_artists=fa,
                recent_tracks=rt,
                recent_animes=ra,
                recent_listens=rl,
                genre_weights=gw,
                studio_weights=sw,
                decade_weights=dw,
            )
        )

    return build_room_taste_profile(meta_index=meta_index, listeners=listeners)


def score_candidates(
    candidate_ids: list[str],
    meta_index: CatalogMetaIndex,
    profile: RoomTasteProfile,
    *,
    night_is_active: bool = False,
) -> list[ScoredCandidate]:
    """Score candidate track IDs against the aggregated RoomTasteProfile."""
    if not candidate_ids or profile.is_empty:
        return []

    n = float(profile.listener_count)
    single_listener = profile.listener_count == 1
    out: list[ScoredCandidate] = []

    for tid in candidate_ids:
        meta = meta_index.tracks.get(tid)
        fav_count = int(profile.track_fav_counts.get(tid, 0))
        direct_fav = fav_count / n
        if single_listener and fav_count > 0:
            direct_fav *= SINGLE_LISTENER_FAV_SCALE

        artist_count = 0
        best_artist_id: str | None = None
        if meta and meta.artist_ids:
            for aid in meta.artist_ids:
                cnt = int(profile.artist_match_counts.get(aid, 0))
                if cnt > artist_count:
                    artist_count = cnt
                    best_artist_id = aid
        artist_match = artist_count / n

        overlap_bonus = 1.0 if fav_count >= 2 else (0.5 if artist_count >= 2 else 0.0)

        rec_t = float(profile.recent_track_scores.get(tid, 0.0))
        rec_a = float(profile.recent_anime_scores.get(meta.anime_id, 0.0)) if meta and meta.anime_id else 0.0
        recent_req = min(1.0, (rec_t + 0.4 * rec_a) / n)

        # Vibe similarity across genres, studio, and decade (only weight attributes that exist)
        vibe_num = 0.0
        vibe_den = 0.0
        best_genre: str | None = None
        best_genre_w = 0.0
        if meta and meta.genres and profile.avg_genres:
            g_sum = 0.0
            for g in meta.genres:
                gw = profile.avg_genres.get(g, 0.0)
                if gw > 0.0:
                    g_sum += gw
                    if gw > best_genre_w:
                        best_genre_w = gw
                        best_genre = g
            # Clamp gently so tracks with many genres don't automatically outrank focused tracks
            vibe_num += 0.55 * min(1.0, g_sum * 2.5)
            vibe_den += 0.55
        matched_studio: str | None = None
        if meta and meta.studio and profile.avg_studios:
            sw = profile.avg_studios.get(meta.studio, 0.0)
            if sw > 0.0:
                matched_studio = meta.studio
            vibe_num += 0.25 * min(1.0, sw * 3.0)
            vibe_den += 0.25
        if meta and meta.decade is not None and profile.avg_decades:
            dw = profile.avg_decades.get(meta.decade, 0.0)
            vibe_num += 0.20 * min(1.0, dw * 2.0)
            vibe_den += 0.20
        vibe_score = vibe_num / vibe_den if vibe_den > 0.0 else 0.0

        fatigue = float(profile.room_listen_counts.get(tid, 0)) / n

        total = (
            W_DIRECT_FAV * direct_fav
            + W_OVERLAP * overlap_bonus
            + W_ARTIST * artist_match
            + W_RECENT_REQ * recent_req
            + W_VIBE * vibe_score
            - W_FATIGUE * fatigue
        )

        cand = ScoredCandidate(
            track_id=tid,
            score=round(total, 4),
            bucket_kind="hit",
            direct_fav_count=fav_count,
            artist_match_count=artist_count,
            recent_req_score=round(recent_req, 4),
            vibe_score=round(vibe_score, 4),
            matched_artist_id=best_artist_id,
            matched_genre=best_genre,
            matched_studio=matched_studio,
        )
        cand.reason = _build_reason_payload(
            bucket_kind="hit",
            listener_count=profile.listener_count,
            direct_fav_count=fav_count,
            artist_match_count=artist_count,
            recent_req_score=recent_req,
            matched_artist_name=meta_index.artist_names.get(best_artist_id) if best_artist_id else None,
            matched_genre_label=meta_index.genre_labels.get(best_genre) if best_genre else None,
            matched_studio_label=meta_index.studio_labels.get(matched_studio) if matched_studio else None,
            night_is_active=night_is_active,
        )
        out.append(cand)

    out.sort(key=lambda c: c.score, reverse=True)
    return out


def pick_smart_candidate(
    scored: list[ScoredCandidate],
    *,
    listener_count: int,
    exploration: float = DEFAULT_SMART_MIX_EXPLORATION,
    night_is_active: bool = False,
    rng: random.Random | None = None,
) -> ScoredCandidate | None:
    """Select one track using the 3-bucket strategy (room hit / vibe discovery / wildcard)."""
    if not scored:
        return None
    chooser = rng or random
    exp = max(0.0, min(0.6, float(exploration)))
    wildcard_p = min(0.20, max(0.05, exp * 0.35)) if exp > 0.0 else 0.0
    discovery_p = max(0.0, exp - wildcard_p)
    roll = chooser.random()

    if roll < wildcard_p:
        picked = chooser.choice(scored)
        return replace(
            picked,
            bucket_kind="wildcard",
            reason=_build_reason_payload(
                bucket_kind="wildcard",
                listener_count=listener_count,
                direct_fav_count=0,
                artist_match_count=0,
                recent_req_score=0.0,
                matched_artist_name=None,
                matched_genre_label=None,
                matched_studio_label=None,
                night_is_active=night_is_active,
            ),
        )

    if roll < wildcard_p + discovery_p:
        # Discovery bucket: tracks NOT directly favorited by anyone in the room, yet affinity > 0
        discovery_pool = [c for c in scored if c.direct_fav_count == 0 and c.score > 0.0]
        if discovery_pool:
            top_slice = discovery_pool[: max(5, min(len(discovery_pool), int(len(discovery_pool) * 0.25) + 1))]
            picked = _weighted_choice(top_slice, chooser)
            if picked is not None:
                return replace(picked, bucket_kind="discovery")

    # Hit bucket: weighted choice over the top ~15% (at least 5 tracks when available)
    top_n = max(5, min(len(scored), int(len(scored) * 0.15) + 1))
    hits = [c for c in scored[:top_n] if c.score > 0.0]
    if hits:
        picked = _weighted_choice(hits, chooser)
        return replace(picked, bucket_kind="hit") if picked is not None else None
    # No positive-affinity candidates left -> honest discovery fallback
    picked = chooser.choice(scored)
    return replace(
        picked,
        bucket_kind="wildcard",
        reason=_build_reason_payload(
            bucket_kind="wildcard",
            listener_count=listener_count,
            direct_fav_count=0,
            artist_match_count=0,
            recent_req_score=0.0,
            matched_artist_name=None,
            matched_genre_label=None,
            matched_studio_label=None,
            night_is_active=night_is_active,
        ),
    )


class SmartMixCache:
    """In-memory cache for catalog metadata index and per-room taste profiles."""

    def __init__(self) -> None:
        self._meta_cache: dict[int, tuple[int, CatalogMetaIndex]] = {}
        self._profile_cache: dict[tuple[int, frozenset[str], int], tuple[float, RoomTasteProfile]] = {}

    def invalidate_all(self) -> None:
        self._meta_cache.clear()
        self._profile_cache.clear()

    def invalidate_profiles(self, user_id: str | None = None) -> None:
        if not user_id:
            self._profile_cache.clear()
            return
        stale = [k for k in self._profile_cache if user_id in k[1]]
        for k in stale:
            self._profile_cache.pop(k, None)

    async def get_meta_index(self, session: AsyncSession, catalog_version: int) -> CatalogMetaIndex:
        bind_id = id(session.get_bind().engine) if session.bind is not None else 0
        cached = self._meta_cache.get(bind_id)
        if cached and cached[0] == catalog_version:
            return cached[1]
        index = await load_catalog_meta_index(session)
        if len(self._meta_cache) >= META_CACHE_MAX_ENGINES:
            self._meta_cache.clear()
        self._meta_cache[bind_id] = (catalog_version, index)
        return index

    async def get_room_profile(
        self,
        session: AsyncSession,
        listener_user_ids: set[str] | frozenset[str],
        catalog_version: int,
    ) -> tuple[CatalogMetaIndex, RoomTasteProfile]:
        meta_index = await self.get_meta_index(session, catalog_version)
        if not listener_user_ids:
            return meta_index, RoomTasteProfile()
        bind_id = id(session.get_bind().engine) if session.bind is not None else 0
        key = (bind_id, frozenset(listener_user_ids), catalog_version)
        now = time.monotonic()
        cached = self._profile_cache.get(key)
        if cached and now < cached[0]:
            return meta_index, cached[1]
        profile = await load_room_taste_profile(session, key[1], meta_index)
        if len(self._profile_cache) > 128:
            expired = [k for k, (exp, _) in self._profile_cache.items() if now >= exp]
            for k in expired:
                self._profile_cache.pop(k, None)
        self._profile_cache[key] = (now + PROFILE_CACHE_TTL_SEC, profile)
        return meta_index, profile


smart_mix_cache = SmartMixCache()
