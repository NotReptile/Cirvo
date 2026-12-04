package realtimebus

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/redis/go-redis/v9"

	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/libs/shared-go/redisstore"
)

type Event struct {
	Event       string `json:"event"`
	WorkspaceID string `json:"workspaceId,omitempty"`
	ChannelID   string `json:"channelId,omitempty"`
	// UserID вЂ” С‚Р°СЂРіРµС‚-СЋР·РµСЂ РґР»СЏ РїСЂРёРІР°С‚РЅС‹С… СЃРѕР±С‹С‚РёР№ (notifications). Р•СЃР»Рё
	// Р·Р°РґР°РЅ, realtime-СЃР°Р±СЃРєСЂР°Р№Р±РµСЂ РјР°СЂС€СЂСѓС‚РёР·РёСЂСѓРµС‚ С‡РµСЂРµР· BroadcastUser
	// РІРјРµСЃС‚Рѕ workspace-fanout.
	UserID  string          `json:"userId,omitempty"`
	Payload json.RawMessage `json:"payload"`
}

type Envelope struct {
	Version     int             `json:"version"`
	Seq         int64           `json:"seq,omitempty"`
	EventID     string          `json:"eventId,omitempty"`
	OccurredAt  string          `json:"occurredAt"`
	Event       string          `json:"event"`
	WorkspaceID string          `json:"workspaceId,omitempty"`
	ChannelID   string          `json:"channelId,omitempty"`
	UserID      string          `json:"userId,omitempty"`
	Payload     json.RawMessage `json:"payload"`
}

type Publisher struct {
	client  *redis.Client
	db      *postgres.Pool
	channel string
}

func NewPublisher(client *redisstore.Client, db *postgres.Pool) *Publisher {
	return &Publisher{client: client.Client, db: db, channel: redisstore.DefaultEventChannel}
}

func (p *Publisher) Publish(ctx context.Context, event Event) error {
	envelope, err := Enqueue(ctx, p.db, event)
	if err != nil {
		return err
	}
	return p.PublishQueued(ctx, envelope)
}

// Enqueue records an event in the same transaction as the state it describes.
// PublishQueued may be called after commit to wake live subscribers immediately.
func Enqueue(ctx context.Context, db interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, event Event) (Envelope, error) {
	if len(event.Payload) == 0 {
		event.Payload = json.RawMessage(`{}`)
	}
	id := uuid.New()
	var envelope Envelope
	var occurred time.Time
	err := db.QueryRow(ctx, `
		insert into realtime_events (event_id, event_type, workspace_id, channel_id, user_id, payload)
		values ($1, $2, nullif($3, '')::uuid, nullif($4, '')::uuid,
		        nullif($5, '')::uuid, $6::jsonb)
		returning seq, occurred_at`, id, event.Event, event.WorkspaceID, event.ChannelID, event.UserID, event.Payload,
	).Scan(&envelope.Seq, &occurred)
	if err != nil {
		return Envelope{}, fmt.Errorf("journal event: %w", err)
	}
	envelope.Version = 2
	envelope.EventID = id.String()
	envelope.OccurredAt = occurred.UTC().Format(time.RFC3339Nano)
	envelope.Event = event.Event
	envelope.WorkspaceID = event.WorkspaceID
	envelope.ChannelID = event.ChannelID
	envelope.UserID = event.UserID
	envelope.Payload = event.Payload
	return envelope, nil
}

func (p *Publisher) PublishQueued(ctx context.Context, envelope Envelope) error {
	raw, err := json.Marshal(envelope)
	if err != nil {
		return fmt.Errorf("marshal event: %w", err)
	}
	if err := p.client.Publish(ctx, p.channel, raw).Err(); err != nil {
		return err
	}
	_, _ = p.db.Exec(ctx, `update realtime_events set published_at = now() where event_id = $1`, envelope.EventID)
	return nil
}

// PublishTransient uses the same visibility checks as journal events, without
// replaying time-sensitive indicators on reconnect or advancing the cursor.
func (p *Publisher) PublishTransient(ctx context.Context, event Event) error {
	raw, err := json.Marshal(Envelope{
		Version: 2, OccurredAt: time.Now().UTC().Format(time.RFC3339Nano),
		Event: event.Event, WorkspaceID: event.WorkspaceID, ChannelID: event.ChannelID,
		UserID: event.UserID, Payload: event.Payload,
	})
	if err != nil {
		return err
	}
	return p.client.Publish(ctx, p.channel, raw).Err()
}

type Subscriber struct {
	client  *redis.Client
	channel string
}

func NewSubscriber(client *redisstore.Client) *Subscriber {
	return &Subscriber{client: client.Client, channel: redisstore.DefaultEventChannel}
}

func (s *Subscriber) Listen(ctx context.Context, handler func(Envelope)) error {
	sub := s.client.Subscribe(ctx, s.channel)
	defer sub.Close()

	ch := sub.Channel()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case msg, ok := <-ch:
			if !ok {
				return fmt.Errorf("redis subscription channel closed")
			}
			var event Envelope
			if err := json.Unmarshal([]byte(msg.Payload), &event); err != nil {
				continue
			}
			handler(event)
		}
	}
}
