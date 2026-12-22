"""Accurate anime OP/ED/Insert (OST) theme parsers: AnisongDB (JSON API) and MyAnimeList HTML."""

from __future__ import annotations

from difflib import SequenceMatcher
import html
import logging
import re
import time
import unicodedata
from typing import Any

import httpx
from backend.services.resilience import guarded_http

logger = logging.getLogger(__name__)

ANISONGDB_MAL_IDS_URL = "https://anisongdb.com/api/mal_ids_request"
ANISONGDB_SEARCH_URL = "https://anisongdb.com/api/search_request"
MAL_ANIME_URL_TEMPLATE = "https://myanimelist.net/anime/{mal_id}"

HTTP_HEADERS = {
    "User-Agent": "SakuraDio/2.0 (Anime Online Radio)",
    "Accept": "application/json",
}
MAL_HTML_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml",
    "Accept-Language": "en-US,en;q=0.9",
}

_CACHE_TTL_SEC = 6 * 3600.0
_CACHE_MAX_SIZE = 35000
_ARTIST_CACHE_MAX_SIZE = 500
_anisongdb_cache: dict[int, tuple[float, list[dict[str, Any]]]] = {}
_anisongdb_artist_cache: dict[tuple[str, bool, bool], tuple[float, list[dict[str, Any]]]] = {}
_mal_html_cache: dict[int, tuple[float, list[dict[str, Any]]]] = {}

_VINTAGE_SEASON_RE = re.compile(r"\b(Winter|Spring|Summer|Fall)\b", re.IGNORECASE)
_VINTAGE_YEAR_RE = re.compile(r"\b((?:19|20)\d{2})\b")
_SEASON_SORT_ORDER = {"Fall": 4, "Summer": 3, "Spring": 2, "Winter": 1}
_ANISONGDB_MEDIA_TYPE_MAP = {
    "tv": "tv",
    "tv short": "tv_short",
    "movie": "movie",
    "ova": "ova",
    "ona": "ona",
    "special": "special",
    "music": "music",
}

_ANISONGDB_TYPE_RE = re.compile(r"^(Opening|Ending|Insert(?:\s+Song)?)(?:\s+(\d+))?$", re.IGNORECASE)
_TRAILING_NON_ASCII_PAREN_RE = re.compile(r"\s*[\(（][^()（）]*[^\x00-\x7F][^()（）]*[\)）]?\s*$")
_LEADING_NON_ASCII_WITH_LATIN_PAREN_RE = re.compile(r"^[^\x00-\x7F].*?[\(（]([A-Za-z0-9][^()（）]+)[\)）]\s*$")
_ASCII_ALNUM_RE = re.compile(r"[A-Za-z0-9]")
_FEAT_SUFFIX_RE = re.compile(r"\s+\b(?:feat\.|ft\.|featuring)\b.*$", re.IGNORECASE)
_WO_PARTICLE_RE = re.compile(r"\bwo\b")
_REPEATED_CHAR_RE = re.compile(r"(.)\1{2,}")
_NON_ALNUM_RE = re.compile(r"[^\w\s]+", re.UNICODE)
_WHITESPACE_RE = re.compile(r"\s+")
_MAL_BY_PREFIX_RE = re.compile(r"^by\s+", re.IGNORECASE)
_MAL_COLLAB_SPLIT_RE = re.compile(r"\s*(?:,|・|×|\bfeat\.|\bft\.|\bfeaturing\b)\s*", re.IGNORECASE)
_MAL_REBROADCAST_RE = re.compile(r"^\s*R\d+\s*:", re.IGNORECASE)
_MAL_SPECIAL_ROW_RE = re.compile(
    r'^\s*S\d+\s*:\s*"([^"]+)"\s+by\s+(.+?)(?:\s*\(eps?[^)]*\))?\s*$',
    re.IGNORECASE,
)
_MAL_TD_RE = re.compile(r'<td[^>]*width="84%"[^>]*>(.*?)</td>', re.IGNORECASE | re.DOTALL)
_MAL_INDEX_RE = re.compile(r'<span[^>]*class="theme-song-index"[^>]*>(.*?)</span>', re.IGNORECASE | re.DOTALL)
_MAL_NUM_RE = re.compile(r"(\d+)")
_MAL_TITLE_RE = re.compile(r'<span[^>]*class="theme-song-title"[^>]*>(.*?)</span>', re.IGNORECASE | re.DOTALL)
_MAL_TITLE_CUT_RE = re.compile(r'<span[^>]*class="theme-song-(?:artist|episode)"|<input\b', re.IGNORECASE)
_MAL_ARTIST_RE = re.compile(r'<span[^>]*class="theme-song-artist"[^>]*>(.*?)</span>', re.IGNORECASE | re.DOTALL)
_MAL_SPOTIFY_RE = re.compile(r'id="spotify_url_\d+"\s+value="([^"]*)"', re.IGNORECASE)
_MAL_YOUTUBE_RE = re.compile(r'id="youtube_url_\d+"\s+value="([^"]*)"', re.IGNORECASE)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_MAL_SECTION_RE = re.compile(
    r'class="theme-songs\s+js-theme-songs\s+(opnening|opening|ending)"',
    re.IGNORECASE,
)
_ANISONGDB_BATCH_CHUNK_SIZE = 200
_TV_VIDEO_FILENAME_RE = re.compile(r"^[A-Za-z0-9._-]{3,120}\.(?:webm|mp4)$", re.IGNORECASE)
_TV_AUDIO_FILENAME_RE = re.compile(r"^[A-Za-z0-9._-]{3,120}\.(?:mp3|ogg|m4a)$", re.IGNORECASE)


def sanitize_tv_video_filename(raw: Any) -> str | None:
    """Validate an AnisongDB/AMQ TV-size video filename (e.g. 'cwwytu.webm')."""
    if not raw:
        return None
    cleaned = str(raw).strip()
    if "/" in cleaned or "\\" in cleaned or ".." in cleaned:
        return None
    return cleaned if _TV_VIDEO_FILENAME_RE.match(cleaned) else None


def sanitize_tv_audio_filename(raw: Any) -> str | None:
    """Validate an AnisongDB/AMQ TV-size audio filename (e.g. 'a6h06o.mp3')."""
    if not raw:
        return None
    cleaned = str(raw).strip()
    if "/" in cleaned or "\\" in cleaned or ".." in cleaned:
        return None
    return cleaned if _TV_AUDIO_FILENAME_RE.match(cleaned) else None

_MACRON_TRANSLATION = str.maketrans(
    {
        "ā": "a",
        "ē": "e",
        "ī": "i",
        "ō": "o",
        "ū": "u",
        "â": "a",
        "ê": "e",
        "î": "i",
        "ô": "o",
        "û": "u",
    }
)


def _cache_get(cache: dict[int, tuple[float, list[dict[str, Any]]]], mal_id: int) -> list[dict[str, Any]] | None:
    entry = cache.get(mal_id)
    if entry is None:
        return None
    ts, data = entry
    if time.monotonic() - ts > _CACHE_TTL_SEC:
        cache.pop(mal_id, None)
        return None
    return [dict(item, artists=list(item.get("artists") or [])) for item in data]


def _cache_set(cache: dict[int, tuple[float, list[dict[str, Any]]]], mal_id: int, data: list[dict[str, Any]]) -> None:
    if len(cache) >= _CACHE_MAX_SIZE:
        evict_count = max(1, _CACHE_MAX_SIZE // 5)
        for old_key in list(cache.keys())[:evict_count]:
            cache.pop(old_key, None)
    copied = [dict(item, artists=list(item.get("artists") or [])) for item in data]
    cache[mal_id] = (time.monotonic(), copied)


def clear_theme_sources_cache() -> None:
    """Clear in-memory AnisongDB and MAL HTML caches (primarily for tests)."""
    _anisongdb_cache.clear()
    _anisongdb_artist_cache.clear()
    _mal_html_cache.clear()


def strip_trailing_japanese_paren(text: str) -> str:
    """Remove trailing non-ASCII parenthetical like 'Uso (嘘)' or unwrap 'ガジュマル (Gajumaru)'."""
    cleaned = text.strip()
    if not cleaned:
        return ""
    # Handle MAL titles formatted as '日本語 (Romaji Title)'
    m_latin = _LEADING_NON_ASCII_WITH_LATIN_PAREN_RE.match(cleaned)
    if m_latin:
        return m_latin.group(1).strip()
    candidate = _TRAILING_NON_ASCII_PAREN_RE.sub("", cleaned).strip()
    if candidate and _ASCII_ALNUM_RE.search(candidate):
        return candidate
    return cleaned


def canonical_title_key(title: str | None) -> str:
    """Build a compact normalized title key resilient to romaji variants, spacing, and '(日本語)' suffixes."""
    if not title:
        return ""
    base = strip_trailing_japanese_paren(str(title))
    base = _FEAT_SUFFIX_RE.sub("", base).strip()
    base = unicodedata.normalize("NFKC", base).lower().translate(_MACRON_TRANSLATION)
    # Normalize common Hepburn romaji variants (particle 'wo' -> 'o', 'ou' -> 'o', 'uu' -> 'u')
    base = _WO_PARTICLE_RE.sub("o", base)
    base = base.replace("ou", "o").replace("uu", "u")
    base = base.replace("'", "").replace("’", "").replace("`", "")
    base = _NON_ALNUM_RE.sub(" ", base)
    compact = _WHITESPACE_RE.sub("", base).strip()
    return _REPEATED_CHAR_RE.sub(r"\1\1", compact)


def _theme_sort_key(theme: dict[str, Any]) -> tuple[int, int, str]:
    t = str(theme.get("type") or "").upper()
    order = 0 if t == "OP" else (1 if t == "ED" else 2)
    num = theme.get("typeNumber")
    return (order, int(num) if num is not None else 9999, str(theme.get("title") or "").lower())


def _normalize_person_tokens(name: str) -> list[str]:
    base = unicodedata.normalize("NFKC", str(name or "")).casefold()
    base = _NON_ALNUM_RE.sub(" ", base)
    return [tok for tok in _WHITESPACE_RE.sub(" ", base).strip().split(" ") if tok]


def normalize_person_variants(name: str | None) -> set[str]:
    """Return normalized exact & swapped-2-token forms for strict person/artist matching."""
    tokens = _normalize_person_tokens(name or "")
    if not tokens:
        return set()
    joined = " ".join(tokens)
    variants = {joined, "".join(tokens)}
    if len(tokens) == 2:
        swapped = f"{tokens[1]} {tokens[0]}"
        variants.add(swapped)
        variants.add(f"{tokens[1]}{tokens[0]}")
    return variants


def person_names_match(query_names: list[str], candidate_names: list[str]) -> bool:
    """Strict normalized match between artist/person names (supports 'A B' <-> 'B A', rejects partial substrings)."""
    q_variants: set[str] = set()
    for q in query_names:
        if q and str(q).strip():
            q_variants.update(normalize_person_variants(str(q)))
    if not q_variants:
        return False
    for cand in candidate_names:
        if cand and str(cand).strip():
            if q_variants & normalize_person_variants(str(cand)):
                return True
    return False


def _extract_anisongdb_artists(song: dict[str, Any]) -> list[str]:
    """Extract ordered, clean artist names from an AnisongDB song record."""
    song_artist = str(song.get("songArtist") or "").strip()
    song_artist_low = song_artist.lower()
    raw_artists = [a for a in (song.get("artists") or []) if isinstance(a, dict)]

    if not raw_artists:
        return [song_artist] if song_artist else []

    chosen: list[tuple[int, int, str]] = []
    for idx, art in enumerate(raw_artists):
        names = [str(n).strip() for n in (art.get("names") or []) if str(n).strip()]
        if not names:
            continue

        display = names[0]
        match_pos = 10_000 + idx

        if song_artist:
            # Prefer natural display casing from songArtist when it matches an alias or strips '(Group)' tag
            exact_match = next((n for n in names if n.lower() == song_artist_low), None)
            if exact_match is not None and len(raw_artists) == 1:
                display = song_artist
                match_pos = 0
            elif (
                len(raw_artists) == 1
                and names[0].lower().startswith(f"{song_artist_low} (")
                and not _MAL_COLLAB_SPLIT_RE.search(song_artist)
            ):
                display = song_artist
                match_pos = 0
            else:
                best_sub: tuple[int, int, str] | None = None
                for n in names:
                    pos = song_artist_low.find(n.lower())
                    if pos != -1:
                        cand = (pos, -len(n), n)
                        if best_sub is None or cand < best_sub:
                            best_sub = cand
                if best_sub is not None:
                    match_pos = best_sub[0]
                    display = best_sub[2]

        chosen.append((match_pos, idx, display))

    chosen.sort(key=lambda x: (x[0], x[1]))

    out: list[str] = []
    seen_low: set[str] = set()
    for _, _, name in chosen:
        key = name.lower()
        if key not in seen_low:
            seen_low.add(key)
            out.append(name)

    if not out and song_artist:
        return [song_artist]
    return out


def _finalize_anime_themes(items: list[dict[str, Any]]) -> None:
    """Drop Insert Song (OST) entries duplicating an OP/ED in the same anime and sort cleanly."""
    op_ed_keys = {
        canonical_title_key(it["title"]) or it["title"].lower()
        for it in items
        if it["type"] in {"OP", "ED"}
    }
    if op_ed_keys:
        items[:] = [
            it
            for it in items
            if it["type"] in {"OP", "ED"}
            or (canonical_title_key(it["title"]) or it["title"].lower()) not in op_ed_keys
        ]
    items.sort(key=_theme_sort_key)


def parse_anisongdb_songs(songs: list[dict[str, Any]] | None) -> dict[int, list[dict[str, Any]]]:
    """Group and normalize AnisongDB song records into sakuradio. themes keyed by MAL ID."""
    grouped: dict[int, list[dict[str, Any]]] = {}
    seen_per_mal: dict[int, set[tuple[str, str]]] = {}

    for song in songs or []:
        parsed_pair = _parse_anisongdb_song_entry(song)
        if parsed_pair is None:
            continue
        mal_id, theme = parsed_pair
        title_key = canonical_title_key(theme["title"]) or theme["title"].lower()
        dedupe_key = (theme["type"], title_key)
        seen = seen_per_mal.setdefault(mal_id, set())
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)
        grouped.setdefault(mal_id, []).append(theme)

    for items in grouped.values():
        _finalize_anime_themes(items)
    return grouped


async def fetch_anisongdb_by_mal_ids(
    mal_ids: list[int],
    *,
    client: httpx.AsyncClient | None = None,
) -> dict[int, list[dict[str, Any]]]:
    """Batch-fetch accurate OP/ED themes from AnisongDB for a list of MAL IDs."""
    unique_ids = list(dict.fromkeys(int(mid) for mid in mal_ids if mid and int(mid) > 0))
    if not unique_ids:
        return {}

    result: dict[int, list[dict[str, Any]]] = {}
    missing: list[int] = []
    for mid in unique_ids:
        cached = _cache_get(_anisongdb_cache, mid)
        if cached is not None:
            result[mid] = cached
        else:
            missing.append(mid)

    if not missing:
        return result

    async def _fetch_chunk(http_client: httpx.AsyncClient, chunk: list[int]) -> None:
        payload = {
            "mal_ids": chunk,
            "opening_filter": True,
            "ending_filter": True,
            "insert_filter": True,
        }
        try:
            resp = await guarded_http("AniSongDB", http_client.post, ANISONGDB_MAL_IDS_URL, json=payload, headers=HTTP_HEADERS)
            resp.raise_for_status()
            data = resp.json()
            parsed = parse_anisongdb_songs(data if isinstance(data, list) else [])
            for mid in chunk:
                themes = parsed.get(mid, [])
                _cache_set(_anisongdb_cache, mid, themes)
                result[mid] = [dict(item, artists=list(item.get("artists") or [])) for item in themes]
        except Exception as exc:
            logger.warning("AnisongDB request failed for MAL IDs %s: %s", chunk[:10], exc)
            for mid in chunk:
                result.setdefault(mid, [])

    chunks = [
        missing[i : i + _ANISONGDB_BATCH_CHUNK_SIZE]
        for i in range(0, len(missing), _ANISONGDB_BATCH_CHUNK_SIZE)
    ]
    if client is not None:
        for chunk in chunks:
            await _fetch_chunk(client, chunk)
    else:
        async with httpx.AsyncClient(timeout=14.0, headers=HTTP_HEADERS, follow_redirects=True) as own_client:
            for chunk in chunks:
                await _fetch_chunk(own_client, chunk)

    return result


async def fetch_anisongdb_by_mal_id(mal_id: int) -> list[dict[str, Any]]:
    """Fetch accurate OP/ED themes for a single MAL ID from AnisongDB."""
    res = await fetch_anisongdb_by_mal_ids([mal_id])
    return res.get(int(mal_id), [])


def _parse_anisongdb_vintage(vintage: Any) -> tuple[int | None, str | None]:
    raw = str(vintage or "").strip()
    if not raw:
        return None, None
    year: int | None = None
    season: str | None = None
    ym = _VINTAGE_YEAR_RE.search(raw)
    if ym:
        year = int(ym.group(1))
    sm = _VINTAGE_SEASON_RE.search(raw)
    if sm:
        season = sm.group(1).capitalize()
    return year, season


def _parse_anisongdb_song_entry(song: dict[str, Any]) -> tuple[int, dict[str, Any]] | None:
    """Parse a single AnisongDB song record into (mal_id, normalized_theme_dict), or None if skipped."""
    if not isinstance(song, dict):
        return None
    if song.get("isDub") or song.get("isRebroadcast"):
        return None
    linked = song.get("linked_ids") or {}
    raw_mal_id = linked.get("myanimelist")
    if raw_mal_id is None:
        return None
    try:
        mal_id = int(raw_mal_id)
    except (TypeError, ValueError):
        return None
    if mal_id <= 0:
        return None

    raw_type = str(song.get("songType") or "").strip()
    m = _ANISONGDB_TYPE_RE.match(raw_type)
    if not m:
        return None
    raw_kind = m.group(1).lower()
    if raw_kind == "opening":
        track_type = "OP"
    elif raw_kind == "ending":
        track_type = "ED"
    else:
        track_type = "OST"

    type_number: int | None = None
    if track_type in {"OP", "ED"} and m.group(2):
        try:
            val = int(m.group(2))
            type_number = val if val > 0 else None
        except ValueError:
            type_number = None

    title = str(song.get("songName") or "").strip()
    if not title:
        return None

    title_key = canonical_title_key(title)
    artists = _extract_anisongdb_artists(song)
    if track_type in {"OP", "ED"}:
        slug = f"{track_type}{type_number or ''}"
    else:
        slug_key = (title_key or title.lower())[:64]
        slug = f"OST:{slug_key}"

    tv_hq = sanitize_tv_video_filename(song.get("HQ"))
    tv_mq = sanitize_tv_video_filename(song.get("MQ"))
    tv_audio = sanitize_tv_audio_filename(song.get("audio"))
    raw_len = song.get("songLength")
    tv_duration: float | None = None
    if raw_len is not None:
        try:
            dur_val = float(raw_len)
            if 5.0 <= dur_val <= 600.0:
                tv_duration = round(dur_val, 2)
        except (TypeError, ValueError):
            tv_duration = None

    return (
        mal_id,
        {
            "slug": slug,
            "type": track_type,
            "typeNumber": type_number,
            "title": title,
            "artists": artists,
            "partLabel": None,
            "spotify": None,
            "youtubeMusic": None,
            "tvVideoHq": tv_hq,
            "tvVideoMq": tv_mq,
            "tvAudio": tv_audio,
            "tvVideoDuration": tv_duration,
        },
    )


def _iter_song_person_records(song: dict[str, Any], *, include_composer: bool) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    for art in song.get("artists") or []:
        if isinstance(art, dict):
            records.append(art)
            for grp in art.get("groups") or []:
                if isinstance(grp, dict):
                    records.append(grp)
    if include_composer:
        for comp in song.get("composers") or []:
            if isinstance(comp, dict):
                records.append(comp)
    return records


def parse_anisongdb_artist_search(
    songs: list[dict[str, Any]] | None,
    *,
    query: str,
    artist_id: int | None = None,
    include_composer: bool = False,
) -> dict[str, Any]:
    """Group AnisongDB artist/composer search songs by MAL ID and build disambiguated artist list."""
    cleaned_q = query.strip()
    q_low = cleaned_q.casefold()

    artist_stats: dict[int, dict[str, Any]] = {}
    anime_buckets: dict[int, dict[str, Any]] = {}
    seen_per_mal: dict[int, set[tuple[str, str]]] = {}

    for song in songs or []:
        parsed_pair = _parse_anisongdb_song_entry(song)
        if parsed_pair is None:
            continue
        mal_id, theme = parsed_pair
        title_key = canonical_title_key(theme["title"]) or theme["title"].lower()
        song_dedupe_key = (theme["type"], title_key)

        person_records = _iter_song_person_records(song, include_composer=include_composer)
        song_person_ids: set[int] = set()
        for rec in person_records:
            raw_pid = rec.get("id")
            if raw_pid is None:
                continue
            try:
                pid = int(raw_pid)
            except (TypeError, ValueError):
                continue
            if pid <= 0:
                continue
            song_person_ids.add(pid)
            names = [str(n).strip() for n in (rec.get("names") or []) if str(n).strip()]
            if not names:
                continue

            is_exact = bool(cleaned_q and person_names_match([cleaned_q], names))
            is_sub = bool(q_low and any(q_low in n.casefold() for n in names))
            if not (is_exact or is_sub):
                continue

            stat = artist_stats.get(pid)
            if stat is None:
                preferred = next((n for n in names if n.casefold() == q_low), None) or names[0]
                stat = {
                    "id": pid,
                    "name": preferred,
                    "aliases": list(dict.fromkeys(names)),
                    "isExact": is_exact,
                    "malIds": set(),
                    "songKeys": set(),
                }
                artist_stats[pid] = stat
            else:
                if is_exact:
                    stat["isExact"] = True
                for n in names:
                    if n not in stat["aliases"]:
                        stat["aliases"].append(n)
            stat["malIds"].add(mal_id)
            stat["songKeys"].add((mal_id, *song_dedupe_key))

        if artist_id is not None and int(artist_id) not in song_person_ids:
            continue

        seen = seen_per_mal.setdefault(mal_id, set())
        if song_dedupe_key in seen:
            continue
        seen.add(song_dedupe_key)

        bucket = anime_buckets.get(mal_id)
        if bucket is None:
            linked = song.get("linked_ids") or {}
            raw_anilist = linked.get("anilist")
            try:
                anilist_id = int(raw_anilist) if raw_anilist is not None else None
            except (TypeError, ValueError):
                anilist_id = None
            en_name = str(song.get("animeENName") or "").strip()
            jp_name = str(song.get("animeJPName") or "").strip()
            title = en_name or jp_name or f"MAL #{mal_id}"
            title_ja = jp_name if jp_name and jp_name.casefold() != title.casefold() else None
            year, season = _parse_anisongdb_vintage(song.get("animeVintage"))
            raw_mtype = str(song.get("animeType") or "").strip().lower()
            media_type = _ANISONGDB_MEDIA_TYPE_MAP.get(raw_mtype)

            bucket = {
                "animethemesId": None,
                "anilistId": anilist_id,
                "slug": None,
                "malId": mal_id,
                "title": title,
                "titleJa": title_ja,
                "year": year,
                "season": season,
                "mediaType": media_type,
                "poster": None,
                "source": "anisongdb",
                "themes": [],
            }
            anime_buckets[mal_id] = bucket

        bucket["themes"].append(theme)

    items: list[dict[str, Any]] = []
    for bucket in anime_buckets.values():
        th_list: list[dict[str, Any]] = bucket["themes"]
        _finalize_anime_themes(th_list)
        bucket["matchedSongsCount"] = len(th_list)
        items.append(bucket)

    items.sort(
        key=lambda it: (
            -(int(it["year"]) if it.get("year") else 0),
            -_SEASON_SORT_ORDER.get(str(it.get("season") or ""), 0),
            str(it.get("title") or "").casefold(),
        )
    )

    matched_artists = [
        {
            "id": st["id"],
            "name": st["name"],
            "aliases": st["aliases"][:6],
            "animeCount": len(st["malIds"]),
            "songCount": len(st["songKeys"]),
            "isExact": st["isExact"],
        }
        for st in artist_stats.values()
    ]
    matched_artists.sort(
        key=lambda a: (
            -int(a["isExact"]),
            -int(a["animeCount"]),
            -int(a["songCount"]),
            str(a["name"]).casefold(),
        )
    )

    return {
        "items": items,
        "matchedArtists": matched_artists,
    }


async def _fetch_anisongdb_artist_raw(
    query: str,
    *,
    partial_match: bool,
    include_composer: bool,
    client: httpx.AsyncClient | None = None,
) -> list[dict[str, Any]]:
    cache_key = (query.casefold(), bool(partial_match), bool(include_composer))
    cached = _anisongdb_artist_cache.get(cache_key)
    if cached is not None:
        ts, data = cached
        if time.monotonic() - ts <= _CACHE_TTL_SEC:
            return data
        _anisongdb_artist_cache.pop(cache_key, None)

    payload: dict[str, Any] = {
        "artist_search_filter": {
            "search": query,
            "partial_match": bool(partial_match),
            "group_granularity": 0,
            "max_other_artist": 99,
        },
        "opening_filter": True,
        "ending_filter": True,
        "insert_filter": True,
        "ignore_duplicate": True,
        "and_logic": False,
    }
    if include_composer:
        payload["composer_search_filter"] = {
            "search": query,
            "partial_match": bool(partial_match),
            "arrangement": False,
        }

    if client is not None:
        resp = await guarded_http("AniSongDB", client.post, ANISONGDB_SEARCH_URL, json=payload, headers=HTTP_HEADERS)
        resp.raise_for_status()
        raw = resp.json()
    else:
        async with httpx.AsyncClient(timeout=15.0, headers=HTTP_HEADERS, follow_redirects=True) as own_client:
            resp = await guarded_http("AniSongDB", own_client.post, ANISONGDB_SEARCH_URL, json=payload, headers=HTTP_HEADERS)
            resp.raise_for_status()
            raw = resp.json()

    songs = raw if isinstance(raw, list) else []
    if len(_anisongdb_artist_cache) >= _ARTIST_CACHE_MAX_SIZE:
        evict_count = max(1, _ARTIST_CACHE_MAX_SIZE // 5)
        for old_key in list(_anisongdb_artist_cache.keys())[:evict_count]:
            _anisongdb_artist_cache.pop(old_key, None)
    _anisongdb_artist_cache[cache_key] = (time.monotonic(), songs)
    return songs


async def search_anisongdb_by_artist(
    query: str,
    *,
    partial_match: bool = False,
    include_composer: bool = False,
    artist_id: int | None = None,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Search anime titles & themes by artist (and optionally composer) via AnisongDB."""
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

    used_partial_fallback = False
    songs = await _fetch_anisongdb_artist_raw(
        cleaned,
        partial_match=partial_match,
        include_composer=include_composer,
        client=client,
    )
    if not songs and not partial_match:
        songs = await _fetch_anisongdb_artist_raw(
            cleaned,
            partial_match=True,
            include_composer=include_composer,
            client=client,
        )
        if songs:
            used_partial_fallback = True

    parsed = parse_anisongdb_artist_search(
        songs,
        query=cleaned,
        artist_id=artist_id,
        include_composer=include_composer,
    )
    return {
        "query": cleaned,
        "source": "anisongdb",
        "usedPartialFallback": used_partial_fallback,
        "selectedArtistId": artist_id,
        "matchedArtists": parsed["matchedArtists"],
        "items": parsed["items"],
    }


def _clean_mal_artist_string(raw_artist: str) -> list[str]:
    """Parse MAL 'by Artist1, Artist2' string into clean full artist names."""
    cleaned = _MAL_BY_PREFIX_RE.sub("", raw_artist.strip()).strip()
    if not cleaned:
        return []
    parts = [p.strip() for p in _MAL_COLLAB_SPLIT_RE.split(cleaned) if p.strip()]
    out: list[str] = []
    seen_low: set[str] = set()
    for part in parts:
        name = strip_trailing_japanese_paren(part).strip(" -·•")
        if not name:
            continue
        key = name.lower()
        if key not in seen_low:
            seen_low.add(key)
            out.append(name)
    return out


def parse_mal_themes_html(html_text: str) -> list[dict[str, Any]]:
    """Parse opening and ending themes (with full artist names, Spotify & YTM URLs) from MAL anime HTML."""
    if not html_text:
        return []

    matches = list(_MAL_SECTION_RE.finditer(html_text))
    if not matches:
        return []

    themes: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, str]] = set()

    for idx_m, sec_match in enumerate(matches):
        sec_kind = sec_match.group(1).lower()
        track_type = "OP" if sec_kind in {"opnening", "opening"} else "ED"
        start = sec_match.end()
        end = matches[idx_m + 1].start() if idx_m + 1 < len(matches) else min(len(html_text), start + 250_000)
        section = html_text[start:end]

        raw_rows: list[dict[str, Any]] = []
        used_numbers: set[int] = set()

        for td_match in _MAL_TD_RE.finditer(section):
            td = td_match.group(1)
            if "No opening themes" in td or "No ending themes" in td:
                continue

            idx_span = _MAL_INDEX_RE.search(td)
            explicit_num: int | None = None
            if idx_span:
                idx_text = html.unescape(_HTML_TAG_RE.sub("", idx_span.group(1))).strip()
                if _MAL_REBROADCAST_RE.match(idx_text):
                    continue
                num_m = _MAL_NUM_RE.search(idx_text)
                if num_m:
                    val = int(num_m.group(1))
                    if val > 0:
                        explicit_num = val
                        used_numbers.add(val)

            title_span = _MAL_TITLE_RE.search(td)
            if title_span:
                raw_title = html.unescape(_HTML_TAG_RE.sub("", title_span.group(1))).replace("\xa0", " ").strip()
            else:
                sub = td[idx_span.end() :] if idx_span else td
                cut_m = _MAL_TITLE_CUT_RE.search(sub)
                if cut_m:
                    sub = sub[: cut_m.start()]
                raw_title = html.unescape(_HTML_TAG_RE.sub("", sub)).replace("\xa0", " ").strip()

            if _MAL_REBROADCAST_RE.match(raw_title):
                continue

            artist_span = _MAL_ARTIST_RE.search(td)
            artists: list[str] = []
            if artist_span:
                raw_artist = (
                    html.unescape(_HTML_TAG_RE.sub("", artist_span.group(1))).replace("\xa0", " ").strip()
                )
                artists = _clean_mal_artist_string(raw_artist)
            else:
                m_special = _MAL_SPECIAL_ROW_RE.match(raw_title)
                if m_special:
                    raw_title = m_special.group(1).strip()
                    artists = _clean_mal_artist_string(m_special.group(2))

            if len(raw_title) >= 2 and raw_title[0] == '"' and raw_title[-1] == '"':
                raw_title = raw_title[1:-1].strip()
            title = strip_trailing_japanese_paren(raw_title)
            if not title:
                continue

            spot_m = _MAL_SPOTIFY_RE.search(td)
            spotify = html.unescape(spot_m.group(1)).strip() if spot_m and spot_m.group(1).strip() else None

            ytm_m = _MAL_YOUTUBE_RE.search(td)
            ytm_url = html.unescape(ytm_m.group(1)).strip() if ytm_m and ytm_m.group(1).strip() else None
            if ytm_url and "youtube.com" not in ytm_url and "youtu.be" not in ytm_url:
                ytm_url = None

            raw_rows.append(
                {
                    "type": track_type,
                    "typeNumber": explicit_num,
                    "title": title,
                    "artists": artists,
                    "spotify": spotify,
                    "youtubeMusic": ytm_url,
                }
            )

        # Assign missing numbers cleanly after explicit numbers (fixes MAL rows like Death Note OP2 lacking '2:')
        next_num = 1
        for row in raw_rows:
            if row["typeNumber"] is None:
                while next_num in used_numbers:
                    next_num += 1
                row["typeNumber"] = next_num
                used_numbers.add(next_num)
                next_num += 1

            tnum = row["typeNumber"]
            title_key = canonical_title_key(row["title"])
            dedupe_key = (track_type, title_key or row["title"].lower())
            if dedupe_key in seen_keys:
                continue
            seen_keys.add(dedupe_key)

            themes.append(
                {
                    "slug": f"{track_type}{tnum or ''}",
                    "type": track_type,
                    "typeNumber": tnum,
                    "title": row["title"],
                    "artists": row["artists"],
                    "partLabel": None,
                    "spotify": row["spotify"],
                    "youtubeMusic": row["youtubeMusic"],
                }
            )

    themes.sort(key=_theme_sort_key)
    return themes


async def fetch_mal_themes_by_mal_id(
    mal_id: int,
    *,
    client: httpx.AsyncClient | None = None,
) -> list[dict[str, Any]]:
    """Fetch and parse OP/ED themes directly from MyAnimeList anime page HTML."""
    mid = int(mal_id)
    if mid <= 0:
        return []
    cached = _cache_get(_mal_html_cache, mid)
    if cached is not None:
        return cached

    url = MAL_ANIME_URL_TEMPLATE.format(mal_id=mid)
    try:
        if client is not None:
            resp = await guarded_http("MyAnimeList", client.get, url, headers=MAL_HTML_HEADERS)
        else:
            async with httpx.AsyncClient(timeout=12.0, headers=MAL_HTML_HEADERS, follow_redirects=True) as own_client:
                resp = await guarded_http("MyAnimeList", own_client.get, url)
        if resp.status_code == 404:
            return []
        resp.raise_for_status()
        themes = parse_mal_themes_html(resp.text)
        _cache_set(_mal_html_cache, mid, themes)
        return [dict(item, artists=list(item.get("artists") or [])) for item in themes]
    except Exception as exc:
        logger.warning("MAL HTML themes fetch failed for MAL %s: %s", mid, exc)
        return []


def titles_match_fuzzy(k1: str, k2: str) -> bool:
    """True when two canonical keys are identical or one is a version-suffixed form of the other."""
    if not k1 or not k2:
        return False
    if k1 == k2:
        return True
    shorter, longer = (k1, k2) if len(k1) <= len(k2) else (k2, k1)
    return len(shorter) >= 4 and longer.startswith(shorter)


def titles_match_similar(k1: str, k2: str, *, threshold: float = 0.78) -> bool:
    """True when two canonical keys are close romanization/spelling variants (e.g. Ballad vs Barado)."""
    if not k1 or not k2:
        return False
    if titles_match_fuzzy(k1, k2):
        return True
    if min(len(k1), len(k2)) < 6:
        return False
    return SequenceMatcher(None, k1, k2).ratio() >= threshold


def merge_theme_lists(
    primary: list[dict[str, Any]],
    secondary: list[dict[str, Any]],
    *,
    append_missing: bool = True,
) -> list[dict[str, Any]]:
    """Merge primary themes (e.g. AnisongDB) with secondary themes (e.g. MAL HTML or Hikka links).

    - Enriches matching primary themes with missing Spotify / YouTube Music URLs (or artists if primary had none).
    - Optionally appends genuinely missing themes from secondary (e.g. instrumental EDs like 'Coda ~ Death Note')
      without duplicating songs already present under another OP/ED slot, version suffix, romanization variant,
      or translated title occupying the same unmatched OP/ED slot.
    """
    merged: list[dict[str, Any]] = [
        {
            **th,
            "artists": list(th.get("artists") or []),
            "spotify": th.get("spotify"),
            "youtubeMusic": th.get("youtubeMusic"),
        }
        for th in primary
    ]

    by_title_key: dict[str, dict[str, Any]] = {}
    by_slot: dict[tuple[str, int], dict[str, Any]] = {}
    primary_keys: dict[int, str] = {}
    used_nums_by_type: dict[str, set[int]] = {}
    primary_count_by_type: dict[str, int] = {}
    for th in merged:
        key = canonical_title_key(th.get("title"))
        primary_keys[id(th)] = key
        if key and key not in by_title_key:
            by_title_key[key] = th
        t_type = str(th.get("type") or "").upper()
        t_num = th.get("typeNumber")
        if t_type in {"OP", "ED"}:
            primary_count_by_type[t_type] = primary_count_by_type.get(t_type, 0) + 1
        if t_type and t_num is not None:
            by_slot[(t_type, int(t_num))] = th
            used_nums_by_type.setdefault(t_type, set()).add(int(t_num))

    def _enrich(target: dict[str, Any], sec: dict[str, Any]) -> None:
        if not target.get("spotify") and sec.get("spotify"):
            target["spotify"] = sec["spotify"]
        if not target.get("youtubeMusic") and sec.get("youtubeMusic"):
            target["youtubeMusic"] = sec["youtubeMusic"]
        if not target.get("artists") and sec.get("artists"):
            target["artists"] = list(sec["artists"])
        if not target.get("tvVideoHq") and sec.get("tvVideoHq"):
            target["tvVideoHq"] = sec["tvVideoHq"]
        if not target.get("tvVideoMq") and sec.get("tvVideoMq"):
            target["tvVideoMq"] = sec["tvVideoMq"]
        if not target.get("tvAudio") and sec.get("tvAudio"):
            target["tvAudio"] = sec["tvAudio"]
        if not target.get("tvVideoDuration") and sec.get("tvVideoDuration"):
            target["tvVideoDuration"] = sec["tvVideoDuration"]

    # Pass 1: exact canonical title match, or same-slot version-suffix fuzzy match.
    matched_primary_ids: set[int] = set()
    unmatched_secondary: list[tuple[dict[str, Any], str, str, int | None]] = []
    secondary_count_by_type: dict[str, int] = {}

    for sec in secondary:
        sec_title = str(sec.get("title") or "").strip()
        if not sec_title:
            continue
        sec_type = str(sec.get("type") or "").upper()
        sec_num = sec.get("typeNumber")
        if sec_type in {"OP", "ED"}:
            secondary_count_by_type[sec_type] = secondary_count_by_type.get(sec_type, 0) + 1

        key = canonical_title_key(sec_title)
        existing = by_title_key.get(key) if key else None
        if existing is None and sec_type and sec_num is not None:
            slot_match = by_slot.get((sec_type, int(sec_num)))
            if slot_match is not None and titles_match_fuzzy(key, primary_keys.get(id(slot_match), "")):
                existing = slot_match

        if existing is not None:
            _enrich(existing, sec)
            matched_primary_ids.add(id(existing))
        else:
            unmatched_secondary.append((sec, key, sec_type, sec_num))

    # Count unmatched OP/ED items per type so 1-to-1 renamed slots (e.g. 'No.9' vs 'Ode to Joy')
    # merge cleanly without colliding when primary genuinely skipped an earlier instrumental theme.
    unmatched_primary_by_type: dict[str, int] = {}
    for th in merged:
        if id(th) in matched_primary_ids:
            continue
        t_type = str(th.get("type") or "").upper()
        if t_type in {"OP", "ED"}:
            unmatched_primary_by_type[t_type] = unmatched_primary_by_type.get(t_type, 0) + 1

    unmatched_secondary_by_type: dict[str, int] = {}
    for _, _, sec_type, _ in unmatched_secondary:
        if sec_type in {"OP", "ED"}:
            unmatched_secondary_by_type[sec_type] = unmatched_secondary_by_type.get(sec_type, 0) + 1

    # Pass 2: match remaining secondary entries against unmatched primary entries in the same OP/ED slot
    # via romanization similarity, artist identity, or exact 1-to-1 slot correspondence.
    for sec, key, sec_type, sec_num in unmatched_secondary:
        existing = None
        if sec_type in {"OP", "ED"} and sec_num is not None:
            slot_match = by_slot.get((sec_type, int(sec_num)))
            if slot_match is not None and id(slot_match) not in matched_primary_ids:
                slot_key = primary_keys.get(id(slot_match), "")
                exact_one_to_one_slot = (
                    primary_count_by_type.get(sec_type, 0) == secondary_count_by_type.get(sec_type, 0)
                    and unmatched_primary_by_type.get(sec_type, 0) == 1
                    and unmatched_secondary_by_type.get(sec_type, 0) == 1
                )
                if (
                    titles_match_similar(key, slot_key)
                    or exact_one_to_one_slot
                    or person_names_match(
                        list(slot_match.get("artists") or []),
                        list(sec.get("artists") or []),
                    )
                ):
                    existing = slot_match

        if existing is not None:
            _enrich(existing, sec)
            matched_primary_ids.add(id(existing))
            continue

        if append_missing:
            copied = {
                **sec,
                "artists": list(sec.get("artists") or []),
                "spotify": sec.get("spotify"),
                "youtubeMusic": sec.get("youtubeMusic"),
            }
            # Avoid slot collision when primary skipped an earlier instrumental ED (e.g. Steins;Gate Fake Verthandi)
            if sec_type in {"OP", "ED"} and sec_num is not None:
                used = used_nums_by_type.setdefault(sec_type, set())
                num_val = int(sec_num)
                if num_val in used:
                    next_num = max(used) + 1
                    copied["typeNumber"] = next_num
                    copied["slug"] = f"{sec_type}{next_num}"
                    used.add(next_num)
                    by_slot[(sec_type, next_num)] = copied
                else:
                    used.add(num_val)
                    by_slot[(sec_type, num_val)] = copied
            merged.append(copied)
            if key:
                by_title_key[key] = copied

    merged.sort(key=_theme_sort_key)
    return merged
