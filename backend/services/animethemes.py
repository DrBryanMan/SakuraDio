"""AnimeThemes.moe API client with AnisongDB + MyAnimeList HTML + Hikka OST fallback."""

from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Any

import httpx
from backend.services.resilience import guarded_http

from backend.services.hikka import fetch_hikka_themes_by_mal_id, search_hikka_anime
from backend.services.theme_sources import (
    fetch_anisongdb_by_mal_id,
    fetch_mal_themes_by_mal_id,
    merge_theme_lists,
    person_names_match,
    search_anisongdb_by_artist,
)

logger = logging.getLogger(__name__)

ANIMETHEMES_BASE_URL = "https://api.animethemes.moe"
ANILIST_GRAPHQL_URL = "https://graphql.anilist.co"
HTTP_HEADERS = {
    "User-Agent": "SakuraDio/2.0 (Anime Online Radio)",
    "Accept": "application/json",
}
VALID_SEASONS = {"Winter", "Spring", "Summer", "Fall"}
SLUG_NUM_RE = re.compile(r"^(OP|ED)(\d+)?", re.IGNORECASE)
_ANIMETHEMES_CIRCUIT_COOLDOWN_SEC = 120.0
_animethemes_down_until: float = 0.0
_ANILIST_COVER_CACHE_TTL_SEC = 30 * 60.0
_ANILIST_COVER_CACHE_MAX = 2000
_anilist_cover_cache: dict[int, tuple[float, dict[str, Any]]] = {}


def reset_animethemes_circuit() -> None:
    """Reset AnimeThemes 5xx cooldown timer and cover cache (primarily for tests)."""
    global _animethemes_down_until
    _animethemes_down_until = 0.0
    _anilist_cover_cache.clear()


def _extract_mal_id(resources: list[dict[str, Any]] | None) -> int | None:
    for res in resources or []:
        if not isinstance(res, dict):
            continue
        site = str(res.get("site") or "").strip().lower()
        if site in {"myanimelist", "mal"}:
            ext_id = res.get("external_id")
            if ext_id is not None:
                try:
                    return int(ext_id)
                except (TypeError, ValueError):
                    pass
            link = str(res.get("link") or "")
            m = re.search(r"myanimelist\.net/anime/(\d+)", link)
            if m:
                return int(m.group(1))
    return None


def _extract_poster(images: list[dict[str, Any]] | None) -> str | None:
    if not images:
        return None
    preferred_facets = ("Large Cover", "Small Cover")
    for facet in preferred_facets:
        for img in images:
            if isinstance(img, dict) and img.get("facet") == facet and img.get("link"):
                return str(img["link"])
    for img in images:
        if isinstance(img, dict) and img.get("link"):
            return str(img["link"])
    return None


def _parse_theme(theme: dict[str, Any]) -> dict[str, Any] | None:
    if not isinstance(theme, dict):
        return None
    raw_type = str(theme.get("type") or "").strip().upper()
    slug = str(theme.get("slug") or "").strip()
    if raw_type not in {"OP", "ED"}:
        m = SLUG_NUM_RE.match(slug)
        if not m:
            return None
        raw_type = m.group(1).upper()

    seq = theme.get("sequence")
    type_number: int | None = None
    if seq is not None:
        try:
            val = int(seq)
            type_number = val if val > 0 else None
        except (TypeError, ValueError):
            type_number = None
    if type_number is None and slug:
        m = SLUG_NUM_RE.match(slug)
        if m and m.group(2):
            type_number = int(m.group(2))

    song = theme.get("song") or {}
    title = str(song.get("title") or "").strip()
    if not title:
        return None

    artists: list[str] = []
    for artist in song.get("artists") or []:
        if isinstance(artist, dict):
            name = str(artist.get("name") or "").strip()
            if name and name not in artists:
                artists.append(name)

    group = theme.get("group")
    part_label = None
    if isinstance(group, dict):
        part_label = str(group.get("name") or "").strip() or None

    return {
        "slug": slug or f"{raw_type}{type_number or ''}",
        "type": raw_type,
        "typeNumber": type_number,
        "title": title,
        "artists": artists,
        "partLabel": part_label,
        "spotify": None,
    }


def parse_animethemes_anime(anime: dict[str, Any]) -> dict[str, Any]:
    """Convert raw AnimeThemes anime object into normalized sakuradio. structure."""
    themes: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, str]] = set()
    for raw_theme in anime.get("animethemes") or []:
        parsed = _parse_theme(raw_theme)
        if not parsed:
            continue
        dedupe_key = (parsed["slug"].lower(), parsed["title"].lower())
        if dedupe_key in seen_keys:
            continue
        seen_keys.add(dedupe_key)
        themes.append(parsed)

    return {
        "animethemesId": anime.get("id"),
        "slug": anime.get("slug"),
        "title": str(anime.get("name") or "").strip(),
        "year": anime.get("year"),
        "season": anime.get("season"),
        "malId": _extract_mal_id(anime.get("resources")),
        "poster": _extract_poster(anime.get("images")),
        "themes": themes,
        "source": "animethemes",
    }


async def _get_json(client: httpx.AsyncClient, path: str, params: dict[str, Any]) -> dict[str, Any]:
    resp = await guarded_http("AnimeThemes", client.get, f"{ANIMETHEMES_BASE_URL}{path}", params=params)
    resp.raise_for_status()
    return resp.json()


async def fetch_anime_by_mal_id(mal_id: int) -> dict[str, Any] | None:
    """Fetch anime OP/ED/Insert (OST) themes by MAL ID.

    Priority:
    1. AnimeThemes.moe + AnisongDB merge (AnimeThemes OP/ED enriched with AnisongDB Insert Songs & TV audio/video)
    2. AnisongDB JSON API + MyAnimeList HTML (concurrent merge for accurate full artist names & links)
    3. Hikka OST (last-resort fallback; Hikka truncates multi-word artists on its backend)
    """
    global _animethemes_down_until

    includes_variants = [
        "anime.animethemes.song.artists,anime.animethemes.group,anime.images,anime.resources",
        "anime.animethemes.song.artists,anime.images,anime.resources",
    ]
    anisong_themes: list[dict[str, Any]] | None = None

    async def _fetch_from_animethemes() -> dict[str, Any] | None:
        global _animethemes_down_until
        async with httpx.AsyncClient(timeout=10.0, headers=HTTP_HEADERS, follow_redirects=True) as client:
            for inc in includes_variants:
                try:
                    data = await _get_json(
                        client,
                        "/resource",
                        {
                            "filter[external_id]": str(mal_id),
                            "filter[site]": "MyAnimeList",
                            "include": inc,
                        },
                    )
                    resources = data.get("resources") or []
                    for res in resources:
                        animes = res.get("anime") or []
                        if isinstance(animes, dict):
                            animes = [animes]
                        if animes:
                            parsed = parse_animethemes_anime(animes[0])
                            if parsed["malId"] is None:
                                parsed["malId"] = mal_id
                            if parsed.get("themes"):
                                return parsed
                    break
                except httpx.HTTPStatusError as exc:
                    if exc.response.status_code == 400:
                        continue
                    if exc.response.status_code >= 500:
                        _animethemes_down_until = time.monotonic() + _ANIMETHEMES_CIRCUIT_COOLDOWN_SEC
                    logger.warning(
                        "AnimeThemes MAL %s HTTP %s, falling back to AnisongDB/MAL",
                        mal_id,
                        exc.response.status_code,
                    )
                    break
                except Exception as exc:
                    logger.warning("AnimeThemes MAL %s failed (%s), falling back to AnisongDB/MAL", mal_id, exc)
                    break
        return None

    if time.monotonic() >= _animethemes_down_until:
        at_parsed, anisong_themes = await asyncio.gather(
            _fetch_from_animethemes(),
            fetch_anisongdb_by_mal_id(mal_id),
        )
        if at_parsed is not None and at_parsed.get("themes"):
            if anisong_themes:
                at_parsed["themes"] = merge_theme_lists(at_parsed["themes"], anisong_themes, append_missing=True)
                at_parsed["source"] = "animethemes+anisongdb"
            return at_parsed

    # Primary accurate fallback: AnisongDB + MyAnimeList HTML merged concurrently
    if anisong_themes is None:
        anisong_themes, mal_themes = await asyncio.gather(
            fetch_anisongdb_by_mal_id(mal_id),
            fetch_mal_themes_by_mal_id(mal_id),
        )
    else:
        mal_themes = await fetch_mal_themes_by_mal_id(mal_id)
    merged_themes: list[dict[str, Any]] = []
    source = ""
    if anisong_themes and mal_themes:
        merged_themes = merge_theme_lists(anisong_themes, mal_themes, append_missing=True)
        source = "anisongdb+mal"
    elif anisong_themes:
        merged_themes = anisong_themes
        source = "anisongdb"
    elif mal_themes:
        merged_themes = mal_themes
        source = "mal"

    if merged_themes:
        return {
            "animethemesId": None,
            "slug": None,
            "title": f"MAL #{mal_id}",
            "year": None,
            "season": None,
            "malId": int(mal_id),
            "poster": None,
            "themes": merged_themes,
            "source": source,
        }

    # Last-resort fallback to Hikka full detail
    return await fetch_hikka_themes_by_mal_id(mal_id)


async def search_animethemes(query: str, limit: int = 12) -> list[dict[str, Any]]:
    """Search anime by title (AnimeThemes.moe primary -> Hikka search fallback)."""
    cleaned = query.strip()
    if not cleaned:
        return []
    safe_limit = max(1, min(int(limit or 12), 25))
    async with httpx.AsyncClient(timeout=12.0, headers=HTTP_HEADERS, follow_redirects=True) as client:
        try:
            data = await _get_json(
                client,
                "/anime",
                {
                    "q": cleaned,
                    "include": "animethemes.song.artists,images,resources",
                    "page[size]": str(safe_limit),
                },
            )
            items = [parse_animethemes_anime(a) for a in (data.get("anime") or []) if isinstance(a, dict)]
            if items:
                return items
        except Exception as exc:
            logger.warning("AnimeThemes search failed for %r (%s), falling back to Hikka", cleaned, exc)

    return await search_hikka_anime(cleaned, limit=safe_limit)


async def _fetch_anilist_season(year: int, season: str, page: int, page_size: int) -> dict[str, Any]:
    gql = """
    query ($page: Int, $perPage: Int, $season: MediaSeason, $year: Int) {
      Page(page: $page, perPage: $perPage) {
        pageInfo { total hasNextPage }
        media(season: $season, seasonYear: $year, type: ANIME, sort: POPULARITY_DESC) {
          id
          idMal
          seasonYear
          season
          title { romaji english }
          coverImage { large }
        }
      }
    }
    """
    async with httpx.AsyncClient(timeout=15.0, headers=HTTP_HEADERS) as client:
        resp = await guarded_http("AnimeThemes", client.post,
            ANILIST_GRAPHQL_URL,
            json={
                "query": gql,
                "variables": {
                    "page": page,
                    "perPage": page_size,
                    "season": season.upper(),
                    "year": year,
                },
            },
        )
        resp.raise_for_status()
        payload = resp.json()
        page_data = (payload.get("data") or {}).get("Page") or {}
        page_info = page_data.get("pageInfo") or {}
        items = []
        for m in page_data.get("media") or []:
            if not isinstance(m, dict):
                continue
            mal_id = m.get("idMal")
            if not mal_id:
                continue
            titles = m.get("title") or {}
            cover = (m.get("coverImage") or {}).get("large")
            items.append(
                {
                    "animethemesId": None,
                    "anilistId": m.get("id"),
                    "slug": None,
                    "title": (titles.get("english") or titles.get("romaji") or f"MAL #{mal_id}").strip(),
                    "year": m.get("seasonYear") or year,
                    "season": season,
                    "malId": int(mal_id),
                    "poster": cover,
                    "themes": [],
                    "themesDeferred": True,
                    "source": "anilist",
                }
            )
        return {
            "year": year,
            "season": season,
            "page": page,
            "hasNext": bool(page_info.get("hasNextPage")),
            "total": int(page_info.get("total") or len(items)),
            "source": "anilist+hikka",
            "items": items,
        }


async def fetch_season_anime(
    year: int,
    season: str,
    page: int = 1,
    page_size: int = 30,
) -> dict[str, Any]:
    """Fetch anime list for a specific year & season (AnimeThemes primary -> AniList+Hikka fallback)."""
    norm_season = season.strip().capitalize()
    if norm_season not in VALID_SEASONS:
        raise ValueError(f"Непідтримуваний сезон: {season}")
    safe_size = max(1, min(int(page_size or 30), 50))
    safe_page = max(1, int(page or 1))

    async with httpx.AsyncClient(timeout=14.0, headers=HTTP_HEADERS, follow_redirects=True) as client:
        try:
            data = await _get_json(
                client,
                "/anime",
                {
                    "filter[year]": str(int(year)),
                    "filter[season]": norm_season,
                    "include": "animethemes.song.artists,images,resources",
                    "page[size]": str(safe_size),
                    "page[number]": str(safe_page),
                },
            )
            items = [parse_animethemes_anime(a) for a in (data.get("anime") or []) if isinstance(a, dict)]
            meta = data.get("meta") or {}
            links = data.get("links") or {}
            return {
                "year": int(year),
                "season": norm_season,
                "page": safe_page,
                "hasNext": bool(links.get("next")),
                "total": meta.get("total", len(items)),
                "source": "animethemes",
                "items": items,
            }
        except Exception as exc:
            logger.warning(
                "AnimeThemes season %s %s failed (%s), falling back to AniList+Hikka",
                norm_season,
                year,
                exc,
            )

    return await _fetch_anilist_season(int(year), norm_season, safe_page, safe_size)


_ANILIST_FORMAT_MAP: dict[str, str] = {
    "TV": "tv",
    "TV_SHORT": "tv_short",
    "MOVIE": "movie",
    "OVA": "ova",
    "ONA": "ona",
    "SPECIAL": "special",
    "MUSIC": "music",
}

_ANILIST_STATUS_MAP: dict[str, str] = {
    "FINISHED": "finished",
    "RELEASING": "ongoing",
    "NOT_YET_RELEASED": "announced",
}


async def fetch_anilist_anime_metadata(mal_id: int) -> dict[str, Any] | None:
    """Fetch anime bannerImage and fallback metadata from AniList GraphQL by MAL ID."""
    if not mal_id or int(mal_id) <= 0:
        return None
    gql = """
    query ($idMal: Int) {
      Media(idMal: $idMal, type: ANIME) {
        id
        bannerImage
        format
        status
        episodes
        season
        seasonYear
        averageScore
        genres
        studios(isMain: true) { nodes { name } }
      }
    }
    """
    try:
        async with httpx.AsyncClient(timeout=12.0, headers=HTTP_HEADERS) as client:
            resp = await guarded_http("AnimeThemes", client.post,
                ANILIST_GRAPHQL_URL,
                json={"query": gql, "variables": {"idMal": int(mal_id)}},
            )
            if resp.status_code == 404:
                return None
            resp.raise_for_status()
            payload = resp.json()
    except Exception as exc:
        logger.warning("AniList metadata fetch failed for MAL %s: %s", mal_id, exc)
        return None

    media = (payload.get("data") or {}).get("Media")
    if not isinstance(media, dict):
        return None

    banner = str(media.get("bannerImage") or "").strip() or None
    if banner and not banner.startswith(("http://", "https://")):
        banner = None

    raw_season = str(media.get("season") or "").strip().lower()
    season = raw_season if raw_season in {"winter", "spring", "summer", "fall"} else None

    raw_year = media.get("seasonYear")
    year = int(raw_year) if isinstance(raw_year, int) and raw_year >= 1900 else None

    raw_ep = media.get("episodes")
    episodes = int(raw_ep) if isinstance(raw_ep, int) and raw_ep > 0 else None

    avg_score = media.get("averageScore")
    score = round(float(avg_score) / 10.0, 2) if isinstance(avg_score, (int, float)) and avg_score > 0 else None

    studio_nodes = ((media.get("studios") or {}).get("nodes") or [])
    studios: list[str] = []
    for node in studio_nodes:
        if isinstance(node, dict):
            sname = str(node.get("name") or "").strip()
            if sname and sname not in studios:
                studios.append(sname)
    studio = ", ".join(studios)[:200] or None

    genres: list[str] = []
    for g in media.get("genres") or []:
        gs = str(g or "").strip()
        if gs and gs not in genres:
            genres.append(gs[:40])
            if len(genres) >= 8:
                break

    return {
        "anilistId": media.get("id"),
        "banner": banner,
        "year": year,
        "season": season,
        "mediaType": _ANILIST_FORMAT_MAP.get(str(media.get("format") or "").upper()),
        "status": _ANILIST_STATUS_MAP.get(str(media.get("status") or "").upper()),
        "episodes": episodes,
        "score": score,
        "studio": studio,
        "genres": genres,
    }


async def fetch_anilist_staff_photo(name: str, *, alias: str | None = None) -> str | None:
    """Search AniList Staff by name/alias with strict matching, returning portrait photo URL."""
    queries: list[str] = []
    for cand in (name, alias):
        cleaned = str(cand or "").strip()
        if cleaned and cleaned not in queries:
            queries.append(cleaned)
    if not queries:
        return None

    gql = """
    query ($search: String) {
      Page(page: 1, perPage: 6) {
        staff(search: $search) {
          id
          name { full native alternative }
          image { large }
        }
      }
    }
    """
    try:
        async with httpx.AsyncClient(timeout=10.0, headers=HTTP_HEADERS) as client:
            for query in queries:
                resp = await guarded_http("AnimeThemes", client.post,
                    ANILIST_GRAPHQL_URL,
                    json={"query": gql, "variables": {"search": query}},
                )
                if resp.status_code == 404:
                    continue
                resp.raise_for_status()
                payload = resp.json()
                staff_list = ((payload.get("data") or {}).get("Page") or {}).get("staff") or []
                for item in staff_list:
                    if not isinstance(item, dict):
                        continue
                    name_obj = item.get("name") or {}
                    cand_names: list[str] = [
                        str(name_obj.get("full") or ""),
                        str(name_obj.get("native") or ""),
                    ]
                    alts = name_obj.get("alternative")
                    if isinstance(alts, list):
                        cand_names.extend(str(a or "") for a in alts)
                    if not person_names_match(queries, cand_names):
                        continue
                    img_url = str((item.get("image") or {}).get("large") or "").strip()
                    low = img_url.lower()
                    if (
                        img_url.startswith(("http://", "https://"))
                        and "default.jpg" not in low
                        and "default.png" not in low
                    ):
                        return img_url
    except Exception as exc:
        logger.warning("AniList staff search failed for %r: %s", queries[0], exc)
    return None


async def fetch_anilist_covers_by_mal_ids(mal_ids: list[int]) -> dict[int, dict[str, Any]]:
    """Batch-fetch anime cover images and basic metadata from AniList GraphQL by MAL IDs."""
    unique_ids = list(dict.fromkeys(int(mid) for mid in mal_ids if mid and int(mid) > 0))
    if not unique_ids:
        return {}

    now = time.monotonic()
    result: dict[int, dict[str, Any]] = {}
    missing: list[int] = []
    for mid in unique_ids:
        cached = _anilist_cover_cache.get(mid)
        if cached is not None and now - cached[0] <= _ANILIST_COVER_CACHE_TTL_SEC:
            result[mid] = dict(cached[1])
        else:
            if cached is not None:
                _anilist_cover_cache.pop(mid, None)
            missing.append(mid)

    if not missing:
        return result

    gql = """
    query ($ids: [Int], $perPage: Int) {
      Page(page: 1, perPage: $perPage) {
        media(idMal_in: $ids, type: ANIME) {
          id
          idMal
          seasonYear
          season
          format
          coverImage { large medium }
        }
      }
    }
    """
    chunk_size = 50
    try:
        async with httpx.AsyncClient(timeout=12.0, headers=HTTP_HEADERS) as client:
            for i in range(0, len(missing), chunk_size):
                chunk = missing[i : i + chunk_size]
                resp = await guarded_http("AnimeThemes", client.post,
                    ANILIST_GRAPHQL_URL,
                    json={"query": gql, "variables": {"ids": chunk, "perPage": len(chunk)}},
                )
                resp.raise_for_status()
                payload = resp.json()
                media_list = ((payload.get("data") or {}).get("Page") or {}).get("media") or []
                found_in_chunk: set[int] = set()
                for m in media_list:
                    if not isinstance(m, dict):
                        continue
                    raw_mal = m.get("idMal")
                    if not raw_mal:
                        continue
                    mid = int(raw_mal)
                    found_in_chunk.add(mid)
                    cover_obj = m.get("coverImage") or {}
                    poster = str(cover_obj.get("large") or cover_obj.get("medium") or "").strip() or None
                    raw_season = str(m.get("season") or "").strip().capitalize()
                    season = raw_season if raw_season in VALID_SEASONS else None
                    raw_year = m.get("seasonYear")
                    year = int(raw_year) if isinstance(raw_year, int) and raw_year >= 1900 else None
                    info = {
                        "anilistId": m.get("id"),
                        "poster": poster,
                        "year": year,
                        "season": season,
                        "mediaType": _ANILIST_FORMAT_MAP.get(str(m.get("format") or "").upper()),
                    }
                    result[mid] = info
                    if len(_anilist_cover_cache) >= _ANILIST_COVER_CACHE_MAX:
                        for old_key in list(_anilist_cover_cache.keys())[: _ANILIST_COVER_CACHE_MAX // 5]:
                            _anilist_cover_cache.pop(old_key, None)
                    _anilist_cover_cache[mid] = (time.monotonic(), dict(info))
                # Negative-cache missing IDs briefly to avoid redundant lookups
                for mid in chunk:
                    if mid not in found_in_chunk:
                        _anilist_cover_cache[mid] = (time.monotonic(), {"poster": None})
    except Exception as exc:
        logger.warning("AniList batch cover fetch failed for %d MAL IDs: %s", len(missing), exc)

    return result


async def search_animethemes_by_artist(
    query: str,
    *,
    artist_id: int | None = None,
    limit: int = 10,
) -> dict[str, Any]:
    """Fallback artist search via AnimeThemes.moe /artist endpoint."""
    global _animethemes_down_until
    cleaned = query.strip()
    if not cleaned or time.monotonic() < _animethemes_down_until:
        return {
            "query": cleaned,
            "source": "animethemes",
            "usedPartialFallback": False,
            "selectedArtistId": artist_id,
            "matchedArtists": [],
            "items": [],
        }

    safe_limit = max(1, min(int(limit or 10), 20))
    async with httpx.AsyncClient(timeout=14.0, headers=HTTP_HEADERS, follow_redirects=True) as client:
        try:
            data = await _get_json(
                client,
                "/artist",
                {
                    "q": cleaned,
                    "include": "songs.animethemes.anime.images,songs.animethemes.anime.resources",
                    "page[size]": str(safe_limit),
                },
            )
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code >= 500:
                _animethemes_down_until = time.monotonic() + _ANIMETHEMES_CIRCUIT_COOLDOWN_SEC
            raise

    raw_artists = [a for a in (data.get("artists") or []) if isinstance(a, dict)]
    matched_artists: list[dict[str, Any]] = []
    anime_buckets: dict[int, dict[str, Any]] = {}
    seen_theme_keys: dict[int, set[tuple[str, str]]] = {}

    for art in raw_artists:
        aid = art.get("id")
        try:
            pid = int(aid)
        except (TypeError, ValueError):
            continue
        art_name = str(art.get("name") or "").strip()
        if not art_name:
            continue

        art_mal_ids: set[int] = set()
        art_song_keys: set[tuple[int, str, str]] = set()
        include_this_artist = artist_id is None or int(artist_id) == pid

        for song in art.get("songs") or []:
            if not isinstance(song, dict):
                continue
            song_title = str(song.get("title") or "").strip()
            if not song_title:
                continue
            for raw_th in song.get("animethemes") or []:
                if not isinstance(raw_th, dict):
                    continue
                raw_anime = raw_th.get("anime")
                if not isinstance(raw_anime, dict):
                    continue
                mal_id = _extract_mal_id(raw_anime.get("resources"))
                if not mal_id:
                    continue

                parsed_th = _parse_theme({**raw_th, "song": {"title": song_title, "artists": [{"name": art_name}]}})
                if not parsed_th:
                    continue
                t_key = (parsed_th["type"], parsed_th["title"].lower())
                art_mal_ids.add(mal_id)
                art_song_keys.add((mal_id, *t_key))

                if not include_this_artist:
                    continue

                seen = seen_theme_keys.setdefault(mal_id, set())
                if t_key in seen:
                    continue
                seen.add(t_key)

                bucket = anime_buckets.get(mal_id)
                if bucket is None:
                    bucket = {
                        "animethemesId": raw_anime.get("id"),
                        "anilistId": None,
                        "slug": raw_anime.get("slug"),
                        "malId": mal_id,
                        "title": str(raw_anime.get("name") or "").strip() or f"MAL #{mal_id}",
                        "titleJa": None,
                        "year": raw_anime.get("year"),
                        "season": raw_anime.get("season"),
                        "mediaType": None,
                        "poster": _extract_poster(raw_anime.get("images")),
                        "source": "animethemes",
                        "themes": [],
                    }
                    anime_buckets[mal_id] = bucket
                bucket["themes"].append(parsed_th)

        if art_mal_ids:
            matched_artists.append(
                {
                    "id": pid,
                    "name": art_name,
                    "aliases": [art_name],
                    "animeCount": len(art_mal_ids),
                    "songCount": len(art_song_keys),
                    "isExact": person_names_match([cleaned], [art_name]),
                }
            )

    items = list(anime_buckets.values())
    for it in items:
        it["matchedSongsCount"] = len(it["themes"])
    items.sort(key=lambda it: (-(int(it["year"]) if it.get("year") else 0), str(it.get("title") or "").casefold()))
    matched_artists.sort(
        key=lambda a: (-int(a["isExact"]), -int(a["animeCount"]), -int(a["songCount"]), str(a["name"]).casefold())
    )

    return {
        "query": cleaned,
        "source": "animethemes",
        "usedPartialFallback": False,
        "selectedArtistId": artist_id,
        "matchedArtists": matched_artists,
        "items": items,
    }


async def search_anime_by_artist(
    query: str,
    *,
    partial_match: bool = False,
    include_composer: bool = False,
    artist_id: int | None = None,
) -> dict[str, Any]:
    """Search anime titles by artist/composer (AnisongDB primary -> AnimeThemes.moe fallback)."""
    cleaned = query.strip()
    if not cleaned:
        return {
            "query": "",
            "source": "anisongdb",
            "usedPartialFallback": False,
            "selectedArtistId": artist_id,
            "matchedArtists": [],
            "items": [],
        }

    try:
        return await search_anisongdb_by_artist(
            cleaned,
            partial_match=partial_match,
            include_composer=include_composer,
            artist_id=artist_id,
        )
    except Exception as exc:
        logger.warning("AnisongDB artist search failed for %r (%s), falling back to AnimeThemes", cleaned, exc)

    return await search_animethemes_by_artist(cleaned, artist_id=artist_id)
