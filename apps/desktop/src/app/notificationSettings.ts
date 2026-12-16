import type { LocalVoiceSound, RoomCue } from "../call/voiceChannelSounds";
import {
  activitySounds, chatPhrase, eventGroups, groupNames, ringtones, soundSets, soundStyles, synthesizeAlert, voiceSounds,
  type AlertEvent, type ChatAlert, type Phrase, type SoundGroup, type SoundStyle,
} from "./alertSounds";
import { alertBuffer, saveAlertAudio } from "./customAlertAudio";

export const soundKinds = ["beep", "ding", "pop", "chime", "drop", "glass", "custom"] as const;
export type NotificationSoundKind = (typeof soundKinds)[number];
const ringtoneKinds = ["double", "soft", "orbit", "rise", "custom"] as const;
export type Ringtone = (typeof ringtoneKinds)[number];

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
  style: SoundStyle;
  groupVolumes: Partial<Record<SoundGroup, number>>;
  disabledEvents: AlertEvent[];
  quietChannels: string[];
}

const LS_KEY = "cirvo:notifications";
const DEFAULTS: NotificationSettings = {
  desktopEnabled: true,
  soundEnabled: true,
  muteEveryone: false,
  ...soundSets.original,
  volume: .8,
  ringtoneEnabled: true,
  style: "original",
  groupVolumes: {},
  disabledEvents: ["shareStart", "shareStop", "lost", "restored"],
  quietChannels: [],
};

let cache: NotificationSettings | null = null;
const level = (value: number | undefined, fallback = 1): number =>
  value !== undefined && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;

function read(): NotificationSettings {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NotificationSettings> & { eventDefaults?: number };
      // Прежний клиент сохранял весь набор при любом изменении громкости.
      // Переносим только точный старый набор по умолчанию, сохраняя ручной выбор.
      const oldDefaults = ["message", "direct", ...DEFAULTS.disabledEvents];
      if (!parsed.eventDefaults && Array.isArray(parsed.disabledEvents) &&
          parsed.disabledEvents.length === oldDefaults.length &&
          oldDefaults.every((event, i) => parsed.disabledEvents?.[i] === event)) {
        parsed.disabledEvents = DEFAULTS.disabledEvents;
      }
      const groupVolumes: NotificationSettings["groupVolumes"] = {};
      for (const group of groupNames) {
        if (parsed.groupVolumes?.[group] !== undefined) groupVolumes[group] = level(parsed.groupVolumes[group]);
      }
      cache = {
        ...DEFAULTS, ...parsed, groupVolumes,
        volume: level(parsed.volume, DEFAULTS.volume),
        ringtoneEnabled: parsed.ringtoneEnabled ?? parsed.soundEnabled ?? true,
        sound: soundKinds.find(k => k === parsed.sound) ?? DEFAULTS.sound,
        ringtone: ringtoneKinds.find(k => k === parsed.ringtone) ?? DEFAULTS.ringtone,
        style: soundStyles.find(k => k === parsed.style) ?? DEFAULTS.style,
        disabledEvents: Array.isArray(parsed.disabledEvents)
          ? parsed.disabledEvents.filter(event => Object.hasOwn(eventGroups, event)) : DEFAULTS.disabledEvents,
        quietChannels: Array.isArray(parsed.quietChannels)
          ? parsed.quietChannels.filter(id => typeof id === "string") : [],
      };
      return cache;
    }
  } catch { /* Corrupt or unavailable local storage. */ }
  cache = { ...DEFAULTS };
  return cache;
}

export function getNotificationSettings(): NotificationSettings {
  return read();
}

// Only an explicit set change replaces individual choices. Loading previous
// preferences or changing a volume must never discard an existing melody.
export function applySoundSet(style: SoundStyle): NotificationSettings {
  stopAlertPreview();
  return updateNotificationSettings({ style, ...soundSets[style] });
}

export function updateNotificationSettings(patch: Partial<NotificationSettings>): NotificationSettings {
  const next = { ...read(), ...patch };
  next.volume = level(next.volume, DEFAULTS.volume);
  cache = next;
  for (const [group, gain] of outputs) {
    gain.gain.setTargetAtTime(next.volume * level(next.groupVolumes[group]), gain.context.currentTime, .015);
  }
  for (const [lane, playing] of active) {
    if (lane !== "preview" && !allowed(playing.event, playing.channelId)) stop(lane);
  }
  if (incoming) syncIncomingRingtone(incoming.callId, incoming.allowed);
  try { localStorage.setItem(LS_KEY, JSON.stringify({ ...next, eventDefaults: 2 })); } catch { /* quota / disabled */ }
  return next;
}

let audioCtx: AudioContext | null = null;
const outputs = new Map<SoundGroup, GainNode>();
function soundContext(): AudioContext {
  if (!audioCtx) audioCtx = new AudioContext();
  if (audioCtx.state === "suspended") void audioCtx.resume().catch(() => {});
  return audioCtx;
}

// These nodes reach this client's speakers only. They are never attached to a
// microphone stream, a WebRTC sender or the channel music mix.
function output(ctx: AudioContext, event: AlertEvent) {
  const group = eventGroups[event];
  let gain = outputs.get(group);
  if (!gain) {
    gain = ctx.createGain();
    gain.gain.value = read().volume * level(read().groupVolumes[group]);
    gain.connect(ctx.destination);
    outputs.set(group, gain);
  }
  return gain;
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

export async function importAlert(slot: "notification" | "ring", file: File): Promise<void> {
  await saveAlertAudio(slot, file, soundContext());
  updateNotificationSettings(slot === "ring"
    ? { ringtone: "custom", customRingName: file.name }
    : { sound: "custom", customSoundName: file.name });
}

type Lane = SoundGroup | "preview";
type Playback = { event: AlertEvent; channelId?: string; source?: AudioBufferSourceNode; done?: () => void };
const active = new Map<Lane, Playback>();
let incoming: { callId: string; allowed: boolean } | null = null;
let ringKey = "";

function stop(lane: Lane) {
  const playing = active.get(lane);
  if (!playing) return;
  active.delete(lane);
  playing.source?.stop();
  playing.done?.();
}

function allowed(event: AlertEvent, channelId?: string) {
  const s = read();
  if (event === "ring") return s.ringtoneEnabled;
  return s.soundEnabled && !s.disabledEvents.includes(event) && (!channelId || !s.quietChannels.includes(channelId));
}

interface Cue {
  phrase: Phrase;
  peak: number;
  custom?: "ring" | "notification";
}

function chatCue(event: ChatAlert, sound: NotificationSoundKind): Cue {
  return {
    phrase: chatPhrase(event, sound === "custom" ? "beep" : sound),
    custom: sound === "custom" ? "notification" : undefined,
    peak: .36,
  };
}

function ringCue(kind: Ringtone): Cue {
  return { phrase: ringtones[kind === "custom" ? "double" : kind], peak: .48,
    custom: kind === "custom" ? "ring" : undefined };
}

function cueFor(event: AlertEvent): Cue {
  switch (event) {
    case "message": case "direct": case "mention": case "friend": return chatCue(event, read().sound);
    case "ring": return ringCue(read().ringtone);
    case "shareStart": case "shareStop": case "lost": case "restored": return { phrase: activitySounds[event], peak: .27 };
    case "mute": case "unmute": case "deafen": case "undeafen": return { phrase: voiceSounds[event], peak: .26 };
    case "join": case "otherJoin": return { phrase: voiceSounds.rise, peak: event === "join" ? .24 : .15 };
    case "leave": case "otherLeave": return { phrase: voiceSounds.fall, peak: event === "leave" ? .24 : .15 };
    case "move": return { phrase: voiceSounds.move, peak: .24 };
  }
}

// A message and its server-side notification can arrive in either order.
// Also limit repeated external cues during chat bursts and roster refreshes.
const recentMessages = new Set<string>();
let lastChat = -Infinity, lastParticipant = -Infinity;
function duplicate(event: AlertEvent, id?: string): boolean {
  const now = performance.now();
  if (event === "otherJoin" || event === "otherLeave") {
    if (now - lastParticipant < 600) return true;
    lastParticipant = now;
  }
  if (eventGroups[event] === "messages" || event === "mention") {
    if (id) {
      if (recentMessages.has(id)) return true;
      recentMessages.add(id);
      if (recentMessages.size > 256) recentMessages.delete(recentMessages.values().next().value!);
    }
    if (now - lastChat < 480) return true;
    lastChat = now;
  }
  return false;
}

interface Options {
  preview?: boolean;
  done?: () => void;
  channelId?: string;
  messageId?: string;
  cue?: Cue;
}

// One source per family. An explicit preview replaces the previous one,
// including a custom file still being decoded in IndexedDB.
function play(event: AlertEvent, options: Options = {}): void {
  const { preview, channelId, done } = options;
  if (preview ? !!ringKey : !allowed(event, channelId) || duplicate(event, options.messageId)) {
    done?.();
    return;
  }
  const lane: Lane = preview ? "preview" : eventGroups[event];
  const loop = event === "ring" && !preview;
  const cue = options.cue ?? cueFor(event);
  const style = read().style;
  stop(lane);
  const token: Playback = { event, channelId, done };
  active.set(lane, token);
  function finish() {
    if (active.get(lane) !== token) return;
    active.delete(lane);
    if (loop) ringKey = "";
    done?.();
  }
  try {
    const ctx = soundContext();
    function start(buffer: AudioBuffer) {
      if (active.get(lane) !== token) return;
      const source = ctx.createBufferSource();
      token.source = source;
      source.buffer = buffer;
      source.loop = loop;
      source.connect(output(ctx, event));
      source.onended = () => { source.disconnect(); finish(); };
      source.start(0, 0, loop ? undefined : Math.min(buffer.duration, event === "ring" ? 6 : 4));
    }
    // Leave the pause inside the buffer. A background WebView throttling
    // JavaScript timers must not interrupt an incoming ringtone.
    const synth = () => synthesizeAlert(ctx, cue.phrase, cue.peak, event === "ring" ? 2.8 : 0, style);
    if (cue.custom) void alertBuffer(cue.custom, ctx).catch(synth).then(start).catch(finish);
    else start(synth());
  } catch { finish(); }
}

export function stopAlertPreview(): void {
  stop("preview");
}

export function previewAlert(event: AlertEvent, done?: () => void): void {
  play(event, { preview: true, done });
}

export function previewRingtone(kind: Ringtone): void {
  play("ring", { cue: ringCue(kind), preview: true });
}

export function syncIncomingRingtone(callId: string | null, enabled: boolean): void {
  incoming = callId ? { callId, allowed: enabled } : null;
  const s = read();
  const key = callId && enabled && s.ringtoneEnabled ? [callId, s.ringtone, s.style].join("/") : "";
  if (key === ringKey) return;
  stop("calls");
  ringKey = key;
  if (!key) return;
  stopAlertPreview();
  play("ring");
}

export function playNotificationSound(preview?: NotificationSoundKind, event: ChatAlert = "message",
  channelId?: string, messageId?: string): void {
  play(event, {preview: !!preview, cue: chatCue(event, preview ?? read().sound), channelId, messageId});
}

export function playVoiceSound(sound: LocalVoiceSound, preview = false): void {
  if (sound === "off") {
    if (preview) stopAlertPreview();
    return;
  }
  const event = sound === "bell" || sound === "tap" || sound === "rise" ? "join" : sound === "fall" ? "leave" : sound;
  play(event, { preview, cue: { ...cueFor(event), phrase: voiceSounds[sound] } });
}

export function playRoomSound({event, sound, channelId}: RoomCue): void {
  if (sound !== "off") play(event, { channelId, cue: { ...cueFor(event), phrase: voiceSounds[sound] } });
}

export function playActivitySound(event: "lost" | "restored"): void {
  play(event);
}

type ShareSession = { state: string; screenSharing: boolean } &
  ({ callId: string | null } | { selfSessionId: string | null });

// Switching rooms, hanging up and recovering media have their own cues.
// Only an actual change within the same active session counts here.
export function playShareTransition(previous: ShareSession | null, next: ShareSession | null): void {
  if (previous?.state !== "active" || next?.state !== "active" || previous.screenSharing === next.screenSharing) return;
  const id = (session: ShareSession) => "callId" in session ? session.callId : session.selfSessionId;
  if (id(next) && id(previous) === id(next)) play(next.screenSharing ? "shareStart" : "shareStop");
}
