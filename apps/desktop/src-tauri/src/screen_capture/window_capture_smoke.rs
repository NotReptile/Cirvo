// Creates only a synthetic, non-activating window owned by this test process.

use super::*;
use std::{
    ptr::{null_mut, NonNull},
    thread,
};
use windows::Win32::{
    Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
    System::Memory::{CreateFileMappingW, MapViewOfFile, FILE_MAP_WRITE, PAGE_READWRITE},
};
use windows_sys::Win32::{Graphics::Gdi::*, UI::WindowsAndMessaging::*};

#[test]
#[ignore = "requires an interactive Windows session with graphics capture"]
fn native_window_ownership_resize_and_frames() {
    let (sender, sizes) = mpsc::channel::<i32>();
    let (tx, rx) = mpsc::channel();
    let drawing = thread::spawn(move || unsafe {
        let class: Vec<_> = "STATIC\0".encode_utf16().collect();
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            class.as_ptr(),
            std::ptr::null(),
            WS_POPUP,
            10,
            10,
            320,
            180,
            null_mut(),
            null_mut(),
            null_mut(),
            null_mut(),
        );
        assert!(!hwnd.is_null());
        // DWM may not update a fully offscreen surface. Keep it below normal windows.
        SetWindowPos(
            hwnd,
            HWND_BOTTOM,
            0,
            0,
            0,
            0,
            SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOMOVE | SWP_NOSIZE,
        );
        tx.send(hwnd as usize as u32).unwrap();
        let mut msg = std::mem::zeroed();
        let mut white = false;
        loop {
            while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            match sizes.try_recv() {
                Ok(0) | Err(mpsc::TryRecvError::Disconnected) => break,
                Ok(w) => {
                    SetWindowPos(
                        hwnd,
                        null_mut(),
                        0,
                        0,
                        w,
                        w * 9 / 16,
                        SWP_NOMOVE | SWP_NOACTIVATE | SWP_NOZORDER,
                    );
                }
                _ => {}
            }
            let dc = GetDC(hwnd);
            PatBlt(
                dc,
                0,
                0,
                640,
                360,
                if white { WHITENESS } else { BLACKNESS },
            );
            GdiFlush();
            ReleaseDC(hwnd, dc);
            white = !white;
            thread::sleep(Duration::from_millis(64));
        }
        DestroyWindow(hwnd);
    });
    let id = rx.recv_timeout(Duration::from_secs(3)).unwrap();
    let selected = SelectedWindow::new(id, std::process::id()).unwrap();
    assert!(SelectedWindow::new(id, std::process::id() + 1).is_err());
    let len = 640 * 360 * 4;
    let (pixels, reader) = unsafe {
        let handle = CreateFileMappingW(
            INVALID_HANDLE_VALUE,
            None,
            PAGE_READWRITE,
            0,
            len as u32,
            None,
        )
        .unwrap();
        let map = MapViewOfFile(handle, FILE_MAP_WRITE, 0, 0, len);
        let view = MapViewOfFile(handle, FILE_MAP_WRITE, 0, 0, len);
        CloseHandle(handle).unwrap();
        (
            MappedPixels {
                address: NonNull::new(map.Value.cast()).unwrap(),
                len,
            },
            MappedPixels {
                address: NonNull::new(view.Value.cast()).unwrap(),
                len,
            },
        )
    };
    let address = reader.address;
    let (reads, requests) = mpsc::sync_channel(1);
    let (started, ready) = oneshot::channel();
    let worker = thread::spawn(move || run(selected, pixels, requests, started));
    ready.blocking_recv().unwrap().unwrap();
    for w in [320, 640] {
        sender.send(w).unwrap();
        let mut levels = [false; 2];
        let mut count = 0;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && !levels.iter().all(|x| *x) {
            let (result, ready) = oneshot::channel();
            reads
                .send(Read {
                    token: String::new(),
                    fps: 60,
                    result,
                })
                .unwrap();
            let Some(PixelFormat::Window {
                width,
                height,
                nv12,
            }) = ready.blocking_recv().unwrap().unwrap()
            else {
                continue;
            };
            if width != w as u32 || height != width * 9 / 16 {
                continue;
            }
            count += 1;
            // The worker is blocked in Reading until the next request.
            let value = unsafe {
                *address
                    .as_ptr()
                    .add((width * height / 2 + width / 2) as usize)
            };
            eprintln!("synthetic {width}x{height}, NV12={nv12}, sample={value}");
            levels[(value > 127) as usize] = true;
        }
        assert_eq!(
            levels,
            [true, true],
            "frame changes at {w} width, received {count} frames"
        );
    }
    sender.send(0).unwrap();
    drawing.join().unwrap();
    assert!(selected.check().is_err());
    drop(reads);
    worker.join().unwrap();
}
