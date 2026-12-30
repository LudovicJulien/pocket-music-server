<div align="center">

# Pocket Music Server

**Your own music streaming app, running on any home server.**

[![CI](https://github.com/LudovicJulien/pocket-music-server/actions/workflows/ci.yml/badge.svg)](https://github.com/LudovicJulien/pocket-music-server/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

<img src="images/hero.jpg" alt="The app on three phones: the library, the player and an album" width="880">

</div>

Pocket Music Server turns a Raspberry Pi, a mini PC, an old laptop or a small board into a music server for your home. The library lives on your own hardware, and you listen from your phone, even without a connection. The server is written in Python with no web framework and the app in plain JavaScript. A board with one core and 512 MB of RAM is enough to run the server. Songs are added from YouTube with [yt-dlp](https://github.com/yt-dlp/yt-dlp), for content you have the right to download ([see below](#content-and-rights)). On the phone, the app is called BeagleMusic.

## What you get

- **A real app on your phone.** Add it to the home screen: it opens full screen, with lock-screen controls and gestures.
- **Music without a connection.** Download a song, an album or a playlist to your phone and play it anywhere.
- **A tidy library.** Artists, albums and covers are filled in for you, and every song plays at the same volume.
- **A library for each listener.** Up to 12 profiles, each with their own songs, playlists, favourites, suggestions and yearly recap.
- **Private access.** With Tailscale, only your own devices can open the app, at home or away.

| Download from the ⋯ menu | See what is on your phone | Make playlists |
| :---: | :---: | :---: |
| <img src="images/menu.jpg" alt="The menu of a song, with Download" width="260"> | <img src="images/downloads.jpg" alt="Downloaded songs and the space they take" width="260"> | <img src="images/playlists.jpg" alt="Three playlists with their covers" width="260"> |

<sub>The songs, artists and covers in these pictures are made up.</sub>

## Install it on your server

You need a computer that stays on at home, with:

- Debian, or a system based on it such as Ubuntu or Raspberry Pi OS;
- an x86-64, ARM64 or ARMv7 processor (on a Raspberry Pi: Pi 2 or later, or Zero 2 W). 512 MB of RAM is enough;
- a user account that can run `sudo`;
- ports 8888 and 8443 free, plus 443 if you use Tailscale.

It was built and tested on a BeagleBone Black, with one core and 512 MB of RAM.

### 1. Connect to the server

```sh
ssh <user>@<server-ip>
```

<details>
<summary><b>Starting from a new BeagleBone Black</b></summary>
<br>

Put a recent [Debian image](https://www.beagleboard.org/distros) on a microSD card and start the board from it. BeagleBoard's [guide](https://docs.beagleboard.org/boards/beaglebone/black/) shows how. Then connect with `ssh debian@beaglebone.local` and choose your own password with `passwd`.

After step 2, also run `sudo sh scripts/tune-board.sh`. It turns off the services the image starts by default, spares the SD card and installs security updates every day, restarting the board at 4 am when one needs it. Leave it out on a server that does other work: it changes settings of the whole system. [Hardening the board](architecture/security.md#hardening-the-board) lists them.

</details>

### 2. Install the app

```sh
sudo apt update
sudo apt install git curl nginx ffmpeg avahi-daemon
git clone https://github.com/LudovicJulien/pocket-music-server.git
cd pocket-music-server
sudo sh install.sh
```

The installer prints the address to open on your phone, such as `http://<server-name>.local:8888`. The library starts empty: add your first song from the **Add** page.

### 3. Secure it with Tailscale

The app has no password. Until this step, anyone on your Wi-Fi can open it and change the library. [Tailscale](https://tailscale.com) makes a private network between your devices, and the server then refuses every other one. It also gives the app a secure `https://` address, which downloads to the phone need.

1. On the server, install Tailscale and open the link it prints to sign in:

   ```sh
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```

2. Install the [Tailscale app](https://tailscale.com/download) on each phone, signed in to the same account.
3. In the Tailscale admin console, on the **DNS** page, turn on **MagicDNS** and **HTTPS Certificates**.
4. On the server, open the settings with `nano ~/beaglemusic/config.json` and add this line after the first `{`:

   ```json
   "network": "tailscale",
   ```

5. Run the installer again. It prints your new address, `https://<server>.<tailnet>.ts.net`:

   ```sh
   cd ~/pocket-music-server && sudo sh install.sh
   ```

Never open the app to the Internet with a port forward on your router. If you prefer to stay without Tailscale, [HTTPS on the home network](architecture/security.md#https) explains how to install the server's own certificate on your phones.

### 4. Put it on your home screen

On iPhone, open the address in Safari, tap **Share**, then **Add to Home Screen**. Do it after step 3: the phone treats a new address as another app, with its own downloads.

## Update

On the server:

```sh
cd ~/pocket-music-server && git pull && sudo sh install.sh
```

Your music, profiles and settings stay in place. Phones get the new version the next time the app opens.

## Learn more

- [Architecture](architecture/README.md): how the pieces fit together
- [Features](architecture/features.md) in detail
- [Settings, backups and troubleshooting](architecture/board.md)
- [Security](architecture/security.md)
- [Development](architecture/development.md): run it on your computer, code layout and tests

## Content and rights

This is a personal, educational project. It is not affiliated with or endorsed by YouTube, Google or Deezer, and their names belong to their owners. The repository contains no music.

You are responsible for what you download. Only download content that you own, that is in the public domain, or that its rights holder and your local law allow you to copy. YouTube's [terms of service](https://www.youtube.com/t/terms) restrict downloading, and Deezer's terms apply to the album details and covers.

## License

The code is under the MIT license, which does not cover the content you download with it. See [LICENSE](LICENSE).
