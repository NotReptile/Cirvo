import { t } from "../app/i18n";
import { getVoiceSettings, subscribeVoiceSettings, type DenoiserMode, type VoiceSettings } from "./voiceSettings";

// Keep the sender's track stable while changing filters. Muting, PTT, SFU
// slot mapping and system audio stay independent of the microphone graph.
export interface MicPipeline {
  stream: MediaStream;
  // Whether a Cirvo worklet is currently processing the microphone.
  active: boolean;
  dispose(): void;
}

type Filter = "gtcrn" | "rnnoise";

function filterFor(mode: DenoiserMode): Filter | null {
  if (mode === "rnnoise") return "rnnoise";
  return mode === "cirvo" || mode === "cirvo-aggressive" ? "gtcrn" : null;
}

const binaries = new Map<Filter, Promise<ArrayBuffer>>();
function loadWasm(filter: Filter): Promise<ArrayBuffer> {
  const cached = binaries.get(filter);
  if (cached) return cached;
  const loading = (async () => {
    const lib = await import("@sapphi-red/web-noise-suppressor");
    if (filter === "gtcrn") {
      const wasm = await import("@sapphi-red/web-noise-suppressor/gtcrn.wasm?url");
      return lib.loadGtcrn({ url: wasm.default });
    }
    const [regular, simd] = await Promise.all([
      import("@sapphi-red/web-noise-suppressor/rnnoise.wasm?url"),
      import("@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url"),
    ]);
    return lib.loadRnnoise({ url: regular.default, simdUrl: simd.default });
  })();
  binaries.set(filter, loading);
  loading.catch(() => binaries.delete(filter));
  return loading;
}

function passthrough(raw: MediaStream): MicPipeline {
  return {
    stream: raw,
    active: false,
    dispose: () => {
      for (const t of raw.getTracks()) t.stop();
    }
  };
}

export async function wrapMicStream(raw: MediaStream, notify?: (message: string) => void): Promise<MicPipeline> {
  if (typeof AudioContext === "undefined") return passthrough(raw);
  let mic = raw.getAudioTracks()[0];
  if (!mic) return passthrough(raw);
  let context: AudioContext | undefined;
  try {
    const ctx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
    context = ctx;
    if (ctx.state !== "running") await Promise.race([ctx.resume(), new Promise(resolve => setTimeout(resolve, 350))]);
    if (ctx.state !== "running") throw new Error("Audio context suspended");
    let source = ctx.createMediaStreamSource(raw);
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const dest = ctx.createMediaStreamDestination();
    dest.channelCount = 1;
    const output = dest.stream.getAudioTracks()[0];
    const level = ctx.createGain();
    source.connect(dry).connect(level);
    wet.connect(level);
    level.connect(dest);
    let node: (AudioWorkletNode & { destroy(): void }) | undefined;
    let activeFilter: Filter | null = null;
    let disposed = false;
    const loaded = new Set<Filter>();
    let last = getVoiceSettings();
    const micGain = () => Math.min(2, Math.max(0, last.micGain ?? 1));
    level.gain.value = micGain();
    let revision = 0;
    const mix = () => {
      const amount = !node ? 0 : last.denoiserMode === "cirvo"
        ? Math.max(0, Math.min(100, last.denoiserIntensity)) / 100 : 1;
      wet.gain.setTargetAtTime(amount, ctx.currentTime, 0.005);
      dry.gain.setTargetAtTime(1 - amount, ctx.currentTime, 0.005);
    };
    const disconnectFilter = () => {
      if (!node) return;
      try { source.disconnect(node); } catch { /* Failed during connection. */ }
      node.disconnect();
      try { node.destroy(); } catch { /* Worklet already closed. */ }
      node = undefined;
      activeFilter = null;
    };
    const refresh = async (version: number, initial = false) => {
      const stale = () => disposed || version !== revision;
      if (stale()) return;
      const s = last;
      const requested = filterFor(s.denoiserMode);
      if (requested && requested !== activeFilter) {
        try {
          const [lib, url, wasmBinary] = await Promise.all([
            import("@sapphi-red/web-noise-suppressor"),
            requested === "gtcrn"
              ? import("@sapphi-red/web-noise-suppressor/gtcrnWorklet.js?url")
              : import("@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url"),
            loadWasm(requested),
          ]);
          if (stale()) return;
          if (!loaded.has(requested)) {
            await ctx.audioWorklet.addModule(url.default);
            loaded.add(requested);
          }
          if (stale()) return;
          const Worklet = requested === "gtcrn" ? lib.GtcrnWorkletNode : lib.RnnoiseWorkletNode;
          const next = new Worklet(ctx, { wasmBinary, maxChannels: 1 });
          disconnectFilter();
          node = next;
          activeFilter = requested;
          node.onprocessorerror = () => {
            if (node !== next || disposed) return;
            disconnectFilter();
            mix();
            notify?.(t("vs.dn.rejoin"));
          };
          node.channelCount = 1;
          node.channelCountMode = "explicit";
          source.connect(node).connect(wet);
        } catch {
          disconnectFilter();
          if (stale()) return;
          notify?.(t("vs.dn.fallback"));
        }
      }
      const noiseSuppression = s.denoiserMode === "browser" || s.denoiserMode === "cirvo-aggressive" || (!!requested && !node);
      if (!initial || (requested && !node)) {
        const flags = { noiseSuppression, echoCancellation: s.echoCancellation, autoGainControl: s.autoGainControl };
        const matches = (settings: MediaTrackSettings) => Object.entries(flags).every(([k, v]) => {
          const actual = settings[k as keyof typeof flags];
          return typeof actual !== "boolean" || actual === v;
        });
        let replacement: MediaStream | undefined;
        try {
          const { deviceId } = mic.getSettings();
          await mic.applyConstraints({ ...mic.getConstraints(), ...flags }).catch(() => {});
          // Chromium can accept applyConstraints without changing the DSP.
          // Reopen only the same input. Keep the published track and its mute gate.
          if (!stale() && !matches(mic.getSettings())) {
            if (!deviceId || mic.readyState !== "live") throw new Error("Input unavailable");
            replacement = await navigator.mediaDevices.getUserMedia({
              audio: { ...flags, deviceId: { exact: deviceId } }, video: false,
            });
            if (stale()) return;
            const track = replacement.getAudioTracks()[0];
            if (!track || track.getSettings().deviceId !== deviceId || !matches(track.getSettings())) {
              throw new Error("Microphone settings unchanged");
            }
            const next = ctx.createMediaStreamSource(replacement);
            next.connect(dry);
            if (node) next.connect(node);
            source.disconnect();
            source = next;
            mic.stop();
            mic = track;
            replacement = undefined;
          }
        } catch {
          if (!stale()) notify?.(t("vs.dn.rejoin"));
        } finally {
          replacement?.getTracks().forEach(track => track.stop());
        }
      }
      if (stale()) return;
      if (!requested) disconnectFilter();
      mix();
    };
    let pending = refresh(revision, true);
    const unsubscribe = subscribeVoiceSettings((s: VoiceSettings) => {
      const previous = last;
      last = s;
      if (s.micGain !== previous.micGain) level.gain.setTargetAtTime(micGain(), ctx.currentTime, 0.01);
      if (s.denoiserMode !== previous.denoiserMode || s.echoCancellation !== previous.echoCancellation ||
          s.autoGainControl !== previous.autoGainControl) {
        const version = ++revision;
        pending = pending.then(() => refresh(version)).catch(() => {
          if (!disposed) notify?.(t("vs.dn.rejoin"));
        });
      } else if (s.denoiserIntensity !== previous.denoiserIntensity) mix();
    });
    await pending;
    return {
      stream: dest.stream,
      get active() { return !!node; },
      dispose() {
        if (disposed) return;
        disposed = true;
        unsubscribe();
        disconnectFilter();
        source.disconnect();
        void ctx.close().catch(() => {});
        mic.stop();
        output.stop();
      },
    };
  } catch {
    if (context && context.state !== "closed") void context.close().catch(() => {});
    if (filterFor(getVoiceSettings().denoiserMode)) {
      notify?.(t("vs.dn.fallback"));
      await mic.applyConstraints({ ...mic.getConstraints(), noiseSuppression: true }).catch(() => {});
    }
    return passthrough(raw);
  }
}
