# Development

## Run it on your computer

Same page and same service, without the board. Useful to work on the page or try searching and downloading for real.

1. Install Python 3, then `pip install -U yt-dlp`, and Node 22 or later.
2. Run `python scripts/dev.py` (or double-click `scripts/dev.bat` on Windows).
3. Open `http://localhost:8888`.

The page is put together from `site/` on every reload, so edits show up at once. Offline listening works there too: browsers treat `localhost` as secure. Music, covers and profiles go to `dev/`; delete it to start over. For an API key: `YOUTUBE_API_KEY=... python scripts/dev.py`.

## Code layout

```
server/beaglemusic/
  __main__.py     start-up: folders, recovery, background threads, HTTP server
  api.py          routes and error-to-status mapping
  core/           shared by everything else
    config.py     config.json and paths
    errors.py     exceptions that the API turns into HTTP statuses
    types.py      JsonObject, the type of a track, a playlist or an API answer
    units.py      MB, HOUR_S and DAY_S
    storage.py    durable JSON writes, safe paths, free space
    net.py        HTTP requests and image downloads
    watchdog.py   start-up and watchdog messages to systemd
  music/          the library and its listeners
    library.py    library.json: cached reads, locked edits
    tracks.py     add, remove and edit tracks, Deezer covers
    shares.py     whose library each song and playlist is in
    playlists.py  playlist operations
    profiles.py   profiles and their listening data, kept 7 days once deleted
    artists.py    artist photos
    trash.py      deleted tracks, kept 7 days
  youtube/        search, suggestions and downloads
    downloads.py  the download queue and the YouTube download pipeline
    ytdlp.py      yt-dlp worker processes and the JavaScript runtime check
    ytworker.py   the worker process itself (imports nothing from the package)
    search.py     YouTube search and search suggestions
    discover.py   "For you" suggestions
    preview.py    30-second clips of the suggestions, from Deezer
    metadata.py   artist and title cleanup, Deezer lookups
  system/         the board and background jobs
    media.py      square covers, thumbnails and loudness normalisation with ffmpeg
    health.py     the board status panel
    pageerrors.py the JavaScript errors the phones report
    backups.py    daily backups and recovery
    offsite.py    the copy of everything to another drive (backup_to)
site/           the web app
  index.html    the HTML
  css/          the styles, joined into app.css in the order of their names
  js/           the script, joined into app.js the same way and sharing one scope, as one file would
  sw.js         the service worker: the app and downloaded songs without the board
install.sh      installs or updates the app on the server
scripts/
  dev.py          local development server (dev.bat starts it on Windows)
  check.sh        everything CI checks
  e2e.sh          runs the browser tests in Docker
  lint-js.js      ESLint on the page's script, as bundle.py joins it
  bundle.py       builds index.html, app.css and app.js; their names carry a version, so phones keep them until they change
  csp.py          the Content-Security-Policy
  nginx-site.sh   the nginx site, written by install.sh
  local-tls.sh    the certificate for HTTPS on the home network, made by install.sh
  tune-board.sh   board setup: unused web and network services off, fewer SD card writes, hardware watchdog, security updates
tests/          tests of the service, the page's build and the nginx site
e2e/            browser tests
```

## Tests

```sh
pip install -r requirements-dev.txt   # ruff and mypy, at the versions CI uses
npm ci                                # Prettier and ESLint, for the page
sh scripts/check.sh                   # what CI runs: lint, format, types, shell scripts, tests, browser tests
git config core.hooksPath .githooks   # once per clone: check.sh runs before every push
```

`check.sh` needs Docker for the nginx test and the browser tests; it takes about a minute. Without shellcheck installed, it only checks the shell scripts for syntax. `E2E=0 sh scripts/check.sh` leaves the browser tests out.

The pre-push hook checks each commit as it will be pushed, so changes not yet committed neither help nor hurt, and refuses the push when a check fails. The tools are pinned because a new release can add rules that fail code that passed before; raise a version in `requirements-dev.txt` or `package.json` on purpose, and fix what it finds in the same commit.

`tests/test_api.py` starts the real service on a temporary library and drives it over HTTP. Outbound traffic goes to a dead proxy, and a local stub stands in for the YouTube API, so the tests never touch the network. `tests/test_units.py` covers the page's security policy, metadata cleanup, delayed profile writes, loudness gain, square covers, profile data validation, suggestion ranking, search priority, the trash, phones that disconnect mid-answer, the ffmpeg pause and the yt-dlp worker restart.

`tests/test_nginx.py` writes the nginx site and has nginx 1.22 (Debian 12) and 1.26 (Debian 13) check it with `nginx -t` in Docker. A site that nginx refuses would stop it at the next boot. Without Docker this test is skipped, except in CI.

`e2e/test_app.py` runs `dev.py` on a small library and drives the page in Chromium and in WebKit, Safari's engine, on an iPhone-sized touch screen: every page opens, the back button and the swipe close an album, a playlist is made without a password, and an error on the page reaches the board status panel. Any JavaScript error fails the test. `e2e.sh` runs it inside the Playwright Docker image, which has both browsers and their libraries, at the version pinned in `requirements-dev.txt`. WebKit on Linux cannot make touch events, so the swipe test runs in Chromium only.

## The diagrams

Each diagram is a web page in `architecture/diagrams/`, with a light and a dark theme that follow the browser's. Their look follows [diagram-design](https://github.com/cathrynlavery/diagram-design). After a change, take a picture of the page in each theme, at double size, into `images/`.

| Page | Shown in | Size | Pictures |
|---|---|---|---|
| `architecture/diagrams/architecture.html` | `architecture/README.md` | 880 × 552 | `architecture.png`, `architecture-dark.png` |
| `architecture/diagrams/song.html` | `architecture/features.md` | 880 × 296 | `song.png`, `song-dark.png` |
