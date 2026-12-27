#!/usr/bin/env python3
"""Run BeagleMusic locally (Windows, macOS, Linux, WSL) with the same page and server as on the board.

    python scripts/dev.py  ->  http://localhost:8888

The page is built from site/ on every request (see bundle.py), so edits show up on reload.
Music, covers and profiles go to dev/.
Searching and downloading for real need  pip install -U yt-dlp  and Node 22+.
Optional YouTube API key:  YOUTUBE_API_KEY=... python scripts/dev.py
Other ports or folder (the browser tests use them):  PORT=8888 API_PORT=8890 BM_DEV_DIR=dev python scripts/dev.py
"""

import email.utils
import json
import mimetypes
import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import bundle
import csp

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
DEV = Path(os.environ.get("BM_DEV_DIR") or ROOT / "dev").resolve()
WWW = DEV / "www"
PORT = int(os.environ.get("PORT", "8888"))
API_PORT = int(os.environ.get("API_PORT", "8890"))
BUILT = {"index.html": bundle.page, "app.css": bundle.app_css, "app.js": bundle.app_js}
# named here: on Windows, mimetypes reads the registry, which may call a .js file text/plain
BUILT_TYPES = {
    "index.html": "text/html; charset=utf-8",
    "app.css": "text/css; charset=utf-8",
    "app.js": "text/javascript; charset=utf-8",
}
FROM_SITE = {"sw.js", "manifest.webmanifest", "apple-touch-icon.png", "icon-192.png", "icon-512.png"}


def prepare() -> tuple[dict[str, Any], Path]:
    if not WWW.exists():
        DEV.mkdir(parents=True, exist_ok=True)
        shutil.copytree(SITE, WWW)
        print("Working folder created:", DEV)
    cfg = DEV / "config.json"
    if not cfg.exists():
        cfg.write_text(
            json.dumps(
                {
                    "library_dir": str(WWW),
                    "data_dir": str(DEV / "data"),
                    "min_free_mb": 200,
                    "port": API_PORT,
                    "yt_cooldown_s": 10,
                    "youtube_api_key": "",
                },
                indent=2,
            ),
            encoding="utf-8",
        )
    conf = json.loads(cfg.read_text(encoding="utf-8"))
    conf["port"] = API_PORT
    if os.environ.get("YOUTUBE_API_KEY"):
        conf["youtube_api_key"] = os.environ["YOUTUBE_API_KEY"]
    run_cfg = DEV / "config.run.json"
    run_cfg.write_text(json.dumps(conf), encoding="utf-8")
    return conf, run_cfg


def content_type(path: Path) -> str:
    found = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    if path.suffix == ".js":  # see BUILT_TYPES
        found = "text/javascript"
    if path.suffix in (".html", ".webmanifest", ".json"):
        found += "; charset=utf-8"
    return found


class QuietServer(ThreadingHTTPServer):
    """A browser closes the connections it keeps open whenever it likes: that is no error worth a traceback."""

    def handle_error(self, request: socket.socket | tuple[bytes, socket.socket], client_address: Any) -> None:
        if not isinstance(sys.exc_info()[1], ConnectionError):
            super().handle_error(request, client_address)


class Front(BaseHTTPRequestHandler):
    """Stands in for nginx: static files with Range support, and /api/ forwarded to the Python server."""

    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        # every page load fetches dozens of files: the API server prints the errors that matter
        pass

    def reply(self, code: int, data: bytes, content_type: str, extra: Iterable[tuple[str, str]] = ()) -> None:
        self.send_response(code)
        for name, value in (("Content-Type", content_type), *extra):
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def proxy(self) -> None:
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n) if n else None
        headers = {k: v for k, v in self.headers.items() if k.lower() in ("content-type", "origin", "host")}
        req = urllib.request.Request(
            f"http://127.0.0.1:{API_PORT}{self.path}", data=body, method=self.command, headers=headers
        )
        kind = "application/json"
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                code, data, kind = r.status, r.read(), r.headers["Content-Type"]
        except urllib.error.HTTPError as e:
            code, data = e.code, e.read()
        except OSError as e:
            code, data = 502, json.dumps({"error": f"The Python server is not responding: {e}"}).encode()
        self.reply(code, data, kind)

    do_POST = do_DELETE = proxy

    def do_GET(self) -> None:
        if self.path.startswith("/api/"):
            self.proxy()
            return
        rel = urllib.parse.unquote(urllib.parse.urlparse(self.path).path).lstrip("/") or "index.html"
        if rel in BUILT:
            self.built(rel)
            return
        base = SITE if rel in FROM_SITE or rel.startswith("splash/") else WWW
        path = (base / rel).resolve()
        if base.resolve() not in path.parents or not path.is_file():
            self.reply(404, b"", "text/plain")
            return
        self.static(path)

    def static(self, path: Path) -> None:
        data = path.read_bytes()
        modified = email.utils.formatdate(path.stat().st_mtime, usegmt=True)
        extra = [*self.common(modified), ("Accept-Ranges", "bytes")]
        code = 200
        ranges = self.headers.get("Range")
        if ranges and ranges.startswith("bytes="):
            start, end = ranges.removeprefix("bytes=").split("-")
            first, last = int(start or 0), int(end) if end else len(data) - 1
            extra.append(("Content-Range", f"bytes {first}-{last}/{len(data)}"))
            code, data = 206, data[first : last + 1]
        self.reply(code, data, content_type(path), extra)

    def common(self, modified: str) -> list[tuple[str, str]]:
        return [
            ("Content-Security-Policy", csp.policy(bundle.page(str(SITE)))),
            ("X-Content-Type-Options", "nosniff"),
            ("Cache-Control", "no-cache"),
            ("Last-Modified", modified),
        ]

    def built(self, rel: str) -> None:
        """index.html, app.css or app.js put together from the parts in site/. The page takes the date of the newest
        part, so that checkUpdate() notices a change in any of them."""
        parts = [SITE / "index.html", *SITE.glob("css/*.css"), *SITE.glob("js/*.js")]
        modified = email.utils.formatdate(max(p.stat().st_mtime for p in parts), usegmt=True)
        text = BUILT[rel](str(SITE))
        self.reply(200, text.encode(), BUILT_TYPES[rel], self.common(modified))

    do_HEAD = do_GET


def main() -> None:
    conf, run_cfg = prepare()
    env = {**os.environ, "BM_CONFIG": str(run_cfg), "PYTHONIOENCODING": "utf-8"}
    api = subprocess.Popen([sys.executable, "-m", "beaglemusic"], cwd=ROOT / "server", env=env)
    time.sleep(1.0)
    if api.poll() is not None:
        sys.exit(f"The Python server did not start. Port {API_PORT} may already be in use.")
    server = QuietServer(("127.0.0.1", PORT), Front)
    has_ytdlp = shutil.which(conf.get("ytdlp") or "yt-dlp") is not None
    has_js = bool(shutil.which("node") or shutil.which("deno"))
    search = (
        "API key" if conf.get("youtube_api_key") else "yt-dlp" if has_ytdlp else "unavailable (pip install -U yt-dlp)"
    )
    download = "ready" if has_ytdlp and has_js else "unavailable (pip install -U yt-dlp, and Node 22+)"
    print(f"\n  BeagleMusic: http://localhost:{PORT}")
    print("  YouTube search:", search)
    print("  Downloads:     ", download)
    print("  Press Ctrl+C to stop.\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("Stopped.")
    finally:
        api.terminate()


if __name__ == "__main__":
    main()
