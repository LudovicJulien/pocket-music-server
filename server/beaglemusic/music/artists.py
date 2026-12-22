"""Artist photos: the official YouTube channel picture first (more recent, 800 px), Deezer otherwise.

An entry in library.json "artists" is {"image": path} plus, for automatic photos, its source:
{"yt": channel id} or {"dz": Deezer id}. An entry without a source was uploaded by hand and is never
replaced automatically. "yt_none" records when YouTube last had no official channel for the artist.
"""

import os
import re
import time
import urllib.parse

from ..core import net, storage
from ..core.types import JsonObject
from ..core.units import DAY_S
from ..youtube import metadata, search, ytdlp
from . import library

YT_RETRY_S = 30 * DAY_S


def is_automatic(entry: JsonObject) -> bool:
    return bool(entry.get("yt") or entry.get("dz"))


def file_exists(rel: str | None) -> bool:
    path = storage.library_file("artists", rel)
    return path is not None and os.path.isfile(path)


def set_image(name: str, rel: str | None, source: JsonObject | None = None, force: bool = False) -> bool:
    """Point an artist at rel (None removes the photo) and delete the previous file.
    An automatic photo (source given) never replaces a hand-uploaded one unless force: returns False then."""
    with library.LOCK:
        d = library.load()
        artists = d.setdefault("artists", {})
        old = (artists.get(name) or {}).get("image")
        if source and old and not is_automatic(artists[name]) and not force:
            return False
        if rel:
            artists[name] = dict(source or {}, image=rel)
        else:
            artists.pop(name, None)
        library.save(d)
    if old and old != rel:
        storage.remove_library_file("artists", old)
    return True


def forget_missing() -> list[str]:
    """Drop entries whose file was deleted by hand; returns their names."""
    missing = [
        n
        for n, e in library.read().get("artists", {}).items()
        if (e or {}).get("image") and not file_exists(e["image"])
    ]
    if missing:
        with library.editing() as d:
            for n in missing:
                d.get("artists", {}).pop(n, None)
    return missing


def mark(name: str, **fields: object) -> None:
    with library.editing() as d:
        entry = d.setdefault("artists", {}).get(name)
        if entry is not None:
            entry.update(fields)


def youtube_avatar(name: str) -> tuple[str, str] | None:
    """(800 px picture URL, channel id) of the artist's channel, or None. Only an exact-name channel that is
    verified or named 'Name - Topic' counts, to rule out homonyms. Raises when YouTube returns nothing at all,
    which is an outage rather than a missing channel."""
    if not ytdlp.state()[0]:
        return None
    channels_only = "&sp=EgIQAg%253D%253D"
    url = "https://www.youtube.com/results?search_query=" + urllib.parse.quote_plus(name) + channels_only
    channels = []
    for _ in range(2):
        search.pace()
        try:
            channels = ytdlp.flat(url, 10)
        except RuntimeError:
            channels = []
        if channels:
            break
    if not channels:
        raise RuntimeError("YouTube returned nothing")
    wanted = name.strip().lower()

    def title(c: JsonObject) -> str:
        return (c.get("title") or c.get("channel") or "").strip().lower()

    pick = next((c for c in channels if title(c) == wanted and c.get("channel_is_verified")), None) or next(
        (c for c in channels if title(c) == wanted + " - topic"), None
    )
    thumbs = sorted((pick or {}).get("thumbnails") or [], key=lambda t: int(t.get("width") or 0))
    if not pick or not thumbs:
        return None
    src = thumbs[-1]["url"]
    src = "https:" + src if src.startswith("//") else src
    src = re.sub(r"=s\d+[^/]*$", "=s800-c-k-c0x00ffffff-no-rj", src)
    return src, str(pick.get("id") or pick.get("channel_id") or "")


def _choose_source(name: str, current: JsonObject, artist_id: int | None, force: bool) -> tuple[str, JsonObject] | None:
    """(url, source) of the photo to download, or None to keep the current one."""
    yt_recent = time.time() - float(current.get("yt_none") or 0) < YT_RETRY_S
    yt_failed = False
    if force or not yt_recent:
        try:
            got = youtube_avatar(name)
        except search.SEARCH_ERRORS:
            got, yt_failed = None, True
        if got:
            return got[0], {"yt": got[1] or True}
        if current.get("image") and not yt_failed:
            mark(name, yt_none=time.time())
    wrong_deezer_artist = artist_id and current.get("dz") and int(current["dz"]) != int(artist_id)
    if current.get("image") and not force and not wrong_deezer_artist:
        return None
    hit = metadata.deezer_artist(name, artist_id)
    url = hit and (hit.get("picture_big") or hit.get("picture_medium"))
    if not hit or not url or "/images/artist//" in url:
        return None
    source: JsonObject = {"dz": int(hit["id"])}
    if (force or not yt_recent) and not yt_failed:
        source["yt_none"] = time.time()
    elif yt_recent:
        source["yt_none"] = current["yt_none"]
    return url, source


def fetch_photo(name: str, artist_id: int | None = None, force: bool = False) -> str | None:
    """Find a photo if the artist has none, or upgrade an automatic Deezer one (YouTube at most every 30 days,
    or the right Deezer artist when artist_id is known). force (the "refresh" button) replaces anything.
    Returns the new path or None; never raises, so it can never fail a download."""
    try:
        if not name or name == metadata.UNKNOWN_ARTIST:
            return None
        current = library.read().get("artists", {}).get(name) or {}
        if current.get("image") and not file_exists(current["image"]):
            forget_missing()
            current = {}
        if current.get("image") and not force and (not is_automatic(current) or current.get("yt")):
            return None
        chosen = _choose_source(name, current, artist_id, force)
        image = net.fetch_image(chosen[0]) if chosen else None
        if not chosen or not image:
            return None
        rel = storage.save_bytes(f"artists/{storage.slug(name)}-{int(time.time() * 1000)}.{image[1]}", image[0])
        if not set_image(name, rel, chosen[1], force):
            storage.remove_library_file("artists", rel)
            return None
        return rel
    except search.SEARCH_ERRORS:
        return None
