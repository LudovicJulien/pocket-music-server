"""library.json: the track list, playlists and artist photos, shared with the web page."""

import json
import os
import threading
from collections.abc import Iterator
from contextlib import contextmanager

from ..core import config, storage
from ..core.types import JsonObject

LOCK = threading.Lock()
CHANGED = threading.Event()
_cache: JsonObject = {"key": None, "data": None}


class LibraryCorrupt(Exception):
    pass


def path() -> str:
    return config.library_path("library.json")


def load() -> JsonObject:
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


def read() -> JsonObject:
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


def tracks() -> list[JsonObject]:
    return read()["tracks"]


def find_track(track_id: str) -> JsonObject | None:
    return next((t for t in tracks() if t.get("id") == track_id), None)


def artist_names() -> set[str]:
    return {t.get("artist") or "" for t in tracks()}


# Made from the cover in one go by media.make_thumbs(): a small square for track rows, a bigger one for cards, a large
# one for the album page and the player, and the cover's average colour, which the page shows while they load. They go
# when the cover changes.
FROM_COVER = ("thumb", "card", "large", "color")


def thumb_stem(cover: str | None) -> str:
    """thumbs/<name of the cover>: the thumb adds an extension, the card @<size> and an extension."""
    if not cover or not cover.startswith("covers/"):
        return ""
    return "thumbs/" + os.path.splitext(os.path.basename(cover))[0]


def from_cover(track: JsonObject) -> bool:
    """Whether the thumbnails and colour of a track were made from its current cover."""
    stem = thumb_stem(track.get("cover"))
    return bool(stem) and track.get("thumb", "").startswith(stem + ".") and track.get("card", "").startswith(stem + "@")


def save(d: JsonObject) -> None:
    for t in d.get("tracks", []):
        if any(t.get(k) for k in FROM_COVER) and not from_cover(t):
            for k in FROM_COVER:
                t.pop(k, None)
    storage.write_json(path(), d)
    CHANGED.set()


@contextmanager
def editing() -> Iterator[JsonObject]:
    with LOCK:
        d = load()
        yield d
        save(d)


def ensure_exists() -> None:
    if not os.path.exists(path()):
        save({"tracks": []})
