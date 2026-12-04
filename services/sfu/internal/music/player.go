package music

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"

	"github.com/NotReptile/Cirvo/libs/shared-go/musicbot"
	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/sfu/internal/rtc"
)

type Player struct {
	db      *postgres.Pool
	manager *rtc.Manager
	logger  *slog.Logger
	dir     string
}

func NewPlayer(db *postgres.Pool, manager *rtc.Manager, logger *slog.Logger, dir string) *Player {
	return &Player{db: db, manager: manager, logger: logger, dir: dir}
}

type request struct {
	channelID, membershipID, id uuid.UUID
	track                       musicbot.Track
	catalog                     string
	position                    int
}

type playback struct {
	requestID uuid.UUID
	cancel    context.CancelFunc
	done      chan struct{}
	progress  *atomic.Int64
	saved     int64
}

func (p *Player) Run(ctx context.Context) {
	active := make(map[uuid.UUID]playback)
	defer func() {
		for _, playing := range active {
			playing.cancel()
		}
		for _, playing := range active {
			<-playing.done
		}
	}()
	ticker := time.NewTicker(700 * time.Millisecond)
	defer ticker.Stop()
	var loggedDBError bool
	var restored bool
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			queryCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
			if !restored {
				err := p.restore(queryCtx)
				if err != nil {
					cancel()
					if !loggedDBError {
						p.logger.Warn("music state unavailable on startup")
					}
					loggedDBError = true
					continue
				}
				restored = true
			}
			p.checkpoint(queryCtx, active)
			wanted, err := p.requests(queryCtx)
			cancel()
			if err != nil {
				if !loggedDBError {
					p.logger.Warn("music queue unavailable")
				}
				loggedDBError = true
				clear(wanted)
			} else {
				loggedDBError = false
			}
			for channelID, playing := range active {
				select {
				case <-playing.done:
					delete(active, channelID)
					// The snapshot may have been taken just before this request
					// was removed. Wait for the next poll before considering it.
					if req, ok := wanted[channelID]; ok && req.id == playing.requestID {
						delete(wanted, channelID)
					}
				default:
					if req, ok := wanted[channelID]; !ok || req.id != playing.requestID || !p.manager.HasPeers(channelID) {
						playing.cancel()
					}
				}
			}
			for channelID, req := range wanted {
				if _, busy := active[channelID]; busy || !p.manager.HasPeers(channelID) {
					continue
				}
				playWindow := 25 * time.Minute
				if req.track.Source == musicbot.Remote && musicbot.IsSearchCatalog(req.catalog) {
					playWindow += 90 * time.Second
				}
				playCtx, stop := context.WithTimeout(ctx, playWindow)
				done := make(chan struct{})
				progress := &atomic.Int64{}
				progress.Store(-1)
				active[channelID] = playback{requestID: req.id, cancel: stop, done: done, progress: progress, saved: -1}
				go func() {
					defer close(done)
					defer stop()
					p.runRequest(playCtx, req, progress)
				}()
			}
		}
	}
}

func (p *Player) restore(ctx context.Context) error {
	// All rooms belong to this SFU instance in single-node deployments.
	// Use the last persisted packet position, excluding time spent offline.
	_, err := p.db.Exec(ctx, `update voice_music_playback set
		position_ms = coalesce(checkpoint_ms, position_ms), checkpoint_ms = null, active_since = null,
		request_id = gen_random_uuid(), requested_at = clock_timestamp()
		where active_since is not null`)
	return err
}

func (p *Player) checkpoint(ctx context.Context, active map[uuid.UUID]playback) {
	for room, current := range active {
		position := current.progress.Load()
		if position >= 0 && position != current.saved {
			_, err := p.db.Exec(ctx, `update voice_music_playback set checkpoint_ms = $3
				where channel_id = $1 and request_id = $2 and active_since is not null`, room, current.requestID, position)
			if err == nil {
				current.saved = position
				active[room] = current
			}
		}
	}
}

func (p *Player) requests(ctx context.Context) (map[uuid.UUID]request, error) {
	if _, err := p.db.Exec(ctx, `delete from voice_music_playback p
		using server_settings s, channels c
		where s.id and c.id = p.channel_id and
			(not s.music_enabled or c.archived_at is not null)`); err != nil {
		return nil, err
	}
	if _, err := p.db.Exec(ctx, `select sync_voice_music_room(p.channel_id)
		from (select channel_id from voice_music_playback order by channel_id) p`); err != nil {
		return nil, err
	}
	rows, err := p.db.Query(ctx, `select p.channel_id, p.bot_membership_id, p.request_id,
		p.track_id, p.title, p.source, p.location,
		s.music_catalog_url, coalesce(p.checkpoint_ms, p.position_ms)
		from voice_music_playback p join channels c on c.id = p.channel_id
		join server_settings s on s.id and s.music_enabled
		where c.archived_at is null and c.kind = 'voice' and not p.paused and p.idle_until is null`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[uuid.UUID]request)
	for rows.Next() {
		var req request
		if err := rows.Scan(&req.channelID, &req.membershipID, &req.id,
			&req.track.ID, &req.track.Title, &req.track.Source, &req.track.Location, &req.catalog, &req.position); err != nil {
			return nil, err
		}
		out[req.channelID] = req
	}
	return out, rows.Err()
}

func (p *Player) runRequest(ctx context.Context, req request, progress *atomic.Int64) {
	if err := p.play(ctx, req, progress); err != nil && ctx.Err() == nil {
		p.logger.Warn("music track did not play", "channel", req.channelID)
	}
	cleanup, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if errors.Is(ctx.Err(), context.Canceled) {
		// A move, pause, seek or empty room has already invalidated this
		// run. If it was only an SFU disconnect, retain the last packet.
		_, _ = p.db.Exec(cleanup, `update voice_music_playback set
			position_ms = case when $3::integer >= 0 then $3 else position_ms end,
			checkpoint_ms = null, active_since = null, requested_at = clock_timestamp()
			where channel_id = $1 and request_id = $2`, req.channelID, req.id, progress.Load())
		return
	}
	tx, err := p.db.Begin(cleanup)
	if err != nil {
		return
	}
	defer func() { _ = tx.Rollback(cleanup) }()
	if err = musicbot.Advance(cleanup, tx, req.channelID, req.id); err == nil {
		_ = tx.Commit(cleanup)
	}
}

func (p *Player) play(ctx context.Context, req request, progress *atomic.Int64) error {
	startWindow := 15 * time.Second
	if req.track.Source == musicbot.Remote && musicbot.IsSearchCatalog(req.catalog) {
		startWindow = 90 * time.Second
	}
	startCtx, cancel := context.WithTimeout(ctx, startWindow)
	defer cancel()
	// The stream body inherits the full playback context. Cancel an opening
	// request that exceeds the startup budget without shortening playback.
	streamCtx, stopStream := context.WithCancel(ctx)
	defer stopStream()
	stopAtDeadline := context.AfterFunc(startCtx, stopStream)
	defer stopAtDeadline()
	audio, err := musicbot.Open(streamCtx, p.dir, req.catalog, req.track)
	if err != nil {
		return err
	}
	defer audio.Close()
	opus, err := newOpusStream(audio)
	if err != nil {
		return err
	}
	first, position, err := opus.seek(time.Duration(req.position) * time.Millisecond)
	if err != nil {
		return err
	}
	if _, err := opusSamples(first); err != nil {
		return err
	}
	local, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{
		MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2,
		SDPFmtpLine: "minptime=10;useinbandfec=1",
	}, req.id.String(), req.membershipID.String())
	if err != nil {
		return err
	}
	track := &musicTrack{TrackLocalStaticRTP: local, ready: make(chan struct{})}
	unpublish, err := p.manager.PublishMusic(req.channelID, req.membershipID, track)
	if err != nil {
		return err
	}
	defer unpublish()
	select {
	case <-startCtx.Done():
		return startCtx.Err()
	case <-track.ready:
	}
	tag, err := p.db.Exec(startCtx, `update voice_music_playback p
		set active_since = clock_timestamp(), position_ms = $3, checkpoint_ms = $3
		from server_settings s, channels c
		where p.channel_id = $1 and p.request_id = $2 and s.id and s.music_enabled
			and c.id = p.channel_id and c.archived_at is null and not p.paused and p.idle_until is null`,
		req.channelID, req.id, position.Milliseconds())
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errors.New("music run was replaced")
	}
	stopAtDeadline()
	cancel()
	return streamOpus(ctx, opus, first, position, progress, track.WriteRTP)
}

type musicTrack struct {
	*webrtc.TrackLocalStaticRTP
	ready chan struct{}
	once  sync.Once
}

func (t *musicTrack) Bind(ctx webrtc.TrackLocalContext) (webrtc.RTPCodecParameters, error) {
	codec, err := t.TrackLocalStaticRTP.Bind(ctx)
	if err == nil {
		t.once.Do(func() { close(t.ready) })
	}
	return codec, err
}

func streamOpus(ctx context.Context, opus *opusStream, packet []byte, position time.Duration, progress *atomic.Int64, write func(*rtp.Packet) error) error {
	timestamp := rand.Uint32()
	sequence := uint16(rand.Uint32())
	next := time.Now()
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
		}
		samples, err := opusSamples(packet)
		if err != nil {
			return err
		}
		if err := write(&rtp.Packet{Header: rtp.Header{
			Version: 2, SequenceNumber: sequence, Timestamp: timestamp,
		}, Payload: packet}); err != nil {
			return err
		}
		sequence++
		timestamp += samples
		duration := packetDuration(samples)
		position += duration
		progress.Store(min(1500000, position.Milliseconds()))
		next = next.Add(duration)
		// Keep the last packet published for its full duration at EOF.
		packet, err = opus.packet()
		if err != nil && !errors.Is(err, io.EOF) {
			return err
		}
		if wait := time.Until(next); wait <= 0 {
			next = time.Now()
		}
		timer.Reset(time.Until(next))
		if errors.Is(err, io.EOF) {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-timer.C:
				return nil
			}
		}
	}
}
