# Cirvo

Чат, голос и демонстрация экрана на своём сервере для друзей и небольших сообществ.

[English](README.md)

[![smoke](https://github.com/NotReptile/Cirvo/actions/workflows/smoke.yml/badge.svg)](https://github.com/NotReptile/Cirvo/actions/workflows/smoke.yml)
[![desktop-check](https://github.com/NotReptile/Cirvo/actions/workflows/desktop-check.yml/badge.svg)](https://github.com/NotReptile/Cirvo/actions/workflows/desktop-check.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Установите сервер Cirvo на Linux через Docker и подключитесь в приложении для Windows. На одном сервере может быть несколько рабочих пространств со своими каналами, участниками и ролями.

Проект на раннем этапе развития. Выпущенные версии и изменения в работе перечислены в [журнале изменений](CHANGELOG.md).

![Чат Cirvo на фоне горного озера в теме «Призма»](docs/images/prism-chat.png)

В демонстрационном пространстве выбрана «Призма» с личным фоном. Непрозрачность панелей — 25%, размытие — 0 пикселей. При первом запуске выбрана тема «Затмение».

<details>
<summary>Другие снимки демо</summary>

![Ответ ассистента с заголовком, списком и блоком кода](docs/images/prism-assistant.png)

![Редактор профиля вымышленного участника в теме «Призма»](docs/images/prism-profile.png)

</details>

## Возможности

- **Общение.** Текстовые каналы, треды и форумы. Файлы, реакции, поиск, закрепы и превью ссылок. Личные сообщения, друзья и уведомления.
- **Голос и видео.** Голосовые каналы, звонки, демонстрация экрана и шумоподавление. SFU для групповых разговоров и coturn для ретрансляции можно запустить на своей инфраструктуре.
- **Управление сервером.** Роли и права доступа к каналам, приглашения со сроком действия, журнал аудита, ограничения на вложения и хранилище, создание учётных записей с временным паролем.
- **Клиент Windows.** Профили, статусы, горячие клавиши и подписанные обновления, которые размещает оператор сервера.

В сборке в разработке появились темы с локальными изображениями и видео для фона, наборы оформления профиля, вставка вложений из буфера обмена и блоки кода со сворачиванием, копированием и скачиванием. Владелец может включить двух ботов. Ассистент отвечает на `@assistant:` в текстовом канале. Музыкальный бот играет общую очередь из настроенной медиатеки. Подробнее об этом в [руководстве по клиенту Windows](docs/runbooks/windows-client.md) и [настройке ботов](docs/runbooks/single-node.md#боты).

## Хранение данных и приватность

Сообщения, файлы и учётные записи хранятся на вашем сервере. Доступ регулируют роли и разрешения каналов, поэтому сервер и его оператор входят в контур доверия. При настроенном HTTPS соединения с API и WebSocket защищены при передаче. Клиент хранит данные сессий в диспетчере учётных данных Windows, а файлы фона остаются на устройстве.

Владелец решает, включать ли ассистента и где он будет обрабатывать запросы. Cirvo обрабатывает каждое обращение отдельно. Настроенный провайдер получает текст после `@assistant:` и постоянную системную инструкцию. Ответ сохраняется в том же канале. Переписка, прежние ответы и вложения остаются на сервере. Если выбран внешний провайдер, на текст вопроса распространяются его правила обработки данных. Подключённые внешние музыкальные каталоги получают поисковые запросы. Подробности в [модели безопасности](docs/security/overview.md) и [настройке ботов](docs/runbooks/single-node.md#боты).

## Архитектура

| Компонент | Описание | Порт |
| --- | --- | --- |
| `apps/desktop` | Клиент: TypeScript, Vite, Tauri 2 | dev-сервер 1420 |
| `services/core-api` | Go HTTP API | 8080 |
| `services/realtime` | Go WebSocket: presence, signaling, журнал событий | 8090 |
| `services/sfu` | Go SFU (pion) для группового голоса и видео | 8095, медиа по UDP 50000 |
| `services/worker` | Go фоновые задачи: превью, ретеншн, уведомления | - |

В стеке используются PostgreSQL для основных данных, Redis для событий и MinIO для файлов. Caddy обслуживает HTTPS и перенаправляет HTTP и WebSocket к сервисам. Медиатрафик обрабатывают SFU и coturn. Подробнее в [описании голосовых соединений](docs/architecture/realtime-and-calls.md).

## Быстрый старт

### Поднять свой сервер

Для новой установки нужен Linux с Docker и Compose. Выполняйте команды из корня репозитория.

```bash
cp deploy/.env.example deploy/.env
# отредактируйте deploy/.env: секреты, домен, CORS, публичный IP для SFU, TURN

docker compose -f deploy/single-node/docker-compose.yml --env-file deploy/.env run --rm migrate
docker compose -f deploy/single-node/docker-compose.yml --env-file deploy/.env up -d --build
```

Задайте `POSTGRES_PASSWORD`, `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`, `CIRVO_JWT_SECRET` (от 32 байт) и `ICE_TURN_SHARED_SECRET`. Учётные данные первого администратора задаются в `CIRVO_BOOTSTRAP_*`. Настройте `CIRVO_DOMAIN`, `CIRVO_TLS_EMAIL`, `CIRVO_SFU_PUBLIC_IP` и `ICE_TURN_URLS` для вашей сети. В явный список `CIRVO_CORS_ORIGINS` для клиента Windows включите `tauri://localhost,http://tauri.localhost,https://tauri.localhost`. Все параметры перечислены в [шаблоне окружения](deploy/.env.example).

Порты, которые нужно открыть: `80/tcp`, `443/tcp`, `3478/tcp+udp`, `49160-49200/udp` и `50000/udp`.

Настройка, проверка и обновление сервера описаны в [руководстве по развёртыванию](docs/runbooks/single-node.md).

### Разработка локально

Для локальной разработки нужны Docker, Go 1.26+ и Node.js 20.19+ или 22.12+. В CI используется Node 22. Для сборки приложения Windows также нужны стабильная версия Rust и MSVC Build Tools.

```bash
cp deploy/.env.example deploy/.env
# для локального режима задайте CIRVO_SFU_URL= (пусто) и экспортируйте переменные из deploy/.env в оболочку

docker compose --env-file deploy/.env -f deploy/local/docker-compose.yml up -d postgres redis minio
docker compose --env-file deploy/.env -f deploy/local/docker-compose.yml run --rm migrate

# каждая команда в своём терминале, с экспортированным окружением
go run github.com/NotReptile/Cirvo/services/core-api/cmd/core-api
go run github.com/NotReptile/Cirvo/services/realtime/cmd/realtime
go run github.com/NotReptile/Cirvo/services/worker/cmd/worker

# клиент
npm ci
npm run dev:desktop      # dev-сервер Vite на http://127.0.0.1:1420
```

Загрузка переменных и проверка доставки сообщений описаны в [руководстве по локальной разработке](docs/runbooks/local-development.md).

## Десктоп-клиент

На 64-битной Windows 10 или 11 установите `Cirvo_<версия>_x64-setup.exe` из [GitHub Releases](https://github.com/NotReptile/Cirvo/releases) и введите адрес сервера, например `chat.example.com`. SmartScreen может показать предупреждение об издателе. Проверка установщика, сертификаты и подписанные обновления описаны в [руководстве по клиенту Windows](docs/runbooks/windows-client.md).

### Сборка клиента Windows

Выполните из корня репозитория.

```bash
npm ci
npm run build:desktop                           # web-бандл
npm --workspace apps/desktop run tauri build    # exe для Windows; нужны Rust и ключ подписи
```

## Структура репозитория

| Путь | Что |
| --- | --- |
| `apps/desktop` | Десктоп-клиент (TypeScript, Vite, Tauri 2; `src-tauri` — Rust-оболочка) |
| `services/core-api` | HTTP API; модули в `internal/modules/*` |
| `services/realtime` | WebSocket-сервис |
| `services/sfu` | SFU для группового голоса и видео |
| `services/worker` | Фоновые задачи |
| `libs/shared-go` | Общие Go-пакеты (config, jwtauth, ratelimit, retention, wsticket, ...) |
| `libs/shared-ts`, `libs/contracts` | Общие TS-типы и контракты |
| `db/migrations` | Нумерованные миграции golang-migrate (`up` и `down`) |
| `deploy/` | `local/` (разработка) и `single-node/` (продакшн) |
| `docs/` | Документация |

## Документация

Все руководства собраны в [оглавлении документации](docs/README.md).

## Участие в разработке

1. Сделайте форк и создайте ветку от `main`.
2. Внесите изменения в стиле окружающего кода (см. `.editorconfig`).
3. Перед PR прогоните:

   ```bash
   npm ci
   npm run check:desktop
   npm --workspace apps/desktop test
   go build ./libs/shared-go/... ./services/core-api/... ./services/realtime/... ./services/sfu/... ./services/worker/...
   go test -race ./libs/shared-go/... ./services/core-api/... ./services/realtime/... ./services/sfu/...
   ```

4. Откройте pull request в `main`.

### Правила репозитория

- Пишите сообщения коммитов на русском в стиле Conventional Commits (`feat(scope): ...`, `fix(scope): ...`).
- Новое право = новая константа `permission.Action` и запись в матрице. Никаких `if role == "..."` в обработчиках.
- Миграции БД: только новый файл со следующим номером и парой `up`/`down`. Старые миграции не редактировать.
- Не коммитьте секреты (`deploy/.env`, токены, ключи, пароли).

## Безопасность

О найденных уязвимостях сообщайте приватно. См. [SECURITY.md](SECURITY.md).

## Лицензия

[MIT](LICENSE) (c) 2026 NotReptile
