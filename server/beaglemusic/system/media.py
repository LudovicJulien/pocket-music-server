"""Background work on the board: square covers, thumbnails and loudness normalisation, all with ffmpeg."""

import functools
import os
import re
import shutil
import signal
import subprocess
import threading
import time

from ..core import config, storage
from ..core.types import JsonObject
from ..music import library

THUMB_SIZE = 128
# cards are about 170 px wide on a phone, drawn at 2x or 3x
CARD_SIZE = 400
COVER_MAX_SIZE = 800
# The album page and the player show the cover at full size: in WebP it weighs some 45 % of the JPEG cover
# (601 KB instead of 1325 KB for the 21 covers measured on the board), at the same size.
LARGE_SIZE = COVER_MAX_SIZE
SCALES = {
    "thumb": f"{THUMB_SIZE}:{THUMB_SIZE}",
    "card": f"'min({CARD_SIZE},iw)':'min({CARD_SIZE},ih)'",
    "large": f"'min({LARGE_SIZE},iw)':'min({LARGE_SIZE},ih)'",
}
LOUDNESS_TARGET = -14.0
# Re-encoding takes ~2 min per track on the board: smaller deviations are left alone.
LOUDNESS_TOLERANCE = 1.5
# Seconds of ffmpeg allowed per second of audio, with a floor. The board re-encodes at about 1.7x real time,
# so a one-hour mix takes some 35 minutes: a fixed 30-minute limit made it fail on every attempt.
MEASURE_TIME = (900, 1.0)
ENCODE_TIME = (1800, 3.0)
# A phone may still be using the file that a new one replaces.
OLD_FILE_GRACE_S = 900
# ffmpeg runs at the lowest priority but one, below nginx and the API
NICENESS = "15"
PICTURE_TIME_S = 60
THUMBS_TIME_S = 90
# Never louder than this peak, nor more than these changes of volume
PEAK_MAX_DB, GAIN_MAX_DB, GAIN_MIN_DB = -1.0, 10.0, -20.0
# Black bars: they come in pairs whose heights differ by at most BARS_UNEVEN_PX, each BARS_MIN_PX high at least,
# and leave at least BARS_KEEP of the picture
BARS_MIN_PX, BARS_UNEVEN_PX, BARS_KEEP = 4, 6, 0.6
WAIT_STEP_S = 1
RGB_BYTES = 3

# Set while a YouTube download runs. The board has a single core, and even at low priority
# ffmpeg doubled the duration of a download (121 s instead of 50 s), so it is suspended meanwhile.
foreground_busy = threading.Event()

# files ffmpeg failed on: left alone until the service restarts, so that one file never blocks the others
failed_covers: set[str] = set()
failed_thumbs: set[str] = set()
failed_loudness: set[str] = set()
status = {"current": ""}

Done = subprocess.CompletedProcess[bytes]


def ffmpeg() -> str:
    """The ffmpeg program, or "" when the board has none."""
    return shutil.which("ffmpeg") or ""


def run_ffmpeg(args: list[str], timeout: int, output: bool = False) -> Done:
    """subprocess.run that SIGSTOPs ffmpeg while foreground_busy is set; paused time does not count toward timeout.
    With output, the result holds what ffmpeg wrote to stdout."""
    while foreground_busy.is_set():
        time.sleep(WAIT_STEP_S)
    nice = shutil.which("nice")
    out = subprocess.PIPE if output else subprocess.DEVNULL
    p = subprocess.Popen([nice, "-n", NICENESS, *args] if nice else args, stdout=out, stderr=subprocess.PIPE)
    return _wait_pausing(p, args, timeout)


def _pause_if_busy(p: subprocess.Popen[bytes], stopped: bool) -> bool:
    """Stop or resume ffmpeg as foreground_busy says; returns whether it is stopped."""
    busy = foreground_busy.is_set() and hasattr(signal, "SIGSTOP")
    if busy != stopped:
        p.send_signal(signal.SIGSTOP if busy else signal.SIGCONT)
    return busy


def _wait_pausing(p: subprocess.Popen[bytes], args: list[str], timeout: int) -> Done:
    deadline, stopped = time.time() + timeout, False
    while True:
        try:
            data, err = p.communicate(timeout=WAIT_STEP_S)
        except subprocess.TimeoutExpired:
            stopped = _pause_if_busy(p, stopped)
            deadline += WAIT_STEP_S if stopped else 0
            if time.time() > deadline:
                p.kill()
                p.communicate()
                raise subprocess.TimeoutExpired(args, timeout) from None
            continue
        return subprocess.CompletedProcess(args, p.returncode, data, err)


def needs_square(track: JsonObject) -> bool:
    """Deezer covers (-dz) are square already. YouTube thumbnails are 16:9 or 4:3."""
    cover = track.get("cover") or ""
    return cover.startswith("covers/") and cover not in failed_covers and not re.search(r"-(dz\d+|sq)\.\w+$", cover)


@functools.lru_cache(maxsize=1)
def webp() -> bool:
    """Whether this ffmpeg can write WebP, about a third smaller than JPEG at the same quality. Debian's can."""
    try:
        r = subprocess.run(
            [ffmpeg(), "-hide_banner", "-encoders"], capture_output=True, text=True, timeout=30, check=False
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return re.search(r"\blibwebp\b", r.stdout) is not None


def needs_thumb(track: JsonObject) -> bool:
    if not track.get("cover") or track["cover"] in failed_thumbs:
        return False
    if not library.from_cover(track) or not track.get("color"):
        return True
    # made as JPEG before WebP, or before the large copy existed
    return webp() and (not track["thumb"].endswith(".webp") or not track.get("large"))


def needs_loudness(track: JsonObject) -> bool:
    return bool(track.get("file")) and "norm" not in track and track["file"] not in failed_loudness


def black_bars(src: str) -> str:
    """The crop filter that removes the black bars YouTube adds above and below some pictures, or ""."""
    r = run_ffmpeg(
        [ffmpeg(), "-hide_banner", "-i", src, "-vf", "cropdetect=limit=24:round=2:skip=0", "-f", "null", "-"],
        PICTURE_TIME_S,
    )
    err = r.stderr.decode("utf-8", "replace")
    size, found = re.search(r"Video: .*?\b(\d{2,5})x(\d{2,5})\b", err), re.findall(r"crop=\d+:(\d+):\d+:(\d+)", err)
    if not size or not found:
        return ""
    height, kept, top = int(size.group(2)), int(found[-1][0]), int(found[-1][1])
    bottom = height - kept - top
    # Bars come in equal pairs. A picture that is merely dark on one side keeps its full height.
    if min(top, bottom) < BARS_MIN_PX or abs(top - bottom) > BARS_UNEVEN_PX or kept < height * BARS_KEEP:
        return ""
    return f"crop=iw:{kept}:0:{top},"


def make_square(cover: str) -> str:
    """Crop a cover to its centre, under a new name because phones cache covers for a year. Returns the path or ""."""
    rel = os.path.splitext(cover)[0] + "-sq.jpg"
    src, dst = config.library_path(cover), config.library_path(rel)
    if not ffmpeg() or not os.path.isfile(src):
        return ""
    tmp = dst + ".tmp.jpg"
    try:
        crop = black_bars(src) + "crop='min(iw,ih)':'min(iw,ih)'"
        crop += f",scale='min(iw,{COVER_MAX_SIZE})':'min(ih,{COVER_MAX_SIZE})'"
        args = [ffmpeg(), "-v", "error", "-y", "-i", src, "-frames:v", "1", "-vf", crop, "-q:v", "2", tmp]
        r = run_ffmpeg(args, PICTURE_TIME_S)
        if r.returncode != 0 or not os.path.isfile(tmp):
            return ""
        os.replace(tmp, dst)
        return rel
    except (OSError, subprocess.SubprocessError):
        return ""
    finally:
        storage.remove_quietly(tmp)


def sweep_covers() -> None:
    """The lock screen of a phone shows the cover file as it is, so the file itself must be square."""
    if not ffmpeg():
        return
    for old in {t["cover"] for t in library.tracks() if needs_square(t)}:
        new = make_square(old)
        if not new:
            failed_covers.add(old)
            continue
        with library.editing() as d:
            same = [t for t in d["tracks"] if t.get("cover") == old]
            for t in same:
                t["cover"] = new
        if same:
            remove_later("covers", "cover", old)
        else:
            storage.remove_library_file("covers", new)


def _thumbs_command(src: str, made: dict[str, str], tmp: dict[str, str], ext: str) -> list[str]:
    """One ffmpeg run that writes the thumb, the card and the large copy to tmp, and the average colour to its
    output."""
    quality = ["-c:v", "libwebp", "-quality", "75"] if ext == "webp" else ["-q:v", "5"]
    inputs = "".join(f"[{k}_in]" for k in made)
    scaled = "".join(f"[{k}_in]scale={SCALES[k]}[{k}];" for k in made)
    graph = (
        f"[0:v]crop='min(iw,ih)':'min(iw,ih)',split={len(made) + 1}{inputs}[color_in];"
        f"{scaled}[color_in]scale=1:1:flags=area,format=rgb24[color]"
    )
    args = [ffmpeg(), "-v", "error", "-y", "-i", src, "-filter_complex", graph]
    for k in made:
        args += ["-map", f"[{k}]", "-frames:v", "1", *quality, tmp[k]]
    return [*args, "-map", "[color]", "-frames:v", "1", "-f", "rawvideo", "pipe:1"]


def make_thumbs(cover: str) -> JsonObject | None:
    """{"thumb", "card", "large", "color"} for a cover, from a single ffmpeg run, or None. The large copy is only
    made in WebP: in JPEG it would be the cover again. The colour is the average of the square, from the cover scaled
    down to one pixel."""
    stem = library.thumb_stem(cover)
    src = config.library_path(cover)
    if not ffmpeg() or not stem or not os.path.isfile(src):
        return None
    ext = "webp" if webp() else "jpg"
    made = {"thumb": f"{stem}.{ext}", "card": f"{stem}@{CARD_SIZE}.{ext}"}
    if ext == "webp":
        made["large"] = f"{stem}@{LARGE_SIZE}.{ext}"
    tmp = {k: config.library_path(rel) + ".tmp." + ext for k, rel in made.items()}
    try:
        r = run_ffmpeg(_thumbs_command(src, made, tmp, ext), THUMBS_TIME_S, output=True)
        if r.returncode != 0 or len(r.stdout or b"") < RGB_BYTES or not all(map(os.path.isfile, tmp.values())):
            return None
        for k, rel in made.items():
            os.replace(tmp[k], config.library_path(rel))
        return {**made, "color": "#" + r.stdout[:3].hex()}
    except (OSError, subprocess.SubprocessError):
        return None
    finally:
        for path in tmp.values():
            storage.remove_quietly(path)


def sweep_thumbs() -> None:
    made: dict[str, JsonObject | None] = {}
    for t in library.tracks():
        if needs_thumb(t) and t["cover"] not in made:
            made[t["cover"]] = make_thumbs(t["cover"])
            if not made[t["cover"]]:
                failed_thumbs.add(t["cover"])
    if any(made.values()):
        with library.editing() as d:
            for t in d["tracks"]:
                if made.get(t.get("cover")):
                    t.update(made[t["cover"]])
    used = {t.get(k) for t in library.tracks() for k in ("thumb", "card", "large")}
    for name in os.listdir(config.library_path("thumbs")):
        if "thumbs/" + name not in used:
            storage.remove_quietly(config.library_path("thumbs", name))


def time_limit(limits: tuple[int, float], duration: float | None) -> int:
    floor, per_second = limits
    return max(floor, int(per_second * (duration or 0)))


def measure_loudness(path: str, duration: float | None = 0) -> tuple[float, float] | None:
    """(integrated loudness in LUFS, sample peak in dBFS) or None."""
    if not ffmpeg():
        return None
    args = [ffmpeg(), "-nostats", "-hide_banner", "-i", path, "-map", "0:a:0", "-af", "ebur128=peak=sample"]
    r = run_ffmpeg([*args, "-f", "null", "-"], time_limit(MEASURE_TIME, duration))
    err = r.stderr.decode("utf-8", "replace")
    summary = err[err.rfind("Summary:") :] if "Summary:" in err else ""
    lufs = re.search(r"\bI:\s+(-?[0-9.]+|-inf) LUFS", summary)
    peak = re.search(r"\bPeak:\s+(-?[0-9.]+|-inf) dBFS", summary)
    if r.returncode != 0 or not lufs or lufs.group(1) == "-inf":
        return None
    return float(lufs.group(1)), float(peak.group(1)) if peak and peak.group(1) != "-inf" else 0.0


def loudness_gain(lufs: float, peak: float) -> float:
    """Gain toward the target that never pushes the peak above PEAK_MAX_DB."""
    gain = min(LOUDNESS_TARGET - lufs, PEAK_MAX_DB - peak, GAIN_MAX_DB)
    return round(max(gain, GAIN_MIN_DB), 1)


def normalize(track: JsonObject) -> JsonObject | None:
    """Measure a track and, if needed, re-encode it under a new name (phones cache music files forever).
    Returns the fields to store, or None on failure.

    The gain goes into the file rather than through Web Audio in the page: on iPhone, audio routed
    through Web Audio can stop when the screen locks."""
    src = config.library_path(track["file"])
    measured = measure_loudness(src, track.get("duration")) if os.path.isfile(src) else None
    if not measured:
        return None
    lufs, peak = measured
    gain = loudness_gain(lufs, peak)
    fields = {"norm": 1, "lufs": round(lufs, 1), "gain": 0.0}
    if abs(gain) < LOUDNESS_TOLERANCE:
        return fields
    rel = _reencode(track, gain)
    return dict(fields, gain=gain, file=rel) if rel else None


def _reencode(track: JsonObject, gain: float) -> str | None:
    """The track with its volume changed by gain dB, as a new file; its path in the library, or None."""
    base = re.sub(r"-n\d+$", "", os.path.splitext(os.path.basename(track["file"]))[0])
    rel = f"music/{base}-n{int(time.time())}.m4a"
    dst = config.library_path(rel)
    tmp = dst + ".tmp.m4a"
    source = ["-i", config.library_path(track["file"]), "-map", "0:a:0", "-af", f"volume={gain:.1f}dB"]
    encode = ["-c:a", "aac", "-aac_coder", "fast", "-b:a", "160k", "-movflags", "+faststart"]
    try:
        r = run_ffmpeg(
            [ffmpeg(), "-v", "error", "-y", *source, *encode, tmp], time_limit(ENCODE_TIME, track.get("duration"))
        )
        if r.returncode != 0 or not os.path.isfile(tmp):
            return None
        os.replace(tmp, dst)
        return rel
    finally:
        storage.remove_quietly(tmp)


def remove_later(folder: str, key: str, rel: str) -> None:
    """Delete a replaced file after a while, unless a track uses it again."""

    def remove() -> None:
        if rel not in {t.get(key) for t in library.tracks()}:
            storage.remove_library_file(folder, rel)

    threading.Timer(OLD_FILE_GRACE_S, remove).start()


def sweep_loudness() -> None:
    # One track at a time: the library may change during a two-minute re-encode.
    try:
        _sweep_loudness()
    finally:
        status["current"] = ""


def _store_loudness(track: JsonObject, fields: JsonObject) -> None:
    """Save what normalize() found, unless the track changed meanwhile; a replaced file goes after a while."""
    old = None
    with library.editing() as d:
        same = next((x for x in d["tracks"] if x.get("id") == track["id"] and x.get("file") == track["file"]), None)
        if same:
            old = same["file"] if fields.get("file") else None
            same.update(fields)
        elif fields.get("file"):
            storage.remove_quietly(config.library_path(fields["file"]))
    if old:
        remove_later("music", "file", old)


def _sweep_loudness() -> None:
    while True:
        # shortest first, so that a long mix does not hold back the songs added after it
        todo = sorted((t for t in library.tracks() if needs_loudness(t)), key=lambda t: t.get("duration") or 0)
        if not todo or not ffmpeg():
            return
        track = todo[0]
        status["current"] = track.get("title") or track["id"]
        try:
            fields = normalize(track)
        except (OSError, subprocess.SubprocessError) as e:
            print(f"Loudness: {status['current']} failed ({e})", flush=True)
            fields = None
        if not fields:
            failed_loudness.add(track["file"])
            continue
        _store_loudness(track, fields)
        print(f"Loudness: {status['current']} ({fields['lufs']:.1f} LUFS, {fields['gain']:+.1f} dB)", flush=True)


def _remove_temporary_files() -> None:
    leftovers = (("music", (".tmp.m4a",)), ("covers", (".tmp.jpg",)), ("thumbs", (".tmp.jpg", ".tmp.webp")))
    for folder, suffixes in leftovers:
        d = config.library_path(folder)
        for name in os.listdir(d) if os.path.isdir(d) else []:
            if name.endswith(suffixes):
                storage.remove_quietly(os.path.join(d, name))


def _remove_replaced_covers() -> None:
    covers = {t.get("cover") for t in library.tracks()}
    for name in os.listdir(config.library_path("covers")):
        rel = "covers/" + name
        if rel not in covers and os.path.splitext(rel)[0] + "-sq.jpg" in covers:
            storage.remove_library_file("covers", rel)


def _remove_replaced_music() -> None:
    """Earlier versions of normalised tracks: music/<name>.<ext> or music/<name>-n<time>.m4a."""
    used = {t.get("file") for t in library.tracks()}
    music = config.library_path("music")
    for m in filter(None, (re.match(r"^music/(.+)-n\d+\.m4a$", rel or "") for rel in used)):
        version_re = re.compile(re.escape(m.group(1)) + r"(-n\d+)?\.[A-Za-z0-9]+$")
        for name in os.listdir(music):
            if "music/" + name not in used and version_re.match(name):
                storage.remove_quietly(os.path.join(music, name))


def clean_leftovers() -> None:
    """Remove temporary files and old versions of normalised tracks and covers left by a restart."""
    _remove_temporary_files()
    _remove_replaced_covers()
    _remove_replaced_music()


def pending() -> tuple[int, int]:
    if not ffmpeg():
        return 0, 0
    tracks = library.tracks()
    return sum(map(needs_thumb, tracks)), sum(map(needs_loudness, tracks))


def run_forever() -> None:
    try:
        clean_leftovers()
    except OSError as e:
        print(f"Cleanup: {e}", flush=True)
    library.CHANGED.set()
    while True:
        library.CHANGED.wait()
        library.CHANGED.clear()
        time.sleep(2)
        for sweep in (sweep_covers, sweep_thumbs, sweep_loudness):
            try:
                sweep()
            except Exception as e:  # noqa: BLE001 (a failed sweep must not stop the next ones, nor later ones)
                print(f"{sweep.__name__}: {e}", flush=True)
