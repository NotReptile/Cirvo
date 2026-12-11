//go:build smoke

package channel

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/google/uuid"
)

func TestVoiceChannelSounds(t *testing.T) {
	ctx := context.Background()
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
	admin, member, ws, channel, textChannel := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	defer func() {
		exec("delete from audit_log where workspace_id=$1", ws)
		exec("delete from workspaces where id=$1", ws)
		exec("delete from users where id in ($1,$2)", admin, member)
	}()
	for _, id := range []uuid.UUID{admin, member} {
		exec("insert into users(id,username,email,password_hash) values($1,$2,$3,'qa')", id, id.String(), id.String()+"@example.test")
	}
	exec("insert into workspaces(id,name,slug,owner_user_id) values($1,'Sound QA',$2,$3)", ws, ws.String(), admin)
	exec("insert into workspace_members(workspace_id,user_id,role_code) values($1,$2,'owner'),($1,$3,'member')", ws, admin, member)
	exec("insert into channels(id,workspace_id,name,kind) values($1,$2,'Sound QA','voice'),($3,$2,'Text QA','text')", channel, ws, textChannel)
	m := NewModule(db, nil, nil, nil, slog.Default())
	request := func(handler http.HandlerFunc, method string, actor, ch uuid.UUID, payload string, want int) []byte {
		t.Helper()
		req := httptest.NewRequest(method, "/", strings.NewReader(payload))
		req.SetPathValue("workspaceId", ws.String())
		req.SetPathValue("channelId", ch.String())
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler(rec, req.WithContext(authctx.With(ctx, actor, uuid.New())))
		if rec.Code != want {
			t.Fatalf("%s got %d: %s", method, rec.Code, rec.Body.String())
		}
		return rec.Body.Bytes()
	}
	update := func(actor, ch uuid.UUID, payload string, want int) {
		t.Helper()
		request(m.handleUpdate, http.MethodPatch, actor, ch, payload, want)
	}
	update(member, channel, `{"voiceJoinSound":"bell"}`, http.StatusForbidden)
	update(admin, textChannel, `{"voiceJoinSound":"bell"}`, http.StatusBadRequest)
	update(admin, channel, `{"voiceJoinSound":"bell","voiceLeaveSound":"unknown"}`, http.StatusBadRequest)
	update(admin, channel, `{"voiceJoinSound":"bell"}`, http.StatusOK)
	update(admin, channel, `{"voiceLeaveSound":"off"}`, http.StatusOK)
	verify := func(item channelView) {
		t.Helper()
		if item.VoiceJoinSound == nil || *item.VoiceJoinSound != "bell" || item.VoiceLeaveSound == nil || *item.VoiceLeaveSound != "off" {
			t.Fatalf("missing saved settings in %+v", item)
		}
	}
	var item channelView
	if err := json.Unmarshal(request(m.handleGet, http.MethodGet, member, channel, "", http.StatusOK), &item); err != nil {
		t.Fatal(err)
	}
	verify(item)
	var list struct{ Items []channelView }
	if err := json.Unmarshal(request(m.handleList, http.MethodGet, member, channel, "", http.StatusOK), &list); err != nil {
		t.Fatal(err)
	}
	for _, item := range list.Items {
		if item.ID == channel.String() {
			verify(item)
			return
		}
	}
	t.Fatal("channel missing from member's list")
}
