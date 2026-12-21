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
cp -r "$HERE/server/beaglemusic" "$APP/"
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
NAME=$(echo "${BOARD_NAME:-$(hostname)}" | tr 'A-Z' 'a-z')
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

# nginx 1.25.1 moved http2 from the listen line to a directive of its own, and warns about the old way
NGINX_VERSION=$(nginx -v 2>&1 | sed -n 's|.*nginx/\([0-9.]*\).*|\1|p')
if printf '1.25.1\n%s\n' "$NGINX_VERSION" | sort -V -C; then
  H2_LISTEN=""
  H2_DIRECTIVE="http2 on;"
else
  H2_LISTEN=" http2"
  H2_DIRECTIVE=""
fi

# Port 8888, so that the board's own pages on 80 and 8080 stay untouched.
cat > /etc/nginx/sites-available/beaglemusic <<EOF
server {
    listen 8888;
    listen [::]:8888;
    listen 8443 ssl$H2_LISTEN;
    listen [::]:8443 ssl$H2_LISTEN;
    $H2_DIRECTIVE
    ssl_certificate $TLS/server.crt;
    ssl_certificate_key $TLS/server.key;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:beaglemusic:1m;
    root $SITE;
    index index.html;
    autoindex off;
    client_max_body_size 8k;

    # The service compares Host with Origin to refuse other sites.
    proxy_set_header Host \$http_host;

    gzip on;
    gzip_static on;
    gzip_types text/css application/javascript application/json application/manifest+json image/svg+xml;
    # buffered to spare the SD card
    access_log /var/log/nginx/access.log combined buffer=64k flush=30m;

    include /etc/nginx/snippets/beaglemusic-headers.conf;

    location ~ ^/api/(artist|playlist)-image$ {
        client_max_body_size 4m;
        proxy_pass http://127.0.0.1:8890;
        proxy_read_timeout 60s;
    }
    location = /api/profile-data {
        client_max_body_size 256k;
        proxy_pass http://127.0.0.1:8890;
    }
    location /api/ {
        proxy_pass http://127.0.0.1:8890;
        proxy_read_timeout 60s;
    }
    location = /manifest.webmanifest {
        default_type application/manifest+json;
    }
    location = /library.json {
        include /etc/nginx/snippets/beaglemusic-headers.conf;
        add_header Cache-Control "no-cache";
    }
    location ~ /\. { deny all; }
    # media files get a new name whenever they change, so phones may keep them for a year
    location ~ ^/(music|covers|thumbs|artists|playlists)/ {
        include /etc/nginx/snippets/beaglemusic-headers.conf;
        add_header Cache-Control "public, max-age=31536000, immutable";
    }
    location ^~ /presets/ {
        include /etc/nginx/snippets/beaglemusic-headers.conf;
        add_header Cache-Control "public, max-age=604800";
    }
    # app.css and app.js are named with a version that changes with their content (see bundle.py)
    location ~ ^/app\.(css|js)$ {
        include /etc/nginx/snippets/beaglemusic-headers.conf;
        add_header Cache-Control "public, max-age=31536000, immutable";
    }
    # the service worker must always be checked for a new version
    location = /sw.js {
        include /etc/nginx/snippets/beaglemusic-headers.conf;
        add_header Cache-Control "no-cache";
    }
    location = /index.html {
        include /etc/nginx/snippets/beaglemusic-headers.conf;
        add_header Cache-Control "no-cache";
    }
    location / {
        try_files \$uri \$uri/ =404;
    }
}
EOF
# Earlier versions named this site "monsite". Both would listen on port 8888.
rm -f /etc/nginx/sites-enabled/monsite /etc/nginx/sites-available/monsite
ln -sf /etc/nginx/sites-available/beaglemusic /etc/nginx/sites-enabled/beaglemusic

nginx -t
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
echo "Open:  http://$(hostname | tr 'A-Z' 'a-z').local:8888"
echo "  or:  http://$(hostname -I | awk '{print $1}'):8888"
echo "Secure (after installing the certificate, see the README):  https://$(hostname | tr 'A-Z' 'a-z').local:8443"
