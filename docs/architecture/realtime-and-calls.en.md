# Realtime events and calls

English · [Русский](realtime-and-calls.md) · [Documentation](../README.en.md)

Three parts of the system handle a call.

- `core-api` checks permissions, stores voice membership in PostgreSQL and
  issues ICE configuration and single-use WebSocket tickets.
- `realtime` handles `/ws`, delivers events, presence updates and typing
  indicators, and relays connection signaling.
- Audio and video travel over WebRTC. Direct calls connect two clients.
  Voice channels use an [SFU](../adr/adr-sfu-media-path.md) or a mesh.
  TURN relays traffic when necessary.

## Connecting and replaying events

The client requests `POST /api/v1/realtime/ticket` and opens `/ws` with
the `ticket` and its last acknowledged `cursor`. A ticket expires after
30 seconds and works once. The server verifies the session and loads its
workspaces from the database.

1. The server registers the connection with live delivery paused. It records
   the current end of the journal and fetches missing entries. Each durable
   [RealtimeEnvelopeV2](../../libs/contracts/realtime/events.json) includes
   `version`, a global `seq`, `eventId` and `occurredAt`.
2. A connection can replay up to 1,999 entries from the last seven days.
   The server checks the 2,000-entry threshold before filtering again for
   channel access. Successful replay ends with `sync.ready`, the cursor and
   the list of workspaces. Buffered live events follow.
3. A missing or expired cursor, a full replay page or a journal error triggers
   `sync.required`. The client reloads state over HTTP and acknowledges the
   cursor after applying the snapshot.
4. After reconnecting, the client checks its own membership and refreshes
   participant lists for visible voice channels. The journal excludes
   `typing.start` and addressed WebRTC signals.

## Signaling recipients

`services/realtime/internal/modules/signaling` accepts JSON payloads up to
32 KiB containing `call_id` and a `target_user_id` or `target_session_id`.
When both identifiers are present, the server verifies that the session
belongs to that user. It derives `from_user_id` and `from_session_id` from
the authenticated connection.

- **Direct calls.** The server checks `call.invite`, `call.offer`, `call.answer`,
  `call.ice` and `call.hangup` against a `one_to_one` call created by the API,
  the two participants, active sessions and a shared workspace. Targeting
  a user can ring several devices. Targeting a session reaches the selected
  device. The server accepts `call.hangup` for 30 seconds after the call ends.
- **Voice channels.** On each `voice.*` signaling message, the server checks
  `channel_id`, channel visibility and active membership of both sessions in
  that room. Both transports support `voice.state` and `voice.hangup`. Mesh
  also uses `voice.offer`, `voice.answer` and `voice.ice`. The SFU negotiates
  media over its own WebSocket.

A separate event carries the audio switches shown in the sidebar. See the
[access rules](../api/permissions.md) for its audience.

## ICE and TURN configuration

The protected `GET /api/v1/media/config` endpoint and its compatibility alias
`GET /api/v1/ice-servers` return the same configuration. The client uses the
first path. This example includes an SFU and temporary TURN credentials.

```json
{
  "iceServers": [
    { "urls": ["stun:chat.example.com:3478"] },
    { "urls": ["turn:chat.example.com:3478?transport=udp"], "username": "<USER>", "credential": "<CREDENTIAL>" }
  ],
  "mode": "sfu",
  "sfuUrl": "wss://chat.example.com/sfu/ws",
  "turnExpiresAt": "2026-01-01T00:00:00Z"
}
```

- `CIRVO_SFU_URL` sets `sfuUrl` and enables `sfu` mode. When empty, the API
  reports `mode: "mesh"` and omits `sfuUrl`.
- `ICE_TURN_URLS` holds a comma-separated list. The fallback `ICE_TURN_URL`
  accepts one address. With no addresses, the TURN entry is absent.
- When `ICE_STUN_URLS` is empty, the API derives STUN addresses from `turn:`
  entries and skips `turns:` entries. There is no built-in public server list.
- With `ICE_TURN_SHARED_SECRET` the API issues one-hour credentials. The
  username is `<unix expiry>:<userId>`. The password is
  `base64(HMAC-SHA1(secret, username))`. Only this mode returns `turnExpiresAt`.
  Without a shared secret the API uses `ICE_TURN_USERNAME` and
  `ICE_TURN_CREDENTIAL`.

If the initial configuration request fails, the client reports a connection
error. The next join attempt fetches the configuration again.

The [single-node configuration](../runbooks/single-node.en.md) runs coturn on
`3478/tcp` and `3478/udp` with relay ports `49160–49200/udp`. It resolves
the address from `CIRVO_DOMAIN` at startup. This container disables TLS and
DTLS, so `turns:` requires a different configuration. For
[local development](../runbooks/local-development.en.md), the optional
`turn` profile starts coturn with static credentials.

## Voice channels

Each session has one current membership in `channel_participants`. Two devices
belonging to the same user can occupy two places. `POST /api/v1/channels/{id}/voice/join`
checks access, channel type and capacity, then atomically replaces the
membership and returns `channelId`, `self` and `others`. The current session
also receives the `leaseOwner` it supplied.

Each join creates a new `membershipId`. A client with a `leaseOwner` has a
90-second membership lease. Realtime `ping` messages or an active signaling
connection to the SFU renew it. After a move, `voice.session_changed` prompts
the client to check `GET /api/v1/voice/session`. A request to
`DELETE /api/v1/voice/session?membershipId=…` leaves only that membership.
The compatibility route `POST /api/v1/channels/{id}/voice/leave` remains available.

### What people outside the room see

Users with `channel.view` can read the participant list and receive
`voice.joined` and `voice.left`. The client sends microphone and headphone
switches through the [audio status endpoint](../api/overview.md#личные-переключатели-звука).
The server verifies the session, active membership and `leaseOwner`. When
a switch changes, it records and delivers `voice.audio_updated` for the channel.
The `payload` has just four fields.

```json
{
  "membershipId": "c1ff189b-cf0d-4987-b6cd-2bd222f5236e",
  "selfMuted": false,
  "selfDeafened": true,
  "audioRevision": 3
}
```

In this example, the client shows both crossed-out icons. Restoring headphone
audio restores the microphone's previous state. Revisions are compared within
a single `membershipId`, so a delayed event from an earlier connection cannot
change a newer membership. `GET /api/v1/channels/{id}/voice/participants`
returns the current snapshot.

Clients detect speech activity inside the room. The event excludes screen
selections, media tracks, camera status, microphone test details and push-to-talk
keystrokes. Moderator restrictions have a separate revision and travel in
`voice.moderation_updated`. With an older client or server, personal audio
switches may be unavailable outside the room.

### Channel transport

The deployment chooses one transport for all channels. The participant count
does not trigger a transport change.

| Setting | Mesh | SFU |
| --- | --- | --- |
| Typical deployment | Local development | Single-node |
| Participant limit | 5 | 50 |
| WebRTC connections per client | One per other participant | Two, one for publishing and one for receiving |
| Media negotiation | `voice.*` over `/ws` | `/sfu/ws` |

### Connecting to the SFU

1. A participant requests a single-use ticket valid for 30 seconds through
   `POST /api/v1/channels/{channelId}/voice/sfu-ticket`.
2. The client opens `/sfu/ws` through Caddy. The SFU checks the ticket, session,
   channel visibility and exact membership. It rechecks access every five seconds.
3. For publishing, the client initiates the `pub.offer` and `pub.answer` exchange.
   For receiving tracks, the SFU initiates `sub.offer` and `sub.answer`.
   ICE candidates travel in `pub.ice` and `sub.ice`.
4. The SFU forwards streams without transcoding. Media bypasses Caddy and uses
   the single UDP port `CIRVO_SFU_UDP_PORT`, which defaults to `50000`.
   A server mute blocks outgoing audio. A server deafen blocks incoming audio,
   including music.

### Choosing screen shares

Viewers choose screen shares manually by default. The `autoWatchScreens`
preference enables automatic viewing in voice channels. A viewer can choose
individual presenters, watch every screen or stop watching. Direct calls
do not use these subscriptions.

**SFU.** The client includes `screens=manual` alongside the ticket in the
`/sfu/ws` query. The server starts with an empty screen selection. When the
socket opens and after each change, the client sends the complete selection.
To watch one screen, the viewer specifies the publisher's session ID.

```json
{
  "event": "sub.screens",
  "payload": {
    "all": false,
    "sessionIds": ["0bec7b08-1078-46c1-8d35-c0d533638005"]
  }
}
```

Both fields are required. `all: true` selects all screens. With `all: false`,
an empty list stops viewing. The SFU acknowledges the selection with
`sub.screens.applied`. Each selection affects one viewer's screen video and
screen audio. Voice and camera streams continue independently. On resumption
the SFU requests a keyframe and combines frequent PLI/FIR requests per source.

The publisher includes a `slots` object in `pub.offer`. Its `microphone`, `camera`,
`screen` and `screenAudio` fields hold track IDs. A `null` value marks an inactive source.
The SFU sends `track.slots` with `sessionId`, `membershipId`, `revision` and `slots`
to room participants, including late arrivals. Clients can list available
screen shares before a viewer starts watching.

**Mesh.** The viewer sends `state.watch_screen` in a targeted `voice.state`
message. The value `true` starts viewing, while `false` stops it. The publisher
adds or removes the screen video and audio tracks on that viewer's connection.
Capture and delivery to other viewers continue.

**Compatibility.** Older viewers without `screens=manual` or `watch_screen`
receive all shares. An older SFU or a publisher that omits source information
may continue sending extra tracks. The client then stops local playback.
Network savings depend on support at both ends. Reconnection resends the
current selection. Ending a share or joining with a new membership resets
the individual choice.

## Client states

`CallManager` handles one direct call at a time. It moves from `idle` through
`outgoing` or `incoming`, then `connecting`, `active`, `ended` and back to `idle`.
A second invitation receives `call.hangup` with the reason `busy`. The client
queues ICE candidates until it sets the remote SDP. After connection,
`CallSnapshot.via` reports `direct` or `relay`.

`VoiceChannelManager` handles voice channels. Its states are `idle`, `joining`,
`active`, `media-reconnecting` and `leaving`. `SfuSession` manages connections
in SFU mode. The UI subscribes to state snapshots and receives a `MediaStream`
for display.

## Audio, camera and screen sharing

- The microphone uses `voiceSettings.ts`. Noise suppression options include
  browser processing, RNNoise, GTCRN-based Cirvo and no filter. Cirvo's
  aggressive mode also enables browser noise suppression.
- The camera supports background blur through MediaPipe. If processing fails,
  the original video remains available. In a direct call, a screen share
  replaces the camera after source selection. A channel can carry both at once.
- `ScreenShareSession` handles capture and releases tracks in both call types.
  When Tauri capture is available, users can pick the source in Cirvo.
  The browser and the system picker use `getDisplayMedia`. On Windows,
  WASAPI captures screen audio separately. The client discards the original
  audio track returned by the system picker. A microphone test temporarily
  disables screen audio.
- A quality preset limits resolution, frame rate and bitrate. Changing it
  during sharing updates capture and sender settings. Smooth motion uses
  `maintain-framerate`, while sharp detail uses `maintain-resolution`.
  Codec negotiation runs at startup. Auto mode prefers VP9 at 1440p60
  when both ends support it.

## Media recovery

In a direct call and on each mesh connection, `PeerRecovery` waits five seconds
after `disconnected` or `failed`. The client can then restart ICE twice,
allowing up to eight seconds per attempt. It keeps existing tracks. A successful
connection or ending the call cancels the timers.

If the initial SFU connection fails, the client releases the new membership.
A signaling or ICE failure after connection moves it to `media-reconnecting`.
It requests a new ticket, tries to refresh ICE settings and rebuilds the
connections using the current local tracks. The initial 500 ms delay doubles
up to a maximum of 30 seconds.
