package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/interceptor"
	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
)

var roomIDRegex = regexp.MustCompile(`^[a-z0-9-]{3,48}$`)

func isValidRoomID(id string) bool {
	return roomIDRegex.MatchString(id)
}

func randomID(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

type WSMessage struct {
	Type    string          `json:"type"`
	From    string          `json:"from,omitempty"`
	To      string          `json:"to,omitempty"`
	Payload json.RawMessage `json:"payload,omitempty"`
}

type PeerState struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	IsHost     bool   `json:"isHost"`
	Muted      bool   `json:"muted"`
	CamOff     bool   `json:"camOff"`
	Sharing    bool   `json:"sharing"`
	HandRaised bool   `json:"handRaised"`
}

type ChatMsg struct {
	ID        string `json:"id"`
	PeerID    string `json:"peerId"`
	Name      string `json:"name"`
	Text      string `json:"text"`
	Timestamp int64  `json:"ts"`
}

type PublishedTrack struct {
	ID          string
	StreamID    string
	OwnerID     string
	Kind        string // "audio", "cam", "screen"
	RemoteSSRC  uint32
	PublisherPC *webrtc.PeerConnection
	LocalTrack  *webrtc.TrackLocalStaticRTP
	StopPLI     chan struct{}

	lastPLI atomic.Int64 // unix nanos of the last PLI sent to the publisher
}

// requestKeyframe asks the publisher for a keyframe, but never more often than
// minGap. Many subscribers (or reconnecting peers) used to trigger a burst of
// keyframes which spike the bitrate and make video stutter on weak links.
func (t *PublishedTrack) requestKeyframe(minGap time.Duration) {
	if t.Kind == "audio" {
		return
	}
	now := time.Now().UnixNano()
	last := t.lastPLI.Load()
	if now-last < int64(minGap) {
		return
	}
	if !t.lastPLI.CompareAndSwap(last, now) {
		return
	}
	_ = t.PublisherPC.WriteRTCP([]rtcp.Packet{
		&rtcp.PictureLossIndication{MediaSSRC: t.RemoteSSRC},
	})
}

type Hub struct {
	cfg      Config
	api      *webrtc.API
	upgrader websocket.Upgrader

	mu    sync.RWMutex
	rooms map[string]*Room

	secret  []byte
	ipMu    sync.Mutex
	ipConns map[string]int
}

func NewHub(cfg Config) (*Hub, error) {
	m := &webrtc.MediaEngine{}
	if err := m.RegisterDefaultCodecs(); err != nil {
		return nil, err
	}

	i := &interceptor.Registry{}
	if err := webrtc.RegisterDefaultInterceptors(m, i); err != nil {
		return nil, err
	}

	se := webrtc.SettingEngine{}
	muxed := false
	if cfg.ICEUDPPort > 0 {
		// One shared UDP socket for every peer: fewer open ports (only 443 is needed),
		// less memory/CPU than a socket per connection, and large kernel buffers so
		// bursts of video packets are never dropped.
		conn, err := net.ListenUDP("udp", &net.UDPAddr{Port: cfg.ICEUDPPort})
		if err != nil {
			log.Printf("warning: cannot use UDP mux on :%d (%v), falling back to port range", cfg.ICEUDPPort, err)
		} else {
			_ = conn.SetReadBuffer(8 << 20)
			_ = conn.SetWriteBuffer(8 << 20)
			se.SetICEUDPMux(webrtc.NewICEUDPMux(nil, conn))
			muxed = true
			log.Printf("WebRTC media multiplexed on udp/%d", cfg.ICEUDPPort)
		}
	}
	if !muxed && cfg.UDPMin > 0 && cfg.UDPMax >= cfg.UDPMin {
		if err := se.SetEphemeralUDPPortRange(cfg.UDPMin, cfg.UDPMax); err != nil {
			log.Printf("warning: failed to set UDP port range: %v", err)
		}
	}
	// Tolerate short mobile network hand-overs (wifi <-> cellular) before declaring failure.
	se.SetICETimeouts(10*time.Second, 60*time.Second, 2*time.Second)
	se.SetSRTPReplayProtectionWindow(512)

	// ICE-TCP fallback: lets clients behind UDP-blocking networks still reach the SFU.
	if cfg.ICETCPPort > 0 {
		l, err := net.Listen("tcp", fmt.Sprintf(":%d", cfg.ICETCPPort))
		if err != nil {
			log.Printf("warning: ICE-TCP disabled, cannot listen on :%d: %v", cfg.ICETCPPort, err)
		} else {
			se.SetICETCPMux(webrtc.NewICETCPMux(nil, l, 32))
			se.SetNetworkTypes([]webrtc.NetworkType{
				webrtc.NetworkTypeUDP4, webrtc.NetworkTypeUDP6,
				webrtc.NetworkTypeTCP4, webrtc.NetworkTypeTCP6,
			})
			log.Printf("ICE-TCP fallback listening on :%d", cfg.ICETCPPort)
		}
	}
	if cfg.PublicIP != "" {
		se.SetNAT1To1IPs([]string{cfg.PublicIP}, webrtc.ICECandidateTypeHost)
	}

	api := webrtc.NewAPI(
		webrtc.WithMediaEngine(m),
		webrtc.WithInterceptorRegistry(i),
		webrtc.WithSettingEngine(se),
	)

	h := &Hub{
		cfg: cfg,
		api: api,
		upgrader: websocket.Upgrader{
			ReadBufferSize:  4096,
			WriteBufferSize: 4096,
			CheckOrigin:     sameOrigin,
		},
		rooms:   make(map[string]*Room),
		ipConns: make(map[string]int),
		secret:  loadSecret(cfg.CertDir),
	}
	if ip := net.ParseIP(cfg.PublicIP); ip != nil && (ip.IsPrivate() || ip.IsLoopback()) {
		log.Printf("WARNING: PUBLIC_IP=%s is a private address; WebRTC clients on the internet cannot reach it", cfg.PublicIP)
	}
	go h.janitor()
	return h, nil
}

// janitor periodically prunes peers whose PeerConnection is closed and removes empty rooms.
func (h *Hub) janitor() {
	ticker := time.NewTicker(60 * time.Second)
	defer ticker.Stop()
	for range ticker.C {
		h.mu.RLock()
		rooms := make([]*Room, 0, len(h.rooms))
		for _, r := range h.rooms {
			rooms = append(rooms, r)
		}
		h.mu.RUnlock()

		for _, r := range rooms {
			r.mu.RLock()
			var stale []*Peer
			for _, p := range r.peers {
				if p.pc.ConnectionState() == webrtc.PeerConnectionStateClosed {
					stale = append(stale, p)
				}
			}
			r.mu.RUnlock()

			for _, p := range stale {
				r.removePeer(p)
				p.close()
			}
			h.deleteRoomIfEmpty(r.id, r)
		}
	}
}

type RoomInfoResp struct {
	Exists bool `json:"exists"`
	Count  int  `json:"count"`
	Locked bool `json:"locked"`
	Full   bool `json:"full"`
}

func (h *Hub) RoomInfo(roomID string) RoomInfoResp {
	h.mu.RLock()
	r, ok := h.rooms[roomID]
	h.mu.RUnlock()
	if !ok {
		return RoomInfoResp{Exists: false, Count: 0, Locked: false, Full: false}
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	count := len(r.peers)
	return RoomInfoResp{
		Exists: count > 0,
		Count:  count,
		Locked: r.locked,
		Full:   count >= h.cfg.MaxPeers,
	}
}

func (h *Hub) getOrCreateRoom(roomID string) *Room {
	h.mu.Lock()
	defer h.mu.Unlock()
	if r, ok := h.rooms[roomID]; ok {
		return r
	}
	r := &Room{
		id:     roomID,
		hub:    h,
		peers:  make(map[string]*Peer),
		tracks: make(map[string]*PublishedTrack),
		known:  make(map[string]struct{}),
	}
	h.rooms[roomID] = r
	return r
}

func (h *Hub) deleteRoomIfEmpty(roomID string, r *Room) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.peers) == 0 && h.rooms[roomID] == r {
		delete(h.rooms, roomID)
		r.dead = true // a joiner that already holds r will retry with a fresh room
	}
}

func (h *Hub) ServeWS(w http.ResponseWriter, r *http.Request) {
	roomID := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("room")))
	if !isValidRoomID(roomID) {
		http.Error(w, "invalid room id", http.StatusBadRequest)
		return
	}
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	if name == "" {
		name = "مهمان"
	}
	if len([]rune(name)) > 32 {
		name = string([]rune(name)[:32])
	}

	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	if !h.acquireIP(ip) {
		http.Error(w, "too many connections", http.StatusTooManyRequests)
		return
	}
	defer h.releaseIP(ip)
	if h.overCapacity(roomID, strings.TrimSpace(r.URL.Query().Get("id"))) {
		w.Header().Set("Retry-After", "10")
		http.Error(w, "server busy", http.StatusServiceUnavailable)
		return
	}

	ws, err := h.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	ws.SetReadLimit(256 << 10) // SDP is a few KB; never let a client make us buffer megabytes

	room := h.getOrCreateRoom(roomID)

	peerID := strings.TrimSpace(r.URL.Query().Get("id"))
	if peerID == "" || len(peerID) > 24 {
		peerID = randomID(6)
	}

	// If client is resuming an existing session after a brief WebSocket drop,
	// reattach the new WebSocket without tearing down the active WebRTC PeerConnection!
	if r.URL.Query().Get("resume") == "1" {
		if existing := room.getPeer(peerID); existing != nil {
			stop := existing.swapWS(ws)
			// Drop SDP / presence messages that went stale while the socket was down and
			// repair any half-finished negotiation, then hand the client a fresh snapshot.
			existing.prepareResume()
			others, locked, hostID := room.snapshot(existing.id)
			existing.send("resumed", map[string]any{
				"peerId": existing.id,
				"isHost": existing.getState().IsHost,
				"hostId": hostID,
				"locked": locked,
				"peers":  others,
			})
			existing.runWS(ws, stop)
			return
		}
	}

	// Build WebRTC ICE config. A server with a known public IP is directly reachable, so
	// asking STUN/TURN servers (which may be blocked or slow) only delays gathering.
	var rtcICE []webrtc.ICEServer
	if h.cfg.PublicIP == "" {
		for _, s := range h.cfg.ICEServers {
			rtcICE = append(rtcICE, webrtc.ICEServer{
				URLs:       s.URLs,
				Username:   s.Username,
				Credential: s.Credential,
			})
		}
	}
	pc, err := h.api.NewPeerConnection(webrtc.Configuration{
		ICEServers: rtcICE,
	})
	if err != nil {
		_ = ws.WriteJSON(mustMsg("error", "", map[string]string{"code": "pc_fail", "message": err.Error()}))
		_ = ws.Close()
		return
	}

	peer := &Peer{
		id:         peerID,
		room:       room,
		pc:         pc,
		sendCh:     make(chan WSMessage, 512),
		closed:     make(chan struct{}),
		senders:    make(map[string]*webrtc.RTPSender),
		trackHints: make(map[string]string),
		state: PeerState{
			ID:     peerID,
			Name:   name,
			CamOff: true,
		},
	}

	peer.hostProof = h.validHostToken(roomID, peerID, r.URL.Query().Get("ht"))

	// The room can be deleted (janitor / last peer leaving) between lookup and join; in that
	// case retry on a fresh room instead of joining an orphan nobody else can ever reach.
	var addErr error
	for attempt := 0; attempt < 3; attempt++ {
		peer.room = room
		addErr = room.addPeer(peer)
		if addErr != errRoomGone {
			break
		}
		room = h.getOrCreateRoom(roomID)
	}
	if err := addErr; err != nil {
		_ = ws.WriteJSON(mustMsg("error", "", map[string]string{"code": err.Error(), "message": err.Error()}))
		_ = ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.ClosePolicyViolation, err.Error()), time.Now().Add(time.Second))
		time.Sleep(30 * time.Millisecond)
		_ = pc.Close()
		_ = ws.Close()
		h.deleteRoomIfEmpty(roomID, room)
		return
	}

	peer.attachWS(ws)
}

type Room struct {
	id     string
	hub    *Hub
	mu     sync.RWMutex
	peers  map[string]*Peer
	tracks map[string]*PublishedTrack
	hostID string
	locked bool
	chat   []ChatMsg

	rbMu      sync.Mutex
	rbPending bool

	slideMu sync.Mutex // PDF presentation (see slides.go)
	slides  *slideDeck

	dead         bool                // removed from the hub; joiners must pick a fresh room
	known        map[string]struct{} // peer IDs that have been in this room (may rejoin a locked room)
	formerHostID string              // host who dropped; regains host if they come back soon
	formerHostAt time.Time
}

var errRoomGone = errors.New("room_gone")

// snapshot returns the current room state as seen by peer excludeID.
func (r *Room) snapshot(excludeID string) (others []PeerState, locked bool, hostID string) {
	r.mu.RLock()
	peers := make([]*Peer, 0, len(r.peers))
	for id, p := range r.peers {
		if id != excludeID {
			peers = append(peers, p)
		}
	}
	locked = r.locked
	hostID = r.hostID
	r.mu.RUnlock()
	others = make([]PeerState, 0, len(peers))
	for _, p := range peers {
		others = append(others, p.getState())
	}
	return
}

// recomputeQuality tells every publisher how degraded its weakest subscriber is
// (0 = fine .. 3 = very poor). Publishers use it to lower resolution / frame-rate /
// bitrate so a single weak receiver does not suffer endless freezes and NACK storms.
const (
	lowTierMinPeers  = 6 // rooms at least this big use the speaker/low-quality tiers
	featuredSpeakers = 3 // recent speakers that keep full camera quality
)

func (r *Room) recomputeQuality() {
	r.mu.RLock()
	peers := make([]*Peer, 0, len(r.peers))
	for _, p := range r.peers {
		peers = append(peers, p)
	}
	r.mu.RUnlock()

	// In bigger rooms only the people who are speaking right now (and anyone a participant
	// pinned) publish in full quality; everybody else sends a small, cheap picture. That
	// keeps the server's outgoing bandwidth low without per-receiver simulcast.
	featured := make(map[string]bool)
	bigRoom := len(peers) >= lowTierMinPeers
	if bigRoom {
		now := time.Now().UnixNano()
		type spk struct {
			id string
			t  int64
		}
		var list []spk
		for _, p := range peers {
			if t := p.lastSpoke.Load(); t != 0 && now-t < int64(10*time.Second) {
				list = append(list, spk{p.id, t})
			}
			if pp := p.pinnedID.Load(); pp != nil && *pp != "" {
				featured[*pp] = true
			}
		}
		sort.Slice(list, func(i, j int) bool { return list[i].t > list[j].t })
		for i := 0; i < len(list) && i < featuredSpeakers; i++ {
			featured[list[i].id] = true
		}
	}

	for _, pub := range peers {
		var worst int32
		for _, sub := range peers {
			if sub == pub {
				continue
			}
			if l := sub.recvLevel.Load(); l > worst {
				worst = l
			}
		}
		low := bigRoom && !featured[pub.id]
		if pub.sentHint.Swap(worst) != worst || pub.sentLow.Swap(low) != low {
			pub.send("quality_hint", map[string]any{"level": worst, "low": low})
		}
	}
}

func (r *Room) getPeer(id string) *Peer {
	r.mu.RLock()
	p := r.peers[id]
	r.mu.RUnlock()
	if p != nil {
		select {
		case <-p.closed:
			return nil
		default:
		}
	}
	return p
}

func (r *Room) addPeer(p *Peer) error {
	r.mu.Lock()
	if r.dead {
		r.mu.Unlock()
		return errRoomGone
	}
	// If same ID reconnects (e.g. page refresh), cleanly remove old peer & its tracks first.
	// The room and the host role are kept so a reconnecting host never loses either.
	if old, exists := r.peers[p.id]; exists {
		r.mu.Unlock()
		r.removePeerOpts(old, true, true)
		old.close()
		r.mu.Lock()
		if r.dead {
			r.mu.Unlock()
			return errRoomGone
		}
	}
	if len(r.peers) >= r.hub.cfg.MaxPeers {
		r.mu.Unlock()
		return errors.New("room_full")
	}
	if r.known == nil {
		r.known = make(map[string]struct{})
	}
	if r.locked && len(r.peers) > 0 {
		// A lock must keep strangers out, never the people already in the meeting
		// (the host reconnecting to its own locked room used to be rejected).
		if _, ok := r.known[p.id]; !ok {
			r.mu.Unlock()
			return errors.New("room_locked")
		}
	}
	r.known[p.id] = struct{}{}

	reclaimed := false
	if r.hostID == "" || len(r.peers) == 0 {
		r.hostID = p.id
	} else if r.hostID != p.id && (p.hostProof || (r.formerHostID == p.id && time.Since(r.formerHostAt) < 10*time.Minute)) {
		if cur := r.peers[r.hostID]; cur != nil {
			cur.setHost(false)
		}
		r.hostID = p.id
		reclaimed = true
	}
	if r.formerHostID == p.id {
		r.formerHostID = ""
	}
	p.state.IsHost = (r.hostID == p.id)

	var existingPeers []PeerState
	for _, other := range r.peers {
		existingPeers = append(existingPeers, other.getState())
	}
	existingChat := append([]ChatMsg(nil), r.chat...)
	existingTracks := make([]*PublishedTrack, 0, len(r.tracks))
	for _, t := range r.tracks {
		existingTracks = append(existingTracks, t)
	}
	locked := r.locked
	r.peers[p.id] = p
	r.mu.Unlock()

	// Setup PeerConnection callbacks
	p.setupPC()

	// Send initial room state
	p.send("joined", map[string]any{
		"peerId": p.id,
		"isHost": p.state.IsHost,
		"locked": locked,
		"peers":  existingPeers,
		"chat":   existingChat,
	})

	r.sendSlideState(p)
	r.scheduleRebalance()
	if p.state.IsHost {
		p.send("host_token", map[string]string{"token": r.hub.hostToken(r.id, p.id)})
	}

	// Notify others
	r.broadcastExcept(p.id, "peer_joined", p.getState())
	if reclaimed {
		r.broadcastAll("host_changed", map[string]string{"hostId": p.id})
	}

	// Pre-send track_meta for existing tracks; actual AddTrack + Offer happens right after
	// the client's initial offer/ready handshake so there is zero SDP glare on join.
	for _, pub := range existingTracks {
		p.send("track_meta", map[string]string{
			"peerId":   pub.OwnerID,
			"streamId": pub.StreamID,
			"kind":     pub.Kind,
		})
	}

	return nil
}

func (r *Room) subscribeExistingTracks(p *Peer) {
	p.subInitOnce.Do(func() {
		r.mu.RLock()
		existingTracks := make([]*PublishedTrack, 0, len(r.tracks))
		for _, t := range r.tracks {
			if t.OwnerID != p.id {
				existingTracks = append(existingTracks, t)
			}
		}
		r.mu.RUnlock()

		if len(existingTracks) == 0 {
			return
		}
		for _, pub := range existingTracks {
			p.send("track_meta", map[string]string{
				"peerId":   pub.OwnerID,
				"streamId": pub.StreamID,
				"kind":     pub.Kind,
			})
			r.autoSubscribe(p, pub)
		}
		p.scheduleNegotiation()
		r.rebalanceVideo(p)
	})
}

func (r *Room) removePeer(p *Peer) {
	r.removePeerOpts(p, false, false)
}

// removePeerOpts removes p. keepRoom stops the (possibly now empty) room from being
// deleted and keepHost leaves the host role untouched; both are used when the same
// participant is simply replacing its own stale connection.
func (r *Room) removePeerOpts(p *Peer, keepRoom, keepHost bool) {
	r.mu.Lock()
	cur, ok := r.peers[p.id]
	if !ok || cur != p {
		r.mu.Unlock()
		return
	}
	delete(r.peers, p.id)

	var newHostID string
	if r.hostID == p.id && !keepHost {
		r.hostID = ""
		if !p.explicitLeave.Load() {
			r.formerHostID = p.id
			r.formerHostAt = time.Now()
		}
		for id, other := range r.peers {
			r.hostID = id
			newHostID = id
			other.setHost(true)
			other.send("host_token", map[string]string{"token": r.hub.hostToken(r.id, id)})
			break
		}
	}

	var ownedTracks []*PublishedTrack
	for tid, t := range r.tracks {
		if t.OwnerID == p.id {
			ownedTracks = append(ownedTracks, t)
			delete(r.tracks, tid)
		}
	}
	var remaining []*Peer
	for _, other := range r.peers {
		remaining = append(remaining, other)
	}
	r.mu.Unlock()

	for _, t := range ownedTracks {
		select {
		case <-t.StopPLI:
		default:
			close(t.StopPLI)
		}
		for _, other := range remaining {
			other.unsubscribeTrack(t.ID)
		}
	}

	if !keepRoom {
		r.clearSlidesBy(p.id)
	}
	r.broadcastExcept(p.id, "peer_left", map[string]string{"peerId": p.id})
	if newHostID != "" {
		r.broadcastAll("host_changed", map[string]string{"hostId": newHostID})
	}
	r.recomputeQuality()
	r.scheduleRebalance()

	if !keepRoom {
		r.hub.deleteRoomIfEmpty(r.id, r)
	}
}

func (r *Room) subscribePeerToTrack(sub *Peer, pub *PublishedTrack) {
	if sub.id == pub.OwnerID {
		return
	}
	if pub.Kind != "audio" && sub.videoPaused.Load() {
		return
	}
	sub.sendersMu.Lock()
	_, already := sub.senders[pub.ID]
	sub.sendersMu.Unlock()
	if already {
		return
	}
	sender, err := sub.pc.AddTrack(pub.LocalTrack)
	if err != nil {
		return
	}
	sub.setSender(pub.ID, sender)

	// Forward PLI/FIR from subscriber to publisher immediately for crisp, lag-free video
	go func() {
		buf := make([]byte, 1500)
		for {
			n, _, rtcpErr := sender.Read(buf)
			if rtcpErr != nil {
				return
			}
			if pub.Kind == "audio" {
				continue
			}
			pkts, err := rtcp.Unmarshal(buf[:n])
			if err != nil {
				continue
			}
			needPLI := false
			for _, pkt := range pkts {
				switch pkt.(type) {
				case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
					needPLI = true
				}
			}
			if needPLI {
				pub.requestKeyframe(800 * time.Millisecond)
			}
		}
	}()

	// Request immediate keyframe if video
	pub.requestKeyframe(500 * time.Millisecond)
}

func (r *Room) addPublishedTrack(pub *PublishedTrack) {
	r.mu.Lock()
	r.tracks[pub.ID] = pub
	var others []*Peer
	for id, p := range r.peers {
		if id != pub.OwnerID {
			others = append(others, p)
		}
	}
	r.mu.Unlock()

	for _, other := range others {
		other.negMu.Lock()
		isReady := other.ready
		other.negMu.Unlock()
		if !isReady {
			// Peer hasn't finished its initial offer/answer yet; subscribeExistingTracks will subscribe it cleanly.
			continue
		}
		other.send("track_meta", map[string]string{
			"peerId":   pub.OwnerID,
			"streamId": pub.StreamID,
			"kind":     pub.Kind,
		})
		r.autoSubscribe(other, pub)
		other.scheduleNegotiation()
	}
	if pub.Kind == "cam" {
		r.scheduleRebalance()
	}
}

func (r *Room) removePublishedTrack(trackID string) {
	r.mu.Lock()
	pub, ok := r.tracks[trackID]
	if ok {
		delete(r.tracks, trackID)
	}
	var others []*Peer
	for _, p := range r.peers {
		others = append(others, p)
	}
	r.mu.Unlock()

	if !ok {
		return
	}
	select {
	case <-pub.StopPLI:
	default:
		close(pub.StopPLI)
	}
	for _, other := range others {
		if other.id != pub.OwnerID {
			other.unsubscribeTrack(trackID)
		}
	}
	if pub.Kind == "cam" {
		r.scheduleRebalance()
	}
}

// ---------- active-speaker video selection (scales rooms to many participants) ----------

// videoLimited reports whether the room is big enough that receivers only get video from
// the most relevant participants (audio is ALWAYS forwarded from everyone).
func (r *Room) videoLimited() bool {
	max := r.hub.cfg.MaxVideoStreams
	if max <= 0 {
		return false
	}
	r.mu.RLock()
	n := len(r.peers)
	r.mu.RUnlock()
	return n > max
}

// autoSubscribe is used when tracks appear: cameras of a big room are left to rebalanceVideo.
func (r *Room) autoSubscribe(sub *Peer, pub *PublishedTrack) {
	if pub.Kind == "cam" && r.videoLimited() {
		return
	}
	r.subscribePeerToTrack(sub, pub)
}

type vcand struct {
	t      *PublishedTrack
	pinned bool
	recent bool
	have   bool
	spoke  int64
}

// pickVideoTracks chooses the max most relevant camera tracks: pinned first, then people
// who spoke in the last seconds, then those already shown (stability: no flicker), then the
// most recent speaker.
func pickVideoTracks(c []vcand, max int) map[string]bool {
	sort.SliceStable(c, func(i, j int) bool {
		a, b := c[i], c[j]
		if a.pinned != b.pinned {
			return a.pinned
		}
		if a.recent != b.recent {
			return a.recent
		}
		if a.have != b.have {
			return a.have
		}
		return a.spoke > b.spoke
	})
	out := make(map[string]bool, max)
	for i := 0; i < len(c) && i < max; i++ {
		out[c[i].t.ID] = true
	}
	return out
}

func (r *Room) scheduleRebalance() {
	if r.hub.cfg.MaxVideoStreams <= 0 {
		return
	}
	r.rbMu.Lock()
	if r.rbPending {
		r.rbMu.Unlock()
		return
	}
	r.rbPending = true
	r.rbMu.Unlock()
	time.AfterFunc(2*time.Second, func() {
		defer recoverLog("rebalance")
		r.rbMu.Lock()
		r.rbPending = false
		r.rbMu.Unlock()
		r.rebalanceVideo(nil)
		r.recomputeQuality() // who is a featured speaker may have changed
	})
}

// rebalanceVideo makes each receiver's camera subscriptions match the selection above.
// only != nil restricts the work to one receiver (used right after it joins / pins).
func (r *Room) rebalanceVideo(only *Peer) {
	max := r.hub.cfg.MaxVideoStreams
	if max <= 0 {
		return
	}
	r.mu.RLock()
	peers := make([]*Peer, 0, len(r.peers))
	byID := make(map[string]*Peer, len(r.peers))
	for id, p := range r.peers {
		peers = append(peers, p)
		byID[id] = p
	}
	var cams, screens []*PublishedTrack
	for _, t := range r.tracks {
		switch t.Kind {
		case "cam":
			cams = append(cams, t)
		case "screen":
			screens = append(screens, t)
		}
	}
	r.mu.RUnlock()

	now := time.Now().UnixNano()

	for _, sub := range peers {
		if only != nil && sub != only {
			continue
		}
		if sub.videoPaused.Load() {
			continue
		}
		smax := max // phones can ask for fewer simultaneous videos
		if c := int(sub.videoCap.Load()); c > 0 && c < smax {
			smax = c
		}
		limited := len(peers) > smax
		sub.sendersMu.Lock()
		have := make(map[string]bool, len(sub.senders))
		for id := range sub.senders {
			have[id] = true
		}
		sub.sendersMu.Unlock()

		var cand []vcand
		for _, t := range cams {
			if t.OwnerID == sub.id {
				continue
			}
			c := vcand{t: t, have: have[t.ID]}
			if o := byID[t.OwnerID]; o != nil {
				c.spoke = o.lastSpoke.Load()
				c.recent = c.spoke != 0 && now-c.spoke < int64(10*time.Second)
			}
			if pp := sub.pinnedID.Load(); pp != nil && *pp == t.OwnerID {
				c.pinned = true
			}
			cand = append(cand, c)
		}
		desired := make(map[string]bool, len(cand))
		if limited {
			desired = pickVideoTracks(cand, smax)
		} else {
			for _, c := range cand {
				desired[c.t.ID] = true
			}
		}

		changed := false
		for _, c := range cand {
			id := c.t.ID
			if desired[id] && !have[id] {
				r.subscribePeerToTrack(sub, c.t)
				changed = true
			} else if !desired[id] && have[id] {
				sub.unsubscribeTrack(id) // schedules its own negotiation
			}
		}
		for _, t := range screens { // screen shares are always delivered
			if t.OwnerID != sub.id && !have[t.ID] {
				r.subscribePeerToTrack(sub, t)
				changed = true
			}
		}
		if changed {
			sub.scheduleNegotiation()
		}

		ids := make([]string, 0, len(cand))
		for _, c := range cand {
			if desired[c.t.ID] {
				ids = append(ids, c.t.OwnerID)
			}
		}
		sort.Strings(ids)
		key := fmt.Sprintf("%v|%s", limited, strings.Join(ids, ","))
		sub.vsetMu.Lock()
		same := sub.lastVSet == key
		sub.lastVSet = key
		sub.vsetMu.Unlock()
		if !same {
			sub.send("video_set", map[string]any{"limited": limited, "ids": ids})
		}
	}
}

// setVideoPaused switches a receiver to audio-only (true) or back to audio+video (false).
// On a very weak connection, dropping video keeps the voice call smooth instead of letting
// video congestion destroy the audio as well.
func (r *Room) setVideoPaused(p *Peer, paused bool) {
	if p.videoPaused.Swap(paused) == paused {
		return
	}
	r.mu.RLock()
	var tracks []*PublishedTrack
	for _, t := range r.tracks {
		if t.OwnerID != p.id && t.Kind != "audio" {
			tracks = append(tracks, t)
		}
	}
	r.mu.RUnlock()

	if paused {
		for _, t := range tracks {
			p.unsubscribeTrack(t.ID)
		}
		// A paused receiver must not hold every publisher at minimum quality.
		p.recvLevel.Store(0)
		r.recomputeQuality()
		return
	}
	for _, t := range tracks {
		r.subscribePeerToTrack(p, t)
	}
	p.scheduleNegotiation()
}

func (r *Room) peerCount() int {
	r.mu.RLock()
	n := len(r.peers)
	r.mu.RUnlock()
	return n
}

func (r *Room) requestAllPLI() {
	r.mu.RLock()
	tracks := make([]*PublishedTrack, 0, len(r.tracks))
	for _, t := range r.tracks {
		if t.Kind != "audio" {
			tracks = append(tracks, t)
		}
	}
	r.mu.RUnlock()

	for _, t := range tracks {
		t.requestKeyframe(1500 * time.Millisecond)
	}
}

func (r *Room) addChat(msg ChatMsg) {
	r.mu.Lock()
	r.chat = append(r.chat, msg)
	if len(r.chat) > 100 {
		r.chat = r.chat[len(r.chat)-100:]
	}
	r.mu.Unlock()
	r.broadcastAll("chat", msg)
}

func (r *Room) broadcastAll(msgType string, payload any) {
	r.mu.RLock()
	peers := make([]*Peer, 0, len(r.peers))
	for _, p := range r.peers {
		peers = append(peers, p)
	}
	r.mu.RUnlock()
	for _, p := range peers {
		p.send(msgType, payload)
	}
}

func (r *Room) broadcastExcept(excludeID, msgType string, payload any) {
	r.mu.RLock()
	peers := make([]*Peer, 0, len(r.peers))
	for id, p := range r.peers {
		if id != excludeID {
			peers = append(peers, p)
		}
	}
	r.mu.RUnlock()
	for _, p := range peers {
		p.send(msgType, payload)
	}
}

type Peer struct {
	id   string
	room *Room
	pc   *webrtc.PeerConnection

	wsMu       sync.Mutex
	ws         *websocket.Conn
	wsStop     chan struct{}
	graceTimer *time.Timer
	graceGen   uint64
	wsLostAt   time.Time

	recvLevel   atomic.Int32 // how badly this peer receives video (0..3), reported by the client
	sentHint    atomic.Int32 // last quality hint sent to this peer as a publisher
	sentLow     atomic.Bool  // last 'low tier' flag sent to this peer as a publisher
	videoCap    atomic.Int32 // max camera videos this receiver wants (phones ask for fewer); 0 = room default
	lastRestart atomic.Int64 // unix nanos of the last server-initiated ICE restart

	sendCh    chan WSMessage
	closeOnce sync.Once
	closed    chan struct{}

	stateMu sync.RWMutex
	state   PeerState

	negMu       sync.Mutex
	ready       bool
	negotiating bool
	pendingNeg  bool
	negGen      uint64
	subInitOnce sync.Once

	hostProof bool         // presented a valid host token (host reconnecting, even after a server restart)
	lastChat  atomic.Int64 // unix nanos, chat flood control

	lastSpoke atomic.Int64           // unix nanos, reported by the client while its owner speaks
	pinnedID  atomic.Pointer[string] // participant this receiver pinned (always gets their video)
	vsetMu    sync.Mutex
	lastVSet  string

	videoPaused atomic.Bool // receiver is on a very poor link: it only gets audio

	explicitLeave atomic.Bool // the user pressed "leave" (do not hand the host role back later)

	sendersMu sync.Mutex
	senders   map[string]*webrtc.RTPSender

	hintsMu    sync.RWMutex
	trackHints map[string]string

	candMu      sync.Mutex
	pendingCand []webrtc.ICECandidateInit
}

func (p *Peer) flushCandidates() {
	if p.pc.RemoteDescription() == nil {
		return
	}
	p.candMu.Lock()
	cands := p.pendingCand
	p.pendingCand = nil
	p.candMu.Unlock()
	for _, c := range cands {
		_ = p.pc.AddICECandidate(c)
	}
}

func (p *Peer) getState() PeerState {
	p.stateMu.RLock()
	defer p.stateMu.RUnlock()
	return p.state
}

func (p *Peer) setHost(v bool) {
	p.stateMu.Lock()
	p.state.IsHost = v
	p.stateMu.Unlock()
}

func (p *Peer) setSender(trackID string, s *webrtc.RTPSender) {
	p.sendersMu.Lock()
	p.senders[trackID] = s
	p.sendersMu.Unlock()
}

func (p *Peer) unsubscribeTrack(trackID string) {
	p.sendersMu.Lock()
	sender, ok := p.senders[trackID]
	if ok {
		delete(p.senders, trackID)
	}
	p.sendersMu.Unlock()
	if ok && sender != nil {
		_ = p.pc.RemoveTrack(sender)
		p.scheduleNegotiation()
	}
}

func (p *Peer) send(msgType string, payload any) {
	msg := mustMsg(msgType, "", payload)
	select {
	case p.sendCh <- msg:
	default:
		// Drop if client send buffer is full
	}
}

func mustMsg(msgType, from string, payload any) WSMessage {
	var raw json.RawMessage
	if payload != nil {
		b, _ := json.Marshal(payload)
		raw = b
	}
	return WSMessage{Type: msgType, From: from, Payload: raw}
}

func (p *Peer) setupPC() {
	p.pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c == nil {
			return
		}
		p.send("candidate", c.ToJSON())
	})

	p.pc.OnTrack(func(remoteTrack *webrtc.TrackRemote, receiver *webrtc.RTPReceiver) {
		defer recoverLog("on-track")
		kind := "audio"
		if remoteTrack.Kind() == webrtc.RTPCodecTypeVideo {
			p.hintsMu.RLock()
			hint := p.trackHints[remoteTrack.StreamID()]
			p.hintsMu.RUnlock()
			if hint == "screen" {
				kind = "screen"
			} else {
				kind = "cam"
			}
		}

		outStreamID := p.id + "-" + kind + "-" + randomID(3)
		localTrack, err := webrtc.NewTrackLocalStaticRTP(
			remoteTrack.Codec().RTPCodecCapability,
			remoteTrack.ID(),
			outStreamID,
		)
		if err != nil {
			log.Printf("failed to create local track: %v", err)
			return
		}

		pub := &PublishedTrack{
			ID:          remoteTrack.ID(),
			StreamID:    outStreamID,
			OwnerID:     p.id,
			Kind:        kind,
			RemoteSSRC:  uint32(remoteTrack.SSRC()),
			PublisherPC: p.pc,
			LocalTrack:  localTrack,
			StopPLI:     make(chan struct{}),
		}

		p.room.addPublishedTrack(pub)

		if kind != "audio" {
			go func() {
				// Periodic keyframes are only a safety net; subscribers ask for one on loss.
				ticker := time.NewTicker(20 * time.Second)
				defer ticker.Stop()
				for {
					select {
					case <-pub.StopPLI:
						return
					case <-p.closed:
						return
					case <-ticker.C:
						if p.room.peerCount() <= 1 {
							continue
						}
						pub.requestKeyframe(10 * time.Second)
					}
				}
			}()
		}

		// Zero-allocation RTP forwarding buffer
		rtpBuf := make([]byte, 1500)
		for {
			n, _, readErr := remoteTrack.Read(rtpBuf)
			if readErr != nil {
				break
			}
			// A failing subscriber (closing/slow connection) must never stop the stream for
			// everybody else, so write errors are ignored; only a read error ends forwarding.
			_, _ = localTrack.Write(rtpBuf[:n])
		}

		p.room.removePublishedTrack(pub.ID)
	})

	p.pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		switch state {
		case webrtc.PeerConnectionStateConnected:
			// Immediately request keyframes from all publishers so reconnecting peers see video instantly
			p.room.requestAllPLI()
		case webrtc.PeerConnectionStateDisconnected, webrtc.PeerConnectionStateFailed:
			go p.maybeRestartICE()
		}
	})
}

// maybeRestartICE re-negotiates with an ICE restart when the media path stayed broken
// for a few seconds (typical after the phone switched network or woke from sleep).
func (p *Peer) maybeRestartICE() {
	defer recoverLog("ice-restart")
	time.Sleep(4 * time.Second)
	select {
	case <-p.closed:
		return
	default:
	}
	st := p.pc.ConnectionState()
	if st != webrtc.PeerConnectionStateDisconnected && st != webrtc.PeerConnectionStateFailed {
		return
	}
	now := time.Now().UnixNano()
	last := p.lastRestart.Load()
	if now-last < int64(10*time.Second) || !p.lastRestart.CompareAndSwap(last, now) {
		return
	}
	p.scheduleNegotiationOpts(true)
}

func (p *Peer) scheduleNegotiation() {
	p.scheduleNegotiationOpts(false)
}

func (p *Peer) scheduleNegotiationOpts(iceRestart bool) {
	p.negMu.Lock()
	if p.negotiating || p.pc.SignalingState() != webrtc.SignalingStateStable {
		p.pendingNeg = true
		p.negMu.Unlock()
		return
	}
	p.negotiating = true
	p.pendingNeg = false

	var offerOpts *webrtc.OfferOptions
	if iceRestart {
		offerOpts = &webrtc.OfferOptions{ICERestart: true}
	}
	offer, err := p.pc.CreateOffer(offerOpts)
	if err != nil {
		p.negotiating = false
		p.negMu.Unlock()
		return
	}
	if err := p.pc.SetLocalDescription(offer); err != nil {
		p.negotiating = false
		p.negMu.Unlock()
		return
	}
	p.negGen++
	gen := p.negGen
	p.negMu.Unlock()
	p.send("offer", offer)

	// If the client never answers (offer ignored during glare, answer lost), do not stay
	// "negotiating" forever: new tracks would silently stop reaching this peer.
	time.AfterFunc(12*time.Second, func() {
		select {
		case <-p.closed:
			return
		default:
		}
		p.negMu.Lock()
		if p.negotiating && p.negGen == gen && p.pc.SignalingState() == webrtc.SignalingStateHaveLocalOffer {
			_ = p.pc.SetLocalDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeRollback})
			p.negotiating = false
			p.negMu.Unlock()
			p.scheduleNegotiation()
			return
		}
		p.negMu.Unlock()
	})
}

// swapWS installs ws as the active signalling socket (closing the previous one) and
// returns the stop channel for its writer goroutine.
func (p *Peer) swapWS(ws *websocket.Conn) chan struct{} {
	p.wsMu.Lock()
	defer p.wsMu.Unlock()
	if p.graceTimer != nil {
		p.graceTimer.Stop()
		p.graceTimer = nil
	}
	p.graceGen++ // invalidates any grace timer callback that already fired
	if p.wsStop != nil {
		close(p.wsStop)
	}
	if p.ws != nil {
		_ = p.ws.Close()
	}
	stop := make(chan struct{})
	p.ws = ws
	p.wsStop = stop
	return stop
}

func (p *Peer) attachWS(ws *websocket.Conn) {
	stop := p.swapWS(ws)
	p.runWS(ws, stop)
}

func (p *Peer) graceDuration() time.Duration {
	sec := p.room.hub.cfg.WSGraceSec
	if sec <= 0 {
		sec = 90
	}
	return time.Duration(sec) * time.Second
}

// armGrace schedules removal of the peer unless a new socket attaches first. Caller holds wsMu.
func (p *Peer) armGrace(d time.Duration) {
	p.graceGen++
	gen := p.graceGen
	if p.graceTimer != nil {
		p.graceTimer.Stop()
	}
	p.graceTimer = time.AfterFunc(d, func() { p.graceExpired(gen) })
}

func (p *Peer) graceExpired(gen uint64) {
	select {
	case <-p.closed:
		return
	default:
	}
	p.wsMu.Lock()
	if gen != p.graceGen {
		p.wsMu.Unlock()
		return
	}
	// A phone that is merely backgrounded (media still flowing) keeps its seat; a dead
	// page stops answering ICE consent checks, so its connection leaves "connected".
	if p.pc.ConnectionState() == webrtc.PeerConnectionStateConnected && time.Since(p.wsLostAt) < 15*time.Minute {
		p.armGrace(30 * time.Second)
		p.wsMu.Unlock()
		return
	}
	p.wsMu.Unlock()
	p.room.removePeer(p)
	p.close()
}

// prepareResume cleans up after a signalling drop: stale SDP/presence messages are
// discarded and a negotiation that was interrupted mid-way is rolled back and redone.
func (p *Peer) prepareResume() {
	n := len(p.sendCh)
	for i := 0; i < n; i++ {
		select {
		case m := <-p.sendCh:
			switch m.Type {
			case "offer", "answer", "peer_joined", "peer_left", "peer_state", "host_changed", "room_locked", "reaction", "quality_hint":
				continue
			}
			select {
			case p.sendCh <- m:
			default:
			}
		default:
			i = n
		}
	}

	p.negMu.Lock()
	renego := p.negotiating || p.pendingNeg
	if p.pc.SignalingState() == webrtc.SignalingStateHaveLocalOffer {
		_ = p.pc.SetLocalDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeRollback})
		renego = true
	}
	p.negotiating = false
	p.pendingNeg = false
	p.negMu.Unlock()

	// Make sure the client hears the current publisher hint again.
	p.sentHint.Store(-1)
	p.room.recomputeQuality()

	if renego {
		go p.scheduleNegotiation()
	}
}

func (p *Peer) runWS(ws *websocket.Conn, stop chan struct{}) {
	defer func() {
		_ = ws.Close()
		select {
		case <-p.closed:
			return
		default:
		}
		p.wsMu.Lock()
		if p.ws == ws {
			p.wsLostAt = time.Now()
			p.armGrace(p.graceDuration())
		}
		p.wsMu.Unlock()
	}()

	// Writer goroutine
	go func() {
		defer recoverLog("ws-writer")
		pingTicker := time.NewTicker(10 * time.Second)
		defer pingTicker.Stop()
		// App-level heartbeat: lets the client see the server is alive even while the
		// browser throttles its own timers (background tab), so it never drops a healthy call.
		hbTicker := time.NewTicker(15 * time.Second)
		defer hbTicker.Stop()
		for {
			select {
			case <-p.closed:
				return
			case <-stop:
				return
			case msg := <-p.sendCh:
				_ = ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
				if err := ws.WriteJSON(msg); err != nil {
					_ = ws.Close()
					return
				}
			case <-hbTicker.C:
				_ = ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
				if err := ws.WriteJSON(mustMsg("hb", "", struct{}{})); err != nil {
					_ = ws.Close()
					return
				}
			case <-pingTicker.C:
				_ = ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
				if err := ws.WriteMessage(websocket.PingMessage, nil); err != nil {
					_ = ws.Close()
					return
				}
			}
		}
	}()

	_ = ws.SetReadDeadline(time.Now().Add(75 * time.Second))
	ws.SetPongHandler(func(string) error {
		_ = ws.SetReadDeadline(time.Now().Add(75 * time.Second))
		return nil
	})

	winStart := time.Now()
	winCount := 0
	for {
		var msg WSMessage
		if err := ws.ReadJSON(&msg); err != nil {
			return
		}
		_ = ws.SetReadDeadline(time.Now().Add(75 * time.Second))
		if time.Since(winStart) > time.Second {
			winStart, winCount = time.Now(), 0
		}
		winCount++
		if winCount > 300 { // legit clients send a few dozen messages/s at most (ICE bursts)
			log.Printf("peer %s dropped: message flood", p.id)
			return
		}
		p.safeHandle(msg)
	}
}

func (p *Peer) safeHandle(msg WSMessage) {
	defer recoverLog("handle-" + msg.Type)
	p.handleMessage(msg)
}

func (p *Peer) handleMessage(msg WSMessage) {
	switch msg.Type {
	case "ping":
		p.send("pong", nil)

	case "leave":
		// soft=true: the page is just unloading (refresh / tab closed); the person may come
		// straight back and must then get the host role back. A real "leave" button press
		// is final.
		var body struct {
			Soft bool `json:"soft"`
		}
		_ = json.Unmarshal(msg.Payload, &body)
		if !body.Soft {
			p.explicitLeave.Store(true)
		}
		p.room.removePeer(p)
		p.close()

	case "ready":
		p.negMu.Lock()
		p.ready = true
		p.negMu.Unlock()
		p.room.subscribeExistingTracks(p)

	case "offer":
		var offer webrtc.SessionDescription
		if err := json.Unmarshal(msg.Payload, &offer); err != nil {
			return
		}
		p.negMu.Lock()
		if p.pc.SignalingState() != webrtc.SignalingStateStable {
			// Server is polite: rollback, clear negotiating flag, and reschedule downstream offer after answering
			if rbErr := p.pc.SetLocalDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeRollback}); rbErr != nil {
				log.Printf("peer %s rollback err: %v", p.id, rbErr)
			}
			p.negotiating = false
			p.pendingNeg = true
		}

		if err := p.pc.SetRemoteDescription(offer); err != nil {
			log.Printf("peer %s SetRemoteDescription(offer) err: %v", p.id, err)
			p.negMu.Unlock()
			return
		}
		p.flushCandidates()
		answer, err := p.pc.CreateAnswer(nil)
		if err != nil {
			p.negMu.Unlock()
			return
		}
		if err := p.pc.SetLocalDescription(answer); err != nil {
			p.negMu.Unlock()
			return
		}
		p.ready = true
		need := p.pendingNeg
		p.pendingNeg = false
		p.negMu.Unlock()

		p.send("answer", answer)
		p.room.subscribeExistingTracks(p)
		if need {
			p.scheduleNegotiation()
		}

	case "answer":
		var answer webrtc.SessionDescription
		if err := json.Unmarshal(msg.Payload, &answer); err != nil {
			return
		}
		p.negMu.Lock()
		if p.pc.SignalingState() != webrtc.SignalingStateHaveLocalOffer {
			// stale answer (we already rolled back / re-offered): ignore, do not clobber state
			p.negMu.Unlock()
			return
		}
		_ = p.pc.SetRemoteDescription(answer)
		p.flushCandidates()
		p.negotiating = false
		need := p.pendingNeg
		p.pendingNeg = false
		p.negMu.Unlock()
		if need {
			p.scheduleNegotiation()
		}

	case "candidate":
		var cand webrtc.ICECandidateInit
		if err := json.Unmarshal(msg.Payload, &cand); err != nil {
			return
		}
		p.candMu.Lock()
		if p.pc.RemoteDescription() == nil {
			p.pendingCand = append(p.pendingCand, cand)
			p.candMu.Unlock()
			return
		}
		p.candMu.Unlock()
		_ = p.pc.AddICECandidate(cand)

	case "track_hint":
		var hint struct {
			StreamID string `json:"streamId"`
			Kind     string `json:"kind"`
		}
		if err := json.Unmarshal(msg.Payload, &hint); err == nil && hint.StreamID != "" {
			p.hintsMu.Lock()
			p.trackHints[hint.StreamID] = hint.Kind
			p.hintsMu.Unlock()
		}

	case "state":
		var st struct {
			Muted      *bool `json:"muted"`
			CamOff     *bool `json:"camOff"`
			Sharing    *bool `json:"sharing"`
			HandRaised *bool `json:"handRaised"`
		}
		if err := json.Unmarshal(msg.Payload, &st); err != nil {
			return
		}
		p.stateMu.Lock()
		if st.Muted != nil {
			p.state.Muted = *st.Muted
		}
		if st.CamOff != nil {
			p.state.CamOff = *st.CamOff
		}
		if st.Sharing != nil {
			p.state.Sharing = *st.Sharing
		}
		if st.HandRaised != nil {
			p.state.HandRaised = *st.HandRaised
		}
		updated := p.state
		p.stateMu.Unlock()
		p.room.broadcastExcept(p.id, "peer_state", updated)

	case "chat":
		var body struct {
			Text string `json:"text"`
		}
		if err := json.Unmarshal(msg.Payload, &body); err != nil {
			return
		}
		text := strings.TrimSpace(body.Text)
		if text == "" {
			return
		}
		now := time.Now().UnixNano()
		if last := p.lastChat.Swap(now); now-last < int64(250*time.Millisecond) {
			return // flood control
		}
		if len([]rune(text)) > 2000 {
			text = string([]rune(text)[:2000])
		}
		st := p.getState()
		p.room.addChat(ChatMsg{
			ID:        randomID(4),
			PeerID:    p.id,
			Name:      st.Name,
			Text:      text,
			Timestamp: time.Now().UnixMilli(),
		})

	case "reaction":
		var body struct {
			Emoji string `json:"emoji"`
		}
		if err := json.Unmarshal(msg.Payload, &body); err != nil || body.Emoji == "" {
			return
		}
		st := p.getState()
		p.room.broadcastAll("reaction", map[string]string{
			"peerId": p.id,
			"name":   st.Name,
			"emoji":  body.Emoji,
		})

	case "pli":
		p.room.requestAllPLI()

	case "screen_resync":
		// A viewer is missing a screen share: re-run subscription, renegotiate, ask for a keyframe.
		p.room.rebalanceVideo(p)
		p.scheduleNegotiation()
		p.room.requestAllPLI()

	case "slide_start", "slide_page", "slide_stop", "slide_sync":
		p.room.handleSlideMsg(p, msg.Type, msg.Payload)

	case "speaking":
		p.lastSpoke.Store(time.Now().UnixNano())
		p.room.scheduleRebalance() // coalesced: at most one pass every 2 s

	case "video_cap":
		var body struct {
			N int `json:"n"`
		}
		if err := json.Unmarshal(msg.Payload, &body); err != nil || body.N < 0 || body.N > 20 {
			return
		}
		p.videoCap.Store(int32(body.N))
		p.room.rebalanceVideo(p)

	case "pin":
		var body struct {
			PeerID string `json:"peerId"`
		}
		if err := json.Unmarshal(msg.Payload, &body); err != nil {
			return
		}
		id := body.PeerID
		p.pinnedID.Store(&id)
		p.room.rebalanceVideo(p)
		p.room.scheduleRebalance()

	case "recv_video":
		var body struct {
			Enabled bool `json:"enabled"`
		}
		if err := json.Unmarshal(msg.Payload, &body); err != nil {
			return
		}
		p.room.setVideoPaused(p, !body.Enabled)

	case "recv_quality":
		var body struct {
			Level int `json:"level"`
		}
		if err := json.Unmarshal(msg.Payload, &body); err != nil {
			return
		}
		if body.Level < 0 {
			body.Level = 0
		}
		if body.Level > 3 {
			body.Level = 3
		}
		if p.recvLevel.Swap(int32(body.Level)) != int32(body.Level) {
			p.room.recomputeQuality()
		}

	case "host_mute", "host_kick":
		if !p.getState().IsHost {
			return
		}
		var body struct {
			TargetID string `json:"targetId"`
		}
		if err := json.Unmarshal(msg.Payload, &body); err != nil || body.TargetID == "" {
			return
		}
		p.room.mu.RLock()
		target := p.room.peers[body.TargetID]
		p.room.mu.RUnlock()
		if target == nil || target.id == p.id {
			return
		}
		if msg.Type == "host_mute" {
			target.send("force_mute", map[string]string{"by": p.getState().Name})
		} else {
			target.send("kicked", map[string]string{"by": p.getState().Name})
			go func() {
				time.Sleep(150 * time.Millisecond)
				target.close()
			}()
		}

	case "host_lock":
		if !p.getState().IsHost {
			return
		}
		var body struct {
			Locked bool `json:"locked"`
		}
		if err := json.Unmarshal(msg.Payload, &body); err != nil {
			return
		}
		p.room.mu.Lock()
		p.room.locked = body.Locked
		p.room.mu.Unlock()
		p.room.broadcastAll("room_locked", map[string]bool{"locked": body.Locked})
	}
}

func (p *Peer) close() {
	p.closeOnce.Do(func() {
		if p.closed != nil {
			close(p.closed)
		}
		p.wsMu.Lock()
		if p.graceTimer != nil {
			p.graceTimer.Stop()
			p.graceTimer = nil
		}
		if p.wsStop != nil {
			close(p.wsStop)
			p.wsStop = nil
		}
		if p.ws != nil {
			_ = p.ws.Close()
		}
		p.wsMu.Unlock()
		_ = p.pc.Close()
	})
}

// sameOrigin only lets pages served by this very host open the signalling socket,
// which blocks cross-site WebSocket hijacking. Non-browser clients send no Origin.
func sameOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	return strings.EqualFold(u.Host, r.Host)
}
