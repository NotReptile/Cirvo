package role

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/core-api/internal/assistant"
)

// AssistantMembership projects the workspace role without introducing a user
// or a row in workspace_role_members.
func AssistantMembership(ctx context.Context, db *postgres.Pool, workspaceID uuid.UUID) (time.Time, bool, error) {
	var joinedAt time.Time
	err := db.QueryRow(ctx, `select created_at from workspace_roles where workspace_id = $1 and bot_key = $2`,
		workspaceID, assistant.Identity).Scan(&joinedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return time.Time{}, false, nil
	}
	return joinedAt, err == nil, err
}
