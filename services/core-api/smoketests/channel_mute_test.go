//go:build smoke

package smoketests

import (
	"context"
	"net/http"
	"testing"
	"time"
)

func testChannelMute(t *testing.T) {
	owner := registerFresh(t)
	other := registerFresh(t)
	ws := createWorkspace(t, owner.AccessToken)
	id := createTextChannel(t, owner.AccessToken, ws)
	path := "/api/v1/channels/" + id
	put := func(route string, body any) {
		t.Helper()
		if code, _ := doReq(t, http.MethodPut, path+route, owner.AccessToken, body); code != http.StatusOK {
			t.Fatalf("PUT %s: %d", route, code)
		}
	}
	check := func(wantLevel, wantResume string, minutes int) {
		t.Helper()
		code, raw := doReq(t, http.MethodGet, "/api/v1/users/me/notification-prefs", owner.AccessToken, nil)
		if code != http.StatusOK {
			t.Fatalf("prefs: %d", code)
		}
		var prefs struct {
			Channels map[string]string
			Mutes    map[string]struct {
				Level string
				Until *time.Time
			}
		}
		mustJSON(t, raw, &prefs)
		mute, ok := prefs.Mutes[id]
		if prefs.Channels[id] != wantLevel || ok != (minutes >= 0) || mute.Level != wantResume {
			t.Fatalf("unexpected preference: %v", prefs)
		}
		if (minutes > 0) != (mute.Until != nil) || minutes > 0 && (time.Until(*mute.Until)-time.Duration(minutes)*time.Minute).Abs() > 5*time.Second {
			t.Fatalf("unexpected expiry for %d minutes", minutes)
		}
	}
	if code, _ := doReq(t, http.MethodPut, path+"/mute", other.AccessToken, map[string]int{"minutes": 15}); code != http.StatusNotFound {
		t.Fatalf("non-member mute: %d", code)
	}
	for _, body := range []map[string]int{{}, {"minutes": -1}, {"minutes": 17}} {
		if code, _ := doReq(t, http.MethodPut, path+"/mute", owner.AccessToken, body); code != http.StatusBadRequest {
			t.Fatalf("invalid duration: %d", code)
		}
	}
	expire := func() {
		t.Helper()
		if _, err := dbPool.Exec(context.Background(), `update user_channel_preferences set muted_until=now() where user_id=$1 and channel_id=$2`, owner.User.ID, id); err != nil {
			t.Fatal(err)
		}
	}
	put("/mute", map[string]int{"minutes": 15})
	check("none", "", 15)
	expire()
	check("", "", -1)
	put("/notification-pref", map[string]string{"level": "mentions"})
	for _, minutes := range []int{15, 60, 180, 480, 1440, 0} {
		put("/mute", map[string]int{"minutes": minutes})
		check("none", "mentions", minutes)
	}
	put("/notification-pref", map[string]string{"level": "mentions"})
	check("mentions", "", -1)
	put("/mute", map[string]int{"minutes": 60})
	expire()
	check("mentions", "", -1)
	put("/mute", map[string]int{"minutes": 0})
	put("/notification-pref", map[string]string{"level": ""})
	check("", "", -1)
}
