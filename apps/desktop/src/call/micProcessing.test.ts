import { afterEach, describe, expect, it, vi } from "vitest";
import { activeProcessing, changeMicProcessing } from "./micProcessing";

const browser = { echoCancellation: true, autoGainControl: true, noiseSuppression: true };
const custom = { ...browser, noiseSuppression: false };
const fresh = () => false;

function device(settings: MediaTrackSettings) {
  const stop = vi.fn();
  const applyConstraints = vi.fn(async (_flags: MediaTrackConstraints) => {});
  const track = {
    readyState: "live", stop, applyConstraints,
    getConstraints: () => ({ channelCount: 1 }),
    getSettings: () => ({ deviceId: "mic1", ...settings }),
  } as unknown as MediaStreamTrack;
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
  return { track, stream, stop, applyConstraints };
}

afterEach(() => vi.unstubAllGlobals());

describe("live microphone processing", () => {
  it("only enforces the changed flag and tolerates unrelated hardware gain", async () => {
    const settings = { ...browser, autoGainControl: false };
    const mic = device(settings);
    mic.applyConstraints.mockImplementation(async () => { settings.noiseSuppression = false; });
    const getUserMedia = vi.fn();
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    expect(await changeMicProcessing(mic.track, browser, browser, fresh, vi.fn())).toEqual([]);
    expect(mic.applyConstraints).not.toHaveBeenCalled();
    expect(await changeMicProcessing(mic.track, browser, custom, fresh, vi.fn())).toEqual([]);
    expect(mic.applyConstraints).toHaveBeenCalledWith({
      ...browser, noiseSuppression: { exact: false }, channelCount: 1,
    });
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(activeProcessing({ echoCancellation: "remote-only" }, custom)).toEqual(custom);
  });

  it("reconnects the original device first and only then stops its old track", async () => {
    const mic = device(browser);
    mic.applyConstraints.mockRejectedValue(new Error("locked"));
    const replacement = device(custom);
    const getUserMedia = vi.fn(async () => replacement.stream);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    const adopt = vi.fn(() => expect(mic.stop).not.toHaveBeenCalled());
    expect(await changeMicProcessing(mic.track, browser, custom, fresh, adopt)).toEqual([]);
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: { ...browser, noiseSuppression: { exact: false }, deviceId: { exact: "mic1" } }, video: false,
    });
    expect(adopt).toHaveBeenCalledWith(replacement.stream, replacement.track);
    expect(mic.stop).toHaveBeenCalledOnce();
    expect(replacement.stop).not.toHaveBeenCalled();
  });

  it.each([browser, { ...custom, deviceId: "mic2" }, { ...custom, echoCancellation: false }])(
    "keeps the previous audio when the replacement is unsuitable (%j)", async settings => {
      const mic = device(browser);
      const replacement = device(settings);
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => replacement.stream } });
      const adopt = vi.fn();
      expect(await changeMicProcessing(mic.track, browser, custom, fresh, adopt)).toEqual(["noiseSuppression"]);
      expect(adopt).not.toHaveBeenCalled();
      expect(replacement.stop).toHaveBeenCalledOnce();
      expect(mic.stop).not.toHaveBeenCalled();
    },
  );

  it("discards a late replacement after changing the filter again", async () => {
    const mic = device(browser);
    const replacement = device(custom);
    let stale = false;
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => {
      stale = true;
      return replacement.stream;
    } } });
    const adopt = vi.fn();
    expect(await changeMicProcessing(mic.track, browser, custom, () => stale, adopt)).toEqual([]);
    expect(adopt).not.toHaveBeenCalled();
    expect(replacement.stop).toHaveBeenCalledOnce();
    expect(mic.stop).not.toHaveBeenCalled();
  });
});
