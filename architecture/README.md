# Architecture

Pocket Music Server runs on any Debian home server. It was designed for a BeagleBone Black, with one ARM core and 512 MB of RAM, which explains many of the choices described here. These pages call the server "the board", and the app BeagleMusic.

nginx serves the page and the media files. A Python service answers `/api/`, downloads the music and looks after the library.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../images/architecture-dark.png">
  <img src="../images/architecture.png" alt="The phone talks to nginx on the server. nginx reads the page and the music from the library, and passes /api/ calls to the Python service. The service writes to the library, downloads from YouTube through yt-dlp, asks Deezer for albums and covers, and runs ffmpeg for covers and volume." width="880">
</picture>

The service uses only the Python standard library. yt-dlp, Node and ffmpeg are the only outside tools. The page is plain HTML, CSS and JavaScript, with no framework.

| Document | Covers |
| --- | --- |
| [Features](features.md) | How each feature behaves, with its limits |
| [Server](board.md) | What the installer does, folders, settings, backups, performance, troubleshooting |
| [Security](security.md) | What protects the app, Tailscale, HTTPS on the home network |
| [Development](development.md) | Running the app on a computer, code layout, tests |
