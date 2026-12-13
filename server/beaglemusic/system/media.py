"""Background work on the board: square covers, thumbnails and loudness normalisation, all with ffmpeg."""

import os
import re
import shutil
import signal
import subprocess
import threading
import time

from ..core import config, storage
from ..music import library

THUMB_SIZE = 128
COVER_MAX_SIZE = 800
LOUDNESS_TARGET = -14.0
# Re-encoding takes ~2 min per track on the board: smaller deviations are left alone.
LOUDNESS_TOLERANCE = 1.5
# A phone may still be using the file that a new one replaces.
OLD_FILE_GRACE_S = 900

# Set while a YouTube download runs. The board has a single core, and even at low priority
# ffmpeg doubled the duration of a download (121 s instead of 50 s), so it is suspended meanwhile.
foreground_busy = threading.Event()

failed_covers = set()
failed_thumbs = set()
failed_loudness = set()
status = {"current": ""}


def ffmpeg():
    return shutil.which("ffmpeg")


def run_ffmpeg(args, timeout):
    """subprocess.run that SIGSTOPs ffmpeg while foreground_busy is set; paused time does not count toward timeout."""
    while foreground_busy.is_set():
        time.sleep(1)
    nice = shutil.which("nice")
    p = subprocess.Popen([nice, "-n", "15", *args] if nice else args, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    deadline, stopped = time.time() + timeout, False
    while True:
        try:
            _, err = p.communicate(timeout=1)
            return subprocess.CompletedProcess(args, p.returncode, None, err)
        except subprocess.TimeoutExpired:
            busy = foreground_busy.is_set() and hasattr(signal, "SIGSTOP")
            if busy != stopped:
                p.send_signal(signal.SIGSTOP if busy else signal.SIGCONT)
                stopped = busy
            if stopped:
                deadline += 1
            elif time.time() > deadline:
                p.kill()
                p.communicate()
                raise subprocess.TimeoutExpired(args, timeout) from None


def needs_square(track):
    """Deezer covers (-dz) are square already. YouTube thumbnails are 16:9 or 4:3."""
    cover = track.get("cover") or ""
    return cover.startswith("covers/") and cover not in failed_covers and not re.search(r"-(dz\d+|sq)\.\w+$", cover)


def needs_thumb(track):
    return bool(track.get("cover")) and not track.get("thumb") and track["cover"] not in failed_thumbs


def needs_loudness(track):
    return bool(track.get("file")) and "norm" not in track and track["file"] not in failed_loudness


def black_bars(src):
    """The crop filter that removes the black bars YouTube adds above and below some pictures, or ""."""
    r = run_ffmpeg(
        [ffmpeg(), "-hide_banner", "-i", src, "-vf", "cropdetect=limit=24:round=2:skip=0", "-f", "null", "-"], 60
    )
    err = r.stderr.decode("utf-8", "replace")
    size, found = re.search(r"Video: .*?\b(\d{2,5})x(\d{2,5})\b", err), re.findall(r"crop=\d+:(\d+):\d+:(\d+)", err)
    if not size or not found:
        return ""
    height, kept, top = int(size.group(2)), int(found[-1][0]), int(found[-1][1])
    bottom = height - kept - top
    # Bars come in equal pairs. A picture that is merely dark on one side keeps its full height.
    if min(top, bottom) < 4 or abs(top - bottom) > 6 or kept < height * 0.6:
        return ""
    return f"crop=iw:{kept}:0:{top},"


def make_square(cover):
    """Crop a cover to its centre, under a new name because phones cache covers for a year. Returns the path or ""."""
    rel = os.path.splitext(cover)[0] + "-sq.jpg"
    src, dst = config.library_path(cover), config.library_path(rel)
    if not ffmpeg() or not os.path.isfile(src):
        return ""
    tmp = dst + ".tmp.jpg"
    try:
        crop = black_bars(src) + "crop='min(iw,ih)':'min(iw,ih)'"
        crop += f",scale='min(iw,{COVER_MAX_SIZE})':'min(ih,{COVER_MAX_SIZE})'"
        r = run_ffmpeg([ffmpeg(), "-v", "error", "-y", "-i", src, "-frames:v", "1", "-vf", crop, "-q:v", "2", tmp], 60)
        if r.returncode != 0 or not os.path.isfile(tmp):
            return ""
        os.replace(tmp, dst)
        return rel
    except (OSError, subprocess.SubprocessError):
        return ""
    finally:
        storage.remove_quietly(tmp)


def sweep_covers():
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


def make_thumb(cover):
    rel = library.thumb_for(cover)
    src = config.library_path(cover)
    if not ffmpeg() or not rel or not os.path.isfile(src):
        return ""
    dst = config.library_path(rel)
    if os.path.isfile(dst):
        return rel
    tmp = dst + ".tmp.jpg"
    try:
        crop = f"crop='min(iw,ih)':'min(iw,ih)',scale={THUMB_SIZE}:{THUMB_SIZE}"
        r = run_ffmpeg([ffmpeg(), "-v", "error", "-y", "-i", src, "-frames:v", "1", "-vf", crop, "-q:v", "5", tmp], 60)
        if r.returncode != 0 or not os.path.isfile(tmp):
            return ""
        os.replace(tmp, dst)
        return rel
    except (OSError, subprocess.SubprocessError):
        return ""
    finally:
        storage.remove_quietly(tmp)


def sweep_thumbs():
    made = {}
    for t in library.tracks():
        if needs_thumb(t) and t["cover"] not in made:
            made[t["cover"]] = make_thumb(t["cover"])
            if not made[t["cover"]]:
                failed_thumbs.add(t["cover"])
    if any(made.values()):
        with library.editing() as d:
            for t in d["tracks"]:
                if made.get(t.get("cover")):
                    t["thumb"] = made[t["cover"]]
    used = {library.thumb_for(t.get("cover")) for t in library.tracks()}
    for name in os.listdir(config.library_path("thumbs")):
        if "thumbs/" + name not in used:
            storage.remove_quietly(config.library_path("thumbs", name))


def measure_loudness(path):
    """(integrated loudness in LUFS, sample peak in dBFS) or None."""
    if not ffmpeg():
        return None
    r = run_ffmpeg(
        [
            ffmpeg(),
            "-nostats",
            "-hide_banner",
            "-i",
            path,
            "-map",
            "0:a:0",
            "-af",
            "ebur128=peak=sample",
            "-f",
            "null",
            "-",
        ],
        900,
    )
    err = r.stderr.decode("utf-8", "replace")
    summary = err[err.rfind("Summary:") :] if "Summary:" in err else ""
    lufs = re.search(r"\bI:\s+(-?[0-9.]+|-inf) LUFS", summary)
    peak = re.search(r"\bPeak:\s+(-?[0-9.]+|-inf) dBFS", summary)
    if r.returncode != 0 or not lufs or lufs.group(1) == "-inf":
        return None
    return float(lufs.group(1)), float(peak.group(1)) if peak and peak.group(1) != "-inf" else 0.0


def loudness_gain(lufs, peak):
    """Gain toward the target that never pushes the peak above -1 dBFS."""
    gain = min(LOUDNESS_TARGET - lufs, -1.0 - peak, 10.0)
    return round(max(gain, -20.0), 1)


def normalize(track):
    """Measure a track and, if needed, re-encode it under a new name (phones cache music files forever).
    Returns the fields to store, or None on failure.

    The gain goes into the file rather than through Web Audio in the page: on iPhone, audio routed
    through Web Audio can stop when the screen locks."""
    src = config.library_path(track["file"])
    measured = measure_loudness(src) if os.path.isfile(src) else None
    if not measured:
        return None
    lufs, peak = measured
    gain = loudness_gain(lufs, peak)
    fields = {"norm": 1, "lufs": round(lufs, 1), "gain": 0.0}
    if abs(gain) < LOUDNESS_TOLERANCE:
        return fields
    base = re.sub(r"-n\d+$", "", os.path.splitext(os.path.basename(track["file"]))[0])
    rel = f"music/{base}-n{int(time.time())}.m4a"
    dst = config.library_path(rel)
    tmp = dst + ".tmp.m4a"
    try:
        r = run_ffmpeg(
            [
                ffmpeg(),
                "-v",
                "error",
                "-y",
                "-i",
                src,
                "-map",
                "0:a:0",
                "-af",
                f"volume={gain:.1f}dB",
                "-c:a",
                "aac",
                "-aac_coder",
                "fast",
                "-b:a",
                "160k",
                "-movflags",
                "+faststart",
                tmp,
            ],
            1800,
        )
        if r.returncode != 0 or not os.path.isfile(tmp):
            return None
        os.replace(tmp, dst)
    finally:
        storage.remove_quietly(tmp)
    return dict(fields, gain=gain, file=rel)


def remove_later(folder, key, rel):
    """Delete a replaced file after a while, unless a track uses it again."""

    def remove():
        if rel not in {t.get(key) for t in library.tracks()}:
            storage.remove_library_file(folder, rel)

    threading.Timer(OLD_FILE_GRACE_S, remove).start()


def sweep_loudness():
    # One track at a time: the library may change during a two-minute re-encode.
    while True:
        todo = [t for t in library.tracks() if needs_loudness(t)]
        if not todo or not ffmpeg():
            status["current"] = ""
            return
        track = todo[0]
        status["current"] = track.get("title") or track["id"]
        fields = normalize(track)
        if not fields:
            failed_loudness.add(track["file"])
            continue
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
        print(f"Loudness: {status['current']} ({fields['lufs']:.1f} LUFS, {fields['gain']:+.1f} dB)", flush=True)


def clean_leftovers():
    """Remove temporary files and old versions of normalised tracks and covers left by a restart."""
    for folder, suffix in (("music", ".tmp.m4a"), ("covers", ".tmp.jpg"), ("thumbs", ".tmp.jpg")):
        d = config.library_path(folder)
        for name in os.listdir(d) if os.path.isdir(d) else []:
            if name.endswith(suffix):
                storage.remove_quietly(os.path.join(d, name))
    covers = {t.get("cover") for t in library.tracks()}
    for name in os.listdir(config.library_path("covers")):
        rel = "covers/" + name
        if rel not in covers and os.path.splitext(rel)[0] + "-sq.jpg" in covers:
            storage.remove_library_file("covers", rel)
    used = {t.get("file") for t in library.tracks()}
    music = config.library_path("music")
    for rel in used:
        m = re.match(r"^music/(.+)-n\d+\.m4a$", rel or "")
        if not m:
            continue
        for name in os.listdir(music):
            if "music/" + name not in used and re.match(re.escape(m.group(1)) + r"(-n\d+)?\.[A-Za-z0-9]+$", name):
                storage.remove_quietly(os.path.join(music, name))


def pending():
    if not ffmpeg():
        return 0, 0
    tracks = library.tracks()
    return sum(map(needs_thumb, tracks)), sum(map(needs_loudness, tracks))


def run_forever():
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
            except Exception as e:
                print(f"{sweep.__name__}: {e}", flush=True)
