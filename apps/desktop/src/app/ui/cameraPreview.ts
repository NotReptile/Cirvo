import { wrapCameraTrack, type CameraPipeline } from "../../call/videoEffects";
import { buildVideoConstraints, getVoiceSettings, updateVoiceSettings, type CameraEffect } from "../../call/voiceSettings";
import { t } from "../i18n";
import { icon } from "../icons";
import { uiContext } from "../state";
import "./cameraPreview.css";

let activeDialog: HTMLDialogElement | null = null;

export async function toggleCameraFromUI(kind: "voice" | "call"): Promise<void> {
  const manager = kind === "voice" ? uiContext.voiceMgr : uiContext.callMgr;
  const snapshot = manager.getSnapshot();
  if (snapshot.state !== "active") return;
  if (snapshot.cameraOn) {
    await manager.toggleCamera();
    return;
  }
  if (activeDialog) { activeDialog.focus(); return; }
  const session = "callId" in snapshot ? snapshot.callId : snapshot.channelId;
  const dialog = document.createElement("dialog");
  activeDialog = dialog;
  dialog.className = "camera-preview-dialog";
  dialog.setAttribute("aria-labelledby", "camera-preview-title");
  dialog.innerHTML = `<header>${icon("camera",{size:20})}<h2 id="camera-preview-title">${t("camera.preview.title")}</h2>
    <button type="button" class="camera-close" aria-label="${t("common.cancel")}">${icon("x")}</button></header>
    <div class="camera-preview-frame"><video muted autoplay playsinline disablepictureinpicture></video>
    <span role="status"></span></div>
    <div class="camera-preview-options"><label>${t("vs.cam.device")}<select name="camera"></select></label>
    <label>${t("vs.cam.effect")}<select name="effect"></select></label></div>
    <footer><button type="button" class="ghost" data-retry hidden>${icon("retry",{size:15})}${t("camera.preview.retry")}</button>
    <button type="button" class="ghost" data-cancel>${t("common.cancel")}</button>
    <button type="button" class="primary" data-start disabled>${icon("camera",{size:16})}${t("camera.preview.start")}</button></footer>`;
  const video = dialog.querySelector("video")!;
  const status = dialog.querySelector<HTMLElement>('[role="status"]')!;
  const camera = dialog.querySelector<HTMLSelectElement>('[name="camera"]')!;
  const effect = dialog.querySelector<HTMLSelectElement>('[name="effect"]')!;
  const start = dialog.querySelector<HTMLButtonElement>("[data-start]")!;
  const retry = dialog.querySelector<HTMLButtonElement>("[data-retry]")!;
  const devices = navigator.mediaDevices;
  const preferences = getVoiceSettings();
  let selected = preferences.videoInputId ?? "";
  let generation = 0;
  let pipeline: CameraPipeline | undefined;
  let acquiring: MediaStreamTrack | undefined;
  let confirmed = false;
  let closed = false;
  const effects: [CameraEffect, string][] = [["none","none"],["blur-light","blurLight"],["blur-strong","blurStrong"]];
  for (const [value, key] of effects) effect.add(new Option(t("vs.cam.effect." + key), value));
  effect.value = preferences.cameraEffect;

  async function refreshDevices(): Promise<void> {
    const cameras = (await devices?.enumerateDevices().catch(() => []) ?? []).filter(device => device.kind === "videoinput");
    if (closed) return;
    camera.replaceChildren(new Option(t("camera.preview.default"), ""));
    cameras.forEach((device, index) => {
      if (device.deviceId) camera.add(new Option(device.label || t("camera.preview.number", {n: index + 1}), device.deviceId));
    });
    camera.value = cameras.some(device => device.deviceId === selected) ? selected : "";
  }
  function release(): void {
    video.srcObject = null;
    acquiring?.stop();
    acquiring = undefined;
    pipeline?.dispose();
    pipeline = undefined;
  }
  async function preview(): Promise<void> {
    const request = ++generation;
    release();
    start.disabled = true;
    retry.hidden = true;
    status.textContent = t("camera.preview.loading");
    let raw: MediaStreamTrack | undefined;
    try {
      if (!devices?.getUserMedia) throw new DOMException("", "NotFoundError");
      const stream = await devices.getUserMedia({video: buildVideoConstraints(selected || null), audio: false});
      raw = stream.getVideoTracks()[0];
      if (!raw) throw new DOMException("", "NotFoundError");
      if (request !== generation || closed) { raw.stop(); return; }
      acquiring = raw;
      void refreshDevices();
      const chosenEffect = effect.value as CameraEffect;
      const next = await wrapCameraTrack(raw, chosenEffect);
      if (request !== generation || closed) { next.dispose(); return; }
      acquiring = undefined;
      pipeline = next;
      if (chosenEffect !== "none" && !next.active) {
        release();
        status.textContent = t("camera.preview.noBlur");
        retry.hidden = false;
        return;
      }
      raw.addEventListener("ended", () => {
        if (closed || generation !== request) return;
        release();
        start.disabled = true;
        retry.hidden = false;
        status.textContent = t("camera.preview.missing");
      }, {once: true});
      video.srcObject = new MediaStream([next.track]);
      await video.play();
      if (closed || request !== generation) return;
      status.textContent = "";
      start.disabled = false;
    } catch (error) {
      if (closed || request !== generation) return;
      raw?.stop();
      release();
      const name = error instanceof Error ? error.name : "";
      if (name === "OverconstrainedError" && selected) { selected = ""; void preview(); return; }
      status.textContent = t(name === "NotAllowedError" ? "camera.preview.denied" :
        name === "NotFoundError" ? "camera.preview.missing" : "camera.preview.unavailable");
      retry.hidden = false;
      void refreshDevices();
    }
  }
  const onClosed = new Promise<void>(resolve => dialog.addEventListener("close", () => {
    closed = true;
    ++generation;
    devices?.removeEventListener("devicechange", refreshDevices);
    resolve();
  }, {once:true}));
  dialog.querySelector(".camera-close")!.addEventListener("click", () => dialog.close());
  dialog.querySelector("[data-cancel]")!.addEventListener("click", () => dialog.close());
  camera.onchange = () => { selected = camera.value; void preview(); };
  effect.onchange = retry.onclick = () => { void preview(); };
  start.onclick = () => { confirmed = !!pipeline && !start.disabled; dialog.close(); };
  document.body.append(dialog);
  dialog.showModal();
  const stillInCall = () => {
    const now = manager.getSnapshot();
    return now.state === "active" && !now.cameraOn && ("callId" in now ? now.callId : now.channelId) === session;
  };
  const unsubscribe = manager.subscribe(() => { if (!stillInCall() && dialog.open) dialog.close(); });
  devices?.addEventListener("devicechange", refreshDevices);
  void refreshDevices();
  void preview();
  try {
    await onClosed;
    if (confirmed && pipeline && pipeline.track.readyState === "live" && stillInCall()) {
      const chosen = pipeline;
      pipeline = undefined;
      updateVoiceSettings({videoInputId: selected || null, cameraEffect: effect.value as CameraEffect});
      await manager.toggleCamera(chosen);
    }
  } finally {
    unsubscribe();
    release();
    dialog.remove();
    activeDialog = null;
  }
}
