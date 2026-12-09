//go:build smoke

package channel

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/NotReptile/Cirvo/libs/shared-go/channelacl"
	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/google/uuid"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAudienceSelection(t *testing.T) {
	ctx := context.Background()
	db, err := postgres.ConnectFromEnv(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	owner, person, byRole, ws, ch, role := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	users := []uuid.UUID{owner, person, byRole}
	defer func() {
		exec("delete from audit_log where actor_user_id=$1", owner)
		exec("delete from workspaces where id=$1", ws)
		exec("delete from users where id=any($1)", users)
	}()
	for _, id := range users {
		exec("insert into users(id,username,email,password_hash) values($1,$2,$3,'qa')", id, id.String(), id.String()+"@example.test")
	}
	exec("insert into workspaces(id,name,slug,owner_user_id) values($1,'Audience QA',$2,$3)", ws, ws.String(), owner)
	exec("insert into workspace_members(workspace_id,user_id,role_code) values($1,$2,'owner'),($1,$3,'member'),($1,$4,'member')", ws, owner, person, byRole)
	exec("insert into channels(id,workspace_id,name,kind) values($1,$2,'Audience QA','text')", ch, ws)
	exec("insert into workspace_roles(id,workspace_id,code,name) values($1,$2,'listener','Listener')", role, ws)
	exec("insert into workspace_role_members(workspace_id,user_id,role_id) values($1,$2,$3)", ws, byRole, role)
	exec("insert into channel_role_overrides(channel_id,role_id,role_code,denied_actions) values($1,$2,'listener',array['message.react'])", ch, role)
	m := NewModule(db, nil, nil, nil, nil)
	request := func(actor uuid.UUID, method, body string, want int) string {
		t.Helper()
		req := httptest.NewRequest(method, "/", strings.NewReader(body))
		req.SetPathValue("channelId", ch.String())
		req = req.WithContext(authctx.With(ctx, actor, uuid.New()))
		req.Header.Set("Content-Type", "application/json")
		out := httptest.NewRecorder()
		m.channelAudience(out, req)
		if out.Code != want {
			t.Fatalf("%s got %d: %s", method, out.Code, out.Body.String())
		}
		return out.Body.String()
	}
	check := func(id uuid.UUID, want bool) {
		t.Helper()
		v, err := channelacl.VisibleChannel(ctx, db, ch, id)
		_, ok := Resolve(ctx, db, ch, id)
		if err != nil || v != want || ok != want {
			t.Fatalf("HTTP %v and realtime %v want %v: %v", ok, v, want, err)
		}
	}
	req := fmt.Sprintf(`{"restricted":true,"roles":["listener"],"members":["%s"]}`, person)
	request(person, "PUT", req, 403)
	request(owner, "PUT", req, 204)
	var view audienceView
	if err := json.Unmarshal([]byte(request(owner, "GET", "", 200)), &view); err != nil || !view.Restricted || len(view.Members) != 1 || len(view.Roles) != 1 {
		t.Fatalf("audience %#v, %v", view, err)
	}
	check(person, true)
	check(byRole, true)
	request(owner, "PUT", `{"restricted":true,"roles":["unknown"],"members":[]}`, 400)
	check(byRole, true)
	request(owner, "PUT", `{"restricted":true,"roles":[],"members":[]}`, 204)
	check(person, false)
	check(byRole, false)
	check(owner, true)
	var kept bool
	if err := db.QueryRow(ctx, "select 'message.react'=any(denied_actions) from channel_role_overrides where channel_id=$1 and role_id=$2", ch, role).Scan(&kept); err != nil || !kept {
		t.Fatalf("existing reaction restriction lost: %v", err)
	}
	request(owner, "PUT", `{"restricted":false,"roles":[],"members":[]}`, 204)
	check(person, true)
}
