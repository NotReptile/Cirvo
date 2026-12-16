use std::mem::size_of;
use std::ptr::{null_mut, NonNull};
use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::Graphics::Gdi::*;
use windows_sys::Win32::Storage::Xps::{PrintWindow, PW_CLIENTONLY};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetClientRect, GetWindowThreadProcessId, IsIconic, PW_RENDERFULLCONTENT,
};

enum Target {
    Window { hwnd: HWND, pid: u32 },
    Monitor(HMONITOR),
}

// The top-down DIB contains the client/monitor pixels in native BGRX order.
pub(super) struct Capture {
    target: Target,
    surface: Option<Surface>,
}

pub(super) struct Surface {
    dc: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
    pixels: NonNull<u8>,
    width: u16,
    height: u16,
}

// SAFETY: Each surface owns its private HDC and bitmap. It can move between
// the two scoped workers, never be used by both at once. The capture worker
// flushes GDI before handing it off and outlives the encoder (and its DC).
unsafe impl Send for Surface {}

impl Drop for Surface {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.previous);
            DeleteObject(self.bitmap);
            DeleteDC(self.dc);
        }
    }
}

impl Surface {
    pub(super) fn encode(&self, quality: u8) -> Vec<u8> {
        super::encode_pixels(
            self.pixels(),
            self.width,
            self.height,
            jpeg_encoder::ColorType::Bgra,
            quality,
        )
    }

    fn pixels(&self) -> &[u8] {
        // A 32bpp DIB has stride width*4 without padding. The bitmap owns
        // this allocation and lives for the full duration of the borrow.
        unsafe {
            std::slice::from_raw_parts(
                self.pixels.as_ptr(),
                usize::from(self.width) * usize::from(self.height) * 4,
            )
        }
    }

    fn new(width: u16, height: u16) -> Result<Self, String> {
        if u64::from(width) * u64::from(height) * 4 > isize::MAX as u64 {
            return Err("capture bitmap too large".into());
        }
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width.into(),
                biHeight: -i32::from(height),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..Default::default()
            },
            ..Default::default()
        };
        unsafe {
            let dc = CreateCompatibleDC(null_mut());
            if dc.is_null() {
                return Err("capture DC unavailable".into());
            }
            let mut bits = null_mut();
            let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            let pixels = NonNull::new(bits.cast());
            let previous = if bitmap.is_null() {
                null_mut()
            } else {
                SelectObject(dc, bitmap)
            };
            if let Some(pixels) = pixels {
                if !previous.is_null() && previous as isize != -1 {
                    return Ok(Self {
                        dc,
                        bitmap,
                        previous,
                        pixels,
                        width,
                        height,
                    });
                }
            }
            DeleteObject(bitmap);
            DeleteDC(dc);
        }
        Err("capture bitmap unavailable".into())
    }
}

pub(super) fn stream(source: super::Source, session: &super::Session) {
    let Ok(mut capture) = Capture::from_source(&source) else {
        return;
    };
    std::thread::scope(|scope| {
        // A rendezvous channel allows capture of the next frame while JPEG
        // is encoding. The two workers exchange exclusive ownership of the
        // surfaces without queuing stale frames or copying desktop pixels.
        let (send, receive) = std::sync::mpsc::sync_channel::<(Surface, u8)>(0);
        let (recycle, spare) = std::sync::mpsc::channel();
        scope.spawn(move || {
            for (surface, quality) in receive {
                let jpeg = surface.encode(quality);
                let _ = recycle.send(surface);
                super::publish_frame(session, jpeg);
            }
        });
        super::capture_at_requested_rate(session, |quality| {
            // A fullscreen switch can minimize a window for much longer than
            // the failure retry budget. Don't capture another window or publish
            // duplicate frames while waiting for this same process to return.
            if let Target::Window { hwnd, pid } = capture.target {
                if crate::screen_audio::window_pid(hwnd as usize as u32) != Some(pid) {
                    return Err("window closed".into());
                }
                if unsafe { IsIconic(hwnd) } != 0 {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                    return Ok(());
                }
            }
            if capture.surface.is_none() {
                capture.surface = spare.try_recv().ok();
            }
            capture.frame()?;
            let surface = capture.surface.take().ok_or("capture bitmap unavailable")?;
            send.send((surface, quality))
                .map_err(|_| "capture encoder stopped".to_string())
        });
        drop(send);
    });
}

impl Capture {
    pub fn from_source(source: &super::Source) -> Result<Self, String> {
        let target = match source {
            super::Source::Window(window) => {
                let hwnd = window.id() as usize as HWND;
                let mut pid = 0;
                unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
                if pid == 0 {
                    return Err("window closed".into());
                }
                Target::Window { hwnd, pid }
            }
            super::Source::Monitor(monitor) => Target::Monitor(monitor.id() as usize as HMONITOR),
        };
        Ok(Self {
            target,
            surface: None,
        })
    }

    pub fn frame(&mut self) -> Result<&Surface, String> {
        let mut rect = RECT::default();
        unsafe {
            match self.target {
                Target::Window { hwnd, pid } => {
                    let mut current = 0;
                    GetWindowThreadProcessId(hwnd, &mut current);
                    if current != pid || IsIconic(hwnd) != 0 || GetClientRect(hwnd, &mut rect) == 0
                    {
                        return Err("window unavailable".into());
                    }
                }
                Target::Monitor(handle) => {
                    let mut info = MONITORINFO {
                        cbSize: size_of::<MONITORINFO>() as u32,
                        ..Default::default()
                    };
                    if GetMonitorInfoW(handle, &mut info) == 0 {
                        return Err("monitor unavailable".into());
                    }
                    rect = info.rcMonitor;
                }
            }
        }
        let width = u16::try_from(rect.right - rect.left).map_err(|_| "invalid capture width")?;
        let height = u16::try_from(rect.bottom - rect.top).map_err(|_| "invalid capture height")?;
        if width == 0 || height == 0 {
            return Err("empty capture source".into());
        }
        if self.surface.as_ref().map(|s| (s.width, s.height)) != Some((width, height)) {
            self.surface = Some(Surface::new(width, height)?);
        }
        let surface = self.surface.as_ref().unwrap();
        unsafe {
            let copied = match self.target {
                Target::Window { hwnd, .. } => {
                    PrintWindow(hwnd, surface.dc, PW_CLIENTONLY | PW_RENDERFULLCONTENT) != 0
                        || PrintWindow(hwnd, surface.dc, PW_CLIENTONLY) != 0
                }
                Target::Monitor(_) => {
                    let desktop = GetDC(null_mut());
                    if desktop.is_null() {
                        return Err("display DC unavailable".into());
                    }
                    let ok = BitBlt(
                        surface.dc,
                        0,
                        0,
                        width.into(),
                        height.into(),
                        desktop,
                        rect.left,
                        rect.top,
                        SRCCOPY,
                    );
                    ReleaseDC(null_mut(), desktop);
                    ok != 0
                }
            };
            if !copied || GdiFlush() == 0 {
                return Err("source did not supply a frame".into());
            }
            Ok(surface)
        }
    }
}
