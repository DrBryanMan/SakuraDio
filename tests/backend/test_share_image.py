"""Tests for the CORS-safe profile Share Card image proxy."""

from __future__ import annotations

import pytest
from httpx import ASGITransport, AsyncClient

from backend.db.models import User
from backend.routers import users as users_router


class _FakeStreamResp:
    def __init__(self, status_code=200, headers=None, body=b""):
        self.status_code = status_code
        self.headers = headers or {}
        self._body = body

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def aiter_bytes(self, chunk_size=65536):
        if self._body:
            yield self._body


class _FakeHttpClient:
    def __init__(self, resp):
        self._resp = resp

    def stream(self, method, url, follow_redirects=False):
        return self._resp


@pytest.mark.asyncio
async def test_share_image_proxy_validation_and_success(test_env, monkeypatch):
    app = test_env["app"]
    sf = test_env["session_factory"]

    async with sf() as s:
        s.add(
            User(
                username="Shiro4ka",
                username_normalized="shiro4ka",
                avatar="https://cdn.example.com/avatar.jpg",
                cover="http://127.0.0.1:8080/internal.png",
            )
        )
        s.add(User(username="NoPic", username_normalized="nopic", avatar=None))
        await s.commit()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Missing user / missing avatar -> 404
        assert (await client.get("/api/users/MissingUser/share-image?kind=avatar")).status_code == 404
        assert (await client.get("/api/users/NoPic/share-image?kind=avatar")).status_code == 404

        # Private/loopback IP rejected (SSRF protection)
        r_ssrf = await client.get("/api/users/Shiro4ka/share-image?kind=cover")
        assert r_ssrf.status_code == 400

        # Non-image upstream content-type rejected
        monkeypatch.setattr(users_router, "_assert_safe_public_image_url", lambda url: url)
        monkeypatch.setattr(
            users_router,
            "_get_shared_media_client",
            lambda: _FakeHttpClient(_FakeStreamResp(200, {"content-type": "text/html"}, b"<html></html>")),
        )
        assert (await client.get("/api/users/Shiro4ka/share-image?kind=avatar")).status_code == 415

        # Valid image returned with cache + nosniff headers
        monkeypatch.setattr(
            users_router,
            "_get_shared_media_client",
            lambda: _FakeHttpClient(_FakeStreamResp(200, {"content-type": "image/jpeg"}, b"\xff\xd8\xff\xe0")),
        )
        r_ok = await client.get("/api/users/Shiro4ka/share-image?kind=avatar")
        assert r_ok.status_code == 200
        assert r_ok.headers["content-type"].startswith("image/jpeg")
        assert r_ok.headers["x-content-type-options"] == "nosniff"
        assert r_ok.content == b"\xff\xd8\xff\xe0"
