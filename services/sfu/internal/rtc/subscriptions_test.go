package rtc

import (
	"io"
	"log/slog"
	"maps"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

type screenSource struct {
	*slotClient
	name                       string
	mic, camera, screen, sound *webrtc.TrackLocalStaticRTP
	videoSender, audioSender   *webrtc.RTPSender
	pli                        atomic.Int32
}

func (s *screenSource) add(t *testing.T, id string, video bool) (*webrtc.TrackLocalStaticRTP, *webrtc.RTPSender) {
	t.Helper()
	codec := webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}
	if video {
		codec = webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000}
	}
	track, err := webrtc.NewTrackLocalStaticRTP(codec, s.name+"-"+id, "source")
	if err != nil {
		t.Fatal(err)
	}
	tr, err := s.pub.AddTransceiverFromTrack(track, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendonly})
	if err != nil {
		t.Fatal(err)
	}
	return track, tr.Sender()
}

func (s *screenSource) share(t *testing.T, suffix string) {
	t.Helper()
	for _, sender := range []*webrtc.RTPSender{s.videoSender, s.audioSender} {
		if sender != nil {
			if err := s.pub.RemoveTrack(sender); err != nil {
				t.Fatal(err)
			}
		}
	}
	s.screen, s.videoSender = s.add(t, suffix+"-screen", true)
	s.sound, s.audioSender = s.add(t, suffix+"-sound", false)
	go func(sender *webrtc.RTPSender) {
		for {
			packets, _, err := sender.ReadRTCP()
			if err != nil {
				return
			}
			for _, packet := range packets {
				if _, ok := packet.(*rtcp.PictureLossIndication); ok {
					s.pli.Add(1)
				}
			}
		}
	}(s.videoSender)
	cam, mic, screen, sound := s.camera.ID(), s.mic.ID(), s.screen.ID(), s.sound.ID()
	s.publish(t, PublishedSlots{Camera: &cam, Microphone: &mic, Screen: &screen, ScreenAudio: &sound})
	slotWait(t, func() bool { return s.pub.ConnectionState() == webrtc.PeerConnectionStateConnected })
}

func (s *screenSource) tracks() []*webrtc.TrackLocalStaticRTP {
	return []*webrtc.TrackLocalStaticRTP{s.camera, s.mic, s.screen, s.sound}
}

func (c *slotClient) received() map[string]int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return maps.Clone(c.bytes)
}

// Two real Pion publishers, two real receivers. No mock RTP writer or decoder:
// assert on received RTP bytes rather than the sender's intent to deliver.
func TestScreenSubscriptionsDeliverOnlySelectedRTP(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	engine, err := NewEngine(logger, EngineConfig{UDPPort: 0})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = engine.Close() })
	manager, room := NewManager(logger, engine), uuid.New()
	publish := func(name string) *screenSource {
		source := &screenSource{slotClient: newSlotClient(t, manager, room), name: name}
		source.camera, _ = source.add(t, "camera", true)
		source.mic, _ = source.add(t, "voice", false)
		source.share(t, "first")
		return source
	}
	legacy := newSlotClient(t, manager, room)
	a := publish("a")
	var sequence uint16
	write := func(sources ...*screenSource) {
		sequence++
		for _, source := range sources {
			for _, track := range source.tracks() {
				packet := &rtp.Packet{
					Header:  rtp.Header{Version: 2, SequenceNumber: sequence, Timestamp: uint32(sequence) * 3000, Marker: true},
					Payload: []byte{0x10, 0x00, 0x01},
				}
				if err := track.WriteRTP(packet); err != nil {
					t.Fatal(err)
				}
			}
		}
	}
	slotWait(t, func() bool {
		write(a)
		return len(legacy.received()) == 4
	})
	viewer := newSlotClientWithOptions(t, manager, room, JoinOptions{ManualScreens: true})
	b := publish("b")
	for _, source := range []*screenSource{a, b} {
		select {
		case state := <-viewer.metadata:
			if state.SessionID != source.peer.sessionID || state.Slots.Screen == nil || *state.Slots.Screen != source.screen.ID() {
				t.Fatalf("manual viewer lost the stream directory: %+v", state)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("manual viewer did not receive track.slots")
		}
	}

	phase := func(name string, watchA, watchB bool) {
		t.Helper()
		// Let previously enqueued datagrams drain before starting a new sample.
		time.Sleep(80 * time.Millisecond)
		before, original := viewer.received(), legacy.received()
		expected := map[string]bool{}
		for source, watch := range map[*screenSource]bool{a: watchA, b: watchB} {
			expected[source.mic.ID()], expected[source.camera.ID()] = true, true
			expected[source.screen.ID()], expected[source.sound.ID()] = watch, watch
		}
		var count int
		slotWait(t, func() bool {
			write(a, b)
			count++
			manual, all := viewer.received(), legacy.received()
			for id, selected := range expected {
				if all[id] <= original[id] || (selected && manual[id] <= before[id]) {
					return false
				}
			}
			return count >= 10
		})
		time.Sleep(30 * time.Millisecond)
		after := viewer.received()
		for id, selected := range expected {
			if got := after[id] - before[id]; (got > 0) != selected {
				t.Fatalf("%s: wrong RTP delivery for %s: %d bytes, want forwarded=%t", name, id, got, selected)
			}
		}
		delta := func(track *webrtc.TrackLocalStaticRTP) int { return after[track.ID()] - before[track.ID()] }
		t.Logf("%s RTP bytes video/audio: A=%d/%d B=%d/%d", name, delta(a.screen), delta(a.sound), delta(b.screen), delta(b.sound))
	}
	phase("manual join", false, false)
	pliBefore := a.pli.Load()
	viewer.peer.SetScreenSubscriptions(false, []uuid.UUID{a.peer.sessionID})
	phase("one", true, false)
	slotWait(t, func() bool { return a.pli.Load() > pliBefore })
	viewer.peer.SetScreenSubscriptions(true, nil)
	phase("all", true, true)
	viewer.peer.SetScreenSubscriptions(false, []uuid.UUID{b.peer.sessionID})
	phase("B only", false, true)
	a.share(t, "restarted")
	phase("A replaced both slots", false, true)
	viewer.peer.SetScreenSubscriptions(false, []uuid.UUID{a.peer.sessionID})
	phase("resumed A", true, false)
	viewer.peer.SetScreenSubscriptions(false, nil)
	phase("voice and cameras", false, false)
}
