package main

import (
	"context"
	"embed"
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

//go:embed web/*
var webFS embed.FS

type Config struct {
	Port     string
	MaxPeers int
	PublicIP string
	UDPMin   uint16
	UDPMax   uint16
	// ICEUDPPort multiplexes ALL WebRTC media over one UDP port (default 443, like
	// QUIC); 0 falls back to the UDP_MIN..UDP_MAX range.
	ICEUDPPort int
	// Capacity / abuse limits (0 = sensible default).
	MaxVideoStreams int // camera streams each receiver gets in big rooms (0 = all); audio is never limited
	MaxConnPerIP    int
	MaxRooms        int
	MaxTotalPeers   int

	// ICETCPPort enables an ICE-TCP fallback listener (0 = disabled).
	ICETCPPort int
	// WSGraceSec is how long a peer survives without a signalling socket.
	WSGraceSec int

	// Built-in HTTPS front end (replaces Caddy). See tls.go.
	TLSMode   string // off | auto | manual | selfsigned
	Domain    string
	CertDir   string
	TLSCert   string
	TLSKey    string
	HTTPSPort string

	ICEServers []ICEServerConfig
}

type ICEServerConfig struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username,omitempty"`
	Credential string   `json:"credential,omitempty"`
}

func loadConfig() Config {
	port := envStr("PORT", "8080")
	maxPeers := envInt("MAX_PEERS", 10)
	if maxPeers < 2 || maxPeers > 20 {
		maxPeers = 10
	}
	udpMin := uint16(envInt("UDP_MIN", 50000))
	udpMax := uint16(envInt("UDP_MAX", 50200))

	var ice []ICEServerConfig
	stunRaw := envStr("STUN_URL", "")
	var stunURLs []string
	for _, u := range strings.Split(stunRaw, ",") {
		u = strings.TrimSpace(u)
		if u != "" {
			stunURLs = append(stunURLs, u)
		}
	}
	if len(stunURLs) > 0 {
		ice = append(ice, ICEServerConfig{URLs: stunURLs})
	}

	turnURL := strings.TrimSpace(os.Getenv("TURN_URL"))
	if turnURL != "" {
		var turnURLs []string
		for _, u := range strings.Split(turnURL, ",") {
			u = strings.TrimSpace(u)
			if u != "" {
				turnURLs = append(turnURLs, u)
			}
		}
		ice = append(ice, ICEServerConfig{
			URLs:       turnURLs,
			Username:   os.Getenv("TURN_USER"),
			Credential: os.Getenv("TURN_PASS"),
		})
	}

	return Config{
		Port:            port,
		MaxPeers:        maxPeers,
		PublicIP:        strings.TrimSpace(os.Getenv("PUBLIC_IP")),
		UDPMin:          udpMin,
		UDPMax:          udpMax,
		ICETCPPort:      envInt("ICE_TCP_PORT", 0),
		ICEUDPPort:      envInt("ICE_UDP_PORT", 443),
		WSGraceSec:      envInt("WS_GRACE_SEC", 90),
		MaxVideoStreams: envInt("MAX_VIDEO_STREAMS", 6),
		MaxConnPerIP:    envInt("MAX_CONN_PER_IP", 40),
		MaxRooms:        envInt("MAX_ROOMS", 100),
		MaxTotalPeers:   envInt("MAX_TOTAL_PEERS", 100),
		TLSMode:         envStr("TLS_MODE", "off"),
		Domain:          envStr("DOMAIN", ""),
		CertDir:         envStr("CERT_DIR", "/var/lib/meetlite/certs"),
		TLSCert:         envStr("TLS_CERT", ""),
		TLSKey:          envStr("TLS_KEY", ""),
		HTTPSPort:       envStr("HTTPS_PORT", "443"),
		ICEServers:      ice,
	}
}

func envStr(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

func envInt(key string, def int) int {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return def
}

func main() {
	cfg := loadConfig()
	hub, err := NewHub(cfg)
	if err != nil {
		log.Fatalf("failed to initialize SFU hub: %v", err)
	}

	subFS, err := fs.Sub(webFS, "web")
	if err != nil {
		log.Fatalf("failed to load embedded web assets: %v", err)
	}
	site, err := newStaticSite(subFS)
	if err != nil {
		log.Fatalf("failed to prepare web assets: %v", err)
	}
	secure := cfg.TLSMode == "auto" || cfg.TLSMode == "manual" || cfg.TLSMode == "selfsigned"

	mux := http.NewServeMux()

	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})

	mux.HandleFunc("/api/config", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"iceServers": cfg.ICEServers,
			"maxPeers":   cfg.MaxPeers,
			"maxVideo":   cfg.MaxVideoStreams,
		})
	})

	mux.HandleFunc("/api/room-info", func(w http.ResponseWriter, r *http.Request) {
		roomID := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("room")))
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		if !isValidRoomID(roomID) {
			http.Error(w, `{"error":"invalid_room"}`, http.StatusBadRequest)
			return
		}
		info := hub.RoomInfo(roomID)
		_ = json.NewEncoder(w).Encode(info)
	})

	mux.HandleFunc("/ws", hub.ServeWS)
	mux.HandleFunc("/api/slide", hub.ServeSlide)

	mux.Handle("/", site)

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Permissions-Policy", "microphone=(self), camera=(self), display-capture=(self)")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		if secure {
			h.Set("Strict-Transport-Security", "max-age=63072000; includeSubDomains")
			h.Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self' wss:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
			h.Set("Cross-Origin-Opener-Policy", "same-origin")
			h.Set("X-Frame-Options", "DENY")
		}
		mux.ServeHTTP(w, r)
	})

	initSlideDir()
	servers := startServers(cfg, handler)
	startWatchdog(hub)
	log.Printf("MeetLite Go SFU started (maxPeers=%d, udp=%d-%d, tls=%s)", cfg.MaxPeers, cfg.UDPMin, cfg.UDPMax, cfg.TLSMode)

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	log.Println("Shutting down MeetLite server...")
	sdNotify("STOPPING=1")
	hub.notifyShutdown()
	time.Sleep(800 * time.Millisecond) // let the notice reach clients before sockets close
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, s := range servers {
		_ = s.Shutdown(ctx)
	}
}
