"""Access to yt-dlp: through two long-lived worker processes, or the yt-dlp program as a fallback."""

import json
import os
import queue
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from typing import Any, Generic, TypeVar, cast

from ..core.config import CFG
from ..core.types import JsonObject
from .ytworker import ERROR_MAX, NODE_MIN_DEFAULT

APP_NODE = "/opt/beaglemusic/node/bin/node"
PACKAGE_PARENT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
# Checking yt-dlp and Node starts programs that take 0.3 to 3 s on the board: a good answer is kept 10 min, a bad one
# 1 min, so that a fix shows up soon.
GOOD_ANSWER_KEPT_S, BAD_ANSWER_KEPT_S = 600, 60
SOCKET_TIMEOUT_S = 30

# (ok, reason when not, (yt-dlp program or None, --js-runtimes value) when ok)
State = tuple[bool, str, tuple[str | None, str] | None]

node_status: JsonObject = {"found": "", "need": NODE_MIN_DEFAULT}

T = TypeVar("T")


class Kept(Generic[T]):
    """A value slow to work out, kept GOOD_ANSWER_KEPT_S when good and BAD_ANSWER_KEPT_S otherwise. Past that, the
    value kept is still answered at once while a thread works it out again: only the very first request waits."""

    def __init__(self, work_out: Callable[[], T], is_good: Callable[[T], bool]) -> None:
        self.work_out, self.is_good = work_out, is_good
        self.value: T | None = None
        self.at = 0.0
        self.refreshing = threading.Lock()

    def get(self) -> T:
        if not self.at:
            return self.refresh()
        kept_s = GOOD_ANSWER_KEPT_S if self.is_good(cast(T, self.value)) else BAD_ANSWER_KEPT_S
        if time.time() - self.at >= kept_s and self.refreshing.acquire(blocking=False):
            threading.Thread(target=self._refresh_in_background, daemon=True).start()
        return cast(T, self.value)

    def refresh(self) -> T:
        value = self.work_out()
        self.value, self.at = value, time.time()
        return value

    def _refresh_in_background(self) -> None:
        try:
            self.refresh()
        finally:
            self.refreshing.release()


class Worker:
    """A ytworker child process, killed and restarted when YouTube stops answering."""

    START_TIMEOUT = 120
    RETRY_AFTER_FAILURE_S = 60

    def __init__(self, name: str) -> None:
        self.name = name
        self.lock = threading.Lock()
        self.proc: subprocess.Popen[str] | None = None
        self.replies: queue.Queue[JsonObject | None] = queue.Queue()
        self.info: JsonObject | None = None
        self.failed_at = 0.0

    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    @staticmethod
    def _pump(proc: subprocess.Popen[str], replies: queue.Queue[JsonObject | None]) -> None:
        assert proc.stdout is not None
        for line in proc.stdout:
            try:
                replies.put(json.loads(line))
            except ValueError:
                # not an answer: a library that wrote to stdout despite the worker sending prints to stderr
                continue
        replies.put(None)

    def _start(self) -> subprocess.Popen[str]:
        proc = subprocess.Popen(
            [sys.executable, "-m", "beaglemusic.youtube.ytworker"],
            cwd=PACKAGE_PARENT,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        self.proc, self.replies = proc, queue.Queue()
        threading.Thread(target=self._pump, args=(proc, self.replies), daemon=True).start()
        msg = self._next(self.START_TIMEOUT)
        if "fatal" in msg:
            self.kill()
            raise RuntimeError(msg["fatal"])
        self.info = msg["ready"]
        print(f"yt-dlp {msg['ready']['version']} ready ({self.name} worker, pid {proc.pid})", flush=True)
        return proc

    def _next(self, timeout: float) -> JsonObject:
        try:
            msg = self.replies.get(timeout=timeout)
        except queue.Empty:
            raise TimeoutError from None
        if msg is None:
            raise RuntimeError("the yt-dlp process stopped")
        return msg

    def kill(self) -> None:
        proc, self.proc = self.proc, None
        if proc is None:
            return
        try:
            proc.kill()
            proc.wait(timeout=10)
        except (OSError, subprocess.TimeoutExpired) as e:
            print(f"yt-dlp ({self.name}) worker may still run: {e}", flush=True)
        for pipe in (proc.stdin, proc.stdout):
            if pipe is not None:
                try:
                    pipe.close()
                except OSError:
                    # the process is dead: a pipe that fails to flush has nobody left to read it
                    continue

    def ensure(self) -> JsonObject | None:
        """Worker info once started, or None when yt_dlp cannot be imported."""
        if self.info and self.alive():
            return self.info
        if time.time() - self.failed_at < self.RETRY_AFTER_FAILURE_S:
            return None
        with self.lock:
            if self.alive():
                return self.info
            try:
                self._start()
            except (OSError, RuntimeError, KeyError) as e:
                self.failed_at = time.time()
                print(f"yt-dlp worker unavailable ({e}): falling back to the yt-dlp program", flush=True)
                return None
        return self.info

    def call(
        self, op: str, req: JsonObject, timeout: float, on_event: Callable[[JsonObject], None] | None = None
    ) -> Any:
        """timeout is the longest silence allowed: every progress event restarts it."""
        with self.lock:
            proc = self.proc if self.proc is not None and self.alive() else self._start()
            assert proc.stdin is not None
            proc.stdin.write(json.dumps(dict(req, op=op), ensure_ascii=False) + "\n")
            proc.stdin.flush()
            while True:
                msg = self._answer_or_kill(timeout)
                if "event" not in msg:
                    break
                if on_event:
                    on_event(msg["event"])
        if "error" in msg:
            raise RuntimeError("yt-dlp : " + msg["error"])
        return msg.get("result")

    def _answer_or_kill(self, timeout: float) -> JsonObject:
        try:
            return self._next(timeout)
        except TimeoutError:
            self.kill()
            print(f"yt-dlp ({self.name}) silent for {timeout} s: worker killed", flush=True)
            raise RuntimeError(f"YouTube stopped responding (over {timeout} s). Try again in a moment.") from None
        except RuntimeError:
            self.kill()
            raise


# Separate workers so that a 50-second download never blocks a search.
queries = Worker("search")
downloads = Worker("download")


def info() -> JsonObject | None:
    return queries.ensure()


def start_workers() -> None:
    """Starts the workers, then checks yt-dlp, so that the first look at the Add page does not wait for it."""
    threading.Thread(target=lambda: (queries.ensure(), downloads.ensure(), state()), daemon=True).start()


def js_runtime() -> str | None:
    """The --js-runtimes value yt-dlp needs to solve YouTube's JavaScript challenges, or None.
    Kept like state(): the board status panel asks for it on every refresh."""
    return _js_runtime.get()


def _node_version(path: str) -> str:
    try:
        run = subprocess.run([path, "--version"], capture_output=True, timeout=10, check=False)
    except (OSError, subprocess.SubprocessError):
        return ""
    return run.stdout.decode().strip()


def _major(version: str) -> int:
    head = version.lstrip("v").split(".")[0]
    return int(head) if head.isdigit() else 0


def _find_js_runtime() -> str | None:
    for exe, key in (("deno", "deno"), ("qjs", "quickjs"), ("quickjs", "quickjs")):
        path = shutil.which(exe)
        if path:
            return key if key == "deno" else f"{key}:{path}"
    need = int((info() or {}).get("node_min") or NODE_MIN_DEFAULT)
    node_status.update(found="", need=need)
    for path in (APP_NODE, shutil.which("node"), shutil.which("nodejs")):
        if not path or not os.access(path, os.X_OK):
            continue
        version = _node_version(path)
        node_status["found"] = node_status["found"] or version
        if _major(version) >= need:
            return "node:" + path
    return None


def node_problem() -> str:
    found = f" (the board has Node {node_status['found']})" if node_status["found"] else ""
    return f"yt-dlp needs Node {node_status['need']} or later{found}"


def state() -> State:
    """Whether yt-dlp can be used, kept GOOD_ANSWER_KEPT_S or BAD_ANSWER_KEPT_S."""
    return _state.get()


def _check_state() -> State:
    lib = info()
    exe = shutil.which(CFG["ytdlp"])
    if not lib and not exe:
        return False, "yt-dlp is not installed on the board. It also needs a recent Debian: see the README.", None
    if not lib and not _program_runs(exe):
        return False, "yt-dlp is installed but does not start on this system (Debian too old).", None
    runtime = js_runtime()
    if not runtime:
        return False, node_problem() + ". Run install.sh again.", None
    return True, "", (exe, runtime)


_js_runtime: Kept[str | None] = Kept(_find_js_runtime, bool)
_state: Kept[State] = Kept(_check_state, lambda found: found[0])


def require() -> tuple[str | None, str]:
    ok, why, tools = state()
    if not ok or tools is None:
        raise RuntimeError(why)
    return tools


def _program_runs(exe: str | None) -> bool:
    if not exe:
        return False
    try:
        return subprocess.run([exe, "--version"], capture_output=True, timeout=30, check=False).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def options(runtime: str, **extra: object) -> JsonObject:
    name, _, path = runtime.partition(":")
    return dict({"socket_timeout": SOCKET_TIMEOUT_S, "js_runtimes": {name: {"path": path} if path else {}}}, **extra)


def last_line(stderr: bytes) -> str:
    return (stderr.decode("utf-8", "replace").strip().splitlines() or ["failed"])[-1][:ERROR_MAX]


def flat(url: str, n: int, timeout: float = 90) -> list[JsonObject]:
    """The first n entries of a YouTube listing page, without per-video details."""
    exe, runtime = require()
    if info():
        return queries.call("flat", {"url": url, "n": n, "opts": options(runtime)}, timeout)
    if not exe:
        raise RuntimeError("yt-dlp is not installed on the board.")
    return _flat_with_program(exe, runtime, url, n, timeout)


def _flat_with_program(exe: str, runtime: str, url: str, n: int, timeout: float) -> list[JsonObject]:
    args = [exe, "--flat-playlist", "--dump-json", "--no-warnings", "--playlist-end", str(n), "--js-runtimes", runtime]
    r = subprocess.run([*args, url], capture_output=True, timeout=timeout, check=False)
    entries = []
    for line in r.stdout.decode("utf-8", "replace").splitlines():
        try:
            entries.append(json.loads(line))
        except ValueError:
            # yt-dlp prints one JSON entry per line, and a warning now and then
            continue
    if r.returncode != 0 and not entries:
        raise RuntimeError("yt-dlp : " + last_line(r.stderr))
    return entries
