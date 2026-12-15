package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/NotReptile/Cirvo/services/core-api/internal/serversettings"
)

type modelChange struct {
	Model     string `json:"model"`
	KeepAlive any    `json:"keep_alive"`
}

type ollamaFixture struct {
	mu            sync.Mutex
	bots          serversettings.Bots
	running       string
	requests      []modelChange
	statusCalls   int
	contextLength int
	failStatus    bool
	chat          func(http.ResponseWriter, *http.Request)
}

func testRuntime(t *testing.T, f *ollamaFixture) *Runtime {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		if r.URL.Path == "/api/chat" && f.chat != nil {
			chat := f.chat
			f.mu.Unlock()
			chat(w, r)
			return
		}
		defer f.mu.Unlock()
		switch r.URL.Path {
		case "/api/tags":
			_, _ = io.WriteString(w, `{"models":[{"model":"a:latest"},{"name":"b:latest"},{"model":"other:latest"},
				{"model":"cloud:latest","remote_host":"https://example.test"},{"model":"/models/secret"}]}`)
		case "/api/ps":
			f.statusCalls++
			if f.failStatus {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			items := []ollamaModel{}
			if f.running != "" {
				items = append(items, ollamaModel{ID: f.running, ContextLength: f.contextLength})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"models": items})
		case "/api/generate":
			var command modelChange
			if err := json.NewDecoder(r.Body).Decode(&command); err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			f.requests = append(f.requests, command)
			switch command.KeepAlive {
			case float64(0):
				if f.running != command.Model {
					t.Errorf("unload %s did not match resident %s", command.Model, f.running)
				}
				f.running = ""
			case idleKeepAlive:
				if f.running != "" && f.running != command.Model {
					t.Errorf("loaded %s before unloading %s", command.Model, f.running)
				}
				f.running = command.Model
			default:
				t.Errorf("unexpected keep_alive: %#v", command.KeepAlive)
			}
			_, _ = io.WriteString(w, `{"done":true}`)
		default:
			t.Errorf("unexpected provider path %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	t.Cleanup(srv.Close)
	return &Runtime{
		settings: func(ctx context.Context) (serversettings.Bots, error) {
			f.mu.Lock()
			defer f.mu.Unlock()
			return f.bots, ctx.Err()
		},
		ollama: newOllama(srv.URL),
		logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
		gate:   make(chan struct{}, 1),
	}
}

func waitStatus(t *testing.T, r *Runtime, expected Status) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var got Status
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		got, _ = r.Status(ctx)
		if got == expected {
			return
		}
		select {
		case <-ctx.Done():
			t.Fatalf("status = %#v, want %#v", got, expected)
		case <-ticker.C:
		}
	}
}

func TestManagedCatalogueAndPhysicalSwitch(t *testing.T) {
	ctx := context.Background()
	f := &ollamaFixture{
		running: "a:latest",
		bots: serversettings.Bots{
			AssistantEnabled: true, AssistantProvider: serversettings.AssistantOllama, AssistantModel: "a:latest",
			AssistantModels: []serversettings.AssistantModel{{ID: "a:latest", Label: "Alpha"}, {ID: "b:latest", Label: "Beta"}, {ID: "missing:latest", Label: "Missing"}},
		},
	}
	r := testRuntime(t, f)
	waitStatus(t, r, Status{Enabled: true, State: "online", ActiveModel: "Alpha"})
	list, err := r.Catalogue(ctx, "")
	if err != nil || !list.Managed || len(list.Items) != 2 || list.Items[1].Label != "Beta" {
		t.Fatalf("catalogue = %#v, %v", list, err)
	}
	selectModel := func(_ context.Context, model string) error {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.bots.AssistantModel = model
		return nil
	}
	if _, err := r.StartLoad(ctx, "other:latest", selectModel); !errors.Is(err, ErrModel) {
		t.Fatalf("model outside allowlist: %v", err)
	}
	status, err := r.StartLoad(ctx, "b:latest", selectModel)
	if err != nil || status.State != "loading" {
		t.Fatalf("explicit switch = %#v, %v", status, err)
	}
	waitStatus(t, r, Status{Enabled: true, State: "online", ActiveModel: "Beta"})
	f.mu.Lock()
	changes := slices.Clone(f.requests)
	f.mu.Unlock()
	if !reflect.DeepEqual(changes, []modelChange{{"a:latest", float64(0)}, {"b:latest", idleKeepAlive}}) {
		t.Fatalf("physical model changes = %#v", changes)
	}
	if _, err := r.StartUnload(ctx); err != nil {
		t.Fatal(err)
	}
	waitStatus(t, r, Status{Enabled: true, State: "ready"})
	f.mu.Lock()
	f.bots.AssistantModels = nil
	f.mu.Unlock()
	list, err = r.Catalogue(ctx, "")
	if err != nil || len(list.Items) != 3 || list.Items[2].ID != "other:latest" {
		t.Fatalf("default isolated catalogue = %#v, %v", list, err)
	}
}

func TestConfigureChangesAnswerModelWithoutPreloading(t *testing.T) {
	for _, resident := range []string{"", "a:latest"} {
		t.Run("resident="+resident, func(t *testing.T) {
			f := &ollamaFixture{
				running: resident,
				bots: serversettings.Bots{
					AssistantEnabled: true, AssistantProvider: serversettings.AssistantOllama, AssistantModel: "a:latest",
				},
			}
			r := testRuntime(t, f)
			next := f.bots
			next.AssistantModel = "b:latest"
			_, err := r.Configure(context.Background(), next, func(_ context.Context, val serversettings.Bots) error {
				f.mu.Lock()
				defer f.mu.Unlock()
				f.bots = val
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
			waitStatus(t, r, Status{Enabled: true, State: "ready"})
			f.mu.Lock()
			defer f.mu.Unlock()
			if f.bots.AssistantModel != next.AssistantModel || f.running != "" {
				t.Fatalf("saved %s, resident %s", f.bots.AssistantModel, f.running)
			}
			for _, request := range f.requests {
				if resident == "" || request.Model != resident || request.KeepAlive != float64(0) {
					t.Fatalf("unexpected model operation %#v", request)
				}
			}
		})
	}
}

func TestColdAndWarmAnswerPhases(t *testing.T) {
	ctx := context.Background()
	const contextLength = 32_768
	f := &ollamaFixture{
		contextLength: contextLength,
		bots: serversettings.Bots{
			AssistantEnabled: true, AssistantProvider: serversettings.AssistantOllama, AssistantModel: "a:latest",
		},
		chat: func(w http.ResponseWriter, r *http.Request) {
			var request struct {
				Options map[string]int `json:"options"`
			}
			want := map[string]int{"num_predict": contextLength - len(systemPrompt) - len("prompt") - 512}
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil || !reflect.DeepEqual(request.Options, want) {
				t.Errorf("options = %#v, want %#v (%v)", request.Options, want, err)
			}
			_, _ = io.WriteString(w, `{"done":true,"message":{"role":"assistant","content":"### Ответ\n- Пункт"}}`)
		},
	}
	r := testRuntime(t, f)
	waitStatus(t, r, Status{Enabled: true, State: "ready"})
	for _, expected := range [][]string{{"loading", "answering"}, {"answering"}} {
		var phases []string
		var received string
		err := r.ObserveAnswer(ctx, r.Generation(), "prompt", func(phase string) {
			phases = append(phases, phase)
		}, func(_ context.Context, answer string, err error) {
			if err != nil {
				t.Errorf("unexpected provider error: %v", err)
			}
			received = answer
		})
		if err != nil || received != "### Ответ\n- Пункт" || !slices.Equal(phases, expected) {
			t.Fatalf("phases = %v, want %v; answer = %q; error = %v", phases, expected, received, err)
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if !slices.Equal(f.requests, []modelChange{{"a:latest", idleKeepAlive}}) {
		t.Fatalf("warm request changed residency: %#v", f.requests)
	}
}

func TestColdChatAndDisableCancelPendingAnswer(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	active, finished := make(chan struct{}), make(chan error, 1)
	f := &ollamaFixture{bots: serversettings.Bots{
		AssistantEnabled: true, AssistantProvider: serversettings.AssistantOllama, AssistantModel: "a:latest",
	}}
	f.chat = func(w http.ResponseWriter, req *http.Request) {
		var body struct {
			Model     string         `json:"model"`
			Messages  []modelMessage `json:"messages"`
			Stream    bool           `json:"stream"`
			KeepAlive string         `json:"keep_alive"`
			Options   map[string]int `json:"options"`
		}
		dec := json.NewDecoder(req.Body)
		dec.DisallowUnknownFields()
		if err := dec.Decode(&body); err != nil || body.Model != "a:latest" || body.Stream || body.KeepAlive != idleKeepAlive ||
			body.Options["num_predict"] != maxAnswerTokens || !reflect.DeepEqual(body.Messages, promptMessages("plain prompt")) {
			t.Errorf("unexpected Ollama chat body: %#v (%v)", body, err)
		}
		close(active)
		select {
		case <-req.Context().Done():
		case <-ctx.Done():
			t.Error("active provider request was not canceled")
		}
	}
	r := testRuntime(t, f)
	generation := r.Generation()
	noDelivery := func(context.Context, string, error) { t.Error("a canceled message published a reply") }
	go func() { finished <- r.ObserveAnswer(ctx, generation, "plain prompt", nil, noDelivery) }()
	select {
	case <-active:
	case <-ctx.Done():
		t.Fatal("cold assistant never started chat")
	}
	f.mu.Lock()
	next := f.bots
	f.mu.Unlock()
	next.AssistantEnabled = false
	updated, err := r.Configure(ctx, next, func(_ context.Context, val serversettings.Bots) error {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.bots = val
		return nil
	})
	if err != nil || updated.AssistantEnabled {
		t.Fatalf("disable = %#v, %v", updated, err)
	}
	if got := <-finished; !errors.Is(got, ErrSuperseded) {
		t.Fatalf("in-flight answer = %v", got)
	}
	if err := r.ObserveAnswer(ctx, generation, "queued old prompt", nil, noDelivery); !errors.Is(err, ErrSuperseded) {
		t.Fatalf("stale answer = %v", err)
	}
	if err := r.ObserveAnswer(ctx, r.Generation(), "new prompt while disabled", nil, noDelivery); !errors.Is(err, ErrDisabled) {
		t.Fatalf("disabled answer = %v", err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.running != "" || !reflect.DeepEqual(f.requests, []modelChange{{"a:latest", idleKeepAlive}, {"a:latest", float64(0)}}) {
		t.Fatalf("resident model after disable = %q, commands = %#v", f.running, f.requests)
	}
}

func TestSharedObservationUnavailableAndDoesNotExposeIDs(t *testing.T) {
	f := &ollamaFixture{failStatus: true, bots: serversettings.Bots{
		AssistantEnabled: true, AssistantProvider: serversettings.AssistantOllama, AssistantModel: "a:latest",
	}}
	r := testRuntime(t, f)
	var callers sync.WaitGroup
	for range 100 {
		callers.Go(func() {
			status, err := r.Status(context.Background())
			if err != nil || status != (Status{Enabled: true, State: "unavailable"}) {
				t.Errorf("status = %#v, %v", status, err)
			}
		})
	}
	callers.Wait()
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.statusCalls != 1 {
		t.Fatalf("made %d model observations instead of one", f.statusCalls)
	}
}

func TestUnavailableOllamaCannotPreventDisablingTheBot(t *testing.T) {
	f := &ollamaFixture{bots: serversettings.Bots{
		AssistantEnabled: true, AssistantProvider: serversettings.AssistantOllama, AssistantModel: "a:latest",
	}}
	r := testRuntime(t, f)
	r.ollama = nil
	next := f.bots
	next.AssistantEnabled = false
	updated, err := r.Configure(context.Background(), next, func(_ context.Context, val serversettings.Bots) error {
		f.bots = val
		return nil
	})
	if !errors.Is(err, ErrProvider) || updated.AssistantEnabled || f.bots.AssistantEnabled {
		t.Fatalf("disable with missing provider = %#v, %v", updated, err)
	}
}
