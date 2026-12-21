"""Listener profiles (data/profiles/index.json) and each profile's listening data (data/profiles/<id>.json).

A phone often sends its listening data while music plays. To spare the SD card the data stays in memory and is written
every WRITE_EVERY_S, and when the service stops. After a power cut the phone, which keeps its own copy, sends it again
because the board's is older.
"""

import os
import re
import threading
import time

from ..core import config, storage
from ..core.errors import NotFound
from .playlists import clean_name

MAX_PROFILES = 12
DATA_MAX_BYTES = 256 * 1024
WRITE_EVERY_S = 30 * 60
LOCK = threading.Lock()
_held = {}  # profile id -> data not written yet
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
ID_RE = re.compile(r"^[0-9a-f]{8}$")
DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
EMPTY_DATA = {"ts": 0, "favs": [], "plays": {}, "hist": [], "resume": None, "yr": {}}


def folder():
    path = config.data_path("profiles")
    os.makedirs(path, exist_ok=True)
    return path


def _index():
    return os.path.join(folder(), "index.json")


def all_profiles():
    d = storage.read_json(_index(), {})
    return d.get("profiles", []) if isinstance(d, dict) else []


def _name(d, profiles, own_id=None):
    name = clean_name(d.get("name"), 24)
    if not name:
        raise ValueError("The name can't be empty.")
    if any(p["name"].lower() == name.lower() and p["id"] != own_id for p in profiles):
        raise ValueError("This name is already taken.")
    return name


def _color(value):
    if not COLOR_RE.match(str(value)):
        raise ValueError("Invalid colour.")
    return str(value).lower()


def apply(d):
    """create, update or delete; the caller checks the password for delete."""
    action = d.get("action")
    with LOCK:
        profiles = all_profiles()
        if action == "create":
            if not clean_name(d.get("name"), 24):
                raise ValueError("Give the profile a name.")
            profile = {"id": os.urandom(4).hex(), "name": _name(d, profiles), "color": _color(d.get("color", ""))}
            if len(profiles) >= MAX_PROFILES:
                raise ValueError("Too many profiles.")
            profiles.append(profile)
            storage.write_json(_index(), {"profiles": profiles})
            return {"profile": profile}
        pid = str(d.get("id", ""))
        profile = next((p for p in profiles if p["id"] == pid), None)
        if profile is None:
            raise NotFound("Profile not found.")
        if action == "update":
            if "name" in d:
                profile["name"] = _name(d, profiles, pid)
            if "color" in d:
                profile["color"] = _color(d["color"])
            storage.write_json(_index(), {"profiles": profiles})
            return {"profile": profile}
        if action == "delete":
            profiles.remove(profile)
            storage.write_json(_index(), {"profiles": profiles})
            _held.pop(pid, None)
            storage.remove_quietly(os.path.join(folder(), pid + ".json"))
            return {"ok": True}
        raise ValueError("Unknown action.")


def _int(v, lo=0, hi=10**12):
    try:
        return max(lo, min(hi, int(v)))
    except (TypeError, ValueError):
        return lo


def _ms(v):
    """A JavaScript timestamp. They passed 10**12 in 2001, so the default bound of _int would flatten them."""
    return _int(v, 0, 10**13)


def _strings(v, count, length):
    return [str(x)[:length] for x in v[:count]] if isinstance(v, list) else []


def _counts(v, limit):
    return {str(k)[:80]: _int(n, 0, 10**6) for k, n in list(v.items())[:limit]} if isinstance(v, dict) else {}


def _year(v):
    hours = v.get("h")
    hours = [_int(x) for x in hours[:24]] + [0] * (24 - len(hours[:24])) if isinstance(hours, list) else [0] * 24
    days = v.get("d") if isinstance(v.get("d"), dict) else {}
    return {
        "sec": _int(v.get("sec")),
        "n": _int(v.get("n"), 0, 10**7),
        "t": _counts(v.get("t"), 3000),
        "ar": _counts(v.get("ar"), 1500),
        "h": hours,
        "d": {str(k): _int(n) for k, n in list(days.items())[:400] if DAY_RE.match(str(k))},
    }


def clean_data(b):
    """Keep only the expected fields, within strict bounds: the page sends whatever it holds."""
    if not isinstance(b, dict):
        raise ValueError("Invalid data.")
    plays = b.get("plays") if isinstance(b.get("plays"), dict) else {}
    resume = b.get("resume")
    years = b.get("yr") if isinstance(b.get("yr"), dict) else {}
    return {
        "ts": _ms(b.get("ts")),
        "favs": _strings(b.get("favs"), 5000, 80),
        "plays": {
            str(k)[:80]: {"n": _int(v.get("n"), 0, 10**6), "last": _ms(v.get("last"))}
            for k, v in list(plays.items())[:5000]
            if isinstance(v, dict)
        },
        "hist": _strings(b.get("hist"), 10, 60),
        "resume": {
            "q": _strings(resume["q"], 400, 80),
            "b": _strings(resume.get("b"), 400, 80),
            "i": _int(resume.get("i"), 0, 1000),
            "t": max(0.0, min(1e5, float(resume.get("t") or 0))),
            "sh": bool(resume.get("sh")),
            "rp": _int(resume.get("rp"), 0, 2),
            "ts": _ms(resume.get("ts")),
        }
        if isinstance(resume, dict) and isinstance(resume.get("q"), list)
        else None,
        "yr": {
            y: _year(v)
            for y, v in list(years.items())[:10]
            if isinstance(y, str) and y.isdigit() and len(y) == 4 and isinstance(v, dict)
        },
    }


def _data_path(pid):
    if not ID_RE.match(pid) or not any(p["id"] == pid for p in all_profiles()):
        raise NotFound("Profile not found.")
    return os.path.join(folder(), pid + ".json")


def get_data(pid):
    path = _data_path(pid)
    with LOCK:
        held = _held.get(pid)
        return held if held is not None else storage.read_json(path, dict(EMPTY_DATA))


def put_data(pid, blob):
    clean = clean_data(blob)
    with LOCK:
        _data_path(pid)  # inside the lock: a profile deleted meanwhile must not come back
        _held[pid] = clean
    return {"ok": True}


def flush():
    """Write the data held in memory. Data that cannot be written stays held for the next time."""
    with LOCK:
        for pid in list(_held):
            path = os.path.join(folder(), pid + ".json")
            if storage.read_json(path, None) != _held[pid]:
                storage.write_json(path, _held[pid])
            del _held[pid]


def run_forever():
    while True:
        time.sleep(WRITE_EVERY_S)
        try:
            flush()
        except OSError as e:
            print(f"Profiles not written: {e}", flush=True)
