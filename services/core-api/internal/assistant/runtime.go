package assistant

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/core-api/internal/serversettings"
)

const (
	Identity    = "assistant"
	DisplayName = "Ассистент Cirvo"
)

var (
	ErrDisabled    = errors.New("assistant is disabled")
	ErrManagedOnly = errors.New("this operation requires managed Ollama")
	ErrModel       = errors.New("assistant model is unavailable in the configured catalogue")
	ErrBusy        = errors.New("assistant model operation is already in progress")
	ErrSuperseded  = errors.New("assistant request was superseded")
	ErrProvider    = errors.New("assistant provider is unavailable")
	ErrPromptLimit = errors.New("assistant question exceeded the size limit")
)

type Status struct {
	serversettings.AssistantArtwork
	Enabled     bool   `json:"enabled"`
	State       string `json:"state"`
	ActiveModel string `json:"activeModel,omitempty"`
}

type Models struct {
	Managed bool                            `json:"managed"`
	Items   []serversettings.AssistantModel `json:"items"`
}

type Runtime struct {
	settings func(context.Context) (serversettings.Bots, error)
	ollama   *ollamaProvider
	key      string
	logger   *slog.Logger
	gate     chan struct{}

	mu               sync.Mutex
	controls         int
	generation       uint64
	cancelAnswer     context.CancelFunc
	phase            string
	failedUntil      time.Time
	cleanupScheduled bool

	observeMu  sync.Mutex
	observedAt time.Time
	running    []ollamaModel
	observeErr error
}

func New(db *postgres.Pool, privateURL, key string, logger *slog.Logger) *Runtime {
	return &Runtime{
		settings: func(ctx context.Context) (serversettings.Bots, error) { return serversettings.LoadBots(ctx, db) },
		ollama:   newOllama(privateURL), key: key, logger: logger, gate: make(chan struct{}, 1),
	}
}

func (r *Runtime) Status(ctx context.Context) (Status, error) {
	s, err := r.settings(ctx)
	if err != nil {
		return Status{}, err
	}
	result := Status{Enabled: s.AssistantEnabled, State: "idle", AssistantArtwork: s.AssistantArtwork}
	r.mu.Lock()
	phase, failed := r.phase, time.Now().Before(r.failedUntil)
	r.mu.Unlock()
	if phase != "" {
		result.State = phase
		return result, nil
	}
	if failed {
		result.State = "unavailable"
		return result, nil
	}
	if !s.AssistantEnabled {
		return result, nil
	}
	if s.AssistantProvider != serversettings.AssistantOllama {
		result.State = "available"
		return result, nil
	}
	if r.ollama == nil {
		result.State = "unavailable"
		return result, nil
	}
	running, err := r.observeRunning(ctx)
	// A transition may have started while this read was in flight.
	r.mu.Lock()
	phase = r.phase
	r.mu.Unlock()
	if phase != "" {
		result.State = phase
	} else if err != nil {
		result.State = "unavailable"
	} else if len(running) == 1 && running[0].modelID() == s.AssistantModel {
		result.State = "online"
		result.ActiveModel = labelFor(s, s.AssistantModel)
	} else if len(running) == 0 && s.AssistantModel != "" {
		result.State = "ready"
	} else {
		result.State = "unavailable"
	}
	return result, nil
}

func (r *Runtime) Catalogue(ctx context.Context, provider string) (Models, error) {
	s, err := r.settings(ctx)
	if err != nil {
		return Models{}, err
	}
	if provider != "" && provider != s.AssistantProvider {
		s.AssistantProvider = provider
	}
	return r.catalogue(ctx, s)
}

func (r *Runtime) catalogue(ctx context.Context, s serversettings.Bots) (Models, error) {
	result := Models{Items: []serversettings.AssistantModel{}}
	switch s.AssistantProvider {
	case serversettings.AssistantChatCompletions:
		result.Items = append(result.Items, s.AssistantModels...)
		if len(result.Items) == 0 && serversettings.ValidAssistantModelID(s.AssistantModel) {
			result.Items = append(result.Items, serversettings.AssistantModel{ID: s.AssistantModel, Label: labelFor(s, s.AssistantModel)})
		}
		return result, nil
	case serversettings.AssistantOllama:
		result.Managed = true
	default:
		return result, ErrManagedOnly
	}
	if r.ollama == nil {
		return result, ErrProvider
	}
	local, err := r.ollama.list(ctx, "/api/tags")
	if err != nil {
		return result, ErrProvider
	}
	allowed := map[string]bool{}
	for _, entry := range s.AssistantModels {
		allowed[entry.ID] = true
	}
	seen := map[string]bool{}
	for _, item := range local {
		id := item.modelID()
		if item.RemoteHost != "" || item.RemoteModel != "" || !serversettings.ValidAssistantModelID(id) ||
			seen[id] || len(allowed) != 0 && !allowed[id] {
			continue
		}
		seen[id] = true
		result.Items = append(result.Items, serversettings.AssistantModel{ID: id, Label: labelFor(s, id)})
	}
	slices.SortFunc(result.Items, func(a, b serversettings.AssistantModel) int {
		if a.ID < b.ID {
			return -1
		}
		if a.ID > b.ID {
			return 1
		}
		return 0
	})
	return result, nil
}

func labelFor(s serversettings.Bots, id string) string {
	for _, entry := range s.AssistantModels {
		if entry.ID == id {
			return entry.Label
		}
	}
	return serversettings.AssistantModelLabel(id)
}

func (r *Runtime) requireModel(ctx context.Context, s serversettings.Bots, model string) error {
	list, err := r.catalogue(ctx, s)
	if err != nil {
		return err
	}
	for _, item := range list.Items {
		if item.ID == model {
			return nil
		}
	}
	return ErrModel
}

func (r *Runtime) acquire(ctx context.Context) error {
	select {
	case r.gate <- struct{}{}:
		if err := ctx.Err(); err != nil {
			<-r.gate
			return err
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (r *Runtime) setPhase(phase string) {
	r.mu.Lock()
	r.phase = phase
	r.mu.Unlock()
}

func (r *Runtime) beginControl(phase string, exclusive bool) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if exclusive && r.controls != 0 {
		return false
	}
	r.controls++
	r.generation++
	if phase != "" {
		r.phase = phase
	}
	if r.cancelAnswer != nil {
		r.cancelAnswer()
	}
	return true
}

func (r *Runtime) endControl(err error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.controls--
	r.phase = ""
	if errors.Is(err, ErrProvider) {
		r.failedUntil = time.Now().Add(15 * time.Second)
	} else if err == nil {
		r.failedUntil = time.Time{}
	}
}

func (r *Runtime) Generation() uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.generation
}

func (r *Runtime) ObserveAnswer(ctx context.Context, generation uint64, prompt string, reportPhase func(string), deliver func(context.Context, string, error)) error {
	if err := r.acquire(ctx); err != nil {
		return err
	}
	defer func() { <-r.gate }()
	answerCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	r.mu.Lock()
	if r.controls != 0 || r.generation != generation {
		r.mu.Unlock()
		return ErrSuperseded
	}
	r.cancelAnswer = cancel
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		r.cancelAnswer = nil
		if r.controls == 0 {
			r.phase = ""
		}
		r.mu.Unlock()
	}()
	s, err := r.settings(answerCtx)
	if err != nil {
		return err
	}
	if !s.AssistantEnabled {
		return ErrDisabled
	}
	if len(prompt) > 8000 {
		deliver(answerCtx, "", ErrPromptLimit)
		return ErrPromptLimit
	}
	report := func(phase string) {
		if reportPhase != nil {
			reportPhase(phase)
		}
	}
	var answer string
	err = r.requireModel(answerCtx, s, s.AssistantModel)
	if err == nil {
		if s.AssistantProvider == serversettings.AssistantOllama {
			var model ollamaModel
			model, err = r.ensureLoaded(answerCtx, s.AssistantModel, false, func(phase string) {
				r.setAnswerPhase(phase)
				report("loading")
			})
			if err == nil {
				r.setAnswerPhase("")
				report("answering")
				answer, err = r.ollama.answer(answerCtx, model, prompt)
			}
		} else {
			report("answering")
			answer, err = RequestChatCompletion(answerCtx, s.AssistantEndpoint, s.AssistantModel, r.key, prompt)
		}
	}
	if errors.Is(answerCtx.Err(), context.Canceled) {
		return ErrSuperseded
	}
	r.mu.Lock()
	if err != nil && !errors.Is(err, ErrOutputLimit) && !errors.Is(err, ErrContentBlocked) && !errors.Is(err, ErrContextWindow) {
		r.failedUntil = time.Now().Add(15 * time.Second)
	} else {
		r.failedUntil = time.Time{}
	}
	r.mu.Unlock()
	if answerCtx.Err() != nil {
		return answerCtx.Err()
	}
	deliver(answerCtx, answer, err)
	return err
}

func (r *Runtime) StartLoad(ctx context.Context, model string, selectModel func(context.Context, string) error) (Status, error) {
	s, err := r.settings(ctx)
	if err != nil {
		return Status{}, err
	}
	if err := requireOllama(s, true); err != nil {
		return Status{}, err
	}
	if err := r.requireModel(ctx, s, model); err != nil {
		return Status{}, err
	}
	return r.startControl(s.AssistantEnabled, "loading", func(ctx context.Context) error {
		current, err := r.settings(ctx)
		if err != nil {
			return err
		}
		if err := requireOllama(current, true); err != nil {
			return err
		}
		if err := r.requireModel(ctx, current, model); err != nil {
			return err
		}
		if _, err := r.ensureLoaded(ctx, model, true, r.setPhase); err != nil {
			return err
		}
		if err := selectModel(ctx, model); err != nil {
			cleanup, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			_ = r.unload(cleanup, "")
			return ErrProvider
		}
		return nil
	})
}

func (r *Runtime) StartUnload(ctx context.Context) (Status, error) {
	s, err := r.settings(ctx)
	if err != nil {
		return Status{}, err
	}
	if err := requireOllama(s, false); err != nil {
		return Status{}, err
	}
	if r.ollama == nil {
		return Status{}, ErrProvider
	}
	return r.startControl(s.AssistantEnabled, "unloading", func(ctx context.Context) error {
		current, err := r.settings(ctx)
		if err != nil {
			return err
		}
		if err := requireOllama(current, false); err != nil {
			return err
		}
		return r.unload(ctx, "")
	})
}

func requireOllama(s serversettings.Bots, requireEnabled bool) error {
	if s.AssistantProvider != serversettings.AssistantOllama {
		return ErrManagedOnly
	}
	if requireEnabled && !s.AssistantEnabled {
		return ErrDisabled
	}
	return nil
}

func (r *Runtime) startControl(enabled bool, phase string, change func(context.Context) error) (Status, error) {
	if !r.beginControl(phase, true) {
		return Status{}, ErrBusy
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), providerDeadline+15*time.Second)
		defer cancel()
		err := r.acquire(ctx)
		if err == nil {
			defer func() { <-r.gate }()
			err = change(ctx)
		}
		if err != nil {
			r.logger.Warn("assistant model operation did not complete", "phase", phase)
			err = ErrProvider
		}
		r.endControl(err)
	}()
	return Status{Enabled: enabled, State: phase}, nil
}
