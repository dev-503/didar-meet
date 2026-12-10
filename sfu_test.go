package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

type testClient struct {
	id         string
	ws         *websocket.Conn
	pc         *webrtc.PeerConnection
	wsMu       sync.Mutex
	makingOff  atomic.Bool
	candMu     sync.Mutex
	pendingC   []webrtc.ICECandidateInit
	audioTrack *webrtc.TrackLocalStaticSample
	videoTrack *webrtc.TrackLocalStaticSample

	rxMu        sync.Mutex
	audioPkts   map[string]*atomic.Int64 // remote trackID -> packet count
	videoPkts   map[string]*atomic.Int64
	joinedCh    chan struct{}
	resumedCh   chan struct{}
	errCodeCh   chan string
	stopMediaCh chan struct{}
}

func newTestClient(t *testing.T, wsURL, room, id string, resume bool) *testClient {
	t.Helper()
	u := fmt.Sprintf("%s?room=%s&name=user-%s&id=%s", wsURL, room, id, id)
	if resume {
		u += "&resume=1"
	}
	ws, _, err := websocket.DefaultDialer.Dial(u, nil)
	if err != nil {
		t.Fatalf("ws dial failed for %s: %v", id, err)
	}

	c := &testClient{
		id:          id,
		ws:          ws,
		audioPkts:   make(map[string]*atomic.Int64),
		videoPkts:   make(map[string]*atomic.Int64),
		joinedCh:    make(chan struct{}, 1),
		resumedCh:   make(chan struct{}, 1),
		errCodeCh:   make(chan string, 4),
		stopMediaCh: make(chan struct{}),
	}

	if !resume {
		pc, err := webrtc.NewPeerConnection(webrtc.Configuration{
			BundlePolicy:  webrtc.BundlePolicyMaxBundle,
			RTCPMuxPolicy: webrtc.RTCPMuxPolicyRequire,
		})
		if err != nil {
			t.Fatalf("NewPeerConnection failed for %s: %v", id, err)
		}
		c.pc = pc

		c.audioTrack, err = webrtc.NewTrackLocalStaticSample(
			webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus}, "audio-"+id, "stream-a-"+id,
		)
		if err != nil {
			t.Fatalf("audio track err: %v", err)
		}
		c.videoTrack, err = webrtc.NewTrackLocalStaticSample(
			webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8}, "video-"+id, "stream-v-"+id,
		)
		if err != nil {
			t.Fatalf("video track err: %v", err)
		}

		c.sendWS("track_hint", map[string]string{"streamId": "stream-v-" + id, "kind": "cam"})
		if _, err := pc.AddTrack(c.audioTrack); err != nil {
			t.Fatalf("add audio track err: %v", err)
		}
		if _, err := pc.AddTrack(c.videoTrack); err != nil {
			t.Fatalf("add video track err: %v", err)
		}

		pc.OnICECandidate(func(cand *webrtc.ICECandidate) {
			if cand != nil {
				c.sendWS("candidate", cand.ToJSON())
			}
		})

		pc.OnTrack(func(remote *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
			counter := &atomic.Int64{}
			c.rxMu.Lock()
			if remote.Kind() == webrtc.RTPCodecTypeAudio {
				c.audioPkts[remote.ID()] = counter
			} else {
				c.videoPkts[remote.ID()] = counter
			}
			c.rxMu.Unlock()

			buf := make([]byte, 1500)
			for {
				if _, _, err := remote.Read(buf); err != nil {
					return
				}
				counter.Add(1)
			}
		})
	}

	go c.readLoop()
	return c
}

func (c *testClient) sendWS(msgType string, payload any) {
	c.wsMu.Lock()
	defer c.wsMu.Unlock()
	_ = c.ws.WriteJSON(mustMsg(msgType, "", payload))
}

func (c *testClient) startPublishing() {
	c.makingOff.Store(true)
	offer, err := c.pc.CreateOffer(nil)
	if err == nil {
		if err := c.pc.SetLocalDescription(offer); err == nil {
			c.sendWS("offer", offer)
		}
	}
	c.makingOff.Store(false)

	go func() {
		aTick := time.NewTicker(20 * time.Millisecond)
		vTick := time.NewTicker(33 * time.Millisecond)
		defer aTick.Stop()
		defer vTick.Stop()
		opusSilence := []byte{0xF8, 0xFF, 0xFE}
		vp8KeyFrame := []byte{0x10, 0x00, 0x00, 0x9D, 0x01, 0x2A, 0x80, 0x02, 0xE0, 0x01}
		for {
			select {
			case <-c.stopMediaCh:
				return
			case <-aTick.C:
				_ = c.audioTrack.WriteSample(media.Sample{Data: opusSilence, Duration: 20 * time.Millisecond})
			case <-vTick.C:
				_ = c.videoTrack.WriteSample(media.Sample{Data: vp8KeyFrame, Duration: 33 * time.Millisecond})
			}
		}
	}()
}

func (c *testClient) flushCands() {
	if c.pc == nil || c.pc.RemoteDescription() == nil {
		return
	}
	c.candMu.Lock()
	cands := c.pendingC
	c.pendingC = nil
	c.candMu.Unlock()
	for _, cand := range cands {
		_ = c.pc.AddICECandidate(cand)
	}
}

func (c *testClient) readLoop() {
	for {
		var msg WSMessage
		if err := c.ws.ReadJSON(&msg); err != nil {
			return
		}
		switch msg.Type {
		case "joined":
			select {
			case c.joinedCh <- struct{}{}:
			default:
			}
		case "resumed":
			select {
			case c.resumedCh <- struct{}{}:
			default:
			}
		case "error":
			var body struct {
				Code string `json:"code"`
			}
			_ = json.Unmarshal(msg.Payload, &body)
			select {
			case c.errCodeCh <- body.Code:
			default:
			}
		case "offer":
			if c.pc == nil {
				continue
			}
			if c.makingOff.Load() || c.pc.SignalingState() != webrtc.SignalingStateStable {
				fmt.Printf("[%s] IGNORED server offer (making=%v state=%v)\n", c.id, c.makingOff.Load(), c.pc.SignalingState())
				continue
			}
			var offer webrtc.SessionDescription
			if json.Unmarshal(msg.Payload, &offer) == nil {
				if err := c.pc.SetRemoteDescription(offer); err != nil {
					fmt.Printf("[%s] SetRemoteDescription(offer) err: %v\n", c.id, err)
				} else {
					c.flushCands()
					if ans, err := c.pc.CreateAnswer(nil); err != nil {
						fmt.Printf("[%s] CreateAnswer err: %v\n", c.id, err)
					} else if err := c.pc.SetLocalDescription(ans); err != nil {
						fmt.Printf("[%s] SetLocalDescription(ans) err: %v\n", c.id, err)
					} else {
						c.sendWS("answer", ans)
					}
				}
			}
		case "answer":
			if c.pc == nil {
				continue
			}
			var ans webrtc.SessionDescription
			if json.Unmarshal(msg.Payload, &ans) == nil {
				if err := c.pc.SetRemoteDescription(ans); err != nil {
					fmt.Printf("[%s] SetRemoteDescription(answer) err: %v\n", c.id, err)
				}
				c.flushCands()
			}
		case "candidate":
			if c.pc == nil {
				continue
			}
			var cand webrtc.ICECandidateInit
			if json.Unmarshal(msg.Payload, &cand) == nil {
				c.candMu.Lock()
				if c.pc.RemoteDescription() == nil {
					c.pendingC = append(c.pendingC, cand)
					c.candMu.Unlock()
					continue
				}
				c.candMu.Unlock()
				_ = c.pc.AddICECandidate(cand)
			}
		}
	}
}

func (c *testClient) counts() (audioStreams, videoStreams int) {
	c.rxMu.Lock()
	defer c.rxMu.Unlock()
	for _, cnt := range c.audioPkts {
		if cnt.Load() > 0 {
			audioStreams++
		}
	}
	for _, cnt := range c.videoPkts {
		if cnt.Load() > 0 {
			videoStreams++
		}
	}
	return
}

func (c *testClient) close() {
	select {
	case <-c.stopMediaCh:
	default:
		close(c.stopMediaCh)
	}
	if c.pc != nil {
		_ = c.pc.Close()
	}
	_ = c.ws.Close()
}

func TestTenUsersAudioVideoSFU(t *testing.T) {
	cfg := Config{
		Port:     "0",
		MaxPeers: 10,
		UDPMin:   51000,
		UDPMax:   51200,
	}
	hub, err := NewHub(cfg)
	if err != nil {
		t.Fatalf("NewHub failed: %v", err)
	}

	srv := httptest.NewServer(http.HandlerFunc(hub.ServeWS))
	defer srv.Close()
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http")

	const nPeers = 10
	clients := make([]*testClient, nPeers)
	for i := 0; i < nPeers; i++ {
		id := fmt.Sprintf("p%02d", i+1)
		c := newTestClient(t, wsURL, "test-10", id, false)
		clients[i] = c
		defer c.close()

		select {
		case <-c.joinedCh:
		case <-time.After(3 * time.Second):
			t.Fatalf("peer %s timed out waiting for joined", id)
		}
		c.startPublishing()
	}

	// Verify 11th peer is rejected with room_full
	extra := newTestClient(t, wsURL, "test-10", "p11", false)
	defer extra.close()
	select {
	case code := <-extra.errCodeCh:
		if code != "room_full" {
			t.Fatalf("expected room_full for 11th peer, got %q", code)
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("expected error for 11th peer")
	}

	// Wait up to 15s for all 10 peers to receive 9 audio + 9 video streams each
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		allOK := true
		for _, c := range clients {
			a, v := c.counts()
			if a < nPeers-1 || v < nPeers-1 {
				allOK = false
				break
			}
		}
		if allOK {
			break
		}
		time.Sleep(250 * time.Millisecond)
	}

	for _, c := range clients {
		a, v := c.counts()
		t.Logf("peer %s received audio=%d/%d video=%d/%d", c.id, a, nPeers-1, v, nPeers-1)
		if a < nPeers-1 || v < nPeers-1 {
			t.Errorf("peer %s incomplete media: audio=%d video=%d (want %d each)", c.id, a, v, nPeers-1)
		}
	}
}
