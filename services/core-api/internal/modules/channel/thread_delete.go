package channel

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/libs/shared-go/realtimebus"
	"github.com/NotReptile/Cirvo/services/core-api/internal/auditlog"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/permission"
)

func (m *Module) handleThreadDelete(w http.ResponseWriter, r *http.Request) {
	parentID, parentOK := parseUUID(r, "channelId")
	threadID, threadOK := parseUUID(r, "threadId")
	if !parentOK || !threadOK || parentID == uuid.Nil || threadID == uuid.Nil || parentID == threadID {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid thread or parent id")
		return
	}
	m.deleteMessageThread(w, r, parentID, threadID)
}

func (m *Module) deleteMessageThread(w http.ResponseWriter, r *http.Request, parentID, threadID uuid.UUID) {
	ctx := r.Context()
	userID := authctx.MustUserID(ctx)
	failed := func() {
		sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "could not delete thread")
	}
	notFound := func() {
		sharedhttp.WriteError(w, r, http.StatusNotFound, sharedhttp.CodeResourceNotFound, "thread not visible")
	}
	tx, err := m.db.Begin(ctx)
	if err != nil {
		failed()
		return
	}
	defer tx.Rollback(ctx)

	// У постов форума тот же kind, поэтому обязательны тип родителя и
	// точная пара ID. Повторный DELETE не затронет новый тред на том же сообщении.
	var workspaceID uuid.UUID
	err = tx.QueryRow(ctx, `select workspace_id from channels
		where id = $1 and kind = 'text' and workspace_id is not null for key share`, parentID).Scan(&workspaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		notFound()
		return
	}
	if err != nil {
		failed()
		return
	}
	var creatorID, rootID *uuid.UUID
	err = tx.QueryRow(ctx, `select thread_creator_id, root_message_id from channels
		where id = $1 and parent_channel_id = $2 and workspace_id = $3 and kind = 'thread' for update`,
		threadID, parentID, workspaceID).Scan(&creatorID, &rootID)
	missing := errors.Is(err, pgx.ErrNoRows)
	if err != nil && !missing {
		failed()
		return
	}
	base, err := permission.LoadWorkspace(ctx, tx, workspaceID, userID)
	if err != nil {
		failed()
		return
	}
	// LoadChannels проверяет всю цепочку родителей даже у автора.
	checkID := threadID
	if missing {
		checkID = parentID
	}
	channels, err := permission.LoadChannels(ctx, tx, workspaceID, userID, checkID, base)
	if err != nil {
		failed()
		return
	}
	if !channels[checkID].Allows(permission.ChannelView) {
		notFound()
		return
	}
	if missing {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if (creatorID == nil || *creatorID != userID) && !base.Allows(permission.MessageModerate) && !base.Allows(permission.ChannelDelete) {
		sharedhttp.WriteError(w, r, http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "cannot delete this thread")
		return
	}

	// FK parent_channel_id каскадная. Не удаляем другие каналы даже при
	// нарушенной иерархии. Блокировка треда выше исключает добавление потомка.
	tag, err := tx.Exec(ctx, `delete from channels where id = $1 and parent_channel_id = $2 and kind = 'thread'
		and not exists (select 1 from channels child where child.parent_channel_id = $1)`, threadID, parentID)
	if err != nil {
		failed()
		return
	}
	if tag.RowsAffected() == 0 {
		sharedhttp.WriteError(w, r, http.StatusConflict, sharedhttp.CodeConflict, "thread has child channels")
		return
	}

	// После commit проверка видимости удалённого канала уже невозможна.
	// Для live и replay используем живой текстовый канал и только идентификаторы.
	payload := map[string]string{
		"channelId": threadID.String(), "parentChannelId": parentID.String(), "workspaceId": workspaceID.String(),
	}
	if rootID != nil {
		payload["rootMessageId"] = rootID.String()
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		failed()
		return
	}
	envelope, err := realtimebus.Enqueue(ctx, tx, realtimebus.Event{
		Event: "channel.deleted", WorkspaceID: workspaceID.String(), ChannelID: parentID.String(), Payload: raw,
	})
	if err != nil || tx.Commit(ctx) != nil {
		failed()
		return
	}
	if m.publisher != nil {
		_ = m.publisher.PublishQueued(ctx, envelope)
	}
	auditlog.Record(ctx, m.db, m.logger, auditlog.Entry{
		ActorID: userID, WorkspaceID: workspaceID, ChannelID: parentID,
		Action: auditlog.ActionThreadDeleted, TargetType: "thread", TargetID: threadID.String(),
	})
	w.WriteHeader(http.StatusNoContent)
}
