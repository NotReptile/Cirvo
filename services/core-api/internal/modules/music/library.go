package music

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"sync"
	"time"

	"github.com/google/uuid"

	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/libs/shared-go/musicbot"
	"github.com/NotReptile/Cirvo/services/core-api/internal/auditlog"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/serversettings"
)

type libraryOptions struct {
	MusicAutoSave       bool `json:"musicAutoSave"`
	MusicShowUploader   bool `json:"musicShowUploader"`
	MusicCacheAvailable bool `json:"musicCacheAvailable"`
}

func publicLibraryOptions(cfg serversettings.Bots, state libraryState) libraryOptions {
	available := state.Revision != ""
	return libraryOptions{
		MusicAutoSave: available && musicbot.IsSearchCatalog(cfg.MusicCatalogURL) &&
			cfg.MusicAutoSave != nil && *cfg.MusicAutoSave,
		MusicShowUploader:   cfg.MusicShowUploader != nil && *cfg.MusicShowUploader,
		MusicCacheAvailable: available,
	}
}

// Resolve names only in the reader's workspace and only when explicitly
// enabled. Never store authorization results or display names in the catalog.
func (m *Module) decorateLibrary(ctx context.Context, room uuid.UUID, options libraryOptions, items []musicbot.Track) error {
	if len(items) == 0 || m.library == nil {
		return nil
	}
	canRemove := options.MusicCacheAvailable && serversettings.IsInstanceOwner(ctx, m.db, authctx.MustUserID(ctx))
	ids := make([]uuid.UUID, 0)
	seen := map[uuid.UUID]bool{}
	for i := range items {
		record := items[i].Managed
		if record == nil {
			continue
		}
		items[i].CanDelete = canRemove
		if options.MusicShowUploader && record.Contributor != uuid.Nil && !seen[record.Contributor] {
			ids = append(ids, record.Contributor)
			seen[record.Contributor] = true
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := m.db.Query(ctx, `select a.id, a.display_name from music_contributor_names a
		join channels c on c.workspace_id = a.workspace_id
		where c.id = $1 and a.id = any($2::uuid[]) and a.display_name is not null`, room, ids)
	if err != nil {
		return err
	}
	defer rows.Close()
	names := make(map[uuid.UUID]*musicbot.Contributor)
	for rows.Next() {
		var id uuid.UUID
		var name string
		if err := rows.Scan(&id, &name); err != nil {
			return err
		}
		names[id] = &musicbot.Contributor{ID: id.String(), DisplayName: name}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for i := range items {
		if record := items[i].Managed; record != nil {
			items[i].AddedBy = names[record.Contributor]
		}
	}
	return nil
}

type libraryState struct {
	Revision  string            `json:"revision"`
	Downloads map[string]string `json:"downloads"`
}

type download struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	Status     string `json:"status"`
	DurationMS int64  `json:"durationMs,omitempty"`
}

type recentTrack struct {
	room uuid.UUID
	item download
	at   time.Time
}

type libraryControl struct {
	directory string
	client    http.Client
	mu        sync.Mutex
	checked   time.Time
	state     libraryState
	recent    []recentTrack
}

// Only the explicitly mounted socket can manage persistent downloads.
// Neither a configured catalog URL nor a redirect can supply the destination.
func newLibraryControl(socket string) *libraryControl {
	parent := filepath.Dir(socket)
	if !musicbot.ValidControlSocket(socket) {
		return nil
	}
	return &libraryControl{
		directory: filepath.Dir(parent),
		client: http.Client{
			Timeout:       1500 * time.Millisecond,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
			Transport: &http.Transport{
				DisableKeepAlives: true,
				DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
					return (&net.Dialer{}).DialContext(ctx, "unix", socket)
				},
			},
		},
	}
}

func (c *libraryControl) snapshot(ctx context.Context) libraryState {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://music-cache/library", nil)
	if err != nil {
		return libraryState{}
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return libraryState{}
	}
	defer resp.Body.Close()
	var state libraryState
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&state) != nil {
		return libraryState{}
	}
	return state
}

// Coalesce status polls from all listeners. A completed save or removal
// invalidates the catalog even if no user still has the player open.
func (m *Module) librarySnapshot(ctx context.Context) libraryState {
	c := m.library
	if c == nil {
		return libraryState{}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if time.Since(c.checked) >= 500*time.Millisecond {
		state := c.snapshot(ctx)
		if state.Revision != "" && state.Revision != c.state.Revision {
			m.invalidateCatalog()
		}
		c.state, c.checked = state, time.Now()
	}
	return c.state
}

func (m *Module) invalidateCatalog() {
	m.mu.Lock()
	m.cacheAt = time.Time{}
	m.mu.Unlock()
}

// The cache is server-wide but an in-progress request may come from a
// private channel. Never reveal a title until this room has played it.
func (c *libraryControl) remember(room uuid.UUID, track musicbot.Track) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	recent := c.recent[:0]
	for _, row := range c.recent {
		if now.Sub(row.at) < 10*time.Minute && (row.room != room || row.item.ID != track.ID) {
			recent = append(recent, row)
		}
	}
	if len(recent) >= 64 {
		recent = recent[1:]
	}
	c.recent = append(recent, recentTrack{room, download{ID: track.ID, Title: track.Title, DurationMS: track.DurationMS}, now})
}

func (c *libraryControl) roomDownloads(room uuid.UUID, current musicbot.Track, states map[string]string) []download {
	if current.Source == musicbot.Remote {
		c.remember(room, current)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	var rows []download
	for _, r := range c.recent {
		if r.room != room || time.Since(r.at) >= 10*time.Minute {
			continue
		}
		if state := states[r.item.ID]; state == "pending" || state == "error" {
			r.item.Status = state
			rows = append(rows, r.item)
		}
	}
	return rows
}

func (c *libraryControl) remove(ctx context.Context, key, fingerprint string) int {
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, "http://music-cache/library/"+key+"/"+fingerprint, nil)
	if err != nil {
		return http.StatusServiceUnavailable
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return http.StatusServiceUnavailable
	}
	defer resp.Body.Close()
	return resp.StatusCode
}

func (m *Module) handleRemoveRecording(w http.ResponseWriter, r *http.Request) {
	room, session, cfg, ok := m.authorize(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	id := r.PathValue("trackId")
	if m.library == nil || len(id) != 64 {
		missing(w, r)
		return
	}
	userID := authctx.MustUserID(ctx)
	if !serversettings.IsInstanceOwner(ctx, m.db, userID) {
		sharedhttp.WriteError(w, r, http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "instance owner only")
		return
	}
	// A cold library walk can be expensive. Do it before taking the shared
	// playback lock and recheck the selected file against the index below.
	m.mu.Lock()
	cached := m.cacheFolder == cfg.MusicLibraryFolder && time.Since(m.cacheAt) < 15*time.Second
	tracks := m.tracks
	m.mu.Unlock()
	if !cached {
		var err error
		tracks, err = musicbot.ListLocal(m.localDir, cfg.MusicLibraryFolder)
		if err != nil {
			unavailable(w, r)
			return
		}
	}
	var selected musicbot.Track
	for _, track := range tracks {
		if track.ID == id && track.Source == musicbot.Local {
			selected = track
			break
		}
	}
	if selected.MediaPath == "" {
		missing(w, r)
		return
	}
	tx, err := m.db.Begin(ctx)
	if err != nil {
		unavailable(w, r)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// Match queueTrack's lock. A move, enqueue or settings change must
	// not introduce a new reference between the check and unlink.
	var owner, enabled bool
	var folder string
	err = tx.QueryRow(ctx, `select coalesce(instance_owner_user_id=$1,false), music_enabled, music_library_folder
		from server_settings where id for update`, userID).Scan(&owner, &enabled, &folder)
	if err != nil {
		unavailable(w, r)
		return
	}
	if !owner {
		sharedhttp.WriteError(w, r, http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "instance owner only")
		return
	}
	if !enabled || folder != cfg.MusicLibraryFolder {
		missing(w, r)
		return
	}
	key, fingerprint, managed := musicbot.ManagedRecording(m.localDir, m.library.directory, selected)
	if !managed {
		missing(w, r)
		return
	}
	var inUse, active bool
	err = tx.QueryRow(ctx, `select exists(
		select 1 from voice_music_playback where (source='local' and location=$1) or (source='remote' and location=$2)
		union all select 1 from voice_music_queue where (source='local' and location=$1) or (source='remote' and location=$2)
	), exists(
		select 1 from channel_participants p join channels c on c.id=p.channel_id
		where p.channel_id=$3 and p.session_id=$4 and p.user_id=$5 and c.archived_at is null
			and (p.lease_expires_at is null or p.lease_expires_at > clock_timestamp())
	)`, selected.Location, selected.MediaPath, room, session, userID).Scan(&inUse, &active)
	if err != nil {
		unavailable(w, r)
		return
	}
	if !active {
		sharedhttp.WriteError(w, r, http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "join voice channel first")
		return
	}
	if inUse {
		sharedhttp.WriteError(w, r, http.StatusConflict, sharedhttp.CodeConflict, "recording is in use")
		return
	}
	status := m.library.remove(ctx, key, fingerprint)
	// Do not hold the settings lock while refreshing the catalog or auditing.
	err = tx.Commit(ctx)
	m.invalidateCatalog()
	if err != nil {
		unavailable(w, r)
		return
	}
	switch status {
	case http.StatusNoContent:
		auditlog.Record(ctx, m.db, nil, auditlog.Entry{ActorID: userID, Action: auditlog.ActionMusicRecordingRemoved, TargetType: "music_track", TargetID: id})
		w.WriteHeader(http.StatusNoContent)
	case http.StatusConflict:
		sharedhttp.WriteError(w, r, http.StatusConflict, sharedhttp.CodeConflict, "recording is in use")
	case http.StatusNotFound:
		missing(w, r)
	default:
		unavailable(w, r)
	}
}
