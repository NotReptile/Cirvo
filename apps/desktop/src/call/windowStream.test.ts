import { afterEach, expect, it, vi } from "vitest";
import { openMonitorStream } from "./monitorStream";

afterEach(() => vi.unstubAllGlobals());

function windowFixture() {
  const pixels = new ArrayBuffer(16 * 16 * 4);
  const host = Object.assign(new EventTarget(), { releaseBuffer: vi.fn() });
  const frames: number[][] = [];
  class Source extends EventTarget {
    writable = new WritableStream();
    stop = vi.fn();
  }
  vi.stubGlobal("window", { chrome: { webview: host }, MediaStreamTrackGenerator: Source });
  vi.stubGlobal("VideoFrame", class {
    close = vi.fn();
    constructor(data: Uint8Array, init: VideoFrameBufferInit) {
      expect(data.buffer).toBe(pixels);
      frames.push([init.codedWidth, init.codedHeight, data.byteLength]);
    }
  });
  vi.stubGlobal("MediaStream", class {
    constructor(private tracks: Source[]) {}
    getVideoTracks() { return this.tracks; }
  });
  const meta = [
    { window: { width: 8, height: 6, nv12: true } },
    { window: { width: 9, height: 7, nv12: false } },
  ];
  let finish!: (data: unknown) => void;
  const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
    if (command === "window_stream_open") {
      host.dispatchEvent(Object.assign(new Event("sharedbufferreceived"), {
        additionalData: { cirvoMonitor: args?.token, width: 16, height: 16 }, getBuffer: () => pixels
      }));
    }
    if (command === "monitor_stream_read") {
      return meta.shift() ?? new Promise(resolve => { finish = resolve; });
    }
  });
  return { invoke, frames, host, meta, finish: (data: unknown) => finish(data) };
}

it("keeps the selected window and its owner while resizing and switching formats", async () => {
  const fixture = windowFixture();
  const capture = await openMonitorStream(fixture.invoke, "window:400", 60, 33);
  await vi.waitFor(() => expect(fixture.frames).toEqual([[8, 6, 72], [9, 7, 252]]));
  expect(fixture.invoke).toHaveBeenCalledWith("window_stream_open", { id: 400, pid: 33, token: expect.any(String) });
  expect(fixture.invoke.mock.calls.some(([cmd]) => cmd === "monitor_stream_open")).toBe(false);
  await vi.waitFor(() => expect(fixture.invoke).toHaveBeenCalledTimes(4));
  capture!.stop();
  fixture.finish(null);
  expect(fixture.host.releaseBuffer).toHaveBeenCalledOnce();
});

it("rejects stale metadata or oversized window frames without publishing another surface", async () => {
  const { invoke, frames, meta, host } = windowFixture();
  expect(await openMonitorStream(invoke, "window:400", 60, null)).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  meta[0].window.width = 2048;
  await expect(openMonitorStream(invoke, "window:400", 60, 33)).rejects.toThrow("invalid window frame");
  expect(frames).toEqual([]);
  expect(host.releaseBuffer).toHaveBeenCalledOnce();
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(["window_stream_open", "monitor_stream_read", "monitor_stream_close"]);
});
