import { openMonitorStream } from "./monitorStream";


export interface ScreenSource {
  pid?: number | null;
  id: string;
  name: string;
  kind: "screen" | "window";
  width: number;
  height: number;
  thumbnail: string; // base64 JPEG, без префикса data:
}

// Лениво ищем @tauri-apps/api invoke. На web-сборке его нет.
let invokeFn: ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>) | null = null;
let invokeChecked = false;

async function getInvoke(): Promise<typeof invokeFn> {
  if (invokeChecked) return invokeFn;
  invokeChecked = true;
  if (typeof window === "undefined") return null;
  const w = window as unknown as { __TAURI_INTERNALS__?: unknown };
  if (!w.__TAURI_INTERNALS__) return null;
  try {
    const mod = await import("@tauri-apps/api/core");
    invokeFn = mod.invoke as typeof invokeFn;
    return invokeFn;
  } catch {
    return null;
  }
}

function canPublishCanvasFrames(): boolean {
  return typeof HTMLCanvasElement !== "undefined" &&
    typeof HTMLCanvasElement.prototype.captureStream === "function" &&
    typeof CanvasCaptureMediaStreamTrack !== "undefined" &&
    typeof CanvasCaptureMediaStreamTrack.prototype.requestFrame === "function";
}

export async function isAvailable(): Promise<boolean> {
  return !!(await getInvoke()) && canPublishCanvasFrames();
}

export async function listSources(): Promise<ScreenSource[]> {
  const invoke = await getInvoke();
  if (!invoke) throw new Error("Tauri not available");
  const sources = (await invoke("screen_list_sources")) as ScreenSource[];
  return sources;
}

// Активная сессия захвата. Используется для остановки polling-loop'а и
// closing'а MediaStream'а из toggleScreenShare.
interface ActiveCapture {
  stream: MediaStream;
  stop: () => void;
  setQuality: (fps: number, quality: number) => void;
}

let active: ActiveCapture | null = null;

export function isCapturing(): boolean {
  return active !== null;
}

export async function startCapture(sourceId: string, fps = 15, quality = 65, size?: Pick<ScreenSource, "width" | "height" | "pid">): Promise<MediaStream> {
  if (active) {
    stopCapture();
  }
  const invoke = await getInvoke();
  if (!invoke || !canPublishCanvasFrames()) {
    throw new Error("screen capture not available in this runtime");
  }
  const windowPid = sourceId.startsWith("window:") ? size?.pid : undefined;
  if (sourceId.startsWith("monitor:") || windowPid) {
    try {
      const monitor = await openMonitorStream(invoke, sourceId, fps, windowPid);
      if (monitor) {
        active = monitor;
        const track = monitor.stream.getVideoTracks()[0];
        track.addEventListener("ended", () => { if (active === monitor) active = null; }, { once: true });
        return monitor.stream;
      }
    } catch (err) {
      // The compatibility path must keep the original window and owner.
      console.warn("[screen-capture] shared capture unavailable", err);
    }
  }

  const canvas = document.createElement("canvas");
  if (size) {
    canvas.width = size.width;
    canvas.height = size.height;
  }
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("screen capture canvas unavailable");
  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;

  let stopped = false;
  let presenting = false;
  let latest: ArrayBuffer | undefined;
  let useImageDecoder = typeof ImageDecoder === "function";

  // WebCodecs декодирует JPEG непосредственно в VideoFrame. Пока декодер
  // работает, следующий запрос IPC обновляет единственный ожидающий кадр.
  const present = async (jpeg: ArrayBuffer): Promise<void> => {
    let decoded: VideoFrame | ImageBitmap | undefined;
    if (useImageDecoder) {
      let decoder: ImageDecoder | undefined;
      try {
        decoder = new ImageDecoder({ data: jpeg, type: "image/jpeg" });
        decoded = (await decoder.decode()).image;
      } catch {
        useImageDecoder = false;
      } finally {
        decoder?.close();
      }
    }
    decoded ??= await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" }));
    try {
      if (stopped) return;
      const width = "displayWidth" in decoded ? decoded.displayWidth : decoded.width;
      const height = "displayHeight" in decoded ? decoded.displayHeight : decoded.height;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      context.drawImage(decoded, 0, 0);
      track.requestFrame();
    } finally {
      decoded.close();
    }
  };

  const fail = (err: unknown): void => {
    // Окно закрыли / монитор отключили → останавливаем capture, чтобы
    // не спамить ошибками. Caller увидит, что stream завершился.
    console.warn("[screen-capture] frame error", err);
    stopped = true;
    track.stop();
    if (active?.stream === stream) {
      active = null;
      void invoke("screen_capture_stop_all").catch(() => {});
    }
    track.dispatchEvent(new Event("ended"));
  };

  // Rust сам выдерживает FPS и отдаёт новый кадр, как только он готов
  // (пустой ответ = «кадра пока нет», просто спрашиваем снова), поэтому
  // таймеров на стороне JS нет: они только добавляли бы задержку.
  const loop = async (): Promise<void> => {
    while (!stopped) {
      let buf: ArrayBuffer;
      try {
        buf = (await invoke("screen_capture_frame", { id: sourceId, quality, fps, ...(windowPid ? { pid: windowPid } : {}) })) as ArrayBuffer;
      } catch (err) {
        if (!stopped) fail(err);
        return;
      }
      if (stopped) return;
      if (!(buf instanceof ArrayBuffer) || buf.byteLength === 0) continue;
      latest = buf;
      if (presenting) continue;
      presenting = true;
      void (async () => {
        try {
          while (latest && !stopped) {
            const next = latest;
            latest = undefined;
            await present(next);
          }
        } catch (err) {
          if (!stopped) fail(err);
        } finally {
          presenting = false;
        }
      })();
    }
  };

  void loop();

  const stop = (): void => {
    stopped = true;
    track.stop();
    if (active && active.stream === stream) active = null;
    // Capture-поток в Rust иначе жил бы ещё 5 с простоя.
    void invoke("screen_capture_stop_all").catch(() => { /* не критично */ });
  };

  // MediaStreamTrack.stop() does not fire "ended". The owner disposes the
  // capture explicitly, including on hangup and when a picker resolves late.
  active = { stream, stop, setQuality(nextFps, nextQuality) {
    fps = nextFps;
    quality = nextQuality;
  } };
  return stream;
}

export function updateNativeCapture(track: MediaStreamTrack, fps: number, quality: number): boolean {
  if (!active?.stream.getVideoTracks().includes(track)) return false;
  active.setQuality(fps, quality);
  return true;
}

export function stopCapture(track?: MediaStreamTrack): void {
  if (!active || (track && !active.stream.getVideoTracks().includes(track))) return;
  active.stop();
  active = null;
}
