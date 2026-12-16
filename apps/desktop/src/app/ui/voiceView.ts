import { renderMusicButton } from "./musicPlayer";
import { attachVoiceLink, renderVoiceLink } from "./voiceLink";
import { musicAvatar, musicBotBanner, renderMusicBanner } from "./musicIdentity";
import { participantVolumes } from "../../call/participantVolumes";
import { remoteAudioRouter, type RemoteAudioSlot } from "../../call/remoteAudio";
import { getOutputDeviceId, getOutputVolume } from "../../call/voiceSettings";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { t } from "../i18n";
import { icon } from "../icons";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { AttachmentDraft, Channel, PendingUpload } from "../types";
import { renderScreenQualitySelect } from "./screenQuality";
import { attachScreenSubscriptions, renderRemoteScreenTools, renderScreenSubscriptions, renderScreenInvitation } from "./screenSubscriptions";
import { escapeHtml } from "../util/html";
import { authorBadge, authorColorStyle, callIconButton, describePeer, voiceCardBackdrop } from "./callView";
import { channelPrefix } from "./channelView";
import { channelAgeBadge } from "./channelAge";
import { membersById } from "./indexes";
import { isDeafened } from "./loaders";
import { resolveVoiceAppearance } from "./profileAppearance";
import { renderAvatar, resolvePeerAvatarMediaId } from "./shell";
import { resolveUserPresence } from "../presence";
import { isVoiceSpeaking, refreshSpeakingIndicators, setMusicMeterAudible } from "./speaking";
import { voiceDragAttributes } from "./voiceParticipantDrag";
import { openVoiceFullscreen, syncVoiceFullscreen } from "./voiceFullscreen";
import {
  getPinnedSession,
  planStreamLayout,
  pruneLayoutState,
  selectStream,
  togglePinnedSession,
} from "./voiceLayout";
import { attachVoiceOverlays, bindStageVideo, closeVoicePip, getStageVideoStream, isScreenInPip, isStageScreenActive } from "./voiceStageMedia";
import { bindLocalPreview, previewNotice } from "./localPreview";

export function renderActiveVoiceAudioControls(includeIdle = false): string {
  const voice = uiContext.state.voiceSnapshot;
  if (!voice?.channelId && !includeIdle) return "";
  const busy = voice?.state === "joining" || voice?.state === "leaving";
  const deafened = isDeafened();
  const muted = (voice?.muted ?? uiContext.voiceMgr.getSnapshot()?.muted ?? false) || deafened;
  return `
    ${callIconButton("voice-mute", muted ? "mic-off" : "mic", muted ? t("voice.unmute") : t("voice.mute"), muted ? "danger" : "", busy || deafened, muted)}
    ${callIconButton("voice-deafen", deafened ? "headphones-off" : "headphones", deafened ? t("voice.undeafen") : t("voice.deafen"), deafened ? "danger" : "", busy, deafened)}
  `;
}

function resolveVoicePresence(userId: string) {
  return resolveUserPresence(userId, membersById().get(userId) ?? uiContext.peerProfileCache.get(userId) ?? undefined);
}

export function voiceAudioBadges(p: {
  userId: string; selfMuted?: boolean; selfDeafened?: boolean; serverMuted?: boolean; serverDeafened?: boolean;
}, self: boolean): string {
  const muted = self ? uiContext.state.voiceSnapshot?.muted : p.selfMuted;
  const deafened = self ? isDeafened() : p.selfDeafened;
  const badge = (key: string, glyph: "mic-off" | "headphones-off") =>
    `<span class="voice-tile-audio-status" role="img" aria-label="${t(key)}" data-tooltip="${t(key)}">${icon(glyph, {size: 14})}</span>`;
  const mic = p.serverMuted || p.serverDeafened ? "voice.tile.micServerMuted"
    : muted || deafened ? "voice.tile.micMuted" : "";
  const audio = p.serverDeafened ? "voice.tile.serverDeafened" : deafened ? "voice.tile.deafened" : "";
  const local = !audio && !self && participantVolumes.isMuted(p.userId);
  return (mic ? badge(mic, "mic-off") : "") + (audio ? badge(audio, "headphones-off") : "")
    + (local ? badge("voice.tile.mutedForMe", "headphones-off") : "");
}

export function renderVoiceChannelView(channel: Channel): string {
  const voice = uiContext.state.voiceSnapshot;
  const joined = voice?.channelId === channel.id;
  const switching = !!voice?.channelId && !joined;
  const participants = joined
    ? voice!.participants
    : uiContext.state.voicePeekAll[channel.id] ?? [];
  const selfSessionId = joined ? voice!.selfSessionId : null;
  const joining = voice?.state === "joining";
  const leaving = voice?.state === "leaving";
  const joiningChannel = voice?.pendingChannelId === channel.id;
  const joinDisabled = joining || leaving || !!voice?.pendingChannelId;
  const cameraOn = joined && voice!.cameraOn;
  const screenOn = joined && voice!.screenSharing;

  const isSelf = (sessionId: string) => selfSessionId !== null && sessionId === selfSessionId;
  const streams = joined ? participants.filter(p =>
    isStageScreenActive(p.sessionId, isSelf(p.sessionId) ? screenOn : !!p.screenSharing)) : [];
  pruneLayoutState(streams.map(p => p.sessionId));
  const pinnedId = getPinnedSession();
  const renderParticipant = (p: (typeof participants)[number]): string => {
    const { appearance, name } = resolveVoiceAppearance(p);
    const self = isSelf(p.sessionId);
    const tag = self
      ? `data-voice-self="1"`
      : `data-voice-peer="${escapeHtml(p.sessionId)}"`;
    const key = `camera:${p.sessionId}`;
    const presence = resolveVoicePresence(p.userId);
    const avatarMediaId = appearance.avatarMediaId ?? resolvePeerAvatarMediaId(p.userId);
    const speaking = joined && isVoiceSpeaking(p.sessionId);
    const drag = voiceDragAttributes(p, channel.id, self);
    const hasCamera = self ? cameraOn : p.cameraOn;
    const fullCard = joined && participants.length <= 9;
    const stillCard = streams.length > 0 || uiContext.state.callSnapshot?.screenSharing;
    return `<div class="voice-tile${self ? " self" : ""}${speaking ? " speaking" : ""}${p.bot === "music" ? " music-tile" : ""}" data-voice-stage-key="${escapeHtml(key)}" data-voice-tile="${escapeHtml(p.sessionId)}" data-voice-user="${escapeHtml(p.userId)}"${drag}>
      <video class="voice-tile-video" ${tag} autoplay playsinline muted disablepictureinpicture></video>
      <div class="voice-tile-placeholder"${stillCard ? " data-still-card" : ""}>
        ${p.bot === "music" ? renderMusicBanner(musicBotBanner(), channel.id) : ""}
        ${p.bot || hasCamera ? "" : voiceCardBackdrop(p.userId, fullCard)}
        <button type="button" class="voice-tile-avatar-button ghost" data-profile-user="${escapeHtml(p.userId)}" aria-label="${escapeHtml(t("menu.profile"))} ${escapeHtml(name)}">${p.bot === "music" ? musicAvatar(88) : renderAvatar({
          avatarMediaId,
          fallbackText: name,
          sizePx: 88,
          decoration: appearance.avatarDecoration,
        })}</button>
        ${presence.customStatus ? `<span class="voice-tile-custom-status">${escapeHtml(presence.customStatus)}</span>` : ""}
      </div>
      <div class="voice-tile-overlay">
        <span class="voice-dot" aria-hidden="true"></span>
        <button type="button" class="voice-name ghost" data-profile-user="${escapeHtml(p.userId)}"${p.bot === "music" ? " data-music-name" : authorColorStyle(p.userId, appearance)}>${escapeHtml(name)}${self ? ` ${t("voice.you")}` : ""}</button>
        ${p.bot ? "" : authorBadge(p.userId, appearance)}
        ${p.bot === "music" ? `<span class="voice-music-playing" aria-label="${t("voice.music.playing")}" data-tooltip="${t("voice.music.playing")}">${icon("music", { size: 15 })}</span>` : ""}
        ${voiceAudioBadges(p, self)}
      </div>
    </div>`;
  };

  const renderScreen = (p: (typeof participants)[number], layoutClass: string): string => {
    const { appearance, name } = resolveVoiceAppearance(p);
    const self = isSelf(p.sessionId);
    const pinned = pinnedId === p.sessionId;
    const primary = layoutClass === "primary";
    const sid = escapeHtml(p.sessionId);
    const key = `screen:${sid}`;
    const pinLabel = t(pinned ? "voice.pin.release" : "voice.pin.focus");
    const focusLabel = t(primary ? "voice.stage.unfocus" : "voice.stage.focus");
    const fullscreenLabel = t("voice.stage.fullscreen");
    const inPip = isScreenInPip(p.sessionId);
    const pipLabel = t(inPip ? "voice.pip.return" : "voice.stage.pip");
    const canChoose = joined && streams.length > 1 && (!primary || !pinned);
    return `<div class="voice-tile sharing ${layoutClass}${self ? " self" : ""}${pinned ? " pinned" : ""}" data-voice-stage-key="${key}" data-voice-stream="${sid}" data-voice-user="${escapeHtml(p.userId)}" data-voice-channel="${escapeHtml(channel.id)}" role="group" aria-label="${t("voice.stage.screen")} · ${escapeHtml(name)}">
      <video class="voice-tile-video" data-voice-screen-video="${sid}" autoplay playsinline muted disablepictureinpicture ${inPip ? "hidden" : ""}></video>
      ${self && !inPip ? previewNotice() : ""}
      ${inPip ? `<div class="voice-pip-placeholder" role="status">${icon("pip", {size: 24})}<span>${t("voice.pip.playingElsewhere")}</span></div>`
        : `<div class="voice-screen-loading"><span>${t("voice.stage.loading")}</span></div>`}
      ${canChoose ? `<button type="button" class="voice-stream-select" data-voice-select="${sid}" aria-label="${focusLabel} · ${escapeHtml(name)}" aria-pressed="${primary}"></button>` : ""}
      <div class="voice-tile-overlay voice-screen-caption">
        <span class="voice-name"${authorColorStyle(p.userId, appearance)}>${escapeHtml(name)}${self ? ` ${t("voice.you")}` : ""}</span>
        ${p.bot ? "" : authorBadge(p.userId, appearance)}
      </div>
      ${joined ? `<div class="voice-tile-tools">
        <button type="button" class="voice-tile-tool ghost" data-voice-pin="${sid}" aria-pressed="${pinned}" data-tooltip="${pinLabel}" aria-label="${pinLabel}">${icon(pinned ? "pin-off" : "pin", { size: 16 })}</button>
        <button type="button" class="voice-tile-tool ghost" data-voice-fs="${key}" data-tooltip="${fullscreenLabel}" aria-label="${fullscreenLabel}">${icon("maximize", { size: 16 })}</button>
        <button type="button" class="voice-tile-tool ghost" data-voice-pip="${sid}" aria-pressed="${inPip}" data-tooltip="${pipLabel}" aria-label="${pipLabel}">${icon("pip", { size: 16 })}</button>
        ${self ? "" : renderRemoteScreenTools(p, name)}
      </div>` : ""}
    </div>`;
  };


  // K.4: пустой voice-канал — Discord-style hero-view с большим именем
  // канала, подзаголовком и primary-кнопкой по центру. Когда есть
  // участники (joined или просто peek с активными) — обычный voice-tiles
  // layout.
  // Wave 8: архивный voice — join спрятан (бэк в любом случае вернёт 403).
  const isArchived = !!channel.archivedAt;
  const header = `
    <header class="channel-header">
      <div class="channel-header-title">
        <h2>${channelPrefix(channel)}<span class="channel-header-name">${escapeHtml(channel.name)}</span></h2>
        ${channelAgeBadge(channel)}
        ${isArchived ? `<span class="channel-archived-badge">${t("chat.header.archived")}</span>` : ""}
        ${channel.topic ? `<span class="channel-header-sep">·</span><span class="channel-header-topic">${escapeHtml(channel.topic)}</span>` : ""}
      </div>
      ${joined ? renderScreenSubscriptions(voice) + renderMusicButton() : ""}
    </header>
  `;

  if (participants.length === 0 && !joined) {
    const subtitle = isArchived ? t("chat.composer.archived") : t("voice.hero.none");
    return `
      ${header}
      <div class="voice-hero">
        <div class="voice-hero-card">
          <div class="voice-hero-symbol" aria-hidden="true">${icon("channel-voice", {size: 34})}</div>
          <h1 class="voice-hero-title">${escapeHtml(channel.name)}</h1>
          <div class="voice-hero-subtitle">${escapeHtml(subtitle)}</div>
          ${
            isArchived
              ? ""
              : `<button id="voice-join" class="voice-hero-cta primary" data-channel-id="${channel.id}" ${joinDisabled ? "disabled" : ""}>
            ${icon("phone-outgoing", { size: 16 })}
            <span>${joiningChannel ? t("voice.joining") : switching ? t("voice.switch") : t("voice.hero.join")}</span>
          </button>`
          }
        </div>
      </div>
    `;
  }

  // Раскладка: 1 стрим — крупно; закреплённый — крупно + полоса миниатюр;
  // 2+ стрима — сетка равных плиток (см. voiceLayout.ts).
  const plan = planStreamLayout(streams.map(p => ({ sessionId: p.sessionId, sharing: true })));
  const byId = (sid: string) => participants.find((p) => p.sessionId === sid)!;
  const invitations = joined ? voice.participants.filter(p =>
    !isSelf(p.sessionId) && p.screenSharing && p.watchingScreen === false) : [];
  const participantTiles = invitations.map(renderScreenInvitation).join("") + participants.map(renderParticipant).join("");
  let tiles: string;
  if (plan.mode === "single" || plan.mode === "pinned" || plan.mode === "selected") {
    const otherStreams = streams.filter(p => p.sessionId !== plan.primary).map(p => renderScreen(p, "stream")).join("");
    tiles = `<div class="voice-tiles screen-layout">
        <div class="voice-primary">${renderScreen(byId(plan.primary), "primary")}</div>
        <div class="voice-strip-tiles">${otherStreams}${participantTiles}</div>
      </div>`;
  } else if (plan.mode === "multi") {
    const rows = Math.ceil(plan.streams.length / plan.columns);
    tiles = `<div class="voice-tiles screen-layout multi">
        <div class="voice-stream-grid" style="--stream-cols:${plan.columns};--stream-rows:${rows}">${plan.streams
          .map((sid) => renderScreen(byId(sid), "stream"))
          .join("")}</div>
        <div class="voice-strip-tiles">${participantTiles}</div>
      </div>`;
  } else {
    const tileCount = participants.length + invitations.length;
    const columns = Math.max(1, Math.ceil(Math.sqrt(tileCount)));
    tiles = `<div class="voice-tiles" style="--voice-columns:${columns};--voice-rows:${Math.ceil(tileCount / columns) || 1}">${participantTiles}</div>`;
  }

  const actions = joined
    ? `
      ${renderActiveVoiceAudioControls()}
      ${callIconButton("voice-camera", cameraOn ? "camera-off" : "camera", cameraOn ? t("voice.cam.off") : t("voice.cam.on"), cameraOn ? "active" : "", false, !!cameraOn)}
      ${callIconButton("voice-screen", screenOn ? "screen-off" : "screen", screenOn ? t("voice.screen.stop") : t("voice.screen.start"), screenOn ? "active" : "", false, !!screenOn)}
      ${renderScreenQualitySelect()}
      <span class="voice-actions-sep"></span>
      ${callIconButton("voice-leave", "log-out", leaving ? t("voice.leaving") : t("voice.leave"), "hangup", leaving)}
    `
    : isArchived ? "" : `
      <button id="voice-join" class="primary" data-channel-id="${channel.id}" ${joinDisabled ? "disabled" : ""}>
        ${icon("phone-outgoing", { size: 16 })} ${joiningChannel ? t("voice.joining") : switching ? t("voice.switch") : t("voice.join")}
      </button>
    `;

  return `
    ${header}
    <div class="voice-room">
      <div class="voice-room-body">
        ${tiles}
      </div>
      <div class="voice-room-actions">${actions}</div>
    </div>
  `;
}

// Presence changes only touch text, leaving active video elements and streams intact.
export function updateVoicePresence(): void {
  for (const tile of uiContext.rootEl.querySelectorAll<HTMLElement>(".voice-tile[data-voice-user]")) {
    const userId = tile.dataset.voiceUser;
    const placeholder = tile.querySelector<HTMLElement>(".voice-tile-placeholder");
    if (!userId || !placeholder) continue;
    const status = resolveVoicePresence(userId).customStatus;
    let line = placeholder.querySelector<HTMLElement>(".voice-tile-custom-status");
    if (!status) {
      line?.remove();
      continue;
    }
    if (!line) {
      line = document.createElement("span");
      line.className = "voice-tile-custom-status";
      placeholder.append(line);
    }
    if (line.textContent !== status) line.textContent = status;
  }
}

// Persistent strip: когда юзер в voice-канале, в sidebar снизу видим
// «в #X» с участниками и быстрыми контролами — даже когда смотрим
// другой канал. Discord-like.
export function renderVoiceStrip(): string {
  const voice = uiContext.state.voiceSnapshot;
  if (!voice || !voice.channelId) return "";
  const channel = uiContext.state.channels.find(
    (c) => c.id === voice.channelId,
  );
  const channelName = channel?.name ?? voice.channelId.slice(0, 8);
  const leaving = voice.state === "leaving";
  const connecting = voice.state === "joining" || voice.state === "media-reconnecting";
  const status = voice.state === "joining"
    ? t("voice.joining") : voice.state === "media-reconnecting"
      ? t("voice.link.reconnecting") : leaving ? t("voice.leaving") : t("voice.connected");

  return `
    <div class="voice-strip">
      <button class="voice-strip-header ghost" data-voice-jump="${escapeHtml(voice.channelId)}">
        <span class="voice-strip-status">${icon("channel-voice", { size: 16 })}<span>${escapeHtml(status)}</span></span>
        <span class="voice-strip-channel">${escapeHtml(channelName)}</span>
      </button>
      ${voice.state === "active" ? renderVoiceLink() :
        connecting ? '<span class="voice-link-pending" aria-hidden="true"></span>' : ""}
      ${callIconButton("voice-leave", "log-out", leaving ? t("voice.leaving") : t("voice.leave"), "", leaving)}
      ${renderMusicButton()}
    </div>
  `;
}

// После render() цепляем MediaStream'ы в <video data-voice-*> /
// <video data-call-*> элементы. Через innerHTML srcObject не
// сериализуется — нужно ставить программно.
export function attachVoiceVideoStreams(): void {
  const voiceLocal = uiContext.voiceMgr.getLocalStream();
  const self = uiContext.state.voiceSnapshot?.selfSessionId;
  for (const el of uiContext.rootEl.querySelectorAll<HTMLVideoElement>(".voice-tile-video")) {
    const sid = el.dataset.voiceScreenVideo ?? el.dataset.voicePeer ?? self;
    const stream = sid ? getStageVideoStream(sid, el.dataset.voiceScreenVideo !== undefined ? "screen" : "camera") : null;
    const displayed = el.dataset.voiceScreenVideo && sid && isScreenInPip(sid) ? null : stream;
    if (el.dataset.voiceScreenVideo && sid === self) bindLocalPreview(el, displayed);
    else bindStageVideo(el, displayed, el.dataset.voiceScreenVideo ? sid ?? undefined : undefined);
    const tile = el.closest(".voice-tile");
    const hasVideo = !!stream?.getVideoTracks().some(track => track.readyState === "live");
    tile?.classList.toggle("has-video", hasVideo);
    const fullscreenButton = tile?.querySelector<HTMLButtonElement>("[data-voice-fs]");
    if (fullscreenButton) fullscreenButton.disabled = !hasVideo;
  }
  attachVoiceOverlays();
  syncRemoteAudio();
  const callLocal = uiContext.callMgr.getLocalStream();
  const callRemote = uiContext.callMgr.getRemoteStream();
  const overlay = uiContext.rootEl.querySelector<HTMLElement>(
    ".call-video-overlay",
  );
  if (overlay) {
    const selfVideo = !!callLocal?.getVideoTracks().some((track) => track.readyState === "live");
    const peerVideo = !!callRemote?.getVideoTracks().some((track) => track.readyState === "live" && !track.muted);
    overlay.hidden = !selfVideo && !peerVideo;
    overlay.classList.toggle("has-self-video", selfVideo);
    overlay.classList.toggle("has-peer-video", peerVideo);
  }
  for (const el of uiContext.rootEl.querySelectorAll<HTMLVideoElement>(
    "video[data-call-self]",
  )) {
    if (uiContext.state.callSnapshot?.screenSharing) bindLocalPreview(el, callLocal);
    else {
      delete el.dataset.localPreview;
      el.autoplay = true;
      if (el.srcObject !== callLocal) el.srcObject = callLocal;
    }
  }
  for (const el of uiContext.rootEl.querySelectorAll<HTMLVideoElement>(
    "video[data-call-remote]",
  )) {
    if (el.srcObject !== callRemote) el.srcObject = callRemote;
    el.muted = true;
  }
  // Speaking-indicator: создаём/обновляем analyser-узлы для всех участников
  // (включая себя), drop'аем для тех, кого больше нет в DOM.
  refreshSpeakingIndicators(voiceLocal, callRemote, callLocal);
  attachVoiceTileFullscreen();
}

export function attachVoiceTileFullscreen(): void {
  syncVoiceFullscreen();
  const root = uiContext.rootEl;
  attachScreenSubscriptions(root);
  attachVoiceLink(root);
  delegate<HTMLElement, "dblclick">(root, "[data-voice-tile]", "dblclick", (event, tile) => {
    if ((event.target as Element).closest("button")) return;
    if (openVoiceFullscreen(root, tile)) closeVoicePip();
  }, "voice-participant-fullscreen");
  delegate<HTMLButtonElement, "click">(root, "[data-voice-pin]", "click", (_event, button) => {
    if (!button.dataset.voicePin) return;
    togglePinnedSession(button.dataset.voicePin);
    render();
  }, "voice-pin");
  delegate<HTMLButtonElement, "click">(root, "[data-voice-select]", "click", (_event, button) => {
    if (!button.dataset.voiceSelect) return;
    selectStream(button.dataset.voiceSelect);
    render();
  }, "voice-select-stream");
  delegate<HTMLButtonElement, "click">(root, "[data-voice-fs]", "click", (_event, button) => {
    const tile = button.closest<HTMLElement>("[data-voice-stage-key]");
    if (!tile) return;
    const sid = tile.dataset.voiceStream;
    const pipStream = sid && isScreenInPip(sid) ? getStageVideoStream(sid, "screen") : undefined;
    if (openVoiceFullscreen(root, tile, pipStream)) closeVoicePip();
  }, "voice-fullscreen");
}

// Звук удалённых участников голосового канала: отдельные узлы для голоса и
// для звука демонстрации (см. remoteAudio.ts). Громкости берутся из
// participantVolumes по userId, поэтому переживают пересборку DOM.
export function syncRemoteAudio(): void {
  const snapshot = uiContext.state.voiceSnapshot;
  const serverDeafened = snapshot?.participants.find(participant =>
    participant.sessionId === snapshot.selfSessionId)?.serverDeafened;
  const slots: RemoteAudioSlot[] = [];
  for (const p of snapshot?.participants ?? []) {
    if (snapshot && p.sessionId === snapshot.selfSessionId) continue;
    const tracks = uiContext.voiceMgr.getRemoteAudioTracks(p.sessionId);
    const locallyMuted = participantVolumes.isMuted(p.userId);
    if (tracks.voice) {
      slots.push({
        id: `voice:${p.sessionId}`,
        track: tracks.voice,
        music: p.bot === "music",
        volume: serverDeafened || locallyMuted || p.serverMuted || p.serverDeafened ? 0 : participantVolumes.get(p.userId, p.bot === "music" ? "music" : "voice"),
      });
    }
    if (tracks.screen && p.watchingScreen !== false) {
      slots.push({
        id: `screen:${p.sessionId}`,
        track: tracks.screen,
        volume: serverDeafened || locallyMuted ? 0 : participantVolumes.get(p.userId, "screen"),
      });
    }
  }
  for (const track of uiContext.callMgr.getRemoteStream()?.getAudioTracks() ?? []) {
    slots.push({ id: `call:${track.id}`, track, volume: uiContext.state.voiceVolumes["call-remote"] ?? 1 });
  }
  const output = {
    volume: getOutputVolume(),
    deafened: isDeafened(),
    sinkId: getOutputDeviceId() ?? "",
  };
  remoteAudioRouter.setOutput(output);
  remoteAudioRouter.sync(slots);
  setMusicMeterAudible(!output.deafened && output.volume > 0 && slots.some(s => s.music && s.volume > 0));
}

export async function uploadFiles(files: File[]): Promise<void> {
  const channelId = uiContext.state.selectedChannelId;
  const attach = uiContext.rootEl.querySelector<HTMLInputElement>("#attach-input");
  if (!channelId || files.length === 0 || !attach || attach.disabled) return;
  const drafts = uiContext.state.attachmentDrafts;
  const draft: AttachmentDraft = drafts.get(channelId) ?? { uploads: [], uploading: 0, sending: 0 };
  const slotsLeft =
    uiContext.MAX_ATTACHMENTS - draft.uploads.length - draft.uploading - draft.sending;
  if (slotsLeft <= 0) {
    uiContext.state.status = t("attachment.limit", { count: uiContext.MAX_ATTACHMENTS });
    render();
    return;
  }
  let truncated = false;
  if (files.length > slotsLeft) {
    files = files.slice(0, slotsLeft);
    truncated = true;
  }
  draft.uploading += files.length;
  drafts.set(channelId, draft);
  render();
  const results = await Promise.allSettled(
    files.map((f) =>
      uiContext.httpClient.uploadFile<PendingUpload>("/api/v1/uploads", f),
    ),
  );
  const uploaded: PendingUpload[] = [];
  let firstError: unknown = null;
  for (const r of results) {
    if (r.status === "fulfilled") uploaded.push(r.value);
    else if (firstError === null) firstError = r.reason;
  }
  if (uiContext.state.attachmentDrafts.get(channelId) !== draft) return;
  draft.uploading -= files.length;
  draft.uploads.push(...uploaded);
  if (firstError) {
    uiContext.state.status = describeError(firstError);
  } else if (truncated) {
    uiContext.state.status = t("attachment.skipped", { count: uiContext.MAX_ATTACHMENTS });
  }
  render();
}

export function attachDropZoneHandlers(): void {
  const content = uiContext.rootEl.querySelector<HTMLElement>("main.content");
  const zone = uiContext.rootEl.querySelector<HTMLDivElement>("#drop-zone");
  if (!content || !zone) return;
  const canDropFiles = (event: DragEvent) =>
    hasFiles(event) && !!uiContext.rootEl.querySelector("#attach-input:not(:disabled)");
  let depth = 0;
  const show = () => {
    zone.hidden = false;
  };
  const hide = () => {
    depth = 0;
    zone.hidden = true;
  };
  bindEvent(
    content,
    "dragenter",
    (e) => {
      if (!canDropFiles(e)) return;
      e.preventDefault();
      depth++;
      show();
    },
    "bind-225686",
  );
  bindEvent(
    content,
    "dragover",
    (e) => {
      if (!canDropFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    },
    "bind-225820",
  );
  bindEvent(
    content,
    "dragleave",
    (e) => {
      if (!hasFiles(e)) return;
      depth--;
      if (depth <= 0) hide();
    },
    "bind-225988",
  );
  bindEvent(
    content,
    "drop",
    async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      hide();
      if (!canDropFiles(e)) return;
      const files = e.dataTransfer ? Array.from(e.dataTransfer.files) : [];
      if (files.length > 0) await uploadFiles(files);
    },
    "bind-226114",
  );
}

export function hasFiles(e: DragEvent): boolean {
  const types = e.dataTransfer?.types;
  if (!types) return false;
  for (let i = 0; i < types.length; i++) {
    if (types[i] === "Files") return true;
  }
  return false;
}
