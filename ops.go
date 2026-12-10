package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"log"
	"net"
	"os"
	"path/filepath"
	"runtime/debug"
	"time"
)

// recoverLog must be used as `defer recoverLog("where")`: one bad packet or message must
// never take down every call running on the server.
func recoverLog(where string) {
	if r := recover(); r != nil {
		log.Printf("PANIC in %s: %v\n%s", where, r, debug.Stack())
	}
}

// ---------- capacity & abuse protection ----------

func limitOr(v, def int) int {
	if v <= 0 {
		return def
	}
	return v
}

func (h *Hub) acquireIP(ip string) bool {
	h.ipMu.Lock()
	defer h.ipMu.Unlock()
	if h.ipConns[ip] >= limitOr(h.cfg.MaxConnPerIP, 40) {
		return false
	}
	h.ipConns[ip]++
	return true
}

func (h *Hub) releaseIP(ip string) {
	h.ipMu.Lock()
	defer h.ipMu.Unlock()
	if h.ipConns[ip] <= 1 {
		delete(h.ipConns, ip)
	} else {
		h.ipConns[ip]--
	}
}

// overCapacity protects a small VPS: it refuses NEW rooms/participants beyond the limits,
// but never someone who is already in the meeting and just reconnecting.
func (h *Hub) overCapacity(roomID, peerID string) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	room := h.rooms[roomID]
	if room == nil {
		return len(h.rooms) >= limitOr(h.cfg.MaxRooms, 100)
	}
	room.mu.RLock()
	_, known := room.peers[peerID]
	room.mu.RUnlock()
	if known {
		return false
	}
	total := 0
	for _, rm := range h.rooms {
		rm.mu.RLock()
		total += len(rm.peers)
		rm.mu.RUnlock()
	}
	return total >= limitOr(h.cfg.MaxTotalPeers, 100)
}

// notifyShutdown tells every client the server is restarting so they reconnect at once
// (with jitter) instead of waiting for their own timeouts.
func (h *Hub) notifyShutdown() {
	h.mu.RLock()
	rooms := make([]*Room, 0, len(h.rooms))
	for _, r := range h.rooms {
		rooms = append(rooms, r)
	}
	h.mu.RUnlock()
	for _, r := range rooms {
		r.broadcastAll("server_restart", map[string]int{"retryMs": 1500})
	}
}

// ---------- host identity that survives reconnects and server restarts ----------

func loadSecret(dir string) []byte {
	var path string
	if dir != "" {
		path = filepath.Join(dir, "hostkey")
		if b, err := os.ReadFile(path); err == nil && len(b) >= 32 {
			return b[:32]
		}
	}
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	if path != "" {
		if err := os.MkdirAll(dir, 0o700); err == nil {
			_ = os.WriteFile(path, b, 0o600)
		}
	}
	return b
}

func (h *Hub) hostToken(roomID, peerID string) string {
	m := hmac.New(sha256.New, h.secret)
	m.Write([]byte("host|" + roomID + "|" + peerID))
	return hex.EncodeToString(m.Sum(nil))[:32]
}

func (h *Hub) validHostToken(roomID, peerID, tok string) bool {
	if tok == "" {
		return false
	}
	return hmac.Equal([]byte(tok), []byte(h.hostToken(roomID, peerID)))
}

// ---------- systemd integration: ready + watchdog ----------

func sdNotify(state string) {
	sock := os.Getenv("NOTIFY_SOCKET")
	if sock == "" {
		return
	}
	if sock[0] == '@' {
		sock = "\x00" + sock[1:]
	}
	conn, err := net.DialUnix("unixgram", nil, &net.UnixAddr{Name: sock, Net: "unixgram"})
	if err != nil {
		return
	}
	defer conn.Close()
	_, _ = conn.Write([]byte(state))
}

// startWatchdog pings systemd only while the hub is responsive; a deadlocked server stops
// answering, systemd kills it and restarts it automatically.
func startWatchdog(h *Hub) {
	sdNotify("READY=1")
	go func() {
		t := time.NewTicker(10 * time.Second)
		defer t.Stop()
		for range t.C {
			if h.mu.TryRLock() {
				h.mu.RUnlock()
				sdNotify("WATCHDOG=1")
			}
		}
	}()
}
