"""Turning YouTube video metadata into clean artist / title / album fields."""

import re
import urllib.parse
from collections.abc import Iterable

from ..core.net import FETCH_ERRORS, http_json
from ..core.types import JsonObject

UNKNOWN_ARTIST = "Unknown artist"
# results asked of Deezer per search
DEEZER_HITS = 15
LABEL_RE = re.compile(
    r"\b(records?|recordings|music|label|entertainment|productions?|official|vevo|network|media|tv|channel)\b", re.I
)
SPLIT_RE = re.compile(r"\s*(?:,|&|\bet\b|\band\b|\bx\b|\bfeat\.?|\bft\.?|\bvs\.?|\bwith\b)\s*", re.I)
DASH_RE = re.compile(r"^\s*(.+?)\s+[-–—]\s+(.+)$")
NOISE_RE = re.compile(
    r"\s*[\(\[](?:[^\)\]]*\b(?:official|officiel(?:le)?|clip|video|vid[ée]o|audio|lyrics?|paroles"
    r"|visuali[sz]er|hd|hq|4k|remastered \d{4})\b[^\)\]]*)[\)\]]",
    re.I,
)
FEAT_RE = re.compile(r"\b(?:featuring|feat\.?|ft\.?)\s+", re.I)
TOPIC_RE = re.compile(r"\s+-\s+Topic$")
HASHTAGS_RE = re.compile(r"(?:\s+#[^\W\d]\w*)+\s*$")
# "I.U.B- Agadir": a space on one side is enough, so that hyphenated names stay whole.
PARTS_RE = re.compile(r"\s+[-–—|]\s*|\s*[-–—|]\s+")


def split_dash(title: str | None) -> tuple[str, str] | None:
    """'Artist - Song' -> ('Artist', 'Song'), else None."""
    m = DASH_RE.match(title or "")
    return (m.group(1), m.group(2)) if m else None


def split_artists(text: str, keep_labels: bool = True) -> list[str]:
    """'CircoLoco Records et Prospa' -> ['Prospa']. With keep_labels=False, a text made only of labels gives []."""
    parts = [p.strip() for p in SPLIT_RE.split(text or "") if p.strip()]
    return [p for p in parts if not LABEL_RE.search(p)] or (parts if keep_labels else [])


def title_artists(title: str | None) -> list[str]:
    dash = split_dash(title)
    return split_artists(dash[0]) if dash else []


def channel_name(meta: JsonObject) -> str:
    return TOPIC_RE.sub("", meta.get("channel") or meta.get("uploader") or "").strip()


def name_core(name: str) -> str:
    """'DJ Iub' and 'I.U.B' -> 'iub'."""
    return re.sub(r"[\W_]+", "", re.sub(r"^\s*dj\b", "", (name or "").lower()))


def around_name(title: str | None, name: str) -> tuple[str, str, str] | None:
    """What comes before and after name when it is one of the dash-separated parts of a title, else None."""
    title = title or ""
    core, start = name_core(name), 0
    cuts = [m.span() for m in PARTS_RE.finditer(title)]
    if not core or not cuts:
        return None
    for i, (end, following) in enumerate([*cuts, (len(title), len(title))]):
        if name_core(title[start:end]) == core:
            return (
                title[: cuts[i - 1][0]] if i else "",
                title[following:],
                title[slice(*cuts[i - 1])].strip() if i else "",
            )
        start = following
    return None


def own_channel(meta: JsonObject) -> str:
    """The channel, when the title names it too: 'Some Series - I.U.B- Song' on the channel DJ Iub."""
    channel, title = channel_name(meta), meta.get("title")
    if LABEL_RE.search(channel) or not around_name(title, channel):
        return ""
    # 'Lynda - Song' on the channel LYNDA: the title has the nicer spelling
    return next((a for a in title_artists(title) if a.lower() == channel.lower()), channel)


def pick_artist(meta: JsonObject) -> str:
    """YouTube's artist field when it names a person, then a channel that the title names too, then 'Artist - Song' in
    the title, then the channel."""
    artists = meta.get("artists") if isinstance(meta.get("artists"), list) else None
    named = split_artists(", ".join(artists) if artists else meta.get("artist") or "", keep_labels=False)
    if named:
        return named[0]
    return own_channel(meta) or (title_artists(meta.get("title")) or [channel_name(meta) or UNKNOWN_ARTIST])[0]


def clean_title(title: str, artist: str) -> str:
    """'Prospa - Dreams (Featuring X) [Official Video]' -> 'Dreams (feat. X)'."""
    t = HASHTAGS_RE.sub("", NOISE_RE.sub("", title or "")).strip()
    around = around_name(t, artist)
    if around:
        before, after, separator = around
        # 'Artist - Song' and 'Series - Artist - Song', but 'Song - Artist' and 'Song | Artist - Genre'
        t = before if before and (separator == "|" or not after) else after
    dash = split_dash(t)
    if not around and dash and artist and artist.lower() in dash[0].lower():
        t = dash[1].strip()
    return " ".join(FEAT_RE.sub("feat. ", t).split()) or (title or "").strip()


def title_core(title: str | None) -> str:
    """Lower-case title without brackets, guests or punctuation, for comparisons."""
    t = re.sub(r"[\(\[].*?[\)\]]", "", title or "")
    t = re.split(r"\s(?:feat\.?|ft\.?|featuring)\s", t, flags=re.I)[0]
    return re.sub(r"[^\w]+", " ", t.lower()).strip()


def song_core(video_title: str | None) -> str:
    """'Prospa - Dreams (Featuring X) [Official Video]' -> 'dreams': recognises the same song uploaded twice."""
    t = HASHTAGS_RE.sub("", NOISE_RE.sub("", video_title or ""))
    dash = split_dash(t)
    return title_core(dash[1] if dash else t)


def deezer_track(artist: str, title: str, duration: int = 0, also: Iterable[str] = ()) -> JsonObject | None:
    """The Deezer track whose artist and title both match, as {title, artist, artist_id, album, cover_url,
    preview_url}, or None. also: other accepted artist names (guests, artists listed in the video title)."""
    core = title_core(title)
    if not core or not artist:
        return None
    names = {n.strip().lower() for n in (artist,) + tuple(also) if n and n.strip()}
    try:
        d = http_json(
            "https://api.deezer.com/search?" + urllib.parse.urlencode({"q": f"{artist} {core}", "limit": DEEZER_HITS}),
            timeout=10,
        )
    except FETCH_ERRORS:
        return None
    hits = [
        h
        for h in d.get("data", [])
        if (h.get("artist") or {}).get("name", "").strip().lower() in names
        and title_core(h.get("title")) == core
        and (h.get("album") or {}).get("title")
    ]
    if not hits:
        return None
    if duration:
        hits.sort(key=lambda h: abs(int(h.get("duration") or 0) - duration))
    hit = hits[0]
    album = hit["album"]
    cover = album.get("cover_big") or album.get("cover_xl") or ""
    # Deezer keeps "feat." out of its titles, so the caller's title is returned.
    return {
        "title": title,
        "artist": hit["artist"]["name"],
        "artist_id": int(hit["artist"].get("id") or 0),
        "album": album["title"],
        "cover_url": "" if "/images/cover//" in cover else cover,
        "preview_url": hit.get("preview") or "",
    }


def deezer_artist(name: str, artist_id: int | None = None) -> JsonObject | None:
    """By id when known; otherwise the most followed exact-name match (Deezer has many homonyms)."""
    if artist_id:
        a = http_json(f"https://api.deezer.com/artist/{int(artist_id)}", timeout=10)
        return a if a.get("id") else None
    d = http_json(
        "https://api.deezer.com/search/artist?" + urllib.parse.urlencode({"q": name, "limit": DEEZER_HITS}), timeout=10
    )
    same = [a for a in d.get("data", []) if a.get("name", "").strip().lower() == name.strip().lower()]
    return max(same, key=lambda a: int(a.get("nb_fan") or 0)) if same else None
