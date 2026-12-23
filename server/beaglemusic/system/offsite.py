"""A copy of everything to a USB drive or a network share, so that a dead SD card loses nothing.

config.json's backup_to names a folder on that drive, mounted beforehand (see architecture/board.md). Into its
beaglemusic/ subfolder go the music, covers and photos, mirrored, then library.json, the profiles and the daily
backups of both. Thumbnails are left out: the board makes them again. A file is copied when its size or date differs,
so after the first run only new songs travel.
"""

import os
import shutil
import time

from ..core import config, storage
from ..music import profiles
from . import backups

MEDIA = ("music", "covers", "artists", "playlists")
KEEP_DAYS = 60
# FAT and exFAT drives keep dates to 2 seconds
DATE_SLACK_S = 2

status = {"last": 0, "error": "", "copied": 0}


class NotReady(Exception):
    pass


def target() -> str:
    """The beaglemusic/ folder on the drive, or "" when no drive is set. Raises NotReady when it cannot be used."""
    to = (config.CFG.get("backup_to") or "").strip()
    if not to:
        return ""
    if not os.path.isdir(to):
        raise NotReady(f"Backup drive not found at {to}. Is it plugged in and mounted?")
    # a drive that is not mounted leaves an empty folder on the SD card: copying there would fill the card
    if os.stat(to).st_dev == os.stat(config.CFG["library_dir"]).st_dev:
        raise NotReady(f"{to} is on the board's own card, not on a separate drive. Is the drive mounted?")
    return os.path.join(to, "beaglemusic")


def _same(src: str, dst: str) -> bool:
    try:
        a, b = os.stat(src), os.stat(dst)
    except OSError:
        return False
    return a.st_size == b.st_size and abs(a.st_mtime - b.st_mtime) <= DATE_SLACK_S


def _copy(src: str, dst: str) -> None:
    """Copy under a temporary name, then rename: a copy cut short never passes for a good one."""
    tmp = dst + ".part"
    shutil.copy2(src, tmp)
    os.replace(tmp, dst)


def mirror(src: str, dst: str, remove: bool = True) -> int:
    """Make dst hold the files of src. Files gone from src are removed from dst, unless src is empty or missing:
    an empty source more likely means a problem than a library deleted on purpose. Returns the number copied."""
    os.makedirs(dst, exist_ok=True)
    names = set(os.listdir(src)) if os.path.isdir(src) else set()
    copied = 0
    for name in sorted(names):
        s, d = os.path.join(src, name), os.path.join(dst, name)
        if os.path.isdir(s):
            copied += mirror(s, d, remove)
        elif not name.endswith((".tmp", ".part")) and ".tmp." not in name and not _same(s, d):
            _copy(s, d)
            copied += 1
    if remove and names:
        for name in set(os.listdir(dst)) - names:
            path = os.path.join(dst, name)
            if os.path.isdir(path):
                shutil.rmtree(path, ignore_errors=True)
            else:
                storage.remove_quietly(path)
    return copied


def copy_out() -> None:
    """One pass. Does nothing when backup_to is empty; records the outcome in status for the board panel."""
    try:
        dst = target()
    except NotReady as e:
        status["error"] = str(e)
        return
    if not dst:
        return
    try:
        copied = sum(mirror(config.library_path(folder), os.path.join(dst, folder)) for folder in MEDIA)
        # the daily copies of library.json and the profiles, kept longer than on the board
        copied += mirror(backups.root(), os.path.join(dst, "backups"), remove=False)
        old = sorted(d for d in os.listdir(os.path.join(dst, "backups")) if backups.DAY_RE.match(d))[:-KEEP_DAYS]
        for day in old:
            shutil.rmtree(os.path.join(dst, "backups", day), ignore_errors=True)
        profiles.flush()
        copied += mirror(profiles.folder(), os.path.join(dst, "profiles"))
        lib = config.library_path("library.json")
        if os.path.isfile(lib) and not _same(lib, os.path.join(dst, "library.json")):
            _copy(lib, os.path.join(dst, "library.json"))
            copied += 1
    except OSError as e:
        status["error"] = f"Backup to the drive failed: {e}"
        print(status["error"], flush=True)
        return
    status.update(last=time.time(), error="", copied=copied)
    if copied:
        print(f"Backup to the drive: {copied} file{'s' if copied != 1 else ''} copied", flush=True)
