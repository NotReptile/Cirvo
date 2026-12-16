package workspace

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
)

// WelcomeTarget проверяет принадлежность канала и участника серверу в момент
// отправки. Отсутствие канала приветствия или участника — штатный случай.
func WelcomeTarget(ctx context.Context, db *postgres.Pool, workspaceID, userID uuid.UUID) (uuid.UUID, string, error) {
	var channelID uuid.UUID
	var name string
	err := db.QueryRow(ctx, `
		select c.id, coalesce(nullif(btrim(u.display_name), ''), u.username)
		from workspaces w
		join channels c on c.id = w.welcome_channel_id and c.workspace_id = w.id and c.kind = 'text'
		join workspace_members wm on wm.workspace_id = w.id and wm.user_id = $2
		join users u on u.id = wm.user_id
		where w.id = $1`, workspaceID, userID).Scan(&channelID, &name)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, "", nil
	}
	return channelID, name, err
}
