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
from dataclasses import asdict, dataclass
from datetime import date
from enum import StrEnum

from ..core import config, storage
from ..core.config import CFG
from ..core.errors import QueueFull
from ..core.types import JsonObject
from ..music import artists, shares, tracks, trash
from ..system import media
from . import metadata, search, ytdlp

YOUTUBE_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"}
IMAGE_EXTS = ("jpg", "jpeg", "png", "webp")
AUDIO_FORMAT = "bestaudio[ext=m4a]/bestaudio"
# YouTube plus its JavaScript challenge take about a minute on the board; progress events restart the clock.
SILENCE_TIMEOUT_S = 180
TMP_PREFIX = "bm-"
JOBS_KEPT = 30
PROGRESS_RE = re.compile(r"\[download\]\s+([0-9.]+)%")


class JobStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    DONE = "done"
    ERROR = "error"


@dataclass
class Job:
    """A download, as the page lists it, for the library of a profile."""

    id: str
    label: str
    profile: str
    kind: str = "youtube"
    status: JobStatus = JobStatus.QUEUED
    message: str = "Waiting in the YouTube queue"
    progress: int = 0

    @property
    def waiting(self) -> bool:
        return self.status in (JobStatus.QUEUED, JobStatus.RUNNING)


@dataclass(frozen=True)
class Download:
    """A download under way: its job, its link and the temporary folder yt-dlp writes into."""

    job: Job
    url: str
    folder: str

    @property
    def outtmpl(self) -> str:
        return os.path.join(self.folder, "%(id)s.%(ext)s")


jobs: list[Job] = []
_jobs_lock = threading.Lock()
_queue: queue.Queue[tuple[Job, str]] = queue.Queue()
_last_end = [0.0]


def is_youtube_url(url: str) -> bool:
    host = (urllib.parse.urlparse(url).hostname or "").lower()
    return url.startswith(("http://", "https://")) and host in YOUTUBE_HOSTS


def enqueue(url: str, pid: str) -> Job:
    job = Job(id=str(int(time.time() * 1000)), label=url, profile=pid)
    cap = int(CFG["yt_max_queue"])
    with _jobs_lock:
        if sum(j.waiting for j in jobs) >= cap:
            raise QueueFull(f"The queue is full ({cap} songs maximum). Wait for a song to finish.")
        jobs.append(job)
        del jobs[:-JOBS_KEPT]
    _queue.put((job, url))
    return job


def snapshot() -> list[JsonObject]:
    with _jobs_lock:
        return [asdict(j) for j in reversed(jobs)]


def _cooldown(job: Job) -> None:
    """Pause between downloads so that YouTube does not flag the board as a bot."""
    while True:
        left = int(_last_end[0] + float(CFG["yt_cooldown_s"]) - time.time() + 0.99)
        if left <= 0:
            return
        job.message = f"YouTube safety pause: {left} s"
        time.sleep(min(1, left))


def _already_here(job: Job, video_id: str) -> bool:
    """Whether the board has the song, from another profile for instance: it joins the library without a download."""
    track = shares.add_track("yt-" + video_id, job.profile) if video_id else None
    if track:
        job.label = track["title"]
    return track is not None


def _process(job: Job, url: str) -> None:
    if _already_here(job, search.video_id(url)):
        return
    _cooldown(job)
    job.status, job.message = JobStatus.RUNNING, "Starting…"
    media.foreground_busy.set()
    try:
        download(job, url)
    finally:
        media.foreground_busy.clear()
        _last_end[0] = time.time()


def run_forever() -> None:
    while True:
        job, url = _queue.get()
        try:
            _process(job, url)
            job.status, job.message, job.progress = JobStatus.DONE, "Added to the library", 100
        except Exception as e:  # noqa: BLE001 (a failure ends this download only, and the page shows why)
            job.status, job.message = JobStatus.ERROR, str(e)


def _with_worker(dl: Download, runtime: str) -> JsonObject:
    def on_event(event: JsonObject) -> None:
        if "progress" in event:
            dl.job.progress, dl.job.message = event["progress"], "Downloading…"
        elif "meta" in event:
            dl.job.label = event["meta"].get("title") or dl.url

    opts = ytdlp.options(
        runtime,
        noplaylist=True,
        format=AUDIO_FORMAT,
        writethumbnail=True,
        updatetime=False,
        outtmpl={"default": dl.outtmpl},
    )
    try:
        return ytdlp.downloads.call("download", {"url": dl.url, "opts": opts}, SILENCE_TIMEOUT_S, on_event)
    except RuntimeError as e:
        print(f"Download {dl.url}: {e}", flush=True)
        raise


def _program_meta(exe: str, runtime: str, url: str) -> JsonObject:
    r = subprocess.run(
        [exe, "--no-playlist", "--dump-single-json", "--js-runtimes", runtime, url],
        capture_output=True,
        timeout=SILENCE_TIMEOUT_S,
        check=False,
    )
    if r.returncode != 0:
        raise RuntimeError("yt-dlp: " + ytdlp.last_line(r.stderr))
    return json.loads(r.stdout.decode("utf-8"))


def _with_program(dl: Download, exe: str, runtime: str) -> JsonObject:
    meta = _program_meta(exe, runtime, dl.url)
    dl.job.label, dl.job.message = meta.get("title") or dl.url, "Downloading…"
    args = [exe, "--no-playlist", "-f", AUDIO_FORMAT, "--write-thumbnail", "--no-mtime", "--newline"]
    p = subprocess.Popen(
        [*args, "--js-runtimes", runtime, "-o", dl.outtmpl, dl.url], stdout=subprocess.PIPE, stderr=subprocess.STDOUT
    )
    assert p.stdout is not None
    for line in p.stdout:
        m = PROGRESS_RE.search(line.decode("utf-8", "replace"))
        if m:
            dl.job.progress = int(float(m.group(1)))
    if p.wait() != 0:
        raise RuntimeError("The download failed.")
    return meta


def _move_files(tmp: str, video_id: str, name: str) -> tuple[str, str]:
    """Move the audio and thumbnail yt-dlp wrote into music/ and covers/; returns (audio path, cover path)."""
    files = [f for f in os.listdir(tmp) if f.startswith(video_id)]
    images = [f for f in files if f.rsplit(".", 1)[-1].lower() in IMAGE_EXTS]
    audio = [f for f in files if f not in images and not f.endswith(".part")]
    if not audio:
        raise RuntimeError("No audio file received.")

    def move(src: str, folder: str) -> str:
        rel = f"{folder}/{name}.{src.rsplit('.', 1)[-1].lower()}"
        os.replace(os.path.join(tmp, src), config.library_path(rel))
        return rel

    return move(audio[0], "music"), move(images[0], "covers") if images else ""


def _describe(meta: JsonObject, name: str, cover: str, job: Job) -> JsonObject:
    """Artist, title, album and cover. YouTube only knows the album for YouTube Music uploads: ask Deezer otherwise."""
    artist = metadata.pick_artist(meta)
    fields: JsonObject = {
        "artist": artist,
        "title": meta.get("track") or metadata.clean_title(meta.get("title") or name, artist),
        "album": meta.get("album") or "",
        "cover": cover,
        "artist_id": None,
    }
    if fields["album"]:
        return fields
    job.message = "Looking up the album…"
    duration = int(meta.get("duration") or 0)
    found = metadata.deezer_track(artist, fields["title"], duration, metadata.title_artists(meta.get("title")))
    if found:
        fields.update(artist=found["artist"], album=found["album"], artist_id=found["artist_id"] or None)
        deezer_cover = tracks.fetch_cover(found["cover_url"], name) if found["cover_url"] else ""
        if deezer_cover:
            storage.remove_library_file("covers", cover)
            fields["cover"] = deezer_cover
    return fields


def _fetch(dl: Download) -> JsonObject:
    """The video's metadata, once yt-dlp wrote its audio and thumbnail into the download folder."""
    exe, runtime = ytdlp.require()
    dl.job.message = "Reading video info…"
    if ytdlp.info():
        meta = _with_worker(dl, runtime)
    elif exe:
        meta = _with_program(dl, exe, runtime)
    else:
        raise RuntimeError("yt-dlp is not installed on the board.")
    if not search.VIDEO_ID_RE.match(str(meta.get("id", ""))):
        raise RuntimeError("Invalid video ID.")
    dl.job.label = meta.get("title") or dl.url
    return meta


def _track(meta: JsonObject, url: str, audio: str, fields: JsonObject) -> JsonObject:
    return {
        "id": "yt-" + meta["id"],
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


def download(job: Job, url: str) -> None:
    trash.need_space()
    dl = Download(job, url, tempfile.mkdtemp(prefix=TMP_PREFIX, dir=CFG["library_dir"]))
    try:
        meta = _fetch(dl)
        # a link that did not show its video id
        if _already_here(job, meta["id"]):
            return
        name = "yt-" + meta["id"]
        audio, cover = _move_files(dl.folder, meta["id"], name)
        fields = _describe(meta, name, cover, job)
        tracks.add(_track(meta, url, audio, fields), job.profile)
        artists.fetch_photo(fields["artist"], fields["artist_id"])
    finally:
        shutil.rmtree(dl.folder, ignore_errors=True)


def clean_leftovers() -> None:
    """Remove the temporary folders of downloads cut short by a power loss."""
    for name in os.listdir(CFG["library_dir"]):
        if name.startswith(TMP_PREFIX):
            shutil.rmtree(config.library_path(name), ignore_errors=True)


def start() -> None:
    clean_leftovers()
    threading.Thread(target=run_forever, daemon=True).start()
