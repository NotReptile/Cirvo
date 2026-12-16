// Wave 4 — персистентные уровни уведомлений (G.9.e / I.8b).
//
// Активная пауза заглушает канал до указанного срока. Затем действует выбор
// для канала, для сервера или 'all'. PUT с level="" возвращает наследование.
// При создании паузы проверяем доступ, поскольку возвращаем сохранённый уровень.
package notification

import (
	"net/http"
	"time"

	"github.com/google/uuid"

	"github.com/NotReptile/Cirvo/libs/shared-go/channelacl"
	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
)

const (
	LevelAll      = "all"
	LevelMentions = "mentions"
	LevelNone     = "none"
)

func validLevel(l string) bool {
	return l == LevelAll || l == LevelMentions || l == LevelNone
}

type prefsView struct {
	Channels   map[string]string      `json:"channels"`
	Workspaces map[string]string      `json:"workspaces"`
	Mutes      map[string]channelMute `json:"mutes,omitempty"`
}

type channelMute struct {
	Level string     `json:"level"` // уровень после паузы, "" наследуется от сервера
	Until *time.Time `json:"until"` // null до ручного включения
}

// handleGetPrefs — все явные предпочтения юзера одним запросом (bootstrap).
func (m *Module) handleGetPrefs(w http.ResponseWriter, r *http.Request) {
	userID := authctx.MustUserID(r.Context())
	out := prefsView{Channels: map[string]string{}, Workspaces: map[string]string{}, Mutes: map[string]channelMute{}}

	chRows, err := m.db.Query(r.Context(),
		`select channel_id, coalesce(level, ''), coalesce(muted_until > now(), false), nullif(muted_until, 'infinity')
		   from user_channel_preferences where user_id = $1 and (level is not null or muted_until > now())`, userID)
	if err != nil {
		sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "database error")
		return
	}
	defer chRows.Close()
	for chRows.Next() {
		var id uuid.UUID
		var muted bool
		var pref channelMute
		if err := chRows.Scan(&id, &pref.Level, &muted, &pref.Until); err != nil {
			sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "database error")
			return
		}
		if muted {
			out.Channels[id.String()] = LevelNone // совместимость с прежними клиентами
			out.Mutes[id.String()] = pref
		} else {
			out.Channels[id.String()] = pref.Level
		}
	}
	if chRows.Err() != nil {
		sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "database error")
		return
	}

	wsRows, err := m.db.Query(r.Context(),
		`select workspace_id, level from user_workspace_preferences where user_id = $1`, userID)
	if err != nil {
		sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "database error")
		return
	}
	defer wsRows.Close()
	for wsRows.Next() {
		var id uuid.UUID
		var level string
		if wsRows.Scan(&id, &level) == nil {
			out.Workspaces[id.String()] = level
		}
	}
	sharedhttp.WriteJSON(w, http.StatusOK, out)
}

type prefBody struct {
	Level string `json:"level"` // all | mentions | none | "" (наследовать)
}

func (m *Module) handlePutChannelPref(w http.ResponseWriter, r *http.Request) {
	m.putPref(w, r, "channelId",
		`delete from user_channel_preferences where user_id = $1 and channel_id = $2`,
		`insert into user_channel_preferences (user_id, channel_id, level) values ($1, $2, $3)
		 on conflict (user_id, channel_id) do update set level = $3, muted_until = null, updated_at = now()`)
}

// Срок отсчитывается на сервере. Возобновление уведомлений не требует
// запущенного клиента или задания, записывающего старую настройку поверх новой.
func (m *Module) handleMuteChannel(w http.ResponseWriter, r *http.Request) {
	userID := authctx.MustUserID(r.Context())
	channelID, err := uuid.Parse(r.PathValue("channelId"))
	var req struct {
		Minutes *int `json:"minutes"`
	}
	if err != nil || sharedhttp.ReadJSON(w, r, &req) != nil || req.Minutes == nil {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "expected channel and duration")
		return
	}
	switch *req.Minutes {
	case 0, 15, 60, 180, 480, 1440:
	default:
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid mute duration")
		return
	}
	visible, err := channelacl.VisibleChannel(r.Context(), m.db, channelID, userID)
	if err != nil {
		sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "database error")
		return
	}
	if !visible {
		sharedhttp.WriteError(w, r, http.StatusNotFound, sharedhttp.CodeResourceNotFound, "channel not found")
		return
	}
	var result channelMute
	if err := m.db.QueryRow(r.Context(),
		`insert into user_channel_preferences (user_id, channel_id, level, muted_until)
		 values ($1, $2, null, case when $3::integer = 0 then 'infinity'::timestamptz
		                          else now() + $3::integer * interval '1 minute' end)
		 on conflict (user_id, channel_id) do update
		 set muted_until = excluded.muted_until, updated_at = now()
		 returning coalesce(level, ''), nullif(muted_until, 'infinity')`,
		userID, channelID, *req.Minutes).Scan(&result.Level, &result.Until); err != nil {
		sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "could not mute channel")
		return
	}
	sharedhttp.WriteJSON(w, http.StatusOK, result)
}

func (m *Module) handlePutWorkspacePref(w http.ResponseWriter, r *http.Request) {
	m.putPref(w, r, "workspaceId",
		`delete from user_workspace_preferences where user_id = $1 and workspace_id = $2`,
		`insert into user_workspace_preferences (user_id, workspace_id, level) values ($1, $2, $3)
		 on conflict (user_id, workspace_id) do update set level = $3, updated_at = now()`)
}

func (m *Module) putPref(w http.ResponseWriter, r *http.Request, pathKey, deleteSQL, upsertSQL string) {
	userID := authctx.MustUserID(r.Context())
	targetID, err := uuid.Parse(r.PathValue(pathKey))
	if err != nil {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid id")
		return
	}
	var req prefBody
	if err := sharedhttp.ReadJSON(w, r, &req); err != nil {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "malformed request body")
		return
	}
	if req.Level == "" {
		if _, err := m.db.Exec(r.Context(), deleteSQL, userID, targetID); err != nil {
			sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "could not reset preference")
			return
		}
		sharedhttp.WriteJSON(w, http.StatusOK, map[string]string{"level": ""})
		return
	}
	if !validLevel(req.Level) {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid level")
		return
	}
	if _, err := m.db.Exec(r.Context(), upsertSQL, userID, targetID, req.Level); err != nil {
		sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "could not save preference")
		return
	}
	sharedhttp.WriteJSON(w, http.StatusOK, map[string]string{"level": req.Level})
}
