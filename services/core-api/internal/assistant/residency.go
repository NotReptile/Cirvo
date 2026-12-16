package assistant

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/NotReptile/Cirvo/services/core-api/internal/serversettings"
)

func (r *Runtime) Configure(ctx context.Context, next serversettings.Bots, save func(context.Context, serversettings.Bots) error) (updated serversettings.Bots, err error) {
	r.beginControl("", false)
	if err := r.acquire(ctx); err != nil {
		r.endControl(err)
		return updated, err
	}
	defer func() {
		r.endControl(err)
		<-r.gate
	}()
	old, err := r.settings(ctx)
	if err != nil {
		return updated, err
	}
	// Older clients omit these fields in PUT. An explicit empty list
	// still clears the owner allowlist.
	if next.AssistantProvider == "" {
		next.AssistantProvider = old.AssistantProvider
	}
	if next.AssistantModels == nil {
		next.AssistantModels = old.AssistantModels
	}
	if next.MusicBotName == nil {
		next.MusicBotName = old.MusicBotName
	}
	if next.MusicBotBanner == nil {
		next.MusicBotBanner = old.MusicBotBanner
	}
	if next.AssistantBanner == nil {
		next.AssistantBanner = old.AssistantBanner
	}
	if next.AssistantAvatarMediaID == nil {
		next.AssistantAvatarMediaID = old.AssistantAvatarMediaID
	}
	if next.AssistantBannerMediaID == nil {
		next.AssistantBannerMediaID = old.AssistantBannerMediaID
	}
	if next.MusicBotAvatarMediaID == nil {
		next.MusicBotAvatarMediaID = old.MusicBotAvatarMediaID
	}
	if next.MusicBotBannerMediaID == nil {
		next.MusicBotBannerMediaID = old.MusicBotBannerMediaID
	}
	if next.MusicAutoSave == nil {
		next.MusicAutoSave = old.MusicAutoSave
	}
	if next.MusicShowUploader == nil {
		next.MusicShowUploader = old.MusicShowUploader
	}
	if err := next.NormalizeAssistant(); err != nil {
		return updated, ValidationError{err}
	}
	if next.AssistantEnabled && next.AssistantProvider == serversettings.AssistantChatCompletions &&
		r.key != "" && !strings.HasPrefix(next.AssistantEndpoint, "https://") {
		return updated, ValidationError{errors.New("assistant authentication requires HTTPS")}
	}
	if next.AssistantEnabled && next.AssistantProvider == serversettings.AssistantOllama {
		if err := r.requireModel(ctx, next, next.AssistantModel); err != nil {
			return updated, err
		}
	}
	stopOld := old.AssistantProvider == serversettings.AssistantOllama &&
		(!next.AssistantEnabled || old.AssistantModel != next.AssistantModel || next.AssistantProvider != old.AssistantProvider)
	if stopOld && next.AssistantEnabled {
		r.setPhase("unloading")
		if err := r.unload(ctx, ""); err != nil {
			return updated, err
		}
	}
	if err := save(ctx, next); err != nil {
		return updated, err
	}
	if stopOld && !next.AssistantEnabled {
		r.setPhase("unloading")
		// Commit disable even if the provider is unreachable. If unloading
		// cannot be confirmed, retry without permitting any inference.
		offCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		err = r.unload(offCtx, "")
		cancel()
		if err != nil {
			r.retryDisabledUnload()
			return next, err
		}
	}
	return next, nil
}

type ValidationError struct{ Err error }

func (err ValidationError) Error() string { return err.Err.Error() }

func (r *Runtime) retryDisabledUnload() {
	r.mu.Lock()
	if r.cleanupScheduled || r.ollama == nil {
		r.mu.Unlock()
		return
	}
	r.cleanupScheduled = true
	r.mu.Unlock()
	go func() {
		defer func() {
			r.mu.Lock()
			r.cleanupScheduled = false
			r.mu.Unlock()
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
		defer cancel()
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
			if !r.beginControl("", true) {
				continue
			}
			if err := r.acquire(ctx); err != nil {
				r.endControl(err)
				return
			}
			s, err := r.settings(ctx)
			if err != nil || s.AssistantEnabled {
				r.endControl(nil)
				<-r.gate
				if err != nil {
					continue
				}
				return
			}
			r.setPhase("unloading")
			attempt, stop := context.WithTimeout(ctx, 10*time.Second)
			err = r.unload(attempt, "")
			stop()
			r.endControl(err)
			<-r.gate
			if err == nil {
				return
			}
		}
	}()
}

func (r *Runtime) ensureLoaded(ctx context.Context, model string, explicit bool, setPhase func(string)) (ollamaModel, error) {
	running, err := r.runningNow(ctx)
	if err != nil {
		return ollamaModel{}, err
	}
	if slices.ContainsFunc(running, func(item ollamaModel) bool { return item.modelID() != model }) {
		setPhase("unloading")
		if err := r.unload(ctx, model); err != nil {
			return ollamaModel{}, err
		}
	}
	if index := slices.IndexFunc(running, func(item ollamaModel) bool { return item.modelID() == model }); index >= 0 && !explicit {
		return running[index], nil
	}
	setPhase("loading")
	r.invalidateObservation()
	defer r.invalidateObservation()
	if err := r.ollama.setKeepAlive(ctx, model, idleKeepAlive); err != nil {
		return ollamaModel{}, ErrProvider
	}
	running, err = r.waitFor(ctx, func(items []ollamaModel) bool { return len(items) == 1 && items[0].modelID() == model })
	if err != nil {
		return ollamaModel{}, err
	}
	return running[0], nil
}

func (r *Runtime) setAnswerPhase(phase string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.controls == 0 {
		r.phase = phase
	}
}

func (r *Runtime) unload(ctx context.Context, keep string) error {
	r.invalidateObservation()
	defer r.invalidateObservation()
	current, err := r.runningNow(ctx)
	if err != nil {
		return err
	}
	othersGone := func(items []ollamaModel) bool {
		return !slices.ContainsFunc(items, func(item ollamaModel) bool { return item.modelID() != keep })
	}
	if othersGone(current) {
		return nil
	}
	for _, item := range current {
		id := item.modelID()
		if id == keep {
			continue
		}
		if err := r.ollama.setKeepAlive(ctx, id, 0); err != nil {
			return ErrProvider
		}
	}
	_, err = r.waitFor(ctx, othersGone)
	return err
}

func (r *Runtime) waitFor(ctx context.Context, matched func([]ollamaModel) bool) ([]ollamaModel, error) {
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	poll := time.NewTicker(125 * time.Millisecond)
	defer poll.Stop()
	for {
		running, err := r.runningNow(ctx)
		if err != nil {
			return nil, err
		}
		if matched(running) {
			return running, nil
		}
		select {
		case <-ctx.Done():
			return nil, ErrProvider
		case <-poll.C:
		}
	}
}

func (r *Runtime) runningNow(ctx context.Context) ([]ollamaModel, error) {
	if r.ollama == nil {
		return nil, ErrProvider
	}
	models, err := r.ollama.list(ctx, "/api/ps")
	if err != nil {
		return nil, ErrProvider
	}
	out := make([]ollamaModel, 0, len(models))
	seen := make(map[string]bool, len(models))
	for _, model := range models {
		id := model.modelID()
		if !serversettings.ValidAssistantModelID(id) {
			return nil, ErrProvider
		}
		if !seen[id] {
			seen[id] = true
			out = append(out, model)
		}
	}
	return out, nil
}

func (r *Runtime) observeRunning(ctx context.Context) ([]ollamaModel, error) {
	r.observeMu.Lock()
	defer r.observeMu.Unlock()
	if time.Since(r.observedAt) >= 2*time.Second {
		r.running, r.observeErr = r.runningNow(context.WithoutCancel(ctx))
		r.observedAt = time.Now()
	}
	return r.running, r.observeErr
}

func (r *Runtime) invalidateObservation() {
	r.observeMu.Lock()
	r.observedAt = time.Time{}
	r.observeMu.Unlock()
}
