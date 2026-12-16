import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyOutputDevice, getOutputDeviceId, updateVoiceSettings } from "./voiceSettings";

afterEach(() => { vi.unstubAllGlobals(); });

describe("noise suppression on launch", () => {
  it.each([
    [null, "cirvo"],
    ["{}", "cirvo"],
    ['{"denoiserMode":"unknown"}', "cirvo"],
    ['{"denoiserMode":"off"}', "off"],
    ['{"denoiserMode":"browser"}', "browser"],
    ['{"denoiserMode":"rnnoise"}', "rnnoise"],
    ['{"denoiserMode":"cirvo-aggressive"}', "cirvo-aggressive"],
  ])("uses Focus unless a valid filter was saved (%s)", async (stored, expected) => {
    vi.resetModules();
    vi.stubGlobal("localStorage", { getItem: () => stored });
    const { getVoiceSettings, buildAudioConstraints } = await import("./voiceSettings");
    expect(getVoiceSettings().denoiserMode).toBe(expected);
    expect(buildAudioConstraints().noiseSuppression).toBe(expected === "browser" || expected === "cirvo-aggressive");
  });
});

describe("output device routing", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    updateVoiceSettings({ audioOutputId: null });
  });

  it("resets an already selected output when system default is chosen", async () => {
    const setSinkId = vi.fn(async () => {});
    await applyOutputDevice({ sinkId: "headphones", setSinkId } as any);
    expect(setSinkId).toHaveBeenCalledExactlyOnceWith("");
  });

  it("does not call the platform when the selected sink is already applied", async () => {
    const setSinkId = vi.fn();
    await applyOutputDevice({ sinkId: "", setSinkId } as any);
    expect(setSinkId).not.toHaveBeenCalled();
  });

  it("actually falls back to system default when the saved output is disconnected", async () => {
    updateVoiceSettings({ audioOutputId: "disconnected" });
    const setSinkId = vi.fn().mockRejectedValueOnce(new DOMException("missing", "NotFoundError"))
      .mockResolvedValueOnce(undefined);
    await applyOutputDevice({ sinkId: "old", setSinkId } as any);
    expect(setSinkId.mock.calls).toEqual([["disconnected"], [""]]);
    expect(getOutputDeviceId()).toBeNull();
  });

  it("preserves permission errors without silently selecting another device", async () => {
    updateVoiceSettings({ audioOutputId: "headphones" });
    const denied = new DOMException("denied", "NotAllowedError");
    const setSinkId = vi.fn().mockRejectedValue(denied);
    await expect(applyOutputDevice({ sinkId: "", setSinkId } as any)).rejects.toBe(denied);
    expect(setSinkId).toHaveBeenCalledExactlyOnceWith("headphones");
  });
});
