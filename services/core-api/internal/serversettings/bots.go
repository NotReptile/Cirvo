package serversettings

import (
	"context"
	"errors"
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/NotReptile/Cirvo/libs/shared-go/musicbot"
	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/google/uuid"
)

const (
	AssistantChatCompletions = "chat_completions"
	AssistantOllama          = "ollama"
)

type AssistantModel struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// Only these public fields go to members via the status and music endpoints.
// In settings updates nil preserves the selection, "" removes a custom image.
type AssistantArtwork struct {
	AssistantBanner        *string `json:"assistantBanner,omitempty"`
	AssistantAvatarMediaID *string `json:"assistantAvatarMediaId,omitempty"`
	AssistantBannerMediaID *string `json:"assistantBannerMediaId,omitempty"`
}

type MusicArtwork struct {
	MusicBotAvatarMediaID *string `json:"musicBotAvatarMediaId,omitempty"`
	MusicBotBannerMediaID *string `json:"musicBotBannerMediaId,omitempty"`
}

type Bots struct {
	AssistantArtwork
	MusicArtwork
	AssistantEnabled    bool             `json:"assistantEnabled"`
	AssistantEndpoint   string           `json:"assistantEndpoint"`
	AssistantModel      string           `json:"assistantModel"`
	AssistantProvider   string           `json:"assistantProvider"`
	AssistantModels     []AssistantModel `json:"assistantModels"`
	MusicEnabled        bool             `json:"musicEnabled"`
	MusicBotName        *string          `json:"musicBotName,omitempty"`
	MusicBotBanner      *string          `json:"musicBotBanner,omitempty"`
	MusicAutoSave       *bool            `json:"musicAutoSave,omitempty"`
	MusicShowUploader   *bool            `json:"musicShowUploader,omitempty"`
	MusicCacheAvailable bool             `json:"musicCacheAvailable"`
	MusicCatalogURL     string           `json:"musicCatalogUrl"`
	MusicLibraryFolder  string           `json:"musicLibraryFolder"`
}

func LoadBots(ctx context.Context, db *postgres.Pool) (Bots, error) {
	var s Bots
	err := db.QueryRow(ctx, `select assistant_enabled, assistant_endpoint, assistant_model,
		assistant_provider, assistant_models,
		music_enabled, music_bot_name, music_bot_banner, music_auto_save, music_show_uploader,
		music_catalog_url, music_library_folder, assistant_banner,
		assistant_avatar_media_id::text, assistant_banner_media_id::text,
		music_bot_avatar_media_id::text, music_bot_banner_media_id::text
		from server_settings where id = true`).Scan(
		&s.AssistantEnabled, &s.AssistantEndpoint, &s.AssistantModel, &s.AssistantProvider, &s.AssistantModels,
		&s.MusicEnabled, &s.MusicBotName, &s.MusicBotBanner, &s.MusicAutoSave, &s.MusicShowUploader,
		&s.MusicCatalogURL, &s.MusicLibraryFolder, &s.AssistantBanner,
		&s.AssistantAvatarMediaID, &s.AssistantBannerMediaID, &s.MusicBotAvatarMediaID, &s.MusicBotBannerMediaID)
	return s, err
}

func (s Bots) ImageIDs() [4]*string {
	return [4]*string{s.AssistantAvatarMediaID, s.AssistantBannerMediaID, s.MusicBotAvatarMediaID, s.MusicBotBannerMediaID}
}

func (s Bots) ValidateArtwork() error {
	if s.AssistantBanner != nil && *s.AssistantBanner != "valley" && *s.AssistantBanner != "aurora" {
		return errors.New("unknown assistant banner")
	}
	for _, value := range s.ImageIDs() {
		if value == nil || *value == "" {
			continue
		}
		if id, err := uuid.Parse(*value); err != nil || id == uuid.Nil || id.String() != *value {
			return errors.New("invalid bot image")
		}
	}
	return s.ValidateMusicBanner()
}

// Only built-in designs are valid. Older clients omit the field.
func (s Bots) ValidateMusicBanner() error {
	if s.MusicBotBanner == nil {
		return nil
	}
	switch *s.MusicBotBanner {
	case "vinyl", "orbit", "spectrum", "wave":
		return nil
	}
	return errors.New("unknown music bot banner")
}

// Omission preserves the owner's value when a legacy client updates other settings.
func (s *Bots) NormalizeMusicName() error {
	if s.MusicBotName == nil {
		return nil
	}
	name := strings.TrimSpace(*s.MusicBotName)
	if name == "" {
		name = musicbot.DefaultName
	}
	if utf8.RuneCountInString(name) > 32 || strings.IndexFunc(name, func(r rune) bool {
		return !unicode.IsPrint(r) || r == utf8.RuneError
	}) >= 0 {
		return errors.New("music bot name must contain at most 32 printable characters")
	}
	s.MusicBotName = &name
	return nil
}

func AssistantEnabled(ctx context.Context, db *postgres.Pool) (bool, error) {
	var enabled bool
	err := db.QueryRow(ctx, `select assistant_enabled from server_settings where id = true`).Scan(&enabled)
	return enabled, err
}

var modelID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.+:-]*(/[A-Za-z0-9][A-Za-z0-9_.+:-]*)*$`)

func ValidAssistantModelID(id string) bool {
	return len(id) <= 160 && modelID.MatchString(id)
}

func AssistantModelLabel(id string) string {
	return id[strings.LastIndexByte(id, '/')+1:]
}

func (s *Bots) NormalizeAssistant() error {
	s.AssistantEndpoint = strings.TrimSpace(s.AssistantEndpoint)
	s.AssistantModel = strings.TrimSpace(s.AssistantModel)
	if s.AssistantProvider != AssistantChatCompletions && s.AssistantProvider != AssistantOllama {
		return errors.New("unknown assistant provider")
	}
	if s.AssistantModel != "" && !ValidAssistantModelID(s.AssistantModel) {
		return errors.New("invalid assistant model")
	}
	if s.AssistantEnabled && s.AssistantModel == "" {
		return errors.New("select an assistant model before enabling it")
	}
	if len(s.AssistantModels) > 100 {
		return errors.New("too many assistant models")
	}
	seen := map[string]bool{}
	for idx := range s.AssistantModels {
		entry := &s.AssistantModels[idx]
		entry.ID = strings.TrimSpace(entry.ID)
		entry.Label = strings.TrimSpace(entry.Label)
		if !ValidAssistantModelID(entry.ID) || seen[entry.ID] {
			return errors.New("invalid or duplicate assistant model in allowlist")
		}
		if entry.Label == "" {
			entry.Label = AssistantModelLabel(entry.ID)
		}
		if len(entry.Label) > 160 || strings.ContainsAny(entry.Label, "/\\<>") ||
			strings.IndexFunc(entry.Label, func(ch rune) bool { return ch < 0x20 || ch == 0x7f }) >= 0 {
			return errors.New("invalid assistant model label")
		}
		seen[entry.ID] = true
	}
	if s.AssistantEnabled && len(seen) > 0 && !seen[s.AssistantModel] {
		return errors.New("selected assistant model is outside the allowlist")
	}
	if s.AssistantProvider == AssistantChatCompletions {
		return ValidateAssistant(s.AssistantEndpoint, s.AssistantModel, s.AssistantEnabled)
	}
	return nil
}

func IsInstanceOwner(ctx context.Context, db *postgres.Pool, userID uuid.UUID) bool {
	var allowed bool
	err := db.QueryRow(ctx, `select coalesce(instance_owner_user_id = $1, false)
		from server_settings where id = true`, userID).Scan(&allowed)
	return err == nil && allowed
}

func ValidateAssistant(endpoint, model string, enabled bool) error {
	if len(model) > 160 || (enabled && model == "") {
		return errors.New("assistant model is required when enabled and must be at most 160 bytes")
	}
	if endpoint == "" && !enabled {
		return nil
	}
	if err := validateBotURL(endpoint, true); err != nil {
		return err
	}
	u, _ := url.Parse(endpoint)
	if !strings.HasSuffix(strings.TrimSuffix(u.EscapedPath(), "/"), "/chat/completions") {
		return errors.New("assistant requires a text Chat Completions endpoint")
	}
	return nil
}

func ValidateMusicCatalog(endpoint string) error {
	if endpoint == "" {
		return nil
	}
	return validateBotURL(endpoint, musicbot.IsSearchCatalog(endpoint))
}

func validateBotURL(endpoint string, allowHTTP bool) error {
	u, err := url.Parse(endpoint)
	if len(endpoint) > 1024 || err != nil || u.Hostname() == "" || u.User != nil ||
		u.Fragment != "" || u.RawQuery != "" || u.ForceQuery ||
		(u.Scheme != "https" && (!allowHTTP || u.Scheme != "http")) {
		return errors.New("invalid provider URL")
	}
	return nil
}
