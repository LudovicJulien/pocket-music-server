#!/bin/sh
# Sets up the board for BeagleMusic: turns off the web services that BeagleBone images start by default and the
# network services it does not need, writes less to the SD card, lets the hardware watchdog restart a frozen board,
# and installs security updates on its own.
# Safe to run again.
# Run on the board:  sudo sh scripts/tune-board.sh
# To undo:  sudo systemctl enable --now cockpit.socket
#           sudo mv /etc/nginx/default.disabled /etc/nginx/sites-enabled/default && sudo systemctl reload nginx
#           sudo rm /etc/systemd/journald.conf.d/beaglemusic.conf /etc/systemd/system.conf.d/beaglemusic-watchdog.conf
#           sudo rm /etc/sysctl.d/90-beaglemusic.conf /etc/apt/apt.conf.d/52beaglemusic-upgrades
#           sudo rm /etc/systemd/resolved.conf.d/beaglemusic.conf, then reboot
set -e

[ "$(id -u)" = "0" ] || { echo "Run:  sudo sh scripts/tune-board.sh"; exit 1; }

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

# SD cards wear out with writes. The system journal stays in memory (lost at reboot; BeagleMusic keeps its own data
# on the card), and swap is used only when memory runs out.
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nStorage=volatile\nRuntimeMaxUse=32M\n' > /etc/systemd/journald.conf.d/beaglemusic.conf
systemctl restart systemd-journald
echo "  System journal kept in memory"
printf 'vm.swappiness=10\n' > /etc/sysctl.d/90-beaglemusic.conf
sysctl -q -p /etc/sysctl.d/90-beaglemusic.conf
# Reading a file must not write its access time to the card.
if ! findmnt -no OPTIONS / | grep -qw noatime; then
  cp /etc/fstab /etc/fstab.before-tune
  awk '$1 !~ /^#/ && $2 == "/" { if ($4 ~ /relatime/) sub(/relatime/, "noatime", $4); else $4 = $4 ",noatime" } { print }' \
    /etc/fstab.before-tune > /etc/fstab
  # exactly one root line, now with noatime, and nothing findmnt objects to
  if [ "$(awk '$1 !~ /^#/ && $2 == "/" && $4 ~ /noatime/' /etc/fstab | wc -l)" = 1 ] \
     && findmnt --verify --tab-file /etc/fstab >/dev/null 2>&1 && mount -o remount,noatime /; then
    echo "  Root file system mounted with noatime (previous /etc/fstab: /etc/fstab.before-tune)"
  else
    cp /etc/fstab.before-tune /etc/fstab
    echo "  Could not add noatime to /etc/fstab, left as it was"
  fi
fi

# If the whole board freezes, the watchdog in the processor restarts it after 30 seconds. systemd feeds it while the
# system runs; the BeagleMusic service has a watchdog of its own (WatchdogSec in its unit).
if [ -e /dev/watchdog ]; then
  mkdir -p /etc/systemd/system.conf.d
  printf '[Manager]\nRuntimeWatchdogSec=30\nRebootWatchdogSec=2min\n' > /etc/systemd/system.conf.d/beaglemusic-watchdog.conf
  systemctl daemon-reexec
  echo "  Hardware watchdog on (30 s)"
fi

# LLMNR answers name lookups from anyone on the home network, which BeagleMusic never needs: phones find the board
# by mDNS (Avahi, beaglebone.local) or through Tailscale. Fewer listening services, less to attack.
if systemctl is-active -q systemd-resolved; then
  mkdir -p /etc/systemd/resolved.conf.d
  printf '[Resolve]\nLLMNR=no\n' > /etc/systemd/resolved.conf.d/beaglemusic.conf
  systemctl restart systemd-resolved
  echo "  LLMNR off (port 5355 closed)"
fi

# Debian's fixes install themselves every morning (apt-daily-upgrade.timer, around 6 am). Some, such as a new kernel,
# only apply after a restart: the board restarts at 4 am the night after, and only then.
command -v unattended-upgrade >/dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -y -q unattended-upgrades >/dev/null
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades
cat > /etc/apt/apt.conf.d/52beaglemusic-upgrades <<'EOF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-WithUsers "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:00";
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
EOF
systemctl enable -q --now apt-daily.timer apt-daily-upgrade.timer
echo "  Security updates installed daily, restart at 4 am when one needs it"
[ -e /var/run/reboot-required ] && echo "  An update already waits for a restart: sudo reboot, or wait for 4 am after the next update"
echo "Done."
