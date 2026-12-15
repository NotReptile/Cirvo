// Package voice реализует voice-каналы (mesh). REST-ручки управляют
// таблицей `channel_participants` (кто сейчас в канале), события
// `voice.joined` / `voice.left` уходят в realtimebus и фанятся realtime'ом
// только пользователям с доступом к каналу. Сам WebRTC-сигналинг идёт
// через существующий `signaling`-модуль realtime-сервиса — voice-канал
// не дублирует его, только заявляет «я тут».
package voice

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/libs/shared-go/musicbot"
	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/libs/shared-go/realtimebus"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/channel"
	"github.com/NotReptile/Cirvo/services/core-api/internal/routing"
)

// meshLimit — потолок участников voice-канала в mesh-режиме. Каждый
// клиент держит N-1 peer connection'ов; выше ~5 это неприемлемая
// нагрузка на upstream. sfuLimit — потолок, когда развёрнут SFU (F.2):
// клиент держит ровно 2 PC с сервером, fan-out на стороне SFU, поэтому
// предел куда выше (защита от абьюза, не от нагрузки на клиента).
const (
	meshLimit = 5
	sfuLimit  = 50
)

type Module struct {
	db        *postgres.Pool
	publisher *realtimebus.Publisher
	logger    *slog.Logger
	// limit — выбран в NewModule из sfuEnabled; mesh- или sfu-потолок.
	limit      int
	sfuEnabled bool
}

func NewModule(db *postgres.Pool, publisher *realtimebus.Publisher, sfuEnabled bool, logger *slog.Logger) *Module {
	limit := meshLimit
	if sfuEnabled {
		limit = sfuLimit
	}
	return &Module{db: db, publisher: publisher, logger: logger, limit: limit, sfuEnabled: sfuEnabled}
}

func (m *Module) RegisterRoutes(router routing.Router) {
	router.Protected("POST /api/v1/channels/{channelId}/voice/join", m.handleJoin)
	router.Protected("POST /api/v1/channels/{channelId}/voice/leave", m.handleLeave)
	router.Protected("POST /api/v1/channels/{channelId}/voice/move", m.handleMove)
	router.Protected("PUT /api/v1/channels/{channelId}/voice/audio", m.handleAudio)
	router.Protected("GET /api/v1/channels/{channelId}/voice/participants", m.handleList)
	router.Protected("PATCH /api/v1/workspaces/{workspaceId}/members/{userId}/voice", m.handleModerate)
	router.Protected("GET /api/v1/workspaces/{workspaceId}/members/{userId}/voice", m.handleGetModeration)
	router.Protected("POST /api/v1/channels/{channelId}/voice/disconnect", m.handleDisconnect)
	router.Protected("GET /api/v1/voice/session", m.handleSession)
	router.Protected("DELETE /api/v1/voice/session", m.handleLeaveSession)
}

type participantView struct {
	voicePolicy
	*AudioStatus
	UserID       string    `json:"userId"`
	SessionID    string    `json:"sessionId"`
	MembershipID string    `json:"membershipId"`
	Username     string    `json:"username"`
	DisplayName  string    `json:"displayName,omitempty"`
	JoinedAt     time.Time `json:"joinedAt"`
	Bot          string    `json:"bot,omitempty"`
}

type joinResponse struct {
	VoiceJoinSound  *string           `json:"voiceJoinSound,omitempty"`
	VoiceLeaveSound *string           `json:"voiceLeaveSound,omitempty"`
	ChannelID       string            `json:"channelId"`
	Self            participantView   `json:"self"`
	Others          []participantView `json:"others"`
	LeaseOwner      string            `json:"leaseOwner,omitempty"`
}

type listResponse struct {
	Items []participantView `json:"items"`
}

func (m *Module) handleJoin(w http.ResponseWriter, r *http.Request) {
	userID := authctx.MustUserID(r.Context())
	sessionID, ok := authctx.SessionID(r.Context())
	if !ok {
		sharedhttp.WriteError(w, r, http.StatusUnauthorized, sharedhttp.CodeAuthenticationFailed, "no session")
		return
	}
	channelID, ok := parseUUID(r, "channelId")
	if !ok {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid channel id")
		return
	}
	var body struct {
		LeaseOwner *uuid.UUID `json:"leaseOwner"`
	}
	if r.ContentLength != 0 {
		if err := sharedhttp.ReadJSON(w, r, &body); err != nil || body.LeaseOwner != nil && *body.LeaseOwner == uuid.Nil {
			sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid voice join")
			return
		}
	}
	response, err := m.transition(r.Context(), userID, sessionID, uuid.Nil, channelID, body.LeaseOwner)
	if err != nil {
		m.writeTransitionError(w, r, err)
		return
	}
	sharedhttp.WriteJSON(w, http.StatusOK, response)
}

func (m *Module) handleLeave(w http.ResponseWriter, r *http.Request) {
	channelID, ok := parseUUID(r, "channelId")
	if !ok {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid channel id")
		return
	}
	m.leave(w, r, &channelID, nil)
}

func (m *Module) handleLeaveSession(w http.ResponseWriter, r *http.Request) {
	var expected *uuid.UUID
	if raw := r.URL.Query().Get("membershipId"); raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil || id == uuid.Nil {
			sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid membership id")
			return
		}
		expected = &id
	}
	m.leave(w, r, nil, expected)
}

func (m *Module) leave(w http.ResponseWriter, r *http.Request, channelID, expected *uuid.UUID) {
	userID := authctx.MustUserID(r.Context())
	sessionID, ok := authctx.SessionID(r.Context())
	if !ok {
		sharedhttp.WriteError(w, r, http.StatusUnauthorized, sharedhttp.CodeAuthenticationFailed, "no session")
		return
	}
	// Уход разрешён и после утраты доступа. Получаем канал из той строки,
	// которую удалили: она могла переместиться до выполнения DELETE.
	var old membership
	err := m.db.QueryRow(r.Context(),
		`with removed as (
			delete from channel_participants where session_id = $1 and user_id = $2
			and ($3::uuid is null or channel_id = $3)
			and (membership_id = $4 or ($4::uuid is null and lease_owner is null))
			returning channel_id, membership_id
		) select removed.channel_id, c.workspace_id, removed.membership_id
		from removed join channels c on c.id = removed.channel_id`, sessionID, userID, channelID, expected,
	).Scan(&old.channelID, &old.workspaceID, &old.id)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "could not leave")
		return
	}
	if err == nil {
		m.broadcast("voice.left", old.workspaceID, old.channelID, participantEnvelope{
			ChannelID:    old.channelID.String(),
			UserID:       userID.String(),
			SessionID:    sessionID.String(),
			MembershipID: old.id.String(),
		})
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *Module) handleList(w http.ResponseWriter, r *http.Request) {
	userID := authctx.MustUserID(r.Context())
	channelID, ok := parseUUID(r, "channelId")
	if !ok {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid channel id")
		return
	}
	scope, ok := channel.Resolve(r.Context(), m.db, channelID, userID)
	if !ok {
		sharedhttp.WriteError(w, r, http.StatusNotFound, sharedhttp.CodeResourceNotFound, "channel not visible")
		return
	}

	rows, err := m.db.Query(r.Context(),
		`select cp.user_id, cp.session_id, cp.membership_id, u.username, u.display_name, cp.joined_at, wm.voice_muted, wm.voice_deafened, wm.voice_revision,
            cp.self_muted, cp.self_deafened, cp.audio_revision
		 from channel_participants cp
		 join users u on u.id = cp.user_id
 join channels c on c.id = cp.channel_id
 join workspace_members wm on wm.workspace_id = c.workspace_id and wm.user_id = cp.user_id
		 join user_sessions s on s.id = cp.session_id and s.user_id = cp.user_id
		 where cp.channel_id = $1
		 and (cp.lease_expires_at is null or cp.lease_expires_at > now())
		 and s.revoked_at is null and s.refresh_expires_at > now() and u.banned_at is null and not u.must_change_password
		 order by cp.joined_at`,
		channelID,
	)
	if err != nil {
		sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "database error")
		return
	}
	defer rows.Close()
	items := make([]participantView, 0)
	for rows.Next() {
		v, err := scanParticipant(rows)
		if err != nil {
			sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "row scan failed")
			return
		}
		items = append(items, v)
	}
	if rows.Err() != nil {
		sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "participants unavailable")
		return
	}
	if m.limit == sfuLimit && scope.Kind == "voice" {
		items, err = appendMusicParticipant(r.Context(), m.db, channelID, items)
		if err != nil {
			sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "participants unavailable")
			return
		}
	}
	sharedhttp.WriteJSON(w, http.StatusOK, listResponse{Items: items})
}

// ---- helpers ---------------------------------------------------------------

type participantEnvelope struct {
	voicePolicy
	*AudioStatus
	ChannelID    string    `json:"channelId"`
	UserID       string    `json:"userId"`
	SessionID    string    `json:"sessionId"`
	MembershipID string    `json:"membershipId,omitempty"`
	Username     string    `json:"username,omitempty"`
	DisplayName  string    `json:"displayName,omitempty"`
	JoinedAt     time.Time `json:"joinedAt,omitempty"`
}

func (m *Module) broadcast(event string, workspaceID, channelID uuid.UUID, payload participantEnvelope) {
	m.publish(event, workspaceID, channelID, "", payload)
}

func (m *Module) publish(event string, workspaceID, channelID uuid.UUID, userID string, payload any) {
	raw, err := json.Marshal(payload)
	if err != nil {
		m.logger.Warn("voice broadcast marshal failed", slog.String("error", err.Error()))
		return
	}
	if err := m.publisher.Publish(context.Background(), realtimebus.Event{
		Event:       event,
		WorkspaceID: workspaceID.String(),
		ChannelID:   channelID.String(),
		UserID:      userID,
		Payload:     raw,
	}); err != nil {
		m.logger.Warn("voice broadcast publish failed", slog.String("error", err.Error()))
	}
}

func readSelfMembership(ctx context.Context, tx pgx.Tx, channelID, userID, sessionID, membershipID uuid.UUID, joinedAt time.Time) (joinResponse, error) {
	var (
		username    string
		displayName *string
	)
	response := joinResponse{ChannelID: channelID.String()}
	var policy voicePolicy
	var audio AudioStatus
	err := tx.QueryRow(ctx,
		`select u.username, u.display_name, wm.voice_muted, wm.voice_deafened, wm.voice_revision,
		 c.voice_join_sound, c.voice_leave_sound, cp.self_muted, cp.self_deafened, cp.audio_revision
		 from users u join workspace_members wm on wm.user_id=u.id join channels c on c.workspace_id=wm.workspace_id
		 join channel_participants cp on cp.channel_id=c.id and cp.user_id=u.id
		 where u.id=$1 and c.id=$2 and cp.session_id=$3 and cp.membership_id=$4`, userID, channelID, sessionID, membershipID).
		Scan(&username, &displayName, &policy.ServerMuted, &policy.ServerDeafened, &policy.Revision,
			&response.VoiceJoinSound, &response.VoiceLeaveSound, &audio.SelfMuted, &audio.SelfDeafened, &audio.AudioRevision)
	if err != nil {
		return joinResponse{}, err
	}
	v := participantView{
		voicePolicy:  policy,
		AudioStatus:  &audio,
		UserID:       userID.String(),
		SessionID:    sessionID.String(),
		MembershipID: membershipID.String(),
		Username:     username,
		JoinedAt:     joinedAt,
	}
	if displayName != nil {
		v.DisplayName = *displayName
	}
	response.Self = v
	return response, nil
}

func readOthers(ctx context.Context, tx pgx.Tx, channelID, sessionID uuid.UUID) ([]participantView, error) {
	rows, err := tx.Query(ctx,
		`select cp.user_id, cp.session_id, cp.membership_id, u.username, u.display_name, cp.joined_at, wm.voice_muted, wm.voice_deafened, wm.voice_revision,
            cp.self_muted, cp.self_deafened, cp.audio_revision
		 from channel_participants cp
		 join users u on u.id = cp.user_id
 join channels c on c.id = cp.channel_id
 join workspace_members wm on wm.workspace_id = c.workspace_id and wm.user_id = cp.user_id
		 join user_sessions s on s.id = cp.session_id and s.user_id = cp.user_id
		 where cp.channel_id = $1 and cp.session_id <> $2
		 and (cp.lease_expires_at is null or cp.lease_expires_at > now())
		 and s.revoked_at is null and s.refresh_expires_at > now() and u.banned_at is null and not u.must_change_password
		 order by cp.joined_at`,
		channelID, sessionID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]participantView, 0)
	for rows.Next() {
		v, err := scanParticipant(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func scanParticipant(rows pgx.Rows) (participantView, error) {
	var (
		uid, sid, membershipID uuid.UUID
		username               string
		displayName            *string
		joinedAt               time.Time
	)
	var policy voicePolicy
	var audio AudioStatus
	if err := rows.Scan(&uid, &sid, &membershipID, &username, &displayName, &joinedAt, &policy.ServerMuted, &policy.ServerDeafened, &policy.Revision,
		&audio.SelfMuted, &audio.SelfDeafened, &audio.AudioRevision); err != nil {
		return participantView{}, err
	}
	v := participantView{
		voicePolicy:  policy,
		AudioStatus:  &audio,
		UserID:       uid.String(),
		SessionID:    sid.String(),
		MembershipID: membershipID.String(),
		Username:     username,
		JoinedAt:     joinedAt,
	}
	if displayName != nil {
		v.DisplayName = *displayName
	}
	return v, nil
}

func appendMusicParticipant(ctx context.Context, db musicbot.Querier, channelID uuid.UUID, participants []participantView) ([]participantView, error) {
	bot, err := musicbot.ActiveParticipant(ctx, db, channelID)
	if err != nil || bot == nil {
		return participants, err
	}
	return append(participants, participantView{
		UserID: bot.UserID, SessionID: bot.SessionID, MembershipID: bot.MembershipID,
		Username: bot.Username, DisplayName: bot.DisplayName, JoinedAt: bot.JoinedAt, Bot: bot.Bot,
	}), nil
}

func parseUUID(r *http.Request, name string) (uuid.UUID, bool) {
	raw := r.PathValue(name)
	if raw == "" {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(raw)
	if err != nil {
		return uuid.Nil, false
	}
	return id, true
}
