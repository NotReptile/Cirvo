package message

import (
	"context"
	"time"

	"github.com/google/uuid"

	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/workspace"
)

// PostWelcomeJoin вызывается один раз после фиксации нового членства.
// Прерванный HTTP-запрос не должен отменять приветствие, а ошибка публикации
// не должна превращать успешное создание учётной записи в ошибку.
func (m *Module) PostWelcomeJoin(ctx context.Context, workspaceID, userID uuid.UUID) {
	if m == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	channelID, name, err := workspace.WelcomeTarget(ctx, m.db, workspaceID, userID)
	if err == nil && channelID != uuid.Nil {
		err = m.PostSystemMessage(ctx, channelID, workspaceID, userID, "system_join", name+" присоединился к серверу")
	}
	if err != nil {
		m.logger.Warn("welcome join post failed", "error", err, "workspaceId", workspaceID)
	}
}
