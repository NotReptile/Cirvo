package message

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"unicode/utf8"

	"github.com/NotReptile/Cirvo/services/core-api/internal/assistant"
)

func TestAssistantRequiresAnExplicitMention(t *testing.T) {
	for body, want := range map[string]string{
		" @assistant   Что нового? ": "Что нового?",
		"@assistant, Помоги":         "Помоги",
		"Привет, @assistant помоги":  "",
		"@assistant_dev привет":      "",
		"@assistant":                 "",
		"someone@assistant привет":   "",
	} {
		if got := assistantPrompt(body); got != want {
			t.Errorf("assistantPrompt(%q) = %q, want %q", body, got, want)
		}
	}
}

func TestAssistantSendsOnlyPromptAndDisallowsRedirects(t *testing.T) {
	prompt := "explicitly requested payload"
	unexpected := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("assistant followed the provider redirect")
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer unexpected.Close()
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/redirect/chat/completions" {
			http.Redirect(w, r, unexpected.URL, http.StatusTemporaryRedirect)
			return
		}
		var request struct {
			Model      string              `json:"model"`
			ToolChoice string              `json:"tool_choice"`
			MaxTokens  int                 `json:"max_completion_tokens"`
			Messages   []map[string]string `json:"messages"`
		}
		decoder := json.NewDecoder(r.Body)
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&request); err != nil {
			t.Error(err)
		}
		if request.ToolChoice != "none" || request.MaxTokens != 32_768 || request.Model != "test-model" ||
			len(request.Messages) != 2 || request.Messages[0]["role"] != "system" || request.Messages[0]["content"] == "" ||
			request.Messages[1]["role"] != "user" || request.Messages[1]["content"] != prompt {
			t.Errorf("unexpected provider request: %#v", request)
		}
		fmt.Fprint(w, `{"choices":[{"message":{"content":"stub response"}}]}`)
	}))
	defer provider.Close()
	got, err := assistant.RequestChatCompletion(context.Background(), provider.URL+"/chat/completions", "test-model", "", prompt)
	if err != nil || got != "stub response" {
		t.Fatalf("assistant answer = %q, error = %v", got, err)
	}
	if _, err := assistant.RequestChatCompletion(context.Background(), provider.URL+"/redirect/chat/completions", "test-model", "", prompt); err == nil {
		t.Fatal("expected provider redirect to fail")
	}
}

func TestAssistantFormatsCompleteAndIncompleteLongAnswers(t *testing.T) {
	long := strings.Repeat("Освещайте один объект. ", 8000) + "\nКОНЕЦ-16"
	if got := formatAssistantAnswer(long, nil); got != long {
		t.Fatalf("complete %d-byte answer changed to %d bytes", len(long), len(got))
	}
	if got := formatAssistantAnswer(long, assistant.ErrOutputLimit); !strings.Contains(got, "достигнут лимит генерации") || !strings.HasSuffix(got, long) {
		t.Fatal("partial answer was not preserved with a visible generation limit")
	}
	if got := formatAssistantAnswer("", assistant.ErrOutputLimit); !strings.Contains(got, "до начала ответа") {
		t.Fatal("empty answer after token exhaustion lacks an explanation")
	}
	if got := formatAssistantAnswer(strings.Repeat("я", maxAssistantReplyBytes), nil); len(got) > maxAssistantReplyBytes ||
		!strings.Contains(got, "превышен допустимый размер") || !utf8.ValidString(got) {
		t.Fatalf("oversized answer: bytes = %d, utf8 = %t", len(got), utf8.ValidString(got))
	}
}

func TestAssistantRejectsProviderActions(t *testing.T) {
	for name, choice := range map[string]string{
		"tool":            `{"message":{"content":"sample","tool_calls":[{"id":"sample"}]}}`,
		"legacy function": `{"message":{"content":"sample","function_call":{"name":"sample"}}}`,
		"finish reason":   `{"finish_reason":"tool_calls","message":{"content":"sample"}}`,
		"tool result":     `{"message":{"role":"tool","content":"sample"}}`,
	} {
		t.Run(name, func(t *testing.T) {
			var calls atomic.Int32
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				calls.Add(1)
				fmt.Fprintf(w, `{"choices":[%s]}`, choice)
			}))
			defer provider.Close()
			got, err := assistant.RequestChatCompletion(context.Background(), provider.URL+"/v1/chat/completions", "test-model", "", "sample")
			if err == nil || got != "" || calls.Load() != 1 {
				t.Fatalf("expected to discard provider action after one request; got %q, err=%v, calls=%d", got, err, calls.Load())
			}
		})
	}
}
