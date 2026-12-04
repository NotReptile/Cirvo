package transport

import (
	"context"
	"encoding/json"
	"time"

	"github.com/NotReptile/Cirvo/libs/shared-go/channelacl"
	"github.com/NotReptile/Cirvo/libs/shared-go/realtimebus"
	sharedticket "github.com/NotReptile/Cirvo/libs/shared-go/wsticket"
	"github.com/NotReptile/Cirvo/services/sfu/internal/rtc"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

const accessCheckInterval = 5 * time.Second

func (m *Module) membershipPolicy(ctx context.Context, claims sharedticket.Claims) (rtc.VoicePolicy, bool) {
	var p rtc.VoicePolicy
	err := m.db.QueryRow(ctx, `select wm.voice_muted,wm.voice_deafened,wm.voice_revision
 from channel_participants cp join channels c on c.id=cp.channel_id
 join workspace_members wm on wm.workspace_id=c.workspace_id and wm.user_id=cp.user_id
 where cp.channel_id=$1 and cp.session_id=$2 and cp.membership_id=$3 and cp.user_id=$4
 and c.archived_at is null and (cp.lease_expires_at is null or cp.lease_expires_at>now())`,
		claims.ChannelID, claims.SessionID, claims.MembershipID, claims.UserID).Scan(&p.Muted, &p.Deafened, &p.Revision)
	return p, err == nil
}

type activeConnection struct {
	userID, sessionID, channelID, membershipID uuid.UUID
	conn                                       interface {
		Close(websocket.StatusCode, string) error
	}
}

func enforceAccess(peer *rtc.Peer, connection activeConnection, allowed bool) bool {
	if allowed {
		return false
	}
	peer.Close("access revoked")
	_ = connection.conn.Close(websocket.StatusPolicyViolation, "channel access revoked")
	return true
}

func (m *Module) trackConnection(peer *rtc.Peer, connection activeConnection) {
	m.accessMu.Lock()
	defer m.accessMu.Unlock()
	if m.active == nil {
		m.active = map[*rtc.Peer]activeConnection{}
	}
	m.active[peer] = connection
	if !m.monitoring {
		m.monitoring = true
		go m.monitorAccess()
	}
}

func (m *Module) untrackConnection(peer *rtc.Peer) {
	m.accessMu.Lock()
	defer m.accessMu.Unlock()
	delete(m.active, peer)
}

// OnRoomEvent closes the old media connection as soon as the committed
// departure is published. Exact membership avoids closing a quick rejoin.
func (m *Module) OnRoomEvent(event realtimebus.Envelope) {
	if event.Event == "voice.moderation_updated" {
		var data struct {
			UserID uuid.UUID `json:"userId"`
			rtc.VoicePolicy
		}
		channel, err := uuid.Parse(event.ChannelID)
		if err != nil || json.Unmarshal(event.Payload, &data) != nil {
			return
		}
		m.accessMu.Lock()
		defer m.accessMu.Unlock()
		for peer, c := range m.active {
			if c.channelID == channel && c.userID == data.UserID {
				peer.ApplyVoicePolicy(data.VoicePolicy)
			}
		}
		return
	}
	if event.Event != "voice.left" {
		return
	}
	var left struct {
		SessionID    uuid.UUID `json:"sessionId"`
		MembershipID uuid.UUID `json:"membershipId"`
	}
	channelID, err := uuid.Parse(event.ChannelID)
	if err != nil || json.Unmarshal(event.Payload, &left) != nil || left.MembershipID == uuid.Nil {
		return
	}
	m.accessMu.Lock()
	departed := map[*rtc.Peer]activeConnection{}
	for peer, connection := range m.active {
		if connection.channelID == channelID && connection.sessionID == left.SessionID && connection.membershipID == left.MembershipID {
			departed[peer] = connection
			delete(m.active, peer)
		}
	}
	m.accessMu.Unlock()
	for peer, connection := range departed {
		peer.Close("voice membership ended")
		go func() { _ = connection.conn.Close(websocket.StatusPolicyViolation, "voice membership ended") }()
	}
}

func (m *Module) monitorAccess() {
	ticker := time.NewTicker(accessCheckInterval)
	defer ticker.Stop()
	for range ticker.C {
		m.accessMu.Lock()
		if len(m.active) == 0 {
			m.monitoring = false
			m.accessMu.Unlock()
			return
		}
		connections := make(map[*rtc.Peer]activeConnection, len(m.active))
		for peer, connection := range m.active {
			connections[peer] = connection
		}
		m.accessMu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		m.revalidateConnections(ctx, connections)
		cancel()
	}
}

func (m *Module) revalidateConnections(ctx context.Context, connections map[*rtc.Peer]activeConnection) {
	channels, users, sessions := []uuid.UUID{}, []uuid.UUID{}, []uuid.UUID{}
	seenChannels, seenUsers, seenSessions := map[uuid.UUID]bool{}, map[uuid.UUID]bool{}, map[uuid.UUID]bool{}
	for _, connection := range connections {
		if !seenChannels[connection.channelID] {
			channels = append(channels, connection.channelID)
			seenChannels[connection.channelID] = true
		}
		if !seenUsers[connection.userID] {
			users = append(users, connection.userID)
			seenUsers[connection.userID] = true
		}
		if !seenSessions[connection.sessionID] {
			sessions = append(sessions, connection.sessionID)
			seenSessions[connection.sessionID] = true
		}
	}
	visible, accessErr := channelacl.VisibleChannels(ctx, m.db, channels, users)
	// Returning to the same room doesn't revive its previous media connection.
	live := map[uuid.UUID]uuid.UUID{}
	policies := map[uuid.UUID]rtc.VoicePolicy{}
	rows, err := m.db.Query(ctx, `select cp.session_id, cp.membership_id, wm.voice_muted, wm.voice_deafened, wm.voice_revision from channel_participants cp
  join user_sessions s on s.id = cp.session_id and s.user_id = cp.user_id
  join users u on u.id = cp.user_id join channels c on c.id = cp.channel_id
  join workspace_members wm on wm.workspace_id=c.workspace_id and wm.user_id=cp.user_id
 where cp.session_id = any($1::uuid[]) and s.revoked_at is null
	  and s.refresh_expires_at > now() and u.banned_at is null
	  and not u.must_change_password and c.archived_at is null
	  and (cp.lease_expires_at is null or cp.lease_expires_at > now())`, sessions)
	if err == nil {
		for rows.Next() {
			var sessionID, membershipID uuid.UUID
			var policy rtc.VoicePolicy
			if scanErr := rows.Scan(&sessionID, &membershipID, &policy.Muted, &policy.Deafened, &policy.Revision); scanErr != nil {
				err = scanErr
				break
			}
			live[sessionID] = membershipID
			policies[sessionID] = policy
		}
		if err == nil {
			err = rows.Err()
		}
		rows.Close()
	}
	for peer, connection := range connections {
		allowed := accessErr == nil && err == nil && visible[connection.userID][connection.channelID] &&
			live[connection.sessionID] == connection.membershipID
		if allowed {
			peer.ApplyVoicePolicy(policies[connection.sessionID])
		}
		if !enforceAccess(peer, connection, allowed) {
			continue
		}
		// Membership cleanup and its journal event are owned by core-api.
		m.untrackConnection(peer)
	}
}
