"""Child process that keeps yt_dlp imported (starting yt-dlp costs 2.6 s on the board).

Protocol: one JSON request per line on stdin; JSON lines on stdout: {"ready"} once, then
{"event"} while working and {"result"} or {"error"} per request. Imports nothing from the package.
"""

import importlib.util
import json
import os
import re
import sys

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

_session = {"opts": None, "ydl": None, "left": 0}


class Log:
    def debug(self, msg):
        pass

    info = debug

    def warning(self, msg):
        print(f"yt-dlp: {msg}", file=sys.stderr, flush=True)

    error = warning


def node_min_version():
    try:
        from yt_dlp.utils._jsruntime import NodeJsRuntime

        return int(NodeJsRuntime.MIN_SUPPORTED_VERSION[0])
    except Exception:
        return 22


def enable_player_cache():
    try:
        from yt_dlp.extractor.youtube.jsc._builtin.ejs import EJSBaseJCP
    except Exception:
        return
    if hasattr(EJSBaseJCP, "_ENABLE_PREPROCESSED_PLAYER_CACHE"):
        EJSBaseJCP._ENABLE_PREPROCESSED_PLAYER_CACHE = True


def trim_player_cache(folder, version, keep=PLAYERS_KEPT):
    """Keep the latest analysed players, and none made by another yt-dlp version."""
    try:
        paths = [os.path.join(folder, n) for n in os.listdir(folder) if n.startswith("player")]
        paths.sort(key=os.path.getmtime, reverse=True)
        for i, path in enumerate(paths):
            with open(path, encoding="utf-8") as f:
                current = f'"{version}"' in f.read(100)
            if i >= keep or not current:
                os.remove(path)
    except OSError:
        pass


def player_folder(yt_dlp):
    try:
        return os.path.join(yt_dlp.YoutubeDL({"quiet": True}, auto_init=False).cache._get_root_dir(), PLAYER_CACHE)
    except Exception:
        return ""


def flat(yt_dlp, opts, req):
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


def download(yt_dlp, opts, req, send):
    last = [-1]

    def progress(d):
        total = d.get("total_bytes") or d.get("total_bytes_estimate")
        if d.get("status") == "downloading" and total:
            pct = min(100, int(d.get("downloaded_bytes", 0) * 100 / total))
            if pct != last[0]:
                last[0] = pct
                send({"event": {"progress": pct}})

    with yt_dlp.YoutubeDL(dict(opts, progress_hooks=[progress])) as y:
        raw = y.extract_info(req["url"], download=False)
        meta = {k: v for k, v in y.sanitize_info(raw).items() if k not in UNUSED_METADATA}
        send({"event": {"meta": {"id": meta.get("id"), "title": meta.get("title")}}})
        # Reuses the extracted info: a second extract would mean a second round of YouTube requests.
        y.process_ie_result(raw, download=True)
    return meta


def main():
    out = sys.stdout
    sys.stdout = sys.stderr

    def send(obj):
        out.write(json.dumps(obj, ensure_ascii=False, default=str) + "\n")
        out.flush()

    try:
        import yt_dlp
    except Exception as e:
        send({"fatal": f"yt_dlp cannot be imported: {e}"})
        return
    send(
        {
            "ready": {
                "version": yt_dlp.version.__version__,
                "node_min": node_min_version(),
                "ejs": importlib.util.find_spec("yt_dlp_ejs") is not None,
            }
        }
    )
    enable_player_cache()
    players, version = player_folder(yt_dlp), yt_dlp.version.__version__
    trim_player_cache(players, version)
    for line in sys.stdin:
        try:
            req = json.loads(line)
            opts = dict(req.get("opts") or {}, logger=Log(), quiet=True, no_warnings=True, noprogress=True)
            if req["op"] == "flat":
                send({"result": flat(yt_dlp, opts, req)})
            elif req["op"] == "download":
                try:
                    result = download(yt_dlp, opts, req, send)
                except Exception as e:
                    if PLAYER_ERROR_RE.search(str(e)):
                        trim_player_cache(players, version, keep=0)
                    raise
                send({"result": result})
                trim_player_cache(players, version)
            else:
                send({"error": "unknown operation"})
        except Exception as e:
            msg = re.sub(r"^ERROR:\s*", "", str(e).strip())
            send({"error": (msg.splitlines() or ["failed"])[-1][:300]})


if __name__ == "__main__":
    main()
