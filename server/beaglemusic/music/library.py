"""library.json: the track list, playlists and artist photos, shared with the web page."""

import json
import os
import threading
from contextlib import contextmanager

from ..core import config, storage

LOCK = threading.Lock()
CHANGED = threading.Event()
_cache = {"key": None, "data": None}


class LibraryCorrupt(Exception):
    pass


def path():
    return config.library_path("library.json")


def load():
    """A private copy read from disk. Raises LibraryCorrupt rather than returning an empty library
    that a later save would write over the user's data."""
    try:
        with open(path(), encoding="utf-8") as f:
            d = json.load(f)
    except FileNotFoundError:
        return {"tracks": []}
    except ValueError as e:
        raise LibraryCorrupt(f"library.json is unreadable ({e})") from e
    if not isinstance(d, dict) or not isinstance(d.get("tracks"), list):
        raise LibraryCorrupt("library.json does not have the expected shape")
    return d


def read():
    """Shared read-only snapshot, cached until the file changes (parsing 2,000 tracks takes 140 ms on the board).
    Never mutate it: use editing()."""
    try:
        st = os.stat(path())
    except FileNotFoundError:
        return {"tracks": []}
    key = (st.st_mtime_ns, st.st_size, st.st_ino)
    if _cache["key"] != key:
        try:
            data = load()
        except LibraryCorrupt as e:
            print(e, flush=True)
            return _cache["data"] or {"tracks": []}
        _cache.update(key=key, data=data)
    return _cache["data"]


def tracks():
    return read()["tracks"]


def find_track(track_id):
    return next((t for t in tracks() if t.get("id") == track_id), None)


def artist_names():
    return {t.get("artist") for t in tracks()}


def thumb_for(cover):
    if not cover or not cover.startswith("covers/"):
        return ""
    return "thumbs/" + os.path.splitext(os.path.basename(cover))[0] + ".jpg"


def save(d):
    for t in d.get("tracks", []):
        if t.get("thumb") and t["thumb"] != thumb_for(t.get("cover")):
            del t["thumb"]
    storage.write_json(path(), d)
    CHANGED.set()


@contextmanager
def editing():
    with LOCK:
        d = load()
        yield d
        save(d)


def ensure_exists():
    if not os.path.exists(path()):
        save({"tracks": []})
