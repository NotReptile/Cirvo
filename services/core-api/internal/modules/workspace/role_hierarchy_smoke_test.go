//go:build smoke

package workspace_test

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/role"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/workspace"
)

func TestDelegatedRoleManagementKeepsHierarchy(t *testing.T) {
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
	owner, editor, ordinary := uuid.New(), uuid.New(), uuid.New()
	users := []uuid.UUID{owner, editor, ordinary}
	defer func() {
		exec(`delete from audit_log where actor_user_id = any($1)`, users)
		exec(`delete from users where id = any($1)`, users)
	}()
	for _, id := range users {
		exec(`insert into users(id, email, username, password_hash) values($1, $2, $3, 'qa-fixture')`,
			id, id.String()+"@role-hierarchy.test", "qa_"+id.String()[:8])
	}
	router := assistantRoleRouter{http.NewServeMux()}
	workspace.NewModule(db, nil, nil, slog.Default()).RegisterRoutes(router)
	role.NewModule(db, slog.Default(), nil).RegisterRoutes(router)
	request := func(actor uuid.UUID, method, path string, body any, status int) *httptest.ResponseRecorder {
		t.Helper()
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, "/api/v1"+path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req = req.WithContext(authctx.With(ctx, actor, uuid.New()))
		response := httptest.NewRecorder()
		router.ServeHTTP(response, req)
		if response.Code != status {
			t.Fatalf("%s %s gave %d, want %d: %s", method, path, response.Code, status, response.Body)
		}
		return response
	}
	responseID := func(response *httptest.ResponseRecorder) uuid.UUID {
		t.Helper()
		var reply struct{ ID uuid.UUID }
		if err := json.Unmarshal(response.Body.Bytes(), &reply); err != nil || reply.ID == uuid.Nil {
			t.Fatalf("missing response ID: %s (%v)", response.Body, err)
		}
		return reply.ID
	}
	ws := responseID(request(owner, "POST", "/workspaces", map[string]string{
		"name": "Role hierarchy QA", "slug": "roles-" + owner.String()[:8],
	}, http.StatusCreated))
	defer exec(`delete from workspaces where id = $1`, ws)
	for id, code := range map[uuid.UUID]string{editor: role.CodeModerator, ordinary: role.CodeMember} {
		exec(`insert into workspace_members(workspace_id, user_id, role_code) values($1, $2, $3)`, ws, id, code)
		if err := role.AssignSystemRole(ctx, db, ws, id, code); err != nil {
			t.Fatal(err)
		}
	}
	path := "/workspaces/" + ws.String()
	delegated := responseID(request(owner, "POST", path+"/roles", map[string]any{
		"code": "delegated", "name": "Delegated editor", "position": 40,
		"baseActionMask": []string{"role.manage", "member.manage_role"},
	}, http.StatusCreated))
	delegatedPath := path + "/roles/" + delegated.String()
	request(owner, "POST", delegatedPath+"/members/"+editor.String(), nil, http.StatusNoContent)
	lower := responseID(request(editor, "POST", path+"/roles", map[string]any{
		"code": "lower", "name": "Lower role", "position": 20, "baseActionMask": []string{"message.write"},
	}, http.StatusCreated))
	lowerPath := path + "/roles/" + lower.String()
	request(editor, "PATCH", lowerPath, map[string]string{"name": "Lower role updated"}, http.StatusOK)
	request(editor, "POST", lowerPath+"/members/"+ordinary.String(), nil, http.StatusNoContent)
	request(editor, "PATCH", delegatedPath, map[string]any{"baseActionMask": []string{"member.manage_role"}}, http.StatusForbidden)
	request(ordinary, "PATCH", lowerPath, map[string]string{"name": "Requires role management"}, http.StatusForbidden)
}
