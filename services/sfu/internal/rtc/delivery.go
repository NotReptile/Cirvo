package rtc

import (
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

// Keep the transceiver and its track ID even while forwarding is paused.
// Pion binds a different writer for each recipient, so withheld packets do
// not enter that recipient's NACK cache, transport counters or SRTP stream.
type deliveryTrack struct {
	webrtc.TrackLocal
	peer   *Peer
	source *publishedTrack
}

func (t *deliveryTrack) Bind(ctx webrtc.TrackLocalContext) (webrtc.RTPCodecParameters, error) {
	return t.TrackLocal.Bind(deliveryContext{ctx, t})
}

type deliveryContext struct {
	webrtc.TrackLocalContext
	track *deliveryTrack
}

func (c deliveryContext) WriteStream() webrtc.TrackLocalWriter {
	return &deliveryWriter{
		TrackLocalWriter: c.TrackLocalContext.WriteStream(),
		peer:             c.track.peer,
		source:           c.track.source,
		audio:            c.track.Kind() == webrtc.RTPCodecTypeAudio,
	}
}

type deliveryWriter struct {
	webrtc.TrackLocalWriter
	peer   *Peer
	source *publishedTrack
	audio  bool
	seq    deliverySequence
}

func (w *deliveryWriter) WriteRTP(h *rtp.Header, data []byte) (int, error) {
	allowed := w.peer.receives(w.source) && !(w.audio && w.peer.audioDeafened())
	original := h.SequenceNumber
	number, forward := w.seq.translate(original, allowed)
	if !forward {
		return h.MarshalSize() + len(data), nil
	}
	// TrackLocalStaticRTP reuses this header across all subscriber bindings.
	h.SequenceNumber = number
	n, err := w.TrackLocalWriter.WriteRTP(h, data)
	h.SequenceNumber = original
	return n, err
}

func (w *deliveryWriter) Write(data []byte) (int, error) {
	var packet rtp.Packet
	if err := packet.Unmarshal(data); err != nil {
		return 0, err
	}
	return w.WriteRTP(&packet.Header, packet.Payload)
}

// Owned by the track's single forwarding goroutine, never the WS loop.
// Remove only intentional pauses from sequence space. Normal loss/reordering
// remains visible to NACK, and timestamps keep real audio/video timing.
type deliverySequence struct {
	started, paused, recentResume bool
	lastOut, offset, boundary     uint16
}

func (s *deliverySequence) translate(in uint16, allowed bool) (uint16, bool) {
	if !allowed {
		if !s.paused && s.started {
			// A retransmit can be the first packet seen after a stop.
			s.boundary = s.lastOut + s.offset
		}
		if (!s.paused && !s.started) || int16(in-s.boundary) > 0 {
			s.boundary = in
		}
		s.paused = true
		return 0, false
	}
	if s.paused {
		if int16(in-s.boundary) <= 0 {
			return 0, false
		}
		if s.started {
			s.offset = in - (s.lastOut + 1)
		}
		s.boundary = in
		s.paused = false
		s.recentResume = true
	}
	if s.recentResume {
		// A late upstream retransmission from before the resume must not
		// collide with already delivered packets after the new offset.
		if int16(in-s.boundary) < 0 {
			return 0, false
		}
		if in-s.boundary >= nackResponderSize {
			s.recentResume = false
		}
	}
	out := in - s.offset
	if !s.started || int16(out-s.lastOut) > 0 {
		s.lastOut = out
		s.started = true
	}
	return out, true
}
