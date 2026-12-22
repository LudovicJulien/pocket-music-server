import json
import os
import re
import shutil

from . import config
from .errors import NoSpace
from .types import JsonObject
from .units import MB


def fsync_dir(path: str) -> None:
    try:
        fd = os.open(path, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        # some file systems cannot sync a folder: the file itself is synced already
        pass
    finally:
        os.close(fd)


def write_json(path: str, obj: JsonObject) -> None:
    """Atomic and durable: after a power cut the file holds either the old or the new content, never nothing."""
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        # dumps, not dump: only dumps uses the C encoder, 3 times faster on a large library
        f.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")))
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)
    fsync_dir(os.path.dirname(path) or ".")


def read_json(path: str, default: JsonObject | None) -> JsonObject | None:
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, ValueError):
        return default


def library_file(folder: str, rel: str | None) -> str | None:
    """Absolute path of a library file, or None if rel escapes library_dir/folder."""
    if not rel:
        return None
    base = os.path.realpath(config.library_path(folder))
    path = os.path.realpath(config.library_path(rel))
    return path if path.startswith(base + os.sep) else None


def remove_library_file(folder: str, rel: str | None) -> None:
    path = library_file(folder, rel)
    if path and os.path.isfile(path):
        os.remove(path)


def remove_quietly(path: str) -> None:
    """Remove a file that may already be gone."""
    try:
        os.remove(path)
    except OSError:
        pass


def save_bytes(rel: str, data: bytes) -> str:
    with open(config.library_path(rel), "wb") as f:
        f.write(data)
    return rel


def image_type(data: bytes) -> str | None:
    if data[:3] == b"\xff\xd8\xff":
        return "jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9_-]+", "-", str(s).lower()).strip("-")[:60] or "x"


def free_mb() -> int:
    return int(shutil.disk_usage(config.CFG["library_dir"]).free / MB)


def has_space() -> bool:

    return free_mb() >= int(config.CFG["min_free_mb"])


def need_space() -> None:
    free, minimum = free_mb(), int(config.CFG["min_free_mb"])
    if free < minimum:
        raise NoSpace(f"Not enough space on the board ({free} MB free, minimum {minimum} MB).")
