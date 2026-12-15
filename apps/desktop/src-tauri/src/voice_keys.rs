//! Одиночные голосовые клавиши без RegisterHotKey. Активная игра продолжает
//! получать ввод. Вне разговора нет ни опроса, ни потока наблюдения.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::{ipc::Channel, State, WebviewWindow};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, MapVirtualKeyW, MAPVK_VSC_TO_VK_EX, VK_ADD, VK_APPS, VK_BACK, VK_CAPITAL,
    VK_CONTROL, VK_DECIMAL, VK_DELETE, VK_DIVIDE, VK_DOWN, VK_END, VK_F1, VK_HOME, VK_INSERT,
    VK_LEFT, VK_LWIN, VK_MENU, VK_MULTIPLY, VK_NEXT, VK_NUMLOCK, VK_NUMPAD0, VK_PAUSE, VK_PRIOR,
    VK_RETURN, VK_RIGHT, VK_RWIN, VK_SCROLL, VK_SHIFT, VK_SPACE, VK_SUBTRACT, VK_TAB, VK_UP,
};

// Единственный набор назначений. WebView получает действие и смену состояния,
// без символов, кодов клавиш или доступа к состоянию остальной клавиатуры.
#[derive(Clone, Copy, PartialOrd, Ord, PartialEq, Eq, Debug, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Action {
    ToggleMute,
    ToggleDeafen,
    ToggleCamera,
    ToggleScreenShare,
    VoiceDisconnect,
    PushToTalk,
}

#[derive(Deserialize)]
pub struct Binding {
    code: String,
    active: bool,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Change {
    action: Action,
    pressed: bool,
}

#[derive(Default)]
pub struct VoiceKeys(Mutex<Option<mpsc::Sender<()>>>);

impl VoiceKeys {
    pub fn stop(&self) {
        if let Ok(mut current) = self.0.lock() {
            // Отсоединение единственного отправителя сразу будит recv_timeout.
            *current = None;
        }
    }
}

// KeyboardEvent.code описывает позицию, независимо от символа текущей раскладки.
// Номера первых клавиш рядов и отдельных знаков — PC scan code set 1.
fn virtual_key(code: &str) -> Option<i32> {
    let fixed = match code {
        "Space" => VK_SPACE,
        "Tab" => VK_TAB,
        "Enter" => VK_RETURN,
        "Backspace" => VK_BACK,
        "Delete" => VK_DELETE,
        "CapsLock" => VK_CAPITAL,
        "Insert" => VK_INSERT,
        "Home" => VK_HOME,
        "End" => VK_END,
        "PageUp" => VK_PRIOR,
        "PageDown" => VK_NEXT,
        "ArrowLeft" => VK_LEFT,
        "ArrowRight" => VK_RIGHT,
        "ArrowUp" => VK_UP,
        "ArrowDown" => VK_DOWN,
        "ContextMenu" => VK_APPS,
        "ScrollLock" => VK_SCROLL,
        "Pause" => VK_PAUSE,
        "NumLock" => VK_NUMLOCK,
        "NumpadAdd" => VK_ADD,
        "NumpadSubtract" => VK_SUBTRACT,
        "NumpadMultiply" => VK_MULTIPLY,
        "NumpadDivide" => VK_DIVIDE,
        "NumpadDecimal" => VK_DECIMAL,
        _ if code.starts_with('F') => {
            let n = code[1..].parse::<u16>().ok()?;
            if !(1..=24).contains(&n) {
                return None;
            }
            VK_F1 + (n - 1)
        }
        _ if code.starts_with("Numpad") && code.len() == 7 => {
            VK_NUMPAD0 + code[6..].parse::<u16>().ok()?
        }
        _ => 0,
    };
    if fixed != 0 {
        return Some(fixed.into());
    }
    let scan = match code {
        "Backquote" => 0x29, // ё / ` / ~
        "Minus" => 0x0c,
        "Equal" => 0x0d,
        "BracketLeft" => 0x1a,
        "BracketRight" => 0x1b,
        "Semicolon" => 0x27,
        "Quote" => 0x28,
        "Backslash" => 0x2b,
        "Comma" => 0x33,
        "Period" => 0x34,
        "Slash" => 0x35,
        "IntlBackslash" => 0x56,
        _ if code.starts_with("Digit") && code.len() == 6 => {
            0x02 + "1234567890".find(&code[5..])?
        }
        _ if code.starts_with("Key") && code.len() == 4 => {
            [(0x10, "QWERTYUIOP"), (0x1e, "ASDFGHJKL"), (0x2c, "ZXCVBNM")]
                .iter()
                .find_map(|(base, row)| row.find(&code[3..]).map(|offset| base + offset))?
        }
        _ => return None,
    };
    let key = unsafe { MapVirtualKeyW(scan as u32, MAPVK_VSC_TO_VK_EX) };
    (key != 0).then_some(key as i32)
}

struct Key {
    action: Action,
    vk: i32,
    held: bool,
}

fn targets(bindings: BTreeMap<Action, Binding>) -> (Vec<Key>, Vec<Action>) {
    let mut keys = Vec::new();
    let mut supported = Vec::new();
    for (action, binding) in bindings {
        if let Some(vk) = virtual_key(&binding.code) {
            if binding.active {
                if keys.iter().any(|k: &Key| k.vk == vk) {
                    continue;
                }
                keys.push(Key {
                    action,
                    vk,
                    held: false,
                });
            }
            supported.push(action);
        }
    }
    (keys, supported)
}

fn watch(
    stop: mpsc::Receiver<()>,
    mut keys: Vec<Key>,
    mut is_down: impl FnMut(i32) -> bool,
    mut emit: impl FnMut(Change) -> bool,
) {
    // Клавиша назначения может всё ещё удерживаться. Ждём нового нажатия.
    for key in &mut keys {
        key.held = is_down(key.vk);
    }
    while let Err(mpsc::RecvTimeoutError::Timeout) = stop.recv_timeout(Duration::from_millis(12)) {
        for key in &mut keys {
            let pressed = is_down(key.vk);
            if pressed == key.held {
                continue;
            }
            key.held = pressed;
            // Как и в оконном обработчике, V и Ctrl+V — разные назначения.
            // Проверяем модификаторы только на фронте нажатия. Отпускание
            // рации всегда проходит, даже если на неё уже наложился Alt+Tab.
            if pressed
                && [VK_CONTROL, VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN]
                    .iter()
                    .any(|&vk| is_down(vk.into()))
            {
                continue;
            }
            if (pressed || key.action == Action::PushToTalk)
                && !emit(Change {
                    action: key.action,
                    pressed,
                })
            {
                return;
            }
        }
    }
}

#[tauri::command]
pub fn configure_voice_keys(
    window: WebviewWindow,
    state: State<'_, VoiceKeys>,
    bindings: BTreeMap<Action, Binding>,
    changes: Channel<Change>,
) -> Result<Vec<Action>, String> {
    if window.label() != "main" {
        return Err("Main window required".into());
    }
    let mut current = state.0.lock().map_err(|_| "Voice shortcuts unavailable")?;
    *current = None;
    let (keys, supported) = targets(bindings);
    if !keys.is_empty() {
        let (tx, rx) = mpsc::channel();
        std::thread::Builder::new()
            .name("cirvo-voice-keys".into())
            .spawn(move || {
                // Только старший бит (кнопка удерживается). При потере доступа
                // к рабочему столу Windows возвращает ноль — микрофон закроется.
                watch(
                    rx,
                    keys,
                    |vk| unsafe { GetAsyncKeyState(vk) < 0 },
                    |event| changes.send(event).is_ok(),
                );
            })
            .map_err(|e| e.to_string())?;
        *current = Some(tx);
    }
    Ok(supported)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn supported_keys_are_physical_codes() {
        for code in [
            "Backquote",
            "KeyV",
            "Digit0",
            "BracketLeft",
            "Space",
            "F1",
            "F24",
            "Numpad5",
            "ArrowUp",
        ] {
            assert!(virtual_key(code).is_some(), "{code}");
        }
        for code in [
            "",
            "ё",
            "Key",
            "Key2",
            "F0",
            "F25",
            "NumpadX",
            "ControlLeft",
            "Ctrl+X",
            "0x41",
        ] {
            assert_eq!(virtual_key(code), None, "{code}");
        }
        assert_eq!(
            virtual_key("Backquote"),
            Some(unsafe { MapVirtualKeyW(0x29, MAPVK_VSC_TO_VK_EX) } as i32)
        );
    }

    #[test]
    fn only_known_enabled_bindings_are_watched() {
        use Action::*;
        let spec = |code: &str, active| Binding {
            code: code.into(),
            active,
        };
        let (keys, supported) = targets(BTreeMap::from([
            (ToggleCamera, spec("KeyC", false)),
            (ToggleMute, spec("KeyM", true)),
            (PushToTalk, spec("Backquote", true)),
            (VoiceDisconnect, spec("invalid", true)),
        ]));
        assert_eq!(keys.len(), 2);
        assert!(supported.contains(&ToggleCamera));
        assert!(!supported.contains(&VoiceDisconnect));
        assert!(keys
            .iter()
            .all(|k| matches!(k.action, ToggleMute | PushToTalk)));
        assert!(serde_json::from_str::<Action>("\"unknown\"").is_err());
        assert_eq!(
            serde_json::to_string(&ToggleScreenShare).unwrap(),
            "\"toggle-screen-share\""
        );
    }

    #[test]
    fn no_repeat_or_opening_on_assignment_and_stop_ends_watch() {
        use Action::*;
        let (stop, rx) = mpsc::channel();
        let state = VoiceKeys(Mutex::new(Some(stop)));
        let keys = vec![
            Key {
                action: PushToTalk,
                vk: 1,
                held: false,
            },
            Key {
                action: ToggleMute,
                vk: 2,
                held: false,
            },
        ];
        let mut samples = [
            (true, false),
            (true, false),
            (false, true),
            (false, true),
            (true, false),
            (true, false),
            (false, true),
        ]
        .into_iter();
        let mut frame = (false, false);
        let mut edges = Vec::new();
        watch(
            rx,
            keys,
            |vk| {
                if vk == 1 {
                    frame = samples.next().unwrap();
                    frame.0
                } else if vk == 2 {
                    frame.1
                } else {
                    false
                }
            },
            |event| {
                edges.push((event.action, event.pressed));
                if edges.len() == 5 {
                    state.stop();
                }
                true
            },
        );
        assert_eq!(
            edges,
            [
                (PushToTalk, false),
                (ToggleMute, true),
                (PushToTalk, true),
                (PushToTalk, false),
                (ToggleMute, true)
            ]
        );
    }

    #[test]
    fn a_chord_does_not_trigger_a_single_key_or_swallow_release() {
        let (_stop, rx) = mpsc::channel();
        let key = Key {
            action: Action::PushToTalk,
            vk: 0x56,
            held: false,
        };
        // Paste, release Ctrl before V, then a real press and release with Shift held.
        let mut frames = [
            (false, 0),
            (true, VK_CONTROL),
            (true, 0),
            (false, 0),
            (true, 0),
            (true, VK_SHIFT),
            (false, VK_SHIFT),
        ]
        .into_iter();
        let mut modifier = 0;
        let mut changes = Vec::new();
        watch(
            rx,
            vec![key],
            |vk| {
                if vk != 0x56 {
                    return vk == i32::from(modifier);
                }
                let (down, m) = frames.next().unwrap();
                modifier = m;
                down
            },
            |event| {
                changes.push(event.pressed);
                changes.len() < 3
            },
        );
        assert_eq!(changes, [false, true, false]);
    }
}
