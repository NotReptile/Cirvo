# Cirvo

Self-hosted chat, voice and screen sharing for friends and small communities.

English | [Русский](#cirvo-на-русском)

[![smoke](https://github.com/NotReptile/Cirvo/actions/workflows/smoke.yml/badge.svg)](https://github.com/NotReptile/Cirvo/actions/workflows/smoke.yml)
[![desktop-check](https://github.com/NotReptile/Cirvo/actions/workflows/desktop-check.yml/badge.svg)](https://github.com/NotReptile/Cirvo/actions/workflows/desktop-check.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Host Cirvo on Linux with Docker. Join from Windows, share a screen or start a listening session in a voice channel. One server can host multiple workspaces with separate channels, members and roles.

**[Download the stable client](https://github.com/NotReptile/Cirvo/releases/latest)** · [Try 0.8.0-alpha.7](https://github.com/NotReptile/Cirvo/releases/tag/v0.8.0-alpha.7) · [Host a server](docs/runbooks/single-node.en.md) · [Changelog](CHANGELOG.md#changelog)

## Inside the 0.8 preview

The screenshots show the Windows interface with a fictional community, Sunset Radio. New installations start with the Horizon theme. Updates keep your current look.

![A conversation in Sunset Radio with reactions, shared artwork and a voice channel](docs/images/chat-en.webp)

| Choose which screens to watch | Listen together in a shared queue |
| --- | --- |
| [![A shared screen above personal call cards](docs/images/stream-en.webp)](docs/images/stream-en.webp) | [![The floating player with a music library and a five-track queue](docs/images/music-en.webp)](docs/images/music-en.webp) |

<details>
<summary>Explore call cards, profiles, themes and server settings</summary>

| Voice channel | Profile preview |
| --- | --- |
| [![Members with custom backgrounds and a music bot in a voice channel](docs/images/voice-en.webp)](docs/images/voice-en.webp) | [![Editing a profile with a live preview and style collection](docs/images/profile-en.webp)](docs/images/profile-en.webp) |
| **Appearance** | **Server settings** |
| [![The light Sakura theme and wallpaper controls](docs/images/appearance-en.webp)](docs/images/appearance-en.webp) | [![Sunset Radio settings with tabs for roles, members and invites](docs/images/admin-en.webp)](docs/images/admin-en.webp) |

</details>

To try the preview on an existing server, back up your data and follow the [0.8 upgrade guide](docs/runbooks/single-node.en.md#upgrade-to-08). The new server needs database migrations through `000070`.

## Features

- **Chat and communities.** Text and forum channels, threads, files, reactions, search, pins and link previews. Direct messages, friend lists and notifications.
- **Voice and video.** Voice channels, calls, screen sharing and noise suppression. You can host the SFU and coturn for group media and TURN relaying on your own infrastructure.
- **Server administration.** Channel access, roles, expiring invitations, an audit log, attachment limits, storage quotas and administrator-created accounts with temporary passwords.
- **Windows desktop.** Profiles, presence, keyboard shortcuts and signed application updates provided by the server operator.

You can use an image or video as your background, customize your profile, paste attachments into chat, and fold, copy or save code blocks. The owner can enable two bots. Mention `@assistant:` in a text channel to ask the assistant a question. In a voice channel, open **Music** to search the library and any online catalogs enabled by the owner. See the [Windows client guide](docs/runbooks/windows-client.en.md) and [bot setup](docs/runbooks/single-node.en.md#bots).

## Privacy and hosting

Your server stores messages, files and accounts and enforces access through workspace roles and channel permissions. A configured HTTPS deployment protects API and WebSocket traffic in transit. The server and its operator remain part of the trust model. The Windows client stores session credentials in Windows Credential Manager, and local wallpaper files stay on the device.

The server owner chooses whether to enable the assistant and where inference runs. Cirvo handles each request separately. It sends the text after `@assistant:` and a fixed system prompt to the configured provider, then stores the reply in the same channel. Channel history, earlier answers and attachments stay on the server. An external provider handles the question under its own data policy. Optional external music catalogs receive search queries. See the [security model](docs/security/overview.en.md) and [bot setup](docs/runbooks/single-node.en.md#bots).

## Architecture

| Component | Description | Port |
| --- | --- | --- |
| `apps/desktop` | Client: TypeScript, Vite, Tauri 2 | dev server 1420 |
| `services/core-api` | Go HTTP API | 8080 |
| `services/realtime` | Go WebSocket: presence, signaling, event journal | 8090 |
| `services/sfu` | Go SFU (pion) for group voice and video | 8095, media on UDP 50000 |
| `services/worker` | Go background jobs: previews, retention, notifications | - |

The Compose stack uses PostgreSQL for application data, Redis for events and MinIO for files. Caddy serves HTTPS and proxies HTTP and WebSocket traffic. The SFU and coturn handle media traffic. See the [media path](docs/architecture/realtime-and-calls.en.md).

## Quick start

### Run your own server

For a new installation, use a Linux host with Docker and Compose. Run these commands from the repository root.

```bash
cp deploy/.env.example deploy/.env
# edit deploy/.env: secrets, domain, CORS origins, SFU public IP, TURN

docker compose -f deploy/single-node/docker-compose.yml --env-file deploy/.env run --rm migrate
docker compose -f deploy/single-node/docker-compose.yml --env-file deploy/.env up -d --build
```

Set `POSTGRES_PASSWORD`, `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`, `CIRVO_JWT_SECRET` (at least 32 bytes) and `ICE_TURN_SHARED_SECRET`. Provide the first administrator's credentials in `CIRVO_BOOTSTRAP_*`. Configure `CIRVO_DOMAIN`, `CIRVO_TLS_EMAIL`, `CIRVO_SFU_PUBLIC_IP` and `ICE_TURN_URLS` for your network. Set `CIRVO_CORS_ORIGINS` to an explicit list that includes `tauri://localhost,http://tauri.localhost,https://tauri.localhost` for Windows. See the [environment template](deploy/.env.example).

Ports to open: `80/tcp`, `443/tcp`, `3478/tcp+udp`, `49160-49200/udp` and `50000/udp`.

See the [single-node runbook](docs/runbooks/single-node.en.md) for configuration, verification and upgrades.

### Develop locally

Local development requires Docker, Go 1.26+ and Node.js 20.19+ or 22.12+. CI uses Node 22. A native Windows build also needs stable Rust and MSVC Build Tools.

```bash
cp deploy/.env.example deploy/.env
# for local mode set CIRVO_SFU_URL= (empty); export the variables from deploy/.env into your shell

docker compose --env-file deploy/.env -f deploy/local/docker-compose.yml up -d postgres redis minio
docker compose --env-file deploy/.env -f deploy/local/docker-compose.yml run --rm migrate

# each in its own terminal, with the environment exported
go run github.com/NotReptile/Cirvo/services/core-api/cmd/core-api
go run github.com/NotReptile/Cirvo/services/realtime/cmd/realtime
go run github.com/NotReptile/Cirvo/services/worker/cmd/worker

# client
npm ci
npm run dev:desktop      # Vite dev server on http://127.0.0.1:1420
```

The [local development runbook](docs/runbooks/local-development.en.md) explains how to load the environment and test message delivery.

## Desktop client

On Windows 10 or 11 (x64), open the [stable release](https://github.com/NotReptile/Cirvo/releases/latest) or the [0.8 preview](https://github.com/NotReptile/Cirvo/releases/tag/v0.8.0-alpha.7). Download and run the file ending in `x64-setup.exe` under **Assets**. Enter your server address, for example `chat.example.com`. SmartScreen may show a publisher warning. See the [installation guide](docs/runbooks/windows-client.en.md) for installer verification, certificates and signed updates.

### Build the Windows client

Run the following from the repository root.

```bash
npm ci
npm run build:desktop                           # web bundle
npm --workspace apps/desktop run tauri build -- --bundles nsis  # Windows installer, requires Rust and an updater signing key
```

## Repository layout

| Path | Contents |
| --- | --- |
| `apps/desktop` | Desktop client (TypeScript, Vite, Tauri 2; `src-tauri` is the Rust shell) |
| `services/core-api` | HTTP API; modules in `internal/modules/*` |
| `services/realtime` | WebSocket service |
| `services/sfu` | SFU for group voice and video |
| `services/worker` | Background jobs |
| `libs/shared-go` | Shared Go packages (config, jwtauth, ratelimit, retention, wsticket, ...) |
| `libs/shared-ts`, `libs/contracts` | Shared TypeScript types and contracts |
| `db/migrations` | Numbered golang-migrate migrations (`up` and `down`) |
| `deploy/` | `local/` (development) and `single-node/` (production) |
| `docs/` | Documentation |

## Documentation

Start at the [documentation index](docs/README.en.md). Links to guides available only in Russian are marked.

## Contributing

1. Fork the repository and create a branch from `main`.
2. Make your change. Keep new code consistent with the surrounding style (see `.editorconfig`).
3. Before opening a pull request, run:

   ```bash
   npm ci
   npm run check:desktop
   npm --workspace apps/desktop test
   go build ./libs/shared-go/... ./services/core-api/... ./services/realtime/... ./services/sfu/... ./services/worker/...
   go test -race ./libs/shared-go/... ./services/core-api/... ./services/realtime/... ./services/sfu/...
   ```

4. Open a pull request against `main`.

### Repository rules

- Write commit messages in Russian using Conventional Commits (`feat(scope): ...`, `fix(scope): ...`).
- A new permission is a new `permission.Action` constant plus an entry in the permission matrix. No `if role == "..."` checks in handlers.
- Database migrations are added only as a new file with the next number and an `up`/`down` pair. Do not edit old migrations.
- Never commit secrets (`deploy/.env`, tokens, keys, passwords).

## Security

Please report vulnerabilities privately. See [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) (c) 2026 NotReptile

---

# Cirvo на русском

Чат, голос и демонстрация экрана на своём сервере для друзей и небольших сообществ.

[English](#cirvo) | Русский

[![smoke](https://github.com/NotReptile/Cirvo/actions/workflows/smoke.yml/badge.svg)](https://github.com/NotReptile/Cirvo/actions/workflows/smoke.yml)
[![desktop-check](https://github.com/NotReptile/Cirvo/actions/workflows/desktop-check.yml/badge.svg)](https://github.com/NotReptile/Cirvo/actions/workflows/desktop-check.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Запустите Cirvo на Linux через Docker. Подключайтесь с Windows, показывайте экран и слушайте музыку вместе в голосовом канале. На одном сервере можно создать несколько пространств со своими каналами, участниками и ролями.

**[Скачать стабильный клиент](https://github.com/NotReptile/Cirvo/releases/latest)** · [Попробовать 0.8.0-alpha.7](https://github.com/NotReptile/Cirvo/releases/tag/v0.8.0-alpha.7) · [Установить сервер](docs/runbooks/single-node.md) · [Журнал изменений](CHANGELOG.md#история-изменений)

## Как выглядит предварительная версия 0.8

На снимках показан интерфейс для Windows на примере вымышленного сообщества Sunset Radio. При первом запуске выбрана тема «Горизонт». При обновлении сохраняется ваше оформление.

![Переписка в Sunset Radio с реакциями, обложкой плейлиста и голосовым каналом](docs/images/chat-ru.webp)

| Выбирайте, чьи экраны смотреть | Слушайте музыку вместе |
| --- | --- |
| [![Демонстрация экрана и личные карточки участников](docs/images/stream-ru.webp)](docs/images/stream-ru.webp) | [![Плавающий плеер с медиатекой и очередью из пяти треков](docs/images/music-ru.webp)](docs/images/music-ru.webp) |

<details>
<summary>Карточки звонка, профиль, темы и настройки сервера</summary>

| Голосовой канал | Предпросмотр профиля |
| --- | --- |
| [![Участники со своими фонами и музыкальный бот в голосовом канале](docs/images/voice-ru.webp)](docs/images/voice-ru.webp) | [![Редактор профиля с предпросмотром и коллекцией стилей](docs/images/profile-ru.webp)](docs/images/profile-ru.webp) |
| **Оформление** | **Настройки сервера** |
| [![Светлая тема «Сакура» и управление фоном](docs/images/appearance-ru.webp)](docs/images/appearance-ru.webp) | [![Настройки Sunset Radio с вкладками ролей, участников и приглашений](docs/images/admin-ru.webp)](docs/images/admin-ru.webp) |

</details>

Чтобы попробовать предварительную версию на действующем сервере, сделайте резервную копию и следуйте [инструкции по обновлению до 0.8](docs/runbooks/single-node.md#обновление-до-08). Для запуска сервера нужны миграции по `000070` включительно.

## Возможности

- **Общение.** Текстовые каналы, треды и форумы. Файлы, реакции, поиск, закрепы и превью ссылок. Личные сообщения, друзья и уведомления.
- **Голос и видео.** Голосовые каналы, звонки, демонстрация экрана и шумоподавление. SFU для групповых разговоров и coturn для ретрансляции можно запустить на своей инфраструктуре.
- **Управление сервером.** Роли и права доступа к каналам, приглашения со сроком действия, журнал аудита, ограничения на вложения и хранилище, создание учётных записей с временным паролем.
- **Клиент Windows.** Профили, статусы, горячие клавиши и подписанные обновления, которые размещает оператор сервера.

Можно поставить изображение или видео на фон, настроить профиль, вставить вложение из буфера обмена и свернуть, скопировать или скачать блок кода. Владелец может включить двух ботов. Для вопроса ассистенту напишите `@assistant:` в текстовом канале. Для поиска по медиатеке и подключённым внешним каталогам откройте **Музыку** в голосовом канале. Подробнее в [руководстве по клиенту Windows](docs/runbooks/windows-client.md) и [настройке ботов](docs/runbooks/single-node.md#боты).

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

На Windows 10 или 11 (x64) откройте [стабильный выпуск](https://github.com/NotReptile/Cirvo/releases/latest) или [предварительную версию 0.8](https://github.com/NotReptile/Cirvo/releases/tag/v0.8.0-alpha.7). В разделе **Assets** скачайте и запустите файл с окончанием `x64-setup.exe`. Введите адрес своего сервера, например `chat.example.com`. SmartScreen может показать предупреждение об издателе. Проверка установщика, сертификаты и подписанные обновления описаны в [руководстве по клиенту Windows](docs/runbooks/windows-client.md).

### Сборка клиента Windows

Выполните из корня репозитория.

```bash
npm ci
npm run build:desktop                           # web-бандл
npm --workspace apps/desktop run tauri build -- --bundles nsis  # установщик Windows, нужны Rust и ключ подписи обновлений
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

О найденных уязвимостях сообщайте приватно. См. [SECURITY.md](SECURITY.md#политика-безопасности).

## Лицензия

[MIT](LICENSE) (c) 2026 NotReptile
