"""JavaScript errors the phones ran into, sent by the page and listed in the board status panel.

Kept in memory only: a restart clears them. The same error from many phones takes one entry with a count."""

import threading
import time

from ..core.types import JsonObject

KEEP = 20
TEXT_MAX = {"message": 300, "where": 200, "page": 100, "agent": 200}

_errors: dict[tuple[str, str], JsonObject] = {}
_lock = threading.Lock()


def add(report: JsonObject) -> None:
    entry: JsonObject = {k: str(report.get(k) or "")[:n] for k, n in TEXT_MAX.items()}
    if not entry["message"]:
        raise ValueError("The error has no message.")
    key = (entry["message"], entry["where"])
    now = int(time.time())
    with _lock:
        seen = _errors.pop(key, None)
        entry["count"] = seen["count"] + 1 if seen else 1
        entry["first"] = seen["first"] if seen else now
        entry["last"] = now
        _errors[key] = entry
        while len(_errors) > KEEP:
            del _errors[next(iter(_errors))]
    if not seen:
        print(f"Page error: {entry['message']} at {entry['where']} on {entry['page']} ({entry['agent']})", flush=True)


def recent() -> list[JsonObject]:
    with _lock:
        # newest first: an error seen again moves to the end of the dict
        return list(reversed(_errors.values()))


def clear() -> None:
    with _lock:
        _errors.clear()
