"""Локальний аудит прив'язаних YTM-треків sakuradio. (метадані + опційне порівняння аудіо-хроми з tv_audio).

Запускати ТІЛЬКИ локально (не на слабому прод-сервері):
  python scripts/audit_ytm_matches.py                        # швидкий аудит метаданих + пошук кращих посилань (dry-run)
  python scripts/audit_ytm_matches.py --limit 50             # перевірити перші 50 треків
  python scripts/audit_ytm_matches.py --anime "Kuroshitsuji" # фільтр по назві аніме або треку
  python scripts/audit_ytm_matches.py --audio                # додатково звірити аудіо (потрібен ffmpeg)
  python scripts/audit_ytm_matches.py --csv report.csv       # зберегти ще й CSV-звіт
  python scripts/audit_ytm_matches.py --apply                # застосувати знайдені кращі посилання в БД
  python scripts/audit_ytm_matches.py --apply --mark-unmatched-not-found  # скинути хибні без заміни у ручну чергу
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import selectinload

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

from backend.db.database import async_session_factory
from backend.db.models import Track, TrackArtist
from backend.services.mood import resolve_ffmpeg_bin
from backend.services.ytm_audit import (
    CHROMA_SR,
    compare_chromagrams,
    compute_chromagram,
    inspect_single_track_detailed,
    track_artist_and_anime,
    ytm_verified_store,
)

__all__ = ["CHROMA_SR", "compute_chromagram", "compare_chromagrams", "audit_tracks"]


async def audit_tracks(args: argparse.Namespace) -> dict[str, Any]:
    if args.reset_verified:
        cleared = ytm_verified_store.clear()
        print(f"Очищено кеш перевірених треків: {cleared}")
    if args.audio and resolve_ffmpeg_bin() is None:
        raise RuntimeError("Для прапорця --audio потрібен встановлений ffmpeg (або задайте FFMPEG_PATH у .env).")

    async with async_session_factory() as session:
        stmt = (
            select(Track)
            .where(Track.is_banned.is_(False), Track.ytm_video_id.is_not(None))
            .options(
                selectinload(Track.anime),
                selectinload(Track.artist_links).selectinload(TrackArtist.artist),
            )
            .order_by(Track.created_at.asc())
        )
        if args.track_id:
            stmt = stmt.where(Track.id == args.track_id.strip())
        tracks = list((await session.execute(stmt)).scalars().all())

    if args.anime:
        needle = args.anime.strip().casefold()
        tracks = [
            tr
            for tr in tracks
            if needle in (tr.title or "").casefold()
            or (tr.anime and needle in f"{tr.anime.title or ''} {tr.anime.title_ua or ''}".casefold())
        ]
    skipped_verified = 0
    if not args.force:
        pending_tracks: list[Track] = []
        for tr in tracks:
            if ytm_verified_store.is_verified(
                tr.id,
                tr.ytm_video_id,
                require_audio=bool(args.audio),
                has_tv_audio=bool(tr.tv_audio),
            ):
                skipped_verified += 1
            else:
                pending_tracks.append(tr)
        tracks = pending_tracks
    if args.limit > 0:
        tracks = tracks[: args.limit]

    print(
        f"Знайдено треків для перевірки: {len(tracks)} (пропущено з кешу: {skipped_verified}, "
        f"audio={args.audio}, suggest={not args.no_suggest}, apply={args.apply}, force={args.force})"
    )
    suspicious: list[dict[str, Any]] = []
    checked = 0
    applied_replacements = 0
    marked_manual = 0
    dirty_verified = False

    try:
        for idx, tr in enumerate(tracks, start=1):
            artist_display, anime_title = track_artist_and_anime(tr)
            label = f"[{idx}/{len(tracks)}] {tr.title} — {artist_display or '—'} ({anime_title or '—'})"
            checked += 1
            item, details = await inspect_single_track_detailed(
                tr,
                audio=bool(args.audio),
                audio_threshold=float(args.audio_threshold),
                suggest=not args.no_suggest,
            )
            if item is None:
                if details.get("videoId"):
                    ytm_verified_store.mark_verified(
                        tr.id,
                        details["videoId"],
                        source="audio_ok" if details.get("audioChecked") else "ok",
                        meta_score=details.get("metaScore"),
                        audio_score=details.get("audioScore"),
                        audio_checked=bool(details.get("audioChecked")),
                        save=False,
                    )
                    dirty_verified = True
                    if checked % 10 == 0:
                        ytm_verified_store.flush()
                        dirty_verified = False
                if args.verbose:
                    print(f"  OK  {label}")
                if args.delay > 0:
                    await asyncio.sleep(args.delay)
                continue

            suspicious.append(item)
            cur_info = (
                f"{item['currentYtmTitle']} — {item['currentYtmArtist']}"
                if item.get("currentYtmTitle")
                else "недоступне"
            )
            print(f"  ⚠️  {label}")
            print(
                f"      Причина: {', '.join(item['reasons'])} | Поточне: {item['currentVideoId']} ({cur_info}) "
                f"| audio={item['currentAudioScore']}"
            )
            if item.get("suggestedVideoId"):
                print(
                    f"      → Заміна: {item['suggestedVideoId']} ({item['suggestedTitle']} — {item['suggestedArtist']}, "
                    f"meta={item['suggestedScore']}, audio={item['suggestedAudioScore']})"
                )
            else:
                print("      → Не знайдено надійної заміни (у ручну обробку)")

            if args.apply:
                async with async_session_factory() as s:
                    db_tr = await s.get(Track, tr.id)
                    if db_tr is not None:
                        if item.get("suggestedVideoId"):
                            db_tr.ytm_video_id = item["suggestedVideoId"]
                            db_tr.link_youtube_music = item["suggestedUrl"]
                            db_tr.ytm_status = "resolved"
                            await s.commit()
                            ytm_verified_store.mark_verified(
                                tr.id,
                                item["suggestedVideoId"],
                                source="replaced",
                                meta_score=item.get("suggestedScore"),
                                audio_score=item.get("suggestedAudioScore"),
                                audio_checked=item.get("suggestedAudioScore") is not None,
                                save=False,
                            )
                            dirty_verified = True
                            applied_replacements += 1
                        elif args.mark_unmatched_not_found:
                            db_tr.ytm_video_id = None
                            db_tr.link_youtube_music = None
                            db_tr.ytm_status = "not_found"
                            await s.commit()
                            ytm_verified_store.unmark(tr.id)
                            marked_manual += 1

            if args.delay > 0:
                await asyncio.sleep(args.delay)
    finally:
        if dirty_verified:
            ytm_verified_store.flush()

    report = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "checked": checked,
        "suspiciousCount": len(suspicious),
        "appliedReplacements": applied_replacements,
        "markedManualReview": marked_manual,
        "audioChecked": bool(args.audio),
        "audioThreshold": float(args.audio_threshold),
        "items": suspicious,
    }

    out_path = Path(args.out)
    if not out_path.is_absolute():
        out_path = ROOT / out_path
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    if args.csv:
        csv_path = Path(args.csv)
        if not csv_path.is_absolute():
            csv_path = ROOT / csv_path
        csv_path.parent.mkdir(parents=True, exist_ok=True)
        fields = [
            "trackId",
            "anime",
            "title",
            "artist",
            "reasons",
            "currentVideoId",
            "currentYtmTitle",
            "currentYtmArtist",
            "currentAudioScore",
            "action",
            "suggestedVideoId",
            "suggestedUrl",
            "suggestedTitle",
            "suggestedArtist",
            "suggestedScore",
            "suggestedAudioScore",
        ]
        with csv_path.open("w", encoding="utf-8-sig", newline="") as fh:
            writer = csv.DictWriter(fh, fieldnames=fields)
            writer.writeheader()
            for row in suspicious:
                writer.writerow({k: ",".join(row[k]) if isinstance(row.get(k), list) else row.get(k) for k in fields})
        print(f"CSV-звіт збережено: {csv_path}")

    print(
        f"\nПідсумок: перевірено={checked}, підозрілих={len(suspicious)}, "
        f"з заміною={sum(1 for x in suspicious if x.get('suggestedVideoId'))}, "
        f"застосовано={applied_replacements}, у ручну чергу={marked_manual}"
    )
    print(f"JSON-звіт збережено: {out_path}")
    return report


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Локальний аудит YTM-прив'язок sakuradio.")
    p.add_argument("--limit", type=int, default=0, help="Макс. кількість треків для перевірки (0 = всі)")
    p.add_argument("--anime", type=str, default="", help="Фільтр за назвою аніме або треку")
    p.add_argument("--track-id", type=str, default="", help="Перевірити один конкретний трек за ID")
    p.add_argument("--audio", action="store_true", help="Додатково звірити аудіо-хрому з tv_audio через ffmpeg")
    p.add_argument("--audio-threshold", type=float, default=0.58, help="Поріг схожості аудіо (0..1)")
    p.add_argument("--no-suggest", action="store_true", help="Не шукати кращі посилання, лише знайти підозрілі")
    p.add_argument("--force", action="store_true", help="Ігнорувати кеш перевірених треків і перевірити заново")
    p.add_argument("--reset-verified", action="store_true", help="Очистити кеш перевірених треків перед запуском")
    p.add_argument("--apply", action="store_true", help="Застосувати знайдені заміни у локальній БД")
    p.add_argument(
        "--mark-unmatched-not-found",
        action="store_true",
        help="З --apply: очистити хибні прив'язки без заміни й позначити як not_found для ручної черги",
    )
    p.add_argument("--out", type=str, default="storage/ytm_audit_report.json", help="Шлях до JSON-звіту")
    p.add_argument("--csv", type=str, default="", help="Опційний шлях до CSV-звіту")
    p.add_argument("--delay", type=float, default=0.15, help="Пауза між треками (секунди)")
    p.add_argument("--verbose", action="store_true", help="Показувати також успішні (OK) треки")
    return p.parse_args()


def main() -> None:
    args = parse_args()
    asyncio.run(audit_tracks(args))


if __name__ == "__main__":
    main()
