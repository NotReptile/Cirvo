package rtc

import (
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

// VoicePolicy is loaded before accepting media and refreshed on changes.
// The revision orders notifications relative to concurrent database reads.
type VoicePolicy struct {
	Muted    bool  `json:"serverMuted"`
	Deafened bool  `json:"serverDeafened"`
	Revision int64 `json:"revision"`
}

func (p *Peer) ApplyVoicePolicy(next VoicePolicy) {
	for {
		old := p.policy.Load()
		if old != nil && old.Revision >= next.Revision {
			return
		}
		if p.policy.CompareAndSwap(old, &next) {
			return
		}
	}
}

func (p *Peer) audioMuted() bool {
	state := p.policy.Load()
	return state == nil || state.Muted
}

func (p *Peer) audioDeafened() bool {
	state := p.policy.Load()
	return state == nil || state.Deafened
}

// Every subscriber has a separate RTP writer, including subscriptions to
// the music bot. Gating that binding preserves all other subscribers and
// lets an existing track resume without any client negotiation.
type audibleTrack struct {
	webrtc.TrackLocal
	peer *Peer
}

func (t *audibleTrack) Bind(ctx webrtc.TrackLocalContext) (webrtc.RTPCodecParameters, error) {
	return t.TrackLocal.Bind(audibleContext{ctx, t.peer})
}

type audibleContext struct {
	webrtc.TrackLocalContext
	peer *Peer
}

func (c audibleContext) WriteStream() webrtc.TrackLocalWriter {
	return audibleWriter{c.TrackLocalContext.WriteStream(), c.peer}
}

type audibleWriter struct {
	webrtc.TrackLocalWriter
	peer *Peer
}

func (w audibleWriter) WriteRTP(h *rtp.Header, data []byte) (int, error) {
	if w.peer.audioDeafened() {
		return h.MarshalSize() + len(data), nil
	}
	return w.TrackLocalWriter.WriteRTP(h, data)
}
func (w audibleWriter) Write(data []byte) (int, error) {
	if w.peer.audioDeafened() {
		return len(data), nil
	}
	return w.TrackLocalWriter.Write(data)
}
