"""Access to yt-dlp: through two long-lived worker processes, or the yt-dlp program as a fallback."""

import json
import os
import queue
import shutil
import subprocess
import sys
import threading
import time

from ..core.config import CFG

APP_NODE = "/opt/beaglemusic/node/bin/node"
PACKAGE_PARENT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
node_status = {"found": "", "need": 22}
_state_cache = {"t": 0.0, "v": None}
_runtime_cache = {"t": 0.0, "v": None}


class Worker:
    """A ytworker child process, killed and restarted when YouTube stops answering."""

    START_TIMEOUT = 120
    RETRY_AFTER_FAILURE_S = 60

    def __init__(self, name):
        self.name = name
        self.lock = threading.Lock()
        self.proc = None
        self.replies = None
        self.info = None
        self.failed_at = 0.0

    def alive(self):
        return self.proc is not None and self.proc.poll() is None

    def _pump(self, proc, replies):
        for line in proc.stdout:
            try:
                replies.put(json.loads(line))
            except ValueError:
                pass
        replies.put(None)

    def _start(self):
        self.proc = subprocess.Popen(
            [sys.executable, "-m", "beaglemusic.youtube.ytworker"],
            cwd=PACKAGE_PARENT,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        self.replies = queue.Queue()
        threading.Thread(target=self._pump, args=(self.proc, self.replies), daemon=True).start()
        msg = self._next(self.START_TIMEOUT)
        if "fatal" in msg:
            self.kill()
            raise RuntimeError(msg["fatal"])
        self.info = msg["ready"]
        print(f"yt-dlp {self.info['version']} ready ({self.name} worker, pid {self.proc.pid})", flush=True)

    def _next(self, timeout):
        try:
            msg = self.replies.get(timeout=timeout)
        except queue.Empty:
            raise TimeoutError from None
        if msg is None:
            raise RuntimeError("the yt-dlp process stopped")
        return msg

    def kill(self):
        if self.proc is not None:
            try:
                self.proc.kill()
                self.proc.wait(timeout=10)
            except (OSError, subprocess.TimeoutExpired):
                pass
            for pipe in (self.proc.stdin, self.proc.stdout):
                try:
                    pipe.close()
                except OSError:
                    pass
        self.proc = None

    def ensure(self):
        """Worker info once started, or None when yt_dlp cannot be imported."""
        if self.info and self.alive():
            return self.info
        if time.time() - self.failed_at < self.RETRY_AFTER_FAILURE_S:
            return None
        with self.lock:
            if not self.alive():
                try:
                    self._start()
                except Exception as e:
                    self.failed_at = time.time()
                    print(f"yt-dlp worker unavailable ({e}): falling back to the yt-dlp program", flush=True)
                    return None
        return self.info

    def call(self, op, req, timeout, on_event=None):
        """timeout is the longest silence allowed: every progress event restarts it."""
        with self.lock:
            if not self.alive():
                self._start()
            self.proc.stdin.write(json.dumps(dict(req, op=op), ensure_ascii=False) + "\n")
            self.proc.stdin.flush()
            while True:
                try:
                    msg = self._next(timeout)
                except TimeoutError:
                    self.kill()
                    print(f"yt-dlp ({self.name}) silent for {timeout} s: worker killed", flush=True)
                    raise RuntimeError(
                        f"YouTube stopped responding (over {timeout} s). Try again in a moment."
                    ) from None
                except RuntimeError:
                    self.kill()
                    raise
                if "event" in msg:
                    if on_event:
                        on_event(msg["event"])
                elif "error" in msg:
                    raise RuntimeError("yt-dlp : " + msg["error"])
                else:
                    return msg.get("result")


# Separate workers so that a 50-second download never blocks a search.
queries = Worker("search")
downloads = Worker("download")


def info():
    return queries.ensure()


def start_workers():
    threading.Thread(target=lambda: (queries.ensure(), downloads.ensure()), daemon=True).start()


def js_runtime():
    """The --js-runtimes value yt-dlp needs to solve YouTube's JavaScript challenges, or None.
    Kept like state(): the board status panel asks for it on every refresh."""
    cached = _runtime_cache["v"]
    if time.time() - _runtime_cache["t"] < (600 if cached else 60):
        return cached
    v = _find_js_runtime()
    _runtime_cache.update(t=time.time(), v=v)
    return v


def _find_js_runtime():
    for exe, key in (("deno", "deno"), ("qjs", "quickjs"), ("quickjs", "quickjs")):
        path = shutil.which(exe)
        if path:
            return key if key == "deno" else f"{key}:{path}"
    need = int((info() or {}).get("node_min") or 22)
    node_status.update(found="", need=need)
    for path in (APP_NODE, shutil.which("node"), shutil.which("nodejs")):
        if not path or not os.access(path, os.X_OK):
            continue
        try:
            version = (
                subprocess.run([path, "--version"], capture_output=True, timeout=10, check=False)
                .stdout.decode()
                .strip()
            )
            node_status["found"] = node_status["found"] or version
            if int(version.lstrip("v").split(".")[0]) >= need:
                return "node:" + path
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    return None


def node_problem():
    found = f" (the board has Node {node_status['found']})" if node_status["found"] else ""
    return f"yt-dlp needs Node {node_status['need']} or later{found}"


def state():
    """(ok, reason, (program, js_runtime)), kept 10 min when ok (checking costs ~0.3 s on the board), else 1 min."""
    cached = _state_cache["v"]
    ttl = 600 if cached and cached[0] else 60
    if cached and time.time() - _state_cache["t"] < ttl:
        return cached
    lib = info()
    exe = shutil.which(CFG["ytdlp"])
    if not lib and not exe:
        v = (
            False,
            "yt-dlp is not installed on the board. It also needs a recent Debian: see the README.",
            None,
        )
    elif not lib and not _program_runs(exe):
        v = (False, "yt-dlp is installed but does not start on this system (Debian too old).", None)
    else:
        rt = js_runtime()
        v = (True, "", (exe, rt)) if rt else (False, node_problem() + ". Run install.sh again.", None)
    _state_cache.update(t=time.time(), v=v)
    return v


def require():
    ok, why, tools = state()
    if not ok:
        raise RuntimeError(why)
    return tools


def _program_runs(exe):
    try:
        return subprocess.run([exe, "--version"], capture_output=True, timeout=30, check=False).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def options(runtime, **extra):
    name, _, path = runtime.partition(":")
    return dict({"socket_timeout": 30, "js_runtimes": {name: {"path": path} if path else {}}}, **extra)


def last_line(stderr):
    return (stderr.decode("utf-8", "replace").strip().splitlines() or ["failed"])[-1][:200]


def flat(url, n, timeout=90):
    """The first n entries of a YouTube listing page, without per-video details."""
    exe, rt = require()
    if info():
        return queries.call("flat", {"url": url, "n": n, "opts": options(rt)}, timeout)
    r = subprocess.run(
        [exe, "--flat-playlist", "--dump-json", "--no-warnings", "--playlist-end", str(n), "--js-runtimes", rt, url],
        capture_output=True,
        timeout=timeout,
        check=False,
    )
    entries = []
    for line in r.stdout.decode("utf-8", "replace").splitlines():
        try:
            entries.append(json.loads(line))
        except ValueError:
            pass
    if r.returncode != 0 and not entries:
        raise RuntimeError("yt-dlp : " + last_line(r.stderr))
    return entries
