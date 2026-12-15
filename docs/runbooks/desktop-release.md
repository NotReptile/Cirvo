# Desktop release: сборка exe и обновления

Релизный пайплайн desktop-клиента: тег `v*` → GitHub Actions собирает
Windows-установщики и кладёт их в **draft**-релиз. Ты проверяешь файлы и
нажимаешь Publish.

## Текущее состояние

| Что | Статус |
| --- | --- |
| Workflow `desktop-release.yml` | Для Windows собирает NSIS `.exe`. Стабильные теги также дают `.msi` |
| Ключ подписи обновлений | Создан. Публичная часть записана в `tauri.conf.json` → `plugins.updater.pubkey` |
| Secrets `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Добавлены в репозиторий |
| Репозиторий | **Публичный** |
| Авто-обновление у пользователей | Через `/updates/latest.json` выбранного сервера, с авторизацией Cirvo |
| Подпись exe (Authenticode) | Нет. SmartScreen покажет предупреждение |
| Опубликованные релизы | Список в GitHub Releases; собираются из проверенного тега |

### Как клиент получает обновления

Первый установщик берётся со страницы GitHub Releases. Последующие обновления клиент получает с выбранного HTTPS-сервера: `/updates/latest.json`. Манифест и файлы установщика защищены проверкой сессии
Cirvo. GitHub-токен в клиенте не нужен.

Оператор копирует подписанный NSIS-установщик и `.sig` из релиза на сервер,
затем запускает `python3 deploy/prepare-desktop-update.py --release-dir <DIR>
--output-dir <DIR> --base-url https://chat.example.com`. Скрипт создаёт
`latest.json` с URL и подписью. Для отдельного внешнего адреса подготовь второй
манифест с его HTTPS-адресом; URL установщика обязан иметь тот же origin.
Пример защищённого маршрута: `deploy/single-node/Caddyfile.updates.example`.
Сначала размести установщик, затем атомарно замени манифест.

Нативный updater использует доверие ОС и проверяет криптографическую подпись
установщика по закреплённому публичному ключу. При ошибке сети, авторизации
или подписи обновление не устанавливается. Ручная установка новой версии поверх
старой остаётся доступна.

## Ключ подписи обновлений

Ключ создан командой `npm run tauri signer generate`. Приватный ключ и пароль
лежат **вне репозитория**, на компьютере разработчика, в `%USERPROFILE%\.tauri\`
(`rucord.key`, `rucord.key.password`). Публичный ключ — `rucord.key.pub`.

> Приватный ключ потерять нельзя. Без него нельзя выпустить обновление,
> которое примут уже установленные клиенты: придётся выпускать новый ключ и
> просить всех переустановить приложение. Сделай копию в менеджер паролей.

Чтобы заменить ключ (например, при утечке):

```powershell
cd apps/desktop
npm run tauri signer generate -- -w $HOME/.tauri/rucord.key
```

Затем вписать новый публичный ключ в `tauri.conf.json`, обновить два Secrets
(`gh secret set TAURI_SIGNING_PRIVATE_KEY < $HOME/.tauri/rucord.key`) и выпустить
релиз. Клиенты со старым ключом обновление не примут.

## Выпуск релиза

1. Поднять версию в **трёх** файлах (должны совпадать, workflow проверяет это
   и падает при расхождении):
   - `apps/desktop/package.json` → `version`;
   - `apps/desktop/src-tauri/tauri.conf.json` → `version`;
   - `apps/desktop/src-tauri/Cargo.toml` → `version`.
2. Описать изменения в обеих частях журнала — [на русском](../../CHANGELOG.md#история-изменений) и [на английском](../../CHANGELOG.md#changelog).
3. Закоммитить, влить в `main`, затем поставить тег с той же версией:

   ```powershell
   $version = Read-Host "Новая версия из трёх файлов, например 0.2.1"
   git tag "v$version"
   git push origin "v$version"
   ```

4. Actions → `desktop-release` собирает Windows-установщик (около 15–25 минут).
5. В Releases появится **draft** с файлами установщиков и подписями. Манифест
   `/updates/latest.json` публикуется отдельно на сервере Cirvo; см. выше.
6. Скачать `.exe`, поставить на чистую машину, убедиться, что запускается и
   подключается к серверу (см. [windows-client.md](windows-client.md)).
7. Нажать **Publish release**.

### Предварительный выпуск

Для альфы укажи во всех трёх файлах полную версию, например `0.8.0-alpha.7`,
обнови lock-файлы и поставь тег `v0.8.0-alpha.7` на проверенном коммите в `main`.
В Actions → **desktop-release** → **Run workflow** выбери этот тег, укажи
его же в `tag` и отметь `prerelease`. Тег с суффиксом всегда создаёт черновик
предварительного выпуска. Windows получает только NSIS, который сохраняет
полную версию приложения. При сравнении версий [Windows Installer](https://learn.microsoft.com/en-us/windows/win32/msi/productversion)
учитывает только первые три числовые части.

Проверь подпись установщика и её соответствие `latest.json`. При публикации
оставь отметку **Pre-release**. Проверь, что ссылка на последний стабильный
релиз осталась прежней. В стабильный канал сервера этот манифест не копируй.
Локальная команда для Windows из `apps/desktop` — `npm run tauri build -- --bundles nsis`.

### Пробная сборка без релиза для пользователей

Сначала создай тег вида `v<версия>-test` на нужном коммите и отправь его в репозиторий.
Теги с суффиксом после `-` автоматически **не** собираются, поэтому сборка не
стартует сама. Actions → `desktop-release` → **Run workflow**. Укажи этот
существующий тег и отметь `prerelease`. Для такой проверки допустим только
дополнительный суффикс `-test` к полной версии приложения. Оставь выпуск
черновиком. Чтобы собрать ещё и macOS с Linux,
выбери `platforms = all`. macOS-сборка заметно дольше Windows-сборки.

При ручном запуске исходники берутся из указанного тега независимо от выбранной
ветки. Если поле `tag` пустое, нужно выбрать тег при запуске. Пустое поле или
несуществующий тег останавливают запуск на первом шаге с понятной ошибкой;
повторный запуск с `platforms = all` использует тот же тег, что и первоначальная
Windows-сборка.

## Как получить установщик

Скачать `.exe` со страницы Releases репозитория. Проверка целостности: `Get-FileHash Cirvo_<версия>_x64-setup.exe`, сравнить с SHA-256 из описания релиза. Либо передать файл напрямую.

## Установка на Windows

- Установщик `perMachine`: нужны права администратора.
- Неподписанный установщик может вызвать предупреждение SmartScreen о неизвестном издателе.
  Подпись Authenticode показывает проверенного издателя и помогает накапливать репутацию;
  даже платный OV/EV-сертификат не гарантирует отсутствия предупреждения на первых скачиваниях.
- Нужен WebView2 Runtime. В Windows 11 он есть, в Windows 10 установщик докачает его сам.

## Локальная сборка

При сборке на личном компьютере Rust может включить в приложение абсолютный
путь к исходникам зависимостей. Чтобы скрыть имя пользователя и расположение
репозитория, из корня проекта перед сборкой добавьте к флагам Cargo два параметра.

```powershell
$profileDir = [Environment]::GetFolderPath('UserProfile')
$repoDir = (Get-Location).Path
$pathFlags = @("--remap-path-prefix=$profileDir=build-user", "--remap-path-prefix=$repoDir=source")
$env:CARGO_ENCODED_RUSTFLAGS = (@($env:CARGO_ENCODED_RUSTFLAGS) + $pathFlags | Where-Object { $_ }) -join [char]31
```

Для распространяемой сборки используйте чистый `CARGO_TARGET_DIR`. Упаковщик
MSI может включить оставшиеся в `target/release` DLL от предыдущего продукта.

Требования: Rust stable, MSVC Build Tools, Node.js 20.19+ (или 22.12+).
`createUpdaterArtifacts: true` требует приватный ключ и при локальном
`npm run tauri build`:

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $HOME/.tauri/rucord.key -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = Get-Content $HOME/.tauri/rucord.key.password -Raw
cd apps/desktop
npm run tauri build
```

Результат: `apps/desktop/src-tauri/target/release/bundle/nsis/Cirvo_<версия>_x64-setup.exe`
и `bundle/msi/`. `npm run tauri dev` ключа не требует.

## Что не настроено

- **Windows Authenticode.** Нужен сертификат подписи кода и шаг
  signtool в workflow. Даже подпись не гарантирует, что SmartScreen перестанет
  предупреждать: он учитывает репутацию файла и издателя. См. официальную
  [справку Microsoft о SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation).
- **macOS notarization.** Нужен Apple Developer ID ($99 в год) и шаг notarytool.
- **Установка следующей версии через updater.** Для полного прогона нужна
  следующая подписанная версия на сервере. Проверка manifest и подписи файла
  отдельно не доказывает успешную замену установленного приложения.
