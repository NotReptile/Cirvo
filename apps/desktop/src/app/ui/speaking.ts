import { uiContext } from "../state";
import { speakingState } from "./speakingState";
import { refreshProfileMotion, watchForeground } from "../motion";

let stopWatching: (() => void) | undefined;

function setSpeakingMeterActive(active: boolean): void {
  if (active && speakingState.speakingTimer === null) {
    speakingLoop();
    speakingState.speakingTimer = window.setInterval(speakingLoop, 100);
  } else if (!active && speakingState.speakingTimer !== null) {
    window.clearInterval(speakingState.speakingTimer);
    speakingState.speakingTimer = null;
  }
}

// эмпирически: тишина ~3-6, разговор 20+
const musicSamples = new Float32Array(512);
const musicSilenceLevel = 0.004;

export function ensureSpeakingContext(): AudioContext | null {
  if (speakingState.speakingCtx) return speakingState.speakingCtx;
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) return null;
    speakingState.speakingCtx = new Ctor();
    return speakingState.speakingCtx;
  } catch {
    return null;
  }
}

export function isVoiceSpeaking(sessionId: string): boolean {
  const key = sessionId === uiContext.state.voiceSnapshot?.selfSessionId ? "self" : `peer:${sessionId}`;
  return speakingState.speakingNodes.get(key)?.isSpeaking ?? false;
}

function showSpeaking(key: string, speaking: boolean): void {
  if (key === "call-remote") {
    uiContext.rootEl.querySelector(".call-video-tile")?.classList.toggle("speaking", speaking);
    const bar = uiContext.rootEl.querySelector(".call-bar .call-bar-info");
    if (bar) {
      bar.classList.toggle("speaking", speaking);
      refreshProfileMotion(bar);
    }
    return;
  }
  const sessionId = key === "self" ? uiContext.state.voiceSnapshot?.selfSessionId : key.slice(5);
  if (!sessionId) return;
  const channelId = uiContext.state.voiceSnapshot?.channelId;
  if (!channelId) return;
  const sid = CSS.escape(sessionId);
  const channel = `[data-voice-channel="${CSS.escape(channelId)}"]`;
  for (const element of uiContext.rootEl.querySelectorAll(
    `${channel}[data-voice-tile="${sid}"], ${channel}[data-voice-inline-session="${sid}"]`,
  )) {
    element.classList.toggle("speaking", speaking);
    refreshProfileMotion(element);
  }
}

export function refreshSpeakingIndicators(
  voiceLocal: MediaStream | null,
  callRemote: MediaStream | null,
): void {
  // Map<key, stream> — key используется и для DOM-селектора, и для
  // удаления нод, когда участник ушёл.
  const targets = new Map<string, MediaStreamTrack>();
  const localTrack = voiceLocal?.getAudioTracks()[0];
  if (localTrack) targets.set("self", localTrack);
  for (const p of uiContext.state.voiceSnapshot?.participants ?? []) {
    if (
      uiContext.state.voiceSnapshot &&
      p.sessionId === uiContext.state.voiceSnapshot.selfSessionId
    )
      continue;
    // Индикатор речи — только по голосу: звук демонстрации в нём не участвует.
    const voice = uiContext.voiceMgr.getRemoteAudioTracks(p.sessionId).voice;
    if (voice) targets.set(`peer:${p.sessionId}`, voice);
  }
  const callTrack = callRemote?.getAudioTracks()[0];
  if (callTrack) targets.set("call-remote", callTrack);

  // AudioContext без user-gesture блокируется браузером ("autoplay
  // policy"). Создаём только когда реально есть стрим для анализа —
  // в этот момент юзер уже точно в звонке/voice-канале, т.е. был клик.
  if (targets.size === 0 && speakingState.speakingNodes.size === 0) return;
  const ctx = ensureSpeakingContext();
  if (!ctx) return;
  // Если контекст в suspended — пробуем разбудить (после user-gesture
  // это разрешено, иначе тихо упадём в catch и попробуем позже).
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }

  // Создаём недостающие.
  for (const [key, track] of targets) {
    const existing = speakingState.speakingNodes.get(key);
    if (existing?.source.mediaStream.getAudioTracks()[0] === track) continue;
    if (existing) {
      existing.source.disconnect();
      existing.analyser.disconnect();
      speakingState.speakingNodes.delete(key);
      showSpeaking(key, false);
    }
    try {
      const source = ctx.createMediaStreamSource(
        new MediaStream([track]),
      );
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.6;
      source.connect(analyser);
      speakingState.speakingNodes.set(key, {
        source,
        analyser,
        buffer: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
        isSpeaking: false,
      });
    } catch {
      // createMediaStreamSource может бросить, если track уже закрыт
      // (например, peer leave прямо в момент refresh). Игнорируем — на
      // следующем refresh подберём свежий stream.
    }
  }
  // Удаляем ушедших.
  for (const [key, node] of speakingState.speakingNodes) {
    if (!targets.has(key)) {
      try {
        node.source.disconnect();
      } catch {}
      try {
        node.analyser.disconnect();
      } catch {}
      speakingState.speakingNodes.delete(key);
      showSpeaking(key, false);
    }
  }
  if (speakingState.speakingNodes.size > 0) {
    stopWatching ??= watchForeground(setSpeakingMeterActive);
  } else {
    stopWatching?.();
    stopWatching = undefined;
    setSpeakingMeterActive(false);
    speakingState.speakingCtx = null;
    void ctx.close().catch(() => {});
  }
}

export function speakingLoop(): void {
  if (document.hidden) return;
  const musicSessionId = uiContext.state.voiceSnapshot?.participants.find(p => p.bot === "music")?.sessionId;
  for (const [key, node] of speakingState.speakingNodes) {
    const track = node.source.mediaStream.getAudioTracks()[0];
    let speaking = false;
    if (track?.readyState === "live" && track.enabled && !track.muted) {
      if (musicSessionId && key === `peer:${musicSessionId}`) {
        node.analyser.getFloatTimeDomainData(musicSamples);
        let energy = 0;
        for (const sample of musicSamples) energy += sample * sample;
        speaking = energy / musicSamples.length > musicSilenceLevel ** 2;
      } else {
        node.analyser.getByteFrequencyData(node.buffer);
        let sum = 0;
        for (const value of node.buffer) sum += value;
        speaking = sum / node.buffer.length > uiContext.SPEAKING_THRESHOLD;
      }
    }
    if (speaking === node.isSpeaking) continue;
    node.isSpeaking = speaking;
    showSpeaking(key, speaking);
  }
}
