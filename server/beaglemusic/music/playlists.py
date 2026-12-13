import os
import time
from datetime import date

from ..core import storage
from ..core.errors import NotFound
from . import library

PRESETS = tuple(f"presets/p{i}.svg" for i in range(1, 6))
MAX_PLAYLISTS, MAX_TRACKS = 200, 3000


def clean_name(value, limit=60):
    return " ".join(str(value or "").split())[:limit]


def _check_image(image):
    if image != "" and image not in PRESETS:
        raise ValueError("Unknown image.")
    return image


def _remove_uploaded(image):
    if image and image not in PRESETS:
        storage.remove_library_file("playlists", image)


def _find(playlists, pid):
    pl = next((x for x in playlists if x.get("id") == pid), None)
    if pl is None:
        raise NotFound("Playlist not found.")
    return pl


def _create(playlists, d):
    name = clean_name(d.get("name"))
    if not name:
        raise ValueError("Give the playlist a name.")
    image = _check_image(d.get("image", ""))
    if len(playlists) >= MAX_PLAYLISTS:
        raise ValueError("Too many playlists.")
    pl = {
        "id": f"pl-{int(time.time() * 1000):x}{os.urandom(2).hex()}",
        "name": name,
        "image": image,
        "tracks": [],
        "created": date.today().isoformat(),
    }
    playlists.append(pl)
    return {"playlist": pl}


def _update(pl, d):
    if "name" in d:
        pl["name"] = clean_name(d.get("name"))
        if not pl["name"]:
            raise ValueError("The name can't be empty.")
    old_image = None
    if "image" in d:
        old_image, pl["image"] = pl.get("image"), _check_image(d.get("image", ""))
    return {"playlist": pl}, old_image


def _add(lib, pl, track_id):
    if track_id not in {t.get("id") for t in lib["tracks"]}:
        raise NotFound("Song not found.")
    if track_id in pl["tracks"]:
        return {"added": False, "playlist": pl}
    if len(pl["tracks"]) >= MAX_TRACKS:
        raise ValueError("This playlist is full.")
    pl["tracks"].append(track_id)
    return {"added": True, "playlist": pl}


def _reorder(pl, order):
    if not isinstance(order, list) or len(set(order)) != len(order) or sorted(map(str, order)) != sorted(pl["tracks"]):
        raise ValueError("Invalid order.")
    pl["tracks"] = [str(x) for x in order]
    return {"playlist": pl}


def apply(d):
    """One playlist operation: create, update, add, remove, reorder or delete."""
    action = d.get("action")
    old_image = None
    with library.editing() as lib:
        playlists = lib.setdefault("playlists", [])
        if action == "create":
            return _create(playlists, d)
        pl = _find(playlists, str(d.get("id", "")))
        track_id = str(d.get("track", ""))
        if action == "update":
            result, old_image = _update(pl, d)
        elif action == "add":
            result = _add(lib, pl, track_id)
        elif action == "remove":
            pl["tracks"] = [x for x in pl["tracks"] if x != track_id]
            result = {"playlist": pl}
        elif action == "reorder":
            result = _reorder(pl, d.get("tracks"))
        elif action == "delete":
            playlists.remove(pl)
            old_image, result = pl.get("image"), {"ok": True}
        else:
            raise ValueError("Unknown action.")
    _remove_uploaded(old_image)
    return result


def exists(pid):
    return any(x.get("id") == pid for x in library.read().get("playlists", []))


def set_image(pid, rel):
    with library.editing() as lib:
        pl = _find(lib.get("playlists", []), pid)
        old, pl["image"] = pl.get("image"), rel
    if old != rel:
        _remove_uploaded(old)
