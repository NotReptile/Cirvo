//go:build smoke

package workspace_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/NotReptile/Cirvo/libs/shared-go/objectstore"
	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/attachment"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/role"
)

func TestChannelEmojiSharesImageWithoutListingPrivateChannel(t *testing.T) {
	ctx := context.Background()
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
	ws, channel, owner, reader, media := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	users := []uuid.UUID{owner, reader}
	for _, id := range users {
		exec(`insert into users(id, email, username, password_hash) values($1, $2, $3, 'qa-fixture')`,
			id, id.String()+"@channel-emoji.test", "qa_"+id.String()[:8])
	}
	defer exec(`delete from users where id = any($1)`, users)
	exec(`insert into workspaces(id, slug, name, owner_user_id) values($1, $2, 'Emoji QA', $3)`, ws, "emoji-"+ws.String()[:8], owner)
	defer exec(`delete from workspaces where id = $1`, ws)
	exec(`insert into workspace_members(workspace_id, user_id, role_code) values($1, $2, 'owner'), ($1, $3, 'member')`, ws, owner, reader)
	if err := role.SeedDefaults(ctx, db, ws); err != nil {
		t.Fatal(err)
	}
	exec(`insert into channels(id, workspace_id, kind, name, is_private) values($1, $2, 'text', 'Private emoji', true)`, channel, ws)
	pixel, err := base64.StdEncoding.DecodeString("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")
	if err != nil {
		t.Fatal(err)
	}
	exec(`insert into media_objects(id, object_key, bucket, content_type, size_bytes, uploaded_by_user_id, original_filename)
		values($1, $2, 'rucord-qa', 'image/gif', $3, $4, 'Салют.gif')`, media, "media/"+media.String(), len(pixel), owner)
	defer exec(`delete from media_objects where id = $1`, media)

	storage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Has("location") {
			_, _ = w.Write([]byte(`<LocationConstraint xmlns="http://s3.amazonaws.com/doc/2006-03-01/">us-east-1</LocationConstraint>`))
			return
		}
		if strings.TrimRight(r.URL.Path, "/") == "/rucord-qa" && r.Method == http.MethodHead {
			return
		}
		if r.URL.Path != "/rucord-qa/media/"+media.String() {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "image/gif")
		w.Header().Set("Content-Length", strconv.Itoa(len(pixel)))
		w.Header().Set("ETag", `"fixture"`)
		w.Header().Set("Last-Modified", "Tue, 08 Dec 2026 12:00:00 GMT")
		if r.Method == http.MethodGet {
			_, _ = w.Write(pixel)
		}
	}))
	defer storage.Close()
	t.Setenv("MINIO_ENDPOINT", strings.TrimPrefix(storage.URL, "http://"))
	t.Setenv("MINIO_ACCESS_KEY", "emoji-test")
	t.Setenv("MINIO_SECRET_KEY", "emoji-test-fixture")
	t.Setenv("MINIO_BUCKET", "rucord-qa")
	t.Setenv("MINIO_USE_SSL", "false")
	router := assistantRoleRouter{http.NewServeMux()}
	attachment.NewModule(db, objectstore.NewLazy(nil), nil, nil, nil).RegisterRoutes(router)
	call := func(user uuid.UUID, method, path string, body any, status int) *httptest.ResponseRecorder {
		t.Helper()
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(method, "/api/v1"+path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req = req.WithContext(authctx.With(ctx, user, uuid.New()))
		response := httptest.NewRecorder()
		router.ServeHTTP(response, req)
		if response.Code != status {
			t.Fatalf("%s %s gave %d, want %d: %s", method, path, response.Code, status, response.Body)
		}
		return response
	}
	call(owner, "POST", "/channels/"+channel.String()+"/emojis", map[string]any{"mediaId": media}, http.StatusCreated)
	owned := call(owner, "GET", "/emojis", nil, http.StatusOK)
	other := call(reader, "GET", "/emojis", nil, http.StatusOK)
	if !strings.Contains(owned.Body.String(), "Private emoji") || !strings.Contains(owned.Body.String(), "салют") ||
		strings.Contains(other.Body.String(), "Private emoji") {
		t.Fatalf("unexpected catalogs: owner=%s reader=%s", owned.Body, other.Body)
	}
	download := call(reader, "GET", "/emojis/"+media.String(), nil, http.StatusOK)
	if !bytes.Equal(download.Body.Bytes(), pixel) || download.Header().Get("Content-Type") != "image/gif" {
		t.Fatal("shared emoji lost its original GIF bytes")
	}
	exec(`delete from channel_emojis where media_id=$1`, media)
	serverPath := "/workspaces/" + ws.String() + "/emojis"
	call(reader, "POST", serverPath, map[string]any{"mediaId": media}, http.StatusForbidden)
	call(owner, "POST", serverPath, map[string]any{"mediaId": media}, http.StatusCreated)
	call(owner, "POST", serverPath, map[string]any{"mediaId": media}, http.StatusCreated)
	shared := call(reader, "GET", "/emojis", nil, http.StatusOK)
	if !strings.Contains(shared.Body.String(), ws.String()) || !strings.Contains(shared.Body.String(), "салют") {
		t.Fatal("workspace emoji missing from member library")
	}

}
