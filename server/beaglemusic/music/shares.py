"""Whose library each song and playlist is in.

The board keeps one copy of a song, whoever asked for it. In library.json, its "owners" maps each profile that has it
to when it was added (in ms, 0 for songs from before libraries were separate). Playlists have the same field.
"""

import time

from ..core.errors import NotFound
from ..core.types import JsonObject
from . import library


def _now_ms() -> int:
    return int(time.time() * 1000)


def belongs(item: JsonObject, pid: str) -> bool:
    """Songs without owners wait for claim(): until then they are everyone's."""
    owners = item.get("owners")
    return owners is None or pid in owners


def give(item: JsonObject, pid: str) -> None:
    """Put a song or a playlist in a profile's library; one already there keeps its date."""
    item["owners"] = item.get("owners") or {}
    item["owners"].setdefault(pid, _now_ms())


def take(item: JsonObject, pid: str) -> bool:
    """Take it out of a profile's library. Returns whether another profile still has it."""
    item["owners"] = {p: added for p, added in (item.get("owners") or {}).items() if p != pid}
    return bool(item["owners"])


def tracks_of(pid: str) -> list[JsonObject]:
    """A profile's songs, the latest added last."""
    mine = [t for t in library.tracks() if belongs(t, pid)]
    return sorted(mine, key=lambda t: (t.get("owners") or {}).get(pid, 0))


def add_track(track_id: str, pid: str) -> JsonObject | None:
    """Add a song the board has to a profile's library. Returns the song, or None when the board does not have it."""
    if not library.find_track(track_id):
        return None
    with library.editing() as lib:
        track = next((t for t in lib["tracks"] if t.get("id") == track_id), None)
        if track is not None:
            give(track, pid)
    return track


def _items(lib: JsonObject) -> list[JsonObject]:
    return [*lib["tracks"], *lib.get("playlists", [])]


def claim(pids: list[str]) -> None:
    """Songs and playlists from before libraries were separate were everyone's: each profile keeps them all."""
    if not pids or all("owners" in item for item in _items(library.read())):
        return
    with library.editing() as lib:
        for item in _items(lib):
            item.setdefault("owners", dict.fromkeys(pids, 0))


def claim_all(pid: str) -> None:
    """The only profile of the board gets the songs that nobody has."""
    with library.editing() as lib:
        for item in _items(lib):
            if not item.get("owners"):
                item["owners"] = {pid: 0}


def library_of(pid: str) -> JsonObject:
    """What put_back() needs to rebuild the library of a profile about to be deleted."""
    lib = library.read()
    return {
        "tracks": {t["id"]: t["owners"][pid] for t in lib["tracks"] if pid in (t.get("owners") or {})},
        "playlists": [pl for pl in lib.get("playlists", []) if pid in (pl.get("owners") or {})],
    }


def put_back(pid: str, kept: JsonObject) -> None:
    """Rebuild the library of a restored profile, without the songs that left the board meanwhile."""
    with library.editing() as lib:
        on_board = {t["id"]: t for t in lib["tracks"]}
        for track_id, added in kept["tracks"].items():
            if track_id in on_board:
                on_board[track_id]["owners"] = {**(on_board[track_id].get("owners") or {}), pid: added}
        playlists = lib.setdefault("playlists", [])
        for old in kept["playlists"]:
            playlist = next((pl for pl in playlists if pl["id"] == old["id"]), None)
            if playlist is None:
                playlist = {**old, "owners": {}, "tracks": [t for t in old["tracks"] if t in on_board]}
                playlists.append(playlist)
            playlist["owners"] = {**(playlist.get("owners") or {}), pid: old["owners"][pid]}


def forget(pid: str) -> None:
    """A profile is deleted. Its songs stay on the board, where others can add them; the playlists only it had go."""
    with library.editing() as lib:
        for track in lib["tracks"]:
            if pid in (track.get("owners") or {}):
                take(track, pid)
        playlists = lib.get("playlists", [])
        gone = [pl for pl in playlists if pid in (pl.get("owners") or {}) and not take(pl, pid)]
        if gone:
            lib["playlists"] = [pl for pl in playlists if pl not in gone]


def require(items: list[JsonObject], item_id: str, pid: str, missing: str) -> JsonObject:
    """The song or playlist of a profile's library with this id."""
    item = next((x for x in items if x.get("id") == item_id and belongs(x, pid)), None)
    if item is None:
        raise NotFound(missing)
    return item
