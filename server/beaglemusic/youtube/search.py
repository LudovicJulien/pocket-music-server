"""YouTube search (Data API v3 when a key is configured, yt-dlp otherwise) and search-box suggestions."""

import json
import re
import threading
import time
import urllib.error
import urllib.parse

from ..core import net
from ..core.config import CFG
from ..music import library
from . import metadata, ytdlp

API_DEFAULT = "https://www.googleapis.com/youtube/v3"
SUGGEST_DEFAULT = "https://suggestqueries.google.com/complete/search"
RESULTS_TTL_S = 900
# An artist's results for "For you": kept as long as the suggestions, to spare the API quota.
BACKGROUND_TTL_S = 6 * 3600
SUGGEST_TTL_S = 600
VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,20}$")

_results = {}
_suggestions = {}
_pace = {"last": 0.0, "lock": threading.Lock()}
_suggest_pace = {"last": 0.0, "lock": threading.Lock()}
_background_turn = threading.Lock()
_idle = threading.Condition()
_searching = [0]


def _wait_turn(state, interval):
    with state["lock"]:
        wait = state["last"] + interval - time.time()
        if wait > 0:
            time.sleep(wait)
        state["last"] = time.time()


def pace():
    """At most one YouTube search starts per second; started searches may then run in parallel."""
    _wait_turn(_pace, 1.0)


def _remember(cache, key, value, limit):
    if len(cache) > limit:
        cache.clear()
    cache[key] = (time.time(), value)
    return value


def _recall(cache, key, ttl):
    hit = cache.get(key)
    return hit[1] if hit and time.time() - hit[0] < ttl else None


def iso_duration(s):
    m = re.match(r"^P(?:\d+D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$", s or "")
    if not m:
        return 0
    h, mi, se = (int(x or 0) for x in m.groups())
    return h * 3600 + mi * 60 + se


def result(video_id, title, channel, duration):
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


def _api(endpoint, **params):
    base = CFG["youtube_api"] or API_DEFAULT
    return net.http_json(f"{base}/{endpoint}?" + urllib.parse.urlencode(dict(params, key=CFG["youtube_api_key"])))


def search_api(term, n):
    try:
        found = _api("search", part="snippet", type="video", videoCategoryId="10", maxResults=n, q=term)
        items = [i for i in found.get("items", []) if i.get("id", {}).get("videoId")]
        durations = {}
        if items:
            details = _api("videos", part="contentDetails", id=",".join(i["id"]["videoId"] for i in items))
            durations = {
                v["id"]: iso_duration(v.get("contentDetails", {}).get("duration")) for v in details.get("items", [])
            }
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read().decode("utf-8"))["error"]["message"]
        except Exception:
            msg = f"error {e.code}"
        raise RuntimeError(f"YouTube API: {msg[:160]}") from e
    return [
        result(
            i["id"]["videoId"],
            i["snippet"].get("title"),
            i["snippet"].get("channelTitle"),
            durations.get(i["id"]["videoId"], 0),
        )
        for i in items
    ]


def search_ytdlp(term, n):
    # ytsearch only returns videos; the results page also counts playlists and channels among the n.
    entries = ytdlp.flat(f"ytsearch{n}:{term}", n)
    return [
        result(str(e["id"]), e.get("title"), e.get("channel") or e.get("uploader"), e.get("duration"))
        for e in entries
        if VIDEO_ID_RE.match(str(e.get("id", ""))) and (e.get("duration") or 0) >= 30
    ]


def available():
    return bool(CFG["youtube_api_key"]) or ytdlp.state()[0]


def _search(term, n):
    pace()
    found = search_api(term, n) if CFG["youtube_api_key"] else search_ytdlp(term, n)
    return _remember(_results, _key(term, n), found, 200)


def _key(term, n):
    return f"{term.lower()}\x01{n}"


def youtube(term, n=12):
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


def youtube_background(term, n):
    """A search nobody is waiting for. They run one at a time and only start while no one is searching,
    so a listener waits for at most one of them."""
    cached = _recall(_results, _key(term, n), BACKGROUND_TTL_S)
    if cached is not None:
        return cached
    with _background_turn:
        with _idle:
            _idle.wait_for(lambda: not _searching[0], timeout=60)
        return _search(term, n)


def mark_owned(results):
    owned = {t.get("url") for t in library.tracks()} | {t.get("id") for t in library.tracks()}
    for r in results:
        r["inlib"] = r.get("url") in owned or "yt-" + r["id"] in owned
    return results


def suggestions(term):
    """YouTube's public, keyless suggestion service."""
    key = term.lower()
    cached = _recall(_suggestions, key, SUGGEST_TTL_S)
    if cached is not None:
        return cached
    url = (
        (CFG["suggest_url"] or SUGGEST_DEFAULT)
        + "?"
        + urllib.parse.urlencode({"client": "firefox", "ds": "yt", "hl": "fr", "q": term})
    )
    _wait_turn(_suggest_pace, 0.2)
    raw = net.http_get(url, timeout=6)
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        text = raw.decode("latin-1")
    d = json.loads(text)
    words = d[1] if isinstance(d, list) and len(d) > 1 else []
    return _remember(_suggestions, key, [str(w).strip()[:100] for w in words][:8], 300)
