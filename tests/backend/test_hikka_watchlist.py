"""Tests for Hikka OAuth token encryption, watchlist checks, auto-planning, resume prompts, and settings."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from backend.db.models import Anime, User
from backend.services.catalog import upsert_anime_track
from backend.services.hikka import HikkaAuthError
from backend.services.hikka_watchlist import evaluate_watchlist_decision
from backend.services.security import decrypt_secret_value, encrypt_secret_value


def test_secret_token_encryption_roundtrip_and_tamper_rejection():
    secret = "hikka_tok_ABC123-super-secret-value-xyz"
    c1 = encrypt_secret_value(secret)
    c2 = encrypt_secret_value(secret)
    assert c1 is not None and c2 is not None
    assert c1 != c2  # Random nonce per encryption
    assert secret not in c1
    assert decrypt_secret_value(c1) == secret
    assert decrypt_secret_value(c2) == secret

    # Tampering with MAC or payload must fail cleanly
    parts = c1.split("$")
    tampered_tag = f"{parts[0]}${parts[1]}${parts[2]}${'A' * len(parts[3])}"
    assert decrypt_secret_value(tampered_tag) is None
    assert decrypt_secret_value("invalid-token") is None
    assert decrypt_secret_value(None) is None
    assert encrypt_secret_value("") is None


def test_evaluate_watchlist_decision_matrix():
    assert evaluate_watchlist_decision("ask", None) == "prompt_plan"
    assert evaluate_watchlist_decision("ask", "completed") == "skip"
    assert evaluate_watchlist_decision("ask", "watching") == "skip"
    assert evaluate_watchlist_decision("ask", "planned") == "skip"
    assert evaluate_watchlist_decision("ask", "on_hold") == "prompt_resume"
    assert evaluate_watchlist_decision("ask", "dropped") == "prompt_resume"

    assert evaluate_watchlist_decision("always", None) == "auto_plan"
    assert evaluate_watchlist_decision("always", "completed") == "skip"
    assert evaluate_watchlist_decision("always", "watching") == "skip"
    assert evaluate_watchlist_decision("always", "planned") == "skip"
    assert evaluate_watchlist_decision("always", "on_hold") == "skip"
    assert evaluate_watchlist_decision("always", "dropped") == "skip"

    for st in (None, "completed", "watching", "planned", "on_hold", "dropped"):
        assert evaluate_watchlist_decision("never", st) == "skip"


@pytest.mark.asyncio
async def test_hikka_watchlist_favorite_flows_resume_auto_and_reauth(test_env, monkeypatch):
    app = test_env["app"]
    sf = test_env["session_factory"]

    async with sf() as s:
        anime = Anime(
            title="Sousou no Frieren",
            title_ua="Фрірен: Проводжаючи в останню путь",
            title_ja="Sousou no Frieren",
            hikka_slug="sousou-no-frieren",
            mal_id=52991,
            poster="https://cdn.hikka.io/frieren.jpg",
            year=2023,
            season="fall",
            media_type="tv",
            status="finished",
            episodes=28,
            score=9.29,
            studio="Madhouse",
        )
        s.add(anime)
        await s.flush()
        track, _ = await upsert_anime_track(
            s,
            anime_id=anime.id,
            title="Yuusha",
            primary_artist="YOASOBI",
            track_type="OP",
            type_number=1,
        )
        await s.commit()
        track_id = track.id

    future_exp = datetime.now(timezone.utc) + timedelta(days=30)

    async def fake_exchange(ref: str) -> dict:
        return {
            "reference": "hikka-user-ref-42",
            "username": "mugiwara",
            "avatar": "https://cdn.hikka.io/avatar.jpg",
            "cover": None,
            "accessToken": "hikka-live-secret-token",
            "tokenExpiresAt": future_exp,
            "tokenScopes": ["read:user-details", "read:watchlist", "update:watchlist"],
        }

    monkeypatch.setattr("backend.routers.auth.exchange_hikka_oauth_code", fake_exchange)

    mock_state = {
        "watch_entry": None,
        "auth_error": False,
        "upsert_calls": [],
    }

    async def fake_fetch_detail(slug: str, *, client=None):
        assert slug == "sousou-no-frieren"
        return {
            "malId": 52991,
            "hikkaSlug": slug,
            "hikkaUrl": f"https://hikka.io/anime/{slug}",
            "title": "Frieren: Beyond Journey's End",
            "titleEn": "Frieren: Beyond Journey's End",
            "titleJa": "Sousou no Frieren",
            "titleUa": "Фрірен: Проводжаючи в останню путь",
            "poster": "https://cdn.hikka.io/frieren.jpg",
            "score": 9.29,
            "scoredBy": 550000,
            "mediaType": "tv",
            "status": "finished",
            "episodes": 28,
            "episodesTotal": 28,
            "episodesReleased": 28,
            "year": 2023,
            "season": "fall",
            "studio": "Madhouse",
            "genres": ["Пригоди", "Драма", "Фентезі"],
            "synopsisUa": "Історія ельфійки-мага Фрірен після перемоги над Королем Демонів.",
            "synopsisEn": "After a ten-year journey...",
        }

    async def fake_fetch_watch_entry(slug: str, access_token: str, *, client=None):
        assert slug == "sousou-no-frieren"
        assert access_token == "hikka-live-secret-token"
        if mock_state["auth_error"]:
            raise HikkaAuthError("401 unauthorized")
        return mock_state["watch_entry"]

    async def fake_upsert_watch_entry(
        slug: str,
        access_token: str,
        *,
        status: str,
        existing_entry=None,
        client=None,
    ):
        assert access_token == "hikka-live-secret-token"
        if mock_state["auth_error"]:
            raise HikkaAuthError("401 unauthorized")
        mock_state["upsert_calls"].append(
            {
                "slug": slug,
                "status": status,
                "existing_entry": existing_entry,
            }
        )
        return {
            "reference": "watch-ref-1",
            "status": status,
            "episodes": (existing_entry or {}).get("episodes", 0),
            "score": (existing_entry or {}).get("score", 0),
            "rewatches": (existing_entry or {}).get("rewatches", 0),
            "note": (existing_entry or {}).get("note"),
            "startDate": (existing_entry or {}).get("startDate"),
            "endDate": (existing_entry or {}).get("endDate"),
        }

    async def fake_fetch_user_watchlist(
        username: str,
        *,
        access_token=None,
        watch_status=None,
        page=1,
        size=50,
        client=None,
    ):
        assert username == "mugiwara"
        assert access_token == "hikka-live-secret-token"
        return {
            "items": [
                {
                    "reference": "w1",
                    "status": watch_status or "planned",
                    "episodes": 0,
                    "score": 0,
                    "anime": {"hikkaSlug": "sousou-no-frieren", "titleUa": "Фрірен"},
                }
            ],
            "page": page,
            "total": 1,
            "totalPages": 1,
            "hasNext": False,
        }

    monkeypatch.setattr("backend.services.hikka_watchlist.fetch_hikka_anime_detail", fake_fetch_detail)
    monkeypatch.setattr("backend.services.hikka_watchlist.fetch_hikka_watch_entry", fake_fetch_watch_entry)
    monkeypatch.setattr("backend.services.hikka_watchlist.upsert_hikka_watch_entry", fake_upsert_watch_entry)
    monkeypatch.setattr("backend.services.hikka_watchlist.fetch_hikka_user_watchlist", fake_fetch_user_watchlist)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Login via Hikka OAuth -> encrypted token saved, never exposed in API payload
        r_ex = await client.post("/api/auth/hikka/exchange", json={"requestReference": "ref-hikka-1234"})
        assert r_ex.status_code == 200
        ex_data = r_ex.json()
        csrf = ex_data["csrfToken"]
        assert ex_data["user"]["hikkaWatchlistReady"] is True
        assert ex_data["user"]["hikkaWatchlistMode"] == "ask"
        assert "hikka_access_token_enc" not in ex_data["user"]
        assert "accessToken" not in ex_data["user"]

        async with sf() as s:
            db_user = (await s.execute(select(User).where(User.id == ex_data["user"]["id"]))).scalar_one()
            assert db_user.hikka_access_token_enc is not None
            assert "hikka-live-secret-token" not in db_user.hikka_access_token_enc
            assert decrypt_secret_value(db_user.hikka_access_token_enc) == "hikka-live-secret-token"

        # 2. Public profile must NOT leak private watchlist preferences
        r_pub = await client.get(f"/api/users/{ex_data['user']['username']}")
        assert r_pub.status_code == 200
        assert "hikkaWatchlistMode" not in r_pub.json()["user"]
        assert "hikkaWatchlistReady" not in r_pub.json()["user"]

        # 3. Not in watchlist + ask mode -> prompt_plan with full Hikka anime info
        r_chk1 = await client.post(
            f"/api/me/hikka/watchlist/on-favorite/{track_id}",
            headers={"X-CSRF-Token": csrf},
        )
        assert r_chk1.status_code == 200
        d1 = r_chk1.json()
        assert d1["action"] == "prompt_plan"
        assert d1["targetStatus"] == "planned"
        assert d1["anime"]["hikkaSlug"] == "sousou-no-frieren"
        assert d1["anime"]["synopsisUa"].startswith("Історія ельфійки-мага")
        assert d1["anime"]["genres"] == ["Пригоди", "Драма", "Фентезі"]

        # 4. Already completed -> silently skipped
        mock_state["watch_entry"] = {"status": "completed", "episodes": 28, "score": 10}
        r_chk_done = await client.post(
            f"/api/me/hikka/watchlist/on-favorite/{track_id}",
            headers={"X-CSRF-Token": csrf},
        )
        assert r_chk_done.status_code == 200
        assert r_chk_done.json()["action"] == "skip"
        assert r_chk_done.json()["watchStatus"] == "completed"

        # 5. Dropped -> prompt_resume with progress; applying status='watching' preserves episodes/score/note
        mock_state["watch_entry"] = {
            "status": "dropped",
            "episodes": 5,
            "score": 7,
            "rewatches": 1,
            "note": "Повернуся пізніше",
            "startDate": 1700000000,
            "endDate": None,
        }
        r_chk_drop = await client.post(
            f"/api/me/hikka/watchlist/on-favorite/{track_id}",
            headers={"X-CSRF-Token": csrf},
        )
        assert r_chk_drop.status_code == 200
        d_drop = r_chk_drop.json()
        assert d_drop["action"] == "prompt_resume"
        assert d_drop["targetStatus"] == "watching"
        assert d_drop["watchStatus"] == "dropped"
        assert d_drop["watchEntry"]["episodes"] == 5

        r_resume = await client.put(
            "/api/me/hikka/watchlist/anime/sousou-no-frieren",
            json={"status": "watching", "watchlistMode": "always"},
            headers={"X-CSRF-Token": csrf},
        )
        assert r_resume.status_code == 200
        assert r_resume.json()["status"] == "watching"
        assert r_resume.json()["user"]["hikkaWatchlistMode"] == "always"
        assert len(mock_state["upsert_calls"]) == 1
        assert mock_state["upsert_calls"][0]["status"] == "watching"
        assert mock_state["upsert_calls"][0]["existing_entry"]["episodes"] == 5
        assert mock_state["upsert_calls"][0]["existing_entry"]["note"] == "Повернуся пізніше"

        # 6. Always mode + not in list -> auto_added silently
        mock_state["watch_entry"] = None
        r_auto = await client.post(
            f"/api/me/hikka/watchlist/on-favorite/{track_id}",
            headers={"X-CSRF-Token": csrf},
        )
        assert r_auto.status_code == 200
        assert r_auto.json()["action"] == "auto_added"
        assert mock_state["upsert_calls"][-1]["status"] == "planned"

        # 7. Settings endpoint: switch to 'never' and verify validation + skip
        r_bad_mode = await client.put(
            "/api/me/hikka/watchlist/settings",
            json={"mode": "invalid"},
            headers={"X-CSRF-Token": csrf},
        )
        assert r_bad_mode.status_code == 400

        r_never = await client.put(
            "/api/me/hikka/watchlist/settings",
            json={"mode": "never"},
            headers={"X-CSRF-Token": csrf},
        )
        assert r_never.status_code == 200
        assert r_never.json()["user"]["hikkaWatchlistMode"] == "never"

        r_skip_never = await client.post(
            f"/api/me/hikka/watchlist/on-favorite/{track_id}",
            headers={"X-CSRF-Token": csrf},
        )
        assert r_skip_never.status_code == 200
        assert r_skip_never.json()["action"] == "skip"
        assert r_skip_never.json()["reason"] == "disabled"

        # 8. Fetch user's watchlist via GET /api/me/hikka/watchlist
        r_list = await client.get("/api/me/hikka/watchlist?watchStatus=planned&page=1&size=20")
        assert r_list.status_code == 200
        assert r_list.json()["hikkaUsername"] == "mugiwara"
        assert r_list.json()["watchlistReady"] is True
        assert len(r_list.json()["items"]) == 1

        # 9. Hikka 401/403 revokes stored token cleanly and signals needsReauth
        await client.put(
            "/api/me/hikka/watchlist/settings",
            json={"mode": "ask"},
            headers={"X-CSRF-Token": csrf},
        )
        mock_state["auth_error"] = True
        r_reauth = await client.post(
            f"/api/me/hikka/watchlist/on-favorite/{track_id}",
            headers={"X-CSRF-Token": csrf},
        )
        assert r_reauth.status_code == 200
        assert r_reauth.json()["action"] == "reauth"
        assert r_reauth.json()["needsReauth"] is True
        assert r_reauth.json()["user"]["hikkaWatchlistReady"] is False

        # Re-authorizing while signed in returns reauthorized=True and restores hikkaWatchlistReady
        r_relink = await client.post(
            "/api/auth/hikka/exchange",
            json={"requestReference": "ref-hikka-refresh"},
        )
        assert r_relink.status_code == 200
        assert r_relink.json()["reauthorized"] is True
        assert r_relink.json()["user"]["hikkaWatchlistReady"] is True


@pytest.mark.asyncio
async def test_upsert_hikka_watch_entry_preserves_progress_and_clears_end_date_on_resume():
    from backend.services.hikka import upsert_hikka_watch_entry

    captured: dict = {}

    class _FakeResp:
        status_code = 200
        text = "{}"

        def json(self):
            return {
                "reference": "w-ref",
                "status": "watching",
                "episodes": 6,
                "score": 8,
                "rewatches": 1,
                "note": "Хороший тайтл",
                "start_date": 1700000000,
                "end_date": None,
            }

    class _FakeClient:
        async def put(self, url, *, json=None, headers=None):
            captured["url"] = url
            captured["json"] = json
            captured["headers"] = headers
            return _FakeResp()

    res = await upsert_hikka_watch_entry(
        "sousou-no-frieren",
        "tok-xyz",
        status="watching",
        existing_entry={
            "episodes": 6,
            "score": 8,
            "rewatches": 1,
            "note": "Хороший тайтл",
            "startDate": 1700000000,
            "endDate": 1705000000,
        },
        client=_FakeClient(),
    )
    assert res["status"] == "watching"
    assert captured["headers"]["auth"] == "tok-xyz"
    assert captured["json"]["status"] == "watching"
    assert captured["json"]["episodes"] == 6
    assert captured["json"]["score"] == 8
    assert captured["json"]["rewatches"] == 1
    assert captured["json"]["note"] == "Хороший тайтл"
    assert captured["json"]["start_date"].startswith("2023-11-14T")
    assert "end_date" not in captured["json"]


@pytest.mark.asyncio
async def test_exchange_hikka_oauth_adopts_extended_expiration_from_token_info(monkeypatch):
    from backend.config import settings
    from backend.services.users import exchange_hikka_oauth_code

    monkeypatch.setattr(settings, "hikka_client_reference", "cli-ref")
    monkeypatch.setattr(settings, "hikka_client_secret", "cli-sec")

    now = int(datetime.now(timezone.utc).timestamp())
    initial_exp = now + 1800  # 30 minutes initial TTL from /auth/token
    extended_exp = now + 30 * 86400  # Extended TTL after /user/me

    class _Resp:
        def __init__(self, status_code: int, payload: dict):
            self.status_code = status_code
            self._payload = payload
            self.text = ""

        def json(self):
            return self._payload

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, **kwargs):
            assert url.endswith("/auth/token")
            return _Resp(200, {"secret": "tok-abc", "created": now, "expiration": initial_exp})

        async def get(self, url, **kwargs):
            if url.endswith("/user/me"):
                return _Resp(200, {"reference": "u-ref-1", "username": "Shiro4ka", "avatar": None, "cover": None})
            if url.endswith("/auth/token/info"):
                return _Resp(
                    200,
                    {
                        "reference": "t-ref-1",
                        "expiration": extended_exp,
                        "scope": ["read:user-details", "read:watchlist", "update:watchlist"],
                    },
                )
            raise AssertionError(f"Unexpected URL: {url}")

    monkeypatch.setattr("backend.services.users.httpx.AsyncClient", _FakeAsyncClient)
    profile = await exchange_hikka_oauth_code("req-ref-123")
    assert profile["accessToken"] == "tok-abc"
    assert profile["tokenExpiresAt"] is not None
    # Must adopt the post-/user/me extended expiration, not the stale 30-min initial expiration!
    assert int(profile["tokenExpiresAt"].timestamp()) == extended_exp


@pytest.mark.asyncio
async def test_refresh_expiring_hikka_tokens_extends_active_and_clears_revoked(test_env, monkeypatch):
    from backend.services.hikka_watchlist import refresh_expiring_hikka_tokens
    from backend.services.users import get_valid_hikka_watchlist_token

    sf = test_env["session_factory"]
    now = datetime.now(timezone.utc)
    new_exp = now + timedelta(days=7)

    async with sf() as s:
        u_active = User(
            username="ActiveHikka",
            username_normalized="activehikka",
            hikka_reference="href-active",
            hikka_username="ActiveHikka",
            hikka_access_token_enc=encrypt_secret_value("tok-active"),
            hikka_token_expires_at=now + timedelta(minutes=5),
            hikka_token_scopes="read:user-details,read:watchlist,update:watchlist",
        )
        u_revoked = User(
            username="RevokedHikka",
            username_normalized="revokedhikka",
            hikka_reference="href-revoked",
            hikka_username="RevokedHikka",
            hikka_access_token_enc=encrypt_secret_value("tok-revoked"),
            hikka_token_expires_at=now - timedelta(minutes=2),  # Stale cached ts should still be checked
            hikka_token_scopes="read:user-details,read:watchlist,update:watchlist",
        )
        u_fresh = User(
            username="FreshHikka",
            username_normalized="freshhikka",
            hikka_reference="href-fresh",
            hikka_username="FreshHikka",
            hikka_access_token_enc=encrypt_secret_value("tok-fresh"),
            hikka_token_expires_at=now + timedelta(days=10),
            hikka_token_scopes="read:user-details,read:watchlist,update:watchlist",
        )
        s.add_all([u_active, u_revoked, u_fresh])
        await s.commit()

        # Even with a stale cached timestamp, get_valid_hikka_watchlist_token does not falsely drop it
        assert get_valid_hikka_watchlist_token(u_revoked) == "tok-revoked"

    pinged: list[str] = []

    async def fake_keepalive(token: str, *, client=None):
        pinged.append(token)
        if token == "tok-revoked":
            raise HikkaAuthError("401 revoked")
        return {"expiresAt": new_exp, "scopes": ["read:user-details", "read:watchlist", "update:watchlist"]}

    monkeypatch.setattr("backend.services.hikka_watchlist.ping_hikka_token_keepalive", fake_keepalive)

    async with sf() as s:
        stats = await refresh_expiring_hikka_tokens(s, lead_seconds=15 * 60)
        await s.commit()

    assert stats == {"checked": 2, "refreshed": 1, "revoked": 1, "errors": 0}
    assert set(pinged) == {"tok-active", "tok-revoked"}

    async with sf() as s:
        refreshed_u = (await s.execute(select(User).where(User.hikka_reference == "href-active"))).scalar_one()
        revoked_u = (await s.execute(select(User).where(User.hikka_reference == "href-revoked"))).scalar_one()
        assert refreshed_u.hikka_token_expires_at is not None
        assert abs(refreshed_u.hikka_token_expires_at.replace(tzinfo=timezone.utc).timestamp() - new_exp.timestamp()) < 2
        assert revoked_u.hikka_access_token_enc is None
        assert revoked_u.hikka_token_expires_at is None
