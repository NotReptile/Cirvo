package transport

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/NotReptile/Cirvo/services/sfu/internal/rtc"
)

func TestScreenSelectionRequiresCompleteSnapshots(t *testing.T) {
	for _, raw := range []string{
		`{}`, `null`, `{"all":true}`, `{"sessionIds":[]}`,
		`{"all":false,"sessionIds":null}`, `{"all":"true","sessionIds":[]}`,
		`{"all":false,"sessionIds":["not-a-session"]}`,
		`{"all":false,"sessionIds":["00000000-0000-0000-0000-000000000000"]}`,
	} {
		if _, ok := readScreenSelection(json.RawMessage(raw)); ok {
			t.Fatalf("accepted partial screen selection %q", raw)
		}
	}
}

func TestScreenSelectionAcknowledgesOnlyValidViewerSnapshots(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	engine, err := rtc.NewEngine(logger, rtc.EngineConfig{UDPPort: 0})
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()
	manager := rtc.NewManager(logger, engine)
	peer, err := manager.JoinWithOptions(uuid.New(), uuid.New(), uuid.New(), &accessSignaler{}, rtc.JoinOptions{ManualScreens: true})
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close("test finished")
	m := &Module{logger: logger}
	done := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(done)
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.CloseNow()
		m.readLoop(r.Context(), &wsSignaler{conn: conn}, peer)
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	send := func(payload string) {
		t.Helper()
		if err := conn.Write(ctx, websocket.MessageText, []byte(`{"event":"sub.screens","payload":`+payload+"}")); err != nil {
			t.Fatal(err)
		}
	}
	send(`{"all":true}`)
	for _, payload := range []string{
		`{"all":false,"sessionIds":["` + uuid.NewString() + `"]}`,
		`{"all":false,"sessionIds":[]}`,
		`{"all":true,"sessionIds":[]}`,
	} {
		send(payload)
		_, data, err := conn.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var ack envelope
		if err := json.Unmarshal(data, &ack); err != nil || ack.Event != "sub.screens.applied" || string(ack.Payload) != payload {
			t.Fatalf("unexpected screen acknowledgment: %s (%v)", data, err)
		}
	}
	_ = conn.CloseNow()
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("SFU signaling did not exit after disconnect")
	}
}
