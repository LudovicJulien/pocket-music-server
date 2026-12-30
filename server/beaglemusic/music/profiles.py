"""Listener profiles (data/profiles/index.json) and each profile's listening data (data/profiles/<id>.json).

A phone often sends its listening data while music plays. To spare the SD card the data stays in memory and is written
every WRITE_EVERY_S, and when the service stops. After a power cut the phone, which keeps its own copy, sends it again
because the board's is older.

A deleted profile is kept KEEP_DAYS in data/profiles/deleted-<ms>-<id>.json, with its listening data and its library, so
that it can be restored.
"""

import math
import os
import re
import threading
import time
from collections.abc import Callable

from ..core import config, storage
from ..core.errors import NotFound
from ..core.types import JsonObject
from ..core.units import DAY_S
from . import library, shares
from .playlists import clean_name, remove_uploaded

MAX_PROFILES = 12
NAME_MAX = 24
DATA_MAX_BYTES = 256 * 1024
WRITE_EVERY_S = 30 * 60
KEEP_DAYS = 7
LOCK = threading.Lock()
_held: dict[str, JsonObject] = {}  # profile id -> data not written yet
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
ID_RE = re.compile(r"^[0-9a-f]{8}$")
DELETED_RE = re.compile(r"^deleted-(\d{13})-([0-9a-f]{8})\.json$")
DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
YEAR_RE = re.compile(r"^\d{4}$")
EMPTY_DATA = {"ts": 0, "favs": [], "plays": {}, "hist": [], "resume": None, "yr": {}}


def folder() -> str:
    path = config.data_path("profiles")
    os.makedirs(path, exist_ok=True)
    return path


def _index() -> str:
    return os.path.join(folder(), "index.json")


def all_profiles() -> list[JsonObject]:
    d = storage.read_json(_index(), {})
    return d.get("profiles", []) if isinstance(d, dict) else []


def _save_index(profiles: list[JsonObject]) -> None:
    storage.write_json(_index(), {"profiles": profiles})


def _name(request: JsonObject, profiles: list[JsonObject], own_id: str | None = None) -> str:
    name = clean_name(request.get("name"), NAME_MAX)
    if not name:
        raise ValueError("The name can't be empty.")
    if any(p["name"].lower() == name.lower() and p["id"] != own_id for p in profiles):
        raise ValueError("This name is already taken.")
    return name


def _color(value: object) -> str:
    if not COLOR_RE.match(str(value)):
        raise ValueError("Invalid colour.")
    return str(value).lower()


def exists(pid: str) -> bool:
    return any(p["id"] == pid for p in all_profiles())


def _create(profiles: list[JsonObject], request: JsonObject) -> JsonObject:
    if not clean_name(request.get("name"), NAME_MAX):
        raise ValueError("Give the profile a name.")
    profile = {"id": os.urandom(4).hex(), "name": _name(request, profiles), "color": _color(request.get("color", ""))}
    if len(profiles) >= MAX_PROFILES:
        raise ValueError("Too many profiles.")
    if not profiles:
        shares.claim_all(profile["id"])
    profiles.append(profile)
    _save_index(profiles)
    return {"profile": profile}


def _update(profiles: list[JsonObject], profile: JsonObject, request: JsonObject) -> JsonObject:
    if "name" in request:
        profile["name"] = _name(request, profiles, profile["id"])
    if "color" in request:
        profile["color"] = _color(request["color"])
    _save_index(profiles)
    return {"profile": profile}


def _delete(profiles: list[JsonObject], profile: JsonObject, request: JsonObject) -> JsonObject:
    pid = profile["id"]
    data_path = os.path.join(folder(), pid + ".json")
    kept = {
        "profile": profile,
        "data": _held.get(pid) or storage.read_json(data_path, None),
        "library": shares.library_of(pid),
    }
    storage.write_json(os.path.join(folder(), f"deleted-{int(time.time() * 1000):013d}-{pid}.json"), kept)
    shares.forget(pid)
    profiles.remove(profile)
    _save_index(profiles)
    _held.pop(pid, None)
    storage.remove_quietly(data_path)
    return {"ok": True}


def _deleted() -> list[tuple[str, str, float]]:
    """(path, profile id, when it was deleted), oldest first."""
    found = [(name, DELETED_RE.match(name)) for name in sorted(os.listdir(folder()))]
    return [(os.path.join(folder(), name), m[2], int(m[1]) / 1000) for name, m in found if m]


def deleted() -> list[JsonObject]:
    """The profiles that can be restored, the last deleted first, for the page."""
    out = []
    for path, pid, deleted_at in reversed(_deleted()):
        kept = storage.read_json(path, None)
        if kept and not exists(pid):
            days_left = max(1, math.ceil((deleted_at + KEEP_DAYS * DAY_S - time.time()) / DAY_S))
            out.append({**kept["profile"], "days_left": days_left})
    return out


def _free_name(name: str, profiles: list[JsonObject]) -> str:
    """The name, or "Ana 2" when another profile took it meanwhile."""
    taken = {p["name"].lower() for p in profiles}
    candidates = [name, *(f"{name[: NAME_MAX - 3]} {n}" for n in range(2, MAX_PROFILES + 2))]
    return next(c for c in candidates if c.lower() not in taken)


def _restore(profiles: list[JsonObject], pid: str) -> JsonObject:
    path = next((path for path, deleted_id, _ in _deleted() if deleted_id == pid), None)
    kept = storage.read_json(path, None) if path else None
    if path is None or not kept or exists(pid):
        raise NotFound("This profile is no longer in the trash.")
    if len(profiles) >= MAX_PROFILES:
        raise ValueError("Too many profiles.")
    profile = {**kept["profile"], "name": _free_name(kept["profile"]["name"], profiles)}
    if kept["data"]:
        storage.write_json(os.path.join(folder(), pid + ".json"), kept["data"])
    shares.put_back(pid, kept["library"])
    _save_index([*profiles, profile])
    os.remove(path)
    return {"profile": profile}


def purge() -> None:
    """Forget for good the profiles deleted more than KEEP_DAYS ago, and the images only their playlists had."""
    with LOCK:
        for path, pid, deleted_at in _deleted():
            if time.time() - deleted_at <= KEEP_DAYS * DAY_S:
                continue
            kept = storage.read_json(path, None)
            used = {pl.get("image") for pl in library.read().get("playlists", [])}
            for playlist in kept["library"]["playlists"] if kept and not exists(pid) else []:
                if playlist.get("image") not in used:
                    remove_uploaded(playlist.get("image"))
            os.remove(path)


_OPERATIONS: dict[str, Callable[[list[JsonObject], JsonObject, JsonObject], JsonObject]] = {
    "update": _update,
    "delete": _delete,
}


def apply(request: JsonObject) -> JsonObject:
    """create, restore, or one of _OPERATIONS on an existing profile."""
    action = request.get("action")
    if action not in ("create", "restore", *_OPERATIONS):
        raise ValueError("Unknown action.")
    with LOCK:
        profiles = all_profiles()
        if action == "create":
            return _create(profiles, request)
        pid = str(request.get("id", ""))
        if action == "restore":
            return _restore(profiles, pid)
        profile = next((p for p in profiles if p["id"] == pid), None)
        if profile is None:
            raise NotFound("Profile not found.")
        return _OPERATIONS[action](profiles, profile, request)


# Bounds of the listening data a phone sends
COUNT_MAX = 10**12
TIMESTAMP_MAX = 10**13  # JavaScript timestamps, in ms, passed 10**12 in 2001
PLAYS_MAX = 10**6
KEY_MAX = 80  # a track id or an artist name
SONGS_MAX = 5000  # favourites and play counts
QUEUE_MAX = 400
QUEUE_INDEX_MAX = 1000
SEARCHES_KEPT, SEARCH_MAX = 10, 60
YEARS_KEPT, YEAR_TRACKS_MAX, YEAR_ARTISTS_MAX, YEAR_DAYS_MAX = 10, 3000, 1500, 400
REPEAT_MODES = 2  # off, all, one
POSITION_MAX_S = 1e5


def _int(value: object, lo: int = 0, hi: int = COUNT_MAX) -> int:
    try:
        return max(lo, min(hi, int(value)))  # type: ignore[call-overload]
    except (TypeError, ValueError):
        return lo


def _ms(value: object) -> int:
    return _int(value, 0, TIMESTAMP_MAX)


def _strings(value: object, count: int, length: int) -> list[str]:
    return [str(x)[:length] for x in value[:count]] if isinstance(value, list) else []


def _counts(value: object, limit: int) -> dict[str, int]:
    if not isinstance(value, dict):
        return {}
    return {str(k)[:KEY_MAX]: _int(n, 0, PLAYS_MAX) for k, n in list(value.items())[:limit]}


def _dict(value: object) -> JsonObject:
    return value if isinstance(value, dict) else {}


def _year(year: JsonObject) -> JsonObject:
    hours = year.get("h")
    hours = [_int(x) for x in hours[:24]] + [0] * (24 - len(hours[:24])) if isinstance(hours, list) else [0] * 24
    days = _dict(year.get("d"))
    return {
        "sec": _int(year.get("sec")),
        "n": _int(year.get("n"), 0, 10 * PLAYS_MAX),
        "t": _counts(year.get("t"), YEAR_TRACKS_MAX),
        "ar": _counts(year.get("ar"), YEAR_ARTISTS_MAX),
        "h": hours,
        "d": {str(k): _int(n) for k, n in list(days.items())[:YEAR_DAYS_MAX] if DAY_RE.match(str(k))},
    }


def _resume(resume: object) -> JsonObject | None:
    if not isinstance(resume, dict) or not isinstance(resume.get("q"), list):
        return None
    return {
        "q": _strings(resume["q"], QUEUE_MAX, KEY_MAX),
        "b": _strings(resume.get("b"), QUEUE_MAX, KEY_MAX),
        "i": _int(resume.get("i"), 0, QUEUE_INDEX_MAX),
        "t": max(0.0, min(POSITION_MAX_S, float(resume.get("t") or 0))),
        "sh": bool(resume.get("sh")),
        "rp": _int(resume.get("rp"), 0, REPEAT_MODES),
        "ts": _ms(resume.get("ts")),
    }


def _plays(plays: object) -> JsonObject:
    return {
        str(k)[:KEY_MAX]: {"n": _int(v.get("n"), 0, PLAYS_MAX), "last": _ms(v.get("last"))}
        for k, v in list(_dict(plays).items())[:SONGS_MAX]
        if isinstance(v, dict)
    }


def _is_year(key: object) -> bool:
    return isinstance(key, str) and YEAR_RE.match(key) is not None


def clean_data(blob: JsonObject) -> JsonObject:
    """Keep only the expected fields, within strict bounds: the page sends whatever it holds."""
    if not isinstance(blob, dict):
        raise ValueError("Invalid data.")
    years = _dict(blob.get("yr"))
    return {
        "ts": _ms(blob.get("ts")),
        "favs": _strings(blob.get("favs"), SONGS_MAX, KEY_MAX),
        "plays": _plays(blob.get("plays")),
        "hist": _strings(blob.get("hist"), SEARCHES_KEPT, SEARCH_MAX),
        "resume": _resume(blob.get("resume")),
        "yr": {y: _year(v) for y, v in list(years.items())[:YEARS_KEPT] if _is_year(y) and isinstance(v, dict)},
    }


def _data_path(pid: str) -> str:
    if not ID_RE.match(pid) or not exists(pid):
        raise NotFound("Profile not found.")
    return os.path.join(folder(), pid + ".json")


def get_data(pid: str) -> JsonObject:
    path = _data_path(pid)
    with LOCK:
        held = _held.get(pid)
        return held if held is not None else storage.read_json(path, None) or dict(EMPTY_DATA)


def put_data(pid: str, blob: JsonObject) -> JsonObject:
    clean = clean_data(blob)
    with LOCK:
        _data_path(pid)  # inside the lock: a profile deleted meanwhile must not come back
        _held[pid] = clean
    return {"ok": True}


def flush() -> None:
    """Write the data held in memory. Data that cannot be written stays held for the next time."""
    with LOCK:
        for pid in list(_held):
            path = os.path.join(folder(), pid + ".json")
            if storage.read_json(path, None) != _held[pid]:
                storage.write_json(path, _held[pid])
            del _held[pid]


def run_forever() -> None:
    while True:
        time.sleep(WRITE_EVERY_S)
        try:
            flush()
        except OSError as e:
            print(f"Profiles not written: {e}", flush=True)
