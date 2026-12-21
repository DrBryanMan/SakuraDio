"""Process-local circuit breakers and shared in-flight lookups."""
from __future__ import annotations

import asyncio
import time
from collections import deque

import httpx


class Circuit:
    def __init__(self, threshold=4, delay=30):
        self.threshold = threshold
        self.delay = delay
        self.until = 0.0
        self.probing = False
        self.errors = 0
        self.samples = deque(maxlen=100)
        self.last = None

    def enter(self):
        if self.probing or time.monotonic() < self.until:
            return False
        self.probing = bool(self.until)
        return True

    def finish(self, ok, elapsed):
        self.probing = False
        self.samples.append((ok, elapsed))
        self.last = time.time()
        self.errors = 0 if ok else self.errors + 1
        if ok:
            self.until = 0
        elif self.errors >= self.threshold:
            self.until = time.monotonic() + self.delay

    def status(self):
        n = len(self.samples)
        return dict(state="open" if self.until > time.monotonic() else
                    "probe" if self.until else "unknown" if not n else "degraded" if self.errors else "ok",
                    samples=n, failed=sum(not ok for ok, _ in self.samples),
                    ms=round(sum(t for _, t in self.samples) * 1000 / max(n, 1)),
                    lastCheck=self.last)


circuits = {k: Circuit() for k in ("YTM", "Hikka", "AnimeThemes", "AniList", "AniSongDB", "MyAnimeList")}
_pending = {}


async def shared(key, factory):
    key = (asyncio.get_running_loop(), key)
    if key not in _pending:
        task = _pending[key] = asyncio.create_task(factory())

        def done(t):
            _pending.pop(key, None)
            if not t.cancelled():
                t.exception()

        task.add_done_callback(done)
    return await asyncio.shield(_pending[key])


async def protected(name, factory, *, is_ok=bool):
    breaker = circuits[name]
    if not breaker.enter():
        raise httpx.ConnectError(f"{name} temporarily unavailable")
    start = time.monotonic()
    ok = False
    try:
        response = await factory()
        ok = is_ok(response)
        return response
    except asyncio.CancelledError:
        breaker.probing = False
        start = None
        raise
    finally:
        if start is not None:
            breaker.finish(ok, time.monotonic() - start)


async def guarded_http(name, method, url, *args, **kwargs):
    if "anilist.co" in str(url):
        name = "AniList"
    return await protected(name, lambda: method(url, *args, **kwargs),
                           is_ok=lambda r: r.status_code < 500 and r.status_code != 429)


def resident_mb():
    """Current process working set on Windows and Linux without optional packages."""
    import os
    from pathlib import Path

    try:
        if os.name == "nt":
            import ctypes as ct

            class Counters(ct.Structure):
                _fields_ = [("size", ct.c_uint32), ("faults", ct.c_uint32),
                            ("peak", ct.c_size_t), ("working", ct.c_size_t),
                            ("other", ct.c_size_t * 6)]

            data = Counters()
            data.size = ct.sizeof(data)
            if ct.windll.psapi.GetProcessMemoryInfo(ct.c_void_p(-1), ct.byref(data), data.size):
                return round(data.working / 1048576, 1)
        else:
            for line in Path("/proc/self/status").read_text().splitlines():
                if line.startswith("VmRSS:"):
                    return round(int(line.split()[1]) / 1024, 1)
    except (OSError, ValueError, AttributeError):
        pass
    return None
