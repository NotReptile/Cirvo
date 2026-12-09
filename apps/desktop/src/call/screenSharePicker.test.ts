import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acquireScreenShareStream, isScreenShareCancelled, updateScreenCaptureQuality, watchScreenAudio } from "./screenSharePicker";
import { isAvailable, listSources } from "./tauriScreenCapture";
import { startScreenAudio } from "./screenAudio";

vi.mock("./tauriScreenCapture", () => ({ isAvailable: vi.fn(), listSources: vi.fn(), updateNativeCapture: vi.fn() }));
vi.mock("./screenAudio", () => ({ isAudioAvailable: async () => true, startScreenAudio: vi.fn() }));
const options = { capture: "native", codec: "auto", mode: "auto" } as const;
const hardwareTrack = { stop: vi.fn() } as unknown as MediaStreamTrack;
const isolatedTrack = { stop: vi.fn() } as unknown as MediaStreamTrack;

function media(surface: string, tracks = [hardwareTrack]) {
  const stream = {
    getAudioTracks: () => [...tracks],
    getVideoTracks: () => [{ getSettings: () => ({ displaySurface: surface }) }],
    removeTrack: (track: MediaStreamTrack) => { tracks = tracks.filter(t => t !== track); },
    addTrack: (track: MediaStreamTrack) => tracks.push(track),
  };
  vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia: async () => stream } });
  return stream;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(isAvailable).mockResolvedValue(true);
  vi.mocked(startScreenAudio).mockResolvedValue(isolatedTrack);
});
afterEach(() => vi.unstubAllGlobals());

it("raises the existing system capture limits and preserves the other constraints", async () => {
  const applyConstraints = vi.fn();
  const track = { applyConstraints, getConstraints: () => ({ cursor: "always", frameRate: { max: 30 } }) };
  await updateScreenCaptureQuality(track as unknown as MediaStreamTrack, { width: 2560, height: 1440, frameRate: 60 });
  expect(applyConstraints).toHaveBeenCalledWith({
    cursor: "always", width: { ideal: 2560, max: 2560 }, height: { ideal: 1440, max: 1440 }, frameRate: { ideal: 60, max: 60 }
  });
});

it("reports a stopped screen audio track once, including a stop during startup", () => {
  const live = Object.assign(new EventTarget(), { readyState: "live" }) as MediaStreamTrack;
  const notify = vi.fn();
  watchScreenAudio(live, notify);
  live.dispatchEvent(new Event("ended"));
  live.dispatchEvent(new Event("ended"));
  expect(notify).toHaveBeenCalledOnce();
  expect(notify.mock.calls[0][0]).toContain("без звука");
  watchScreenAudio({ readyState: "ended" } as MediaStreamTrack, notify);
  expect(notify).toHaveBeenCalledTimes(2);
});

it("replaces a consented monitor mix with a process-isolated track", async () => {
  const stream = media("monitor");
  await acquireScreenShareStream(undefined, options);
  expect(stream.getAudioTracks()).toEqual([isolatedTrack]);
  expect(hardwareTrack.stop).toHaveBeenCalledOnce();
  expect(startScreenAudio).toHaveBeenCalledWith("monitor");
});

it.each(["window", "browser", ""])("never forwards the system mix for surface %s", async (surface) => {
  const stream = media(surface);
  await acquireScreenShareStream(undefined, options);
  expect(stream.getAudioTracks()).toEqual([]);
  expect(startScreenAudio).not.toHaveBeenCalled();
});

it("respects the monitor picker's audio opt-out and continues video-only on isolation failure", async () => {
  media("monitor", []);
  await acquireScreenShareStream(undefined, options);
  expect(startScreenAudio).not.toHaveBeenCalled();
  const stream = media("monitor");
  vi.mocked(startScreenAudio).mockRejectedValue(new Error("unsupported"));
  const result = await acquireScreenShareStream(undefined, options);
  expect(stream.getAudioTracks()).toEqual([]);
  expect(result.audioNotice).toContain("без звука");
});

it("does not reopen the desktop picker after a fast cancellation", async () => {
  const refused = new DOMException("Permission denied", "NotAllowedError");
  vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia: async () => { throw refused; } } });
  await expect(acquireScreenShareStream({ width: 1920, height: 1080, frameRate: 60 }, options))
    .rejects.toBe(refused);
  expect(isScreenShareCancelled(refused)).toBe(true);
  expect(listSources).not.toHaveBeenCalled();
});


it("keeps a desktop share in Cirvo when no source is available", async () => {
  vi.mocked(listSources).mockResolvedValue([]);
  const systemPicker = vi.fn();
  vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia: systemPicker } });
  await expect(acquireScreenShareStream({width: 2560, height: 1440, frameRate: 60}))
    .rejects.toMatchObject({ name: "NotFoundError" });
  expect(listSources).toHaveBeenCalledOnce();
  expect(systemPicker).not.toHaveBeenCalled();
});
