"""Audio & image file validation and duration metadata probing."""

from __future__ import annotations

import logging
from pathlib import Path

from fastapi import HTTPException, UploadFile
from mutagen import File as MutagenFile

from backend.config import settings

logger = logging.getLogger(__name__)

AUDIO_MIME_BY_EXT: dict[str, str] = {
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
}

ALLOWED_AUDIO_MIMES: set[str] = {
    "audio/mpeg",
    "audio/mp3",
    "audio/ogg",
    "application/ogg",
    "audio/wav",
    "audio/x-wav",
    "audio/wave",
    "audio/flac",
    "audio/x-flac",
    "audio/mp4",
    "audio/m4a",
    "audio/x-m4a",
    "audio/aac",
    "audio/aacp",
    "application/octet-stream",  # some browsers send generic octet-stream for .flac/.m4a
}

IMAGE_MIME_BY_EXT: dict[str, str] = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".avif": "image/avif",
}


def normalize_playable_duration(duration: float | None) -> float:
    """Return duration if valid (>= MIN_DURATION), otherwise fallback (180s)."""
    try:
        val = float(duration or 0.0)
    except (TypeError, ValueError):
        val = 0.0
    if val >= settings.min_duration_seconds:
        return round(val, 2)
    return float(settings.fallback_duration_seconds)


def probe_audio_duration(file_path: Path) -> float:
    """Read duration in seconds using mutagen, falling back cleanly if invalid."""
    try:
        audio = MutagenFile(str(file_path))
        if audio is not None and audio.info is not None:
            length = getattr(audio.info, "length", None)
            if length is not None:
                return normalize_playable_duration(float(length))
    except Exception as exc:
        logger.warning("Failed to parse audio metadata for %s: %s", file_path.name, exc)
    return float(settings.fallback_duration_seconds)


def validate_audio_upload_meta(upload: UploadFile) -> tuple[str, str]:
    """Validate audio upload extension and MIME type. Returns (ext, canonical_mime)."""
    filename = upload.filename or ""
    ext = Path(filename).suffix.lower()
    if ext not in AUDIO_MIME_BY_EXT:
        allowed = ", ".join(sorted(e.lstrip(".") for e in AUDIO_MIME_BY_EXT))
        raise HTTPException(
            status_code=400,
            detail=f"Непідтримуваний формат аудіо. Дозволено: {allowed}",
        )
    content_type = (upload.content_type or "").split(";")[0].strip().lower()
    if content_type and content_type not in ALLOWED_AUDIO_MIMES and not content_type.startswith("audio/"):
        raise HTTPException(
            status_code=400,
            detail=f"Некоректний MIME-тип аудіофайлу: {content_type}",
        )
    return ext, AUDIO_MIME_BY_EXT[ext]


def validate_image_upload_meta(upload: UploadFile) -> tuple[str, str]:
    """Validate image upload extension and MIME type. Returns (ext, canonical_mime)."""
    filename = upload.filename or ""
    ext = Path(filename).suffix.lower()
    if ext not in IMAGE_MIME_BY_EXT:
        raise HTTPException(
            status_code=400,
            detail="Непідтримуваний формат зображення (дозволено jpg, png, webp, gif, avif)",
        )
    content_type = (upload.content_type or "").split(";")[0].strip().lower()
    if content_type and not content_type.startswith("image/") and content_type != "application/octet-stream":
        raise HTTPException(status_code=400, detail="Файл не є зображенням")
    return ext, IMAGE_MIME_BY_EXT[ext]


async def save_upload_to_disk(upload: UploadFile, dest_path: Path, max_bytes: int) -> int:
    """Stream upload to disk while enforcing size limit atomically."""
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    total = 0
    chunk_size = 128 * 1024
    try:
        with dest_path.open("wb") as out:
            while True:
                chunk = await upload.read(chunk_size)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    out.close()
                    dest_path.unlink(missing_ok=True)
                    limit_mb = max_bytes // (1024 * 1024)
                    raise HTTPException(
                        status_code=413,
                        detail=f"Файл перевищує ліміт розміру ({limit_mb} МБ)",
                    )
                out.write(chunk)
    except HTTPException:
        raise
    except Exception as exc:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail="Не вдалося зберегти файл") from exc

    if total == 0:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="Завантажений файл порожній")
    return total
