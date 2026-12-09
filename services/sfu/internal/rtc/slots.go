package rtc

import (
	"time"

	"github.com/google/uuid"
)

// PublishedSlots lists the WebRTC track IDs in a publisher's offer. A nil
// value denotes a stopped source, while an absent slots object means legacy.
type PublishedSlots struct {
	Microphone  *string `json:"microphone"`
	Camera      *string `json:"camera"`
	Screen      *string `json:"screen"`
	ScreenAudio *string `json:"screenAudio"`
}

func (s PublishedSlots) has(trackID string) bool {
	for _, id := range []*string{s.Microphone, s.Camera, s.Screen, s.ScreenAudio} {
		if id != nil && *id == trackID {
			return true
		}
	}
	return false
}

type slotState struct {
	SessionID    uuid.UUID      `json:"sessionId"`
	MembershipID uuid.UUID      `json:"membershipId"`
	Revision     uint64         `json:"revision"`
	Slots        PublishedSlots `json:"slots"`
}

func (r *Room) isScreenTrack(owner uuid.UUID, trackID string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	screen := r.slotStates[owner].Slots.Screen
	return screen != nil && *screen == trackID
}

func (r *Room) updateSlots(p *Peer, slots PublishedSlots) {
	r.mu.Lock()
	if r.peers[p.sessionID] != p {
		r.mu.Unlock()
		return
	}
	if r.slotStates == nil {
		r.slotStates = make(map[uuid.UUID]slotState)
	}
	r.slotRevision++
	state := slotState{SessionID: p.sessionID, MembershipID: p.membershipID, Revision: r.slotRevision, Slots: slots}
	r.slotStates[p.sessionID] = state
	subscribers := r.othersLocked(p.sessionID)
	var stopped []*publishedTrack
	for key, track := range r.tracks {
		if track.owner != p.sessionID || track.remote == nil || slots.has(track.local.ID()) {
			continue
		}
		delete(r.tracks, key)
		for _, subscriber := range subscribers {
			subscriber.removeForward(track.local)
		}
		stopped = append(stopped, track)
	}
	r.mu.Unlock()
	for _, track := range stopped {
		_ = track.remote.SetReadDeadline(time.Now())
	}
	for _, subscriber := range subscribers {
		go func() {
			_ = subscriber.signal.Send("track.slots", state)
			if len(stopped) > 0 {
				subscriber.negotiateSub()
			}
		}()
	}
}
