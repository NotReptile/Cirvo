import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isCapturing, startCapture, stopCapture, updateNativeCapture } from "./tauriScreenCapture";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const draw = vi.fn();
const requestFrame = vi.fn();
const bitmap = { width: 2560, height: 1440, close: vi.fn() };
const fallback = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  class CanvasTrack extends EventTarget {
    requestFrame() { requestFrame(); }
    stop() {}
  }
  class Canvas {
    width = 300;
    height = 150;
    getContext() { return { drawImage: draw }; }
    captureStream(rate: number) {
      expect(rate).toBe(0);
      const track = new CanvasTrack();
      return { getVideoTracks: () => [track] };
    }
  }
  vi.stubGlobal("CanvasCaptureMediaStreamTrack", CanvasTrack);
  vi.stubGlobal("HTMLCanvasElement", Canvas);
  vi.stubGlobal("document", { createElement: () => new Canvas() });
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

it("uses the new capture rate and JPEG quality in the next request for the same track", async () => {
  let release!: (value: ArrayBuffer) => void;
  invoke.mockImplementation(() => new Promise<ArrayBuffer>(resolve => { release = resolve; }));
  const stream = await startCapture("monitor:1", 30, 60);
  expect(updateNativeCapture({} as MediaStreamTrack, 10, 40)).toBe(false);
  expect(invoke).toHaveBeenLastCalledWith("screen_capture_frame", { id: "monitor:1", fps: 30, quality: 60 });
  expect(updateNativeCapture(stream.getVideoTracks()[0], 60, 80)).toBe(true);
  release(new ArrayBuffer(0));
  await vi.waitFor(() => expect(invoke).toHaveBeenLastCalledWith("screen_capture_frame", { id: "monitor:1", fps: 60, quality: 80 }));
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
  expect(requestFrame).not.toHaveBeenCalled();
  expect(fallback).not.toHaveBeenCalled();
});

it("decodes the same frame through ImageBitmap when the WebCodecs decoder fails", async () => {
  const close = vi.fn();
  vi.stubGlobal("ImageDecoder", class {
    decode() { return Promise.reject(new Error("unsupported")); }
    close = close;
  });
  await startCapture("window:123", 60);
  await vi.waitFor(() => expect(requestFrame).toHaveBeenCalledOnce());
  expect(close).toHaveBeenCalledOnce();
  expect(fallback).toHaveBeenCalledOnce();
  expect(draw).toHaveBeenCalledWith(bitmap, 0, 0);
  expect(draw.mock.invocationCallOrder[0]).toBeLessThan(requestFrame.mock.invocationCallOrder[0]);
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
