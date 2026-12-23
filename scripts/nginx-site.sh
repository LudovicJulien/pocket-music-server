#!/bin/sh
# Prints the nginx site of BeagleMusic: install.sh writes it to /etc/nginx/sites-available/beaglemusic, and
# tests/test_nginx.py has real nginx builds check it.
# Usage:  SITE=/home/debian/www TLS=/etc/beaglemusic/tls sh scripts/nginx-site.sh
# NGINX_VERSION may name the version to write for, instead of the installed one.
# NETWORK=tailscale TS_NAME=<board>.<tailnet>.ts.net: only devices of the tailnet get in, on https://TS_NAME with the
# certificate Tailscale gives ($TLS/tailscale.crt). Otherwise (NETWORK=lan) every device of the home network does.
set -e
: "${SITE:?SITE must name the folder of the page and the library}" "${TLS:?TLS must name the certificate folder}"
NETWORK=${NETWORK:-lan}

# nginx 1.25.1 moved http2 from the listen line to a directive of its own, and warns about the old way
NGINX_VERSION=${NGINX_VERSION:-$(nginx -v 2>&1 | sed -n 's|.*nginx/\([0-9.]*\).*|\1|p')}
if printf '1.25.1\n%s\n' "$NGINX_VERSION" | sort -V -C; then
  H2_LISTEN=""
  H2_DIRECTIVE="http2 on;"
else
  H2_LISTEN=" http2"
  H2_DIRECTIVE=""
fi

case "$NETWORK" in
  lan)
    LISTEN="listen 8888;
    listen [::]:8888;
    listen 8443 ssl$H2_LISTEN;
    listen [::]:8443 ssl$H2_LISTEN;"
    CERT=$TLS/server
    ACCESS=""
    ;;
  tailscale)
    : "${TS_NAME:?TS_NAME must name the board in the tailnet}"
    LISTEN="listen 443 ssl$H2_LISTEN;
    listen [::]:443 ssl$H2_LISTEN;
    listen 8443 ssl$H2_LISTEN;
    listen [::]:8443 ssl$H2_LISTEN;"
    CERT=$TLS/tailscale
    # Tailscale's addresses, and the board itself. Tailscale's firewall drops packets that claim such an address
    # without coming through the tunnel, so a device of the home network cannot pass for one.
    ACCESS="allow 100.64.0.0/10;
    allow fd7a:115c:a1e0::/48;
    allow 127.0.0.1;
    allow ::1;
    deny all;"
    ;;
  *)
    echo "NETWORK must be lan or tailscale, not $NETWORK" >&2
    exit 1
    ;;
esac

# Requests to the API per phone. The page sends a handful at start-up and while it plays, far below these;
# a page or a script stuck in a loop gets 429 instead of keeping the board busy.
cat <<EOF
limit_req_zone \$binary_remote_addr zone=bm_api:1m rate=10r/s;
limit_req_zone \$binary_remote_addr zone=bm_upload:1m rate=20r/m;
limit_req_zone \$binary_remote_addr zone=bm_report:1m rate=12r/m;

EOF

# On the tailnet, the old plain address sends to the secure one. A "return" would come before allow and deny, and
# show the name to anyone: try_files comes after them.
if [ "$NETWORK" = tailscale ]; then
  cat <<EOF
server {
    listen 8888;
    listen [::]:8888;
    $ACCESS
    location / {
        try_files /nothing @secure;
    }
    location @secure {
        return 301 https://$TS_NAME\$request_uri;
    }
}

EOF
fi

# Ports 8888 and 8443 (and 443 on the tailnet), so that the board's own pages on 80 and 8080 stay untouched.
cat <<EOF
server {
    $LISTEN
    $H2_DIRECTIVE
    $ACCESS
    ssl_certificate $CERT.crt;
    ssl_certificate_key $CERT.key;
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

    limit_req_status 429;
    location ~ ^/api/(artist|playlist)-image$ {
        client_max_body_size 4m;
        limit_req zone=bm_upload burst=5 nodelay;
        proxy_pass http://127.0.0.1:8890;
        proxy_read_timeout 60s;
    }
    location = /api/profile-data {
        client_max_body_size 256k;
        limit_req zone=bm_api burst=50 nodelay;
        proxy_pass http://127.0.0.1:8890;
    }
    location = /api/page-error {
        limit_req zone=bm_report burst=10 nodelay;
        proxy_pass http://127.0.0.1:8890;
    }
    location /api/ {
        limit_req zone=bm_api burst=50 nodelay;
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
