package transport

import (
	"encoding/json"
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/NotReptile/Cirvo/libs/shared-go/realtimebus"
	"github.com/NotReptile/Cirvo/services/sfu/internal/rtc"
)

type closeNotifications chan websocket.StatusCode

func (c closeNotifications) Close(status websocket.StatusCode, _ string) error {
	c <- status
	return nil
}

func TestVoiceDepartureClosesOnlyTheDepartedMembership(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	engine, err := rtc.NewEngine(logger, rtc.EngineConfig{UDPPort: 0})
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()

	session, channel, user := uuid.New(), uuid.New(), uuid.New()
	oldID, newID := uuid.New(), uuid.New()
	oldCalls, newCalls := make(closeNotifications, 1), make(closeNotifications, 1)
	oldPeer, err := rtc.NewManager(logger, engine).Join(channel, user, session, &accessSignaler{})
	if err != nil {
		t.Fatal(err)
	}
	defer oldPeer.Close("cleanup")
	newPeer, err := rtc.NewManager(logger, engine).Join(channel, user, session, &accessSignaler{})
	if err != nil {
		t.Fatal(err)
	}
	defer newPeer.Close("cleanup")
	m := &Module{active: map[*rtc.Peer]activeConnection{
		oldPeer: {channelID: channel, sessionID: session, membershipID: oldID, conn: oldCalls},
		newPeer: {channelID: channel, sessionID: session, membershipID: newID, conn: newCalls},
	}}
	raw, err := json.Marshal(map[string]uuid.UUID{"sessionId": session, "membershipId": oldID})
	if err != nil {
		t.Fatal(err)
	}
	m.OnRoomEvent(realtimebus.Envelope{Event: "voice.left", ChannelID: channel.String(), Payload: raw})
	select {
	case code := <-oldCalls:
		if code != websocket.StatusPolicyViolation {
			t.Fatalf("wrong close status %d", code)
		}
	case <-time.After(time.Second):
		t.Fatal("old connection was not closed")
	}
	if len(newCalls) > 0 || len(m.active) != 1 || m.active[newPeer].membershipID != newID {
		t.Fatal("old departure invalidated a new connection to the same room")
	}
}
