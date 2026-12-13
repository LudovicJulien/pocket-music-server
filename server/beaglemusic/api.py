"""The JSON API behind nginx (/api/...). nginx serves the page, the library and the media files itself."""

import hmac
import ipaddress
import json
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler

from .core import storage
from .core.config import CFG
from .core.errors import NoSpace, NotFound, QueueFull
from .core.net import IMAGE_MAX_BYTES
from .music import artists, library, playlists, profiles, tracks, trash
from .system import health
from .youtube import discover, downloads, metadata, search, ytdlp

ROUTES = {}
# Names that only resolve on a home network or a Tailscale one, so no outside site can claim them.
LOCAL_SUFFIXES = (".local", ".lan", ".home", ".home.arpa", ".internal", ".localdomain", ".ts.net")
# Wrong passwords allowed per device before it has to wait.
MAX_FAILURES = 10
FAILURE_WINDOW_S = 300
_failures = {}
_failures_lock = threading.Lock()


class HttpError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def route(method, path, auth=False):
    def register(fn):
        ROUTES[(method, path)] = (fn, auth)
        return fn

    return register


def known_host(host):
    """Whether a Host header names the board. A site that points its own domain at the board's address
    (DNS rebinding) counts as same-origin for the browser, and its domain only shows here."""
    try:
        name = (urllib.parse.urlsplit("//" + host).hostname or "").rstrip(".")
    except ValueError:
        return False
    if "." not in name and ":" not in name:
        return bool(name)
    if name.endswith(LOCAL_SUFFIXES) or name in CFG["allowed_hosts"]:
        return True
    try:
        ipaddress.ip_address(name)
        return True
    except ValueError:
        return False


def check_origin(headers):
    """Refuse requests that a browser sends on behalf of another site. Tools like curl send no Origin."""
    host, origin = headers.get("Host", ""), headers.get("Origin")
    if not known_host(host) or (origin is not None and origin.lower().partition("://")[2] != host.lower()):
        raise HttpError(403, "Request refused: it comes from another site.")


def count_attempt(client):
    """Count a password attempt before checking it, so that parallel guesses cannot get past the limit."""
    now = time.time()
    with _failures_lock:
        for ip in [ip for ip, times in _failures.items() if now - times[-1] > FAILURE_WINDOW_S]:
            del _failures[ip]
        recent = [t for t in _failures.get(client, []) if now - t < FAILURE_WINDOW_S]
        if len(recent) >= MAX_FAILURES:
            raise HttpError(429, "Too many incorrect passwords. Try again in 5 minutes.")
        _failures[client] = [*recent, now]


def forget_attempts(client):
    with _failures_lock:
        _failures.pop(client, None)


class Request:
    def __init__(self, handler, url):
        self.handler = handler
        self.query = urllib.parse.parse_qs(url.query)

    def arg(self, name, default=""):
        return (self.query.get(name) or [default])[0]

    def check_password(self):
        password = CFG["password"]
        if not password:
            raise HttpError(503, "No password is set in config.json.")
        given = self.handler.headers.get("X-Password", "")
        # nginx sets X-Real-IP; the service itself only listens on 127.0.0.1.
        client = self.handler.headers.get("X-Real-IP") or self.handler.client_address[0]
        if given:
            count_attempt(client)
        if not hmac.compare_digest(given.encode(), password.encode()):
            time.sleep(0.6)
            raise HttpError(403, "Incorrect password.")
        forget_attempts(client)

    def _length(self):
        return int(self.handler.headers.get("Content-Length") or 0)

    def _discard(self, n):
        while n > 0:
            chunk = self.handler.rfile.read(min(65536, n))
            if not chunk:
                break
            n -= len(chunk)
        self.handler.close_connection = True

    def json(self, limit=4096):
        n = self._length()
        if n > limit:
            self._discard(min(n, 4 * 1048576))
            raise ValueError("Request too large.")
        return json.loads(self.handler.rfile.read(n).decode("utf-8") or "{}")

    def image(self):
        """(bytes, extension) of an uploaded JPG/PNG/WebP."""
        n = self._length()
        if n <= 0 or n > IMAGE_MAX_BYTES:
            self._discard(n if 0 < n <= 4 * IMAGE_MAX_BYTES else 0)
            raise HttpError(400, "Invalid or oversized image (3 MB maximum).")
        data = self.handler.rfile.read(n)
        ext = storage.image_type(data)
        if not ext:
            raise HttpError(400, "Unknown format. Use a JPG, PNG or WebP image.")
        trash.need_space()
        return data, ext

    def artist(self):
        name = self.arg("name").strip()
        return name if 0 < len(name) <= 120 else ""


def library_artist(req):
    name = req.artist()
    if not name or name not in library.artist_names():
        raise NotFound("Artist not found in the library.")
    return name


@route("GET", "/api/health")
def get_health(req):
    return health.report()


@route("GET", "/api/status")
def get_status(req):
    ok, why, _ = ytdlp.state()
    return {
        "free_mb": storage.free_mb(),
        "tracks": len(library.tracks()),
        "password_set": bool(CFG["password"]),
        "sources": {"youtube": {"enabled": ok, "reason": why, "search": search.available()}},
    }


@route("GET", "/api/jobs")
def get_jobs(req):
    return {"jobs": downloads.snapshot()}


@route("GET", "/api/search")
def get_search(req):
    term = req.arg("q").strip()[:120]
    if not term:
        raise ValueError("Empty search.")
    try:
        return {"results": search.mark_owned(search.youtube(term))}
    except Exception as e:
        raise HttpError(502, f"YouTube search failed: {e}") from e


@route("GET", "/api/suggest")
def get_suggest(req):
    term = req.arg("q").strip()[:80]
    try:
        return {"suggestions": search.suggestions(term) if len(term) >= 2 else []}
    except Exception:
        return {"suggestions": []}


@route("GET", "/api/discover")
def get_discover(req):
    try:
        d = discover.for_profile(req.arg("id"), force=req.arg("refresh") == "1")
    except NotFound:
        raise
    except Exception as e:
        raise HttpError(502, f"Could not get suggestions: {e}") from e
    search.mark_owned(d["results"])
    return d


@route("GET", "/api/lookup", auth=True)
def get_lookup(req):
    track = library.find_track(req.arg("id"))
    if track is None:
        raise NotFound("Song not found.")
    artist = req.arg("artist", track.get("artist", "")).strip()[:120]
    title = req.arg("title", track.get("title", "")).strip()[:200]
    dash = metadata.split_dash(title)
    lead = metadata.split_artists(dash[0], keep_labels=False) if dash else []
    if lead and not metadata.split_artists(artist, keep_labels=False):
        artist = lead[0]
    found = metadata.deezer_track(artist, metadata.clean_title(title, artist), int(track.get("duration") or 0), lead)
    if not found:
        raise NotFound(f"Nothing found on Deezer for “{artist} - {title}”.")
    return found


@route("GET", "/api/profiles")
def get_profiles(req):
    return {"profiles": profiles.all_profiles()}


@route("POST", "/api/profiles")
def post_profiles(req):
    d = req.json()
    if d.get("action") == "delete":
        req.check_password()
    return profiles.apply(d)


@route("GET", "/api/profile-data")
def get_profile_data(req):
    return profiles.get_data(req.arg("id"))


@route("POST", "/api/profile-data")
def post_profile_data(req):
    return profiles.put_data(req.arg("id"), req.json(profiles.DATA_MAX_BYTES))


@route("POST", "/api/add")
def post_add(req):
    d = req.json()
    if d.get("source") != "youtube":
        raise ValueError("Unknown source.")
    url = str(d.get("url", "")).strip()
    if not downloads.is_youtube_url(url):
        raise ValueError("Paste a YouTube link (youtube.com or youtu.be).")
    return 202, {"job": downloads.enqueue(url)["id"]}


@route("POST", "/api/track", auth=True)
def post_track(req):
    d = req.json()
    artist_id = d.get("artist_id")
    artist_id = artist_id if isinstance(artist_id, int) and 0 < artist_id < 10**12 else None
    track = tracks.update(str(d.get("id", "")), d, str(d.get("cover_url") or ""), artist_id)
    if track is None:
        raise NotFound("Song not found.")
    return {"ok": True, "track": track}


@route("DELETE", "/api/track")
def delete_track(req):
    entry_id = tracks.remove(req.arg("id"))
    if not entry_id:
        raise NotFound("Song not found.")
    return {"ok": True, "trash": entry_id}


@route("GET", "/api/trash")
def get_trash(req):
    return {"tracks": trash.entries()}


@route("POST", "/api/trash")
def post_trash(req):
    d = req.json()
    if d.get("action") != "restore":
        raise ValueError("Unknown action.")
    return {"ok": True, "track": trash.restore(str(d.get("id", "")))}


@route("POST", "/api/playlists", auth=True)
def post_playlists(req):
    return playlists.apply(req.json())


@route("POST", "/api/playlist-image", auth=True)
def post_playlist_image(req):
    pid = req.arg("id")
    if not playlists.exists(pid):
        raise NotFound("Playlist not found.")
    data, ext = req.image()
    rel = storage.save_bytes(f"playlists/{storage.slug(pid)}-{int(time.time() * 1000)}.{ext}", data)
    try:
        playlists.set_image(pid, rel)
    except NotFound:
        storage.remove_library_file("playlists", rel)
        raise
    return {"ok": True, "image": rel}


@route("POST", "/api/artist-image", auth=True)
def post_artist_image(req):
    if not req.artist():
        raise ValueError("Artist name missing.")
    name = library_artist(req)
    data, ext = req.image()
    rel = storage.save_bytes(f"artists/{storage.slug(name)}-{int(time.time())}.{ext}", data)
    artists.set_image(name, rel)
    return {"ok": True, "image": rel}


@route("DELETE", "/api/artist-image", auth=True)
def delete_artist_image(req):
    name = req.artist()
    if not name:
        raise ValueError("Artist name missing.")
    artists.set_image(name, None)
    return {"ok": True}


@route("POST", "/api/artist-photo-refresh", auth=True)
def post_artist_photo_refresh(req):
    name = library_artist(req)
    rel = artists.fetch_photo(name, force=True)
    if not rel:
        raise NotFound(f"No photo found on YouTube or Deezer for “{name}”.")
    entry = library.read().get("artists", {}).get(name) or {}
    return {"ok": True, "image": rel, "source": "YouTube" if entry.get("yt") else "Deezer"}


ERROR_CODES = (
    (NotFound, 404),
    (QueueFull, 429),
    (NoSpace, 507),
    (library.LibraryCorrupt, 500),
    (ValueError, 400),
    (TypeError, 400),
)


class Handler(BaseHTTPRequestHandler):
    server_version = "BeagleMusic/1.0"

    def log_request(self, code="-", size="-"):
        # nginx already logs every request: only errors are worth a line in the journal.
        if str(code).isdigit() and int(code) < 400:
            return
        super().log_request(code, size)

    def send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except ConnectionError:
            # The phone left before the answer (page closed, screen locked). The request itself was handled.
            self.close_connection = True

    def dispatch(self, method):
        url = urllib.parse.urlparse(self.path)
        fn, auth = ROUTES.get((method, url.path), (None, False))
        if fn is None:
            return self.send_json(404, {"error": "Not found."})
        req = Request(self, url)
        try:
            check_origin(self.headers)
            if auth:
                req.check_password()
            res = fn(req)
            code, body = res if isinstance(res, tuple) else (200, res)
        except HttpError as e:
            code, body = e.code, {"error": str(e)}
        except Exception as e:
            code = next((c for kind, c in ERROR_CODES if isinstance(e, kind)), None)
            if code is None:
                print(f"{method} {url.path}: {e!r}", flush=True)
                code, e = 500, "Internal error."
            body = {"error": str(e)}
        self.send_json(code, body)

    def do_GET(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_DELETE(self):
        self.dispatch("DELETE")
