"""The "board status" panel: hardware, tools, update timer, background work, and alerts."""

import os
import re
import shutil
import ssl
import subprocess
import time
from collections.abc import Iterator
from datetime import date

from ..core.config import CFG
from ..core.types import JsonObject
from ..core.units import DAY_S, MB
from ..music import library
from ..youtube import ytdlp
from . import media, offsite, pageerrors

# systemctl takes a second or two on the board: its answers are kept this long
TIMER_CACHE_S = 300
_systemd_cache: JsonObject = {"t": 0.0, "v": {}}
Alert = tuple[str, str]


def _read(path: str) -> str:
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except OSError:
        return ""


def _systemctl_show(unit: str, props: list[str]) -> dict[str, str]:
    try:
        out = subprocess.run(
            ["systemctl", "show", unit, "--timestamp=unix"] + ["-p" + p for p in props],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=10,
            check=False,
        ).stdout.decode()
        return dict(line.split("=", 1) for line in out.splitlines() if "=" in line)
    except (OSError, subprocess.SubprocessError):
        return {}


def _timestamp(value: str | None) -> int | None:
    value = value or ""
    if value.startswith("@") and value[1:].isdigit():
        return int(value[1:])
    # Some properties ignore --timestamp=unix and stay as local time.
    m = re.search(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}", value)
    return int(time.mktime(time.strptime(m.group(0), "%Y-%m-%d %H:%M:%S"))) if m else None


def update_timer() -> JsonObject:
    """Last and next yt-dlp update from the systemd timer, cached 5 min; {} off the board."""
    if time.time() - _systemd_cache["t"] < TIMER_CACHE_S:
        return _systemd_cache["v"]
    v = {}
    if shutil.which("systemctl"):
        service = _systemctl_show("yt-dlp-update.service", ["Result", "ExecMainExitTimestamp", "LoadState"])
        timer = _systemctl_show("yt-dlp-update.timer", ["NextElapseUSecRealtime", "ActiveState"])
        if service.get("LoadState") == "loaded":
            v = {
                "update_last": _timestamp(service.get("ExecMainExitTimestamp")),
                "update_ok": service.get("Result") == "success",
                "update_next": _timestamp(timer.get("NextElapseUSecRealtime")),
                "timer_on": timer.get("ActiveState") == "active",
            }
    _systemd_cache.update(t=time.time(), v=v)
    return v


def _system() -> JsonObject:
    h = {}
    t = _read("/sys/class/thermal/thermal_zone0/temp").strip()
    h["temp_c"] = round(int(t) / 1000, 1) if t.lstrip("-").isdigit() else None
    h["load"] = round(os.getloadavg()[0], 2) if hasattr(os, "getloadavg") else None
    up = _read("/proc/uptime").split()
    h["uptime_s"] = int(float(up[0])) if up else None
    mem = {}
    for line in _read("/proc/meminfo").splitlines():
        parts = line.split()
        if len(parts) > 1 and parts[1].isdigit():
            mem[parts[0].rstrip(":")] = int(parts[1])
    h["mem_total_mb"] = mem.get("MemTotal", 0) // 1024 or None
    h["mem_free_mb"] = mem.get("MemAvailable", 0) // 1024 or None
    du = shutil.disk_usage(CFG["library_dir"])
    h["disk_total_mb"], h["disk_free_mb"] = int(du.total / MB), int(du.free / MB)
    return h


def _tools() -> JsonObject:
    lib = ytdlp.info()
    h = {
        "ytdlp": lib["version"] if lib else None,
        "ytdlp_mode": "worker" if lib else ("program" if shutil.which(CFG["ytdlp"]) else None),
        "ytdlp_workers": sum(w.alive() for w in (ytdlp.queries, ytdlp.downloads)),
        "node": bool(ytdlp.js_runtime()),
        "ffmpeg": bool(media.ffmpeg()),
    }
    if lib:
        h["ejs"] = bool(lib.get("ejs"))
    m = re.match(r"^(\d{4})\.(\d{2})\.(\d{2})", str(h["ytdlp"] or ""))
    if m:
        h["ytdlp_age_days"] = (date.today() - date(*map(int, m.groups()))).days
    return h


# made by install.sh, which also sets nginx to listen on this port
TLS_CERT = "/etc/beaglemusic/tls/server.crt"
HTTPS_PORT = 8443
# with "network": "tailscale": the certificate Tailscale gives for the board's name in the tailnet, renewed every day
# by a timer, and served on the usual HTTPS port
TS_CERT = "/etc/beaglemusic/tls/tailscale.crt"
TS_NAME = "/etc/beaglemusic/tls/tailscale.name"


def _tls() -> JsonObject:
    """The secure address and the days left on its certificate, when install.sh set one up."""
    if CFG.get("network") == "tailscale":
        cert = TS_CERT
        info: JsonObject = {"https_port": 443, "tls_auto": True, "https_host": _read(TS_NAME).strip() or None}
    else:
        cert, info = TLS_CERT, {"https_port": HTTPS_PORT}
    if not os.path.isfile(cert):
        return {}
    end = _cert_end(cert)
    return info if end is None else dict(info, tls_days=int((end - time.time()) // DAY_S))


# Running openssl took 0.2 to 0.5 s on the board, most of a status report. A certificate only changes when it is
# renewed, which writes its file again: its end is read once per version of the file.
_cert_ends: dict[tuple[str, float], float] = {}


def _cert_end(cert: str) -> float | None:
    """When the certificate in this file expires, in seconds since the epoch, or None when it cannot be read."""
    try:
        key = (cert, os.path.getmtime(cert))
        if key not in _cert_ends:
            r = subprocess.run(
                ["openssl", "x509", "-enddate", "-noout", "-in", cert],
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            _cert_ends.clear()
            _cert_ends[key] = ssl.cert_time_to_seconds(r.stdout.strip().partition("=")[2])
        return _cert_ends[key]
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


# Thresholds of the alerts
HOT_C, VERY_HOT_C = 70, 80
LOW_DISK_MB = 1024
LOW_MEMORY_MB = 60
OLD_YTDLP_DAYS = 45
# the board's own certificate is renewed by rerunning install.sh; Tailscale's by a timer a month before its end,
# so 10 days left means that the renewal fails
CERT_WARN_DAYS, AUTO_CERT_WARN_DAYS = 30, 10
BACKUP_LATE_S = 3 * DAY_S


def _hardware_alerts(h: JsonObject) -> Iterator[Alert]:
    temp = h["temp_c"]
    if temp is not None and temp >= VERY_HOT_C:
        yield "bad", f"Processor very hot ({temp:.0f}°C). Give the board some air."
    elif temp is not None and temp >= HOT_C:
        yield "warn", f"Processor hot ({temp:.0f}°C)."
    if h["disk_free_mb"] < CFG["min_free_mb"]:
        yield "bad", "The board is full, so downloads are blocked. Delete some songs."
    elif h["disk_free_mb"] < LOW_DISK_MB:
        yield "warn", "Less than 1 GB free on the board."
    if h["mem_free_mb"] is not None and h["mem_free_mb"] < LOW_MEMORY_MB:
        yield "warn", f"Memory almost full ({h['mem_free_mb']} MB available)."


def _ytdlp_alerts(h: JsonObject) -> Iterator[Alert]:
    if not h["ytdlp_mode"]:
        yield "bad", "yt-dlp is missing, so music cannot be added."
    elif not h["ytdlp"]:
        yield "warn", "yt-dlp is not running as a worker process. Searches and downloads are slower."
    if h.get("ejs") is False:
        yield (
            "warn",
            "The script that solves YouTube's challenges (yt-dlp-ejs) is missing. Some downloads will fail. "
            "Run install.sh again.",
        )
    if not h["node"]:
        yield "bad", ytdlp.node_problem() + ". Downloads fail. Run install.sh again."
    if h.get("ytdlp_age_days", 0) > OLD_YTDLP_DAYS:
        yield "warn", f"yt-dlp is {h['ytdlp_age_days']} days old. YouTube may block it."
    if h.get("update_last") and not h.get("update_ok"):
        yield "warn", "The last automatic yt-dlp update failed."
    if "timer_on" in h and not h["timer_on"]:
        yield "warn", "Automatic yt-dlp updates are turned off."


def _service_alerts(h: JsonObject) -> Iterator[Alert]:
    if not h["ffmpeg"]:
        yield "warn", "ffmpeg is missing: no thumbnails and no equal volume."
    days, auto = h.get("tls_days"), h.get("tls_auto")
    if days is not None and days < (AUTO_CERT_WARN_DAYS if auto else CERT_WARN_DAYS):
        fix = "Is the board still in the tailnet?" if auto else "Run install.sh again."
        yield "warn", f"The HTTPS certificate expires in {max(0, days)} days. {fix}"
    if h["backup_error"]:
        yield "warn", h["backup_error"]
    elif h["backup_to"] and h["backup_last"] and time.time() - h["backup_last"] > BACKUP_LATE_S:
        yield "warn", "No backup to the drive for more than 3 days."


def _alerts(h: JsonObject) -> list[JsonObject]:
    found = [*_hardware_alerts(h), *_ytdlp_alerts(h), *_service_alerts(h)]
    return [{"level": level, "msg": msg} for level, msg in found]


def report() -> JsonObject:

    h = dict(_system(), **_tools(), **update_timer(), **_tls())
    h["tracks"] = len(library.tracks())
    h["thumbs_pending"], h["norm_pending"] = media.pending()
    h["norm_current"] = media.status["current"] if h["norm_pending"] else ""
    h["backup_to"] = bool((CFG.get("backup_to") or "").strip())
    h["backup_last"], h["backup_error"] = offsite.status["last"], offsite.status["error"]
    h["page_errors"] = pageerrors.recent()
    h["alerts"] = _alerts(h)
    return h
