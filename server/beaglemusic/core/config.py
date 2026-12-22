import json
import os
import sys

from .types import JsonObject

CONFIG_PATH = os.environ.get("BM_CONFIG", "/home/debian/beaglemusic/config.json")
USER_AGENT = "BeagleMusic/1.0 (+personal music server)"

CFG: JsonObject = {
    "library_dir": "/home/debian/www",
    "data_dir": "",
    "min_free_mb": 150,
    "allowed_hosts": [],
    "backup_to": "",
    "network": "lan",
    "listen": "127.0.0.1",
    "port": 8890,
    "ytdlp": "yt-dlp",
    "yt_cooldown_s": 60,
    "yt_max_queue": 5,
    "youtube_api_key": "",
    "youtube_api": "",
    "suggest_url": "",
}


def load() -> None:
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            CFG.update(json.load(f))
    except FileNotFoundError:
        print(f"config.json not found: {CONFIG_PATH}", file=sys.stderr)


def app_dir() -> str:
    return os.path.dirname(os.path.abspath(CONFIG_PATH))


def library_path(*parts: str) -> str:
    return os.path.join(CFG["library_dir"], *parts)


def data_path(*parts: str) -> str:

    return os.path.join(CFG["data_dir"] or os.path.join(app_dir(), "data"), *parts)
