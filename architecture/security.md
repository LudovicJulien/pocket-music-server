# Security

There is no password: every device that can reach the board can play, add, edit and delete tracks, playlists and profiles. Keep the site on your home network and do not expose it to the Internet, or limit it to your own devices with [Tailscale](#tailscale-only).

## What protects the app

- The API refuses requests that a browser sends on behalf of another website, and requests for a domain name it does not know.
- A Content-Security-Policy lets the page run only its own scripts from the board, and load images only from the board, YouTube and Deezer.
- systemd confines the service, yt-dlp, Node and ffmpeg: they cannot read the rest of `/home`, write only to the library, the data and a cache, and share at most 400 MB of memory.
- nginx limits each device to 10 API requests a second (bursts of 50 pass), 20 image uploads a minute and 12 error reports a minute, and answers 429 past that. The page stays far below these limits; a page or a script stuck in a loop cannot keep the board busy.
- On port 8888 (plain HTTP), the music and the listening data cross the network unencrypted. Port 8443 encrypts everything.

## Tailscale only

With `"network": "tailscale"`, nginx answers only devices of your tailnet and the board itself, and refuses the others (403), including the rest of the home network. Tailscale's firewall drops packets that claim a tailnet address without coming through the tunnel, so a device on the Wi-Fi cannot pass for one of yours. The app opens at `https://<board>.<tailnet>.ts.net`, with a certificate from Tailscale that phones trust without installing anything. The old `http://...:8888` address sends tailnet devices there. Each phone needs the Tailscale app, connected; at home it connects to the board directly, and the app works away from home too.

1. Install Tailscale on the board (`curl -fsSL https://tailscale.com/install.sh | sh`, then `sudo tailscale up`) and on each phone, signed in to the same account.
2. In the Tailscale admin console, DNS page: turn on MagicDNS and HTTPS Certificates.
3. In `~/beaglemusic/config.json`, set `"network": "tailscale"`, then run `sudo sh install.sh`. It prints the new address.

If Tailscale gives no certificate, `install.sh` stops before touching nginx and the app keeps answering as before. A timer (`beaglemusic-tailscale-cert.timer`) asks Tailscale for the certificate every night; Tailscale renews it a month before the end of its 90 days, and nginx reloads when it changes. The board's name in the tailnet appears in public certificate logs. To open the app to the home network again, set `"network": "lan"` and run `install.sh`.

Phones see the new address as another site: add it to the home screen again, and download your offline music again. Profiles live on the board, so picking yours brings back favourites and history.

## HTTPS

This is for the home network, without Tailscale.

The installer makes a small certificate authority on the board (`/etc/beaglemusic/tls`, kept across reinstalls) and signs a certificate for the board's names and addresses with it. A phone trusts that certificate once the authority is installed on it, once per phone. Offline listening needs it: browsers keep files for a page only when it is secure.

The authority may only sign names in `.local`, the board's own name, `localhost`, the names in `allowed_hosts`, and private or Tailscale addresses (X.509 name constraints, which iOS and Android check). If its key leaked, it still could not sign a certificate for your bank's site. An authority made by an older install has no such limits: `install.sh` replaces it once, and says so, and each phone then needs the new one. With `"network": "tailscale"` there is no authority: `install.sh` makes none and deletes the one an earlier install left. Remove the BeagleMusic profile from the phones then (Settings, General, VPN & Device Management).

On an iPhone:

1. In Safari, open `http://beaglebone.local:8888/beaglemusic-ca.crt` (or the link in the board status panel, Secure address) and allow the download.
2. Settings, General, VPN & Device Management: install the BeagleMusic profile.
3. Settings, General, About, Certificate Trust Settings: turn on full trust for BeagleMusic.
4. Open `https://beaglebone.local:8443` and add it to the home screen again. The old icon (HTTP) is a separate app for iOS: remove it. Profiles live on the board, so picking yours brings back favourites and history.

On Android: Settings, Security, Encryption & credentials, Install a certificate, CA certificate.

The board's certificate lasts 800 days, the most iOS accepts. Rerunning `install.sh` renews it a month before it expires, and the board status panel warns before that. It is also made again when the board's name or address changes. Use the `.local` name: a DHCP address may change between two installs.

## Hardening the board

Change the `debian` password (`passwd`), then run `sudo sh scripts/tune-board.sh`. It turns off the Cockpit, Cloud9 and Node-RED web services when the image includes them, the default nginx page on port 80, and LLMNR name lookups on port 5355, which BeagleMusic does not need. It also sets up the board as described in [Watchdogs](board.md#watchdogs), [SD card](board.md#sd-card) and [System updates](board.md#system-updates). Running it again changes nothing more.
