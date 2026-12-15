package voice

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/NotReptile/Cirvo/libs/shared-go/channelacl"
	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/libs/shared-go/voicemembership"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/permission"
)

type transitionProblem struct {
	status int
	code   string
	text   string
}

func (p transitionProblem) Error() string { return p.text }

var (
	channelNotVisible = transitionProblem{http.StatusNotFound, sharedhttp.CodeResourceNotFound, "channel not visible"}
	notVoiceChannel   = transitionProblem{http.StatusBadRequest, sharedhttp.CodeValidationFailed, "channel is not voice"}
	channelArchived   = transitionProblem{http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "channel is archived"}
	moveDenied        = transitionProblem{http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "voice move is not allowed"}
	targetDenied      = transitionProblem{http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "participant cannot access both voice channels"}
	participantMoved  = transitionProblem{http.StatusConflict, sharedhttp.CodeConflict, "participant is no longer in the source channel"}
	channelFull       = transitionProblem{http.StatusConflict, sharedhttp.CodeConflict, "voice channel is full"}
)

type membership struct {
	channelID, workspaceID, id uuid.UUID
	joinedAt                   time.Time
	owner                      *uuid.UUID
}

func (m *Module) handleMove(w http.ResponseWriter, r *http.Request) {
	channelID, ok := parseUUID(r, "channelId")
	if !ok {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid destination channel id")
		return
	}
	var body struct {
		FromChannelID uuid.UUID `json:"fromChannelId"`
		SessionID     uuid.UUID `json:"sessionId"`
	}
	if err := sharedhttp.ReadJSON(w, r, &body); err != nil ||
		body.FromChannelID == uuid.Nil || body.SessionID == uuid.Nil || body.FromChannelID == channelID {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid source channel or participant")
		return
	}
	if _, err := m.transition(r.Context(), authctx.MustUserID(r.Context()), body.SessionID, body.FromChannelID, channelID, nil); err != nil {
		m.writeTransitionError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// transition serializes changes to one session and additions to one room.
// The source check makes dragging a stale roster entry harmless.
func (m *Module) transition(ctx context.Context, actor, sessionID, sourceID, channelID uuid.UUID, owner *uuid.UUID) (joinResponse, error) {
	tx, err := m.db.Begin(ctx)
	if err != nil {
		return joinResponse{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	moving := sourceID != uuid.Nil
	channels := []uuid.UUID{channelID}
	if moving {
		channels = append(channels, sourceID)
	}
	visibility, err := channelacl.VisibleChannels(ctx, tx, channels, []uuid.UUID{actor})
	if err != nil {
		return joinResponse{}, err
	}
	if !visibility[actor][channelID] || moving && !visibility[actor][sourceID] {
		return joinResponse{}, channelNotVisible
	}

	// Serializing arrivals keeps count+insert within the room limit.
	var workspaceID *uuid.UUID
	var kind string
	var archivedAt *time.Time
	err = tx.QueryRow(ctx, `select workspace_id, kind, archived_at from channels
		where id = $1 for no key update`, channelID).Scan(&workspaceID, &kind, &archivedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return joinResponse{}, channelNotVisible
	}
	if err != nil {
		return joinResponse{}, err
	}
	if kind != "voice" || workspaceID == nil {
		return joinResponse{}, notVoiceChannel
	}
	if archivedAt != nil {
		return joinResponse{}, channelArchived
	}
	// Serialize simultaneous switches of the same session to different rooms.
	var userID uuid.UUID
	sessionErr := tx.QueryRow(ctx, `select s.user_id from user_sessions s join users u on u.id = s.user_id
		where s.id = $1 and s.revoked_at is null and s.refresh_expires_at > now()
		and u.banned_at is null and not u.must_change_password for update of s`, sessionID).Scan(&userID)
	if sessionErr != nil && !errors.Is(sessionErr, pgx.ErrNoRows) {
		return joinResponse{}, sessionErr
	}
	if moving {
		actorRole, err := permission.LoadWorkspace(ctx, tx, *workspaceID, actor)
		if err != nil {
			return joinResponse{}, err
		}
		if !actorRole.Allows(permission.VoiceMoveMembers) {
			return joinResponse{}, moveDenied
		}
	}
	if errors.Is(sessionErr, pgx.ErrNoRows) {
		return joinResponse{}, participantMoved
	}
	if !moving && actor != userID {
		return joinResponse{}, moveDenied
	}

	// Serializes mesh admission against workspace-wide moderation. Acquire before the participant row.
	var restricted bool
	err = tx.QueryRow(ctx, `select voice_muted or voice_deafened from workspace_members where workspace_id=$1 and user_id=$2 for share`, *workspaceID, userID).Scan(&restricted)
	if errors.Is(err, pgx.ErrNoRows) {
		return joinResponse{}, targetDenied
	}
	if err != nil {
		return joinResponse{}, err
	}
	if restricted && !m.sfuEnabled {
		return joinResponse{}, meshRestricted
	}

	var old membership
	var oldLease *time.Time
	var oldActive bool
	err = tx.QueryRow(ctx, `select cp.channel_id, c.workspace_id, cp.membership_id, cp.lease_owner,
		cp.lease_expires_at, (cp.lease_expires_at is null or cp.lease_expires_at > clock_timestamp())
		from channel_participants cp join channels c on c.id = cp.channel_id
		where cp.session_id = $1 and cp.user_id = $2 for update of cp`, sessionID, userID,
	).Scan(&old.channelID, &old.workspaceID, &old.id, &old.owner, &oldLease, &oldActive)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return joinResponse{}, err
	}
	if moving && (!oldActive || old.channelID != sourceID || old.workspaceID != *workspaceID) {
		return joinResponse{}, participantMoved
	}

	// Repeat visibility after acquiring locks so waiting on another join
	// doesn't keep using permissions read before a concurrent role change.
	visibility, err = channelacl.VisibleChannels(ctx, tx, channels, []uuid.UUID{actor, userID})
	if err != nil {
		return joinResponse{}, err
	}
	if !visibility[actor][channelID] || moving && !visibility[actor][sourceID] {
		return joinResponse{}, channelNotVisible
	}
	if moving && (!visibility[userID][sourceID] || !visibility[userID][channelID]) {
		return joinResponse{}, targetDenied
	}

	var count int
	err = tx.QueryRow(ctx, `select count(*) from channel_participants cp
		join user_sessions s on s.id = cp.session_id and s.user_id = cp.user_id
		join users u on u.id = cp.user_id
		where cp.channel_id = $1 and cp.session_id <> $2 and (cp.lease_expires_at is null or cp.lease_expires_at > now())
		and s.revoked_at is null and s.refresh_expires_at > now() and u.banned_at is null and not u.must_change_password`, channelID, sessionID).Scan(&count)
	if err != nil {
		return joinResponse{}, err
	}
	if count >= m.limit {
		return joinResponse{}, channelFull
	}

	if moving {
		owner = old.owner
	}
	// A user switching channels keeps the same switches, including a move by a
	// moderator. A fresh client sharing this login must not inherit them.
	preserveAudio := oldActive && owner != nil && old.owner != nil && *owner == *old.owner
	next := membership{channelID: channelID, workspaceID: *workspaceID, owner: owner}
	err = tx.QueryRow(ctx, `insert into channel_participants (channel_id, user_id, session_id, lease_owner, lease_expires_at)
		values ($1, $2, $3, $4, case when $5 then clock_timestamp() + $6::integer * interval '1 second' end)
		on conflict (session_id) do update set channel_id = excluded.channel_id, membership_id = excluded.membership_id,
		joined_at = clock_timestamp(), lease_owner = excluded.lease_owner, lease_expires_at = excluded.lease_expires_at,
		self_muted = $7 and channel_participants.self_muted, self_deafened = $7 and channel_participants.self_deafened,
		audio_revision = 0
		returning membership_id, joined_at`, channelID, userID, sessionID, owner, owner != nil || moving && oldLease != nil,
		int(voicemembership.Lifetime/time.Second), preserveAudio).Scan(&next.id, &next.joinedAt)
	if err != nil {
		return joinResponse{}, err
	}
	response, err := readMembership(ctx, tx, next, userID, sessionID)
	if err != nil {
		return joinResponse{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return joinResponse{}, err
	}
	if old.id != uuid.Nil {
		m.broadcast("voice.left", old.workspaceID, old.channelID, participantEnvelope{
			ChannelID: old.channelID.String(), UserID: response.Self.UserID,
			SessionID: response.Self.SessionID, MembershipID: old.id.String(),
		})
	}
	m.broadcast("voice.joined", next.workspaceID, channelID, participantEnvelope{
		AudioStatus: response.Self.AudioStatus,
		ChannelID:   response.ChannelID, UserID: response.Self.UserID, SessionID: response.Self.SessionID,
		voicePolicy: response.Self.voicePolicy, MembershipID: next.id.String(), Username: response.Self.Username,
		DisplayName: response.Self.DisplayName, JoinedAt: response.Self.JoinedAt,
	})
	if moving {
		m.publish("voice.session_changed", next.workspaceID, channelID, response.Self.UserID, struct {
			SessionID string `json:"sessionId"`
		}{SessionID: response.Self.SessionID})
	}
	return response, nil
}

func (m *Module) handleSession(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	userID := authctx.MustUserID(ctx)
	sessionID, ok := authctx.SessionID(ctx)
	if !ok {
		sharedhttp.WriteError(w, r, http.StatusUnauthorized, sharedhttp.CodeAuthenticationFailed, "no session")
		return
	}
	tx, err := m.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		m.writeTransitionError(w, r, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var item *joinResponse
	var current membership
	err = tx.QueryRow(ctx, `select cp.channel_id, cp.membership_id, cp.joined_at, cp.lease_owner
		from channel_participants cp join channels c on c.id = cp.channel_id
		where cp.session_id = $1 and cp.user_id = $2 and c.kind = 'voice' and c.archived_at is null
		and (cp.lease_expires_at is null or cp.lease_expires_at > now())`,
		sessionID, userID).Scan(&current.channelID, &current.id, &current.joinedAt, &current.owner)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		m.writeTransitionError(w, r, err)
		return
	}
	if err == nil {
		visible, err := channelacl.VisibleChannels(ctx, tx, []uuid.UUID{current.channelID}, []uuid.UUID{userID})
		if err != nil {
			m.writeTransitionError(w, r, err)
			return
		}
		if visible[userID][current.channelID] {
			response, err := readMembership(ctx, tx, current, userID, sessionID)
			if err != nil {
				m.writeTransitionError(w, r, err)
				return
			}
			item = &response
		}
	}
	sharedhttp.WriteJSON(w, http.StatusOK, struct {
		Item *joinResponse `json:"item"`
	}{Item: item})
}

func readMembership(ctx context.Context, tx pgx.Tx, current membership, userID, sessionID uuid.UUID) (joinResponse, error) {
	response, err := readSelfMembership(ctx, tx, current.channelID, userID, sessionID, current.id, current.joinedAt)
	if err != nil {
		return joinResponse{}, err
	}
	others, err := readOthers(ctx, tx, current.channelID, sessionID)
	if err != nil {
		return joinResponse{}, err
	}
	others, err = appendMusicParticipant(ctx, tx, current.channelID, others)
	if err != nil {
		return joinResponse{}, err
	}
	response.Others = others
	if current.owner != nil {
		response.LeaseOwner = current.owner.String()
	}
	return response, nil
}

func (m *Module) writeTransitionError(w http.ResponseWriter, r *http.Request, err error) {
	var problem transitionProblem
	if errors.As(err, &problem) {
		sharedhttp.WriteError(w, r, problem.status, problem.code, problem.text)
		return
	}
	m.logger.Error("voice transition failed", "error", err)
	sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "voice database error")
}
