//go:build smoke

package attachment

import (
	"context"
	"log/slog"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
)

func TestBotImageReadAccess(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	db, err := postgres.ConnectFromEnv(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	m := &Module{db: db, logger: slog.Default()}
	viewer, id := uuid.New(), uuid.New()
	if _, err := db.Exec(ctx, `insert into media_objects(id, object_key, bucket, content_type, size_bytes)
		values ($1, $2, 'test', 'image/png', 1)`, id, id.String()); err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = db.Exec(context.Background(), `delete from media_objects where id = $1`, id) }()
	if m.canAccess(ctx, id, viewer, nil) {
		t.Fatal("unassigned upload visible to other users")
	}
	for _, col := range []string{"assistant_avatar_media_id", "assistant_banner_media_id", "music_bot_avatar_media_id", "music_bot_banner_media_id"} {
		var old *uuid.UUID
		if err := db.QueryRow(ctx, `select `+col+` from server_settings where id`).Scan(&old); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(ctx, `update server_settings set `+col+` = $1 where id`, id); err != nil {
			t.Fatal(err)
		}
		allowed := m.canAccess(ctx, id, viewer, nil)
		if _, err := db.Exec(ctx, `update server_settings set `+col+` = $1 where id`, old); err != nil {
			t.Fatal(err)
		}
		if !allowed || m.canAccess(ctx, id, viewer, nil) {
			t.Fatalf("read access does not follow %s", col)
		}
	}
}
