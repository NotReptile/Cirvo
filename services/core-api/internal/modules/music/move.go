package music

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/NotReptile/Cirvo/libs/shared-go/channelacl"
	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/ice"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/permission"
)

type moveProblem struct {
	status int
	code   string
	text   string
}

func (p moveProblem) Error() string { return p.text }

var (
	invisibleMusicRoom = moveProblem{http.StatusNotFound, sharedhttp.CodeResourceNotFound, "voice channel not visible"}
	musicMoveDenied    = moveProblem{http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "music move is not allowed"}
	musicRoomArchived  = moveProblem{http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "voice channel is archived"}
	musicBotMoved      = moveProblem{http.StatusConflict, sharedhttp.CodeConflict, "music bot is no longer in the source channel"}
	musicRoomOccupied  = moveProblem{http.StatusConflict, sharedhttp.CodeConflict, "destination already has music"}
)

func (m *Module) handleMove(w http.ResponseWriter, r *http.Request) {
	from, parseErr := uuid.Parse(r.PathValue("channelId"))
	var req struct {
		To           uuid.UUID `json:"toChannelId"`
		MembershipID uuid.UUID `json:"membershipId"`
	}
	if parseErr != nil || sharedhttp.ReadJSON(w, r, &req) != nil ||
		req.To == uuid.Nil || req.To == from || req.MembershipID == uuid.Nil {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid music move")
		return
	}
	if !ice.SFUEnabled() {
		missing(w, r)
		return
	}
	ctx := r.Context()
	sessionID, _ := authctx.SessionID(ctx)
	err := m.move(ctx, authctx.MustUserID(ctx), sessionID, from, req.To, req.MembershipID)
	if err != nil {
		var problem moveProblem
		if errors.As(err, &problem) {
			sharedhttp.WriteError(w, r, problem.status, problem.code, problem.text)
		} else {
			unavailable(w, r)
		}
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *Module) move(ctx context.Context, actor, sessionID, from, to, membershipID uuid.UUID) error {
	tx, err := m.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var enabled bool
	if err := tx.QueryRow(ctx, `select music_enabled from server_settings where id = true for update`).Scan(&enabled); err != nil {
		return err
	}
	if !enabled {
		return invisibleMusicRoom
	}
	rooms := []uuid.UUID{from, to}
	visibility, err := channelacl.VisibleChannels(ctx, tx, rooms, []uuid.UUID{actor})
	if err != nil {
		return err
	}
	if !visibility[actor][from] || !visibility[actor][to] {
		return invisibleMusicRoom
	}
	workspaceID, err := lockMusicRooms(ctx, tx, rooms)
	if err != nil {
		return err
	}
	visibility, err = channelacl.VisibleChannels(ctx, tx, rooms, []uuid.UUID{actor})
	if err != nil {
		return err
	}
	if !visibility[actor][from] || !visibility[actor][to] {
		return invisibleMusicRoom
	}
	role, err := permission.LoadWorkspace(ctx, tx, workspaceID, actor)
	if err != nil {
		return err
	}
	if !role.Allows(permission.VoiceMoveMembers) {
		return musicMoveDenied
	}

	// Match the room lock order used by the SFU and by membership changes.
	if _, err := tx.Exec(ctx, `select sync_voice_music_room(room.id)
		from (select id from channels where id = any($1) order by id) room`, rooms); err != nil {
		return err
	}
	var occupied bool
	if err := tx.QueryRow(ctx, `select exists(select 1 from voice_music_playback where channel_id = $1)`, to).Scan(&occupied); err != nil {
		return err
	}
	if occupied {
		return musicRoomOccupied
	}
	tag, err := tx.Exec(ctx, `update voice_music_playback set
		channel_id = $2, requester_session_id = $3, request_id = gen_random_uuid(),
		bot_membership_id = gen_random_uuid(), bot_joined_at = clock_timestamp(),
		position_ms = coalesce(checkpoint_ms, voice_music_position(position_ms, active_since, clock_timestamp())),
		active_since = null, checkpoint_ms = null, idle_until = null, requested_at = clock_timestamp()
		where channel_id = $1 and bot_membership_id = $4`, from, to, sessionID, membershipID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return musicBotMoved
	}
	if _, err := tx.Exec(ctx, `update voice_music_queue set requester_session_id = $2 where channel_id = $1`, to, sessionID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `select sync_voice_music_room($1)`, to); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func lockMusicRooms(ctx context.Context, tx pgx.Tx, rooms []uuid.UUID) (uuid.UUID, error) {
	rows, err := tx.Query(ctx, `select workspace_id, kind, archived_at from channels
		where id = any($1) order by id for no key update`, rooms)
	if err != nil {
		return uuid.Nil, err
	}
	defer rows.Close()
	var workspaceID uuid.UUID
	count := 0
	for rows.Next() {
		var workspace *uuid.UUID
		var kind string
		var archived *time.Time
		if err := rows.Scan(&workspace, &kind, &archived); err != nil {
			return uuid.Nil, err
		}
		if kind != "voice" || workspace == nil || (count > 0 && workspaceID != *workspace) {
			return uuid.Nil, invisibleMusicRoom
		}
		if archived != nil {
			return uuid.Nil, musicRoomArchived
		}
		workspaceID = *workspace
		count++
	}
	if err := rows.Err(); err != nil {
		return uuid.Nil, err
	}
	if count != len(rooms) {
		return uuid.Nil, invisibleMusicRoom
	}
	return workspaceID, nil
}
