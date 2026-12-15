# Cirvo security

English · [Русский](overview.md) · [Documentation](../README.en.md)

Server services authenticate users and enforce access rules. The desktop
client uses reported permissions to display controls. The server checks
each operation when it runs.

## Accounts and sessions

- On the first start with an empty database, `core-api` creates the instance
  owner and a workspace from `CIRVO_BOOTSTRAP_*`. Startup stops for an ownership
  check if the database already contains users but has no instance administrator.
- Cirvo stores bcrypt password hashes. Protected HTTP endpoints require an
  access token. PostgreSQL records sessions, expiration and revocation.
  Refreshing a session rotates the refresh token and replaces its stored hash.
- Users can list active devices with `GET /api/v1/users/me/sessions`,
  revoke a specific session with `DELETE /api/v1/users/me/sessions/{sessionId}`
  or sign out everywhere with `POST /api/v1/auth/logout-all`.
- The API issues separate single-use tickets for `/ws` and `/sfu/ws`.
  Each ticket expires after 30 seconds and identifies the service, user and
  session. An SFU ticket also identifies the channel and `membershipId`.
  Both services reject connections from inactive sessions and accounts
  that require a password change.

## Channel visibility

A workspace combines the permissions of assigned roles. Category, channel
and individual overrides refine the result. Viewing a thread requires access
to its ancestors. See the [permission model](../api/permissions.md) for rule
precedence and owner privileges.

The shared `channel.view` check applies to HTTP requests, live delivery, event
replay, typing indicators and SFU admission. Reconnecting after access has
been revoked does not reveal the channel's history. Notifications containing
message excerpts also respect current channel access.

## Voice and screen sharing

| Recipient | Available information |
| --- | --- |
| Anyone who can view the channel | Participants, joins and departures, microphone and headphone icons, server restrictions |
| An active session in the room | Addressed `voice.state` messages and negotiated media. The client can highlight the current speaker in the room |
| Participants in a direct call | `call.*` signals for their call, subject to active sessions and a shared workspace |

The `voice.audio_updated` payload contains only `membershipId`, `selfMuted`,
`selfDeafened` and `audioRevision`. The server checks access on live delivery
and replay. Updating those switches requires a matching session and `leaseOwner`
for the caller's current membership. The event excludes speech activity,
microphone test details, media tracks and screen selections.

Moderation has its own controls. The SFU blocks outgoing audio for a server
mute and incoming audio for a server deafen. It rechecks active sessions,
membership and access every five seconds. A departure closes the connection
for that specific membership. In mesh mode, a server restriction prevents
joining and ends the affected membership.

The `sub.screens` selection controls screen video and audio delivery to one
viewer. Room access is checked separately. See the [call architecture](../architecture/realtime-and-calls.en.md)
for compatibility with older versions.

## Operations

The public [single-node configuration](../runbooks/single-node.en.md)
uses Caddy for HTTPS and WSS. The SFU media port and TURN relay require
separate configuration. Secrets come from the deployment environment.
The audit log records administrative actions, including voice moderation.

To report an issue, follow the [security policy](../../SECURITY.md).
