import {describe, expect, it} from "vitest";
import {activitySounds, chatPhrase, notificationSounds, ringtones, soundStyles, synthesizeAlert, voiceSounds} from "./alertSounds";

// A memory-only AudioBuffer, without a playback device or an audio thread.
const ctx = {
  createBuffer(channels: number, length: number, sampleRate: number) {
    const data = Array.from({length: channels}, () => new Float32Array(length));
    return { length, sampleRate, duration: length / sampleRate, getChannelData: (i: number) => data[i] };
  },
} as AudioContext;

function measure(buffer: AudioBuffer) {
  let peak = 0, energy = 0;
  for (const channel of [0,1]) {
    const data = buffer.getChannelData(channel);
    expect(data[0]).toBeCloseTo(0);
    expect(data.at(-1)).toBeCloseTo(0);
    for (const sample of data) {
      peak = Math.max(peak, Math.abs(sample));
      energy += sample * sample;
    }
  }
  return { peak, rms: Math.sqrt(energy / (2 * buffer.length)) };
}

describe("Cirvo alert synthesis", () => {
  it("keeps all timbres within a similar active RMS range, leaving room below full scale", () => {
    const phrases = [
      ...Object.values(voiceSounds), ...Object.values(notificationSounds), ...Object.values(activitySounds),
      ...Object.values(ringtones), chatPhrase("direct","beep"), chatPhrase("mention","ding"),
    ];
    for (const phrase of phrases) {
      const levels = soundStyles.map(style => {
        const {peak, rms} = measure(synthesizeAlert(ctx, phrase, .4, 0, style));
        expect(peak).toBeLessThan(.401);
        expect(rms).toBeGreaterThan(.065);
        return 20 * Math.log10(rms);
      });
      expect(Math.max(...levels) - Math.min(...levels)).toBeLessThan(3.5);
    }
  });

  it("preserves a real quiet gap in each ringtone and separates levels, cycles and styles in the cache", () => {
    const phrase = ringtones.double;
    const original = synthesizeAlert(ctx, phrase, .45, 2.8);
    expect(synthesizeAlert(ctx, phrase, .45, 2.8)).toBe(original);
    expect(synthesizeAlert(ctx, phrase, .45)).not.toBe(original);
    const quieter = synthesizeAlert(ctx, phrase, .225, 2.8);
    expect(measure(quieter).peak).toBeCloseTo(measure(original).peak / 2);
    const durations = new Set<number>();
    for (const style of soundStyles) {
      const cue = synthesizeAlert(ctx, phrase, .45, 2.8, style);
      expect(cue.duration).toBeCloseTo(2.8);
      expect(cue.getChannelData(0).slice(-cue.sampleRate / 2).some(Boolean)).toBe(false);
      durations.add(synthesizeAlert(ctx, phrase, .45, 0, style).duration);
    }
    expect(durations.size).toBe(soundStyles.length);
  });
});
