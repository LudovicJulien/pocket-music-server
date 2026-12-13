import os
import threading
from http.server import ThreadingHTTPServer

from . import api
from .core import config
from .music import artists, library
from .system import backups, media
from .youtube import downloads, ytdlp


def main():
    config.load()
    for folder in ("music", "covers", "thumbs", "artists", "playlists"):
        os.makedirs(config.library_path(folder), exist_ok=True)
    library.ensure_exists()
    backups.restore_if_corrupt()
    missing = artists.forget_missing()
    if missing:
        print("Artist photos missing on disk, forgotten: " + ", ".join(missing), flush=True)
    downloads.start()
    ytdlp.start_workers()
    threading.Thread(target=media.run_forever, daemon=True).start()
    threading.Thread(target=backups.run_forever, daemon=True).start()
    server = ThreadingHTTPServer((config.CFG["listen"], int(config.CFG["port"])), api.Handler)
    print(f"BeagleMusic API on {config.CFG['listen']}:{config.CFG['port']}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
