import { uiContext } from "../state";
import { speakingState } from "./speakingState";
import { refreshProfileMotion } from "../motion";
import { isReactiveMusicBanner, paintMusicBanners, resetMusicBanners } from "./musicBanner";
import { musicBotBanner } from "./musicIdentity";
import "./speaking.css";

// An unfocused window can still be visible on a second monitor. Only a
// hidden document can stop sampling; motion.ts pauses the decorations.
function syncMeterVisibility(): void {
  setSpeakingMeterActive(!document.hidden && speakingState.speakingNodes.size > 0);
}

function setSpeakingMeterActive(active: boolean): void {
  if (active && speakingState.speakingTimer === null) {
    speakingLoop();
    speakingState.speakingTimer = window.setInterval(speakingLoop, 100);
  } else if (!active && speakingState.speakingTimer !== null) {
    window.clearInterval(speakingState.speakingTimer);
    speakingState.speakingTimer = null;
    for (const [key, node] of speakingState.speakingNodes) {
      if (!node.isSpeaking) continue;
      node.isSpeaking = false;
      showSpeaking(key, false);
    }
  }
}

const musicSamples = new Float32Array(512);
const musicSilenceLevel = 0.004;
let musicKey: string | undefined;
let musicAudible = false;
const mutedSources = new Set<string>();

// Follow the local mix (including deafen and per-user volume) without
// affecting playback or reading volume preferences on each sample.
export function setMusicMeterAudible(audible: boolean): void {
  musicAudible = audible;
}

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

export function isCallSpeaking(who: "self" | "remote"): boolean {
  return speakingState.speakingNodes.get(`call:${who}`)?.isSpeaking ?? false;
}

function showSpeaking(key: string, speaking: boolean): void {
  const motion = !document.documentElement.hasAttribute("data-motion-paused");
  if (!speaking && key === musicKey) resetMusicBanners(uiContext.rootEl);
  if (key === "call:self" || key === "call:remote") {
    const self = key === "call:self";
    uiContext.rootEl.querySelector(self ? ".call-video-tile.self" : ".call-video-tile.remote")?.classList.toggle("speaking", speaking);
    if (self) return;
    const bar = uiContext.rootEl.querySelector(".call-bar .call-bar-info");
    if (bar) {
      bar.classList.toggle("speaking", speaking);
      if (motion) refreshProfileMotion(bar);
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
    if (motion) refreshProfileMotion(element);
  }
}

export function refreshSpeakingIndicators(
  voiceLocal: MediaStream | null,
  callRemote: MediaStream | null,
  callLocal: MediaStream | null,
): void {
  // Map<key, stream> — key используется и для DOM-селектора, и для
  // удаления нод, когда участник ушёл.
  const targets = new Map<string, MediaStreamTrack>();
  const room = uiContext.state.voiceSnapshot;
  mutedSources.clear();
  const localTrack = voiceLocal?.getAudioTracks()[0];
  if (localTrack && room?.selfSessionId) targets.set("self", localTrack);
  for (const p of room?.participants ?? []) {
    const self = p.sessionId === room?.selfSessionId;
    const key = self ? "self" : `peer:${p.sessionId}`;
    // Keep the analyser connected on mute; a quick toggle must not repeatedly
    // close and recreate the shared context or wait for silence on the wire.
    if (p.serverMuted || p.serverDeafened || (!self && (p.selfMuted || p.selfDeafened))) mutedSources.add(key);
    if (self) continue;
    // Индикатор речи — только по голосу: звук демонстрации в нём не участвует.
    const voice = uiContext.voiceMgr.getRemoteAudioTracks(p.sessionId).voice;
    if (voice) targets.set(key, voice);
  }
  if (room?.muted) mutedSources.add("self");
  const callTrack = callRemote?.getAudioTracks()[0];
  if (callTrack) targets.set("call:remote", callTrack);
  // The local tile only exists on screen when the camera or share is shown.
  if (callLocal && callLocal.getVideoTracks().some(t => t.readyState === "live")) {
    const mic = callLocal.getAudioTracks()[0];
    if (mic) targets.set("call:self", mic);
    if (uiContext.state.callSnapshot?.muted) mutedSources.add("call:self");
  }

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
  const music = room?.participants.find(p => p.bot === "music");
  musicKey = music ? `peer:${music.sessionId}` : undefined;
  if (speakingState.speakingNodes.size > 0) {
    document.addEventListener("visibilitychange", syncMeterVisibility);
    syncMeterVisibility();
  } else {
    document.removeEventListener("visibilitychange", syncMeterVisibility);
    setSpeakingMeterActive(false);
    speakingState.speakingCtx = null;
    void ctx.close().catch(() => {});
  }
}

export function speakingLoop(): void {
  if (document.hidden) return;
  for (const [key, node] of speakingState.speakingNodes) {
    const track = node.source.mediaStream.getAudioTracks()[0];
    let speaking = false;
    const muted = mutedSources.has(key) || (key === musicKey && !musicAudible);
    if (!muted && track?.readyState === "live" && track.enabled && !track.muted && node.analyser.context.state === "running") {
      if (key === musicKey) {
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
    if (speaking !== node.isSpeaking) {
      node.isSpeaking = speaking;
      showSpeaking(key, speaking);
    }
    if (speaking && key === musicKey && uiContext.state.voiceSnapshot?.channelId && isReactiveMusicBanner(musicBotBanner())) {
      paintMusicBanners(uiContext.rootEl, uiContext.state.voiceSnapshot.channelId, node.analyser, musicSamples);
    }
  }
}
