#!/bin/sh
# Turns off web services that BeagleBone images start by default and BeagleMusic does not use.
# Run on the board:  sudo sh tune-board.sh
# To undo:  sudo systemctl enable --now cockpit.socket
#           sudo mv /etc/nginx/default.disabled /etc/nginx/sites-enabled/default && sudo systemctl reload nginx
set -e

[ "$(id -u)" = "0" ] || { echo "Run:  sudo sh tune-board.sh"; exit 1; }

# Cockpit, Cloud9 and Node-RED (old and current unit names) give control of the board from a browser.
for u in cockpit.socket cockpit.service cloud9.socket cloud9.service bb-code-server.service \
         nodered.socket nodered.service node-red.service bonescript.socket bonescript.service; do
  if systemctl is-enabled -q "$u" 2>/dev/null || systemctl is-active -q "$u" 2>/dev/null; then
    systemctl disable --now "$u" >/dev/null 2>&1 && echo "  Turned off: $u" || echo "  Failed: $u"
  fi
done

# The default page lists its folder on port 80. It is a link or a plain file depending on the image.
if [ -e /etc/nginx/sites-enabled/default ]; then
  mv /etc/nginx/sites-enabled/default /etc/nginx/default.disabled
  nginx -t -q && systemctl reload nginx
  echo "  Turned off: default page on port 80"
fi
echo "Done."
