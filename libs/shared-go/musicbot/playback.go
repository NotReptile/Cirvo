package musicbot

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Virtual identities are scoped to the music source and voice room. They
// cannot authenticate or be used as credentials for a RuCord session.
var userID = uuid.MustParse("0779dbe8-a04c-5f07-a449-75a77449696c")

const DefaultName = "Lyra"

type Participant struct {
	UserID       string    `json:"userId"`
	SessionID    string    `json:"sessionId"`
	MembershipID string    `json:"membershipId"`
	Username     string    `json:"username"`
	DisplayName  string    `json:"displayName"`
	JoinedAt     time.Time `json:"joinedAt"`
	Bot          string    `json:"bot"`
}

func IsUser(id uuid.UUID) bool { return id == userID }

func MusicParticipant(membershipID uuid.UUID, joinedAt time.Time) Participant {
	return Participant{
		UserID: userID.String(), SessionID: membershipID.String(),
		MembershipID: membershipID.String(),
		Username:     "music", DisplayName: DefaultName, JoinedAt: joinedAt, Bot: "music",
	}
}

type Querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func ActiveParticipant(ctx context.Context, db Querier, channelID uuid.UUID) (*Participant, error) {
	var since time.Time
	var membershipID uuid.UUID
	var name string
	err := db.QueryRow(ctx, `select p.bot_joined_at, p.bot_membership_id, s.music_bot_name from voice_music_playback p
		join server_settings s on s.id and s.music_enabled
		where p.channel_id = $1 and (p.idle_until is null or p.idle_until > now())`, channelID).Scan(&since, &membershipID, &name)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	participant := MusicParticipant(membershipID, since)
	participant.DisplayName = name
	return &participant, nil
}

// Advance moves the next queued recording into the current slot. The request
// check prevents a completed player from overwriting a later user action.
func Advance(ctx context.Context, tx pgx.Tx, channelID, expectedID uuid.UUID) error {
	return advance(ctx, tx, channelID, expectedID, uuid.Nil)
}

// PlayQueued replaces the current recording with one specific queued occurrence.
// A stale selection is harmless, including a retry after a successful promotion.
func PlayQueued(ctx context.Context, tx pgx.Tx, channelID, entryID uuid.UUID) error {
	if entryID == uuid.Nil {
		return errors.New("missing queue entry")
	}
	return advance(ctx, tx, channelID, uuid.Nil, entryID)
}

func advance(ctx context.Context, tx pgx.Tx, channelID, expectedID, entryID uuid.UUID) error {
	var currentID uuid.UUID
	err := tx.QueryRow(ctx, `select request_id from voice_music_playback
		where channel_id = $1 for update`, channelID).Scan(&currentID)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && expectedID != uuid.Nil && currentID != expectedID) {
		return nil
	}
	if err != nil {
		return err
	}
	var selected *uuid.UUID
	if entryID != uuid.Nil {
		selected = &entryID
	}
	tag, err := tx.Exec(ctx, `with next as (
			delete from voice_music_queue where channel_id = $1 and sequence = (
				select sequence from voice_music_queue where channel_id = $1
				  and ($2::uuid is null or request_id = $2) order by sequence limit 1
			) returning request_id, requester_session_id, track_id, title, source, location, artwork, duration_ms, contributor_id
		)
		update voice_music_playback p set request_id = next.request_id,
			requester_session_id = next.requester_session_id, track_id = next.track_id,
			contributor_id = next.contributor_id,
			title = next.title, source = next.source, location = next.location, artwork = next.artwork, duration_ms = next.duration_ms,
			requested_at = now(), active_since = null, checkpoint_ms = null, position_ms = 0, paused = false
		from next where p.channel_id = $1`, channelID, selected)
	if err != nil || tag.RowsAffected() != 0 || selected != nil {
		return err
	}
	_, err = tx.Exec(ctx, `delete from voice_music_playback where channel_id = $1`, channelID)
	return err
}
