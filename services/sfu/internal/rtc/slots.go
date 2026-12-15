package rtc

import (
	"time"

	"github.com/google/uuid"
	"github.com/pion/webrtc/v4"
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

// Older publishers have no slots. An unidentified microphone or camera is
// never silenced just because the viewer has opted out of screen sharing.
func (s PublishedSlots) isScreen(track webrtc.TrackLocal) bool {
	id := s.Screen
	if track.Kind() == webrtc.RTPCodecTypeAudio {
		id = s.ScreenAudio
	}
	return id != nil && *id == track.ID()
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
	var resumed []*publishedTrack
	for key, track := range r.tracks {
		if track.owner != p.sessionID || track.remote == nil {
			continue
		}
		if slots.has(track.local.ID()) {
			screen := slots.isScreen(track.local)
			if track.screen.Swap(screen) && !screen && track.keyframe != nil {
				resumed = append(resumed, track)
			}
			continue
		}
		delete(r.tracks, key)
		for _, subscriber := range subscribers {
			subscriber.removeForward(track.local)
		}
		stopped = append(stopped, track)
	}
	r.mu.Unlock()
	for _, track := range resumed {
		r.requestOnResume(track)
	}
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
