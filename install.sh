#!/bin/sh
# Installs or updates BeagleMusic on the board. Run from the unpacked folder:  sudo sh install.sh
# Optional network name (http://music.local:8888):  sudo BOARD_NAME=music sh install.sh
set -e

[ "$(id -u)" = "0" ] || { echo "Run:  sudo sh install.sh"; exit 1; }

HERE=$(cd "$(dirname "$0")" && pwd)
USER_NAME=${SUDO_USER:-debian}
HOME_DIR=$(getent passwd "$USER_NAME" | cut -d: -f6)
APP="$HOME_DIR/beaglemusic"
SITE="$HOME_DIR/www"
VENV=/opt/beaglemusic/venv

mkdir -p "$APP" "$SITE/music" "$SITE/covers" "$SITE/thumbs" "$SITE/artists" "$SITE/playlists" "$SITE/presets" "$SITE/splash" "$APP/data" "$APP/backups"
rm -rf "$APP/beaglemusic" "$APP/beaglemusic_api.py"
cp -R "$HERE/server/beaglemusic" "$APP/"
find "$APP/beaglemusic" -name __pycache__ -prune -exec rm -rf {} +
cp "$HERE/site/sw.js" "$HERE/site/manifest.webmanifest" "$HERE/site/apple-touch-icon.png" "$HERE/site/icon-192.png" "$HERE/site/icon-512.png" "$SITE/"
cp "$HERE/site/presets/"* "$SITE/presets/"
cp "$HERE/site/splash/"* "$SITE/splash/"

if [ ! -f "$SITE/library.json" ]; then
  cp "$HERE/site/library.json" "$SITE/"
fi

if [ ! -f "$APP/config.json" ]; then
  cat > "$APP/config.json" <<EOF
{
  "youtube_api_key": "",
  "library_dir": "$SITE",
  "min_free_mb": 150,
  "ytdlp": "$VENV/bin/yt-dlp"
}
EOF
fi
# the admin password is gone: drop it from configs written before
python3 - "$APP/config.json" <<'EOF'
import json, sys
path = sys.argv[1]
with open(path, encoding="utf-8") as f:
    conf = json.load(f)
if conf.pop("password", None) is not None:
    with open(path, "w", encoding="utf-8") as f:
        json.dump(conf, f, indent=2)
        f.write("\n")
EOF
chmod 600 "$APP/config.json"
LIB=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1])).get('library_dir') or sys.argv[2])" "$APP/config.json" "$SITE")
# the drive that gets a copy of everything (backup_to): the service may write there, and nowhere else outside its folders
BACKUP_TO=$(python3 -c "import json,sys;print((json.load(open(sys.argv[1])).get('backup_to') or '').strip())" "$APP/config.json")
case "$BACKUP_TO" in
  *" "*) echo "  backup_to must not contain spaces: $BACKUP_TO"; exit 1 ;;
  ""|/*) ;;
  *) echo "  backup_to must be an absolute path, such as /mnt/backup"; exit 1 ;;
esac
# Who may open the app: lan, every device of the home network; tailscale, only the devices of the tailnet.
NETWORK=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1])).get('network') or 'lan')" "$APP/config.json")
case "$NETWORK" in
  lan|tailscale) ;;
  *) echo "  network must be \"lan\" or \"tailscale\" in $APP/config.json, not \"$NETWORK\""; exit 1 ;;
esac
# The service cannot write to its own code, so the bytecode is compiled here.
python3 -m compileall -q "$APP/beaglemusic" || true
chown -R "$USER_NAME":"$USER_NAME" "$APP" "$SITE"

# The venv belongs to the user so that the weekly update runs without root.
if [ ! -x "$VENV/bin/python" ]; then
  mkdir -p "$VENV"
  chown "$USER_NAME":"$USER_NAME" "$VENV"
  runuser -u "$USER_NAME" -- python3 -m venv "$VENV" || {
    apt-get install -y python3-venv && runuser -u "$USER_NAME" -- python3 -m venv "$VENV"; }
fi
# yt-dlp-ejs holds the scripts that solve YouTube's JavaScript challenges. yt-dlp pins its exact
# version, read here from yt-dlp's own dependencies.
cat > /opt/beaglemusic/update-ytdlp.sh <<EOF
#!/bin/sh
set -e
"$VENV/bin/pip" install -q -U yt-dlp
EJS=\$("$VENV/bin/python" -c "import importlib.metadata as m; r=[x for x in (m.requires('yt-dlp') or []) if x.startswith('yt-dlp-ejs')]; print(r[0].split(';')[0].replace(' ', '') if r else '')")
[ -z "\$EJS" ] || "$VENV/bin/pip" install -q -U "\$EJS"
# pip sometimes forgets to recreate the yt-dlp program during an upgrade
[ -x "$VENV/bin/yt-dlp" ] || "$VENV/bin/pip" install -q --force-reinstall --no-deps yt-dlp
# leftovers of an interrupted upgrade, which pip renames to ~...
rm -rf "$VENV"/lib/python3*/site-packages/~*
EOF
chmod 755 /opt/beaglemusic/update-ytdlp.sh
runuser -u "$USER_NAME" -- /bin/sh /opt/beaglemusic/update-ytdlp.sh \
  || echo "  Warning: yt-dlp could not be installed or updated. Is the board online?"

# Each yt-dlp release requires a minimum Node version. When the system Node is older, the official
# build (SHA-256 checked) goes into /opt/beaglemusic/node, leaving Debian's Node alone.
NODE_DIR=/opt/beaglemusic/node
NODE_MIN=$("$VENV/bin/python" -c "from yt_dlp.utils._jsruntime import NodeJsRuntime as N; print(N.MIN_SUPPORTED_VERSION[0])" 2>/dev/null || echo 22)
HAVE_NODE=0
for n in "$NODE_DIR/bin/node" "$(command -v node || true)"; do
  [ -x "$n" ] || continue
  m=$("$n" --version 2>/dev/null | sed 's/^v\([0-9]*\).*/\1/' || true)
  [ -n "$m" ] && [ "$m" -ge "$NODE_MIN" ] && HAVE_NODE=1
done
if [ "$HAVE_NODE" = 0 ]; then
  case "$(uname -m)" in armv7l) NA=armv7l ;; aarch64) NA=arm64 ;; x86_64) NA=x64 ;; *) NA="" ;; esac
  T=$(mktemp -d)
  BASE="https://nodejs.org/dist/latest-v$NODE_MIN.x"
  if [ -n "$NA" ] && curl -fsSL "$BASE/SHASUMS256.txt" -o "$T/SUMS" \
     && F=$(grep -o "node-v[0-9.]*-linux-$NA.tar.xz" "$T/SUMS" | head -1) && [ -n "$F" ] \
     && curl -fsSL "$BASE/$F" -o "$T/$F" && (cd "$T" && grep " $F\$" SUMS | sha256sum -c - >/dev/null); then
    rm -rf "$NODE_DIR" && mkdir -p "$NODE_DIR"
    tar -xJf "$T/$F" -C "$NODE_DIR" --strip-components=1
    chown -R "$USER_NAME":"$USER_NAME" "$NODE_DIR"
    echo "  Node $("$NODE_DIR/bin/node" --version) installed in $NODE_DIR (yt-dlp needs Node $NODE_MIN+)."
  else
    echo "  Warning: Node $NODE_MIN+ could not be installed. Is the board online? Adding tracks from YouTube will fail."
  fi
  rm -rf "$T"
fi
command -v ffmpeg >/dev/null || echo "  Tip: run apt install ffmpeg to get cover thumbnails and even volume between tracks."

cat > /etc/systemd/system/beaglemusic.service <<EOF
[Unit]
Description=BeagleMusic API
After=network.target

[Service]
User=$USER_NAME
# The service says when it is ready, then keeps proving that it answers (see core/watchdog.py). After 90 seconds
# without an answer, systemd restarts it.
Type=notify
NotifyAccess=main
WatchdogSec=90
Environment=BM_CONFIG=$APP/config.json
Environment=PATH=$VENV/bin:/usr/local/bin:/usr/bin:/bin
WorkingDirectory=$APP
ExecStart=$VENV/bin/python -m beaglemusic
Restart=always
RestartSec=3

# yt-dlp, Node and ffmpeg handle files from the Internet: they see nothing of /home but the app,
# and write only to the library, the data and the cache. Node compiles code at run time, which
# rules out MemoryDenyWriteExecute.
ProtectHome=tmpfs
BindReadOnlyPaths=$APP
BindPaths=$APP/data $APP/backups $LIB
ProtectSystem=strict
# the "-" lets the service start while the drive is unplugged
ReadWritePaths=$APP/data $APP/backups $LIB${BACKUP_TO:+ -$BACKUP_TO}
CacheDirectory=beaglemusic
Environment=XDG_CACHE_HOME=/var/cache/beaglemusic
PrivateTmp=yes
PrivateDevices=yes
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
ProtectProc=invisible
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
SystemCallArchitectures=native
SystemCallFilter=@system-service
# The board has 512 MB. If a tool still runs out, only that tool is killed.
MemoryHigh=320M
MemoryMax=400M
OOMPolicy=continue
TasksMax=128

[Install]
WantedBy=multi-user.target
EOF

# YouTube changes often: update yt-dlp every Monday around 4 am, then restart the service to load it.
# Persistent=true catches up at boot when the board was off.
cat > /etc/systemd/system/yt-dlp-update.service <<EOF
[Unit]
Description=Update yt-dlp for BeagleMusic
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=$USER_NAME
ExecStart=/bin/sh /opt/beaglemusic/update-ytdlp.sh
ExecStartPost=+/bin/systemctl restart beaglemusic
EOF
cat > /etc/systemd/system/yt-dlp-update.timer <<EOF
[Unit]
Description=Weekly yt-dlp update

[Timer]
OnCalendar=Mon *-*-* 04:00
RandomizedDelaySec=1h
Persistent=true

[Install]
WantedBy=timers.target
EOF

# HTTPS on port 8443, with a certificate signed by a small authority made on the board. A phone trusts it once the
# authority's certificate (beaglemusic-ca.crt, on the site) is installed. The authority is kept across reinstalls;
# the board's certificate is made again when its names or addresses change, and a month before it expires.
# iOS refuses certificates valid more than 825 days.
TLS=/etc/beaglemusic/tls
mkdir -p "$TLS"
chmod 755 "$TLS"
NAME=$(echo "${BOARD_NAME:-$(hostname)}" | tr '[:upper:]' '[:lower:]')
if [ ! -f "$TLS/ca.key" ]; then
  openssl req -x509 -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -days 3650 \
    -subj "/CN=BeagleMusic $NAME" -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" -keyout "$TLS/ca.key" -out "$TLS/ca.crt" 2>/dev/null
  chmod 600 "$TLS/ca.key"
fi
SANS="DNS:$NAME.local,DNS:$NAME,DNS:localhost,IP:127.0.0.1"
for ip in $(hostname -I); do SANS="$SANS,IP:$ip"; done
for h in $(python3 -c "import json,sys;print(' '.join(json.load(open(sys.argv[1])).get('allowed_hosts') or []))" "$APP/config.json"); do
  SANS="$SANS,DNS:$h"
done
if [ ! -f "$TLS/server.crt" ] || [ "$(cat "$TLS/server.sans" 2>/dev/null)" != "$SANS" ] \
  || ! openssl x509 -checkend 2592000 -noout -in "$TLS/server.crt" >/dev/null; then
  printf 'subjectAltName=%s\nbasicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n' "$SANS" > "$TLS/server.ext"
  openssl req -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -subj "/CN=$NAME.local" \
    -keyout "$TLS/server.key" -out "$TLS/server.csr" 2>/dev/null
  openssl x509 -req -in "$TLS/server.csr" -CA "$TLS/ca.crt" -CAkey "$TLS/ca.key" -set_serial "0x$(openssl rand -hex 8)" \
    -days 800 -extfile "$TLS/server.ext" -out "$TLS/server.crt" 2>/dev/null
  chmod 600 "$TLS/server.key"
  rm -f "$TLS/server.csr" "$TLS/server.ext"
  echo "$SANS" > "$TLS/server.sans"
fi
# On the tailnet, Tailscale gives a certificate that phones trust as it is, for <board>.<tailnet>.ts.net. Asked for
# before nginx changes, so that a refusal leaves the app as it was. A timer asks again every day: Tailscale renews
# the certificate a month before its end (it lasts 90 days).
TS_NAME=""
if [ "$NETWORK" = tailscale ]; then
  command -v tailscale >/dev/null || { echo "  network is tailscale, but Tailscale is not installed (see the README)."; exit 1; }
  TS_NAME=$(tailscale status --json 2>/dev/null \
    | python3 -c "import json,sys;print(json.load(sys.stdin)['Self']['DNSName'].rstrip('.'))" 2>/dev/null || true)
  case "$TS_NAME" in
    *.ts.net) ;;
    *) echo "  The board has no name in the tailnet: is it connected (tailscale up), with MagicDNS on?"; exit 1 ;;
  esac
  if ! tailscale cert --cert-file "$TLS/tailscale.crt" --key-file "$TLS/tailscale.key" "$TS_NAME" >/dev/null 2>&1; then
    echo "  Tailscale gave no certificate for $TS_NAME. In the admin console, DNS page, turn on HTTPS Certificates,"
    echo "  then run install.sh again. Nothing was changed for nginx: the app still answers as before."
    exit 1
  fi
  chmod 600 "$TLS/tailscale.key"
  chmod 644 "$TLS/tailscale.crt"
  echo "$TS_NAME" > "$TLS/tailscale.name"
  cat > /opt/beaglemusic/renew-tailscale-cert.sh <<'EOF'
#!/bin/sh
# Asks Tailscale for the board's certificate again, and has nginx take it when it changed.
set -e
TLS=/etc/beaglemusic/tls
before=$(sha256sum "$TLS/tailscale.crt")
tailscale cert --cert-file "$TLS/tailscale.crt" --key-file "$TLS/tailscale.key" "$(cat "$TLS/tailscale.name")"
chmod 600 "$TLS/tailscale.key"
chmod 644 "$TLS/tailscale.crt"
[ "$before" = "$(sha256sum "$TLS/tailscale.crt")" ] || systemctl reload nginx
EOF
  cat > /etc/systemd/system/beaglemusic-tailscale-cert.service <<'EOF'
[Unit]
Description=Renew the Tailscale certificate of BeagleMusic
After=tailscaled.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/bin/sh /opt/beaglemusic/renew-tailscale-cert.sh
EOF
  cat > /etc/systemd/system/beaglemusic-tailscale-cert.timer <<'EOF'
[Unit]
Description=Daily check of the Tailscale certificate of BeagleMusic

[Timer]
OnCalendar=*-*-* 03:30
RandomizedDelaySec=1h
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now beaglemusic-tailscale-cert.timer >/dev/null 2>&1
elif [ -f /etc/systemd/system/beaglemusic-tailscale-cert.timer ]; then
  systemctl disable --now beaglemusic-tailscale-cert.timer >/dev/null 2>&1 || true
fi

# only the authority's certificate goes on the site, never its key
openssl x509 -in "$TLS/ca.crt" -outform der -out "$SITE/beaglemusic-ca.crt"
chmod 644 "$SITE/beaglemusic-ca.crt"

# An nginx location with an add_header of its own drops those of the server: each one includes this file.
# The policy only lets the board's own scripts run (app.js), and inline ones by their hash.
mkdir -p /etc/nginx/snippets
cat > /etc/nginx/snippets/beaglemusic-headers.conf <<EOF
add_header Content-Security-Policy "$(python3 "$HERE/csp.py" "$HERE/site/index.html")" always;
add_header X-Content-Type-Options nosniff always;
add_header Referrer-Policy same-origin always;
EOF

# The site itself, written by its own script so that the tests can check it with nginx. A site that nginx
# refuses would stop nginx at the next boot: the previous one is put back.
NGINX_SITE=/etc/nginx/sites-available/beaglemusic
SITE="$SITE" TLS="$TLS" NETWORK="$NETWORK" TS_NAME="$TS_NAME" sh "$HERE/nginx-site.sh" > "$NGINX_SITE.new"
[ -f "$NGINX_SITE" ] && cp "$NGINX_SITE" "$NGINX_SITE.old"
mv "$NGINX_SITE.new" "$NGINX_SITE"
# Earlier versions named this site "monsite". Both would listen on port 8888.
rm -f /etc/nginx/sites-enabled/monsite /etc/nginx/sites-available/monsite
ln -sf "$NGINX_SITE" /etc/nginx/sites-enabled/beaglemusic

if ! nginx -t; then
  [ -f "$NGINX_SITE.old" ] && mv "$NGINX_SITE.old" "$NGINX_SITE"
  echo "nginx refused the new site, the previous one is back. Nothing else was changed after this point."
  exit 1
fi
rm -f "$NGINX_SITE.old"
# The page is put together from site/css and site/js into index.html, app.css and app.js.
python3 "$HERE/bundle.py" "$HERE/site" "$SITE"
# nginx serves these files as they are (gzip_static): compressing on every visit cost 63 ms of CPU on the board.
for f in index.html app.css app.js; do
  gzip -9 -k -f "$SITE/$f"
  chown "$USER_NAME":"$USER_NAME" "$SITE/$f" "$SITE/$f.gz"
done
systemctl reload-or-restart nginx
systemctl daemon-reload
systemctl enable beaglemusic >/dev/null 2>&1
systemctl enable --now yt-dlp-update.timer >/dev/null 2>&1
systemctl restart beaglemusic

# avahi announces <name>.local, which iPhone, Mac and recent Android resolve.
if [ -n "$BOARD_NAME" ]; then
  case "$BOARD_NAME" in
    *[!a-z0-9-]*|-*|*-) echo "  Invalid BOARD_NAME: use lowercase letters, digits and hyphens only (for example music)."; exit 1 ;;
  esac
  OLD=$(hostname)
  hostnamectl set-hostname "$BOARD_NAME"
  if grep -q "^127.0.1.1" /etc/hosts; then
    sed -i "s/^127\.0\.1\.1.*/127.0.1.1\t$BOARD_NAME.localdomain\t$BOARD_NAME/" /etc/hosts
  else
    printf '127.0.1.1\t%s.localdomain\t%s\n' "$BOARD_NAME" "$BOARD_NAME" >> /etc/hosts
  fi
  systemctl restart avahi-daemon 2>/dev/null || true
  echo "  Board name: $OLD -> $BOARD_NAME"
fi

# Without a correct clock, HTTPS downloads fail ("certificate not yet valid").
timedatectl set-ntp true 2>/dev/null || true

echo "BeagleMusic is installed."
if [ "$NETWORK" = tailscale ]; then
  echo "Open, from a device of your tailnet:  https://$TS_NAME"
  echo "Other devices are refused."
else
  echo "Open:  http://$(hostname | tr '[:upper:]' '[:lower:]').local:8888"
  echo "  or:  http://$(hostname -I | awk '{print $1}'):8888"
  echo "Secure (after installing the certificate, see the README):  https://$(hostname | tr '[:upper:]' '[:lower:]').local:8443"
fi
