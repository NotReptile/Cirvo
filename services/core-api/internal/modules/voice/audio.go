package voice

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/NotReptile/Cirvo/libs/shared-go/channelacl"
	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/libs/shared-go/realtimebus"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
)

// AudioStatus reports manual switches only. It never contains voice activity,
// tracks or server moderation, which has an independent revision.
type AudioStatus struct {
	SelfMuted     bool  `json:"selfMuted"`
	SelfDeafened  bool  `json:"selfDeafened"`
	AudioRevision int64 `json:"audioRevision"`
}

type audioUpdate struct {
	MembershipID uuid.UUID `json:"membershipId"`
	AudioStatus
}

func (m *Module) handleAudio(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	userID := authctx.MustUserID(ctx)
	sessionID, ok := authctx.SessionID(ctx)
	if !ok {
		sharedhttp.WriteError(w, r, http.StatusUnauthorized, sharedhttp.CodeAuthenticationFailed, "no session")
		return
	}
	channelID, ok := parseUUID(r, "channelId")
	var body struct {
		MembershipID  uuid.UUID `json:"membershipId"`
		LeaseOwner    uuid.UUID `json:"leaseOwner"`
		SelfMuted     *bool     `json:"selfMuted"`
		SelfDeafened  *bool     `json:"selfDeafened"`
		AudioRevision int64     `json:"audioRevision"`
	}
	if !ok || sharedhttp.ReadJSON(w, r, &body) != nil || body.MembershipID == uuid.Nil || body.LeaseOwner == uuid.Nil ||
		body.SelfMuted == nil || body.SelfDeafened == nil || body.AudioRevision <= 0 || body.AudioRevision > 1<<53-1 {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid audio status")
		return
	}
	tx, err := m.db.Begin(ctx)
	if err != nil {
		m.writeTransitionError(w, r, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	visible, err := channelacl.VisibleChannels(ctx, tx, []uuid.UUID{channelID}, []uuid.UUID{userID})
	if err != nil {
		m.writeTransitionError(w, r, err)
		return
	}
	if !visible[userID][channelID] {
		m.writeTransitionError(w, r, channelNotVisible)
		return
	}

	// Serialise against a move, a disconnect and any older request still arriving
	// after a retry. The private owner proves this is the original client of the
	// current membership, not another window using the same login session.
	var workspaceID uuid.UUID
	var changed bool
	err = tx.QueryRow(ctx, `with active as (
    select cp.session_id,c.workspace_id,cp.self_muted,cp.self_deafened,cp.audio_revision
    from channel_participants cp
    join channels c on c.id=cp.channel_id
    join user_sessions s on s.id=cp.session_id and s.user_id=cp.user_id
    join users u on u.id=cp.user_id
    join workspace_members wm on wm.workspace_id=c.workspace_id and wm.user_id=cp.user_id
    where cp.session_id=$1 and cp.user_id=$2 and cp.channel_id=$3 and cp.membership_id=$4 and cp.lease_owner=$5
    and c.kind='voice' and c.archived_at is null and not u.must_change_password and u.banned_at is null
    and s.revoked_at is null and s.refresh_expires_at>clock_timestamp()
    and cp.lease_expires_at>clock_timestamp()
    for update of cp
  ), applied as (
    update channel_participants cp set self_muted=$6, self_deafened=$7, audio_revision=$8
    from active a where cp.session_id=a.session_id and cp.membership_id=$4 and a.audio_revision<$8
    returning a.self_muted<>$6 or a.self_deafened<>$7 as changed
  ) select workspace_id,coalesce((select changed from applied),false) from active`,
		sessionID, userID, channelID, body.MembershipID, body.LeaseOwner, *body.SelfMuted, *body.SelfDeafened, body.AudioRevision,
	).Scan(&workspaceID, &changed)
	if errors.Is(err, pgx.ErrNoRows) {
		m.writeTransitionError(w, r, participantMoved)
		return
	}
	if err != nil {
		m.writeTransitionError(w, r, err)
		return
	}
	var events []realtimebus.Event
	if changed {
		// No target user, lease or client payload is ever copied to the journal.
		payload, err := json.Marshal(audioUpdate{
			MembershipID: body.MembershipID,
			AudioStatus:  AudioStatus{SelfMuted: *body.SelfMuted, SelfDeafened: *body.SelfDeafened, AudioRevision: body.AudioRevision},
		})
		if err != nil {
			m.writeTransitionError(w, r, err)
			return
		}
		events = []realtimebus.Event{{Event: "voice.audio_updated", WorkspaceID: workspaceID.String(), ChannelID: channelID.String(), Payload: payload}}
	}
	if err := m.commitEvents(ctx, tx, events); err != nil {
		m.writeTransitionError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
