package message

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/NotReptile/Cirvo/libs/shared-go/realtimebus"
	"github.com/NotReptile/Cirvo/services/core-api/internal/assistant"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/channel"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/permission"
	"github.com/NotReptile/Cirvo/services/core-api/internal/serversettings"
)

var assistantPrefix = regexp.MustCompile(`^@assistant(?:[[:space:]]+|[,:][[:space:]]*)`)

// Leave time for a cold model load before starting the provider's generation clock.
const assistantReplyDeadline = assistant.GenerationDeadline + 2*time.Minute + 15*time.Second

// Generated replies have their own bounded size, independent of user input.
const maxAssistantReplyBytes = 512 << 10

type assistantActivity struct {
	RequestID string `json:"requestId"`
	Phase     string `json:"phase"`
}

func assistantPrompt(body string) string {
	body = strings.TrimSpace(body)
	match := assistantPrefix.FindStringIndex(body)
	if match == nil {
		return ""
	}
	return strings.TrimSpace(body[match[1]:])
}

// A leading colon explicitly addresses the virtual assistant, even if a
// workspace member happens to have the historical username "assistant".
func assistantMentionBody(scope channel.Scope, body string) string {
	if scope.Kind == "text" {
		if prompt, explicit := strings.CutPrefix(strings.TrimSpace(body), "@"+assistant.Identity+":"); explicit {
			return prompt
		}
	}
	return body
}

func shouldAskAssistant(ctx context.Context, tx pgx.Tx, scope channel.Scope, body string) bool {
	if scope.Kind != "text" || assistantPrompt(body) == "" {
		return false
	}
	if strings.HasPrefix(strings.TrimSpace(body), "@"+assistant.Identity+":") {
		return true
	}
	var sameName bool
	err := tx.QueryRow(ctx, `select exists(
		select 1 from users u join workspace_members wm on wm.user_id = u.id
		where wm.workspace_id = $1 and u.username = $2
	)`, scope.WorkspaceID, assistant.Identity).Scan(&sameName)
	return err == nil && !sameName
}

func (m *Module) maybeAnswerAssistant(scope channel.Scope, channelID, userID, messageID uuid.UUID, body string) {
	prompt := assistantPrompt(body)
	if prompt == "" || scope.Kind != "text" || m.assistantRuntime == nil {
		return
	}
	select {
	case m.assistantSlots <- struct{}{}:
		generation := m.assistantRuntime.Generation()
		go func() {
			defer func() { <-m.assistantSlots }()
			m.answerAssistant(scope, channelID, userID, messageID, body, prompt, generation)
		}()
	default:
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		defer cancel()
		if enabled, err := serversettings.AssistantEnabled(ctx, m.db); err == nil && enabled {
			m.publishAssistantActivity(scope, channelID, userID, messageID, "busy")
		}
	}
}

func (m *Module) answerAssistant(scope channel.Scope, channelID, userID, messageID uuid.UUID, body, prompt string, generation uint64) {
	ctx, cancel := context.WithTimeout(context.Background(), assistantReplyDeadline)
	defer cancel()
	if !m.canAskAssistant(ctx, channelID, userID, messageID, body) {
		return
	}
	lastPhase := ""
	reportPhase := func(phase string) {
		if lastPhase != phase {
			m.publishAssistantActivity(scope, channelID, uuid.Nil, messageID, phase)
			lastPhase = phase
		}
	}
	defer func() {
		if lastPhase != "" {
			reportPhase("done")
		}
	}()
	delivered := false
	err := m.assistantRuntime.ObserveAnswer(ctx, generation, prompt, reportPhase, func(delivery context.Context, answer string, err error) {
		delivered = true
		m.writeAssistantAnswer(delivery, scope, channelID, userID, messageID, body, formatAssistantAnswer(answer, err))
	})
	if err != nil && !delivered && m.assistantRuntime.Generation() == generation &&
		!errors.Is(err, assistant.ErrDisabled) && !errors.Is(err, assistant.ErrSuperseded) {
		failure := "unavailable"
		if errors.Is(err, context.DeadlineExceeded) {
			failure = "timeout"
		}
		// Other viewers still need to clear the shared activity. Publish the end
		// of the shared phase first so the requester keeps their error visible.
		if lastPhase != "" {
			reportPhase("done")
			lastPhase = ""
		}
		m.publishAssistantActivity(scope, channelID, userID, messageID, failure)
	}
}

func formatAssistantAnswer(answer string, err error) string {
	notice := ""
	switch {
	case errors.Is(err, assistant.ErrOutputLimit):
		if answer == "" {
			return "Ассистент достиг лимита генерации до начала ответа. Попробуйте сократить вопрос."
		}
		notice = "**Ответ неполный: достигнут лимит генерации.**\n\n"
	case errors.Is(err, assistant.ErrPromptLimit):
		return "Вопрос слишком длинный для ассистента. Сократите его и отправьте снова."
	case errors.Is(err, assistant.ErrContextWindow):
		return "Вопрос и запрошенный объём ответа не помещаются в окно контекста модели. Попробуйте сократить вопрос или выбрать модель с большим окном."
	case errors.Is(err, assistant.ErrResponseLimit):
		return "Ответ ассистента превысил допустимый размер данных. Попросите дать более короткий ответ."
	case errors.Is(err, assistant.ErrIncomplete):
		return "Провайдер вернул неполный ответ. Попробуйте ещё раз."
	case errors.Is(err, assistant.ErrContentBlocked):
		return "Провайдер остановил ответ из-за фильтра содержимого."
	case errors.Is(err, context.DeadlineExceeded):
		return "Ассистент не успел ответить. Попробуйте ещё раз."
	case err != nil:
		return "Ассистент временно недоступен."
	}
	if len(notice)+len(answer) > maxAssistantReplyBytes {
		notice = "**Ответ неполный: превышен допустимый размер сообщения ассистента.**\n\n"
		answer = truncateAssistantText(answer, maxAssistantReplyBytes-len(notice))
	}
	return notice + answer
}

func (m *Module) publishAssistantActivity(scope channel.Scope, channelID, userID, messageID uuid.UUID, phase string) {
	if m.publisher == nil {
		return
	}
	raw, err := json.Marshal(assistantActivity{RequestID: messageID.String(), Phase: phase})
	if err != nil {
		return
	}
	event := realtimebus.Event{
		Event: "assistant.activity", WorkspaceID: scope.WorkspaceID.String(), ChannelID: channelID.String(), Payload: raw,
	}
	if userID != uuid.Nil {
		event.UserID = userID.String()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	_ = m.publisher.PublishTransient(ctx, event)
}

func (m *Module) writeAssistantAnswer(ctx context.Context, scope channel.Scope, channelID, userID, messageID uuid.UUID, body, answer string) {
	writeCtx, cancelWrite := context.WithTimeout(ctx, 5*time.Second)
	defer cancelWrite()
	if !m.canAskAssistant(writeCtx, channelID, userID, messageID, body) {
		return
	}
	if answer == "" {
		return
	}
	answerID := uuid.New()
	tag, err := m.db.Exec(writeCtx, `
		insert into messages (id, channel_id, author_user_id, body, kind, reply_to_message_id)
		select $1, p.channel_id, p.author_user_id, $2, 'bot_assistant', p.id
		from messages p join channels c on c.id = p.channel_id
		where p.id = $3 and p.deleted_at is null and c.archived_at is null
			and c.kind = 'text' and p.channel_id = $4 and p.author_user_id = $5
			and p.body = $6`, answerID, answer, messageID, channelID, userID, body)
	if err != nil || tag.RowsAffected() == 0 {
		return
	}
	view, err := m.loadMessageView(writeCtx, answerID, userID)
	if err == nil {
		m.publishScope("message.created", scope, channelID, view)
	}
}

func (m *Module) canAskAssistant(ctx context.Context, channelID, userID, messageID uuid.UUID, body string) bool {
	scope, rights, visible := channel.ResolveSnapshot(ctx, m.db, channelID, userID)
	if !visible || scope.Kind != "text" || !rights.Allows(permission.MessageWrite) || !rights.Allows(permission.MessageMention) {
		return false
	}
	var active bool
	err := m.db.QueryRow(ctx, `
		select exists(select 1 from messages p join channels c on c.id = p.channel_id
			join users u on u.id = p.author_user_id
			where p.id = $1 and c.archived_at is null and u.banned_at is null
				and p.deleted_at is null and p.channel_id = $2 and p.author_user_id = $3 and p.body = $4)`,
		messageID, channelID, userID, body).Scan(&active)
	return err == nil && active
}

func truncateAssistantText(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	for limit > 0 && !utf8.RuneStart(text[limit]) {
		limit--
	}
	return strings.TrimSpace(text[:limit])
}
