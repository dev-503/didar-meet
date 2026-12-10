#!/usr/bin/env bash
set -euo pipefail

# MeetLite Go SFU Automated Installer (Ubuntu / Debian)
# HTTPS (Let's Encrypt / self-signed) is built into the single Go binary: no Caddy/Nginx needed.
# Usage: sudo bash install.sh [domain]

if [[ "${EUID}" -ne 0 ]]; then
  echo "❌ Please run as root: sudo bash install.sh"
  exit 1
fi

APP_DIR="/opt/meetlite"
BIN_PATH="/usr/local/bin/meetlite"
ENV_DIR="/etc/meetlite"
ENV_FILE="${ENV_DIR}/meetlite.env"
GO_VERSION="1.23.6"

DOMAIN="${1:-${DOMAIN:-}}"
if [[ -z "${DOMAIN}" ]]; then
  read -rp "🌐 Enter your domain (e.g. meet.example.com) [empty = IP only, self-signed cert]: " DOMAIN || true
fi

PUBLIC_IP="${PUBLIC_IP:-$(curl -4 -fsS --max-time 5 https://ifconfig.me || curl -4 -fsS --max-time 5 https://api.ipify.org || hostname -I | awk '{print $1}')}"
echo "📡 Detected public IP: ${PUBLIC_IP}"
if [[ "${PUBLIC_IP}" =~ ^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|127\.) ]]; then
  echo "⚠️  This is a private IP; internet clients cannot reach it. Pass the public IP manually:"
  echo "    sudo PUBLIC_IP=1.2.3.4 bash install.sh ${DOMAIN}"
fi

echo "📦 Installing system prerequisites..."
export DEBIAN_FRONTEND=noninteractive
# An old install may have left the Caddy apt repository behind. Caddy is not used anymore
# (HTTPS is built into the Go binary), so stop it and drop the repo to avoid apt errors.
if systemctl list-unit-files 2>/dev/null | grep -q '^caddy.service'; then
  systemctl disable --now caddy >/dev/null 2>&1 || true
fi
rm -f /etc/apt/sources.list.d/caddy*.list /etc/apt/sources.list.d/caddy*.sources \
      /etc/apt/trusted.gpg.d/caddy*.gpg /usr/share/keyrings/caddy*.gpg /etc/apt/keyrings/caddy*.gpg 2>/dev/null || true
apt-get update -qq || echo "⚠️  apt-get update reported warnings (ignored); continuing."
apt-get install -y -qq curl ca-certificates openssl

# 1. Install / check Go
need_go=true
if command -v go >/dev/null 2>&1; then
  cur_ver=$(go version | awk '{print $3}' | sed 's/go//')
  if [[ "$(printf '%s\n' "1.22" "${cur_ver}" | sort -V | head -n1)" == "1.22" ]]; then
    need_go=false
  fi
fi

if [[ "${need_go}" == "true" ]]; then
  ARCH=$(dpkg --print-architecture)
  case "${ARCH}" in
    amd64) GO_ARCH="amd64" ;;
    arm64) GO_ARCH="arm64" ;;
    *) echo "❌ Unsupported architecture: ${ARCH}"; exit 1 ;;
  esac
  echo "⬇️  Downloading Go ${GO_VERSION} (${GO_ARCH})..."
  curl -fsSL "https://go.dev/dl/go${GO_VERSION}.linux-${GO_ARCH}.tar.gz" -o /tmp/go.tar.gz
  rm -rf /usr/local/go
  tar -C /usr/local -xzf /tmp/go.tar.gz
  rm -f /tmp/go.tar.gz
  export PATH="/usr/local/go/bin:${PATH}"
  if ! grep -q '/usr/local/go/bin' /etc/profile; then
    echo 'export PATH=$PATH:/usr/local/go/bin' >> /etc/profile
  fi
fi

# 2. Copy the source and build the Go binary
echo "🔨 Building the Go SFU server..."
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "${APP_DIR}"
if [[ "${SCRIPT_DIR}" != "${APP_DIR}" ]]; then
  cp -r "${SCRIPT_DIR}/." "${APP_DIR}/"
fi

cd "${APP_DIR}"
/usr/local/go/bin/go mod tidy
CGO_ENABLED=0 /usr/local/go/bin/go build -ldflags="-s -w" -o "${BIN_PATH}" .
chmod +x "${BIN_PATH}"

# 3. Kernel network buffer tuning for WebRTC (no lag, no drops)
echo "⚡ Tuning kernel network settings (sysctl)..."
cat >/etc/sysctl.d/99-meetlite-webrtc.conf <<EOF
net.core.rmem_max=26214400
net.core.wmem_max=26214400
net.core.rmem_default=1048576
net.core.wmem_default=1048576
net.core.netdev_max_backlog=5000
net.core.somaxconn=1024
EOF
sysctl --system >/dev/null

# 4. No TURN/STUN needed: the server has a public address and everything runs on port 443 only
#    (HTTPS/WSS over TCP, WebRTC media over UDP). An old Coturn is disabled if present.
if systemctl list-unit-files 2>/dev/null | grep -q '^coturn.service'; then
  systemctl disable --now coturn >/dev/null 2>&1 || true
fi

# Built-in HTTPS mode: with a domain => automatic Let's Encrypt, without => self-signed certificate
if [[ -n "${DOMAIN}" ]]; then TLS_MODE_VALUE="auto"; else TLS_MODE_VALUE="selfsigned"; fi

# 5. Settings file and systemd service for MeetLite
mkdir -p "${ENV_DIR}"
cat >"${ENV_FILE}" <<EOF
PORT=8080
TLS_MODE=${TLS_MODE_VALUE}
DOMAIN=${DOMAIN}
CERT_DIR=/var/lib/meetlite/certs
HTTPS_PORT=443
ICE_UDP_PORT=443
WS_GRACE_SEC=90
MAX_CONN_PER_IP=40
MAX_ROOMS=100
MAX_VIDEO_STREAMS=6
MAX_TOTAL_PEERS=100
MAX_PEERS=20
PUBLIC_IP=${PUBLIC_IP}
EOF
chmod 600 "${ENV_FILE}"

cat >/etc/systemd/system/meetlite.service <<EOF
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
EOF

systemctl daemon-reload
systemctl enable meetlite
systemctl restart meetlite

# 6. Remove the old Caddy (if any); the Go server handles HTTPS itself
if systemctl list-unit-files 2>/dev/null | grep -q '^caddy.service'; then
  echo "🧹 Stopping the old Caddy (no longer needed)..."
  systemctl disable --now caddy >/dev/null 2>&1 || true
fi

# 7. Open firewall ports if UFW is active
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  echo "🛡️  Opening required ports in UFW..."
  ufw allow 443/tcp >/dev/null
  ufw allow 443/udp >/dev/null
fi

echo ""
echo "======================================================"
echo "✅ MeetLite Go SFU installed successfully!"
if [[ -n "${DOMAIN}" ]]; then
  echo "🌐 Meeting URL: https://${DOMAIN}"
else
  echo "🌐 Meeting URL: https://${PUBLIC_IP} (self-signed certificate; accept the browser warning the first time)"
fi
echo "📊 Service status: systemctl status meetlite"
echo "📜 Live log:       journalctl -u meetlite -f"
echo "======================================================"
