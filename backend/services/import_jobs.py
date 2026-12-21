"""Durable, single-worker MAL and AnimeThemes imports with per-title commits."""
import asyncio
import json
import logging

from fastapi import HTTPException
from sqlalchemy import select, update

from backend.db.models import ImportJob
from backend.services.catalog import import_anime_from_animethemes_entry, import_mal_id_full

logger = logging.getLogger(__name__)
_active_import = False


def is_import_active() -> bool:
    return _active_import


def describe(job, details=False):
    entries = json.loads(job.payload)["items"]
    rows = json.loads(job.progress)
    errors = [r for r in rows if "error" in r]
    info = dict(id=job.id, kind=job.kind, state=job.state, total=len(entries), done=len(rows),
                failed=len(errors), createdAt=job.created_at.isoformat())
    if details:
        info.update(results=rows, imported=[r["result"] for r in rows if "result" in r], errors=errors)
    return info


async def enqueue(session, kind, payload):
    job = ImportJob(kind=kind, payload=json.dumps(payload, ensure_ascii=False))
    session.add(job)
    await session.commit()
    return describe(job)


async def process_one(factory, radio):
    global _active_import
    async with factory() as session:
        job = await session.scalar(select(ImportJob).where(ImportJob.state.in_(("running", "queued")))
                                   .order_by(ImportJob.created_at).limit(1))
        if not job:
            _active_import = False
            return False
        _active_import = True
        jid = job.id
        kind = job.kind
        data = json.loads(job.payload)
        rows = json.loads(job.progress)
        item = data["items"][len(rows)]
        job.state = "running"
        await session.commit()

    async with factory() as session:
        try:
            if kind == "mal":
                result = await import_mal_id_full(session, item, import_themes=data["enrich"])
            else:
                need_enrich = bool(data["enrich"]) and not (isinstance(item, dict) and item.get("hikkaSlug"))
                result = await import_anime_from_animethemes_entry(session, item, enrich_hikka=need_enrich)
            await session.flush()
            row = {"result": result}
        except Exception as exc:
            await session.rollback()
            logger.warning("Import %s item %s failed: %s", jid, len(rows), exc)
            row = {"error": str(exc.detail if isinstance(exc, HTTPException) else exc)[:400],
                   "title": str(item if kind == "mal" else item.get("title", "?"))}
        rows.append(row)
        finished = len(rows) == len(data["items"])
        # Commit both catalog changes and cursor, or neither if paused/cancelled.
        saved = await session.execute(update(ImportJob).where(ImportJob.id == jid, ImportJob.state == "running")
            .values(progress=json.dumps(rows, ensure_ascii=False, default=str),
                    state="done" if finished else "running"))
        if not saved.rowcount:
            await session.rollback()
            return True
        await session.commit()
    if "result" in row:
        radio.invalidate_catalog()
    if finished or len(rows) % 10 == 0:
        await radio.on_catalog_changed(f"Import {jid} ({len(rows)})")
    return True


async def worker(factory, radio):
    global _active_import
    while True:
        try:
            busy = await process_one(factory, radio)
            _active_import = busy
            await asyncio.sleep(0.02 if busy else 1)
        except Exception:
            _active_import = False
            logger.exception("Background import worker failed")
            await asyncio.sleep(5)
