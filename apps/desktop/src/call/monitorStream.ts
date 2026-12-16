type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
interface SharedPixelsEvent extends Event {
  additionalData?: { cirvoMonitor?: string; width: number; height: number };
  getBuffer(): ArrayBuffer;
}
interface CaptureHost {
  addEventListener(type: "sharedbufferreceived", listener: (event: SharedPixelsEvent) => void): void;
  removeEventListener(type: "sharedbufferreceived", listener: (event: SharedPixelsEvent) => void): void;
  releaseBuffer(buffer: ArrayBuffer): void;
}
interface VideoSource extends MediaStreamTrack { writable: WritableStream<VideoFrame>; }

export interface MonitorStream {
  stream: MediaStream;
  stop(): void;
  setQuality(fps: number): void;
}

// DXGI or Graphics Capture writes to the read-only WebView mapping. VideoFrame takes
// a copy before we request another one. Neither pixels nor JPEG cross JSON IPC.
export async function openMonitorStream(invoke: Invoke, id: string, initialFps: number, pid?: number | null): Promise<MonitorStream | null> {
  const match = /^(monitor|window):(\d+)$/.exec(id);
  const singleWindow = match?.[1] === "window";
  if (singleWindow && (!pid || !Number.isInteger(pid) || pid <= 0)) return null;
  const runtime = window as unknown as {
    chrome?: { webview?: CaptureHost };
    MediaStreamTrackGenerator?: new (init: { kind: "video" }) => VideoSource;
  };
  const host = runtime.chrome?.webview;
  const Generator = runtime.MediaStreamTrackGenerator;
  if (!match || !host?.releaseBuffer || !Generator || typeof VideoFrame !== "function") return null;
  const token = crypto.randomUUID();
  let resolveMapping!: () => void;
  const mapped = new Promise<void>(resolve => { resolveMapping = resolve; });
  let buffer: ArrayBuffer | undefined;
  let width = 0, height = 0;
  let fps = initialFps;
  let stopped = false;
  const track = new Generator({ kind: "video" });
  const writer = track.writable.getWriter();
  const stream = new MediaStream([track]);
  const receive = (event: SharedPixelsEvent) => {
    const data = event.additionalData;
    if (data?.cirvoMonitor !== token || buffer) return;
    buffer = event.getBuffer();
    width = data.width;
    height = data.height;
    resolveMapping();
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    host.removeEventListener("sharedbufferreceived", receive);
    if (buffer) host.releaseBuffer(buffer);
    buffer = undefined;
    track.stop();
    void writer.close().catch(() => {});
    void invoke("monitor_stream_close", { token }).catch(() => {});
  };
  host.addEventListener("sharedbufferreceived", receive);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const source = { id: Number(match[2]), token };
    if (singleWindow) await invoke("window_stream_open", { ...source, pid });
    else await invoke("monitor_stream_open", source);
    await Promise.race([mapped, new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error("monitor buffer unavailable")), 3000);
    })]);
    if (!buffer || buffer.byteLength !== width * height * 4) throw new Error("invalid monitor buffer");
    let lastFormat: "nv12" | "bgrx" | undefined;
    let lastWrite = 0;
    const write = async (): Promise<boolean> => {
      const format = await invoke("monitor_stream_read", { token, fps });
      if (stopped || !buffer) return false;
      const now = performance.now();
      if (singleWindow && format != null) {
        const info = (format as { window?: { width: number; height: number; nv12: boolean } }).window;
        if (!info || !Number.isInteger(info.width) || !Number.isInteger(info.height) ||
            info.width <= 0 || info.height <= 0 || info.width * info.height * 4 > buffer.byteLength ||
            typeof info.nv12 !== "boolean" || (info.nv12 && (info.width % 2 !== 0 || info.height % 2 !== 0))) {
          throw new Error("invalid window frame");
        }
        width = info.width;
        height = info.height;
        lastFormat = info.nv12 ? "nv12" : "bgrx";
      } else if (format === "nv12" || format === "bgrx") lastFormat = format;
      // A late viewer may need a keyframe while the selected desktop is still.
      // The shared mapping retains its last image on a duplication timeout.
      else if (!lastFormat || now - lastWrite < 1000) return false;
      const nv12 = lastFormat === "nv12";
      const data = nv12 ? new Uint8Array(buffer, 0, width * height * 3 / 2)
        : singleWindow ? new Uint8Array(buffer, 0, width * height * 4) : buffer;
      const frame = new VideoFrame(data, {
        format: nv12 ? "NV12" : "BGRX", codedWidth: width, codedHeight: height,
        colorSpace: { primaries: "bt709", transfer: nv12 ? "bt709" : "iec61966-2-1",
          matrix: nv12 ? "bt709" : "rgb", fullRange: !nv12 },
        timestamp: Math.round(now * 1000)
      });
      try { await writer.write(frame); } finally { frame.close(); }
      lastWrite = now;
      return true;
    };
    // Report initialization failures to the picker before publishing the track.
    const deadline = performance.now() + 2500;
    while (!await write()) {
      if (performance.now() >= deadline) throw new Error("monitor produced no frame");
    }
    void (async () => {
      try { while (!stopped) await write(); }
      catch (err) {
        if (stopped) return;
        console.warn("[screen-capture] native capture stopped", err);
        stop();
        track.dispatchEvent(new Event("ended"));
      }
    })();
    return { stream, stop, setQuality(value) { fps = value; } };
  } catch (err) {
    stop();
    throw err;
  } finally {
    clearTimeout(timeout);
    host.removeEventListener("sharedbufferreceived", receive);
  }
}
