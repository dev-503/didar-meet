package main

import (
	"bytes"
	"compress/gzip"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/pion/webrtc/v4"
)

func TestStaticSiteGzipAndETag(t *testing.T) {
	sub, err := fs.Sub(webFS, "web")
	if err != nil {
		t.Fatal(err)
	}
	site, err := newStaticSite(sub)
	if err != nil {
		t.Fatal(err)
	}
	orig, err := fs.ReadFile(sub, "app.js")
	if err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequest(http.MethodGet, "/app.js", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	site.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("want gzip 200, got %d enc=%q", rec.Code, rec.Header().Get("Content-Encoding"))
	}
	zr, err := gzip.NewReader(bytes.NewReader(rec.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(zr)
	if !bytes.Equal(got, orig) {
		t.Fatal("gzip body differs from original asset")
	}

	etag := rec.Header().Get("ETag")
	req2 := httptest.NewRequest(http.MethodGet, "/app.js", nil)
	req2.Header.Set("If-None-Match", etag)
	rec2 := httptest.NewRecorder()
	site.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusNotModified {
		t.Fatalf("want 304, got %d", rec2.Code)
	}

	rec3 := httptest.NewRecorder()
	site.ServeHTTP(rec3, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec3.Code != http.StatusOK || !strings.Contains(rec3.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("index: %d %q", rec3.Code, rec3.Header().Get("Content-Type"))
	}
	rec4 := httptest.NewRecorder()
	site.ServeHTTP(rec4, httptest.NewRequest(http.MethodGet, "/nope", nil))
	if rec4.Code != http.StatusNotFound {
		t.Fatalf("want 404, got %d", rec4.Code)
	}
}

func TestSameOrigin(t *testing.T) {
	r := httptest.NewRequest(http.MethodGet, "https://meet.example/ws", nil)
	r.Host = "meet.example"
	if !sameOrigin(r) {
		t.Fatal("no Origin header must be allowed")
	}
	r.Header.Set("Origin", "https://meet.example")
	if !sameOrigin(r) {
		t.Fatal("same origin must be allowed")
	}
	r.Header.Set("Origin", "https://evil.example")
	if sameOrigin(r) {
		t.Fatal("cross origin must be rejected")
	}
}

func TestQualityHintUsesWeakestSubscriber(t *testing.T) {
	room := &Room{id: "t", peers: map[string]*Peer{}, tracks: map[string]*PublishedTrack{}}
	a := &Peer{id: "a", sendCh: make(chan WSMessage, 8)}
	b := &Peer{id: "b", sendCh: make(chan WSMessage, 8)}
	room.peers["a"], room.peers["b"] = a, b

	b.recvLevel.Store(2) // b receives badly => a (its publisher) must be told
	room.recomputeQuality()

	select {
	case m := <-a.sendCh:
		if m.Type != "quality_hint" || !strings.Contains(string(m.Payload), `"level":2`) {
			t.Fatalf("unexpected message to a: %s %s", m.Type, m.Payload)
		}
	default:
		t.Fatal("a should have received quality_hint")
	}
	select {
	case m := <-b.sendCh:
		t.Fatalf("b must not get a hint (a receives fine), got %s", m.Type)
	default:
	}

	room.recomputeQuality() // unchanged => no duplicate message
	select {
	case m := <-a.sendCh:
		t.Fatalf("duplicate hint: %s", m.Type)
	default:
	}
}

func newBarePeer(t *testing.T, hub *Hub, room *Room, id string) *Peer {
	t.Helper()
	pc, err := hub.api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	return &Peer{
		id:         id,
		room:       room,
		pc:         pc,
		sendCh:     make(chan WSMessage, 512),
		closed:     make(chan struct{}),
		senders:    make(map[string]*webrtc.RTPSender),
		trackHints: make(map[string]string),
		state:      PeerState{ID: id, Name: id, CamOff: true},
	}
}

func TestHostReconnectKeepsRoomHostAndLockedAccess(t *testing.T) {
	hub, err := NewHub(Config{MaxPeers: 10, UDPMin: 52000, UDPMax: 52100})
	if err != nil {
		t.Fatal(err)
	}
	room := hub.getOrCreateRoom("host-reconnect")

	host := newBarePeer(t, hub, room, "host")
	if err := room.addPeer(host); err != nil {
		t.Fatal(err)
	}
	defer host.close()

	// Host alone reconnects with the same ID: the room must survive and the host stays host.
	host2 := newBarePeer(t, hub, room, "host")
	if err := room.addPeer(host2); err != nil {
		t.Fatalf("host re-join failed: %v", err)
	}
	defer host2.close()
	hub.mu.RLock()
	cur := hub.rooms["host-reconnect"]
	hub.mu.RUnlock()
	if cur != room {
		t.Fatal("room was deleted/replaced while the host reconnected (orphan room bug)")
	}
	if !host2.getState().IsHost {
		t.Fatal("reconnecting host lost the host role")
	}

	guest := newBarePeer(t, hub, room, "g1")
	if err := room.addPeer(guest); err != nil {
		t.Fatal(err)
	}
	defer guest.close()

	room.mu.Lock()
	room.locked = true
	room.mu.Unlock()

	stranger := newBarePeer(t, hub, room, "stranger")
	defer stranger.close()
	if err := room.addPeer(stranger); err == nil || err.Error() != "room_locked" {
		t.Fatalf("stranger must be rejected by the lock, got %v", err)
	}
	// Members who are already known may come back to a locked room (host / flaky guest).
	host3 := newBarePeer(t, hub, room, "host")
	defer host3.close()
	if err := room.addPeer(host3); err != nil {
		t.Fatalf("host must be able to re-enter its own locked room: %v", err)
	}
	if !host3.getState().IsHost {
		t.Fatal("host role lost after re-entering locked room")
	}
}

func TestVideoPauseStopsVideoSubscription(t *testing.T) {
	hub, err := NewHub(Config{MaxPeers: 10, UDPMin: 52000, UDPMax: 52100})
	if err != nil {
		t.Fatal(err)
	}
	room := hub.getOrCreateRoom("pause-test")
	a := newBarePeer(t, hub, room, "a")
	if err := room.addPeer(a); err != nil {
		t.Fatal(err)
	}
	defer a.close()

	a.videoPaused.Store(true)
	pub := &PublishedTrack{ID: "v1", OwnerID: "other", Kind: "cam"}
	room.subscribePeerToTrack(a, pub) // must return before touching the (nil) track
	a.sendersMu.Lock()
	n := len(a.senders)
	a.sendersMu.Unlock()
	if n != 0 {
		t.Fatalf("paused peer must not subscribe to video, has %d senders", n)
	}
}

func TestHostTokenReclaimsHostAfterRestartLikeLoss(t *testing.T) {
	hub, err := NewHub(Config{MaxPeers: 10, UDPMin: 52000, UDPMax: 52100})
	if err != nil {
		t.Fatal(err)
	}
	room := hub.getOrCreateRoom("token-room")
	host := newBarePeer(t, hub, room, "host")
	if err := room.addPeer(host); err != nil {
		t.Fatal(err)
	}
	guest := newBarePeer(t, hub, room, "guest")
	if err := room.addPeer(guest); err != nil {
		t.Fatal(err)
	}
	defer guest.close()

	tok := hub.hostToken("token-room", "host")
	if !hub.validHostToken("token-room", "host", tok) {
		t.Fatal("valid token rejected")
	}
	if hub.validHostToken("token-room", "host", "deadbeef") || hub.validHostToken("other-room", "host", tok) {
		t.Fatal("forged / wrong-room token accepted")
	}

	// Host disappears (not an explicit leave): the guest is promoted.
	room.removePeer(host)
	host.close()
	if !guest.getState().IsHost {
		t.Fatal("guest should have been promoted")
	}

	// Host comes back presenting its token: the host role returns to it.
	host2 := newBarePeer(t, hub, room, "host")
	host2.hostProof = true
	if err := room.addPeer(host2); err != nil {
		t.Fatal(err)
	}
	defer host2.close()
	if !host2.getState().IsHost || guest.getState().IsHost {
		t.Fatal("host role was not handed back to the returning host")
	}
}

func TestPickVideoTracksPrefersPinnedThenRecentSpeakersAndIsStable(t *testing.T) {
	mk := func(id string, pinned, recent, have bool, spoke int64) vcand {
		return vcand{t: &PublishedTrack{ID: id}, pinned: pinned, recent: recent, have: have, spoke: spoke}
	}
	c := []vcand{
		mk("silent-new", false, false, false, 0),
		mk("shown-silent", false, false, true, 5),
		mk("speaker", false, true, false, 100),
		mk("pinned", true, false, false, 0),
	}
	got := pickVideoTracks(c, 3)
	if !got["pinned"] || !got["speaker"] || !got["shown-silent"] || got["silent-new"] {
		t.Fatalf("unexpected selection: %v", got)
	}
	if len(pickVideoTracks(c, 10)) != 4 {
		t.Fatal("must return everything when below the limit")
	}
}
