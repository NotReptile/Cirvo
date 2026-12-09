package voice

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/NotReptile/Cirvo/libs/shared-go/channelacl"
	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/libs/shared-go/musicbot"
	"github.com/NotReptile/Cirvo/libs/shared-go/realtimebus"
	"github.com/NotReptile/Cirvo/services/core-api/internal/auditlog"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/permission"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var (
	moderationDenied = transitionProblem{http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "voice moderation denied"}
	meshRestricted   = transitionProblem{http.StatusForbidden, "voice_mesh_restricted", "workspace audio restriction requires an SFU connection"}
)

type voicePolicy struct {
	ServerMuted    bool  `json:"serverMuted"`
	ServerDeafened bool  `json:"serverDeafened"`
	Revision       int64 `json:"revision"`
}

type moderationUpdate struct {
	WorkspaceID uuid.UUID `json:"workspaceId"`
	UserID      uuid.UUID `json:"userId"`
	voicePolicy
}

type policyPatch struct {
	ServerMuted    *bool `json:"serverMuted"`
	ServerDeafened *bool `json:"serverDeafened"`
}

func (m *Module) handleGetModeration(w http.ResponseWriter, r *http.Request) {
	ws, ok := parseUUID(r, "workspaceId")
	user, valid := parseUUID(r, "userId")
	if !ok || !valid {
		sharedhttp.WriteError(w, r, 400, sharedhttp.CodeValidationFailed, "invalid voice moderation request")
		return
	}
	ctx := r.Context()
	actor := authctx.MustUserID(ctx)
	tx, err := m.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		m.writeTransitionError(w, r, err)
		return
	}
	defer tx.Rollback(ctx)
	if actor != user {
		err = authorizeModeration(ctx, tx, ws, actor, user)
		if err != nil {
			m.writeTransitionError(w, r, err)
			return
		}
	}
	state := moderationUpdate{WorkspaceID: ws, UserID: user}
	err = tx.QueryRow(ctx, `select voice_muted,voice_deafened,voice_revision from workspace_members where workspace_id=$1 and user_id=$2`, ws, user).Scan(&state.ServerMuted, &state.ServerDeafened, &state.Revision)
	if errors.Is(err, pgx.ErrNoRows) {
		err = moderationDenied
	}
	if err != nil {
		m.writeTransitionError(w, r, err)
		return
	}
	sharedhttp.WriteJSON(w, http.StatusOK, state)
}

func (m *Module) handleModerate(w http.ResponseWriter, r *http.Request) {
	ws, ok := parseUUID(r, "workspaceId")
	user, valid := parseUUID(r, "userId")
	var patch policyPatch
	if !ok || !valid || sharedhttp.ReadJSON(w, r, &patch) != nil || (patch.ServerMuted == nil && patch.ServerDeafened == nil) {
		sharedhttp.WriteError(w, r, 400, sharedhttp.CodeValidationFailed, "invalid voice moderation request")
		return
	}
	ctx := r.Context()
	actor := authctx.MustUserID(ctx)
	state, err := m.updatePolicy(ctx, actor, ws, user, patch)
	if err != nil {
		m.writeTransitionError(w, r, err)
		return
	}
	auditlog.Record(ctx, m.db, m.logger, auditlog.Entry{ActorID: actor, WorkspaceID: ws, Action: "voice.moderation_updated", TargetType: "user", TargetID: user.String()})
	sharedhttp.WriteJSON(w, http.StatusOK, state)
}

// Permissions union across roles grants an action; the highest assigned role
// governs which other humans it can affect. Self service still requires
// the same mute/deafen permission; disconnecting self uses the leave route.
func authorizeModeration(ctx context.Context, tx pgx.Tx, ws, actor, user uuid.UUID, actions ...permission.Action) error {
	permissions, err := permission.LoadWorkspace(ctx, tx, ws, actor)
	if err != nil {
		return err
	}
	if !permissions.Member {
		return moderationDenied
	}
	if len(actions) == 0 && !permissions.Allows(permission.VoiceMuteMembers) && !permissions.Allows(permission.VoiceDeafenMembers) {
		return moderationDenied
	}
	for _, action := range actions {
		if !permissions.Allows(action) {
			return moderationDenied
		}
	}
	if actor == user {
		for _, action := range actions {
			if action != permission.VoiceMuteMembers && action != permission.VoiceDeafenMembers {
				return moderationDenied
			}
		}
		return nil
	}
	if musicbot.IsUser(user) {
		if len(actions) == 1 && actions[0] == permission.VoiceDisconnectMembers {
			return nil
		}
		return moderationDenied
	}
	var allowed bool
	err = tx.QueryRow(ctx, `with ranks as (
 select wm.user_id, coalesce(max(wr.position),primary_role.position,0) as rank,
        (w.owner_user_id=wm.user_id or wm.role_code='owner') as owner
 from workspace_members wm join workspaces w on w.id=wm.workspace_id
 left join workspace_role_members rm on rm.workspace_id=wm.workspace_id and rm.user_id=wm.user_id
 left join workspace_roles wr on wr.workspace_id=wm.workspace_id and wr.id=rm.role_id
 left join workspace_roles primary_role on primary_role.workspace_id=wm.workspace_id and primary_role.system and primary_role.code=wm.role_code
 where wm.workspace_id=$1 and wm.user_id in ($2,$3)
 group by wm.user_id,w.owner_user_id,wm.role_code,primary_role.position
 ) select not target.owner and (actor.owner or actor.rank>target.rank)
 from ranks actor join ranks target on target.user_id=$3 where actor.user_id=$2`, ws, actor, user).Scan(&allowed)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && !allowed {
		return moderationDenied
	}
	return err
}

func (m *Module) updatePolicy(ctx context.Context, actor, ws, user uuid.UUID, patch policyPatch) (moderationUpdate, error) {
	state := moderationUpdate{WorkspaceID: ws, UserID: user}
	tx, err := m.db.Begin(ctx)
	if err != nil {
		return state, err
	}
	defer tx.Rollback(ctx)
	var actions []permission.Action
	if patch.ServerMuted != nil {
		actions = append(actions, permission.VoiceMuteMembers)
	}
	if patch.ServerDeafened != nil {
		actions = append(actions, permission.VoiceDeafenMembers)
	}
	if err = authorizeModeration(ctx, tx, ws, actor, user, actions...); err != nil {
		return state, err
	}
	err = tx.QueryRow(ctx, `update workspace_members set voice_muted=coalesce($3,voice_muted),
 voice_deafened=coalesce($4,voice_deafened),voice_revision=voice_revision+1 where workspace_id=$1 and user_id=$2
 returning voice_muted,voice_deafened,voice_revision`, ws, user, patch.ServerMuted, patch.ServerDeafened).Scan(&state.ServerMuted, &state.ServerDeafened, &state.Revision)
	if err != nil {
		return state, err
	}
	// Channel-scoped copies reach visible rosters. A separate private event
	// reaches the target's devices even when offline or in a different room.
	payload, err := json.Marshal(state)
	if err != nil {
		return state, err
	}
	rows, err := tx.Query(ctx, `select distinct c.id from channel_participants cp join channels c on c.id=cp.channel_id where c.workspace_id=$1 and cp.user_id=$2`, ws, user)
	if err != nil {
		return state, err
	}
	channels, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return state, err
	}
	events := []realtimebus.Event{{Event: "voice.moderation_updated", WorkspaceID: ws.String(), UserID: user.String(), Payload: payload}}
	for _, channel := range channels {
		events = append(events, realtimebus.Event{Event: "voice.moderation_updated", WorkspaceID: ws.String(), ChannelID: channel.String(), Payload: payload})
	}
	if !m.sfuEnabled && (state.ServerMuted || state.ServerDeafened) {
		rows, err := tx.Query(ctx, `delete from channel_participants cp using channels c where c.id=cp.channel_id and c.workspace_id=$1 and cp.user_id=$2
  returning cp.channel_id,cp.session_id,cp.membership_id`, ws, user)
		if err != nil {
			return state, err
		}
		departed, err := pgx.CollectRows(rows, pgx.RowToStructByPos[removedMembership])
		if err != nil {
			return state, err
		}
		for _, row := range departed {
			events = append(events, departureEvents(ws, user, row)...)
		}
	}
	return state, m.commitEvents(ctx, tx, events)
}

type removedMembership struct{ ChannelID, SessionID, MembershipID uuid.UUID }

func departureEvents(ws, user uuid.UUID, row removedMembership) []realtimebus.Event {
	left, _ := json.Marshal(participantEnvelope{ChannelID: row.ChannelID.String(), UserID: user.String(), SessionID: row.SessionID.String(), MembershipID: row.MembershipID.String()})
	changed, _ := json.Marshal(map[string]string{"sessionId": row.SessionID.String()})
	return []realtimebus.Event{
		{Event: "voice.left", WorkspaceID: ws.String(), ChannelID: row.ChannelID.String(), Payload: left},
		{Event: "voice.session_changed", WorkspaceID: ws.String(), UserID: user.String(), Payload: changed},
	}
}

// If Redis is unavailable, realtime's journal outbox still delivers committed
// updates and SFU's periodic database reconciliation still enforces the policy.
func (m *Module) commitEvents(ctx context.Context, tx pgx.Tx, events []realtimebus.Event) error {
	queued := make([]realtimebus.Envelope, 0, len(events))
	for _, event := range events {
		envelope, err := realtimebus.Enqueue(ctx, tx, event)
		if err != nil {
			return err
		}
		queued = append(queued, envelope)
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	publishCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
	defer cancel()
	for _, e := range queued {
		if err := m.publisher.PublishQueued(publishCtx, e); err != nil {
			m.logger.Warn("voice moderation event remains in outbox", "error", err)
			break
		}
	}
	return nil
}

func (m *Module) handleDisconnect(w http.ResponseWriter, r *http.Request) {
	channel, ok := parseUUID(r, "channelId")
	var req struct {
		UserID       uuid.UUID `json:"userId"`
		SessionID    uuid.UUID `json:"sessionId"`
		MembershipID uuid.UUID `json:"membershipId"`
	}
	if !ok || sharedhttp.ReadJSON(w, r, &req) != nil || req.UserID == uuid.Nil || req.SessionID == uuid.Nil || req.MembershipID == uuid.Nil {
		sharedhttp.WriteError(w, r, 400, sharedhttp.CodeValidationFailed, "invalid voice participant")
		return
	}
	ctx := r.Context()
	actor := authctx.MustUserID(ctx)
	ws, err := m.disconnect(ctx, actor, req.UserID, removedMembership{channel, req.SessionID, req.MembershipID})
	if err != nil {
		m.writeTransitionError(w, r, err)
		return
	}
	auditlog.Record(ctx, m.db, m.logger, auditlog.Entry{ActorID: actor, WorkspaceID: ws, ChannelID: channel, Action: permission.VoiceDisconnectMembers, TargetType: "user", TargetID: req.UserID.String()})
	w.WriteHeader(http.StatusNoContent)
}

func (m *Module) disconnect(ctx context.Context, actor, user uuid.UUID, row removedMembership) (uuid.UUID, error) {
	var ws uuid.UUID
	tx, err := m.db.Begin(ctx)
	if err != nil {
		return ws, err
	}
	defer tx.Rollback(ctx)
	visible, err := channelacl.VisibleChannels(ctx, tx, []uuid.UUID{row.ChannelID}, []uuid.UUID{actor})
	if err != nil {
		return ws, err
	}
	if !visible[actor][row.ChannelID] {
		return ws, channelNotVisible
	}
	err = tx.QueryRow(ctx, `select workspace_id from channels where id=$1 and kind='voice' and archived_at is null`, row.ChannelID).Scan(&ws)
	if errors.Is(err, pgx.ErrNoRows) {
		return ws, channelNotVisible
	}
	if err != nil {
		return ws, err
	}
	if err = authorizeModeration(ctx, tx, ws, actor, user, permission.VoiceDisconnectMembers); err != nil {
		return ws, err
	}
	if musicbot.IsUser(user) {
		if row.SessionID != row.MembershipID {
			return ws, participantMoved
		}
		// The playback generation and room must both still match after a move.
		tag, err := tx.Exec(ctx, `delete from voice_music_playback where channel_id=$1 and bot_membership_id=$2`, row.ChannelID, row.MembershipID)
		if err != nil {
			return ws, err
		}
		if tag.RowsAffected() != 1 {
			return ws, participantMoved
		}
	} else {
		tag, err := tx.Exec(ctx, `delete from channel_participants where channel_id=$1 and user_id=$2 and session_id=$3 and membership_id=$4`, row.ChannelID, user, row.SessionID, row.MembershipID)
		if err != nil {
			return ws, err
		}
		if tag.RowsAffected() != 1 {
			return ws, participantMoved
		}
		return ws, m.commitEvents(ctx, tx, departureEvents(ws, user, row))
	}
	return ws, tx.Commit(ctx)
}
