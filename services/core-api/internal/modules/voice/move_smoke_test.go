//go:build smoke

package voice

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/NotReptile/Cirvo/libs/shared-go/musicbot"
	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/libs/shared-go/realtimebus"
	"github.com/NotReptile/Cirvo/libs/shared-go/redisstore"
	"github.com/NotReptile/Cirvo/libs/shared-go/voicemembership"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
)

func TestVoiceChannelTransitions(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	db, err := postgres.ConnectFromEnv(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	redis, err := redisstore.ConnectFromEnv(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer redis.Close()

	owner, mover, target, ws, custom := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	source, destination, private, archived := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	ownerSession, moverSession, targetSession, secondSession := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, statement, args...); err != nil {
			t.Fatal(err)
		}
	}
	defer func() {
		// Moderator actions retain a foreign key to the actor. Remove this
		// fixture's audit entries before the workspace loses its audit scope.
		if _, err := db.Exec(context.Background(), `delete from audit_log where workspace_id=$1`, ws); err != nil {
			t.Error(err)
		}
		_, _ = db.Exec(context.Background(), `delete from realtime_events where workspace_id = $1`, ws)
		_, _ = db.Exec(context.Background(), `delete from workspaces where id = $1`, ws)
		if _, err := db.Exec(context.Background(), `delete from users where id = any($1)`, []uuid.UUID{owner, mover, target}); err != nil {
			t.Error(err)
		}
	}()
	for _, id := range []uuid.UUID{owner, mover, target} {
		exec(`insert into users(id, email, username, password_hash) values($1, $2, $3, 'test-fixture')`,
			id, id.String()+"@voice.test", id.String())
	}
	exec(`insert into workspaces(id, slug, name, owner_user_id) values($1, $2, 'Voice QA', $3)`, ws, ws.String(), owner)
	exec(`insert into workspace_members(workspace_id, user_id, role_code)
		values($1, $2, 'owner'), ($1, $3, 'member'), ($1, $4, 'member')`, ws, owner, mover, target)
	exec(`insert into workspace_roles(id, workspace_id, code, name, base_action_mask)
		values($1, $2, 'voice-test', 'Voice QA', array['channel.view'])`, custom, ws)
	exec(`insert into workspace_role_members(workspace_id, role_id, user_id) values($1, $2, $3)`, ws, custom, mover)
	for _, id := range []uuid.UUID{source, destination, private, archived} {
		exec(`insert into channels(id, workspace_id, kind, name) values($1, $2, 'voice', 'Voice QA')`, id, ws)
	}
	exec(`update channels set is_private = true, voice_join_sound = 'bell', voice_leave_sound = 'off' where id = $1`, private)
	exec(`insert into channel_members(channel_id, user_id) values($1, $2)`, private, mover)
	exec(`update channels set archived_at = now() where id = $1`, archived)
	for session, user := range map[uuid.UUID]uuid.UUID{
		ownerSession: owner, moverSession: mover, targetSession: target, secondSession: target,
	} {
		exec(`insert into user_sessions(id, user_id, refresh_token_hash, refresh_expires_at, device_label)
			values($1, $2, $3, now() + interval '1 day', 'Voice QA')`, session, user, session.String())
	}
	m := NewModule(db, realtimebus.NewPublisher(redis, db), false, slog.New(slog.NewTextHandler(t.Output(), nil)))
	request := func(handler http.HandlerFunc, user, sid, channelID uuid.UUID, body any) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(body)
		r := httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(raw))
		r.SetPathValue("channelId", channelID.String())
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handler(w, r.WithContext(authctx.With(ctx, user, sid)))
		return w
	}
	requireStatus := func(w *httptest.ResponseRecorder, status int) {
		t.Helper()
		if w.Code != status {
			t.Fatalf("status %d, want %d: %s", w.Code, status, w.Body)
		}
	}
	readParticipant := func(sid, expectedChannel uuid.UUID) uuid.UUID {
		t.Helper()
		var gotChannel, id uuid.UUID
		if err := db.QueryRow(ctx, `select channel_id, membership_id from channel_participants where session_id = $1`, sid).
			Scan(&gotChannel, &id); err != nil || gotChannel != expectedChannel {
			t.Fatalf("session is in %s, want %s: %v", gotChannel, expectedChannel, err)
		}
		return id
	}
	move := func(actor, actorSession, from, to uuid.UUID) *httptest.ResponseRecorder {
		return request(m.handleMove, actor, actorSession, to, map[string]uuid.UUID{"fromChannelId": from, "sessionId": targetSession})
	}

	client := uuid.New()
	clientBody := map[string]uuid.UUID{"leaseOwner": client}
	requireStatus(request(m.handleJoin, target, targetSession, source, clientBody), http.StatusOK)
	requireStatus(request(m.handleJoin, target, secondSession, source, nil), http.StatusOK)
	original := readParticipant(targetSession, source)
	audioBody := func(membershipID uuid.UUID, revision int64, muted, deafened bool) map[string]any {
		return map[string]any{"membershipId": membershipID, "leaseOwner": client, "audioRevision": revision, "selfMuted": muted, "selfDeafened": deafened}
	}
	t.Run("audio switches are scoped to one current leased membership", func(t *testing.T) {
		update := audioBody(original, 2, false, true)
		invalid := audioBody(original, 1, true, true)
		invalid["speaking"] = true
		requireStatus(request(m.handleAudio, target, targetSession, source, invalid), http.StatusBadRequest)
		delete(invalid, "speaking")
		invalid["leaseOwner"] = uuid.New()
		requireStatus(request(m.handleAudio, target, targetSession, source, invalid), http.StatusConflict)
		requireStatus(request(m.handleAudio, target, secondSession, source, update), http.StatusConflict)
		requireStatus(request(m.handleAudio, owner, ownerSession, source, update), http.StatusConflict)
		requireStatus(request(m.handleAudio, target, targetSession, source, update), http.StatusNoContent)
		// Network retries, repeated gestures and delayed older requests cannot
		// revert the status or create duplicate journal records.
		requireStatus(request(m.handleAudio, target, targetSession, source, update), http.StatusNoContent)
		requireStatus(request(m.handleAudio, target, targetSession, source, audioBody(original, 1, false, false)), http.StatusNoContent)
		requireStatus(request(m.handleAudio, target, targetSession, source, audioBody(original, 3, false, true)), http.StatusNoContent)
		var count int
		if err := db.QueryRow(ctx, `select count(*) from realtime_events where workspace_id=$1 and event_type='voice.audio_updated'`, ws).Scan(&count); err != nil || count != 1 {
			t.Fatalf("unexpected status event count = %d, %v", count, err)
		}
		var safe bool
		err := db.QueryRow(ctx, `select channel_id=$2 and user_id is null and payload=jsonb_build_object(
			'membershipId',$3::uuid,'selfMuted',false,'selfDeafened',true,'audioRevision',2)
			from realtime_events where workspace_id=$1 and event_type='voice.audio_updated'`, ws, source, original).Scan(&safe)
		if err != nil || !safe {
			t.Fatalf("status event not minimally scoped: %v", err)
		}
		// This observer is not connected to the room. A simultaneous legacy
		// session of the very same user retains its own independent switches.
		list := request(m.handleList, owner, ownerSession, source, nil)
		var current listResponse
		if err := json.Unmarshal(list.Body.Bytes(), &current); err != nil || len(current.Items) != 2 {
			t.Fatalf("missing voice roster: %v", err)
		}
		for _, p := range current.Items {
			if p.AudioStatus == nil || p.SelfDeafened != (p.MembershipID == original.String()) || p.SelfMuted {
				t.Fatal("snapshot confused two sessions")
			}
		}
	})
	if live, err := voicemembership.Renew(ctx, db, target, targetSession, original, &client); err != nil || !live {
		t.Fatalf("current mesh lease was not renewed: %t %v", live, err)
	}
	otherClient := uuid.New()
	if live, err := voicemembership.Renew(ctx, db, target, targetSession, original, &otherClient); err != nil || live {
		t.Fatalf("another client renewed the lease: %t %v", live, err)
	}
	list := request(m.handleList, owner, ownerSession, source, nil)
	requireStatus(list, http.StatusOK)
	if strings.Contains(list.Body.String(), "leaseOwner") {
		t.Fatal("public roster exposed the client owner")
	}
	requireStatus(move(mover, moverSession, source, destination), http.StatusForbidden)
	exec(`update workspace_roles set base_action_mask = array['channel.view', 'voice.move_members'] where id = $1`, custom)
	requireStatus(move(mover, moverSession, source, private), http.StatusForbidden)
	requireStatus(move(mover, moverSession, source, archived), http.StatusForbidden)
	requireStatus(move(mover, moverSession, destination, private), http.StatusConflict)
	requireStatus(request(m.handleJoin, target, targetSession, private, nil), http.StatusNotFound)
	if readParticipant(targetSession, source) != original {
		t.Fatal("a denied transition disturbed the original membership")
	}
	exec(`insert into channel_members(channel_id, user_id) values($1, $2)`, private, target)
	requireStatus(move(mover, moverSession, source, private), http.StatusNoContent)
	moved := readParticipant(targetSession, private)
	if moved == original {
		t.Fatal("move retained the old media authorization")
	}
	requireStatus(request(m.handleAudio, target, targetSession, source, audioBody(original, 4, false, false)), http.StatusConflict)
	requireStatus(request(m.handleList, target, secondSession, private, nil), http.StatusOK)
	exec(`delete from channel_members where channel_id=$1 and user_id=$2`, private, target)
	requireStatus(request(m.handleList, target, secondSession, private, nil), http.StatusNotFound)
	requireStatus(request(m.handleAudio, target, targetSession, private, audioBody(moved, 1, true, false)), http.StatusNotFound)
	exec(`insert into channel_members(channel_id,user_id) values($1,$2)`, private, target)
	if live, err := voicemembership.Renew(ctx, db, target, targetSession, original, &client); err != nil || live {
		t.Fatalf("old generation was revived after moving: %t %v", live, err)
	}
	leave := httptest.NewRequest(http.MethodDelete, "/voice/session?membershipId="+original.String(), nil)
	left := httptest.NewRecorder()
	m.handleLeaveSession(left, leave.WithContext(authctx.With(ctx, target, targetSession)))
	requireStatus(left, http.StatusNoContent)
	if readParticipant(targetSession, private) != moved {
		t.Fatal("late leave removed the moved membership")
	}
	readParticipant(secondSession, source)

	var eventCount int
	err = db.QueryRow(ctx, `select count(*) from realtime_events where workspace_id = $1 and
		event_type = 'voice.session_changed' and channel_id = $2 and user_id = $3
		and payload ->> 'sessionId' = $4 and published_at is not null`, ws, private, target, targetSession.String()).Scan(&eventCount)
	if err != nil || eventCount != 1 {
		t.Fatalf("expected one scoped move event, got %d: %v", eventCount, err)
	}
	status := request(m.handleSession, target, targetSession, uuid.Nil, nil)
	requireStatus(status, http.StatusOK)
	var current struct{ Item *joinResponse }
	if err := json.Unmarshal(status.Body.Bytes(), &current); err != nil || current.Item == nil ||
		current.Item.ChannelID != private.String() || current.Item.Self.MembershipID != moved.String() || current.Item.LeaseOwner != client.String() {
		t.Fatalf("current voice session didn't reconcile the move: %s, %v", status.Body, err)
	}
	if current.Item.VoiceJoinSound == nil || *current.Item.VoiceJoinSound != "bell" || current.Item.VoiceLeaveSound == nil || *current.Item.VoiceLeaveSound != "off" {
		t.Fatal("moved member did not receive the destination channel sounds")
	}
	if current.Item.Self.AudioStatus == nil || !current.Item.Self.SelfDeafened || current.Item.Self.AudioRevision != 0 {
		t.Fatal("move lost the switch or retained the previous membership sequence")
	}
	requireStatus(request(m.handleAudio, target, targetSession, private, audioBody(moved, 1, true, false)), http.StatusNoContent)
	// Legacy SFU ghost and a legacy mesh participant can have a fresh auth session.
	requireStatus(request(m.handleJoin, owner, ownerSession, source, nil), http.StatusOK)
	ghost := readParticipant(ownerSession, source)
	exec(`update channel_participants set joined_at = now() - interval '3 minutes' where membership_id = $1`, ghost)
	if err := m.sweepExpiredMemberships(ctx, false); err != nil {
		t.Fatal(err)
	}
	readParticipant(ownerSession, source)
	if err := m.sweepExpiredMemberships(ctx, true); err != nil {
		t.Fatal(err)
	}
	var departed int
	if err := db.QueryRow(ctx, `select count(*) from realtime_events where event_type = 'voice.left' and payload->>'membershipId' = $1`, ghost.String()).Scan(&departed); err != nil || departed != 1 {
		t.Fatalf("legacy ghost departure event count: %d %v", departed, err)
	}
	readParticipant(targetSession, private)
	readParticipant(secondSession, source)

	exec(`update channel_participants set lease_expires_at = now() - interval '1 second' where membership_id = $1`, moved)
	if live, err := voicemembership.Renew(ctx, db, target, targetSession, moved, nil); err != nil || live {
		t.Fatalf("an expired lease was renewed by SFU: %t %v", live, err)
	}
	if err := m.sweepExpiredMemberships(ctx, false); err != nil {
		t.Fatal(err)
	}
	readParticipant(secondSession, source)

	exec(`update workspace_roles set base_action_mask = array['channel.view'] where id = $1`, custom)
	requireStatus(move(mover, moverSession, private, destination), http.StatusForbidden)
	legacy := request(m.handleJoin, target, targetSession, source, nil)
	requireStatus(legacy, http.StatusOK)
	var fresh joinResponse
	if err := json.Unmarshal(legacy.Body.Bytes(), &fresh); err != nil || fresh.Self.AudioStatus == nil || fresh.Self.SelfMuted || fresh.Self.SelfDeafened {
		t.Fatal("a client without the original lease inherited its switches")
	}
	if readParticipant(targetSession, source) == original {
		t.Fatal("returning to the previous room revived the old media authorization")
	}

	m.limit = 1
	results := make(chan int, 2)
	var wg sync.WaitGroup
	for _, sid := range []uuid.UUID{targetSession, secondSession} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			results <- request(m.handleJoin, target, sid, destination, nil).Code
		}()
	}
	wg.Wait()
	close(results)
	counts := map[int]int{}
	for code := range results {
		counts[code]++
	}
	if counts[http.StatusOK] != 1 || counts[http.StatusConflict] != 1 {
		t.Fatalf("concurrent arrivals exceeded capacity or failed incorrectly: %v", counts)
	}
	t.Run("workspace_moderation", func(t *testing.T) {
		m.limit = sfuLimit
		m.sfuEnabled = true
		policy := func(actorID, userID uuid.UUID, patch policyPatch, want int) moderationUpdate {
			t.Helper()
			raw, _ := json.Marshal(patch)
			r := httptest.NewRequest(http.MethodPatch, "/", bytes.NewReader(raw))
			r.Header.Set("Content-Type", "application/json")
			r.SetPathValue("workspaceId", ws.String())
			r.SetPathValue("userId", userID.String())
			w := httptest.NewRecorder()
			m.handleModerate(w, r.WithContext(authctx.With(ctx, actorID, ownerSession)))
			requireStatus(w, want)
			var state moderationUpdate
			if want == 200 && json.Unmarshal(w.Body.Bytes(), &state) != nil {
				t.Fatal("invalid moderation body")
			}
			return state
		}
		enable, disable := true, false
		mute := policyPatch{ServerMuted: &enable}
		policy(mover, target, mute, 403)
		policy(target, target, mute, 403)
		if !policy(owner, owner, mute, 200).ServerMuted {
			t.Fatal("owner could not self mute")
		}
		if state := policy(owner, owner, policyPatch{ServerMuted: &disable, ServerDeafened: &enable}, 200); state.ServerMuted || !state.ServerDeafened {
			t.Fatal("owner self deafen was not independent")
		}
		policy(owner, owner, policyPatch{ServerDeafened: &disable}, 200)
		exec(`update workspace_roles set position=20, base_action_mask=array['channel.view','voice.mute_members','voice.disconnect_members'] where id=$1`, custom)
		policy(mover, owner, mute, 403)
		policy(mover, mover, policyPatch{ServerDeafened: &enable}, 403)
		policy(mover, target, policyPatch{ServerDeafened: &enable, ServerMuted: &enable}, 403)
		state := policy(mover, target, mute, 200)
		if !state.ServerMuted || state.ServerDeafened || state.Revision != 1 {
			t.Fatalf("invalid independent mute: %+v", state)
		}
		joined := request(m.handleJoin, target, targetSession, source, nil)
		requireStatus(joined, 200)
		var got joinResponse
		if json.Unmarshal(joined.Body.Bytes(), &got) != nil || !got.Self.ServerMuted || got.Self.Revision != 1 {
			t.Fatal("rejoined SFU session lost mute")
		}
		generation := readParticipant(targetSession, source)
		kick := func(actorID, userID, sid, generation, channel uuid.UUID, code int) {
			t.Helper()
			requireStatus(request(m.handleDisconnect, actorID, ownerSession, channel, map[string]uuid.UUID{"userId": userID, "sessionId": sid, "membershipId": generation}), code)
		}
		kick(target, target, targetSession, generation, source, 403)
		kick(mover, target, targetSession, uuid.New(), source, 409)
		kick(mover, target, targetSession, generation, source, 204)
		kick(mover, target, targetSession, generation, source, 409)
		requireStatus(request(m.handleJoin, target, targetSession, source, nil), 200)
		kick(mover, target, targetSession, generation, source, 409)
		current := readParticipant(targetSession, source)
		if current == generation {
			t.Fatal("new admission reused disconnected generation")
		}
		botID := uuid.New()
		exec(`insert into voice_music_playback(channel_id,request_id,requester_session_id,track_id,title,source,location,bot_membership_id)
		values($1,$2,$3,'fixture','fixture','local','fixture',$4)`, source, uuid.New(), targetSession, botID)
		exec(`insert into voice_music_queue(channel_id,request_id,requester_session_id,track_id,title,source,location)
		values($1,$2,$3,'fixture','fixture','local','fixture')`, source, uuid.New(), targetSession)
		bot := uuid.MustParse(musicbot.MusicParticipant(botID, time.Now()).UserID)
		kick(mover, bot, uuid.New(), botID, source, 409)
		kick(mover, bot, botID, botID, source, 204)
		var queued int
		if err := db.QueryRow(ctx, `select count(*) from voice_music_queue where channel_id=$1`, source).Scan(&queued); err != nil || queued != 0 {
			t.Fatal("bot disconnect retained queue", err)
		}
		m.limit = meshLimit
		m.sfuEnabled = false
		state = policy(owner, target, policyPatch{ServerDeafened: &enable}, 200)
		if !state.ServerMuted || !state.ServerDeafened || state.Revision != 2 {
			t.Fatal("partial PATCH lost prior field")
		}
		var present int
		if err := db.QueryRow(ctx, `select count(*) from channel_participants where user_id=$1`, target).Scan(&present); err != nil || present != 0 {
			t.Fatal("restricted mesh sessions still present", err)
		}
		for _, sid := range []uuid.UUID{targetSession, secondSession} {
			w := request(m.handleJoin, target, sid, destination, nil)
			requireStatus(w, 403)
			if !strings.Contains(w.Body.String(), "voice_mesh_restricted") {
				t.Fatal("missing mesh explanation")
			}
		}
		policy(owner, target, policyPatch{ServerMuted: &disable, ServerDeafened: &disable}, 200)
		requireStatus(request(m.handleJoin, target, targetSession, destination, nil), 200)
	})
}
