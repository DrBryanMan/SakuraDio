"""Tests for external live MP3 stream, ICY metadata, playlist files (.m3u/.pls/.xspf), /api/now-playing, and /embed."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from typing import AsyncIterator

import pytest

from backend.config import settings
from backend.services.live_stream import (
    LiveStreamHub,
    build_m3u_playlist,
    build_pls_playlist,
    build_xspf_playlist,
    encode_icy_metadata,
    format_stream_title,
    icy_metadata_stream,
    live_stream_hub,
)


def test_format_stream_title_variants():
    assert "паузі" in format_stream_title(None, paused=True).lower()
    assert "sakuradio." in format_stream_title(None, paused=False)

    cur = {
        "title": "Idol",
        "artistDisplay": "YOASOBI",
        "animeTitle": "Зіркова дитина",
    }
    assert format_stream_title(cur) == "YOASOBI - Idol (Зіркова дитина)"

    # Single quote should be replaced so ICY StreamTitle='...' stays well-formed
    cur_quote = {"title": "Don't Say Lazy", "artistDisplay": "HTT", "animeTitle": "K-On!"}
    formatted = format_stream_title(cur_quote)
    assert "'" not in formatted
    assert "HTT - Don’t Say Lazy (K-On!)" == formatted


def test_encode_icy_metadata_alignment_and_utf8():
    assert encode_icy_metadata("") == b"\x00"

    block = encode_icy_metadata("YOASOBI - Зіркова дитина")
    length_byte = block[0]
    payload = block[1:]
    assert len(payload) == length_byte * 16
    assert payload.rstrip(b"\x00").decode("utf-8") == "StreamTitle='YOASOBI - Зіркова дитина';"


@pytest.mark.asyncio
async def test_icy_metadata_stream_multiplexing():
    titles = ["Track One", "Track One", "Track Two"]
    idx = 0

    def get_title() -> str:
        nonlocal idx
        val = titles[min(idx, len(titles) - 1)]
        idx += 1
        return val

    async def fake_audio() -> AsyncIterator[bytes]:
        yield b"A" * 10
        yield b"B" * 10
        yield b"C" * 10

    out = bytearray()
    async for part in icy_metadata_stream(fake_audio(), get_title, metaint=10):
        out.extend(part)

    # First 10 bytes = audio, then ICY block for "Track One"
    assert out[:10] == b"A" * 10
    pos = 10
    first_meta_len = out[pos] * 16
    first_meta = bytes(out[pos + 1 : pos + 1 + first_meta_len]).rstrip(b"\x00").decode("utf-8")
    assert first_meta == "StreamTitle='Track One';"
    pos += 1 + first_meta_len

    # Next 10 bytes = audio, then 1 zero byte (unchanged title)
    assert out[pos : pos + 10] == b"B" * 10
    pos += 10
    assert out[pos] == 0
    pos += 1

    # Next 10 bytes = audio, then ICY block for "Track Two"
    assert out[pos : pos + 10] == b"C" * 10
    pos += 10
    second_meta_len = out[pos] * 16
    second_meta = bytes(out[pos + 1 : pos + 1 + second_meta_len]).rstrip(b"\x00").decode("utf-8")
    assert second_meta == "StreamTitle='Track Two';"


def test_playlist_builders_valid_formats():
    url = "https://sakuradio.okashi.ceo/stream.mp3"
    m3u = build_m3u_playlist(url)
    assert m3u.startswith("#EXTM3U\n")
    assert url in m3u

    pls = build_pls_playlist(url)
    assert "[playlist]" in pls
    assert f"File1={url}" in pls
    assert "NumberOfEntries=1" in pls

    xspf = build_xspf_playlist(url, site_url="https://sakuradio.okashi.ceo")
    root = ET.fromstring(xspf)
    assert root.tag.endswith("playlist")
    assert url in xspf


@pytest.mark.asyncio
async def test_playlist_and_now_playing_endpoints(test_env, monkeypatch):
    client = test_env["client"]
    radio = test_env["radio"]
    monkeypatch.setattr(settings, "public_app_url", "https://sakuradio.okashi.ceo")

    res_m3u = await client.get("/stream.m3u")
    assert res_m3u.status_code == 200
    assert "audio/x-mpegurl" in res_m3u.headers["content-type"]
    assert "sakuradio.m3u" in res_m3u.headers["content-disposition"]
    assert "https://sakuradio.okashi.ceo/stream.mp3" in res_m3u.text

    res_pls = await client.get("/stream.pls")
    assert res_pls.status_code == 200
    assert "audio/x-scpls" in res_pls.headers["content-type"]
    assert "File1=https://sakuradio.okashi.ceo/stream.mp3" in res_pls.text

    res_xspf = await client.get("/stream.xspf")
    assert res_xspf.status_code == 200
    assert "application/xspf+xml" in res_xspf.headers["content-type"]
    ET.fromstring(res_xspf.text)

    radio.current = {
        "id": "trk_1",
        "title": "Idol",
        "artistDisplay": "YOASOBI",
        "animeTitle": "Зіркова дитина",
        "startedAt": 1700000000000,
        "duration": 213.0,
        "requestedBy": "SakuraFan",
        "requestedByUserId": "secret-user-uuid",
        "playLogId": 42,
        "meterId": "m_99",
        "streamRevision": 123,
    }
    res_np = await client.get("/api/now-playing")
    assert res_np.status_code == 200
    data = res_np.json()
    assert data["current"]["title"] == "Idol"
    assert data["current"]["requestedBy"] == "SakuraFan"
    assert "requestedByUserId" not in data["current"]
    assert "playLogId" not in data["current"]
    assert "meterId" not in data["current"]
    assert "streamRevision" not in data["current"]
    assert data["stream"]["mp3Url"] == "https://sakuradio.okashi.ceo/stream.mp3"
    assert data["stream"]["m3uUrl"] == "https://sakuradio.okashi.ceo/stream.m3u"
    assert data["stream"]["bitrate"] == settings.live_stream_bitrate


@pytest.mark.asyncio
async def test_embed_page_is_frameable(test_env):
    client = test_env["client"]
    res = await client.get("/embed")
    assert res.status_code == 200
    assert "text/html" in res.headers["content-type"]
    assert "x-frame-options" not in {k.lower() for k in res.headers.keys()}
    assert "embed.js" in res.text


@pytest.mark.asyncio
async def test_stream_mp3_guards(test_env, monkeypatch):
    client = test_env["client"]

    monkeypatch.setattr(settings, "live_stream_enabled", False)
    res_off = await client.get("/stream.mp3")
    assert res_off.status_code == 503

    monkeypatch.setattr(settings, "live_stream_enabled", True)
    monkeypatch.setattr(LiveStreamHub, "ffmpeg_available", staticmethod(lambda: False))
    res_no_ffmpeg = await client.get("/stream.mp3")
    assert res_no_ffmpeg.status_code == 503


@pytest.mark.asyncio
async def test_radio_engine_notifies_state_listener_without_ws_clients(test_env):
    radio = test_env["radio"]
    called = 0

    def on_change():
        nonlocal called
        called += 1

    radio.register_state_listener(on_change)
    await radio.broadcast_state()
    assert called == 1


def test_live_stream_hub_ignores_non_track_state_broadcasts():
    class DummyEngine:
        broadcast_paused = False
        current = {"id": "trk_1", "title": "Idol", "artistDisplay": "YOASOBI", "startedAt": 1000}

    hub = LiveStreamHub()
    eng = DummyEngine()
    hub.bind_radio_engine(eng)
    hub._active_track_key = hub._current_track_key()
    hub._track_changed.clear()

    # Same track & same startedAt (e.g., queue vote broadcast) -> should NOT interrupt decoder
    hub.notify_state_changed()
    assert not hub._track_changed.is_set()

    # Track changes -> MUST interrupt decoder
    eng.current = {"id": "trk_2", "title": "Kick Back", "artistDisplay": "Kenshi Yonezu", "startedAt": 2000}
    hub.notify_state_changed()
    assert hub._track_changed.is_set()
    assert "Kick Back" in hub.current_title

    # Pause toggles -> MUST interrupt decoder
    hub._track_changed.clear()
    eng.broadcast_paused = True
    hub.notify_state_changed()
    assert hub._track_changed.is_set()


@pytest.mark.asyncio
async def test_stream_mp3_headers_latin1_and_no_gzip(test_env, monkeypatch):
    import asyncio
    client = test_env["client"]
    monkeypatch.setattr(settings, "live_stream_enabled", True)

    q: asyncio.Queue[bytes | None] = asyncio.Queue()
    await q.put(b"\xff\xfb\x90\x00" * 512)
    await q.put(None)

    async def fake_subscribe():
        return q

    async def fake_unsubscribe(_q):
        pass

    monkeypatch.setattr(live_stream_hub, "subscribe", fake_subscribe)
    monkeypatch.setattr(live_stream_hub, "unsubscribe", fake_unsubscribe)

    res = await client.get(
        "/stream.mp3",
        headers={"Accept-Encoding": "gzip", "Icy-MetaData": "1"},
    )
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("audio/mpeg")
    assert "icy-name" in res.headers
    assert res.headers.get("icy-metaint") == "16000"
    assert res.headers.get("content-encoding") is None
    assert len(res.content) >= 2048


@pytest.mark.asyncio
async def test_stream_mp3_head_and_localhost_ipv4_normalization(test_env, monkeypatch):
    client = test_env["client"]
    monkeypatch.setattr(settings, "live_stream_enabled", True)
    monkeypatch.setattr(settings, "public_app_url", "")
    monkeypatch.setattr(settings, "callback_url", "")
    monkeypatch.setattr(settings, "host", "127.0.0.1")
    monkeypatch.setattr(LiveStreamHub, "ffmpeg_available", staticmethod(lambda: True))

    res_head = await client.head("/stream.mp3", headers={"Icy-MetaData": "1"})
    assert res_head.status_code == 200
    assert res_head.headers["content-type"].startswith("audio/mpeg")
    assert res_head.headers.get("icy-metaint") == "16000"

    res_m3u = await client.get("/stream.m3u", headers={"Host": "localhost:9050"})
    assert res_m3u.status_code == 200
    assert "http://127.0.0.1:9050/stream.mp3" in res_m3u.text
