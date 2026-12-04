package signaling

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/NotReptile/Cirvo/libs/shared-go/channelacl"
	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/realtime/internal/hub"
)

const maxPayloadSize = 32 * 1024

var relayEvents = map[string]struct{}{
	// 1-Рє-1 Р·РІРѕРЅРєРё (CallManager РЅР° РєР»РёРµРЅС‚Рµ).
	"call.invite": {},
	"call.offer":  {},
	"call.answer": {},
	"call.ice":    {},
	"call.hangup": {},
	// Voice-РєР°РЅР°Р»С‹ mesh (VoiceChannelManager). РћС‚РґРµР»СЊРЅС‹Р№ namespace,
	// С‡С‚РѕР±С‹ CallManager РЅРµ РїРѕРґС…РІР°С‚С‹РІР°Р» mesh-offer РєР°Рє РІС…РѕРґСЏС‰РёР№ Р·РІРѕРЅРѕРє.
	"voice.offer":  {},
	"voice.answer": {},
	"voice.ice":    {},
	"voice.hangup": {},
	// Track-kind / mute-state СЃРёРЅС…СЂРѕРЅРёР·Р°С†РёСЏ. РџСЂРёРЅРёРјР°СЋС‰РёР№ РЅРµ РјРѕР¶РµС‚
	// РѕРїСЂРµРґРµР»РёС‚СЊ РїРѕ MediaStreamTrack, РґРµР»РёС‚СЃСЏ Р»Рё peer СЌРєСЂР°РЅРѕРј РёР»Рё
	// РєР°РјРµСЂРѕР№ вЂ” РѕС‚РґРµР»СЊРЅС‹Р№ РєР°РЅР°Р» signalling'Р° РЅРµСЃС‘С‚ `state` JSON.
	"voice.state": {},
}

type Module struct {
	sfuEnabled bool
	logger     *slog.Logger
	db         *postgres.Pool
	hub        *hub.Hub
}

func NewModule(logger *slog.Logger, db *postgres.Pool, h *hub.Hub, sfuEnabled bool) *Module {
	return &Module{
		logger:     logger,
		db:         db,
		hub:        h,
		sfuEnabled: sfuEnabled,
	}
}

func (m *Module) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/signaling/health", func(w http.ResponseWriter, _ *http.Request) {
		sharedhttp.WriteJSON(w, http.StatusOK, map[string]string{
			"module": "signaling",
			"status": "ok",
		})
	})
}

// Handles returns true if this module relays the given event name.
func (m *Module) Handles(event string) bool {
	_, ok := relayEvents[event]
	return ok
}

type relayPayload struct {
	CallID          string          `json:"call_id"`
	TargetUserID    string          `json:"target_user_id,omitempty"`
	TargetSessionID string          `json:"target_session_id,omitempty"`
	SDP             json.RawMessage `json:"sdp,omitempty"`
	Candidate       json.RawMessage `json:"candidate,omitempty"`
	Reason          string          `json:"reason,omitempty"`
	ChannelID       string          `json:"channel_id,omitempty"`
	State           json.RawMessage `json:"state,omitempty"`
}

// Relay validates and forwards a signaling envelope from a connected user.
// rawPayload is the original JSON payload received from the client.
func (m *Module) Relay(ctx context.Context, event string, fromUser, fromSession uuid.UUID, rawPayload []byte) {
	if !m.Handles(event) {
		return
	}
	if len(rawPayload) == 0 || len(rawPayload) > maxPayloadSize {
		m.logger.Debug("signaling payload rejected", "reason", "size", "event", event, "size", len(rawPayload))
		return
	}
	var p relayPayload
	if err := json.Unmarshal(rawPayload, &p); err != nil {
		m.logger.Debug("signaling payload rejected", "reason", "invalid_json", "event", event)
		return
	}
	if p.CallID == "" {
		m.logger.Debug("signaling payload rejected", "reason", "missing_call_id", "event", event)
		return
	}

	var targetSession uuid.UUID
	if p.TargetSessionID != "" {
		id, err := uuid.Parse(p.TargetSessionID)
		if err != nil {
			return
		}
		targetSession = id
	}
	var targetUser uuid.UUID
	if p.TargetUserID != "" {
		id, err := uuid.Parse(p.TargetUserID)
		if err != nil {
			return
		}
		targetUser = id
	}
	if targetSession == uuid.Nil && targetUser == uuid.Nil {
		m.logger.Debug("signaling payload rejected", "reason", "missing_target", "event", event)
		return
	}

	// Resolve session-only targets before checking the call or voice membership.
	resolvedUser := targetUser
	if targetSession != uuid.Nil {
		// A session target must belong to the claimed target user.
		uid, ok := m.lookupSessionUser(ctx, targetSession)
		if !ok || (resolvedUser != uuid.Nil && resolvedUser != uid) {
			return
		}
		resolvedUser = uid
	}
	var recipients []uuid.UUID
	var err error
	if strings.HasPrefix(event, "voice.") {
		metadataOnly := event == "voice.state" || event == "voice.hangup"
		if m.sfuEnabled && !metadataOnly {
			return
		}
		channelID, parseErr := uuid.Parse(p.ChannelID)
		if parseErr != nil {
			return
		}
		recipients, err = m.voiceRecipients(ctx, channelID, fromUser, fromSession, resolvedUser, targetSession, metadataOnly)
	} else {
		callID, parseErr := uuid.Parse(p.CallID)
		if parseErr != nil {
			return
		}
		recipients, err = m.callRecipients(ctx, callID, fromUser, fromSession, resolvedUser, targetSession, event == "call.hangup")
	}
	if err != nil {
		m.logger.Warn("signaling acl lookup failed", "error", err)
		return
	}
	if len(recipients) == 0 {
		return
	}

	// Rebuild envelope with from_* fields injected.
	envelope := map[string]any{
		"event": event,
		"payload": map[string]any{
			"call_id":           p.CallID,
			"from_user_id":      fromUser.String(),
			"from_session_id":   fromSession.String(),
			"target_user_id":    p.TargetUserID,
			"target_session_id": p.TargetSessionID,
			"channel_id":        p.ChannelID,
		},
	}
	pl := envelope["payload"].(map[string]any)
	if len(p.SDP) > 0 {
		pl["sdp"] = json.RawMessage(p.SDP)
	}
	if len(p.Candidate) > 0 {
		pl["candidate"] = json.RawMessage(p.Candidate)
	}
	if p.Reason != "" {
		pl["reason"] = p.Reason
	}
	if len(p.State) > 0 {
		pl["state"] = json.RawMessage(p.State)
	}
	encoded, err := json.Marshal(envelope)
	if err != nil {
		return
	}

	for _, sessionID := range recipients {
		m.hub.BroadcastSession(sessionID, encoded)
	}
}

// voiceRecipients checks current ACL and actual voice endpoints without caching
// grants. User-only targets receive signaling only on participating sessions.
func (m *Module) voiceRecipients(ctx context.Context, channelID, fromUser, fromSession, targetUser, targetSession uuid.UUID, metadataOnly bool) ([]uuid.UUID, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	access, err := channelacl.VisibleMembers(ctx, m.db, channelID, []uuid.UUID{fromUser, targetUser})
	if err != nil || !access[fromUser] || !access[targetUser] {
		return nil, err
	}
	rows, err := m.db.Query(ctx, `select target.session_id
	 from channels c
	 join channel_participants source on source.channel_id=c.id and source.user_id=$2 and source.session_id=$3
	 join user_sessions source_session on source_session.id=source.session_id and source_session.user_id=source.user_id
	 join channel_participants target on target.channel_id=c.id and target.user_id=$4
	 join user_sessions target_session on target_session.id=target.session_id and target_session.user_id=target.user_id
	 join workspace_members sm on sm.workspace_id=c.workspace_id and sm.user_id=source.user_id
 join workspace_members tm on tm.workspace_id=c.workspace_id and tm.user_id=target.user_id
 where ($6 or not (sm.voice_muted or sm.voice_deafened or tm.voice_muted or tm.voice_deafened)) and c.id=$1 and c.kind='voice' and c.archived_at is null
	 and source_session.revoked_at is null and source_session.refresh_expires_at>now()
	 and target_session.revoked_at is null and target_session.refresh_expires_at>now()
	 and (source.lease_expires_at is null or source.lease_expires_at > now())
	 and (target.lease_expires_at is null or target.lease_expires_at > now())
	 and ($5='00000000-0000-0000-0000-000000000000'::uuid or target.session_id=$5)`, channelID, fromUser, fromSession, targetUser, targetSession, metadataOnly)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []uuid.UUID{}
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		result = append(result, id)
	}
	return result, rows.Err()
}

func (m *Module) lookupSessionUser(ctx context.Context, sessionID uuid.UUID) (uuid.UUID, bool) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	var userID uuid.UUID
	err := m.db.QueryRow(ctx,
		`select user_id from user_sessions where id = $1 and revoked_at is null`,
		sessionID,
	).Scan(&userID)
	if err != nil {
		return uuid.Nil, false
	}
	return userID, true
}

// A hangup and the HTTP end request may arrive in either order. The short
// grace only permits the final hangup between the original two participants.
func (m *Module) callRecipients(ctx context.Context, callID, fromUser, fromSession, targetUser, targetSession uuid.UUID, hangup bool) ([]uuid.UUID, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	rows, err := m.db.Query(ctx, `select target.id from calls c
		join user_sessions source on source.user_id = $2 and source.id = $3
		join users caller on caller.id = source.user_id
		join user_sessions target on target.user_id = $4
		join users recipient on recipient.id = target.user_id
		where c.id = $1 and c.kind = 'one_to_one'
		and ((c.initiator_user_id = $2 and c.peer_user_id = $4)
		  or (c.initiator_user_id = $4 and c.peer_user_id = $2))
		and (c.ended_at is null or ($6 and c.ended_at > now() - interval '30 seconds'))
		and source.revoked_at is null and source.refresh_expires_at > now()
		and target.revoked_at is null and target.refresh_expires_at > now()
		and caller.banned_at is null and not caller.must_change_password
		and recipient.banned_at is null and not recipient.must_change_password
		and ($5 = '00000000-0000-0000-0000-000000000000'::uuid or target.id = $5)
		and exists (select 1 from workspace_members a join workspace_members b using (workspace_id)
		            where a.user_id = $2 and b.user_id = $4)`, callID, fromUser, fromSession, targetUser, targetSession, hangup)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
}
