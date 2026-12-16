//go:build smoke

package retention

import (
	"context"
	"log/slog"
	"testing"

	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestSweepPreservesCustomization(t *testing.T) {
	ctx := context.Background()
	base, err := postgres.ConnectFromEnv(ctx)
	if err != nil {
		t.Fatal(err)
	}
	config := base.Config()
	base.Close()
	config.MaxConns = 1 // all fixture tables are private to this connection
	conn, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	db := &postgres.Pool{Pool: conn}
	_, err = db.Exec(ctx, `
		create temporary table media_objects(id uuid primary key default gen_random_uuid(), object_key text unique, size_bytes bigint default 1, created_at timestamptz default now() - interval '2 days');
		create temporary table users(avatar_media_id uuid references media_objects on delete set null, banner_media_id uuid references media_objects on delete set null, call_card_media_id uuid references media_objects on delete set null);
		create temporary table workspaces(avatar_media_id uuid references media_objects on delete set null);
		create temporary table server_settings(id bool, assistant_avatar_media_id uuid, assistant_banner_media_id uuid,
			music_bot_avatar_media_id uuid, music_bot_banner_media_id uuid);
		create temporary table channel_emojis(media_id uuid references media_objects on delete cascade);
		create temporary table message_attachments(media_id uuid references media_objects on delete cascade);
		insert into media_objects(object_key) values ('avatar'),('banner'),('card'),('workspace'),('emoji'),('attachment'),('unused');
		insert into users select a.id,b.id,c.id from media_objects a,media_objects b,media_objects c where a.object_key='avatar' and b.object_key='banner' and c.object_key='card';
		insert into workspaces select id from media_objects where object_key='workspace';
		insert into media_objects(object_key) values ('assistantIcon'),('assistantCover'),('musicIcon'),('musicCover');
		insert into server_settings select true,a.id,b.id,c.id,d.id from media_objects a,media_objects b,media_objects c,media_objects d
			where a.object_key='assistantIcon' and b.object_key='assistantCover' and c.object_key='musicIcon' and d.object_key='musicCover';
		insert into channel_emojis select id from media_objects where object_key='emoji';
		insert into message_attachments select id from media_objects where object_key='attachment';`)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []Settings{{}, {StorageQuotaBytes: 1}} {
		stats, err := Sweep(ctx, slog.Default(), db, nil, s)
		if err != nil || stats.MediaDeleted != 1 {
			t.Fatalf("sweep %+v: stats %+v, error %v", s, stats, err)
		}
	}
	var avatar uuid.UUID
	err = db.QueryRow(ctx, `select u.avatar_media_id from users u, workspaces w, channel_emojis e
		where u.avatar_media_id is not null and u.banner_media_id is not null and u.call_card_media_id is not null
			and w.avatar_media_id is not null and e.media_id is not null`).Scan(&avatar)
	if err != nil {
		t.Fatal(err)
	}
	// A stale candidate must be checked again after acquiring the media lock.
	for _, predicate := range []string{orphanMedia, disposableMedia} {
		if removed, err := removeBlobAndRow(ctx, slog.Default(), db, nil, avatar, "avatar", predicate); err != nil || removed {
			t.Fatalf("removed assigned avatar: %t, %v", removed, err)
		}
	}
}
