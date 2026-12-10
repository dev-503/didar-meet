package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha1"
	"encoding/hex"
	"io/fs"
	"net/http"
	"path"
	"strconv"
	"strings"
)

// staticSite serves the embedded web assets straight from memory. Text assets are
// gzip-compressed once at start-up, so serving them costs no CPU per request and no
// external web server (Caddy/Nginx) is needed in front.
type staticSite struct {
	files map[string]*staticFile
}

type staticFile struct {
	raw   []byte
	gz    []byte
	ctype string
	etag  string
	cache string
}

var staticTypes = map[string]string{
	".html":        "text/html; charset=utf-8",
	".js":          "text/javascript; charset=utf-8",
	".mjs":         "text/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".svg":         "image/svg+xml",
	".json":        "application/json; charset=utf-8",
	".woff2":       "font/woff2",
	".png":         "image/png",
	".ico":         "image/x-icon",
	".webmanifest": "application/manifest+json",
}

func newStaticSite(fsys fs.FS) (*staticSite, error) {
	site := &staticSite{files: make(map[string]*staticFile)}
	err := fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		data, err := fs.ReadFile(fsys, p)
		if err != nil {
			return err
		}
		ext := strings.ToLower(path.Ext(p))
		f := &staticFile{raw: data, ctype: staticTypes[ext], cache: "no-cache"}
		if f.ctype == "" {
			f.ctype = "application/octet-stream"
		}
		sum := sha1.Sum(data)
		f.etag = `"` + hex.EncodeToString(sum[:8]) + `"`
		switch ext {
		case ".html", ".js", ".mjs", ".css", ".svg", ".json":
			var buf bytes.Buffer
			zw, zerr := gzip.NewWriterLevel(&buf, gzip.BestCompression)
			if zerr == nil {
				_, _ = zw.Write(data)
				_ = zw.Close()
				if buf.Len() < len(data) {
					f.gz = buf.Bytes()
				}
			}
		case ".woff2":
			f.cache = "public, max-age=31536000, immutable"
		}
		site.files["/"+p] = f
		return nil
	})
	return site, err
}

func (s *staticSite) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	p := r.URL.Path
	if p == "/" {
		p = "/index.html"
	}
	f := s.files[path.Clean(p)]
	if f == nil {
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	h.Set("Content-Type", f.ctype)
	h.Set("Cache-Control", f.cache)
	h.Set("ETag", f.etag)
	h.Set("Vary", "Accept-Encoding")
	if r.Header.Get("If-None-Match") == f.etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	body := f.raw
	if f.gz != nil && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		h.Set("Content-Encoding", "gzip")
		body = f.gz
	}
	h.Set("Content-Length", strconv.Itoa(len(body)))
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(body)
}
