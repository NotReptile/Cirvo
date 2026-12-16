# Cirvo for Windows

English · [Русский](windows-client.md) · [Documentation](../README.en.md)

Cirvo runs on a Linux server. Members install the 64-bit client on Windows 10
or 11. The API and signalling use HTTP(S) and WebSocket. Voice, video and
screen sharing use WebRTC.

## Before the operator invites members

| Check | Example |
| --- | --- |
| Server address | `chat.example.com` |
| Account or invitation | Provided by the administrator |
| Open server ports | TCP 80/443, TCP and UDP 3478, UDP 49160–49200 and 50000 |
| CORS for Tauri | `CIRVO_CORS_ORIGINS` includes `http://tauri.localhost` and `https://tauri.localhost` |

The [diagnostics runbook](diagnostics.md) includes commands to check the server.

## Install the client

1. Download `Cirvo_<version>_x64-setup.exe` from [Cirvo releases](https://github.com/NotReptile/Cirvo/releases)
   or obtain the installer from your server operator.
2. If Windows SmartScreen displays a warning, verify the source and version
   of the file. If you have doubts, stop and check with the operator.
3. Run the installer with administrator privileges. You can install over
   an earlier version.
4. Start Cirvo.

### Three separate trust checks

- **The server's TLS certificate** protects the HTTPS connection to your
  server. If the server uses an internal certificate authority (CA), clients
  only need the public root certificate, `root.crt`. Never distribute the
  server's or CA's private key.
- **The updater signature**, `.sig`, verifies that the update was signed with
  the Cirvo key trusted by the client. The updater has used these signatures
  since 0.2.0. They do not identify the Windows publisher.
- **An Authenticode signature** identifies the publisher of a Windows
  installer. Cirvo does not currently have one. Neither the TLS certificate
  nor the updater signature serves this purpose. Even a signed installer can
  trigger a SmartScreen warning because Windows also considers file and
  publisher reputation. See [Microsoft's guidance on SmartScreen reputation](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation).

Operators considering a signing service can review the
[Microsoft Artifact Signing identity requirements](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart).

## Connect for the first time

1. In **Connect to a server**, enter the address, for example `chat.example.com`.
   Cirvo assumes `https://` for a domain and `http://` for an IP address or
   `localhost`. Include the scheme explicitly for HTTPS on an IP address,
   such as `https://192.0.2.10`.
2. Select **Connect**. The client requests `GET /readyz`.
3. Sign in or register. If registration is closed, the administrator can
   create a user in the admin panel. Change a temporary password when prompted.
4. If you have a workspace invitation, enter its code using the button in
   the left sidebar.

Cirvo stores the server address on this computer. Change it on the sign-in
screen or in **Settings → Server**. The desktop client stores separate
sessions for each server in Windows Credential Manager. The web client
uses browser storage.

If another service uses port 443, include the scheme and port, for example
`https://<PUBLIC_IP>:8443`. The certificate must list that IP in its subject
alternative names (SANs). The operator needs to expose TCP 8443, and each
client needs to trust the root certificate.

## Find and change settings

Open the gear next to your name. Type a setting in the search box, use
↑ and ↓ to choose a result, and press Enter. To change the interface
language, open **Language & time → Interface language** and select English
or Russian. If the interface is in Russian, go to **Язык и время → Язык
интерфейса → English**. This takes effect immediately.

Appearance, audio, video and notification preferences apply immediately and
stay on this device. The profile, channel, role and server editors show a
shared action bar when you edit a draft. **Save** applies the draft and
**Reset** restores the original values. If you close an editor or change
sections with pending edits, choose **Save**, **Stay** or **Discard**.
Assigning a role to a member takes effect immediately.

### Keyboard shortcuts and push-to-talk

In **Settings → Keyboard shortcuts**, each **Voice & video** command
has its own scope. **In Cirvo** works while the window has focus.
**Global** works while you are in a game. Cirvo remembers your choices
on this computer. The browser only supports in-window shortcuts.

Enable **Push-to-talk** under **Voice & video → Audio**, then click its
key assignment to choose a single key. The default is the backquote key
below Esc, set to **Global**. Hold the key to talk. You can adjust the
release delay in Audio. In **In Cirvo** mode, losing focus closes the
microphone immediately.

Single keys set to **Global** work only during a call or voice session.
The game still receives the key. Typing in other apps can also trigger it,
so choose your microphone, camera and screen sharing keys with care.
If another application has reserved a shortcut, Cirvo displays a warning.
Try another shortcut or retry registration.

## Presence and activity

On Windows, automatic presence changes from **Online** to **Idle** after
five minutes without input in the Windows session, unless you are in a
voice channel or a direct call. Resuming activity or starting a conversation
returns you to **Online**. In the browser, Cirvo considers activity in its
tab, returning to that tab and taking part in a conversation.

Click your avatar at the bottom of the sidebar, then select your current
status. Choose a mode, a duration and a custom message in the same card.
**Online** disables the duration options. Switch back to another mode
before saving to restore your selection.

Click **Done** or press Enter in the message field to apply your changes.
The back arrow and Esc discard the draft. Editing only the message keeps
your original timer. Once it expires, your status returns to **Online**.
Only you see the expiry time. Choose **Forever** to keep **Idle**,
**Do not disturb** or **Invisible** until you change it yourself.

## Appearance

Open **Settings → Appearance**. New installations use **Horizon**.
Updating keeps your previous theme. Choose from **Collection**, **Graphic
themes** and **Basic themes**. Customise the accent, highlights, glass tint
and borders. After choosing a density preset, you can separately adjust
message text size, avatar size and spacing between authors.

Under **Panels and menus**, adjust opacity, blur, corner radius and border
width. When a background is visible, the main slider sets the opacity of
all main panels. Open **Individual panel opacity** to adjust the chat and
sidebars separately. Moving the main slider again sets them to the same
opacity. A tick below each slider marks its default. **Menu tone** adjusts
the colour of pop-ups. The underlying text stays hidden at every setting.

Use **Save look** to keep up to 20 looks on this device. Select the heart
to move a favorite to the front. **Copy style** creates a code you can use
with **Paste style** on another device. Personal wallpapers, server
addresses and motion preferences stay on your device.

Once you have two saved looks, turn on **Schedule looks** and set the start
of each period in local time. Manual changes last until the next switch.
Deleting either selected look turns the schedule off. **Use a separate
look for this server** saves a local appearance for the current server
address. Turn it off to resume the shared appearance and schedule.

**Profile animations** defaults to **Smart**. Avatars and frames animate on
hover, in the open profile and on the active speaker's tile. Copies of the
same avatar in message history remain still during speech. The setting
also controls profile banners and effects. Updating converts the old
always-play option to **Smart**, preserving hover-only and never-play
preferences. To play continuously while using Cirvo, select **Always in
the active window**.

When the window is minimised or loses focus, Cirvo pauses interface
animations, animated wallpaper, GIFs in messages and audio level meters.
Voice, camera, screen sharing and picture-in-picture continue. **Reduce
motion** in Cirvo or the operating system overrides the animation preference.

Choose a local image, GIF, MP4 or WebM file up to 128 MiB as your window
background. Use the preview to adjust scale, position, intensity and
saturation. The preview uses a frame from the existing video player. The
file stays on this device. Sharing your screen or enabling **Reduce motion**
pauses the wallpaper. Select **Restore theme background** to remove your
custom file.

In **Profile**, edit your avatar, banner, frame, effect or message card.
Try several options while the collection stays open. **No style** keeps
your banner. Preview the result in chat and in the member list. Saving
makes these changes visible to others.

In **Settings → Profile → Call cards**, set the background others see on
your tile in an updated client. Choose **Glass** (the default), a banner,
profile colours, a custom gradient or one of ten designs. Select **Upload
image** for a separate picture or GIF. Signed-in users can access the saved
image just like a profile banner. Your window wallpaper stays on your device.

While a screen is on stage, animated tile backgrounds show a single frame.
Camera tiles show video. Before you join and in groups of more than nine,
Cirvo uses colours without fetching background photos. In a direct call
your contact's background appears on the invitation and call bar.

### Server icon

In **Server settings → Overview**, click the icon with the pencil and
choose an image. Drag or use the arrow keys to position it. Zoom with the
wheel or slider. The previews show the default and active shapes in the
server list. Use **Fit entire image** to keep the corners of a logo visible.

Click **Apply**, then **Save** in settings. You can discard the changes
until you save. If you opened the editor by right-clicking the icon in
the server list, **Save** updates the icon for everyone immediately.

## Music in a voice channel

If the operator enabled music, join a voice channel and click **Music**
above your profile. Look for the musical notes.
When the sidebar is collapsed, use the button in the channel header.
The music bot has its own profile. Its default name is **Lyra**. Click its
avatar to open the player, adjust **Music volume** from 0 to 100%, or mute
the bot for yourself. The lower end of the slider offers finer volume
control. Everyone shares the queue, and each listener sets their own volume.

To remove the bot for everyone, right-click it in the participant list and
choose **Disconnect from voice**. This requires permission to
disconnect members. You can leave the channel immediately. If someone
invites the bot back, the earlier command won't interrupt the new session.

Under **Admin panel → Bots**, the instance owner can use the pencil to choose
and crop an avatar. Select a thumbnail for the banner or use the landscape
button to upload your own. The reset arrows restore each default independently.
Other members see the new artwork after you select **Save**.

The assistant has **Valley** and **Northern Lights**. In a wide chat, the
selected landscape appears in the corner of each answer. Custom backgrounds
stay in the profile.

Lyra has two still scenes, **Observatory** and **Sunset Clouds**. A musical
note marks two more options. In **Constellation**, music changes the light
in the dome and the night sky. In **Solar Wind**, it lights the edges of
clouds. Settings show still previews. The effects play on the call tile and
profile while music is audible and the window has focus. They follow your
profile animation settings.

1. Enter a song or artist. **Library** and **Online** identify the source.
   Click a shortened title to read it in full. If the duration is known,
   you can see it before adding the track. A source badge with an arrow
   opens **Recording credits** with the available details.
2. Select **Queue**. Confirmation appears after the server responds.
   **Up next** scrolls independently of search results. Each mouse wheel
   step highlights the next or previous card, even in a short queue.
   Playback continues until you select **Play now** on a card. Focus the
   list to use ↑, ↓, Page Up, Page Down, Home and End.
3. Clear the search to return to the library. If automatic saving is on,
   playing an online track shows **Saving to server**. The open list
   refreshes when the download finishes.
4. Open **Library filters** to search by artist, date or the person who
   first added a track. Sort by date or duration and search within the
   filtered library. Available filters depend on the data supplied by the
   server. The original contributor may differ from the person who queued
   the track today. If only duration sorting is available, choosing an
   order applies it immediately. Opening settings hides the player while
   playback continues.
5. **Delete from server** appears only for managed recordings you have
   permission to remove. Wait for playback to finish and remove queued
   copies first. Confirming deletes the recording for everyone. **Clear**
   above the queue removes upcoming tracks and keeps the library files.

When the track duration is known, drag the slider to preview a position
under the track title. Release the slider or arrow key to seek for everyone.
Press Esc to cancel. An updated server rejects the seek if the next track
has already started.

Drag the header to move the player or drag an edge or corner to resize it.
To move the window with the keyboard, press Tab to focus the header, then
use the arrow keys.
The button next to Close switches to a compact player with the current
and next track. The full and compact players remember their sizes separately.

In **Admin panel → Bots**, administrators can name the bot, connect a library,
enable saving online tracks on playback and decide whether members can see
who first added each track. Older servers may offer fewer options.

## Channels and messages

Click **+** on the server rail to create a server. Enter a name and review
the suggested short address. You can edit it before creating the server.
To join by invitation, enter the invite code. If the server supports
previews, its name appears before you join.

While you are reading the latest messages in the active window, replies
appear immediately. If you switch chats, minimize Cirvo or scroll up,
the **New messages** divider marks the first missed message. Use the
down arrow to jump to unread messages.

Use ↑ and ↓ to select a pin or search result, Enter to open the message
and Esc to close the panel. The audit log groups events by day. Set the date
range next to the author, action and object type filters. **Export CSV**
saves the visible records, including the author filter. **Full export**
uses the date, action and object type filters and includes all authors.

Adult channels carry an 18+ badge. When you first open one of these text
or voice channels, Cirvo asks you to confirm your age on this device.
The red badge on direct messages counts unread conversations and personal
events. Mentions and replies in channels appear on the corresponding server
icon. Click a notification to open the message. Administrators can open the
admin panel from the server name menu.

In **Direct messages**, choose **Add friend** and enter the username shown
below the display name in the profile. Both `@alex` and `alex` work.
The display name may differ from the username. Choose **Close** or press
Esc to collapse the form without sending a request.

Use the tabs at the top of channel settings, server settings and the admin
panel. In channel permissions, choose **Selected only** to pick roles and
individual members. To delete a channel or server, open **Overview**, select
the delete button at the bottom and type the current name to confirm.
Cancelling clears the name.

**Admin panel → Metrics** shows users active in the past 24 hours, files,
database size and the music library. Only uploaded files count toward the
storage quota. Zero disables the quota. If usage exceeds the limit, the
next cleanup removes old attachments. Message retention is a separate setting.

Returning from direct messages reopens the last available channel on that
server for this session. Placeholders appear while history loads. When
moving a participant to another voice channel, their name and avatar follow
the pointer. Press Esc to cancel the move.

Open a thread and choose **Delete thread** in the header. Confirming removes
all replies, their attachments and pins for everyone. The original message
stays in the channel. The creator and members with permission to moderate
messages or delete channels can delete a thread. If the creator of an older
thread is unknown, one of those permissions is required.

Paste screenshots, files and GIFs with Ctrl+V. Shift+Enter inserts a new
line. You can collapse a sent code block, copy it or download it as `code.txt`.

## Chat assistant

If the operator enabled the assistant, use the assistant button next to
the composer in a regular text channel or start a message with `@assistant:`.
You need permission to send messages and use mentions. The assistant replies
to your message in the same channel.

**Ready for a question** means the managed model will load on the first
request. The area above the composer shows loading and response preparation
separately from the list of people typing. If the model is already loaded,
response preparation starts immediately. The assistant status reports
provider failures. Disabling the assistant hides its button and keeps past
answers in the history.

See [bot configuration](single-node.md#боты) for provider and request
handling details.

## Internal certificates (`CIRVO_TLS_EMAIL=internal`)

The Windows client uses the system trust store. If an internal CA issued the
server certificate, install its public root once on each client computer.
Confirm the certificate with your server operator before adding it.

1. On the server, copy the public certificate from the `caddy-data` volume.

   ```bash
   docker compose -f deploy/single-node/docker-compose.yml --env-file deploy/.env \
     cp reverse-proxy:/data/caddy/pki/authorities/local/root.crt ./root.crt
   ```

2. On Windows, open PowerShell as administrator and run the following command
   from the directory containing the verified certificate.

   ```powershell
   certutil -addstore -f Root .\root.crt
   ```

3. Restart Cirvo.

If the operator uses a domain with a publicly trusted certificate, such as
one from Let's Encrypt, clients normally need no manual certificate setup.

## Voice and video

Select a voice channel to see its participants. Audio connects when you
join. Leaving normally removes your name immediately. If Cirvo closes
unexpectedly, the server clears the stale connection automatically, usually
within two minutes.

To move a member, right-click their name and hover over the move action.
Select a destination from the submenu. Your permissions determine which
actions are available.

The microphone, headphones and settings controls are next to your profile.
You can mute your microphone before joining. The headphones button turns
off incoming audio and mutes your microphone. Press it again to restore the
previous microphone setting.

Both muted icons appear in the sidebar while you are deafened. A green border
identifies the active speaker. Only people in the same room see this
indicator. When the window is wide enough, three landscape cards or screen
shares form a pair at the top and a centred third tile below.

### Test devices and your microphone

In **Settings → Voice & video → Audio**, select **Allow microphone and
reveal names** if devices lack names. Choose your input and output.
**Refresh devices** reloads the list after you connect a device or change
Windows permissions. Cirvo marks a disconnected selection as unavailable.
On the **Camera** tab, turn on the private preview to see your video next
to the controls, or below them in a narrow window. Turn it off or switch
tabs to end the test.

Click **Test microphone** to hear your processed voice in your headphones.
Adjust gain, volume and noise suppression while listening. The test makes
no recording. Loudspeakers can cause feedback.

During a test in a voice channel or direct call, Cirvo stops sending your
microphone and shared screen audio, and silences incoming call audio. The
shared video remains visible. **Stop test**, leaving the section or changing
devices ends playback. Cirvo restores the previous microphone and headphone
state, respecting push-to-talk and moderator restrictions. If your microphone
was on, others can hear you again.

**Cirvo Focus** is the recommended default. It reduces typing and mouse
clicks. If your voice sounds muffled, lower **Intensity**. At 100%, Focus
uses one filter. Upgrading preserves your previous choice.

For steady hum, try **Standard**. For background noise, try **Cirvo Clear**.
For a noisy room, try **Cirvo Max**. It combines built-in suppression with
Focus at full strength. This can cut out quiet speech. Choose **Off** to
disable noise suppression.

In a channel or direct call, you can change the filter, echo cancellation
and automatic gain control during the conversation. If the driver does not
apply the changes, Cirvo tries to reopen the same input while keeping the
microphone's mute state. Check the microphone connection if the device
disconnects.

Allow a direct call to recover from a brief network interruption. Cirvo
keeps the microphone and current audio state. Hanging up stops recovery
attempts. Moving between voice channels produces one cue, subject to your
join and leave sound settings.

### Watch someone else's screen

Voice channels use manual viewing by default. In a direct call, your
contact's screen share opens automatically.

1. Click **Watch** in the middle of the screen share tile. Cirvo opens
   the share in the main view and keeps the other participants nearby.
   With several presenters, open the count in the header to choose a
   name. For example, **1 / 2** means you are watching one of two remote
   screens.
2. **Watch all** opens the available shares. **Voice only** stops all
   incoming screen video and its audio. Cameras, conversation and your own
   outgoing share continue. These commands apply to the current membership.
   To start watching automatically on each join, enable **Settings → Voice
   & video → Screen → Automatically watch screen shares in voice channels**.
   Changing the switch also updates your current viewing session.
3. Click a video to enlarge it. Pin it to keep it large. The speaker
   button on a remote share opens an independent volume slider from 0 to
   200%. Choose **Stop watching** to close only that share.
4. **Picture-in-picture** opens the selected share above other applications
   on Windows. Hover over the video to see the presenter's name and the
   return button. Drag the name area to move the window. Esc returns the
   video to the channel. If a separate window is unavailable, Cirvo uses
   a floating preview inside the app.
5. **Full screen** expands the video. The controls and pointer disappear
   after a few seconds of inactivity. Move the mouse, tap the screen or press
   a key to bring them back. Press Esc or click the exit button in the
   lower right to return to the participants. Ending the share also closes
   full screen.

### Share your camera or screen

Click the camera button to open a private preview. Choose a device and
effect and click **Turn on camera**. In a voice channel, your camera and
screen can run at the same time.

Click the monitor button. In **Cirvo picker**, choose a screen or window,
check the audio selection and confirm. Use the arrow keys to move focus,
Space to select a source, Enter to confirm and Esc to cancel. Choose
**System picker** in **Voice & video → Screen** to use the WebView2 source
dialog and sharing bar.

The Windows app uses **Cirvo picker** by default. Choose the game window
there. Cirvo uses Windows Graphics Capture to read its frames without opening
another picker. If unavailable, the fallback stays on the selected window.
Sharing the entire monitor requires a separate selection.

When you share a window through **Cirvo picker**, Cirvo asks Windows for
permission to hide the yellow capture border. If Windows does not support
this setting or denies access, sharing continues with the default border.
It can also stay visible if another app requires a border around the same
window. Cirvo still shows its sharing indicator.

When you switch to another window, Cirvo pauses your own screen preview
in the channel, chat and direct call. Viewers still receive your video.
Returning resumes the preview. Remote shares and the picture-in-picture
window stay connected.

When sharing an entire screen, Cirvo excludes its own audio, including other
people's voices. If audio isolation stops working, video continues. Restart
the share and select the source again to resume audio.

### Quality and diagnostics

Open **Voice and video → Screen**. Choose **Stream quality** on the right
or below the other controls in a narrow window. The card shows the preset
and its bitrate ceiling. **Diagnostics** shows live measurements.
Settings and the call controls share the same quality selection.

You can change resolution and frame rate during a share in a direct call
or voice channel. A new codec or capture method takes effect the next time
you share. Cirvo preserves the source aspect ratio and sends a smaller
window at its original resolution. When resources are limited, **Smoothness**
can lower resolution and **Sharpness** can lower frame rate. **Auto** uses
your quality preset. At 1440p60 Cirvo prefers VP9. Both computers and the
network affect the result.

If a viewer sees a frozen frame after you switch to a full-screen game,
first test with one active share. Select the game window in **Cirvo picker**,
switch to another app, then return to the game. Ask the viewer to check
motion and sound. Repeat in borderless windowed mode for comparison.
For full-screen monitor sharing, Cirvo makes up to seven attempts to
reacquire the same monitor if Windows interrupts capture.

To compare sending and receiving, share a moving scene and open **Voice &
video → Diagnostics** on both clients. Open **Technical details**.
Compare the sender's resolution, codec, frame rate and quality limitation
with packet loss and buffer delay
on the receiver. **Video source** appears when WebView2 reports its frame
rate. Minimum and average FPS use available samples from the last 30 seconds.
A static desktop can have a low frame rate. Changing the quality preset or
stopping the share resets the history. The figures appear live. Cirvo does
not create a separate CSV file.

While joining or reconnecting, a circular indicator appears beside the
leave button. When you see the signal bars with the **Connected** tooltip,
click them to open **Connection quality**. The panel
charts the last 30 seconds and shows current and average latency plus
outgoing audio packet loss. The label identifies the voice server or direct
peer. With several direct connections, the panel shows the highest latency.
A dash means there is no measurement yet.

## Notifications and sounds

In **Settings → Notifications**, choose **Original**, **Soft**, **Wooden**
or **Digital**. Each set changes the notification sound, the incoming
ringtone and the instrument used for event cues. Choosing a set plays
a notification sample. Use **Preview** beside either sound to hear it.

To override one melody, pick another option or choose your own audio file.
**Restore** brings back the melody from the current set. Changing sets
replaces both melodies and keeps your imported files in the lists.

**Cirvo sound volume** sets the overall cue level.
Under **Event volume**, adjust each group, preview a sound and disable
individual events. Ordinary channel and direct message sounds are enabled
by default. Screen sharing and connection cues start disabled. Each voice
channel can have its own join and leave sounds.

When Cirvo is minimized or another app has focus, message alerts respect
the channel's notification level and **Do not disturb**. An unread count
appears on the Windows taskbar icon.

In the channel menu, hover over **Mute channel** or press the right arrow
key on that item. Choose 15 minutes, 1, 3, 8 or 24 hours, or **Until I turn
it back on** in the submenu. The previous mode resumes when
the mute expires. Choose **Unmute channel** to resume it sooner.

You can select different files for notifications and incoming calls. Each
file can be up to 8 MB and one minute long. They stay on this device.
The notification plays for up to four seconds. The ringtone repeats until
you answer or the call ends.

## Update the client

Open **Settings → Server** to find the installed version under the server
address. Click **Check for updates**. If a new version is available, choose
**Install**. Finish active calls first because the client restarts.
Cirvo also checks after sign-in and every six hours.

Cirvo compares the installed client version with the installer version on
the selected server. Two different installers with the same version do not
trigger an update prompt. Run the desired installer manually in that case.

The first installer is available from GitHub Releases. After sign-in, the
client checks `/updates/latest.json` on the selected HTTPS server and
verifies signed updates. If the operator has not made a new version
available there, run the new `setup.exe` over the existing installation.
The server address and app data are retained. Operators can follow the
[desktop release runbook](desktop-release.md).

## Connection checklist

Check with two computers. Repeat over a VPN if needed.

- [ ] The installer runs and Cirvo opens.
- [ ] Cirvo accepts the server address and explains an invalid one.
- [ ] The server address survives a restart.
- [ ] Sign-in, sign-out and signing in again work.
- [ ] A message reaches the other computer without a refresh.
- [ ] An image attachment uploads and opens.
- [ ] Ctrl+V adds copied files, screenshots and GIFs to a channel or direct message draft.
- [ ] Shift+Enter inserts a line break. A sent code block can be collapsed, copied and downloaded as `code.txt`.
- [ ] Both voice channel participants can hear one another.
- [ ] During **Test microphone**, you can hear yourself and the other participant cannot hear you. The previous audio state returns afterwards.
- [ ] Switching voice channels works immediately. A closed or full destination leaves the original connection intact.
- [ ] A member with move permission can move someone to an accessible voice channel. Audio follows them.
- [ ] Right-clicking another member's name opens their volume control.
- [ ] In a voice channel, **Watch** opens the remote screen and **Stop watching** closes it. Conversation audio continues.
- [ ] In a direct call the screen share appears automatically.
- [ ] The client reconnects after a network interruption, such as disabling Wi-Fi for ten seconds.

## Troubleshooting

See the symptom table in the [diagnostics runbook](diagnostics.md).
