"""YouTube search (Data API v3 when a key is configured, yt-dlp otherwise) and search-box suggestions."""

import json
import re
import threading
import time
import urllib.error
import urllib.parse
from dataclasses import dataclass, field
from typing import Any, TypeVar

from ..core import net
from ..core.config import CFG
from ..core.types import JsonObject
from ..core.units import HOUR_S
from ..music import library, shares
from . import metadata, ytdlp

API_DEFAULT = "https://www.googleapis.com/youtube/v3"
SUGGEST_DEFAULT = "https://suggestqueries.google.com/complete/search"
MUSIC_CATEGORY = "10"
RESULTS_TTL_S = 900
# An artist's results for "For you": kept as long as the suggestions, to spare the API quota.
BACKGROUND_TTL_S = 6 * HOUR_S
SUGGEST_TTL_S = 600
RESULTS_CACHED, SUGGESTIONS_CACHED = 200, 300
SUGGESTIONS_SHOWN, SUGGESTION_MAX = 8, 100
API_MESSAGE_MAX = 160
# shorter videos are jingles and previews rather than songs
MIN_DURATION_S = 30
# a background search waits at most this long for the listeners' searches to end
BACKGROUND_WAIT_S = 60
VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,20}$")
ISO_DURATION_RE = re.compile(r"^P(?:\d+D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$")
# What a search can raise: those of a request, and RuntimeError from yt-dlp or the YouTube API
SEARCH_ERRORS = (*net.FETCH_ERRORS, RuntimeError)


@dataclass
class Pacer:
    """Lets requests to a service start at most once every interval seconds."""

    interval: float
    last: float = 0.0
    lock: threading.Lock = field(default_factory=threading.Lock)

    def wait_turn(self) -> None:
        with self.lock:
            wait = self.last + self.interval - time.time()
            if wait > 0:
                time.sleep(wait)
            self.last = time.time()


# (when, value) per key
Cache = dict[str, tuple[float, Any]]
T = TypeVar("T")

_results: Cache = {}
_suggestions: Cache = {}
_search_pacer = Pacer(1.0)
_suggest_pacer = Pacer(0.2)
_background_turn = threading.Lock()
_idle = threading.Condition()
_searching = [0]


def pace() -> None:
    """At most one YouTube search starts per second; started searches may then run in parallel."""
    _search_pacer.wait_turn()


def _remember(cache: Cache, key: str, value: T, limit: int) -> T:
    if len(cache) > limit:
        cache.clear()
    cache[key] = (time.time(), value)
    return value


def _recall(cache: Cache, key: str, ttl: float) -> Any:
    hit = cache.get(key)
    return hit[1] if hit and time.time() - hit[0] < ttl else None


def iso_duration(text: str | None) -> int:
    m = ISO_DURATION_RE.match(text or "")
    if not m:
        return 0
    hours, minutes, seconds = (int(x or 0) for x in m.groups())
    return hours * HOUR_S + minutes * 60 + seconds


def result(video_id: str, title: str | None, channel: str | None, duration: float | None) -> JsonObject:
    artist = metadata.TOPIC_RE.sub("", channel or "").strip() or (metadata.title_artists(title) or [""])[0]
    return {
        "id": video_id,
        "title": title or "Untitled",
        "artist": artist or metadata.UNKNOWN_ARTIST,
        "album": "",
        "duration": int(duration or 0),
        "cover": f"https://i.ytimg.com/vi/{video_id}/mqdefault.jpg",
        "source": "YouTube",
        "url": "https://www.youtube.com/watch?v=" + video_id,
    }


def _api(endpoint: str, **params: object) -> JsonObject:
    base = CFG["youtube_api"] or API_DEFAULT
    return net.http_json(f"{base}/{endpoint}?" + urllib.parse.urlencode(dict(params, key=CFG["youtube_api_key"])))


def _api_message(error: urllib.error.HTTPError) -> str:
    try:
        return json.loads(error.read().decode("utf-8"))["error"]["message"][:API_MESSAGE_MAX]
    except net.FETCH_ERRORS:
        return f"error {error.code}"


def _durations(video_ids: list[str]) -> dict[str, int]:
    if not video_ids:
        return {}
    details = _api("videos", part="contentDetails", id=",".join(video_ids))
    return {v["id"]: iso_duration(v.get("contentDetails", {}).get("duration")) for v in details.get("items", [])}


def search_api(term: str, n: int) -> list[JsonObject]:
    try:
        found = _api("search", part="snippet", type="video", videoCategoryId=MUSIC_CATEGORY, maxResults=n, q=term)
        items = [i for i in found.get("items", []) if i.get("id", {}).get("videoId")]
        durations = _durations([i["id"]["videoId"] for i in items])
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"YouTube API: {_api_message(e)}") from e
    return [
        result(
            i["id"]["videoId"],
            i["snippet"].get("title"),
            i["snippet"].get("channelTitle"),
            durations.get(i["id"]["videoId"], 0),
        )
        for i in items
    ]


def search_ytdlp(term: str, n: int) -> list[JsonObject]:
    # ytsearch only returns videos; the results page also counts playlists and channels among the n.
    entries = ytdlp.flat(f"ytsearch{n}:{term}", n)
    return [
        result(str(e["id"]), e.get("title"), e.get("channel") or e.get("uploader"), e.get("duration"))
        for e in entries
        if VIDEO_ID_RE.match(str(e.get("id", ""))) and (e.get("duration") or 0) >= MIN_DURATION_S
    ]


def available() -> bool:
    return bool(CFG["youtube_api_key"]) or ytdlp.state()[0]


def _search(term: str, n: int) -> list[JsonObject]:
    pace()
    found = search_api(term, n) if CFG["youtube_api_key"] else search_ytdlp(term, n)
    return _remember(_results, _key(term, n), found, RESULTS_CACHED)


def _key(term: str, n: int) -> str:
    return f"{term.lower()}\x01{n}"


def youtube(term: str, n: int = 12) -> list[JsonObject]:
    """A search someone is waiting for: it goes before the background ones."""
    cached = _recall(_results, _key(term, n), RESULTS_TTL_S)
    if cached is not None:
        return cached
    with _idle:
        _searching[0] += 1
    try:
        return _search(term, n)
    finally:
        with _idle:
            _searching[0] -= 1
            _idle.notify_all()


def youtube_background(term: str, n: int) -> list[JsonObject]:
    """A search nobody is waiting for. They run one at a time and only start while no one is searching,
    so a listener waits for at most one of them."""
    cached = _recall(_results, _key(term, n), BACKGROUND_TTL_S)
    if cached is not None:
        return cached
    with _background_turn:
        with _idle:
            _idle.wait_for(lambda: not _searching[0], timeout=BACKGROUND_WAIT_S)
        return _search(term, n)


def video_id(url: str) -> str:
    """The id in a link to a YouTube video, or ""."""
    link = urllib.parse.urlparse(url)
    parts = link.path.strip("/").split("/")
    in_path = (link.hostname or "").lower() == "youtu.be" or parts[0] in ("shorts", "live", "embed")
    found = parts[-1] if in_path else (urllib.parse.parse_qs(link.query).get("v") or [""])[0]
    return found if VIDEO_ID_RE.match(found) else ""


def mark_owned(results: list[JsonObject], pid: str) -> list[JsonObject]:
    """Copies of the results that say which are in the profile's library (inlib), and the id of the song for those the
    board already has (track)."""
    known = {key: t for t in library.tracks() for key in (t.get("url"), t.get("id")) if key}

    def mark(result: JsonObject) -> JsonObject:
        track = known.get("yt-" + result["id"]) or known.get(result.get("url"))
        return dict(
            result,
            inlib=track is not None and shares.belongs(track, pid),
            track=track["id"] if track else "",
        )

    return [mark(r) for r in results]


def suggestions(term: str) -> list[str]:
    """YouTube's public, keyless suggestion service."""
    key = term.lower()
    cached = _recall(_suggestions, key, SUGGEST_TTL_S)
    if cached is not None:
        return cached
    query = urllib.parse.urlencode({"client": "firefox", "ds": "yt", "hl": "fr", "q": term})
    _suggest_pacer.wait_turn()
    raw = net.http_get((CFG["suggest_url"] or SUGGEST_DEFAULT) + "?" + query, timeout=6)
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        # the service answers in latin-1 for some languages
        text = raw.decode("latin-1")
    answer = json.loads(text)
    words = answer[1] if isinstance(answer, list) and len(answer) > 1 else []
    found = [str(w).strip()[:SUGGESTION_MAX] for w in words][:SUGGESTIONS_SHOWN]
    return _remember(_suggestions, key, found, SUGGESTIONS_CACHED)
