// I.8: глобальные настройки уведомлений. Frontend-only, персистится в
// localStorage. Влияет на (а) показывать ли desktop-notification через
// Web Notifications API, (b) проигрывать ли звук при входящем event'е,
// (c) подавлять ли @everyone/@here-уведомления (Wave 4: сервер шлёт
// kind="mention_everyone", флаг глушит их popup+звук).

// Wave 4: выбор звука. Все варианты синтезируются WebAudio — без ассетов.
import { alertBuffer, saveAlertAudio } from "./customAlertAudio";
export type NotificationSoundKind = "beep" | "ding" | "pop" | "chime" | "drop" | "glass" | "custom";
export type Ringtone = "double" | "soft" | "orbit" | "rise" | "custom";

export const SOUND_LABELS: Record<NotificationSoundKind, string> = {
  beep: "Бип (классика)",
  ding: "Динь",
  pop: "Поп",
  chime: "Перезвон", drop: "Капля", glass: "Стекло", custom: "Свой звук"
};

export interface NotificationSettings {
  desktopEnabled: boolean;
  soundEnabled: boolean;
  muteEveryone: boolean;
  sound: NotificationSoundKind;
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
  ringtoneEnabled: true,
  ringtone: "double"
};

let cache: NotificationSettings | null = null;

function read(): NotificationSettings {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NotificationSettings>;
      cache = { ...DEFAULTS, ...parsed, ringtoneEnabled: parsed.ringtoneEnabled ?? parsed.soundEnabled ?? true };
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
  cache = next;
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(next));
  } catch {
    /* quota / disabled */
  }
  return next;
}

// Звуки синтезируются WebAudio — без wav-ассетов. Громкость ~0.08 (не пугаем).
let audioCtx: AudioContext | null = null;
function soundContext(): AudioContext {
  audioCtx ??= new AudioContext();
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
let previewRevision = 0;

export async function importAlert(slot: "notification" | "ring", file: File): Promise<void> {
  await saveAlertAudio(slot, file, soundContext());
  updateNotificationSettings(slot === "ring"
    ? { ringtone: "custom", customRingName: file.name }
    : { sound: "custom", customSoundName: file.name });
}

// The silence is part of the loop, so ringing also works in a background WebView with throttled timers.
function makeRingtone(kind: Ringtone, loop: boolean): AudioBufferSourceNode {
  const ctx = soundContext();
  const rate = 22050, cycle = 2.8;
  const buffer = ctx.createBuffer(1, Math.ceil(rate * cycle), rate);
  const samples = buffer.getChannelData(0);
  const soft = kind === "soft";
  const notes = kind === "orbit" ? [[0,392],[0.22,523],[0.48,392]] :
    kind === "rise" ? [[0,330],[0.28,415],[0.56,494],[0.84,660]] : [[0, soft ? 392 : 480], [0.34, soft ? 494 : 480]];
  for (const [start, frequency] of notes) {
    const duration = soft ? 0.32 : 0.23;
    for (let i = 0; i < Math.floor(duration * rate); i++) {
      const t = i / rate;
      const envelope = Math.min(1, t / 0.025, (duration - t) / 0.075);
      samples[Math.floor(start * rate) + i] = 0.075 * envelope *
        (Math.sin(2 * Math.PI * frequency * t) + 0.36 * Math.sin(2 * Math.PI * frequency * 1.25 * t));
    }
  }
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.loop = loop;
  source.connect(ctx.destination);
  source.onended = () => { source.disconnect(); if (source === previewSource) previewSource = null; };
  source.start();
  return source;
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
  ringSource?.stop();
  ringSource = null;
  ringKey = key;
  if (!key) return;
  previewRevision++;
  previewSource?.stop();
  if (s.ringtone === "custom") {
    void playCustom("ring", true, () => ringKey === key).then(source => {
      if (source) ringSource = source;
    }).catch(() => { if (ringKey === key) ringSource = makeRingtone("double", true); });
    return;
  }
  try { ringSource = makeRingtone(s.ringtone, true); } catch { ringKey = ""; }
}

// Один тон: частота, время старта (отступ от now), длительность, форма.
function tone(ctx: AudioContext, freq: number, at: number, dur: number, type: OscillatorType = "sine", vol = 0.08): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, ctx.currentTime + at);
  gain.gain.setValueAtTime(0.0001, ctx.currentTime + at);
  gain.gain.exponentialRampToValueAtTime(vol, ctx.currentTime + at + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + dur);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(ctx.currentTime + at);
  osc.stop(ctx.currentTime + at + dur + 0.02);
}

// preview — проиграть конкретный вариант (для «Прослушать» в настройках),
// игнорируя soundEnabled.
async function playCustom(slot: "notification" | "ring", loop: boolean, current: () => boolean) {
  const ctx = soundContext();
  const buffer = await alertBuffer(slot, ctx);
  if (!current()) return null;
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.loop = loop;
  source.connect(ctx.destination);
  source.onended = () => source.disconnect();
  source.start();
  if (!loop) source.stop(ctx.currentTime + Math.min(buffer.duration, slot === "ring" ? 6 : 4));
  return source;
}

export function playNotificationSound(preview?: NotificationSoundKind): void {
  const settings = read();
  if (!preview && !settings.soundEnabled) return;
  if (typeof window === "undefined") return;
  type AC = typeof AudioContext;
  const Ctor: AC | undefined =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: AC }).webkitAudioContext;
  if (!Ctor) return;
  try {
    const ctx = soundContext();
    switch (preview ?? settings.sound) {
      case "custom":
        void playCustom("notification", false, () => !!preview || read().soundEnabled).catch(() => tone(ctx, 660, 0, 0.1));
        break;
      case "drop":
        tone(ctx, 740, 0, 0.09);
        tone(ctx, 370, 0.06, 0.15);
        break;
      case "glass":
        tone(ctx, 1047, 0, 0.22);
        tone(ctx, 1568, 0.03, 0.3, "sine", 0.035);
        break;
      case "ding":
        tone(ctx, 1320, 0, 0.4);
        break;
      case "pop":
        tone(ctx, 300, 0, 0.07, "triangle", 0.12);
        tone(ctx, 180, 0.02, 0.06, "triangle", 0.1);
        break;
      case "chime":
        tone(ctx, 660, 0, 0.18);
        tone(ctx, 880, 0.1, 0.18);
        tone(ctx, 990, 0.2, 0.3);
        break;
      default: // beep — классический двухчастотный
        tone(ctx, 880, 0, 0.08);
        tone(ctx, 660, 0.06, 0.12);
        break;
    }
  } catch {
    /* autoplay-policy блокирует AudioContext до первого user gesture —
       молча игнорим, юзер услышит звук после первого клика */
  }
}

