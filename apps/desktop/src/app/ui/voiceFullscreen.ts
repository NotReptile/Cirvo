import { t } from "../i18n";
import { icon } from "../icons";

const IDLE_MS = 2500;

interface FullscreenView {
  key: string;
  root: HTMLElement;
  dialog: HTMLDialogElement;
  panel: HTMLElement;
  video: HTMLVideoElement;
  events: AbortController;
  track: MediaStreamTrack | null;
  timer: number | undefined;
  native: boolean;
}

let active: FullscreenView | null = null;

function findTile(root: HTMLElement, key: string): HTMLElement | null {
  return root.querySelector(`[data-voice-stage-key="${CSS.escape(key)}"]`);
}

function liveStream(tile: HTMLElement | null): MediaStream | null {
  const stream = tile?.querySelector("video")?.srcObject;
  return stream instanceof MediaStream && stream.getVideoTracks().some(track => track.readyState === "live")
    ? stream : null;
}

function leaveNative(panel: HTMLElement): void {
  if (document.fullscreenElement === panel) void document.exitFullscreen().catch(() => {});
}

export function closeVoiceFullscreen(restoreFocus = true): void {
  const view = active;
  if (!view) return;
  active = null;
  view.events.abort();
  window.clearTimeout(view.timer);
  view.track?.removeEventListener("ended", closeOnTrackEnd);
  leaveNative(view.panel);
  view.video.srcObject = null;
  view.dialog.close();
  view.dialog.remove();
  if (restoreFocus) findTile(view.root, view.key)?.querySelector<HTMLButtonElement>("[data-voice-fs]")?.focus({ preventScroll: true });
}

function closeOnTrackEnd(): void {
  closeVoiceFullscreen();
}

function setStream(view: FullscreenView, stream: MediaStream): void {
  if (view.video.srcObject === stream) return;
  view.track?.removeEventListener("ended", closeOnTrackEnd);
  view.track = stream.getVideoTracks().find(track => track.readyState === "live") ?? null;
  view.track?.addEventListener("ended", closeOnTrackEnd, { once: true });
  view.video.srcObject = stream;
  void view.video.play().catch(() => {});
}

export function syncVoiceFullscreen(): void {
  if (!active) return;
  const stream = liveStream(findTile(active.root, active.key));
  if (stream) setStream(active, stream);
  else closeVoiceFullscreen(false);
}

export function openVoiceFullscreen(root: HTMLElement, tile: HTMLElement): boolean {
  const key = tile.dataset.voiceStageKey;
  const stream = liveStream(tile);
  if (active || !key || !stream) return false;

  const dialog = document.createElement("dialog");
  dialog.className = "voice-fullscreen";
  dialog.dataset.voiceFullscreen = key;
  dialog.setAttribute("aria-label", t("voice.stage.fullscreen"));
  const panel = document.createElement("div");
  panel.className = "voice-fullscreen-panel";
  const video = document.createElement("video");
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  video.disablePictureInPicture = true;
  const exit = document.createElement("button");
  exit.type = "button";
  exit.className = "voice-fullscreen-exit";
  exit.setAttribute("data-voice-fs-exit", "");
  const label = document.createElement("span");
  label.textContent = t("voice.stage.exit_fullscreen");
  exit.innerHTML = icon("minimize", { size: 18 });
  exit.append(label);
  panel.append(video, exit);
  dialog.append(panel);
  document.body.append(dialog);

  const view: FullscreenView = {
    key, root, dialog, panel, video, events: new AbortController(), track: null, timer: undefined, native: false,
  };
  active = view;
  const signal = view.events.signal;
  // The modal covers the whole webview while the browser grants or declines native fullscreen.
  dialog.showModal();
  dialog.focus({ preventScroll: true });
  setStream(view, stream);

  const wake = () => {
    dialog.classList.remove("idle");
    window.clearTimeout(view.timer);
    view.timer = window.setTimeout(() => {
      if (document.activeElement === exit) dialog.focus({ preventScroll: true });
      dialog.classList.add("idle");
    }, IDLE_MS);
  };
  wake();
  dialog.addEventListener("pointermove", wake, { passive: true, signal });
  dialog.addEventListener("pointerdown", wake, { passive: true, signal });
  dialog.addEventListener("touchstart", wake, { passive: true, signal });
  window.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeVoiceFullscreen();
      return;
    }
    wake();
    if (event.key === "Tab") {
      event.preventDefault();
      event.stopImmediatePropagation();
      exit.focus({ preventScroll: true });
    }
  }, { capture: true, signal });
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    closeVoiceFullscreen();
  }, { signal });
  exit.addEventListener("click", () => closeVoiceFullscreen(), { signal });
  document.addEventListener("fullscreenchange", () => {
    if (document.fullscreenElement === panel) view.native = true;
    else if (view.native) closeVoiceFullscreen();
  }, { signal });
  if (document.fullscreenEnabled && panel.requestFullscreen) {
    void panel.requestFullscreen({ navigationUI: "hide" }).then(() => {
      if (active !== view) leaveNative(panel);
    }, () => {});
  }
  return true;
}
