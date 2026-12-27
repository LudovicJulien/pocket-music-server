"""The 30-second clip that Deezer offers of a suggested video's song."""

from ..core import net
from ..core.units import MB
from . import metadata

# 30 seconds at 128 kbit/s take about 0.5 MB
CLIP_MAX_BYTES = 2 * MB
CLIP_TIMEOUT_S = 15


def fetch(video_title: str, channel: str, duration: int) -> bytes | None:
    """The clip as MP3, or None when Deezer does not have the song. Its address expires, so it is asked every time."""
    artist = metadata.pick_artist({"title": video_title, "channel": channel})
    title = metadata.clean_title(video_title, artist)
    track = metadata.deezer_track(artist, title, duration, metadata.title_artists(video_title))
    if not track or not track["preview_url"]:
        return None
    return net.http_get(track["preview_url"], timeout=CLIP_TIMEOUT_S, limit=CLIP_MAX_BYTES)
