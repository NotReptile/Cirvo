package assistant

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/NotReptile/Cirvo/services/core-api/internal/serversettings"
)

const (
	idleKeepAlive      = "20m"
	providerDeadline   = 2 * time.Minute
	GenerationDeadline = 32 * time.Minute
	maxAnswerTokens    = 32_768
	maxCompletionBytes = 4 << 20
	systemPrompt       = "You are the Cirvo text assistant. Answer the current question in the user's language. Use plain text or Markdown and finish the answer within the available space."
)

var (
	ErrOutputLimit    = errors.New("assistant reached the generation limit")
	ErrResponseLimit  = errors.New("assistant provider response exceeded the size limit")
	ErrIncomplete     = errors.New("assistant provider response was incomplete")
	ErrContentBlocked = errors.New("assistant provider filtered the response")
	ErrContextWindow  = errors.New("assistant question exceeds the available model context")
)

type modelMessage struct {
	Role         string            `json:"role"`
	Content      string            `json:"content"`
	ToolCalls    []json.RawMessage `json:"tool_calls,omitempty"`
	FunctionCall json.RawMessage   `json:"function_call,omitempty"`
}

func promptMessages(prompt string) []modelMessage {
	return []modelMessage{{Role: "system", Content: systemPrompt}, {Role: "user", Content: prompt}}
}

func completionText(message modelMessage, reason string) (string, error) {
	if (message.Role != "" && message.Role != "assistant") || len(message.ToolCalls) != 0 ||
		(len(message.FunctionCall) != 0 && string(message.FunctionCall) != "null") ||
		reason == "tool_calls" || reason == "function_call" {
		return "", errors.New("assistant returned a non-text action")
	}
	text := strings.TrimSpace(message.Content)
	switch reason {
	case "length":
		return text, ErrOutputLimit
	case "content_filter":
		return "", ErrContentBlocked
	}
	if text == "" {
		return "", errors.New("assistant returned an empty answer")
	}
	return text, nil
}

var chatClient = &http.Client{Timeout: GenerationDeadline, CheckRedirect: refuseRedirect}

func refuseRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

func RequestChatCompletion(ctx context.Context, endpoint, model, key, prompt string) (string, error) {
	if err := serversettings.ValidateAssistant(endpoint, model, true); err != nil {
		return "", err
	}
	if key != "" && !strings.HasPrefix(endpoint, "https://") {
		return "", errors.New("assistant authentication requires HTTPS")
	}
	var response struct {
		Choices []struct {
			FinishReason string       `json:"finish_reason"`
			Message      modelMessage `json:"message"`
		} `json:"choices"`
	}
	body := map[string]any{
		"model":                 model,
		"max_completion_tokens": maxAnswerTokens,
		"tool_choice":           "none",
		"messages":              promptMessages(prompt),
	}
	if err := providerJSON(ctx, chatClient, http.MethodPost, endpoint, key, body, &response, maxCompletionBytes); err != nil {
		return "", err
	}
	if len(response.Choices) != 1 {
		return "", errors.New("expected one assistant answer")
	}
	choice := response.Choices[0]
	return completionText(choice.Message, choice.FinishReason)
}

type ollamaProvider struct {
	baseURL string
	client  *http.Client
}

func newOllama(raw string) *ollamaProvider {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Hostname() == "" || u.User != nil || u.ForceQuery || u.RawQuery != "" ||
		u.Fragment != "" || (u.EscapedPath() != "" && u.EscapedPath() != "/") ||
		(u.Scheme != "http" && u.Scheme != "https") {
		return nil
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.DialContext = dialPrivate
	return &ollamaProvider{
		baseURL: strings.TrimSuffix(u.String(), "/"),
		client:  &http.Client{Transport: transport, Timeout: GenerationDeadline, CheckRedirect: refuseRedirect},
	}
}

// Resolve and dial the same private address. The owner-facing API accepts
// model IDs only, and the managed transport cannot use a proxy or a public IP.
func dialPrivate(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	addresses, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil, err
	}
	dialer := net.Dialer{Timeout: 3 * time.Second}
	for _, address := range addresses {
		address = address.Unmap()
		if !address.IsPrivate() && !address.IsLoopback() {
			continue
		}
		conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(address.String(), port))
		if err == nil {
			return conn, nil
		}
	}
	return nil, errors.New("private assistant provider is unreachable")
}

type ollamaModel struct {
	Name          string `json:"name"`
	ID            string `json:"model"`
	RemoteHost    string `json:"remote_host"`
	RemoteModel   string `json:"remote_model"`
	ContextLength int    `json:"context_length"`
}

func (item ollamaModel) modelID() string {
	if item.ID != "" {
		return item.ID
	}
	return item.Name
}

func (o *ollamaProvider) list(ctx context.Context, route string) ([]ollamaModel, error) {
	var response struct {
		Models []ollamaModel `json:"models"`
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	err := providerJSON(ctx, o.client, http.MethodGet, o.baseURL+route, "", nil, &response, 1<<20)
	return response.Models, err
}

func (o *ollamaProvider) setKeepAlive(ctx context.Context, id string, keepAlive any) error {
	ctx, cancel := context.WithTimeout(ctx, providerDeadline)
	defer cancel()
	var response struct {
		Done bool `json:"done"`
	}
	body := map[string]any{"model": id, "keep_alive": keepAlive, "stream": false}
	if err := providerJSON(ctx, o.client, http.MethodPost, o.baseURL+"/api/generate", "", body, &response, 128<<10); err != nil {
		return err
	}
	if !response.Done {
		return errors.New("managed inference operation did not complete")
	}
	return nil
}

func (o *ollamaProvider) answer(ctx context.Context, model ollamaModel, prompt string) (string, error) {
	budget := maxAnswerTokens
	if model.ContextLength > 0 {
		// Reserve space conservatively using UTF-8 bytes and chat template overhead.
		const templateReserve = 512
		budget = min(budget, model.ContextLength-len(systemPrompt)-len(prompt)-templateReserve)
		if budget <= 0 {
			return "", ErrContextWindow
		}
	}
	var response struct {
		Done    bool         `json:"done"`
		Reason  string       `json:"done_reason"`
		Message modelMessage `json:"message"`
	}
	body := map[string]any{
		"model":      model.modelID(),
		"messages":   promptMessages(prompt),
		"options":    map[string]int{"num_predict": budget},
		"stream":     false,
		"keep_alive": idleKeepAlive,
	}
	if err := providerJSON(ctx, o.client, http.MethodPost, o.baseURL+"/api/chat", "", body, &response, maxCompletionBytes); err != nil {
		return "", err
	}
	if !response.Done {
		return "", ErrIncomplete
	}
	return completionText(response.Message, response.Reason)
}

func providerJSON(ctx context.Context, client *http.Client, method, endpoint, key string, body, out any, limit int64) error {
	var input io.Reader
	if body != nil {
		payload, err := json.Marshal(body)
		if err != nil {
			return err
		}
		input = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, input)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		if resp.StatusCode == http.StatusBadRequest || resp.StatusCode == http.StatusUnprocessableEntity {
			var reply struct {
				Error struct {
					Code string `json:"code"`
				} `json:"error"`
			}
			if json.NewDecoder(io.LimitReader(resp.Body, 4<<10)).Decode(&reply) == nil && reply.Error.Code == "context_length_exceeded" {
				return ErrContextWindow
			}
		}
		return errors.New("assistant provider returned an error")
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if errors.Is(err, io.ErrUnexpectedEOF) {
		return ErrIncomplete
	}
	if err != nil {
		return err
	}
	if int64(len(raw)) > limit {
		return ErrResponseLimit
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return ErrIncomplete
	}
	return nil
}
