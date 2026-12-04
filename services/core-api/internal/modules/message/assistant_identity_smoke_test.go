//go:build smoke

package message

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/core-api/internal/assistant"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/channel"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/role"
	"github.com/NotReptile/Cirvo/services/core-api/internal/serversettings"
)

func TestAssistantMessagesDoNotExposeRequestAuthor(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	db, err := postgres.ConnectFromEnv(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	user, workspace, channelID := uuid.New(), uuid.New(), uuid.New()
	prompt, reply := uuid.New(), uuid.New()
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, statement, args...); err != nil {
			t.Fatal(err)
		}
	}
	defer func() {
		_, _ = db.Exec(context.Background(), `delete from workspaces where id = $1`, workspace)
		_, _ = db.Exec(context.Background(), `delete from users where id = $1`, user)
	}()
	exec(`insert into users(id, email, username, password_hash) values($1, $2, $3, 'qa-fixture')`,
		user, user.String()+"@assistant.test", "qa_author_"+user.String()[:8])
	exec(`insert into workspaces(id, slug, name, owner_user_id) values($1, $2, 'Assistant QA', $3)`,
		workspace, workspace.String(), user)
	exec(`insert into workspace_members(workspace_id, user_id, role_code) values($1, $2, 'owner')`, workspace, user)
	if err := role.SeedDefaults(ctx, db, workspace); err != nil {
		t.Fatal(err)
	}
	if err := role.AssignSystemRole(ctx, db, workspace, user, role.CodeOwner); err != nil {
		t.Fatal(err)
	}
	exec(`insert into channels(id, workspace_id, kind, name) values($1, $2, 'text', 'Assistant QA')`, channelID, workspace)
	const body = "@assistant: long sample"
	exec(`insert into messages(id, channel_id, author_user_id, kind, body)
		values($1, $2, $3, 'user', $4)`, prompt, channelID, user, body)

	long := strings.Repeat("Отключите вспышку. ", 8000) + "\nКОНЕЦ-16"
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		choice := map[string]any{"finish_reason": "stop", "message": map[string]string{"role": "assistant", "content": long}}
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{choice}})
	}))
	defer provider.Close()
	answer, err := assistant.RequestChatCompletion(ctx, provider.URL+"/v1/chat/completions", "test-model", "", assistantPrompt(body))
	if err != nil {
		t.Fatal(err)
	}
	m := &Module{db: db, settings: serversettings.NewProvider(db), logger: slog.Default()}
	scope := channel.Scope{WorkspaceID: workspace, Kind: "text"}
	m.writeAssistantAnswer(ctx, scope, channelID, user, prompt, body, formatAssistantAnswer(answer, nil))
	var storedID uuid.UUID
	var storedBody string
	if err := db.QueryRow(ctx, `select id, body from messages where reply_to_message_id=$1 and kind='bot_assistant'`, prompt).Scan(&storedID, &storedBody); err != nil {
		t.Fatal(err)
	}
	if storedBody != long {
		t.Fatalf("stored answer is %d bytes, want %d", len(storedBody), len(long))
	}
	req := httptest.NewRequestWithContext(authctx.With(ctx, user, uuid.Nil), http.MethodGet, "/api/v1/channels/"+channelID.String()+"/messages", nil)
	req.SetPathValue("channelId", channelID.String())
	w := httptest.NewRecorder()
	m.handleList(w, req)
	var history struct{ Items []messageView }
	if err := json.Unmarshal(w.Body.Bytes(), &history); err != nil || w.Code != http.StatusOK || len(history.Items) != 2 {
		t.Fatalf("GET messages status = %d, rows = %d, decode error = %v", w.Code, len(history.Items), err)
	}
	view := history.Items[0]
	if view.AuthorID != assistant.Identity || view.Kind != "bot_assistant" || view.ReplyTo == nil || view.ReplyTo.AuthorID != user.String() || view.Body != long {
		t.Fatalf("GET assistant answer kind=%q, author=%q, bytes=%d, want bytes=%d", view.Kind, view.AuthorID, len(view.Body), len(long))
	}
	t.Logf("PostgreSQL and GET returned the full %d-byte assistant answer with its final marker", len(long))

	exec(`insert into messages(id, channel_id, author_user_id, kind, body, reply_to_message_id)
		values($1,$2,$3,'user','follow-up',$4)`, reply, channelID, user, storedID)
	view, err = m.loadMessageView(ctx, reply, user)
	if err != nil || view.AuthorID != user.String() || view.ReplyTo == nil || view.ReplyTo.AuthorID != "assistant" {
		t.Fatalf("assistant reply preview has incorrect public identity: %#v (%v)", view, err)
	}
}
