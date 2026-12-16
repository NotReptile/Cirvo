import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

const custom = vi.hoisted(() => vi.fn());
vi.mock("./customAlertAudio", () => ({alertBuffer: custom, saveAlertAudio: vi.fn()}));

type Source = { loop: boolean; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; buffer?: AudioBuffer };
let stored: Record<string, unknown>, sources: Source[];

class SilentContext {
  currentTime = 0;
  destination = {};
  createGain() {
    return {gain: {value: 1, setTargetAtTime: vi.fn()}, connect: vi.fn(), context: this};
  }
  createBuffer(_: number, length: number, rate: number) {
    const data = [new Float32Array(length),new Float32Array(length)];
    return {length, duration:length/rate, getChannelData:(index:number) => data[index]};
  }
  createBufferSource() {
    const source = {loop:false, connect:vi.fn(), start:vi.fn(), stop:vi.fn()};
    sources.push(source);
    return source;
  }
}

beforeEach(() => {
  vi.resetModules();
  stored = {};
  sources = [];
  custom.mockReset();
  vi.stubGlobal("AudioContext", SilentContext);
  vi.stubGlobal("localStorage", {
    getItem: () => JSON.stringify(stored),
    setItem: (_:string, text:string) => { stored = JSON.parse(text); },
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("notification routing", () => {
  it("applies both set melodies and the event instrument, keeping imported files and local preferences", async () => {
    stored = { sound: "custom", ringtone: "custom", customSoundName: "notice.wav", customRingName: "call.wav",
      groupVolumes:{calls:.4}, volume:.62, quietChannels:["work"], disabledEvents:["deafen"] };
    const settings = await import("./notificationSettings");
    const { soundSets, soundStyles } = await import("./alertSounds");
    const played = new Map<string, Set<AudioBuffer>>();
    for (const style of soundStyles) {
      settings.applySoundSet(style);
      expect(stored).toMatchObject({style,...soundSets[style], customSoundName:"notice.wav", customRingName:"call.wav",
        volume:.62, groupVolumes:{calls:.4}, quietChannels:["work"], disabledEvents:["deafen"]});
      const peaks = new Map<string, number>();
      for (const event of ["ring","message","join","leave","otherJoin","otherLeave","mute","shareStart","restored"] as const) {
        settings.previewAlert(event);
        const buffer = sources.at(-1)!.buffer!;
        if (!played.has(event)) played.set(event, new Set());
        played.get(event)!.add(buffer);
        if (event === "join" || event === "leave" || event === "otherJoin" || event === "otherLeave") {
          expect(buffer.duration).toBeLessThan(1);
          const peak = buffer.getChannelData(0).reduce((max, value) => Math.max(max, Math.abs(value)),0);
          peaks.set(event, peak);
          expect(peak).toBeLessThanOrEqual(event.startsWith("other") ? .151 : .241);
        }
      }
      // The RMS limiter can reduce the peak of denser instruments. Room
      // notices should retain the same relative level in all four sets.
      expect(peaks.get("join")).toBeGreaterThan(.10);
      expect(peaks.get("leave")).toBeGreaterThan(.10);
      expect(peaks.get("otherJoin")! / peaks.get("join")!).toBeCloseTo(.15 / .24, 3);
      expect(peaks.get("otherLeave")! / peaks.get("leave")!).toBeCloseTo(.15 / .24, 3);
    }
    for (const clips of played.values()) expect(clips.size).toBe(soundStyles.length);
    expect(custom).not.toHaveBeenCalled();
  });

  it("preserves individual sound choices on update", async () => {
    stored = { soundEnabled:false, volume:.37, sound:"custom", customSoundName:"local.wav", ringtone:"orbit",
      disabledEvents:["message","direct","lost"] };
    const settings = await import("./notificationSettings");
    expect(settings.getNotificationSettings()).toMatchObject({...stored, style:"original", ringtoneEnabled:false});
    settings.updateNotificationSettings({style:"digital", soundEnabled:true});
    expect(stored).toMatchObject({style:"digital", volume:.37, sound:"custom", customSoundName:"local.wav", ringtone:"orbit"});
    settings.playNotificationSound(undefined,"message");
    settings.playNotificationSound(undefined,"direct");
    settings.playActivitySound("lost");
    expect(sources).toHaveLength(0);
    expect(custom).not.toHaveBeenCalled();
  });

  it("restores both messaging cues for a saved legacy default and keeps subsequent opt-outs", async () => {
    const disabledEvents = ["message", "direct", "shareStart", "shareStop", "lost", "restored"] as const;
    stored = { disabledEvents, volume: .4 };
    const settings = await import("./notificationSettings");
    expect(settings.getNotificationSettings().disabledEvents).toEqual(disabledEvents.slice(2));
    settings.updateNotificationSettings({ disabledEvents: [...disabledEvents] });
    vi.resetModules();
    expect((await import("./notificationSettings")).getNotificationSettings().disabledEvents).toEqual(disabledEvents);
  });

  it.each([{callId:"call"}, {selfSessionId:"room"}])("plays start and stop once within the same session %o", async id => {
    const settings = await import("./notificationSettings");
    const before = {...id, state:"active", screenSharing:false};
    const live = {...before, screenSharing:true};
    settings.playShareTransition(before,live);
    expect(sources).toHaveLength(0);
    settings.updateNotificationSettings({disabledEvents:[]});
    settings.playShareTransition(before,live);
    settings.playShareTransition(live,live);
    settings.playShareTransition(live,null);
    settings.playShareTransition(live,{ ...before, state:"media-reconnecting" });
    settings.playShareTransition(live,{ ...before, callId:"other", selfSessionId:"other" });
    settings.playShareTransition(live,before);
    expect(sources).toHaveLength(2);
  });

  it("never starts a deferred ringtone or preview after it has been cancelled", async () => {
    stored = {sound:"custom", ringtone:"custom"};
    let finish!: (buffer: unknown) => void;
    custom.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const settings = await import("./notificationSettings");
    const ended = vi.fn();
    settings.previewAlert("message", ended);
    settings.syncIncomingRingtone("id1", true);
    settings.syncIncomingRingtone("id1", true);
    settings.previewRingtone("soft");
    settings.syncIncomingRingtone(null, false);
    finish({duration:.3});
    await new Promise(resolve => setTimeout(resolve,0));
    expect(custom).toHaveBeenCalledTimes(2);
    expect(ended).toHaveBeenCalledOnce();
    expect(sources).toHaveLength(0);
  });

  it("coalesces repeated roster and notification cues, honours local muting and cancels previews", async () => {
    const settings = await import("./notificationSettings");
    settings.updateNotificationSettings({quietChannels:["here"], disabledEvents:["deafen"]});
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    settings.playVoiceSound("deafen");
    settings.playRoomSound({event:"join", sound:"rise", channelId:"here"});
    settings.playNotificationSound(undefined,"mention","here","a");
    expect(sources).toHaveLength(0);
    settings.playRoomSound({event:"otherJoin", sound:"bell", channelId:"other"});
    settings.playRoomSound({event:"otherLeave", sound:"tap", channelId:"other"});
    expect(sources).toHaveLength(1);
    settings.playNotificationSound(undefined,"mention","other","a");
    settings.playNotificationSound(undefined,"message","other","b");
    now += 900;
    settings.playNotificationSound(undefined,"mention","other","a");
    expect(sources).toHaveLength(2);
    settings.previewAlert("deafen");
    settings.previewAlert("ring");
    settings.stopAlertPreview();
    expect(sources).toHaveLength(4);
    for (const source of sources.slice(2)) expect(source.stop).toHaveBeenCalledOnce();
    settings.syncIncomingRingtone("call", true);
    settings.syncIncomingRingtone("call", true);
    expect(sources).toHaveLength(5);
    expect(sources.at(-1)?.loop).toBe(true);
    settings.updateNotificationSettings({ringtoneEnabled:false});
    expect(sources.at(-1)?.stop).toHaveBeenCalledOnce();
  });
});
