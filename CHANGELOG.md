# Changelog

English | [Русский](#история-изменений)

This log follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[SemVer](https://semver.org/). The app version is stored in three files
(`apps/desktop/package.json`, `apps/desktop/src-tauri/tauri.conf.json`,
`apps/desktop/src-tauri/Cargo.toml`) and must match the release tag.

## [Unreleased]

## [0.8.0] — 2026-12-16

The first stable 0.8 release includes the interface, personal call cards, music and voice improvements from [0.8.0-alpha.7](#080-alpha7--2026-12-15) and the following changes.

- **Music bot.** Disconnecting Lyra and immediately leaving no longer leaves a ghost in the sidebar or the call. A repeated disconnect checks the room before reporting a conflict and leaves any new session alone.

- **Server icons.** Use the pencil on the icon to crop, zoom or fit the full image. Both shapes used in the server list have live previews.
- **Voice controls.** Signal bars replace a progress indicator once connected. Click them to open **Connection quality** without leaving the call. The panel shows latency and outgoing audio packet loss and follows the sidebar width. Hover over **Mute channel** to choose a duration. **Cirvo Focus** is the recommended default for noise suppression. Saved choices are preserved.
- **Windows screen sharing.** The Cirvo picker uses Windows Graphics Capture for a selected window and hides the yellow border when Windows allows it. Any fallback stays on the selected window. Each available share has its own tile. Click **Watch** to open it.
- **Alerts.** Background messages can play a sound and update the Windows taskbar badge. Mute a channel for 15 minutes, 1, 3, 8 or 24 hours, or until you unmute it. The previous notification level is retained.
- **Voice and chat.** Microphone processing can switch during a call. Reconnecting coalesces repeated channel and category updates. Adding an account to a server from the admin panel now posts the same welcome message as joining by invitation.
- **Interface.** Settings hide the floating music player without stopping playback. Long titles can use two lines. Simplified duration sorting, role selection, audit filters and code block controls.
- **Bot artwork.** Cirvo and Lyra have new avatars and landscapes. Use **Admin panel → Bots** to choose, upload or reset each image independently. The corner of an assistant reply matches the selected landscape. Lyra’s music gently lights the observatory and clouds. Existing preset selections are preserved.
- **Upgrade.** Back up the server and [apply all migrations through `000072`](docs/runbooks/single-node.en.md#upgrade-to-08). From the preview, apply `000071` and `000072` before updating `core-api` and `worker`.

## [0.8.0-alpha.7] — 2026-12-15

Windows preview. Back up your data and [upgrade the server](docs/runbooks/single-node.en.md#upgrade-to-08) before trying the new client.

### Interface and profiles

- **Appearance.** Choose from 22 themes, including ten illustrated scenes. Horizon is the default for new installations. Settings, pop-up menus and emoji pickers follow the theme. Adjust sidebars and chat opacity separately, save favorite looks, schedule a day and evening look or keep a separate look per server.
- **Profile and settings.** Preview profile details, media, frames, effects, message cards and widgets together. Save or discard the draft as a whole. Account security has its own page. Voice and video controls are grouped by task. Role colors and the user strip are easier to read over personal wallpapers.
- **Personal call cards.** Choose a banner, your own image or GIF, a gradient or one of ten designs. Your card follows your profile in voice channels and direct calls. The profile editor keeps collections open between previews and lets you remove a style while keeping your banner.
- **Profile and status.** Choose a mode, duration and message in one card. Select **Done** to apply them together. Editing only the message keeps the existing timer. The logout dialog shows which account you are leaving and focuses **Cancel**.
- **Sidebar and settings.** Voice indicators share space to keep names readable. A speaking participant has a tinted row and an avatar ring. Look for musical notes above your profile to open the player. Server, channel and bot settings show a still of the selected wallpaper. Locked permissions have their own indicator.
- **Readability and interaction.** Menus, emoji, settings dialogs and the player conceal text underneath. Light controls and selected items have clearer contrast. Switching themes and refocusing settings no longer resets the view. Try the camera in its own preview area. Sound sets change notifications and calls as well as voice cues. Lyra and the assistant have new profile art.
- **Performance.** Menus reuse unchanged message rows and avoid redundant layout work. Syntax highlighting loads when needed. The desktop bundle includes only the country flag format used by the app.

### Voice, video and screen sharing

- **Voice channels.** Start and stop watching individual screens, watch all or return to voice only. Automatic viewing is optional. The updated SFU stops forwarding unselected screen video and audio. In direct peer connections, both ends need the new client for bandwidth savings. Camera and voice stay connected. Members with channel access can see mute and deafen states. Only people in the room see who is speaking.
- **Screen settings.** Choose the same quality preset in settings and in a call. A preview shows dimensions, frame rate and bitrate limit. Changing quality updates a running share.
- **Windows screen sharing.** After a temporary loss of desktop duplication, Cirvo retries capture on the selected monitor. Persistent changes in resolution may still require restarting the share.
- **Microphone test.** Listen to your processed voice through headphones and adjust input gain live. During the test, Cirvo mutes both directions of call audio and pauses outgoing screen audio. Stopping restores the previous mute and deafen state.
- **Voice shortcuts on Windows.** Choose **In Cirvo** or **Global** for each voice command. Single keys now work in the background during a conversation without taking the key away from a game. Local push-to-talk closes the microphone when Cirvo loses focus.
- **Voice and appearance settings.** The filter cards explain the difference between Enhanced and Double. Screen settings show the preferred codec for the selected quality. Profile status stays above the avatar and wallpaper controls are easier to see.
- **Voice rooms and roles.** Deafening shows both microphone and headphone icons. The green tile outline marks speech. Role and channel permissions now display a translated label for `channel.view`.

### Chat and channels

- **Unread messages.** The divider marks the first message you missed while away or reading earlier history. Live replies at the bottom of the active conversation no longer trigger it.
- **Navigation and threads.** Returning from direct messages remembers the last channel. Message placeholders keep the layout steady during loading. Dragging a voice participant shows their name and avatar. A thread creator or moderator can delete the thread and its replies while keeping the original post.
- **Finding messages.** Navigate pins and search results with the keyboard. The audit log groups events by day and distinguishes the visible CSV from the full export.
- **Servers and channels.** Create a server and edit its suggested short address in one dialog. Preview the server name before joining by code. A category or channel appears once even when the live event arrives before the creation response.
- **Channel order.** Reordering channels within a category updates the sidebar without refreshing everyone’s permissions. Update both the client and core-api for the full fix. Moving between categories still refreshes inherited permissions.

### Music, sounds and assistant

- **Music.** The bot has a profile, a separate local volume curve and an editable name, initially Lyra. Read full track titles before adding them, track downloads, filter the library and scroll short queues more precisely. Catalog errors now offer a compact retry button. Owners can configure saving and attribution separately and remove eligible downloads after confirmation. Files added outside Cirvo remain read-only.
- **Playback controls.** Scrubbing previews the target time under the title. Releasing the slider or arrow key seeks once. Esc cancels. An updated server rejects a late seek when playback changes, including two copies of the same track.
- **Music and voice.** The instance owner can choose a static Vinyl or Orbit banner or a sound-reactive Spectrum or Wave banner. Decorative motion stops when Cirvo loses focus. Speaker indicators keep updating in the visible window.
- **Sounds and assistant.** Preview event sounds, choose a sound set and adjust groups or individual events. The instance owner can select and save the Ollama model for replies without loading it into memory. Loading it in advance is optional.

### Administration and updates

- **Server controls.** Use the tabs across the top of server, channel and admin settings. In restricted channels, choose roles and individual members in sequence. To delete a channel or server, confirm its current name. The audit log keeps the date range together. Metrics show file usage even when there is no quota.
- **Friends and administration.** Add a friend by username with or without @. The form opens under a fixed header. Channel, server and admin panels share themed controls. Review user activity, file quotas, database size and the music library in Metrics.
- **Updates.** Settings → Server shows the installed desktop version and lets you check for a newer version hosted by your server.
- **Server upgrade.** Apply migrations through `000070` and rebuild core-api, realtime, SFU, worker and the optional music catalog. See [single-node deployment](docs/runbooks/single-node.en.md#bots) for the cache setup and owner controls.

## [0.6.3]

- **Voice rooms.** Landscape tiles center the last row. Screen shares and Cirvo picture-in-picture show the presenter's name without a live badge. The sidebar highlights speakers in your room and shows available microphone and headphone states. The microphone meter explains that others can still hear you. Taller music windows show more search results.
- **Known limitations.** Switching to a full-screen game can interrupt capture on some PCs. Try a borderless window or the system picker. Enhanced noise suppression can change voice timbre. Try RNNoise if speech sounds muffled.
- **Smart animations.** Avatars and frames animate on hover, in an open profile and while speaking. Background windows pause decorative motion and inline GIFs. Smart replaces the previous always-on default. Hover-only and static preferences are preserved.
- **Screen sharing.** Direct calls and voice channels use the same capture settings and support live preset changes. Smooth mode prioritizes frame rate. Sharp mode preserves detail. Auto prioritizes detail at 1080p60 and above. Direct calls now include video diagnostics.
- **Voice.** Active direct calls and individual mesh connections can recover from short interruptions. Moving between channels plays a single cue. Update both clients for connection recovery.
- **Local preview.** Switching away pauses your own screen preview in calls, channels and chat while the stream continues. Video diagnostics show source and send frame rates over the last 30 seconds when available.
- **Microphone.** Noise suppression, echo cancellation and automatic gain control can change during calls. Enhanced uses GTCRN, with RNNoise still available separately. The test meter uses the selected filters. Existing intensity settings are preserved.
- **Images.** Concurrent image requests share downloads. Thumbnails and animation stills share a bounded cache.
- **Appearance.** Themes, avatar frames, effects and message cards now share catalog controls. Going back restores scroll position and keyboard focus.
- **Documentation.** Added the [English documentation index](docs/README.en.md) and [local development guide](docs/runbooks/local-development.en.md). No server update or database migration is required when upgrading from 0.6.2.

## [0.6.2]

- **Presence.** Hover over a status option to pick a duration of 15 minutes, 1 hour, 8 hours, 1 day or 3 days. Click to set it indefinitely. A timed status returns to Online when it expires. Only your account sees the expiry time.
- **Language.** Switching between English and Russian refreshes the open music player, settings, direct messages, server administration, audit log and tooltips. System messages, built-in role names, notifications, emoji search, and network and media errors follow the selected language.
- **Picture-in-picture on Windows.** The compact Cirvo window stays above other apps and can be dragged by its caption. Hover to see who is sharing, the Live label, and the button that returns the video to its tile. While the window is open, the tile indicates where the video is playing. Screen-share audio plays once through the main client.
- **Screen sharing and voice controls.** The pin tooltip explains that pinning keeps a share enlarged for you. The diagnostics overview shows incoming and outgoing resolution and frame rate. RTT, NACK, PLI and other metrics are in **Technical details**. Participant tiles distinguish a muted microphone from deafened audio, including moderation and personal mute indicators.
- **Leaving voice channels.** If you leave while media setup is still running, Cirvo releases the voice session so you can connect to another channel. This also fixes a stale participant entry caused by a leave request that never reached the server.
- **Sounds and volume.** Join and leave cues are louder and longer. Each voice channel can choose, preview or silence them independently. Microphone and deafen controls play distinct local cues. Message and mention sounds and incoming ringtones were refreshed. **Notifications** has one volume slider for those sounds and voice cues, with a default of 80%. **Voice & Video** supports up to 200% output for voices and screen-share audio.
- **Chat and 18+ channels.** User mentions and the assistant command are highlighted as you type. The assistant icon sits in the same row as emoji and send. Text and voice channels show a high-contrast 18+ badge in the sidebar and header. The first visit shows an age confirmation, including when you double-click a voice channel to join.
- **Channel settings and permissions.** Name and topic counters sit beside their labels. The channel settings and Voice & Video screens use less space and fewer technical hints. **Bypass slow mode** is a separate role permission. The migration grants it to roles with message moderation in their base permissions.

Self-hosted servers upgrading from 0.6.1 should apply migrations `000061` through `000063`, rebuild and restart `core-api`, and update the desktop client. See the [server upgrade guide](docs/runbooks/single-node.md#обновление).

## [0.6.1]

- **Profile images.** Server cleanup could remove an avatar or profile banner that was still in use. Both routine cleanup and storage quota enforcement now preserve profile images, server icons and custom emoji.

Self-hosted servers upgrading from 0.6.0 should rebuild and restart `core-api` and `worker` from this release. Images lost before the update can be restored from a backup or uploaded again.

## [0.6.0]

- **Joining voice channels.** Fixed a missed join event that could leave an existing participant unable to see someone who had just connected. Cirvo now checks the member list against the server and restores the missing participant without a manual rejoin. Muting the microphone before joining also carries into the call.
- **Screen sharing on Windows.** Pick a monitor inside Cirvo and share it through native DXGI capture. For 1440p60, the client adjusts playback buffering and asks WebRTC to preserve resolution. The voice server now requests a fresh screen frame when a viewer joins or needs to recover, avoiding periodic interruptions on healthy streams. Sender and viewer statistics are available in **Voice & Video**.
- **Server settings and admin panel.** Channel settings and the admin panel keep their size while tabs load. The welcome channel is set in **Overview**. Channel access has a single audience selector for roles and people. Administrators can delegate role management for lower-ranking roles. The admin panel also shows online status and music library disk usage.
- **Profiles and chat.** Send a direct message or edit a private note from a member’s profile. Cropped GIF avatars retain their animation. Assistant messages now support replies, reactions and pins, and quotes update when the original message is deleted.
- **Notifications and emoji.** Personal alerts appear on the direct messages icon, and channel mentions appear on the relevant server icon. Choose separate sounds for messages and incoming calls. Custom server emoji, including GIFs, can be used in messages and reactions.
- **Music player.** The progress bar resets when a track starts and its fill follows the playhead, including after leaving the voice channel or disconnecting the bot.

Server operators upgrading from 0.5.0 should apply migrations through `000060` and rebuild the services using the [deployment guide](docs/runbooks/single-node.md).

## [0.5.0]

- The floating voice-channel player has one search for local and online tracks, a scrollable queue with cover art, individual removal, and a Play now action. The optional online cache reuses audio and album artwork on the server.
- Long recordings can play past 25 minutes. The layout leaves room for the song title at the smallest desktop player size.
- Choose English or Russian before connecting to a server. Screen sharing on Windows reuses capture buffers and excludes the client's audio from system loopback where supported.

Server operators upgrading from 0.4.1 should apply migrations through `000054` and rebuild the API, SFU and optional music catalog. See the [deployment guide](docs/runbooks/single-node.md).

## [0.4.1]

To update the server, apply migrations through `000052` and rebuild the server
services. Showing the assistant’s new phases requires compatible versions of
`core-api`, `realtime`, and the client. See the [deployment guide](docs/runbooks/single-node.md#обновление) for the update procedure.

### Added

- The voice channel member menu lets you adjust personal audio, move a member, assign an available role, or disconnect them. Moderator actions depend on permissions. You can also move or disconnect the music bot.

- The camera and screen sharing can run simultaneously in a voice channel. Clicking a screen share enlarges it and keeps participants visible below. You can open the share in a mini window or right-click it to adjust its volume locally.
- Before the camera turns on, a private preview opens with device and blur options. Your own video stays visible in the corner when you switch to text chat.
- The sign-in screen, connection settings window, and app icon use the mark from the Cirvo header. On Windows, automatic capture opens Cirvo’s source picker, including 60 fps presets.

- The profile editor lets you choose how your messages look. Voice channels use your personal background, and a preview next to the sliders in Settings shows how the panel will look.

- New installations default to the Eclipse theme. Themes with backgrounds support local images, GIFs, and videos as well as panel transparency and blur. Windows has a thin frame with the workspace name. The channel sidebar can be collapsed, and the profile editor includes appearance presets and previews for frames and effects.
- You can paste files, screenshots, and GIFs from the clipboard into channels and direct messages. `Shift+Enter` adds a new line. Code blocks can be collapsed, copied, and downloaded as text.
- The text assistant has its own role and profile card. It stays online when its managed Ollama model is unloaded and loads the model on demand. A line above the composer shows when the model is loading and when a reply is being prepared in the current channel. Replies stand out in the message feed and support headings, lists, and code. The owner can change or unload the model manually, or disable the assistant. Ollama frees memory after 20 minutes of inactivity.
- The music bot plays a shared queue from the connected media library. Pausing and seeking affect the entire voice channel. Each listener can adjust their own volume.
- Members can switch voice channels directly while keeping their microphone settings. They can also adjust other members’ volume from the channel list. Moving other members requires a separate role permission.

### Changed

- The line above the composer separately shows who is typing and what the assistant is doing. The generation budget has increased to 32,768 tokens. For managed models, Cirvo uses the actual available context window and reserves space for the question.
- The “Channel Music” button has its own row below the connection panel. When the sidebar is collapsed, it is available in the voice channel header.
- The assistant’s profile card opens next to its name or avatar. Clicking outside the card returns to the chat.

- Notifications are marked as read when viewed. Automatic presence accounts for time without input in the Windows session and whether the user is in a voice channel or a direct call. The presence mode and status text are saved separately.
- Public registration creates a regular user account. Bot management is available to the installation owner.

### Security

- Updated Pion DTLS, which authenticates call participants, and the ZIP library the Windows client uses to install updates.

### Fixed

- In fullscreen screen sharing, the exit button appears at the bottom center. The video dims slightly while the button is visible, and the button and dimming disappear together. Escape also exits fullscreen.
- On Windows, the pinned shortcut and Cirvo’s open window group share one icon. Updates preserve the pinned shortcut’s position.

- When the client crashes, the server removes the ended voice connection from the participant list. When viewing a channel without video, the avatar, name, profile highlight, and join button match the selected theme.

- After sign-in or reconnection, the client restores “Online” when the user is active if “Idle” was set automatically.
- Channel, thread, and direct message headers leave room for their buttons. Following a mention from a direct conversation opens the correct channel list. Selected files stay in the original chat’s draft even if the user switches chats during upload.
- Forms preserve input after an error, and the profile immediately shows the saved description and images. The Sessions tab lets you retry the request. Restored keyboard access to settings and search results, navigation to the previous unread channel, and automatic hiding of stopped camera previews.
- In direct calls, “Deafen” turns off all incoming audio and the other participant’s volume can be increased to 200%. If only one camera is on, only its video is shown. Starting a call from a profile closes the card. The microphone is restored after undeafening, and Windows screen sharing excludes your own audio.
- Fixed creating workspaces with Cyrillic names, the category menu, welcome channel selection, invitations from the channel menu, and icon updates. Permission, role, and user tables fit in narrow windows. The new order is saved when you drag channels, categories, or roles.
- After signing in or switching workspaces, the client finishes syncing and displays events received during loading.
- The screen sharing dialog opens on an available tab. Pressing `Enter` on “Cancel” closes the dialog, and focus is preserved after selecting a source.
- A standalone `---` in an assistant reply renders as a horizontal rule.
- The assistant saves long replies in full within the increased budget. When the limit is reached, the chat shows why generation stopped. Each request is handled separately.


## [0.3.2] — 2026-10-28

Some fixes require a server update. Apply migration `000043` (`run --rm migrate`) and rebuild `core-api`, `realtime`, and `sfu`.

- The new icon and startup screen use a flat design without gradients, with a V threaded through a C-shaped ring (“Circle and Voice”). The sign-in screen matches, and the profile card, avatar, status indicator, and status selector are aligned.
- A single smiley button opens the full emoji picker for reactions. You can also react with custom text up to 24 characters. The server no longer decodes reactions containing `%` or `/` twice.
- The server stores whether Idle was set automatically (migration `000043`). The client retries restoring “Online” while the user is active, counts mouse wheel input as activity, and reads the status again after reconnecting.
- The server no longer closes idle WebSocket connections every 60 seconds. The “Connection lost” banner appears only after more than 4 seconds of disconnection and preserves fullscreen streams, settings, and composer text.
- Screen share tiles fit without cropping. You can pin a stream, view multiple streams in a grid, or go fullscreen with controls overlaid on the video.
- Right-clicking a participant or stream tile opens the “Voice” and “Stream Audio” volume controls (0–200%). Screen share audio uses a separate stream, and voices no longer play twice.
- `core-api` no longer disables uploads indefinitely if MinIO is unavailable at startup. It retries the storage connection in the background with increasing delays of up to 30 seconds and on every attachment request, without requiring a container restart. Temporary outages return `503 service_unavailable` with a clear message. Missing `MINIO_*` configuration has its own response. `/readyz` includes a `storage` field (`ready`, `unavailable`, `not_configured`) and keeps the existing `status` field. The client shows a Russian message in place of “object storage is not configured (internal_error)”.
- Screen sharing supports 1440p60 (up to 18 Mbps) and 4K30 presets, with higher bitrate limits (up to 10 Mbps for 1080p60).
- Screen sharing offers “Smoothness” and “Clarity” priorities (contentHint, degradationPreference) and lets you choose the codec and capture method. Demanding presets use H.264 with fallbacks. For 60 fps and resolutions above 1080p, Auto uses system capture to avoid the substantially lower frame rate and added latency of Tauri’s JPEG pipeline.
- The revised Tauri capture pipeline passes the preset frame rate to Rust and paces frames by deadline. It looks up the source once and sends frames over binary IPC without base64 encoding or duplicate frames.
- The SFU enables Pion interceptors for NACK (with a 4,096-packet buffer), TWCC, and RTCP reports so publishers can estimate network capacity. It forwards viewers’ PLI and FIR messages to the publisher, reduces periodic PLI to once every 5 seconds, and uses 8 MB UDP socket buffers.
- Voice settings show diagnostics for frame rate, bitrate, packet loss, RTT, jitter buffer, encoding time, and quality limitation reasons, with hints (see section 6 of `docs/runbooks/diagnostics.md`).

## [0.3.1] — 2026-10-28

This is the first release under the Cirvo name built from the public repository. There are no functional changes since 0.3.0.

### Changed

- The project was renamed from RuCord to Cirvo. Environment variables (`RUCORD_*` → `CIRVO_*`), the Go module path, the client name, and the client identifier (`com.cirvo.desktop`) were renamed.
- Services still accept `RUCORD_*` and log a warning. Compose files use the new names exclusively. When updating, run `sed -i 's/^RUCORD_/CIRVO_/' deploy/.env` (see the update section in `docs/runbooks/single-node.md`).
- The Postgres database and user, MinIO bucket, default TURN credentials, and local Docker image names were kept for compatibility with existing data.
- The new identifier makes the client a separate application. Uninstall the old version and use the new installer, since automatic updates from the old version will fail. You will need to enter your sign-in tokens and local settings again.

## [0.3.0] — 2026-10-10

- A compact profile card opens next to members, message authors, friends, and call participants. You can edit your own profile, manage your status, and navigate with the keyboard.
- Presence is consistent across panels, friends, and DMs. Invisible status syncs privately between your devices. Presence handles multiple connections and preserves manually selected statuses when automatic Idle would normally activate.
- Voice has a responsive stage, controls along the bottom, a connection panel above the profile, and shared microphone and headphone state. Status updates preserve video and the position in message history.
- Settings fixes include clipped profiles and role editors, permission table layout on window resize, keyboard input for dropdowns, and focus trapping within dialogs. Color and date pickers now match the app’s style.
- The client explicitly requests microphone permission, refreshes the device list when devices or permissions change, and shows disconnected devices. Closing Settings stops test streams, including ones that arrive after it closes.
- Tauri delivers system notifications without asking for permission at sign-in. Notification history and recipients are filtered by current access. Migration 000042 fixes `@everyone` delivery.
- The server uses a unified permission check. Clients update after role or restriction changes. Private events are filtered when broadcasting and reconnecting, and SFU access is rechecked. Search, unread messages, and attachment links honor effective channel access. Child threads require access to the parent channel, and voice signaling checks current permissions and participating sessions.
- The documentation clarifies the current version, update delivery, and the differences among TLS, update signatures, and Authenticode.

## [0.2.0] — 2026-10-09

- Calls process SDP and ICE in the order received. Answering quickly waits for the offer, and cancelling releases that wait. Turning on the camera no longer sends an active call back to the connecting state. Denied microphone access no longer leaves an unfinished call entry.

### Added

- Windows stores sessions in the OS Credential Manager, opens external HTTP(S) links in
  the system browser, and uses a restrictive CSP.
- Signed updates are served from a self-hosted HTTPS server with Cirvo authorization.
  The GitHub repository is used to build and distribute releases.
- The history API supports `around`, `after`, and a cursor with a UUID to distinguish identical timestamps.
- Repeatable benchmarks and browser checks cover the composer, history, settings, video,
  layout, RNNoise, and MediaPipe.

### Changed

- The interface is split into modules for state, screens, settings, and actions.
- The DOM renders a window of 200 messages. Message events update the affected rows,
  and presence and voice update their own areas. Drafts, focus, scroll position,
  and video elements are preserved.
- Realtime and SFU WebSockets accept only single-use tickets. URLs exclude long-lived
  tokens, and ticket requests retry with backoff.
- Backup and restore support explicit paths to env, Compose, and override files.
- Call video appears when a video track is available and leaves the composer accessible.
  Mentions are legible in the light theme.


## [0.1.1] — 2026-10-08

The first version for testing with a small group. It provides reliable connections
to your own server, lets admins create users, and runs voice without external services.

### Added

- The update signing public key is stored in `tauri.conf.json`.
- Added `windows-client.md` for installation and connection, and rewrote the
  `diagnostics.md` and `desktop-release.md` runbooks.
- Added issue and PR templates, `SECURITY.md`, Dependabot, and `CODEOWNERS`.
- Administrators can create users through `POST /api/v1/server/users`. It issues a
  temporary password, adds the user to a workspace, and records the action in the
  audit log. Users must change their password first. Until they do, the API returns
  `403 password_change_required` except when changing the password, calling
  `GET /users/me`, or signing out. The same restriction applies to realtime and
  SFU WebSockets. Changing a temporary password revokes the user’s other sessions.
  Passwords longer than 72 bytes are rejected. This previously returned 500 on
  password change. These changes use migration `000041`.
- The unauthenticated `GET /api/v1/server/public-config` endpoint reports whether
  registration is open.
- The client’s Server tab lets you set the address, check connectivity, and switch
  servers. The “Server unavailable” screen offers a “Retry” button. The client
  warns about insecure `http://` connections.
- Client tests cover `HttpClient` timeouts, network errors, token refresh, and `serverConfig`.
- The admin panel’s “Create User” form shows the temporary password once. The client
  prompts users to change a temporary password and hides the Registration tab when
  server registration is closed.

### Changed

- The shared `accountrules` package defines email, username, and password rules
  previously duplicated in `auth` and `bootstrap`.
- The admin panel accepts attachment limits and storage quotas in megabytes
  where it previously used bytes. The “Open registration” label sits next to its checkbox.
- Server requests time out after 15 seconds, with 120 seconds for uploads. The
  client retries a GET once when the server is unavailable.
- Network failures or 5xx server errors on startup no longer sign the user out.
  Sessions are cleared only after a 401 or 403 response. Refreshing a token preserves
  tokens when the network or server fails.
- The connection screen verifies that `/readyz` at the supplied address returns
  `ready`. It times out after 8 seconds and displays distinct
  messages for a timeout, network outage, unexpected response code, or a server
  that is not running Cirvo.
- Removed internal task codes and the “Advanced” placeholder from the client.
- The active call panel leaves the composer and user panel accessible. The usable
  window height during a call is reduced by the height of the panel.
- Relative SFU addresses such as `/sfu/ws` resolve against the server address.
- The client shows clear messages when microphone access is denied, when a device
  cannot be found, or when it is busy. The denial previously appeared as “Permission denied (0)”.
- Invitations can expire after one hour, one day, seven days, or 30 days. The list
  shows the expiration time and marks expired invitations. An empty list displays
  a message when all invitations have been revoked.
- The session list labels sessions “Windows · Edge / WebView2” or “Cirvo app”
  in place of the raw User-Agent.
- Enter creates a channel in the channel creation dialog, and the title changes
  with the channel type. Esc closes the pinned messages dialog, which no longer flickers.
- Fixed extra button padding that clipped the name in the user panel. The left
  sidebar and call panel now follow the light theme.
- Updated client, Rust shell, Go service, and GitHub Actions dependencies.
  TypeScript 7 uses relative paths without `baseUrl`. The Go workspace and Docker
  builds require Go 1.26+.
- CI checks the Windows Tauri build without publishing a release or signing the installer.
- `desktop-release.yml` builds Windows by default. It supports manually selecting
  a platform, verifies that the version matches the tag, and includes installation
  instructions in the release notes.
- Corrected the documentation to show that Go services run in containers. Added
  the SFU and TURN variables, CORS for the Windows client, and update and backup procedures.
- Removed three unused variables from `deploy/.env.example`.
  They were `CIRVO_UPSTREAM_HOST`, `CIRVO_API_BASE_URL`, and `CIRVO_REALTIME_URL`.
- Replaced the public IP address and domain in the documentation with placeholders.
- Removed the unsupported `internet-facing` profile, including the
  `deploy/internet-facing` directory, environment constant and type, and runbook.
  `single-node.md` covers public deployments.
- `deploy/single-node` no longer forwards `443/udp`. HTTP/3 is disabled in the Caddyfile.
- All modules use Go 1.26, and `.gitattributes` specifies LF line endings.
- `desktop-check` also runs `tsc` and client tests. `smoke` uses Node 22.
- `desktop-release` skips automatic builds for tags with a suffix such as `v0.1.1-test`.
  The first step rejects empty or nonexistent tags.
- Dependabot excludes major updates for npm, Cargo, and Go modules.
- Voice channels and calls no longer contact Google’s public STUN service. When
  `ICE_STUN_URLS` is empty, `core-api` derives the STUN address from `ICE_TURN_URLS`,
  so the same coturn instance answers. If the server does not provide
  `/api/v1/media/config`, the client shows “Voice unavailable” and does not fall
  back to an external server.
- MinIO and mc are built from source with `deploy/minio/Dockerfile` and the commits
  pinned in `MINIO_REF` and `MC_REF` for `deploy/local` and `deploy/single-node`.
  Public images are no longer downloaded. CI builds the same commit and caches
  the binary. The separate `minio-image` workflow verifies the image builds.

## [0.1.0]

The first working version includes authentication and sessions, workspaces, roles
and permissions, text channels with attachments and reactions, threads and a forum,
direct messages, friends, invitations, an audit log, an admin panel, voice channels
(mesh and SFU), video, screen sharing, noise suppression, and a Tauri desktop client
for Windows. Single-node deployment runs in Docker with Caddy and coturn.

---

# История изменений

[English](#changelog) | Русский

Журнал следует [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/) и
[SemVer](https://semver.org/lang/ru/). Версия приложения хранится в трёх файлах
(`apps/desktop/package.json`, `apps/desktop/src-tauri/tauri.conf.json`,
`apps/desktop/src-tauri/Cargo.toml`) и должна совпадать с тегом релиза.

## [В разработке]

## [0.8.0] — 2026-12-16

В первый стабильный выпуск 0.8 вошли новый интерфейс, личные карточки звонка, обновления музыки и голоса из [0.8.0-alpha.7](#080-alpha7--2026-12-15-1) и следующие изменения.

- **Музыкальный бот.** Если отключить Lyra и тут же выйти из голосового канала, карточка бота исчезнет и из списка участников, и из звонка. При повторном отключении клиент проверяет состав канала и сохраняет новую сессию бота, если его уже вызвали снова.

- **Иконка сервера.** Карандаш виден поверх изображения. При выборе файла можно изменить масштаб, сдвинуть картинку или вписать её целиком. Предпросмотр показывает обе формы иконки в списке серверов.
- **Управление голосом.** После подключения круговой индикатор сменяется столбиками с подсказкой «Подключён». По нажатию открывается панель «Качество связи» с графиком задержки и потерями исходящих аудиопакетов. Просмотр графика больше не прерывает разговор. Срок отключения уведомлений появляется при наведении на «Заглушить канал». Рекомендуемый режим шумоподавления **Cirvo Focus** выбран по умолчанию. Сохранённые настройки остаются в силе.
- **Демонстрации в Windows.** При выборе отдельного окна Cirvo использует Windows Graphics Capture и убирает жёлтую рамку, если это разрешено в Windows. Резервный способ захватывает только это же окно. У каждой трансляции своя карточка. Кнопка «Смотреть» сразу открывает её крупно.
- **Уведомления.** В фоне сообщения могут сопровождаться звуком и счётчиком на панели задач Windows. Канал можно заглушить на 15 минут, 1, 3, 8 или 24 часа либо до ручного включения. Предыдущий режим уведомлений сохраняется.
- **Голос и чат.** Обработку микрофона можно переключать во время разговора. При восстановлении связи клиент объединяет повторные изменения каналов и категорий. При добавлении нового участника через админ-панель теперь отправляется такое же приветствие, как при входе по приглашению.
- **Интерфейс.** При открытии настроек плеер скрывается, музыка продолжает играть. Длинное название трека занимает до двух строк. Упростили сортировку по длительности, выбор ролей, фильтры журнала и работу с блоками кода.
- **Оформление ботов.** У Cirvo и Lyra появились новые аватары и пейзажи. В разделе **Админ-панель → Боты** можно выбрать, загрузить и сбросить каждое изображение отдельно. В углу карточки ответа ассистента виден выбранный пейзаж. На двух фонах Lyra музыка плавно меняет освещение обсерватории и облаков. Прежний выбор баннера сохраняется.
- **Обновление.** Сделайте резервную копию сервера и [примените все миграции по `000072`](docs/runbooks/single-node.md#обновление-до-08). При переходе с предварительной версии примените `000071` и `000072` до обновления `core-api` и `worker`.

## [0.8.0-alpha.7] — 2026-12-15

Предварительная версия для Windows. Перед обновлением сделайте резервную копию и [обновите сервер](docs/runbooks/single-node.md#обновление-до-08).

### Интерфейс и профили

- **Оформление.** В каталоге 22 темы, в том числе десять иллюстрированных. При первом запуске выбрана тема «Горизонт». Настройки, меню и выбор эмодзи следуют теме. Для боковых панелей и чата можно задать разную прозрачность. Появились избранные стили, расписание и оформление для отдельного сервера.
- **Профиль и настройки.** Данные профиля, фотографии, рамки, эффекты, карточки сообщений и виджеты можно посмотреть вместе до сохранения. Черновик сохраняется и отменяется целиком. Безопасность аккаунта вынесена в отдельный раздел. Настройки голоса и видео разделены по задачам. Имена с цветом роли и имя в нижней панели легче читать на личных обоях.
- **Личные карточки звонка.** Баннер, отдельная картинка или GIF, градиент и десять готовых оформлений. Собеседники видят выбранную карточку в каналах и личных звонках. Каталоги профиля остаются открытыми при примерке. Стиль можно снять, сохранив баннер.
- **Профиль и статус.** Режим, срок и подпись можно выбрать в одной карточке и применить кнопкой «Готово». Изменение одной подписи сохраняет прежний срок. При выходе виден логин, по умолчанию выбрана «Отмена».
- **Боковая панель и настройки.** Индикаторы камеры, экрана и звука занимают меньше места рядом с именем. У говорящего подсвечиваются строка и кольцо аватара. Кнопку «Музыка» над профилем можно узнать по нотам. В настройках сервера, каналов и ботов виден один кадр выбранных обоев. Недоступные права отмечены замком.
- **Вид и управление.** Меню, эмодзи, диалоги настроек и плеер закрывают текст под ними. Улучшен контраст кнопок в светлой теме и выделения в коллекциях. Исправлены переключение тем и мигание настроек при возврате фокуса. У камеры появилась область предпросмотра. Набор звуков меняет также уведомления и звонки. У Lyra и ассистента обновилось оформление.
- **Производительность.** При открытии меню клиент сохраняет неизменённые строки чата и пропускает лишние пересчёты стилей. Подсветка синтаксиса загружается по мере надобности. В клиент входят только флаги того формата, который используется в приложении.

### Голос, видео и демонстрация экрана

- **Голосовые каналы.** Можно смотреть отдельные демонстрации, включить все или оставить только голос. Автопросмотр включается в настройках. Обновлённый SFU прекращает передавать зрителю видео и звук отключённых экранов. Для экономии трафика в прямом соединении участникам нужны обновлённые клиенты. Камера и голос продолжают работать. Состояние микрофона и наушников видно тем, у кого есть доступ к каналу. Кто говорит, видно только внутри комнаты.
- **Настройки демонстрации.** В настройках и в звонке используется один выбор качества. Карточка показывает разрешение, частоту кадров и предел битрейта. Качество можно изменить во время показа.
- **Демонстрация в Windows.** При временной потере доступа к захвату Cirvo пытается возобновить показ выбранного монитора. Если разрешение изменилось надолго, может потребоваться перезапуск демонстрации.
- **Проверка микрофона.** В наушниках слышен голос после обработки, усиление можно менять на ходу. Во время проверки отключены звук разговора в обе стороны и передача звука демонстрации. После проверки возвращается прежнее состояние микрофона и наушников.
- **Горячие клавиши Windows.** Для каждой голосовой команды можно выбрать «В Cirvo» или «Везде». В разговоре одиночная клавиша работает в фоне и остаётся доступной игре. В режиме «В Cirvo» рация сразу закрывает микрофон при потере фокуса.
- **Голос и оформление.** В настройках видно, какие фильтры применяются в улучшенном и двойном режимах и какой кодек в приоритете для выбранного качества экрана. Индикатор статуса виден поверх аватара. Кнопки управления фоном и стилями лучше читаются.
- **Голосовые каналы и роли.** При полном заглушении видны оба значка. Зелёная рамка карточки появляется во время речи. В настройках прав ролей и каналов добавлен перевод `channel.view`.

### Чаты и каналы

- **Непрочитанные сообщения.** Разделитель отмечает первое пропущенное сообщение, если вы отвлеклись или читали историю выше. В открытом чате у последних сообщений новые ответы приходят без разделителя.
- **Навигация и треды.** После личных сообщений открывается последний канал. При загрузке истории сохраняется расположение элементов. Рядом с курсором видно имя и аватар переносимого участника голосового канала. Создатель или модератор может удалить тред с ответами, сохранив исходное сообщение.
- **Поиск сообщений.** По закреплениям и результатам поиска можно перемещаться с клавиатуры. Журнал событий группирует записи по дням и различает выгрузку видимых строк и полный экспорт.
- **Серверы и каналы.** В одном окне можно задать имя и поправить предложенный короткий адрес сервера. При вводе приглашения виден сервер, куда вы вступаете. Новые категории и каналы больше не дублируются при одновременном получении события и ответа на создание.
- **Порядок каналов.** Перестановка внутри категории обновляет боковой список без повторной загрузки прав. Для полного исправления обновите клиент и core-api. При переносе между категориями наследуемые права проверяются заново.

### Музыка, звуки и ассистент

- **Музыка.** У бота появились карточка, отдельная шкала громкости и настраиваемое имя Lyra. Можно прочитать полное название до добавления в очередь, следить за скачиванием, фильтровать медиатеку и плавно прокручивать короткую очередь. У ошибки загрузки каталога появилась компактная кнопка «Повторить». Владелец отдельно настраивает сохранение и показ автора добавления. Скачанные через Cirvo записи можно удалить с подтверждением. Внешние файлы доступны только для чтения.
- **Перемотка.** При перетаскивании ползунка время под названием обновляется сразу. Отпустите ползунок или клавишу со стрелкой, чтобы перейти к выбранному моменту. Esc отменяет выбор. Обновлённый сервер отклоняет запоздалую команду при смене трека, даже если одна песня добавлена дважды.
- **Музыка и голос.** Владелец установки может выбрать для бота «Винил», «Орбиту» или реагирующие на музыку «Спектр» и «Волну». При потере фокуса анимации останавливаются, а подсветка говорящих в видимом окне продолжает обновляться.
- **Звуки и ассистент.** Можно прослушать сигналы, выбрать набор звуков, настроить группы и отдельные события. Владелец сервера может выбрать и сохранить модель Ollama для ответов без загрузки в память. Предварительная загрузка остаётся отдельной командой.

### Управление и обновление

- **Управление сервером.** В настройках сервера, канала и админ-панели появились верхние вкладки. Для доступа по списку роли и участники расположены друг под другом. Удаление сервера и канала подтверждается вводом названия. В журнале событий даты собраны в один фильтр. Метрики показывают размер файлов и при отключённой квоте.
- **Друзья и управление.** Заявку можно отправить по логину с @ и без него. Кнопка остаётся на месте. У настроек канала, сервера и админ-панели общее оформление. Метрики показывают активность пользователей, файловую квоту, размеры базы данных и медиатеки.
- **Обновления.** В «Настройки → Сервер» можно увидеть установленную версию клиента и проверить, доступна ли на сервере более новая.
- **Обновление сервера.** Примените миграции по `000070` включительно, пересоберите core-api, realtime, SFU, worker и подключённый музыкальный каталог. Настройка кэша и действия владельца описаны в [руководстве по развёртыванию](docs/runbooks/single-node.md#боты).

## [0.6.3]

- **Голосовые каналы.** Горизонтальные плитки выравниваются по центру. На демонстрации и в отдельном окне Cirvo осталось имя ведущего без плашки «В эфире». В списке канала подсвечиваются говорящие в вашей комнате и видны доступные состояния микрофона и наушников. Уточнили назначение индикатора микрофона. При увеличении высоты плеера видно больше результатов поиска.
- **Известные ограничения.** На некоторых ПК при переходе в полноэкранную игру захват может прерываться. Попробуйте окно без рамки или системный выбор экрана. Улучшенное шумоподавление может менять тембр голоса. Если речь звучит глухо, попробуйте RNNoise.
- **Умные анимации.** Аватары и рамки оживают при наведении, в открытом профиле и во время речи. В фоне декоративные анимации и GIF в переписке приостанавливаются. Прежнее «Проигрывать всегда» сменилось на «Умный». Режимы «Только при наведении» и «Никогда» сохраняются.
- **Демонстрация экрана.** В личных звонках и голосовых каналах действуют одинаковые настройки захвата. Пресет можно менять во время эфира. «Плавность» отдаёт приоритет частоте кадров, «Чёткость» сохраняет детали. «Авто» бережёт детали при 1080p60 и выше. В личных звонках доступна статистика видео.
- **Голос.** При кратких обрывах клиент пытается восстановить личный звонок или отдельное соединение в mesh. Для восстановления обновите оба клиента. При переходе между каналами звучит один сигнал.
- **Предпросмотр.** При уходе из окна показ своего экрана в канале, чате и личном звонке приостанавливается. Эфир продолжается. В статистике доступны замеры частоты источника и отправки за последние 30 секунд, если их сообщает WebView2.
- **Микрофон.** Режим шумоподавления, эхоподавление и автоматическое усиление можно менять во время разговора. В улучшенном режиме работает GTCRN. RNNoise доступен отдельно. Индикатор проверки учитывает обработку. Сохранённая интенсивность остаётся прежней.
- **Изображения.** Одновременные запросы одной картинки используют общую загрузку. Миниатюры и первые кадры анимаций хранятся в общем кэше с ограничением объёма.
- **Оформление.** Каталоги тем, рамок, эффектов и карточек сообщений получили единые кнопки. При возврате восстанавливаются позиция прокрутки и фокус клавиатуры.
- **Документация.** На английском доступны [оглавление](docs/README.en.md) и [инструкция по локальному запуску](docs/runbooks/local-development.en.md). При переходе с 0.6.2 обновлять сервер и базу данных не требуется.

## [0.6.2]

- **Статусы.** При наведении на пункт меню статусов можно выбрать срок на 15 минут, 1 час, 8 часов, 1 день или 3 дня. Обычный клик устанавливает статус бессрочно. Когда срок истекает, возвращается статус «В сети». Время окончания видит только владелец статуса.
- **Язык интерфейса.** Переключение между русским и английским обновляет открытый плеер, настройки, личные сообщения, админку, журнал аудита и подсказки. Системные сообщения, названия встроенных ролей, уведомления, поиск эмодзи и сообщения об ошибках сети и звонков используют выбранный язык.
- **«Картинка в картинке» на Windows.** Компактное окно Cirvo остаётся поверх других программ, его можно перетащить за подпись. При наведении видны имя ведущего, метка «Эфир» и кнопка возврата видео в плитку. Пока окно открыто, в плитке показано, где идёт воспроизведение. Звук демонстрации играет в основном клиенте в одном экземпляре.
- **Демонстрации и голосовые плитки.** Подсказка закрепления поясняет, что выбранная демонстрация остаётся крупной только у вас. В диагностике сразу видны разрешение и FPS отправки и приёма. RTT, NACK, PLI и другие показатели доступны в «Технических подробностях». На плитках отдельно отмечаются выключенный микрофон и заглушённые наушники, включая отключение модератором и локальное заглушение участника.
- **Выход из голосового канала.** При выходе во время настройки медиасоединения Cirvo освобождает сессию, чтобы можно было сразу подключиться к другому каналу. Исправлен случай, когда запрос на выход не доходил до сервера и участник оставался в списке.
- **Звуки и громкость.** Звуки входа и выхода стали громче и длиннее. Их можно отдельно выбрать, прослушать или отключить для каждого голосового канала. Переключатели микрофона и наушников дают разные локальные сигналы. Обновились звуки уведомлений и мелодии входящих звонков. В настройках уведомлений появился общий регулятор этих сигналов с уровнем 80% по умолчанию. В «Голосе и видео» громкость голосов и звука демонстраций можно поднять до 200%.
- **Чат и каналы 18+.** Упоминания и команда ассистента выделяются при наборе. Кнопка ассистента выровнена со смайликом и отправкой. У текстовых и голосовых каналов появилась контрастная метка 18+ в списке и заголовке. При первом открытии требуется подтвердить возраст, в том числе при входе в голосовой канал двойным кликом.
- **Настройки каналов и права.** Счётчики имени и темы теперь рядом с названиями полей. Сократили отступы в настройках каналов и убрали технические подписи у микрофона, камеры и шумоподавления. Обход медленного режима получил отдельное право. Миграция выдаёт его ролям, у которых право модерации сообщений было в базовом наборе.

При обновлении своего сервера с 0.6.1 примените миграции `000061`–`000063`, пересоберите и перезапустите `core-api` и обновите клиент. См. [инструкцию по обновлению сервера](docs/runbooks/single-node.md#обновление).

## [0.6.1]

- **Аватары и баннеры.** Серверная очистка могла удалить изображение, которое ещё использовалось в профиле. Плановая очистка и освобождение места при превышении квоты теперь сохраняют аватары, баннеры, значки серверов и пользовательские эмодзи.

При обновлении своего сервера с 0.6.0 пересоберите и перезапустите `core-api` и `worker` из этой версии. Ранее утраченные изображения можно восстановить из резервной копии или загрузить заново.

## [0.6.0]

- **Подключение к голосу.** Исправили случай, когда участник уже был в канале, но не видел того, кто вошёл следом. Клиент сверяет список с сервером и восстанавливает пропущенного участника без повторного входа. Если выключить микрофон до подключения, он останется выключенным и в звонке.
- **Демонстрация экрана в Windows.** Монитор можно выбрать прямо в Cirvo. Для захвата используется DXGI. При 1440p60 клиент настраивает буфер у зрителя и запрашивает сохранение разрешения. Голосовой сервер запрашивает опорный кадр при подключении зрителя или потере изображения. Это устраняет один из источников периодических рывков. Статистика отправителя и зрителя доступна в разделе «Голос и видео».
- **Настройки сервера и админ-панель.** Окна настроек канала и админ-панели сохраняют размер при загрузке вкладок. Канал приветствия выбирается в «Обзоре». В правах доступа можно выбрать роли и конкретных людей, которым виден канал. Управление нижестоящими ролями можно делегировать. В админ-панели видны сетевой статус участника и размер музыкальной библиотеки на диске.
- **Профили и чат.** Из карточки участника можно отправить личное сообщение и отредактировать приватную заметку. GIF-аватар сохраняет анимацию после кадрирования. На сообщения ассистента можно отвечать и ставить реакции, их можно закреплять. При удалении исходного сообщения цитата обновляется сразу.
- **Уведомления и эмодзи.** Личные уведомления отображаются на значке личных сообщений, а упоминания в канале — на значке соответствующего сервера. Для сообщений и звонков можно выбрать разные звуки. Собственные эмодзи сервера, включая GIF, доступны в сообщениях и реакциях.
- **Музыкальный плеер.** При новом запуске трека шкала начинается с нуля, а заливка заканчивается у ползунка. Это работает и после выхода из голосового канала или отключения бота.

При обновлении с 0.5.0 примените миграции по `000060` включительно и пересоберите службы по [инструкции](docs/runbooks/single-node.md).

## [0.5.0]

- В плавающем плеере один поиск по локальным и внешним трекам. В очереди появились обложки, удаление отдельных записей и действие «Воспроизвести сейчас». При настроенном кэше сервер повторно использует аудио и обложку альбома.
- Длинные записи продолжают играть после 25 минут. При сжатии плеера для названия остаётся место.
- Русский или английский можно выбрать до подключения к серверу. Захват экрана в Windows переиспользует буферы и исключает звук клиента из системного аудиопотока на поддерживаемых конфигурациях.

При обновлении с 0.4.1 примените миграции по `000054` и пересоберите API, SFU и подключённый музыкальный каталог. См. [порядок обновления](docs/runbooks/single-node.md).

## [0.4.1]

Для обновления сервера примените миграции по `000052` включительно и
пересоберите серверные сервисы. Показ новых фаз ассистента требует совместимых
версий `core-api`, `realtime` и клиента. Порядок обновления описан в
[руководстве по развёртыванию](docs/runbooks/single-node.md#обновление).

### Добавлено

- Из меню участника голосового канала можно настроить личный звук, переместить участника, назначить доступную роль или отключить его от канала. Действия модератора зависят от прав. Музыкального бота тоже можно переместить или отключить.

- Камера и демонстрация в голосовом канале могут идти одновременно. Нажатие на демонстрацию увеличивает её и оставляет участников снизу. Её можно открыть в мини-окне, а правой кнопкой мыши настроить громкость у себя.
- Перед включением камеры открывается личный предпросмотр с выбором устройства и размытия. При переходе в текстовый чат свой эфир остаётся виден в углу.
- Экран входа, окно настройки подключения и значок приложения используют знак из заголовка Cirvo. В Windows автоматический режим демонстрации открывает окно выбора Cirvo, включая пресеты 60 кадров/с.

- В редакторе профиля можно выбрать оформление своих сообщений. Внешний вид голосового канала учитывает личный фон, а в настройках рядом с ползунками видно, как будет выглядеть панель.

- Для новых установок выбрано «Затмение». Темы с фоном поддерживают локальные изображения, GIF и видео, прозрачность и размытие панелей. В Windows появилась тонкая рамка с названием рабочего пространства. Панель каналов можно свернуть, а в редакторе профиля появились готовые наборы оформления и предпросмотр рамок и эффектов.
- В чат и личные сообщения можно вставлять файлы, скриншоты и GIF из буфера обмена. `Shift+Enter` добавляет строку. Блоки кода можно свернуть, скопировать и скачать как текст.
- Текстовый ассистент получает отдельную роль и карточку. При выгруженной модели управляемой Ollama он остаётся в сети и загружает модель по запросу. Строка над композером показывает загрузку модели и подготовку ответа в текущем канале. Ответ выделен в ленте и поддерживает заголовки, списки и код. Владелец может сменить модель, выгрузить её вручную или отключить ассистента. Ollama освобождает память через 20 минут простоя.
- Музыкальный бот играет общую очередь из подключённой медиатеки. Пауза и перемотка действуют на весь голосовой канал. Каждый слушатель настраивает громкость у себя.
- Участники переключают голосовые каналы напрямую с сохранением настроек микрофона и могут менять громкость собеседников из списка каналов. Перенос других участников контролируется отдельным правом роли.

### Изменено

- Строка над полем ввода показывает отдельно, кто печатает и что делает ассистент. Бюджет генерации увеличен до 32 768 токенов. Для управляемой модели Cirvo учитывает фактически доступное контекстное окно и оставляет место под вопрос.
- Кнопка «Музыка канала» занимает отдельную строку под подключением. При свёрнутой боковой панели она доступна в заголовке голосового канала.
- Карточка ассистента открывается рядом с именем или аватаром. Нажатие за её пределами возвращает к чату.

- Уведомления отмечаются прочитанными при просмотре. Автоматический статус учитывает время без ввода в сеансе Windows и участие в голосовом канале или личном звонке. Режим присутствия и текст статуса сохраняются отдельно.
- Публичная регистрация создаёт обычного пользователя. Управление ботами доступно владельцу установки.

### Безопасность

- Обновлены Pion DTLS для проверки подлинности участников звонка и библиотека ZIP, которую Windows-клиент использует при установке обновлений.

### Исправлено

- В полноэкранной демонстрации кнопка выхода появляется внизу по центру. Пока она видна, видео слегка затемнено. Кнопка и затемнение исчезают вместе. Для выхода также работает Escape.
- В Windows закреплённый ярлык и группа открытых окон Cirvo используют один значок. Положение закрепления сохраняется при обновлении.

- После аварийного закрытия клиента сервер убирает завершённое голосовое подключение из списка участников. При просмотре канала без видео оформление аватара, имени, подсветки профиля и кнопки входа соответствует выбранной теме.

- После входа и переподключения клиент восстанавливает «В сети» при активности, если статус «Неактивен» был установлен автоматически.
- Заголовки каналов, тредов и личных бесед оставляют место кнопкам. Переход по упоминанию из личной беседы открывает нужный список каналов. Выбранные файлы остаются в черновике исходного чата, даже если пользователь переключился во время загрузки.
- Формы сохраняют введённые данные при ошибке, а профиль показывает сохранённое описание и изображения сразу. Вкладка сеансов позволяет повторить запрос. Восстановлены клавиатурный доступ к настройкам и результатам поиска, переход к предыдущему непрочитанному каналу и скрытие остановленного превью камеры.
- В личных звонках «Заглушить всё» отключает весь принимаемый звук, а громкость собеседника регулируется до 200%. При включении одной камеры показывается только её видео. Звонок из профиля закрывает карточку. Исправлены возврат микрофона после оглушения и исключение собственного звука из демонстрации Windows.
- Исправлены создание рабочего пространства с кириллическим названием, меню категории, выбор канала приветствия, приглашения из меню канала и обновление иконки. Таблицы прав, ролей и пользователей помещаются в узком окне. Перетаскивание каналов, категорий и ролей сохраняет их порядок.
- После входа и переключения рабочего пространства клиент завершает синхронизацию и показывает события, которые пришли во время загрузки.
- Диалог демонстрации сразу показывает доступную вкладку. `Enter` на кнопке «Отмена» закрывает диалог, а после выбора источника фокус сохраняется.
- Отдельная строка `---` в ответе ассистента отображается горизонтальным разделителем.
- Ассистент сохраняет длинные ответы целиком в пределах увеличенного бюджета. При достижении лимита в чате видна причина остановки. Каждое обращение обрабатывается отдельно.

## [0.3.2] — 2026-10-28

Обновление сервера обязательно для части исправлений: нужна миграция `000043` (`run --rm migrate`) и пересборка сервисов `core-api`, `realtime` и `sfu`.

- Новая иконка и стартовый экран: V продета сквозь кольцо C («Circle and Voice»), плоский дизайн без градиентов. Экран входа оформлен так же; карточка профиля, аватар, точка статуса и селектор статуса выровнены.
- Реакции: вместо фиксированного набора эмодзи одна кнопка-смайлик с полным пикером, а также возможность поставить реакцию своим текстом (до 24 символов). Сервер больше не искажает реакции с `%` и `/` (двойное раскодирование).
- Статусы: признак автоматического Idle хранится на сервере (миграция `000043`), возврат в «В сети» повторяется, пока пользователь активен, колесо мыши считается активностью, статус перечитывается после переподключения.
- Соединение: сервер больше не рвёт простаивающий WebSocket каждые 60 секунд; плашка «Соединение потеряно» показывается только если обрыв длится дольше 4 секунд и не сбрасывает полный экран стрима, настройки и поле ввода.
- Демонстрация экрана: плитки вписываются без обрезки, закрепление стрима, сетка для нескольких стримов, полный экран с панелью управления поверх видео.
- Громкость: правая кнопка на участнике и на плитке стрима открывает регуляторы «Голос» и «Звук стрима» (0–200%); звук демонстрации идёт отдельным потоком, голос больше не играет дважды.
- Вложения: `core-api` больше не отключает загрузку файлов навсегда, если MinIO был недоступен при старте. Подключение к хранилищу повторяется в фоне с нарастающей паузой (до 30 с) и при каждом запросе вложения; перезапуск контейнера не нужен. Временная недоступность отвечает `503 service_unavailable` с понятным текстом, «не настроено» (`MINIO_*` не заданы) отличается от неё. `/readyz` получил поле `storage` (`ready`, `unavailable`, `not_configured`); `status` не изменился. Клиент показывает русский текст вместо «object storage is not configured (internal_error)».
- Демонстрация экрана: добавлены пресеты 1440p60 (до 18 Мбит/с) и 4K30; потолки битрейта подняты (1080p60 до 10 Мбит/с).
- Демонстрация экрана: настройки приоритета «Плавность / Чёткость» (contentHint, degradationPreference), кодека (H.264 для тяжёлых пресетов, с запасными) и способа захвата. Для 60 FPS и разрешений выше 1080p в режиме «Авто» используется системный захват вместо JPEG-конвейера Tauri, который давал заметно меньше кадров и лишнюю задержку.
- Демонстрация экрана: конвейер захвата Tauri переработан: FPS из пресета доходит до Rust, пейсинг по дедлайну, источник ищется один раз, кадры идут бинарным IPC без base64, без повторной отправки одного кадра.
- SFU: включены интерцепторы pion (NACK с буфером 4096 пакетов, TWCC, RTCP-отчёты), без которых издатель не получал оценку канала; PLI/FIR зрителей пробрасываются издателю, периодический PLI реже (5 с); буферы UDP-сокета 8 МБ.
- Диагностика: в настройках голоса показываются FPS, битрейт, потери, RTT, буфер джиттера, время кодирования и причина ограничения качества с подсказками (см. `docs/runbooks/diagnostics.md`, раздел 6).

## [0.3.1] — 2026-10-28

Первый релиз под названием Cirvo, собираемый из публичного репозитория. Функциональных изменений относительно 0.3.0 нет.

### Изменено

- Проект переименован из RuCord в Cirvo. Переименованы переменные окружения (`RUCORD_*` → `CIRVO_*`), путь Go-модуля, название и идентификатор клиента (`com.cirvo.desktop`).
- Сервисы по-прежнему принимают старые `RUCORD_*`, но пишут предупреждение в лог. В compose-файлах используются только новые имена: при обновлении выполни `sed -i 's/^RUCORD_/CIRVO_/' deploy/.env` (подробнее в `docs/runbooks/single-node.md`, раздел «Обновление»).
- Имена базы и пользователя Postgres, бакета MinIO, TURN-учётных данных по умолчанию и локальных Docker-образов не менялись, чтобы существующие данные продолжали работать.
- Клиент считается новым приложением из-за нового идентификатора: старую версию нужно удалить и установить новый установщик, автообновление со старой версии не сработает. Токены входа и локальные настройки придётся ввести заново.

## [0.3.0] — 2026-10-10

- Профили: компактная карточка возле участника, автора сообщения, друга и участника звонка; редактирование своего профиля, управление статусом и клавиатурная навигация.
- Статусы: согласованное отображение в панелях, друзьях и DM, приватная синхронизация Invisible между своими устройствами, учёт нескольких соединений и защита ручного статуса от автоматического Idle.
- Голос: адаптивная сцена, управление у нижнего края, панель подключения над профилем и общие состояния микрофона/наушников. Обновление статуса сохраняет видео и позицию истории.
- Настройки: исправлены обрезка профиля и редактора ролей, раскладка таблицы прав при изменении размера окна, клавиатурное управление выпадающими списками и удержание фокуса в диалогах. Выбор цвета и даты оформлен в стиле приложения.
- Устройства: явный запрос доступа к микрофону, обновление списка при смене устройств и разрешений, видимое отключённое устройство. Закрытие настроек останавливает и поздно полученные тестовые потоки.
- Уведомления: системная доставка через Tauri, без запроса разрешения при входе; фильтрация истории и получателей по текущему доступу. Миграция 000042 исправляет доставку `@everyone`.
- Права: единая серверная проверка возможностей, обновление клиента после смены ролей и ограничений, фильтрация приватных событий при рассылке и переподключении, повторная проверка доступа к SFU. Поиск, непрочитанные сообщения и ссылки на вложения учитывают эффективный доступ к каналу. Дочерние ветки требуют доступа к родителю; голосовой сигналинг проверяет текущие права и участвующие сессии.
- Документация: уточнены текущая версия, доставка обновлений и различия между TLS, подписью обновлений и Authenticode.

## [0.2.0] — 2026-10-09

- Звонки: SDP и ICE обрабатываются в порядке получения; быстрый ответ ждёт offer, отмена освобождает ожидание. Включение камеры не сбрасывает активный звонок в connecting, отказ в доступе к микрофону не оставляет незавершённую запись.

### Добавлено

- Windows: сессии в диспетчере учётных данных ОС, открытие внешних HTTP(S)-ссылок
  через системный браузер, ограниченная CSP.
- Подписанные обновления с собственного HTTPS-сервера с авторизацией Cirvo;
  GitHub-репозиторий используется для сборки и распространения релизов.
- API истории: `around`, `after` и курсор с UUID для одинаковых временных меток.
- Повторяемые замеры и браузерные проверки редактора, истории, настроек, видео,
  раскладки, RNNoise и MediaPipe.

### Изменено

- Интерфейс разделён на модули состояния, экранов, настроек и действий.
- DOM ограничен окном в 200 сообщений; события сообщений обновляют изменённые
  строки, присутствие и голос обновляют свои области. Черновики, фокус,
  прокрутка и элементы видео сохраняются.
- WebSocket realtime и SFU принимают только одноразовые тикеты;
  долгоживущие токены исключены из URL, неудача выдачи тикета повторяется с backoff.
- Backup/restore поддерживают явные пути к env, compose и override.
- Видео звонка появляется при наличии видеотрека и не перекрывает композер;
  упоминания читаются в светлой теме.

## [0.1.1] — 2026-10-08

Первая версия для теста с несколькими людьми: надёжное подключение к своему
серверу, создание пользователей админом, голос без внешних сервисов.

### Добавлено

- Ключ подписи обновлений клиента: публичная часть в `tauri.conf.json`.
- Runbook'и: `windows-client.md` (установка и подключение), переписаны
  `diagnostics.md` и `desktop-release.md`.
- Шаблоны issue и PR, `SECURITY.md`, Dependabot, `CODEOWNERS`.
- Сервер: `POST /api/v1/server/users` создание пользователя администратором (временный
  пароль, добавление в воркспейс, запись в аудит) и принудительная смена пароля:
  до смены API отвечает `403 password_change_required`, кроме смены пароля,
  `GET /users/me` и выхода; то же для WebSocket realtime и SFU. Смена временного
  пароля отзывает остальные сессии пользователя. Пароль длиннее 72 байт отклоняется
  (раньше смена пароля отвечала 500). Миграция `000041`.
- Сервер: `GET /api/v1/server/public-config` (без авторизации): открыта ли регистрация.
- Клиент: вкладка настроек «Сервер» (адрес, проверка связи, смена сервера) и экран
  «Сервер недоступен» с кнопкой «Повторить»; предупреждение о незащищённом `http://`.
- Клиент: тесты `HttpClient` (таймаут, сеть, обновление токена) и `serverConfig`.
- Клиент: форма «Создать пользователя» в админке (временный пароль показывается один
  раз), экран принудительной смены временного пароля, скрытие вкладки «Регистрация»,
  когда регистрация на сервере закрыта.

### Изменено

- Сервер: правила email, username и пароля вынесены в общий пакет `accountrules`
  (раньше дублировались в `auth` и `bootstrap`).
- Клиент: в админке размер вложения и квота хранилища вводятся в мегабайтах (были байты);
  подпись флажка «Открытая регистрация» теперь рядом с ним, а не под ним.
- Клиент: запросы к серверу получили таймаут (15 с, загрузка файлов 120 с); GET при
  недоступности сервера повторяется один раз.
- Клиент: сбой сети или ошибка сервера 5xx при старте больше не разлогинивает.
  Сессия сбрасывается только при ответе сервера 401 или 403. Обновление токена не
  стирает токены при сетевой ошибке и сбое сервера.
- Клиент: экран подключения проверяет, что по адресу отвечает Cirvo (`/readyz` со
  статусом `ready`), имеет таймаут 8 с и разные тексты для таймаута, недоступной сети,
  кода ответа и чужого сервера.
- Клиент: из интерфейса убраны внутренние коды задач и заглушка «Расширенные».
- Клиент: панель активного звонка больше не перекрывает поле ввода и панель
  пользователя (на время звонка окно становится ниже на высоту панели).
- Клиент: адрес SFU без схемы (`/sfu/ws`) строится от адреса сервера, а не страницы.
- Клиент: отказ в доступе к микрофону показывается понятным текстом вместо
  «Permission denied (0)»; то же для «устройство не найдено» и «устройство занято».
- Клиент: приглашения получили срок действия (час, день, 7 и 30 дней), в списке видно
  срок и «истёк»; пустой список при одних отозванных приглашениях показывает подпись.
- Клиент: в списке сеансов вместо сырого User-Agent «Windows · Edge / WebView2» и
  «Приложение Cirvo».
- Клиент: Enter в окне создания канала создаёт канал, заголовок окна меняется при
  смене типа; Esc закрывает окно закреплённых сообщений, оно больше не мигает.
- Клиент: имя в панели пользователя не обрезается лишним отступом кнопок; светлая
  тема: левая колонка и панель звонка перестали быть тёмными.
- Обновлены зависимости клиента, Rust-оболочки, Go-сервисов и GitHub Actions.
  TypeScript 7 использует относительные пути без `baseUrl`; Go workspace и
  Docker-сборка требуют Go 1.26+.
- CI проверяет Windows-сборку Tauri без публикации релиза и подписи установщика.
- `desktop-release.yml`: по умолчанию собирается только Windows, добавлены ручной
  запуск с выбором платформ, проверка совпадения версии с тегом, текст релиза с
  инструкцией по установке.
- Исправлена документация: Go-сервисы работают в контейнерах, добавлены
  переменные SFU и TURN, CORS для Windows-клиента, порядок обновления и бэкапа.
- Из `deploy/.env.example` удалены неиспользуемые `CIRVO_UPSTREAM_HOST`,
  `CIRVO_API_BASE_URL`, `CIRVO_REALTIME_URL`.
- В документации публичный IP и домен заменены плейсхолдерами.
- Удалён неподдерживаемый профиль `internet-facing` (каталог `deploy/internet-facing`,
  константа и тип окружения, runbook); публичный деплой описан в `single-node.md`.
- `deploy/single-node`: убран проброс `443/udp` (HTTP/3 отключён в Caddyfile).
- Единая версия Go (1.26) во всех модулях; `.gitattributes` с LF.
- `desktop-check` дополнительно запускает `tsc` и тесты клиента; `smoke` использует Node 22.
- `desktop-release`: теги с суффиксом (`v0.1.1-test`) не собираются автоматически,
  пустой или несуществующий тег отклоняется на первом шаге.
- Dependabot не предлагает мажорные обновления npm, cargo и Go-модулей.
- Голос и звонки больше не обращаются к публичному STUN Google. Пока `ICE_STUN_URLS`
  пуст, `core-api` строит STUN-адрес из `ICE_TURN_URLS` (отвечает тот же coturn).
  Если сервер не отдал `/api/v1/media/config`, клиент показывает «Голос недоступен»
  вместо тихого отката на внешний сервер.
- MinIO и mc собираются из исходников (`deploy/minio/Dockerfile`, коммиты в
  `MINIO_REF` и `MC_REF`) в `deploy/local` и `deploy/single-node`: публичные
  образы больше не скачиваются. CI берёт тот же коммит и кэширует бинарник;
  отдельный workflow `minio-image` проверяет сборку образов.

## [0.1.0]

Первая рабочая версия: аутентификация и сессии, рабочие пространства, роли и
права, текстовые каналы с вложениями и реакциями, треды и форум, личные
сообщения, друзья, приглашения, журнал аудита, админ-панель, голосовые каналы
(mesh и SFU), видео, демонстрация экрана, шумоподавление, десктоп-клиент на
Tauri для Windows. Single-node развёртывание в Docker с Caddy и coturn.
