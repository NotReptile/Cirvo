//go:build smoke

package smoketests

import (
	"bytes"
	"context"
	"net/http"
	"testing"

	"github.com/google/uuid"
)

func TestThreadDeletion(t *testing.T) {
	owner, creator, author, mod := registerFresh(t), registerFresh(t), registerFresh(t), registerFresh(t)
	ws := createWorkspace(t, owner.AccessToken)
	text := createTextChannel(t, owner.AccessToken, ws)
	neighbor := createTextChannel(t, owner.AccessToken, ws)
	ch := "/api/v1/channels/"
	work := "/api/v1/workspaces/" + ws
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := dbPool.Exec(context.Background(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	assertCount := func(want int, sql string, args ...any) {
		t.Helper()
		var got int
		if err := dbPool.QueryRow(context.Background(), sql, args...).Scan(&got); err != nil || got != want {
			t.Fatalf("%s: got %d want %d err=%v", sql, got, want, err)
		}
	}
	request := func(who tokens, method, path string, body any, want int) []byte {
		t.Helper()
		code, raw := doReq(t, method, path, who.AccessToken, body)
		if code != want {
			t.Fatalf("%s %s got %d want %d: %s", method, path, code, want, raw)
		}
		return raw
	}
	post := func(channel, body string) string {
		t.Helper()
		var msg idView
		mustJSON(t, request(author, "POST", ch+channel+"/messages",
			map[string]string{"body": body, "clientMessageId": uuid.NewString()}, 201), &msg)
		return msg.ID
	}
	type threadView struct {
		ID, ThreadCreatorID string
	}
	open := func(who tokens, root string, want int) threadView {
		t.Helper()
		var thread threadView
		mustJSON(t, request(who, "POST", ch+text+"/messages/"+root+"/thread", map[string]string{}, want), &thread)
		return thread
	}
	for _, member := range []tokens{creator, author, mod} {
		exec(`insert into workspace_members(workspace_id,user_id,role_code) values($1,$2,'member')`, ws, member.User.ID)
	}
	role := uuid.NewString()
	exec(`insert into workspace_roles(id, workspace_id, code, name, base_action_mask)
		values ($1, $2, 'thread_mod', 'Thread moderator', array['channel.view','message.moderate'])`, role, ws)
	exec(`insert into workspace_role_members(workspace_id,role_id,user_id) values ($1,$2,$3)`, ws, role, mod.User.ID)

	root := post(text, "Keep this message")
	thread := open(creator, root, 201)
	if thread.ID == "" || thread.ThreadCreatorID != creator.User.ID || open(author, root, 200) != thread {
		t.Fatal("opening an existing thread must preserve the identity of the original creator")
	}
	var fetched threadView
	mustJSON(t, request(author, "GET", ch+thread.ID, nil, 200), &fetched)
	if fetched != thread {
		t.Fatal("missing thread creator after reload")
	}
	var list struct{ Items []threadView }
	mustJSON(t, request(creator, "GET", work+"/channels", nil, 200), &list)
	found := false
	for _, item := range list.Items {
		found = found || item == thread
	}
	if !found {
		t.Fatal("thread identity missing from channel list")
	}
	sibling := open(creator, post(text, "Another message"), 201)
	kept := post(sibling.ID, "Keep this reply")
	reply := post(thread.ID, "threadsearchtoken")
	exec(`update messages set pinned_at=now() where id in ($1,$2)`, root, reply)
	exec(`insert into message_reactions(message_id,user_id,emoji) values($1,$2,'👍')`, reply, creator.User.ID)
	exec(`insert into read_receipts(channel_id,user_id,last_read_message_id) values ($1,$2,$3)
		on conflict (channel_id,user_id) do update set last_read_message_id=excluded.last_read_message_id`, thread.ID, creator.User.ID, reply)
	media := uuid.NewString()
	exec(`insert into media_objects(id,object_key,bucket,content_type,size_bytes)
		values ($1,$2,'test','image/png',1)`, media, uuid.NewString())
	exec(`insert into message_attachments(message_id,media_id) values ($1,$3),($2,$3)`, root, reply, media)
	path := ch + text + "/threads/" + thread.ID
	request(author, "DELETE", path, nil, 403)
	request(creator, "DELETE", ch+thread.ID, nil, 403)
	request(creator, "DELETE", ch+text+"/threads/"+text, nil, 400)
	request(owner, "DELETE", ch+neighbor+"/threads/"+thread.ID, nil, 204)
	request(owner, "DELETE", ch+text+"/threads/"+neighbor, nil, 204)
	request(owner, "GET", ch+neighbor, nil, 200)
	for _, id := range []string{text, thread.ID} {
		exec(`insert into channel_user_overrides(channel_id,user_id,denied_actions) values($1,$2,array['channel.view'])`, id, creator.User.ID)
		request(creator, "DELETE", path, nil, 404)
		request(creator, "POST", ch+text+"/messages/"+root+"/thread", map[string]string{}, 404)
		exec(`delete from channel_user_overrides where channel_id=$1 and user_id=$2`, id, creator.User.ID)
	}
	forum, forumPost := uuid.NewString(), uuid.NewString()
	exec(`insert into channels(id,workspace_id,kind,name) values($1,$2,'forum','forum')`, forum, ws)
	exec(`insert into channels(id,workspace_id,kind,name,parent_channel_id) values($1,$2,'thread','post',$3)`, forumPost, ws, forum)
	request(owner, "DELETE", ch+forum+"/threads/"+forumPost, nil, 404)
	request(owner, "DELETE", ch+text+"/threads/"+forumPost, nil, 204)
	request(owner, "GET", ch+forumPost, nil, 200)
	exec(`update channels set parent_channel_id=$1 where id=$2`, thread.ID, forumPost)
	request(creator, "DELETE", path, nil, 409)
	exec(`update channels set parent_channel_id=$1 where id=$2`, forum, forumPost)

	search := work + "/search?q=threadsearchtoken"
	if !bytes.Contains(request(owner, "GET", search, nil, 200), []byte(reply)) {
		t.Fatal("reply should be visible in search before deletion")
	}
	// Both requests target the same row. Only the winner emits an event and an audit record.
	t.Run("concurrent", func(t *testing.T) {
		for i := 0; i < 2; i++ {
			t.Run("delete", func(t *testing.T) {
				t.Parallel()
				code, raw := doReq(t, http.MethodDelete, path, creator.AccessToken, nil)
				if code != 204 {
					t.Fatalf("delete: %d %s", code, raw)
				}
			})
		}
	})
	request(creator, "GET", ch+thread.ID, nil, 404)
	request(owner, "GET", ch+thread.ID+"/pins", nil, 404)
	for _, url := range []string{search, work + "/unread", work + "/channels", ch + text + "/messages", ch + text + "/pins"} {
		raw := request(owner, "GET", url, nil, 200)
		if bytes.Contains(raw, []byte(reply)) || bytes.Contains(raw, []byte(thread.ID)) {
			t.Fatalf("stale thread in %s", url)
		}
	}
	assertCount(1, `select count(*) from messages where id=$1 and channel_id=$2 and body='Keep this message' and pinned_at is not null`, root, text)
	assertCount(1, `select count(*) from messages where id=$1 and channel_id=$2`, kept, sibling.ID)
	assertCount(0, `select count(*) from messages where channel_id=$1`, thread.ID)
	assertCount(0, `select count(*) from message_reactions where message_id=$1`, reply)
	assertCount(0, `select count(*) from read_receipts where channel_id=$1`, thread.ID)
	assertCount(0, `select count(*) from message_attachments where message_id=$1`, reply)
	assertCount(1, `select count(*) from message_attachments where message_id=$1 and media_id=$2`, root, media)
	assertCount(1, `select count(*) from realtime_events where event_type='channel.deleted' and channel_id=$1
		and payload->>'channelId'=$2 and payload->>'rootMessageId'=$3 and payload->>'parentChannelId'=$4`, text, thread.ID, root, text)
	assertCount(1, `select count(*) from audit_log where action_code='thread.deleted' and target_id=$1 and actor_user_id=$2`, thread.ID, creator.User.ID)

	newThread := open(author, root, 201)
	request(creator, "DELETE", path, nil, 204)
	request(author, "GET", ch+newThread.ID, nil, 200)
	exec(`update channels set thread_creator_id=null where id=$1`, newThread.ID)
	request(author, "DELETE", ch+text+"/threads/"+newThread.ID, nil, 403)
	request(mod, "DELETE", ch+text+"/threads/"+newThread.ID, nil, 204)
	request(owner, "DELETE", ch+sibling.ID, nil, 204)
	assertCount(1, `select count(*) from realtime_events where event_type='channel.deleted' and channel_id=$1
		and payload->>'channelId'=$2`, text, sibling.ID)
}
