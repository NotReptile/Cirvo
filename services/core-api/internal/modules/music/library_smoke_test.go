//go:build smoke

package music

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/NotReptile/Cirvo/libs/shared-go/musicbot"
	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/serversettings"
	"github.com/google/uuid"
)

type libraryTransport func(*http.Request) (*http.Response, error)

func (f libraryTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

// Use the disposable smoke database and a synthetic library. No provider,
// deployment cache or actual audio file is used here.
func TestMusicLibraryOwnerAndPlaybackProtection(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	db, err := postgres.ConnectFromEnv(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	owner, member, room, other, ws := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	var formerOwner *uuid.UUID
	var enabled, autoSave, showUploader bool
	var folder, catalog, name, banner string
	if err := db.QueryRow(ctx, `select instance_owner_user_id,music_enabled,music_library_folder,
		music_catalog_url,music_bot_name,music_auto_save,music_show_uploader,music_bot_banner from server_settings where id`).
		Scan(&formerOwner, &enabled, &folder, &catalog, &name, &autoSave, &showUploader, &banner); err != nil {
		t.Fatal(err)
	}
	if formerOwner != nil {
		owner = *formerOwner
	} else {
		exec(`insert into users(id,email,username,password_hash,is_root) values ($1,$2,$3,'test-fixture',true)`, owner, owner.String()+"@music.test", owner.String())
		// In an isolated run the installer has not bound the root user yet.
		// Migration 46 deliberately separated that step from account creation.
		exec(`update server_settings set instance_owner_user_id=$1 where id`, owner)
	}
	sessions := map[uuid.UUID]uuid.UUID{owner: uuid.New(), member: uuid.New()}
	var removedID string
	defer func() {
		exec(`update server_settings set music_enabled=$1,music_library_folder=$2,music_catalog_url=$3,
			music_bot_name=$4,music_auto_save=$5,music_show_uploader=$6,music_bot_banner=$7 where id`, enabled, folder, catalog, name, autoSave, showUploader, banner)
		exec(`delete from audit_log where actor_user_id=$1 and action_code='server.music.removed' and target_id=$2`, owner, removedID)
		exec(`delete from voice_music_playback where channel_id in ($1,$2)`, room, other)
		exec(`delete from realtime_events where workspace_id=$1`, ws)
		exec(`delete from workspaces where id=$1`, ws)
		exec(`delete from user_sessions where id=$1`, sessions[owner])
		exec(`delete from users where id=$1`, member)
	}()
	exec(`insert into users(id,email,username,password_hash) values ($1,$2,$3,'test-fixture')`, member, member.String()+"@music.test", member.String())
	for id, session := range sessions {
		exec(`insert into user_sessions(id,user_id,refresh_token_hash,refresh_expires_at,device_label)
			values ($1,$2,$3,now()+interval '1 day','Music QA')`, session, id, session.String())
	}
	const endpoint = "http://music-search.test/catalog.json"
	t.Setenv("CIRVO_MUSIC_CATALOG_INTERNAL_URL", endpoint)
	exec(`update server_settings set music_enabled=true,music_library_folder='',music_catalog_url=$1,
		music_bot_name='Nova',music_auto_save=true,music_show_uploader=true,music_bot_banner='wave' where id`, endpoint)
	exec(`update users set display_name='Contributor' where id=$1`, member)
	exec(`insert into workspaces(id,slug,name,owner_user_id) values ($1,$2,'Music QA',$3)`, ws, ws.String(), owner)
	exec(`insert into workspace_members(workspace_id,user_id,role_code) values ($1,$2,'owner'),($1,$3,'member')`, ws, owner, member)
	exec(`insert into channels(id,workspace_id,kind,name) values ($1,$2,'voice','First'),($3,$2,'voice','Other')`, room, ws, other)
	for id, session := range sessions {
		exec(`insert into channel_participants(channel_id,user_id,session_id) values ($1,$2,$3)`, room, id, session)
	}
	root := t.TempDir()
	cache := filepath.Join(root, "saved")
	write := func(file, data string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const relative = "Artist/Song.opus"
	audio := filepath.Join(cache, relative)
	write(audio, "synthetic")
	write(audio+".cirvo.json", `{"title":"Test song","artist":"Artist","mediaPath":"commons/45.opus","sourcePage":"https://commons.wikimedia.org/wiki/File:Song.ogg"}`)
	write(filepath.Join(root, "original.opus"), "original")
	t.Setenv("CIRVO_SFU_URL", "http://sfu.test")
	t.Setenv("CIRVO_MUSIC_LIBRARY_DIR", root)
	t.Setenv("CIRVO_MUSIC_CONTROL_SOCKET", filepath.Join(cache, musicbot.CacheIndex, "control.sock"))
	module := NewModule(db)
	// Promote a queued online track. Changing the session responsible for
	// the queue must not let a moderator take credit for the song.
	enqueue := func(track musicbot.Track) {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPut, "/", nil).WithContext(authctx.With(ctx, member, sessions[member]))
		module.queueTrack(w, r, room, sessions[member], serversettings.Bots{MusicCatalogURL: endpoint}, track)
		if w.Code != 204 {
			t.Fatalf("enqueue status %d %s", w.Code, w.Body)
		}
	}
	online := musicbot.Track{ID: strings.Repeat("a", 64), Source: musicbot.Remote, Title: "Test song", Location: "commons/45.opus"}
	exec(`update server_settings set music_show_uploader=false where id`)
	enqueue(online)
	var alias *uuid.UUID
	checkCredit := func(expect bool) {
		t.Helper()
		if err := db.QueryRow(ctx, `select contributor_id from voice_music_playback where channel_id=$1`, room).Scan(&alias); err != nil {
			t.Fatal(err)
		}
		if expect != (alias != nil) || alias != nil && (*alias == member || *alias == owner) {
			t.Fatal("unexpected playback credit")
		}
	}
	checkCredit(false)
	var firstEntry uuid.UUID
	if err := db.QueryRow(ctx, `select request_id from voice_music_playback where channel_id=$1`, room).Scan(&firstEntry); err != nil {
		t.Fatal(err)
	}
	exec(`update server_settings set music_show_uploader=true where id`)
	enqueue(online)
	exec(`update voice_music_queue set requester_session_id=$2 where channel_id=$1`, room, sessions[owner])
	if err := module.editQueue(ctx, room, "skip"); err != nil {
		t.Fatal(err)
	}
	checkCredit(true)
	t.Run("a late seek cannot affect the next copy of the same song", func(t *testing.T) {
		position := func() (uuid.UUID, int64) {
			t.Helper()
			var id uuid.UUID
			var ms int64
			if err := db.QueryRow(ctx, `select request_id, position_ms from voice_music_playback where channel_id=$1`, room).Scan(&id, &ms); err != nil {
				t.Fatal(err)
			}
			return id, ms
		}
		seek := func(entry uuid.UUID, ms int64, status int) uuid.UUID {
			t.Helper()
			body := map[string]any{"action": "seek", "positionMs": ms}
			if entry != uuid.Nil {
				body["entryId"] = entry
			}
			data, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			r := httptest.NewRequest(http.MethodPatch, "/", strings.NewReader(string(data)))
			r.SetPathValue("channelId", room.String())
			w := httptest.NewRecorder()
			module.handleControl(w, r.WithContext(authctx.With(ctx, member, sessions[member])))
			if w.Code != status || status == 204 && w.Body.Len() != 0 {
				t.Fatalf("seek got %d %s, expected %d", w.Code, w.Body, status)
			}
			if status != 200 {
				return uuid.Nil
			}
			var reply struct {
				EntryID uuid.UUID `json:"entryId"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil || reply.EntryID == uuid.Nil || reply.EntryID == entry {
				t.Fatalf("missing new playback id: %s", w.Body)
			}
			return reply.EntryID
		}
		second, start := position()
		seek(firstEntry, 7000, http.StatusConflict)
		if id, ms := position(); id != second || ms != start {
			t.Fatal("late command changed the new queue entry")
		}
		next := seek(second, 4000, http.StatusOK)
		last := seek(next, 8000, http.StatusOK)
		seek(next, 1000, http.StatusConflict)
		if id, ms := position(); id != last || ms != 8000 {
			t.Fatal("seek must match the current playback revision")
		}
		seek(uuid.Nil, 2000, http.StatusNoContent)
		if _, ms := position(); ms != 2000 {
			t.Fatal("legacy client unable to seek")
		}
	})
	exec(`delete from voice_music_playback where channel_id=$1`, room)
	write(filepath.Join(cache, musicbot.CacheIndex, "commons-45.json"), fmt.Sprintf(`{"path":"Artist/Song.opus","contributor":"%s","addedAt":"2026-01-02T03:04:05Z"}`, *alias))
	deletes := 0
	var pendingEnqueue func()
	module.library.client.Transport = libraryTransport(func(req *http.Request) (*http.Response, error) {
		if req.Method == http.MethodGet {
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"revision":"fixture"}`))}, nil
		}
		if req.Method != http.MethodDelete || !strings.HasPrefix(req.URL.Path, "/library/commons-45/") {
			t.Fatalf("unexpected control request: %s", req.URL.Path)
		}
		deletes++
		if pendingEnqueue != nil {
			pendingEnqueue()
		}
		if err := os.Remove(audio); err != nil {
			t.Fatal(err)
		}
		return &http.Response{StatusCode: 204, Body: http.NoBody}, nil
	})
	call := func(handler http.HandlerFunc, user uuid.UUID, id string, status int) []byte {
		t.Helper()
		method := http.MethodGet
		if id != "" {
			method = http.MethodDelete
		}
		r := httptest.NewRequest(method, "/?query=", nil)
		r.SetPathValue("channelId", room.String())
		r.SetPathValue("trackId", id)
		w := httptest.NewRecorder()
		handler(w, r.WithContext(authctx.With(ctx, user, sessions[user])))
		if w.Code != status {
			t.Fatalf("got %d want %d %s", w.Code, status, w.Body)
		}
		return w.Body.Bytes()
	}
	var config map[string]any
	if json.Unmarshal(call(module.handleConfig, member, "", 200), &config) != nil || config["musicBotName"] != "Nova" ||
		config["musicBotBanner"] != "wave" || config["musicAutoSave"] != true || config["musicCacheAvailable"] != true || config["musicShowUploader"] != true || len(config) != 6 {
		t.Fatal("incorrect music config")
	}
	items := func(user uuid.UUID) []musicbot.Track {
		var data struct {
			Items []musicbot.Track `json:"items"`
		}
		if err := json.Unmarshal(call(module.handleSearch, user, "", 200), &data); err != nil {
			t.Fatal(err)
		}
		return data.Items
	}
	var stored, original musicbot.Track
	for _, item := range items(owner) {
		if item.CanDelete {
			stored = item
		} else {
			original = item
		}
	}
	if stored.Title != "Test song" || original.Title != "original" {
		t.Fatal("expected one managed track and one unmanaged track")
	}
	if stored.AddedBy == nil || stored.AddedBy.ID != alias.String() || stored.AddedBy.DisplayName != "Contributor" ||
		stored.Artist != "Artist" || stored.AddedAt == nil || stored.AddedAt.Format(time.RFC3339) != "2026-01-02T03:04:05Z" ||
		original.AddedBy != nil || original.AddedAt != nil {
		t.Fatal("incorrect library metadata")
	}
	assertHidden := func() {
		t.Helper()
		body := string(call(module.handleSearch, owner, "", 200))
		if strings.Contains(body, alias.String()) || strings.Contains(body, "Contributor") || strings.Contains(body, member.String()) ||
			strings.Contains(body, "addedBy") || !strings.Contains(body, "addedAt") {
			t.Fatal("hidden artist metadata was disclosed or date missing")
		}
	}
	exec(`update server_settings set music_show_uploader=false where id`)
	assertHidden()
	exec(`update server_settings set music_show_uploader=true where id`)
	exec(`update users set banned_at=now() where id=$1`, member)
	assertHidden()
	exec(`update users set banned_at=null where id=$1`, member)
	for _, item := range items(member) {
		if item.CanDelete {
			t.Fatal("non-owner saw deletion action")
		}
	}
	call(module.handleRemoveRecording, member, stored.ID, 403)
	exec(`delete from workspace_members where workspace_id=$1 and user_id=$2`, ws, member)
	assertHidden()
	exec(`delete from users where id=$1`, member)
	assertHidden()
	call(module.handleRemoveRecording, owner, original.ID, 404)
	exec(`insert into voice_music_playback(channel_id,request_id,requester_session_id,track_id,title,source,location)
		values($1,gen_random_uuid(),$2,'remote','Test song','remote','commons/45.opus')`, other, sessions[owner])
	bot, err := musicbot.ActiveParticipant(ctx, db, other)
	if err != nil || bot == nil || bot.DisplayName != "Nova" || bot.Bot != "music" {
		t.Fatal("configured bot missing from active participants", err)
	}
	var eventName string
	if err := db.QueryRow(ctx, `select payload->>'displayName' from realtime_events where channel_id=$1 and event_type='voice.joined'`, other).Scan(&eventName); err != nil || eventName != bot.DisplayName {
		t.Fatal("voice journal name differs from snapshot", err)
	}
	call(module.handleRemoveRecording, owner, stored.ID, 409)
	exec(`update voice_music_playback set source='local',location='original.opus' where channel_id=$1`, other)
	exec(`insert into voice_music_queue(channel_id,request_id,requester_session_id,track_id,title,source,location)
		values($1,gen_random_uuid(),$2,$3,'Test song','local','saved/Artist/Song.opus')`, other, sessions[owner], stored.ID)
	call(module.handleRemoveRecording, owner, stored.ID, 409)
	if deletes != 0 {
		t.Fatal("rejected removal reached storage")
	}
	exec(`delete from voice_music_playback where channel_id=$1`, other)
	removedID = stored.ID
	// Another browser can still have the deleted song in its search
	// results. Simulate an in-flight enqueue after storage is locked.
	stale := musicbot.Track{ID: stored.ID, Title: stored.Title, Source: musicbot.Local, Location: "saved/Artist/Song.opus"}
	queued := make(chan int, 1)
	pendingEnqueue = func() {
		go func() {
			r := httptest.NewRequest(http.MethodPut, "/", nil).WithContext(authctx.With(ctx, owner, sessions[owner]))
			w := httptest.NewRecorder()
			module.queueTrack(w, r, room, sessions[owner], serversettings.Bots{MusicCatalogURL: endpoint}, stale)
			queued <- w.Code
		}()
	}
	call(module.handleRemoveRecording, owner, stored.ID, 204)
	select {
	case status := <-queued:
		if status != 404 {
			t.Fatalf("stale enqueue after removal: %d", status)
		}
	case <-ctx.Done():
		t.Fatal("concurrent enqueue timed out")
	}
	call(module.handleRemoveRecording, owner, stored.ID, 404)
	if left := items(owner); len(left) != 1 || left[0].ID != original.ID || deletes != 1 {
		t.Fatal("stale catalog or wrong deletion")
	}
	for i := 0; i < 75; i++ {
		write(filepath.Join(root, fmt.Sprintf("track%02d.opus", i)), "synthetic")
	}
	module.invalidateCatalog()
	if limited := items(owner); len(limited) != 40 {
		t.Fatalf("regular catalog: %d", len(limited))
	}
	auth := authctx.With(ctx, owner, sessions[owner])
	r := httptest.NewRequest(http.MethodGet, "/?query=&library=all", nil).WithContext(auth)
	r.SetPathValue("channelId", room.String())
	w := httptest.NewRecorder()
	module.handleSearch(w, r)
	var complete struct {
		Items []musicbot.Track `json:"items"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &complete) != nil || len(complete.Items) != 76 {
		t.Fatal("expected full collection")
	}
	last := complete.Items[75]
	w = httptest.NewRecorder()
	r = httptest.NewRequest(http.MethodPut, "/", strings.NewReader(fmt.Sprintf(`{"query":"","id":"%s"}`, last.ID))).WithContext(auth)
	r.SetPathValue("channelId", room.String())
	r.Header.Set("Content-Type", "application/json")
	module.handlePlay(w, r)
	if w.Code != 204 {
		t.Fatalf("cannot play last local item: %d %s", w.Code, w.Body)
	}
}
