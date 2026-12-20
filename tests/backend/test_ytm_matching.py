"""Tests for strict YTM metadata matching and import terminal track title summaries."""

from __future__ import annotations

import pytest

from backend.db.models import Anime
from backend.services.catalog import sync_themes_into_anime
from backend.services.ytm import YTMService, pick_best_ytm_candidate, score_ytm_candidate


def test_strict_ytm_matching_accepts_exact_and_rejects_wrong_artist():
    # Exact match for user's reported track: I'm ALIVE! — BECCA ("live" inside "alive" must NOT reject it!)
    good = {
        "id": "goodVid0001",
        "title": "I'm ALIVE!",
        "artist": "BECCA",
        "duration": 195,
        "type": "song",
    }
    wrong_artist_rap = {
        "id": "badVid00001",
        "title": "I'm Alive",
        "artist": "Random Rapper",
        "duration": 210,
        "type": "song",
    }
    wrong_indian = {
        "id": "badVid00002",
        "title": "Zinda Hoon (I'm Alive)",
        "artist": "Unknown Artist",
        "duration": 240,
        "type": "video",
    }
    cover = {
        "id": "badVid00003",
        "title": "I'm ALIVE! (Acoustic Cover)",
        "artist": "BECCA",
        "duration": 190,
        "type": "video",
    }

    assert score_ytm_candidate(good, title="I'm ALIVE!", artist_display="BECCA", anime_title="Kuroshitsuji") is not None
    assert score_ytm_candidate(wrong_artist_rap, title="I'm ALIVE!", artist_display="BECCA", anime_title="Kuroshitsuji") is None
    assert score_ytm_candidate(wrong_indian, title="I'm ALIVE!", artist_display="BECCA", anime_title="Kuroshitsuji") is None
    assert score_ytm_candidate(cover, title="I'm ALIVE!", artist_display="BECCA", anime_title="Kuroshitsuji") is None

    picked, sc = pick_best_ytm_candidate(
        [wrong_artist_rap, wrong_indian, cover, good],
        title="I'm ALIVE!",
        artist_display="BECCA",
        anime_title="Kuroshitsuji",
    )
    assert picked is good
    assert sc >= 1.0


def test_word_boundary_guards_and_topic_artist_video_format():
    # "made" contains "mad" and "discover" contains "cover" — must not trigger derivative filter
    cand_made = {
        "id": "madeVid0001",
        "title": "BECCA - Made to Discover (Official Music Video)",
        "artist": "SomeChannel",
        "duration": 210,
        "type": "video",
    }
    assert score_ytm_candidate(cand_made, title="Made to Discover", artist_display="BECCA") is not None

    # Topic suffix is stripped cleanly
    cand_topic = {
        "id": "topicVid001",
        "title": "Idol",
        "artist": "YOASOBI - Topic",
        "duration": 213,
        "type": "song",
    }
    assert score_ytm_candidate(cand_topic, title="Idol", artist_display="YOASOBI") is not None

    # Short snippet / compilation rejected
    too_short = {"id": "shortVid001", "title": "Idol", "artist": "YOASOBI", "duration": 20, "type": "video"}
    too_long = {"id": "longVid0001", "title": "Idol", "artist": "YOASOBI", "duration": 1800, "type": "video"}
    assert score_ytm_candidate(too_short, title="Idol", artist_display="YOASOBI") is None
    assert score_ytm_candidate(too_long, title="Idol", artist_display="YOASOBI") is None


def test_anime_title_fallback_when_artist_is_japanese():
    cand = {
        "id": "jpVid000001",
        "title": "KICK BACK (Chainsaw Man OP)",
        "artist": "米津玄師",
        "duration": 193,
        "type": "video",
    }
    assert score_ytm_candidate(cand, title="KICK BACK", artist_display="Kenshi Yonezu", anime_title="Chainsaw Man") is not None
    # Without matching anime title, mismatched artist is rejected -> manual review
    cand_no_anime = {
        "id": "jpVid000002",
        "title": "KICK BACK",
        "artist": "Totally Different Artist",
        "duration": 193,
        "type": "song",
    }
    assert score_ytm_candidate(cand_no_anime, title="KICK BACK", artist_display="Kenshi Yonezu", anime_title="Chainsaw Man") is None


@pytest.mark.asyncio
async def test_resolve_track_returns_none_when_no_valid_match(monkeypatch):
    svc = YTMService()

    async def fake_search(q, search_filter="songs", limit=5, raise_on_error=False):
        return [
            {"id": "wrong000001", "title": "Completely Unrelated Song", "artist": "Some DJ", "duration": 200, "type": "song"},
            {"id": "wrong000002", "title": "I'm ALIVE!", "artist": "Wrong Singer", "duration": 200, "type": "song"},
        ]

    monkeypatch.setattr(svc, "search", fake_search)
    monkeypatch.setattr(svc, "_ytdlp_search_first_sync", lambda q, raise_on_error=False: None)
    res = await svc.resolve_track("I'm ALIVE!", "BECCA", "Kuroshitsuji")
    assert res is None


@pytest.mark.asyncio
async def test_sync_themes_returns_added_track_titles(test_env):
    sf = test_env["session_factory"]
    async with sf() as s:
        anime = Anime(title="Terminal Test Anime")
        s.add(anime)
        await s.flush()
        res = await sync_themes_into_anime(
            s,
            anime,
            {
                "themes": [
                    {"title": "Guren no Yumiya", "type": "OP", "typeNumber": 1, "artists": ["Linked Horizon"]},
                    {"title": "I'm ALIVE!", "type": "ED", "typeNumber": 1, "artists": ["BECCA"]},
                ]
            },
        )
        assert res["tracksAdded"] == 2
        assert "OP 1 · Guren no Yumiya — Linked Horizon" in res["addedTrackTitles"]
        assert "ED 1 · I'm ALIVE! — BECCA" in res["addedTrackTitles"]
