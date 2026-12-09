import { afterEach, expect, it, vi } from "vitest";
import { openMonitorStream } from "./monitorStream";

afterEach(() => vi.unstubAllGlobals());

it.each(["nv12", "bgrx"])("publishes %s and releases its mapping when stopped during a read", async format => {
  const pixels = new ArrayBuffer(16);
  const host = Object.assign(new EventTarget(), { releaseBuffer: vi.fn() });
  const written = vi.fn();
  const closed = vi.fn();
  class Source extends EventTarget {
    writable = new WritableStream({ write: written });
    stop = vi.fn();
  }
  vi.stubGlobal("window", { chrome: { webview: host }, MediaStreamTrackGenerator: Source });
  vi.stubGlobal("VideoFrame", class {
    close = closed;
    constructor(data: ArrayBuffer | Uint8Array, init: VideoFrameBufferInit) {
      if (format === "nv12") {
        expect(data).toBeInstanceOf(Uint8Array);
        expect((data as Uint8Array).buffer).toBe(pixels);
        expect(data.byteLength).toBe(6);
        expect(init.colorSpace?.fullRange).toBe(false);
      } else {
        expect(data).toBe(pixels);
        expect(init.colorSpace?.fullRange).toBe(true);
      }
    }
  });
  vi.stubGlobal("MediaStream", class {
    constructor(private tracks: Source[]) {}
    getVideoTracks() { return this.tracks; }
  });
  let first = true;
  let received!: (result: string | null) => void;
  let token: string | undefined;
  const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
    if (command === "monitor_stream_open") {
      expect(args?.id).toBe(17);
      token = String(args?.token);
      host.dispatchEvent(Object.assign(new Event("sharedbufferreceived"), {
        additionalData: { cirvoMonitor: token, width: 2, height: 2 }, getBuffer: () => pixels
      }));
    }
    if (command === "monitor_stream_read") {
      if (first) { first = false; return format; }
      return new Promise<string | null>(resolve => { received = resolve; });
    }
  });
  const capture = await openMonitorStream(invoke, "monitor:17", 60);
  expect(written).toHaveBeenCalledOnce();
  expect(closed).toHaveBeenCalledOnce();
  capture!.setQuality(30);
  received(null);
  await vi.waitFor(() => expect(invoke).toHaveBeenLastCalledWith("monitor_stream_read", { token, fps: 30 }));
  capture!.stop();
  received(format);
  await Promise.resolve();
  expect(invoke).toHaveBeenLastCalledWith("monitor_stream_close", { token });
  expect(host.releaseBuffer).toHaveBeenCalledExactlyOnceWith(pixels);
  expect(written).toHaveBeenCalledOnce();
});
