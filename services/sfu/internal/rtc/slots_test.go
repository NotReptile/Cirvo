package rtc

import (
	"io"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

type slotEnvelope struct {
	event   string
	payload any
}

type slotSignal chan slotEnvelope

func TestScreenTrackKeyframePolicyUsesPublisherSlot(t *testing.T) {
	owner, other := uuid.New(), uuid.New()
	screen, camera := "desktop", "webcam"
	room := &Room{slotStates: map[uuid.UUID]slotState{
		owner: {Slots: PublishedSlots{Screen: &screen, Camera: &camera}},
	}}
	if !room.isScreenTrack(owner, screen) || room.isScreenTrack(owner, camera) || room.isScreenTrack(other, screen) {
		t.Fatal("only the owner's negotiated desktop should use on-demand keyframes")
	}
}

// Deliver trickle ICE ahead of the first SDP, as can happen on a fast LAN.
func signalCandidatesFirst(sdp string, send func(ICEPayload)) string {
	var description strings.Builder
	for _, line := range strings.Split(sdp, "\r\n") {
		if candidate, ok := strings.CutPrefix(line, "a=candidate:"); ok {
			send(ICEPayload{Candidate: &webrtc.ICECandidateInit{Candidate: "candidate:" + candidate}})
		} else if line != "" && line != "a=end-of-candidates" {
			description.WriteString(line + "\r\n")
		}
	}
	return description.String()
}

func (s slotSignal) Send(event string, payload any) error {
	s <- slotEnvelope{event, payload}
	return nil
}
func (s slotSignal) Close(string) {}

type slotClient struct {
	pub, sub *webrtc.PeerConnection
	peer     *Peer
	metadata chan slotState
	packets  map[string]int
	bytes    map[string]int
	types    map[string]string
	mu       sync.Mutex
}

func newSlotClient(t *testing.T, manager *Manager, room uuid.UUID) *slotClient {
	t.Helper()
	return newSlotClientWithOptions(t, manager, room, JoinOptions{})
}

func newSlotClientWithOptions(t *testing.T, manager *Manager, room uuid.UUID, options JoinOptions) *slotClient {
	t.Helper()
	pub, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pub.Close() })
	sub, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sub.Close() })
	signal := make(slotSignal, 128)
	peer, err := manager.JoinWithOptions(room, uuid.New(), uuid.New(), signal, options)
	if err != nil {
		t.Fatal(err)
	}
	peer.SetMembershipID(uuid.New())
	peer.ApplyVoicePolicy(VoicePolicy{})
	t.Cleanup(func() { peer.Close("test complete") })
	c := &slotClient{pub: pub, sub: sub, peer: peer, metadata: make(chan slotState, 32), packets: map[string]int{}, bytes: map[string]int{}, types: map[string]string{}}
	sub.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		for {
			packet, _, err := track.ReadRTP()
			if err != nil {
				return
			}
			c.mu.Lock()
			c.packets[track.ID()]++
			c.bytes[track.ID()] += packet.MarshalSize()
			c.types[track.ID()] = track.Kind().String()
			c.mu.Unlock()
		}
	})
	stop := make(chan struct{})
	t.Cleanup(func() { close(stop) })
	go func() {
		queued := map[*webrtc.PeerConnection][]webrtc.ICECandidateInit{}
		setRemote := func(pc *webrtc.PeerConnection, description webrtc.SessionDescription) error {
			if err := pc.SetRemoteDescription(description); err != nil {
				return err
			}
			for _, candidate := range queued[pc] {
				_ = pc.AddICECandidate(candidate)
			}
			delete(queued, pc)
			return nil
		}
		for {
			select {
			case <-stop:
				return
			case frame := <-signal:
				switch frame.event {
				case "track.slots":
					c.metadata <- frame.payload.(slotState)
				case "pub.answer":
					_ = setRemote(pub, webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: frame.payload.(SDPPayload).SDP})
				case "sub.offer":
					if setRemote(sub, webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: frame.payload.(SDPPayload).SDP}) != nil {
						continue
					}
					answer, err := sub.CreateAnswer(nil)
					if err != nil {
						continue
					}
					complete := webrtc.GatheringCompletePromise(sub)
					if sub.SetLocalDescription(answer) == nil {
						<-complete
						peer.HandleSubAnswer(SDPPayload{Type: "answer", SDP: signalCandidatesFirst(sub.LocalDescription().SDP, peer.HandleSubICE)})
					}
				case "pub.ice", "sub.ice":
					candidate := frame.payload.(ICEPayload).Candidate
					if candidate == nil {
						continue
					}
					pc := pub
					if frame.event == "sub.ice" {
						pc = sub
					}
					if pc.RemoteDescription() == nil {
						queued[pc] = append(queued[pc], *candidate)
					} else {
						_ = pc.AddICECandidate(*candidate)
					}
				}
			}
		}
	}()
	return c
}

func (c *slotClient) publish(t *testing.T, slots PublishedSlots) {
	t.Helper()
	offer, err := c.pub.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	complete := webrtc.GatheringCompletePromise(c.pub)
	if err := c.pub.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	<-complete
	c.peer.HandlePubOffer(SDPPayload{Type: "offer", SDP: signalCandidatesFirst(c.pub.LocalDescription().SDP, c.peer.HandlePubICE), Slots: &slots})
	slotWait(t, func() bool { return c.pub.SignalingState() == webrtc.SignalingStateStable })
}

func slotWait(t *testing.T, condition func() bool) {
	t.Helper()
	until := time.Now().Add(5 * time.Second)
	for !condition() {
		if time.Now().After(until) {
			t.Fatal("SFU media state did not converge")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestIndependentMediaSlotsReachLateSFUSubscriber(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	engine, err := NewEngine(logger, EngineConfig{UDPPort: 0})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = engine.Close() })
	manager := NewManager(logger, engine)
	roomID := uuid.New()
	publisher := newSlotClient(t, manager, roomID)
	var tracks []*webrtc.TrackLocalStaticRTP
	add := func(id string, capability webrtc.RTPCodecCapability) (*webrtc.TrackLocalStaticRTP, *webrtc.RTPSender) {
		track, err := webrtc.NewTrackLocalStaticRTP(capability, id, "source")
		if err != nil {
			t.Fatal(err)
		}
		sender, err := publisher.pub.AddTrack(track)
		if err != nil {
			t.Fatal(err)
		}
		tracks = append(tracks, track)
		return track, sender
	}
	cameraID, screenID, screenAudioID, micID := "camera-video", "screen-video", "screen-audio", "voice-audio"
	video := webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000}
	audio := webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}
	_, camera := add(cameraID, video)
	_, screen := add(screenID, video)
	_, screenAudio := add(screenAudioID, audio)
	add(micID, audio)
	publisher.publish(t, PublishedSlots{Camera: &cameraID, Screen: &screenID, ScreenAudio: &screenAudioID, Microphone: &micID})
	slotWait(t, func() bool { return publisher.pub.ConnectionState() == webrtc.PeerConnectionStateConnected })
	var sequence uint16
	write := func() {
		sequence++
		for _, track := range tracks {
			_ = track.WriteRTP(&rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: sequence, Timestamp: uint32(sequence) * 3000, Marker: true}, Payload: []byte{0x10, 0x00, 0x01}})
		}
	}
	slotWait(t, func() bool {
		write()
		publisher.peer.room.mu.Lock()
		defer publisher.peer.room.mu.Unlock()
		return len(publisher.peer.room.tracks) == 4
	})
	viewer := newSlotClient(t, manager, roomID)
	verify := func(camera, screen, screenAudio *string) {
		t.Helper()
		select {
		case state := <-viewer.metadata:
			if state.SessionID != publisher.peer.sessionID || state.MembershipID != publisher.peer.membershipID ||
				!sameSlot(state.Slots.Camera, camera) || !sameSlot(state.Slots.Screen, screen) ||
				!sameSlot(state.Slots.ScreenAudio, screenAudio) || !sameSlot(state.Slots.Microphone, &micID) {
				t.Fatalf("incorrect slot snapshot: %+v", state)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("missing slot snapshot")
		}
	}
	verify(&cameraID, &screenID, &screenAudioID)
	slotWait(t, func() bool {
		write()
		viewer.mu.Lock()
		defer viewer.mu.Unlock()
		return viewer.types[cameraID] == "video" && viewer.types[screenID] == "video" &&
			viewer.types[micID] == "audio" && viewer.types[screenAudioID] == "audio"
	})
	verifyAudioGate := func(blocked bool) {
		t.Helper()
		count := func(id string) int {
			viewer.mu.Lock()
			defer viewer.mu.Unlock()
			return viewer.packets[id]
		}
		// Let in-flight packets drain before sampling the current policy.
		time.Sleep(100 * time.Millisecond)
		mic, screenAudio, video := count(micID), count(screenAudioID), count(screenID)
		slotWait(t, func() bool {
			write()
			return count(screenID) >= video+8
		})
		if blocked {
			if count(micID) != mic || count(screenAudioID) != screenAudio {
				t.Fatal("blocked audio reached viewer")
			}
		} else if count(micID) == mic || count(screenAudioID) == screenAudio {
			t.Fatal("unrestricted audio did not resume")
		}
	}
	publisher.peer.ApplyVoicePolicy(VoicePolicy{Muted: true, Revision: 1})
	publisher.peer.ApplyVoicePolicy(VoicePolicy{Revision: 0})
	verifyAudioGate(true)
	publisher.peer.ApplyVoicePolicy(VoicePolicy{Revision: 2})
	verifyAudioGate(false)
	viewer.peer.ApplyVoicePolicy(VoicePolicy{Deafened: true, Revision: 1})
	verifyAudioGate(true)
	viewer.peer.ApplyVoicePolicy(VoicePolicy{Revision: 2})
	verifyAudioGate(false)
	if err := publisher.pub.RemoveTrack(camera); err != nil {
		t.Fatal(err)
	}
	publisher.publish(t, PublishedSlots{Screen: &screenID, ScreenAudio: &screenAudioID, Microphone: &micID})
	verify(nil, &screenID, &screenAudioID)
	viewer.mu.Lock()
	screenPackets := viewer.packets[screenID]
	viewer.mu.Unlock()
	slotWait(t, func() bool {
		write()
		viewer.mu.Lock()
		defer viewer.mu.Unlock()
		return viewer.packets[screenID] > screenPackets
	})
	replacement := "camera-restarted"
	add(replacement, video)
	for _, sender := range []*webrtc.RTPSender{screen, screenAudio} {
		if err := publisher.pub.RemoveTrack(sender); err != nil {
			t.Fatal(err)
		}
	}
	publisher.publish(t, PublishedSlots{Camera: &replacement, Microphone: &micID})
	verify(&replacement, nil, nil)
	slotWait(t, func() bool {
		write()
		viewer.mu.Lock()
		defer viewer.mu.Unlock()
		return viewer.types[replacement] == "video"
	})
	publisher.peer.room.mu.Lock()
	defer publisher.peer.room.mu.Unlock()
	if len(publisher.peer.room.tracks) != 2 {
		t.Fatal("stopped video or screen audio was retained by SFU")
	}
}

func sameSlot(actual, expected *string) bool {
	if actual == nil || expected == nil {
		return actual == expected
	}
	return *actual == *expected
}
