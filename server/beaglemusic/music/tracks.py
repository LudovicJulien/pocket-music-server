import threading
import time
import urllib.parse

from ..core import net, storage
from ..core.types import JsonObject
from . import artists, library, shares, trash

EDITABLE_FIELDS = {"title": 200, "artist": 120, "album": 200}
DEEZER_HOSTS = ("dzcdn.net", "deezer.com")


def add(entry: JsonObject, pid: str) -> None:
    """Add a downloaded song to the board, in the library of the profile that asked for it."""
    shares.give(entry, pid)
    with library.editing() as d:
        d["tracks"] = [t for t in d["tracks"] if t.get("id") != entry["id"]] + [entry]


def remove(track_id: str, pid: str) -> str | None:
    """Take a song out of a profile's library. The last profile to have it sends it to the trash: returns its trash id
    then, or None while others keep the song."""
    with library.editing() as d:
        track = shares.require(d["tracks"], track_id, pid, "Song not found.")
        owners = track.get("owners")
        if shares.take(track, pid):
            return None
        # the trash tells whose song it was
        track["owners"] = owners or {pid: 0}
        index = d["tracks"].index(track)
        d["tracks"].remove(track)
        positions = []
        for pl in d.get("playlists", []):
            if track_id in pl.get("tracks", []):
                positions.append((pl["id"], pl["tracks"].index(track_id)))
                pl["tracks"].remove(track_id)
    return trash.put(track, index, positions)


def fetch_cover(url: str, name: str) -> str:
    """Download a Deezer cover into covers/; returns its path or "" (never raises)."""
    try:
        host = (urllib.parse.urlparse(url).hostname or "").lower()
        if not url.startswith("https://") or not any(host == h or host.endswith("." + h) for h in DEEZER_HOSTS):
            return ""
        image = net.fetch_image(url)
        return storage.save_bytes(f"covers/{name}-dz{int(time.time())}.{image[1]}", image[0]) if image else ""
    except net.FETCH_ERRORS:
        return ""


def _clean_fields(fields: JsonObject) -> dict[str, str]:
    clean = {}
    for key, limit in EDITABLE_FIELDS.items():
        if key in fields:
            value = " ".join(str(fields[key] or "").split())[:limit]
            if key in ("title", "artist") and not value:
                raise ValueError("Title and artist can't be empty.")
            clean[key] = value
    return clean


def update(track_id: str, fields: JsonObject, cover_url: str = "", artist_id: int | None = None) -> JsonObject | None:
    """Edit title / artist / album, and the cover when a Deezer cover_url is given. Returns the track or None."""
    clean = _clean_fields(fields)
    if not library.find_track(track_id):
        return None
    new_cover = fetch_cover(cover_url, track_id) if cover_url else ""
    old_cover = None
    with library.LOCK:
        d = library.load()
        track = next((t for t in d["tracks"] if t.get("id") == track_id), None)
        if track is None:
            storage.remove_library_file("covers", new_cover)
            return None
        track.update(clean)
        if new_cover:
            old_cover, track["cover"] = track.get("cover"), new_cover
        library.save(d)
    if old_cover and old_cover != new_cover and not any(t.get("cover") == old_cover for t in library.tracks()):
        storage.remove_library_file("covers", old_cover)
    if "artist" in clean or artist_id:
        threading.Thread(target=artists.fetch_photo, args=(track["artist"], artist_id), daemon=True).start()
    return track
