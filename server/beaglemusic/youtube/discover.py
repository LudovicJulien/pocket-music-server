"""YouTube suggestions ("For you") around the artists a profile plays most and the ones just added to the library,
plus a few nearby artists it doesn't have yet."""

import copy
import random
import threading
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field

from ..core import config, net, storage
from ..core.types import JsonObject
from ..core.units import HOUR_S
from ..music import library, profiles, shares
from . import metadata, search

REFRESH_AFTER_S = 6 * HOUR_S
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
NEW_ARTIST_POOL = 8
NEW_ARTIST_SLOTS = 6
PER_NEW_ARTIST = 3
# known artists' videos shown between two discoveries
KNOWN_PER_NEW = 3
SEARCH_WAIT_S = 120

# Taste: plays count less with age, favourites count as FAVOURITE_PLAYS plays
PLAYS_HALF_LIFE_DAYS = 60.0
FAVOURITE_PLAYS = 3.0
DAY_MS = 864e5
# Scores: a seed artist's weight, plus up to RANK_BONUS for the top search results, minus LONG_PENALTY for long videos
RANK_BONUS = 0.3
LONG_PENALTY = 1.5
ADDED_WEIGHT = 1.6
NEW_ARTIST_WEIGHT = 1.0
RELATED_ASKED = 15
RELATED_RANK_DECAY = 20.0

_state: JsonObject = {"cache": None, "lock": threading.Lock(), "busy": set()}


@dataclass(frozen=True)
class Seed:
    """An artist whose videos are searched, with the weight of its results and the reason the page shows."""

    artist: str
    weight: float
    why: str


# {video id: (score, video)}
Candidates = dict[str, tuple[float, JsonObject]]


def _cache_path() -> str:
    return config.data_path("discover-cache.json")


def _cache() -> JsonObject:
    if _state["cache"] is None:
        c = storage.read_json(_cache_path(), {})
        _state["cache"] = c if isinstance(c, dict) else {}
    return _state["cache"]


def _newest(pid: str) -> str:
    tracks = shares.tracks_of(pid)
    return tracks[-1]["id"] if tracks else ""


def _store(pid: str, res: JsonObject, newest: str) -> None:
    with _state["lock"]:
        _cache()[pid] = [time.time(), res, newest]
        try:
            storage.write_json(_cache_path(), _cache())
        except OSError as e:
            print(f"Suggestions not saved, kept in memory: {e}", flush=True)


def _track_weights(data: JsonObject) -> dict[str, float]:
    now = time.time() * 1000
    weights: dict[str, float] = {}
    for tid, p in (data.get("plays") or {}).items():
        age_days = max(0.0, (now - float(p.get("last") or 0)) / DAY_MS)
        weights[tid] = weights.get(tid, 0) + float(p.get("n") or 0) * 0.5 ** (age_days / PLAYS_HALF_LIFE_DAYS)
    for tid in data.get("favs") or []:
        weights[tid] = weights.get(tid, 0) + FAVOURITE_PLAYS
    return weights


def taste(pid: str) -> tuple[dict[str, float], dict[str, JsonObject]]:
    """Weight per artist from the profile's plays (halved every 60 days) and favourites, and its tracks by id."""
    by_id = {t["id"]: t for t in shares.tracks_of(pid)}
    per_artist: dict[str, float] = {}
    for tid, w in _track_weights(profiles.get_data(pid)).items():
        artist = by_id.get(tid, {}).get("artist", "")
        if w > 0 and artist and artist != metadata.UNKNOWN_ARTIST:
            per_artist[artist] = per_artist.get(artist, 0) + w
    return per_artist, by_id


def added_artists(tracks: Iterable[JsonObject], exclude: list[str]) -> list[str]:
    """The latest artists added to the library, newest first, without those in exclude."""
    out: list[str] = []
    for t in reversed(list(tracks)):
        artist = t.get("artist", "")
        if artist and artist != metadata.UNKNOWN_ARTIST and artist not in exclude and artist not in out:
            out.append(artist)
    return out[:ADDED_POOL]


def _deezer_related(name: str) -> list[JsonObject]:
    try:
        artist = metadata.deezer_artist(name)
        if not artist:
            return []
        url = f"https://api.deezer.com/artist/{int(artist['id'])}/related?limit={RELATED_ASKED}"
        return net.http_json(url, timeout=10).get("data", [])
    except net.FETCH_ERRORS:
        return []


def related_artists(names: list[str], exclude: set[str]) -> list[tuple[str, str]]:
    """[(name, source artist)] of Deezer's related artists, closest first, without those in exclude."""
    score: dict[str, float] = {}
    source: dict[str, str] = {}
    for i, name in enumerate(names):
        for rank, r in enumerate(_deezer_related(name)):
            other = (r.get("name") or "").strip()
            if not other or other.lower() in exclude or metadata.LABEL_RE.search(other):
                continue
            score[other] = score.get(other, 0) + (len(names) - i) * (1 - rank / RELATED_RANK_DECAY)
            source.setdefault(other, name)
    return [(n, source[n]) for n in sorted(score, key=lambda n: score[n], reverse=True)]


class Owned:
    """What the board has, in any library, to leave out of the suggestions: the same video, or the same song from
    another one. The page suggests the songs of the other profiles on its own."""

    def __init__(self, tracks: list[JsonObject]) -> None:
        self.ids = {t.get("id") for t in tracks}
        self.urls = {t.get("url") for t in tracks}
        self.keys = {(t.get("title", "").lower(), t.get("artist", "").lower()) for t in tracks}
        self.songs = {metadata.song_core(t.get("title")) for t in tracks} - {""}

    def has(self, r: JsonObject) -> bool:
        return (
            "yt-" + r["id"] in self.ids
            or r["url"] in self.urls
            or (r["title"].lower(), r["artist"].lower()) in self.keys
            or metadata.song_core(r["title"]) in self.songs
        )


def _is_long(video: JsonObject) -> bool:
    return int(video.get("duration") or 0) > LONG_VIDEO_S


def candidates(seed: Seed, rows: list[JsonObject], owned: Owned) -> Candidates:
    """A seed's search results, minus owned videos and off-topic results."""
    out = {}
    for idx, r in enumerate(rows):
        if owned.has(r) or seed.artist.lower() not in (r["title"] + " " + r["artist"]).lower():
            continue
        score = seed.weight + (1 - idx / max(1, len(rows))) * RANK_BONUS - (LONG_PENALTY if _is_long(r) else 0)
        out[r["id"]] = (score, dict(r, why=seed.why))
    return out


@dataclass
class Picker:
    """Picks the best videos over several calls: never the same one twice, and MAX_LONG_VIDEOS long ones overall."""

    used: set[str] = field(default_factory=set)
    longs: int = 0

    def _takes(self, video: JsonObject) -> bool:
        return video["id"] not in self.used and not (_is_long(video) and self.longs >= MAX_LONG_VIDEOS)

    def pick(
        self, cands: Candidates, limit: int, per_key: int, key: Callable[[JsonObject], str] = lambda v: v["artist"]
    ) -> list[JsonObject]:
        """Best-scored videos, at most per_key per key."""
        picked: list[JsonObject] = []
        per: dict[str, int] = {}
        for _, v in sorted(cands.values(), key=lambda x: -x[0]):
            if len(picked) >= limit:
                break
            if not self._takes(v) or per.get(key(v), 0) >= per_key:
                continue
            self.longs += _is_long(v)
            per[key(v)] = per.get(key(v), 0) + 1
            self.used.add(v["id"])
            picked.append(v)
        return picked


def _search_all(names: list[str]) -> tuple[dict[str, list[JsonObject]], list[threading.Thread]]:
    rows: dict[str, list[JsonObject]] = {}
    threads = []

    def run(name: str) -> None:
        try:
            rows[name] = search.youtube_background(name, RESULTS_PER_ARTIST)
        except search.SEARCH_ERRORS:
            rows[name] = []

    for name in names:
        th = threading.Thread(target=run, args=(name,), daemon=True)
        th.start()
        threads.append(th)
    return rows, threads


def _seeds(weights: dict[str, float], by_id: dict[str, JsonObject]) -> list[Seed]:
    """The artists played most, and a few drawn among those added lately."""
    favourites = sorted(weights, key=lambda a: weights[a], reverse=True)[:TOP_ARTISTS]
    latest = added_artists(by_id.values(), favourites)
    top_weight = max(weights.values(), default=1.0)
    played = [Seed(a, weights[a] / top_weight + 1.0, "Because you listen to " + a) for a in favourites]
    added = [
        Seed(a, ADDED_WEIGHT, "Because you added " + a) for a in random.sample(latest, min(ADDED_ARTISTS, len(latest)))
    ]
    return played + added


def _best_of(seeds: list[Seed], rows: dict[str, list[JsonObject]], owned: Owned) -> Candidates:
    """The candidates of every seed; a video found for two seeds keeps its best score."""
    best: Candidates = {}
    for seed in seeds:
        for vid, c in candidates(seed, rows.get(seed.artist) or [], owned).items():
            if vid not in best or best[vid][0] < c[0]:
                best[vid] = c
    return best


def _interleave(known: list[JsonObject], new: list[JsonObject]) -> list[JsonObject]:
    """A discovery after every KNOWN_PER_NEW known videos."""
    mixed = []
    while known or new:
        mixed += known[:KNOWN_PER_NEW]
        known = known[KNOWN_PER_NEW:]
        if new:
            mixed.append(new.pop(0))
    return mixed[:MAX_RESULTS]


def compute(pid: str) -> JsonObject:
    weights, by_id = taste(pid)
    seeds = _seeds(weights, by_id)
    res: JsonObject = {"results": [], "taste": {"artists": [s.artist for s in seeds]}}
    if not seeds or not search.available():
        return res
    rows, threads = _search_all([s.artist for s in seeds])
    in_library = {(t.get("artist") or "").strip().lower() for t in by_id.values()}
    near = related_artists([s.artist for s in seeds], in_library)[:NEW_ARTIST_POOL]
    fresh = [
        Seed(a, NEW_ARTIST_WEIGHT, "Discovery · similar to " + origin)
        for a, origin in random.sample(near, min(NEW_ARTISTS, len(near)))
    ]
    more_rows, more_threads = _search_all([s.artist for s in fresh])
    for th in threads + more_threads:
        th.join(SEARCH_WAIT_S)
    rows.update(more_rows)

    owned, picker = Owned(library.tracks()), Picker()
    new_cands = _best_of(fresh, rows, owned)
    artist_of = {vid: seed.artist for seed in fresh for vid in candidates(seed, rows.get(seed.artist) or [], owned)}
    new = picker.pick(new_cands, NEW_ARTIST_SLOTS, PER_NEW_ARTIST, key=lambda v: artist_of[v["id"]])
    known = picker.pick(_best_of(seeds, rows, owned), MAX_RESULTS - len(new), PER_CHANNEL)
    res["results"] = _interleave(known, new)
    res["taste"]["new"] = [s.artist for s in fresh]
    return res


def _refresh(pid: str) -> None:
    try:
        newest = _newest(pid)
        res = compute(pid)
        old = _cache().get(pid)
        if old and not res["results"]:
            res = old[1]  # no network, most likely: old suggestions beat none
        _store(pid, res, newest)
    finally:
        with _state["lock"]:
            _state["busy"].discard(pid)


def for_profile(pid: str, force: bool = False) -> JsonObject:
    """The cached suggestions, right away. They are recomputed in the background when too old (sooner when a
    track was added since) or with force; "refreshing" then tells the page to ask again."""
    profiles.get_data(pid)
    newest = _newest(pid)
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
