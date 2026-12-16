//! A monitor uses Desktop Duplication, a single window uses Graphics Capture. The
//! WebView maps one read-only pixel buffer. A read completes after the copy,
//! and the next read is requested only after VideoFrame has copied the pixels.
use std::{
    ptr::NonNull,
    sync::{mpsc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tokio::sync::oneshot;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment12, ICoreWebView2_17, ICoreWebView2_2,
    COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
};
use windows::Win32::{
    Foundation::HANDLE,
    System::Memory::{MapViewOfFile, UnmapViewOfFile, FILE_MAP_WRITE, MEMORY_MAPPED_VIEW_ADDRESS},
};
use windows_capture::{
    d3d11::StagingTexture,
    dxgi_duplication_api::{DxgiDuplicationApi, DxgiDuplicationFormat, Error as CaptureError},
    monitor::Monitor,
};
use windows_core::{Interface, HSTRING};
#[path = "screen_capture/nv12.rs"]
mod nv12;
#[path = "screen_capture/window_stream.rs"]
mod window_stream;

#[derive(serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PixelFormat {
    Bgrx,
    Nv12,
    Window { width: u32, height: u32, nv12: bool },
}

struct MappedPixels {
    address: NonNull<u8>,
    len: usize,
}

// This mapping moves once from the UI thread to one capture worker. Only
// that worker writes. Unmapping the native view does not unmap the JS view.
unsafe impl Send for MappedPixels {}

impl Drop for MappedPixels {
    fn drop(&mut self) {
        unsafe {
            let _ = UnmapViewOfFile(MEMORY_MAPPED_VIEW_ADDRESS {
                Value: self.address.as_ptr().cast(),
            });
        }
    }
}

struct Read {
    token: String,
    fps: u32,
    result: oneshot::Sender<Result<Option<PixelFormat>, String>>,
}

struct Session {
    token: String,
    reads: mpsc::SyncSender<Read>,
}

fn current() -> &'static Mutex<Option<Session>> {
    static SESSION: OnceLock<Mutex<Option<Session>>> = OnceLock::new();
    SESSION.get_or_init(|| Mutex::new(None))
}

#[tauri::command]
pub async fn monitor_stream_open(
    window: tauri::WebviewWindow,
    id: u32,
    token: String,
) -> Result<(), String> {
    let (width, height) = {
        let display = xcap::Monitor::all()
            .map_err(|e| e.to_string())?
            .into_iter()
            .find(|m| m.id() == id)
            .ok_or("monitor unavailable")?;
        (display.width(), display.height())
    };
    let pixels = map_pixels(&window, &token, width, height).await?;
    let (reads, requests) = mpsc::sync_channel(1);
    let (started, ready) = oneshot::channel();
    std::thread::Builder::new()
        .name("cirvo-monitor".into())
        .spawn(move || {
            let monitor = Monitor::from_raw_hmonitor(id as usize as *mut _);
            let capture =
                match DxgiDuplicationApi::new_options(monitor, &[DxgiDuplicationFormat::Bgra8]) {
                    Ok(capture) => capture,
                    Err(e) => {
                        let _ = started.send(Err(e.to_string()));
                        return;
                    }
                };
            if started.send(Ok(())).is_err() {
                return;
            }
            capture_frames(monitor, capture, requests, pixels, width, height);
        })
        .map_err(|e| e.to_string())?;
    ready.await.map_err(|_| "capture worker stopped")??;
    *current().lock().map_err(|_| "capture unavailable")? = Some(Session { token, reads });
    Ok(())
}

#[tauri::command]
pub async fn window_stream_open(
    window: tauri::WebviewWindow,
    id: u32,
    pid: u32,
    token: String,
) -> Result<(), String> {
    let selected = window_stream::SelectedWindow::new(id, pid)?;
    let (width, height) = selected.capacity()?;
    let pixels = map_pixels(&window, &token, width, height).await?;
    let (reads, requests) = mpsc::sync_channel(1);
    let (started, ready) = oneshot::channel();
    std::thread::Builder::new()
        .name("cirvo-window".into())
        .spawn(move || window_stream::run(selected, pixels, requests, started))
        .map_err(|e| e.to_string())?;
    ready.await.map_err(|_| "window capture worker stopped")??;
    *current().lock().map_err(|_| "capture unavailable")? = Some(Session { token, reads });
    Ok(())
}

async fn map_pixels(
    window: &tauri::WebviewWindow,
    token: &str,
    width: u32,
    height: u32,
) -> Result<MappedPixels, String> {
    if window.label() != "main"
        || token.len() != 36
        || !token.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
    {
        return Err("invalid capture session".into());
    }
    let len = (width as usize)
        .checked_mul(height as usize)
        .and_then(|v| v.checked_mul(4))
        .filter(|v| *v > 0 && *v <= 256 * 1024 * 1024)
        .ok_or("unsupported monitor dimensions")?;
    let meta =
        serde_json::json!({"cirvoMonitor": token, "width": width, "height": height}).to_string();
    let (sender, receiver) = oneshot::channel();
    window
        .with_webview(move |platform| {
            let map = (|| -> Result<MappedPixels, String> {
                // Access WebView2 COM interfaces on the UI thread. Map an independent
                // view so the worker never retains an apartment-bound interface.
                unsafe {
                    let core = platform
                        .controller()
                        .CoreWebView2()
                        .map_err(|e| e.to_string())?;
                    let env: ICoreWebView2Environment12 = core
                        .cast::<ICoreWebView2_2>()
                        .and_then(|v| v.Environment())
                        .and_then(|e| e.cast())
                        .map_err(|e| e.to_string())?;
                    let buffer = env
                        .CreateSharedBuffer(len as u64)
                        .map_err(|e| e.to_string())?;
                    let mut handle = HANDLE::default();
                    buffer
                        .FileMappingHandle(&mut handle)
                        .map_err(|e| e.to_string())?;
                    let view = MapViewOfFile(handle, FILE_MAP_WRITE, 0, 0, len);
                    let address =
                        NonNull::new(view.Value.cast()).ok_or("could not map capture buffer")?;
                    let map = MappedPixels { address, len };
                    core.cast::<ICoreWebView2_17>()
                        .and_then(|v| {
                            v.PostSharedBufferToScript(
                                &buffer,
                                COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                                &HSTRING::from(meta),
                            )
                        })
                        .map_err(|e| e.to_string())?;
                    Ok(map)
                }
            })();
            let _ = sender.send(map);
        })
        .map_err(|e| e.to_string())?;
    receiver.await.map_err(|_| "webview closed")?
}

// A mode switch can invalidate DXGI duplication. Reopen only the selected
// output. Count consecutive attempts until a real frame has been copied.
const RETRY_MS: [u64; 7] = [100, 150, 250, 400, 600, 800, 1000];

fn recover_output<T>(
    attempts: &mut usize,
    mut wait: impl FnMut(Duration) -> bool,
    mut open: impl FnMut() -> Option<T>,
) -> Option<T> {
    while let Some(&delay) = RETRY_MS.get(*attempts) {
        *attempts += 1;
        if !wait(Duration::from_millis(delay)) {
            return None;
        }
        if let Some(output) = open() {
            return Some(output);
        }
    }
    None
}

fn capture_frames(
    monitor: Monitor,
    capture: DxgiDuplicationApi,
    reads: mpsc::Receiver<Read>,
    pixels: MappedPixels,
    width: u32,
    height: u32,
) {
    let original_name = monitor.device_name().ok();
    let mut capture = Some(capture);
    let mut attempts = 0;
    let mut staging = None;
    let mut converter = None;
    let mut attempt_nv12 = width % 2 == 0 && height % 2 == 0;
    let mut next = Instant::now();
    while let Ok(request) = reads.recv_timeout(Duration::from_secs(5)) {
        let interval = Duration::from_secs_f64(1.0 / f64::from(request.fps.clamp(1, 60)));
        if let Some(wait) = next.checked_duration_since(Instant::now()) {
            std::thread::sleep(wait);
        }
        let mut invalidated = false;
        let result = (|| -> Result<Option<PixelFormat>, String> {
            if capture.is_none() {
                let expected = original_name
                    .as_ref()
                    .ok_or("monitor identity unavailable")?;
                capture = recover_output(
                    &mut attempts,
                    |delay| {
                        std::thread::sleep(delay);
                        !request.result.is_closed()
                            && current().lock().is_ok_and(|session| {
                                session.as_ref().is_some_and(|s| s.token == request.token)
                            })
                    },
                    || {
                        if monitor.device_name().ok().as_ref() != Some(expected) {
                            return None;
                        }
                        DxgiDuplicationApi::new_options(monitor, &[DxgiDuplicationFormat::Bgra8])
                            .ok()
                    },
                );
            }
            let api = capture
                .as_mut()
                .ok_or("monitor capture could not recover")?;
            let mut frame = match api.acquire_next_frame(80) {
                Ok(f) => f,
                Err(CaptureError::Timeout) => return Ok(None),
                Err(CaptureError::AccessLost) => {
                    invalidated = true;
                    return Ok(None);
                }
                Err(e) => return Err(e.to_string()),
            };
            use windows::Win32::Graphics::Dxgi::Common::{
                DXGI_MODE_ROTATION_IDENTITY, DXGI_MODE_ROTATION_UNSPECIFIED,
            };
            let rotation = unsafe { frame.duplication().GetDesc() }.Rotation;
            if !matches!(
                rotation,
                DXGI_MODE_ROTATION_IDENTITY | DXGI_MODE_ROTATION_UNSPECIFIED
            ) {
                return Err("display rotation requires compatibility capture".into());
            }
            if (frame.width(), frame.height()) != (width, height) {
                // A temporary resolution change must not write past the mapping.
                invalidated = true;
                return Ok(None);
            }
            let dest =
                unsafe { std::slice::from_raw_parts_mut(pixels.address.as_ptr(), pixels.len) };
            if attempt_nv12 {
                attempt_nv12 = false;
                converter =
                    nv12::Converter::new(frame.device(), frame.device_context(), width, height)
                        .ok();
            }
            if let Some(active) = &converter {
                if active
                    .copy(frame.device_context(), frame.texture(), dest)
                    .is_ok()
                {
                    return Ok(Some(PixelFormat::Nv12));
                }
                converter = None;
            }
            if staging.is_none() {
                staging = Some(
                    StagingTexture::new(frame.device(), width, height, frame.texture_desc().Format)
                        .map_err(|e| e.to_string())?,
                );
            }
            let mut buffer = frame
                .buffer_with(staging.as_mut().unwrap())
                .map_err(|e| e.to_string())?;
            let stride = buffer.row_pitch() as usize;
            let source = buffer.as_raw_buffer();
            let row = width as usize * 4;
            if stride < row || source.len() < stride * height as usize {
                return Err("unexpected capture stride".into());
            }
            if stride == row {
                dest.copy_from_slice(&source[..dest.len()]);
            } else {
                for (src, dst) in source.chunks_exact(stride).zip(dest.chunks_exact_mut(row)) {
                    dst.copy_from_slice(&src[..row]);
                }
            }
            Ok(Some(PixelFormat::Bgrx))
        })();
        if invalidated {
            converter = None;
            staging = None;
            capture = None;
            attempt_nv12 = width % 2 == 0 && height % 2 == 0;
        } else if matches!(result, Ok(Some(_))) {
            attempts = 0;
        }
        let failed = result.is_err();
        if request.result.send(result).is_err() || failed {
            break;
        }
        next = (next + interval).max(Instant::now());
    }
}

#[tauri::command]
pub async fn monitor_stream_read(token: String, fps: u32) -> Result<Option<PixelFormat>, String> {
    let (result, ready) = oneshot::channel();
    {
        let session = current().lock().map_err(|_| "capture unavailable")?;
        session
            .as_ref()
            .filter(|s| s.token == token)
            .ok_or("capture closed")?
            .reads
            .try_send(Read { token, fps, result })
            .map_err(|_| "capture worker unavailable")?;
    }
    ready.await.map_err(|_| "capture worker closed")?
}

#[tauri::command]
pub fn monitor_stream_close(token: String) {
    if let Ok(mut session) = current().lock() {
        if session.as_ref().is_some_and(|s| s.token == token) {
            session.take();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_survives_temporary_loss_but_stops_after_repeated_invalidations() {
        let mut attempts = 0;
        let mut opens = 0;
        let output = recover_output(
            &mut attempts,
            |_| true,
            || {
                opens += 1;
                (opens == 3).then_some(17)
            },
        );
        assert_eq!(output, Some(17));
        assert_eq!(attempts, 3);
        assert_eq!(recover_output(&mut attempts, |_| true, || None::<u8>), None);
        assert_eq!(attempts, RETRY_MS.len());
        assert_eq!(recover_output(&mut attempts, |_| true, || Some(17)), None);
    }

    #[test]
    fn closed_session_does_not_open_an_output() {
        let mut attempts = 0;
        let out: Option<u8> = recover_output(&mut attempts, |_| false, || panic!("cancelled"));
        assert!(out.is_none());
    }
}
