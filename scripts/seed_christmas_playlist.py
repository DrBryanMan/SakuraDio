"""Одноразовий ідемпотентний скрипт для парсингу різдвяно-новорічних аніме-тайтлів
та створення офіційного кураторського плейлиста sakuradio. на проді.

Запуск (локально або в Docker-контейнері):
  python scripts/seed_christmas_playlist.py
  python scripts/seed_christmas_playlist.py --dry-run
  python scripts/seed_christmas_playlist.py --owner Shiro4ka
  python scripts/seed_christmas_playlist.py --only-curated
  python scripts/seed_christmas_playlist.py --resync --reorder

У Docker на проді:
  docker exec sakuradio python scripts/seed_christmas_playlist.py
  docker compose restart sakuradio   # щоб скинути in-memory кеш /api/catalog

Особливості:
- Ідемпотентний: наявні в БД тайтли пропускає (без --resync), наявний плейлист
  доповнює лише відсутніми треками без дублікатів.
- Не додає треки вручну: використовує виключно стандартний імпортер тайтлів
  (`import_mal_id_full`), а про відсутні в каталозі треки з дослідження звітує в консолі.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from sqlalchemy import select
from sqlalchemy.orm import selectinload

from backend.db.database import async_session_factory, engine
from backend.db.models import Anime, Playlist, Track, TrackArtist, User
from backend.services.catalog import canonical_track_key, import_mal_id_full, track_titles_match
from backend.services.playlists import (
    add_tracks_to_playlist,
    create_playlist,
    load_playlist_with_relations,
    reorder_playlist_tracks,
    serialize_playlist_detail,
)

PLAYLIST_TITLE = "Різдвяно-новорічний аніме-плейлист"
PLAYLIST_DESCRIPTION = (
    "Кураторська святкова добірка аніме-OST у п'яти актах: від різдвяної вечірки "
    "й айдол-хітів до Святвечора, зимової рефлексії, новорічної ночі та ранку 1 січня."
)


@dataclass(frozen=True)
class AnimeSeedSpec:
    mal_id: int
    label: str
    curated: bool = True


@dataclass(frozen=True)
class TrackSeedSpec:
    mal_id: int
    title_aliases: tuple[str, ...]
    act: str
    research_note: str
    curated: bool = True


# Усі тайтли з дослідження (17 із 22-трекового кураторського списку + 7 із верифікованого каталогу)
ANIME_SPECS: tuple[AnimeSeedSpec, ...] = (
    # Основний кураторський список (22 треки)
    AnimeSeedSpec(7311, "The Disappearance of Haruhi Suzumiya", curated=True),
    AnimeSeedSpec(1757, "Di Gi Charat: Christmas Special", curated=True),
    AnimeSeedSpec(32526, "Love Live! Sunshine!!", curated=True),
    AnimeSeedSpec(1007, "Ranma ½ OVA", curated=True),
    AnimeSeedSpec(2489, "Onegai My Melody", curated=True),
    AnimeSeedSpec(40397, "Sleepy Princess in the Demon Castle", curated=True),
    AnimeSeedSpec(232, "Cardcaptor Sakura", curated=True),
    AnimeSeedSpec(19111, "Love Live! School Idol Project 2", curated=True),
    AnimeSeedSpec(4224, "Toradora!", curated=True),
    AnimeSeedSpec(191, "Love Hina Christmas Special: Silent Eve", curated=True),
    AnimeSeedSpec(1313, "Digimon Adventure 02", curated=True),
    AnimeSeedSpec(33352, "Violet Evergarden", curated=True),
    AnimeSeedSpec(1689, "5 Centimeters per Second", curated=True),
    AnimeSeedSpec(52991, "Frieren: Beyond Journey's End", curated=True),
    AnimeSeedSpec(759, "Tokyo Godfathers", curated=True),
    AnimeSeedSpec(34798, "Laid-Back Camp (Yuru Camp△)", curated=True),
    AnimeSeedSpec(38474, "Laid-Back Camp Season 2 (Yuru Camp△ S2)", curated=True),
    # Додатковий верифікований каталог дослідження
    AnimeSeedSpec(4720, "White Album", curated=False),
    AnimeSeedSpec(18245, "White Album 2", curated=False),
    AnimeSeedSpec(235, "Detective Conan", curated=False),
    AnimeSeedSpec(22135, "Ping Pong the Animation", curated=False),
    AnimeSeedSpec(40879, "Love Live! Nijigasaki High School Idol Club", curated=False),
    AnimeSeedSpec(50608, "Tokyo Revengers: Christmas Showdown", curated=False),
    AnimeSeedSpec(16381, "Santa Company", curated=False),
)

# Треки в порядку 5-актної драматургії дослідження (включно з OST/CD, щоб автоматично
# додавати наявні та чесно звітувати про відсутні, не створюючи їх вручну)
TRACK_SPECS: tuple[TrackSeedSpec, ...] = (
    # Акт I: Старт вечірки
    TrackSeedSpec(7311, ("SOS Dan Christmas Party",), "Акт I", "кураторський №1 (OST)", curated=True),
    TrackSeedSpec(1757, ("Welcome to Christmas",), "Акт I", "кураторський №2", curated=True),
    TrackSeedSpec(32526, ("Jingle Bells ga Tomaranai",), "Акт I", "кураторський №3 (SIF сингл)", curated=True),
    TrackSeedSpec(
        1007,
        ("Kiyoku Tadashii Christmas", "Kiyoku Tadashii Kurisumasu"),
        "Акт I",
        "кураторський №4",
        curated=True,
    ),
    TrackSeedSpec(2489, ("Onegai Christmas",), "Акт I", "кураторський №5", curated=True),
    TrackSeedSpec(235, ("Winter Bells",), "Акт I", "каталог (OP10)", curated=False),
    # Акт II: Світле диво та айдол-сцена
    TrackSeedSpec(40397, ("Christmas at the Demon Castle",), "Акт II", "кураторський №6 (OST)", curated=True),
    TrackSeedSpec(232, ("Yorokobi no Carol",), "Акт II", "кураторський №7 (CD VICL-60494)", curated=True),
    TrackSeedSpec(232, ("Morobito Kozorite",), "Акт II", "кураторський №8 (CD VICL-60494)", curated=True),
    TrackSeedSpec(16381, ("Kimi e Okuru Mahou",), "Акт II", "дослідження (Santa Company ED)", curated=False),
    TrackSeedSpec(19111, ("Snow halation",), "Акт II", "кураторський №9", curated=True),
    TrackSeedSpec(4720, ("SOUND OF DESTINY",), "Акт II", "каталог (White Album)", curated=False),
    # Акт III: Святвечір і романтика
    TrackSeedSpec(4224, ("Holy Night",), "Акт III", "кураторський №10", curated=True),
    TrackSeedSpec(191, ("WINTER WISH",), "Акт III", "кураторський №11", curated=True),
    TrackSeedSpec(191, ("Koi no Tenshi Maiorite",), "Акт III", "каталог (Love Hina Christmas)", curated=False),
    TrackSeedSpec(1313, ("Minna no Christmas",), "Акт III", "кураторський №12", curated=True),
    TrackSeedSpec(1313, ("Tenshi no Inori",), "Акт III", "дослідження (Digimon 02)", curated=False),
    TrackSeedSpec(232, ("Yoru no Uta (Christmas Version)",), "Акт III", "кураторський №13 (CD VICL-60494)", curated=True),
    # Акт IV: Снігопад і підсумки
    TrackSeedSpec(18245, ("POWDER SNOW",), "Акт IV", "дослідження (White Album 2)", curated=False),
    TrackSeedSpec(33352, ("Violet Snow",), "Акт IV", "кураторський №14", curated=True),
    TrackSeedSpec(1689, ("Yuki no Eki",), "Акт IV", "кураторський №15 (OST)", curated=True),
    TrackSeedSpec(1689, ("One more time, One more chance",), "Акт IV", "каталог (5cm/s ED)", curated=False),
    TrackSeedSpec(7311, ("Yasashii Boukyaku",), "Акт IV", "кураторський №16", curated=True),
    TrackSeedSpec(52991, ("Time Flows Ever Onward",), "Акт IV", "кураторський №17 (OST)", curated=True),
    # Акт V: Рубіж року та кульмінація
    TrackSeedSpec(232, ("Kureyuku Hitotose",), "Акт V", "кураторський №18 (CD VICL-60494)", curated=True),
    TrackSeedSpec(
        759,
        ("Kiyoshi Kono Yoru", "Silent Night, Holy Night"),
        "Акт V",
        "кураторський №19",
        curated=True,
    ),
    TrackSeedSpec(
        759,
        ("No.9", "No. 9", "Ode to Joy", "Beethoven: Symphony No. 9"),
        "Акт V",
        "кураторський №20",
        curated=True,
    ),
    # Ранок 1 січня
    TrackSeedSpec(34798, ("Fuyu Biyori",), "Ранок 1 січня", "кураторський №21", curated=True),
    TrackSeedSpec(38474, ("Haru no Tonari",), "Ранок 1 січня", "кураторський №22", curated=True),
)


def log(msg: str) -> None:
    print(f"[{datetime.now():%Y-%m-%d %H:%M:%S}] {msg}", flush=True)


def _match_track_in_anime(anime: Anime, aliases: tuple[str, ...]) -> Track | None:
    active_tracks = [t for t in (anime.tracks or []) if not t.is_banned]
    if not active_tracks:
        return None

    # 1. Точний збіг назви (case-insensitive)
    for alias in aliases:
        target_low = alias.strip().lower()
        for tr in active_tracks:
            if tr.title.strip().lower() == target_low:
                return tr

    # 2. Канонічний/fuzzy збіг (стійкий до романізації та версійних суфіксів)
    for alias in aliases:
        alias_canon = canonical_track_key(alias)
        if not alias_canon:
            continue
        for tr in active_tracks:
            if track_titles_match(None, None, canon_a=canonical_track_key(tr.title), canon_b=alias_canon):
                return tr

    return None


async def _resolve_owner(session, owner_username: str | None) -> tuple[str | None, str]:
    if owner_username:
        cleaned = owner_username.strip().lower()
        user = (
            await session.execute(select(User).where(User.username_normalized == cleaned))
        ).scalar_one_or_none()
        if user is None:
            raise RuntimeError(f"Користувача «{owner_username}» не знайдено в БД")
        return user.id, user.username

    admin = (
        await session.execute(
            select(User).where(User.role == "admin").order_by(User.created_at.asc()).limit(1)
        )
    ).scalar_one_or_none()
    if admin is not None:
        return admin.id, admin.username
    return None, "System (Official)"


async def run_seed(
    *,
    dry_run: bool = False,
    only_curated: bool = False,
    resync: bool = False,
    reorder: bool = False,
    owner_username: str | None = None,
    pace_seconds: float = 0.15,
) -> int:
    anime_specs = [a for a in ANIME_SPECS if (a.curated or not only_curated)]
    track_specs = [t for t in TRACK_SPECS if (t.curated or not only_curated)]

    imported_count = 0
    skipped_count = 0
    import_errors: list[tuple[int, str, str]] = []

    async with async_session_factory() as session:
        existing_mal_ids = set(
            (
                await session.execute(
                    select(Anime.mal_id).where(Anime.mal_id.in_([a.mal_id for a in anime_specs]))
                )
            ).scalars().all()
        )

        log(
            f"Старт: тайтлів у плані={len(anime_specs)} "
            f"(вже в БД={len(existing_mal_ids)}), dry_run={dry_run}, only_curated={only_curated}"
        )

        # 1. Парсинг відсутніх тайтлів
        for spec in anime_specs:
            already = spec.mal_id in existing_mal_ids
            if already and not resync:
                skipped_count += 1
                continue

            action = "РЕСИНК" if already else "ПАРСИНГ"
            if dry_run:
                log(f"  [DRY-RUN] {action} MAL {spec.mal_id}: {spec.label}")
                continue

            try:
                res = await import_mal_id_full(session, spec.mal_id, import_themes=True)
                await session.commit()
                imported_count += 1
                log(
                    f"  OK [{action}] MAL {spec.mal_id}: {res['title']} "
                    f"(+{res['tracksAdded']} треків, оновлено {res['tracksUpdated']})"
                )
            except Exception as exc:
                await session.rollback()
                import_errors.append((spec.mal_id, spec.label, str(exc)))
                log(f"  ERR MAL {spec.mal_id} ({spec.label}): {exc}")
            await asyncio.sleep(max(0.0, pace_seconds))

        # 2. Підбір наявних треків у БД (вручну нічого не створюємо)
        needed_mids = list(dict.fromkeys(t.mal_id for t in track_specs))
        animes_rows = (
            await session.execute(
                select(Anime)
                .where(Anime.mal_id.in_(needed_mids))
                .options(
                    selectinload(Anime.tracks)
                    .selectinload(Track.artist_links)
                    .selectinload(TrackArtist.artist)
                )
            )
        ).scalars().all()
        anime_by_mal = {int(a.mal_id): a for a in animes_rows if a.mal_id is not None}

        matched_tracks: list[tuple[TrackSeedSpec, Anime, Track]] = []
        missing_tracks: list[tuple[TrackSeedSpec, str]] = []
        seen_track_ids: set[str] = set()

        for spec in track_specs:
            anime = anime_by_mal.get(spec.mal_id)
            if anime is None:
                missing_tracks.append((spec, "тайтл відсутній у БД"))
                continue
            found = _match_track_in_anime(anime, spec.title_aliases)
            if found is None:
                missing_tracks.append((spec, "трек відсутній після парсингу"))
                continue
            if found.id in seen_track_ids:
                continue
            seen_track_ids.add(found.id)
            matched_tracks.append((spec, anime, found))

        # 3. Створення або оновлення плейлиста
        owner_id, owner_label = await _resolve_owner(session, owner_username)
        existing_pl = (
            await session.execute(select(Playlist).where(Playlist.title == PLAYLIST_TITLE))
        ).scalar_one_or_none()
        matched_ids = [tr.id for _, _, tr in matched_tracks]

        if dry_run:
            pl_action = f"оновити наявний ({existing_pl.id})" if existing_pl else "створити новий"
            log(f"[DRY-RUN] Плейлист «{PLAYLIST_TITLE}»: {pl_action}, власник={owner_label}, треків={len(matched_ids)}")
        else:
            if not matched_ids:
                log("УВАГА: жодного треку не знайдено — плейлист не створено.")
            elif existing_pl is None:
                pl = await create_playlist(
                    session,
                    owner_user_id=owner_id,
                    is_admin=True,
                    title=PLAYLIST_TITLE,
                    description=PLAYLIST_DESCRIPTION,
                    is_public=True,
                    is_official=True,
                    track_ids=matched_ids,
                )
                await session.commit()
                detail = serialize_playlist_detail(pl, current_user_id=owner_id, is_admin=True)
                log(
                    f"СТВОРЕНО ПЛЕЙЛИСТ: id={detail['id']} «{detail['title']}» "
                    f"(власник={owner_label}, official={detail['isOfficial']}, треків={detail['tracksCount']})"
                )
            else:
                pl_loaded = await load_playlist_with_relations(session, existing_pl.id, include_track_details=True)
                assert pl_loaded is not None
                pl_updated, added_cnt = await add_tracks_to_playlist(
                    session,
                    pl_loaded,
                    acting_user_id=owner_id,
                    is_admin=True,
                    track_ids=matched_ids,
                )
                if reorder:
                    pl_updated = await reorder_playlist_tracks(
                        session,
                        pl_updated,
                        acting_user_id=owner_id,
                        is_admin=True,
                        track_ids=matched_ids,
                    )
                await session.commit()
                detail = serialize_playlist_detail(pl_updated, current_user_id=owner_id, is_admin=True)
                log(
                    f"ОНОВЛЕНО ПЛЕЙЛИСТ: id={detail['id']} «{detail['title']}» "
                    f"(додано +{added_cnt}, всього={detail['tracksCount']}, reorder={reorder})"
                )

    # 4. Звіт
    print("\n=== ПІДСУМОК ===")
    print(f"Тайтлів імпортовано/оновлено: {imported_count} | пропущено (вже в БД): {skipped_count} | помилок: {len(import_errors)}")
    if import_errors:
        for mid, lbl, err in import_errors:
            print(f"  ! MAL {mid} ({lbl}): {err}")

    print(f"\nДодані / знайдені треки ({len(matched_tracks)}):")
    for idx, (spec, anime, tr) in enumerate(matched_tracks, 1):
        artists = ", ".join(
            lnk.artist.name
            for lnk in sorted(tr.artist_links or [], key=lambda l: l.position)
            if lnk.artist
        ) or "Невідомий"
        print(f"  {idx:2d}. [{spec.act}] {tr.title} — {artists} ({anime.title_ua or anime.title}) // {spec.research_note}")

    print(f"\nВідсутні треки з дослідження (вручну НЕ додавалися: {len(missing_tracks)}):")
    for spec, reason in missing_tracks:
        print(f"  - [{spec.act}] {spec.title_aliases[0]} (MAL {spec.mal_id}) — {reason} [{spec.research_note}]")

    if not dry_run and imported_count > 0:
        print("\nПідказка для проду: перезапустіть сервіс (`docker compose restart sakuradio`),")
        print("щоб скинути in-memory кеш `/api/catalog` для нових тайтлів.")

    return 1 if import_errors else 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Парсинг різдвяно-новорічних аніме-тайтлів і створення офіційного плейлиста sakuradio."
    )
    parser.add_argument("--dry-run", action="store_true", help="Лише показати план дій без змін у БД")
    parser.add_argument(
        "--only-curated",
        action="store_true",
        help="Використовувати лише основний 22-трековий кураторський список (без додаткового каталогу)",
    )
    parser.add_argument(
        "--resync",
        action="store_true",
        help="Пересинхронізувати теми навіть для тайтлів, які вже є в БД",
    )
    parser.add_argument(
        "--reorder",
        action="store_true",
        help="Якщо плейлист уже існує, відновити 5-актний порядок треків",
    )
    parser.add_argument(
        "--owner",
        default=None,
        help="Нік власника плейлиста (за замовчуванням — перший адмін у БД)",
    )
    return parser.parse_args(argv)


async def _amain(args: argparse.Namespace) -> int:
    try:
        return await run_seed(
            dry_run=args.dry_run,
            only_curated=args.only_curated,
            resync=args.resync,
            reorder=args.reorder,
            owner_username=args.owner,
        )
    finally:
        await engine.dispose()


def main() -> None:
    args = parse_args()
    raise SystemExit(asyncio.run(_amain(args)))


if __name__ == "__main__":
    main()
