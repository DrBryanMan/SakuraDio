"""Atomic JSON persistence helpers for runtime settings and caches."""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path
from typing import Any
from uuid import uuid4

logger = logging.getLogger(__name__)


def load_json_dict(path: Path) -> dict[str, Any]:
    """Read a JSON object from `path` in a single syscall; return `{}` if missing or invalid."""
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    except OSError as exc:
        logger.debug("Failed to read %s: %s", path.name, exc)
        return {}
    try:
        data = json.loads(raw)
    except ValueError as exc:
        logger.debug("Failed to parse %s: %s", path.name, exc)
        return {}
    return data if isinstance(data, dict) else {}


def write_json_atomic(path: Path, data: Any, *, indent: int | None = 2) -> None:
    """Atomically write UTF-8 JSON to `path` via a unique temp file in the same directory."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.parent / f".{path.name}.{os.getpid()}.{uuid4().hex[:8]}.tmp"
    payload = json.dumps(data, ensure_ascii=False, indent=indent)
    try:
        with tmp_path.open("w", encoding="utf-8") as fh:
            fh.write(payload)
            fh.flush()
        os.replace(tmp_path, path)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise
