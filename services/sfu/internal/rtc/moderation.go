package rtc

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
