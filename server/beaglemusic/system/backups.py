"""A daily copy of library.json and the profiles, kept 14 days, and recovery from it at start-up."""

import json
import os
import re
import shutil
import time
from datetime import date

from ..core import config, storage
from ..core.types import JsonObject
from ..core.units import HOUR_S
from ..music import library, profiles, trash

KEEP_DAYS = 14
DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def root() -> str:
    return os.path.join(config.app_dir(), "backups")


def days() -> list[str]:
    return sorted(d for d in os.listdir(root()) if DAY_RE.match(d)) if os.path.isdir(root()) else []


def backup_today() -> None:
    dst = os.path.join(root(), date.today().isoformat())
    if os.path.isdir(dst):
        return
    try:
        library.load()
    except library.LibraryCorrupt as e:
        print(f"Backup skipped: {e}", flush=True)
        return
    profiles.flush()
    tmp = dst + ".tmp"
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp)
    if os.path.isfile(library.path()):
        shutil.copy2(library.path(), os.path.join(tmp, "library.json"))
    shutil.copytree(profiles.folder(), os.path.join(tmp, "profiles"))
    os.rename(tmp, dst)
    storage.fsync_dir(root())
    for old in days()[:-KEEP_DAYS]:
        shutil.rmtree(os.path.join(root(), old), ignore_errors=True)


def _readable_backup(day: str) -> JsonObject | None:
    try:
        with open(os.path.join(root(), day, "library.json"), encoding="utf-8") as f:
            d = json.load(f)
        return d if isinstance(d, dict) and isinstance(d.get("tracks"), list) else None
    except (OSError, ValueError):
        return None


def restore_if_corrupt() -> None:
    """Set an unreadable library.json aside and restore the most recent readable backup."""
    try:
        library.load()
        return
    except library.LibraryCorrupt as e:
        print(f"WARNING: {e}", flush=True)
    for day in reversed(days()):
        d = _readable_backup(day)
        if d is None:
            continue
        aside = f"{library.path()}.unreadable-{int(time.time())}"
        os.replace(library.path(), aside)
        storage.write_json(library.path(), d)
        print(f"Library restored from the {day} backup (damaged file kept as {aside})", flush=True)
        return
    print("No readable backup: library.json is left as is and every change is refused.", flush=True)


def run_forever() -> None:
    from . import offsite  # it uses this module

    while True:
        try:
            backup_today()
            trash.purge()
            profiles.purge()
        except OSError as e:
            print(f"Backup or trash: {e}", flush=True)
        offsite.copy_out()
        time.sleep(6 * HOUR_S)
