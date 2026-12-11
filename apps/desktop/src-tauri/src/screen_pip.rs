use tauri::{webview::NewWindowResponse, App, Manager, WebviewUrl, WebviewWindowBuilder};

const LABEL_PREFIX: &str = "screen-pip-";

fn popup_label(id: &str) -> Option<String> {
    (id.len() == 16 && id.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| format!("{LABEL_PREFIX}{id}"))
}

pub fn build_main(app: &App) -> tauri::Result<()> {
    let main = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .expect("main window configuration");
    let handle = app.handle().clone();
    WebviewWindowBuilder::from_config(app, main)?
        .on_new_window(move |url, features| {
            let Some(label) = url.query().and_then(popup_label) else {
                return NewWindowResponse::Deny;
            };
            let expected = handle
                .get_webview_window("main")
                .and_then(|main| main.url().ok())
                .and_then(|current| current.join("/screen-pip.html").ok())
                .map(|mut expected| {
                    expected.set_query(url.query());
                    expected
                });
            if expected.as_ref() != Some(&url) {
                return NewWindowResponse::Deny;
            }

            let blank = tauri::Url::parse("about:blank").expect("blank window URL");
            let window =
                WebviewWindowBuilder::new(&handle, label, WebviewUrl::External(blank.clone()))
                    .window_features(features)
                    .on_navigation(move |next| *next == url || *next == blank)
                    .on_document_title_changed(|window, title| {
                        if !title.is_empty() {
                            let _ = window.set_title(&title);
                        }
                    })
                    .title("Cirvo")
                    .decorations(false)
                    .shadow(true)
                    .maximizable(false)
                    .minimizable(false)
                    .inner_size(480.0, 270.0)
                    .min_inner_size(240.0, 135.0)
                    .always_on_top(true)
                    .skip_taskbar(true)
                    .drag_and_drop(false)
                    .build();
            match window {
                Ok(window) => NewWindowResponse::Create { window },
                Err(_) => NewWindowResponse::Deny,
            }
        })
        .build()?;
    Ok(())
}

fn find_popup(
    window: &tauri::WebviewWindow,
    id: &str,
) -> Result<Option<tauri::WebviewWindow>, String> {
    if window.label() != "main" {
        return Err("Only the main window can control a screen preview".into());
    }
    let label = popup_label(id).ok_or("Invalid screen preview ID")?;
    Ok(window.get_webview_window(&label))
}

#[tauri::command]
pub fn move_screen_pip(
    window: tauri::WebviewWindow,
    id: String,
    anchor_x: f64,
    anchor_y: f64,
) -> Result<(), String> {
    let Some(popup) = find_popup(&window, &id)? else {
        return Ok(());
    };
    let position = (|| -> tauri::Result<_> {
        let cursor = popup.cursor_position()?;
        let scale = popup.scale_factor()?;
        let inner = popup.inner_position()?;
        let outer = popup.outer_position()?;
        Ok(tauri::PhysicalPosition::new(
            (cursor.x - anchor_x * scale + f64::from(outer.x) - f64::from(inner.x)).round() as i32,
            (cursor.y - anchor_y * scale + f64::from(outer.y) - f64::from(inner.y)).round() as i32,
        ))
    })()
    .map_err(|error| error.to_string())?;
    popup
        .set_position(position)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn close_screen_pip(window: tauri::WebviewWindow, id: String) -> Result<(), String> {
    if let Some(popup) = find_popup(&window, &id)? {
        popup.destroy().map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub fn close_all(window: &tauri::Window) {
    for (label, popup) in window.webview_windows() {
        if label.starts_with(LABEL_PREFIX) {
            let _ = popup.destroy();
        }
    }
}
