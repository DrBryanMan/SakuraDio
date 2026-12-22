"""Durable, single-worker MAL and AnimeThemes imports with per-title commits."""
import asyncio
import json
import logging
import time

from fastapi import HTTPException
from sqlalchemy import select, update

from backend.db.models import ImportJob
import backend.services.catalog as catalog_svc
from backend.services.catalog import import_anime_from_animethemes_entry, import_mal_id_full

logger = logging.getLogger(__name__)
_active_import = False
_PREWARM_WINDOW = 6
_prewarmed_entries: dict[tuple[str, int], dict] = {}
_job_cache: dict[str, dict] = {}
_PROGRESS_FLUSH_INTERVAL_SEC = 1.5


def is_import_active() -> bool:
    return _active_import


def get_cached_job(jid: str) -> dict | None:
    return _job_cache.get(jid)


def invalidate_job_cache(jid: str) -> None:
    _job_cache.pop(jid, None)
    for k in [k for k in _prewarmed_entries if k[0] == jid]:
        _prewarmed_entries.pop(k, None)


async def flush_job_progress(session, jid: str) -> None:
    cache = _job_cache.get(jid)
    if not cache or cache["dirty"] <= 0:
        return
    await session.execute(
        update(ImportJob)
        .where(ImportJob.id == jid)
        .values(progress=json.dumps(cache["rows"], ensure_ascii=False, default=str))
    )
    cache["dirty"] = 0
    cache["last_flush"] = time.monotonic()


async def _prewarm_entry_batch(jid: str, start_idx: int, items: list, enrich_flag: bool) -> None:
    """Concurrently pre-fetch external themes/metadata for up to 6 upcoming batch items outside DB transactions."""
    sem = asyncio.Semaphore(_PREWARM_WINDOW)

    async def _one(offset: int, raw_item: object) -> None:
        idx = start_idx + offset
        if (jid, idx) in _prewarmed_entries or not isinstance(raw_item, dict):
            return
        entry = dict(raw_item)
        mal_id = entry.get("malId")
        need_themes = mal_id is not None and (
            not (entry.get("themes") or []) or str(entry.get("source") or "").strip().lower() == "hikka"
        )
        has_full_inline_meta = bool(
            entry.get("genres")
            and entry.get("year") is not None
            and entry.get("studio")
            and entry.get("episodes") is not None
        )
        async with sem:
            tasks = []
            if need_themes:
                tasks.append(("themes", catalog_svc.fetch_anime_by_mal_id(int(mal_id))))
            if not has_full_inline_meta:
                tasks.append(
                    (
                        "meta",
                        catalog_svc.fetch_anime_external_metadata(
                            title=entry.get("title"),
                            title_ua=entry.get("titleUa"),
                            mal_id=int(mal_id) if mal_id is not None else None,
                            hikka_slug=entry.get("hikkaSlug"),
                        ),
                    )
                )
            if tasks:
                results = await asyncio.gather(*(t[1] for t in tasks), return_exceptions=True)
                for (tag, _), val in zip(tasks, results):
                    if isinstance(val, Exception):
                        entry["_prefetchedThemes" if tag == "themes" else "_prefetchedMeta"] = None
                    elif tag == "themes":
                        entry["_prefetchedThemes"] = val
                    else:
                        entry["_prefetchedMeta"] = val
            else:
                entry["_prefetchedMeta"] = None
        _prewarmed_entries[(jid, idx)] = entry

    slice_items = items[start_idx : start_idx + _PREWARM_WINDOW]
    await asyncio.gather(*(_one(i, it) for i, it in enumerate(slice_items)))


def describe(job, details=False, *, offset: int = 0):
    cache = _job_cache.get(job.id) if job.state in ("queued", "running") else None
    if cache is not None:
        total = cache["total"]
        rows = cache["rows"]
    else:
        entries = json.loads(job.payload)["items"]
        total = len(entries)
        rows = json.loads(job.progress)
    failed = sum(1 for r in rows if "error" in r)
    info = dict(id=job.id, kind=job.kind, state=job.state, total=total, done=len(rows),
                failed=failed, createdAt=job.created_at.isoformat())
    if details:
        safe_offset = max(0, int(offset or 0))
        if safe_offset > 0:
            info.update(results=rows[safe_offset:], resultsOffset=safe_offset)
        else:
            info.update(
                results=rows,
                resultsOffset=0,
                imported=[r["result"] for r in rows if "result" in r],
                errors=[r for r in rows if "error" in r],
            )
    return info


async def enqueue(session, kind, payload):
    job = ImportJob(kind=kind, payload=json.dumps(payload, ensure_ascii=False))
    session.add(job)
    await session.commit()
    return describe(job)


async def process_one(factory, radio):
    global _active_import
    async with factory() as session:
        meta = (
            await session.execute(
                select(ImportJob.id, ImportJob.kind, ImportJob.state)
                .where(ImportJob.state.in_(("running", "queued")))
                .order_by(ImportJob.created_at)
                .limit(1)
            )
        ).first()
        if not meta:
            _active_import = False
            return False
        _active_import = True
        jid, kind, job_state = meta
        cache = _job_cache.get(jid)
        if cache is None:
            raw_row = (
                await session.execute(
                    select(ImportJob.payload, ImportJob.progress).where(ImportJob.id == jid)
                )
            ).first()
            if not raw_row:
                return True
            data = json.loads(raw_row[0])
            rows = json.loads(raw_row[1])
            items = data["items"]
            cache = {
                "kind": kind,
                "items": items,
                "total": len(items),
                "enrich": bool(data["enrich"]),
                "rows": rows,
                "dirty": 0,
                "last_flush": time.monotonic(),
            }
            _job_cache[jid] = cache
        items = cache["items"]
        rows = cache["rows"]
        total = cache["total"]
        enrich = cache["enrich"]
        cur_idx = len(rows)
        if cur_idx >= total:
            await session.execute(
                update(ImportJob)
                .where(ImportJob.id == jid, ImportJob.state.in_(("queued", "running")))
                .values(progress=json.dumps(rows, ensure_ascii=False, default=str), state="done")
            )
            await session.commit()
            invalidate_job_cache(jid)
            return True
        item = items[cur_idx]
        if job_state != "running":
            await session.execute(update(ImportJob).where(ImportJob.id == jid).values(state="running"))
            await session.commit()

    if kind != "mal" and (jid, cur_idx) not in _prewarmed_entries:
        await _prewarm_entry_batch(jid, cur_idx, items, enrich)
    prepared_item = _prewarmed_entries.pop((jid, cur_idx), item)

    async with factory() as session:
        try:
            if kind == "mal":
                result = await import_mal_id_full(session, prepared_item, import_themes=enrich)
            else:
                need_enrich = enrich and not (
                    isinstance(prepared_item, dict) and prepared_item.get("hikkaSlug")
                )
                result = await import_anime_from_animethemes_entry(session, prepared_item, enrich_hikka=need_enrich)
            await session.flush()
            row = {"result": result}
        except Exception as exc:
            await session.rollback()
            logger.warning("Import %s item %s failed: %s", jid, cur_idx, exc)
            row = {"error": str(exc.detail if isinstance(exc, HTTPException) else exc)[:400],
                   "title": str(item if kind == "mal" else item.get("title", "?"))}

        cur_state = await session.scalar(select(ImportJob.state).where(ImportJob.id == jid))
        if cur_state != "running":
            await session.rollback()
            invalidate_job_cache(jid)
            return True

        rows.append(row)
        cache["dirty"] += 1
        finished = len(rows) >= total
        flush_every = 1 if total <= 100 else 10
        now_mono = time.monotonic()
        should_flush = (
            finished
            or cache["dirty"] >= flush_every
            or (now_mono - cache["last_flush"]) >= _PROGRESS_FLUSH_INTERVAL_SEC
        )
        if should_flush:
            values = {"progress": json.dumps(rows, ensure_ascii=False, default=str)}
            if finished:
                values["state"] = "done"
            saved = await session.execute(
                update(ImportJob).where(ImportJob.id == jid, ImportJob.state == "running").values(**values)
            )
            if not saved.rowcount:
                await session.rollback()
                invalidate_job_cache(jid)
                return True
            cache["dirty"] = 0
            cache["last_flush"] = now_mono
        await session.commit()
        if finished:
            invalidate_job_cache(jid)
    if "result" in row:
        radio.invalidate_catalog()
    broadcast_every = 50 if total > 100 else 10
    if finished or len(rows) % broadcast_every == 0:
        await radio.on_catalog_changed(f"Import {jid} ({len(rows)})")
    return True


async def worker(factory, radio):
    global _active_import
    while True:
        try:
            busy = await process_one(factory, radio)
            _active_import = busy
            await asyncio.sleep(0.005 if busy else 1)
        except Exception:
            _active_import = False
            logger.exception("Background import worker failed")
            await asyncio.sleep(5)
