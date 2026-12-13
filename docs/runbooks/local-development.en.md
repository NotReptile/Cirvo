# Local development

English · [Русский](local-development.md) · [Documentation](../README.en.md)

Run the API, WebSocket service and worker locally, then use two browser sessions to verify that messages reach another user without a page refresh.

## Requirements

- Docker Desktop with Docker Compose
- Go 1.26 or later
- Node.js 20.19+ or 22.12+

Run the following PowerShell commands from the repository root. This browser setup does not require the native Windows build tools.

## 1. Prepare the development environment

Create a local configuration if you do not have one yet.

```powershell
if (-not (Test-Path deploy/.env)) {
  Copy-Item deploy/.env.example deploy/.env
}
```

Edit `deploy/.env` for this local instance. Keep the file private.

- Set `CIRVO_SFU_URL=` with an empty value. This setup uses mesh for group calls. A nonempty URL tells clients to connect to an SFU that this guide does not start.
- Set `CIRVO_JWT_SECRET` to a local value at least 32 characters long.
- Check `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB` against the connection settings used by the Go services.
- Set `CIRVO_BOOTSTRAP_EMAIL`, `CIRVO_BOOTSTRAP_USERNAME` and `CIRVO_BOOTSTRAP_PASSWORD` for the first administrator on an empty database. See the [environment template](../../deploy/.env.example) for first-run options.

Load the simple `NAME=value` entries into the current PowerShell process. Repeat this block in **each terminal** that runs a Go service or uses the environment variables below.

```powershell
Get-Content deploy/.env | ForEach-Object {
  if ($_ -match '^\s*([A-Z_][A-Z0-9_]*)=(.*)$') {
    [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
  }
}
```

## 2. Start the infrastructure and apply migrations

```powershell
docker compose --env-file deploy/.env -f deploy/local/docker-compose.yml up -d postgres redis minio
docker compose --env-file deploy/.env -f deploy/local/docker-compose.yml run --rm migrate
docker compose --env-file deploy/.env -f deploy/local/docker-compose.yml exec postgres psql -U $env:POSTGRES_USER -d $env:POSTGRES_DB -c "\dt"
```

The migration container applies `db/migrations/` to `POSTGRES_DB`. The table list should include `users`, `workspaces`, `channels`, `messages`, `read_receipts` and `workspace_invites`.

## 3. Start the Go services

Run one command per terminal after loading the environment from step 1.

```powershell
go run github.com/NotReptile/Cirvo/services/core-api/cmd/core-api
go run github.com/NotReptile/Cirvo/services/realtime/cmd/realtime
go run github.com/NotReptile/Cirvo/services/worker/cmd/worker
```

Open the [API health check](http://127.0.0.1:8080/healthz) and [realtime health check](http://127.0.0.1:8090/healthz). Both should respond successfully. Check the worker terminal for periodic activity.

## 4. Start the client

In a fourth terminal, run the following commands.

```powershell
npm ci
npm run dev:desktop
```

Open [the Vite development server](http://127.0.0.1:1420). Vite proxies `/api/*` to the API and `/ws` to realtime. If you changed their ports, set `VITE_API_PROXY_TARGET` and `VITE_REALTIME_PROXY_TARGET` before starting Vite.

## 5. Verify delivery between two users

1. Sign in with the first administrator account. If registration is open, you can also create a test account from the registration tab.
2. Create a workspace named `Demo` with slug `demo`. Open `#general`.
3. Use the workspace menu to create an invitation and copy its code.
4. Open a private browser window or a separate browser profile. Sign in with a different account. If registration is closed, create that account from the admin panel first.
5. Join the workspace with the invitation code. Keep `#general` open in both sessions.
6. Send a message from the first session. The API stores it and realtime delivers `message.created` to the second session. Check that the message appears once without a refresh. Reply from the second session, then reload to verify persistence.

If delivery fails, check both health endpoints and the browser's Network panel. Look for a successful message request and an open WebSocket connection to `/ws`.

### Optional API checks

Use the local API at `http://127.0.0.1:8080`. For authenticated requests use the appropriate user's bearer token. Keep real credentials out of examples, logs and screenshots.

| Method and path | Request |
| --- | --- |
| `POST /api/v1/auth/register` | With registration enabled, supply `email`, `username`, `password` and `deviceLabel` in JSON |
| `POST /api/v1/workspaces/{wsId}/invites` | As a user with invite permissions, send `{"maxUses":10}` |
| `POST /api/v1/invites/{code}/accept` | Authenticate as the invited user |

## Shut down

Stop the Go services and Vite with Ctrl+C in each terminal. Stop the local containers while keeping their data.

```powershell
docker compose --env-file deploy/.env -f deploy/local/docker-compose.yml down
```

For a disposable local environment only, adding `-v` removes the Compose volumes, including database and object storage data. The next launch starts with an empty database.

## Default local endpoints

| Service | Host port | Endpoint |
| --- | --- | --- |
| API | 8080 | `http://127.0.0.1:8080` |
| Realtime | 8090 | `ws://127.0.0.1:8090/ws` |
| PostgreSQL | 5433 | `127.0.0.1:5433` |
| Redis | 6379 | `127.0.0.1:6379` |
| MinIO API / console | 9000 / 9001 | `http://127.0.0.1:9001` (console) |
| Vite | 1420 | `http://127.0.0.1:1420` |
