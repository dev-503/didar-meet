package main

import (
	"crypto/subtle"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
)

// PDF presentations (BigBlueButton style).
//
// The PDF itself NEVER reaches the server: the presenter's browser renders each page
// to a small JPEG and uploads only those images. The server keeps them in RAM only
// while the presentation is live (so every participant, including late joiners, can
// fetch pages quickly) and frees them the moment it stops, the presenter leaves for
// good, or the room ends. Nothing is written to disk.
const (
	slideMaxPages     = 120
	slideMaxPageBytes = 400 << 10 // one rendered page
	slideMaxDeckBytes = 16 << 20  // one presentation
	slideMaxAllBytes  = 64 << 20  // all rooms together
)

// slideDir is where rendered pages live while a presentation is running. Disk (not Go
// heap) keeps the process RAM flat: the OS page cache serves hot pages from memory and
// can drop them under pressure. It is wiped at start-up and when a presentation ends.
// If it cannot be created, pages are kept in memory instead.
var slideDir = envStr("SLIDE_DIR", "/var/lib/meetlite/slides")

func initSlideDir() {
	if slideDir == "" {
		return
	}
	_ = os.RemoveAll(slideDir)
	if err := os.MkdirAll(slideDir, 0o700); err != nil {
		log.Printf("slides: %v - keeping pages in memory", err)
		slideDir = ""
	}
}

var slideAllBytes atomic.Int64

type slideDeck struct {
	id    string
	key   string // secret, only the presenter knows it (needed to upload pages)
	owner string // presenter peer ID
	name  string
	total int
	page  int
	pages map[int]int    // page -> size in bytes
	mem   map[int][]byte // only used when slideDir is unavailable
	bytes int64
}

func (d *slideDeck) path(page int) string {
	return filepath.Join(slideDir, d.id, strconv.Itoa(page)+".jpg")
}

func (d *slideDeck) put(page int, data []byte) error {
	if slideDir == "" {
		d.mem[page] = data
		return nil
	}
	if err := os.MkdirAll(filepath.Join(slideDir, d.id), 0o700); err != nil {
		return err
	}
	tmp := d.path(page) + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, d.path(page))
}

func (d *slideDeck) get(page int) []byte {
	if slideDir == "" {
		return d.mem[page]
	}
	b, err := os.ReadFile(d.path(page))
	if err != nil {
		return nil
	}
	return b
}

func (r *Room) slideStateLocked() map[string]any {
	d := r.slides
	if d == nil {
		return map[string]any{"deck": ""}
	}
	return map[string]any{"deck": d.id, "total": d.total, "page": d.page, "by": d.owner, "name": d.name}
}

func (r *Room) dropSlidesLocked() {
	if r.slides != nil {
		slideAllBytes.Add(-r.slides.bytes)
		if slideDir != "" {
			_ = os.RemoveAll(filepath.Join(slideDir, r.slides.id))
		}
		r.slides = nil
	}
}

// clearSlidesBy ends the presentation if peer id is the presenter.
func (r *Room) clearSlidesBy(id string) {
	r.slideMu.Lock()
	if r.slides == nil || r.slides.owner != id {
		r.slideMu.Unlock()
		return
	}
	r.dropSlidesLocked()
	st := r.slideStateLocked()
	r.slideMu.Unlock()
	r.broadcastAll("slide_state", st)
}

func (r *Room) sendSlideState(p *Peer) {
	r.slideMu.Lock()
	has := r.slides != nil
	st := r.slideStateLocked()
	r.slideMu.Unlock()
	if has {
		p.send("slide_state", st)
	}
}

func (r *Room) isHostID(id string) bool {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.hostID == id
}

func (r *Room) handleSlideMsg(p *Peer, typ string, payload json.RawMessage) {
	switch typ {
	case "slide_sync":
		r.sendSlideState(p)

	case "slide_start":
		var body struct {
			Total int `json:"total"`
		}
		if err := json.Unmarshal(payload, &body); err != nil || body.Total < 1 || body.Total > slideMaxPages {
			p.send("slide_denied", map[string]string{"reason": "bad_total"})
			return
		}
		name := p.getState().Name
		r.slideMu.Lock()
		if cur := r.slides; cur != nil && cur.owner != p.id && !r.isHostID(p.id) {
			r.slideMu.Unlock()
			p.send("slide_denied", map[string]string{"reason": "busy"})
			return
		}
		r.dropSlidesLocked()
		d := &slideDeck{
			id:    randomID(8),
			key:   randomID(16),
			owner: p.id,
			name:  name,
			total: body.Total,
			page:  1,
			pages: make(map[int]int),
			mem:   make(map[int][]byte),
		}
		r.slides = d
		st := r.slideStateLocked()
		r.slideMu.Unlock()
		p.send("slide_ready", map[string]string{"deck": d.id, "key": d.key})
		r.broadcastAll("slide_state", st)

	case "slide_page":
		var body struct {
			Page int `json:"page"`
		}
		if err := json.Unmarshal(payload, &body); err != nil {
			return
		}
		r.slideMu.Lock()
		d := r.slides
		if d == nil || d.owner != p.id || body.Page < 1 || body.Page > d.total {
			r.slideMu.Unlock()
			return
		}
		d.page = body.Page
		st := r.slideStateLocked()
		r.slideMu.Unlock()
		r.broadcastAll("slide_state", st)

	case "slide_stop":
		r.slideMu.Lock()
		if r.slides == nil || (r.slides.owner != p.id && !r.isHostID(p.id)) {
			r.slideMu.Unlock()
			return
		}
		r.dropSlidesLocked()
		st := r.slideStateLocked()
		r.slideMu.Unlock()
		r.broadcastAll("slide_state", st)
	}
}

// ServeSlide: GET /api/slide?room=&deck=&page=  (any participant knowing the random
// deck id, which is only sent over the signalling socket)
//
//	PUT /api/slide?room=&deck=&page=  with header X-Slide-Key (presenter only)
func (h *Hub) ServeSlide(w http.ResponseWriter, req *http.Request) {
	q := req.URL.Query()
	roomID := strings.ToLower(strings.TrimSpace(q.Get("room")))
	deckID := q.Get("deck")
	page, err := strconv.Atoi(q.Get("page"))
	if !isValidRoomID(roomID) || deckID == "" || err != nil || page < 1 || page > slideMaxPages {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	h.mu.RLock()
	r := h.rooms[roomID]
	h.mu.RUnlock()
	if r == nil {
		http.NotFound(w, req)
		return
	}

	switch req.Method {
	case http.MethodGet:
		r.slideMu.Lock()
		var d *slideDeck
		if cur := r.slides; cur != nil && cur.id == deckID {
			if _, ok := cur.pages[page]; ok {
				d = cur
			}
		}
		r.slideMu.Unlock()
		var data []byte
		if d != nil {
			data = d.get(page)
		}
		if data == nil {
			w.Header().Set("Cache-Control", "no-store")
			http.NotFound(w, req)
			return
		}
		w.Header().Set("Content-Type", "image/jpeg")
		w.Header().Set("Content-Length", strconv.Itoa(len(data)))
		w.Header().Set("Cache-Control", "private, max-age=86400, immutable")
		_, _ = w.Write(data)

	case http.MethodPut:
		if !sameOrigin(req) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		key := req.Header.Get("X-Slide-Key")
		req.Body = http.MaxBytesReader(w, req.Body, slideMaxPageBytes)
		data, err := io.ReadAll(req.Body)
		if err != nil || len(data) < 4 || data[0] != 0xFF || data[1] != 0xD8 || data[2] != 0xFF {
			http.Error(w, "bad image", http.StatusBadRequest)
			return
		}
		r.slideMu.Lock()
		d := r.slides
		if d == nil || d.id != deckID || subtle.ConstantTimeCompare([]byte(key), []byte(d.key)) != 1 {
			r.slideMu.Unlock()
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		if page > d.total {
			r.slideMu.Unlock()
			http.Error(w, "bad page", http.StatusBadRequest)
			return
		}
		delta := int64(len(data)) - int64(d.pages[page])
		if d.bytes+delta > slideMaxDeckBytes || slideAllBytes.Load()+delta > slideMaxAllBytes {
			r.slideMu.Unlock()
			http.Error(w, "too large", http.StatusRequestEntityTooLarge)
			return
		}
		if err := d.put(page, data); err != nil {
			r.slideMu.Unlock()
			http.Error(w, "store failed", http.StatusInternalServerError)
			return
		}
		d.pages[page] = len(data)
		d.bytes += delta
		slideAllBytes.Add(delta)
		r.slideMu.Unlock()
		w.WriteHeader(http.StatusNoContent)

	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}
