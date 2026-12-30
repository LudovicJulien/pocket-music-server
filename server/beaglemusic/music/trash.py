"""Deleted tracks, kept 7 days in library_dir/.trash (nginx refuses dot paths) so that they can be restored.

One folder per track: track.json plus the audio and cover files, under their original names."""

import os
import re
import shutil
import time

from ..core import storage
from ..core.config import library_path
from ..core.errors import NotFound
from ..core.types import JsonObject
from ..core.units import DAY_S
from . import library, shares

KEEP_DAYS = 7
ID_RE = re.compile(r"^\d{13}-[a-z0-9_-]{1,60}$")


def _path(*parts: str) -> str:
    return library_path(".trash", *parts)


def _ids() -> list[str]:
    """Oldest first."""
    return sorted(n for n in os.listdir(_path()) if ID_RE.match(n)) if os.path.isdir(_path()) else []


def _deleted_at(entry_id: str) -> float:
    return int(entry_id[:13]) / 1000


def put(track: JsonObject, index: int, playlists: list[tuple[str, int]]) -> str:
    """Move the files of a track that just left the library. playlists: [(playlist id, position)]."""
    entry_id = f"{int(time.time() * 1000):013d}-{storage.slug(track['id'])}"
    os.makedirs(_path(entry_id))
    storage.write_json(_path(entry_id, "track.json"), {"track": track, "index": index, "playlists": playlists})
    for key in ("file", "cover"):
        src = storage.library_file("", track.get(key))
        if src and os.path.isfile(src):
            os.replace(src, _path(entry_id, os.path.basename(src)))
    return entry_id


def entries(pid: str) -> list[JsonObject]:
    """The songs a profile deleted, newest first, for the page."""
    out = []
    for entry_id in reversed(_ids()):
        d = storage.read_json(_path(entry_id, "track.json"), None)
        if d and shares.belongs(d["track"], pid):
            left = _deleted_at(entry_id) + KEEP_DAYS * DAY_S - time.time()
            t = d["track"]
            out.append(
                {
                    "id": entry_id,
                    "title": t.get("title", ""),
                    "artist": t.get("artist", ""),
                    "days_left": max(1, -int(-left // DAY_S)),
                }
            )
    return out


def restore(entry_id: str, pid: str) -> JsonObject:
    """Put a track back where it was, in the library of the profile that deleted it and in its playlists."""
    if not ID_RE.match(entry_id):
        raise NotFound("This song is no longer in the trash.")
    with library.editing() as lib:
        d = storage.read_json(_path(entry_id, "track.json"), None)
        if not d or not shares.belongs(d["track"], pid):
            raise NotFound("This song is no longer in the trash.")
        track = d["track"]
        shares.give(track, pid)
        if any(t.get("id") == track["id"] for t in lib["tracks"]):
            raise ValueError("This song is already in the library.")
        for key in ("file", "cover"):
            dst = storage.library_file("", track.get(key))
            if dst and os.path.isfile(_path(entry_id, os.path.basename(dst))):
                os.replace(_path(entry_id, os.path.basename(dst)), dst)
        # deleted meanwhile by the thumbnail sweep, which will make them again
        for key in library.FROM_COVER:
            track.pop(key, None)
        lib["tracks"].insert(d["index"], track)
        positions = dict(d["playlists"])
        for pl in lib.get("playlists", []):
            if pl["id"] in positions and track["id"] not in pl["tracks"]:
                pl["tracks"].insert(positions[pl["id"]], track["id"])
    shutil.rmtree(_path(entry_id), ignore_errors=True)
    return track


def purge() -> None:
    with library.LOCK:
        for entry_id in _ids():
            if time.time() - _deleted_at(entry_id) > KEEP_DAYS * DAY_S:
                shutil.rmtree(_path(entry_id), ignore_errors=True)


def need_space() -> None:
    """storage.need_space, after giving up the oldest deleted tracks if that is what it takes."""
    with library.LOCK:
        for entry_id in _ids():
            if storage.has_space():
                break
            shutil.rmtree(_path(entry_id), ignore_errors=True)
    storage.need_space()
