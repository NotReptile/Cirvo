package server

import (
	"context"
	"errors"
	"net/http"
	"strings"

	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/assistant"
	"github.com/NotReptile/Cirvo/services/core-api/internal/auditlog"
	"github.com/NotReptile/Cirvo/services/core-api/internal/serversettings"
)

func (m *Module) handleAssistantStatus(w http.ResponseWriter, r *http.Request) {
	status, err := m.assistant.Status(r.Context())
	if err != nil {
		writeAssistantError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	sharedhttp.WriteJSON(w, http.StatusOK, status)
}

func (m *Module) handleAssistantModels(w http.ResponseWriter, r *http.Request) {
	if _, ok := m.requireBotOwner(w, r); !ok {
		return
	}
	provider := r.URL.Query().Get("provider")
	if provider != "" && provider != serversettings.AssistantChatCompletions && provider != serversettings.AssistantOllama {
		invalid(w, r, "unknown assistant provider")
		return
	}
	models, err := m.assistant.Catalogue(r.Context(), provider)
	if err != nil {
		writeAssistantError(w, r, err)
		return
	}
	sharedhttp.WriteJSON(w, http.StatusOK, models)
}

func (m *Module) handleAssistantLoad(w http.ResponseWriter, r *http.Request) {
	owner, ok := m.requireBotOwner(w, r)
	if !ok {
		return
	}
	var body struct {
		Model string `json:"model"`
	}
	if err := sharedhttp.ReadJSON(w, r, &body); err != nil || !serversettings.ValidAssistantModelID(strings.TrimSpace(body.Model)) {
		invalid(w, r, "invalid assistant model")
		return
	}
	status, err := m.assistant.StartLoad(r.Context(), strings.TrimSpace(body.Model), func(ctx context.Context, model string) error {
		if _, err := m.db.Exec(ctx, `update server_settings set assistant_model = $1,
			updated_at = now(), updated_by_user_id = $2 where id = true`, model, owner); err != nil {
			return err
		}
		auditlog.Record(ctx, m.db, m.logger, auditlog.Entry{
			ActorID: owner, Action: auditlog.ActionServerSettingsUpdate, TargetType: "server_settings", TargetID: "assistant.model",
		})
		return nil
	})
	if err != nil {
		writeAssistantError(w, r, err)
		return
	}
	sharedhttp.WriteJSON(w, http.StatusAccepted, status)
}

func (m *Module) handleAssistantUnload(w http.ResponseWriter, r *http.Request) {
	if _, ok := m.requireBotOwner(w, r); !ok {
		return
	}
	status, err := m.assistant.StartUnload(r.Context())
	if err != nil {
		writeAssistantError(w, r, err)
		return
	}
	sharedhttp.WriteJSON(w, http.StatusAccepted, status)
}

func writeAssistantError(w http.ResponseWriter, r *http.Request, err error) {
	var validation assistant.ValidationError
	switch {
	case errors.As(err, &validation):
		invalid(w, r, validation.Error())
	case errors.Is(err, assistant.ErrModel):
		invalid(w, r, assistant.ErrModel.Error())
	case errors.Is(err, assistant.ErrManagedOnly), errors.Is(err, assistant.ErrDisabled), errors.Is(err, assistant.ErrBusy):
		sharedhttp.WriteError(w, r, http.StatusConflict, sharedhttp.CodeConflict, err.Error())
	case errors.Is(err, assistant.ErrProvider):
		sharedhttp.WriteError(w, r, http.StatusServiceUnavailable, sharedhttp.CodeInternal, assistant.ErrProvider.Error())
	default:
		sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "assistant settings unavailable")
	}
}
