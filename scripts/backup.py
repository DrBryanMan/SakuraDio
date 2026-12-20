"""Періодичний бекап БД sakuradio. з відправкою в Telegram.

Запуск:
  python scripts/backup.py          # один бекап
  python scripts/backup.py --loop   # безкінечно, кожні BACKUP_INTERVAL_HOURS

.env: BACKUP_TELEGRAM_BOT_TOKEN, BACKUP_TELEGRAM_CHAT_ID,
      BACKUP_INTERVAL_HOURS (24), BACKUP_KEEP (14), BACKUP_DIR (./backups)
Підтримує SQLite (sqlite3 backup API) та PostgreSQL (потрібен pg_dump).
"""
import gzip
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path
from urllib.parse import urlparse

import httpx
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")

TG_LIMIT = 49 * 1024 * 1024  # ліміт Telegram Bot API ~50 МБ


def log(msg: str) -> None:
    print(f"[{datetime.now():%Y-%m-%d %H:%M:%S}] {msg}", flush=True)


def dump_sqlite(url: str, out: Path) -> None:
    path = urlparse(url).path.lstrip("/") if "///" not in url else url.split("///", 1)[1]
    src = Path(path)
    if not src.is_absolute():
        src = ROOT / src
    with tempfile.TemporaryDirectory() as tmp:
        snap = Path(tmp) / "snap.db"
        a, b = sqlite3.connect(src), sqlite3.connect(snap)
        with b:
            a.backup(b)  # безпечно при WAL і активних записах
        a.close(); b.close()
        with open(snap, "rb") as f_in, gzip.open(out, "wb") as f_out:
            shutil.copyfileobj(f_in, f_out)


def dump_postgres(url: str, out: Path) -> None:
    clean = url.replace("+asyncpg", "").replace("+psycopg", "")
    with gzip.open(out, "wb") as f_out:
        p = subprocess.Popen(["pg_dump", "--no-owner", clean], stdout=subprocess.PIPE)
        shutil.copyfileobj(p.stdout, f_out)
        if p.wait() != 0:
            raise RuntimeError("pg_dump завершився з помилкою")


def send_telegram(path: Path) -> None:
    token = os.getenv("BACKUP_TELEGRAM_BOT_TOKEN")
    chat = os.getenv("BACKUP_TELEGRAM_CHAT_ID")
    if not token or not chat:
        log("Telegram не налаштований — пропускаю відправку")
        return
    base = f"https://api.telegram.org/bot{token}"
    if path.stat().st_size > TG_LIMIT:
        httpx.post(f"{base}/sendMessage", data={
            "chat_id": chat, "text": f"⚠️ Бекап {path.name} завеликий для Telegram, лишився локально."})
        return
    with open(path, "rb") as f:
        r = httpx.post(f"{base}/sendDocument", data={"chat_id": chat, "caption": f"sakuradio. backup {path.name}"},
                       files={"document": (path.name, f)}, timeout=300)
    r.raise_for_status()
    log("Відправлено в Telegram")


def rotate(directory: Path, keep: int) -> None:
    files = sorted(directory.glob("sakuradio-*.gz"))
    for old in files[:-keep]:
        old.unlink()
        log(f"Видалено старий бекап {old.name}")


def run_once() -> None:
    url = os.getenv("DATABASE_URL", "sqlite+aiosqlite:///./storage/sakuradio.db")
    directory = backup_dir()
    directory.mkdir(parents=True, exist_ok=True)
    kind = "sqlite" if url.startswith("sqlite") else "sql"
    out = directory / f"sakuradio-{datetime.now():%Y%m%d-%H%M%S}.{kind}.gz"
    (dump_sqlite if kind == "sqlite" else dump_postgres)(url, out)
    log(f"Створено {out.name} ({out.stat().st_size // 1024} КБ)")
    send_telegram(out)
    rotate(directory, int(os.getenv("BACKUP_KEEP", "14")))


def backup_dir() -> Path:
    return Path(os.getenv("BACKUP_DIR", ROOT / "backups"))


def seconds_until_due(interval_sec: float) -> float:
    """Скільки чекати до наступного бекапу, рахуючи від останнього файлу (переживає рестарти контейнера)."""
    files = list(backup_dir().glob("sakuradio-*.gz")) if backup_dir().exists() else []
    if not files:
        return 0.0
    last = max(f.stat().st_mtime for f in files)
    return max(0.0, last + interval_sec - time.time())


def main() -> None:
    loop = "--loop" in sys.argv
    interval = float(os.getenv("BACKUP_INTERVAL_HOURS", "24")) * 3600
    while True:
        if loop:
            wait = seconds_until_due(interval)
            if wait > 0:
                log(f"Останній бекап свіжий, наступний через {wait / 3600:.1f} год")
                time.sleep(wait)
        try:
            run_once()
        except Exception as e:  # не валимо цикл через разову помилку
            log(f"ПОМИЛКА бекапу: {e}")
            if not loop:
                sys.exit(1)
            time.sleep(min(interval, 3600))  # повтор через годину, а не одразу
        if not loop:
            return


if __name__ == "__main__":
    main()
