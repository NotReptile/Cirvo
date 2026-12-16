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
| Каналы | `channel`, `category` | `/workspaces/{id}/channels`, `/channels/{id}` (+ `/members`, `/permissions`, `/user-permissions`, `/forum/posts`, `/messages/{messageId}/thread`, `/threads/{threadId}`), `/workspaces/{id}/categories`, `/categories/{id}` (+ `/permissions`) |
| Сообщения | `message` | `GET\|POST /channels/{id}/messages`, `PATCH\|DELETE /messages/{id}`, реакции, закрепы, `/channels/{id}/read`, `/workspaces/{id}/unread`, `/workspaces/{id}/search` |
| Вложения и медиа | `attachment` | `POST /uploads`, `GET /media/{mediaId}`, `GET /media/{mediaId}/thumb` |
| Личные сообщения | `dm` | `GET\|POST /dm`, `GET /dm/unread` |
| Друзья | `friend` | `/friends`, `/friends/requests`, `/friends/{userId}/accept\|block`, `/users/{userId}/note` |
| Уведомления | `notification` | `/notifications`, `/notifications/count`, `/notifications/read`, `/users/me/notification-prefs`, `/channels/{id}/notification-pref`, `PUT /channels/{id}/mute`, `/workspaces/{id}/notification-pref` |
| Звонки | `call` | `POST /calls`, `POST /calls/{callId}/end`, `GET /calls/{callId}`, `GET /channels/{id}/calls` |
| Voice-каналы | `voice` | `POST /channels/{id}/voice/join\|leave\|move\|disconnect`, `GET /channels/{id}/voice/participants`, `PUT /channels/{id}/voice/audio`, `GET\|DELETE /voice/session`, `GET\|PATCH /workspaces/{id}/members/{userId}/voice` |
| Музыка | `music` | `GET /music/config`, `GET\|PUT\|PATCH\|DELETE /channels/{id}/music`, `POST /channels/{id}/music/move`, `DELETE /channels/{id}/music/library/{trackId}` |
| Realtime и медиа | `wsticket`, `ice` | `POST /realtime/ticket`, `POST /channels/{id}/voice/sfu-ticket`, `GET /media/config`, `GET /ice-servers` (алиас) |
| Audit | `audit` | `GET /workspaces/{id}/audit`, `GET /workspaces/{id}/audit/export` |
| Server admin (root) | `server` | `/server/settings`, `/server/users`, `/server/users/{userId}/ban\|unban`, `/server/metrics`, `POST /server/retention/run` |
| Текстовый ассистент | `server` | `GET /server/assistant/status` для авторизованных участников. Только владелец: `GET /server/assistant/models`, `POST /server/assistant/load\|unload`, `GET\|PUT /server/bots` |

Пути в таблице даны без префикса `/api/v1` (кроме `/healthz` и `/readyz`).

## Временное отключение уведомлений

`PUT /api/v1/channels/{id}/mute` принимает `{"minutes":15}`. Допустимы
`15`, `60`, `180`, `480`, `1440` или `0` до ручного включения. Ответ
содержит `until` (время окончания в RFC 3339 либо `null` для бессрочного
отключения) и `level` (сохранённый уровень канала, пустая строка для
наследования от сервера). Повторный запрос сдвигает срок от текущего
времени, сохраняя первоначальный уровень.

`GET /api/v1/users/me/notification-prefs` возвращает активные отключения
в `mutes` по идентификатору канала. Для совместимости с прежними клиентами
на время отключения `channels[id]` содержит `none`. Когда срок истёк,
применяется сохранённый уровень. Для досрочного включения передайте этот
уровень в `PUT /api/v1/channels/{id}/notification-pref` полем `level`.
Выбор другого уровня тоже завершает паузу.

## Статус присутствия

`GET /api/v1/users/me` и профиль пользователя в ответе `POST /api/v1/auth/login` возвращают `presenceMode`, `autoIdle` и `updatedAt`. Значение `autoIdle: true` отличает автоматический режим `idle` от выбора пользователя и сохраняется между сеансами. Публичный профиль не раскрывает `autoIdle`.

Автоматический `PUT /api/v1/users/me/status` передаёт `expectedMode` и `expectedUpdatedAt`. Если ожидаемая версия устарела, сервер возвращает текущий профиль без изменений. Клиент использует новую версию при следующей проверке активности.

## Личная карточка звонка

Фон участника хранится в публичном профиле и виден собеседникам в каналах и личных звонках. `PUT /api/v1/users/me` принимает поле `callCard`. Если поле пропущено, оформление остаётся прежним.

| Значение `callCard` | Фон |
| --- | --- |
| `glass` или пустая строка | Прозрачная карточка по умолчанию |
| `profile` | Цвета профиля |
| `banner` | Текущий баннер профиля |
| `#rrggbb,#rrggbb` | Своя пара цветов |
| `horizon`, `singularity`, `depth`, `sakura`, `storm`, `cyberpunk`, `obsidian`, `emerald`, `cassette`, `moonlight` | Готовое оформление |
| `custom` | Изображение из поля `callCardMediaId` в том же запросе |

Для собственного фона загрузите файл через `POST /api/v1/uploads`, затем отправьте `{"callCard":"custom","callCardMediaId":"<UUID>"}`. Поддерживаются JPEG, PNG, GIF, WebP, APNG и AVIF. Сервер проверяет принадлежность загрузки и тип файла. Недопустимый режим или сочетание полей даёт HTTP 400, недоступное изображение — HTTP 404. При ошибке остальные поля профиля из этого запроса сохраняют прежние значения.

Пока изображение привязано, его могут получить авторизованные пользователи по `GET /api/v1/media/{id}`, как и баннер. При выборе другого фона привязка снимается. Доступ через другие привязки и у владельца загрузки сохраняется.

Карточка приходит в профиле, списках участников и собеседников, а изменения — в `user.updated`. При сбросе событие содержит `callCard: "glass"` и `callCardMediaId: ""`. В HTTP-ответах пустое поле изображения может отсутствовать.

## Сессия голосового канала

`POST /api/v1/channels/{channelId}/voice/join` принимает необязательный UUID `leaseOwner`, который клиент создаёт на время жизни своего экземпляра. Ответ на присоединение и `GET /api/v1/voice/session` возвращают `leaseOwner` только для своей авторизованной сессии. Публичный список участников и события присутствия в голосе содержат `membershipId` поколения, но не `leaseOwner`. При переносе меняется поколение, а `leaseOwner` сохраняется.

`DELETE /api/v1/voice/session?membershipId=…` удаляет только указанное поколение своей авторизованной сессии. Запрос без поколения оставлен для строк старых клиентов, которые не указывали `leaseOwner`.

Mesh-клиент передаёт `voiceMembershipId` и `voiceLeaseOwner` в payload штатного события `ping`, пока состоит в канале. Сервер обновляет аренду только при совпадении обоих UUID с действующей авторизованной сессией. Если поколение сменилось, клиент получает приватное событие `voice.session_changed` с `sessionId` и сверяется с `GET /api/v1/voice/session`. В режиме SFU аренду продлевает подтверждённое через ping/pong сигнальное соединение с SFU.

Камера, экран, микрофон и звук экрана публикуются отдельными треками. Mesh передаёт их идентификаторы в `voice.state` как `camera_track_id`, `screen_video_track_id`, `microphone_track_id` и `screen_audio_track_id`. Соответствующие поля `camera_mid`, `screen_video_mid`, `microphone_mid` и `screen_audio_mid` указывают секции SDP, когда браузер присваивает входящему треку свой идентификатор. В SFU клиент включает снимок `slots` в `pub.offer`, а сервер отдаёт `track.slots` подписчикам, включая вошедших позже. `track.slots` содержит `sessionId`, `membershipId`, `revision` и поля `slots.camera`, `slots.screen`, `slots.microphone` и `slots.screenAudio`. Значение `null` означает, что источник выключен.

В голосовых каналах клиент по умолчанию выбирает демонстрации вручную.
В SFU параметр `screens=manual` отключает начальную подписку на экраны.
Клиент отправляет `sub.screens` с полным набором `{all, sessionIds}` и получает
`sub.screens.applied`. В mesh поле `state.watch_screen` события `voice.state`
относится к показу экрана адресата. См. [подписки и совместимость](../architecture/realtime-and-calls.md#выбор-демонстраций).

### Личные переключатели звука

`PUT /api/v1/channels/{channelId}/voice/audio` принимает UUID `membershipId` и
`leaseOwner` своего текущего участия, булевы `selfMuted` и `selfDeafened` и целое
`audioRevision` от 1 до 9007199254740991. Все пять полей обязательны.
Внутри одного участия применяется только более высокая ревизия. Успешный
запрос, повтор или запоздалое обновление возвращает 204. Ошибки формата дают
400, отсутствие доступа к каналу — 404, смена или истечение участия — 409.

Флаги и ревизия входят в строку участника при входе, в `GET /api/v1/voice/session`,
`GET /api/v1/channels/{channelId}/voice/participants` и `voice.joined`. При смене
канала тем же клиентом активное участие передаёт флаги новому поколению.
Счётчик нового поколения начинается с нуля. Когда флаги меняются, событие
`voice.audio_updated` содержит в `payload` только `membershipId`, `selfMuted`,
`selfDeafened` и `audioRevision`. Канал и воркспейс указаны в оболочке события.
Когда `audioRevision` отсутствует в ответе сервера, клиент пропускает PUT.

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

`GET /api/v1/music/config` после авторизации возвращает `enabled`,
`musicBotName`, `musicBotBanner`, `musicAutoSave`, `musicShowUploader`
и `musicCacheAvailable`. Для своих изображений в ответе также есть
`musicBotAvatarMediaId` и `musicBotBannerMediaId`.
Параметры подключения доступны только владельцу через `GET /api/v1/server/bots`.
В `PUT /api/v1/server/bots` пропуск имени, баннера и новых флагов сохраняет
их значения. Миграция `000070` добавляет `music_bot_banner`. Допустимы
`vinyl` (по умолчанию), `orbit`, `spectrum` и `wave`. Неизвестное значение
баннера возвращает 400. Смена баннера сохраняет очередь и воспроизведение.
Пустое имя восстанавливает Lyra. Доступность кеша определяет сервер.

Миграция `000072` сохраняет прежние идентификаторы пресетов Lyra.
`vinyl` открывает «Обсерваторию», `orbit` — «Закатные облака»,
`spectrum` — «Созвездие», `wave` — «Солнечный ветер».
`GET /api/v1/server/assistant/status` передаёт `assistantBanner`
(`valley` или `aurora`) и, если они назначены, `assistantAvatarMediaId`
и `assistantBannerMediaId`.

Владелец передаёт эти поля в `PUT /api/v1/server/bots`. Для своего
изображения используйте ID файла из `POST /api/v1/uploads`. Доступны
PNG, JPEG, GIF, WebP и AVIF, загруженные владельцем. URL и чужие загрузки
отклоняются. Своя картинка заменяет встроенный баннер без наложения
эффектов. Пропущенное поле сохраняет прежнее значение, пустая строка
в поле ID снимает только выбранную картинку. Пока файл назначен, он доступен
авторизованным участникам и защищён от автоматической очистки.

`GET /api/v1/channels/{id}/music` доступен подключённому участнику канала.
Он возвращает очередь, текущее воспроизведение и флаги медиатеки.
Для подключённого кеша возвращаются `libraryRevision` и необязательный
список `downloads`. Это записи данного канала со статусом `pending` или
`error`. После изменения ревизии запросите `?query=&library=all` для
получения полного каталога. Параметр `?query=текст` сохраняет ограничение
в 40 результатов. В списке могут присутствовать `artist` и `addedAt`.
При включённом показе автора `addedBy` содержит `displayName` и `id`,
пригодный только для фильтрации в медиатеке.

При перемотке отправьте `PATCH /api/v1/channels/{id}/music` с
`{"action":"seek","positionMs":15000,"entryId":"<UUID>"}`. Используйте
`playing.entryId` текущего воспроизведения. Каждая успешная перемотка
возвращает 200 и новый `{"entryId":"<UUID>"}` для следующей команды.
Если воспроизведение уже сменилось, сервер возвращает 409 без изменений.
Обновите состояние через GET и отмените отложенные перемотки, даже если
в очереди дважды стоит одна песня. Для совместимости запрос без `entryId`
возвращает 204 и применяется к текущему треку без этой проверки.

`DELETE /api/v1/channels/{id}/music/library/{trackId}` доступен владельцу
установки для записей с `canDelete=true`. Идентификатор берётся из
локального списка. Успех возвращает 204, отсутствие прав — 403,
отсутствие управляемой записи — 404, занятая запись — 409,
недоступность хранилища — 503. Изменение фиксируется в журнале аудита.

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

## Треды текстовых сообщений

`POST /api/v1/channels/{channelId}/messages/{messageId}/thread` принимает `{}` или `{"title":"Обсуждение"}`. Первый запрос возвращает `201`, повторный — `200` с существующим тредом. В объекте канала `kind: "thread"` поле `parentChannelId` указывает текстовый канал, `rootMessageId` — исходное сообщение, `threadCreatorId` — создателя треда, если он известен. Открытие уже существующей ветки сохраняет её автора.

`DELETE /api/v1/channels/{channelId}/threads/{threadId}` принимает ID родительского текстового канала и ID самого треда. Тело запроса не требуется. После проверки [прав](permissions.md#удаление-треда-сообщения) сервер удаляет ветку со всеми ответами, их закреплениями, реакциями и связями с файлами. Исходное сообщение, его закрепление, другие ветки и файлы, используемые другими сообщениями, сохраняются.

При успехе сервер возвращает `204`. Если в доступном канале такой ветки уже нет, повторный запрос возвращает `204` без изменений. После создания новой ветки на том же сообщении её ID будет другим. Некорректные ID дают `400`, недостаточно прав на удаление — `403`, невидимый тред или недоступный текстовый родитель — `404`. Сервер отклоняет каскадное удаление вложенных каналов с `409`.

Событие `channel.deleted` записывается вместе с удалением. Внешний `channelId` указывает родительский канал, чтобы при доставке и повторном подключении проверять его текущую видимость. В `payload` передаются `channelId` удалённого треда, `parentChannelId`, `workspaceId` и при наличии `rootMessageId`. Удаление отражается в аудите как `thread.deleted`. Клиент сверяет ID треда при обновлении счётчика ответов и возвращает читателей открытой ветки в родительский канал.

## Окна истории сообщений

`GET /api/v1/channels/{id}/messages` возвращает `items` от новых к старым и курсоры `nextCursor` (самое старое сообщение) и `afterCursor` (самое новое). Порядок стабилен по паре `created_at, id`, включая сообщения с одинаковым временем.

- Без курсора: последние `limit` сообщений (по умолчанию 50, максимум 100).
- `before=<createdAt>|<id>`: предыдущая страница. Старый формат с одним временем сохраняется для совместимости.
- `after=<createdAt>|<id>`: ближайшая следующая страница. Допустим также UUID сообщения или время.
- `around=<message UUID>`: окно вокруг указанного сообщения, включая его. Удалённый якорь, сообщение из другого канала или отсутствие доступа дают `404`.

За один запрос разрешён только один из `before`, `after`, `around`. Значения нужно URL-кодировать. Клиент держит полную загруженную историю в памяти и отображает максимум 200 сообщений; переход по поиску, закрепу или ответу загружает отсутствующее окно через `around`.
