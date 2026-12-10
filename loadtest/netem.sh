#!/usr/bin/env bash
# Simulates a weak internet link on the SERVER for the media port (udp/443) so you can
# run browser-load.js under bad conditions.  Usage (as root):
#   ./netem.sh IFACE good|mobile|weak|awful|off
# Shapes server->client traffic (download side of every client). For the upload side
# repeat the profile on an ifb device or on the load-generator machine.
set -euo pipefail
IF="${1:?interface, e.g. eth0}"; P="${2:?good|mobile|weak|awful|off}"
tc qdisc del dev "$IF" root 2>/dev/null || true
[[ "$P" == off ]] && { echo "netem removed"; exit 0; }
case "$P" in
  good)   N="delay 20ms 5ms loss 0.2%" ;;
  mobile) N="delay 80ms 30ms distribution normal loss 1.5% rate 2mbit" ;;
  weak)   N="delay 180ms 60ms distribution normal loss 4% rate 800kbit" ;;
  awful)  N="delay 350ms 120ms distribution normal loss 8% rate 400kbit" ;;
  *) echo "unknown profile"; exit 1 ;;
esac
tc qdisc add dev "$IF" root handle 1: prio
tc qdisc add dev "$IF" parent 1:3 handle 30: netem $N
tc filter add dev "$IF" protocol ip parent 1:0 prio 3 u32 match ip protocol 17 0xff match ip sport 443 0xffff flowid 1:3
echo "profile $P active on $IF: $N   (remove with: $0 $IF off)"
