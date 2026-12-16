// K.2: глобальные хоткеи (`tauri-plugin-global-shortcut`) подключены только
// под десктопными таргетами — плагин не существует на iOS/Android. Когда
// его нет, frontend `tauriHotkeys.ts` детектит отсутствие invoke-канала
// и фоллбэчится на window-listener (как было до K.2).
//
// K.5/K.9: собственная screen-share pipeline через `xcap`. Регистрируем
// command'ы только под десктопом (xcap не поддерживает mobile).
//
// Изолированный звук через WASAPI process loopback. Доступен только на
// Windows — WASAPI Win-only. На mac/linux команды отсутствуют, фронт
// детектит ошибку invoke и не добавляет audio-track к screen-share.

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
mod screen_capture;

#[cfg(target_os = "windows")]
mod monitor_stream;
#[cfg(target_os = "windows")]
mod screen_audio;
#[cfg(target_os = "windows")]
mod screen_pip;

#[cfg(target_os = "windows")]
mod system_activity;

#[cfg(target_os = "windows")]
mod voice_keys;

#[cfg(target_os = "windows")]
mod taskbar_icon;

// Нативные плашки WebView2 (разрешение микрофона/камеры, «сохранить пароль»)
// гасим на стороне шелла — Win-only, см. комментарий в модуле.
#[cfg(target_os = "windows")]
mod webview_tweaks;

#[cfg(target_os = "windows")]
mod token_store;

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
mod server_updater;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    std::thread::spawn(taskbar_icon::refresh);

    let builder = tauri::Builder::default();

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let builder = builder
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            screen_capture::screen_list_sources,
            screen_capture::screen_capture_frame,
            screen_capture::screen_capture_stop_all,
            server_updater::check_server_update,
            server_updater::install_server_update
        ]);

    #[cfg(target_os = "windows")]
    let builder = builder
        .manage(voice_keys::VoiceKeys::default())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            screen_capture::screen_list_sources,
            screen_capture::screen_capture_frame,
            screen_capture::screen_capture_stop_all,
            monitor_stream::monitor_stream_open,
            monitor_stream::window_stream_open,
            monitor_stream::monitor_stream_read,
            monitor_stream::monitor_stream_close,
            screen_pip::close_screen_pip,
            screen_pip::move_screen_pip,
            screen_audio::screen_audio_start,
            screen_audio::screen_audio_stop,
            system_activity::system_idle_ms,
            voice_keys::configure_voice_keys,
            token_store::load_auth_tokens,
            token_store::save_auth_tokens,
            server_updater::check_server_update,
            server_updater::install_server_update
        ]);

    // F.8: auto-update + relaunch. Только desktop — updater на mobile
    // не существует (там обновления через сторы).
    #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
    let builder = builder
        .manage(server_updater::PendingUpdate::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init());

    // on_page_load, а не setup: PlatformWebview готов гарантированно, и хук
    // не конфликтует с чужим содержимым setup-замыкания.
    #[cfg(target_os = "windows")]
    let builder = builder
        .setup(|app| {
            use tauri::Manager;
            screen_pip::build_main(app)?;
            if let (Some(main), Ok(resources)) =
                (app.get_webview_window("main"), app.path().resource_dir())
            {
                let icon = resources.join("icons/cirvo-loop.ico");
                if let Ok(hwnd) = main.hwnd() {
                    if icon.is_file() {
                        let _ = taskbar_icon::set_group_icon(hwnd, &icon, &app.config().identifier);
                    }
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                use tauri::Manager;
                window.state::<voice_keys::VoiceKeys>().stop();
                screen_pip::close_all(window);
            }
            if window.label() == "main"
                && matches!(event, tauri::WindowEvent::CloseRequested { .. })
            {
                if let Ok(hwnd) = window.hwnd() {
                    let _ = taskbar_icon::clear_group_icon(hwnd);
                }
            }
        })
        .on_page_load(|webview, payload| {
            if webview.label() != "main" {
                return;
            }
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                use tauri::Manager;
                webview.state::<voice_keys::VoiceKeys>().stop();
                screen_audio::webview_loading();
            }
            webview_tweaks::install(webview);
        });

    builder
        .run(tauri::generate_context!())
        .expect("failed to run Cirvo application");
}
