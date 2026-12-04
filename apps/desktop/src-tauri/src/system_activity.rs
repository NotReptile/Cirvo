use std::mem::size_of;

use windows_sys::Win32::System::SystemInformation::GetTickCount;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

fn elapsed_ms(now: u32, last_input: u32) -> u32 {
    now.wrapping_sub(last_input)
}

/// Return an idle duration for the Windows session running this client.
#[tauri::command]
pub fn system_idle_ms() -> Option<u32> {
    let mut last_input = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    if unsafe { GetLastInputInfo(&mut last_input) } == 0 {
        return None;
    }
    Some(elapsed_ms(unsafe { GetTickCount() }, last_input.dwTime))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn elapsed_handles_tick_counter_wrap() {
        assert_eq!(elapsed_ms(80, 20), 60);
        assert_eq!(elapsed_ms(20, u32::MAX - 9), 30);
    }

    #[test]
    fn reads_current_windows_session() {
        assert!(system_idle_ms().is_some());
    }
}
