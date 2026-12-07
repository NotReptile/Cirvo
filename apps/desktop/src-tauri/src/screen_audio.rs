// WASAPI process loopback. Захват endpoint целиком вернул бы собеседникам
// их же голоса и звук просмотренных демонстраций.
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::Serialize;
use std::collections::HashMap;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{Emitter, Manager, Webview};
use wasapi::{AudioClient, Direction, SampleType, StreamMode, WaveFormat};
use windows_sys::Win32::Foundation::WAIT_TIMEOUT;
use windows_sys::Win32::Foundation::{CloseHandle, ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
};
use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;

const RATE: u32 = 48_000;
const CHANNELS: u16 = 2;
const FRAME_BYTES: usize = CHANNELS as usize * 4;

#[derive(Serialize)]
pub struct AudioStartInfo {
    sample_rate: u32,
    channels: u16,
}

#[derive(Serialize, Clone)]
struct PcmPayload<'a> {
    session: &'a str,
    pcm: String,
    timestamp: u64,
}

struct Capture {
    session: String,
    stopped: AtomicBool,
    playback: Option<(OwnedHandle, u64)>,
}

impl Capture {
    fn running(&self) -> bool {
        !self.stopped.load(Ordering::Acquire)
            && self.playback.as_ref().is_none_or(|(process, generation)| {
                *generation == PLAYBACK_GENERATION.load(Ordering::Acquire)
                    && unsafe { WaitForSingleObject(process.as_raw_handle(), 0) } == WAIT_TIMEOUT
            })
    }
}

fn active() -> &'static Mutex<Option<Arc<Capture>>> {
    static ACTIVE: OnceLock<Mutex<Option<Arc<Capture>>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(None))
}

static PLAYBACK_GENERATION: AtomicU64 = AtomicU64::new(0);

pub fn webview_loading() {
    PLAYBACK_GENERATION.fetch_add(1, Ordering::AcqRel);
}

pub fn window_pid(hwnd: u32) -> Option<u32> {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd as usize as _, &mut pid) };
    (pid != 0).then_some(pid)
}

fn process_parents() -> Result<HashMap<u32, u32>, String> {
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let mut entry = PROCESSENTRY32W::default();
        entry.dwSize = std::mem::size_of_val(&entry) as u32;
        let mut parents = HashMap::new();
        let mut ok = Process32FirstW(snap, &mut entry);
        while ok != 0 {
            parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
            ok = Process32NextW(snap, &mut entry);
        }
        let end = std::io::Error::last_os_error();
        CloseHandle(snap);
        if end.raw_os_error() != Some(ERROR_NO_MORE_FILES as i32) {
            return Err(end.to_string());
        }
        Ok(parents)
    }
}

fn in_tree(mut pid: u32, root: u32, parents: &HashMap<u32, u32>) -> bool {
    // При повторном использовании PID в снимке возможен цикл.
    for _ in 0..=parents.len() {
        if pid == root {
            return true;
        }
        let Some(&parent) = parents.get(&pid) else {
            break;
        };
        if parent == 0 {
            break;
        }
        pid = parent;
    }
    false
}

#[derive(Debug, PartialEq)]
enum Target {
    Exclude(u32),
    Include(u32),
}

fn select_target(
    own: u32,
    browser: u32,
    window: Option<u32>,
    parents: &HashMap<u32, u32>,
) -> Result<Target, String> {
    // WebView2 может использовать общий browser process. Если Windows не
    // подтверждает его родство, безопаснее предложить изображение без звука.
    if !parents.contains_key(&browser) || !in_tree(browser, own, parents) {
        return Err("Не удалось изолировать звук Cirvo".into());
    }
    match window {
        // Chromium renders through the browser's audio-service utilities.
        // Windows process loopback can omit that subtree from the Tauri
        // host's audio tree even when Toolhelp lists it as a child.
        None => Ok(Target::Exclude(browser)),
        Some(pid)
            if parents.contains_key(&pid)
                && !in_tree(pid, own, parents)
                && !in_tree(own, pid, parents) =>
        {
            Ok(Target::Include(pid))
        }
        _ => Err("Демонстрация этого окна доступна без звука".into()),
    }
}

#[tauri::command]
pub async fn screen_audio_start(
    webview: Webview,
    source_id: String,
    expected_pid: Option<u32>,
    session: String,
) -> Result<AudioStartInfo, String> {
    let generation = PLAYBACK_GENERATION.load(Ordering::Acquire);
    let views = webview.app_handle().webview_windows();
    let view_count = views.len();
    let (pid_tx, pid_rx) = mpsc::channel();
    for view in views.values() {
        let pid_tx = pid_tx.clone();
        view.with_webview(move |platform| unsafe {
            let mut pid = 0;
            let result = platform
                .controller()
                .CoreWebView2()
                .and_then(|core| core.BrowserProcessId(&mut pid))
                .map(|_| pid);
            let _ = pid_tx.send(result.map_err(|e| e.to_string()));
        })
        .map_err(|e| e.to_string())?;
    }
    drop(pid_tx);
    tauri::async_runtime::spawn_blocking(move || {
        let mut roots = std::collections::HashSet::new();
        for _ in 0..view_count {
            roots.insert(
                pid_rx
                    .recv_timeout(Duration::from_secs(3))
                    .map_err(|e| e.to_string())??,
            );
        }
        if roots.len() != 1 || generation != PLAYBACK_GENERATION.load(Ordering::Acquire) {
            return Err("Не удалось изолировать звук всех окон Cirvo".into());
        }
        let browser = *roots.iter().next().unwrap();
        let window = if source_id == "monitor" || source_id.starts_with("monitor:") {
            None
        } else {
            let hwnd = source_id
                .strip_prefix("window:")
                .and_then(|s| s.parse().ok())
                .ok_or("Неизвестный источник звука")?;
            let pid = window_pid(hwnd).ok_or("Окно закрыто")?;
            if Some(pid) != expected_pid {
                return Err("Выбранное окно изменилось".into());
            }
            Some(pid)
        };
        let target = select_target(std::process::id(), browser, window, &process_parents()?)?;
        let playback = if matches!(target, Target::Exclude(_)) {
            let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, browser) };
            if handle.is_null() {
                return Err("Не удалось проверить процесс воспроизведения Cirvo".into());
            }
            Some((unsafe { OwnedHandle::from_raw_handle(handle) }, generation))
        } else {
            None
        };
        let capture = Arc::new(Capture {
            session,
            stopped: AtomicBool::new(false),
            playback,
        });
        let mut slot = active().lock().map_err(|_| "audio lock poisoned")?;
        if let Some(old) = slot.replace(capture.clone()) {
            old.stopped.store(true, Ordering::Release);
        }
        drop(slot);
        let (ready, result) = mpsc::sync_channel(1);
        let worker = capture.clone();
        std::thread::Builder::new()
            .name("screen-audio".into())
            .spawn(move || {
                let init = wasapi::initialize_mta().ok();
                if let Err(e) = init {
                    let _ = ready.send(Err(e.to_string()));
                    return;
                }
                let run = capture_pcm(target, &worker, &ready, |bytes, timestamp| {
                    let payload = PcmPayload {
                        session: &worker.session,
                        pcm: B64.encode(bytes),
                        timestamp,
                    };
                    let _ = webview.emit_to(webview.label(), "screen-audio:pcm", payload);
                });
                if !worker.stopped.load(Ordering::Acquire) && (run.is_err() || !worker.running()) {
                    let _ = webview.emit_to(
                        webview.label(),
                        "screen-audio:pcm",
                        serde_json::json!({"session":worker.session,"ended":true}),
                    );
                }
                if let Err(e) = run {
                    let _ = ready.try_send(Err(e.to_string()));
                }
                // COM was initialized on this worker and capture_pcm dropped all its clients.
                unsafe { wasapi::deinitialize() };
            })
            .map_err(|e| e.to_string())?;
        match result.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(())) => Ok(AudioStartInfo {
                sample_rate: RATE,
                channels: CHANNELS,
            }),
            err => {
                capture.stopped.store(true, Ordering::Release);
                Err(match err {
                    Ok(Err(message)) => message,
                    _ => "Захват звука недоступен".into(),
                })
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn capture_pcm(
    target: Target,
    capture: &Capture,
    ready: &mpsc::SyncSender<Result<(), String>>,
    mut emit: impl FnMut(&[u8], u64),
) -> Result<(), wasapi::WasapiError> {
    let (pid, include) = match target {
        Target::Exclude(pid) => (pid, false),
        Target::Include(pid) => (pid, true),
    };
    let mut client = AudioClient::new_application_loopback_client(pid, include)?;
    let format = WaveFormat::new(
        32,
        32,
        SampleType::Float,
        RATE as usize,
        CHANNELS as usize,
        None,
    );
    client.initialize_client(
        &format,
        Direction::Capture,
        StreamMode::EventsShared {
            autoconvert: true,
            buffer_duration_hns: 200_000,
        },
        None,
    )?;
    let event = client.set_get_eventhandle()?;
    let reader = client.get_audiocaptureclient()?;
    client.start_stream()?;
    let _ = ready.send(Ok(()));
    let mut bytes = Vec::new();
    let mut frames = 0u64;
    while capture.running() {
        if event.wait_for_event(50).is_err() {
            continue;
        }
        while capture.running() {
            let count = reader.get_next_packet_size()?.unwrap_or(0) as usize;
            if count == 0 {
                break;
            }
            bytes.resize(count * FRAME_BYTES, 0);
            let (read, _) = reader.read_from_device(&mut bytes)?;
            if read == 0 || !capture.running() {
                break;
            }
            emit(
                &bytes[..read as usize * FRAME_BYTES],
                frames * 1_000_000 / u64::from(RATE),
            );
            frames += u64::from(read);
        }
    }
    client.stop_stream()
}

#[tauri::command]
pub fn screen_audio_stop(session: String) -> Result<(), String> {
    let mut slot = active().lock().map_err(|_| "audio lock poisoned")?;
    if slot.as_ref().is_some_and(|c| c.session == session) {
        if let Some(capture) = slot.take() {
            capture.stopped.store(true, Ordering::Release);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Тест требует Windows с работающей службой аудио. В IPC или на диск звук
    // не пишется. От обеих дорожек остаётся только амплитуда тестовой частоты.
    #[test]
    #[ignore = "plays a short quiet test tone on the default Windows output"]
    fn wasapi_includes_and_excludes_child_audio() {
        let capture = Arc::new(Capture {
            session: "test".into(),
            stopped: AtomicBool::new(false),
            playback: None,
        });
        let mut workers = Vec::new();
        let pid = std::process::id();
        for target in [Target::Include(pid), Target::Exclude(pid)] {
            let capture = capture.clone();
            let (ready, result) = mpsc::sync_channel(1);
            workers.push(std::thread::spawn(move || {
                wasapi::initialize_mta().ok().unwrap();
                let mut peak = 0.0_f64;
                let mut phase = 0.0_f64;
                let (mut re, mut im, mut count) = (0.0_f64, 0.0_f64, 0usize);
                let run = capture_pcm(target, &capture, &ready, |bytes, _| {
                    for frame in bytes.chunks_exact(FRAME_BYTES) {
                        let sample = f32::from_le_bytes(frame[..4].try_into().unwrap()) as f64;
                        let (sin, cos) = phase.sin_cos();
                        re += sample * cos;
                        im += sample * sin;
                        phase += std::f64::consts::TAU * 1640.0 / f64::from(RATE);
                        count += 1;
                        if count == 4800 {
                            peak = peak.max(2.0 * re.hypot(im) / count as f64);
                            (re, im, count) = (0.0, 0.0, 0);
                        }
                    }
                });
                unsafe { wasapi::deinitialize() };
                run.unwrap();
                peak
            }));
            result
                .recv_timeout(Duration::from_secs(8))
                .expect("WASAPI capture did not start")
                .unwrap();
        }
        // winsound plays PCM in this child process. The brief -46 dB tone is
        // generated in memory and travels through the real Windows audio engine.
        let tone = std::process::Command::new("python").args(["-c", r#"
import io, math, struct, wave, winsound
buf = io.BytesIO()
with wave.open(buf, 'wb') as w:
    w.setparams((1, 2, 48000, 0, 'NONE', ''))
    w.writeframes(b''.join(struct.pack('<h', int(164 * math.sin(2*math.pi*1640*n/48000))) for n in range(38400)))
winsound.PlaySound(buf.getvalue(), winsound.SND_MEMORY)
"#]).status();
        std::thread::sleep(Duration::from_millis(150));
        capture.stopped.store(true, Ordering::Release);
        assert!(tone
            .expect("Windows Python is required for tone playback")
            .success());
        let amplitudes: Vec<_> = workers.into_iter().map(|w| w.join().unwrap()).collect();
        assert!(
            amplitudes[0] > 0.00005,
            "own child frequency absent: {amplitudes:?}"
        );
        assert!(
            amplitudes[1] < amplitudes[0] * 0.1,
            "own child audible in excluded mix: {amplitudes:?}"
        );
    }

    #[test]
    fn capture_excludes_the_app_and_requires_a_disjoint_window_tree() {
        let parents = HashMap::from([(1, 0), (10, 1), (12, 10), (13, 12), (20, 1), (21, 20)]);
        assert_eq!(
            select_target(10, 12, None, &parents),
            Ok(Target::Exclude(12))
        );
        assert_eq!(
            select_target(10, 12, Some(20), &parents),
            Ok(Target::Include(20))
        );
        for unsafe_pid in [1, 10, 12, 13, 99] {
            assert!(select_target(10, 12, Some(unsafe_pid), &parents).is_err());
        }
        assert!(select_target(10, 21, None, &parents).is_err());
    }
}
