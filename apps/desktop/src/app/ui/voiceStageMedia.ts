import { delegate } from "../dom";
import { describeError } from "../errors";
import { t } from "../i18n";
import { icon } from "../icons";
import { queueRender } from "../runtime";
import { uiContext } from "../state";
import { openCirvoScreenPip, supportsCirvoScreenPip } from "../tauriScreenPip";
import { escapeHtml } from "../util/html";
import { setTransientStatus } from "./helpers";
import { selectChannel } from "./loaders";
import { resolveVoiceAppearance } from "./profileAppearance";
import { closeVoiceFullscreen } from "./voiceFullscreen";
import { setStageContext } from "./voiceLayout";

export type StageVideoSlot = "camera" | "screen";

let fallbackSession: string | null = null;
let nativeVideo: HTMLVideoElement | null = null;
let cirvoPip: { sessionId: string; window: NonNullable<ReturnType<typeof openCirvoScreenPip>> } | null = null;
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

export function bindStageVideo(video: HTMLVideoElement, stream: MediaStream | null, remoteScreen?: string): void {
  if (video.srcObject !== stream) video.srcObject = stream;
  if (!remoteScreen || !stream) {
    video.onresize = null;
    return;
  }
  const update = () => {
    const track = stream.getVideoTracks()[0];
    if (track && video.srcObject === stream) uiContext.voiceMgr.updateRemoteScreenPlayout(remoteScreen, track, video.videoHeight);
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
  const caption = participant ? `${label} · ${resolveVoiceAppearance(participant).name}` : label;
  const title = `${caption} — Cirvo`;
  if (doc.title !== title) doc.title = title;
  doc.documentElement.lang = document.documentElement.lang;
  const titleText = doc.querySelector("[data-pip-title]");
  const live = doc.querySelector("[data-pip-live]");
  const close = doc.querySelector("[data-pip-close]");
  if (titleText && titleText.textContent !== caption) titleText.textContent = caption;
  if (live) live.textContent = t("voice.pip.live");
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
    bindStageVideo(video, stream, video.dataset.floatingVoiceScreen && sessionId !== sid ? sessionId : undefined);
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
