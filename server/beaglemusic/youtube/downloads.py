"""The YouTube download queue: one download at a time, with a pause between two downloads."""

import json
import os
import queue
import re
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.parse
from datetime import date

from ..core import config, storage
from ..core.config import CFG
from ..core.errors import QueueFull
from ..music import artists, tracks, trash
from ..system import media
from . import metadata, ytdlp

YOUTUBE_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"}
IMAGE_EXTS = ("jpg", "jpeg", "png", "webp")
AUDIO_FORMAT = "bestaudio[ext=m4a]/bestaudio"
# YouTube plus its JavaScript challenge take about a minute on the board; progress events restart the clock.
SILENCE_TIMEOUT_S = 180
TMP_PREFIX = "bm-"

jobs = []
_jobs_lock = threading.Lock()
_queue = queue.Queue()
_last_end = [0.0]


def is_youtube_url(url):
    host = (urllib.parse.urlparse(url).hostname or "").lower()
    return url.startswith(("http://", "https://")) and host in YOUTUBE_HOSTS


def enqueue(url):
    job = {
        "id": str(int(time.time() * 1000)),
        "label": url,
        "kind": "youtube",
        "status": "queued",
        "message": "Waiting in the YouTube queue",
        "progress": 0,
    }
    cap = int(CFG["yt_max_queue"])
    with _jobs_lock:
        if sum(1 for j in jobs if j["status"] in ("queued", "running")) >= cap:
            raise QueueFull(f"The queue is full ({cap} songs maximum). Wait for a song to finish.")
        jobs.append(job)
        del jobs[:-30]
    _queue.put((job, url))
    return job


def snapshot():
    with _jobs_lock:
        return list(reversed(jobs))


def _cooldown(job):
    """Pause between downloads so that YouTube does not flag the board as a bot."""
    while True:
        left = int(_last_end[0] + float(CFG["yt_cooldown_s"]) - time.time() + 0.99)
        if left <= 0:
            return
        job["message"] = f"YouTube safety pause: {left} s"
        time.sleep(min(1, left))


def run_forever():
    while True:
        job, url = _queue.get()
        _cooldown(job)
        job["status"], job["message"] = "running", "Starting…"
        media.foreground_busy.set()
        try:
            download(job, url)
            job["status"], job["message"], job["progress"] = "done", "Added to the library", 100
        except Exception as e:
            job["status"], job["message"] = "error", str(e)
        finally:
            media.foreground_busy.clear()
            _last_end[0] = time.time()


def _with_worker(job, url, rt, outtmpl):
    def on_event(ev):
        if "progress" in ev:
            job["progress"], job["message"] = ev["progress"], "Downloading…"
        elif "meta" in ev:
            job["label"] = ev["meta"].get("title") or url

    opts = ytdlp.options(
        rt, noplaylist=True, format=AUDIO_FORMAT, writethumbnail=True, updatetime=False, outtmpl={"default": outtmpl}
    )
    try:
        return ytdlp.downloads.call("download", {"url": url, "opts": opts}, SILENCE_TIMEOUT_S, on_event)
    except RuntimeError as e:
        print(f"Download {url}: {e}", flush=True)
        raise


def _with_program(job, url, exe, rt, outtmpl):
    r = subprocess.run(
        [exe, "--no-playlist", "--dump-single-json", "--js-runtimes", rt, url],
        capture_output=True,
        timeout=SILENCE_TIMEOUT_S,
        check=False,
    )
    if r.returncode != 0:
        raise RuntimeError("yt-dlp: " + ytdlp.last_line(r.stderr))
    meta = json.loads(r.stdout.decode("utf-8"))
    job["label"], job["message"] = meta.get("title") or url, "Downloading…"
    p = subprocess.Popen(
        [
            exe,
            "--no-playlist",
            "-f",
            AUDIO_FORMAT,
            "--write-thumbnail",
            "--no-mtime",
            "--newline",
            "--js-runtimes",
            rt,
            "-o",
            outtmpl,
            url,
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    for line in p.stdout:
        m = re.search(r"\[download\]\s+([0-9.]+)%", line.decode("utf-8", "replace"))
        if m:
            job["progress"] = int(float(m.group(1)))
    if p.wait() != 0:
        raise RuntimeError("The download failed.")
    return meta


def _move_files(tmp, video_id, name):
    """Move the audio and thumbnail yt-dlp wrote into music/ and covers/; returns (audio path, cover path)."""
    files = [f for f in os.listdir(tmp) if f.startswith(video_id)]
    images = [f for f in files if f.rsplit(".", 1)[-1].lower() in IMAGE_EXTS]
    audio = [f for f in files if f not in images and not f.endswith(".part")]
    if not audio:
        raise RuntimeError("No audio file received.")

    def move(src, folder):
        rel = f"{folder}/{name}.{src.rsplit('.', 1)[-1].lower()}"
        os.replace(os.path.join(tmp, src), config.library_path(rel))
        return rel

    return move(audio[0], "music"), move(images[0], "covers") if images else ""


def _describe(meta, name, cover, job):
    """Artist, title, album and cover. YouTube only knows the album for YouTube Music uploads: ask Deezer otherwise."""
    artist = metadata.pick_artist(meta)
    fields = {
        "artist": artist,
        "title": meta.get("track") or metadata.clean_title(meta.get("title") or name, artist),
        "album": meta.get("album") or "",
        "cover": cover,
        "artist_id": None,
    }
    if fields["album"]:
        return fields
    job["message"] = "Looking up the album…"
    duration = int(meta.get("duration") or 0)
    found = metadata.deezer_track(artist, fields["title"], duration, metadata.title_artists(meta.get("title")))
    if found:
        fields.update(artist=found["artist"], album=found["album"], artist_id=found["artist_id"] or None)
        deezer_cover = tracks.fetch_cover(found["cover_url"], name) if found["cover_url"] else ""
        if deezer_cover:
            storage.remove_library_file("covers", cover)
            fields["cover"] = deezer_cover
    return fields


def download(job, url):
    exe, rt = ytdlp.require()
    trash.need_space()
    tmp = tempfile.mkdtemp(prefix=TMP_PREFIX, dir=CFG["library_dir"])
    try:
        job["message"] = "Reading video info…"
        outtmpl = os.path.join(tmp, "%(id)s.%(ext)s")
        meta = _with_worker(job, url, rt, outtmpl) if ytdlp.info() else _with_program(job, url, exe, rt, outtmpl)
        video_id = str(meta.get("id", ""))
        if not re.match(r"^[A-Za-z0-9_-]{6,20}$", video_id):
            raise RuntimeError("Invalid video ID.")
        job["label"] = meta.get("title") or url
        name = "yt-" + video_id
        audio, cover = _move_files(tmp, video_id, name)
        fields = _describe(meta, name, cover, job)
        tracks.add(
            {
                "id": name,
                "title": fields["title"],
                "artist": fields["artist"],
                "album": fields["album"],
                "duration": int(meta.get("duration") or 0),
                "file": audio,
                "cover": fields["cover"],
                "source": "YouTube",
                "url": meta.get("webpage_url") or url,
                "added": date.today().isoformat(),
            }
        )
        artists.fetch_photo(fields["artist"], fields["artist_id"])
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def clean_leftovers():
    """Remove the temporary folders of downloads cut short by a power loss."""
    for name in os.listdir(CFG["library_dir"]):
        if name.startswith(TMP_PREFIX):
            shutil.rmtree(config.library_path(name), ignore_errors=True)


def start():
    clean_leftovers()
    threading.Thread(target=run_forever, daemon=True).start()
