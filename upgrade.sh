#!/usr/bin/env bash
# Upgrade MeetLite to a new version (keeps your current settings)
# Usage:  sudo bash upgrade.sh [path/to/meet-optimized.zip]
#   - Without an argument it uses ./meet-optimized.zip, or the folder this file is in.
set -euo pipefail

APP_DIR="/opt/meetlite"
BIN_PATH="/usr/local/bin/meetlite"
ENV_FILE="/etc/meetlite/meetlite.env"
UNIT="/etc/systemd/system/meetlite.service"
GO="/usr/local/go/bin/go"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="/root/meetlite-backup-${STAMP}"

[[ $EUID -eq 0 ]] || { echo "❌ Run as root (sudo)"; exit 1; }
[[ -x "$GO" ]] || GO="$(command -v go || true)"
[[ -n "$GO" ]] || { echo "❌ Go is not installed (run install.sh once first)"; exit 1; }

# 1) Locate the new source
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC=""
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
ZIP="${1:-}"
if [[ -z "$ZIP" && -f ./meet-optimized.zip ]]; then ZIP=./meet-optimized.zip; fi
if [[ -n "$ZIP" ]]; then
  [[ -f "$ZIP" ]] || { echo "❌ File not found: $ZIP"; exit 1; }
  command -v unzip >/dev/null || { apt-get update -qq && apt-get install -y -qq unzip; }
  unzip -q "$ZIP" -d "$TMP"
  SRC="$(dirname "$(find "$TMP" -name go.mod -not -path '*/node_modules/*' | head -1)")"
elif [[ -f "$SELF_DIR/go.mod" && -d "$SELF_DIR/web" && "$SELF_DIR" != "$APP_DIR" ]]; then
  SRC="$SELF_DIR"
fi
[[ -n "$SRC" && -f "$SRC/go.mod" && -f "$SRC/web/index.html" ]] || { echo "❌ New source not found. Put the zip next to this file or pass its path."; exit 1; }
NEWVER="$(grep -o 'نسخه [0-9.]*' "$SRC/web/index.html" | head -1 || true)"
echo "📦 New source: $SRC  (${NEWVER:-no version label})"

# 2) Backup
mkdir -p "$BACKUP"
[[ -d "$APP_DIR" ]] && cp -a "$APP_DIR" "$BACKUP/app"
[[ -f "$BIN_PATH" ]] && cp -a "$BIN_PATH" "$BACKUP/meetlite.bin"
[[ -f "$ENV_FILE" ]] && cp -a "$ENV_FILE" "$BACKUP/meetlite.env"
[[ -f "$UNIT" ]] && cp -a "$UNIT" "$BACKUP/meetlite.service"
echo "💾 Backup: $BACKUP"

rollback() {
  echo "⚠️  Rolling back to the previous version..."
  [[ -f "$BACKUP/meetlite.bin" ]] && install -m 755 "$BACKUP/meetlite.bin" "$BIN_PATH"
  [[ -f "$BACKUP/meetlite.service" ]] && cp -a "$BACKUP/meetlite.service" "$UNIT"
  systemctl daemon-reload; systemctl restart meetlite || true
  echo "↩️  Previous version restored."
}

# 3) Replace the source (old web files are removed so nothing stale remains)
mkdir -p "$APP_DIR"
rm -rf "$APP_DIR/web" "$APP_DIR/loadtest"
rm -f "$APP_DIR"/*.go
cp -a "$SRC/." "$APP_DIR/"
cd "$APP_DIR"

# 4) Build the binary (into a temp file first; on error the running version stays untouched)
echo "🔨 Building..."
"$GO" mod tidy >/dev/null 2>&1 || "$GO" mod tidy
CGO_ENABLED=0 "$GO" build -ldflags="-s -w" -o "$BIN_PATH.new" . || { echo "❌ Build failed; nothing was changed."; rm -f "$BIN_PATH.new"; exit 1; }
if [[ "${RUN_TESTS:-0}" == "1" ]]; then CGO_ENABLED=0 "$GO" test ./... || { echo "❌ Tests failed"; rm -f "$BIN_PATH.new"; exit 1; }; fi

# 5) Settings: current values are kept, only missing new keys are added
mkdir -p "$(dirname "$ENV_FILE")"; touch "$ENV_FILE"
add_env() { grep -q "^$1=" "$ENV_FILE" || echo "$1=$2" >> "$ENV_FILE"; }
add_env TLS_MODE selfsigned
add_env CERT_DIR /var/lib/meetlite/certs
add_env HTTPS_PORT 443
add_env ICE_UDP_PORT 443
add_env WS_GRACE_SEC 90
add_env MAX_CONN_PER_IP 40
add_env MAX_ROOMS 100
add_env MAX_VIDEO_STREAMS 6
add_env MAX_TOTAL_PEERS 100
add_env MAX_PEERS 10
add_env PORT 8080
# Room capacity: 10 -> 20 (only if it is still the old default)
sed -i 's/^MAX_PEERS=10$/MAX_PEERS=20/' "$ENV_FILE"
chmod 600 "$ENV_FILE"

# 6) systemd service (same settings as install.sh)
cat >"$UNIT" <<UNITEOF
[Unit]
Description=MeetLite Go WebRTC SFU Server
After=network-online.target
Wants=network-online.target

[Service]
Type=notify
NotifyAccess=main
WatchdogSec=30
StartLimitIntervalSec=0
Environment=GOMEMLIMIT=160MiB
Environment=GOGC=50
EnvironmentFile=${ENV_FILE}
ExecStart=${BIN_PATH}
Restart=always
RestartSec=2
LimitNOFILE=65535
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
StateDirectory=meetlite
NoNewPrivileges=true
MemoryMax=700M
TasksMax=4096
OOMScoreAdjust=-300
ProtectSystem=full

[Install]
WantedBy=multi-user.target
UNITEOF

# Firewall: only 443 (if ufw is active)
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 443/tcp >/dev/null; ufw allow 443/udp >/dev/null
fi

# 7) Swap in the new binary and restart
install -m 755 "$BIN_PATH.new" "$BIN_PATH"; rm -f "$BIN_PATH.new"
systemctl daemon-reload
systemctl enable meetlite >/dev/null 2>&1 || true
systemctl restart meetlite
sleep 6
if ! systemctl is-active --quiet meetlite; then
  journalctl -u meetlite -n 20 --no-pager || true
  rollback; exit 1
fi

# 8) Final check
GOT="$(curl -sk --max-time 8 --resolve localhost:443:127.0.0.1 https://localhost/ | grep -o 'نسخه [0-9.]*\|app.js?v=[0-9]*' | tr '\n' ' ' || true)"
echo "✅ Service is active. Version being served: ${GOT:-unknown}"
if [[ -n "$NEWVER" && "$GOT" != *"$NEWVER"* ]]; then
  echo "⚠️  The served version label does not match the new source; if a CDN/proxy sits in front, purge its cache."
fi
echo "📜 Log:  journalctl -u meetlite -f"
echo "↩️  Manual rollback if needed: backup is in $BACKUP"
