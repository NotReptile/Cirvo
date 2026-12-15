package rtc

import (
	"errors"
	"log/slog"
	"sync"
	"sync/atomic"

	"github.com/google/uuid"
	"github.com/pion/webrtc/v4"
)

// Signaler — абстракция WS-соединения клиента (реализация в transport).
// Send не должен блокировать надолго (write deadline на стороне transport).
type Signaler interface {
	Send(event string, payload any) error
	// Close рвёт WS; read-loop transport'а после этого вызовет Peer.Close().
	Close(reason string)
}

// Manager — реестр комнат. Комната = voice-канал.
type Manager struct {
	logger *slog.Logger
	engine *Engine

	mu    sync.Mutex
	rooms map[uuid.UUID]*Room
}

func NewManager(logger *slog.Logger, engine *Engine) *Manager {
	return &Manager{logger: logger, engine: engine, rooms: make(map[uuid.UUID]*Room)}
}

// Join создаёт peer'а в комнате канала. Повторный join той же сессии
// (reconnect после обрыва WS) выталкивает старого peer'а.
func (m *Manager) Join(channelID, userID, sessionID uuid.UUID, signal Signaler) (*Peer, error) {
	return m.JoinWithOptions(channelID, userID, sessionID, signal, JoinOptions{})
}

type JoinOptions struct {
	ManualScreens bool
}

// JoinWithOptions installs the initial receive policy before the new peer
// sees the room. No screen packets can race the first WS control message.
func (m *Manager) JoinWithOptions(channelID, userID, sessionID uuid.UUID, signal Signaler, options JoinOptions) (*Peer, error) {
	m.mu.Lock()
	room, ok := m.rooms[channelID]
	if !ok {
		room = &Room{
			id:      channelID,
			manager: m,
			logger:  m.logger.With("channel", channelID.String()),
			peers:   make(map[uuid.UUID]*Peer),
			tracks:  make(map[string]*publishedTrack),
		}
		m.rooms[channelID] = room
	}
	room.pendingJoins++
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		room.pendingJoins--
		m.mu.Unlock()
		m.dropRoomIfEmpty(room)
	}()

	if prev := room.findPeer(sessionID); prev != nil {
		prev.Close("replaced by reconnect")
	}

	peer, err := newPeer(room, userID, sessionID, signal)
	if err != nil {
		return nil, err
	}
	if options.ManualScreens {
		peer.screens.Store(&screenSelection{})
	}
	room.addPeer(peer)
	return peer, nil
}

func (m *Manager) dropRoomIfEmpty(room *Room) {
	m.mu.Lock()
	defer m.mu.Unlock()
	room.mu.Lock()
	empty := len(room.peers) == 0 && len(room.tracks) == 0
	room.mu.Unlock()
	if empty && room.pendingJoins == 0 && m.rooms[room.id] == room {
		delete(m.rooms, room.id)
	}
}

func (m *Manager) HasPeers(channelID uuid.UUID) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	room := m.rooms[channelID]
	if room == nil {
		return false
	}
	room.mu.Lock()
	defer room.mu.Unlock()
	return len(room.peers) > 0
}

// PublishMusic adds an audio source without allocating a bot PeerConnection.
func (m *Manager) PublishMusic(channelID, sessionID uuid.UUID, local webrtc.TrackLocal) (func(), error) {
	m.mu.Lock()
	room := m.rooms[channelID]
	if room == nil {
		m.mu.Unlock()
		return nil, errors.New("music channel has no SFU room")
	}
	peers := room.addPublishedTrack(sessionID, local, nil)
	m.mu.Unlock()
	for _, p := range peers {
		go p.negotiateSub()
	}
	return func() {
		room.unpublish(sessionID, local)
		m.dropRoomIfEmpty(room)
	}, nil
}

// publishedTrack — опубликованный кем-то трек, который форвардится
// остальным. Ключ в Room.tracks — session/trackID (трек-id уникален
// в рамках паблишера, но не глобально).
type publishedTrack struct {
	owner    uuid.UUID // sessionID паблишера
	local    webrtc.TrackLocal
	keyframe *keyframeRequester  // nil для аудио
	remote   *webrtc.TrackRemote // nil для виртуального источника
	screen   atomic.Bool         // screen video or screen audio from the latest slot snapshot
}

type Room struct {
	id      uuid.UUID
	manager *Manager
	logger  *slog.Logger

	// pendingJoins is protected by Manager.mu.
	pendingJoins int
	mu           sync.Mutex
	peers        map[uuid.UUID]*Peer
	tracks       map[string]*publishedTrack
	slotStates   map[uuid.UUID]slotState
	slotRevision uint64
}

func trackKey(owner uuid.UUID, trackID string) string {
	return owner.String() + "/" + trackID
}

func (r *Room) findPeer(sessionID uuid.UUID) *Peer {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.peers[sessionID]
}

// addPeer регистрирует peer'а и подписывает его на все уже
// опубликованные треки комнаты (один renegotiate в конце).
func (r *Room) addPeer(p *Peer) {
	r.mu.Lock()
	r.peers[p.sessionID] = p
	delete(r.slotStates, p.sessionID)
	states := make([]slotState, 0, len(r.slotStates))
	for _, state := range r.slotStates {
		states = append(states, state)
	}
	for _, t := range r.tracks {
		p.addForward(t)
	}
	r.mu.Unlock()
	for _, state := range states {
		_ = p.signal.Send("track.slots", state)
	}
	// Initial sub.offer шлём всегда — даже без треков (datachannel в sub-PC
	// даёт валидный SDP и устанавливает ICE заранее, чтобы первый трек
	// не ждал handshake).
	p.negotiateSub()
}

// publish раздаёт новый трек всем остальным peer'ам комнаты.
func (r *Room) addPublishedTrack(owner uuid.UUID, local webrtc.TrackLocal, keyframe *keyframeRequester) []*Peer {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.addTrackLocked(&publishedTrack{owner: owner, local: local, keyframe: keyframe})
}

func (r *Room) addTrackLocked(track *publishedTrack) []*Peer {
	track.screen.Store(r.slotStates[track.owner].Slots.isScreen(track.local))
	r.tracks[trackKey(track.owner, track.local.ID())] = track
	subscribers := r.othersLocked(track.owner)
	for _, p := range subscribers {
		p.addForward(track)
	}
	return subscribers
}

func (r *Room) publish(owner *Peer, remote *webrtc.TrackRemote, local *webrtc.TrackLocalStaticRTP, keyframe *keyframeRequester) bool {
	r.mu.Lock()
	state, managed := r.slotStates[owner.sessionID]
	if r.peers[owner.sessionID] != owner || managed && !state.Slots.has(local.ID()) {
		r.mu.Unlock()
		return false
	}
	subscribers := r.addTrackLocked(&publishedTrack{owner: owner.sessionID, local: local, keyframe: keyframe, remote: remote})
	r.mu.Unlock()
	for _, p := range subscribers {
		p.negotiateSub()
	}
	return true
}

// unpublish убирает трек у подписчиков (паблишер выключил камеру/экран
// или ушёл).
func (r *Room) unpublish(owner uuid.UUID, local webrtc.TrackLocal) {
	r.mu.Lock()
	key := trackKey(owner, local.ID())
	if active := r.tracks[key]; active == nil || active.local != local {
		r.mu.Unlock()
		return
	}
	delete(r.tracks, key)
	subscribers := r.othersLocked(owner)
	for _, p := range subscribers {
		p.removeForward(local)
	}
	r.mu.Unlock()

	for _, p := range subscribers {
		go p.negotiateSub()
	}
}

func (r *Room) removePeer(p *Peer) {
	r.mu.Lock()
	if r.peers[p.sessionID] != p {
		// Peer уже заменён reconnect'ом — не трогаем нового.
		r.mu.Unlock()
		return
	}
	delete(r.peers, p.sessionID)
	delete(r.slotStates, p.sessionID)
	r.mu.Unlock()
	r.manager.dropRoomIfEmpty(r)
}

func (r *Room) othersLocked(except uuid.UUID) []*Peer {
	out := make([]*Peer, 0, len(r.peers))
	for sid, p := range r.peers {
		if sid != except {
			out = append(out, p)
		}
	}
	return out
}
