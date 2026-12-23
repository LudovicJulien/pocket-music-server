#!/bin/sh
# HTTPS for the home network ("network": "lan"): a small certificate authority made on the board, and the board's
# certificate signed by it. A phone trusts that certificate once the authority is installed on it.
#
# A phone that trusts an authority accepts whatever it signs. This one may only sign names and addresses of the home
# network (name constraints, which iOS and Android honour): should its key ever leak, it could not pass for another
# site. It is kept across reinstalls, and made again only when the names it may sign change. An authority made before
# it had constraints is replaced; phones then need the new one.
# The board's certificate is made again when its names or addresses change, and a month before it expires. iOS refuses
# certificates valid more than 825 days.
#
# Usage: TLS=/etc/beaglemusic/tls NAME=beaglebone ADDRESSES="$(hostname -I)" HOSTS="music.example" sh scripts/local-tls.sh
# Prints "new authority" when phones must install the authority again.
set -e
: "${TLS:?TLS must name the folder of the certificates}" "${NAME:?NAME must be the name of the board}"

# Names: <anything>.local, the board's bare name, localhost, and the hosts of allowed_hosts. Addresses: those of a
# home network, and Tailscale's (100.64.0.0/10, and fd7a:115c:a1e0::/48 inside fc00::/7), which hostname -I also
# lists when Tailscale runs.
NETWORKS="127.0.0.0/8 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10 ::1/128 fc00::/7 fe80::/10"
# networks: the ranges as openssl writes them (address/mask); addresses: those of the arguments inside the ranges
in_networks() {
  python3 - "$@" <<'PY'
import ipaddress, os, sys
networks = [ipaddress.ip_network(n) for n in os.environ["NETWORKS"].split()]
if sys.argv[1] == "networks":
    print(" ".join(f"{n.network_address}/{n.netmask}" for n in networks))
else:
    for a in sys.argv[2:]:
        ip = ipaddress.ip_address(a.split("%")[0])
        if any(ip in n for n in networks if n.version == ip.version):
            print(ip)
PY
}
export NETWORKS
PERMITTED="permitted;DNS:local,permitted;DNS:$NAME,permitted;DNS:localhost"
for range in $(in_networks networks); do PERMITTED="$PERMITTED,permitted;IP:$range"; done
for h in $HOSTS; do PERMITTED="$PERMITTED,permitted;DNS:$h"; done

if [ ! -f "$TLS/ca.key" ] || [ "$(cat "$TLS/ca.permitted" 2>/dev/null)" != "$PERMITTED" ]; then
  openssl req -x509 -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -days 3650 \
    -subj "/CN=BeagleMusic $NAME" -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" -addext "nameConstraints=critical,$PERMITTED" \
    -keyout "$TLS/ca.key" -out "$TLS/ca.crt" 2>/dev/null
  chmod 600 "$TLS/ca.key"
  echo "$PERMITTED" > "$TLS/ca.permitted"
  # the board's certificate must be signed again by the new authority
  rm -f "$TLS/server.sans"
  echo "new authority"
fi

# Only the addresses the authority may sign: a public IPv6 address of the board would make the certificate invalid.
SANS="DNS:$NAME.local,DNS:$NAME,DNS:localhost,IP:127.0.0.1"
# shellcheck disable=SC2086 # one argument per address
for ip in $(in_networks addresses $ADDRESSES); do
  SANS="$SANS,IP:$ip"
done
for h in $HOSTS; do SANS="$SANS,DNS:$h"; done

if [ ! -f "$TLS/server.crt" ] || [ "$(cat "$TLS/server.sans" 2>/dev/null)" != "$SANS" ] \
  || ! openssl x509 -checkend 2592000 -noout -in "$TLS/server.crt" >/dev/null; then
  printf 'subjectAltName=%s\nbasicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n' \
    "$SANS" > "$TLS/server.ext"
  openssl req -new -nodes -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -subj "/CN=$NAME.local" \
    -keyout "$TLS/server.key" -out "$TLS/server.csr" 2>/dev/null
  openssl x509 -req -in "$TLS/server.csr" -CA "$TLS/ca.crt" -CAkey "$TLS/ca.key" -set_serial "0x$(openssl rand -hex 8)" \
    -days 800 -extfile "$TLS/server.ext" -out "$TLS/server.crt" 2>/dev/null
  chmod 600 "$TLS/server.key"
  rm -f "$TLS/server.csr" "$TLS/server.ext"
  echo "$SANS" > "$TLS/server.sans"
fi
