"""Hikka API client: Ukrainian anime metadata, search, and OST (OP/ED + Spotify) fallback parser."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import html
import logging
import re
import time
from typing import Any

import httpx
from backend.services.resilience import guarded_http

from backend.services.theme_sources import (
    fetch_anisongdb_by_mal_ids,
    merge_theme_lists,
    person_names_match,
)

logger = logging.getLogger(__name__)

HIKKA_BASE_URL = "https://api.hikka.io"
HTTP_HEADERS = {
    "User-Agent": "SakuraDio/2.0 (Anime Online Radio)",
    "Accept": "application/json",
}

HIKKA_SORT_MAP: dict[str, list[str]] = {
    "popular": ["scored_by:desc"],
    "score": ["score:desc", "scored_by:desc"],
    "newest": ["start_date:desc"],
}
VALID_HIKKA_SEASONS = {"winter", "spring", "summer", "fall"}
VALID_HIKKA_MEDIA_TYPES = {"tv", "movie", "ova", "ona", "special", "music"}
VALID_HIKKA_WATCH_STATUSES = {"completed", "watching", "planned", "on_hold", "dropped"}


class HikkaAuthError(Exception):
    """Raised when a user's Hikka OAuth token is invalid, expired, or lacks required scopes."""


class HikkaApiError(Exception):
    """Raised when Hikka API fails with a non-auth HTTP or network error."""

_DETAIL_CACHE_TTL_SEC = 6 * 3600.0
_DETAIL_CACHE_MAX_SIZE = 12000
_detail_cache: dict[str, tuple[float, dict[str, Any]]] = {}

_FRANCHISE_CACHE_TTL_SEC = 15 * 60.0
_FRANCHISE_CACHE_MAX_SIZE = 240
_franchise_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_MAX_FRANCHISE_PAGES = 3
_MAX_FRANCHISE_HIKKA_DETAIL_FALLBACKS = 16


def _cache_get_detail(slug: str) -> dict[str, Any] | None:
    cached = _detail_cache.get(slug)
    if not cached:
        return None
    ts, payload = cached
    if time.monotonic() - ts > _DETAIL_CACHE_TTL_SEC:
        _detail_cache.pop(slug, None)
        return None
    return payload


def _cache_set_detail(slug: str, payload: dict[str, Any]) -> None:
    if len(_detail_cache) >= _DETAIL_CACHE_MAX_SIZE:
        # Evict oldest ~20% entries
        evict_count = max(1, _DETAIL_CACHE_MAX_SIZE // 5)
        for old_key in list(_detail_cache.keys())[:evict_count]:
            _detail_cache.pop(old_key, None)
    _detail_cache[slug] = (time.monotonic(), payload)


def _copy_franchise_payload(payload: dict[str, Any]) -> dict[str, Any]:
    return {
        **payload,
        "items": [
            {
                **it,
                "themes": [dict(th, artists=list(th.get("artists") or [])) for th in (it.get("themes") or [])],
            }
            for it in (payload.get("items") or [])
        ],
    }


def _cache_get_franchise(slug: str) -> dict[str, Any] | None:
    cached = _franchise_cache.get(slug)
    if not cached:
        return None
    ts, payload = cached
    if time.monotonic() - ts > _FRANCHISE_CACHE_TTL_SEC:
        _franchise_cache.pop(slug, None)
        return None
    return _copy_franchise_payload(payload)


def _cache_set_franchise(slug: str, payload: dict[str, Any]) -> None:
    if len(_franchise_cache) >= _FRANCHISE_CACHE_MAX_SIZE:
        evict_count = max(1, _FRANCHISE_CACHE_MAX_SIZE // 5)
        for old_key in list(_franchise_cache.keys())[:evict_count]:
            _franchise_cache.pop(old_key, None)
    _franchise_cache[slug] = (time.monotonic(), _copy_franchise_payload(payload))


def clear_hikka_detail_cache() -> None:
    """Clear in-memory Hikka detail & franchise caches (primarily for tests)."""
    _detail_cache.clear()
    _franchise_cache.clear()


def clear_hikka_franchise_cache() -> None:
    """Clear in-memory Hikka franchise cache (primarily for tests)."""
    _franchise_cache.clear()


def normalize_hikka_anime(data: dict[str, Any], fallback_mal_id: int | None = None) -> dict[str, Any]:
    """Normalize Hikka API response into sakuradio. anime preview fields."""
    mal_id = data.get("mal_id") or fallback_mal_id
    title_en = (data.get("title_en") or "").strip()
    title_ja = (data.get("title_ja") or "").strip()
    title_orig = (data.get("title_original") or "").strip()
    title_ua = (data.get("title_ua") or "").strip() or None
    title = title_en or title_ja or title_orig or title_ua or f"MAL #{mal_id}"
    poster = (data.get("image") or data.get("poster") or "").strip() or None
    slug = (data.get("slug") or "").strip() or None

    return {
        "malId": int(mal_id) if mal_id is not None else None,
        "hikkaSlug": slug,
        "title": title,
        "titleEn": title_en or None,
        "titleJa": title_ja or None,
        "titleUa": title_ua,
        "poster": poster,
        "year": data.get("year"),
        "season": data.get("season"),
        "raw": {
            "title_en": title_en or None,
            "title_ja": title_ja or None,
            "title_ua": title_ua,
            "slug": slug,
        },
    }


def parse_hikka_ost(ost_list: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """Parse Hikka `ost` array into normalized sakuradio. theme items."""
    themes: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for item in ost_list or []:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()
        if not title:
            continue
        raw_type = str(item.get("ost_type") or "").strip().lower()
        if raw_type == "opening":
            track_type = "OP"
        elif raw_type == "ending":
            track_type = "ED"
        else:
            track_type = "OST"

        idx = item.get("index")
        type_number: int | None = None
        if track_type in {"OP", "ED"} and idx is not None:
            try:
                v = int(idx)
                type_number = v if v > 0 else None
            except (TypeError, ValueError):
                type_number = None

        slug = f"{track_type}{type_number or ''}"
        dedupe_key = (slug.lower(), title.lower())
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)

        author = str(item.get("author") or "").strip()
        artists = [author] if author else []
        spotify = str(item.get("spotify") or "").strip() or None

        themes.append(
            {
                "slug": slug,
                "type": track_type,
                "typeNumber": type_number,
                "title": title,
                "artists": artists,
                "partLabel": None,
                "spotify": spotify,
            }
        )
    return themes


async def fetch_hikka_anime(mal_id: int) -> dict[str, Any] | None:
    """Fetch anime info from Hikka by MyAnimeList ID. Returns None if not found."""
    url = f"{HIKKA_BASE_URL}/integrations/mal/anime/{mal_id}"
    try:
        async with httpx.AsyncClient(timeout=12.0, headers=HTTP_HEADERS, follow_redirects=True) as client:
            resp = await guarded_http("Hikka", client.get, url)
            if resp.status_code == 404:
                return None
            resp.raise_for_status()
            data = resp.json()
            if not isinstance(data, dict):
                return None
            return normalize_hikka_anime(data, fallback_mal_id=mal_id)
    except httpx.HTTPStatusError as exc:
        logger.warning("Hikka HTTP %s for MAL %s", exc.response.status_code, mal_id)
        return None
    except Exception as exc:
        logger.warning("Hikka request failed for MAL %s: %s", mal_id, exc)
        return None


def _copy_detail_payload(payload: dict[str, Any]) -> dict[str, Any]:
    return {
        **payload,
        "themes": list(payload.get("themes") or []),
        "genres": list(payload.get("genres") or []),
    }


def _extract_hikka_genres(raw_genres: Any) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for item in raw_genres or []:
        if not isinstance(item, dict):
            continue
        label = str(item.get("name_ua") or item.get("name_en") or "").strip()
        if not label:
            continue
        key = label.casefold()
        if key in seen:
            continue
        seen.add(key)
        out.append(label[:40])
        if len(out) >= 8:
            break
    return out


def _extract_hikka_studio(raw_companies: Any) -> str | None:
    studios: list[str] = []
    seen: set[str] = set()
    for item in raw_companies or []:
        if not isinstance(item, dict):
            continue
        if str(item.get("type") or "").strip().lower() != "studio":
            continue
        company = item.get("company")
        if not isinstance(company, dict):
            continue
        name = str(company.get("name") or "").strip()
        if not name:
            continue
        key = name.casefold()
        if key in seen:
            continue
        seen.add(key)
        studios.append(name)
    if not studios:
        return None
    return ", ".join(studios)[:200]


def _clean_person_bio(raw_text: Any, max_len: int = 2000) -> str | None:
    if not raw_text:
        return None
    text = str(raw_text)
    # Strip basic HTML or BBCode formatting tags while preserving line breaks
    text = re.sub(r"<\s*br\s*/?>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"\[/?[a-z]+(?:=[^\]]*)?\]", "", text, flags=re.IGNORECASE)
    text = html.unescape(text)
    lines = [line.strip() for line in text.replace("\r\n", "\n").split("\n")]
    cleaned = "\n".join(line for line in lines if line)
    if not cleaned:
        return None
    return cleaned[:max_len]


async def fetch_hikka_anime_detail(
    slug: str,
    *,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any] | None:
    """Fetch full anime details including `ost` and metadata by Hikka slug."""
    if not slug:
        return None
    cached = _cache_get_detail(slug)
    if cached is not None:
        return _copy_detail_payload(cached)

    url = f"{HIKKA_BASE_URL}/anime/{slug}"
    try:
        if client is not None:
            resp = await guarded_http("Hikka", client.get, url)
        else:
            async with httpx.AsyncClient(timeout=12.0, headers=HTTP_HEADERS, follow_redirects=True) as own_client:
                resp = await guarded_http("Hikka", own_client.get, url)
        if resp.status_code == 404:
            return None
        resp.raise_for_status()
        data = resp.json()
        if not isinstance(data, dict):
            return None
        norm = normalize_hikka_anime(data)
        norm["themes"] = parse_hikka_ost(data.get("ost"))
        raw_season = str(data.get("season") or "").strip().lower()
        norm["season"] = raw_season if raw_season in VALID_HIKKA_SEASONS else None
        raw_year = data.get("year")
        try:
            norm["year"] = int(raw_year) if raw_year is not None and int(raw_year) >= 1900 else None
        except (TypeError, ValueError):
            norm["year"] = None
        norm["mediaType"] = (data.get("media_type") or "").strip().lower() or None
        raw_status = str(data.get("status") or "").strip().lower()
        norm["status"] = raw_status or None
        raw_ep_total = data.get("episodes_total")
        raw_ep_released = data.get("episodes_released")
        try:
            norm["episodesTotal"] = int(raw_ep_total) if raw_ep_total is not None and int(raw_ep_total) > 0 else None
        except (TypeError, ValueError):
            norm["episodesTotal"] = None
        try:
            norm["episodesReleased"] = (
                int(raw_ep_released) if raw_ep_released is not None and int(raw_ep_released) > 0 else None
            )
        except (TypeError, ValueError):
            norm["episodesReleased"] = None
        norm["episodes"] = norm["episodesTotal"] or norm["episodesReleased"]
        raw_score = data.get("score")
        try:
            fscore = float(raw_score) if raw_score is not None else 0.0
            norm["score"] = round(fscore, 2) if fscore > 0 else None
        except (TypeError, ValueError):
            norm["score"] = None
        raw_scored_by = data.get("scored_by")
        try:
            iscored = int(raw_scored_by) if raw_scored_by is not None else 0
            norm["scoredBy"] = iscored if iscored > 0 else None
        except (TypeError, ValueError):
            norm["scoredBy"] = None
        norm["rating"] = str(data.get("rating") or "").strip().lower() or None
        norm["synopsisUa"] = _clean_person_bio(data.get("synopsis_ua"), max_len=1400)
        norm["synopsisEn"] = _clean_person_bio(data.get("synopsis_en"), max_len=1400)
        norm["studio"] = _extract_hikka_studio(data.get("companies"))
        norm["genres"] = _extract_hikka_genres(data.get("genres"))
        norm["hasFranchise"] = data.get("has_franchise") if isinstance(data.get("has_franchise"), bool) else None
        norm["hikkaUrl"] = f"https://hikka.io/anime/{slug}"
        norm["source"] = "hikka"
        _cache_set_detail(slug, norm)
        return _copy_detail_payload(norm)
    except Exception as exc:
        logger.warning("Hikka detail fetch failed for slug %s: %s", slug, exc)
        return None


async def search_hikka_person_metadata(
    name: str,
    *,
    alias: str | None = None,
) -> dict[str, Any] | None:
    """Search Hikka `/people` for a strict match, returning portrait `photo` and Ukrainian `bio`."""
    queries: list[str] = []
    for cand in (name, alias):
        cleaned = str(cand or "").strip()
        if cleaned and cleaned not in queries:
            queries.append(cleaned)
    if not queries:
        return None

    try:
        async with httpx.AsyncClient(timeout=10.0, headers=HTTP_HEADERS, follow_redirects=True) as client:
            for query in queries:
                resp = await guarded_http("Hikka", client.post,
                    f"{HIKKA_BASE_URL}/people",
                    params={"size": "6"},
                    json={"query": query},
                )
                if resp.status_code == 404:
                    continue
                resp.raise_for_status()
                payload = resp.json()
                for item in payload.get("list") or []:
                    if not isinstance(item, dict):
                        continue
                    candidate_names: list[str] = [
                        str(item.get("name_en") or ""),
                        str(item.get("name_ua") or ""),
                        str(item.get("name_native") or ""),
                    ]
                    synonyms = item.get("synonyms")
                    if isinstance(synonyms, list):
                        candidate_names.extend(str(s or "") for s in synonyms)
                    if not person_names_match(queries, candidate_names):
                        continue
                    raw_img = str(item.get("image") or "").strip()
                    photo = raw_img if raw_img.startswith(("http://", "https://")) else None
                    bio = _clean_person_bio(item.get("description_ua"))
                    if photo or bio:
                        return {
                            "photo": photo,
                            "bio": bio,
                            "slug": str(item.get("slug") or "").strip() or None,
                        }
    except Exception as exc:
        logger.warning("Hikka person search failed for %r: %s", queries[0], exc)
    return None


async def fetch_hikka_themes_by_mal_id(mal_id: int) -> dict[str, Any] | None:
    """Resolve MAL ID -> Hikka slug -> full detail with parsed OP/ED themes."""
    basic = await fetch_hikka_anime(mal_id)
    if not basic or not basic.get("hikkaSlug"):
        return None
    detail = await fetch_hikka_anime_detail(basic["hikkaSlug"])
    if not detail:
        return None
    if detail.get("malId") is None:
        detail["malId"] = mal_id
    return detail


async def search_hikka_anime(query: str, limit: int = 12) -> list[dict[str, Any]]:
    """Search anime on Hikka (supports English, Romaji, and Ukrainian queries)."""
    cleaned = query.strip()
    if not cleaned:
        return []
    safe_limit = max(1, min(int(limit or 12), 25))
    try:
        async with httpx.AsyncClient(timeout=12.0, headers=HTTP_HEADERS, follow_redirects=True) as client:
            resp = await guarded_http("Hikka", client.post,
                f"{HIKKA_BASE_URL}/anime",
                params={"size": str(safe_limit)},
                json={"query": cleaned},
            )
            resp.raise_for_status()
            data = resp.json()
            items = []
            for raw in data.get("list") or []:
                if not isinstance(raw, dict):
                    continue
                norm = normalize_hikka_anime(raw)
                items.append(
                    {
                        "animethemesId": None,
                        "slug": norm["hikkaSlug"],
                        "hikkaSlug": norm["hikkaSlug"],
                        "title": norm["title"],
                        "titleJa": norm["titleJa"],
                        "titleUa": norm["titleUa"],
                        "year": norm["year"],
                        "season": norm["season"],
                        "malId": norm["malId"],
                        "poster": norm["poster"],
                        "themes": [],
                        "themesDeferred": True,
                        "source": "hikka",
                    }
                )
            return items
    except Exception as exc:
        logger.warning("Hikka search failed for %r: %s", cleaned, exc)
        return []


def _extract_hikka_list_studios(raw: dict[str, Any]) -> str | None:
    """Extract studio names from either browse `studios` list or detail `companies` list."""
    from_companies = _extract_hikka_studio(raw.get("companies"))
    if from_companies:
        return from_companies
    studios: list[str] = []
    seen: set[str] = set()
    for item in raw.get("studios") or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        key = name.casefold()
        if key in seen:
            continue
        seen.add(key)
        studios.append(name)
    return ", ".join(studios)[:200] if studios else None


def _format_hikka_browse_entry(
    base_norm: dict[str, Any],
    raw: dict[str, Any],
    themes: list[dict[str, Any]],
    *,
    has_franchise: bool | None = None,
    source: str = "hikka",
) -> dict[str, Any]:
    op_count = sum(1 for th in themes if th.get("type") == "OP")
    ed_count = sum(1 for th in themes if th.get("type") == "ED")
    ost_count = sum(1 for th in themes if th.get("type") == "OST")
    raw_season = str(base_norm.get("season") or "").strip().lower()
    season_cap = raw_season.capitalize() if raw_season in VALID_HIKKA_SEASONS else None
    raw_score = raw.get("score")
    score_val: float | None = None
    if raw_score is not None:
        try:
            f_sc = float(raw_score)
            score_val = round(f_sc, 2) if f_sc > 0 else None
        except (TypeError, ValueError):
            score_val = None

    ep_val: int | None = None
    for ep_key in ("episodes_total", "episodes_released"):
        raw_ep = raw.get(ep_key)
        if raw_ep is not None:
            try:
                iv = int(raw_ep)
                if iv > 0:
                    ep_val = iv
                    break
            except (TypeError, ValueError):
                pass

    raw_status = str(raw.get("status") or "").strip().lower() or None
    studio_val = _extract_hikka_list_studios(raw)
    genres_val = _extract_hikka_genres(raw.get("genres"))

    return {
        "animethemesId": None,
        "malId": base_norm.get("malId"),
        "hikkaSlug": base_norm.get("hikkaSlug"),
        "slug": base_norm.get("hikkaSlug"),
        "title": base_norm["title"],
        "titleJa": base_norm.get("titleJa"),
        "titleUa": base_norm.get("titleUa"),
        "displayTitle": base_norm.get("titleUa") or base_norm["title"],
        "poster": base_norm.get("poster"),
        "year": base_norm.get("year"),
        "season": season_cap,
        "mediaType": (raw.get("media_type") or "").strip().lower() or None,
        "animeStatus": raw_status,
        "episodes": ep_val,
        "score": score_val,
        "studio": studio_val,
        "genres": genres_val,
        "hasFranchise": has_franchise,
        "themes": themes,
        "themesCount": len(themes),
        "opCount": op_count,
        "edCount": ed_count,
        "ostCount": ost_count,
        "source": source,
    }


def _build_hikka_browse_body(
    *,
    query: str = "",
    sort: str = "popular",
    year: int | None = None,
    season: str | None = None,
    media_type: str | None = None,
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "sort": HIKKA_SORT_MAP.get(sort, HIKKA_SORT_MAP["popular"]),
    }

    cleaned_q = query.strip()
    if len(cleaned_q) >= 2:
        body["query"] = cleaned_q[:200]
    if year is not None and 1960 <= int(year) <= 2035:
        body["years"] = [int(year), int(year)]
    if season:
        norm_season = season.strip().lower()
        if norm_season in VALID_HIKKA_SEASONS:
            body["season"] = [norm_season]
    if media_type:
        norm_mt = media_type.strip().lower()
        if norm_mt in VALID_HIKKA_MEDIA_TYPES:
            body["media_type"] = [norm_mt]
    return body


async def fetch_hikka_raw_page(
    *,
    page: int = 1,
    page_size: int = 100,
    query: str = "",
    sort: str = "popular",
    year: int | None = None,
    season: str | None = None,
    media_type: str | None = None,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Fetch one raw (non-enriched) Hikka browse page: cheap, used for indexing/filtering before enrichment."""
    safe_page = max(1, int(page or 1))
    safe_size = max(1, min(int(page_size or 100), 100))
    body = _build_hikka_browse_body(query=query, sort=sort, year=year, season=season, media_type=media_type)

    async def _do(c: httpx.AsyncClient) -> dict[str, Any]:
        resp = await guarded_http("Hikka", c.post,
            f"{HIKKA_BASE_URL}/anime",
            params={"page": str(safe_page), "size": str(safe_size)},
            json=body,
        )
        resp.raise_for_status()
        data = resp.json()
        pagination = data.get("pagination") or {}
        raw_list = [x for x in (data.get("list") or []) if isinstance(x, dict)]
        return {
            "items": raw_list,
            "page": safe_page,
            "total": int(pagination.get("total") or len(raw_list)),
            "totalPages": max(1, int(pagination.get("pages") or 1)),
        }

    if client is not None:
        return await _do(client)
    async with httpx.AsyncClient(timeout=15.0, headers=HTTP_HEADERS, follow_redirects=True) as own:
        return await _do(own)


def should_probe_hikka_ost_fallback(raw: dict[str, Any], *, current_year: int | None = None) -> bool:
    """Return True if an anime with 0 AnisongDB songs could realistically have Hikka-only OSTs (recent, ONA/donghua, or popular)."""
    cur_yr = current_year or datetime.now(timezone.utc).year
    if not raw.get("mal_id"):
        return True
    mt = str(raw.get("media_type") or "").strip().lower()
    if mt == "ona":
        return True
    raw_yr = raw.get("year")
    if raw_yr is None:
        return True
    try:
        if int(raw_yr) >= cur_yr - 1:
            return True
    except (TypeError, ValueError):
        return True
    try:
        if int(raw.get("scored_by") or 0) >= 2500:
            return True
    except (TypeError, ValueError):
        pass
    return False


async def enrich_hikka_raw_items(
    raw_list: list[dict[str, Any]],
    *,
    client: httpx.AsyncClient | None = None,
    fast_ost_filter: bool = False,
) -> list[dict[str, Any]]:
    """Enrich raw Hikka browse entries with OST lists.

    When `fast_ost_filter=True` (used for scanning/skipping 0-OST pages), batch-queries AnisongDB
    (up to 200 MAL IDs per request) FIRST and only probes individual Hikka `/anime/{slug}` pages
    when AnisongDB has 0 songs AND `should_probe_hikka_ost_fallback(raw)` is True.
    """
    if not raw_list:
        return []

    async def _run(c: httpx.AsyncClient) -> list[dict[str, Any]]:
        norms = [normalize_hikka_anime(r) for r in raw_list]
        page_mal_ids = [int(n["malId"]) for n in norms if n.get("malId")]

        if fast_ost_filter:
            anisong_map = await fetch_anisongdb_by_mal_ids(page_mal_ids, client=c) if page_mal_ids else {}
            sem = asyncio.Semaphore(10)
            cur_yr = datetime.now(timezone.utc).year

            async def _fast_one(raw: dict[str, Any], norm: dict[str, Any]) -> dict[str, Any]:
                mid = norm.get("malId")
                adb_themes = (anisong_map.get(int(mid)) or []) if mid else []
                if adb_themes:
                    return _format_hikka_browse_entry(
                        norm,
                        raw,
                        adb_themes,
                        has_franchise=None,
                        source="hikka+anisongdb",
                    )
                slug = norm.get("hikkaSlug")
                if slug and should_probe_hikka_ost_fallback(raw, current_year=cur_yr):
                    async with sem:
                        detail = await fetch_hikka_anime_detail(slug, client=c)
                    if detail:
                        if not norm.get("poster") and detail.get("poster"):
                            norm["poster"] = detail["poster"]
                        if not norm.get("titleUa") and detail.get("titleUa"):
                            norm["titleUa"] = detail["titleUa"]
                        if not norm.get("titleJa") and detail.get("titleJa"):
                            norm["titleJa"] = detail["titleJa"]
                        return _format_hikka_browse_entry(
                            norm,
                            raw,
                            detail.get("themes") or [],
                            has_franchise=detail.get("hasFranchise"),
                            source="hikka",
                        )
                return _format_hikka_browse_entry(norm, raw, [], has_franchise=None, source="anisongdb_fast")

            return list(await asyncio.gather(*(_fast_one(r, n) for r, n in zip(raw_list, norms))))

        sem = asyncio.Semaphore(10)

        async def _enrich_one(raw: dict[str, Any], norm: dict[str, Any]) -> dict[str, Any]:
            slug = norm.get("hikkaSlug")
            themes: list[dict[str, Any]] = []
            has_franchise: bool | None = None
            if slug:
                async with sem:
                    detail = await fetch_hikka_anime_detail(slug, client=c)
                if detail:
                    themes = detail.get("themes") or []
                    has_franchise = detail.get("hasFranchise")
                    if not norm.get("poster") and detail.get("poster"):
                        norm["poster"] = detail["poster"]
                    if not norm.get("titleUa") and detail.get("titleUa"):
                        norm["titleUa"] = detail["titleUa"]
                    if not norm.get("titleJa") and detail.get("titleJa"):
                        norm["titleJa"] = detail["titleJa"]
            return _format_hikka_browse_entry(norm, raw, themes, has_franchise=has_franchise)

        # Run Hikka detail fetches and AnisongDB batch lookup concurrently instead of sequentially
        details_task = asyncio.gather(*(_enrich_one(r, n) for r, n in zip(raw_list, norms)))
        adb_task = (
            fetch_anisongdb_by_mal_ids(page_mal_ids, client=c)
            if page_mal_ids
            else asyncio.sleep(0, result={})
        )
        items_tuple, anisong_map = await asyncio.gather(details_task, adb_task)
        items = list(items_tuple)

        if anisong_map:
            for it in items:
                mid = it.get("malId")
                if not mid:
                    continue
                adb_themes = anisong_map.get(int(mid)) or []
                if not adb_themes:
                    continue
                merged = merge_theme_lists(adb_themes, it.get("themes") or [], append_missing=False)
                _apply_themes_to_entry(it, merged, "hikka+anisongdb")
        return items

    if client is not None:
        return await _run(client)
    async with httpx.AsyncClient(timeout=15.0, headers=HTTP_HEADERS, follow_redirects=True) as own_client:
        return await _run(own_client)


async def browse_hikka_page(
    *,
    page: int = 1,
    page_size: int = 18,
    query: str = "",
    sort: str = "popular",
    year: int | None = None,
    season: str | None = None,
    media_type: str | None = None,
) -> dict[str, Any]:
    """Browse paginated anime from Hikka and concurrently enrich each title with its OST list."""
    raw = await fetch_hikka_raw_page(
        page=page,
        page_size=max(1, min(int(page_size or 18), 25)),
        query=query,
        sort=sort,
        year=year,
        season=season,
        media_type=media_type,
    )
    items = await enrich_hikka_raw_items(raw["items"])
    return {
        "items": items,
        "page": raw["page"],
        "total": raw["total"],
        "totalPages": raw["totalPages"],
        "hasNext": raw["page"] < raw["totalPages"],
        "source": "hikka",
    }


_SEASON_OFFSET_SEC = {
    "winter": 0,
    "spring": 90 * 86_400,
    "summer": 180 * 86_400,
    "fall": 270 * 86_400,
}


def _franchise_sort_key(raw: dict[str, Any]) -> tuple[int, int, int, int, str]:
    """Sort franchise entries chronologically (oldest first, undated TBA entries at the end)."""
    start_date = raw.get("start_date")
    year = raw.get("year")
    try:
        sd_val = int(start_date) if start_date is not None else None
    except (TypeError, ValueError):
        sd_val = None
    try:
        yr_val = int(year) if year is not None else None
    except (TypeError, ValueError):
        yr_val = None
    try:
        mid_val = int(raw.get("mal_id")) if raw.get("mal_id") is not None else 999_999_999
    except (TypeError, ValueError):
        mid_val = 999_999_999

    has_date_rank = 0 if (sd_val is not None or yr_val is not None) else 1
    if sd_val is not None:
        sort_ts = sd_val
    elif yr_val is not None:
        season_key = str(raw.get("season") or "").strip().lower()
        sort_ts = (yr_val - 1970) * 31_536_000 + _SEASON_OFFSET_SEC.get(season_key, 0)
    else:
        sort_ts = 0
    title_key = str(raw.get("title_en") or raw.get("title_ja") or raw.get("title_ua") or "").lower()
    return (has_date_rank, sort_ts, yr_val if yr_val is not None else 9999, mid_val, title_key)


def _apply_themes_to_entry(entry: dict[str, Any], themes: list[dict[str, Any]], source: str) -> None:
    entry["themes"] = themes
    entry["themesCount"] = len(themes)
    entry["opCount"] = sum(1 for th in themes if th.get("type") == "OP")
    entry["edCount"] = sum(1 for th in themes if th.get("type") == "ED")
    entry["ostCount"] = sum(1 for th in themes if th.get("type") == "OST")
    entry["source"] = source


async def fetch_hikka_franchise(
    slug: str,
    *,
    enrich_themes: bool = True,
    max_pages: int = _MAX_FRANCHISE_PAGES,
) -> dict[str, Any]:
    """Fetch all anime entries belonging to the same Hikka franchise, sorted chronologically with OST data."""
    cleaned_slug = (slug or "").strip()
    if not cleaned_slug:
        return {"items": [], "hasFranchise": False, "slug": None, "total": 0, "source": "hikka"}

    cache_key = f"{cleaned_slug.lower()}:{int(enrich_themes)}"
    cached = _cache_get_franchise(cache_key)
    if cached is not None:
        return cached
    if not enrich_themes:
        enriched_cached = _cache_get_franchise(f"{cleaned_slug.lower()}:1")
        if enriched_cached is not None:
            return enriched_cached

    url = f"{HIKKA_BASE_URL}/anime/{cleaned_slug}/franchise"
    safe_max_pages = max(1, min(int(max_pages or _MAX_FRANCHISE_PAGES), 5))

    async with httpx.AsyncClient(timeout=15.0, headers=HTTP_HEADERS, follow_redirects=True) as client:
        resp = await guarded_http("Hikka", client.get, url, params={"page": "1", "size": "100"})
        if resp.status_code in (400, 404):
            err_code = ""
            try:
                err_data = resp.json()
                if isinstance(err_data, dict):
                    err_code = str(err_data.get("code") or "")
            except Exception:
                err_code = ""
            if resp.status_code == 404 or err_code == "anime:no_franchise":
                empty_payload = {
                    "items": [],
                    "hasFranchise": False,
                    "slug": cleaned_slug,
                    "total": 0,
                    "source": "hikka",
                }
                _cache_set_franchise(cache_key, empty_payload)
                return _copy_franchise_payload(empty_payload)
        resp.raise_for_status()
        first_data = resp.json()
        raw_entries: list[dict[str, Any]] = [
            x for x in (first_data.get("list") or []) if isinstance(x, dict)
        ]
        pagination = first_data.get("pagination") or {}
        total_pages = max(1, int(pagination.get("pages") or 1))

        if total_pages > 1 and safe_max_pages > 1:
            extra_pages = range(2, min(total_pages, safe_max_pages) + 1)

            async def _fetch_page(p: int) -> list[dict[str, Any]]:
                try:
                    r = await guarded_http("Hikka", client.get, url, params={"page": str(p), "size": "100"})
                    r.raise_for_status()
                    d = r.json()
                    return [x for x in (d.get("list") or []) if isinstance(x, dict)]
                except Exception as exc:
                    logger.warning("Hikka franchise page %s failed for %s: %s", p, cleaned_slug, exc)
                    return []

            more_pages = await asyncio.gather(*(_fetch_page(p) for p in extra_pages))
            for chunk in more_pages:
                raw_entries.extend(chunk)

        # Keep anime entries only, deduplicate, and sort chronologically
        anime_raws: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        for raw in raw_entries:
            if str(raw.get("data_type") or "anime").strip().lower() != "anime":
                continue
            mid = raw.get("mal_id")
            rslug = str(raw.get("slug") or "").strip().lower()
            dedupe = f"mal:{mid}" if mid is not None else (f"slug:{rslug}" if rslug else "")
            if not dedupe or dedupe in seen_ids:
                continue
            seen_ids.add(dedupe)
            anime_raws.append(raw)

        anime_raws.sort(key=_franchise_sort_key)

        items: list[dict[str, Any]] = []
        raw_by_index: list[dict[str, Any]] = []
        for raw in anime_raws:
            norm = normalize_hikka_anime(raw)
            entry = _format_hikka_browse_entry(norm, raw, [], has_franchise=True)
            entry["airingStatus"] = (raw.get("status") or "").strip().lower() or None
            items.append(entry)
            raw_by_index.append(raw)

        source_label = "hikka"
        if enrich_themes and items:
            mal_ids = [int(it["malId"]) for it in items if it.get("malId")]
            anisong_map = await fetch_anisongdb_by_mal_ids(mal_ids, client=client) if mal_ids else {}
            if any(anisong_map.values()):
                source_label = "hikka+anisongdb"

            missing_detail_targets: list[tuple[int, str]] = []
            for idx, it in enumerate(items):
                mid = it.get("malId")
                item_slug = it.get("hikkaSlug")
                adb_themes = anisong_map.get(int(mid)) if mid else None
                cached_det = _cache_get_detail(item_slug) if item_slug else None
                cached_hikka_themes = cached_det.get("themes") if cached_det else []

                if adb_themes:
                    merged = (
                        merge_theme_lists(adb_themes, cached_hikka_themes, append_missing=False)
                        if cached_hikka_themes
                        else adb_themes
                    )
                    _apply_themes_to_entry(it, merged, "hikka+anisongdb")
                elif cached_hikka_themes:
                    _apply_themes_to_entry(it, list(cached_hikka_themes), "hikka")
                elif item_slug and it.get("airingStatus") != "announced":
                    missing_detail_targets.append((idx, item_slug))

            # Fallback to Hikka detail OST only for a bounded number of released items missing from AnisongDB
            if missing_detail_targets:
                # Prioritize higher-scored / recent entries when franchises are huge
                missing_detail_targets.sort(
                    key=lambda pair: (
                        -(float(raw_by_index[pair[0]].get("scored_by") or 0)),
                        -(int(items[pair[0]].get("year") or 0)),
                    )
                )
                sem = asyncio.Semaphore(8)

                async def _fill_from_hikka(idx: int, item_slug: str) -> None:
                    async with sem:
                        det = await fetch_hikka_anime_detail(item_slug, client=client)
                    if det and det.get("themes"):
                        _apply_themes_to_entry(items[idx], det["themes"], "hikka")

                await asyncio.gather(
                    *(
                        _fill_from_hikka(idx, item_slug)
                        for idx, item_slug in missing_detail_targets[:_MAX_FRANCHISE_HIKKA_DETAIL_FALLBACKS]
                    )
                )

        payload = {
            "items": items,
            "hasFranchise": len(items) > 0,
            "slug": cleaned_slug,
            "total": len(items),
            "source": source_label,
        }
        _cache_set_franchise(cache_key, payload)
        return _copy_franchise_payload(payload)


def _timestamp_to_iso(raw_ts: Any) -> str | None:
    if raw_ts is None:
        return None
    if isinstance(raw_ts, str):
        cleaned = raw_ts.strip()
        return cleaned or None
    try:
        ts_val = int(raw_ts)
        if ts_val <= 0:
            return None
        return datetime.fromtimestamp(ts_val, tz=timezone.utc).isoformat()
    except (TypeError, ValueError, OSError, OverflowError):
        return None


def parse_hikka_unix_ts(raw_ts: Any) -> datetime | None:
    """Parse a Hikka Unix timestamp (seconds or milliseconds) into an aware UTC datetime."""
    if raw_ts is None:
        return None
    if isinstance(raw_ts, datetime):
        return raw_ts if raw_ts.tzinfo is not None else raw_ts.replace(tzinfo=timezone.utc)
    try:
        val = float(raw_ts)
        if val <= 0:
            return None
        if val >= 100_000_000_000:
            val /= 1000.0
        return datetime.fromtimestamp(val, tz=timezone.utc)
    except (TypeError, ValueError, OSError, OverflowError):
        return None


async def fetch_hikka_token_info(
    access_token: str,
    *,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any] | None:
    """Fetch current Hikka token metadata (expiration & scopes) without extending it."""
    if not access_token:
        return None
    url = f"{HIKKA_BASE_URL}/auth/token/info"
    headers = {**HTTP_HEADERS, "auth": access_token}
    try:
        if client is not None:
            resp = await guarded_http("Hikka", client.get, url, headers=headers)
        else:
            async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as own_client:
                resp = await guarded_http("Hikka", own_client.get, url, headers=headers)
    except Exception as exc:
        logger.debug("Hikka GET /auth/token/info network error: %s", exc)
        return None

    if resp.status_code in (401, 403):
        raise HikkaAuthError(f"Hikka token rejected ({resp.status_code})")
    if resp.status_code != 200:
        return None
    data = resp.json()
    if not isinstance(data, dict):
        return None
    scopes = (
        [str(s).strip() for s in data["scope"] if str(s or "").strip()]
        if isinstance(data.get("scope"), list)
        else None
    )
    return {
        "expiresAt": parse_hikka_unix_ts(data.get("expiration")),
        "scopes": scopes,
        "used": parse_hikka_unix_ts(data.get("used")),
    }


async def ping_hikka_token_keepalive(
    access_token: str,
    *,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Extend a Hikka OAuth token by calling GET /user/me, then read updated expiration from /auth/token/info."""
    if not access_token:
        raise HikkaAuthError("Missing Hikka access token")
    headers = {**HTTP_HEADERS, "auth": access_token}

    async def _run(c: httpx.AsyncClient) -> dict[str, Any]:
        try:
            me_resp = await guarded_http("Hikka", c.get, f"{HIKKA_BASE_URL}/user/me", headers=headers)
        except Exception as exc:
            raise HikkaApiError("Помилка з'єднання з сервером Hikka") from exc
        if me_resp.status_code in (401, 403):
            raise HikkaAuthError(f"Hikka keepalive rejected ({me_resp.status_code})")
        if me_resp.status_code != 200:
            raise HikkaApiError(f"Hikka /user/me повернув {me_resp.status_code}")

        info = await fetch_hikka_token_info(access_token, client=c)
        return {
            "expiresAt": (info or {}).get("expiresAt"),
            "scopes": (info or {}).get("scopes"),
        }

    if client is not None:
        return await _run(client)
    async with httpx.AsyncClient(timeout=12.0, follow_redirects=True) as own_client:
        return await _run(own_client)


def normalize_hikka_watch_entry(raw: dict[str, Any]) -> dict[str, Any]:
    """Normalize a Hikka WatchResponse into sakuradio. watch-entry fields."""
    status_val = str(raw.get("status") or "").strip().lower()
    anime_raw = raw.get("anime")
    anime_brief = normalize_hikka_anime(anime_raw) if isinstance(anime_raw, dict) else None
    try:
        episodes = max(0, int(raw.get("episodes") or 0))
    except (TypeError, ValueError):
        episodes = 0
    try:
        score = max(0, min(10, int(raw.get("score") or 0)))
    except (TypeError, ValueError):
        score = 0
    try:
        rewatches = max(0, int(raw.get("rewatches") or 0))
    except (TypeError, ValueError):
        rewatches = 0

    return {
        "reference": str(raw.get("reference") or "").strip() or None,
        "status": status_val if status_val in VALID_HIKKA_WATCH_STATUSES else None,
        "episodes": episodes,
        "score": score,
        "rewatches": rewatches,
        "note": raw.get("note") if isinstance(raw.get("note"), str) else None,
        "startDate": raw.get("start_date"),
        "endDate": raw.get("end_date"),
        "created": raw.get("created"),
        "updated": raw.get("updated"),
        "anime": anime_brief,
    }


async def fetch_hikka_watch_entry(
    slug: str,
    access_token: str,
    *,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any] | None:
    """Fetch the authenticated user's Hikka watch entry for an anime slug. Returns None if not in list."""
    cleaned_slug = (slug or "").strip()
    if not cleaned_slug or not access_token:
        return None
    url = f"{HIKKA_BASE_URL}/watch/{cleaned_slug}"
    headers = {**HTTP_HEADERS, "auth": access_token}
    try:
        if client is not None:
            resp = await guarded_http("Hikka", client.get, url, headers=headers)
        else:
            async with httpx.AsyncClient(timeout=12.0, follow_redirects=True) as own_client:
                resp = await guarded_http("Hikka", own_client.get, url, headers=headers)
    except Exception as exc:
        logger.warning("Hikka GET /watch/%s network error: %s", cleaned_slug, exc)
        raise HikkaApiError("Помилка з'єднання з сервером Hikka") from exc

    if resp.status_code == 404:
        return None
    if resp.status_code in (401, 403):
        raise HikkaAuthError(f"Hikka auth rejected ({resp.status_code})")
    if resp.status_code != 200:
        logger.warning("Hikka GET /watch/%s failed (%s): %s", cleaned_slug, resp.status_code, resp.text[:200])
        raise HikkaApiError(f"Hikka повернула помилку ({resp.status_code})")

    data = resp.json()
    if not isinstance(data, dict):
        return None
    return normalize_hikka_watch_entry(data)


async def upsert_hikka_watch_entry(
    slug: str,
    access_token: str,
    *,
    status: str,
    existing_entry: dict[str, Any] | None = None,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Create or update an anime entry in the authenticated user's Hikka watchlist, preserving existing progress."""
    cleaned_slug = (slug or "").strip()
    norm_status = (status or "").strip().lower()
    if not cleaned_slug:
        raise HikkaApiError("Не вказано Hikka slug тайтлу")
    if norm_status not in VALID_HIKKA_WATCH_STATUSES:
        raise HikkaApiError("Некоректний статус перегляду Hikka")

    body: dict[str, Any] = {"status": norm_status}
    if existing_entry:
        body["episodes"] = max(0, int(existing_entry.get("episodes") or 0))
        body["rewatches"] = max(0, int(existing_entry.get("rewatches") or 0))
        body["score"] = max(0, min(10, int(existing_entry.get("score") or 0)))
        if existing_entry.get("note") is not None:
            body["note"] = str(existing_entry["note"])[:2048]
        start_iso = _timestamp_to_iso(existing_entry.get("startDate"))
        if start_iso:
            body["start_date"] = start_iso
        # Clear stale end_date when resuming to 'watching', preserve for other statuses
        if norm_status != "watching":
            end_iso = _timestamp_to_iso(existing_entry.get("endDate"))
            if end_iso:
                body["end_date"] = end_iso

    url = f"{HIKKA_BASE_URL}/watch/{cleaned_slug}"
    headers = {**HTTP_HEADERS, "auth": access_token}
    try:
        if client is not None:
            resp = await guarded_http("Hikka", client.put, url, json=body, headers=headers)
        else:
            async with httpx.AsyncClient(timeout=12.0, follow_redirects=True) as own_client:
                resp = await guarded_http("Hikka", own_client.put, url, json=body, headers=headers)
    except Exception as exc:
        logger.warning("Hikka PUT /watch/%s network error: %s", cleaned_slug, exc)
        raise HikkaApiError("Помилка з'єднання з сервером Hikka") from exc

    if resp.status_code in (401, 403):
        raise HikkaAuthError(f"Hikka auth rejected ({resp.status_code})")
    if resp.status_code not in (200, 201):
        logger.warning("Hikka PUT /watch/%s failed (%s): %s", cleaned_slug, resp.status_code, resp.text[:250])
        raise HikkaApiError(f"Не вдалося оновити список Hikka ({resp.status_code})")

    data = resp.json()
    if not isinstance(data, dict):
        return {"status": norm_status}
    return normalize_hikka_watch_entry(data)


async def fetch_hikka_user_watchlist(
    username: str,
    *,
    access_token: str | None = None,
    watch_status: str | None = None,
    page: int = 1,
    size: int = 50,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Fetch paginated anime watchlist entries for a Hikka username via POST /watch/{username}/list."""
    cleaned_user = (username or "").strip().lstrip("@")
    if not cleaned_user:
        raise HikkaApiError("Не вказано ім'я користувача Hikka")

    safe_page = max(1, int(page or 1))
    safe_size = max(1, min(int(size or 50), 100))
    body: dict[str, Any] = {}
    if watch_status:
        norm_ws = watch_status.strip().lower()
        if norm_ws not in VALID_HIKKA_WATCH_STATUSES:
            raise HikkaApiError("Некоректний фільтр статусу списку Hikka")
        body["watch_status"] = norm_ws

    url = f"{HIKKA_BASE_URL}/watch/{cleaned_user}/list"
    headers = dict(HTTP_HEADERS)
    if access_token:
        headers["auth"] = access_token

    try:
        if client is not None:
            resp = await guarded_http("Hikka", client.post, url, params={"page": str(safe_page), "size": str(safe_size)}, json=body, headers=headers)
        else:
            async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as own_client:
                resp = await guarded_http("Hikka", own_client.post,
                    url, params={"page": str(safe_page), "size": str(safe_size)}, json=body, headers=headers
                )
    except Exception as exc:
        logger.warning("Hikka POST /watch/%s/list network error: %s", cleaned_user, exc)
        raise HikkaApiError("Помилка з'єднання з сервером Hikka") from exc

    if resp.status_code in (401, 403):
        raise HikkaAuthError(f"Hikka auth rejected ({resp.status_code})")
    if resp.status_code == 404:
        return {"items": [], "page": safe_page, "total": 0, "totalPages": 1, "hasNext": False}
    if resp.status_code != 200:
        logger.warning("Hikka POST /watch/%s/list failed (%s): %s", cleaned_user, resp.status_code, resp.text[:250])
        raise HikkaApiError(f"Не вдалося отримати список Hikka ({resp.status_code})")

    data = resp.json()
    raw_list = [x for x in (data.get("list") or []) if isinstance(x, dict)]
    pagination = data.get("pagination") or {}
    items = [normalize_hikka_watch_entry(item) for item in raw_list]
    total = int(pagination.get("total") or len(items))
    total_pages = max(1, int(pagination.get("pages") or 1))
    return {
        "items": items,
        "page": safe_page,
        "total": total,
        "totalPages": total_pages,
        "hasNext": safe_page < total_pages,
    }
