# Single-node deployment

English · [Русский](single-node.md) · [Documentation](../README.en.md)

Run the entire Cirvo server on one Linux host. PostgreSQL stores application
data, Redis handles shared state and MinIO stores attachments. Caddy terminates
TLS and routes HTTP and WebSocket traffic to `core-api`, `realtime` and `sfu`.
The fourth Go service, `worker`, runs background tasks.

## Before the first start

Run these commands from the repository root on a Linux host with Docker and
Docker Compose. For an existing installation, start with [Upgrades](#upgrades).

Create your deployment configuration with `cp deploy/.env.example deploy/.env`.
Set at least the following values.

| Variables | What to set |
| --- | --- |
| `POSTGRES_PASSWORD`, `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD` | Unique database and storage credentials |
| `CIRVO_JWT_SECRET` | A random secret of at least 32 bytes |
| `CIRVO_DOMAIN` | A public host name such as `chat.example.com`, or a private host name, `localhost` or an IP address for a private network |
| `CIRVO_TLS_EMAIL` | An email address for Let's Encrypt or the literal `internal` for Caddy's local certificate authority |
| `CIRVO_CORS_ORIGINS` | An explicit list of allowed client origins. Exclude `*`. See the Windows requirement below |
| `CIRVO_BOOTSTRAP_EMAIL`, `CIRVO_BOOTSTRAP_USERNAME`, `CIRVO_BOOTSTRAP_PASSWORD` | The first administrator's account. On an empty database `core-api/internal/bootstrap` needs **all three** values |
| `ICE_TURN_URLS`, `ICE_TURN_SHARED_SECRET` | UDP and TCP TURN URLs and a random shared secret for temporary credentials. Replace the example secret. Legacy installations can set both `ICE_TURN_USERNAME` and `ICE_TURN_CREDENTIAL` with an empty shared secret |
| `CIRVO_SFU_URL`, `CIRVO_SFU_PUBLIC_IP`, `CIRVO_SFU_UDP_PORT` | The SFU signaling URL, reachable media address and UDP port |

**Windows requires all three Tauri origins** in `CIRVO_CORS_ORIGINS`.

```ini
CIRVO_CORS_ORIGINS=tauri://localhost,http://tauri.localhost,https://tauri.localhost
```

Append any additional trusted web origins, separated by commas. WebView2 uses
`http://tauri.localhost` on Windows. Omitting it causes a CORS error on the
initial server connection screen.

**Set `CIRVO_SFU_PUBLIC_IP` even on a LAN.** Use the server's LAN address
there. The SFU refuses to start without an address in production
(`CIRVO_ENV=production`). The reverse proxy waits for the SFU health check,
so a missing address also prevents access to the rest of the stack.

Allow the following ports through the host firewall and forward them on the
router where necessary.

| Ports | Purpose |
| --- | --- |
| `80/tcp` and `443/tcp` | HTTP and HTTPS, including WebSocket signaling |
| `3478/tcp` and `3478/udp` | TURN connections |
| `49160-49200/udp` | TURN relays |
| `50000/udp` | SFU media. Use the configured `CIRVO_SFU_UDP_PORT` if changed |

The supplied Caddyfile uses `protocols h1 h2` for WebView2 compatibility.
It disables HTTP/3, so UDP port 443 can stay closed.

## Start the infrastructure and reverse proxy

Run migrations explicitly before starting the services. A separate command
also picks up new migrations on later upgrades without `--force-recreate`.

```bash
docker compose \
  -f deploy/single-node/docker-compose.yml \
  --env-file deploy/.env \
  run --rm migrate
```

Start the stack.

```bash
docker compose \
  -f deploy/single-node/docker-compose.yml \
  --env-file deploy/.env \
  up -d
```

Compose starts the following services.

- `postgres` is accessible to the application services over Docker's network.
  Its database port stays private.
- `redis` provides shared state.
- `minio` provides S3-compatible storage, built from source as described below.
- `reverse-proxy` runs Caddy on ports 80 and 443.
- `core-api`, `realtime` and `worker` run the Go application services.
- `coturn` and `sfu` handle production media traffic.

The `migrate` service belongs to the `tools` profile. An ordinary `up` skips it.
Use `run --rm migrate` whenever you deploy new migrations.

## Build MinIO from source

Cirvo builds MinIO and its `mc` client locally. This avoids relying on
anonymous downloads of `minio/minio`, `minio/mc` or `quay.io/minio/minio`.
The build in `deploy/minio/Dockerfile` pins both projects to commits in
`deploy/minio/MINIO_REF` and `deploy/minio/MC_REF`. The first build typically
takes three to five minutes. Docker caches later builds.

To change the version, update the relevant commit, run
`docker compose ... build minio mc` and test against a copy of your data.
The upstream projects are archived, so plan for a maintained S3-compatible
replacement. Keep the MinIO ports private. Clients access files through
`core-api`.

## Start the application services

The same Compose stack builds all four Go services with
`deploy/Dockerfile.service`. The SFU has a required health check and needs
`CIRVO_SFU_PUBLIC_IP` in production.

## Users

**First administrator.** On an empty database, `core-api` creates the first
administrator from `CIRVO_BOOTSTRAP_*`, along with a default workspace and
`#general`. The password remains in the container environment and is visible
through `docker inspect`. After the first sign-in, remove the bootstrap
variables from `deploy/.env`, recreate the API container and change the
password. Public registration creates regular accounts. The instance owner
is bound to one account UUID.

**Upgrading through migration 46.** Stop the previous API, make a backup
and run `select count(*) from users where is_root;` locally. If there are
multiple root accounts, identify the owner and revoke the extra privileges
and sessions before migrating. If there are users but no root account,
verify the owner's identity and restore a single root account.

The migration preserves existing administrator permissions. Older versions
could grant root access during public registration, so the owner must be
verified before changing bot settings or selecting folders. On startup the
API verifies the account automatically if the configured bootstrap email,
username and password match the current root account. Otherwise verify your
account UUID and run this statement once locally as a database operator,
replacing the placeholder with that UUID.

```sql
update server_settings set instance_owner_user_id = u.id
from users u where server_settings.id and instance_owner_user_id is null
  and u.is_root and u.id = '<verified owner UUID>';
```

Expect `UPDATE 1`. For `UPDATE 0`, check the UUID and whether an owner is
already assigned. Ownership cannot be transferred through the client or HTTP API.

**New users.** Registration is open by default. For a private community,
turn off **Admin panel → Settings → Open registration**. A server administrator
(`is_root`) can create accounts at `POST /api/v1/server/users`.

```json
{ "email": "ivan@example.com", "username": "ivan", "displayName": "Ivan",
  "joinWorkspaceId": "<workspace UUID>" }
```

Omit `password` to generate a 16-character temporary password. The response
includes it **once** in `temporaryPassword`. Until the user changes it, only
the password change operation, `GET /api/v1/users/me` and sign-out are
available. Other requests return `403 password_change_required`. Both
`/ws` and `/sfu/ws` are also unavailable during this period.

Changing the temporary password revokes the user's other sessions. To assign
a permanent password directly, provide `password` and
`"mustChangePassword": false`. New accounts are regular users. Creation
respects the user limit and generates a `user.created` audit event.

Provide `joinWorkspaceId` or give the new user an invitation. Otherwise the
account starts with no workspaces.

## Bots

The instance owner manages bots under **Admin panel → Bots**. One **Save**
button applies both server settings and bot settings. If a request fails,
the panel lists the changes that have already been applied.
Follow the [upgrade order](#upgrades) when moving to 0.8. The assistant's
progress indicators require compatible versions of `core-api`, `realtime`
and the client.

For an external Chat Completions provider, select **Compatible API**, enter
the full endpoint URL and supply a model ID. Use HTTPS for an endpoint that
requires an API key. Only `core-api` reads `CIRVO_ASSISTANT_API_KEY` from
the environment.

In a text channel, users who can send messages and mentions can start a
message with `@assistant:`. The colon can be omitted if no member has the
username `assistant`. Only the text following the mention is used as the
question. The reply appears in the same channel.

An enabled assistant appears as one member with a reserved Assistant role.
You can change the role name, color, position and grouping. After a managed
model unloads, the assistant stays online and ready for questions. An
unavailable provider marks it offline. Disabling the assistant hides the
member entry and the button for addressing it.

**Isolate the text model.** Use a trusted inference service with local models
provisioned in advance. Disable tools, agents, file uploads, retrieval and
search, MCP, plugins, code execution and on-demand model downloads. The
instance owner selects the endpoint. Cirvo sends `tool_choice: "none"` where
supported and validates the response. The provider controls the actual
isolation and processing of data.

For a self-hosted inference process, use the following configuration.

1. Run a separate container with a verified image pinned by digest and
   preinstalled weights. Use an unprivileged user, `read_only: true`,
   `cap_drop: [ALL]` and `security_opt: ["no-new-privileges:true"]`.
   If necessary, provide a size-limited tmpfs for temporary storage.
2. Limit bind mounts to the model weights or a dedicated model directory,
   mounted `:ro`. Keep the shared Cirvo environment file, secrets, home
   directory, database, media library, workspace, SSH agent and Docker
   socket out of the container. Prompts and responses pass through memory.
   Disable request and response body logging where possible.
3. Give only `core-api` access to the model API over a separate private
   network. Connect the model container only to that network
   (`internal: true`), with no host networking or published ports.
   Configure host network policy to allow incoming connections from
   `core-api` to the inference port and established return traffic. Block
   new outbound connections from the model, including connections to the
   host, DNS, other containers and the internet. Members of an internal
   Docker network can still communicate with each other. Verifying equivalent
   restrictions at a remote provider requires access to its infrastructure.
   See [Compose services](https://docs.docker.com/reference/compose-file/services/)
   and [Compose networks](https://docs.docker.com/reference/compose-file/networks/).

Each question is independent. The provider receives a fixed system
instruction, the current question after `@assistant:` and generation
parameters. Include any necessary context in the question itself. Previous
messages, previous replies and attachments stay on your server. Cirvo stores
the reply in channel history linked to the user's message and rejects
structured tool or function calls.

Cirvo sends one request with a generation budget of up to 32,768 tokens.
Reasoning models may use part of that budget for internal tokens. Only the
answer text appears in chat. Generation can take up to 32 minutes, with a
total limit of 34 minutes and 15 seconds including queuing and cold starts.
Separate limits apply to the question (8,000 bytes), the saved assistant
message (512 KiB) and the provider API response (4 MiB). When a limit is
reached, Cirvo displays the text received so far and the reason generation
stopped. If the provider returns no answer text, the reason appears in chat.

The operator of a compatible Chat Completions endpoint sets its context
window. The full generation budget requires room for 32,768 output tokens
plus the question and system instruction. If the API reports an exhausted
context window, Cirvo displays that in chat.

### Managed Ollama

Back up the database before upgrading. Apply migrations `000047` and
`000048` if they are missing. Existing Chat Completions settings are
preserved.

Set `CIRVO_ASSISTANT_OLLAMA_URL` in the `core-api` environment to the private
HTTP or HTTPS address of a dedicated gateway. Use a base address without
a path or query parameters, such as `http://inference.internal:8081`.
Limit gateway access to `GET /api/tags`, `GET /api/ps`,
`POST /api/generate` and `POST /api/chat`. Set `OLLAMA_NO_CLOUD=1`,
`OLLAMA_MAX_LOADED_MODELS=1` and `OLLAMA_KEEP_ALIVE=20m` in Ollama.
Populate a separate model store in advance. See the
[Ollama local FAQ](https://docs.ollama.com/faq).

Choose the context window according to the model and available memory.
Set `OLLAMA_CONTEXT_LENGTH=32768` or higher on the dedicated instance if
the model and hardware can support it. A 65,536-token window allows room
for the question alongside the full generation budget. After loading a
model, verify the actual window with `ollama ps`. Cirvo uses the size
reported for the loaded model and reserves room for the question and chat
template. See [Ollama context length](https://docs.ollama.com/context-length).

The owner may restrict the catalog with an `assistantModels` list of `id`
and `label` pairs. With an empty list, Ollama offers the installed models
on this instance. For Chat Completions, an empty list allows only the
owner's configured model. Members see a public status and the active model
label. Only the owner sees configured addresses and the full catalog.

The catalog belongs to the Ollama instance configured in `core-api`.
Compare its `ollama list` output with the list in the admin panel. A
separate llama.cpp server may list its own GGUF files even when the Ollama
tag list is empty.

To offer another model, register a trusted GGUF in the dedicated store with
`ollama create`. For existing weights, you can expose just the selected
tag's manifest and the files referenced by their SHA-256 digests using
read-only file bind mounts. List the exact files in Compose and preserve
the previous configuration for rollback. Before enabling a tag, test
`ollama show`, a short conversation and unloading on the same Ollama image
with the intended RAM and GPU limits. If you have an `assistantModels`
allowlist, add the tested tag with a descriptive label. Cirvo skips
embedding-only models and standalone image projectors when listing chat
models.

Under **Bots**, select **Server models (Ollama)**, choose a **Model for
replies** and click **Save**. The first question loads the model. To warm
up the saved model in advance, click **Load now**.

Explicit load and unload requests return HTTP 202 and run in the background.
When switching models, the service checks `/api/ps` to confirm that the
previous model has unloaded before loading the new one. An ordinary
`@assistant` request loads the selected model as needed. Ollama unloads it
after 20 minutes of inactivity. Disabling the assistant cancels the active
request and blocks new requests. If Ollama is unavailable, the disabled
setting persists and `core-api` retries the unload operation.

Verify the configuration in the following order.

1. Save a model, click **Load now** and wait for `online`.
2. Save and load another model. Confirm that `/api/ps` contains exactly one
   entry.
3. Unload the model and wait for `ready`. The assistant is online and will
   load the model when asked. Send a message starting with `@assistant`.
   The current channel displays loading and response preparation above the
   composer. With a warm model, response preparation starts immediately.
4. Disable the assistant. Check that `/api/ps` becomes empty and a new
   mention does not trigger inference.

### Music bot and local library

The music bot requires a working SFU. Members connected to a voice channel
choose tracks and control a shared queue. Each listener sets the bot's volume
locally through its member menu.

The instance owner can rename the bot under **Admin panel → Bots**. The
name is shared across languages and channels and can contain up to 32
characters. Clear the field to restore the default name, Lyra. Renaming
preserves the queue.

The instance owner can change each bot’s avatar and banner independently
under **Admin panel → Bots**. The assistant has **Valley** and **Northern Lights**.
Lyra has two still scenes, **Observatory** and **Sunset Clouds**. **Constellation**
and **Solar Wind** respond to audio the client already receives. Changing the
artwork keeps the queue intact. Custom images use the existing attachment store.

When the last listener leaves, the bot keeps the queue and playback position
for three minutes. Returning before the deadline resumes playback. A manual
pause remains in effect. Restarting the SFU preserves the deadline.

Users can drag themselves to another accessible voice channel. Members with
`voice.move_members` can move the bot to another accessible channel in the
same workspace. Its queue and position move with it. The move fails if the
destination already has a music bot.

To mount a local library, set `CIRVO_MUSIC_LIBRARY_HOST` to its absolute
host path and include the read-only library overlay.

```bash
docker compose --env-file deploy/.env \
  -f deploy/single-node/docker-compose.yml \
  -f deploy/single-node/music.yml up -d --build core-api sfu
```

Select the library root or a subfolder in the admin panel. Only directories
within the mount are available. Symbolic links are excluded. The bot reads
mono or stereo Opus audio in `.opus` and `.ogg` files up to 256 MiB with
no duration limit.

To import MP3, FLAC or WAV files, install FFmpeg, ffprobe and Python 3.9 or
later. The script preserves the folder structure, artist and title, skips
previously processed files and writes only to the separate output library.
Files without metadata appear under their file names.

```bash
python3 deploy/import-music.py "/path/to/originals" "/path/to/library"
```

### Automatically import new files

On Linux with systemd, you can install a timer to process new files directly
in the library. It writes Opus next to the original, replacing the source
extension with `.opus`. Files with the same base name in the same folder
share a single playback copy. If the Opus file is missing, a lossless source
takes priority. Later scans skip unchanged files.

The timer waits ten seconds after a source file is written and processes
up to four recordings per run. A new copy appears only once conversion
finishes.

Build the image and use the same absolute library path as
`CIRVO_MUSIC_LIBRARY_HOST`. The UID and GID must correspond to an account
with write access to this directory. The systemd units retain the legacy
`rucord` names shown below.

```bash
docker build -t rucord-music-import:local -f deploy/Dockerfile.music-import .
sudo install -d /etc/rucord
printf '%s\n' 'RUCORD_MUSIC_IMPORT_DIR="/srv/rucord/music"' \
  "RUCORD_MUSIC_IMPORT_USER=$(id -u):$(id -g)" \
  | sudo tee /etc/rucord/music-import.conf >/dev/null
sudo install -m 0644 deploy/single-node/rucord-music-import.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now rucord-music-import.timer
```

The container has no network access and uses up to half a CPU core.
New tracks appear in voice channel search after import and the next catalog
refresh. Check the timer with `systemctl list-timers rucord-music-import.timer`
and the import log with `journalctl -u rucord-music-import.service`.

### Search external music catalogs

To search Wikimedia Commons and the Internet Archive Netlabels collection
in the voice panel, add `deploy/single-node/music-search.yml` to your Compose
files. Build and start `core-api`, `sfu` and `music-search`, then choose
**Library and Wikimedia Commons** under **Admin panel → Bots**. This option
enables both sources without an API key. Local matches appear first.

The catalog returns recordings with a supported license and a link to the
source page. Adding a track puts it in the shared queue. When it reaches the
front, the server fetches the recording and prepares Opus outside the UI
request. All listeners receive the same stream over the SFU.

The service keeps its HTTP port private. The source size limit is 1 GiB and
the Opus output limit is 256 MiB. The service reads the stream in chunks.
Allow about 3 GiB of free space on the `music-search-work` volume for two
concurrent downloads and conversions. Seeking reads the necessary prefix
again and may take time on a slow source.

Apply migration `000053` before updating the API and SFU. Rolling the
schema back to `000052` clamps saved positions beyond 25:00 to 25:00 while
preserving recordings and queues. See
[Wikimedia Commons licensing](https://commons.wikimedia.org/wiki/Commons:Licensing)
and the [Netlabels collection](https://archive.org/details/netlabels).

To retain online recordings across restarts, also include
`deploy/single-node/music-cache.yml`. Create a dedicated subfolder under the
library folder selected in the bot settings. Set `CIRVO_MUSIC_CACHE_HOST`
to its absolute path. UID and GID `65532:65532` need write access there.
The original library stays read-only for `core-api` and `sfu`.

The service saves Opus with attribution and licensing information. Artist
and album names determine the folder structure when available. It looks up
the album in iTunes by artist and song title and tries Deezer if there is
no suitable match. It ignores video quality labels such as `(HD)`.

For a unique match, the bot creates the album folder and saves one shared
256 × 256 thumbnail as `cover.webp`. Later tracks from the same album reuse
the cover. For an ambiguous match, it keeps the original tags and saves the
video's own thumbnail beside the audio when available. Online search results
display a frame from the actual matching video. A saved track appears as a
local recording on subsequent searches. These features require migration
`000054` before updating the API and SFU.

For installations with online search, apply migrations `000064` and
`000065` before upgrading. Rebuild and update `music-search` first, followed
by `core-api` and `sfu` with the same Compose files. Persistent storage uses
all three overlays, `music.yml`, `music-search.yml` and `music-cache.yml`.
An older SFU can still play through the new catalog in temporary mode.
With automatic saving disabled, the new SFU explicitly requests temporary
playback. Older catalogs reject that request.

The following Bash example uses a persistent library. Apply migrations
first and add any other Compose overlays you use to the array.

```bash
stack=(docker compose --env-file deploy/.env
  -f deploy/single-node/docker-compose.yml
  -f deploy/single-node/music.yml
  -f deploy/single-node/music-search.yml
  -f deploy/single-node/music-cache.yml)
"${stack[@]}" up -d --build music-search
"${stack[@]}" up -d --build core-api sfu
```

The `music-cache.yml` overlay gives `core-api` a second read-only mount
and access to a private socket at
`/music-cache/.cirvo-online-cache/control.sock`. This socket supports
catalog refreshes after downloads and removals. The `music-search` service
creates it with mode `0600`. Use a local Linux filesystem that supports Unix
sockets. The dedicated `.cirvo-online-cache` directory must belong to UID
`65532` and deny write access to group and others. The service creates new
directories for its private state with mode `0700`. Keep personal files out
of this directory and exclude it from file sharing. The control interface
has no network port.

**Automatic saving.** On new installations the owner opts in under **Bots**.
The migration preserves the previous behavior for installations with the
bot enabled and an online catalog configured. Saving requires the
`music-cache.yml` overlay. Disabling it preserves existing files. An active
download can still finish. The policy is checked as each track starts.

**Show who added a track.** This is a separate setting, off by default.
When enabled, the private index records a random contributor identifier
with newly saved tracks. Workspace members can see the contributor's name
while that person belongs to the same workspace and is not banned. Deleting
the account removes the association. Replaying a recording preserves the
first contributor and date. Older tracks without those details stay
unattributed.

**Remove a track.** The instance owner can remove recordings saved by Cirvo
while connected to a voice channel. First remove the track from playback
and queues in every channel, including paused sessions. Cirvo removes
the audio file, its private record and any individual thumbnail created
by that import. Shared album covers remain. The operator manages manually
imported or independently modified files.

The default persistent catalog limit is 1 GiB. Set
`CIRVO_MUSIC_CACHE_MAX_BYTES` to change it. Existing recordings remain
available when the limit is reached. Without persistent storage, the
service keeps prepared audio in a temporary cache for up to 15 minutes.

The owner may enable YouTube and RUTUBE in the same search by setting
`CIRVO_MUSIC_VIDEO_PROVIDERS=youtube,rutube` for sources whose recordings
you have permission to share in the channel. The catalog prefers matches
from YouTube and can fall back to RUTUBE. It uses public playback without
an account or access to protected streams. Automatic saving keeps completed
recordings together with a link to the original.

The service prefers audio-only formats. For combined video and audio,
it extracts the audio and retains only Opus. Playback can begin as soon
as the first Opus pages are ready. Only fully processed recordings enter
the persistent library. A custom HTTPS catalog can still use the static
manifest described below.

Operators can search Wikimedia Commons and import a result by ID without
an API key. The script lists items marked CC BY, CC BY-SA, CC0 or public
domain. It preserves attribution, license details and the source page.

To search Jamendo, set `JAMENDO_CLIENT_ID` from the
[Jamendo developer portal](https://devportal.jamendo.com/). The script
links to tracks available for download. Download from the track page and
import the audio file using the normal import command.

```bash
python3 deploy/import-music.py --provider commons --search "Moonlight Sonata"
python3 deploy/import-music.py --provider commons --download ID --into "/path/to/library"
python3 deploy/import-music.py --provider jamendo --search "title or artist"
```

For a standalone video search check on a workstation or server, run
`python3 deploy/video_search.py "title or artist"`. The script prints titles
and viewing URLs as JSON. With `YOUTUBE_API_KEY` for YouTube Data API v3,
it searches YouTube first. A missing key, unavailable service or empty result
triggers a RUTUBE search. Use `--provider youtube` or `--provider rutube` to
test one catalog. Search and error handling run on the machine executing the
script. Adding a viewing URL directly to the shared queue is unsupported.

Wikimedia Commons imports go into the `commons` subfolder. If the admin
panel points to a specific folder, import into that folder or select the
library root.

### Import a separate audio track

Operators can check a public YouTube or RUTUBE link for a separate audio
track. Install a current `yt-dlp` on `PATH`. If YouTube requires JavaScript,
the script uses the installed Node.js runtime.

```bash
python3 deploy/import-audio.py --formats --url 'https://youtu.be/VIDEO_ID'
```

Import only recordings you have permission to download, convert and share
with listeners. The download runs on the machine executing the script.
It fetches an audio-only format. If all available formats include video,
the script exits before downloading.

```bash
python3 deploy/import-audio.py --url 'https://youtu.be/VIDEO_ID' \
  --into '/path/to/library'
python3 deploy/import-audio.py --file './licensed-track.m4a' \
  --into '/path/to/library' --credit 'Creator, license and source page'
```

Conversion requires FFmpeg and ffprobe. The script accepts completed
recordings with one audio track and a maximum size of 1 GiB. Opus output
is limited to 256 MiB. An existing Opus file with the same name is preserved.
For a remote library, copy the converted Opus file into the folder selected
by the owner. After the catalog refreshes, search by title in the voice
channel and add it to the shared queue.

The **Ogg Opus catalog URL** field accepts an HTTPS manifest containing
recordings approved for redistribution. For example, the file at
`https://music.example.com/library/catalog.json` can contain the following
document.

```json
{
  "items": [
    { "title": "Artist — Track", "path": "album/track.opus" }
  ]
}
```

Store audio in the manifest directory or one of its subdirectories. In
this example, serve `/library/album/track.opus` as `audio/ogg`. Search
shows local recordings first, tolerates title typos and combines identical
full titles from different sources. Search uses the configured catalogs.
A YouTube or other video hosting page URL by itself does not provide a
playable audio stream to the bot.

Cirvo uses Deezer for metadata and does not copy audio from its API into
the library. Review the [Deezer terms](https://developers.deezer.com/termsofuse).

## TLS

- **Let's Encrypt** with `CIRVO_TLS_EMAIL=user@example.com` lets Caddy
  obtain a certificate automatically for `https://$CIRVO_DOMAIN`. The
  domain must resolve to the host IP and ports 80 and 443 must be reachable
  from the internet.
- **Internal certificate authority** with `CIRVO_TLS_EMAIL=internal` uses
  Caddy's own CA. The root certificate is in the `caddy-data` volume at
  `/data/caddy/pki/authorities/local/root.crt`. Install it in each client's
  trust store so the browser and Tauri can verify the server certificate.

### Use a local domain without external services

For a home server independent of DuckDNS and Let's Encrypt, use a name
in the reserved `home.arpa` zone (RFC 8375). Serve it through your own DNS,
such as AdGuard with a `*.home.arpa` record, and use Caddy's internal CA.

```ini
CIRVO_DOMAIN=<LOCAL_CHAT_NAME>
CIRVO_TLS_EMAIL=internal
CIRVO_CORS_ORIGINS=tauri://localhost,http://tauri.localhost,https://tauri.localhost,https://<LOCAL_CHAT_NAME>
ICE_TURN_URLS=turn:<LOCAL_CHAT_NAME>:3478?transport=udp,turn:<LOCAL_CHAT_NAME>:3478?transport=tcp
CIRVO_SFU_URL=wss://<LOCAL_CHAT_NAME>/sfu/ws
CIRVO_SFU_PUBLIC_IP=<SERVER_LAN_IP>
```

- Voice works on the LAN and over a VPN such as WireGuard routed into
  that LAN. Private `192.168.x.x` addresses are unreachable from the
  public internet without a route into the private network.
- Install Caddy's `root.crt` once in the Windows Trusted Root Certification
  Authorities store on each client computer.
- Replace `<LOCAL_CHAT_NAME>` with a name in your local DNS zone. Clients
  must resolve it through the router's DNS with conditional forwarding of
  `home.arpa` to your DNS server, or directly through that server over VPN.

## Reverse proxy routes

| Route | Destination |
| --- | --- |
| `GET /healthz` and `GET /readyz` | Public health checks for a load balancer or uptime monitor |
| `/api/*` | `core-api:8080`, including PUT and DELETE requests |
| `GET /ws*` | `realtime:8090` for WebSocket connections with one-hour timeouts |
| `GET /sfu/ws*` | `sfu:8095` for signaling. RTP travels directly over `50000/udp` by default |
| Other paths | HTTP 404 in the supplied configuration |

## Security headers

The supplied Caddyfile sets these headers.

| Header | Value or behavior |
| --- | --- |
| `Strict-Transport-Security` | 180 days with subdomains and no preload |
| `X-Frame-Options` | `DENY` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | `camera=(self)`, `microphone=(self)` and `display-capture=(self)` for calls, plus `geolocation=()` |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Server` | Removed to avoid exposing the Caddy version |

`core-api` enforces the CORS allowlist from `CIRVO_CORS_ORIGINS`.
Caddy passes these requests through.

## Verify the deployment

For a public deployment, use one DNS name, trusted TLS and the port
forwarding rules above. Verify the following from the client network.

1. `https://$CIRVO_DOMAIN/readyz` returns HTTP 200.
2. The `/ws` WebSocket connects. Sign in and verify that a second client
   receives messages without refreshing.
3. `/sfu/ws` connects and participants can hear one another in a voice
   channel.
4. TURN returns a relay address. Use the STUN/TURN check under **Admin
   panel → Metrics**.
5. Start sharing a screen. Have a second participant start and stop
   watching, then resume. Voice and cameras should remain active. Check
   screen audio as well if the publisher is sharing sound.

See the [diagnostic commands](diagnostics.md) for troubleshooting.

## External dependencies

Chat, attachments and voice use your server. The default configuration uses
the server's own STUN service, and the client bundles its fonts and local
models. The following features may need internet access.

| Dependency | Use | When required |
| --- | --- | --- |
| Let's Encrypt via Caddy | Certificate for `CIRVO_DOMAIN` | Public domain with automatic TLS. For a local domain use `CIRVO_TLS_EMAIL=internal` as described in [local DNS setup](#use-a-local-domain-without-external-services) |
| External DNS such as DuckDNS | Resolve the server name | When you do not operate your own DNS. A private `*.home.arpa` zone can use local DNS |
| GitHub Releases | Download the initial installer | Chat and subsequent client updates work independently of GitHub |
| Link previews in `worker` | Fetch a page linked in a message | When a user sends an external link. Without internet access the preview is omitted |
| External text model | Generate assistant replies | When the owner selects an external API. Local Ollama with preinstalled models works without one |
| Music catalogs and metadata services | Search, download audio and look up covers and album names | Only for configured external sources. Local audio playback works independently |
| Docker Hub and `proxy.golang.org` | Fetch images and dependencies | During builds and upgrades |

## Upgrades

Before upgrading, run `deploy/backup.sh`. If the music library lives on
the host, back it up separately, including the hidden `.cirvo-online-cache`
directory. Choose a time when voice channels are empty. Restarting the SFU
interrupts active media connections.

The Go services are built from source on the host. Fetch the code, apply
migrations and rebuild the containers. The commands below are for a base
installation. Include **all** the same `-f` files on each Compose invocation
to preserve any custom library mounts or inference gateways.

```bash
git pull
docker compose -f deploy/single-node/docker-compose.yml --env-file deploy/.env run --rm migrate
docker compose -f deploy/single-node/docker-compose.yml --env-file deploy/.env up -d --build
```

Update clients separately as described in the
[desktop release runbook](desktop-release.md).

### Upgrade to 0.8

1. Apply every migration included with the release. The bot name and
   music library settings require `000064` and `000065`. Message card
   styles require `000066`. Microphone and deafen indicators require
   `000067`. Migration `000068` stores personal call cards. Migration `000069`
   records thread creators and restores them for existing threads when the
   creation message is still available. Apply `000070` before starting
   the updated `core-api`. It adds the music bot banner, defaulting to `vinyl`.
   Apply `000071` before updating `core-api` and `worker`. This migration
   adds a channel mute expiry and preserves inherited settings during a mute.
   Update both services together so background notifications honor the expiry.
   For bot artwork, also apply `000072` before updating both services.
   The new worker protects assigned bot images from automatic cleanup.
   The migration preserves Lyra’s current selection, including both live effects.
2. If online music search is enabled, update `music-search` first using
   the [external catalog instructions](#search-external-music-catalogs).
   Then update `core-api`, `sfu`, `realtime` and `worker` with the same
   Compose files.
3. Verify model discovery, the music library and selective screen viewing
   with two clients. Try seeking within a track and advancing to the next
   queue entry. Saving a different music source or library folder
   stops the bot and clears queues.

### Choose which screens to receive in a voice channel

The updated SFU controls screen delivery separately for each viewer.
A client connecting to `/sfu/ws` with `screens=manual` first receives
voice, cameras and the list of available screens. After a selection,
it sends the full set in `sub.screens` and receives `sub.screens.applied`.
When the viewer stops watching a screen, the SFU stops sending that screen's
video and audio to that viewer. It requests a keyframe on resume. This
leaves the viewer's own outgoing media and everyone else's subscriptions
unchanged.

An older client without the parameter receives all screens. Older SFUs
continue forwarding all streams. Update both sides to reduce incoming
traffic. If a publisher does not identify its media slots, the SFU keeps
unidentified tracks active to avoid muting a camera or microphone.

### Upgrades from earlier versions

For version 0.4.1, apply migration `000052` and then update `sfu`,
`realtime` and `core-api`. Choose a time with no voice participants,
active calls or music playback. Recheck before each restart. The migration
adds moderation flags and role permissions. The SFU enforces separate
restrictions for incoming and outgoing audio. In mesh mode a restricted
member is temporarily disconnected. A moderator can apply a restriction
to their own account. See [Voice moderation](#voice-moderation).

For a staged upgrade through `000050`, apply the migration first. Update
`sfu` and `realtime` before `core-api`. Wait until voice channels are empty
because restarting the SFU disconnects media. The SFU renews membership
through signaling. In mesh mode an updated client renews it through
`realtime`. A membership expires 90 seconds after its last renewal.
The cleanup job checks every 15 seconds and broadcasts a departure event.

### Migrate from the RuCord name

Environment variables previously used the `RUCORD_` prefix. The new prefix
is `CIRVO_`. Services still recognize `RUCORD_*` and log a warning, but
Compose files interpolate only the new names. Rename the variables in
`deploy/.env` before upgrading.

```bash
cp deploy/.env deploy/.env.bak
sed -i 's/^RUCORD_/CIRVO_/' deploy/.env
```

Keep the existing PostgreSQL database name, PostgreSQL user and MinIO
bucket (all default to `rucord`). Existing data depends on them.
For TURN, supply a unique random secret or an explicitly configured legacy
username and password.

Keep the repository directory name on the server or set
`COMPOSE_PROJECT_NAME` to its previous value. The project name determines
Docker volume names. A new name would cause Compose to create empty volumes.

Caddy stores Let's Encrypt certificates in `caddy-data` and renews them
automatically. Changing `CIRVO_DOMAIN` leaves old certificates in the volume.
They can stay there.

### Voice moderation

Moderators can mute a member's microphone or prevent that member from
hearing audio across all voice channels in the workspace. The SFU applies
these restrictions independently. A server mute filters microphone and
screen audio. A server deafen filters incoming audio, including music.
Video and direct calls continue working. Restrictions apply to all devices
and survive reconnects.

In mesh mode, clients exchange media directly. Either restriction disconnects
the participant from voice channels in that workspace and prevents rejoining
until the restriction is lifted. Set `CIRVO_SFU_URL` to use the SFU for
independent control of incoming and outgoing audio.

The owner, administrator and moderator roles receive `voice.mute_members`,
`voice.deafen_members` and `voice.disconnect_members` by default. Members
can moderate other people only below their role in the hierarchy. Other
users cannot moderate the owner. Anyone with the relevant permission can
apply or remove their own server restriction.

Disconnecting a person ends the selected connection and allows them to
rejoin. Disconnecting the music bot stops playback and clears that channel's
queue. Each listener's local volume setting affects only that listener.
