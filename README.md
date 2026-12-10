# Didar Meet (MeetLite)

Lightweight WebRTC video-call server written in Go (pion SFU). One binary, no Caddy/Nginx/Coturn:
HTTPS is built in (TLS 1.3 only) and **everything runs on port 443** (TCP for HTTPS/WSS, UDP for media).

## Features
- SFU forwarding (no transcoding), automatic quality adaptation to each user's network
- Opus voice tuning (in-band FEC, DTX in big rooms, adaptive jitter buffer)
- Resilient sessions: WebSocket resume, ICE restart, host reclaim, mobile background survival
- Big rooms (up to 20): active-speaker video selection, only speakers publish full quality
- Google-Meet-style tile layout; PDF presentations rendered on the presenter's device
  (only small page images are cached in the server for the duration of the presentation)
- Automatic HTTPS: Let's Encrypt (TLS-ALPN-01 on 443), manual certificate or self-signed

## Install (Ubuntu / Debian, as root)
```bash
sudo bash install.sh your.domain.com   # or without a domain for a self-signed certificate
```

## Upgrade an existing install
```bash
sudo bash upgrade.sh meet-optimized.zip   # backs up, rebuilds, restarts, rolls back on failure
```
(`upgrade.sh` also works from a checkout: run it from the repository folder without arguments.)

## Open ports
`443/tcp` and `443/udp` only.

## Configuration
Environment variables in `/etc/meetlite/meetlite.env` (`TLS_MODE`, `DOMAIN`, `PUBLIC_IP`, `MAX_PEERS`,
`MAX_VIDEO_STREAMS`, ...). See `install.sh` and `OPERATIONS.md`.

## Development
```bash
go build ./... && go test ./...
node loadtest/browser-load.js   # see loadtest/README.md
```
