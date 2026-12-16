import { delegate } from "../dom";
import { describeError } from "../errors";
import { t } from "../i18n";
import { icon } from "../icons";
import { queueRender } from "../runtime";
import { uiContext } from "../state";
import { openCirvoScreenPip, supportsCirvoScreenPip } from "../tauriScreenPip";
import { escapeHtml } from "../util/html";
import { setTransientStatus } from "./helpers";
import { openWorkspaceChannel } from "./loaders";
import { resolveVoiceAppearance } from "./profileAppearance";
import { closeVoiceFullscreen } from "./voiceFullscreen";
import { setStageContext } from "./voiceLayout";
import { bindLocalPreview, previewNotice } from "./localPreview";

export type StageVideoSlot = "camera" | "screen";

let fallbackSession: string | null = null;
let nativeVideo: HTMLVideoElement | null = null;
let cirvoPip: { sessionId: string; window: NonNullable<ReturnType<typeof openCirvoScreenPip>> } | null = null;
let pipRequest = 0;
let callKey = "";
let voiceRoom: { channelId: string; workspaceId: string } | null = null;
const watchedTracks = new WeakSet<MediaStreamTrack>();
const endedScreens = new Set<string>();

export function getStageVideoStream(sessionId: string, slot: StageVideoSlot): MediaStream | null {
  const { voiceSnapshot } = uiContext.state;
  const participant = voiceSnapshot?.participants.find(p => p.sessionId === sessionId);
  if (!voiceSnapshot?.channelId || !participant) return null;
  const self = sessionId === voiceSnapshot.selfSessionId;
  if (slot === "screen" && !self && participant.watchingScreen === false) return null;
  return self
    ? uiContext.voiceMgr.getLocalVideoStream(slot)
    : uiContext.voiceMgr.getRemoteVideoStream(sessionId, slot);
}

export function bindStageVideo(video: HTMLVideoElement, stream: MediaStream | null, remoteScreen?: string): void {
  if (video.srcObject !== stream) video.srcObject = stream;
  if (!remoteScreen || !stream) {
    video.onresize = null;
    return;
  }
  const update = () => {
    const track = stream.getVideoTracks()[0];
    if (track && video.srcObject === stream) {
      // Reusing a detached video across grid, focus and PiP may leave it
      // paused even though the receiver is still decoding the live track.
      if (video.isConnected && video.paused && track.readyState === "live") void video.play().catch(() => {});
      uiContext.voiceMgr.updateRemoteScreenPlayout(remoteScreen, track, video.videoHeight);
    }
  };
  video.onresize = update;
  update();
}

export function syncVoiceStageContext(): void {
  const s = uiContext.state;
  const channelId = s.voiceSnapshot?.channelId;
  const knownRoom = s.channels.find(channel => channel.id === channelId);
  if (knownRoom) voiceRoom = { channelId: knownRoom.id, workspaceId: knownRoom.workspaceId };
  else if (voiceRoom?.channelId !== channelId) voiceRoom = null;
  const connected = JSON.stringify([channelId, s.voiceSnapshot?.selfSessionId]);
  if (setStageContext(JSON.stringify([s.me?.id, s.dmMode, s.selectedWorkspaceId, s.selectedChannelId, connected]))) {
    closeVoiceFullscreen(false);
  }
  if (callKey !== connected) {
    callKey = connected;
    void closeNativePip();
    fallbackSession = null;
  }
}

async function closeNativePip(): Promise<void> {
  pipRequest++;
  const video = nativeVideo;
  nativeVideo = null;
  const popup = cirvoPip;
  cirvoPip = null;
  popup?.window.close();
  if (video && document.pictureInPictureElement === video) {
    await document.exitPictureInPicture().catch(() => {});
  }
  if (video) releasePipVideo(video);
}

function releasePipVideo(video: HTMLVideoElement): void {
  video.pause();
  video.onresize = null;
  video.srcObject = null;
  video.remove();
}

function closeStreamPip(sessionId: string): void {
  if (cirvoPip?.sessionId === sessionId || nativeVideo?.dataset.pipSource === sessionId) void closeNativePip();
  if (fallbackSession === sessionId) fallbackSession = null;
}

// Detach before the stage layout drops a stopped video. The same browser
// element may otherwise keep the old stream alive until garbage collection.
// The manager owns the media tracks; never stop a participant's camera/voice.
export function stopWatchingScreen(sessionId: string): void {
  if (sessionId === uiContext.state.voiceSnapshot?.selfSessionId) return;
  closeStreamPip(sessionId);
  endedScreens.delete(sessionId);
  const selector = "video[data-voice-screen-video], video[data-floating-voice-screen]";
  for (const video of uiContext.rootEl.querySelectorAll<HTMLVideoElement>(selector)) {
    if ((video.dataset.voiceScreenVideo ?? video.dataset.floatingVoiceScreen) !== sessionId) continue;
    video.pause();
    bindStageVideo(video, null);
  }
}

export function isScreenInPip(sessionId: string): boolean {
  return fallbackSession === sessionId || (nativeVideo?.dataset.pipSource === sessionId &&
    (cirvoPip?.sessionId === sessionId || document.pictureInPictureElement === nativeVideo));
}

export function closeVoicePip(): void {
  if (!nativeVideo && !cirvoPip && !fallbackSession) return;
  void closeNativePip();
  fallbackSession = null;
  queueRender("voice");
}

export function isStageScreenActive(sessionId: string, sharing: boolean): boolean {
  if (!sharing) return false;
  const snapshot = uiContext.state.voiceSnapshot;
  if (snapshot && sessionId !== snapshot.selfSessionId &&
      snapshot.participants.some(p => p.sessionId === sessionId && p.watchingScreen === false)) return false;
  const track = getStageVideoStream(sessionId, "screen")?.getVideoTracks()[0];
  if (track?.readyState === "live") return true;
  return !track && !endedScreens.has(sessionId);
}

function syncScreenLifecycle(): void {
  const snapshot = uiContext.state.voiceSnapshot;
  const shares = new Set(snapshot?.participants.filter(participant => participant.sessionId === snapshot.selfSessionId
    ? snapshot.screenSharing : participant.screenSharing && participant.watchingScreen !== false).map(participant => participant.sessionId));
  for (const id of endedScreens) {
    if (!shares.has(id)) endedScreens.delete(id);
  }
  for (const sid of shares) {
    const track = getStageVideoStream(sid, "screen")?.getVideoTracks()[0];
    if (!track || track.readyState !== "live") continue;
    endedScreens.delete(sid);
    if (watchedTracks.has(track)) continue;
    watchedTracks.add(track);
    track.addEventListener("ended", () => {
      const currentParticipant = uiContext.state.voiceSnapshot?.participants.find(p => p.sessionId === sid);
      if (!currentParticipant || currentParticipant.watchingScreen === false) return;
      const current = getStageVideoStream(sid, "screen")?.getVideoTracks()[0];
      if (current && current !== track) return;
      endedScreens.add(sid);
      closeStreamPip(sid);
      queueRender("voice");
    }, { once: true });
  }
  const id = cirvoPip?.sessionId ?? nativeVideo?.dataset.pipSource;
  if (id) {
    if (!isStageScreenActive(id, shares.has(id))) void closeNativePip();
    else if (nativeVideo) {
      if (cirvoPip) updateCirvoPipTitle(nativeVideo.ownerDocument, id);
      if (bindPipTrack(nativeVideo, id)) void nativeVideo.play().catch(() => {});
    }
  }
  if (fallbackSession && !isStageScreenActive(fallbackSession, shares.has(fallbackSession))) {
    fallbackSession = null;
    queueRender("voice");
  }
}

function bindPipTrack(video: HTMLVideoElement, sessionId: string): boolean {
  const track = getStageVideoStream(sessionId, "screen")?.getVideoTracks()[0];
  const previous = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  if (track === previous) return false;
  bindStageVideo(video, track ? new MediaStream([track]) : null,
    sessionId !== uiContext.state.voiceSnapshot?.selfSessionId ? sessionId : undefined);
  return !!track;
}

function updateCirvoPipTitle(doc: Document, sessionId: string): void {
  const participant = uiContext.state.voiceSnapshot?.participants.find(p => p.sessionId === sessionId);
  const label = t("voice.stage.screen");
  const name = participant ? resolveVoiceAppearance(participant).name : label;
  const caption = participant ? `${label} · ${name}` : label;
  const title = `${caption} — Cirvo`;
  if (doc.title !== title) doc.title = title;
  doc.documentElement.lang = document.documentElement.lang;
  const titleText = doc.querySelector("[data-pip-title]");
  const close = doc.querySelector("[data-pip-close]");
  if (titleText && titleText.textContent !== name) titleText.textContent = name;
  if (close) close.setAttribute("aria-label", t("voice.pip.return"));
}

async function toggleScreenPip(video: HTMLVideoElement): Promise<void> {
  const sessionId = video.dataset.voiceScreenVideo;
  if (!sessionId) return;
  if (cirvoPip?.sessionId === sessionId || nativeVideo?.dataset.pipSource === sessionId || fallbackSession === sessionId) {
    closeStreamPip(sessionId);
    updatePipButtons();
    queueRender("voice");
    return;
  }
  if (nativeVideo || cirvoPip) void closeNativePip();
  const request = ++pipRequest;
  fallbackSession = null;
  if (supportsCirvoScreenPip() && getStageVideoStream(sessionId, "screen")?.getVideoTracks().length) {
    const popup = openCirvoScreenPip(() => {
      if (cirvoPip?.window !== popup) return;
      void closeNativePip();
      queueRender("voice");
    });
    if (popup) {
      cirvoPip = { sessionId, window: popup };
      const player = await popup.player();
      if (request !== pipRequest) return;
      if (player && isStageScreenActive(sessionId, true)) {
        nativeVideo = player;
        player.dataset.pipSource = sessionId;
        updateCirvoPipTitle(player.ownerDocument, sessionId);
        bindPipTrack(player, sessionId);
        void player.play().catch(() => {});
        queueRender("voice");
        return;
      }
      popup.close();
      cirvoPip = null;
    }
  } else if (video.srcObject && document.pictureInPictureEnabled && typeof video.requestPictureInPicture === "function") {
    // The persistent video keeps playing while navigation replaces the participant tiles.
    const player = document.createElement("video");
    player.muted = true;
    player.playsInline = true;
    player.dataset.pipSource = sessionId;
    player.hidden = true;
    bindPipTrack(player, sessionId);
    document.body.append(player);
    nativeVideo = player;
    try {
      await player.play();
      if (request !== pipRequest) return;
      await player.requestPictureInPicture();
      if (request !== pipRequest || !isStageScreenActive(sessionId, true)) {
        if (document.pictureInPictureElement === player) await document.exitPictureInPicture();
        if (nativeVideo === player) nativeVideo = null;
        releasePipVideo(player);
        return;
      }
      player.addEventListener("leavepictureinpicture", () => {
        if (nativeVideo === player) nativeVideo = null;
        releasePipVideo(player);
        queueRender("voice");
      }, { once: true });
      queueRender("voice");
      return;
    } catch {
      if (nativeVideo === player) nativeVideo = null;
      releasePipVideo(player);
    }
  }
  if (request !== pipRequest || !video.isConnected || !isStageScreenActive(sessionId, true)) return;
  fallbackSession = sessionId;
  queueRender("voice");
}

function updatePipButtons(): void {
  for (const button of uiContext.rootEl.querySelectorAll<HTMLButtonElement>("[data-voice-pip]")) {
    const pressed = isScreenInPip(button.dataset.voicePip ?? "");
    const label = t(pressed ? "voice.pip.return" : "voice.stage.pip");
    button.setAttribute("aria-pressed", String(pressed));
    button.setAttribute("aria-label", label);
    button.dataset.tooltip = label;
  }
}

export function renderVoiceOverlays(): string {
  const { voiceSnapshot: snapshot, selectedChannelId, dmMode } = uiContext.state;
  const sid = snapshot?.selfSessionId;
  if (!snapshot?.channelId || !sid || snapshot.state === "leaving") return "";
  const ownScreen = isStageScreenActive(sid, snapshot.screenSharing);
  const ownSlot = ownScreen ? "screen" : snapshot.cameraOn ? "camera" : null;
  const showOwn = ownSlot && !(ownScreen && isScreenInPip(sid)) && (dmMode || selectedChannelId !== snapshot.channelId);
  const floating = snapshot.participants.find(participant => participant.sessionId === fallbackSession);
  const showFloating = floating && isStageScreenActive(floating.sessionId,
    floating.sessionId === sid ? snapshot.screenSharing : !!floating.screenSharing);
  if (!showOwn && !showFloating) return "";
  return `<div class="voice-floating-videos">
    ${showFloating ? `<section class="voice-floating-card" aria-label="${t("voice.stage.pip")}">
      <header><span>${escapeHtml(resolveVoiceAppearance(floating).name)}</span>
        <button type="button" class="ghost" data-close-voice-pip aria-label="${t("voice.stage.close_pip")}" data-tooltip="${t("voice.stage.close_pip")}">${icon("x", { size: 15 })}</button>
      </header>
      <video data-floating-voice-screen="${escapeHtml(floating.sessionId)}" autoplay muted playsinline disablepictureinpicture></video>
    </section>` : ""}
    ${showOwn ? `<section class="voice-floating-card voice-self-preview" aria-label="${t("voice.stage.self_preview")}">
      <header><span>${t(ownSlot === "screen" ? "voice.stage.self_screen" : "voice.stage.self_camera")}</span>
        ${voiceRoom ? `<button type="button" class="ghost" data-voice-preview-jump="${escapeHtml(snapshot.channelId)}" aria-label="${t("voice.stage.back")}" data-tooltip="${t("voice.stage.back")}">${icon("maximize", { size: 15 })}</button>` : ""}
      </header>
      <video data-floating-voice-self="${ownSlot}" autoplay muted playsinline disablepictureinpicture></video>
      ${previewNotice(ownSlot === "screen")}
    </section>` : ""}
  </div>`;
}

export function attachVoiceOverlays(): void {
  syncScreenLifecycle();
  const sid = uiContext.state.voiceSnapshot?.selfSessionId;
  for (const video of uiContext.rootEl.querySelectorAll<HTMLVideoElement>("video[data-floating-voice-screen], video[data-floating-voice-self]")) {
    const sessionId = video.dataset.floatingVoiceScreen ?? sid;
    if (!sessionId) continue;
    const stream = getStageVideoStream(sessionId, video.dataset.floatingVoiceSelf === "camera" ? "camera" : "screen");
    if (video.dataset.floatingVoiceSelf) bindLocalPreview(video, stream);
    else bindStageVideo(video, stream, sessionId !== sid ? sessionId : undefined);
  }
  updatePipButtons();
  delegate<HTMLButtonElement, "click">(uiContext.rootEl, "[data-voice-pip]", "click", (_ev, button) => {
    const video = button.closest("[data-voice-stream]")?.querySelector<HTMLVideoElement>("video[data-voice-screen-video]");
    if (video) void toggleScreenPip(video);
  }, "voice-pip");
  delegate<HTMLButtonElement, "click">(uiContext.rootEl, "[data-close-voice-pip]", "click", () => {
    fallbackSession = null;
    queueRender("voice");
  }, "voice-pip-close");
  delegate<HTMLButtonElement, "click">(uiContext.rootEl, "[data-voice-preview-jump]", "click", async (_ev, button) => {
    const channelId = button.dataset.voicePreviewJump;
    if (!channelId || voiceRoom?.channelId !== channelId) return;
    const workspaceId = voiceRoom.workspaceId;
    try {
      await openWorkspaceChannel(workspaceId, channelId);
    } catch (error) {
      setTransientStatus(describeError(error));
    }
  }, "voice-preview-jump");
}
