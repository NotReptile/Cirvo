import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isCapturing, startCapture, stopCapture } from "./tauriScreenCapture";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const write = vi.fn();
const bitmap = { close: vi.fn() };
const fallback = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.stubGlobal("MediaStreamTrackGenerator", class extends EventTarget {
    writable = new WritableStream({ write });
    stop() {}
  });
  vi.stubGlobal("MediaStream", class {
    constructor(private tracks: MediaStreamTrack[]) {}
    getVideoTracks() { return this.tracks; }
  });
  vi.stubGlobal("VideoFrame", class { close() {} });
  vi.stubGlobal("createImageBitmap", fallback.mockResolvedValue(bitmap));
  // One JPEG, then a pending long-poll until stop.
  let first = true;
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "screen_capture_stop_all") return Promise.resolve();
    if (!first) return new Promise(() => {});
    first = false;
    return Promise.resolve(new ArrayBuffer(16));
  });
});

afterEach(() => {
  stopCapture();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("closes a decoded frame that arrives after the stream was stopped", async () => {
  const image = { close: vi.fn() };
  let resolve!: (value: { image: typeof image }) => void;
  const pending = new Promise<{ image: typeof image }>((done) => { resolve = done; });
  const closeDecoder = vi.fn();
  const decode = vi.fn(() => pending);
  vi.stubGlobal("ImageDecoder", class { decode = decode; close = closeDecoder; });
  await startCapture("window:123", 60);
  await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
  stopCapture();
  resolve({ image });
  await vi.waitFor(() => expect(image.close).toHaveBeenCalledOnce());
  expect(closeDecoder).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
  expect(fallback).not.toHaveBeenCalled();
});

it("decodes the same frame through ImageBitmap when the WebCodecs decoder fails", async () => {
  const close = vi.fn();
  vi.stubGlobal("ImageDecoder", class {
    decode() { return Promise.reject(new Error("unsupported")); }
    close = close;
  });
  await startCapture("window:123", 60);
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(close).toHaveBeenCalledOnce();
  expect(fallback).toHaveBeenCalledOnce();
  expect(bitmap.close).toHaveBeenCalledOnce();
});

it("ends the track and its native session if neither decoder can read the JPEG", async () => {
  vi.stubGlobal("ImageDecoder", undefined);
  fallback.mockRejectedValue(new Error("invalid JPEG"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const stream = await startCapture("window:123", 60);
  const ended = vi.fn();
  stream.getVideoTracks()[0].addEventListener("ended", ended);
  await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
  expect(isCapturing()).toBe(false);
  expect(invoke).toHaveBeenCalledWith("screen_capture_stop_all");
});
