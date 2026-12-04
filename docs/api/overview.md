# API Overview

## Source Of Truth

Источник истины по HTTP API - код, а не спецификация.

`libs/contracts/http/openapi.yaml` неполная и устарела. Она описывает 4 пути (`/healthz`, `/api/v1/auth/register`, `/api/v1/workspaces`, `/api/v1/channels/{channelId}/messages`) при 117 маршрутах модулей `core-api` плюс `/healthz`. Описания в ней местами не совпадают с кодом: например `POST /api/v1/auth/register` в спецификации отвечает `202` как заглушка, а `handleRegister` возвращает `201` и `authResponse` (`user`, `accessToken`, `accessExpiresAt`, `refreshToken`, `sessionId`). Автогенерации и проверки спецификации против кода в репозитории нет. Пока спека не доведена до полной, не опирайся на неё при разработке клиента.

Где смотреть актуальное:

- маршруты: `router.Public(...)` и `router.Protected(...)` в `services/core-api/internal/modules/*/module.go`, список командой `grep -rn "router\.\(Public\|Protected\)" services/core-api/internal/modules`;
- форматы запросов и ответов: структуры и хендлеры рядом с регистрацией маршрутов;
- ошибки: `libs/contracts/errors/error-model.json` (оно соответствует коду) и `libs/shared-go/httpx/errors.go`;
- realtime-события: `libs/contracts/realtime/events.json` (`RealtimeEnvelopeV2`) и [realtime-and-calls.md](../architecture/realtime-and-calls.md).
- эффективные права клиента и invalidation RBAC: [permissions.md](permissions.md).
- ручной статус, автоматический idle и realtime presence: [presence.md](presence.md).

## Conventions

- Префикс `/api/v1`, JSON.
- Публичные маршруты (`router.Public`): `POST /auth/register`, `/auth/login`, `/auth/refresh`, `GET /invites/{code}` (preview приглашения), а также `GET /healthz` и `GET /readyz`. Все остальные - `router.Protected`.
- Аутентификация: `Authorization: Bearer <access JWT>`. Middleware проверяет JWT и то, что сессия в `user_sessions` не отозвана (иначе `401`, код `session_revoked`). TTL access-токена задаёт `CIRVO_JWT_ACCESS_TTL` (в compose по умолчанию `15m`), новый токен выдаёт `POST /auth/refresh`.
- Формат ошибки: `{"error": {"code", "message", "requestId"}}`. Коды: `validation_failed`, `authentication_failed`, `authorization_denied`, `resource_not_found_or_not_visible`, `conflict`, `rate_limited`, `session_revoked`, `internal_error`, `message_already_processed`. Ресурс, который пользователь не должен видеть, как правило отдаётся как `404`, а не `403` (код `resource_not_found_or_not_visible`).
- Rate limit (Redis): register 5 в час, login 10 за 5 минут, refresh 30 за 5 минут, принятие инвайта 20 в час, загрузки 60 запросов за 10 минут и 500 MiB в час на пользователя (см. код: константы `*Rule` в модулях `auth`, `invite`, `attachment`). Ответ `429` содержит `Retry-After`.

## Route Groups (core-api)

| Область | Модуль | Примеры маршрутов |
| --- | --- | --- |
| Health | `system`, `app` | `GET /healthz`, `GET /readyz` |
| Auth и сессии | `auth` | `POST /auth/register\|login\|refresh\|logout\|logout-all`, `GET /users/me`, `GET /users/me/sessions`, `DELETE /users/me/sessions/{sessionId}` |
| Профиль | `profile` | `PUT /users/me`, `/users/me/password\|status\|avatar\|banner\|widgets`, `GET /users/{userId}`, `GET /users/{userId}/widgets` |
| Workspace | `workspace` | `GET\|POST /workspaces`, `GET\|PATCH\|DELETE /workspaces/{id}`, `/avatar`, `/welcome-channel`, `/members` |
| Роли | `role` | `/workspaces/{id}/roles`, назначение через `/roles/{roleId}/members/{userId}` |
| Приглашения | `invite` | `/workspaces/{id}/invites`, `DELETE /invites/{inviteId}`, `GET /invites/{code}`, `POST /invites/{code}/accept` |
| Каналы | `channel`, `category` | `/workspaces/{id}/channels`, `/channels/{id}` (+ `/members`, `/permissions`, `/user-permissions`, `/forum/posts`, `/messages/{messageId}/thread`), `/workspaces/{id}/categories`, `/categories/{id}` (+ `/permissions`) |
| Сообщения | `message` | `GET\|POST /channels/{id}/messages`, `PATCH\|DELETE /messages/{id}`, реакции, закрепы, `/channels/{id}/read`, `/workspaces/{id}/unread`, `/workspaces/{id}/search` |
| Вложения и медиа | `attachment` | `POST /uploads`, `GET /media/{mediaId}`, `GET /media/{mediaId}/thumb` |
| Личные сообщения | `dm` | `GET\|POST /dm`, `GET /dm/unread` |
| Друзья | `friend` | `/friends`, `/friends/requests`, `/friends/{userId}/accept\|block`, `/users/{userId}/note` |
| Уведомления | `notification` | `/notifications`, `/notifications/count`, `/notifications/read`, `/users/me/notification-prefs`, `/channels/{id}/notification-pref`, `/workspaces/{id}/notification-pref` |
| Звонки | `call` | `POST /calls`, `POST /calls/{callId}/end`, `GET /calls/{callId}`, `GET /channels/{id}/calls` |
| Voice-каналы | `voice` | `POST /channels/{id}/voice/join\|leave\|move\|disconnect`, `GET /channels/{id}/voice/participants`, `GET\|DELETE /voice/session`, `GET\|PATCH /workspaces/{id}/members/{userId}/voice` |
| Музыка | `music` | `GET /music/config`, `GET\|PUT\|PATCH\|DELETE /channels/{id}/music`, `POST /channels/{id}/music/move` |
| Realtime и медиа | `wsticket`, `ice` | `POST /realtime/ticket`, `POST /channels/{id}/voice/sfu-ticket`, `GET /media/config`, `GET /ice-servers` (алиас) |
| Audit | `audit` | `GET /workspaces/{id}/audit`, `GET /workspaces/{id}/audit/export` |
| Server admin (root) | `server` | `/server/settings`, `/server/users`, `/server/users/{userId}/ban\|unban`, `/server/metrics`, `POST /server/retention/run` |
| Текстовый ассистент | `server` | `GET /server/assistant/status` для авторизованных участников. Только владелец: `GET /server/assistant/models`, `POST /server/assistant/load\|unload`, `GET\|PUT /server/bots` |

Пути в таблице даны без префикса `/api/v1` (кроме `/healthz` и `/readyz`).

## Статус присутствия

`GET /api/v1/users/me` и профиль пользователя в ответе `POST /api/v1/auth/login` возвращают `presenceMode`, `autoIdle` и `updatedAt`. Значение `autoIdle: true` отличает автоматический режим `idle` от выбора пользователя и сохраняется между сеансами. Публичный профиль не раскрывает `autoIdle`.

Автоматический `PUT /api/v1/users/me/status` передаёт `expectedMode` и `expectedUpdatedAt`. Если ожидаемая версия устарела, сервер возвращает текущий профиль без изменений. Клиент использует новую версию при следующей проверке активности.

## Сессия голосового канала

`POST /api/v1/channels/{channelId}/voice/join` принимает необязательный UUID `leaseOwner`, который клиент создаёт на время жизни своего экземпляра. Ответ на присоединение и `GET /api/v1/voice/session` возвращают `leaseOwner` только для своей авторизованной сессии. Публичный список участников и события присутствия в голосе содержат `membershipId` поколения, но не `leaseOwner`. При переносе меняется поколение, а `leaseOwner` сохраняется.

`DELETE /api/v1/voice/session?membershipId=…` удаляет только указанное поколение своей авторизованной сессии. Запрос без поколения оставлен для строк старых клиентов, которые не указывали `leaseOwner`.

Mesh-клиент передаёт `voiceMembershipId` и `voiceLeaseOwner` в payload штатного события `ping`, пока состоит в канале. Сервер обновляет аренду только при совпадении обоих UUID с действующей авторизованной сессией. Если поколение сменилось, клиент получает приватное событие `voice.session_changed` с `sessionId` и сверяется с `GET /api/v1/voice/session`. В режиме SFU аренду продлевает подтверждённое через ping/pong сигнальное соединение с SFU.

Камера, экран, микрофон и звук экрана публикуются отдельными треками. Mesh передаёт их идентификаторы в `voice.state` как `camera_track_id`, `screen_video_track_id`, `microphone_track_id` и `screen_audio_track_id`. Соответствующие поля `camera_mid`, `screen_video_mid`, `microphone_mid` и `screen_audio_mid` указывают секции SDP, когда браузер присваивает входящему треку свой идентификатор. В SFU клиент включает снимок `slots` в `pub.offer`, а сервер отдаёт `track.slots` подписчикам, включая вошедших позже. `track.slots` содержит `sessionId`, `membershipId`, `revision` и поля `slots.camera`, `slots.screen`, `slots.microphone` и `slots.screenAudio`. Значение `null` означает, что источник выключен.

### Модерация голоса

`PATCH /api/v1/workspaces/{workspaceId}/members/{userId}/voice` принимает одно
или оба булевых поля `serverMuted` и `serverDeafened`. `GET` по этому пути
доступен самому участнику или уполномоченному модератору. Оба метода возвращают
`workspaceId`, `userId`, оба флага и числовой `revision` участника в workspace.
Список голосового канала, результат входа и текущая сессия включают те же флаги
и ревизию. Событие `voice.moderation_updated` приходит самому участнику и
пользователям, видящим голосовой канал с активным подключением участника.
В режиме mesh вход с действующим ограничением возвращает 403 с кодом
`voice_mesh_restricted`.

`POST /api/v1/channels/{channelId}/voice/disconnect` принимает `userId`,
`sessionId` и `membershipId` из строки участника. Ответ 204 подтверждает
отключение именно этого поколения. Ответ 409 означает, что оно уже завершилось
или участник успел перейти в другой канал. Контракт применяется и к строке
музыкального бота. Для человека остальные сессии сохраняются.

## Музыкальный бот в голосовом канале

Пауза и смена записи сохраняют поколение музыкального участника.
Когда последнее человеческое участие завершается, PostgreSQL сохраняет
очередь, позицию и срок возврата на три минуты. После срока сервер
удаляет бота и очередь и записывает одно событие `voice.left`.

`POST /api/v1/channels/{sourceId}/music/move` принимает `toChannelId` и
`membershipId` текущего музыкального участника. Требуется
`voice.move_members` и доступ к обоим активным голосовым каналам
одного воркспейса. Запрос возвращает 204 при переносе и 409, если
поколение устарело или целевой канал уже занят музыкальным ботом.
Перенос сохраняет очередь, позицию и паузу, создаёт новое поколение
бота в целевом канале и записывает `voice.left` и `voice.joined`.

## Доступность ассистента

`GET /api/v1/server/assistant/status` возвращает `enabled`, `state` и при
наличии загруженной модели её отображаемое имя `activeModel`. Для управляемой
Ollama `ready` означает готовый к запросам сервис с выгруженной моделью, а
`online` означает загруженную модель. `loading` и `unloading` соответствуют
смене резидентности, `unavailable` означает недоступность. Состояние `available`
используется для настроенного Chat Completions, где сервер не управляет
загрузкой модели. Когда ассистент выключен, ответ содержит `enabled: false`.

Фазы отдельного запроса доставляются событиями `assistant.activity` с
`workspaceId`, `channelId`, `requestId` и `phase`. Событие видно только
получателям с доступом к каналу. Состояние отдельного запроса передаётся в
реальном времени без записи в журнал. Сам ответ приходит как `message.created`
и сохраняется как `bot_assistant`. [Схема событий](../../libs/contracts/realtime/events.json).

## Other Endpoints

Эти эндпоинты не входят в `core-api`:

- `realtime` (порт `8090`): `GET /ws` - WebSocket, обязательный одноразовый `ticket` (из `POST /api/v1/realtime/ticket`) и необязательный `cursor` для replay; `GET /healthz`; служебные `GET /api/v1/signaling/health`, `GET /api/v1/presence/stats`.
- `sfu` (порт `8095`): `GET /sfu/ws` - WebSocket-сигналинг SFU, обязательный одноразовый `ticket` (из `POST /api/v1/channels/{id}/voice/sfu-ticket`); `GET /healthz`. Канал и пользователь берутся из тикета. `access_token` в URL больше не принимается обоими сервисами.

В single-node Caddy направляет `/ws*` в `realtime`, `/sfu/ws*` в `sfu`, а `/api/*`, `/healthz`, `/readyz` в `core-api`. Поэтому служебные `/api/v1/signaling/health` и `/api/v1/presence/stats` через прокси недоступны. См. `deploy/single-node/Caddyfile`.

## Окна истории сообщений

`GET /api/v1/channels/{id}/messages` возвращает `items` от новых к старым и курсоры `nextCursor` (самое старое сообщение) и `afterCursor` (самое новое). Порядок стабилен по паре `created_at, id`, включая сообщения с одинаковым временем.

- Без курсора: последние `limit` сообщений (по умолчанию 50, максимум 100).
- `before=<createdAt>|<id>`: предыдущая страница. Старый формат с одним временем сохраняется для совместимости.
- `after=<createdAt>|<id>`: ближайшая следующая страница. Допустим также UUID сообщения или время.
- `around=<message UUID>`: окно вокруг указанного сообщения, включая его. Удалённый якорь, сообщение из другого канала или отсутствие доступа дают `404`.

За один запрос разрешён только один из `before`, `after`, `around`. Значения нужно URL-кодировать. Клиент держит полную загруженную историю в памяти и отображает максимум 200 сообщений; переход по поиску, закрепу или ответу загружает отсутствующее окно через `around`.
