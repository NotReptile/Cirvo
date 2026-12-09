package attachment

import (
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"net/http"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/NotReptile/Cirvo/libs/shared-go/channelacl"
	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
)

const (
	maxEmojiBytes = 2 * 1024 * 1024
	maxEmojiSize  = 512
)

type emojiView struct {
	MediaID       uuid.UUID  `json:"mediaId"`
	WorkspaceID   uuid.UUID  `json:"workspaceId"`
	ChannelID     *uuid.UUID `json:"channelId"`
	ChannelName   string     `json:"channelName"`
	ChannelColor  string     `json:"channelColor,omitempty"`
	WorkspaceName string     `json:"workspaceName"`
	Name          string     `json:"name"`
}

func (m *Module) handleListEmojis(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user := authctx.MustUserID(ctx)
	rows, err := m.db.Query(ctx, `select distinct ce.channel_id from channel_emojis ce
		join channels c on c.id = ce.channel_id join workspace_members wm on wm.workspace_id = c.workspace_id
		where wm.user_id = $1`, user)
	if err != nil {
		emojiStorageError(w, r)
		return
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		emojiStorageError(w, r)
		return
	}
	visible, err := channelacl.VisibleChannels(ctx, m.db, ids, []uuid.UUID{user})
	if err != nil {
		emojiStorageError(w, r)
		return
	}
	allowed := make([]uuid.UUID, 0, len(ids))
	for _, id := range ids {
		if visible[user][id] {
			allowed = append(allowed, id)
		}
	}
	rows, err = m.db.Query(ctx, `select ce.media_id, ce.channel_id, coalesce(c.name, ''), coalesce(c.name_color, ''), w.name, ce.name, w.id
		from channel_emojis ce left join channels c on c.id = ce.channel_id join workspaces w on w.id = coalesce(ce.workspace_id,c.workspace_id)
		join workspace_members wm on wm.workspace_id=w.id and wm.user_id=$2
		where ce.workspace_id is not null or ce.channel_id = any($1) order by w.name, ce.created_at, ce.media_id`, allowed, user)
	if err != nil {
		emojiStorageError(w, r)
		return
	}
	emojis, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (emojiView, error) {
		var item emojiView
		err := row.Scan(&item.MediaID, &item.ChannelID, &item.ChannelName, &item.ChannelColor, &item.WorkspaceName, &item.Name, &item.WorkspaceID)
		return item, err
	})
	if err != nil {
		emojiStorageError(w, r)
		return
	}
	type destination struct {
		ID   uuid.UUID `json:"id"`
		Name string    `json:"name"`
	}
	rows, err = m.db.Query(ctx, `select w.id,w.name from workspaces w join workspace_members wm on wm.workspace_id=w.id where wm.user_id=$1 order by w.name,w.id`, user)
	if err != nil {
		emojiStorageError(w, r)
		return
	}
	spaces, err := pgx.CollectRows(rows, pgx.RowToStructByPos[destination])
	if err != nil {
		emojiStorageError(w, r)
		return
	}
	destinations := make([]destination, 0, len(spaces))
	for _, space := range spaces {
		access, err := channelacl.LoadWorkspace(ctx, m.db, space.ID, user)
		if err != nil {
			emojiStorageError(w, r)
			return
		}
		if access.Allows("workspace.update") {
			destinations = append(destinations, space)
		}
	}
	sharedhttp.WriteJSON(w, http.StatusOK, map[string]any{"items": emojis, "destinations": destinations})
}

func (m *Module) handleCreateEmoji(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user := authctx.MustUserID(ctx)
	scope := r.PathValue("workspaceId")
	serverScoped := scope != ""
	if !serverScoped {
		scope = r.PathValue("channelId")
	}
	channel, err := uuid.Parse(scope)
	var req struct {
		MediaID uuid.UUID `json:"mediaId"`
	}
	if err != nil || sharedhttp.ReadJSON(w, r, &req) != nil {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "Некорректные данные эмодзи")
		return
	}
	var workspace uuid.UUID
	view := emojiView{MediaID: req.MediaID}
	if serverScoped {
		workspace = channel
		err = m.db.QueryRow(ctx, `select w.name from workspaces w join workspace_members wm on wm.workspace_id=w.id where w.id=$1 and wm.user_id=$2`, workspace, user).Scan(&view.WorkspaceName)
	} else {
		view.ChannelID = &channel
		err = m.db.QueryRow(ctx, `select w.id, w.name, c.name, coalesce(c.name_color, '') from channels c join workspaces w on w.id = c.workspace_id
		where c.id = $1 and c.kind = 'text' and c.archived_at is null`, channel).
			Scan(&workspace, &view.WorkspaceName, &view.ChannelName, &view.ChannelColor)
	}
	view.WorkspaceID = workspace
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			sharedhttp.WriteError(w, r, http.StatusNotFound, sharedhttp.CodeResourceNotFound, "Канал не найден")
		} else {
			emojiStorageError(w, r)
		}
		return
	}
	base, err := channelacl.LoadWorkspace(ctx, m.db, workspace, user)
	if err != nil {
		emojiStorageError(w, r)
		return
	}
	if serverScoped {
		if !base.Allows("workspace.update") {
			sharedhttp.WriteError(w, r, http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "Нужно право управлять сервером")
			return
		}
	} else {
		channels, err := channelacl.LoadChannels(ctx, m.db, workspace, user, channel, base)
		if err != nil {
			emojiStorageError(w, r)
			return
		}
		if !channels[channel].Allows(channelacl.ChannelView) {
			sharedhttp.WriteError(w, r, http.StatusNotFound, sharedhttp.CodeResourceNotFound, "Канал не найден")
			return
		}
		if !channels[channel].Allows("channel.update") {
			sharedhttp.WriteError(w, r, http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "Нужно право менять настройки канала")
			return
		}
	}
	var key, contentType, filename string
	err = m.db.QueryRow(ctx, `select object_key, content_type, coalesce(original_filename, '') from media_objects
		where id = $1 and uploaded_by_user_id = $2 and size_bytes between 1 and $3
		  and created_at >= now() - interval '1 hour'`, req.MediaID, user, maxEmojiBytes).Scan(&key, &contentType, &filename)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "Выберите загруженную картинку до 2 МиБ")
		} else {
			emojiStorageError(w, r)
		}
		return
	}
	store, ok := m.requireStore(w, r)
	if !ok {
		return
	}
	reader, err := store.Get(ctx, key)
	if err != nil {
		emojiStorageError(w, r)
		return
	}
	config, format, err := image.DecodeConfig(reader)
	_ = reader.Close()
	if err != nil || "image/"+format != contentType || config.Width < 1 || config.Height < 1 ||
		config.Width > maxEmojiSize || config.Height > maxEmojiSize {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "Нужен PNG, JPG или GIF размером до 512 × 512")
		return
	}
	tx, err := m.db.Begin(ctx)
	if err != nil {
		emojiStorageError(w, r)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if !serverScoped {
		if err := tx.QueryRow(ctx, `select id from channels where id = $1 and archived_at is null for update`, channel).Scan(&channel); err != nil {
			emojiStorageError(w, r)
			return
		}
	}
	var workspaceGroup *uuid.UUID
	if serverScoped {
		workspaceGroup = &workspace
	}
	view.Name = emojiNameFromFile(filename)
	tag, err := tx.Exec(ctx, `insert into channel_emojis (media_id, channel_id, name, workspace_id) values ($1, $2, $3, $4)
		on conflict (media_id) do nothing`, req.MediaID, view.ChannelID, view.Name, workspaceGroup)
	if err != nil {
		emojiStorageError(w, r)
		return
	}
	if tag.RowsAffected() == 0 {
		if err := tx.QueryRow(ctx, `select name from channel_emojis where media_id = $1 and channel_id is not distinct from $2 and workspace_id is not distinct from $3`, req.MediaID, view.ChannelID, workspaceGroup).Scan(&view.Name); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				sharedhttp.WriteError(w, r, http.StatusConflict, sharedhttp.CodeConflict, "Изображение уже добавлено в другую группу")
			} else {
				emojiStorageError(w, r)
			}
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		emojiStorageError(w, r)
		return
	}
	sharedhttp.WriteJSON(w, http.StatusCreated, view)
}

func emojiNameFromFile(filename string) string {
	stem := strings.TrimSuffix(filepath.Base(filename), filepath.Ext(filename))
	words := strings.FieldsFunc(strings.ToLower(stem), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
	name := []rune(strings.Join(words, "-"))
	if len(name) == 0 {
		return "эмодзи"
	}
	return string(name[:min(len(name), 32)])
}

func (m *Module) handleDownloadEmoji(w http.ResponseWriter, r *http.Request) {
	mediaID, err := uuid.Parse(r.PathValue("mediaId"))
	if err != nil {
		sharedhttp.WriteError(w, r, http.StatusNotFound, sharedhttp.CodeResourceNotFound, "Эмодзи не найден")
		return
	}
	var listed bool
	if err := m.db.QueryRow(r.Context(), `select exists(select 1 from channel_emojis where media_id = $1)`, mediaID).Scan(&listed); err != nil {
		emojiStorageError(w, r)
		return
	}
	if !listed {
		sharedhttp.WriteError(w, r, http.StatusNotFound, sharedhttp.CodeResourceNotFound, "Эмодзи не найден")
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	m.handleDownload(w, r)
}

func emojiStorageError(w http.ResponseWriter, r *http.Request) {
	sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "Не удалось загрузить эмодзи")
}
