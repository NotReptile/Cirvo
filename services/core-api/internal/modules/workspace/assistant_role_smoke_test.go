//go:build smoke

package workspace_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/category"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/channel"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/message"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/profile"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/role"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/workspace"
	"github.com/NotReptile/Cirvo/services/core-api/internal/serversettings"
)

type assistantRoleRouter struct{ *http.ServeMux }

func (r assistantRoleRouter) Protected(pattern string, handler http.HandlerFunc) {
	r.HandleFunc(pattern, handler)
}

func (r assistantRoleRouter) Public(pattern string, handler http.HandlerFunc) {
	r.HandleFunc(pattern, handler)
}

func TestAssistantRoleAppearsAsNonAssignableWorkspaceMember(t *testing.T) {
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
	owner, human, outsider := uuid.New(), uuid.New(), uuid.New()
	defer func() {
		if _, err := db.Exec(context.Background(), `delete from audit_log where actor_user_id = $1`, owner); err != nil {
			t.Error(err)
		}
		if _, err := db.Exec(context.Background(), `delete from users where id = any($1)`, []uuid.UUID{owner, human, outsider}); err != nil {
			t.Error(err)
		}
	}()
	for id, username := range map[uuid.UUID]string{
		owner: "qa_owner_" + owner.String()[:8], human: "assistant", outsider: "qa_out_" + outsider.String()[:8],
	} {
		exec(`insert into users(id, email, username, password_hash) values($1, $2, $3, 'qa-fixture')`,
			id, id.String()+"@assistant-role.test", username)
	}
	before, err := serversettings.AssistantEnabled(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		_, _ = db.Exec(context.Background(), `update server_settings set assistant_enabled = $1 where id`, before)
	}()

	logger := slog.New(slog.NewTextHandler(t.Output(), nil))
	router := assistantRoleRouter{http.NewServeMux()}
	workspace.NewModule(db, nil, nil, logger).RegisterRoutes(router)
	role.NewModule(db, logger, nil).RegisterRoutes(router)
	channel.NewModule(db, nil, nil, nil, logger).RegisterRoutes(router)
	category.NewModule(db, nil, logger).RegisterRoutes(router)
	profile.NewModule(db, nil, logger).RegisterRoutes(router)
	message.NewModule(db, nil, nil, nil, logger).RegisterRoutes(router)
	call := func(actor uuid.UUID, method, path string, body any) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(method, "/api/v1"+path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req = req.WithContext(authctx.With(ctx, actor, uuid.New()))
		got := httptest.NewRecorder()
		router.ServeHTTP(got, req)
		return got
	}
	expect := func(response *httptest.ResponseRecorder, status int) {
		t.Helper()
		if response.Code != status {
			t.Fatalf("unexpected status %d, want %d: %s", response.Code, status, response.Body)
		}
	}
	created := call(owner, http.MethodPost, "/workspaces", map[string]string{
		"slug": "roles-qa-" + owner.String()[:8], "name": "Assistant Roles QA",
	})
	expect(created, http.StatusCreated)
	var ws struct{ ID string }
	if err := json.Unmarshal(created.Body.Bytes(), &ws); err != nil || ws.ID == "" {
		t.Fatalf("workspace response = %s (%v)", created.Body, err)
	}
	defer func() { _, _ = db.Exec(context.Background(), `delete from workspaces where id = $1`, ws.ID) }()
	exec(`insert into workspace_members(workspace_id, user_id, role_code) values($1, $2, 'member')`, ws.ID, human)

	wsPath := "/workspaces/" + ws.ID
	expect(call(owner, http.MethodPost, wsPath+"/roles", map[string]any{
		"code": "assistant", "name": "Ассистент", "baseActionMask": []string{"channel.view"},
	}), http.StatusCreated)
	resp := call(owner, http.MethodGet, wsPath+"/roles", nil)
	expect(resp, http.StatusOK)
	type roleItem struct {
		ID, Code, Name, Bot, Color    string
		Position                      int
		System, Hoisted, Assignable   bool
		BaseActionMask, MemberUserIDs []string
	}
	var roleList struct{ Items []roleItem }
	if err := json.Unmarshal(resp.Body.Bytes(), &roleList); err != nil {
		t.Fatal(err)
	}
	var bot, existing roleItem
	for _, entry := range roleList.Items {
		if entry.Code == role.CodeAssistant {
			bot = entry
		}
		if entry.Code == "assistant" {
			existing = entry
		}
	}
	if bot.ID == "" || bot.Name != "Ассистент" || bot.Bot != "assistant" || !bot.System || !bot.Hoisted || bot.Assignable ||
		len(bot.BaseActionMask) != 0 || len(bot.MemberUserIDs) != 0 {
		t.Fatalf("incorrect assistant role: %#v", bot)
	}
	if existing.ID == "" || !existing.Assignable || existing.Bot != "" || len(existing.BaseActionMask) != 1 {
		t.Fatalf("ordinary role with overlapping name was lost: %#v", existing)
	}
	for _, entry := range roleList.Items {
		switch entry.Code {
		case role.CodeOwner, role.CodeAdmin, role.CodeModerator:
			if entry.Position <= bot.Position {
				t.Fatalf("assistant position %d exceeds %s role (%d)", bot.Position, entry.Code, entry.Position)
			}
		}
	}
	rolePath := wsPath + "/roles/" + bot.ID
	expect(call(owner, http.MethodPatch, rolePath, map[string]any{"position": 24, "color": "#5fbbdf"}), http.StatusOK)
	expect(call(human, http.MethodPatch, rolePath, map[string]any{"position": 88}), http.StatusForbidden)
	expect(call(owner, http.MethodPatch, rolePath, map[string]any{"baseActionMask": []string{"workspace.update"}}), http.StatusForbidden)
	expect(call(owner, http.MethodPost, rolePath+"/members/"+human.String(), nil), http.StatusForbidden)
	expect(call(owner, http.MethodDelete, rolePath+"/members/"+human.String(), nil), http.StatusForbidden)
	expect(call(owner, http.MethodPost, rolePath+"/members/assistant", nil), http.StatusBadRequest)
	expect(call(owner, http.MethodDelete, rolePath, nil), http.StatusForbidden)
	expect(call(owner, http.MethodPatch, wsPath+"/members/"+human.String(), map[string]string{"role": role.CodeAssistant}), http.StatusBadRequest)
	expect(call(owner, http.MethodDelete, wsPath+"/members/assistant", nil), http.StatusBadRequest)
	expect(call(owner, http.MethodGet, "/users/assistant", nil), http.StatusBadRequest)
	if _, err := db.Exec(ctx, `insert into workspace_role_members(workspace_id, role_id, user_id) values($1, $2, $3)`,
		ws.ID, bot.ID, human); err == nil {
		t.Fatal("database allowed the assistant role to be assigned to a user")
	} else {
		var failure *pgconn.PgError
		if !errors.As(err, &failure) || failure.Code != "23514" {
			t.Fatalf("assignment guard failed unexpectedly: %v", err)
		}
	}

	var channelID uuid.UUID
	if err := db.QueryRow(ctx, `select id from channels where workspace_id = $1 and kind = 'text' limit 1`, ws.ID).Scan(&channelID); err != nil {
		t.Fatal(err)
	}
	categoryID := uuid.New()
	exec(`insert into channel_categories(id, workspace_id, name) values($1, $2, 'Assistant QA')`, categoryID, ws.ID)
	override := map[string]any{"overrides": []map[string]any{{"roleCode": role.CodeAssistant, "granted": []string{"channel.view"}}}}
	expect(call(owner, http.MethodPut, "/channels/"+channelID.String()+"/permissions", override), http.StatusBadRequest)
	expect(call(owner, http.MethodPut, "/categories/"+categoryID.String()+"/permissions", override), http.StatusBadRequest)

	exec(`update server_settings set assistant_enabled = false where id`)
	memberPath := wsPath + "/members"
	resp = call(human, http.MethodGet, memberPath, nil)
	expect(resp, http.StatusOK)
	if bytes.Contains(resp.Body.Bytes(), []byte(`"userId":"assistant"`)) {
		t.Fatal("disabled assistant was exposed in the member list")
	}
	exec(`update server_settings set assistant_enabled = true where id`)
	expect(call(outsider, http.MethodGet, memberPath, nil), http.StatusNotFound)
	resp = call(human, http.MethodGet, memberPath, nil)
	expect(resp, http.StatusOK)
	var members struct {
		MemberCount int
		Items       []struct{ UserID, Username, Role, Bot string }
	}
	if err := json.Unmarshal(resp.Body.Bytes(), &members); err != nil {
		t.Fatal(err)
	}
	if len(members.Items) != 3 || members.MemberCount != 2 {
		t.Fatalf("incorrect roster or human count: %s", resp.Body)
	}
	var projected, realUser bool
	for _, member := range members.Items {
		if member.UserID == "assistant" {
			projected = member.Username == "assistant" && member.Role == role.CodeAssistant && member.Bot == "assistant"
		}
		if member.UserID == human.String() {
			realUser = member.Username == "assistant" && member.Role == "member" && member.Bot == ""
		}
	}
	if !projected || !realUser {
		t.Fatalf("assistant username collision corrupted the roster: %s", resp.Body)
	}

	type createdMessage struct {
		ID       string
		Mentions []string
	}
	post := func(body string) createdMessage {
		t.Helper()
		resp := call(owner, http.MethodPost, "/channels/"+channelID.String()+"/messages", map[string]string{"body": body})
		expect(resp, http.StatusCreated)
		var result createdMessage
		if err := json.Unmarshal(resp.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	botQuery := post("@assistant: вопрос боту")
	humanMessage := post("@assistant вопрос участнику")
	if len(botQuery.Mentions) != 0 || len(humanMessage.Mentions) != 1 || humanMessage.Mentions[0] != human.String() {
		t.Fatalf("incorrect mention routing, explicit=%#v, human=%#v", botQuery, humanMessage)
	}
	defer func() {
		_, _ = db.Exec(context.Background(), `delete from notification_jobs where payload ->> 'messageId' in ($1, $2)`,
			botQuery.ID, humanMessage.ID)
	}()
	var botJobs, humanJobs int
	err = db.QueryRow(ctx, `select
		count(*) filter (where payload ->> 'messageId' = $1),
		count(*) filter (where payload ->> 'messageId' = $2)
		from notification_jobs where kind = 'mention'`, botQuery.ID, humanMessage.ID).Scan(&botJobs, &humanJobs)
	if err != nil || botJobs != 0 || humanJobs != 1 {
		t.Fatalf("incorrect notification routing, explicit=%d, human=%d (%v)", botJobs, humanJobs, err)
	}
}
