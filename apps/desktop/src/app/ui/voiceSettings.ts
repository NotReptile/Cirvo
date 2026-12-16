import type {
  CameraEffect,
  CameraResolution,
  DenoiserMode,
  VoiceSettings,
} from "../../call/voiceSettings";
import {
  buildAudioConstraints,
  buildVideoConstraints,
  getVoiceSettings,
  RECOMMENDED_DENOISER,
  updateVoiceSettings,
} from "../../call/voiceSettings";
import { bindEvent, delegate } from "../dom";
import { wrapMicStream, type MicPipeline } from "../../call/denoiser";
import { describeError } from "../errors";
import { formatChord, getBinding } from "../hotkeys";
import { t } from "../i18n";
import { icon } from "../icons";
import { watchForeground } from "../motion";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { escapeHtml } from "../util/html";
import { applyPttModeToActiveSessions, setMicTestIsolation, updatePttIndicator } from "./loaders";
import {
  attachScreenShareSettingsHandlers,
  renderScreenShareSettingsBlock,
  renderStreamDiagnostics,
} from "./settingsScreenShare";

const pages = ["audio", "camera", "share", "stats"] as const;
type VoicePage = typeof pages[number];
let voicePage: VoicePage = "audio";
let stopMeter: (() => void) | undefined;

function renderVoiceNavigation(): string {
  const labels = { audio: t("vs.tab.audio"), camera: t("vs.cam.title"), share: t("vs.tab.share"), stats: t("vs.tab.stats") };
  const glyphs = { audio: "headphones", camera: "camera", share: "screen", stats: "metrics" } as const;
  return `<div class="settings-switcher" role="tablist" aria-label="${t("settings.tab.voice")}">
    ${pages.map(page => `<button type="button" id="vs-tab-${page}" role="tab"
      aria-controls="vs-panel" aria-selected="${page === voicePage}" tabindex="${page === voicePage ? 0 : -1}"
      data-vs-tab="${page}">${icon(glyphs[page], { size: 17 })}${labels[page]}</button>`).join("")}
  </div>`;
}

let micGeneration = 0;
let monitorPipeline: MicPipeline | null = null;
let monitorContext: AudioContext | null = null;
let monitorGain: GainNode | null = null;
let monitorInput: MediaStream | null = null;
let micError = false;
let camGeneration = 0;
let deviceGeneration = 0;
let micPending = false;
let camPending = false;
let permissionPending = false;
let permissionGeneration = 0;
let deviceEventsAttached = false;
const voiceTabActive = () =>
  uiContext.state.modal === "settings" && uiContext.state.settings.tab === "voice";
const stopStream = (stream: MediaStream) =>
  stream.getTracks().forEach((track) => track.stop());

// This explicit action requests microphone consent only; it never starts a test.
export async function revealVoiceDeviceNames(): Promise<void> {
  if (permissionPending) return;
  const generation = ++permissionGeneration;
  permissionPending = true;
  render();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stopStream(stream);
    if (generation === permissionGeneration && voiceTabActive())
      refreshSettingsDevices();
  } catch (err) {
    if (generation === permissionGeneration && voiceTabActive())
      uiContext.state.status = describeError(err);
  } finally {
    if (generation === permissionGeneration) {
      permissionPending = false;
      if (voiceTabActive()) render();
    }
  }
}

export function renderSettingsVoiceTab(): string {
  ensureSettingsDevicesLoaded();
  ensureVoiceSettingsSubscribed();
  const s = getVoiceSettings();
  const devices = uiContext._settingsDevices;
  const sinkSupported =
    typeof (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId ===
    "function";
  const micTesting = micPending || uiContext._micTestStream !== null;
  const inConversation = !!(uiContext.state.voiceSnapshot?.channelId || uiContext.state.callSnapshot?.callId);
  const micHint = micError ? "vs.mictest.failed" : micPending ? "vs.mictest.pending"
    : !inConversation ? null : micTesting ? "vs.mictest.active" : "vs.mictest.hint";
  const camTesting = uiContext._camTestStream !== null;
  const needPerm =
    !devices ||
    (devices.audioInputs.length === 0 && devices.videoInputs.length === 0) ||
    devices.audioInputs.some((d) => !d.label);

  const audioInOptions = renderDeviceOptions(
    devices?.audioInputs ?? [],
    s.audioInputId,
  );
  const audioOutOptions = renderDeviceOptions(
    devices?.audioOutputs ?? [],
    s.audioOutputId,
  );
  const videoInOptions = renderDeviceOptions(
    devices?.videoInputs ?? [],
    s.videoInputId,
  );

  const anchor = uiContext._pendingSearchScroll;
  if (anchor) voicePage = anchor === t("vs.cam.title") ? "camera" : anchor === t("vs.ss.title") ? "share"
    : anchor === t("vs.ss.stats") ? "stats" : "audio";
  const panel = (body: string) => `${renderVoiceNavigation()}<div role="tabpanel" class="voice-preferences" id="vs-panel" aria-labelledby="vs-tab-${voicePage}" data-voice-page="${voicePage}">${body}</div>`;
  if (voicePage === "share") return panel(renderScreenShareSettingsBlock());
  if (voicePage === "stats") return panel(renderStreamDiagnostics());
  const refresh = `<button type="button" class="ghost" id="vs-refresh-devices" aria-label="${t("vs.devices.refresh")}" data-tooltip="${t("vs.devices.refresh")}">${icon("retry", {size:16})}</button>`;
  const audio = `
    <div class="settings-section vs-devices">
      <div class="settings-section-heading"><h3>${t("vs.voice.title")}</h3>${refresh}</div>
      <div class="device-pair">
      <div class="settings-row">
        <label for="vs-audio-in">${t("vs.mic")}</label>
        <select id="vs-audio-in" class="settings-select">
          <option value="" ${s.audioInputId ? "" : "selected"}>${t("vs.sysdefault.m")}</option>
          ${audioInOptions}
        </select>
      </div>
      <div class="settings-row">
        <label for="vs-audio-out">${t("vs.speakers")}</label>
        <select id="vs-audio-out" class="settings-select" ${sinkSupported ? "" : "disabled"}>
          <option value="" ${s.audioOutputId ? "" : "selected"}>${t("vs.sysdefault.m")}</option>
          ${audioOutOptions}
        </select>
        ${
          sinkSupported
            ? ""
            : `<small class="settings-hint">${t("vs.nosink")}</small>`
        }
      </div>
      <div class="settings-row settings-row-slider">
        <label for="vs-mic-gain">${t("vs.micgain")}</label>
        <div class="settings-slider-wrap">
          <input id="vs-mic-gain" type="range" min="0" max="200" step="1" value="${Math.round(s.micGain * 100)}" />
          <span id="vs-mic-gain-val" class="settings-slider-val">${Math.round(s.micGain * 100)}%</span>
        </div>
      </div>
      <div class="settings-row settings-row-slider">
        <label for="vs-out-vol">${t("vs.outvol")}</label>
        <div class="settings-slider-wrap">
          <input id="vs-out-vol" type="range" min="0" max="200" step="1" value="${Math.round(s.outputVolume * 100)}" />
          <span id="vs-out-vol-val" class="settings-slider-val">${Math.round(s.outputVolume * 100)}%</span>
        </div>
      </div>
      </div>
      <div class="settings-row vs-test-row">
        <button id="vs-test-mic" class="${micTesting ? "danger" : "primary"}" aria-pressed="${micTesting}"${micHint ? ' aria-describedby="vs-test-hint"' : ""}>
          ${icon(micTesting ? "pause" : "mic", {size:16})} ${micTesting ? t("vs.mictest.stop") : t("vs.mictest.start")}
        </button>
        ${uiContext._micTestStream ? '<div id="vs-test-meter" aria-hidden="true"><i></i></div>' : ""}
        ${needPerm && !micTesting ? `<button id="vs-device-permission" class="ghost" ${permissionPending ? "disabled" : ""}>${t("vs.devices.permission")}</button>` : ""}
      </div>
      ${micHint ? `<small id="vs-test-hint" class="settings-hint" role="status">${t(micHint)}</small>` : ""}
    </div>`;

  if (voicePage === "camera") return panel(`
    <div class="settings-section vs-camera">
      <div class="settings-section-heading"><h3>${t("vs.cam.title")}</h3>${refresh}</div>
      <div class="camera-layout">
      <div class="camera-options">
      <div class="settings-row">
        <label for="vs-video-in">${t("vs.cam.device")}</label>
        <select id="vs-video-in" class="settings-select">
          <option value="" ${s.videoInputId ? "" : "selected"}>${t("vs.sysdefault.n")}</option>
          ${videoInOptions}
        </select>
      </div>
      <div class="settings-row">
        <label>${t("vs.cam.res")}</label>
        <div class="settings-radio-group">
          ${(["360p", "720p", "1080p"] as CameraResolution[])
            .map(
              (r) => `
            <label class="settings-radio">
              <input type="radio" name="vs-res" value="${r}" ${s.cameraResolution === r ? "checked" : ""} />
              <span>${r}</span>
            </label>
          `,
            )
            .join("")}
        </div>
      </div>
      <div class="settings-row">
        <label>${t("vs.cam.effect")}</label>
        <div class="settings-radio-group">
          ${(
            [
              ["none", t("vs.cam.effect.none")],
              ["blur-light", t("vs.cam.effect.blurLight")],
              ["blur-strong", t("vs.cam.effect.blurStrong")],
            ] as [CameraEffect, string][]
          )
            .map(
              ([v, label]) => `
            <label class="settings-radio">
              <input type="radio" name="vs-cam-effect" value="${v}" ${s.cameraEffect === v ? "checked" : ""} />
              <span>${label}</span>
            </label>
          `,
            )
            .join("")}
        </div>
      </div>
      <div class="settings-row">
        <button id="vs-test-cam" class="${camTesting ? "danger" : "primary"}" aria-pressed="${camTesting}" aria-controls="vs-cam-preview" ${camPending ? "disabled" : ""}>
          ${icon("camera",{size:16})} ${camTesting ? t("vs.camtest.stop") : t("vs.camtest.start")}
        </button>
      </div>
      </div>
      <div class="camera-monitor" aria-busy="${camPending}">
        ${camTesting ? "" : icon(camPending ? "camera" : "camera-off", {size:32})}
        <video id="vs-cam-preview" class="vs-cam-preview" autoplay muted playsinline ${camTesting ? "" : "hidden"}></video>
      </div>
      </div>
    </div>`);
  const ptt = getBinding("push-to-talk");
  const hasKey = ptt.enabled && ptt.chord;
  const link = `<a href="#" data-settings-tab="hotkeys">${hasKey ? escapeHtml(formatChord(ptt.chord)) : t("vs.ptt.hotkeys_link")}</a>`;
  return panel(`${audio}
    <div class="settings-section">
      <h3>${t("vs.denoise.title")}</h3>
      ${renderDenoiserBlock(s)}
    </div>
    <div class="settings-section">
      <h3>${t("vs.ptt.title")}</h3>
      <label class="settings-check">
        <input type="checkbox" id="vs-ptt-enable" ${s.pushToTalk ? "checked" : ""} />
        <span>${t("vs.ptt.enable")}</span>
      </label>
      <small class="settings-hint">
        ${hasKey ? t("vs.ptt.hint", { link }) : link}
      </small>
      <div class="settings-row settings-row-slider" ${s.pushToTalk ? "" : 'style="opacity:0.5"'}>
        <label for="vs-ptt-delay">${t("vs.ptt.delay")}</label>
        <div class="settings-slider-wrap">
          <input id="vs-ptt-delay" type="range" min="0" max="2000" step="50" value="${s.pttReleaseDelay}" ${s.pushToTalk ? "" : "disabled"} />
          <span id="vs-ptt-delay-val" class="settings-slider-val">${t("vs.ptt.delay.ms", { v: s.pttReleaseDelay })}</span>
        </div>
        <small class="settings-hint">${t("vs.ptt.delay.hint")}</small>
      </div>
    </div>

    <div class="settings-section">
      <h3>${t("vs.advanced.title")}</h3>
      <label class="settings-check">
        <input type="checkbox" id="vs-ec" ${s.echoCancellation ? "checked" : ""} />
        <span>${t("vs.ec")}</span>
      </label>
      <label class="settings-check">
        <input type="checkbox" id="vs-agc" ${s.autoGainControl ? "checked" : ""} />
        <span>${t("vs.agc")}</span>
      </label>
    </div>
  `);
}

// Менять режим и интенсивность можно во время звонка.
export function renderDenoiserBlock(s: VoiceSettings): string {
  const modes: { id: DenoiserMode; label: string; sub: string }[] = [
    { id: "off", label: t("vs.dn.off"), sub: t("vs.dn.off.sub") },
    { id: "browser", label: t("vs.dn.browser"), sub: t("vs.dn.browser.sub") },
    { id: "rnnoise", label: t("vs.dn.rnnoise"), sub: t("vs.dn.rnnoise.sub") },
    { id: "cirvo", label: t("vs.dn.cirvo"), sub: t("vs.dn.cirvo.sub") },
    {
      id: "cirvo-aggressive",
      label: t("vs.dn.aggr"),
      sub: t("vs.dn.aggr.sub"),
    },
  ];
  const intensityActive = s.denoiserMode === "cirvo";
  const radios = modes
    .map((m) => {
      const checked = s.denoiserMode === m.id ? "checked" : "";
      return `
        <label class="vs-denoiser-option ${s.denoiserMode === m.id ? "active" : ""}">
          <input type="radio" name="vs-denoiser" value="${m.id}" ${checked} />
          ${m.id === RECOMMENDED_DENOISER ? `<span class="vs-denoiser-recommended">${t("vs.dn.recommended")}</span>` : ""}
          <div class="vs-denoiser-option-body">
            <div class="vs-denoiser-option-head">
              <span class="vs-denoiser-option-label">${escapeHtml(m.label)}</span>
              ${icon("check", {size:15})}
            </div>
            <div class="vs-denoiser-option-sub">${escapeHtml(m.sub)}</div>
          </div>
        </label>
      `;
    })
    .join("");
  return `
    <div class="vs-denoiser-list" role="radiogroup" aria-label="${t("vs.denoise.title")}">${radios}</div>
    <div class="settings-row settings-row-slider" ${intensityActive ? "" : "hidden"}>
      <label for="vs-denoiser-intensity">${t("vs.dn.intensity")}</label>
      <div class="settings-slider-wrap">
        <input id="vs-denoiser-intensity" type="range" min="0" max="100" step="1"
               value="${s.denoiserIntensity}" ${intensityActive ? "" : "disabled"} />
        <span id="vs-denoiser-intensity-val" class="settings-slider-val">${s.denoiserIntensity}%</span>
      </div>
    </div>
    ${intensityActive ? `<small class="settings-hint">${t("vs.dn.intensity.active")}</small>` : ""}
    ${s.denoiserMode === "cirvo-aggressive" ? `<small class="settings-hint">${t("vs.dn.aggr.hint")}</small>` : ""}
  `;
}

export function renderDeviceOptions(
  devices: MediaDeviceInfo[],
  selectedId: string | null,
): string {
  const missing =
    selectedId && !devices.some((d) => d.deviceId === selectedId)
      ? `<option value="${escapeHtml(selectedId)}" selected>${escapeHtml(t("vs.devices.unavailable"))}</option>`
      : "";
  return missing + devices
    .map((d, i) => {
      const label = d.label || t("vs.device_n", { n: i + 1 });
      const selected = d.deviceId === selectedId ? " selected" : "";
      return `<option value="${escapeHtml(d.deviceId)}"${selected}>${escapeHtml(label)}</option>`;
    })
    .join("");
}

export async function startMicTest(): Promise<void> {
  if (uiContext._micTestStream || micPending || !voiceTabActive()) return;
  const generation = ++micGeneration;
  const current = () => generation === micGeneration && voiceTabActive();
  micPending = true;
  micError = false;
  try {
    // Close all routes to other participants before asking for the device.
    setMicTestIsolation(true);
    render();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: buildAudioConstraints() });
    if (!current()) {
      stopStream(stream);
      return;
    }
    monitorInput = stream;
    const pipeline = await wrapMicStream(stream, message => {
      if (current()) uiContext.state.status = message;
    });
    if (!current()) {
      pipeline.dispose();
      return;
    }
    monitorInput = null;
    monitorPipeline = pipeline;
    const ctx = new window.AudioContext({ latencyHint: "interactive" });
    monitorContext = ctx;
    const sink = getVoiceSettings().audioOutputId;
    if (sink) {
      // Never silently switch a private check to the default speakers.
      const output = ctx as AudioContext & { setSinkId?(id: string): Promise<void> };
      if (!output.setSinkId) throw new Error(t("vs.nosink"));
      await output.setSinkId(sink);
      if (!current()) return;
    }
    if (ctx.state === "suspended") await ctx.resume();
    if (!current()) return;
    if (ctx.state !== "running" || !pipeline.stream.getAudioTracks().some(track => track.readyState === "live")) {
      throw new Error(t("vs.mictest.failed"));
    }
    const gain = ctx.createGain();
    monitorGain = gain;
    gain.gain.value = getVoiceSettings().outputVolume;
    const source = ctx.createMediaStreamSource(pipeline.stream);
    source.connect(gain).connect(ctx.destination);
    if (typeof ctx.createAnalyser === "function") stopMeter = monitorLevel(ctx, source);
    uiContext._micTestStream = pipeline.stream;
    micPending = false;
    const lost = () => {
      if (!current()) return;
      stopMicTest();
      micError = true;
      render();
    };
    for (const track of new Set([...stream.getAudioTracks(), ...pipeline.stream.getAudioTracks()])) {
      track.addEventListener("ended", lost, { once: true });
    }
    ctx.onstatechange = () => { if (ctx.state === "closed") lost(); };
    refreshSettingsDevices();
    render();
  } catch (err) {
    if (generation !== micGeneration) return;
    stopMicTest();
    micError = true;
    uiContext.state.status = describeError(err);
    render();
  }
}

export async function startCamTest(): Promise<void> {
  if (uiContext._camTestStream || camPending || !voiceTabActive()) return;
  const generation = ++camGeneration;
  camPending = true;
  render();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: buildVideoConstraints(),
    });
    if (generation !== camGeneration || !voiceTabActive()) {
      stopStream(stream);
      return;
    }
    uiContext._camTestStream = stream;
    stream.getVideoTracks()[0]?.addEventListener("ended", () => {
      if (uiContext._camTestStream !== stream) return;
      stopCamTest();
      render();
    }, { once: true });
  } catch (err) {
    if (generation === camGeneration && voiceTabActive()) {
      uiContext.state.status = describeError(err);
      render();
    }
    return;
  } finally {
    if (generation === camGeneration) {
      camPending = false;
      if (voiceTabActive()) render();
    }
  }
  refreshSettingsDevices();
  render();
  // srcObject ставим post-render, иначе element ещё не в DOM.
  requestAnimationFrame(() => {
    const v =
      uiContext.rootEl.querySelector<HTMLVideoElement>("#vs-cam-preview");
    if (v && generation === camGeneration && uiContext._camTestStream) v.srcObject = uiContext._camTestStream;
  });
}

// Tap the already processed test stream, without opening a second microphone.
function monitorLevel(ctx: AudioContext, source: MediaStreamAudioSourceNode): () => void {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  let interval: number | undefined;
  const dispose = watchForeground(active => {
    window.clearInterval(interval);
    if (!active) return;
    interval = window.setInterval(() => {
      const bar = uiContext.rootEl.querySelector<HTMLElement>("#vs-test-meter i");
      if (!bar) return;
      analyser.getFloatTimeDomainData(samples);
      let total = 0;
      for (const sample of samples) total += sample * sample;
      const db = 10 * Math.log10(total / samples.length);
      bar.style.transform = `scaleX(${Math.min(1, Math.max(0, (db + 55) / 55))})`;
    }, 60);
  });
  return () => { dispose(); window.clearInterval(interval); source.disconnect(analyser); };
}

export function attachSettingsVoiceHandlers(): void {
  if (
    uiContext.state.modal !== "settings" ||
    uiContext.state.settings.tab !== "voice"
  )
    return;

  if (voicePage !== "audio" && (micPending || uiContext._micTestStream)) stopMicTest();
  if (voicePage !== "camera" && (camPending || uiContext._camTestStream)) stopCamTest();
  const switchPage = (page: VoicePage) => {
    if (voicePage === page) return;
    voicePage = page;
    render();
    uiContext.rootEl.querySelector<HTMLElement>(`#vs-tab-${page}`)?.focus({ preventScroll:true });
    uiContext.rootEl.querySelector(".settings-content-body")?.scrollTo(0, 0);
  };
  delegate<HTMLButtonElement, "click">(uiContext.rootEl, "[data-vs-tab]", "click", (_, el) => {
    switchPage(el.dataset.vsTab as VoicePage);
  }, "vs-tab-click");
  delegate<HTMLButtonElement, "keydown">(uiContext.rootEl, "[data-vs-tab]", "keydown", ev => {
    const delta = ev.key === "ArrowRight" ? 1 : ev.key === "ArrowLeft" ? -1 : 0;
    if (!delta && ev.key !== "Home" && ev.key !== "End") return;
    ev.preventDefault();
    switchPage(ev.key === "Home" ? "audio" : ev.key === "End" ? "stats"
      : pages[(pages.indexOf(voicePage) + delta + pages.length) % pages.length]);
  }, "vs-tab-key");
  attachScreenShareSettingsHandlers();
  bindEvent(uiContext.rootEl.querySelector("#vs-refresh-devices"), "click", refreshSettingsDevices, "vs-refresh");
  bindEvent(uiContext.rootEl.querySelector("#vs-device-permission"), "click", () => { void revealVoiceDeviceNames(); }, "vs-permission");

  uiContext.rootEl.querySelector<HTMLSelectElement>("#vs-audio-in")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLSelectElement>("#vs-audio-in"),
        "change",
        (e) => {
          stopMicTest();
          updateVoiceSettings({
            audioInputId: (e.currentTarget as HTMLSelectElement).value || null,
          });
          render();
        },
        "bind-382278",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLSelectElement>("#vs-audio-out")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLSelectElement>("#vs-audio-out"),
        "change",
        (e) => {
          stopMicTest();
          updateVoiceSettings({
            audioOutputId: (e.currentTarget as HTMLSelectElement).value || null,
          });
          render();
        },
        "bind-382476",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLSelectElement>("#vs-video-in")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLSelectElement>("#vs-video-in"),
        "change",
        (e) => {
          stopCamTest();
          updateVoiceSettings({
            videoInputId: (e.currentTarget as HTMLSelectElement).value || null,
          });
          render();
        },
        "bind-382676",
      )
    : undefined;

  // Слайдеры: live-update value-label без render() (иначе слетит pointer-capture).
  const micGain =
    uiContext.rootEl.querySelector<HTMLInputElement>("#vs-mic-gain");
  micGain
    ? bindEvent(
        micGain,
        "input",
        () => {
          const pct = Number(micGain.value);
          const label =
            uiContext.rootEl.querySelector<HTMLSpanElement>("#vs-mic-gain-val");
          if (label) label.textContent = `${pct}%`;
          updateVoiceSettings({ micGain: pct / 100 });
        },
        "bind-383033",
      )
    : undefined;
  const outVol =
    uiContext.rootEl.querySelector<HTMLInputElement>("#vs-out-vol");
  outVol
    ? bindEvent(
        outVol,
        "input",
        () => {
          const pct = Number(outVol.value);
          const label =
            uiContext.rootEl.querySelector<HTMLSpanElement>("#vs-out-vol-val");
          if (label) label.textContent = `${pct}%`;
          updateVoiceSettings({ outputVolume: pct / 100 });
        },
        "bind-383367",
      )
    : undefined;

  delegate<HTMLInputElement, "change">(
    uiContext.rootEl,
    'input[name="vs-res"]',
    "change",
    (_event, r) => {
      if (r.checked)
        updateVoiceSettings({ cameraResolution: r.value as CameraResolution });
    },
    "delegate-383853",
  );

  // Wave 9: эффект камеры (размытие фона). Применится при следующем
  // включении камеры — активные треки не пересобираем.
  delegate<HTMLInputElement, "change">(
    uiContext.rootEl,
    'input[name="vs-cam-effect"]',
    "change",
    (_event, r) => {
      if (r.checked)
        updateVoiceSettings({ cameraEffect: r.value as CameraEffect });
    },
    "delegate-384212",
  );

  uiContext.rootEl.querySelector<HTMLInputElement>("#vs-ec")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLInputElement>("#vs-ec"),
        "change",
        (e) => {
          updateVoiceSettings({
            echoCancellation: (e.currentTarget as HTMLInputElement).checked,
          });
        },
        "bind-384194",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLInputElement>("#vs-agc")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLInputElement>("#vs-agc"),
        "change",
        (e) => {
          updateVoiceSettings({
            autoGainControl: (e.currentTarget as HTMLInputElement).checked,
          });
        },
        "bind-384382",
      )
    : undefined;
  // Режим рации управляет только передачей голоса, ручной mute сохраняется.
  uiContext.rootEl.querySelector<HTMLInputElement>("#vs-ptt-enable")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLInputElement>("#vs-ptt-enable"),
        "change",
        (e) => {
          const enabled = (e.currentTarget as HTMLInputElement).checked;
          updateVoiceSettings({ pushToTalk: enabled });
          // applyPttModeToActiveSessions сам открывает/закрывает гейт по флагу.
          applyPttModeToActiveSessions();
          updatePttIndicator();
          render(); // toggle меняет disabled-state слайдера задержки
        },
        "bind-384719",
      )
    : undefined;
  const pttDelay =
    uiContext.rootEl.querySelector<HTMLInputElement>("#vs-ptt-delay");
  pttDelay
    ? bindEvent(
        pttDelay,
        "input",
        () => {
          const ms = Number(pttDelay.value) | 0;
          const label =
            uiContext.rootEl.querySelector<HTMLSpanElement>(
              "#vs-ptt-delay-val",
            );
          if (label) label.textContent = t("vs.ptt.delay.ms", { v: ms });
          updateVoiceSettings({ pttReleaseDelay: ms });
        },
        "bind-385215",
      )
    : undefined;
  // I.3: denoiser-режим (radio-кнопки) + intensity-слайдер.
  delegate<HTMLInputElement, "change">(
    uiContext.rootEl,
    'input[name="vs-denoiser"]',
    "change",
    (_event, r) => {
      if (r.checked) {
        updateVoiceSettings({ denoiserMode: r.value as DenoiserMode });
        render(); // intensity-slider дисэйблится/включается → перерисуем
      }
    },
    "delegate-385818",
  );
  const intensity = uiContext.rootEl.querySelector<HTMLInputElement>(
    "#vs-denoiser-intensity",
  );
  intensity
    ? bindEvent(
        intensity,
        "input",
        () => {
          const pct = Number(intensity.value);
          const label = uiContext.rootEl.querySelector<HTMLSpanElement>(
            "#vs-denoiser-intensity-val",
          );
          if (label) label.textContent = `${pct}%`;
          updateVoiceSettings({ denoiserIntensity: pct });
        },
        "bind-385960",
      )
    : undefined;

  uiContext.rootEl.querySelector<HTMLButtonElement>("#vs-test-mic")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#vs-test-mic"),
        "click",
        () => {
          if (micPending || uiContext._micTestStream) {
            stopMicTest();
            render();
          } else {
            void startMicTest();
          }
        },
        "bind-386241",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>("#vs-test-cam")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#vs-test-cam"),
        "click",
        () => {
          if (uiContext._camTestStream) {
            stopCamTest();
            render();
          } else {
            void startCamTest();
          }
        },
        "bind-386449",
      )
    : undefined;

  // На re-render с активным cam-test — переподцепить srcObject (innerHTML
  // нового тэга чистый).
  if (uiContext._camTestStream) {
    const v =
      uiContext.rootEl.querySelector<HTMLVideoElement>("#vs-cam-preview");
    if (v && v.srcObject !== uiContext._camTestStream)
      v.srcObject = uiContext._camTestStream;
  }
}

import {
  enumerateVoiceDevices,
  subscribeVoiceSettings,
} from "../../call/voiceSettings";

import { attachVoiceVideoStreams } from "./voiceView";

export function ensureSettingsDevicesLoaded(): void {
  if (!deviceEventsAttached && navigator.mediaDevices) {
    deviceEventsAttached = true;
    navigator.mediaDevices.addEventListener("devicechange", () => {
      stopMicTest();
      refreshSettingsDevices();
    });
    if (navigator.permissions) {
      for (const name of ["microphone", "camera"]) {
        void navigator.permissions.query({ name: name as PermissionName }).then((status) => {
          status.addEventListener("change", refreshSettingsDevices);
        }).catch(() => {});
      }
    }
  }
  if (uiContext._settingsDevicesLoading || uiContext._settingsDevices) return;
  refreshSettingsDevices();
}

export function refreshSettingsDevices(): void {
  const generation = ++deviceGeneration;
  uiContext._settingsDevicesLoading = true;
  enumerateVoiceDevices()
    .then((d) => {
      if (generation === deviceGeneration) uiContext._settingsDevices = d;
    })
    .catch((err) => {
      if (generation !== deviceGeneration) return;
      uiContext.state.status = describeError(err);
      uiContext._settingsDevices ??= {
        audioInputs: [],
        audioOutputs: [],
        videoInputs: [],
      };
    })
    .finally(() => {
      if (generation !== deviceGeneration) return;
      uiContext._settingsDevicesLoading = false;
      if (
        uiContext.state.modal === "settings" &&
        uiContext.state.settings.tab === "voice"
      )
        render();
    });
}

// Любое изменение voiceSettings (например, юзер свайпнул output-volume —
// мы это сохраняем сразу) должно подтянуть громкость на active <video>
// без полного render() (он порвал бы юзер-controls).
export function ensureVoiceSettingsSubscribed(): void {
  if (uiContext._settingsVoiceSubscribed) return;
  uiContext._settingsVoiceSubscribed = true;
  subscribeVoiceSettings((settings) => {
    if (monitorGain) monitorGain.gain.value = settings.outputVolume;
    // setSinkId/volume применятся при следующем attachVoiceVideoStreams.
    // Если активного звонка нет — нечего обновлять.
    attachVoiceVideoStreams();
  });
}

export function stopMicTest(): void {
  micError = false;
  if (!micPending && !uiContext._micTestStream) return;
  const stopped = ++micGeneration;
  stopMeter?.();
  stopMeter = undefined;
  micPending = false;
  const audible = monitorGain !== null;
  if (monitorGain) {
    monitorGain.gain.value = 0;
    monitorGain.disconnect();
    monitorGain = null;
  }
  if (monitorContext) {
    monitorContext.onstatechange = null;
    void monitorContext.close().catch(() => {});
    monitorContext = null;
  }
  if (monitorInput) stopStream(monitorInput);
  monitorInput = null;
  monitorPipeline?.dispose();
  monitorPipeline = null;
  uiContext._micTestStream = null;
  const restore = () => {
    if (stopped !== micGeneration) return;
    setMicTestIsolation(false);
    // A tab change may already have rendered the temporary mute icons.
    queueMicrotask(render);
  };
  // Allow buffered headphone and loopback samples to drain before publishing.
  if (audible) setTimeout(restore, 250);
  else restore();
}

export function stopCamTest(): void {
  ++camGeneration;
  camPending = false;
  const preview = uiContext.rootEl.querySelector<HTMLVideoElement>("#vs-cam-preview");
  if (preview) preview.srcObject = null;
  if (uiContext._camTestStream) {
    for (const t of uiContext._camTestStream.getTracks()) t.stop();
    uiContext._camTestStream = null;
  }
}

// Вызывается из attachSettingsHandlers когда модалка закрыта или таб
// сменился — иначе тесты бы продолжали жрать микрофон/камеру в фоне.
export function stopVoiceTestsIfNotActive(): void {
  if (
    uiContext.state.modal !== "settings" ||
    uiContext.state.settings.tab !== "voice"
  ) {
    ++permissionGeneration;
    voicePage = "audio";
    permissionPending = false;
    stopMicTest();
    stopCamTest();
  }
}
