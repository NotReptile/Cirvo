import type { LocalVoiceSound } from "../call/voiceChannelSounds";
import { notificationSounds, ringtones, synthesizeAlert, voiceSounds } from "./alertSounds";
import { alertBuffer, saveAlertAudio } from "./customAlertAudio";
export const soundKinds = ["beep", "ding", "pop", "chime", "drop", "glass", "custom"] as const;
export type NotificationSoundKind = (typeof soundKinds)[number];
export type Ringtone = "double" | "soft" | "orbit" | "rise" | "custom";

export interface NotificationSettings {
  desktopEnabled: boolean;
  soundEnabled: boolean;
  muteEveryone: boolean;
  sound: NotificationSoundKind;
  volume: number;
  ringtoneEnabled: boolean;
  ringtone: Ringtone;
  customSoundName?: string;
  customRingName?: string;
}

const LS_KEY = "cirvo:notifications";

const DEFAULTS: NotificationSettings = {
  desktopEnabled: true,
  soundEnabled: true,
  muteEveryone: false,
  sound: "beep",
  volume: .8,
  ringtoneEnabled: true,
  ringtone: "double"
};

let cache: NotificationSettings | null = null;

function soundVolume(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : DEFAULTS.volume;
}

function read(): NotificationSettings {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NotificationSettings>;
      cache = {
        ...DEFAULTS, ...parsed,
        volume: soundVolume(parsed.volume),
        ringtoneEnabled: parsed.ringtoneEnabled ?? parsed.soundEnabled ?? true,
      };
      return cache;
    }
  } catch {
    /* corrupt JSON — fallback */
  }
  cache = { ...DEFAULTS };
  return cache;
}

export function getNotificationSettings(): NotificationSettings {
  return read();
}

export function updateNotificationSettings(
  patch: Partial<NotificationSettings>
): NotificationSettings {
  const next = { ...read(), ...patch };
  next.volume = soundVolume(next.volume);
  cache = next;
  if (alertGain && audioCtx) {
    alertGain.gain.setTargetAtTime(next.volume, audioCtx.currentTime, .015);
  }
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(next));
  } catch {
    /* quota / disabled */
  }
  return next;
}

let audioCtx: AudioContext | null = null;
let alertGain: GainNode | null = null;
function soundContext(): AudioContext {
  if (!audioCtx) {
    audioCtx = new AudioContext();
    alertGain = audioCtx.createGain();
    alertGain.gain.value = read().volume;
    alertGain.connect(audioCtx.destination);
  }
  if (audioCtx.state === "suspended") void audioCtx.resume().catch(() => {});
  return audioCtx;
}

// Unlock browser audio on the first interaction, including for a subsequent background call.
export function enableCallAudio(): void {
  const unlock = () => {
    try { soundContext(); } catch { return; }
    document.removeEventListener("pointerdown", unlock, true);
    document.removeEventListener("keydown", unlock, true);
  };
  document.addEventListener("pointerdown", unlock, true);
  document.addEventListener("keydown", unlock, true);
}

let ringSource: AudioBufferSourceNode | null = null;
let previewSource: AudioBufferSourceNode | null = null;
let ringKey = "";
let ringRevision = 0;
let previewRevision = 0;

export async function importAlert(slot: "notification" | "ring", file: File): Promise<void> {
  await saveAlertAudio(slot, file, soundContext());
  updateNotificationSettings(slot === "ring"
    ? { ringtone: "custom", customRingName: file.name }
    : { sound: "custom", customSoundName: file.name });
}

// The silence is part of the loop, so ringing also works in a background WebView with throttled timers.
function makeRingtone(kind: Exclude<Ringtone, "custom">, loop: boolean): AudioBufferSourceNode {
  const ctx = soundContext();
  return playBuffer(ctx, synthesizeAlert(ctx, ringtones[kind], .48, 2.8), loop);
}

export function previewRingtone(kind: Ringtone): void {
  if (ringSource) return;
  const revision = ++previewRevision;
  previewSource?.stop();
  if (kind === "custom") {
    void playCustom("ring", false, () => revision === previewRevision && !ringKey).then(source => {
      if (source) previewSource = source;
    }).catch(() => {});
    return;
  }
  try { previewSource = makeRingtone(kind, false); } catch { previewSource = null; }
}

export function syncIncomingRingtone(callId: string | null, allowed: boolean): void {
  const s = read();
  const key = callId && allowed && s.ringtoneEnabled ? callId + "/" + s.ringtone : "";
  if (key === ringKey) return;
  const revision = ++ringRevision;
  ringSource?.stop();
  ringSource = null;
  ringKey = key;
  if (!key) return;
  previewRevision++;
  previewSource?.stop();
  if (s.ringtone === "custom") {
    void playCustom("ring", true, () => revision === ringRevision).then(source => {
      if (source) ringSource = source;
    }).catch(() => {
      if (revision !== ringRevision) return;
      try { ringSource = makeRingtone("double", true); } catch { ringKey = ""; }
    });
    return;
  }
  try { ringSource = makeRingtone(s.ringtone, true); } catch { ringKey = ""; }
}

function playBuffer(ctx: AudioContext, buffer: AudioBuffer, loop = false, limit = buffer.duration): AudioBufferSourceNode {
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.loop = loop;
  source.connect(alertGain!);
  source.onended = () => {
    source.disconnect();
    if (source === previewSource) previewSource = null;
  };
  source.start(0, 0, loop ? undefined : Math.min(buffer.duration, limit));
  return source;
}

// preview — проиграть конкретный вариант (для «Прослушать» в настройках),
// игнорируя soundEnabled.
async function playCustom(slot: "notification" | "ring", loop: boolean, current: () => boolean) {
  const ctx = soundContext();
  const buffer = await alertBuffer(slot, ctx);
  if (!current()) return null;
  return playBuffer(ctx, buffer, loop, slot === "ring" ? 6 : 4);
}

export function playNotificationSound(preview?: NotificationSoundKind): void {
  const settings = read();
  if (!preview && !settings.soundEnabled) return;
  try {
    const ctx = soundContext();
    const kind = preview ?? settings.sound;
    if (kind === "custom") {
      const allowed = () => !!preview || read().soundEnabled;
      void playCustom("notification", false, allowed).catch(() => {
        if (allowed()) playBuffer(ctx, synthesizeAlert(ctx, notificationSounds.beep, .36));
      }).catch(() => {});
    } else {
      playBuffer(ctx, synthesizeAlert(ctx, notificationSounds[kind] ?? notificationSounds.beep, .36));
    }
  } catch {
    /* autoplay-policy блокирует AudioContext до первого user gesture —
       молча игнорим, юзер услышит звук после первого клика */
  }
}


// Played only through this client's output. Voice feedback never enters the microphone or SFU mix.
export function playVoiceSound(sound: LocalVoiceSound, preview = false): void {
  if (sound === "off" || (!preview && !read().soundEnabled)) return;
  const phrase = voiceSounds[sound];
  if (!phrase) return;
  try {
    const ctx = soundContext();
    const control = sound === "mute" || sound === "unmute" || sound === "deafen" || sound === "undeafen";
    playBuffer(ctx, synthesizeAlert(ctx, phrase, control ? .26 : .40));
  } catch { /* Web Audio may be unavailable until the first interaction. */ }
}
