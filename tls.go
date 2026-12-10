package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/acme/autocert"
)

// startServers brings up the HTTPS front end inside the same binary (no Caddy/Nginx).
// Everything is served on ONE port (HTTPS_PORT, default 443), TLS 1.3 only. There is no
// plain-HTTP listener at all; certificates are issued over TLS-ALPN-01 on that same port.
// TLS_MODE selects:
//
//	off         plain HTTP on PORT (local development only)
//	auto        Let's Encrypt certificate for DOMAIN (TLS-ALPN-01, needs only 443)
//	manual      your own certificate (TLS_CERT / TLS_KEY), reloaded when the file changes
//	selfsigned  generated certificate for PUBLIC_IP / DOMAIN (browser shows a warning once)
func startServers(cfg Config, handler http.Handler) []*http.Server {
	mode := strings.ToLower(cfg.TLSMode)
	if mode != "auto" && mode != "manual" && mode != "selfsigned" {
		srv := &http.Server{
			Addr:              ":" + cfg.Port,
			Handler:           handler,
			ReadHeaderTimeout: 10 * time.Second,
			IdleTimeout:       120 * time.Second,
		}
		go func() {
			log.Printf("MeetLite listening on http://:%s (TLS_MODE=off, development only)", cfg.Port)
			if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
				log.Fatalf("server error: %v", err)
			}
		}()
		return []*http.Server{srv}
	}

	tlsCfg := &tls.Config{NextProtos: []string{"h2", "http/1.1"}}

	switch mode {
	case "auto":
		if cfg.Domain == "" {
			log.Fatal("TLS_MODE=auto requires DOMAIN")
		}
		m := &autocert.Manager{
			Prompt:     autocert.AcceptTOS,
			HostPolicy: autocert.HostWhitelist(cfg.Domain),
			Cache:      autocert.DirCache(cfg.CertDir),
		}
		tlsCfg = m.TLSConfig() // GetCertificate + acme-tls/1 (TLS-ALPN-01) + h2 + http/1.1
	case "manual":
		holder := &certHolder{certFile: cfg.TLSCert, keyFile: cfg.TLSKey}
		if err := holder.reload(); err != nil {
			log.Fatalf("cannot load TLS_CERT/TLS_KEY: %v", err)
		}
		go holder.watch()
		tlsCfg.GetCertificate = holder.get
	case "selfsigned":
		cert, err := loadOrCreateSelfSigned(cfg)
		if err != nil {
			log.Fatalf("cannot create self-signed certificate: %v", err)
		}
		tlsCfg.Certificates = []tls.Certificate{cert}
	}

	// TLS 1.3 only: no downgrade, no legacy cipher suites (1.3 suites are fixed and AEAD-only).
	tlsCfg.MinVersion = tls.VersionTLS13
	tlsCfg.CurvePreferences = []tls.CurveID{tls.X25519, tls.CurveP256}

	httpsSrv := &http.Server{
		Addr:              ":" + cfg.HTTPSPort,
		Handler:           handler,
		TLSConfig:         tlsCfg,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	go func() {
		log.Printf("MeetLite HTTPS (%s, TLS 1.3 only) listening on :%s", mode, cfg.HTTPSPort)
		if err := httpsSrv.ListenAndServeTLS("", ""); err != nil && err != http.ErrServerClosed {
			log.Fatalf("https server error: %v", err)
		}
	}()
	return []*http.Server{httpsSrv}
}

// certHolder serves a manually supplied certificate and picks up renewals without restart.
type certHolder struct {
	certFile, keyFile string
	cur               atomic.Pointer[tls.Certificate]
	modTime           time.Time
}

func (h *certHolder) reload() error {
	cert, err := tls.LoadX509KeyPair(h.certFile, h.keyFile)
	if err != nil {
		return err
	}
	h.cur.Store(&cert)
	if st, err := os.Stat(h.certFile); err == nil {
		h.modTime = st.ModTime()
	}
	return nil
}

func (h *certHolder) watch() {
	t := time.NewTicker(6 * time.Hour)
	defer t.Stop()
	for range t.C {
		st, err := os.Stat(h.certFile)
		if err != nil || !st.ModTime().After(h.modTime) {
			continue
		}
		if err := h.reload(); err != nil {
			log.Printf("warning: certificate reload failed: %v", err)
		} else {
			log.Printf("TLS certificate reloaded")
		}
	}
}

func (h *certHolder) get(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	c := h.cur.Load()
	if c == nil {
		return nil, errors.New("no certificate loaded")
	}
	return c, nil
}

func loadOrCreateSelfSigned(cfg Config) (tls.Certificate, error) {
	certPath := filepath.Join(cfg.CertDir, "selfsigned.crt")
	keyPath := filepath.Join(cfg.CertDir, "selfsigned.key")
	if c, err := tls.LoadX509KeyPair(certPath, keyPath); err == nil {
		if leaf, perr := x509.ParseCertificate(c.Certificate[0]); perr == nil && time.Until(leaf.NotAfter) > 30*24*time.Hour {
			return c, nil
		}
	}

	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 62))
	if err != nil {
		return tls.Certificate{}, err
	}
	tmpl := &x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: "MeetLite"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().AddDate(5, 0, 0),
		KeyUsage:              x509.KeyUsageDigitalSignature,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		DNSNames:              []string{"localhost"},
		IPAddresses:           []net.IP{net.ParseIP("127.0.0.1")},
	}
	if ip := net.ParseIP(cfg.PublicIP); ip != nil {
		tmpl.IPAddresses = append(tmpl.IPAddresses, ip)
	}
	if cfg.Domain != "" {
		tmpl.DNSNames = append(tmpl.DNSNames, cfg.Domain)
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return tls.Certificate{}, err
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return tls.Certificate{}, err
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})

	if err := os.MkdirAll(cfg.CertDir, 0o700); err == nil {
		_ = os.WriteFile(certPath, certPEM, 0o600)
		_ = os.WriteFile(keyPath, keyPEM, 0o600)
	} else {
		log.Printf("warning: cannot persist self-signed certificate: %v", err)
	}
	return tls.X509KeyPair(certPEM, keyPEM)
}
