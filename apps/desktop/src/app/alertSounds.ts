import type { LocalVoiceSound } from "../call/voiceChannelSounds";
import type { NotificationSoundKind, Ringtone } from "./notificationSettings";

type Note = readonly [pitch: number, start: number, length: number, level?: number];
type Timbre = "bell" | "keys" | "wood" | "glass";
type Phrase = { timbre: Timbre; notes: readonly Note[] };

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
  rise: { timbre: "keys", notes: [[60, 0, .38], [67, .16, .40], [72, .32, .56], [76, .40, .44, .54]] },
  fall: { timbre: "keys", notes: [[72, 0, .38], [67, .17, .42], [64, .34, .45], [60, .48, .50, .68]] },
  bell: { timbre: "bell", notes: [[69, 0, .64], [76, .12, .61, .68], [81, .29, .52, .47]] },
  tap: { timbre: "wood", notes: [[57, 0, .24], [64, .13, .34], [57, .31, .43, .76]] },
  mute: { timbre: "wood", notes: [[71, 0, .18], [63, .075, .23]] },
  unmute: { timbre: "wood", notes: [[63, 0, .18], [71, .075, .24]] },
  deafen: { timbre: "keys", notes: [[67, 0, .21], [62, .08, .23], [55, .16, .26]] },
  undeafen: { timbre: "keys", notes: [[55, 0, .21], [62, .08, .23], [67, .16, .27]] },
};

// Each partial has a frequency ratio, relative level and decay rate.
const partials: Record<Timbre, readonly (readonly [number, number, number])[]> = {
  bell: [[1, .84, 2.0], [2, .28, 4], [2.76, .24, 6], [5.4, .10, 12]],
  keys: [[1, .85, 1.7], [2, .26, 3], [3, .11, 6], [4.04, .09, 10]],
  wood: [[1, .85, 2.8], [2.01, .30, 5], [3.98, .16, 11], [7.6, .08, 16]],
  glass: [[1, .84, 1.8], [2.02, .25, 4], [3.12, .17, 7], [5.8, .10, 9]],
};

const buffers = new Map<Phrase, AudioBuffer>();

export function synthesizeAlert(ctx: AudioContext, phrase: Phrase, peakLevel: number, cycle = 0): AudioBuffer {
  const cached = buffers.get(phrase);
  if (cached) return cached;
  const rate = 24000;
  const duration = cycle || Math.max(...phrase.notes.map(([, start, length]) => start + length));
  const buffer = ctx.createBuffer(2, Math.ceil(duration * rate), rate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  phrase.notes.forEach(([pitch, start, length, level = 1], index) => {
    const frequency = 440 * 2 ** ((pitch - 69) / 12);
    const pan = index % 2 === 0 ? .43 : .57;
    const offset = Math.round(start * rate);
    const frames = Math.min(buffer.length - offset, Math.floor(length * rate));
    for (let frame = 0; frame < frames; frame++) {
      const time = frame / rate;
      const phase = 2 * Math.PI * frequency * time;
      const attack = Math.min(1, time / .012);
      const release = Math.min(1, (length - time) / .070);
      let sample = 0;
      for (const [ratio, amplitude, decay] of partials[phrase.timbre]) {
        sample += amplitude * Math.sin(phase * ratio) * Math.exp(-decay * time / length);
      }
      sample *= attack * release * level;
      left[offset + frame] += sample * Math.sqrt(1 - pan);
      right[offset + frame] += sample * Math.sqrt(pan);
    }
  });
  let peak = 0;
  for (let frame = 0; frame < buffer.length; frame++) {
    peak = Math.max(peak, Math.abs(left[frame]), Math.abs(right[frame]));
  }
  const scale = peakLevel / peak;
  for (let frame = 0; frame < buffer.length; frame++) {
    left[frame] *= scale;
    right[frame] *= scale;
  }
  buffers.set(phrase, buffer);
  return buffer;
}
