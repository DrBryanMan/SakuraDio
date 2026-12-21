"""Aggregate confirmed live-player intervals, once per account across tabs."""
import time

from sqlalchemy import select
from sqlalchemy.dialects.sqlite import insert

from backend.db.models import ListeningTime, PlayLog


class ListeningClock:
    def __init__(self):
        self.active = {}
        self.pending = {}

    def sync(self, clients, current, now=None):
        now = time.time() if now is None else now
        for uid, (play, start, end, duration) in self.active.items():
            elapsed = max(0, round(1000 * (min(now, end) - start)))
            if elapsed:
                key = (play, uid, duration)
                self.pending[key] = self.pending.get(key, 0) + elapsed
        self.active.clear()
        if not current or not current.get("meterId"):
            return
        duration = current["duration"]
        end = current["startedAt"] / 1000 + duration
        for meta in clients:
            uid = meta.get("userId")
            until = min(end, meta.get("heardUntil", 0))
            if uid and meta.get("listening") and until > now:
                prior = self.active.get(uid)
                if not prior or until > prior[2]:
                    self.active[uid] = (current["meterId"], now, until, duration)

    async def flush(self, session):
        table = ListeningTime
        batch = self.pending.copy()
        for (play, uid, duration), delta in batch.items():
            if not await session.scalar(select(PlayLog.id).where(PlayLog.id == play)):
                continue
            threshold = min(30000, round(duration * 500))
            stmt = insert(table).values(play_id=play, user_id=uid, milliseconds=delta,
                                        qualified=delta >= threshold)
            total = table.milliseconds + delta
            await session.execute(stmt.on_conflict_do_update(
                index_elements=["play_id", "user_id"],
                set_={"milliseconds": total, "qualified": total >= threshold}))
        return batch

    def acknowledge(self, batch):
        for key, amount in batch.items():
            self.pending[key] -= amount
            if self.pending[key] == 0:
                del self.pending[key]
