package music

import (
	"context"
	"errors"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/libs/shared-go/musicbot"
	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/channel"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/ice"
	"github.com/NotReptile/Cirvo/services/core-api/internal/routing"
	"github.com/NotReptile/Cirvo/services/core-api/internal/serversettings"
)

type Module struct {
	db          *postgres.Pool
	localDir    string
	remoteSlots chan struct{}
	mu          sync.Mutex
	cacheURL    string
	cacheFolder string
	cacheAt     time.Time
	tracks      []musicbot.Track
	library     *libraryControl
}

func NewModule(db *postgres.Pool) *Module {
	return &Module{db: db, localDir: os.Getenv("CIRVO_MUSIC_LIBRARY_DIR"), remoteSlots: make(chan struct{}, 4),
		library: newLibraryControl(os.Getenv("CIRVO_MUSIC_CONTROL_SOCKET"))}
}

func (m *Module) RegisterRoutes(router routing.Router) {
	router.Protected("GET /api/v1/music/config", m.handleConfig)
	router.Protected("GET /api/v1/channels/{channelId}/music", m.handleSearch)
	router.Protected("GET /api/v1/channels/{channelId}/music/covers/{key}", m.handleCover)
	router.Protected("PUT /api/v1/channels/{channelId}/music", m.handlePlay)
	router.Protected("PATCH /api/v1/channels/{channelId}/music", m.handleControl)
	router.Protected("DELETE /api/v1/channels/{channelId}/music", m.handleStop)
	router.Protected("DELETE /api/v1/channels/{channelId}/music/library/{trackId}", m.handleRemoveRecording)
	router.Protected("POST /api/v1/channels/{channelId}/music/move", m.handleMove)
}

func (m *Module) handleConfig(w http.ResponseWriter, r *http.Request) {
	cfg, err := serversettings.LoadBots(r.Context(), m.db)
	if err != nil {
		unavailable(w, r)
		return
	}
	sharedhttp.WriteJSON(w, http.StatusOK, struct {
		libraryOptions
		serversettings.MusicArtwork
		Enabled        bool    `json:"enabled"`
		MusicBotName   *string `json:"musicBotName"`
		MusicBotBanner *string `json:"musicBotBanner"`
	}{libraryOptions: publicLibraryOptions(cfg, m.librarySnapshot(r.Context())), MusicArtwork: cfg.MusicArtwork,
		Enabled: cfg.MusicEnabled && ice.SFUEnabled(), MusicBotName: cfg.MusicBotName, MusicBotBanner: cfg.MusicBotBanner})
}

func (m *Module) authorize(w http.ResponseWriter, r *http.Request) (uuid.UUID, uuid.UUID, serversettings.Bots, bool) {
	ctx := r.Context()
	cfg, err := serversettings.LoadBots(ctx, m.db)
	if err != nil {
		unavailable(w, r)
		return uuid.Nil, uuid.Nil, cfg, false
	}
	channelID, parseErr := uuid.Parse(r.PathValue("channelId"))
	if !cfg.MusicEnabled || !ice.SFUEnabled() || parseErr != nil {
		missing(w, r)
		return uuid.Nil, uuid.Nil, cfg, false
	}
	userID := authctx.MustUserID(ctx)
	sessionID, _ := authctx.SessionID(ctx)
	scope, ok := channel.Resolve(ctx, m.db, channelID, userID)
	if !ok || scope.Kind != "voice" {
		missing(w, r)
		return uuid.Nil, uuid.Nil, cfg, false
	}
	var active bool
	err = m.db.QueryRow(ctx, `select exists(select 1 from channel_participants p
		join channels c on c.id = p.channel_id
		where p.channel_id = $1 and p.session_id = $2 and p.user_id = $3
			and c.archived_at is null and (p.lease_expires_at is null or p.lease_expires_at > now()))`, channelID, sessionID, userID).Scan(&active)
	if err != nil {
		unavailable(w, r)
		return uuid.Nil, uuid.Nil, cfg, false
	}
	if !active {
		sharedhttp.WriteError(w, r, http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "join voice channel first")
		return uuid.Nil, uuid.Nil, cfg, false
	}
	return channelID, sessionID, cfg, true
}

func (m *Module) handleCover(w http.ResponseWriter, r *http.Request) {
	_, _, cfg, ok := m.authorize(w, r)
	if !ok {
		return
	}
	key := r.PathValue("key")
	if video, ok := strings.CutPrefix(key, "video:"); ok {
		data, err := musicbot.ReadVideoCover(r.Context(), cfg.MusicCatalogURL, video)
		if err != nil {
			missing(w, r)
			return
		}
		writeCover(w, data)
		return
	}
	if len(key) != 64 {
		missing(w, r)
		return
	}
	tracks, err := m.catalog(r.Context(), cfg)
	if err != nil {
		unavailable(w, r)
		return
	}
	for _, track := range tracks {
		if track.Source != musicbot.Local || track.Artwork != "library:"+key {
			continue
		}
		data, err := musicbot.ReadCover(m.localDir, track.CoverPath)
		if err != nil {
			break
		}
		writeCover(w, data)
		return
	}
	missing(w, r)
}

func writeCover(w http.ResponseWriter, data []byte) {
	w.Header().Set("Content-Type", "image/webp")
	w.Header().Set("Cache-Control", "private, max-age=300")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = w.Write(data)
}

func (m *Module) handleSearch(w http.ResponseWriter, r *http.Request) {
	channelID, _, cfg, ok := m.authorize(w, r)
	if !ok {
		return
	}
	query := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("query")))
	if len(query) > 160 {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "query too long")
		return
	}
	var tracks []musicbot.Track
	var onlineUnavailable bool
	library := m.librarySnapshot(r.Context())
	if r.URL.Query().Has("query") {
		var err error
		tracks, err = m.catalog(r.Context(), cfg)
		if err != nil {
			unavailable(w, r)
			return
		}
		online, err := m.searchOnline(r.Context(), cfg.MusicCatalogURL, query)
		onlineUnavailable = err != nil || online.AudioUnavailable
		if len(online.Tracks) > 0 {
			// The catalog cache may be shared by concurrent requests.
			tracks = append(append([]musicbot.Track(nil), tracks...), online.Tracks...)
		}
	}
	type currentTrack struct {
		musicbot.Track
		Position int64      `json:"positionMs"`
		Started  *time.Time `json:"startedAt,omitempty"`
		State    string     `json:"state"`
	}
	var current currentTrack
	err := m.db.QueryRow(r.Context(), `select track_id, title, source, artwork, duration_ms, request_id::text, position_ms, active_since,
		case when paused then 'paused' when active_since is null then 'loading' else 'playing' end
		from voice_music_playback where channel_id = $1`, channelID).
		Scan(&current.ID, &current.Title, &current.Source, &current.Artwork, &current.DurationMS, &current.EntryID, &current.Position, &current.Started, &current.State)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		unavailable(w, r)
		return
	}
	limit := 40
	if query == "" && r.URL.Query().Get("library") == "all" {
		limit = len(tracks)
	}
	result := struct {
		libraryOptions
		Items             []musicbot.Track `json:"items"`
		Playing           *currentTrack    `json:"playing,omitempty"`
		Queue             []musicbot.Track `json:"queue"`
		OnlineUnavailable bool             `json:"onlineUnavailable,omitempty"`
		LibraryRevision   string           `json:"libraryRevision,omitempty"`
		Downloads         []download       `json:"downloads,omitempty"`
	}{libraryOptions: publicLibraryOptions(cfg, library),
		Items: musicbot.Search(tracks, query, limit), Queue: make([]musicbot.Track, 0), OnlineUnavailable: onlineUnavailable,
		LibraryRevision: library.Revision}
	if err == nil {
		result.Playing = &current
		rows, err := m.db.Query(r.Context(), `select track_id, title, source, artwork, duration_ms, request_id::text from voice_music_queue
			where channel_id = $1 order by sequence`, channelID)
		if err != nil {
			unavailable(w, r)
			return
		}
		defer rows.Close()
		for rows.Next() {
			var track musicbot.Track
			if err := rows.Scan(&track.ID, &track.Title, &track.Source, &track.Artwork, &track.DurationMS, &track.EntryID); err != nil {
				unavailable(w, r)
				return
			}
			result.Queue = append(result.Queue, track)
		}
		if rows.Err() != nil {
			unavailable(w, r)
			return
		}
	}
	if err := m.decorateLibrary(r.Context(), channelID, result.libraryOptions, result.Items); err != nil {
		unavailable(w, r)
		return
	}
	if library.Revision != "" {
		result.Downloads = m.library.roomDownloads(channelID, current.Track, library.Downloads)
	}
	sharedhttp.WriteJSON(w, http.StatusOK, result)
}

func (m *Module) handlePlay(w http.ResponseWriter, r *http.Request) {
	channelID, sessionID, cfg, ok := m.authorize(w, r)
	if !ok {
		return
	}
	var req struct {
		ID    string `json:"id"`
		Query string `json:"query"`
	}
	if err := sharedhttp.ReadJSON(w, r, &req); err != nil || len(req.ID) != 64 || len(req.Query) > 160 {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid music track id")
		return
	}
	tracks, err := m.catalog(r.Context(), cfg)
	if err != nil {
		unavailable(w, r)
		return
	}
	for _, track := range tracks {
		if track.ID != req.ID {
			continue
		}
		m.queueTrack(w, r, channelID, sessionID, cfg, track)
		return
	}
	online, err := m.searchOnline(r.Context(), cfg.MusicCatalogURL, strings.ToLower(strings.TrimSpace(req.Query)))
	if err != nil || online.AudioUnavailable {
		unavailable(w, r)
		return
	}
	for _, track := range online.Tracks {
		if track.ID == req.ID {
			m.queueTrack(w, r, channelID, sessionID, cfg, track)
			return
		}
	}
	missing(w, r)
}

func (m *Module) searchOnline(ctx context.Context, endpoint, query string) (musicbot.CatalogSearch, error) {
	if !musicbot.IsSearchCatalog(endpoint) || len([]rune(query)) < 2 {
		return musicbot.CatalogSearch{}, nil
	}
	select {
	case m.remoteSlots <- struct{}{}:
		defer func() { <-m.remoteSlots }()
		return musicbot.SearchRemote(ctx, endpoint, query)
	default:
		return musicbot.CatalogSearch{}, errors.New("online music search is busy")
	}
}

func (m *Module) queueTrack(w http.ResponseWriter, r *http.Request, channelID, sessionID uuid.UUID, cfg serversettings.Bots, track musicbot.Track) {
	ctx := r.Context()
	tx, err := m.db.Begin(ctx)
	if err != nil {
		unavailable(w, r)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// Serialize the channel cap and a settings change with playback requests.
	var enabled, keepCredit bool
	var currentURL, currentFolder string
	if err := tx.QueryRow(ctx, `select music_enabled, music_catalog_url, music_library_folder,
		music_auto_save and music_show_uploader from server_settings
		where id = true for update`).Scan(&enabled, &currentURL, &currentFolder, &keepCredit); err != nil {
		unavailable(w, r)
		return
	}
	if !enabled || currentURL != cfg.MusicCatalogURL || currentFolder != cfg.MusicLibraryFolder {
		missing(w, r)
		return
	}
	// A GET or PUT can have read the cached list before a concurrent
	// removal acquired the same settings lock. Do not enqueue a stale file.
	if track.Source == musicbot.Local {
		file, openErr := musicbot.Open(ctx, m.localDir, "", track)
		if openErr != nil {
			missing(w, r)
			return
		}
		_ = file.Close()
	}
	var count int
	if err := tx.QueryRow(ctx, `select count(*) from voice_music_playback where channel_id <> $1`, channelID).Scan(&count); err != nil {
		unavailable(w, r)
		return
	}
	if count >= 4 {
		sharedhttp.WriteError(w, r, http.StatusConflict, sharedhttp.CodeConflict, "music bot is busy")
		return
	}
	var allowed bool
	if err := tx.QueryRow(ctx, `select exists(select 1 from channel_participants p
		join channels c on c.id = p.channel_id
		where p.channel_id = $1 and p.session_id = $2 and c.archived_at is null)`,
		channelID, sessionID).Scan(&allowed); err != nil {
		unavailable(w, r)
		return
	}
	if !allowed {
		sharedhttp.WriteError(w, r, http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "join voice channel first")
		return
	}
	// A move changes the session responsible for playback. Retain the
	// original contributor separately, only for opted-in online downloads.
	var credit *uuid.UUID
	if keepCredit && track.Source == musicbot.Remote && musicbot.IsSearchCatalog(currentURL) && m.library != nil {
		actor := authctx.MustUserID(ctx)
		if _, err := tx.Exec(ctx, `insert into music_contributors(user_id)
			values($1) on conflict (user_id) do nothing`, actor); err != nil {
			unavailable(w, r)
			return
		}
		if err := tx.QueryRow(ctx, `select id from music_contributors where user_id=$1`, actor).Scan(&credit); err != nil {
			unavailable(w, r)
			return
		}
	}
	var currentID uuid.UUID
	err = tx.QueryRow(ctx, `select request_id from voice_music_playback where channel_id = $1 for update`, channelID).Scan(&currentID)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		_, err = tx.Exec(ctx, `insert into voice_music_playback
		(channel_id, request_id, requester_session_id, track_id, title, source, location, artwork, duration_ms, contributor_id)
		values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
			channelID, uuid.New(), sessionID, track.ID, track.Title, track.Source, track.Location, track.Artwork, track.DurationMS, credit)
	case err == nil:
		var count int
		if err := tx.QueryRow(ctx, `select count(*) from voice_music_queue where channel_id = $1`, channelID).Scan(&count); err != nil {
			unavailable(w, r)
			return
		}
		if count >= 30 {
			sharedhttp.WriteError(w, r, http.StatusConflict, sharedhttp.CodeConflict, "music queue is full")
			return
		}
		_, err = tx.Exec(ctx, `insert into voice_music_queue
			(channel_id, request_id, requester_session_id, track_id, title, source, location, artwork, duration_ms, contributor_id)
			values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
			channelID, uuid.New(), sessionID, track.ID, track.Title, track.Source, track.Location, track.Artwork, track.DurationMS, credit)
	}
	if err != nil {
		unavailable(w, r)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		unavailable(w, r)
		return
	}
	if m.library != nil && currentID == uuid.Nil && track.Source == musicbot.Remote {
		m.library.remember(channelID, track)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *Module) handleControl(w http.ResponseWriter, r *http.Request) {
	channelID, _, _, ok := m.authorize(w, r)
	if !ok {
		return
	}
	var req struct {
		Action   string    `json:"action"`
		EntryID  uuid.UUID `json:"entryId,omitempty"`
		Position *int64    `json:"positionMs,omitempty"`
	}
	if err := sharedhttp.ReadJSON(w, r, &req); err != nil {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid music control")
		return
	}
	ctx := r.Context()
	var err error
	switch req.Action {
	case "remove":
		if req.EntryID == uuid.Nil {
			sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "missing queue entry")
			return
		}
		_, err = m.db.Exec(ctx, `delete from voice_music_queue where channel_id=$1 and request_id=$2`, channelID, req.EntryID)
	case "remove_current", "play_now":
		if req.EntryID == uuid.Nil {
			sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "missing playback entry")
			return
		}
		tx, beginErr := m.db.Begin(ctx)
		if beginErr != nil {
			unavailable(w, r)
			return
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if req.Action == "play_now" {
			err = musicbot.PlayQueued(ctx, tx, channelID, req.EntryID)
		} else {
			err = musicbot.Advance(ctx, tx, channelID, req.EntryID)
		}
		if err == nil {
			err = tx.Commit(ctx)
		}
	case "pause":
		_, err = m.db.Exec(ctx, `update voice_music_playback
			set paused = true, request_id = $2,
				position_ms = coalesce(checkpoint_ms, voice_music_position(position_ms, active_since, clock_timestamp())),
				active_since = null, checkpoint_ms = null
			where channel_id = $1 and not paused`, channelID, uuid.New())
	case "resume":
		_, err = m.db.Exec(ctx, `update voice_music_playback
			set paused = false, requested_at = now()
			where channel_id = $1 and paused`, channelID)
	case "seek":
		if req.Position == nil || *req.Position < 0 || *req.Position > musicbot.MaxPositionMS {
			sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid music position")
			return
		}
		// A repeated track has the same track_id but a different request_id.
		// Match and rotate it in one write so a late seek can't move the next song.
		var expected *uuid.UUID
		if req.EntryID != uuid.Nil {
			expected = &req.EntryID
		}
		next := uuid.New()
		tag, seekErr := m.db.Exec(ctx, `update voice_music_playback
			set request_id = $2, position_ms = $3, active_since = null, checkpoint_ms = null, requested_at = now()
			where channel_id = $1 and ($4::uuid is null or request_id = $4)`, channelID, next, *req.Position, expected)
		if seekErr != nil {
			unavailable(w, r)
			return
		}
		// Older clients omit entryId and expect an empty 204 response.
		if expected != nil {
			if tag.RowsAffected() == 0 {
				sharedhttp.WriteError(w, r, http.StatusConflict, sharedhttp.CodeConflict, "playback changed")
				return
			}
			sharedhttp.WriteJSON(w, http.StatusOK, map[string]uuid.UUID{"entryId": next})
			return
		}
	case "skip", "clear":
		err = m.editQueue(ctx, channelID, req.Action)
	default:
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid music control")
		return
	}
	if err != nil {
		unavailable(w, r)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *Module) editQueue(ctx context.Context, channelID uuid.UUID, action string) error {
	tx, err := m.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if action == "skip" {
		err = musicbot.Advance(ctx, tx, channelID, uuid.Nil)
	} else {
		var requestID uuid.UUID
		err = tx.QueryRow(ctx, `select request_id from voice_music_playback
			where channel_id = $1 for update`, channelID).Scan(&requestID)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err == nil {
			_, err = tx.Exec(ctx, `delete from voice_music_queue where channel_id = $1`, channelID)
		}
	}
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}
func (m *Module) handleStop(w http.ResponseWriter, r *http.Request) {
	channelID, sessionID, _, ok := m.authorize(w, r)
	if !ok {
		return
	}
	if _, err := m.db.Exec(r.Context(), `delete from voice_music_playback
		where channel_id = $1 and exists (select 1 from channel_participants p
			where p.channel_id = $1 and p.session_id = $2)`, channelID, sessionID); err != nil {
		unavailable(w, r)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *Module) catalog(ctx context.Context, cfg serversettings.Bots) ([]musicbot.Track, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cacheURL == cfg.MusicCatalogURL && m.cacheFolder == cfg.MusicLibraryFolder && time.Since(m.cacheAt) < 15*time.Second {
		return m.tracks, nil
	}
	local, localErr := musicbot.ListLocal(m.localDir, cfg.MusicLibraryFolder)
	remote, remoteErr := musicbot.ListRemote(ctx, cfg.MusicCatalogURL, "")
	if (localErr != nil || remoteErr != nil) && len(local)+len(remote) == 0 {
		return nil, errors.Join(localErr, remoteErr)
	}
	if m.library != nil {
		musicbot.AttachCache(m.localDir, m.library.directory, local)
	}
	m.tracks = append(local, remote...)
	m.cacheURL, m.cacheFolder, m.cacheAt = cfg.MusicCatalogURL, cfg.MusicLibraryFolder, time.Now()
	return m.tracks, nil
}

func unavailable(w http.ResponseWriter, r *http.Request) {
	sharedhttp.WriteError(w, r, http.StatusServiceUnavailable, sharedhttp.CodeInternal, "music is unavailable")
}

func missing(w http.ResponseWriter, r *http.Request) {
	sharedhttp.WriteError(w, r, http.StatusNotFound, sharedhttp.CodeResourceNotFound, "music is unavailable")
}
