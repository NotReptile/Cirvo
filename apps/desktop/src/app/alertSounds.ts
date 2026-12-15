import type { LocalVoiceSound } from "../call/voiceChannelSounds";
import type { NotificationSoundKind, Ringtone } from "./notificationSettings";

type Note = readonly [pitch: number, start: number, length: number, level?: number];
type Timbre = "bell" | "keys" | "wood" | "glass" | "felt" | "marimba" | "chip";
export type Phrase = { timbre: Timbre; notes: readonly Note[]; attack?: number };

// A set selects two melodies as well as an instrument for every generated cue.
// User files remain available from the individual selectors.
export const soundSets = {
  original: { sound: "beep", ringtone: "double" },
  soft: { sound: "chime", ringtone: "soft" },
  wooden: { sound: "pop", ringtone: "rise" },
  digital: { sound: "glass", ringtone: "orbit" },
} as const satisfies Record<string, { sound: Exclude<NotificationSoundKind, "custom">; ringtone: Exclude<Ringtone, "custom"> }>;
export type SoundStyle = keyof typeof soundSets;
export const soundStyles = Object.keys(soundSets) as SoundStyle[];
export const soundGroups = {
  messages: ["message", "direct", "friend"],
  mentions: ["mention"],
  calls: ["ring"],
  controls: ["mute", "unmute", "deafen", "undeafen"],
  participants: ["join", "leave", "move", "otherJoin", "otherLeave"],
  sharing: ["shareStart", "shareStop"],
  network: ["lost", "restored"],
} as const;
export type SoundGroup = keyof typeof soundGroups;
export type AlertEvent = typeof soundGroups[SoundGroup][number];
export const groupNames = Object.keys(soundGroups) as SoundGroup[];
export const eventGroups = Object.fromEntries(groupNames.flatMap(group =>
  soundGroups[group].map(event => [event, group]))) as Record<AlertEvent, SoundGroup>;
export type ChatAlert = "message" | "mention" | "direct" | "friend";

export const notificationSounds: Record<Exclude<NotificationSoundKind, "custom">, Phrase> = {
  beep: { timbre: "keys", notes: [[72, 0, .27], [76, .13, .33], [74, .26, .32, .62]] },
  ding: { timbre: "bell", notes: [[76, 0, .46], [83, .06, .48, .55], [86, .14, .42, .25]] },
  pop: { timbre: "wood", notes: [[59, 0, .21], [66, .10, .23], [71, .21, .29, .60]] },
  chime: { timbre: "keys", notes: [[69, 0, .38], [73, .13, .40], [76, .26, .47], [81, .38, .44, .54]] },
  drop: { timbre: "wood", notes: [[76, 0, .22], [71, .14, .24], [64, .29, .38]] },
  glass: { timbre: "glass", notes: [[81, 0, .43], [85, .12, .46], [88, .22, .52, .66]] },
};

export const ringtones: Record<Exclude<Ringtone, "custom">, Phrase> = {
  double: { timbre: "keys", notes: [[69, 0, .37], [76, .05, .31, .56], [81, .19, .35],
    [69, .50, .33], [78, .54, .31, .54], [76, .69, .28]] },
  soft: { timbre: "bell", notes: [[62, 0, .58], [69, .15, .55], [74, .34, .54], [71, .57, .67, .78]] },
  orbit: { timbre: "glass", notes: [[64, 0, .42], [71, .19, .37], [76, .38, .39],
    [74, .60, .40], [71, .81, .45, .72], [64, .92, .54, .49]] },
  rise: { timbre: "wood", notes: [[60, 0, .44], [64, .16, .40], [67, .32, .38], [71, .48, .42],
    [72, .66, .52], [79, .70, .50, .62], [84, .82, .44, .52]] },
};

export const voiceSounds: Record<Exclude<LocalVoiceSound, "off">, Phrase> = {
  move: { timbre: "keys", notes: [[67, 0, .21, .74], [64, .09, .22], [72, .19, .32, .82]] },
  rise: { timbre: "felt", attack: .029, notes: [[60, 0, .33], [64, .11, .33, .77], [67, .21, .45, .57]] },
  fall: { timbre: "felt", attack: .029, notes: [[67, 0, .30], [64, .12, .31, .75], [60, .25, .48, .66]] },
  bell: { timbre: "bell", notes: [[69, 0, .64], [76, .12, .61, .68], [81, .29, .52, .47]] },
  tap: { timbre: "wood", notes: [[57, 0, .24], [64, .13, .34], [57, .31, .43, .76]] },
  mute: { timbre: "wood", notes: [[71, 0, .18], [63, .075, .23]] },
  unmute: { timbre: "wood", notes: [[63, 0, .18], [71, .075, .24]] },
  deafen: { timbre: "keys", notes: [[67, 0, .21], [62, .08, .23], [55, .16, .26]] },
  undeafen: { timbre: "keys", notes: [[55, 0, .21], [62, .08, .23], [67, .16, .27]] },
};

export const activitySounds = {
  shareStart: { timbre: "glass", notes: [[64, 0, .35], [71, .09, .37], [76, .19, .45, .78]] },
  shareStop: { timbre: "glass", notes: [[76, 0, .35], [71, .09, .37], [64, .19, .45, .78]] },
  lost: { timbre: "keys", notes: [[65, 0, .36], [58, .34, .48, .85]] },
  restored: { timbre: "bell", notes: [[62, 0, .36], [69, .14, .43, .9]] },
} as const satisfies Record<string, Phrase>;

// Keep the chosen instrument and key. Direct messages use a double tap,
// mentions use an upward pickup followed by a longer answering note.
const variants = new WeakMap<Phrase, {direct: Phrase; mention: Phrase}>();
export function chatPhrase(kind: ChatAlert, sound: Exclude<NotificationSoundKind, "custom">): Phrase {
  const phrase = notificationSounds[sound];
  if (kind === "message" || kind === "friend") return phrase;
  let pair = variants.get(phrase);
  if (!pair) {
    const root = phrase.notes[0][0];
    pair = {
      direct: { timbre: phrase.timbre, notes: [[root, 0, .22], [root + 4, .21, .29]] },
      mention: { timbre: phrase.timbre, notes: [[root - 5, 0, .24], [root, .08, .27], [root + 7, .31, .46]] },
    };
    variants.set(phrase, pair);
  }
  return pair[kind];
}

// Each partial has a frequency ratio, relative level and decay rate.
const partials: Record<Timbre, readonly (readonly [number, number, number])[]> = {
  bell: [[1, .84, 2.0], [2, .28, 4], [2.76, .24, 6], [5.4, .10, 12]],
  keys: [[1, .85, 1.7], [2, .26, 3], [3, .11, 6], [4.04, .09, 10]],
  wood: [[1, .85, 2.8], [2.01, .30, 5], [3.98, .16, 11], [7.6, .08, 16]],
  glass: [[1, .84, 1.8], [2.02, .25, 4], [3.12, .17, 7], [5.8, .10, 9]],
  felt: [[1, .85, 1.8], [1.004, .18, 3], [2, .12, 4]],
  marimba: [[1, .85, 2.4], [3.98, .32, 9], [9.18, .16, 16]],
  chip: [[1, .81, 1.0], [3, .24, 2], [5, .15, 3], [7, .08, 4]],
};

const styles = {
  original: { timbre: null, shift: 0, attack: .012, spacing: 1, duration: 1 },
  soft: { timbre: "felt", shift: -4, attack: .033, spacing: 1.12, duration: 1.3 },
  wooden: { timbre: "marimba", shift: -7, attack: .004, spacing: .92, duration: .90 },
  digital: { timbre: "chip", shift: 2, attack: .006, spacing: .82, duration: .61 },
} as const;
const buffers = new WeakMap<Phrase, Map<string, AudioBuffer>>();

export function synthesizeAlert(ctx: AudioContext, phrase: Phrase, peakLevel: number, cycle = 0, style: SoundStyle = "original"): AudioBuffer {
  const key = style + "/" + peakLevel + "/" + cycle;
  const cache = buffers.get(phrase) ?? new Map<string, AudioBuffer>();
  const cached = cache.get(key);
  if (cached) return cached;
  const shape = styles[style];
  const attackDuration = Math.max(phrase.attack ?? 0, shape.attack);
  const rate = 24000;
  const phraseDuration = Math.max(...phrase.notes.map(([, start, length]) => start * shape.spacing + length * shape.duration));
  const duration = cycle || phraseDuration;
  const buffer = ctx.createBuffer(2, Math.ceil(duration * rate), rate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  phrase.notes.forEach(([pitch, start, length, level = 1], index) => {
    const frequency = 440 * 2 ** ((pitch + shape.shift - 69) / 12);
    const tones = partials[shape.timbre ?? phrase.timbre].filter(([ratio]) => frequency * ratio < rate * .48);
    const pan = index % 2 === 0 ? .43 : .57;
    const offset = Math.round(start * shape.spacing * rate);
    length *= shape.duration;
    const frames = Math.min(buffer.length - offset, Math.floor(length * rate));
    for (let frame = 0; frame < frames; frame++) {
      const time = frame / rate;
      const phase = 2 * Math.PI * frequency * time;
      const attack = Math.min(1, time / attackDuration);
      const release = Math.min(1, (length - time) / .070);
      let sample = 0;
      for (const [ratio, amplitude, decay] of tones) {
        sample += amplitude * Math.sin(phase * ratio) * Math.exp(-decay * time / length);
      }
      sample *= attack * release * level;
      left[offset + frame] += sample * Math.sqrt(1 - pan);
      right[offset + frame] += sample * Math.sqrt(pan);
    }
  });
  let peak = 0, energy = 0;
  for (let frame = 0; frame < buffer.length; frame++) {
    peak = Math.max(peak, Math.abs(left[frame]), Math.abs(right[frame]));
    energy += left[frame] ** 2 + right[frame] ** 2;
  }
  // Match active portions only. The pause in a ringtone must not boost its
  // notes. Original keeps the exact legacy gain and timing.
  const rms = Math.sqrt(energy / (2 * rate * phraseDuration));
  const scale = peakLevel / Math.max(1e-6, peak, style === "original" ? 0 : rms * 4.35);
  for (let frame = 0; frame < buffer.length; frame++) {
    left[frame] *= scale;
    right[frame] *= scale;
  }
  cache.set(key, buffer);
  buffers.set(phrase, cache);
  return buffer;
}
