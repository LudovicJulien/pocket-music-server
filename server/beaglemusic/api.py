"""The JSON API behind nginx (/api/...). nginx serves the page, the library and the media files itself."""

import ipaddress
import json
import time
import urllib.parse
from collections.abc import Callable
from dataclasses import dataclass
from email.message import Message
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler

from .core import storage
from .core.config import CFG
from .core.errors import NoSpace, NotFound, QueueFull
from .core.net import FETCH_ERRORS, IMAGE_MAX_BYTES
from .core.types import JsonObject
from .core.units import MB
from .music import artists, library, playlists, profiles, shares, tracks, trash
from .system import health, pageerrors
from .youtube import discover, downloads, metadata, preview, search, ytdlp


@dataclass(frozen=True)
class Media:
    """An answer that is a file rather than JSON."""

    content_type: str
    content: bytes


# An answer: its JSON or file, or (status code, JSON) when the code is not 200
Answer = JsonObject | Media | tuple[int, JsonObject]
Route = Callable[["Request"], Answer]

ROUTES: dict[tuple[str, str], Route] = {}
# Names that only resolve on a home network or a Tailscale one, so no outside site can claim them.
LOCAL_SUFFIXES = (".local", ".lan", ".home", ".home.arpa", ".internal", ".localdomain", ".ts.net")


JSON_MAX_BYTES = 4096
# what is read and thrown away of a request too large, so that the phone gets the answer rather than a reset
DISCARD_MAX_BYTES = 4 * MB
READ_CHUNK = 64 * 1024
NAME_MAX = 120
TITLE_MAX = 200
SUGGEST_TERM_MIN, SUGGEST_TERM_MAX = 2, 80


class HttpError(Exception):
    def __init__(self, code: int, message: str) -> None:
        super().__init__(message)
        self.code = code


def route(method: str, path: str) -> Callable[[Route], Route]:
    def register(fn: Route) -> Route:
        ROUTES[(method, path)] = fn
        return fn

    return register


def known_host(host: str) -> bool:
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


# What browsers say of where a request comes from (Sec-Fetch-Site): from the page itself, or typed in the address bar.
OWN_REQUESTS = ("same-origin", "none")


def check_origin(headers: Message) -> None:
    """Refuse requests that a browser sends on behalf of another site. Tools like curl send neither header.
    Origin only comes with requests that change something: Sec-Fetch-Site also covers a search that another site
    would start with an image pointing at /api/search, which would spend the board's time and the YouTube quota."""
    host, origin, site = headers.get("Host", ""), headers.get("Origin"), headers.get("Sec-Fetch-Site")
    from_elsewhere = origin is not None and origin.lower().partition("://")[2] != host.lower()
    if not known_host(host) or from_elsewhere or (site is not None and site.lower() not in OWN_REQUESTS):
        raise HttpError(403, "Request refused: it comes from another site.")


class Request:
    def __init__(self, handler: BaseHTTPRequestHandler, url: urllib.parse.ParseResult) -> None:
        self.handler = handler
        self.query = urllib.parse.parse_qs(url.query)

    def arg(self, name: str, default: str = "") -> str:
        return (self.query.get(name) or [default])[0]

    def _length(self) -> int:
        return int(self.handler.headers.get("Content-Length") or 0)

    def _discard(self, n: int) -> None:
        while n > 0:
            chunk = self.handler.rfile.read(min(READ_CHUNK, n))
            if not chunk:
                break
            n -= len(chunk)
        self.handler.close_connection = True

    def json(self, limit: int = JSON_MAX_BYTES) -> JsonObject:
        n = self._length()
        if n > limit:
            self._discard(min(n, DISCARD_MAX_BYTES))
            raise ValueError("Request too large.")
        body = json.loads(self.handler.rfile.read(n).decode("utf-8") or "{}")
        if not isinstance(body, dict):
            raise ValueError("Send a JSON object.")
        return body

    def image(self) -> tuple[bytes, str]:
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

    def profile(self) -> str:
        """The profile whose library the request is about."""
        pid = self.arg("profile")
        if not profiles.exists(pid):
            raise NotFound("Profile not found.")
        return pid

    def artist(self) -> str:
        name = self.arg("name").strip()
        return name if 0 < len(name) <= NAME_MAX else ""


def library_artist(req: Request) -> str:
    name = req.artist()
    if not name or name not in library.artist_names():
        raise NotFound("Artist not found in the library.")
    return name


@route("GET", "/api/health")
def get_health(req: Request) -> Answer:
    return health.report()


@route("GET", "/api/ping")
def get_ping(req: Request) -> Answer:
    return {"ok": True}


@route("POST", "/api/page-error")
def post_page_error(req: Request) -> Answer:
    pageerrors.add(req.json())
    return {"ok": True}


@route("DELETE", "/api/page-error")
def delete_page_errors(req: Request) -> Answer:
    pageerrors.clear()
    return {"ok": True}


@route("GET", "/api/status")
def get_status(req: Request) -> Answer:
    ok, why, _ = ytdlp.state()
    return {
        "free_mb": storage.free_mb(),
        "tracks": len(library.tracks()),
        "sources": {"youtube": {"enabled": ok, "reason": why, "search": search.available()}},
    }


@route("GET", "/api/jobs")
def get_jobs(req: Request) -> Answer:
    return {"jobs": downloads.snapshot()}


@route("GET", "/api/search")
def get_search(req: Request) -> Answer:
    term = req.arg("q").strip()[:NAME_MAX]
    if not term:
        raise ValueError("Empty search.")
    try:
        return {"results": search.mark_owned(search.youtube(term), req.arg("profile"))}
    except search.SEARCH_ERRORS as e:
        raise HttpError(502, f"YouTube search failed: {e}") from e


@route("GET", "/api/suggest")
def get_suggest(req: Request) -> Answer:
    term = req.arg("q").strip()[:SUGGEST_TERM_MAX]
    try:
        return {"suggestions": search.suggestions(term) if len(term) >= SUGGEST_TERM_MIN else []}
    except search.SEARCH_ERRORS:
        # suggestions come while typing: without them, the search still works
        return {"suggestions": []}


@route("GET", "/api/discover")
def get_discover(req: Request) -> Answer:
    try:
        d = discover.for_profile(req.arg("id"), force=req.arg("refresh") == "1")
    except search.SEARCH_ERRORS as e:
        raise HttpError(502, f"Could not get suggestions: {e}") from e
    return dict(d, results=search.mark_owned(d["results"], req.arg("id")))


@route("GET", "/api/preview")
def get_preview(req: Request) -> Answer:
    title = req.arg("title").strip()[:TITLE_MAX]
    if not title:
        raise ValueError("The title is missing.")
    channel, duration = req.arg("channel").strip()[:NAME_MAX], int(req.arg("duration", "0"))
    try:
        clip = preview.fetch(title, channel, duration)
    except FETCH_ERRORS as e:
        raise HttpError(502, f"Could not get the preview: {e}") from e
    if clip is None:
        raise NotFound("Deezer has no preview of this song.")
    return Media("audio/mpeg", clip)


@route("GET", "/api/lookup")
def get_lookup(req: Request) -> Answer:
    track = library.find_track(req.arg("id"))
    if track is None:
        raise NotFound("Song not found.")
    artist = req.arg("artist", track.get("artist", "")).strip()[:NAME_MAX]
    title = req.arg("title", track.get("title", "")).strip()[:TITLE_MAX]
    dash = metadata.split_dash(title)
    lead = metadata.split_artists(dash[0], keep_labels=False) if dash else []
    if lead and not metadata.split_artists(artist, keep_labels=False):
        artist = lead[0]
    found = metadata.deezer_track(artist, metadata.clean_title(title, artist), int(track.get("duration") or 0), lead)
    if not found:
        raise NotFound(f"Nothing found on Deezer for “{artist} - {title}”.")
    return found


@route("GET", "/api/profiles")
def get_profiles(req: Request) -> Answer:
    return {"profiles": profiles.all_profiles()}


@route("POST", "/api/profiles")
def post_profiles(req: Request) -> Answer:
    return profiles.apply(req.json())


@route("GET", "/api/profile-data")
def get_profile_data(req: Request) -> Answer:
    return profiles.get_data(req.arg("id"))


@route("POST", "/api/profile-data")
def post_profile_data(req: Request) -> Answer:
    return profiles.put_data(req.arg("id"), req.json(profiles.DATA_MAX_BYTES))


@route("POST", "/api/add")
def post_add(req: Request) -> Answer:
    """A song the board already has joins the library at once ("track" in the answer), whatever its source. Another one
    is downloaded ("job")."""
    d, pid = req.json(), req.profile()
    if d.get("source") == "library":
        track = shares.add_track(str(d.get("id", "")), pid)
        if track is None:
            raise NotFound("Song not found.")
        return {"track": track}
    if d.get("source") != "youtube":
        raise ValueError("Unknown source.")
    url = str(d.get("url", "")).strip()
    if not downloads.is_youtube_url(url):
        raise ValueError("Paste a YouTube link (youtube.com or youtu.be).")
    track = shares.add_track("yt-" + search.video_id(url), pid)
    if track is not None:
        return {"track": track}
    return 202, {"job": downloads.enqueue(url, pid).id}


@route("POST", "/api/track")
def post_track(req: Request) -> Answer:
    d = req.json()
    artist_id = d.get("artist_id")
    artist_id = artist_id if isinstance(artist_id, int) and 0 < artist_id < 10**12 else None
    track = tracks.update(str(d.get("id", "")), d, str(d.get("cover_url") or ""), artist_id)
    if track is None:
        raise NotFound("Song not found.")
    return {"ok": True, "track": track}


@route("DELETE", "/api/track")
def delete_track(req: Request) -> Answer:
    return {"ok": True, "trash": tracks.remove(req.arg("id"), req.profile())}


@route("GET", "/api/trash")
def get_trash(req: Request) -> Answer:
    return {"tracks": trash.entries(req.profile()), "profiles": profiles.deleted()}


@route("POST", "/api/trash")
def post_trash(req: Request) -> Answer:
    d = req.json()
    if d.get("action") != "restore":
        raise ValueError("Unknown action.")
    return {"ok": True, "track": trash.restore(str(d.get("id", "")), req.profile())}


@route("POST", "/api/playlists")
def post_playlists(req: Request) -> Answer:
    return playlists.apply(req.json(), req.profile())


@route("POST", "/api/playlist-image")
def post_playlist_image(req: Request) -> Answer:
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


@route("POST", "/api/artist-image")
def post_artist_image(req: Request) -> Answer:
    if not req.artist():
        raise ValueError("Artist name missing.")
    name = library_artist(req)
    data, ext = req.image()
    rel = storage.save_bytes(f"artists/{storage.slug(name)}-{int(time.time())}.{ext}", data)
    artists.set_image(name, rel)
    return {"ok": True, "image": rel}


@route("DELETE", "/api/artist-image")
def delete_artist_image(req: Request) -> Answer:
    name = req.artist()
    if not name:
        raise ValueError("Artist name missing.")
    artists.set_image(name, None)
    return {"ok": True}


@route("POST", "/api/artist-photo-refresh")
def post_artist_photo_refresh(req: Request) -> Answer:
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


def error_answer(error: Exception, where: str) -> tuple[int, JsonObject]:
    """The status code and message of an error: the message of a known one, a mere "Internal error." otherwise,
    whose details go to the journal only."""
    if isinstance(error, HttpError):
        return error.code, {"error": str(error)}
    code = next((c for kind, c in ERROR_CODES if isinstance(error, kind)), None)
    if code is None:
        print(f"{where}: {error!r}", flush=True)
        return 500, {"error": "Internal error."}
    return code, {"error": str(error)}


class Handler(BaseHTTPRequestHandler):
    server_version = "BeagleMusic/1.0"

    def log_request(self, code: int | str = "-", size: int | str = "-") -> None:
        # nginx already logs every request: only errors are worth a line in the journal.
        if str(code).isdigit() and int(code) < HTTPStatus.BAD_REQUEST:
            return
        super().log_request(code, size)

    def send_json(self, code: int, obj: JsonObject) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_body(code, "application/json; charset=utf-8", body)

    def send_body(self, code: int, content_type: str, body: bytes) -> None:
        try:
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except ConnectionError:
            # The phone left before the answer (page closed, screen locked). The request itself was handled.
            self.close_connection = True

    def dispatch(self, method: str) -> None:
        url = urllib.parse.urlparse(self.path)
        fn = ROUTES.get((method, url.path))
        if fn is None:
            self.send_json(404, {"error": "Not found."})
            return
        try:
            check_origin(self.headers)
            answer = fn(Request(self, url))
            if isinstance(answer, Media):
                self.send_body(200, answer.content_type, answer.content)
                return
            code, body = answer if isinstance(answer, tuple) else (200, answer)
        except Exception as e:  # noqa: BLE001 (any error becomes an answer: the phone must always hear back)
            code, body = error_answer(e, f"{method} {url.path}")
        self.send_json(code, body)

    def do_GET(self) -> None:
        self.dispatch("GET")

    def do_POST(self) -> None:
        self.dispatch("POST")

    def do_DELETE(self) -> None:
        self.dispatch("DELETE")
