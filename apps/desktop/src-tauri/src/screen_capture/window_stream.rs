//! Window-only Graphics Capture. PrintWindow can successfully return a stale
//! application surface while a game is presenting through its swap chain.
use super::{mpsc, nv12, oneshot, Duration, Instant, MappedPixels, Mutex, PixelFormat, Read};
use std::sync::{Arc, Condvar};
use windows::{
    Graphics::Capture::{GraphicsCaptureAccess, GraphicsCaptureAccessKind},
    Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus,
};
use windows_capture::{
    capture::{Context, GraphicsCaptureApiHandler},
    frame::Frame,
    graphics_capture_api::{GraphicsCaptureApi, InternalCaptureControl},
    settings::{
        ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
        MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
    },
    window::Window,
};
use windows_sys::Win32::UI::WindowsAndMessaging::IsIconic;

#[derive(Clone, Copy)]
pub(super) struct SelectedWindow {
    id: u32,
    pid: u32,
}

impl SelectedWindow {
    pub(super) fn new(id: u32, pid: u32) -> Result<Self, String> {
        let selection = Self { id, pid };
        selection.check()?;
        Ok(selection)
    }

    fn check(&self) -> Result<(), String> {
        if self.id == 0
            || self.pid == 0
            || crate::screen_audio::window_pid(self.id) != Some(self.pid)
        {
            return Err("selected window closed".into());
        }
        Ok(())
    }

    fn window(&self) -> Window {
        Window::from_raw_hwnd(self.id as usize as _)
    }

    fn minimized(&self) -> bool {
        // IsIconic only queries the HWND validated by check().
        unsafe { IsIconic(self.id as usize as _) != 0 }
    }

    // Reserve room once for borderless/fullscreen transitions. Only the
    // current frame's extent is passed to the encoder, including on resize.
    pub(super) fn capacity(&self) -> Result<(u32, u32), String> {
        let window = self.window();
        let rect = window.rect().map_err(|e| e.to_string())?;
        let w = (rect.right - rect.left).max(0) as u32;
        let h = (rect.bottom - rect.top).max(0) as u32;
        if u64::from(w) * u64::from(h) > 3840 * 2160 {
            Ok((w, h))
        } else {
            Ok((3840, 2160))
        }
    }
}

// One outstanding request. In Reading the WebView can safely construct a
// VideoFrame, even after a timeout where it may re-use the previous frame.
enum Phase {
    Requested,
    Ready(PixelFormat),
    Reading,
    Closed,
}

struct Gate {
    state: Mutex<Phase>,
    changed: Condvar,
}

impl Gate {
    fn new() -> Self {
        Self {
            state: Mutex::new(Phase::Requested),
            changed: Condvar::new(),
        }
    }

    fn read(&self, wait: Duration) -> Result<Option<PixelFormat>, String> {
        let mut state = self.state.lock().map_err(|_| "window frame unavailable")?;
        if matches!(*state, Phase::Reading) {
            *state = Phase::Requested;
        }
        let (mut state, _) = self
            .changed
            .wait_timeout_while(state, wait, |s| matches!(*s, Phase::Requested))
            .map_err(|_| "window frame unavailable")?;
        match std::mem::replace(&mut *state, Phase::Reading) {
            Phase::Ready(meta) => Ok(Some(meta)),
            Phase::Closed => {
                *state = Phase::Closed;
                Err("selected window closed".into())
            }
            _ => Ok(None),
        }
    }
}

struct Handler {
    gate: Arc<Gate>,
    selected: SelectedWindow,
    pixels: Arc<Mutex<MappedPixels>>,
    extent: (u32, u32),
    converter: Option<nv12::Converter>,
}

fn frame_bytes(width: u32, height: u32, capacity: usize) -> Result<usize, &'static str> {
    (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(4))
        .filter(|&n| n != 0 && n <= capacity)
        .ok_or("window dimensions outside shared buffer")
}

impl Handler {
    fn copy(&mut self, frame: &mut Frame) -> Result<PixelFormat, &'static str> {
        let (width, height) = (frame.width(), frame.height());
        let pixels = self
            .pixels
            .lock()
            .map_err(|_| "window buffer unavailable")?;
        let len = frame_bytes(width, height, pixels.len)?;
        // SAFETY: the mapping is locked, the gate stays in Requested through
        // this write, and len is bounds-checked against the mapped view.
        let dest = unsafe { std::slice::from_raw_parts_mut(pixels.address.as_ptr(), len) };
        if self.extent != (width, height) {
            self.extent = (width, height);
            self.converter = if width % 2 == 0 && height % 2 == 0 {
                nv12::Converter::new(frame.device(), frame.device_context(), width, height).ok()
            } else {
                None
            };
        }
        if let Some(converter) = &self.converter {
            if converter
                .copy(frame.device_context(), frame.as_raw_texture(), dest)
                .is_ok()
            {
                return Ok(PixelFormat::Window {
                    width,
                    height,
                    nv12: true,
                });
            }
            self.converter = None;
        }
        let mut buffer = frame.buffer().map_err(|_| "window frame unavailable")?;
        let stride = buffer.row_pitch() as usize;
        let row = width as usize * 4;
        let src = buffer.as_raw_buffer();
        if stride < row || src.len() / stride < height as usize {
            return Err("unexpected window stride");
        }
        if row == stride {
            dest.copy_from_slice(&src[..len]);
        } else {
            for (s, d) in src.chunks_exact(stride).zip(dest.chunks_exact_mut(row)) {
                d.copy_from_slice(&s[..row]);
            }
        }
        Ok(PixelFormat::Window {
            width,
            height,
            nv12: false,
        })
    }
}

impl GraphicsCaptureApiHandler for Handler {
    type Flags = Self;
    type Error = &'static str;

    fn new(ctx: Context<Self::Flags>) -> Result<Self, Self::Error> {
        Ok(ctx.flags)
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        _: InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        let gate = self.gate.clone();
        let mut state = gate.state.lock().map_err(|_| "window capture closed")?;
        if !matches!(*state, Phase::Requested) {
            return Ok(());
        }
        if self.selected.check().is_err() {
            *state = Phase::Closed;
            gate.changed.notify_one();
            return Err("window changed");
        }
        // During Alt+Tab Windows can briefly provide a blank surface at
        // the old dimensions. Retain the last frame until the same HWND returns.
        if self.selected.minimized() || frame.width() == 0 || frame.height() == 0 {
            return Ok(());
        }
        match self.copy(frame) {
            Ok(format) => *state = Phase::Ready(format),
            Err(error) => {
                *state = Phase::Closed;
                gate.changed.notify_one();
                return Err(error);
            }
        }
        gate.changed.notify_one();
        Ok(())
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        if let Ok(mut state) = self.gate.state.lock() {
            *state = Phase::Closed;
            self.gate.changed.notify_one();
        }
        Ok(())
    }
}

// Called only for a window explicitly chosen in Cirvo, on the capture worker.
// Windows owns consent. Older systems and denied access keep the OS default.
fn border_access() -> Option<AppCapabilityAccessStatus> {
    if !GraphicsCaptureApi::is_border_settings_supported().ok()? {
        return None;
    }
    GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless)
        .ok()?
        .join()
        .ok()
}

fn start_with_border_fallback<T, E>(
    access: Option<AppCapabilityAccessStatus>,
    mut start: impl FnMut(DrawBorderSettings) -> Result<T, E>,
) -> Result<T, E> {
    if access == Some(AppCapabilityAccessStatus::Allowed) {
        if let Ok(capture) = start(DrawBorderSettings::WithoutBorder) {
            return Ok(capture);
        }
    }
    start(DrawBorderSettings::Default)
}

pub(super) fn run(
    selected: SelectedWindow,
    pixels: MappedPixels,
    reads: mpsc::Receiver<Read>,
    started: oneshot::Sender<Result<(), String>>,
) {
    // A failed start consumes its handler. Keep the one WebView mapping alive
    // across attempts, but never reuse a closed gate or switch capture targets.
    let pixels = Arc::new(Mutex::new(pixels));
    let result = start_with_border_fallback(border_access(), |border| {
        selected.check()?;
        let gate = Arc::new(Gate::new());
        let handler = Handler {
            gate: gate.clone(),
            selected,
            pixels: pixels.clone(),
            extent: (0, 0),
            converter: None,
        };
        let settings = Settings::new(
            selected.window(),
            CursorCaptureSettings::Default,
            border,
            SecondaryWindowSettings::Default,
            MinimumUpdateIntervalSettings::Default,
            DirtyRegionSettings::Default,
            ColorFormat::Bgra8,
            handler,
        );
        let capture = Handler::start_free_threaded(settings)
            .map_err(|_| "Windows Graphics Capture unavailable".to_string())?;
        #[cfg(test)]
        eprintln!("window capture started with {border:?}");
        Ok((capture, gate))
    });
    let (capture, gate) = match result {
        Ok(pair) => pair,
        Err(error) => {
            let _ = started.send(Err(error));
            return;
        }
    };
    if started.send(Ok(())).is_ok() {
        let mut next = Instant::now();
        let mut restoring = false;
        while let Ok(request) = reads.recv_timeout(Duration::from_secs(5)) {
            let interval = Duration::from_secs_f64(1.0 / f64::from(request.fps.clamp(1, 60)));
            if let Some(wait) = next.checked_duration_since(Instant::now()) {
                std::thread::sleep(wait);
            }
            let frame = if capture.is_finished() || selected.check().is_err() {
                Err("selected window closed".into())
            } else if selected.minimized() {
                // Keep the mapping idle. The compositor may recreate an
                // empty surface just before the application repaints.
                restoring = true;
                let last = gate.read(Duration::ZERO);
                std::thread::sleep(Duration::from_millis(80));
                last
            } else {
                if restoring {
                    std::thread::sleep(Duration::from_millis(34));
                    restoring = false;
                }
                gate.read(Duration::from_millis(150))
            };
            let failed = frame.is_err();
            if request.result.send(frame).is_err() || failed {
                break;
            }
            next = (next + interval).max(Instant::now());
        }
    }
    let _ = capture.stop();
}

#[cfg(test)]
#[path = "window_capture_smoke.rs"]
mod capture_smoke;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn borderless_capture_needs_windows_consent() {
        use AppCapabilityAccessStatus as Access;
        for access in [
            None,
            Some(Access::DeniedBySystem),
            Some(Access::NotDeclaredByApp),
            Some(Access::DeniedByUser),
            Some(Access::UserPromptRequired),
        ] {
            let mut attempts = Vec::new();
            let result = start_with_border_fallback(access, |border| {
                attempts.push(border);
                Err::<(), _>("unavailable")
            });
            assert_eq!(attempts, [DrawBorderSettings::Default]);
            assert_eq!(result, Err("unavailable"));
        }
        let mode = start_with_border_fallback(Some(Access::Allowed), Ok::<_, ()>);
        assert_eq!(mode, Ok(DrawBorderSettings::WithoutBorder));
    }

    #[test]
    fn failed_borderless_start_retries_once_with_windows_defaults() {
        let mut attempts = Vec::new();
        let result =
            start_with_border_fallback(Some(AppCapabilityAccessStatus::Allowed), |border| {
                attempts.push(border);
                match border {
                    DrawBorderSettings::Default => Ok(()),
                    _ => Err("border setting unsupported"),
                }
            });
        assert_eq!(result, Ok(()));
        assert_eq!(
            attempts,
            [
                DrawBorderSettings::WithoutBorder,
                DrawBorderSettings::Default
            ]
        );
    }

    #[test]
    fn bounded_windows_allow_resolution_changes() {
        assert_eq!(
            frame_bytes(2560, 1440, 3840 * 2160 * 4),
            Ok(2560 * 1440 * 4)
        );
        assert!(frame_bytes(0, 480, 100).is_err());
        assert!(frame_bytes(u32::MAX, u32::MAX, usize::MAX).is_err());
        assert!(frame_bytes(3841, 2160, 3840 * 2160 * 4).is_err());
    }

    #[test]
    fn window_timeout_blocks_writes_until_next_read_and_closed_is_final() {
        let gate = Gate::new();
        assert!(gate.read(Duration::ZERO).unwrap().is_none());
        assert!(matches!(*gate.state.lock().unwrap(), Phase::Reading));
        *gate.state.lock().unwrap() = Phase::Ready(PixelFormat::Window {
            width: 1280,
            height: 720,
            nv12: true,
        });
        assert!(matches!(
            gate.read(Duration::ZERO),
            Ok(Some(PixelFormat::Window {
                width: 1280,
                height: 720,
                nv12: true
            }))
        ));
        *gate.state.lock().unwrap() = Phase::Closed;
        assert!(gate.read(Duration::ZERO).is_err());
        assert!(gate.read(Duration::ZERO).is_err());
    }
}
