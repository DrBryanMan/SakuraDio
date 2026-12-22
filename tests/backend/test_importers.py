"""Unit tests for AnimeThemes.moe parsing and Hikka enrichment deduplication."""

from __future__ import annotations

import pytest
from sqlalchemy import select

from backend.db.models import Anime, Artist, Track
from backend.services.animethemes import parse_animethemes_anime
from backend.services.catalog import import_anime_from_animethemes_entry
from backend.services.hikka import parse_hikka_ost


def test_parse_hikka_ost_payload():
    ost = [
        {"index": 1, "title": "again", "author": "YUI", "spotify": "https://open.spotify.com/track/abc", "ost_type": "opening"},
        {"index": 1, "title": "Uso", "author": "SID", "spotify": None, "ost_type": "ending"},
    ]
    parsed = parse_hikka_ost(ost)
    assert len(parsed) == 2
    assert parsed[0]["type"] == "OP" and parsed[0]["typeNumber"] == 1
    assert parsed[0]["artists"] == ["YUI"]
    assert parsed[0]["spotify"] == "https://open.spotify.com/track/abc"
    assert parsed[1]["type"] == "ED" and parsed[1]["typeNumber"] == 1


def test_parse_animethemes_payload():
    raw = {
        "id": 42,
        "slug": "fullmetal_alchemist_brotherhood",
        "name": "Fullmetal Alchemist: Brotherhood",
        "year": 2009,
        "season": "Spring",
        "resources": [
            {"site": "AniList", "external_id": 5114},
            {"site": "MyAnimeList", "external_id": 5114},
        ],
        "images": [
            {"facet": "Small Cover", "link": "https://img.example/small.jpg"},
            {"facet": "Large Cover", "link": "https://img.example/large.jpg"},
        ],
        "animethemes": [
            {
                "slug": "OP1",
                "type": "OP",
                "sequence": 1,
                "song": {
                    "title": "again",
                    "artists": [{"name": "YUI"}],
                },
            },
            {
                "slug": "ED1",
                "type": "ED",
                "sequence": 1,
                "song": {
                    "title": "Uso",
                    "artists": [{"name": "SID"}],
                },
            },
        ],
    }

    parsed = parse_animethemes_anime(raw)
    assert parsed["malId"] == 5114
    assert parsed["poster"] == "https://img.example/large.jpg"
    assert len(parsed["themes"]) == 2
    assert parsed["themes"][0]["type"] == "OP"
    assert parsed["themes"][0]["typeNumber"] == 1
    assert parsed["themes"][0]["artists"] == ["YUI"]


@pytest.mark.asyncio
async def test_import_animethemes_with_hikka_and_resync_deduplicates(test_env, monkeypatch):
    import backend.services.catalog as catalog_mod

    async def fake_hikka(mal_id: int):
        return {
            "malId": mal_id,
            "hikkaSlug": "fullmetal-alchemist-brotherhood-fc524a",
            "title": "Fullmetal Alchemist: Brotherhood",
            "titleUa": "Сталевий алхімік: Братерство",
            "poster": "https://cdn.hikka.io/fmab.jpg",
        }

    monkeypatch.setattr(catalog_mod, "fetch_hikka_anime", fake_hikka)

    entry = {
        "animethemesId": 42,
        "malId": 5114,
        "title": "Fullmetal Alchemist: Brotherhood",
        "poster": "https://img.example/large.jpg",
        "themes": [
            {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "again", "artists": ["YUI"], "partLabel": None},
            {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Uso", "artists": ["SID"], "partLabel": None},
        ],
    }

    sf = test_env["session_factory"]
    async with sf() as s:
        res1 = await import_anime_from_animethemes_entry(s, entry, enrich_hikka=True)
        await s.commit()
        assert res1["animeCreated"] is True
        assert res1["tracksAdded"] == 2

        # Re-importing the exact same entry must not create duplicate anime, tracks, or artists!
        res2 = await import_anime_from_animethemes_entry(s, entry, enrich_hikka=True)
        await s.commit()
        assert res2["animeCreated"] is False
        assert res2["tracksAdded"] == 0
        assert res2["tracksUpdated"] == 2

        animes = (await s.execute(select(Anime))).scalars().all()
        tracks = (await s.execute(select(Track))).scalars().all()
        artists = (await s.execute(select(Artist))).scalars().all()
        assert len(animes) == 1
        assert animes[0].title_ua == "Сталевий алхімік: Братерство"
        assert len(tracks) == 2
        assert len(artists) == 2


@pytest.mark.asyncio
async def test_ost_overview_filters_and_ignore_lifecycle(test_env, monkeypatch):
    import backend.routers.importers as importers_mod
    from backend.db.models import IgnoredAnime

    client = test_env["client"]
    sf = test_env["session_factory"]

    # 1. Requires admin auth
    unauth = await client.get("/api/admin/ost-overview")
    assert unauth.status_code in (401, 403)

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    csrf = login.json()["csrfToken"]
    headers = {"X-CSRF-Token": csrf}

    # Seed 1 anime with 2 tracks already in DB
    async with sf() as s:
        await import_anime_from_animethemes_entry(
            s,
            {
                "malId": 52991,
                "hikkaSlug": "sousou-no-frieren-ad4e3e",
                "title": "Frieren: Beyond Journey's End",
                "titleUa": "Проводжальниця Фрірен",
                "poster": "https://cdn.hikka.io/frieren.jpg",
                "themes": [
                    {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Yuusha", "artists": ["YOASOBI"]},
                    {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Anytime Anywhere", "artists": ["milet"]},
                ],
            },
            enrich_hikka=False,
        )
        await s.commit()

    # Ignore 1 anime via API (and verify idempotency)
    ign_payload = {
        "malId": 99999,
        "hikkaSlug": "skip-me-slug",
        "title": "Skip Me Anime",
        "titleUa": "Пропустити тайтл",
        "year": 2024,
        "season": "Spring",
        "themesCount": 2,
        "reason": "Не підходить формат",
    }
    r_ign1 = await client.post("/api/admin/ignored-animes", json=ign_payload, headers=headers)
    assert r_ign1.status_code == 201
    assert r_ign1.json()["created"] is True
    ignored_id = r_ign1.json()["item"]["ignoredId"]

    r_ign2 = await client.post("/api/admin/ignored-animes", json=ign_payload, headers=headers)
    assert r_ign2.status_code == 201
    assert r_ign2.json()["created"] is False
    assert r_ign2.json()["item"]["ignoredId"] == ignored_id

    # Mock upstream Hikka browse page with 4 items: added, ignored, 0-OST, and not_added
    async def fake_browse_hikka_page(**kwargs):
        return {
            "items": [
                {
                    "animethemesId": None,
                    "malId": 52991,
                    "hikkaSlug": "sousou-no-frieren-ad4e3e",
                    "title": "Frieren: Beyond Journey's End",
                    "titleUa": "Проводжальниця Фрірен",
                    "displayTitle": "Проводжальниця Фрірен",
                    "poster": "https://cdn.hikka.io/frieren.jpg",
                    "year": 2023,
                    "season": "Fall",
                    "mediaType": "tv",
                    "score": 9.3,
                    "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Yuusha", "artists": ["YOASOBI"]}],
                    "themesCount": 1,
                    "opCount": 1,
                    "edCount": 0,
                    "ostCount": 0,
                    "source": "hikka",
                },
                {
                    "animethemesId": None,
                    "malId": 99999,
                    "hikkaSlug": "skip-me-slug",
                    "title": "Skip Me Anime",
                    "titleUa": "Пропустити тайтл",
                    "displayTitle": "Пропустити тайтл",
                    "poster": None,
                    "year": 2024,
                    "season": "Spring",
                    "mediaType": "tv",
                    "score": 7.1,
                    "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Skip Song", "artists": ["Band"]}],
                    "themesCount": 1,
                    "opCount": 1,
                    "edCount": 0,
                    "ostCount": 0,
                    "source": "hikka",
                },
                {
                    "animethemesId": None,
                    "malId": 88888,
                    "hikkaSlug": "no-ost-pv",
                    "title": "No OST Short",
                    "titleUa": None,
                    "displayTitle": "No OST Short",
                    "poster": None,
                    "year": 2024,
                    "season": "Winter",
                    "mediaType": "ova",
                    "score": 6.0,
                    "themes": [],
                    "themesCount": 0,
                    "opCount": 0,
                    "edCount": 0,
                    "ostCount": 0,
                    "source": "hikka",
                },
                {
                    "animethemesId": None,
                    "malId": 16498,
                    "hikkaSlug": "shingeki-no-kyojin",
                    "title": "Attack on Titan",
                    "titleUa": "Атака титанів",
                    "displayTitle": "Атака титанів",
                    "poster": "https://cdn.hikka.io/aot.jpg",
                    "year": 2013,
                    "season": "Spring",
                    "mediaType": "tv",
                    "score": 8.5,
                    "themes": [
                        {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Guren no Yumiya", "artists": ["Linked Horizon"]},
                        {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Utsukushiki Zankoku na Sekai", "artists": ["Yoko Hikasa"]},
                    ],
                    "themesCount": 2,
                    "opCount": 1,
                    "edCount": 1,
                    "ostCount": 0,
                    "source": "hikka",
                },
            ],
            "page": 1,
            "total": 4,
            "totalPages": 1,
            "hasNext": False,
            "source": "hikka",
        }

    async def fake_fetch_hikka_raw_page(**kwargs):
        data = await fake_browse_hikka_page(**kwargs)
        raw_items = [
            {
                "slug": it["hikkaSlug"],
                "mal_id": it["malId"],
                "title_en": it["title"],
                "title_ua": it["titleUa"],
                "media_type": it["mediaType"],
                "year": it["year"],
                "season": it["season"],
                "_enriched": it,
            }
            for it in data["items"]
        ]
        # Add a music-format item to verify it is filtered out by default
        raw_items.append(
            {
                "slug": "idol-music-pv",
                "mal_id": 55016,
                "title_en": "Idol",
                "title_ua": None,
                "media_type": "music",
                "year": 2023,
                "season": "spring",
                "_enriched": {
                    "animethemesId": None,
                    "malId": 55016,
                    "hikkaSlug": "idol-music-pv",
                    "title": "Idol",
                    "titleUa": None,
                    "displayTitle": "Idol",
                    "poster": None,
                    "year": 2023,
                    "season": "Spring",
                    "mediaType": "music",
                    "score": 8.0,
                    "themes": [],
                    "themesCount": 0,
                    "opCount": 0,
                    "edCount": 0,
                    "ostCount": 0,
                    "source": "hikka",
                },
            }
        )
        if kwargs.get("media_type") == "music":
            raw_items = [r for r in raw_items if r["media_type"] == "music"]
        return {"items": raw_items, "page": 1, "total": len(raw_items), "totalPages": 1}

    async def fake_enrich_hikka_raw_items(raw_list):
        return [r["_enriched"] for r in raw_list]

    monkeypatch.setattr(importers_mod, "fetch_hikka_raw_page", fake_fetch_hikka_raw_page)
    monkeypatch.setattr(importers_mod, "enrich_hikka_raw_items", fake_enrich_hikka_raw_items)
    importers_mod._overview_indexes.clear()

    # 2. status=all excludes music-format by default and annotates statuses
    r_all = await client.get("/api/admin/ost-overview?status=all&onlyWithOst=false", headers=headers)
    assert r_all.status_code == 200
    d_all = r_all.json()
    assert d_all["counts"] == {"added": 1, "ignored": 1, "ignoredTracks": 0}
    assert [(x["malId"], x["status"]) for x in d_all["items"]] == [
        (52991, "added"),
        (99999, "ignored"),
        (88888, "not_added"),
        (16498, "not_added"),
    ]

    # 3. status=not_added returns not-added non-music items (Attack on Titan & No OST Short)
    r_not = await client.get("/api/admin/ost-overview?onlyWithOst=false&status=not_added", headers=headers)
    assert r_not.status_code == 200
    assert [x["malId"] for x in r_not.json()["items"]] == [88888, 16498]

    # 3b. Explicitly choosing mediaType=music returns the music item
    r_music = await client.get("/api/admin/ost-overview?onlyWithOst=false&status=not_added&mediaType=music", headers=headers)
    assert r_music.status_code == 200
    assert [x["malId"] for x in r_music.json()["items"]] == [55016]

    # 4. status=added returns local DB anime with its tracks and supports search
    r_added = await client.get("/api/admin/ost-overview?status=added&q=yuusha", headers=headers)
    assert r_added.status_code == 200
    added_items = r_added.json()["items"]
    assert len(added_items) == 1
    assert added_items[0]["malId"] == 52991
    assert added_items[0]["opCount"] == 1 and added_items[0]["edCount"] == 1

    # 5. status=ignored returns ignored titles from DB
    r_ign_list = await client.get("/api/admin/ost-overview?status=ignored", headers=headers)
    assert r_ign_list.status_code == 200
    assert [x["malId"] for x in r_ign_list.json()["items"]] == [99999]

    # 6. Importing an ignored anime automatically removes it from ignored_animes!
    r_imp = await client.post(
        "/api/admin/animethemes/import-batch",
        json={
            "entries": [
                {
                    "malId": 99999,
                    "hikkaSlug": "skip-me-slug",
                    "title": "Skip Me Anime",
                    "titleUa": "Пропустити тайтл",
                    "themes": [
                        {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Skip Song", "artists": ["Band"]}
                    ],
                }
            ],
            "enrichHikka": False,
        },
        headers=headers,
    )
    assert r_imp.status_code == 200
    async with sf() as s:
        remaining_ign = (await s.execute(select(IgnoredAnime))).scalars().all()
        assert len(remaining_ign) == 0

    # 7. Batch ignore + delete unignore
    r_batch = await client.post(
        "/api/admin/ignored-animes/batch",
        json={
            "entries": [
                {"malId": 16498, "hikkaSlug": "shingeki-no-kyojin", "title": "Attack on Titan", "themesCount": 2},
                {"malId": 11061, "hikkaSlug": "hunter-x-hunter", "title": "Hunter x Hunter", "themesCount": 6},
            ]
        },
        headers=headers,
    )
    assert r_batch.status_code == 201
    assert r_batch.json()["count"] == 2
    first_id = r_batch.json()["ignored"][0]["ignoredId"]

    r_del = await client.delete(f"/api/admin/ignored-animes/{first_id}", headers=headers)
    assert r_del.status_code == 200
    r_del_again = await client.delete(f"/api/admin/ignored-animes/{first_id}", headers=headers)
    assert r_del_again.status_code == 404


def test_parse_anisongdb_songs_preserves_full_and_multi_artists():
    from backend.services.theme_sources import parse_anisongdb_songs

    songs = [
        {
            "linked_ids": {"myanimelist": 1535},
            "songType": "Opening 2",
            "songName": "What's up, people?!",
            "songArtist": "Maximum the Hormone",
            "isDub": False,
            "isRebroadcast": False,
            "artists": [{"names": ["Maximum the Hormone"]}],
        },
        {
            "linked_ids": {"myanimelist": 1535},
            "songType": "Opening 1",
            "songName": "the WORLD",
            "songArtist": "Nightmare",
            "isDub": False,
            "isRebroadcast": False,
            "artists": [{"names": ["NIGHTMARE", "Nightmare"]}],
        },
        {
            "linked_ids": {"myanimelist": 1535},
            "songType": "Insert Song",
            "songName": "Misa no Uta",
            "songArtist": "Aya Hirano",
            "isDub": False,
            "isRebroadcast": False,
            "artists": [{"names": ["Aya Hirano"]}],
        },
        {
            "linked_ids": {"myanimelist": 1535},
            "songType": "Insert Song",
            "songName": "Death Note Theme",
            "songArtist": "Tokyo Konsei Gasshou-dan",
            "isDub": False,
            "isRebroadcast": False,
            "artists": [{"names": ["Tokyo Konsei Gasshou-dan"]}],
        },
        {
            # Insert Song duplicating Opening 1 should be dropped
            "linked_ids": {"myanimelist": 1535},
            "songType": "Insert Song",
            "songName": "the WORLD",
            "songArtist": "Nightmare",
            "isDub": False,
            "isRebroadcast": False,
            "artists": [{"names": ["Nightmare"]}],
        },
        {
            "linked_ids": {"myanimelist": 31933},
            "songType": "Opening 4",
            "songName": "Great Days",
            "songArtist": "Karen Aoki・Daisuke Hasegawa",
            "isDub": False,
            "isRebroadcast": False,
            "artists": [{"names": ["Daisuke Hasegawa"]}, {"names": ["Karen Aoki"]}],
        },
        {
            "linked_ids": {"myanimelist": 26055},
            "songType": "Ending 1",
            "songName": "LAST TRAIN HOME",
            "songArtist": "Pat Metheny Group",
            "isDub": False,
            "isRebroadcast": False,
            "artists": [],
        },
        {
            "linked_ids": {"myanimelist": 21},
            "songType": "Ending 1",
            "songName": "Dub Song",
            "songArtist": "Dub Artist",
            "isDub": True,
            "isRebroadcast": False,
            "artists": [{"names": ["Dub Artist"]}],
        },
        {
            "linked_ids": {"myanimelist": 52347},
            "songType": "Ending 2",
            "songName": "Sample Song",
            "songArtist": "AiNA THE END",
            "isDub": False,
            "isRebroadcast": False,
            "artists": [{"names": ["AiNA THE END (BiSH)"]}],
        },
    ]

    parsed = parse_anisongdb_songs(songs)
    dn = parsed[1535]
    assert [(x["slug"], x["type"], x["typeNumber"], x["title"], x["artists"]) for x in dn] == [
        ("OP1", "OP", 1, "the WORLD", ["Nightmare"]),
        ("OP2", "OP", 2, "What's up, people?!", ["Maximum the Hormone"]),
        ("OST:deathnotetheme", "OST", None, "Death Note Theme", ["Tokyo Konsei Gasshou-dan"]),
        ("OST:misanouta", "OST", None, "Misa no Uta", ["Aya Hirano"]),
    ]
    assert parsed[31933][0]["artists"] == ["Karen Aoki", "Daisuke Hasegawa"]
    assert parsed[26055][0]["artists"] == ["Pat Metheny Group"]
    assert parsed[52347][0]["artists"] == ["AiNA THE END"]
    assert 21 not in parsed


def test_parse_mal_themes_html_and_merge():
    from backend.services.theme_sources import merge_theme_lists, parse_mal_themes_html

    sample_html = """
    <div class="theme-songs js-theme-songs opnening">
      <table border="0" width="100%">
        <tr>
          <td width="84%">"What&#039;s up, people?!"<span class="theme-song-artist"> by Maximum the Hormone</span>
            <input type="hidden" id="spotify_url_336" value="" />
            <input type="hidden" id="youtube_url_336" value="" />
          </td>
        </tr>
        <tr>
          <td width="84%"><span class="theme-song-index">1:</span>&nbsp;<span class="theme-song-title">"the WORLD"</span>
            <span class="theme-song-artist"> by Nightmare</span>
            <input type="hidden" id="spotify_url_335" value="https://open.spotify.com/track/1g0SlTCGN9j3OicWHfSKEn" />
            <input type="hidden" id="youtube_url_335" value="https://music.youtube.com/watch?v=abc12345678&amp;feature=share" />
          </td>
        </tr>
        <tr>
          <td width="84%">R1: "Rebroadcast Track" by Some Band (eps 1-5)</td>
        </tr>
      </table>
    </div>
    <div class="theme-songs js-theme-songs ending">
      <table border="0" width="100%">
        <tr>
          <td width="84%"><span class="theme-song-index">1:</span>&nbsp;<span class="theme-song-title">"Alumina"</span>
            <span class="theme-song-artist"> by Nightmare</span>
            <input type="hidden" id="spotify_url_337" value="https://open.spotify.com/track/1rIe54Dy1FYOZl3bQ0FQeN" />
            <input type="hidden" id="youtube_url_337" value="https://music.youtube.com/watch?v=gYElroazb00" />
          </td>
        </tr>
        <tr>
          <td width="84%"><span class="theme-song-index">2:</span>&nbsp;"Zetsubō Billy"
            <span class="theme-song-artist"> by Maximum the Hormone</span>
          </td>
        </tr>
        <tr>
          <td width="84%"><span class="theme-song-index">3:</span>&nbsp;<span class="theme-song-title">"Coda ~ Death Note"</span>
            <span class="theme-song-artist"> by Yoshihisa Hirano</span>
            <input type="hidden" id="spotify_url_339" value="https://open.spotify.com/track/6TlfnlSiU3aEyuLfDDh9y7" />
          </td>
        </tr>
        <tr>
          <td width="84%"><span class="theme-song-index">4:</span>&nbsp;<span class="theme-song-title">"the WORLD (ザ・ワールド)"</span>
            <span class="theme-song-artist"> by Nightmare (ナイトメア)</span>
          </td>
        </tr>
        <tr>
          <td width="84%">S1: "bliss" by milet (eps Special Broadcast: 1-4)</td>
        </tr>
      </table>
    </div>
    """

    mal_themes = parse_mal_themes_html(sample_html)
    assert [(x["slug"], x["title"], x["artists"]) for x in mal_themes[:5]] == [
        ("OP1", "the WORLD", ["Nightmare"]),
        ("OP2", "What's up, people?!", ["Maximum the Hormone"]),
        ("ED1", "Alumina", ["Nightmare"]),
        ("ED2", "Zetsubō Billy", ["Maximum the Hormone"]),
        ("ED3", "Coda ~ Death Note", ["Yoshihisa Hirano"]),
    ]
    assert ("ED5", "bliss", ["milet"]) in [(x["slug"], x["title"], x["artists"]) for x in mal_themes]
    assert mal_themes[0]["spotify"] == "https://open.spotify.com/track/1g0SlTCGN9j3OicWHfSKEn"
    assert mal_themes[0]["youtubeMusic"] == "https://music.youtube.com/watch?v=abc12345678&feature=share"

    # Verify canonical_title_key handles romaji particle 'wo'/'o', spacing, Japanese parens, and feat suffixes
    from backend.services.theme_sources import canonical_title_key

    assert canonical_title_key("Kanashimi wo Yasashisa ni (悲しみをやさしさに)") == canonical_title_key("Kanashimi o Yasashisa ni")
    assert canonical_title_key("Nagare Boshi ~Shooting Star~") == canonical_title_key("Nagareboshi ~Shooting Star~")
    assert canonical_title_key("ガジュマル ～Heaven in the Rain～ (Gajumaru ~Heaven in the Rain~)") == canonical_title_key("Gajumaru ~Heaven in the Rain~")
    assert canonical_title_key("Never Change feat.Lyu:Lyu") == canonical_title_key("Never Change")
    assert canonical_title_key("Zetsu Zetsu (『絶絶") == canonical_title_key("Zetsu Zetsu")
    assert canonical_title_key("Uuus!") == canonical_title_key("Uuuuus!")

    # Merge AnisongDB primary with MAL HTML secondary:
    # - Enriches Spotify/YTM links
    # - Appends genuinely missing ED3 ('Coda ~ Death Note')
    # - Does NOT duplicate 'the WORLD' as ED4
    primary = [
        {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "the WORLD", "artists": ["Nightmare"]},
        {"slug": "OP2", "type": "OP", "typeNumber": 2, "title": "What's up, people?!", "artists": ["Maximum the Hormone"]},
        {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Alumina", "artists": ["Nightmare"]},
        {"slug": "ED2", "type": "ED", "typeNumber": 2, "title": "Zetsubou Billy", "artists": ["Maximum the Hormone"]},
    ]
    merged = merge_theme_lists(primary, mal_themes, append_missing=True)
    assert [(x["slug"], x["title"], x["artists"]) for x in merged] == [
        ("OP1", "the WORLD", ["Nightmare"]),
        ("OP2", "What's up, people?!", ["Maximum the Hormone"]),
        ("ED1", "Alumina", ["Nightmare"]),
        ("ED2", "Zetsubou Billy", ["Maximum the Hormone"]),
        ("ED3", "Coda ~ Death Note", ["Yoshihisa Hirano"]),
        ("ED5", "bliss", ["milet"]),
    ]
    assert merged[0]["spotify"] == "https://open.spotify.com/track/1g0SlTCGN9j3OicWHfSKEn"
    assert merged[2]["youtubeMusic"] == "https://music.youtube.com/watch?v=gYElroazb00"


@pytest.mark.asyncio
async def test_resync_fixes_swapped_slots_truncated_artists_and_cleans_orphans(test_env, monkeypatch):
    import backend.services.catalog as catalog_mod
    from backend.services.catalog import load_track_with_relations, sync_themes_into_anime

    sf = test_env["session_factory"]
    async with sf() as s:
        # Seed Death Note with broken Hikka data (swapped OP1/OP2 + 1-word truncated artists)
        anime = Anime(mal_id=1535, title="Death Note", title_ua="Зошит смерті")
        s.add(anime)
        await s.flush()

        # Also seed an unrelated manually created artist with 0 tracks to ensure it is NOT deleted
        manual_artist = Artist(name="Manual Solo", name_normalized="manual solo")
        s.add(manual_artist)
        await s.flush()

        await sync_themes_into_anime(
            s,
            anime,
            {
                "themes": [
                    {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "What's up, people?!", "artists": ["Maximum"]},
                    {"slug": "OP2", "type": "OP", "typeNumber": 2, "title": "the WORLD", "artists": ["Nightmare"]},
                    {"slug": "ED2", "type": "ED", "typeNumber": 2, "title": "Zetsubō Billy", "artists": ["Maximum"]},
                    {"slug": "ED3", "type": "ED", "typeNumber": 3, "title": "Coda ~ Death Note", "artists": ["Yoshihisa"]},
                ]
            },
        )
        # Attach distinct YTM video IDs to verify they stay bound to the right songs after OP1/OP2 fix
        tracks_before = (await s.execute(select(Track).where(Track.anime_id == anime.id))).scalars().all()
        by_title_before = {t.title: t for t in tracks_before}
        by_title_before["What's up, people?!"].ytm_video_id = "muoWDA6zmsY"
        by_title_before["What's up, people?!"].ytm_status = "resolved"
        by_title_before["the WORLD"].ytm_video_id = "b4vc629T4b8"
        by_title_before["the WORLD"].ytm_status = "resolved"
        wup_id = by_title_before["What's up, people?!"].id
        world_id = by_title_before["the WORLD"].id
        billy_id = by_title_before["Zetsubō Billy"].id
        await s.commit()

        # Re-sync with accurate full artist names and corrected OP1/OP2 order
        res = await sync_themes_into_anime(
            s,
            anime,
            {
                "themes": [
                    {
                        "slug": "OP1",
                        "type": "OP",
                        "typeNumber": 1,
                        "title": "the WORLD",
                        "artists": ["Nightmare"],
                        "youtubeMusic": "https://music.youtube.com/watch?v=DIFFERENTID",
                    },
                    {"slug": "OP2", "type": "OP", "typeNumber": 2, "title": "What's up, people?!", "artists": ["Maximum the Hormone"]},
                    {"slug": "ED2", "type": "ED", "typeNumber": 2, "title": "Zetsubou Billy", "artists": ["Maximum the Hormone"]},
                    {"slug": "ED3", "type": "ED", "typeNumber": 3, "title": "Coda ~ Death Note", "artists": ["Yoshihisa Hirano"]},
                ]
            },
        )
        await s.commit()

        assert res["tracksAdded"] == 0
        assert res["tracksUpdated"] == 4

        t_wup = await load_track_with_relations(s, wup_id)
        t_world = await load_track_with_relations(s, world_id)
        t_billy = await load_track_with_relations(s, billy_id)
        assert t_wup is not None and t_world is not None and t_billy is not None

        # Track IDs and existing resolved YTM IDs stayed bound to the exact right songs!
        assert t_wup.title == "What's up, people?!"
        assert t_wup.type_number == 2
        assert t_wup.ytm_video_id == "muoWDA6zmsY"
        assert [lnk.artist.name for lnk in t_wup.artist_links] == ["Maximum the Hormone"]

        assert t_world.title == "the WORLD"
        assert t_world.type_number == 1
        assert t_world.ytm_video_id == "b4vc629T4b8"  # existing resolved YTM preserved!
        assert [lnk.artist.name for lnk in t_world.artist_links] == ["Nightmare"]

        assert t_billy.title == "Zetsubou Billy"
        assert [lnk.artist.name for lnk in t_billy.artist_links] == ["Maximum the Hormone"]

        # Orphaned truncated artists ('Maximum', 'Yoshihisa') cleaned up; manual artist untouched!
        artist_names = sorted((await s.execute(select(Artist.name))).scalars().all())
        assert "Maximum" not in artist_names
        assert "Yoshihisa" not in artist_names
        assert "Maximum the Hormone" in artist_names
        assert "Yoshihisa Hirano" in artist_names
        assert "Manual Solo" in artist_names

        # Also verify import_anime_from_animethemes_entry refreshes raw 'source=hikka' entries
        called_mal_ids: list[int] = []

        async def fake_fetch_by_mal(mal_id: int):
            called_mal_ids.append(mal_id)
            return {
                "malId": mal_id,
                "themes": [
                    {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Voodoo Kingdom", "artists": ["SOUL'd OUT"]}
                ],
                "source": "mal",
            }

        monkeypatch.setattr(catalog_mod, "fetch_anime_by_mal_id", fake_fetch_by_mal)
        await import_anime_from_animethemes_entry(
            s,
            {
                "malId": 3603,
                "title": "JoJo Phantom Blood",
                "source": "hikka",
                "themes": [{"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Voodoo Kingdom", "artists": ["SOUL'd"]}],
            },
            enrich_hikka=False,
        )
        await s.commit()
        assert called_mal_ids == [3603]
        artist_names_after = sorted((await s.execute(select(Artist.name))).scalars().all())
        assert "SOUL'd OUT" in artist_names_after
        assert "SOUL'd" not in artist_names_after


@pytest.mark.asyncio
async def test_ost_overview_franchise_endpoint_and_sorting(test_env, monkeypatch):
    import backend.routers.importers as importers_mod
    from backend.services.hikka import _franchise_sort_key, clear_hikka_detail_cache

    clear_hikka_detail_cache()

    # Verify chronological sorting handles unix timestamps, year+season fallback, and TBA undated entries
    raw_entries = [
        {"mal_id": 63816, "title_en": "Frieren S3", "year": None, "start_date": None},
        {"mal_id": 59978, "title_en": "Frieren S2", "year": 2026, "season": "winter", "start_date": None},
        {"mal_id": 52991, "title_en": "Frieren S1", "year": 2023, "season": "fall", "start_date": 1695945600},
        {"mal_id": 121, "title_en": "Classic 1965", "year": 1965, "start_date": -157766400},
    ]
    sorted_mids = [x["mal_id"] for x in sorted(raw_entries, key=_franchise_sort_key)]
    assert sorted_mids == [121, 52991, 59978, 63816]

    client = test_env["client"]
    sf = test_env["session_factory"]

    # 1. Requires admin auth
    unauth = await client.get("/api/admin/ost-overview/franchise?slug=shingeki-no-kyojin-0cf69a")
    assert unauth.status_code in (401, 403)

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    # 2. Missing slug and malId -> 400
    r_bad = await client.get("/api/admin/ost-overview/franchise", headers=headers)
    assert r_bad.status_code == 400

    # Seed S1 as added and OVA as ignored
    async with sf() as s:
        await import_anime_from_animethemes_entry(
            s,
            {
                "malId": 16498,
                "hikkaSlug": "shingeki-no-kyojin-0cf69a",
                "title": "Attack on Titan",
                "titleUa": "Атака титанів",
                "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Guren no Yumiya", "artists": ["Linked Horizon"]}],
            },
            enrich_hikka=False,
        )
        await s.commit()

    r_ign = await client.post(
        "/api/admin/ignored-animes",
        json={"malId": 19391, "hikkaSlug": "aot-chibi", "title": "AoT Chibi", "themesCount": 0},
        headers=headers,
    )
    assert r_ign.status_code == 201

    requested_slugs: list[str] = []

    async def fake_fetch_hikka_anime(mal_id: int):
        if mal_id == 16498:
            return {"malId": 16498, "hikkaSlug": "shingeki-no-kyojin-0cf69a", "title": "Attack on Titan"}
        return None

    async def fake_fetch_hikka_franchise(slug: str, *, enrich_themes: bool = True, max_pages: int = 3):
        requested_slugs.append(slug)
        if slug == "standalone-no-franchise":
            return {"items": [], "hasFranchise": False, "slug": slug, "total": 0, "source": "hikka"}
        return {
            "items": [
                {
                    "animethemesId": None,
                    "malId": 16498,
                    "hikkaSlug": "shingeki-no-kyojin-0cf69a",
                    "slug": "shingeki-no-kyojin-0cf69a",
                    "title": "Attack on Titan",
                    "titleUa": "Атака титанів",
                    "displayTitle": "Атака титанів",
                    "poster": "https://cdn.hikka.io/aot1.jpg",
                    "year": 2013,
                    "season": "Spring",
                    "mediaType": "tv",
                    "score": 8.5,
                    "hasFranchise": True,
                    "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Guren no Yumiya", "artists": ["Linked Horizon"]}],
                    "themesCount": 1,
                    "opCount": 1,
                    "edCount": 0,
                    "ostCount": 0,
                    "source": "hikka+anisongdb",
                },
                {
                    "animethemesId": None,
                    "malId": 19391,
                    "hikkaSlug": "aot-chibi",
                    "slug": "aot-chibi",
                    "title": "AoT Chibi",
                    "titleUa": "Атака титанів Чібі",
                    "displayTitle": "Атака титанів Чібі",
                    "poster": None,
                    "year": 2013,
                    "season": "Fall",
                    "mediaType": "special",
                    "score": 6.5,
                    "hasFranchise": True,
                    "themes": [],
                    "themesCount": 0,
                    "opCount": 0,
                    "edCount": 0,
                    "ostCount": 0,
                    "source": "hikka",
                },
                {
                    "animethemesId": None,
                    "malId": 25777,
                    "hikkaSlug": "shingeki-no-kyojin-season-2",
                    "slug": "shingeki-no-kyojin-season-2",
                    "title": "Attack on Titan Season 2",
                    "titleUa": "Атака титанів - 2 сезон",
                    "displayTitle": "Атака титанів - 2 сезон",
                    "poster": "https://cdn.hikka.io/aot2.jpg",
                    "year": 2017,
                    "season": "Spring",
                    "mediaType": "tv",
                    "score": 8.52,
                    "hasFranchise": True,
                    "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Shinzou wo Sasageyo!", "artists": ["Linked Horizon"]}],
                    "themesCount": 1,
                    "opCount": 1,
                    "edCount": 0,
                    "ostCount": 0,
                    "source": "hikka+anisongdb",
                },
            ],
            "hasFranchise": True,
            "slug": slug,
            "total": 3,
            "source": "hikka+anisongdb",
        }

    monkeypatch.setattr(importers_mod, "fetch_hikka_anime", fake_fetch_hikka_anime)
    monkeypatch.setattr(importers_mod, "fetch_hikka_franchise", fake_fetch_hikka_franchise)

    # 3. Lookup by malId only resolves slug -> returns annotated franchise items with isSeed
    r_fr = await client.get("/api/admin/ost-overview/franchise?malId=16498", headers=headers)
    assert r_fr.status_code == 200
    d_fr = r_fr.json()
    assert requested_slugs == ["shingeki-no-kyojin-0cf69a"]
    assert d_fr["hasFranchise"] is True
    assert d_fr["total"] == 3
    assert d_fr["withOstCount"] == 2
    assert d_fr["counts"] == {"added": 1, "ignored": 1, "ignoredTracks": 0}
    assert [(x["malId"], x["status"], x["isSeed"]) for x in d_fr["items"]] == [
        (16498, "added", True),
        (19391, "ignored", False),
        (25777, "not_added", False),
    ]

    # 4. Standalone anime without franchise returns empty list gracefully
    r_none = await client.get("/api/admin/ost-overview/franchise?slug=standalone-no-franchise", headers=headers)
    assert r_none.status_code == 200
    assert r_none.json()["hasFranchise"] is False
    assert r_none.json()["items"] == []


@pytest.mark.asyncio
async def test_public_catalog_anime_franchise_endpoint(test_env, monkeypatch):
    import backend.routers.public as public_mod

    client = test_env["client"]
    sf = test_env["session_factory"]

    # Seed 2 parts of Attack on Titan in local DB (S2 added before S1 to verify chronological order from franchise)
    async with sf() as s:
        s2 = Anime(
            mal_id=25777,
            hikka_slug="shingeki-no-kyojin-season-2",
            title="Attack on Titan Season 2",
            title_ua="Атака титанів - 2 сезон",
        )
        s1 = Anime(
            mal_id=16498,
            hikka_slug=None,  # verify fallback resolution via mal_id -> fetch_hikka_anime
            title="Attack on Titan",
            title_ua="Атака титанів",
        )
        other = Anime(
            mal_id=52991,
            hikka_slug="sousou-no-frieren-ad4e3e",
            title="Frieren",
            title_ua="Проводжальниця Фрірен",
        )
        standalone = Anime(
            mal_id=32281,
            hikka_slug="kimi-no-na-wa-945779",
            title="Your Name.",
            title_ua="Твоє ім'я",
        )
        s.add_all([s2, s1, other, standalone])
        await s.commit()
        s1_id, s2_id, standalone_id = s1.id, s2.id, standalone.id

    async def fake_fetch_hikka_anime(mal_id: int):
        if mal_id == 16498:
            return {"malId": 16498, "hikkaSlug": "shingeki-no-kyojin-0cf69a", "title": "Attack on Titan"}
        return None

    franchise_calls: list[str] = []

    async def fake_fetch_hikka_franchise(slug: str, *, enrich_themes: bool = True, max_pages: int = 3):
        assert enrich_themes is False  # public catalog endpoint must skip slow OST enrichment!
        franchise_calls.append(slug)
        if slug == "kimi-no-na-wa-945779":
            return {"items": [], "hasFranchise": False, "slug": slug, "total": 0, "source": "hikka"}
        return {
            "items": [
                {"malId": 16498, "hikkaSlug": "shingeki-no-kyojin-0cf69a", "title": "Attack on Titan"},
                {"malId": 25777, "hikkaSlug": "shingeki-no-kyojin-season-2", "title": "Attack on Titan Season 2"},
                {"malId": 35760, "hikkaSlug": "shingeki-no-kyojin-season-3", "title": "Attack on Titan Season 3"},
            ],
            "hasFranchise": True,
            "slug": slug,
            "total": 3,
            "source": "hikka",
        }

    monkeypatch.setattr(public_mod, "fetch_hikka_anime", fake_fetch_hikka_anime)
    monkeypatch.setattr(public_mod, "fetch_hikka_franchise", fake_fetch_hikka_franchise)

    # 1. Public access (no admin login needed!) + resolves missing hikka_slug via mal_id and persists has_franchise=True
    r_ok = await client.get(f"/api/catalog/animes/{s1_id}/franchise")
    assert r_ok.status_code == 200
    data = r_ok.json()
    assert data["hasFranchise"] is True
    assert data["matchedAnimeIds"] == [s1_id, s2_id]
    assert data["matchedCount"] == 2
    assert data["totalInFranchise"] == 3

    # 2. Standalone title without franchise -> persists has_franchise=False in DB
    r_standalone = await client.get(f"/api/catalog/animes/{standalone_id}/franchise")
    assert r_standalone.status_code == 200
    assert r_standalone.json()["hasFranchise"] is False
    assert r_standalone.json()["matchedAnimeIds"] == [standalone_id]

    # Verify DB persistence & short-circuit (second call does not hit Hikka again)
    calls_before = len(franchise_calls)
    r_standalone_cached = await client.get(f"/api/catalog/animes/{standalone_id}/franchise")
    assert r_standalone_cached.status_code == 200
    assert r_standalone_cached.json()["hasFranchise"] is False
    assert len(franchise_calls) == calls_before

    # Verify /api/catalog exposes persisted hasFranchise flags
    r_cat = await client.get("/api/catalog")
    assert r_cat.status_code == 200
    cat_by_id = {a["id"]: a for a in r_cat.json()["animes"]}
    assert cat_by_id[s1_id]["hasFranchise"] is True
    assert cat_by_id[s1_id]["hikkaSlug"] == "shingeki-no-kyojin-0cf69a"
    assert cat_by_id[s2_id]["hasFranchise"] is True
    assert cat_by_id[standalone_id]["hasFranchise"] is False

    # 3. Unknown anime -> 404
    r_404 = await client.get("/api/catalog/animes/non-existent-id/franchise")
    assert r_404.status_code == 404


@pytest.mark.asyncio
async def test_ignored_tracks_pre_import_and_soft_ban_lifecycle(test_env, monkeypatch):
    import backend.routers.importers as importers_mod
    import backend.services.catalog as catalog_mod
    from backend.db.models import AudioFile, IgnoredTrack, Playlist, PlaylistTrack, QueueItem, QueueVote, Track, User, UserFavorite
    from backend.services.radio import RadioError
    from backend.services.users import get_favorite_track_ids, get_favorite_tracks

    async def _noop_enrich(*_args, **_kwargs):
        return False

    monkeypatch.setattr(catalog_mod, "enrich_anime_metadata", _noop_enrich)

    client = test_env["client"]
    sf = test_env["session_factory"]
    radio = test_env["radio"]

    # 1. Requires admin auth
    unauth = await client.get("/api/admin/ignored-tracks")
    assert unauth.status_code in (401, 403)

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    # 2. Pre-import ignore a track (and check idempotency)
    pre_payload = {
        "malId": 16498,
        "hikkaSlug": "shingeki-no-kyojin",
        "animeTitle": "Attack on Titan",
        "animeTitleUa": "Атака титанів",
        "slug": "ED1",
        "type": "ED",
        "typeNumber": 1,
        "title": "Utsukushiki Zankoku na Sekai",
        "artists": ["Yoko Hikasa"],
        "reason": "Не підходить під настрій",
    }
    r_ig1 = await client.post("/api/admin/ignored-tracks", json=pre_payload, headers=headers)
    assert r_ig1.status_code == 201
    d_ig1 = r_ig1.json()
    assert d_ig1["created"] is True
    assert d_ig1["kind"] == "pre_import"
    pre_ignored_id = d_ig1["item"]["id"]

    r_ig2 = await client.post("/api/admin/ignored-tracks", json=pre_payload, headers=headers)
    assert r_ig2.status_code == 201
    assert r_ig2.json()["created"] is False
    assert r_ig2.json()["item"]["id"] == pre_ignored_id

    # 3. Importing that anime skips the pre-ignored track!
    r_imp = await client.post(
        "/api/admin/animethemes/import-batch",
        json={
            "entries": [
                {
                    "malId": 16498,
                    "hikkaSlug": "shingeki-no-kyojin",
                    "title": "Attack on Titan",
                    "titleUa": "Атака титанів",
                    "themes": [
                        {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Guren no Yumiya", "artists": ["Linked Horizon"]},
                        {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Utsukushiki Zankoku na Sekai", "artists": ["Yoko Hikasa"]},
                    ],
                }
            ],
            "enrichHikka": False,
        },
        headers=headers,
    )
    assert r_imp.status_code == 200
    imp0 = r_imp.json()["imported"][0]
    assert imp0["tracksAdded"] == 1
    assert imp0["tracksSkippedIgnored"] == 1
    anime_id = imp0["animeId"]

    # Check catalog has only Guren no Yumiya
    cat1 = (await client.get("/api/catalog")).json()
    aot = next(a for a in cat1["animes"] if a["id"] == anime_id)
    assert [t["title"] for t in aot["tracks"]] == ["Guren no Yumiya"]
    op_track_id = aot["tracks"][0]["id"]

    # OST Overview status=added shows active OP1 + pre-import ignored ED1
    ov_added = (await client.get("/api/admin/ost-overview?status=added", headers=headers)).json()
    assert ov_added["counts"]["ignoredTracks"] == 1
    aot_ov = next(x for x in ov_added["items"] if x["existingAnimeId"] == anime_id)
    assert aot_ov["themesCount"] == 1
    assert aot_ov["ignoredTracksCount"] == 1
    ed_row = next(th for th in aot_ov["themes"] if th["title"] == "Utsukushiki Zankoku na Sekai")
    assert ed_row["isBanned"] is True
    assert ed_row["banSource"] == "pre_import"

    # 4. Unignore pre-import rule and sync -> ED1 gets imported!
    r_unig_pre = await client.delete(f"/api/admin/ignored-tracks/{pre_ignored_id}", headers=headers)
    assert r_unig_pre.status_code == 200
    assert r_unig_pre.json()["kind"] == "pre_import"

    async def fake_fetch_at_by_mal(mal_id: int):
        return {
            "malId": mal_id,
            "themes": [
                {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Guren no Yumiya", "artists": ["Linked Horizon"]},
                {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Utsukushiki Zankoku na Sekai", "artists": ["Yoko Hikasa"]},
            ],
        }

    monkeypatch.setattr(importers_mod, "fetch_anime_by_mal_id", fake_fetch_at_by_mal)
    r_sync1 = await client.post(f"/api/animes/{anime_id}/sync-animethemes", headers=headers)
    assert r_sync1.status_code == 200
    assert r_sync1.json()["tracksAdded"] == 1
    assert r_sync1.json()["tracksSkippedIgnored"] == 0

    cat2 = (await client.get("/api/catalog")).json()
    aot2 = next(a for a in cat2["animes"] if a["id"] == anime_id)
    assert len(aot2["tracks"]) == 2
    ed_track_id = next(t["id"] for t in aot2["tracks"] if t["title"] == "Utsukushiki Zankoku na Sekai")

    # Attach YTM ID, local audio file, user favorite, playlist item, and queue item to ED1
    async with sf() as s:
        af = AudioFile(
            filename="ed1_keep.mp3",
            original_name="ed1_keep.mp3",
            mime="audio/mpeg",
            size=1024,
            duration=190.0,
            status="library",
        )
        s.add(af)
        user = User(username="Tester", username_normalized="tester", role="user")
        s.add(user)
        await s.flush()

        ed_tr = await s.get(Track, ed_track_id)
        assert ed_tr is not None
        ed_tr.ytm_video_id = "dQw4w9WgXcQ"
        ed_tr.ytm_status = "resolved"
        ed_tr.audio_file_id = af.id

        s.add(UserFavorite(user_id=user.id, track_id=ed_track_id))
        pl = Playlist(owner_user_id=user.id, title="My Mix", is_public=True, is_official=False)
        s.add(pl)
        await s.flush()
        s.add(PlaylistTrack(playlist_id=pl.id, track_id=op_track_id, position=0))
        s.add(PlaylistTrack(playlist_id=pl.id, track_id=ed_track_id, position=1))

        qi = QueueItem(track_id=ed_track_id)
        s.add(qi)
        await s.flush()
        s.add(QueueVote(queue_item_id=qi.id, client_id="cli_ban_test", nick="Tester", user_id=user.id))
        await s.commit()
        user_id, pl_id, af_id = user.id, pl.id, af.id

    # 5. Soft-ban ED1 via API
    r_ban = await client.post(
        "/api/admin/ignored-tracks",
        json={"trackId": ed_track_id, "reason": "Битий звук"},
        headers=headers,
    )
    assert r_ban.status_code == 201
    assert r_ban.json()["created"] is True
    assert r_ban.json()["kind"] == "track"

    # Hidden from public catalog (both anime.tracks and artist.trackIds)
    cat3 = (await client.get("/api/catalog")).json()
    aot3 = next(a for a in cat3["animes"] if a["id"] == anime_id)
    assert [t["id"] for t in aot3["tracks"]] == [op_track_id]
    all_artist_tids = {tid for art in cat3["artists"] for tid in art["trackIds"]}
    assert ed_track_id not in all_artist_tids

    # Queue item was cleaned up by on_catalog_changed and requesting banned track raises RadioError
    async with sf() as s:
        q_left = (await s.execute(select(QueueItem).where(QueueItem.track_id == ed_track_id))).scalars().all()
        assert q_left == []
        # Metadata & bound audio file & favorites & playlist rows preserved in DB!
        ed_db = await s.get(Track, ed_track_id)
        assert ed_db is not None and ed_db.is_banned is True
        assert ed_db.ytm_video_id == "dQw4w9WgXcQ"
        assert ed_db.audio_file_id == af_id

    with pytest.raises(RadioError, match="заблоковано"):
        await radio.request_track(
            client_id="cli_other_1234",
            client_ip="127.0.0.1",
            track_id=ed_track_id,
            nick="Guest",
        )

    # Hidden in public playlists, favorites, and unbound files (audio file stays bound!)
    pl_detail = (await client.get(f"/api/playlists/{pl_id}")).json()["item"]
    assert [t["id"] for t in pl_detail["tracks"]] == [op_track_id]
    assert pl_detail["tracksCount"] == 1

    async with sf() as s:
        assert await get_favorite_track_ids(s, user_id) == []
        assert await get_favorite_tracks(s, user_id) == []

    unbound = (await client.get("/api/files/unbound", headers=headers)).json()
    assert all(f["id"] != af_id for f in unbound["files"])

    # Media endpoint returns 404 for anonymous listener
    await client.post("/api/auth/logout", headers=headers)
    r_media_anon = await client.get(f"/audio/track/{ed_track_id}")
    assert r_media_anon.status_code == 404

    # Re-login as admin
    login2 = await client.post("/api/auth/login", json={"password": "secret123"})
    headers2 = {"X-CSRF-Token": login2.json()["csrfToken"]}

    # Re-syncing AnimeThemes does NOT unban or duplicate ED1!
    r_sync2 = await client.post(f"/api/animes/{anime_id}/sync-animethemes", headers=headers2)
    assert r_sync2.status_code == 200
    assert r_sync2.json()["tracksAdded"] == 0
    assert r_sync2.json()["tracksSkippedIgnored"] == 1

    # Visible in status=ignored_tracks tab with search
    ov_ign_tr = (await client.get("/api/admin/ost-overview?status=ignored_tracks&q=zankoku", headers=headers2)).json()
    assert ov_ign_tr["counts"]["ignoredTracks"] == 1
    assert len(ov_ign_tr["items"]) == 1
    assert ov_ign_tr["items"][0]["kind"] == "track"
    assert ov_ign_tr["items"][0]["trackId"] == ed_track_id
    assert ov_ign_tr["items"][0]["hasSavedMeta"] is True

    # 6. Unban ED1 -> instantly restored with YTM, local file, favorites, playlist!
    r_unban = await client.delete(f"/api/admin/ignored-tracks/{ed_track_id}", headers=headers2)
    assert r_unban.status_code == 200
    assert r_unban.json()["kind"] == "track"

    cat4 = (await client.get("/api/catalog")).json()
    aot4 = next(a for a in cat4["animes"] if a["id"] == anime_id)
    restored_ed = next(t for t in aot4["tracks"] if t["id"] == ed_track_id)
    assert restored_ed["ytmVideoId"] == "dQw4w9WgXcQ"
    assert restored_ed["audioFileId"] == af_id

    pl_detail2 = (await client.get(f"/api/playlists/{pl_id}")).json()["item"]
    assert pl_detail2["tracksCount"] == 2
    assert {t["id"] for t in pl_detail2["tracks"]} == {op_track_id, ed_track_id}

    async with sf() as s:
        assert await get_favorite_track_ids(s, user_id) == [ed_track_id]
        assert [t["id"] for t in await get_favorite_tracks(s, user_id)] == [ed_track_id]

    # Deleting non-existent ignored track returns 404
    r_404_del = await client.delete(f"/api/admin/ignored-tracks/{ed_track_id}", headers=headers2)
    assert r_404_del.status_code == 404


@pytest.mark.asyncio
async def test_ost_insert_sync_and_ytm_ost_album_import_flow(test_env, monkeypatch):
    import backend.routers.importers as importers_mod
    from backend.services.catalog import sync_themes_into_anime

    client = test_env["client"]
    sf = test_env["session_factory"]

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    # Seed anime + sync 2 Insert Songs (OST) and verify they do NOT collide on OST slug
    async with sf() as s:
        anime = Anime(mal_id=1535, title="Death Note", title_ua="Зошит смерті")
        s.add(anime)
        await s.flush()
        anime_id = anime.id

        sync_res = await sync_themes_into_anime(
            s,
            anime,
            {
                "themes": [
                    {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "the WORLD", "artists": ["Nightmare"]},
                    {"slug": "OST:misanouta", "type": "OST", "typeNumber": None, "title": "Misa no Uta", "artists": ["Aya Hirano"]},
                    {"slug": "OST:deathnotetheme", "type": "OST", "typeNumber": None, "title": "Death Note Theme", "artists": ["Tokyo Konsei Gasshou-dan"]},
                ]
            },
        )
        await s.commit()
        assert sync_res["tracksAdded"] == 3

        tracks = (await s.execute(select(Track).where(Track.anime_id == anime_id))).scalars().all()
        assert len(tracks) == 3
        ost_titles = sorted(tr.title for tr in tracks if tr.type == "OST")
        assert ost_titles == ["Death Note Theme", "Misa no Uta"]

    # Mock YTM OST album search & album detail
    async def fake_search_albums(query_str: str, limit: int = 8):
        return [
            {
                "browseId": "MPREb_pG8v0M5ItZj",
                "title": "DEATH NOTE Original Soundtrack",
                "artists": ["Yoshihisa Hirano", "Hideki Taniuchi"],
                "artistDisplay": "Yoshihisa Hirano, Hideki Taniuchi",
                "year": "2006",
                "thumbnail": "https://lh3.googleusercontent.com/thumb=w544-h544",
                "url": "https://music.youtube.com/browse/MPREb_pG8v0M5ItZj",
            }
        ]

    async def fake_get_album_tracks(browse_id: str):
        if browse_id != "MPREb_pG8v0M5ItZj":
            return None
        return {
            "browseId": browse_id,
            "title": "DEATH NOTE Original Soundtrack",
            "artists": ["Yoshihisa Hirano", "Hideki Taniuchi"],
            "artistDisplay": "Yoshihisa Hirano, Hideki Taniuchi",
            "year": "2006",
            "thumbnail": "https://lh3.googleusercontent.com/thumb=w544-h544",
            "url": f"https://music.youtube.com/browse/{browse_id}",
            "trackCount": 3,
            "tracks": [
                {
                    "trackNumber": 1,
                    "title": "Death Note Theme",
                    "artists": ["Yoshihisa Hirano"],
                    "artistDisplay": "Yoshihisa Hirano",
                    "videoId": "Trh_dMoNeBU",
                    "url": "https://music.youtube.com/watch?v=Trh_dMoNeBU",
                    "duration": 143,
                    "album": "DEATH NOTE Original Soundtrack",
                },
                {
                    "trackNumber": 2,
                    "title": "Kyrie II",
                    "artists": ["Yoshihisa Hirano"],
                    "artistDisplay": "Yoshihisa Hirano",
                    "videoId": "KyRiE2VidId",
                    "url": "https://music.youtube.com/watch?v=KyRiE2VidId",
                    "duration": 140,
                    "album": "DEATH NOTE Original Soundtrack",
                },
                {
                    "trackNumber": 3,
                    "title": "Low of Solipsism",
                    "artists": ["Yoshihisa Hirano"],
                    "artistDisplay": "Yoshihisa Hirano",
                    "videoId": "LoWSoLipVid",
                    "url": "https://music.youtube.com/watch?v=LoWSoLipVid",
                    "duration": 143,
                    "album": "DEATH NOTE Original Soundtrack",
                },
            ],
        }

    monkeypatch.setattr(importers_mod.ytm_service, "search_albums", fake_search_albums)
    monkeypatch.setattr(importers_mod.ytm_service, "get_album_tracks", fake_get_album_tracks)

    # 1. Default search query derived from animeId
    r_search = await client.get(f"/api/admin/ost-albums/search?animeId={anime_id}", headers=headers)
    assert r_search.status_code == 200
    assert r_search.json()["query"] == "Death Note Original Soundtrack"
    assert len(r_search.json()["items"]) == 1

    # 2. Album detail marks existing "Death Note Theme" as alreadyExists=True, new ones as False
    r_alb = await client.get(f"/api/admin/ost-albums/MPREb_pG8v0M5ItZj?animeId={anime_id}", headers=headers)
    assert r_alb.status_code == 200
    alb_tracks = r_alb.json()["tracks"]
    assert [t["alreadyExists"] for t in alb_tracks] == [True, False, False]

    # 3. Selective import of Kyrie II and Low of Solipsism
    r_imp = await client.post(
        f"/api/animes/{anime_id}/import-ost-tracks",
        json={
            "album": "DEATH NOTE Original Soundtrack",
            "tracks": [
                {"title": "Kyrie II", "artists": ["Yoshihisa Hirano"], "videoId": "KyRiE2VidId", "duration": 140},
                {"title": "Low of Solipsism", "artists": ["Yoshihisa Hirano"], "videoId": "LoWSoLipVid", "duration": 143},
            ],
        },
        headers=headers,
    )
    assert r_imp.status_code == 200
    assert r_imp.json()["tracksAdded"] == 2
    assert r_imp.json()["tracksUpdated"] == 0

    # Verify DB fields
    async with sf() as s:
        tracks = (await s.execute(select(Track).where(Track.anime_id == anime_id))).scalars().all()
        by_title = {tr.title: tr for tr in tracks}
        assert by_title["Kyrie II"].type == "OST"
        assert by_title["Kyrie II"].album == "DEATH NOTE Original Soundtrack"
        assert by_title["Kyrie II"].ytm_video_id == "KyRiE2VidId"
        assert by_title["Kyrie II"].ytm_status == "resolved"
        assert by_title["Kyrie II"].duration == 140.0

    # 4. Re-importing same tracks updates instead of duplicating
    r_imp2 = await client.post(
        f"/api/animes/{anime_id}/import-ost-tracks",
        json={
            "album": "DEATH NOTE Original Soundtrack",
            "tracks": [
                {"title": "Kyrie II", "artists": ["Yoshihisa Hirano"], "videoId": "KyRiE2VidId", "duration": 140},
            ],
        },
        headers=headers,
    )
    assert r_imp2.status_code == 200
    assert r_imp2.json()["tracksAdded"] == 0
    assert r_imp2.json()["tracksUpdated"] == 1

    # 5. Album detail now marks Kyrie II and Low of Solipsism as alreadyExists=True
    r_alb2 = await client.get(f"/api/admin/ost-albums/MPREb_pG8v0M5ItZj?animeId={anime_id}", headers=headers)
    assert [t["alreadyExists"] for t in r_alb2.json()["tracks"]] == [True, True, True]


def test_parse_anisongdb_artist_search_groups_disambiguates_and_filters():
    from backend.services.theme_sources import parse_anisongdb_artist_search

    raw_songs = [
        {
            "animeENName": "Demon Slayer: Kimetsu no Yaiba",
            "animeJPName": "Kimetsu no Yaiba",
            "animeVintage": "Spring 2019",
            "animeType": "TV",
            "linked_ids": {"myanimelist": 38000, "anilist": 101922},
            "songType": "Opening 1",
            "songName": "Gurenge",
            "songArtist": "LiSA",
            "isDub": False,
            "isRebroadcast": False,
            "HQ": "abc123.webm",
            "audio": "abc123.mp3",
            "songLength": 89.5,
            "artists": [{"id": 4885, "names": ["LiSA"], "groups": None}],
            "composers": [{"id": 9001, "names": ["Kayoko Kusano"]}],
        },
        {
            "animeENName": "Demon Slayer: Kimetsu no Yaiba",
            "animeJPName": "Kimetsu no Yaiba",
            "animeVintage": "Spring 2019",
            "animeType": "TV",
            "linked_ids": {"myanimelist": 38000, "anilist": 101922},
            "songType": "Ending 1",
            "songName": "from the edge",
            "songArtist": "FictionJunction feat. LiSA",
            "isDub": False,
            "isRebroadcast": False,
            "artists": [
                {"id": 100, "names": ["FictionJunction"], "groups": None},
                {"id": 4885, "names": ["LiSA"], "groups": None},
            ],
            "composers": [{"id": 500, "names": ["Yuki Kajiura"]}],
        },
        # Dub should be skipped
        {
            "animeENName": "Demon Slayer: Kimetsu no Yaiba",
            "animeVintage": "Spring 2019",
            "linked_ids": {"myanimelist": 38000},
            "songType": "Opening 1",
            "songName": "Gurenge (English Dub)",
            "songArtist": "LiSA",
            "isDub": True,
            "isRebroadcast": False,
            "artists": [{"id": 4885, "names": ["LiSA"], "groups": None}],
        },
        # Different artist with same case-insensitive name
        {
            "animeENName": "Legend of the Galactic Heroes",
            "animeJPName": "Ginga Eiyuu Densetsu",
            "animeVintage": "Fall 1988",
            "animeType": "OVA",
            "linked_ids": {"myanimelist": 820, "anilist": 820},
            "songType": "Opening 3",
            "songName": "SEA OF THE STARS",
            "songArtist": "LISA",
            "isDub": False,
            "isRebroadcast": False,
            "artists": [{"id": 2364, "names": ["LISA", "Debra Zeer"], "groups": [{"id": 2537, "names": ["m-flo"]}]}],
        },
        # Missing MAL ID should be skipped
        {
            "animeENName": "Unknown Short",
            "linked_ids": {},
            "songType": "Insert Song",
            "songName": "No MAL",
            "songArtist": "LiSA",
            "isDub": False,
            "isRebroadcast": False,
            "artists": [{"id": 4885, "names": ["LiSA"], "groups": None}],
        },
    ]

    all_res = parse_anisongdb_artist_search(raw_songs, query="LiSA")
    assert len(all_res["items"]) == 2
    assert all_res["items"][0]["malId"] == 38000
    assert all_res["items"][0]["year"] == 2019
    assert all_res["items"][0]["season"] == "Spring"
    assert all_res["items"][0]["matchedSongsCount"] == 2
    assert [th["title"] for th in all_res["items"][0]["themes"]] == ["Gurenge", "from the edge"]

    # Both LiSA (4885) and LISA (2364) appear in matchedArtists, FictionJunction does NOT
    artist_ids = [a["id"] for a in all_res["matchedArtists"]]
    assert set(artist_ids) == {4885, 2364}

    # Filter strictly by artist_id=4885 -> only Demon Slayer
    filtered = parse_anisongdb_artist_search(raw_songs, query="LiSA", artist_id=4885)
    assert [it["malId"] for it in filtered["items"]] == [38000]
    assert len(filtered["matchedArtists"]) == 2

    # Composer match when include_composer=True and filtered by composer ID
    comp_res = parse_anisongdb_artist_search(raw_songs, query="Yuki Kajiura", artist_id=500, include_composer=True)
    assert [a["id"] for a in comp_res["matchedArtists"]] == [500]
    assert [it["malId"] for it in comp_res["items"]] == [38000]


@pytest.mark.asyncio
async def test_admin_by_artist_endpoint_annotates_existing_ignored_and_covers(test_env, monkeypatch):
    import backend.routers.importers as importers_mod
    from backend.db.models import IgnoredAnime

    client = test_env["client"]
    sf = test_env["session_factory"]
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    async with sf() as s:
        existing_anime = Anime(
            mal_id=38000,
            title="Demon Slayer: Kimetsu no Yaiba",
            title_ua="Клинок, який знищує демонів",
            poster="https://cdn.hikka.io/kny.jpg",
        )
        s.add(existing_anime)
        await s.flush()
        s.add(Track(anime_id=existing_anime.id, title="Gurenge", type="OP", type_number=1))
        s.add(
            IgnoredAnime(
                mal_id=820,
                title="Legend of the Galactic Heroes",
                reason="Не підходить",
                poster="https://cdn.hikka.io/logh.jpg",
            )
        )
        await s.commit()

    async def fake_search_by_artist(query, *, partial_match=False, include_composer=False, artist_id=None):
        return {
            "query": query,
            "source": "anisongdb",
            "usedPartialFallback": False,
            "selectedArtistId": artist_id,
            "matchedArtists": [
                {"id": 4885, "name": "LiSA", "aliases": ["LiSA"], "animeCount": 3, "songCount": 3, "isExact": True}
            ],
            "items": [
                {
                    "malId": 38000,
                    "title": "Demon Slayer: Kimetsu no Yaiba",
                    "year": 2019,
                    "season": "Spring",
                    "poster": None,
                    "source": "anisongdb",
                    "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Gurenge", "artists": ["LiSA"]}],
                    "matchedSongsCount": 1,
                },
                {
                    "malId": 820,
                    "title": "Legend of the Galactic Heroes",
                    "year": 1988,
                    "season": "Fall",
                    "poster": None,
                    "source": "anisongdb",
                    "themes": [{"slug": "OP3", "type": "OP", "typeNumber": 3, "title": "SEA OF THE STARS", "artists": ["LISA"]}],
                    "matchedSongsCount": 1,
                },
                {
                    "malId": 11757,
                    "title": "Sword Art Online",
                    "year": 2012,
                    "season": "Summer",
                    "poster": None,
                    "source": "anisongdb",
                    "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "crossing field", "artists": ["LiSA"]}],
                    "matchedSongsCount": 1,
                },
            ],
        }

    cover_calls: list[list[int]] = []

    async def fake_anilist_covers(mal_ids: list[int]):
        cover_calls.append(list(mal_ids))
        return {11757: {"poster": "https://s4.anilist.co/sao.jpg", "year": 2012, "season": "Summer", "mediaType": "tv"}}

    monkeypatch.setattr(importers_mod, "search_anime_by_artist", fake_search_by_artist)
    monkeypatch.setattr(importers_mod, "fetch_anilist_covers_by_mal_ids", fake_anilist_covers)

    resp = await client.get("/api/admin/animethemes/by-artist?q=LiSA", headers=headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 3
    # Only MAL 11757 lacked a local poster, so AniList was queried strictly for [11757]
    assert cover_calls == [[11757]]

    by_mal = {it["malId"]: it for it in body["items"]}
    assert by_mal[38000]["alreadyExists"] is True
    assert by_mal[38000]["existingTracksCount"] == 1
    assert by_mal[38000]["titleUa"] == "Клинок, який знищує демонів"
    assert by_mal[38000]["poster"] == "https://cdn.hikka.io/kny.jpg"

    assert by_mal[820]["alreadyExists"] is False
    assert by_mal[820]["isIgnored"] is True
    assert by_mal[820]["ignoredReason"] == "Не підходить"
    assert by_mal[820]["poster"] == "https://cdn.hikka.io/logh.jpg"

    assert by_mal[11757]["alreadyExists"] is False
    assert by_mal[11757]["isIgnored"] is False
    assert by_mal[11757]["poster"] == "https://s4.anilist.co/sao.jpg"


@pytest.mark.asyncio
async def test_search_anime_by_artist_falls_back_to_animethemes(monkeypatch):
    import backend.services.animethemes as at_mod

    async def broken_anisongdb(*args, **kwargs):
        raise RuntimeError("AnisongDB timeout")

    async def fake_at_artist(query, *, artist_id=None, limit=10):
        return {
            "query": query,
            "source": "animethemes",
            "usedPartialFallback": False,
            "selectedArtistId": artist_id,
            "matchedArtists": [{"id": 7, "name": "YOASOBI", "aliases": ["YOASOBI"], "animeCount": 1, "songCount": 1, "isExact": True}],
            "items": [{"malId": 52034, "title": "Oshi no Ko", "themes": [], "matchedSongsCount": 0}],
        }

    monkeypatch.setattr(at_mod, "search_anisongdb_by_artist", broken_anisongdb)
    monkeypatch.setattr(at_mod, "search_animethemes_by_artist", fake_at_artist)

    res = await at_mod.search_anime_by_artist("YOASOBI")
    assert res["source"] == "animethemes"
    assert [it["malId"] for it in res["items"]] == [52034]


@pytest.mark.asyncio
async def test_import_batch_only_artist_themes_vs_full_anime_themes(test_env, monkeypatch):
    import backend.services.catalog as catalog_mod

    sf = test_env["session_factory"]

    async def fake_hikka(mal_id: int):
        return None

    async def fake_fetch_full(mal_id: int):
        return {
            "malId": mal_id,
            "title": "Sword Art Online",
            "themes": [
                {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "crossing field", "artists": ["LiSA"]},
                {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Yume Sekai", "artists": ["Haruka Tomatsu"]},
            ],
        }

    monkeypatch.setattr(catalog_mod, "fetch_hikka_anime", fake_hikka)
    monkeypatch.setattr(catalog_mod, "fetch_anime_by_mal_id", fake_fetch_full)

    # Mode 1: only artist's tracks (non-empty themes from anisongdb)
    entry_only_artist = {
        "malId": 11757,
        "title": "Sword Art Online",
        "source": "anisongdb",
        "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "crossing field", "artists": ["LiSA"]}],
    }
    async with sf() as s:
        res1 = await import_anime_from_animethemes_entry(s, entry_only_artist, enrich_hikka=False)
        await s.commit()
        assert res1["tracksAdded"] == 1

    # Mode 2: full anime themes (themes=[]) pulls the remaining ED1 as well
    entry_full = {
        "malId": 11757,
        "title": "Sword Art Online",
        "source": "anisongdb",
        "themes": [],
    }
    async with sf() as s:
        res2 = await import_anime_from_animethemes_entry(s, entry_full, enrich_hikka=False)
        await s.commit()
        assert res2["tracksAdded"] == 1
        tracks = (await s.execute(select(Track))).scalars().all()
        assert {tr.title for tr in tracks} == {"crossing field", "Yume Sekai"}


def test_merge_theme_lists_deduplicates_romanization_translations_and_preserves_missing_slots():
    from backend.services.theme_sources import merge_theme_lists

    # 1. Ranma 1/2 OVA: same-slot artist match ('Koi da! Panic' vs 'Love! Panic')
    #    + same-slot romanization variant ('Ballad' vs 'Barado')
    ranma_primary = [
        {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Koi da! Panic", "artists": ["YAWMIN"]},
        {"slug": "OP2", "type": "OP", "typeNumber": 2, "title": "Boku-tachi wa Kore kara", "artists": ["Ranma½DoCo"]},
        {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Ranma to Akane no Ballad", "artists": ["Kappei Yamaguchi", "Noriko Hidaka"]},
        {"slug": "ED2", "type": "ED", "typeNumber": 2, "title": "Kiyoku Tadashii Christmas", "artists": ["Ranma½DoCo"]},
    ]
    ranma_mal = [
        {
            "slug": "OP1",
            "type": "OP",
            "typeNumber": 1,
            "title": "Love! Panic",
            "artists": ["YAWMIN"],
            "spotify": "https://open.spotify.com/track/ranmaop1",
        },
        {"slug": "OP2", "type": "OP", "typeNumber": 2, "title": "Boku-tachi wa Kore kara", "artists": ["DoCo"]},
        {
            "slug": "ED1",
            "type": "ED",
            "typeNumber": 1,
            "title": "Ranma to Akane no Barado",
            "artists": ["Yamaguchi Kappei & Hiadaka Noriko"],
            "youtubeMusic": "https://music.youtube.com/watch?v=ranmaed1aaa",
        },
        {"slug": "ED2", "type": "ED", "typeNumber": 2, "title": "Kiyoku Tadashii Christmas", "artists": ["DoCo"]},
    ]
    ranma_merged = merge_theme_lists(ranma_primary, ranma_mal, append_missing=True)
    assert [(t["slug"], t["title"]) for t in ranma_merged] == [
        ("OP1", "Koi da! Panic"),
        ("OP2", "Boku-tachi wa Kore kara"),
        ("ED1", "Ranma to Akane no Ballad"),
        ("ED2", "Kiyoku Tadashii Christmas"),
    ]
    assert ranma_merged[0]["spotify"] == "https://open.spotify.com/track/ranmaop1"
    assert ranma_merged[2]["youtubeMusic"] == "https://music.youtube.com/watch?v=ranmaed1aaa"

    # 2. Maoujou de Oyasumi: same-slot romanization mismatch ('Syalist' vs 'Suya Rhyst')
    maoujou_merged = merge_theme_lists(
        [
            {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Kaimin! Anmin! Syalist Seikatsu", "artists": ["Inori Minase"]},
            {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Gimmme!", "artists": ["ORESAMA"]},
        ],
        [
            {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Kaimin! Anmin! Suya Rhyst Seikatsu", "artists": ["Aurora Suya Rhys Kaymin (Inori Minase)"]},
            {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Gimmme!", "artists": ["ORESAMA"]},
        ],
        append_missing=True,
    )
    assert [(t["slug"], t["title"]) for t in maoujou_merged] == [
        ("OP1", "Kaimin! Anmin! Syalist Seikatsu"),
        ("ED1", "Gimmme!"),
    ]

    # 3. Tokyo Godfathers: single 1-to-1 renamed ED slot ('No.9' by Keiichi Suzuki vs 'Ode to Joy' by Moonriders)
    tg_merged = merge_theme_lists(
        [
            {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "No.9", "artists": ["Keiichi Suzuki"], "tvAudio": "21f5r8.mp3"},
            {"slug": "OST:kiyoshikonoyoru", "type": "OST", "typeNumber": None, "title": "Kiyoshi Kono Yoru", "artists": ["Tokyo Godfathers Gasshou-dan"]},
        ],
        [
            {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Ode to Joy", "artists": ["Moonriders"], "spotify": "https://open.spotify.com/track/tgno9"},
        ],
        append_missing=True,
    )
    assert [(t["slug"], t["title"]) for t in tg_merged] == [
        ("ED1", "No.9"),
        ("OST:kiyoshikonoyoru", "Kiyoshi Kono Yoru"),
    ]
    assert tg_merged[0]["spotify"] == "https://open.spotify.com/track/tgno9"
    assert tg_merged[0]["tvAudio"] == "21f5r8.mp3"

    # 4. Regression guard (Steins;Gate): primary skipped instrumental ED2 ('Fake Verthandi'),
    #    shifting 'Another Heaven' into ED2 — must NOT collapse Fake Verthandi into Another Heaven!
    sg_merged = merge_theme_lists(
        [
            {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Toki Tsukasadoru Juuni no Meiyaku", "artists": ["Yui Sakakibara"]},
            {"slug": "ED2", "type": "ED", "typeNumber": 2, "title": "Another Heaven", "artists": ["Kanako Itou"]},
        ],
        [
            {"slug": "ED1", "type": "ED", "typeNumber": 1, "title": "Toki Tsukasadoru Juuni no Meiyaku", "artists": ["Yui Sakakibara"]},
            {"slug": "ED2", "type": "ED", "typeNumber": 2, "title": "Fake Verthandi", "artists": ["Takeshi Abo"]},
            {"slug": "ED3", "type": "ED", "typeNumber": 3, "title": "Another Heaven", "artists": ["Kanako Itou"]},
        ],
        append_missing=True,
    )
    assert [t["title"] for t in sg_merged] == [
        "Toki Tsukasadoru Juuni no Meiyaku",
        "Another Heaven",
        "Fake Verthandi",
    ]
    assert len({t["slug"] for t in sg_merged}) == 3


@pytest.mark.asyncio
async def test_artist_releases_crud_and_catalog(test_env):
    from backend.db.models import Artist

    client = test_env["client"]
    sf = test_env["session_factory"]

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    async with sf() as s:
        art = Artist(name="YOASOBI", name_normalized="yoasobi")
        s.add(art)
        await s.commit()
        artist_id = art.id

    # Create album with 2 tracks
    r_create = await client.post(
        f"/api/artists/{artist_id}/releases",
        headers=headers,
        json={
            "title": "THE BOOK",
            "releaseType": "album",
            "year": 2021,
            "cover": "https://cdn.example.com/the-book.jpg",
            "tracks": [
                {"title": "Yoru ni Kakeru", "linkYoutubeMusic": "https://music.youtube.com/watch?v=x8VYWazR5mE"},
                {"title": "Halzion", "ytmVideoId": "kzdJkT4kp-A"},
            ],
        },
    )
    assert r_create.status_code == 201
    rel = r_create.json()["item"]
    assert rel["title"] == "THE BOOK"
    assert rel["releaseType"] == "album"
    assert len(rel["tracks"]) == 2
    assert rel["tracks"][0]["animeId"] is None
    assert rel["tracks"][0]["releaseId"] == rel["id"]
    assert rel["tracks"][0]["animeTitle"] == "THE BOOK"
    assert rel["tracks"][0]["animePoster"] == "https://cdn.example.com/the-book.jpg"

    # Catalog includes releases & artist trackIds
    r_cat = await client.get("/api/catalog")
    assert r_cat.status_code == 200
    cat = r_cat.json()
    assert len(cat["releases"]) == 1
    assert cat["releases"][0]["id"] == rel["id"]
    art_cat = next(a for a in cat["artists"] if a["id"] == artist_id)
    assert len(art_cat["trackIds"]) == 2

    # Update release + add 3rd track
    r_upd = await client.put(
        f"/api/releases/{rel['id']}",
        headers=headers,
        json={"title": "THE BOOK (Deluxe)", "releaseType": "album", "year": 2022},
    )
    assert r_upd.status_code == 200
    assert r_upd.json()["item"]["title"] == "THE BOOK (Deluxe)"

    r_add_tr = await client.post(
        f"/api/releases/{rel['id']}/tracks",
        headers=headers,
        json={"title": "Gunjou", "ytmVideoId": "Y4nEEZwckuU"},
    )
    assert r_add_tr.status_code == 201
    assert r_add_tr.json()["item"]["trackNumber"] == 3

    # Delete release
    r_del = await client.delete(f"/api/releases/{rel['id']}", headers=headers)
    assert r_del.status_code == 200
    r_cat2 = await client.get("/api/catalog")
    assert r_cat2.json()["releases"] == []


@pytest.mark.asyncio
async def test_ost_overview_persistent_disk_cache_and_reindex(test_env, monkeypatch):
    import backend.routers.importers as importers_mod
    from backend.services.ost_index import ost_overview_cache

    client = test_env["client"]
    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    raw_calls = 0
    enrich_calls: list[list[int]] = []

    async def fake_fetch_hikka_raw_page(**kwargs):
        nonlocal raw_calls
        raw_calls += 1
        items = [
            {
                "mal_id": 29795,
                "slug": "soba-flower-no-ost",
                "title_en": "The Soba Flower of Mt. Oni",
                "media_type": "movie",
                "year": 1979,
                "score": 5.7,
                "scored_by": 120,
            },
            {
                "mal_id": 16498,
                "slug": "shingeki-no-kyojin",
                "title_en": "Attack on Titan",
                "title_ua": "Атака титанів",
                "media_type": "tv",
                "year": 2013,
                "season": "spring",
                "status": "finished",
                "episodes_total": 25,
                "score": 8.54,
                "studios": [{"name": "Wit Studio"}],
                "genres": [{"name_ua": "Екшн", "name_en": "Action"}],
            },
        ]
        return {"items": items, "page": 1, "total": len(items), "totalPages": 1}

    async def fake_enrich_hikka_raw_items(raw_list):
        enrich_calls.append([int(r["mal_id"]) for r in raw_list])
        out = []
        for r in raw_list:
            if r["mal_id"] == 29795:
                out.append(
                    {
                        "animethemesId": None,
                        "malId": 29795,
                        "hikkaSlug": "soba-flower-no-ost",
                        "title": "The Soba Flower of Mt. Oni",
                        "displayTitle": "The Soba Flower of Mt. Oni",
                        "year": 1979,
                        "mediaType": "movie",
                        "themes": [],
                        "themesCount": 0,
                        "opCount": 0,
                        "edCount": 0,
                        "ostCount": 0,
                        "source": "anisongdb_fast",
                    }
                )
            else:
                out.append(
                    {
                        "animethemesId": None,
                        "malId": 16498,
                        "hikkaSlug": "shingeki-no-kyojin",
                        "title": "Attack on Titan",
                        "titleUa": "Атака титанів",
                        "displayTitle": "Атака титанів",
                        "year": 2013,
                        "season": "Spring",
                        "mediaType": "tv",
                        "animeStatus": "finished",
                        "episodes": 25,
                        "score": 8.54,
                        "studio": "Wit Studio",
                        "genres": ["Екшн"],
                        "hasFranchise": True,
                        "themes": [
                            {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Guren no Yumiya", "artists": ["Linked Horizon"]}
                        ],
                        "themesCount": 1,
                        "opCount": 1,
                        "edCount": 0,
                        "ostCount": 0,
                        "source": "hikka+anisongdb",
                    }
                )
        return out

    monkeypatch.setattr(importers_mod, "fetch_hikka_raw_page", fake_fetch_hikka_raw_page)
    monkeypatch.setattr(importers_mod, "enrich_hikka_raw_items", fake_enrich_hikka_raw_items)

    # 1. Cold run: fetches raw list + enriches both items, filtering out 0-OST 29795
    r1 = await client.get("/api/admin/ost-overview?status=not_added")
    assert r1.status_code == 200
    d1 = r1.json()
    assert [it["malId"] for it in d1["items"]] == [16498]
    assert raw_calls == 1
    assert enrich_calls == [[29795, 16498]]
    assert d1["indexStatus"]["totalChecked"] == 2
    assert d1["indexStatus"]["withOst"] == 1
    assert d1["indexStatus"]["withoutOst"] == 1

    # Flush persistent cache to disk and simulate full server restart
    await ost_overview_cache.flush()
    assert ost_overview_cache.cache_path().exists()
    ost_overview_cache._loaded_path = None
    ost_overview_cache.themes.clear()
    ost_overview_cache.indexes.clear()
    importers_mod._overview_indexes.clear()

    # 2. Warm run after simulated restart: zero raw list calls and zero enrichment calls!
    r2 = await client.get("/api/admin/ost-overview?status=not_added")
    assert r2.status_code == 200
    d2 = r2.json()
    assert [it["malId"] for it in d2["items"]] == [16498]
    assert d2["items"][0]["studio"] == "Wit Studio"
    assert d2["items"][0]["episodes"] == 25
    assert raw_calls == 1
    assert len(enrich_calls) == 1

    # Lightweight index-status endpoint works without touching upstream
    r_st = await client.get("/api/admin/ost-overview/index-status")
    assert r_st.status_code == 200
    assert r_st.json()["withOst"] == 1
    assert r_st.json()["withoutOst"] == 1

    # 3. Partial reindex clears browse index (re-fetching raw list) while keeping old 1979 0-OST cached!
    r_re = await client.post("/api/admin/ost-overview/reindex", headers=headers)
    assert r_re.status_code == 200
    assert r_re.json()["ok"] is True

    r3 = await client.get("/api/admin/ost-overview?status=not_added")
    assert r3.status_code == 200
    assert raw_calls == 2
    assert len(enrich_calls) == 1  # both 1979 and 2013 titles remained in persistent OST cache!

    # 4. Full reindex clears theme cache as well
    r_full = await client.post("/api/admin/ost-overview/reindex?full=true", headers=headers)
    assert r_full.status_code == 200
    assert r_full.json()["clearedThemes"] == 2


@pytest.mark.asyncio
async def test_import_entry_inline_metadata_skips_redundant_enrichment(test_env, monkeypatch):
    import backend.services.catalog as catalog_mod

    enrich_called = 0

    async def fail_if_called(*args, **kwargs):
        nonlocal enrich_called
        enrich_called += 1
        return False

    monkeypatch.setattr(catalog_mod, "enrich_anime_metadata", fail_if_called)

    sf = test_env["session_factory"]
    async with sf() as s:
        res = await import_anime_from_animethemes_entry(
            s,
            {
                "malId": 16498,
                "hikkaSlug": "shingeki-no-kyojin",
                "title": "Attack on Titan",
                "titleJa": "Shingeki no Kyojin",
                "titleUa": "Атака титанів",
                "poster": "https://cdn.hikka.io/aot.jpg",
                "year": 2013,
                "season": "Spring",
                "mediaType": "tv",
                "animeStatus": "finished",
                "episodes": 25,
                "score": 8.54,
                "studio": "Wit Studio",
                "genres": ["Екшн", "Драма"],
                "hasFranchise": True,
                "source": "hikka+anisongdb",
                "themes": [
                    {"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Guren no Yumiya", "artists": ["Linked Horizon"]}
                ],
            },
            enrich_hikka=False,
        )
        await s.commit()
        anime = await s.get(Anime, res["animeId"])
        assert anime is not None
        assert anime.year == 2013
        assert anime.season == "spring"
        assert anime.media_type == "tv"
        assert anime.status == "finished"
        assert anime.episodes == 25
        assert anime.score == 8.54
        assert anime.studio == "Wit Studio"
        assert anime.has_franchise is True
        assert enrich_called == 0


@pytest.mark.asyncio
async def test_ost_overview_excludes_queued_import_job_items(test_env, monkeypatch):
    import json
    import backend.routers.importers as importers_mod
    from backend.db.models import ImportJob

    client = test_env["client"]
    sf = test_env["session_factory"]

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200

    items = [
        {
            "malId": 1001,
            "hikkaSlug": "alpha-one",
            "title": "Alpha One",
            "titleUa": "Альфа 1",
            "mediaType": "tv",
            "year": 2020,
            "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Song A", "artists": ["Art A"]}],
        },
        {
            "malId": 1002,
            "hikkaSlug": "beta-two",
            "title": "Beta Two",
            "titleUa": "Бета 2",
            "mediaType": "tv",
            "year": 2021,
            "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Song B", "artists": ["Art B"]}],
        },
        {
            "malId": 1003,
            "hikkaSlug": "gamma-three",
            "title": "Gamma Three",
            "titleUa": "Гамма 3",
            "mediaType": "tv",
            "year": 2022,
            "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Song C", "artists": ["Art C"]}],
        },
    ]

    async def fake_fetch_hikka_raw_page(**kwargs):
        return {
            "items": [
                {
                    "mal_id": it["malId"],
                    "slug": it["hikkaSlug"],
                    "title_en": it["title"],
                    "title_ua": it["titleUa"],
                    "media_type": it["mediaType"],
                    "year": it["year"],
                }
                for it in items
            ],
            "page": 1,
            "total": len(items),
            "totalPages": 1,
        }

    async def fake_enrich_hikka_raw_items(raw_list):
        by_mal = {it["malId"]: it for it in items}
        return [
            {
                "animethemesId": None,
                "malId": r["mal_id"],
                "hikkaSlug": r["slug"],
                "title": r["title_en"],
                "titleUa": r["title_ua"],
                "displayTitle": r["title_ua"],
                "year": r["year"],
                "mediaType": r["media_type"],
                "themes": by_mal[r["mal_id"]]["themes"],
                "themesCount": len(by_mal[r["mal_id"]]["themes"]),
                "opCount": 1,
                "edCount": 0,
                "ostCount": 0,
                "source": "hikka",
            }
            for r in raw_list
        ]

    monkeypatch.setattr(importers_mod, "fetch_hikka_raw_page", fake_fetch_hikka_raw_page)
    monkeypatch.setattr(importers_mod, "enrich_hikka_raw_items", fake_enrich_hikka_raw_items)

    # 1. Seed a queued job containing 1001 and 1002
    async with sf() as s:
        job = ImportJob(
            kind="themes",
            state="queued",
            payload=json.dumps({"items": [{"malId": 1001, "hikkaSlug": "alpha-one", "title": "Alpha One"}, {"malId": 1002, "hikkaSlug": "beta-two", "title": "Beta Two"}], "enrich": False}),
            progress="[]",
        )
        s.add(job)
        await s.commit()
        job_id = job.id

    # `not_added` immediately excludes queued 1001 and 1002, returning 1003
    r_na = await client.get("/api/admin/ost-overview?status=not_added")
    assert r_na.status_code == 200
    assert [it["malId"] for it in r_na.json()["items"]] == [1003]

    # `all` marks queued items as `importing`
    r_all = await client.get("/api/admin/ost-overview?status=all")
    assert r_all.status_code == 200
    statuses = {it["malId"]: it["status"] for it in r_all.json()["items"]}
    assert statuses == {1001: "importing", 1002: "importing", 1003: "not_added"}

    # 2. When 1001 already finished with an error and 1002 is still pending, 1001 returns to `not_added`
    async with sf() as s:
        j = await s.get(ImportJob, job_id)
        j.state = "running"
        j.progress = json.dumps([{"error": "boom", "title": "Alpha One"}])
        await s.commit()

    r_run = await client.get("/api/admin/ost-overview?status=not_added")
    assert r_run.status_code == 200
    assert [it["malId"] for it in r_run.json()["items"]] == [1001, 1003]

    # 3. After cancellation, all items return to `not_added`
    async with sf() as s:
        j = await s.get(ImportJob, job_id)
        j.state = "cancelled"
        await s.commit()

    r_can = await client.get("/api/admin/ost-overview?status=not_added")
    assert r_can.status_code == 200
    assert [it["malId"] for it in r_can.json()["items"]] == [1001, 1002, 1003]


@pytest.mark.asyncio
async def test_schedule_prefetch_lites_warms_details_for_known_ost_items(test_env, monkeypatch):
    import asyncio
    import backend.routers.importers as importers_mod
    from backend.services.ost_index import ost_overview_cache

    ost_overview_cache.ensure_loaded()
    ost_overview_cache.themes.clear()
    ost_overview_cache.put_enriched_item(
        {
            "malId": 55501,
            "hikkaSlug": "warm-me-slug",
            "title": "Warm Me",
            "year": 2015,
            "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Opening", "artists": ["Band"]}],
            "themesCount": 1,
            "source": "hikka+anisongdb",
        },
        detail_checked=False,
    )
    assert ost_overview_cache.get_theme_entry("warm-me-slug", 55501)["detailChecked"] is False

    called_require_detail: list[bool] = []

    async def fake_enrich_cached(batch_lites, *, fast_ost_filter=False, require_detail=False, client=None):
        called_require_detail.append(require_detail)
        for lt in batch_lites:
            ost_overview_cache.put_enriched_item(
                {
                    "malId": lt["malId"],
                    "hikkaSlug": lt["hikkaSlug"],
                    "title": lt["title"],
                    "year": 2015,
                    "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Opening", "artists": ["Band"]}],
                    "themesCount": 1,
                    "hasFranchise": True,
                    "source": "hikka+anisongdb",
                },
                detail_checked=require_detail,
            )
        return []

    monkeypatch.setattr(importers_mod, "_enrich_lites_cached", fake_enrich_cached)

    lite = {"malId": 55501, "hikkaSlug": "warm-me-slug", "title": "Warm Me", "mediaType": "tv", "hasOst": True, "raw": {}}
    importers_mod._schedule_prefetch_lites([lite], page_size=24)

    for task in list(importers_mod._prefetch_tasks):
        await asyncio.wait_for(task, timeout=5.0)

    assert called_require_detail == [True]
    assert ost_overview_cache.get_theme_entry("warm-me-slug", 55501)["detailChecked"] is True


@pytest.mark.asyncio
async def test_ost_overview_import_bulk_limit_and_all(test_env, monkeypatch):
    import backend.routers.importers as importers_mod
    from backend.services import import_jobs
    from backend.services.ost_index import ost_overview_cache

    client = test_env["client"]
    sf = test_env["session_factory"]
    radio = test_env["radio"]

    login = await client.post("/api/auth/login", json={"password": "secret123"})
    assert login.status_code == 200
    headers = {"X-CSRF-Token": login.json()["csrfToken"]}

    # Seed 1 already-added anime (should be skipped)
    async with sf() as s:
        await import_anime_from_animethemes_entry(
            s,
            {
                "malId": 2001,
                "hikkaSlug": "already-added",
                "title": "Already Added",
                "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": "Old Song", "artists": ["Old"]}],
            },
            enrich_hikka=False,
        )
        await s.commit()

    raw_items = [
        {"mal_id": 2001, "slug": "already-added", "title_en": "Already Added", "media_type": "tv", "year": 2015},
        {"mal_id": 2002, "slug": "empty-no-ost", "title_en": "Empty No OST", "media_type": "movie", "year": 1990},
        {"mal_id": 2003, "slug": "bulk-one", "title_en": "Bulk One", "title_ua": "Масовий 1", "media_type": "tv", "year": 2016},
        {"mal_id": 2004, "slug": "bulk-two", "title_en": "Bulk Two", "title_ua": "Масовий 2", "media_type": "tv", "year": 2017},
        {"mal_id": 2005, "slug": "bulk-three", "title_en": "Bulk Three", "title_ua": "Масовий 3", "media_type": "tv", "year": 2018},
    ]

    async def fake_fetch_hikka_raw_page(**kwargs):
        return {"items": raw_items, "page": 1, "total": len(raw_items), "totalPages": 1}

    monkeypatch.setattr(importers_mod, "fetch_hikka_raw_page", fake_fetch_hikka_raw_page)

    ost_overview_cache.ensure_loaded()
    ost_overview_cache.themes.clear()
    ost_overview_cache.put_enriched_item(
        {"malId": 2002, "hikkaSlug": "empty-no-ost", "title": "Empty No OST", "year": 1990, "themes": [], "themesCount": 0, "source": "anisongdb_fast"},
        detail_checked=True,
    )
    for mid, slug, title in [(2003, "bulk-one", "Bulk One"), (2004, "bulk-two", "Bulk Two"), (2005, "bulk-three", "Bulk Three")]:
        ost_overview_cache.put_enriched_item(
            {
                "malId": mid,
                "hikkaSlug": slug,
                "title": title,
                "year": 2016,
                "themes": [{"slug": "OP1", "type": "OP", "typeNumber": 1, "title": f"Song {mid}", "artists": ["Artist"]}],
                "themesCount": 1,
                "source": "hikka+anisongdb",
            },
            detail_checked=True,
        )

    # 1. Enqueue limit=2 -> picks 2003 & 2004 (skips added 2001 & 0-OST 2002)
    r_bulk1 = await client.post("/api/admin/ost-overview/import-bulk", headers=headers, json={"limit": 2})
    assert r_bulk1.status_code == 202, r_bulk1.text
    j1 = r_bulk1.json()
    assert j1["total"] == 2
    assert j1["done"] == 0

    # `not_added` immediately excludes queued 2003 & 2004, showing only 2005
    r_na = await client.get("/api/admin/ost-overview?status=not_added")
    assert r_na.status_code == 200
    assert [it["malId"] for it in r_na.json()["items"]] == [2005]

    # Process both items and verify incremental delta offset=1
    while await import_jobs.process_one(sf, radio):
        pass
    r_delta = await client.get(f"/api/admin/imports/{j1['id']}?offset=1")
    assert r_delta.status_code == 200
    delta_data = r_delta.json()
    assert delta_data["done"] == 2
    assert delta_data["resultsOffset"] == 1
    assert len(delta_data["results"]) == 1
    assert delta_data["results"][0]["result"]["malId"] == 2004

    # 2. Enqueue all remaining (limit=null) -> picks only 2005
    r_bulk2 = await client.post("/api/admin/ost-overview/import-bulk", headers=headers, json={"limit": None})
    assert r_bulk2.status_code == 202, r_bulk2.text
    assert r_bulk2.json()["total"] == 1

    # 3. Calling again while 2005 is queued returns 409 (nothing left)
    r_empty = await client.post("/api/admin/ost-overview/import-bulk", headers=headers, json={"limit": None})
    assert r_empty.status_code == 409









