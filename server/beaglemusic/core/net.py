import json
import urllib.request
from typing import Any

from .config import USER_AGENT
from .storage import image_type
from .units import MB

IMAGE_MAX_BYTES = 3 * MB
# What a request to another service can raise: the network (OSError, timeouts and HTTP errors included), an answer
# that is not JSON (ValueError), or JSON of an unexpected shape (LookupError, TypeError).
FETCH_ERRORS = (OSError, ValueError, LookupError, TypeError)


def http_get(url: str, timeout: float = 25, limit: int | None = None) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(limit) if limit else r.read()


def http_json(url: str, timeout: float = 25) -> Any:
    return json.loads(http_get(url, timeout).decode("utf-8"))


def fetch_image(url: str) -> tuple[bytes, str] | None:
    """(bytes, extension) of a remote JPG/PNG/WebP under IMAGE_MAX_BYTES, or None."""
    data = http_get(url, timeout=15, limit=IMAGE_MAX_BYTES + 1)
    ext = image_type(data)
    return (data, ext) if ext and len(data) <= IMAGE_MAX_BYTES else None
