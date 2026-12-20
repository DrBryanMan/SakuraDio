#!/usr/bin/env python3
"""sakuradio. entrypoint: ensures .env & .venv, applies DB migrations, and runs Uvicorn."""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import venv
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VENV_DIR = ROOT / ".venv"


def _venv_python() -> Path:
    if os.name == "nt":
        return VENV_DIR / "Scripts" / "python.exe"
    return VENV_DIR / "bin" / "python"


def _ensure_env_file() -> None:
    env_file = ROOT / ".env"
    example_file = ROOT / ".env.example"
    if not env_file.exists() and example_file.exists():
        shutil.copyfile(example_file, env_file)
        print(
            "[sakuradio.] Created .env from .env.example — change ADMIN_PASSWORD before exposing via tunnel!"
        )


def _ensure_venv() -> Path:
    py = _venv_python()
    if py.exists():
        return py

    print("[sakuradio.] Creating Python virtual environment (.venv)...")
    venv.EnvBuilder(with_pip=True).create(str(VENV_DIR))

    req_file = ROOT / "requirements.txt"
    if req_file.exists():
        print("[sakuradio.] Installing dependencies from requirements.txt...")
        subprocess.run([str(py), "-m", "pip", "install", "--upgrade", "pip"], check=True)
        subprocess.run([str(py), "-m", "pip", "install", "-r", str(req_file)], check=True)
    return py


def _reexec_in_venv_if_needed(use_venv: bool) -> None:
    if not use_venv:
        return
    if os.environ.get("SAKURADIO_VENV_REEXEC") == "1":
        return
    venv_py = _ensure_venv()
    if Path(sys.prefix).resolve() == VENV_DIR.resolve():
        return

    env = os.environ.copy()
    env["SAKURADIO_VENV_REEXEC"] = "1"
    try:
        code = subprocess.call([str(venv_py), str(Path(__file__).resolve()), *sys.argv[1:]], env=env)
    except KeyboardInterrupt:
        code = 0
    raise SystemExit(code)


def _apply_migrations() -> None:
    print("[sakuradio.] Applying database migrations...", flush=True)
    subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=str(ROOT), check=True)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run sakuradio. server")
    parser.add_argument("-r", "--reload", action="store_true", help="Auto-reload backend on file changes")
    parser.add_argument("--host", default=None, help="Override HOST from .env")
    parser.add_argument("--port", type=int, default=None, help="Override PORT from .env")
    parser.add_argument("--skip-migrations", action="store_true", help="Skip alembic upgrade head")
    parser.add_argument("--no-venv", action="store_true", help="Run with current Python instead of .venv")
    return parser.parse_args()


def main() -> None:
    os.chdir(ROOT)
    args = parse_args()
    _ensure_env_file()
    _reexec_in_venv_if_needed(use_venv=not args.no_venv)

    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))

    if not args.skip_migrations:
        _apply_migrations()

    import uvicorn
    from backend.config import settings

    host = args.host or settings.host
    port = args.port or settings.port
    os.environ["HOST"] = host
    os.environ["PORT"] = str(port)
    settings.host = host
    settings.port = port

    print(flush=True)
    print(f"  sakuradio. running at: http://{host}:{port}", flush=True)
    print(f"  Tip (Cloudflare Tunnel): cloudflared tunnel --url http://{host}:{port}", flush=True)
    print(flush=True)

    uvicorn.run(
        "backend.main:app",
        host=host,
        port=port,
        reload=args.reload,
        reload_dirs=[str(ROOT / "backend")] if args.reload else None,
    )


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n[sakuradio.] Stopped.")
