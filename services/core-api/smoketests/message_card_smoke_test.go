//go:build smoke

package smoketests

import (
	"context"
	"net/http"
	"testing"
)

func TestMessageCardProfile(t *testing.T) {
	const password = "smoke-message-card-fixture-8392"
	author, reader := registerFreshWithPassword(t, password), registerFresh(t)
	workspaceID := createWorkspace(t, author.AccessToken)
	request := func(method, path, token string, body any, status int) []byte {
		t.Helper()
		code, raw := doReq(t, method, path, token, body)
		if code != status {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, code, status, raw)
		}
		return raw
	}
	var invite struct{ Code string }
	mustJSON(t, request(http.MethodPost, "/api/v1/workspaces/"+workspaceID+"/invites", author.AccessToken, map[string]int{"maxUses": 1}, http.StatusCreated), &invite)
	request(http.MethodPost, "/api/v1/invites/"+invite.Code+"/accept", reader.AccessToken, nil, http.StatusOK)
	dmRequest := map[string]string{"userId": author.User.ID}
	request(http.MethodPost, "/api/v1/dm", reader.AccessToken, dmRequest, http.StatusCreated)

	type appearance struct {
		UserID      string `json:"userId"`
		MessageCard string `json:"messageCard"`
	}
	const self = "/api/v1/users/me"
	public := "/api/v1/users/" + author.User.ID
	assertStyle := func(raw []byte, want string) {
		t.Helper()
		var profile appearance
		mustJSON(t, raw, &profile)
		if profile.MessageCard != want {
			t.Fatalf("got messageCard=%q, want %q", profile.MessageCard, want)
		}
	}
	assertStyle(request(http.MethodGet, self, author.AccessToken, nil, http.StatusOK), "")
	assertStyle(request(http.MethodPut, self, author.AccessToken, map[string]string{"messageCard": "glass"}, http.StatusOK), "glass")
	var relogin tokens
	mustJSON(t, request(http.MethodPost, "/api/v1/auth/login", "", map[string]string{"login": author.User.Username, "password": password}, http.StatusOK), &relogin)
	assertStyle(request(http.MethodGet, self, relogin.AccessToken, nil, http.StatusOK), "glass")
	request(http.MethodPut, self, author.AccessToken, map[string]string{"messageCard": "free-form-css"}, http.StatusBadRequest)
	assertStyle(request(http.MethodGet, public, reader.AccessToken, nil, http.StatusOK), "glass")

	var members struct{ Items []appearance }
	mustJSON(t, request(http.MethodGet, "/api/v1/workspaces/"+workspaceID+"/members", reader.AccessToken, nil, http.StatusOK), &members)
	foundAuthor := false
	for _, member := range members.Items {
		if member.UserID == author.User.ID {
			foundAuthor = member.MessageCard == "glass"
		}
	}
	if !foundAuthor {
		t.Fatal("workspace member list omitted the author's card")
	}
	var opened struct{ Peer appearance }
	mustJSON(t, request(http.MethodPost, "/api/v1/dm", reader.AccessToken, dmRequest, http.StatusOK), &opened)
	if opened.Peer.UserID != author.User.ID || opened.Peer.MessageCard != "glass" {
		t.Fatal("opened DM omitted the peer's card")
	}
	var dms struct{ Items []struct{ Peer appearance } }
	mustJSON(t, request(http.MethodGet, "/api/v1/dm", reader.AccessToken, nil, http.StatusOK), &dms)
	if len(dms.Items) != 1 || dms.Items[0].Peer != opened.Peer {
		t.Fatal("DM list did not match the opened peer")
	}

	assertStyle(request(http.MethodPut, self, author.AccessToken, map[string]string{"messageCard": ""}, http.StatusOK), "")
	assertStyle(request(http.MethodGet, public, reader.AccessToken, nil, http.StatusOK), "")
	var resetRecipients int
	if err := dbPool.QueryRow(context.Background(),
		`select count(*) from realtime_events
		 where event_type = 'user.updated' and payload->>'userId' = $1
		   and payload->>'messageCard' = ''
		   and (workspace_id = $2::uuid or user_id = $3::uuid or user_id = $1::uuid)`,
		author.User.ID, workspaceID, reader.User.ID,
	).Scan(&resetRecipients); err != nil {
		t.Fatal(err)
	}
	if resetRecipients != 3 {
		t.Fatalf("expected clear event for the author, workspace and DM peer, got %d", resetRecipients)
	}
}

func TestProfileCollection(t *testing.T) {
	author := registerFresh(t)
	for _, id := range []string{
		"horizon", "singularity", "depth", "sakura", "storm",
		"cyberpunk", "obsidian", "emerald", "cassette", "moonlight",
	} {
		body := map[string]string{"messageCard": id, "avatarDecoration": id, "profileEffect": id, "callCard": id}
		code, raw := doReq(t, http.MethodPut, "/api/v1/users/me", author.AccessToken, body)
		if code != http.StatusOK {
			t.Fatalf("saving %s failed with HTTP %d", id, code)
		}
		var saved map[string]any
		mustJSON(t, raw, &saved)
		for key, expected := range body {
			if saved[key] != expected {
				t.Fatalf("saving %s returned %s=%v", id, key, saved[key])
			}
		}
	}
}
