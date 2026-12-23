# On the server

The [README](../README.md) has the installation steps. This page explains what they put in place.

## What the installer does

It needs a recent Debian (yt-dlp needs glibc 2.31 or later), Internet access, nginx and a correct clock: HTTPS fails otherwise, so it turns on NTP. ffmpeg adds square covers, thumbnails and equal volume. The installer then:

- copies the service to `~/beaglemusic/beaglemusic/` and the page to `~/www/`;
- creates a Python venv in `/opt/beaglemusic/venv` with yt-dlp and yt-dlp-ejs (the scripts that solve YouTube's JavaScript challenges);
- installs the official Node build into `/opt/beaglemusic/node` when the system Node is older than what yt-dlp requires (22 today), after checking its SHA-256;
- sets up the `beaglemusic` systemd service, a weekly yt-dlp update (Mondays around 4 am), and nginx on port 8888, plus 8443 for HTTPS. Ports 80 and 8080 are left alone;
- makes the HTTPS certificate, see [Security](security.md#https).

Running `install.sh` again updates an existing install and keeps the config and the library. Rerun it after editing the page in `site/`: the installer builds it again (`bundle.py`) and pre-compresses it for nginx.

`sudo BOARD_NAME=music sh install.sh` also gives the board another name: the app is then at `http://music.local:8888`.

## What lives where

The board keeps the code apart from what it runs and stores:

| Folder | Holds | If lost |
| --- | --- | --- |
| `~/pocket-music-server` | The git clone: source, tests, installer. Nothing runs from here | Clone it again |
| `~/beaglemusic` | The installed service (`beaglemusic/`), `config.json`, the profiles (`data/`) and the daily backups (`backups/`) | Profiles, settings and backups are gone |
| `~/www` | The page, the music, covers, photos and `library.json` | The library is gone |

`install.sh` copies the code from the clone into the other two. The service runs the copy, so a `git pull` changes nothing until the next install, and the profiles and the settings never sit in a folder that git can commit or clean. systemd also lets the service write only to `data/`, `backups/` and `~/www`, never to its own code.

## Updating from your computer

Push the change (the pre-push hook runs the checks first, see [Tests](development.md#tests)), then:

```sh
ssh -t debian@<board-ip> "cd ~/pocket-music-server && git pull && sudo sh install.sh"
```

## Going back to an earlier version

```sh
cd ~/pocket-music-server
git log --oneline -5
git checkout <commit> && sudo sh install.sh
```

Run `git checkout main` before the next `git pull`.

## Configuration

`~/beaglemusic/config.json`:

| Key | Default | Meaning |
| --- | --- | --- |
| `library_dir` | `~/www` | Where the library and media files live |
| `min_free_mb` | 150 | Downloads are refused below this much free space |
| `youtube_api_key` | empty | Optional YouTube Data API v3 key. Searches are faster with it; the free quota allows about 100 searches a day. Without it, yt-dlp searches |
| `yt_cooldown_s` | 60 | Pause between two downloads |
| `yt_max_queue` | 5 | Downloads waiting or running at most |
| `network` | `lan` | Who may open the app: `lan`, every device of the home network; `tailscale`, only the devices of your tailnet, see [Tailscale only](security.md#tailscale-only) |
| `backup_to` | empty | A folder on a USB drive or network share that gets a copy of everything, see [Backup to a drive](#backup-to-a-drive) |
| `allowed_hosts` | `[]` | Extra domain names the site may be opened under. IP addresses, plain names such as `beaglebone`, `*.local`, `*.lan`, `*.home.arpa` and `*.ts.net` (Tailscale) already work |

Run `sudo sh install.sh` after a change.

## Performance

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

## Backup to a drive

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

## Troubleshooting

- Blank page or "service not responding": `sudo systemctl status beaglemusic`, then `journalctl -u beaglemusic -n 30`.
- Search or downloads failing: check the board status panel first. Common causes are no Internet, a wrong clock, an exhausted API quota, or a yt-dlp that needs a newer Node. Rerunning `install.sh` fixes the last one.
- yt-dlp updates: `systemctl list-timers yt-dlp-update` shows the next run, `sudo systemctl start yt-dlp-update` runs one now.
