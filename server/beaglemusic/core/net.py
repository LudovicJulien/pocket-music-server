import json
import urllib.request

from .config import USER_AGENT
from .storage import image_type

IMAGE_MAX_BYTES = 3 * 1048576


def http_get(url, timeout=25, limit=None):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(limit) if limit else r.read()


def http_json(url, timeout=25):
    return json.loads(http_get(url, timeout).decode("utf-8"))


def fetch_image(url):
    """(bytes, extension) of a remote JPG/PNG/WebP under IMAGE_MAX_BYTES, or None."""
    data = http_get(url, timeout=15, limit=IMAGE_MAX_BYTES + 1)
    ext = image_type(data)
    return (data, ext) if ext and len(data) <= IMAGE_MAX_BYTES else None
