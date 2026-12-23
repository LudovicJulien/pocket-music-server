# Pocket Music Server

A self-hosted music app for a home network, built for a BeagleBone Black (one ARM core, 512 MB of RAM) and used from phones. The board downloads music from YouTube, cleans up the metadata, and serves a library you browse and play like a streaming app: albums, artists, favourites, playlists, a queue, listener profiles and "For you" suggestions.

The app itself is called BeagleMusic.

```
Phone ──► nginx :8888 (HTTP) or :8443 (HTTPS) ──► index.html, library.json, music/, covers/, thumbs/ ...
                 └─ /api/ ──► Python service :8890 (127.0.0.1) ──► yt-dlp workers ──► YouTube
                                                               └─► Deezer (albums, covers, artist photos)
```

The service uses only the Python standard library. yt-dlp, Node and ffmpeg are the only outside tools.

## What it does

- **Add music** from the Add page: search YouTube (with suggestions while you type) or paste a link. Downloads go through a queue, one at a time, with a 60-second pause between two downloads and at most 5 waiting, so YouTube does not flag the board.
- **Clean metadata.** Artist names are taken from YouTube's artist field, then from the channel when the video title names it too, then from "Artist - Title" in the title, then from the channel alone, with record labels filtered out. When YouTube does not know the album, the board asks Deezer for the album and its cover.
- **Edit a track.** Title, artist and album can be corrected from the track menu, by hand or with a Deezer lookup that also offers the cover.
- **Artist photos** come from the artist's official YouTube channel (800 px), or from Deezer. A photo uploaded by hand is never replaced.
- **Square covers.** When Deezer has no cover, the board crops the YouTube thumbnail to a square and removes its black bars, so the phone's lock screen shows it full size.
- **Equal volume.** With ffmpeg installed, the board measures each track (EBU R128) and re-encodes those more than 1.5 dB away from -14 LUFS. The gain goes into the file rather than through Web Audio, because on iPhone Web Audio playback can stop when the screen locks. It takes about 2 minutes per track on the board, in the background.
- **Playback.** A queue you can reorder by dragging, shuffle, repeat, and lock-screen controls. When the queue runs out, Autoplay (the ∞ button) continues with similar songs from the library. The next track is downloaded while the current one plays. Crossfade (2 to 12 seconds) is available except on iPhone, where iOS does not let a page set the volume. In Safari, an AirPlay button picks the speaker.
- **Playlists** with their own image, either a preset or a photo from the phone. Drag tracks to reorder them.
- **Touch gestures.** Swipe a track right to play it next or left to make it a favourite, hold it to open its menu, and swipe the player to change tracks. To go back, swipe right from the left edge, or from any part of a page that has no track or scrolling shelf under the finger.
- **Profiles.** Up to 12 listeners. Each has their own favourites, play counts, resume position and yearly recap, stored on the board and synced across devices.
- **For you.** Suggestions around the artists a profile plays most, plus a few related artists from Deezer that are not in the library yet. Refreshed every 6 hours, or 30 minutes after the last refresh when a track was added.
- **Offline listening.** Download a song from its ⋯ menu, or an album or a playlist from its page, and it plays without the board, at home with the board off or away from the Wi-Fi. The app itself opens without the board too, from what the phone kept. Songs added later to a downloaded playlist come along, and Library, Downloaded lists what is on the phone, what is still coming and the space each album takes. Needs the secure address (see [HTTPS](#https)).
- **Trash.** Any device can delete a track. It stays 7 days in the trash on the Add page and can be restored to its place in the library and playlists. When space runs out, the oldest deleted tracks go first.
- **Board status** at the bottom of the Add page: free space, memory, load, uptime, yt-dlp version, update dates, background work, alerts (a missing or outdated Node, for example), and the JavaScript errors phones ran into, with the page and the device. A red dot on the Add tab flags a serious problem.

## Install on the board

You need a recent Debian image on the board (yt-dlp needs glibc 2.31 or later), Internet access, nginx, and a correct clock (HTTPS fails otherwise; the installer turns on NTP).

```sh
ssh debian@<board-ip>
sudo apt install git
git clone https://github.com/LudovicJulien/pocket-music-server.git
cd pocket-music-server
sudo sh install.sh
```

Then open `http://beaglebone.local:8888` or `http://<board-ip>:8888`. The library starts empty.

To give the board a friendlier name: `sudo BOARD_NAME=music sh install.sh`, then use `http://music.local:8888`.

The installer:

- copies the service to `~/beaglemusic/beaglemusic/` and the page to `~/www/`;
- creates a Python venv in `/opt/beaglemusic/venv` with yt-dlp and yt-dlp-ejs (the scripts that solve YouTube's JavaScript challenges);
- installs the official Node build into `/opt/beaglemusic/node` when the system Node is older than what yt-dlp requires (22 today), after checking its SHA-256;
- sets up the `beaglemusic` systemd service, a weekly yt-dlp update (Mondays around 4 am), and nginx on port 8888, plus 8443 for HTTPS. Ports 80 and 8080 are left alone;
- makes the HTTPS certificate, see below.

Running `install.sh` again updates an existing install and keeps the config and the library. Rerun it after editing the page in `site/`: the installer builds it again (`bundle.py`) and pre-compresses it for nginx.

### What lives where

The board keeps the code apart from what it runs and stores:

| Folder | Holds | If lost |
| --- | --- | --- |
| `~/pocket-music-server` | The git clone: source, tests, installer. Nothing runs from here | Clone it again |
| `~/beaglemusic` | The installed service (`beaglemusic/`), `config.json`, the profiles (`data/`) and the daily backups (`backups/`) | Profiles, settings and backups are gone |
| `~/www` | The page, the music, covers, photos and `library.json` | The library is gone |

`install.sh` copies the code from the clone into the other two. The service runs the copy, so a `git pull` changes nothing until the next install, and the profiles and the settings never sit in a folder that git can commit or clean. systemd also lets the service write only to `data/`, `backups/` and `~/www`, never to its own code.

### Update

On your computer, push the change (the pre-push hook runs the checks first, see [Tests](#tests)). Then on the board:

```sh
cd ~/pocket-music-server && git pull && sudo sh install.sh
```

Or in one go from your computer: `ssh -t debian@<board-ip> "cd ~/pocket-music-server && git pull && sudo sh install.sh"`. Phones pick up the new page the next time the app opens.

To go back to an earlier version:

```sh
cd ~/pocket-music-server
git log --oneline -5
git checkout <commit> && sudo sh install.sh
```

Run `git checkout main` before the next `git pull`.

`sudo apt install ffmpeg` adds square covers, thumbnails and equal volume.

## Configuration

`~/beaglemusic/config.json`:

| Key | Default | Meaning |
| --- | --- | --- |
| `library_dir` | `~/www` | Where the library and media files live |
| `min_free_mb` | 150 | Downloads are refused below this much free space |
| `youtube_api_key` | empty | Optional YouTube Data API v3 key. Searches are faster with it; the free quota allows about 100 searches a day. Without it, yt-dlp searches |
| `yt_cooldown_s` | 60 | Pause between two downloads |
| `yt_max_queue` | 5 | Downloads waiting or running at most |
| `network` | `lan` | Who may open the app: `lan`, every device of the home network; `tailscale`, only the devices of your tailnet, see [Tailscale only](#tailscale-only) |
| `backup_to` | empty | A folder on a USB drive or network share that gets a copy of everything, see [Backup to a drive](#backup-to-a-drive) |
| `allowed_hosts` | `[]` | Extra domain names the site may be opened under. IP addresses, plain names such as `beaglebone`, `*.local`, `*.lan`, `*.home.arpa` and `*.ts.net` (Tailscale) already work |

There is no password: every device that can reach the board can play, add, edit and delete tracks, playlists and profiles. Keep the site on your home network and do not expose it to the Internet, or limit it to your own devices with [Tailscale](#tailscale-only).

## Security

- The API refuses requests that a browser sends on behalf of another website, and requests for a domain name it does not know.
- A Content-Security-Policy lets the page run only its own scripts from the board, and load images only from the board, YouTube and Deezer.
- systemd confines the service, yt-dlp, Node and ffmpeg: they cannot read the rest of `/home`, write only to the library, the data and a cache, and share at most 400 MB of memory.
- nginx limits each device to 10 API requests a second (bursts of 50 pass), 20 image uploads a minute and 12 error reports a minute, and answers 429 past that. The page stays far below these limits; a page or a script stuck in a loop cannot keep the board busy.
- On port 8888 (plain HTTP), the music and the listening data cross the network unencrypted. Port 8443 encrypts everything.

### Tailscale only

With `"network": "tailscale"`, nginx answers only devices of your tailnet and the board itself, and refuses the others (403), including the rest of the home network. Tailscale's firewall drops packets that claim a tailnet address without coming through the tunnel, so a device on the Wi-Fi cannot pass for one of yours. The app opens at `https://<board>.<tailnet>.ts.net`, with a certificate from Tailscale that phones trust without installing anything. The old `http://...:8888` address sends tailnet devices there. Each phone needs the Tailscale app, connected; at home it connects to the board directly, and the app works away from home too.

1. Install Tailscale on the board (`curl -fsSL https://tailscale.com/install.sh | sh`, then `sudo tailscale up`) and on each phone, signed in to the same account.
2. In the Tailscale admin console, DNS page: turn on MagicDNS and HTTPS Certificates.
3. In `~/beaglemusic/config.json`, set `"network": "tailscale"`, then run `sudo sh install.sh`. It prints the new address.

If Tailscale gives no certificate, `install.sh` stops before touching nginx and the app keeps answering as before. A timer (`beaglemusic-tailscale-cert.timer`) asks Tailscale for the certificate every night; Tailscale renews it a month before the end of its 90 days, and nginx reloads when it changes. The board's name in the tailnet appears in public certificate logs. To open the app to the home network again, set `"network": "lan"` and run `install.sh`.

Phones see the new address as another site: add it to the home screen again, and download your offline music again. Profiles live on the board, so picking yours brings back favourites and history.

### HTTPS

The installer makes a small certificate authority on the board (`/etc/beaglemusic/tls`, kept across reinstalls) and signs a certificate for the board's names and addresses with it. A phone trusts that certificate once the authority is installed on it, once per phone. Offline listening needs it: browsers keep files for a page only when it is secure.

The authority may only sign names in `.local`, the board's own name, `localhost`, the names in `allowed_hosts`, and private or Tailscale addresses (X.509 name constraints, which iOS and Android check). If its key leaked, it still could not sign a certificate for your bank's site. An authority made by an older install has no such limits: `install.sh` replaces it once, and says so, and each phone then needs the new one. With `"network": "tailscale"` there is no authority: `install.sh` makes none and deletes the one an earlier install left. Remove the BeagleMusic profile from the phones then (Settings, General, VPN & Device Management).

On an iPhone:

1. In Safari, open `http://beaglebone.local:8888/beaglemusic-ca.crt` (or the link in the board status panel, Secure address) and allow the download.
2. Settings, General, VPN & Device Management: install the BeagleMusic profile.
3. Settings, General, About, Certificate Trust Settings: turn on full trust for BeagleMusic.
4. Open `https://beaglebone.local:8443` and add it to the home screen again. The old icon (HTTP) is a separate app for iOS: remove it. Profiles live on the board, so picking yours brings back favourites and history.

On Android: Settings, Security, Encryption & credentials, Install a certificate, CA certificate.

The board's certificate lasts 800 days, the most iOS accepts. Rerunning `install.sh` renews it a month before it expires, and the board status panel warns before that. It is also made again when the board's name or address changes. Use the `.local` name: a DHCP address may change between two installs.

On a BeagleBone, change the `debian` password (`passwd`), then run `sudo sh tune-board.sh`. It turns off the Cockpit, Cloud9 and Node-RED web services when the image includes them, the default nginx page on port 80, and LLMNR name lookups on port 5355, which BeagleMusic does not need. It also sets up the board as described in [Watchdogs](#watchdogs), [SD card](#sd-card) and [System updates](#system-updates). Running it again changes nothing more.

## Performance on the board

Measured on a BeagleBone Black:

- yt-dlp stays loaded in two worker processes (25 to 50 MB each), one for searches and one for downloads, because starting yt-dlp costs 2.6 s. A search takes about 2 s.
- A download takes about 20 s. The first one after YouTube changes its player takes about 50 s, because Node needs 35 s to analyse the player. The service keeps the result for the following downloads. If YouTube stays silent for 3 minutes, the worker is killed and restarted.
- ffmpeg is suspended while a download runs. With a single core, running both doubled the download time (121 s instead of 52 s).
- Lists load 128 px thumbnails of 2 to 7 KB, and cards 400 px ones of about 20 KB, instead of full covers of 20 to 70 KB. They are WebP when ffmpeg can write it (Debian's can), JPEG otherwise. With WebP, the board also makes a full-size WebP copy of each cover for the album page and the player, at about 45 % of the JPEG's weight.
- Until a cover arrives, its square shows the cover's average colour, measured by the board along with the thumbnails.
- Media files get a new name whenever they change, so phones cache them for a year.
- The page downloads the next track in the queue while the current one plays, so it can start even if the Wi-Fi drops. Tracks over 15 minutes are streamed as usual to spare the phone's memory.
- `library.json` stays in memory until the file changes. Parsing 2,000 tracks takes 140 ms on the board.

## Watchdogs

- The service tells systemd when it is ready, then every 30 seconds sends itself a request (`/api/ping`) through the same threads as the phones'. When it answers, it feeds the systemd watchdog. A service that runs but stops answering for 90 seconds is restarted.
- `tune-board.sh` turns on the watchdog in the board's processor: if the whole system freezes, the board restarts after 30 seconds.

## SD card

SD cards wear out with writes. `tune-board.sh` keeps the system journal in memory (up to 32 MB, lost at reboot), sets swappiness to 10 so swap is used only when memory runs out, and mounts the root file system with `noatime` so that reading a file writes nothing. It edits `/etc/fstab` only when `noatime` is missing, and keeps the previous one as `/etc/fstab.before-tune`.

## System updates

`tune-board.sh` has Debian install its security fixes every morning around 6 am (`unattended-upgrades`). When one of them needs a restart, a new kernel for example, the board restarts at 4 am the next night, and only then. Playback stops during the minute it takes; the profiles are written to the card before the service stops. The log is in `/var/log/unattended-upgrades/`.

## Data safety

- `library.json` and the profiles are written atomically and flushed to the SD card, so a power cut leaves either the old or the new version.
- A copy of both goes to `~/beaglemusic/backups/YYYY-MM-DD/` every day, kept 14 days.
- If `library.json` is unreadable at start-up, the service sets it aside and restores the latest readable backup. While it is unreadable, every change is refused rather than written over it.

### Backup to a drive

Everything above lives on the SD card, and SD cards wear out. With `backup_to` set, the board copies the music, covers, photos, `library.json`, the profiles and the daily backups to another drive every 6 hours. Only new or changed files travel after the first copy. Thumbnails are left out because the board makes them again.

The folder must be on a mounted drive. If the drive is missing, or the folder turns out to be on the SD card itself (a drive that failed to mount leaves an empty folder there), nothing is copied and the board status panel says why. Songs deleted on the board are deleted from the copy too. The daily backups stay 60 days on the drive.

A USB drive, formatted on a computer (exFAT works with both Windows and Mac):

```sh
sudo mkdir -p /mnt/backup
sudo blkid                     # note the UUID of the drive, for example 1234-ABCD
echo 'UUID=1234-ABCD /mnt/backup exfat defaults,nofail,uid=debian,gid=debian 0 0' | sudo tee -a /etc/fstab
sudo mount -a
```

A share on a NAS works the same way with a `cifs` or `nfs` line in `/etc/fstab`, also with `nofail` so the board still starts when the NAS is off. Then set `"backup_to": "/mnt/backup"` in `~/beaglemusic/config.json` and run `install.sh` again: the service is only allowed to write to the folders it needs, and the installer adds this one.

To restore on a new card, install BeagleMusic, stop the service, then copy back from `/mnt/backup/beaglemusic`: `music`, `covers`, `artists`, `playlists` and `library.json` into `~/www`, and `profiles` into `~/beaglemusic/data`. Start the service again; it makes the thumbnails on its own.

## Run it on your computer

Same page and same service, without the board. Useful to work on the page or try searching and downloading for real.

1. Install Python 3, then `pip install -U yt-dlp`, and Node 22 or later.
2. Run `python dev.py` (or double-click `dev.bat` on Windows).
3. Open `http://localhost:8888`.

The page is put together from `site/` on every reload, so edits show up at once. Offline listening works there too: browsers treat `localhost` as secure. Music, covers and profiles go to `dev/`; delete it to start over. For an API key: `YOUTUBE_API_KEY=... python dev.py`.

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
    playlists.py  playlist operations
    profiles.py   profiles and their listening data
    artists.py    artist photos
    trash.py      deleted tracks, kept 7 days
  youtube/        search, suggestions and downloads
    downloads.py  the download queue and the YouTube download pipeline
    ytdlp.py      yt-dlp worker processes and the JavaScript runtime check
    ytworker.py   the worker process itself (imports nothing from the package)
    search.py     YouTube search and search suggestions
    discover.py   "For you" suggestions
    metadata.py   artist and title cleanup, Deezer lookups
  system/         the board and background jobs
    media.py      square covers, thumbnails and loudness normalisation with ffmpeg
    health.py     the board status panel
    pageerrors.py the JavaScript errors the phones report
    backups.py    daily backups and recovery
site/           the web app
  index.html    the HTML
  css/          the styles, joined into app.css in the order of their names
  js/           the script, joined into app.js the same way and sharing one scope, as one file would
  sw.js         the service worker: the app and downloaded songs without the board
bundle.py       builds index.html, app.css and app.js; their names carry a version, so phones keep them until they change
csp.py          the Content-Security-Policy
install.sh      board installer
nginx-site.sh   the nginx site, written by install.sh
tune-board.sh   board setup: unused web and network services off, fewer SD card writes, hardware watchdog, security updates
e2e/            browser tests, run by e2e.sh
dev.py          local development server
```

## Tests

```sh
pip install -r requirements-dev.txt   # ruff and mypy, at the versions CI uses
npm ci                                # Prettier and ESLint, for the page
sh check.sh                           # what CI runs: lint, format, types, shell scripts, tests, browser tests
git config core.hooksPath .githooks   # once per clone: check.sh runs before every push
```

`check.sh` needs Docker for the nginx test and the browser tests; it takes about a minute. Without shellcheck installed, it only checks the shell scripts for syntax. `E2E=0 sh check.sh` leaves the browser tests out.

The pre-push hook checks each commit as it will be pushed, so changes not yet committed neither help nor hurt, and refuses the push when a check fails. The tools are pinned because a new release can add rules that fail code that passed before; raise a version in `requirements-dev.txt` or `package.json` on purpose, and fix what it finds in the same commit.

`tests/test_api.py` starts the real service on a temporary library and drives it over HTTP. Outbound traffic goes to a dead proxy, and a local stub stands in for the YouTube API, so the tests never touch the network. `tests/test_units.py` covers the page's security policy, metadata cleanup, delayed profile writes, loudness gain, square covers, profile data validation, suggestion ranking, search priority, the trash, phones that disconnect mid-answer, the ffmpeg pause and the yt-dlp worker restart.

`tests/test_nginx.py` writes the nginx site and has nginx 1.22 (Debian 12) and 1.26 (Debian 13) check it with `nginx -t` in Docker. A site that nginx refuses would stop it at the next boot. Without Docker this test is skipped, except in CI.

`e2e/test_app.py` runs `dev.py` on a small library and drives the page in Chromium and in WebKit, Safari's engine, on an iPhone-sized touch screen: every page opens, the back button and the swipe close an album, a playlist is made without a password, and an error on the page reaches the board status panel. Any JavaScript error fails the test. `e2e.sh` runs it inside the Playwright Docker image, which has both browsers and their libraries, at the version pinned in `requirements-dev.txt`. WebKit on Linux cannot make touch events, so the swipe test runs in Chromium only.

## Troubleshooting

- Blank page or "service not responding": `sudo systemctl status beaglemusic`, then `journalctl -u beaglemusic -n 30`.
- Search or downloads failing: check the board status panel first. Common causes are no Internet, a wrong clock, an exhausted API quota, or a yt-dlp that needs a newer Node. Rerunning `install.sh` fixes the last one.
- yt-dlp updates: `systemctl list-timers yt-dlp-update` shows the next run, `sudo systemctl start yt-dlp-update` runs one now.

## iPhone home screen

In Safari, tap Share, then "Add to Home Screen". The app then opens full screen with its own icon and launch screen. The home page shows this tip on iPhone until you dismiss it or install the app.

## License

MIT. See [LICENSE](LICENSE).
