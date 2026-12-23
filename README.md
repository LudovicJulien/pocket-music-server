<div align="center">

# BeagleMusic

**Your own music streaming app, running on a BeagleBone Black at home.**

[![CI](https://github.com/LudovicJulien/pocket-music-server/actions/workflows/ci.yml/badge.svg)](https://github.com/LudovicJulien/pocket-music-server/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

<img src="images/hero.jpg" alt="BeagleMusic on three phones: the library, the player and an album" width="880">

</div>

BeagleMusic turns a small board into a music server for your home. Search for a song from your phone, the board downloads it from YouTube, finds its album and cover, and adds it to a library you share with your household.

## What you get

- **A real app on your phone.** Add it to the home screen: it opens full screen, with lock-screen controls and gestures.
- **Music without a connection.** Download a song, an album or a playlist to your phone and play it anywhere.
- **A tidy library.** Artists, albums and covers are filled in for you, and every song plays at the same volume.
- **A profile for each listener.** Up to 12 people, each with their own favourites, suggestions and yearly recap.
- **Private access.** With Tailscale, only your own devices can open the app, at home or away.

| Download from the ⋯ menu | See what is on your phone | Make playlists |
| :---: | :---: | :---: |
| <img src="images/menu.jpg" alt="The menu of a song, with Download" width="260"> | <img src="images/downloads.jpg" alt="Downloaded songs and the space they take" width="260"> | <img src="images/playlists.jpg" alt="Three playlists with their covers" width="260"> |

<sub>The songs, artists and covers in these pictures are made up.</sub>

## Install it on a BeagleBone Black

You need a BeagleBone Black connected to your router, a microSD card with room for your music, and a computer on the same network.

### 1. Prepare the board

Put a recent [Debian image for the BeagleBone Black](https://www.beagleboard.org/distros) on the card and start the board from it. BeagleBoard's [guide](https://docs.beagleboard.org/boards/beaglebone/black/) shows how. Then connect from your computer:

```sh
ssh debian@beaglebone.local
```

If that name is not found, use the board's IP address, listed in your router's settings.

### 2. Install BeagleMusic

On the board:

```sh
passwd                                    # choose your own password
sudo apt update
sudo apt install git nginx ffmpeg
git clone https://github.com/LudovicJulien/pocket-music-server.git
cd pocket-music-server
sudo sh install.sh
sudo sh tune-board.sh                     # recommended: fewer open services, less SD card wear, security updates
```

Open `http://beaglebone.local:8888` on your phone, or `http://<board-ip>:8888`. The library starts empty: add your first song from the **Add** page.

### 3. Secure it with Tailscale

BeagleMusic has no password. Until this step, anyone on your Wi-Fi can open it and change the library. [Tailscale](https://tailscale.com) makes a private network between your devices, and the board then refuses every other one. It also gives the app a secure `https://` address, which downloads to the phone need.

1. On the board, install Tailscale and open the link it prints to sign in:

   ```sh
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```

2. Install the [Tailscale app](https://tailscale.com/download) on each phone, signed in to the same account.
3. In the Tailscale admin console, on the **DNS** page, turn on **MagicDNS** and **HTTPS Certificates**.
4. On the board, open the settings with `nano ~/beaglemusic/config.json` and add this line after the first `{`:

   ```json
   "network": "tailscale",
   ```

5. Run the installer again. It prints your new address, `https://<board>.<tailnet>.ts.net`:

   ```sh
   cd ~/pocket-music-server && sudo sh install.sh
   ```

Never open the app to the Internet with a port forward on your router. If you prefer to stay without Tailscale, [HTTPS on the home network](architecture/security.md#https) explains how to install the board's own certificate on your phones.

### 4. Put it on your home screen

On iPhone, open the address in Safari, tap **Share**, then **Add to Home Screen**. Do it after step 3: the phone treats a new address as another app, with its own downloads.

## Update

On the board:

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

## License

MIT. See [LICENSE](LICENSE).
