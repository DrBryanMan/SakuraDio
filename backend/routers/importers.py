"""Hikka and AnimeThemes.moe importer endpoints (single MAL, sync, search, bulk MAL, season/year)."""

from __future__ import annotations

import asyncio
import logging
import json
from pydantic import BaseModel, Field
import math
from pathlib import Path
import time
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from backend.db.database import get_session
from backend.services.import_jobs import (
    describe,
    enqueue,
    flush_job_progress,
    get_cached_job,
    invalidate_job_cache,
)
from backend.db.models import ImportJob, Anime, IgnoredAnime, IgnoredTrack, Track, TrackArtist
from backend.schemas.api import (
    IgnoreAnimeBatchRequest,
    IgnoreAnimeRequest,
    IgnoreTrackRequest,
    ImportBatchRequest,
    ImportMalListRequest,
    ImportOstTracksRequest,
)
from backend.services.animethemes import (
    fetch_anilist_covers_by_mal_ids,
    fetch_anime_by_mal_id,
    fetch_season_anime,
    search_anime_by_artist,
    search_animethemes,
)
from backend.services.catalog import (
    canonical_track_key,
    count_all_ignored_tracks,
    find_ignored_tracks_for_anime,
    ignore_or_ban_track,
    ignored_track_matches_anime,
    import_anime_from_animethemes_entry,
    import_mal_id_full,
    list_all_ignored_tracks,
    normalize_name,
    serialize_ignored_anime,
    sync_themes_into_anime,
    theme_matches_ignored_track,
    track_titles_match,
    unignore_or_unban_track,
    upsert_anime_track,
    upsert_ignored_anime,
)
from backend.services.hikka import (
    HTTP_HEADERS as HIKKA_HTTP_HEADERS,
    enrich_hikka_raw_items,
    enrich_hikka_raw_items as _default_enrich_hikka_raw_items,
    fetch_hikka_anime,
    fetch_hikka_raw_page,
    fetch_hikka_raw_page as _default_fetch_hikka_raw_page,
    normalize_hikka_anime,
    fetch_hikka_anime_detail,
    fetch_hikka_franchise,
)
from backend.services.ost_index import compact_raw_hikka_item, ost_overview_cache
from backend.services.radio import radio_engine
from backend.services.security import require_admin
from backend.services.ytm import extract_video_id, ytm_service, ytm_watch_url

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["importers"], dependencies=[Depends(require_admin)])


@router.get("/hikka/anime/{mal_id}")
async def proxy_hikka_anime(
    mal_id: int,
    session: AsyncSession = Depends(get_session),
) -> dict:
    if mal_id <= 0:
        raise HTTPException(status_code=400, detail="MAL ID має бути додатним числом")

    hikka_data, at_data = await asyncio.gather(
        fetch_hikka_anime(mal_id),
        fetch_anime_by_mal_id(mal_id),
    )
    if not hikka_data and not at_data:
        raise HTTPException(status_code=404, detail="Аніме не знайдено на Hikka та AnimeThemes")

    existing = (
        await session.execute(select(Anime).where(Anime.mal_id == mal_id))
    ).scalar_one_or_none()

    merged = hikka_data or {
        "malId": mal_id,
        "hikkaSlug": None,
        "title": at_data["title"] if at_data else f"MAL #{mal_id}",
        "titleJa": None,
        "titleUa": None,
        "poster": at_data.get("poster") if at_data else None,
    }
    if not merged.get("poster") and at_data and at_data.get("poster"):
        merged["poster"] = at_data["poster"]

    return {
        **merged,
        "alreadyExists": existing is not None,
        "existingAnimeId": existing.id if existing else None,
        "themesPreview": (at_data.get("themes") if at_data else []) or [],
    }


@router.post("/animes/{anime_id}/sync-animethemes")
async def sync_existing_anime_themes(
    anime_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    anime = await session.get(Anime, anime_id)
    if not anime:
        raise HTTPException(status_code=404, detail="Аніме не знайдено")

    at_data = None
    if anime.mal_id:
        at_data = await fetch_anime_by_mal_id(anime.mal_id)
    if not at_data:
        results = await search_animethemes(anime.title, limit=5)
        if results:
            at_data = results[0]

    if not at_data:
        raise HTTPException(status_code=404, detail="Це аніме не знайдено в базі AnimeThemes.moe")

    sync_res = await sync_themes_into_anime(session, anime, at_data)
    await session.commit()
    await radio_engine.on_catalog_changed(f"synced animethemes for {anime.id}")
    return {"ok": True, "animeId": anime.id, **sync_res}


@router.get("/admin/animethemes/search")
async def admin_search_animethemes(
    q: str = Query(default="", max_length=120),
    limit: int = Query(default=12, ge=1, le=25),
    session: AsyncSession = Depends(get_session),
) -> dict:
    if not q.strip():
        return {"items": []}

    items = await search_animethemes(q, limit=limit)
    mal_ids = [it["malId"] for it in items if it.get("malId")]
    existing_mal: set[int] = set()
    if mal_ids:
        rows = (await session.execute(select(Anime.mal_id).where(Anime.mal_id.in_(mal_ids)))).scalars().all()
        existing_mal = {int(x) for x in rows if x is not None}

    for it in items:
        it["alreadyExists"] = bool(it.get("malId") and it["malId"] in existing_mal)
    return {"items": items}


@router.get("/admin/animethemes/season")
async def admin_fetch_animethemes_season(
    year: int = Query(..., ge=1960, le=2035),
    season: str = Query(...),
    page: int = Query(default=1, ge=1, le=20),
    pageSize: int = Query(default=30, ge=5, le=50),
    session: AsyncSession = Depends(get_session),
) -> dict:
    try:
        res = await fetch_season_anime(year=year, season=season, page=page, page_size=pageSize)
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err)) from err
    except Exception as exc:
        logger.warning("AnimeThemes season fetch failed: %s", exc)
        raise HTTPException(status_code=502, detail="Не вдалося завантажити сезон із AnimeThemes.moe") from exc

    mal_ids = [it["malId"] for it in res["items"] if it.get("malId")]
    existing_mal: set[int] = set()
    if mal_ids:
        rows = (await session.execute(select(Anime.mal_id).where(Anime.mal_id.in_(mal_ids)))).scalars().all()
        existing_mal = {int(x) for x in rows if x is not None}

    for it in res["items"]:
        it["alreadyExists"] = bool(it.get("malId") and it["malId"] in existing_mal)
    return res


@router.get("/admin/animethemes/by-artist")
async def admin_search_animethemes_by_artist(
    q: str = Query(default="", max_length=120),
    artistId: int | None = Query(default=None, ge=1),
    partial: bool = Query(default=False),
    includeComposer: bool = Query(default=False),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """Search anime titles by artist (and optionally composer), enriched with local DB status and covers."""
    cleaned = q.strip()
    if not cleaned:
        return {
            "query": "",
            "source": "anisongdb",
            "usedPartialFallback": False,
            "selectedArtistId": artistId,
            "matchedArtists": [],
            "total": 0,
            "items": [],
        }

    try:
        res = await search_anime_by_artist(
            cleaned,
            partial_match=partial,
            include_composer=includeComposer,
            artist_id=artistId,
        )
    except Exception as exc:
        logger.warning("Artist anime search failed for %r: %s", cleaned, exc)
        raise HTTPException(
            status_code=502,
            detail="Не вдалося завантажити тайтли виконавця (AnisongDB / AnimeThemes тимчасово недоступні)",
        ) from exc

    items = res.get("items") or []
    mal_ids = list(dict.fromkeys(int(it["malId"]) for it in items if it.get("malId")))

    existing_by_mal: dict[int, Anime] = {}
    ignored_by_mal: dict[int, IgnoredAnime] = {}
    track_counts: dict[str, int] = {}

    if mal_ids:
        existing_animes = (
            await session.execute(select(Anime).where(Anime.mal_id.in_(mal_ids)))
        ).scalars().all()
        existing_by_mal = {int(a.mal_id): a for a in existing_animes if a.mal_id is not None}

        if existing_animes:
            a_ids = [a.id for a in existing_animes]
            cnt_rows = (
                await session.execute(
                    select(Track.anime_id, func.count(Track.id))
                    .where(Track.anime_id.in_(a_ids), Track.is_banned.is_(False))
                    .group_by(Track.anime_id)
                )
            ).all()
            track_counts = {str(aid): int(cnt) for aid, cnt in cnt_rows}

        ignored_rows = (
            await session.execute(select(IgnoredAnime).where(IgnoredAnime.mal_id.in_(mal_ids)))
        ).scalars().all()
        ignored_by_mal = {int(ig.mal_id): ig for ig in ignored_rows if ig.mal_id is not None}

    missing_cover_mal_ids = [
        int(it["malId"])
        for it in items
        if it.get("malId")
        and not it.get("poster")
        and not (
            (int(it["malId"]) in existing_by_mal and existing_by_mal[int(it["malId"])].poster)
            or (int(it["malId"]) in ignored_by_mal and ignored_by_mal[int(it["malId"])].poster)
        )
    ]
    anilist_covers = (
        await fetch_anilist_covers_by_mal_ids(missing_cover_mal_ids)
        if missing_cover_mal_ids
        else {}
    )

    for it in items:
        mid = int(it["malId"]) if it.get("malId") else None
        existing = existing_by_mal.get(mid) if mid is not None else None
        ignored = ignored_by_mal.get(mid) if mid is not None else None
        cover_info = anilist_covers.get(mid) if mid is not None else None

        if existing is not None:
            it["alreadyExists"] = True
            it["existingAnimeId"] = existing.id
            it["existingTracksCount"] = track_counts.get(existing.id, 0)
            if existing.title_ua:
                it["titleUa"] = existing.title_ua
            if existing.hikka_slug:
                it["hikkaSlug"] = existing.hikka_slug
            if existing.poster:
                it["poster"] = existing.poster
        else:
            it["alreadyExists"] = False
            it["existingAnimeId"] = None
            it["existingTracksCount"] = 0

        if ignored is not None and existing is None:
            it["isIgnored"] = True
            it["ignoredReason"] = ignored.reason
            if ignored.title_ua and not it.get("titleUa"):
                it["titleUa"] = ignored.title_ua
            if ignored.poster and not it.get("poster"):
                it["poster"] = ignored.poster
        else:
            it["isIgnored"] = False
            it["ignoredReason"] = None

        if cover_info:
            if not it.get("poster") and cover_info.get("poster"):
                it["poster"] = cover_info["poster"]
            if not it.get("year") and cover_info.get("year"):
                it["year"] = cover_info["year"]
            if not it.get("season") and cover_info.get("season"):
                it["season"] = cover_info["season"]
            if not it.get("mediaType") and cover_info.get("mediaType"):
                it["mediaType"] = cover_info["mediaType"]

    return {
        "query": res.get("query") or cleaned,
        "source": res.get("source") or "anisongdb",
        "usedPartialFallback": bool(res.get("usedPartialFallback")),
        "selectedArtistId": res.get("selectedArtistId"),
        "matchedArtists": res.get("matchedArtists") or [],
        "total": len(items),
        "items": items,
    }


@router.post("/admin/animethemes/import-mal-list")
async def admin_import_mal_list(
    body: ImportMalListRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    unique_ids = list(dict.fromkeys(mid for mid in body.malIds if mid > 0))
    results = []
    errors = []

    for mal_id in unique_ids:
        try:
            res = await import_mal_id_full(session, mal_id, import_themes=body.importThemes)
            results.append(res)
            await asyncio.sleep(0.15)  # Polite pacing towards Hikka & AnimeThemes APIs
        except HTTPException as err:
            errors.append({"malId": mal_id, "error": err.detail})
        except Exception as exc:
            errors.append({"malId": mal_id, "error": str(exc)})

    await session.commit()
    if results:
        await radio_engine.on_catalog_changed(f"bulk MAL import ({len(results)} animes)")
    return {"ok": True, "imported": results, "errors": errors}


@router.post("/admin/animethemes/import-batch")
async def admin_import_animethemes_batch(
    body: ImportBatchRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    """Import selected AnimeThemes entries (e.g., from season or search) and enrich with Hikka UA names."""
    results = []
    errors = []

    for entry in body.entries:
        try:
            res = await import_anime_from_animethemes_entry(
                session, entry, enrich_hikka=body.enrichHikka
            )
            results.append(res)
            if body.enrichHikka and entry.get("malId") and not (entry.get("titleUa") and entry.get("titleJa") and entry.get("hikkaSlug")):
                await asyncio.sleep(0.12)
        except Exception as exc:
            errors.append({"title": entry.get("title", "?"), "error": str(exc)})

    await session.commit()
    if results:
        await radio_engine.on_catalog_changed(f"batch animethemes import ({len(results)} animes)")
    return {"ok": True, "imported": results, "errors": errors}


# ── Admin YTM OST Album Search & Selective Track Import ──────────────────────


@router.get("/admin/ost-albums/search")
async def admin_search_ost_albums(
    q: str = Query(default="", max_length=160),
    animeId: str | None = Query(default=None, max_length=64),
    limit: int = Query(default=8, ge=1, le=20),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """Search YouTube Music for Original Soundtrack (OST) albums for an anime."""
    query_str = q.strip()
    if not query_str and animeId:
        anime = await session.get(Anime, animeId)
        if anime:
            query_str = f"{anime.title} Original Soundtrack"
    if not query_str:
        return {"query": "", "items": []}

    items = await ytm_service.search_albums(query_str, limit=limit)
    return {"query": query_str, "items": items}


@router.get("/admin/ost-albums/{browse_id}")
async def admin_get_ost_album_tracks(
    browse_id: str,
    animeId: str | None = Query(default=None, max_length=64),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """Fetch an OST album's tracklist from YouTube Music, marking tracks already in the anime."""
    album_data = await ytm_service.get_album_tracks(browse_id)
    if not album_data:
        raise HTTPException(status_code=404, detail="OST-альбом не знайдено на YouTube Music")

    db_tracks: list[Track] = []
    if animeId:
        db_tracks = (
            await session.execute(select(Track).where(Track.anime_id == animeId))
        ).scalars().all()

    by_vid: dict[str, Track] = {tr.ytm_video_id: tr for tr in db_tracks if tr.ytm_video_id}
    db_canon_list: list[tuple[str, Track]] = [
        (canon, tr) for tr in db_tracks if (canon := canonical_track_key(tr.title))
    ]

    annotated_tracks: list[dict[str, Any]] = []
    for tr in album_data.get("tracks") or []:
        matched: Track | None = None
        vid = tr.get("videoId")
        if vid and vid in by_vid:
            matched = by_vid[vid]
        if matched is None:
            tr_canon = canonical_track_key(tr.get("title"))
            if tr_canon:
                for db_canon, db_tr in db_canon_list:
                    if track_titles_match(None, None, canon_a=db_canon, canon_b=tr_canon):
                        matched = db_tr
                        break
        annotated_tracks.append(
            {
                **tr,
                "alreadyExists": matched is not None and not matched.is_banned,
                "isBanned": bool(matched.is_banned) if matched is not None else False,
                "existingTrackId": matched.id if matched is not None else None,
            }
        )

    return {
        "album": {
            "browseId": album_data["browseId"],
            "title": album_data["title"],
            "artists": album_data["artists"],
            "artistDisplay": album_data["artistDisplay"],
            "year": album_data["year"],
            "thumbnail": album_data["thumbnail"],
            "url": album_data["url"],
            "trackCount": len(annotated_tracks),
        },
        "tracks": annotated_tracks,
    }


@router.post("/animes/{anime_id}/import-ost-tracks")
async def import_ost_album_tracks(
    anime_id: str,
    body: ImportOstTracksRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    """Import selected OST tracks from a YouTube Music soundtrack album into an anime."""
    anime = await session.get(Anime, anime_id)
    if not anime:
        raise HTTPException(status_code=404, detail="Аніме не знайдено")

    added = 0
    updated = 0
    for item in body.tracks:
        clean_artists = [a.strip() for a in (item.artists or []) if a and a.strip()]
        primary = clean_artists[0] if clean_artists else None
        extras = clean_artists[1:] if len(clean_artists) > 1 else []
        vid = extract_video_id(item.videoId) if item.videoId else None
        ytm_url = ytm_watch_url(vid) if vid else None
        album_name = (item.album or body.album or "").strip() or None

        _, was_created = await upsert_anime_track(
            session,
            anime_id=anime.id,
            title=item.title,
            primary_artist=primary,
            extra_artists=extras,
            track_type="OST",
            album=album_name,
            link_youtube_music=ytm_url,
            duration=item.duration,
            preserve_ytm_if_resolved=False,
            unban_if_matched=True,
        )
        if was_created:
            added += 1
        else:
            updated += 1

    await session.commit()
    if added or updated:
        await radio_engine.on_catalog_changed(f"imported OST album tracks for {anime.id}")
    return {
        "ok": True,
        "animeId": anime.id,
        "tracksAdded": added,
        "tracksUpdated": updated,
    }


# ── Admin OST Title Overview & Ignore List ───────────────────────────────────

_VALID_OVERVIEW_STATUSES = {"all", "not_added", "added", "ignored", "ignored_tracks"}
_VALID_OVERVIEW_SORTS = {"popular", "score", "newest", "title"}
_TYPE_SORT_ORDER = {"OP": 0, "ED": 1, "OST": 2}
# Raw Hikka index (cheap list pages, persisted 24h on disk) + persistent OST status cache
_OVERVIEW_RAW_PAGE_SIZE = 100
_OVERVIEW_INDEX_TTL_SEC = 24 * 3600
_OVERVIEW_SCAN_CONCURRENCY = 4
_OVERVIEW_OST_SCAN_BATCH = 200
_overview_indexes: dict[str, dict[str, Any]] = {}
_overview_indexes_path: Path | None = None
_prefetch_tasks: set[asyncio.Task[None]] = set()


class _HikkaIndexLogFilter(logging.Filter):
    """Drop per-request httpx logs of the bulk index scan (replaced by a single progress line)."""

    _MARK = f"size={_OVERVIEW_RAW_PAGE_SIZE}"

    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        return not ("api.hikka.io/anime?" in msg and self._MARK in msg)


logging.getLogger("httpx").addFilter(_HikkaIndexLogFilter())


def _report_overview_index_progress(entry: dict[str, Any]) -> None:
    total = entry["rawPages"] or 0
    done = min(len(entry["pages"]), total) if total else len(entry["pages"])
    pct = int(done * 100 / total) if total else 0
    finished = bool(total) and done >= total
    bucket = 100 if finished else (pct // 20) * 20
    last_bucket = entry.get("lastLoggedBucket", -1)
    if not finished and (bucket <= last_bucket or done == 1 and total > 1):
        return
    entry["lastLoggedBucket"] = bucket
    active = [f"{k}={v}" for k, v in entry["filters"].items() if v]
    label = ", ".join(active) if active else "без фільтрів"
    if finished:
        logger.info("[OST індекс Hikka] %s: %d/%d сторінок (100%%) — готово", label, done, total)
    else:
        logger.info("[OST індекс Hikka] %s: %d/%s сторінок (%d%%)", label, done, total or "?", pct)


def _get_overview_index(filters: dict[str, Any]) -> dict[str, Any]:
    global _overview_indexes_path
    ost_overview_cache.ensure_loaded()
    cur_path = ost_overview_cache.cache_path()
    if _overview_indexes_path != cur_path:
        for old_entry in list(_overview_indexes.values()):
            old_task = old_entry.get("task")
            if old_task and not old_task.done():
                old_task.cancel()
        _overview_indexes.clear()
        _overview_indexes_path = cur_path
    key = repr(sorted(filters.items()))
    now = time.monotonic()
    for k in [
        k for k, v in _overview_indexes.items()
        if now - v["ts"] > _OVERVIEW_INDEX_TTL_SEC and not v["lock"].locked()
    ]:
        task = _overview_indexes[k].get("task")
        if task and not task.done():
            task.cancel()
        del _overview_indexes[k]
    entry = _overview_indexes.get(key)
    if entry is None:
        persisted = ost_overview_cache.get_persisted_index(key)
        entry = {
            "key": key,
            "ts": now,
            "wallTs": float(persisted["ts"]) if persisted else time.time(),
            "filters": filters,
            "pages": dict(persisted["pages"]) if persisted else {},
            "rawPages": int(persisted["rawPages"]) if persisted else None,
            "rawTotal": int(persisted["rawTotal"]) if persisted else 0,
            "ostScanDone": 0,
            "ostScanTotal": 0,
            "ostScanning": False,
            "lock": asyncio.Lock(),
            "task": None,
        }
        _overview_indexes[key] = entry
    return entry


def _overview_index_complete(entry: dict[str, Any]) -> bool:
    return entry["rawPages"] is not None and len(entry["pages"]) >= entry["rawPages"]


def _overview_contiguous_pages(entry: dict[str, Any]) -> int:
    n = 0
    while (n + 1) in entry["pages"]:
        n += 1
    return n


def _iter_overview_index(entry: dict[str, Any]):
    for p in range(1, _overview_contiguous_pages(entry) + 1):
        yield from entry["pages"][p]


async def _fetch_overview_index_chunk(
    entry: dict[str, Any],
    *,
    client: httpx.AsyncClient | None = None,
) -> None:
    """Fetch the next batch of missing raw pages (caller must hold entry lock)."""
    if entry["rawPages"] is None:
        targets = [1]
    else:
        start = _overview_contiguous_pages(entry) + 1
        targets = [
            p for p in range(start, min(entry["rawPages"], start + _OVERVIEW_SCAN_CONCURRENCY - 1) + 1)
            if p not in entry["pages"]
        ]
    if not targets:
        return

    use_client = client is not None and fetch_hikka_raw_page is _default_fetch_hikka_raw_page

    async def _one(p: int) -> None:
        kwargs: dict[str, Any] = dict(page=p, page_size=_OVERVIEW_RAW_PAGE_SIZE, **entry["filters"])
        if use_client:
            kwargs["client"] = client
        res = await fetch_hikka_raw_page(**kwargs)
        lites = []
        for raw in res["items"]:
            compact = compact_raw_hikka_item(raw)
            norm = normalize_hikka_anime(compact)
            lites.append(
                {
                    "malId": norm.get("malId"),
                    "hikkaSlug": norm.get("hikkaSlug"),
                    "title": norm.get("title"),
                    "mediaType": (compact.get("media_type") or "").strip().lower(),
                    "raw": compact,
                }
            )
        entry["pages"][p] = lites
        entry["rawTotal"] = res["total"]
        entry["rawPages"] = res["totalPages"]
        _report_overview_index_progress(entry)

    await asyncio.gather(*(_one(p) for p in targets))
    if _overview_index_complete(entry) or len(entry["pages"]) % 40 == 0:
        ost_overview_cache.put_persisted_index(entry["key"], entry)
        ost_overview_cache.schedule_save()


async def _call_enrich_raw_items(
    raw_list: list[dict[str, Any]],
    *,
    client: httpx.AsyncClient | None = None,
    fast_ost_filter: bool = False,
) -> list[dict[str, Any]]:
    if enrich_hikka_raw_items is _default_enrich_hikka_raw_items:
        return await enrich_hikka_raw_items(raw_list, client=client, fast_ost_filter=fast_ost_filter)
    return await enrich_hikka_raw_items(raw_list)


def _lite_known_has_ost(lite: dict[str, Any]) -> bool | None:
    val = lite.get("hasOst")
    if isinstance(val, bool):
        return val
    cached = ost_overview_cache.get_theme_entry(lite.get("hikkaSlug"), lite.get("malId"))
    if cached is not None:
        has_ost = bool(cached.get("hasOst"))
        lite["hasOst"] = has_ost
        return has_ost
    return None


async def _enrich_lites_cached(
    batch_lites: list[dict[str, Any]],
    *,
    fast_ost_filter: bool = False,
    require_detail: bool = False,
    client: httpx.AsyncClient | None = None,
) -> list[dict[str, Any]]:
    """Return enriched entries for `batch_lites`, reading from persistent disk cache and only fetching misses."""
    if not batch_lites:
        return []
    results: list[dict[str, Any] | None] = [None] * len(batch_lites)
    miss_indices: list[int] = []
    miss_raws: list[dict[str, Any]] = []

    for idx, lite in enumerate(batch_lites):
        cached = ost_overview_cache.get_theme_entry(lite.get("hikkaSlug"), lite.get("malId"))
        if cached is not None and (not require_detail or cached.get("detailChecked") or not cached.get("hasOst")):
            lite["hasOst"] = bool(cached.get("hasOst"))
            results[idx] = ost_overview_cache.build_entry_from_cached(lite, cached)
        else:
            miss_indices.append(idx)
            miss_raws.append(lite["raw"])

    if miss_raws:
        effective_fast = bool(
            fast_ost_filter
            and not require_detail
            and enrich_hikka_raw_items is _default_enrich_hikka_raw_items
        )
        fetched = await _call_enrich_raw_items(
            miss_raws,
            client=client,
            fast_ost_filter=effective_fast,
        )
        for idx, item in zip(miss_indices, fetched):
            lite = batch_lites[idx]
            has_ost = int(item.get("themesCount") or 0) > 0
            lite["hasOst"] = has_ost
            ost_overview_cache.put_enriched_item(item, detail_checked=not effective_fast)
            results[idx] = item
        ost_overview_cache.schedule_save()

    return [r for r in results if r is not None]


def _build_index_status(entry: dict[str, Any] | None = None) -> dict[str, Any]:
    cache_stats = ost_overview_cache.stats()
    if entry is None:
        return {
            "phase": "idle",
            "scanning": False,
            "rawPagesDone": 0,
            "rawPagesTotal": 0,
            "ostScanDone": 0,
            "ostScanTotal": 0,
            **cache_stats,
        }
    raw_total = int(entry.get("rawPages") or 0)
    raw_done = min(len(entry["pages"]), raw_total) if raw_total else len(entry["pages"])
    list_complete = _overview_index_complete(entry)
    task = entry.get("task")
    task_running = bool(task and not task.done())
    ost_scanning = bool(entry.get("ostScanning") and task_running)
    if not list_complete and task_running:
        phase = "list"
    elif ost_scanning:
        phase = "ost"
    elif list_complete:
        phase = "ready"
    else:
        phase = "partial"
    return {
        "phase": phase,
        "scanning": task_running,
        "rawPagesDone": raw_done,
        "rawPagesTotal": raw_total,
        "ostScanDone": int(entry.get("ostScanDone") or 0),
        "ostScanTotal": int(entry.get("ostScanTotal") or 0),
        "ageSeconds": max(0, int(time.time() - float(entry.get("wallTs") or time.time()))),
        **cache_stats,
    }


async def _complete_overview_index(entry: dict[str, Any]) -> None:
    """Background 2-phase indexer: (1) complete raw Hikka list pages, (2) batch-precheck OSTs via AnisongDB."""
    from backend.services.import_jobs import is_import_active

    try:
        async with httpx.AsyncClient(
            timeout=15.0,
            headers=HIKKA_HTTP_HEADERS,
            follow_redirects=True,
            limits=httpx.Limits(max_connections=16, max_keepalive_connections=10),
        ) as client:
            while not _overview_index_complete(entry):
                if is_import_active():
                    await asyncio.sleep(0.5)
                    continue
                async with entry["lock"]:
                    await _fetch_overview_index_chunk(entry, client=client)

            ost_overview_cache.put_persisted_index(entry["key"], entry)
            await ost_overview_cache.flush()

            # Phase 2: batch pre-scan unknown items (200 MAL IDs per AnisongDB request) when using real upstream
            if enrich_hikka_raw_items is not _default_enrich_hikka_raw_items:
                return

            unchecked = [
                lite
                for lite in _iter_overview_index(entry)
                if lite.get("mediaType") != "music" and _lite_known_has_ost(lite) is None
            ]
            if not unchecked:
                return

            entry["ostScanning"] = True
            entry["ostScanTotal"] = len(unchecked)
            entry["ostScanDone"] = 0
            last_logged_bucket = -1
            active = [f"{k}={v}" for k, v in entry["filters"].items() if v]
            label = ", ".join(active) if active else "без фільтрів"

            for offset in range(0, len(unchecked), _OVERVIEW_OST_SCAN_BATCH):
                while is_import_active():
                    await asyncio.sleep(0.6)
                chunk = unchecked[offset : offset + _OVERVIEW_OST_SCAN_BATCH]
                await _enrich_lites_cached(chunk, fast_ost_filter=True, client=client)
                entry["ostScanDone"] = min(len(unchecked), offset + len(chunk))
                pct = int(entry["ostScanDone"] * 100 / len(unchecked))
                bucket = 100 if entry["ostScanDone"] >= len(unchecked) else (pct // 20) * 20
                if bucket > last_logged_bucket:
                    last_logged_bucket = bucket
                    logger.info(
                        "[OST скан AnisongDB] %s: %d/%d тайтлів (%d%%)",
                        label,
                        entry["ostScanDone"],
                        len(unchecked),
                        pct,
                    )
                if entry["ostScanDone"] % 600 == 0:
                    await ost_overview_cache.flush()
                await asyncio.sleep(0.05)

            await ost_overview_cache.flush()
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.warning("OST overview background index scan failed: %s", exc)
    finally:
        entry["ostScanning"] = False


def _schedule_prefetch_lites(lites: list[dict[str, Any]], *, page_size: int = 24) -> None:
    """Pre-warm the next page of candidates (batch OST check + full Hikka details) in the background."""
    if not lites or enrich_hikka_raw_items is not _default_enrich_hikka_raw_items:
        return
    unchecked = [lt for lt in lites if _lite_known_has_ost(lt) is None][:80]

    def _pick_detail_targets() -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for lt in lites:
            if _lite_known_has_ost(lt) is not True:
                continue
            cached = ost_overview_cache.get_theme_entry(lt.get("hikkaSlug"), lt.get("malId"))
            if cached is not None and not cached.get("detailChecked"):
                out.append(lt)
            if len(out) >= page_size:
                break
        return out

    need_detail = _pick_detail_targets()
    if (not unchecked and not need_detail) or len(_prefetch_tasks) >= 2:
        return

    async def _job() -> None:
        try:
            async with httpx.AsyncClient(
                timeout=15.0,
                headers=HIKKA_HTTP_HEADERS,
                follow_redirects=True,
                limits=httpx.Limits(max_connections=16, max_keepalive_connections=10),
            ) as client:
                if unchecked:
                    await _enrich_lites_cached(unchecked, fast_ost_filter=True, client=client)
                detail_targets = _pick_detail_targets()
                if detail_targets:
                    await _enrich_lites_cached(detail_targets, require_detail=True, client=client)
        except Exception as exc:
            logger.debug("OST overview background prefetch skipped: %s", exc)

    task = asyncio.create_task(_job())
    _prefetch_tasks.add(task)
    task.add_done_callback(_prefetch_tasks.discard)


def _theme_sort_tuple(th: dict[str, Any]) -> tuple[int, int, str]:
    tr_type = str(th.get("type") or "").upper()
    tnum = th.get("typeNumber")
    return (
        _TYPE_SORT_ORDER.get(tr_type, 3),
        int(tnum) if tnum is not None else 9999,
        normalize_name(str(th.get("title") or "")),
    )


def _serialize_db_track_as_overview_theme(tr: Track) -> dict[str, Any]:
    tr_type = str(tr.type or "").upper() or None
    ordered_links = sorted(tr.artist_links or [], key=lambda lnk: lnk.position)
    artists = [lnk.artist.name for lnk in ordered_links if lnk.artist is not None]
    is_banned = bool(tr.is_banned)
    return {
        "trackId": tr.id,
        "slug": tr.animethemes_slug or f"{tr_type or 'OST'}{tr.type_number or ''}",
        "type": tr_type or "OST",
        "typeNumber": tr.type_number,
        "title": tr.title,
        "artists": artists,
        "partLabel": tr.part_label,
        "spotify": tr.link_spotify,
        "isBanned": is_banned,
        "banSource": "track" if is_banned else None,
        "ignoredTrackId": tr.id if is_banned else None,
        "bannedReason": tr.banned_reason if is_banned else None,
    }


def _serialize_pre_import_rule_as_overview_theme(rule: IgnoredTrack) -> dict[str, Any]:
    tr_type = str(rule.track_type or "").upper() or None
    artists = [p.strip() for p in str(rule.artists_display or "").split(",") if p.strip()]
    return {
        "trackId": None,
        "slug": rule.track_slug or f"{tr_type or 'OST'}{rule.type_number or ''}",
        "type": tr_type or "OST",
        "typeNumber": rule.type_number,
        "title": rule.title,
        "artists": artists,
        "partLabel": None,
        "spotify": None,
        "isBanned": True,
        "banSource": "pre_import",
        "ignoredTrackId": rule.id,
        "bannedReason": rule.reason,
    }


def _serialize_db_anime_for_overview(
    anime: Anime,
    pre_import_rules: list[IgnoredTrack] | None = None,
) -> dict[str, Any]:
    raw_tracks = list(anime.tracks or [])
    themes: list[dict[str, Any]] = []
    op_count = 0
    ed_count = 0
    ost_count = 0
    active_count = 0
    ignored_tracks_count = 0

    for tr in raw_tracks:
        tr_type = str(tr.type or "").upper() or None
        if tr.is_banned:
            ignored_tracks_count += 1
        else:
            active_count += 1
            if tr_type == "OP":
                op_count += 1
            elif tr_type == "ED":
                ed_count += 1
            elif tr_type == "OST":
                ost_count += 1
        themes.append(_serialize_db_track_as_overview_theme(tr))

    for rule in pre_import_rules or []:
        already_in_db = any(
            theme_matches_ignored_track(tr.title, tr.animethemes_slug, rule) for tr in raw_tracks
        )
        if not already_in_db:
            themes.append(_serialize_pre_import_rule_as_overview_theme(rule))
            ignored_tracks_count += 1

    themes.sort(key=_theme_sort_tuple)

    return {
        "animethemesId": anime.animethemes_id,
        "malId": anime.mal_id,
        "hikkaSlug": anime.hikka_slug,
        "slug": anime.hikka_slug,
        "title": anime.title,
        "titleJa": anime.title_ja,
        "titleUa": anime.title_ua,
        "displayTitle": anime.title_ua or anime.title,
        "poster": anime.poster,
        "year": anime.year,
        "season": anime.season,
        "mediaType": anime.media_type,
        "score": anime.score,
        "themes": themes,
        "themesCount": active_count,
        "opCount": op_count,
        "edCount": ed_count,
        "ostCount": ost_count,
        "ignoredTracksCount": ignored_tracks_count,
        "source": "catalog",
        "status": "added",
        "existingAnimeId": anime.id,
        "existingTracksCount": active_count,
        "createdAt": anime.created_at.isoformat() if anime.created_at else None,
    }


def _match_db_track_for_theme(theme: dict[str, Any], db_tracks: list[Track]) -> Track | None:
    th_canon = canonical_track_key(theme.get("title"))
    th_slug_low = str(theme.get("slug") or "").strip().lower()
    if th_canon:
        for tr in db_tracks:
            if track_titles_match(None, None, canon_a=canonical_track_key(tr.title), canon_b=th_canon):
                return tr
    if not th_canon and th_slug_low:
        for tr in db_tracks:
            if tr.animethemes_slug and tr.animethemes_slug.strip().lower() == th_slug_low:
                return tr
    return None


def _index_ignored_track_rules(rules: list[IgnoredTrack]) -> dict[str, dict[Any, list[IgnoredTrack]]]:
    by_anime_id: dict[str, list[IgnoredTrack]] = {}
    by_mal_id: dict[int, list[IgnoredTrack]] = {}
    by_slug: dict[str, list[IgnoredTrack]] = {}
    by_at_id: dict[int, list[IgnoredTrack]] = {}
    by_title: dict[str, list[IgnoredTrack]] = {}
    for rule in rules:
        if rule.anime_id:
            by_anime_id.setdefault(rule.anime_id, []).append(rule)
        if rule.mal_id is not None:
            by_mal_id.setdefault(int(rule.mal_id), []).append(rule)
        if rule.hikka_slug:
            by_slug.setdefault(rule.hikka_slug.strip().lower(), []).append(rule)
        if rule.animethemes_id is not None:
            by_at_id.setdefault(int(rule.animethemes_id), []).append(rule)
        if rule.anime_title:
            by_title.setdefault(normalize_name(rule.anime_title), []).append(rule)
    return {
        "by_anime_id": by_anime_id,
        "by_mal_id": by_mal_id,
        "by_slug": by_slug,
        "by_at_id": by_at_id,
        "by_title": by_title,
    }


def _lookup_ignored_rules_for_anime(
    rule_index: dict[str, dict[Any, list[IgnoredTrack]]],
    *,
    anime_id: str | None = None,
    mal_id: int | None = None,
    hikka_slug: str | None = None,
    animethemes_id: int | None = None,
    anime_title: str | None = None,
) -> list[IgnoredTrack]:
    candidates: list[IgnoredTrack] = []
    seen_ids: set[str] = set()

    def _add(bucket: list[IgnoredTrack] | None) -> None:
        if not bucket:
            return
        for r in bucket:
            if r.id not in seen_ids:
                seen_ids.add(r.id)
                candidates.append(r)

    if anime_id:
        _add(rule_index["by_anime_id"].get(str(anime_id)))
    if mal_id is not None:
        _add(rule_index["by_mal_id"].get(int(mal_id)))
    if hikka_slug:
        _add(rule_index["by_slug"].get(hikka_slug.strip().lower()))
    if animethemes_id is not None:
        _add(rule_index["by_at_id"].get(int(animethemes_id)))
    if anime_title:
        _add(rule_index["by_title"].get(normalize_name(anime_title)))

    return [
        r
        for r in candidates
        if ignored_track_matches_anime(
            r,
            anime_id=anime_id,
            mal_id=mal_id,
            hikka_slug=hikka_slug,
            animethemes_id=animethemes_id,
            anime_title=anime_title,
        )
    ]


async def _annotate_overview_items_with_tracks(
    session: AsyncSession,
    items: list[dict[str, Any]],
) -> None:
    """Enrich overview items' `themes` and `ignoredTracksCount` in 1-2 batched queries."""
    if not items:
        return

    all_ignored_rules = (await session.execute(select(IgnoredTrack))).scalars().all()
    rule_index = _index_ignored_track_rules(all_ignored_rules) if all_ignored_rules else None
    added_anime_ids = list(
        dict.fromkeys(str(it["existingAnimeId"]) for it in items if it.get("existingAnimeId"))
    )
    tracks_by_anime: dict[str, list[Track]] = {}
    if added_anime_ids:
        db_tracks = (
            await session.execute(
                select(Track)
                .where(Track.anime_id.in_(added_anime_ids))
                .options(selectinload(Track.artist_links).selectinload(TrackArtist.artist))
            )
        ).scalars().all()
        for tr in db_tracks:
            tracks_by_anime.setdefault(tr.anime_id, []).append(tr)

    for it in items:
        aid = it.get("existingAnimeId")
        matching_rules = (
            _lookup_ignored_rules_for_anime(
                rule_index,
                anime_id=aid,
                mal_id=it.get("malId"),
                hikka_slug=it.get("hikkaSlug"),
                animethemes_id=it.get("animethemesId"),
                anime_title=it.get("title"),
            )
            if rule_index is not None
            else []
        )
        db_tracks = tracks_by_anime.get(str(aid), []) if aid else []
        raw_themes = list(it.get("themes") or [])
        annotated_themes: list[dict[str, Any]] = []
        matched_track_ids: set[str] = set()
        matched_rule_ids: set[str] = set()

        for th in raw_themes:
            matched_tr = _match_db_track_for_theme(th, db_tracks) if db_tracks else None
            if matched_tr is not None:
                matched_track_ids.add(matched_tr.id)
                is_banned = bool(matched_tr.is_banned)
                annotated_themes.append(
                    {
                        **th,
                        "trackId": matched_tr.id,
                        "isBanned": is_banned,
                        "banSource": "track" if is_banned else None,
                        "ignoredTrackId": matched_tr.id if is_banned else None,
                        "bannedReason": matched_tr.banned_reason if is_banned else None,
                    }
                )
                continue

            matched_rule = next(
                (r for r in matching_rules if theme_matches_ignored_track(th.get("title"), th.get("slug"), r)),
                None,
            )
            if matched_rule is not None:
                matched_rule_ids.add(matched_rule.id)
                annotated_themes.append(
                    {
                        **th,
                        "trackId": None,
                        "isBanned": True,
                        "banSource": "pre_import",
                        "ignoredTrackId": matched_rule.id,
                        "bannedReason": matched_rule.reason,
                    }
                )
            else:
                annotated_themes.append(
                    {
                        **th,
                        "trackId": None,
                        "isBanned": False,
                        "banSource": None,
                        "ignoredTrackId": None,
                        "bannedReason": None,
                    }
                )

        # Include any extra DB tracks (e.g. soft-banned or custom tracks not returned by Hikka)
        for tr in db_tracks:
            if tr.id not in matched_track_ids:
                annotated_themes.append(_serialize_db_track_as_overview_theme(tr))

        # Include any pre-import rules on added animes not already listed
        if aid:
            for rule in matching_rules:
                if rule.id not in matched_rule_ids and not any(
                    theme_matches_ignored_track(tr.title, tr.animethemes_slug, rule) for tr in db_tracks
                ):
                    annotated_themes.append(_serialize_pre_import_rule_as_overview_theme(rule))

        if annotated_themes:
            it["themes"] = annotated_themes
            it["ignoredTracksCount"] = sum(1 for th in annotated_themes if th.get("isBanned"))
        else:
            banned_db_cnt = sum(1 for tr in db_tracks if tr.is_banned)
            it["ignoredTracksCount"] = banned_db_cnt + len(matching_rules)


async def _load_active_import_keys(session: AsyncSession) -> dict[str, set[Any]]:
    """Collect keys of pending items in queued/running ImportJobs so `not_added` advances immediately."""
    mal_ids: set[int] = set()
    slugs: set[str] = set()
    at_ids: set[int] = set()
    titles: set[str] = set()

    rows = (
        await session.execute(
            select(ImportJob.id, ImportJob.kind, ImportJob.payload, ImportJob.progress).where(
                ImportJob.state.in_(("queued", "running"))
            )
        )
    ).all()
    for job_id, kind, raw_payload, raw_progress in rows:
        cached_job = get_cached_job(job_id)
        if cached_job is not None:
            items = cached_job["items"]
            done_count = len(cached_job["rows"])
        else:
            try:
                payload = json.loads(raw_payload) if raw_payload else {}
                progress = json.loads(raw_progress) if raw_progress else []
            except (TypeError, ValueError):
                continue
            items = payload.get("items") if isinstance(payload, dict) else None
            if not isinstance(items, list):
                continue
            done_count = len(progress) if isinstance(progress, list) else 0
        for item in items[done_count:]:
            if kind == "mal":
                try:
                    mal_ids.add(int(item))
                except (TypeError, ValueError):
                    pass
                continue
            if not isinstance(item, dict):
                continue
            mid = item.get("malId")
            if mid is not None:
                try:
                    mal_ids.add(int(mid))
                except (TypeError, ValueError):
                    pass
            slug = str(item.get("hikkaSlug") or "").strip().lower()
            if slug:
                slugs.add(slug)
            at_id = item.get("animethemesId")
            if at_id is not None:
                try:
                    at_ids.add(int(at_id))
                except (TypeError, ValueError):
                    pass
            title = str(item.get("title") or "").strip()
            if title:
                titles.add(normalize_name(title))

    return {
        "mal_ids": mal_ids,
        "slugs": slugs,
        "at_ids": at_ids,
        "titles": titles,
    }


def _build_lookup_maps(
    animes: list[Anime],
    ignored: list[IgnoredAnime],
    active_imports: dict[str, set[Any]] | None = None,
) -> dict[str, Any]:
    added_by_mal: dict[int, Anime] = {}
    added_by_slug: dict[str, Anime] = {}
    added_by_at: dict[int, Anime] = {}
    added_by_title: dict[str, Anime] = {}
    for a in animes:
        if a.mal_id is not None:
            added_by_mal[int(a.mal_id)] = a
        if a.hikka_slug:
            added_by_slug[a.hikka_slug.strip().lower()] = a
        if a.animethemes_id is not None:
            added_by_at[int(a.animethemes_id)] = a
        if a.title:
            added_by_title[normalize_name(a.title)] = a

    ign_by_mal: dict[int, IgnoredAnime] = {}
    ign_by_slug: dict[str, IgnoredAnime] = {}
    ign_by_at: dict[int, IgnoredAnime] = {}
    ign_by_title: dict[str, IgnoredAnime] = {}
    for ig in ignored:
        if ig.mal_id is not None:
            ign_by_mal[int(ig.mal_id)] = ig
        if ig.hikka_slug:
            ign_by_slug[ig.hikka_slug.strip().lower()] = ig
        if ig.animethemes_id is not None:
            ign_by_at[int(ig.animethemes_id)] = ig
        if ig.title:
            ign_by_title[normalize_name(ig.title)] = ig

    return {
        "added_by_mal": added_by_mal,
        "added_by_slug": added_by_slug,
        "added_by_at": added_by_at,
        "added_by_title": added_by_title,
        "ign_by_mal": ign_by_mal,
        "ign_by_slug": ign_by_slug,
        "ign_by_at": ign_by_at,
        "ign_by_title": ign_by_title,
        "importing_mal": active_imports["mal_ids"] if active_imports else set(),
        "importing_slug": active_imports["slugs"] if active_imports else set(),
        "importing_at": active_imports["at_ids"] if active_imports else set(),
        "importing_title": active_imports["titles"] if active_imports else set(),
    }


def _annotate_overview_item(
    item: dict[str, Any],
    maps: dict[str, Any],
    track_counts: dict[str, int],
) -> dict[str, Any]:
    mal_id = item.get("malId")
    slug = str(item.get("hikkaSlug") or "").strip().lower()
    at_id = item.get("animethemesId")
    norm_title = normalize_name(str(item.get("title") or ""))

    added: Anime | None = None
    if mal_id is not None:
        added = maps["added_by_mal"].get(int(mal_id))
    if added is None and slug:
        added = maps["added_by_slug"].get(slug)
    if added is None and at_id is not None:
        added = maps["added_by_at"].get(int(at_id))
    if added is None and norm_title:
        added = maps["added_by_title"].get(norm_title)

    if added is not None:
        return {
            **item,
            "status": "added",
            "existingAnimeId": added.id,
            "existingTracksCount": track_counts.get(added.id, 0),
            "ignoredId": None,
            "reason": None,
        }

    ignored: IgnoredAnime | None = None
    if mal_id is not None:
        ignored = maps["ign_by_mal"].get(int(mal_id))
    if ignored is None and slug:
        ignored = maps["ign_by_slug"].get(slug)
    if ignored is None and at_id is not None:
        ignored = maps["ign_by_at"].get(int(at_id))
    if ignored is None and norm_title:
        ignored = maps["ign_by_title"].get(norm_title)

    if ignored is not None:
        return {
            **item,
            "status": "ignored",
            "existingAnimeId": None,
            "existingTracksCount": 0,
            "ignoredId": ignored.id,
            "reason": ignored.reason,
        }

    is_importing = bool(
        (mal_id is not None and int(mal_id) in maps.get("importing_mal", ()))
        or (slug and slug in maps.get("importing_slug", ()))
        or (at_id is not None and int(at_id) in maps.get("importing_at", ()))
        or (norm_title and norm_title in maps.get("importing_title", ()))
    )
    if is_importing:
        return {
            **item,
            "status": "importing",
            "existingAnimeId": None,
            "existingTracksCount": 0,
            "ignoredId": None,
            "reason": None,
        }

    return {
        **item,
        "status": "not_added",
        "existingAnimeId": None,
        "existingTracksCount": 0,
        "ignoredId": None,
        "reason": None,
    }


async def _load_overview_lookup_context(
    session: AsyncSession,
    *,
    ignored_rows: list[IgnoredAnime] | None = None,
) -> tuple[dict[str, dict[Any, Any]], dict[str, int], dict[str, int]]:
    """Load lightweight anime/ignored lookup maps, track counts, and tab totals."""
    if ignored_rows is None:
        ignored_rows = (
            await session.execute(select(IgnoredAnime).order_by(IgnoredAnime.created_at.desc()))
        ).scalars().all()
    animes = (await session.execute(select(Anime))).scalars().all()
    track_count_rows = (
        await session.execute(
            select(Track.anime_id, func.count(Track.id))
            .where(Track.is_banned.is_(False))
            .group_by(Track.anime_id)
        )
    ).all()
    track_counts = {str(aid): int(cnt) for aid, cnt in track_count_rows}
    ignored_tracks_count = await count_all_ignored_tracks(session)
    counts = {
        "added": len(animes),
        "ignored": len(ignored_rows),
        "ignoredTracks": ignored_tracks_count,
    }
    active_imports = await _load_active_import_keys(session)
    maps = _build_lookup_maps(animes, ignored_rows, active_imports)
    return maps, track_counts, counts


@router.get("/admin/ost-overview")
async def admin_ost_overview(
    status: str = Query(default="not_added"),
    q: str = Query(default="", max_length=120),
    sort: str = Query(default="popular"),
    year: int | None = Query(default=None, ge=1960, le=2035),
    season: str | None = Query(default=None, max_length=20),
    mediaType: str | None = Query(default=None, max_length=20),
    onlyWithOst: bool = Query(default=True),
    page: int = Query(default=1, ge=1, le=5000),
    pageSize: int = Query(default=12, ge=4, le=24),
    session: AsyncSession = Depends(get_session),
) -> dict:
    norm_status = status.strip().lower()
    if norm_status not in _VALID_OVERVIEW_STATUSES:
        raise HTTPException(status_code=400, detail="Непідтримуваний фільтр статусу")
    norm_sort = sort.strip().lower()
    if norm_sort not in _VALID_OVERVIEW_SORTS:
        norm_sort = "popular"

    cleaned_q = q.strip().lower()

    # Local DB view: already added animes (only branch that needs eager track + artist loading)
    if norm_status == "added":
        animes = (
            await session.execute(
                select(Anime).options(
                    selectinload(Anime.tracks).selectinload(Track.artist_links).selectinload(TrackArtist.artist)
                )
            )
        ).scalars().all()
        ignored_count = int(
            (await session.execute(select(func.count(IgnoredAnime.id)))).scalar_one() or 0
        )
        all_pre_import_rules = (await session.execute(select(IgnoredTrack))).scalars().all()
        banned_db_count = sum(1 for a in animes for tr in (a.tracks or []) if tr.is_banned)
        counts = {
            "added": len(animes),
            "ignored": ignored_count,
            "ignoredTracks": banned_db_count + len(all_pre_import_rules),
        }

        rule_index = _index_ignored_track_rules(all_pre_import_rules) if all_pre_import_rules else None
        serialized = []
        for a in animes:
            matched_rules = (
                _lookup_ignored_rules_for_anime(
                    rule_index,
                    anime_id=a.id,
                    mal_id=a.mal_id,
                    hikka_slug=a.hikka_slug,
                    animethemes_id=a.animethemes_id,
                    anime_title=a.title,
                )
                if rule_index is not None
                else []
            )
            serialized.append(_serialize_db_anime_for_overview(a, matched_rules))
        if cleaned_q:
            serialized = [
                it
                for it in serialized
                if cleaned_q in (it["displayTitle"] or "").lower()
                or cleaned_q in (it["title"] or "").lower()
                or (it["malId"] is not None and cleaned_q == str(it["malId"]))
                or any(
                    cleaned_q in (th.get("title") or "").lower()
                    or any(cleaned_q in art.lower() for art in (th.get("artists") or []))
                    for th in it["themes"]
                )
            ]
        if norm_sort == "newest":
            serialized.sort(key=lambda it: it.get("createdAt") or "", reverse=True)
        elif norm_sort == "title":
            serialized.sort(key=lambda it: normalize_name(it["displayTitle"] or it["title"]))
        else:
            serialized.sort(
                key=lambda it: (-int(it["themesCount"]), normalize_name(it["displayTitle"] or it["title"]))
            )

        total = len(serialized)
        total_pages = max(1, math.ceil(total / pageSize))
        safe_page = min(page, total_pages)
        start = (safe_page - 1) * pageSize
        page_items = serialized[start : start + pageSize]
        return {
            "items": page_items,
            "status": norm_status,
            "page": safe_page,
            "nextPage": safe_page + 1 if safe_page < total_pages else None,
            "hasNext": safe_page < total_pages,
            "total": total,
            "totalPages": total_pages,
            "counts": counts,
            "indexStatus": _build_index_status(),
            "source": "catalog",
        }

    # Local DB view: ignored & soft-banned tracks
    if norm_status == "ignored_tracks":
        added_count = int((await session.execute(select(func.count(Anime.id)))).scalar_one() or 0)
        ignored_animes_count = int(
            (await session.execute(select(func.count(IgnoredAnime.id)))).scalar_one() or 0
        )
        all_items = await list_all_ignored_tracks(session)
        counts = {
            "added": added_count,
            "ignored": ignored_animes_count,
            "ignoredTracks": len(all_items),
        }

        filtered = all_items
        if cleaned_q:
            filtered = [
                it
                for it in filtered
                if cleaned_q in (it.get("title") or "").lower()
                or cleaned_q in (it.get("artistDisplay") or "").lower()
                or cleaned_q in (it.get("animeDisplayTitle") or "").lower()
                or cleaned_q in (it.get("animeTitle") or "").lower()
                or cleaned_q in (it.get("reason") or "").lower()
                or (it.get("malId") is not None and cleaned_q == str(it["malId"]))
            ]

        if norm_sort == "title":
            filtered.sort(key=lambda it: normalize_name(it.get("title") or ""))
        elif norm_sort in {"popular", "score"}:
            filtered.sort(
                key=lambda it: (
                    normalize_name(it.get("animeDisplayTitle") or it.get("animeTitle") or ""),
                    _theme_sort_tuple(it),
                )
            )
        else:
            filtered.sort(key=lambda it: it.get("bannedAt") or "", reverse=True)

        total = len(filtered)
        total_pages = max(1, math.ceil(total / pageSize))
        safe_page = min(page, total_pages)
        start = (safe_page - 1) * pageSize
        page_items = filtered[start : start + pageSize]
        return {
            "items": page_items,
            "status": norm_status,
            "page": safe_page,
            "nextPage": safe_page + 1 if safe_page < total_pages else None,
            "hasNext": safe_page < total_pages,
            "total": total,
            "totalPages": total_pages,
            "counts": counts,
            "indexStatus": _build_index_status(),
            "source": "ignored_tracks",
        }

    ignored_rows = (
        await session.execute(select(IgnoredAnime).order_by(IgnoredAnime.created_at.desc()))
    ).scalars().all()

    # Local DB view: ignored animes (no track joins required)
    if norm_status == "ignored":
        added_count = int((await session.execute(select(func.count(Anime.id)))).scalar_one() or 0)
        ignored_tracks_count = await count_all_ignored_tracks(session)
        counts = {
            "added": added_count,
            "ignored": len(ignored_rows),
            "ignoredTracks": ignored_tracks_count,
        }

        serialized = [serialize_ignored_anime(row) for row in ignored_rows]
        if cleaned_q:
            serialized = [
                it
                for it in serialized
                if cleaned_q in (it["displayTitle"] or "").lower()
                or cleaned_q in (it["title"] or "").lower()
                or cleaned_q in (it.get("reason") or "").lower()
                or (it["malId"] is not None and cleaned_q == str(it["malId"]))
            ]
        if year is not None:
            serialized = [it for it in serialized if it.get("year") == year]
        if season:
            norm_s = season.strip().lower()
            serialized = [it for it in serialized if str(it.get("season") or "").lower() == norm_s]

        if norm_sort == "title":
            serialized.sort(key=lambda it: normalize_name(it["displayTitle"] or it["title"]))
        elif norm_sort in {"popular", "score"}:
            serialized.sort(
                key=lambda it: (-int(it.get("themesCount") or 0), normalize_name(it["displayTitle"] or it["title"]))
            )
        else:
            serialized.sort(key=lambda it: it.get("ignoredAt") or "", reverse=True)

        total = len(serialized)
        total_pages = max(1, math.ceil(total / pageSize))
        safe_page = min(page, total_pages)
        start = (safe_page - 1) * pageSize
        page_items = serialized[start : start + pageSize]
        await _annotate_overview_items_with_tracks(session, page_items)
        return {
            "items": page_items,
            "status": norm_status,
            "page": safe_page,
            "nextPage": safe_page + 1 if safe_page < total_pages else None,
            "hasNext": safe_page < total_pages,
            "total": total,
            "totalPages": total_pages,
            "counts": counts,
            "indexStatus": _build_index_status(),
            "source": "ignored",
        }

    # Upstream Hikka browse (`all` or `not_added`): status is resolved from cheap raw list pages,
    # only the visible page gets enriched with OST data, so pagination is exact.
    maps, track_counts, counts = await _load_overview_lookup_context(session, ignored_rows=ignored_rows)
    filters = {
        "query": q.strip() if len(cleaned_q) >= 2 else "",
        "sort": "popular" if norm_sort == "title" else norm_sort,
        "year": year,
        "season": season,
        "media_type": mediaType,
    }
    total_exact = True

    index_entry_ref: dict[str, Any] | None = None
    try:
        if norm_status == "all":
            raw_res = await fetch_hikka_raw_page(page=page, page_size=pageSize, **filters)
            page_raws = raw_res["items"]
            if not mediaType:
                page_raws = [
                    r for r in page_raws
                    if str(r.get("media_type") or "").strip().lower() != "music"
                ]
            total = raw_res["total"]
            total_pages = raw_res["totalPages"]
            safe_page = raw_res["page"]
            lites_all = [
                {
                    "malId": normalize_hikka_anime(r).get("malId"),
                    "hikkaSlug": normalize_hikka_anime(r).get("hikkaSlug"),
                    "raw": compact_raw_hikka_item(r),
                }
                for r in page_raws
            ]
            enriched = await _enrich_lites_cached(lites_all, require_detail=True)
            if onlyWithOst:
                enriched = [it for it in enriched if int(it.get("themesCount") or 0) > 0]
        else:
            entry = _get_overview_index(filters)
            index_entry_ref = entry
            need = page * pageSize

            def _not_added() -> list[dict[str, Any]]:
                return [
                    lite for lite in _iter_overview_index(entry)
                    if (mediaType or lite.get("mediaType") != "music")
                    and (not onlyWithOst or _lite_known_has_ost(lite) is not False)
                    and _annotate_overview_item(lite, maps, track_counts)["status"] == "not_added"
                ]

            async with httpx.AsyncClient(
                timeout=15.0,
                headers=HIKKA_HTTP_HEADERS,
                follow_redirects=True,
                limits=httpx.Limits(max_connections=16, max_keepalive_connections=10),
            ) as http_client:
                async with entry["lock"]:
                    filtered = _not_added()
                    while len(filtered) < need and not _overview_index_complete(entry):
                        await _fetch_overview_index_chunk(entry, client=http_client)
                        filtered = _not_added()

                est_total = (
                    len(filtered)
                    if _overview_index_complete(entry)
                    else len(filtered) + max(0, entry["rawTotal"] - sum(1 for _ in _iter_overview_index(entry)))
                )
                total_pages = max(1, math.ceil(est_total / pageSize))
                safe_page = min(page, total_pages)
                start = (safe_page - 1) * pageSize

                use_fast_filter = bool(
                    onlyWithOst
                    and not cleaned_q
                    and year is None
                    and enrich_hikka_raw_items is _default_enrich_hikka_raw_items
                )
                selected_lites: list[dict[str, Any]] = []
                enriched = []
                checked_ids: set[int] = set()
                batches_done = 0
                while len(enriched) < pageSize and batches_done < 10:
                    candidates = [lite for lite in filtered[start:] if id(lite) not in checked_ids]
                    if not candidates:
                        if _overview_index_complete(entry):
                            break
                        async with entry["lock"]:
                            await _fetch_overview_index_chunk(entry, client=http_client)
                            filtered = _not_added()
                        candidates = [lite for lite in filtered[start:] if id(lite) not in checked_ids]
                        if not candidates:
                            break
                    remaining = pageSize - len(enriched)
                    # Batch 80 candidates at once when fast-filtering via AnisongDB (1 single HTTP POST!)
                    batch_size = max(remaining, 80 if use_fast_filter else 16) if onlyWithOst else remaining
                    batch = candidates[:batch_size]
                    checked_ids.update(id(lite) for lite in batch)
                    batches_done += 1
                    batch_enriched = await _enrich_lites_cached(
                        batch,
                        fast_ost_filter=use_fast_filter,
                        client=http_client,
                    )
                    for lite, item in zip(batch, batch_enriched):
                        has_ost = int(item.get("themesCount") or 0) > 0
                        lite["hasOst"] = has_ost
                        if onlyWithOst and not has_ost:
                            continue
                        if len(enriched) < pageSize:
                            selected_lites.append(lite)
                            enriched.append(item)
                    if not onlyWithOst:
                        break

                # Ensure the <=24 visible cards on this page have full Hikka detail (hasFranchise + Spotify links)
                if selected_lites and use_fast_filter:
                    enriched = await _enrich_lites_cached(
                        selected_lites,
                        require_detail=True,
                        client=http_client,
                    )

            filtered = _not_added()
            any_unchecked = any(_lite_known_has_ost(lt) is None for lt in filtered)
            if _overview_index_complete(entry) and not any_unchecked:
                total = len(filtered)
            else:
                scanned = sum(1 for _ in _iter_overview_index(entry))
                total = len(filtered) + max(0, entry["rawTotal"] - scanned)
                total_exact = _overview_index_complete(entry) and not any_unchecked
                need_bg = not _overview_index_complete(entry) or (
                    any_unchecked and enrich_hikka_raw_items is _default_enrich_hikka_raw_items
                )
                if need_bg and (entry["task"] is None or entry["task"].done()):
                    entry["task"] = asyncio.create_task(_complete_overview_index(entry))

            total_pages = max(1, math.ceil(total / pageSize))
            safe_page = min(safe_page, total_pages)
            _schedule_prefetch_lites(filtered[start + pageSize : start + pageSize * 4], page_size=pageSize)
    except Exception as exc:
        logger.warning("OST overview upstream fetch failed: %s", exc)
        raise HTTPException(
            status_code=502,
            detail="Не вдалося завантажити каталог аніме з OST (Hikka тимчасово недоступна)",
        ) from exc

    collected = [_annotate_overview_item(it, maps, track_counts) for it in enriched]
    if norm_sort == "title":
        collected.sort(key=lambda it: normalize_name(it["displayTitle"] or it["title"]))

    await _annotate_overview_items_with_tracks(session, collected)

    return {
        "items": collected,
        "status": norm_status,
        "page": safe_page,
        "nextPage": safe_page + 1 if safe_page < total_pages else None,
        "hasNext": safe_page < total_pages,
        "total": total,
        "totalExact": total_exact,
        "totalPages": total_pages,
        "counts": counts,
        "indexStatus": _build_index_status(index_entry_ref),
        "source": "hikka",
    }


@router.get("/admin/ost-overview/index-status")
async def admin_ost_overview_index_status(
    q: str = Query(default="", max_length=120),
    sort: str = Query(default="popular"),
    year: int | None = Query(default=None, ge=1960, le=2035),
    season: str | None = Query(default=None, max_length=20),
    mediaType: str | None = Query(default=None, max_length=20),
) -> dict:
    """Lightweight (<1ms, zero-DB, zero-HTTP) status of background OST indexing & persistent cache."""
    ost_overview_cache.ensure_loaded()
    norm_sort = sort.strip().lower()
    if norm_sort not in _VALID_OVERVIEW_SORTS:
        norm_sort = "popular"
    cleaned_q = q.strip().lower()
    filters = {
        "query": q.strip() if len(cleaned_q) >= 2 else "",
        "sort": "popular" if norm_sort == "title" else norm_sort,
        "year": year,
        "season": season,
        "media_type": mediaType,
    }
    key = repr(sorted(filters.items()))
    return _build_index_status(_overview_indexes.get(key))


async def shutdown_ost_overview_tasks() -> None:
    """Cancel background OST overview indexing/prefetch tasks and flush persistent cache on shutdown."""
    tasks: list[asyncio.Task[Any]] = []
    for entry in list(_overview_indexes.values()):
        t = entry.get("task")
        if t and not t.done():
            t.cancel()
            tasks.append(t)
    for pt in list(_prefetch_tasks):
        if not pt.done():
            pt.cancel()
            tasks.append(pt)
    _prefetch_tasks.clear()
    for t in tasks:
        try:
            await t
        except (asyncio.CancelledError, Exception):
            pass
    await ost_overview_cache.flush()


@router.post("/admin/ost-overview/reindex")
async def admin_ost_overview_reindex(
    full: bool = Query(default=False),
) -> dict:
    """Invalidate persistent Hikka browse lists (and recent/all OST cache entries) to trigger a fresh scan."""
    for entry in list(_overview_indexes.values()):
        task = entry.get("task")
        if task and not task.done():
            task.cancel()
    _overview_indexes.clear()
    for pt in list(_prefetch_tasks):
        if not pt.done():
            pt.cancel()
    _prefetch_tasks.clear()
    cleared = ost_overview_cache.invalidate(full=full)
    return {"ok": True, **cleared}


@router.get("/admin/ost-overview/franchise")
async def admin_ost_overview_franchise(
    slug: str | None = Query(default=None, max_length=255),
    malId: int | None = Query(default=None, ge=1),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """Fetch all anime entries in the same Hikka franchise, annotated with local added/ignored status."""
    cleaned_slug = slug.strip() if slug and slug.strip() else None
    if not cleaned_slug and malId is None:
        raise HTTPException(status_code=400, detail="Вкажіть Hikka slug або MAL ID тайтлу")

    resolved_slug = cleaned_slug
    if not resolved_slug and malId is not None:
        basic = await fetch_hikka_anime(malId)
        resolved_slug = (basic.get("hikkaSlug") or "").strip() if basic else None

    maps, track_counts, counts = await _load_overview_lookup_context(session)
    if not resolved_slug:
        return {
            "items": [],
            "hasFranchise": False,
            "slug": None,
            "seedMalId": malId,
            "total": 0,
            "withOstCount": 0,
            "counts": counts,
            "source": "hikka",
        }

    try:
        res = await fetch_hikka_franchise(resolved_slug, enrich_themes=True)
    except Exception as exc:
        logger.warning("OST overview franchise fetch failed for %s: %s", resolved_slug, exc)
        raise HTTPException(
            status_code=502,
            detail="Не вдалося завантажити франшизу з Hikka (спробуйте ще раз пізніше)",
        ) from exc

    norm_seed_slug = resolved_slug.lower()
    annotated_items: list[dict[str, Any]] = []
    for raw_item in res.get("items") or []:
        annotated = _annotate_overview_item(raw_item, maps, track_counts)
        item_mal = annotated.get("malId")
        item_slug = str(annotated.get("hikkaSlug") or "").strip().lower()
        annotated["isSeed"] = bool(
            (malId is not None and item_mal is not None and int(item_mal) == int(malId))
            or (norm_seed_slug and item_slug == norm_seed_slug)
        )
        annotated_items.append(annotated)

    await _annotate_overview_items_with_tracks(session, annotated_items)

    with_ost_count = sum(1 for it in annotated_items if int(it.get("themesCount") or 0) > 0)
    return {
        "items": annotated_items,
        "hasFranchise": bool(res.get("hasFranchise")) and len(annotated_items) > 0,
        "slug": resolved_slug,
        "seedMalId": malId,
        "total": len(annotated_items),
        "withOstCount": with_ost_count,
        "counts": counts,
        "source": res.get("source") or "hikka",
    }


@router.get("/admin/ost-overview/themes")
async def admin_ost_overview_themes(
    slug: str | None = Query(default=None, max_length=255),
    malId: int | None = Query(default=None, ge=1),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """On-demand OST list lookup for an anime (prefers accurate MAL/AnisongDB themes over Hikka OST)."""
    detail = None
    if malId is not None:
        detail = await fetch_anime_by_mal_id(malId)
    if (not detail or not detail.get("themes")) and slug and slug.strip():
        detail = await fetch_hikka_anime_detail(slug.strip())
    if not detail:
        return {"themes": []}

    raw_themes = list(detail.get("themes") or [])
    cleaned_slug = slug.strip() if slug and slug.strip() else None
    anime_db: Anime | None = None
    if malId is not None:
        anime_db = (await session.execute(select(Anime).where(Anime.mal_id == malId))).scalar_one_or_none()
    if anime_db is None and cleaned_slug:
        anime_db = (
            await session.execute(select(Anime).where(Anime.hikka_slug == cleaned_slug))
        ).scalar_one_or_none()
    db_tracks: list[Track] = []
    if anime_db is not None:
        db_tracks = (
            await session.execute(select(Track).where(Track.anime_id == anime_db.id))
        ).scalars().all()

    rules = await find_ignored_tracks_for_anime(
        session,
        anime_id=anime_db.id if anime_db else None,
        mal_id=malId,
        hikka_slug=cleaned_slug,
        anime_title=detail.get("title"),
    )
    annotated = []
    for th in raw_themes:
        matched_tr = _match_db_track_for_theme(th, db_tracks) if db_tracks else None
        if matched_tr is not None:
            is_banned = bool(matched_tr.is_banned)
            annotated.append(
                {
                    **th,
                    "trackId": matched_tr.id,
                    "isBanned": is_banned,
                    "banSource": "track" if is_banned else None,
                    "ignoredTrackId": matched_tr.id if is_banned else None,
                    "bannedReason": matched_tr.banned_reason if is_banned else None,
                }
            )
            continue

        matched_rule = next(
            (r for r in rules if theme_matches_ignored_track(th.get("title"), th.get("slug"), r)),
            None,
        )
        annotated.append(
            {
                **th,
                "trackId": None,
                "isBanned": matched_rule is not None,
                "banSource": "pre_import" if matched_rule is not None else None,
                "ignoredTrackId": matched_rule.id if matched_rule is not None else None,
                "bannedReason": matched_rule.reason if matched_rule is not None else None,
            }
        )
    return {"themes": annotated}


@router.get("/admin/ignored-animes")
async def admin_list_ignored_animes(
    session: AsyncSession = Depends(get_session),
) -> dict:
    rows = (
        await session.execute(select(IgnoredAnime).order_by(IgnoredAnime.created_at.desc()))
    ).scalars().all()
    return {"items": [serialize_ignored_anime(r) for r in rows]}


@router.post("/admin/ignored-animes", status_code=201)
async def admin_ignore_anime(
    body: IgnoreAnimeRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    row, created = await upsert_ignored_anime(
        session,
        title=body.title,
        mal_id=body.malId,
        hikka_slug=body.hikkaSlug,
        animethemes_id=body.animethemesId,
        title_ua=body.titleUa,
        poster=body.poster,
        year=body.year,
        season=body.season,
        themes_count=body.themesCount,
        reason=body.reason,
    )
    await session.commit()
    return {"ok": True, "created": created, "item": serialize_ignored_anime(row)}


@router.post("/admin/ignored-animes/batch", status_code=201)
async def admin_ignore_animes_batch(
    body: IgnoreAnimeBatchRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    items = []
    for entry in body.entries:
        row, _ = await upsert_ignored_anime(
            session,
            title=entry.title,
            mal_id=entry.malId,
            hikka_slug=entry.hikkaSlug,
            animethemes_id=entry.animethemesId,
            title_ua=entry.titleUa,
            poster=entry.poster,
            year=entry.year,
            season=entry.season,
            themes_count=entry.themesCount,
            reason=entry.reason,
        )
        items.append(serialize_ignored_anime(row))
    await session.commit()
    return {"ok": True, "ignored": items, "count": len(items)}


@router.delete("/admin/ignored-animes/{ignored_id}")
async def admin_unignore_anime(
    ignored_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    row = await session.get(IgnoredAnime, ignored_id)
    if not row:
        raise HTTPException(status_code=404, detail="Запис у списку ігнорованих не знайдено")
    await session.delete(row)
    await session.commit()
    return {"ok": True}


@router.get("/admin/ignored-tracks")
async def admin_list_ignored_tracks(
    session: AsyncSession = Depends(get_session),
) -> dict:
    items = await list_all_ignored_tracks(session)
    return {"items": items, "count": len(items)}


@router.post("/admin/ignored-tracks", status_code=201)
async def admin_ignore_track(
    body: IgnoreTrackRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    item, created, catalog_mutated = await ignore_or_ban_track(
        session,
        track_id=body.trackId,
        anime_id=body.animeId,
        mal_id=body.malId,
        hikka_slug=body.hikkaSlug,
        animethemes_id=body.animethemesId,
        anime_title=body.animeTitle,
        anime_title_ua=body.animeTitleUa,
        anime_poster=body.animePoster,
        track_slug=body.slug,
        track_type=body.type,
        type_number=body.typeNumber,
        title=body.title,
        artists=body.artists,
        reason=body.reason,
    )
    await session.commit()
    if catalog_mutated:
        await radio_engine.on_catalog_changed(f"track banned {item['id']}")
    return {"ok": True, "created": created, "kind": item["kind"], "item": item}


@router.delete("/admin/ignored-tracks/{entry_id}")
async def admin_unignore_track(
    entry_id: str,
    session: AsyncSession = Depends(get_session),
) -> dict:
    kind, catalog_mutated = await unignore_or_unban_track(session, entry_id)
    await session.commit()
    if catalog_mutated:
        await radio_engine.on_catalog_changed(f"track unbanned {entry_id}")
    return {"ok": True, "kind": kind}


class BackgroundBatch(BaseModel):
    entries: list[dict] = Field(min_length=1, max_length=1000)
    enrichHikka: bool = True


class BackgroundMal(BaseModel):
    malIds: list[int] = Field(min_length=1, max_length=1000)
    importThemes: bool = True


@router.post("/admin/imports", status_code=202)
async def start_import(body: BackgroundBatch | BackgroundMal, session: AsyncSession = Depends(get_session)):
    if isinstance(body, BackgroundMal):
        ids = list(dict.fromkeys(mid for mid in body.malIds if mid > 0))
        if not ids:
            raise HTTPException(422, "Не вказані MAL ID")
        return await enqueue(session, "mal", dict(items=ids, enrich=body.importThemes))
    return await enqueue(session, "themes", dict(items=body.entries, enrich=body.enrichHikka))


@router.get("/admin/imports")
async def imports_list(session: AsyncSession = Depends(get_session)):
    rows = await session.scalars(select(ImportJob).order_by(
        ImportJob.state.in_(("queued", "running", "paused")).desc(), ImportJob.created_at.desc()).limit(50))
    return [describe(job) for job in rows]


class OstOverviewBulkImportRequest(BaseModel):
    q: str = Field(default="", max_length=120)
    sort: str = Field(default="popular")
    year: int | None = Field(default=None, ge=1960, le=2035)
    season: str | None = Field(default=None, max_length=20)
    mediaType: str | None = Field(default=None, max_length=20)
    onlyWithOst: bool = True
    limit: int | None = Field(default=None, ge=1, le=20000)


def _build_bulk_import_entry(item: dict[str, Any]) -> dict[str, Any]:
    genres = item.get("genres")
    return {
        "animethemesId": item.get("animethemesId"),
        "malId": item.get("malId"),
        "hikkaSlug": item.get("hikkaSlug") or None,
        "title": item.get("title") or item.get("displayTitle"),
        "titleJa": item.get("titleJa") or None,
        "titleUa": item.get("titleUa") or None,
        "poster": item.get("poster") or None,
        "year": item.get("year"),
        "season": item.get("season") or None,
        "mediaType": item.get("mediaType") or None,
        "animeStatus": item.get("animeStatus") or None,
        "episodes": item.get("episodes"),
        "score": item.get("score"),
        "studio": item.get("studio") or None,
        "genres": genres if isinstance(genres, list) and genres else None,
        "hasFranchise": item.get("hasFranchise") if isinstance(item.get("hasFranchise"), bool) else None,
        "source": item.get("source") or None,
        "themes": list(item.get("themes") or []),
    }


@router.post("/admin/ost-overview/import-bulk", status_code=202)
async def admin_ost_overview_import_bulk(
    body: OstOverviewBulkImportRequest,
    session: AsyncSession = Depends(get_session),
) -> dict:
    """Enqueue a background ImportJob for the next N (or all) `not_added` anime matching current filters."""
    norm_sort = body.sort.strip().lower()
    if norm_sort not in _VALID_OVERVIEW_SORTS:
        norm_sort = "popular"
    cleaned_q = body.q.strip().lower()
    filters = {
        "query": body.q.strip() if len(cleaned_q) >= 2 else "",
        "sort": "popular" if norm_sort == "title" else norm_sort,
        "year": body.year,
        "season": body.season,
        "media_type": body.mediaType,
    }
    maps, track_counts, _ = await _load_overview_lookup_context(session)
    index_entry = _get_overview_index(filters)
    target_limit = body.limit

    def _candidates() -> list[dict[str, Any]]:
        return [
            lite for lite in _iter_overview_index(index_entry)
            if (body.mediaType or lite.get("mediaType") != "music")
            and (not body.onlyWithOst or _lite_known_has_ost(lite) is not False)
            and _annotate_overview_item(lite, maps, track_counts)["status"] == "not_added"
        ]

    entries: list[dict[str, Any]] = []
    seen_lite_ids: set[int] = set()
    need_full_scan = target_limit is None or norm_sort == "title"

    try:
        async with httpx.AsyncClient(
            timeout=15.0,
            headers=HIKKA_HTTP_HEADERS,
            follow_redirects=True,
            limits=httpx.Limits(max_connections=16, max_keepalive_connections=10),
        ) as http_client:
            if need_full_scan:
                async with index_entry["lock"]:
                    while not _overview_index_complete(index_entry):
                        await _fetch_overview_index_chunk(index_entry, client=http_client)
            else:
                async with index_entry["lock"]:
                    while len(_candidates()) < target_limit and not _overview_index_complete(index_entry):
                        await _fetch_overview_index_chunk(index_entry, client=http_client)

            while need_full_scan or len(entries) < target_limit:
                unchecked_batch: list[dict[str, Any]] = []
                progressed = False
                for lite in _candidates():
                    lid = id(lite)
                    if lid in seen_lite_ids:
                        continue
                    cached = ost_overview_cache.get_theme_entry(lite.get("hikkaSlug"), lite.get("malId"))
                    if cached is not None:
                        seen_lite_ids.add(lid)
                        progressed = True
                        has_ost = bool(cached.get("hasOst"))
                        lite["hasOst"] = has_ost
                        if body.onlyWithOst and not has_ost:
                            continue
                        built = ost_overview_cache.build_entry_from_cached(lite, cached)
                        entries.append(_build_bulk_import_entry(built))
                        if not need_full_scan and len(entries) >= target_limit:
                            break
                    else:
                        unchecked_batch.append(lite)
                        if len(unchecked_batch) >= 200:
                            break

                if not need_full_scan and len(entries) >= target_limit:
                    break

                if unchecked_batch:
                    progressed = True
                    seen_lite_ids.update(id(lt) for lt in unchecked_batch)
                    enriched_batch = await _enrich_lites_cached(
                        unchecked_batch,
                        fast_ost_filter=body.onlyWithOst,
                        client=http_client,
                    )
                    for lite, item in zip(unchecked_batch, enriched_batch):
                        has_ost = int(item.get("themesCount") or 0) > 0
                        lite["hasOst"] = has_ost
                        if body.onlyWithOst and not has_ost:
                            continue
                        entries.append(_build_bulk_import_entry(item))
                        if not need_full_scan and len(entries) >= target_limit:
                            break
                    continue

                if _overview_index_complete(index_entry):
                    if not progressed:
                        break
                    continue

                async with index_entry["lock"]:
                    before_pages = len(index_entry["pages"])
                    await _fetch_overview_index_chunk(index_entry, client=http_client)
                    if len(index_entry["pages"]) == before_pages and not progressed:
                        break
    except Exception as exc:
        logger.warning("OST overview bulk enqueue failed: %s", exc)
        raise HTTPException(
            status_code=502,
            detail="Не вдалося підготувати список тайтлів для масового імпорту (Hikka тимчасово недоступна)",
        ) from exc

    if norm_sort == "title":
        entries.sort(key=lambda e: normalize_name(str(e.get("titleUa") or e.get("title") or "")))
    if target_limit is not None:
        entries = entries[:target_limit]

    if not entries:
        raise HTTPException(status_code=409, detail="Немає недоданих тайтлів із OST за поточними фільтрами")

    return await enqueue(
        session,
        "themes",
        {"items": entries, "enrich": any(not e.get("hikkaSlug") for e in entries)},
    )


@router.get("/admin/imports/{jid}")
async def import_status(
    jid: str,
    summary: bool = False,
    offset: int = Query(default=0, ge=0),
    session: AsyncSession = Depends(get_session),
):
    job = await session.get(ImportJob, jid)
    if not job:
        raise HTTPException(404, "Завдання не знайдено")
    return describe(job, not summary, offset=offset)


@router.post("/admin/imports/{jid}/{action}")
async def control_import(jid: str, action: str, session: AsyncSession = Depends(get_session)):
    job = await session.get(ImportJob, jid)
    if not job:
        raise HTTPException(404, "Завдання не знайдено")
    if action == "retry" and job.state in ("cancelled", "done"):
        payload = json.loads(job.payload)
        payload["items"] = [payload["items"][i] for i, r in enumerate(json.loads(job.progress)) if "error" in r]
        if not payload["items"]:
            raise HTTPException(409, "Немає помилок для повтору")
        return await enqueue(session, job.kind, payload)
    states = {"pause": (("queued", "running"), "paused"), "cancel": (("queued", "running", "paused"), "cancelled"),
              "resume": (("paused",), "queued")}
    if action not in states:
        raise HTTPException(400, "Невідома дія")
    allowed, target = states[action]
    if action in ("pause", "cancel"):
        await flush_job_progress(session, jid)
    result = await session.execute(update(ImportJob).where(ImportJob.id == jid, ImportJob.state.in_(allowed))
                                   .values(state=target))
    if not result.rowcount:
        await session.rollback()
        raise HTTPException(409, "Стан завдання вже змінився")
    await session.commit()
    invalidate_job_cache(jid)
    await session.refresh(job)
    if action in ("pause", "cancel"):
        await radio_engine.on_catalog_changed("Import stopped")
    return describe(job)
