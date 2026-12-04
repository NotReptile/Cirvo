package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestProviderAnswersWithBoundedGenerationAndNoHistory(t *testing.T) {
	long := strings.Repeat("Отключите вспышку. ", 8000) + "\nКОНЕЦ-16"
	for _, managed := range []bool{false, true} {
		name := "chat-completions"
		if managed {
			name = "ollama"
		}
		t.Run(name, func(t *testing.T) {
			cases := []struct {
				prompt, reason, content string
				want                    error
			}{
				{"first private question", "stop", long, nil},
				{"second standalone question", "length", "partial answer", ErrOutputLimit},
				{"third standalone question", "length", "", ErrOutputLimit},
			}
			var calls atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				index := int(calls.Add(1)) - 1
				if index >= len(cases) {
					t.Error("provider received an extra generation request")
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				tc := cases[index]
				var req struct {
					Messages  []modelMessage `json:"messages"`
					MaxTokens int            `json:"max_completion_tokens"`
					Options   map[string]int `json:"options"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					t.Error(err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				wantMessages := []modelMessage{{Role: "system", Content: systemPrompt}, {Role: "user", Content: tc.prompt}}
				if !reflect.DeepEqual(req.Messages, wantMessages) {
					t.Errorf("unexpected messages for request %d: %#v", index, req.Messages)
				}
				message := map[string]string{"role": "assistant", "content": tc.content, "thinking": "private trace"}
				if managed {
					if r.URL.Path != "/api/chat" || req.Options["num_predict"] != maxAnswerTokens {
						t.Errorf("unexpected Ollama request: %s, %+v", r.URL.Path, req.Options)
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"done": true, "done_reason": tc.reason, "message": message})
					return
				}
				if r.URL.Path != "/v1/chat/completions" || req.MaxTokens != maxAnswerTokens {
					t.Errorf("unexpected Chat Completions request: %s, %d", r.URL.Path, req.MaxTokens)
				}
				message["reasoning_content"] = "private trace"
				choice := map[string]any{"finish_reason": tc.reason, "message": message}
				_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{choice}})
			}))
			defer srv.Close()
			ctx := context.Background()
			for _, tc := range cases {
				var answer string
				var err error
				if managed {
					answer, err = newOllama(srv.URL).answer(ctx, ollamaModel{ID: "test-model", ContextLength: 65_536}, tc.prompt)
				} else {
					answer, err = RequestChatCompletion(ctx, srv.URL+"/v1/chat/completions", "test-model", "", tc.prompt)
				}
				if answer != tc.content || !errors.Is(err, tc.want) {
					t.Errorf("%q: answer bytes = %d, want %d; error = %v, want %v", tc.prompt, len(answer), len(tc.content), err, tc.want)
				}
			}
			if got := int(calls.Load()); got != len(cases) {
				t.Fatalf("provider requests = %d, want %d", got, len(cases))
			}
		})
	}
}

func TestProviderContextLimitStopsOrExplainsRejection(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, `{"error":{"code":"context_length_exceeded","message":"private provider details"}}`)
	}))
	defer srv.Close()
	ctx := context.Background()
	answer, err := newOllama(srv.URL).answer(ctx, ollamaModel{ID: "test-model", ContextLength: 128}, "question")
	if answer != "" || !errors.Is(err, ErrContextWindow) || calls.Load() != 0 {
		t.Fatalf("managed context rejection: answer=%q, err=%v, provider calls=%d", answer, err, calls.Load())
	}
	answer, err = RequestChatCompletion(ctx, srv.URL+"/v1/chat/completions", "test-model", "", "question")
	if answer != "" || !errors.Is(err, ErrContextWindow) || calls.Load() != 1 {
		t.Fatalf("compatible context rejection: answer=%q, err=%v, provider calls=%d", answer, err, calls.Load())
	}
}

func TestOllamaDistinguishesPrematureEOFTimeoutAndOversize(t *testing.T) {
	for _, tc := range []struct {
		name    string
		handler http.HandlerFunc
		want    error
	}{
		{"unfinished envelope", func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, `{"done":false,"message":{"content":"partial"}}`)
		}, ErrIncomplete},
		{"interrupted body", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Length", "1000")
			_, _ = io.WriteString(w, `{"done":true,"message":{"content":"partial`)
		}, ErrIncomplete},
		{"deadline while reading", func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, `{"done":true,"message":{"content":"partial`)
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		}, context.DeadlineExceeded},
		{"oversized body", func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, strings.Repeat("a", maxCompletionBytes+1))
		}, ErrResponseLimit},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(tc.handler)
			defer srv.Close()
			ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
			defer cancel()
			if answer, err := newOllama(srv.URL).answer(ctx, ollamaModel{ID: "test-model"}, "question"); answer != "" || !errors.Is(err, tc.want) {
				t.Fatalf("answer = %q, error = %v, want %v", answer, err, tc.want)
			}
		})
	}
}
