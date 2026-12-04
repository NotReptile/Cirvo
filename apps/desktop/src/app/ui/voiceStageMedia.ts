import { delegate } from "../dom";
import { describeError } from "../errors";
import { t } from "../i18n";
import { icon } from "../icons";
import { queueRender } from "../runtime";
import { uiContext } from "../state";
import { escapeHtml } from "../util/html";
import { setTransientStatus } from "./helpers";
import { selectChannel } from "./loaders";
import { resolveVoiceAppearance } from "./profileAppearance";
import { closeVoiceFullscreen } from "./voiceFullscreen";
import { setStageContext } from "./voiceLayout";

export type StageVideoSlot = "camera" | "screen";

let fallbackSession: string | null = null;
let nativeVideo: HTMLVideoElement | null = null;
let pipRequest = 0;
let callKey = "";
let focusListenersInstalled = false;
let previewPaused = false;
let voiceRoom: { channelId: string; workspaceId: string } | null = null;
const watchedTracks = new WeakSet<MediaStreamTrack>();
const endedScreens = new Set<string>();

export function getStageVideoStream(sessionId: string, slot: StageVideoSlot): MediaStream | null {
  const { voiceSnapshot } = uiContext.state;
  if (!voiceSnapshot?.channelId || !voiceSnapshot.participants.some(p => p.sessionId === sessionId)) return null;
  return sessionId === voiceSnapshot.selfSessionId
    ? uiContext.voiceMgr.getLocalVideoStream(slot)
    : uiContext.voiceMgr.getRemoteVideoStream(sessionId, slot);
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
  if (video && document.pictureInPictureElement === video) {
    await document.exitPictureInPicture().catch(() => {});
  }
  if (video) releasePipVideo(video);
}

function releasePipVideo(video: HTMLVideoElement): void {
  video.pause();
  video.srcObject = null;
  video.remove();
}

function closeStreamPip(sessionId: string): void {
  if (nativeVideo?.dataset.pipSource === sessionId) void closeNativePip();
  if (fallbackSession === sessionId) fallbackSession = null;
}

export function closeVoicePip(): void {
  void closeNativePip();
  if (fallbackSession) {
    fallbackSession = null;
    queueRender("voice");
  }
  updatePipButtons();
}

export function isStageScreenActive(sessionId: string, sharing: boolean): boolean {
  if (!sharing) return false;
  const track = getStageVideoStream(sessionId, "screen")?.getVideoTracks()[0];
  if (track?.readyState === "live") return true;
  return !track && !endedScreens.has(sessionId);
}

function syncScreenLifecycle(): void {
  const snapshot = uiContext.state.voiceSnapshot;
  const shares = new Set(snapshot?.participants.filter(participant => participant.sessionId === snapshot.selfSessionId
    ? snapshot.screenSharing : participant.screenSharing).map(participant => participant.sessionId));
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
      const current = getStageVideoStream(sid, "screen")?.getVideoTracks()[0];
      if (current && current !== track) return;
      endedScreens.add(sid);
      closeStreamPip(sid);
      queueRender("voice");
    }, { once: true });
  }
  const id = nativeVideo?.dataset.pipSource;
  if (id && nativeVideo) {
    if (!isStageScreenActive(id, shares.has(id))) void closeNativePip();
    else {
      const current = getStageVideoStream(id, "screen");
      if (current && nativeVideo.srcObject !== current) {
        nativeVideo.srcObject = current;
        void nativeVideo.play().catch(() => {});
      }
    }
  }
  if (fallbackSession && !isStageScreenActive(fallbackSession, shares.has(fallbackSession))) {
    fallbackSession = null;
    queueRender("voice");
  }
}

async function toggleScreenPip(video: HTMLVideoElement): Promise<void> {
  const sessionId = video.dataset.voiceScreenVideo;
  if (!sessionId) return;
  if (nativeVideo?.dataset.pipSource === sessionId || fallbackSession === sessionId) {
    closeStreamPip(sessionId);
    updatePipButtons();
    queueRender("voice");
    return;
  }
  if (nativeVideo) void closeNativePip();
  const request = ++pipRequest;
  fallbackSession = null;
  if (video.srcObject && document.pictureInPictureEnabled && typeof video.requestPictureInPicture === "function") {
    // The persistent video keeps playing while navigation replaces the participant tiles.
    const player = document.createElement("video");
    player.muted = true;
    player.playsInline = true;
    player.dataset.pipSource = sessionId;
    player.hidden = true;
    player.srcObject = video.srcObject;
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
        updatePipButtons();
      }, { once: true });
      updatePipButtons();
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
    const pressed = button.dataset.voicePip === fallbackSession || button.dataset.voicePip === nativeVideo?.dataset.pipSource;
    const label = t(pressed ? "voice.stage.close_pip" : "voice.stage.pip");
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
  const showOwn = ownSlot && (dmMode || selectedChannelId !== snapshot.channelId);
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
      <span class="voice-preview-paused" ${previewPaused ? "" : "hidden"}>${t("voice.stage.preview_paused")}</span>
    </section>` : ""}
  </div>`;
}

function updateOwnPreview(): void {
  const video = uiContext.rootEl.querySelector<HTMLVideoElement>("video[data-floating-voice-self]");
  const preview = video?.closest(".voice-self-preview");
  const status = preview?.querySelector<HTMLElement>(".voice-preview-paused");
  if (!video || !status) return;
  status.hidden = !previewPaused;
  video.autoplay = !previewPaused;
  if (previewPaused) video.pause();
  else if (video.srcObject && video.paused) void video.play().catch(() => {});
}

export function attachVoiceOverlays(): void {
  syncScreenLifecycle();
  if (!focusListenersInstalled) {
    focusListenersInstalled = true;
    const sync = () => {
      previewPaused = document.hidden || !document.hasFocus();
      updateOwnPreview();
    };
    window.addEventListener("blur", sync);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    sync();
  }
  const sid = uiContext.state.voiceSnapshot?.selfSessionId;
  for (const video of uiContext.rootEl.querySelectorAll<HTMLVideoElement>("video[data-floating-voice-screen], video[data-floating-voice-self]")) {
    const sessionId = video.dataset.floatingVoiceScreen ?? sid;
    if (!sessionId) continue;
    const stream = getStageVideoStream(sessionId, video.dataset.floatingVoiceSelf === "camera" ? "camera" : "screen");
    if (video.srcObject !== stream) video.srcObject = stream;
  }
  updateOwnPreview();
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
    uiContext.state.dmMode = false;
    try {
      if (uiContext.state.selectedWorkspaceId !== workspaceId) {
        const { selectWorkspace } = await import("./session");
        await selectWorkspace(workspaceId);
      }
      if (uiContext.state.channels.some(channel => channel.id === channelId)) await selectChannel(channelId);
    } catch (error) {
      setTransientStatus(describeError(error));
    }
  }, "voice-preview-jump");
}
