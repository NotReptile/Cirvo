//go:build smoke

package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/core-api/internal/assistant"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/serversettings"
)

func TestAssistantLifecycleOwnershipAndPublicStatus(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	db, err := postgres.ConnectFromEnv(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, statement, args...); err != nil {
			t.Fatal(err)
		}
	}
	var owner *uuid.UUID
	if err := db.QueryRow(ctx, `select instance_owner_user_id from server_settings where id`).Scan(&owner); err != nil {
		t.Fatal(err)
	}
	if owner == nil {
		var rootID *uuid.UUID
		if err := db.QueryRow(ctx, `select (select id from users where is_root limit 1)`).Scan(&rootID); err != nil {
			t.Fatal(err)
		}
		if rootID == nil {
			id := uuid.New()
			exec(`insert into users(id, email, username, password_hash, is_root) values($1, $2, $3, 'qa-fixture', true)`,
				id, id.String()+"@assistant.test", "qa_owner_"+id.String()[:8])
			rootID = &id
		}
		exec(`update server_settings set instance_owner_user_id = $1 where id`, *rootID)
		owner = rootID
	}
	member := uuid.New()
	exec(`insert into users(id, email, username, password_hash) values($1, $2, $3, 'qa-fixture')`,
		member, member.String()+"@assistant.test", "qa_member_"+member.String()[:8])
	defer func() { _, _ = db.Exec(context.Background(), `delete from users where id = $1`, member) }()
	original, err := serversettings.LoadBots(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		_, _ = db.Exec(context.Background(), `update server_settings
			set assistant_enabled = $1, assistant_endpoint = $2, assistant_model = $3,
			    assistant_provider = $4, assistant_models = $5::jsonb, music_bot_name = $6,
			    music_auto_save = $7, music_show_uploader = $8, music_bot_banner = $9, assistant_banner = $10,
			    assistant_avatar_media_id = $11::text::uuid, assistant_banner_media_id = $12::text::uuid,
			    music_bot_avatar_media_id = $13::text::uuid, music_bot_banner_media_id = $14::text::uuid where id`,
			original.AssistantEnabled, original.AssistantEndpoint, original.AssistantModel,
			original.AssistantProvider, original.AssistantModels, original.MusicBotName,
			original.MusicAutoSave, original.MusicShowUploader, original.MusicBotBanner, original.AssistantBanner,
			original.AssistantAvatarMediaID, original.AssistantBannerMediaID, original.MusicBotAvatarMediaID, original.MusicBotBannerMediaID)
	}()
	exec(`update server_settings set assistant_enabled = false, assistant_endpoint = '', assistant_model = '',
		assistant_provider = 'chat_completions', assistant_models = '[]'::jsonb where id`)

	var running atomic.Bool
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/tags":
			_, _ = io.WriteString(w, `{"models":[{"model":"private/qa:latest"}]}`)
		case "/api/ps":
			if running.Load() {
				_, _ = io.WriteString(w, `{"models":[{"model":"private/qa:latest"}]}`)
			} else {
				_, _ = io.WriteString(w, `{"models":[]}`)
			}
		case "/api/generate":
			var body struct {
				KeepAlive any `json:"keep_alive"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			running.Store(body.KeepAlive == "20m")
			_, _ = io.WriteString(w, `{"done":true}`)
		default:
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer provider.Close()
	logger := slog.New(slog.NewTextHandler(t.Output(), nil))
	m := NewModule(db, serversettings.NewProvider(db), nil, assistant.New(db, provider.URL, "", logger), nil, logger)

	call := func(handler http.HandlerFunc, user uuid.UUID, method, path string, body any) *httptest.ResponseRecorder {
		payload, _ := json.Marshal(body)
		req := httptest.NewRequest(method, path, bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req = req.WithContext(authctx.With(ctx, user, uuid.New()))
		got := httptest.NewRecorder()
		handler(got, req)
		return got
	}
	requireStatus := func(response *httptest.ResponseRecorder, status int) {
		t.Helper()
		if response.Code != status {
			t.Fatalf("status = %d, want %d: %s", response.Code, status, response.Body)
		}
	}
	requireStatus(call(m.handleAssistantStatus, member, http.MethodGet, "/", nil), http.StatusOK)
	requireStatus(call(m.handleAssistantModels, member, http.MethodGet, "/?provider=ollama", nil), http.StatusNotFound)
	requireStatus(call(m.handleAssistantLoad, member, http.MethodPost, "/", map[string]string{"model": "private/qa:latest"}), http.StatusNotFound)
	requireStatus(call(m.handleAssistantUnload, member, http.MethodPost, "/", nil), http.StatusNotFound)
	requireStatus(call(m.handleUpdateBots, member, http.MethodPut, "/", original), http.StatusNotFound)
	requireStatus(call(m.handleAssistantModels, *owner, http.MethodGet, "/?provider=ollama", nil), http.StatusOK)

	next := original
	botName := "  Кассета  "
	enabled := true
	t.Setenv("CIRVO_MUSIC_CONTROL_SOCKET", "")
	next.MusicBotName = &botName
	banner := "unknown"
	next.MusicBotBanner = &banner
	requireStatus(call(m.handleUpdateBots, *owner, http.MethodPut, "/", next), http.StatusBadRequest)
	banner = "spectrum"
	next.MusicAutoSave, next.MusicShowUploader = &enabled, &enabled
	next.MusicCacheAvailable = true
	var testImages []uuid.UUID
	defer func() {
		_, _ = db.Exec(context.Background(), `delete from media_objects where id = any($1)`, testImages)
	}()
	image := func(uploader uuid.UUID, mime string) *string {
		id := uuid.New()
		exec(`insert into media_objects(id, object_key, bucket, content_type, size_bytes, uploaded_by_user_id)
			values ($1, $2, 'test', $3, 1, $4)`, id, id.String(), mime, uploader)
		testImages = append(testImages, id)
		value := id.String()
		return &value
	}
	next.AssistantAvatarMediaID = image(member, "image/png")
	requireStatus(call(m.handleUpdateBots, *owner, http.MethodPut, "/", next), http.StatusBadRequest)
	next.AssistantAvatarMediaID = image(*owner, "text/plain")
	requireStatus(call(m.handleUpdateBots, *owner, http.MethodPut, "/", next), http.StatusBadRequest)
	aurora := "aurora"
	next.AssistantBanner = &aurora
	next.AssistantAvatarMediaID = image(*owner, "image/png")
	next.AssistantBannerMediaID = image(*owner, "image/webp")
	next.MusicBotAvatarMediaID = image(*owner, "image/gif")
	next.MusicBotBannerMediaID = image(*owner, "image/jpeg")
	ids := next.ImageIDs()
	requireStatus(call(m.handleUpdateBots, *owner, http.MethodPut, "/", next), http.StatusOK)
	// Older clients can change unrelated settings without resetting the library.
	next.MusicBotName = nil
	next.MusicBotBanner = nil
	next.AssistantArtwork = serversettings.AssistantArtwork{}
	next.MusicArtwork = serversettings.MusicArtwork{}
	next.MusicAutoSave, next.MusicShowUploader = nil, nil
	requireStatus(call(m.handleUpdateBots, *owner, http.MethodPut, "/", next), http.StatusOK)
	var saved serversettings.Bots
	settings := call(m.handleGetBots, *owner, http.MethodGet, "/", nil)
	requireStatus(settings, http.StatusOK)
	if json.Unmarshal(settings.Body.Bytes(), &saved) != nil || saved.MusicBotName == nil || *saved.MusicBotName != "Кассета" {
		t.Fatal("old client lost the customized music name")
	}
	if saved.MusicBotBanner == nil || *saved.MusicBotBanner != "spectrum" {
		t.Fatal("old client lost the customized music banner")
	}
	for i, id := range saved.ImageIDs() {
		if id == nil || *id != *ids[i] {
			t.Fatalf("old client lost bot image %d", i)
		}
	}
	if saved.AssistantBanner == nil || *saved.AssistantBanner != aurora {
		t.Fatal("old client lost the assistant preset")
	}
	public := call(m.handleAssistantStatus, member, http.MethodGet, "/", nil)
	requireStatus(public, http.StatusOK)
	if !bytes.Contains(public.Body.Bytes(), []byte(*ids[0])) || !bytes.Contains(public.Body.Bytes(), []byte(*ids[1])) ||
		bytes.Contains(public.Body.Bytes(), []byte(*ids[2])) || bytes.Contains(public.Body.Bytes(), []byte("assistantEndpoint")) {
		t.Fatal("unexpected assistant artwork or private fields in status")
	}
	next.MusicBotAvatarMediaID = new(string)
	requireStatus(call(m.handleUpdateBots, *owner, http.MethodPut, "/", next), http.StatusOK)
	reloaded, err := serversettings.LoadBots(ctx, db)
	if err != nil || reloaded.MusicBotAvatarMediaID != nil || reloaded.MusicBotBannerMediaID == nil ||
		*reloaded.MusicBotBannerMediaID != *ids[3] || reloaded.AssistantAvatarMediaID == nil || *reloaded.AssistantAvatarMediaID != *ids[0] {
		t.Fatal("reset must only clear the selected bot image")
	}
	if saved.MusicCacheAvailable || saved.MusicAutoSave == nil || !*saved.MusicAutoSave ||
		saved.MusicShowUploader == nil || !*saved.MusicShowUploader {
		t.Fatal("cache availability should be server-derived and preferences retained")
	}
	next.MusicBotName = new(string)
	banner = "vinyl"
	next.MusicBotBanner = &banner
	next.MusicAutoSave, next.MusicShowUploader = new(bool), new(bool)
	reset := call(m.handleUpdateBots, *owner, http.MethodPut, "/", next)
	requireStatus(reset, http.StatusOK)
	if json.Unmarshal(reset.Body.Bytes(), &saved) != nil || saved.MusicBotName == nil || *saved.MusicBotName != "Lyra" ||
		saved.MusicBotBanner == nil || *saved.MusicBotBanner != banner ||
		saved.MusicAutoSave == nil || *saved.MusicAutoSave || saved.MusicShowUploader == nil || *saved.MusicShowUploader {
		t.Fatal("explicit reset failed")
	}
	next.AssistantEnabled = true
	next.AssistantProvider = serversettings.AssistantOllama
	next.AssistantModel = "private/qa:latest"
	next.AssistantModels = []serversettings.AssistantModel{{ID: next.AssistantModel, Label: "Проверочная модель"}}
	requireStatus(call(m.handleUpdateBots, *owner, http.MethodPut, "/", next), http.StatusOK)
	requireStatus(call(m.handleAssistantLoad, *owner, http.MethodPost, "/", map[string]string{"model": next.AssistantModel}), http.StatusAccepted)
	var status assistant.Status
	var response *httptest.ResponseRecorder
	for deadline := time.Now().Add(4 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		response = call(m.handleAssistantStatus, member, http.MethodGet, "/", nil)
		requireStatus(response, http.StatusOK)
		_ = json.Unmarshal(response.Body.Bytes(), &status)
		if status.State == "online" {
			break
		}
	}
	if status.State != "online" || status.ActiveModel != "Проверочная модель" || bytes.Contains(response.Body.Bytes(), []byte(next.AssistantModel)) {
		t.Fatalf("unexpected public assistant status: %s", response.Body)
	}
	next.AssistantEnabled = false
	requireStatus(call(m.handleUpdateBots, *owner, http.MethodPut, "/", next), http.StatusOK)
	if running.Load() {
		t.Fatal("disabled assistant retained a physically loaded model")
	}
}
