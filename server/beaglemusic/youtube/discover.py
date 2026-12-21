"""YouTube suggestions ("For you") around the artists a profile plays most and the ones just added to the library,
plus a few nearby artists it doesn't have yet."""

import copy
import random
import threading
import time

from ..core import config, net, storage
from ..music import library, profiles
from . import metadata, search

REFRESH_AFTER_S = 6 * 3600
# A new track refreshes the suggestions sooner, but adding several in a row must not restart the searches each time.
REFRESH_AFTER_ADD_S = 1800
TOP_ARTISTS = 3
# Artists drawn at random among the latest ones added, so that suggestions follow new music before it is played.
ADDED_ARTISTS = 2
ADDED_POOL = 6
# Asking for 30 results takes as long as 10 and brings far more short tracks.
RESULTS_PER_ARTIST = 30
PER_CHANNEL = 3
# Past 10 minutes it is most likely a live set or a mix.
LONG_VIDEO_S = 600
MAX_LONG_VIDEOS = 3
MAX_RESULTS = 24
NEW_ARTISTS = 2
NEW_ARTIST_SLOTS = 6
PER_NEW_ARTIST = 3

_state = {"cache": None, "lock": threading.Lock(), "busy": set()}


def _cache_path():
    return config.data_path("discover-cache.json")


def _cache():
    if _state["cache"] is None:
        c = storage.read_json(_cache_path(), {})
        _state["cache"] = c if isinstance(c, dict) else {}
    return _state["cache"]


def _newest():
    tracks = library.tracks()
    return tracks[-1]["id"] if tracks else ""


def _store(pid, res, newest):
    with _state["lock"]:
        _cache()[pid] = [time.time(), res, newest]
        try:
            storage.write_json(_cache_path(), _cache())
        except OSError:
            pass


def taste(pid):
    """Weight per artist from the profile's plays (halved every 60 days) and favourites (x3)."""
    data = profiles.get_data(pid)
    by_id = {t["id"]: t for t in library.tracks()}
    now = time.time() * 1000
    weights = {}
    for tid, p in (data.get("plays") or {}).items():
        age_days = max(0.0, (now - float(p.get("last") or 0)) / 864e5)
        weights[tid] = weights.get(tid, 0) + float(p.get("n") or 0) * 0.5 ** (age_days / 60.0)
    for tid in data.get("favs") or []:
        weights[tid] = weights.get(tid, 0) + 3.0
    per_artist = {}
    for tid, w in weights.items():
        artist = by_id.get(tid, {}).get("artist", "")
        if w > 0 and artist and artist != metadata.UNKNOWN_ARTIST:
            per_artist[artist] = per_artist.get(artist, 0) + w
    return per_artist, by_id


def added_artists(tracks, exclude):
    """The latest artists added to the library, newest first, without those in exclude."""
    out = []
    for t in reversed(list(tracks)):
        artist = t.get("artist", "")
        if artist and artist != metadata.UNKNOWN_ARTIST and artist not in exclude and artist not in out:
            out.append(artist)
    return out[:ADDED_POOL]


def related_artists(names, exclude):
    """[(name, source artist)] of Deezer's related artists, closest first, without those in exclude."""
    score, source = {}, {}
    for i, name in enumerate(names):
        try:
            artist = metadata.deezer_artist(name)
            if not artist:
                continue
            related = net.http_json(
                f"https://api.deezer.com/artist/{int(artist['id'])}/related?limit=15", timeout=10
            ).get("data", [])
        except Exception:
            continue
        for rank, r in enumerate(related):
            other = (r.get("name") or "").strip()
            if not other or other.lower() in exclude or metadata.LABEL_RE.search(other):
                continue
            score[other] = score.get(other, 0) + (len(names) - i) * (1 - rank / 20.0)
            source.setdefault(other, name)
    return [(n, source[n]) for n in sorted(score, key=score.get, reverse=True)]


class Owned:
    def __init__(self, by_id):
        tracks = by_id.values()
        self.ids = set(by_id)
        self.urls = {t.get("url") for t in tracks}
        self.keys = {(t.get("title", "").lower(), t.get("artist", "").lower()) for t in tracks}
        self.songs = {metadata.song_core(t.get("title")) for t in tracks} - {""}

    def has(self, r):
        return (
            "yt-" + r["id"] in self.ids
            or r["url"] in self.urls
            or (r["title"].lower(), r["artist"].lower()) in self.keys
            or metadata.song_core(r["title"]) in self.songs
        )


def _is_long(video):
    return int(video.get("duration") or 0) > LONG_VIDEO_S


def candidates(artist, rows, weight, owned, why):
    """{video id: (score, video)} for an artist's search results, minus owned videos and off-topic results."""
    out = {}
    for idx, r in enumerate(rows):
        if owned.has(r) or artist.lower() not in (r["title"] + " " + r["artist"]).lower():
            continue
        score = weight + (1 - idx / max(1, len(rows))) * 0.3 - (1.5 if _is_long(r) else 0)
        out[r["id"]] = (score, dict(r, why=why))
    return out


def pick(cands, limit, per_key, used, longs, *, key=lambda v: v["artist"]):
    """Best-scored videos, at most per_key per key and MAX_LONG_VIDEOS long ones overall (longs is a shared counter)."""
    picked, per = [], {}
    for _, v in sorted(cands.values(), key=lambda x: -x[0]):
        if len(picked) >= limit:
            break
        if v["id"] in used or per.get(key(v), 0) >= per_key or (_is_long(v) and longs[0] >= MAX_LONG_VIDEOS):
            continue
        longs[0] += _is_long(v)
        per[key(v)] = per.get(key(v), 0) + 1
        used.add(v["id"])
        picked.append(v)
    return picked


def _search_all(names):
    rows, threads = {}, []

    def run(name):
        try:
            rows[name] = search.youtube_background(name, RESULTS_PER_ARTIST)
        except Exception:
            rows[name] = []

    for name in names:
        th = threading.Thread(target=run, args=(name,), daemon=True)
        th.start()
        threads.append(th)
    return rows, threads


def compute(pid):
    weights, by_id = taste(pid)
    top = sorted(weights, key=weights.get, reverse=True)
    favourites = top[:TOP_ARTISTS]
    latest = added_artists(by_id.values(), favourites)
    added = random.sample(latest, min(ADDED_ARTISTS, len(latest)))
    seeds = favourites + added
    res = {"results": [], "taste": {"artists": seeds}}
    if not seeds or not search.available():
        return res
    owned = Owned(by_id)
    rows, threads = _search_all(seeds)
    in_library = {(t.get("artist") or "").strip().lower() for t in by_id.values()}
    near = related_artists(seeds, in_library)[:8]
    fresh = random.sample(near, min(NEW_ARTISTS, len(near)))
    more_rows, more_threads = _search_all([a for a, _ in fresh])
    for th in threads + more_threads:
        th.join(120)
    rows.update(more_rows)

    top_weight = max(weights.values(), default=1.0)
    known_cands = {}
    for a in seeds:
        played = a in favourites
        weight = weights[a] / top_weight + 1.0 if played else 1.6
        why = ("Because you listen to " if played else "Because you added ") + a
        for vid, c in candidates(a, rows.get(a) or [], weight, owned, why).items():
            if vid not in known_cands or known_cands[vid][0] < c[0]:
                known_cands[vid] = c
    new_cands, artist_of = {}, {}
    for a, origin in fresh:
        c = candidates(a, rows.get(a) or [], 1.0, owned, "Discovery · similar to " + origin)
        new_cands.update(c)
        artist_of.update((vid, a) for vid in c)
    used, longs = set(), [0]
    new = pick(new_cands, NEW_ARTIST_SLOTS, PER_NEW_ARTIST, used, longs, key=lambda v: artist_of[v["id"]])
    known = pick(known_cands, MAX_RESULTS - len(new), PER_CHANNEL, used, longs)
    mixed = []
    while known or new:
        mixed += known[:3]
        known = known[3:]
        if new:
            mixed.append(new.pop(0))
    res["results"] = mixed[:MAX_RESULTS]
    res["taste"]["new"] = [a for a, _ in fresh]
    return res


def _refresh(pid):
    try:
        newest = _newest()
        res = compute(pid)
        old = _cache().get(pid)
        if old and not res["results"]:
            res = old[1]  # no network, most likely: old suggestions beat none
        _store(pid, res, newest)
    finally:
        with _state["lock"]:
            _state["busy"].discard(pid)


def for_profile(pid, force=False):
    """The cached suggestions, right away. They are recomputed in the background when too old (sooner when a
    track was added since) or with force; "refreshing" then tells the page to ask again.
    Returns a copy: the caller marks owned results in place."""
    profiles.get_data(pid)
    newest = _newest()
    with _state["lock"]:
        hit = _cache().get(pid)
        max_age = REFRESH_AFTER_S if hit and hit[2:] == [newest] else REFRESH_AFTER_ADD_S
        stale = force or not hit or time.time() - hit[0] >= max_age
        start = stale and pid not in _state["busy"]
        if start:
            _state["busy"].add(pid)
        res = copy.deepcopy(hit[1]) if hit else {"results": [], "taste": {"artists": []}}
        res["refreshing"] = pid in _state["busy"]
    if start:
        threading.Thread(target=_refresh, args=(pid,), daemon=True).start()
    return res
