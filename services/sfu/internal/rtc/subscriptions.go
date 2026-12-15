package rtc

import (
	"maps"
	"time"

	"github.com/google/uuid"
)

// Immutable after publication. A nil selection is the backwards-compatible
// "watch all" mode. A non-nil selection with no IDs means voice and cameras.
type screenSelection struct {
	sessions map[uuid.UUID]struct{}
}

func (s *screenSelection) includes(owner uuid.UUID) bool {
	if s == nil {
		return true
	}
	_, ok := s.sessions[owner]
	return ok
}

func (p *Peer) receives(track *publishedTrack) bool {
	return !track.screen.Load() || p.screens.Load().includes(track.owner)
}

// SetScreenSubscriptions replaces this viewer's complete selection. Publisher
// session IDs survive new screen track IDs. The writer gate remains bound to
// its own peer and never changes the publisher or another viewer's senders.
func (p *Peer) SetScreenSubscriptions(all bool, ids []uuid.UUID) bool {
	var next *screenSelection
	if !all {
		next = &screenSelection{sessions: make(map[uuid.UUID]struct{}, len(ids))}
		for _, id := range ids {
			next.sessions[id] = struct{}{}
		}
	}

	r := p.room
	r.mu.Lock()
	if r.peers[p.sessionID] != p {
		r.mu.Unlock()
		return false
	}
	prev := p.screens.Load()
	if prev == next || (prev != nil && next != nil && maps.Equal(prev.sessions, next.sessions)) {
		r.mu.Unlock()
		return true
	}
	p.screens.Store(next)
	var resumed []*publishedTrack
	for _, track := range r.tracks {
		if track.owner != p.sessionID && track.keyframe != nil && track.screen.Load() &&
			!prev.includes(track.owner) && next.includes(track.owner) {
			resumed = append(resumed, track)
		}
	}
	r.mu.Unlock()
	for _, track := range resumed {
		r.requestOnResume(track)
	}
	return true
}

// A fast stop/start must not lose the viewer's one keyframe request to the
// global PLI throttle. Coalesce pending requests per source, not per viewer.
func (r *Room) requestOnResume(track *publishedTrack) {
	k := track.keyframe
	if k.Request() {
		return
	}
	k.mu.Lock()
	if k.resumeQueued {
		k.mu.Unlock()
		return
	}
	k.resumeQueued = true
	delay := k.interval - k.now().Sub(k.last)
	k.mu.Unlock()
	time.AfterFunc(delay, func() {
		k.mu.Lock()
		k.resumeQueued = false
		k.mu.Unlock()
		if r.hasViewer(track) {
			k.Request()
		}
	})
}

func (r *Room) hasViewer(track *publishedTrack) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.tracks[trackKey(track.owner, track.local.ID())] != track {
		return false
	}
	for id, peer := range r.peers {
		if id != track.owner && peer.receives(track) {
			return true
		}
	}
	return false
}
