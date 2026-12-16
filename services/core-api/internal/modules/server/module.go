// Package server — admin-эндпоинты server-wide настроек (D.1).
//
// Доступ только root-owner'у (users.is_root = true). Не путать с
// workspace-owner: workspace owner управляет только своим воркспейсом,
// root один на инстанс и видит/меняет server_settings.
package server

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/google/uuid"

	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/libs/shared-go/musicbot"
	"github.com/NotReptile/Cirvo/libs/shared-go/objectstore"
	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/core-api/internal/assistant"
	"github.com/NotReptile/Cirvo/services/core-api/internal/auditlog"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/attachment"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/ice"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/message"
	"github.com/NotReptile/Cirvo/services/core-api/internal/routing"
	"github.com/NotReptile/Cirvo/services/core-api/internal/serversettings"
)

type Module struct {
	db        *postgres.Pool
	settings  *serversettings.Provider
	store     *objectstore.Lazy
	logger    *slog.Logger
	assistant *assistant.Runtime
	messages  *message.Module
}

func NewModule(db *postgres.Pool, settings *serversettings.Provider, store *objectstore.Lazy, runtime *assistant.Runtime, messages *message.Module, logger *slog.Logger) *Module {
	return &Module{db: db, settings: settings, store: store, logger: logger, assistant: runtime, messages: messages}
}

func (m *Module) RegisterRoutes(router routing.Router) {
	// Публичный минимум о сервере: клиент до входа решает, показывать ли
	// вкладку «Регистрация». Больше ничего без авторизации не отдаётся.
	router.Public("GET /api/v1/server/public-config", m.handlePublicConfig)
	router.Protected("POST /api/v1/server/users", m.handleCreateUser)
	router.Protected("GET /api/v1/server/settings", m.handleGet)
	router.Protected("PUT /api/v1/server/settings", m.handleUpdate)
	router.Protected("GET /api/v1/server/bots", m.handleGetBots)
	router.Protected("PUT /api/v1/server/bots", m.handleUpdateBots)
	router.Protected("GET /api/v1/server/bots/library-folders", m.handleMusicFolders)
	router.Protected("GET /api/v1/server/assistant/status", m.handleAssistantStatus)
	router.Protected("GET /api/v1/server/assistant/models", m.handleAssistantModels)
	router.Protected("POST /api/v1/server/assistant/load", m.handleAssistantLoad)
	router.Protected("POST /api/v1/server/assistant/unload", m.handleAssistantUnload)
	router.Protected("GET /api/v1/server/users", m.handleListUsers)
	router.Protected("POST /api/v1/server/users/{userId}/ban", m.handleBanUser)
	router.Protected("POST /api/v1/server/users/{userId}/unban", m.handleUnbanUser)
	router.Protected("DELETE /api/v1/server/users/{userId}", m.handleDeleteUser)
	router.Protected("GET /api/v1/server/metrics", m.handleMetrics)
	router.Protected("POST /api/v1/server/retention/run", m.handleRetentionRun)
}

type settingsView struct {
	MaxUsers                int       `json:"maxUsers"`
	MaxWorkspaces           int       `json:"maxWorkspaces"`
	MaxChannelsPerWorkspace int       `json:"maxChannelsPerWorkspace"`
	MaxMessageBytes         int       `json:"maxMessageBytes"`
	MaxAttachmentBytes      int64     `json:"maxAttachmentBytes"`
	StorageQuotaBytes       int64     `json:"storageQuotaBytes"`
	MessageRetentionDays    int       `json:"messageRetentionDays"`
	RegistrationOpen        bool      `json:"registrationOpen"`
	CanManageBots           bool      `json:"canManageBots"`
	UpdatedAt               time.Time `json:"updatedAt"`
	UpdatedByUserID         string    `json:"updatedByUserId,omitempty"`
}

func viewFromSnapshot(s serversettings.Snapshot) settingsView {
	v := settingsView{
		MaxUsers:                s.MaxUsers,
		MaxWorkspaces:           s.MaxWorkspaces,
		MaxChannelsPerWorkspace: s.MaxChannelsPerWorkspace,
		MaxMessageBytes:         s.MaxMessageBytes,
		MaxAttachmentBytes:      s.MaxAttachmentBytes,
		StorageQuotaBytes:       s.StorageQuotaBytes,
		MessageRetentionDays:    s.MessageRetentionDays,
		RegistrationOpen:        s.RegistrationOpen,
		UpdatedAt:               s.UpdatedAt,
	}
	if s.UpdatedByUserID != nil {
		v.UpdatedByUserID = s.UpdatedByUserID.String()
	}
	return v
}

// updateRequest — все поля опциональные (PATCH-семантика, но REST PUT
// для конфигурационного singleton'а — оставляем PUT как привычно). Указатели
// чтобы отличить «не передал» (оставить как было) от «передал 0»
// (явно убрал лимит).
type updateRequest struct {
	MaxUsers                *int   `json:"maxUsers,omitempty"`
	MaxWorkspaces           *int   `json:"maxWorkspaces,omitempty"`
	MaxChannelsPerWorkspace *int   `json:"maxChannelsPerWorkspace,omitempty"`
	MaxMessageBytes         *int   `json:"maxMessageBytes,omitempty"`
	MaxAttachmentBytes      *int64 `json:"maxAttachmentBytes,omitempty"`
	StorageQuotaBytes       *int64 `json:"storageQuotaBytes,omitempty"`
	MessageRetentionDays    *int   `json:"messageRetentionDays,omitempty"`
	RegistrationOpen        *bool  `json:"registrationOpen,omitempty"`
}

func (m *Module) handleGet(w http.ResponseWriter, r *http.Request) {
	userID := authctx.MustUserID(r.Context())
	if !serversettings.IsRoot(r.Context(), m.db, userID) {
		// 404 чтобы не палить факт существования root-only API
		sharedhttp.WriteError(w, r, http.StatusNotFound, sharedhttp.CodeResourceNotFound, "not found")
		return
	}
	snap := m.settings.Get(r.Context())
	view := viewFromSnapshot(snap)
	view.CanManageBots = serversettings.IsInstanceOwner(r.Context(), m.db, userID)
	sharedhttp.WriteJSON(w, http.StatusOK, view)
}

func (m *Module) handleUpdate(w http.ResponseWriter, r *http.Request) {
	userID := authctx.MustUserID(r.Context())
	if !serversettings.IsRoot(r.Context(), m.db, userID) {
		sharedhttp.WriteError(w, r, http.StatusNotFound, sharedhttp.CodeResourceNotFound, "not found")
		return
	}

	var req updateRequest
	if err := sharedhttp.ReadJSON(w, r, &req); err != nil {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "malformed request body")
		return
	}

	// Валидация: отрицательные числа — мусор; max_message_bytes должно
	// быть >= 1 если задан (0 = безлимит, в этом случае защита бэка
	// падает на лимит входящего тела HTTP-сервера; оставляем как есть).
	if req.MaxUsers != nil && *req.MaxUsers < 0 {
		invalid(w, r, "maxUsers must be >= 0")
		return
	}
	if req.MaxWorkspaces != nil && *req.MaxWorkspaces < 0 {
		invalid(w, r, "maxWorkspaces must be >= 0")
		return
	}
	if req.MaxChannelsPerWorkspace != nil && *req.MaxChannelsPerWorkspace < 0 {
		invalid(w, r, "maxChannelsPerWorkspace must be >= 0")
		return
	}
	if req.MaxMessageBytes != nil && *req.MaxMessageBytes < 0 {
		invalid(w, r, "maxMessageBytes must be >= 0")
		return
	}
	if req.MaxAttachmentBytes != nil && *req.MaxAttachmentBytes < 0 {
		invalid(w, r, "maxAttachmentBytes must be >= 0")
		return
	}
	if req.StorageQuotaBytes != nil && *req.StorageQuotaBytes < 0 {
		invalid(w, r, "storageQuotaBytes must be >= 0")
		return
	}
	if req.MessageRetentionDays != nil && *req.MessageRetentionDays < 0 {
		invalid(w, r, "messageRetentionDays must be >= 0")
		return
	}

	now := time.Now().UTC()
	// coalesce-стиль через nullable: если поле nil — оставляем как было.
	// Используем явные параметры с pointer/nil, postgres конвертирует в NULL,
	// дальше через coalesce(NEW, OLD).
	_, err := m.db.Exec(r.Context(),
		`update server_settings set
		   max_users                  = coalesce($1, max_users),
		   max_workspaces             = coalesce($2, max_workspaces),
		   max_channels_per_workspace = coalesce($3, max_channels_per_workspace),
		   max_message_bytes          = coalesce($4, max_message_bytes),
		   max_attachment_bytes       = coalesce($5, max_attachment_bytes),
		   storage_quota_bytes        = coalesce($6, storage_quota_bytes),
		   message_retention_days     = coalesce($7, message_retention_days),
		   registration_open          = coalesce($8, registration_open),
		   updated_at                 = $9,
		   updated_by_user_id         = $10
		 where id = true`,
		req.MaxUsers, req.MaxWorkspaces, req.MaxChannelsPerWorkspace,
		req.MaxMessageBytes, req.MaxAttachmentBytes, req.StorageQuotaBytes,
		req.MessageRetentionDays, req.RegistrationOpen,
		now, userID,
	)
	if err != nil {
		m.logger.Error("server settings update failed", "error", err)
		sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "database error")
		return
	}

	m.settings.Invalidate()
	auditlog.Record(r.Context(), m.db, m.logger, auditlog.Entry{
		ActorID:    userID,
		Action:     auditlog.ActionServerSettingsUpdate,
		TargetType: "server_settings",
		TargetID:   "singleton",
	})
	snap := m.settings.Get(r.Context())
	view := viewFromSnapshot(snap)
	view.CanManageBots = serversettings.IsInstanceOwner(r.Context(), m.db, userID)
	sharedhttp.WriteJSON(w, http.StatusOK, view)
}

func invalid(w http.ResponseWriter, r *http.Request, msg string) {
	sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, msg)
}

func (m *Module) requireBotOwner(w http.ResponseWriter, r *http.Request) (uuid.UUID, bool) {
	userID := authctx.MustUserID(r.Context())
	if !serversettings.IsInstanceOwner(r.Context(), m.db, userID) {
		sharedhttp.WriteError(w, r, http.StatusNotFound, sharedhttp.CodeResourceNotFound, "not found")
		return uuid.Nil, false
	}
	return userID, true
}

func (m *Module) handleGetBots(w http.ResponseWriter, r *http.Request) {
	if _, ok := m.requireBotOwner(w, r); !ok {
		return
	}
	s, err := serversettings.LoadBots(r.Context(), m.db)
	if err != nil {
		sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "bot settings unavailable")
		return
	}
	s.MusicCacheAvailable = musicbot.CacheAvailable()
	sharedhttp.WriteJSON(w, http.StatusOK, s)
}

func (m *Module) handleUpdateBots(w http.ResponseWriter, r *http.Request) {
	userID, ok := m.requireBotOwner(w, r)
	if !ok {
		return
	}
	var bots serversettings.Bots
	if err := sharedhttp.ReadJSON(w, r, &bots); err != nil {
		invalid(w, r, "malformed request body")
		return
	}
	bots.MusicCatalogURL = strings.TrimSpace(bots.MusicCatalogURL)
	if err := bots.NormalizeMusicName(); err != nil {
		invalid(w, r, err.Error())
		return
	}
	if err := bots.ValidateArtwork(); err != nil {
		invalid(w, r, err.Error())
		return
	}
	if err := serversettings.ValidateMusicCatalog(bots.MusicCatalogURL); err != nil {
		invalid(w, r, err.Error())
		return
	}
	if !musicbot.ValidFolder(os.Getenv("CIRVO_MUSIC_LIBRARY_DIR"), bots.MusicLibraryFolder) {
		invalid(w, r, "music library folder is unavailable")
		return
	}
	if bots.MusicEnabled && !ice.SFUEnabled() {
		invalid(w, r, "music bot requires SFU")
		return
	}
	bots, err := m.assistant.Configure(r.Context(), bots, func(ctx context.Context, settings serversettings.Bots) error {
		return m.persistBotSettings(ctx, userID, settings)
	})
	if err != nil {
		writeAssistantError(w, r, err)
		return
	}
	bots.MusicCacheAvailable = musicbot.CacheAvailable()
	sharedhttp.WriteJSON(w, http.StatusOK, bots)
}

func (m *Module) persistBotSettings(ctx context.Context, userID uuid.UUID, bots serversettings.Bots) error {
	tx, err := m.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var oldCatalog, oldFolder string
	var previous [4]*string
	if err := tx.QueryRow(ctx, `select music_catalog_url, music_library_folder,
		assistant_avatar_media_id::text, assistant_banner_media_id::text,
		music_bot_avatar_media_id::text, music_bot_banner_media_id::text
		from server_settings where id = true for update`).Scan(&oldCatalog, &oldFolder,
		&previous[0], &previous[1], &previous[2], &previous[3]); err != nil {
		return err
	}
	for i, value := range bots.ImageIDs() {
		if value == nil || *value == "" || (previous[i] != nil && *value == *previous[i]) {
			continue
		}
		id, err := uuid.Parse(*value)
		if err != nil {
			return assistant.ValidationError{Err: errors.New("invalid bot image")}
		}
		ok, err := attachment.LockOwnedImage(ctx, tx, userID, id)
		if err != nil {
			return err
		}
		if !ok {
			return assistant.ValidationError{Err: errors.New("invalid bot image")}
		}
	}
	if !bots.MusicEnabled || oldCatalog != bots.MusicCatalogURL || oldFolder != bots.MusicLibraryFolder {
		if _, err = tx.Exec(ctx, `delete from voice_music_playback`); err != nil {
			return err
		}
	}
	if _, err = tx.Exec(ctx, `
		update server_settings set assistant_enabled = $1, assistant_endpoint = $2, assistant_model = $3,
			music_enabled = $4, music_catalog_url = $5, music_library_folder = $6,
			updated_at = now(), updated_by_user_id = $7,
			assistant_provider = $8, assistant_models = $9::jsonb, music_bot_name = coalesce($10, music_bot_name),
			music_auto_save = coalesce($11, music_auto_save), music_show_uploader = coalesce($12, music_show_uploader),
			music_bot_banner = coalesce($13, music_bot_banner), assistant_banner = coalesce($14, assistant_banner),
			assistant_avatar_media_id = nullif($15::text, '')::uuid,
			assistant_banner_media_id = nullif($16::text, '')::uuid,
			music_bot_avatar_media_id = nullif($17::text, '')::uuid,
			music_bot_banner_media_id = nullif($18::text, '')::uuid
		where id = true`, bots.AssistantEnabled, bots.AssistantEndpoint, bots.AssistantModel,
		bots.MusicEnabled, bots.MusicCatalogURL, bots.MusicLibraryFolder, userID, bots.AssistantProvider, bots.AssistantModels,
		bots.MusicBotName, bots.MusicAutoSave, bots.MusicShowUploader, bots.MusicBotBanner, bots.AssistantBanner,
		bots.AssistantAvatarMediaID, bots.AssistantBannerMediaID, bots.MusicBotAvatarMediaID, bots.MusicBotBannerMediaID); err != nil {
		return err
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	m.settings.Invalidate()
	auditlog.Record(ctx, m.db, m.logger, auditlog.Entry{
		ActorID: userID, Action: auditlog.ActionServerSettingsUpdate, TargetType: "server_settings", TargetID: "bots",
	})
	return nil
}

func (m *Module) handleMusicFolders(w http.ResponseWriter, r *http.Request) {
	if _, ok := m.requireBotOwner(w, r); !ok {
		return
	}
	items, err := musicbot.ListFolders(os.Getenv("CIRVO_MUSIC_LIBRARY_DIR"))
	if err != nil {
		sharedhttp.WriteError(w, r, http.StatusServiceUnavailable, sharedhttp.CodeInternal, "music library unavailable")
		return
	}
	sharedhttp.WriteJSON(w, http.StatusOK, struct {
		Items            []string `json:"items"`
		OnlineCatalogURL string   `json:"onlineCatalogUrl,omitempty"`
	}{Items: items, OnlineCatalogURL: os.Getenv("CIRVO_MUSIC_CATALOG_INTERNAL_URL")})
}
