// Package voicemembership maintains the lease of an exact voice membership.
package voicemembership

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
)

const Lifetime = 90 * time.Second

type Execer interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

// Renew only extends the same generation. Mesh supplies the private client
// owner; the SFU already proved membership via the one-use media ticket.
func Renew(ctx context.Context, db Execer, userID, sessionID, membershipID uuid.UUID, owner *uuid.UUID) (bool, error) {
	tag, err := db.Exec(ctx, `update channel_participants cp
		set lease_expires_at = clock_timestamp() + $5::integer * interval '1 second'
		from user_sessions s join users u on u.id = s.user_id
		where cp.session_id = $1 and cp.membership_id = $2 and cp.user_id = $3
		and s.id = cp.session_id and s.user_id = cp.user_id
		and s.revoked_at is null and s.refresh_expires_at > clock_timestamp()
		and not u.must_change_password and u.banned_at is null
		and ($4::uuid is null or cp.lease_owner = $4)
		and (cp.lease_expires_at is null or cp.lease_expires_at > clock_timestamp())`,
		sessionID, membershipID, userID, owner, int(Lifetime/time.Second))
	return err == nil && tag.RowsAffected() == 1, err
}
