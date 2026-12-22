"""Child process that keeps yt_dlp imported (starting yt-dlp costs 2.6 s on the board).

Protocol: one JSON request per line on stdin; JSON lines on stdout: {"ready"} once, then
{"event"} while working and {"result"} or {"error"} per request. Imports nothing from the package.
"""

import importlib.util
import json
import os
import re
import sys
from collections.abc import Callable
from dataclasses import dataclass
from types import ModuleType
from typing import Any

# what core.types names JsonObject: this module imports nothing from the package
JsonObject = dict[str, Any]
Send = Callable[[JsonObject], None]

UNUSED_METADATA = (
    "formats",
    "requested_formats",
    "thumbnails",
    "automatic_captions",
    "subtitles",
    "heatmap",
    "requested_downloads",
    "_format_sort_fields",
    "http_headers",
    "chapters",
)

# Analysing YouTube's player takes Node 35 s on the board, and the result (4 MB) serves every video until
# YouTube publishes a new player. yt-dlp can cache it but leaves that off, for lack of a clean-up.
PLAYER_CACHE = "challenge-solver"
PLAYERS_KEPT = 3
# Errors a bad cached player can cause: the next attempt then analyses the player again.
PLAYER_ERROR_RE = re.compile(r"format is not available|challenge|HTTP Error 403", re.I)
# Building a YoutubeDL takes 0.8 s on the board. It is renewed now and then so that it cannot grow forever.
SEARCHES_PER_SESSION = 50
# the last line of an error, as long as the page shows it
ERROR_MAX = 300
NODE_MIN_DEFAULT = 22

_session: JsonObject = {"opts": None, "ydl": None, "left": 0}


class Log:
    """yt-dlp's logger: its debug and info lines are dropped, the rest goes to the journal."""

    def debug(self, msg: str) -> None:
        pass

    info = debug

    def warning(self, msg: str) -> None:
        print(f"yt-dlp: {msg}", file=sys.stderr, flush=True)

    error = warning


def node_min_version() -> int:
    try:
        from yt_dlp.utils._jsruntime import NodeJsRuntime

        return int(NodeJsRuntime.MIN_SUPPORTED_VERSION[0])
    except (ImportError, AttributeError, LookupError, ValueError, TypeError):
        # a private part of yt-dlp, which may move: the version it asked for when this was written
        return NODE_MIN_DEFAULT


def enable_player_cache() -> None:
    try:
        from yt_dlp.extractor.youtube.jsc._builtin.ejs import EJSBaseJCP
    except ImportError:
        return
    if hasattr(EJSBaseJCP, "_ENABLE_PREPROCESSED_PLAYER_CACHE"):
        EJSBaseJCP._ENABLE_PREPROCESSED_PLAYER_CACHE = True


def trim_player_cache(folder: str, version: str, keep: int = PLAYERS_KEPT) -> None:
    """Keep the latest analysed players, and none made by another yt-dlp version."""
    if not os.path.isdir(folder):
        return
    try:
        paths = [os.path.join(folder, n) for n in os.listdir(folder) if n.startswith("player")]
        paths.sort(key=os.path.getmtime, reverse=True)
        for i, path in enumerate(paths):
            with open(path, encoding="utf-8") as f:
                current = f'"{version}"' in f.read(100)
            if i >= keep or not current:
                os.remove(path)
    except OSError as e:
        print(f"Player cache not trimmed: {e}", file=sys.stderr, flush=True)


def player_folder(yt_dlp: ModuleType) -> str:
    try:
        return os.path.join(yt_dlp.YoutubeDL({"quiet": True}, auto_init=False).cache._get_root_dir(), PLAYER_CACHE)
    except (AttributeError, TypeError, OSError):
        # a private part of yt-dlp: without it, analysed players are not trimmed
        return ""


def flat(yt_dlp: ModuleType, opts: JsonObject, req: JsonObject) -> list[JsonObject]:
    key = json.dumps(req.get("opts"), sort_keys=True)
    y, left = _session["ydl"], _session["left"]
    _session["ydl"] = None  # not reused after an error
    if y is None or left <= 0 or _session["opts"] != key:
        if y is not None:
            y.close()
        y, left = yt_dlp.YoutubeDL(dict(opts, extract_flat="in_playlist")), SEARCHES_PER_SESSION
    y.params["playlistend"] = req["n"]
    info = y.extract_info(req["url"], download=False) or {}
    entries = [e for e in info.get("entries") or [] if e]
    _session.update(opts=key, ydl=y, left=left - 1)
    return entries


@dataclass(frozen=True)
class Context:
    """What every request needs: yt_dlp, the way back to the service, and the folder of analysed players."""

    yt_dlp: ModuleType
    send: Send
    players: str

    @property
    def version(self) -> str:
        return self.yt_dlp.version.__version__


def download(ctx: Context, opts: JsonObject, req: JsonObject) -> JsonObject:
    last = [-1]

    def progress(status: JsonObject) -> None:
        total = status.get("total_bytes") or status.get("total_bytes_estimate")
        if status.get("status") != "downloading" or not total:
            return
        pct = min(100, int(status.get("downloaded_bytes", 0) * 100 / total))
        if pct != last[0]:
            last[0] = pct
            ctx.send({"event": {"progress": pct}})

    with ctx.yt_dlp.YoutubeDL(dict(opts, progress_hooks=[progress])) as y:
        raw = y.extract_info(req["url"], download=False)
        meta = {k: v for k, v in y.sanitize_info(raw).items() if k not in UNUSED_METADATA}
        ctx.send({"event": {"meta": {"id": meta.get("id"), "title": meta.get("title")}}})
        # Reuses the extracted info: a second extract would mean a second round of YouTube requests.
        y.process_ie_result(raw, download=True)
    return meta


def _download(ctx: Context, opts: JsonObject, req: JsonObject) -> JsonObject:
    try:
        result = download(ctx, opts, req)
    except Exception as e:  # whatever yt-dlp raised goes back to the service, after this clean-up
        if PLAYER_ERROR_RE.search(str(e)):
            trim_player_cache(ctx.players, ctx.version, keep=0)
        raise
    trim_player_cache(ctx.players, ctx.version)
    return result


def _answer(ctx: Context, line: str) -> None:
    """One request from the service. yt-dlp raises many kinds of errors: each one goes back as a message, and the
    worker stays up for the next request."""
    try:
        req = json.loads(line)
        opts = dict(req.get("opts") or {}, logger=Log(), quiet=True, no_warnings=True, noprogress=True)
        if req["op"] == "flat":
            ctx.send({"result": flat(ctx.yt_dlp, opts, req)})
        elif req["op"] == "download":
            ctx.send({"result": _download(ctx, opts, req)})
        else:
            ctx.send({"error": "unknown operation"})
    except Exception as e:  # noqa: BLE001 (see the docstring)
        msg = re.sub(r"^ERROR:\s*", "", str(e).strip())
        ctx.send({"error": (msg.splitlines() or ["failed"])[-1][:ERROR_MAX]})


def main() -> None:
    out = sys.stdout
    # whatever yt-dlp prints must not mix with the answers
    sys.stdout = sys.stderr

    def send(obj: JsonObject) -> None:
        out.write(json.dumps(obj, ensure_ascii=False, default=str) + "\n")
        out.flush()

    try:
        import yt_dlp
    except Exception as e:  # noqa: BLE001 (a broken install can raise anything on import: the service must hear why)
        send({"fatal": f"yt_dlp cannot be imported: {e}"})
        return
    version = yt_dlp.version.__version__
    ejs = importlib.util.find_spec("yt_dlp_ejs") is not None
    send({"ready": {"version": version, "node_min": node_min_version(), "ejs": ejs}})
    enable_player_cache()
    ctx = Context(yt_dlp, send, player_folder(yt_dlp))
    trim_player_cache(ctx.players, version)
    for line in sys.stdin:
        _answer(ctx, line)


if __name__ == "__main__":
    main()
