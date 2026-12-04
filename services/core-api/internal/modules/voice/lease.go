package voice

import (
	"context"
	"time"

	"github.com/google/uuid"

	"github.com/NotReptile/Cirvo/libs/shared-go/voicemembership"
)

const sweepInterval = 15 * time.Second

// RunLeaseSweep lets existing SFU connections establish their leases during a
// rolling upgrade. Unmanaged mesh sessions retain the old auth-presence grace.
func (m *Module) RunLeaseSweep(ctx context.Context) {
	legacyGrace := time.NewTimer(voicemembership.Lifetime)
	defer legacyGrace.Stop()
	ticker := time.NewTicker(sweepInterval)
	defer ticker.Stop()
	reapLegacySFU := false
	for {
		select {
		case <-ctx.Done():
			return
		case <-legacyGrace.C:
			reapLegacySFU = m.limit == sfuLimit
		case <-ticker.C:
			sweepCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			if err := m.sweepExpiredMemberships(sweepCtx, reapLegacySFU); err != nil && ctx.Err() == nil {
				m.logger.Warn("voice lease cleanup failed", "error", err)
			}
			cancel()
		}
	}
}

func (m *Module) sweepExpiredMemberships(ctx context.Context, reapLegacySFU bool) error {
	rows, err := m.db.Query(ctx, `with expired as (
		select cp.session_id, cp.membership_id from channel_participants cp
		join user_sessions s on s.id = cp.session_id
		join users u on u.id = cp.user_id
		where s.revoked_at is not null or s.refresh_expires_at <= now()
		  or u.banned_at is not null or u.must_change_password
		  or cp.lease_expires_at <= now()
		  or (cp.lease_expires_at is null and (
		    ($1 and cp.joined_at <= now() - $2::integer * interval '1 second')
		    or (s.last_seen_at <= now() - interval '6 minutes' and cp.joined_at <= now() - interval '1 minute')
		  ))
		order by cp.joined_at limit 100 for update of cp skip locked
	), removed as (
		delete from channel_participants cp using expired
		where cp.session_id = expired.session_id and cp.membership_id = expired.membership_id
		returning cp.channel_id, cp.user_id, cp.session_id, cp.membership_id
	) select c.workspace_id, r.channel_id, r.user_id, r.session_id, r.membership_id
	  from removed r join channels c on c.id = r.channel_id where c.workspace_id is not null`,
		reapLegacySFU, int(voicemembership.Lifetime/time.Second))
	if err != nil {
		return err
	}
	type departure struct{ workspaceID, channelID, userID, sessionID, membershipID uuid.UUID }
	var departed []departure
	for rows.Next() {
		var d departure
		if err := rows.Scan(&d.workspaceID, &d.channelID, &d.userID, &d.sessionID, &d.membershipID); err != nil {
			rows.Close()
			return err
		}
		departed = append(departed, d)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, d := range departed {
		m.broadcast("voice.left", d.workspaceID, d.channelID, participantEnvelope{
			ChannelID: d.channelID.String(), UserID: d.userID.String(),
			SessionID: d.sessionID.String(), MembershipID: d.membershipID.String(),
		})
	}
	return nil
}
