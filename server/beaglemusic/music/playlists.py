import os
import time
from collections.abc import Callable
from datetime import date

from ..core import storage
from ..core.errors import NotFound
from ..core.types import JsonObject
from . import library

PRESETS = tuple(f"presets/p{i}.svg" for i in range(1, 6))
MAX_PLAYLISTS, MAX_TRACKS = 200, 3000
NAME_MAX = 60


def clean_name(value: object, limit: int = NAME_MAX) -> str:
    return " ".join(str(value or "").split())[:limit]


def _check_image(image: str) -> str:
    if image != "" and image not in PRESETS:
        raise ValueError("Unknown image.")
    return image


def _remove_uploaded(image: str | None) -> None:
    if image and image not in PRESETS:
        storage.remove_library_file("playlists", image)


def _find(playlists: list[JsonObject], pid: str) -> JsonObject:
    pl = next((x for x in playlists if x.get("id") == pid), None)
    if pl is None:
        raise NotFound("Playlist not found.")
    return pl


def _create(playlists: list[JsonObject], request: JsonObject) -> JsonObject:
    name = clean_name(request.get("name"))
    if not name:
        raise ValueError("Give the playlist a name.")
    image = _check_image(request.get("image", ""))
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


# Each operation on an existing playlist returns its answer and the uploaded image it leaves behind, if any.
Outcome = tuple[JsonObject, str | None]


def _update(lib: JsonObject, pl: JsonObject, request: JsonObject) -> Outcome:
    if "name" in request:
        pl["name"] = clean_name(request.get("name"))
        if not pl["name"]:
            raise ValueError("The name can't be empty.")
    old_image = None
    if "image" in request:
        old_image, pl["image"] = pl.get("image"), _check_image(request.get("image", ""))
    return {"playlist": pl}, old_image


def _add(lib: JsonObject, pl: JsonObject, request: JsonObject) -> Outcome:
    track_id = str(request.get("track", ""))
    if track_id not in {t.get("id") for t in lib["tracks"]}:
        raise NotFound("Song not found.")
    if track_id in pl["tracks"]:
        return {"added": False, "playlist": pl}, None
    if len(pl["tracks"]) >= MAX_TRACKS:
        raise ValueError("This playlist is full.")
    pl["tracks"].append(track_id)
    return {"added": True, "playlist": pl}, None


def _remove(lib: JsonObject, pl: JsonObject, request: JsonObject) -> Outcome:
    track_id = str(request.get("track", ""))
    pl["tracks"] = [x for x in pl["tracks"] if x != track_id]
    return {"playlist": pl}, None


def _reorder(lib: JsonObject, pl: JsonObject, request: JsonObject) -> Outcome:
    order = request.get("tracks")
    if not isinstance(order, list) or len(set(order)) != len(order) or sorted(map(str, order)) != sorted(pl["tracks"]):
        raise ValueError("Invalid order.")
    pl["tracks"] = [str(x) for x in order]
    return {"playlist": pl}, None


def _delete(lib: JsonObject, pl: JsonObject, request: JsonObject) -> Outcome:
    lib["playlists"].remove(pl)
    return {"ok": True}, pl.get("image")


_OPERATIONS: dict[str, Callable[[JsonObject, JsonObject, JsonObject], Outcome]] = {
    "update": _update,
    "add": _add,
    "remove": _remove,
    "reorder": _reorder,
    "delete": _delete,
}


def apply(request: JsonObject) -> JsonObject:
    """One playlist operation: create, or one of _OPERATIONS on an existing playlist."""
    action = request.get("action")
    if action != "create" and action not in _OPERATIONS:
        raise ValueError("Unknown action.")
    with library.editing() as lib:
        playlists = lib.setdefault("playlists", [])
        if action == "create":
            return _create(playlists, request)
        pl = _find(playlists, str(request.get("id", "")))
        result, old_image = _OPERATIONS[action](lib, pl, request)
    _remove_uploaded(old_image)
    return result


def exists(pid: str) -> bool:
    return any(x.get("id") == pid for x in library.read().get("playlists", []))


def set_image(pid: str, rel: str) -> None:
    with library.editing() as lib:
        pl = _find(lib.get("playlists", []), pid)
        old, pl["image"] = pl.get("image"), rel
    if old != rel:
        _remove_uploaded(old)
