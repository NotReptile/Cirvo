package rtc

import (
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

type sequenceSink struct {
	webrtc.TrackLocalWriter
	numbers []uint16
}

func (s *sequenceSink) WriteRTP(h *rtp.Header, data []byte) (int, error) {
	s.numbers = append(s.numbers, h.SequenceNumber)
	return h.MarshalSize() + len(data), nil
}

func TestScreenDeliveryDoesNotLeakHeadersOrReplaySkippedPackets(t *testing.T) {
	source := &publishedTrack{owner: uuid.New()}
	source.screen.Store(true)
	one, two := &sequenceSink{}, &sequenceSink{}
	manual := &deliveryWriter{TrackLocalWriter: one, source: source, peer: &Peer{}}
	legacy := &deliveryWriter{TrackLocalWriter: two, source: source, peer: &Peer{}}
	deliver := func(seq uint16) {
		t.Helper()
		h := rtp.Header{Version: 2, SequenceNumber: seq, Timestamp: uint32(seq) * 3000}
		for _, writer := range []*deliveryWriter{manual, legacy} {
			if _, err := writer.WriteRTP(&h, nil); err != nil {
				t.Fatal(err)
			}
			if h.SequenceNumber != seq || h.Timestamp != uint32(seq)*3000 {
				t.Fatal("rewriting one recipient changed a shared header")
			}
		}
	}
	deliver(65534)
	manual.peer.screens.Store(&screenSelection{})
	deliver(65532)
	manual.peer.screens.Store(nil)
	deliver(65533)
	manual.peer.screens.Store(&screenSelection{})
	deliver(65535)
	deliver(0)
	deliver(1)
	manual.peer.screens.Store(nil)
	deliver(2)
	deliver(1) // delayed retransmission from the hidden interval
	deliver(4) // ordinary loss/reordering must remain visible for NACK
	deliver(3)
	deliver(5)
	if !slices.Equal(one.numbers, []uint16{65534, 65535, 1, 0, 2}) ||
		!slices.Equal(two.numbers, []uint16{65534, 65532, 65533, 65535, 0, 1, 2, 1, 4, 3, 5}) {
		t.Fatalf("unexpected sequence space: manual %v, legacy %v", one.numbers, two.numbers)
	}

	// A paused high-rate share can cross the complete 16-bit sequence space.
	for i := 6; i <= 70000; i++ {
		if _, ok := manual.seq.translate(uint16(i), false); ok {
			t.Fatal("paused packet escaped")
		}
	}
	if got, ok := manual.seq.translate(70001%65536, true); !ok || got != 3 {
		t.Fatalf("long resume: got %d, forwarded %t", got, ok)
	}
}

func TestDeliveryRespectsVoicePolicyAndUnknownSlots(t *testing.T) {
	sink := &sequenceSink{}
	peer := &Peer{}
	peer.screens.Store(&screenSelection{})
	source := &publishedTrack{owner: uuid.New()}
	writer := &deliveryWriter{TrackLocalWriter: sink, peer: peer, source: source, audio: true}
	write := func(sequence uint16, expected int) {
		t.Helper()
		data, err := (&rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: sequence}}).Marshal()
		if err != nil {
			t.Fatal(err)
		}
		if n, err := writer.Write(data); err != nil || n != len(data) || len(sink.numbers) != expected {
			t.Fatalf("packet %d: n=%d err=%v delivered=%d", sequence, n, err, len(sink.numbers))
		}
	}
	write(1, 0) // initial moderation policy is not loaded
	peer.ApplyVoicePolicy(VoicePolicy{})
	write(2, 1) // no slots: microphone or music
	source.screen.Store(true)
	write(3, 1)
	peer.screens.Store(&screenSelection{sessions: map[uuid.UUID]struct{}{source.owner: {}}})
	write(4, 2)
	peer.ApplyVoicePolicy(VoicePolicy{Deafened: true, Revision: 1})
	write(5, 2)
	source.screen.Store(false)
	write(6, 2)
	peer.ApplyVoicePolicy(VoicePolicy{Revision: 2})
	write(7, 3)
}

func TestScreenSelectionRechecksCurrentPeerAndCoalescesResumePLI(t *testing.T) {
	track, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8}, "desktop", "test")
	if err != nil {
		t.Fatal(err)
	}
	var sent atomic.Int32
	source := &publishedTrack{owner: uuid.New(), local: track,
		keyframe: newKeyframeRequester(80*time.Millisecond, func() error { sent.Add(1); return nil })}
	source.screen.Store(true)
	peer := &Peer{sessionID: uuid.New()}
	peer.room = &Room{peers: map[uuid.UUID]*Peer{peer.sessionID: peer},
		tracks: map[string]*publishedTrack{trackKey(source.owner, track.ID()): source}}
	peer.screens.Store(&screenSelection{})
	ids := []uuid.UUID{source.owner}
	if !peer.SetScreenSubscriptions(false, ids) || !peer.receives(source) || sent.Load() != 1 {
		t.Fatal("first subscription did not request a keyframe")
	}
	for range 10 {
		peer.SetScreenSubscriptions(false, ids)
	}
	source.keyframe.mu.Lock()
	queued := source.keyframe.resumeQueued
	source.keyframe.mu.Unlock()
	if queued {
		t.Fatal("unchanged snapshots queued redundant PLIs")
	}
	for range 10 {
		peer.SetScreenSubscriptions(false, nil)
		peer.SetScreenSubscriptions(true, nil)
	}
	slotWait(t, func() bool { return sent.Load() >= 2 })
	if sent.Load() != 2 {
		t.Fatalf("resume requests sent %d PLIs", sent.Load())
	}
	replacement := &Peer{sessionID: peer.sessionID, room: peer.room}
	replacement.screens.Store(&screenSelection{})
	peer.room.mu.Lock()
	peer.room.peers[peer.sessionID] = replacement
	peer.room.mu.Unlock()
	if peer.SetScreenSubscriptions(true, nil) || replacement.receives(source) {
		t.Fatal("a stale socket changed its replacement")
	}
}

func TestScreenSlotsAreKindSpecific(t *testing.T) {
	video, _ := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8}, "video", "test")
	audio, _ := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus}, "audio", "test")
	videoID, audioID := video.ID(), audio.ID()
	for _, s := range []PublishedSlots{{}, {Camera: &videoID, Microphone: &audioID}, {Screen: &audioID, ScreenAudio: &videoID}} {
		if s.isScreen(video) || s.isScreen(audio) {
			t.Fatalf("a camera or microphone matched a missing or mismatched slot: %+v", s)
		}
	}
}

func TestScreenSelectionFollowsSlotReassignment(t *testing.T) {
	video, _ := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8}, "video", "test")
	audio, _ := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus}, "audio", "test")
	videoID, audioID := video.ID(), audio.ID()
	owner := &Peer{sessionID: uuid.New()}
	viewer := &Peer{sessionID: uuid.New(), signal: &fakeSignaler{}}
	viewer.screens.Store(&screenSelection{})
	v := &publishedTrack{owner: owner.sessionID, local: video, remote: &webrtc.TrackRemote{}}
	a := &publishedTrack{owner: owner.sessionID, local: audio, remote: &webrtc.TrackRemote{}}
	room := &Room{
		peers:  map[uuid.UUID]*Peer{owner.sessionID: owner, viewer.sessionID: viewer},
		tracks: map[string]*publishedTrack{trackKey(owner.sessionID, videoID): v, trackKey(owner.sessionID, audioID): a},
	}
	room.updateSlots(owner, PublishedSlots{Screen: &videoID, ScreenAudio: &audioID})
	if viewer.receives(v) || viewer.receives(a) {
		t.Fatal("late slot metadata did not apply to existing forwards")
	}
	room.updateSlots(owner, PublishedSlots{Camera: &videoID, Microphone: &audioID})
	if !viewer.receives(v) || !viewer.receives(a) {
		t.Fatal("a stale screen restriction muted a camera or microphone")
	}
}
