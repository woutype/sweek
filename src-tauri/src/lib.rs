mod autostart;
mod core;
mod models;
mod proxy_test;
mod storage;
mod sysproxy;
mod updater;

use core::{ConnectionEntry, CoreManager};
use models::{AppData, AppSettings, ProxyItem, ProxyTestResult, WindowBounds};
use updater::UpdateInfo;
use std::collections::VecDeque;
use std::sync::Mutex;
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, RunEvent, State, WindowEvent, Wry,
};

pub struct LogState {
    logs: Mutex<VecDeque<String>>,
}

impl LogState {
    pub fn new() -> Self {
        let mut logs = VecDeque::with_capacity(300);
        logs.push_back("[Sweek] Приложение запущено".to_string());
        Self {
            logs: Mutex::new(logs),
        }
    }

    pub fn push(&self, msg: impl Into<String>) {
        if let Ok(mut guard) = self.logs.lock() {
            if guard.len() >= 300 {
                guard.pop_front();
            }
            guard.push_back(msg.into());
        }
    }

    pub fn list(&self) -> Vec<String> {
        self.logs
            .lock()
            .map(|g| g.iter().cloned().collect())
            .unwrap_or_default()
    }
}

pub struct TrayState {
    toggle_item: MenuItem<Wry>,
    idle_icon: Option<Image<'static>>,
    connected_icon: Option<Image<'static>>,
}

/// Paints an anti-aliased emerald status dot in the bottom-right corner of the tray icon.
fn make_connected_tray_icon(base: &Image<'_>) -> Image<'static> {
    let w = base.width();
    let h = base.height();
    let mut rgba = base.rgba().to_vec();

    if w >= 16 && h >= 16 {
        let cx = w as f32 * 0.78;
        let cy = h as f32 * 0.78;
        let r_inner = (w.min(h) as f32 * 0.17).max(2.5);
        let r_outer = r_inner + (w.min(h) as f32 * 0.06).max(1.2);

        for y in 0..h {
            for x in 0..w {
                let dx = x as f32 + 0.5 - cx;
                let dy = y as f32 + 0.5 - cy;
                let dist = (dx * dx + dy * dy).sqrt();

                if dist <= r_outer + 0.8 {
                    let idx = ((y * w + x) * 4) as usize;
                    if dist <= r_inner {
                        rgba[idx] = 16;
                        rgba[idx + 1] = 185;
                        rgba[idx + 2] = 129;
                        rgba[idx + 3] = 255;
                    } else if dist <= r_outer {
                        rgba[idx] = 17;
                        rgba[idx + 1] = 17;
                        rgba[idx + 2] = 20;
                        rgba[idx + 3] = 255;
                    }
                }
            }
        }
    }

    Image::new_owned(rgba, w, h)
}

#[tauri::command]
fn load_state(logs: State<LogState>) -> AppData {
    let data = storage::load_app_data();
    logs.push(format!(
        "[Storage] Восстановлено состояние: прокси={}, режим={}/{}, тема={}",
        data.proxies.len(),
        data.settings.capture_mode,
        data.settings.routing_mode,
        data.settings.theme
    ));
    data
}

#[tauri::command]
fn save_state(data: AppData) -> Result<(), String> {
    autostart::sync_autostart(data.settings.autostart);
    storage::save_app_data(data)
}

#[tauri::command]
async fn start_core(
    proxy: ProxyItem,
    settings: AppSettings,
    app: AppHandle,
    core_mgr: State<'_, CoreManager>,
    logs: State<'_, LogState>,
) -> Result<(), String> {
    core_mgr.start(&app, &proxy, &settings, &logs).await
}

#[tauri::command]
fn stop_core(core_mgr: State<CoreManager>, logs: State<LogState>) {
    core_mgr.stop(Some(&logs));
}

#[tauri::command]
async fn test_proxy(proxy: ProxyItem, logs: State<'_, LogState>) -> Result<ProxyTestResult, String> {
    logs.push(format!(
        "[Test] Проверка {} ({}:{})...",
        proxy.name, proxy.host, proxy.port
    ));
    let res = proxy_test::test_socks5_proxy(&proxy).await;
    if res.ok {
        logs.push(format!(
            "[Test] OK {} — {} ms, IP: {}",
            proxy.name,
            res.latency_ms.unwrap_or(0),
            res.exit_ip.as_deref().unwrap_or("—")
        ));
    } else {
        logs.push(format!(
            "[Test] Ошибка {}: {}",
            proxy.name,
            res.error.as_deref().unwrap_or("неизвестно")
        ));
    }
    Ok(res)
}

#[tauri::command]
async fn check_ip(logs: State<'_, LogState>) -> Result<ProxyTestResult, String> {
    logs.push("[LeakTest] Проверка текущего внешнего IP...".to_string());
    let res = proxy_test::check_direct_ip().await;
    if res.ok {
        logs.push(format!(
            "[LeakTest] Текущий IP: {} ({})",
            res.exit_ip.as_deref().unwrap_or("—"),
            res.country.as_deref().unwrap_or("—")
        ));
    }
    Ok(res)
}

#[tauri::command]
fn get_logs(logs: State<LogState>) -> Vec<String> {
    logs.list()
}

#[tauri::command]
fn append_log(message: String, logs: State<LogState>) {
    logs.push(message);
}

#[tauri::command]
async fn check_update(logs: State<'_, LogState>) -> Result<UpdateInfo, String> {
    updater::check_github_update(&logs).await
}

#[tauri::command]
async fn install_update(
    download_url: String,
    asset_name: String,
    app: AppHandle,
    logs: State<'_, LogState>,
) -> Result<(), String> {
    updater::download_and_install_update(&app, &download_url, &asset_name, &logs).await
}

#[tauri::command]
async fn apply_pending_update(app: AppHandle, logs: State<'_, LogState>) -> Result<(), String> {
    updater::apply_pending_update(&app, &logs)
}

#[tauri::command]
async fn get_connections(core_mgr: State<'_, CoreManager>) -> Result<Vec<ConnectionEntry>, String> {
    if let Some(port) = core_mgr.clash_port() {
        Ok(core::fetch_connections(port).await)
    } else {
        Ok(Vec::new())
    }
}

#[tauri::command]
async fn close_all_connections(core_mgr: State<'_, CoreManager>) -> Result<(), String> {
    if let Some(port) = core_mgr.clash_port() {
        core::close_all_connections(port).await;
    }
    Ok(())
}

#[tauri::command]
fn update_tray_state(state: String, tray_state: State<TrayState>, app: AppHandle) {
    let (label, enabled, tooltip, is_connected) = match state.as_str() {
        "connected" => ("Выключить VPN", true, "Sweek — Подключено", true),
        "connecting" => ("Подключение...", false, "Sweek — Подключение...", false),
        _ => ("Включить VPN", true, "Sweek — Отключено", false),
    };

    let _ = tray_state.toggle_item.set_text(label);
    let _ = tray_state.toggle_item.set_enabled(enabled);

    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some(tooltip));
        let icon = if is_connected {
            tray_state.connected_icon.clone()
        } else {
            tray_state.idle_icon.clone()
        };
        if let Some(img) = icon {
            let _ = tray.set_icon(Some(img));
        }
    }
}

#[tauri::command]
fn hide_to_tray(app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        persist_current_window_bounds(&window);
        let _ = window.hide();
    }
}

fn persist_current_window_bounds(window: &tauri::WebviewWindow) {
    let maximized = window.is_maximized().unwrap_or(false);
    let size = window.inner_size().ok();
    let pos = window.outer_position().ok();

    let bounds = WindowBounds {
        width: size.filter(|s| s.width >= 600).map(|s| s.width),
        height: size.filter(|s| s.height >= 450).map(|s| s.height),
        x: pos.map(|p| p.x),
        y: pos.map(|p| p.y),
        maximized,
    };
    storage::save_window_bounds(bounds);
}

fn restore_window_bounds(app: &AppHandle) {
    let saved = storage::load_app_data().window;
    let Some(bounds) = saved else {
        return;
    };
    let Some(window) = app.get_webview_window("main") else {
        return;
    };

    if let (Some(w), Some(h)) = (bounds.width, bounds.height) {
        if w >= 600 && h >= 450 {
            let _ = window.set_size(PhysicalSize::new(w, h));
        }
    }
    if let (Some(x), Some(y)) = (bounds.x, bounds.y) {
        // Guard against off-screen coordinates
        if x > -4000 && x < 10000 && y > -4000 && y < 10000 {
            let _ = window.set_position(PhysicalPosition::new(x, y));
        }
    }
    if bounds.maximized {
        let _ = window.maximize();
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(LogState::new())
        .manage(CoreManager::new())
        .manage(updater::PendingUpdateState::default())
        .setup(|app| {
            // Restore saved window size, position, and maximized state
            restore_window_bounds(app.handle());

            let toggle_item =
                MenuItem::with_id(app, "toggle", "Включить VPN", true, None::<&str>)?;
            let show_item =
                MenuItem::with_id(app, "show", "Открыть Sweek", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Выход", true, None::<&str>)?;

            let menu = Menu::with_items(app, &[&toggle_item, &show_item, &separator, &quit_item])?;

            let (idle_icon, connected_icon) = if let Some(base) = app.default_window_icon() {
                let owned_idle = Image::new_owned(base.rgba().to_vec(), base.width(), base.height());
                let owned_conn = make_connected_tray_icon(base);
                (Some(owned_idle), Some(owned_conn))
            } else {
                (None, None)
            };

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .menu(&menu)
                .tooltip("Sweek — Отключено")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle" => {
                        let _ = app.emit("tray-toggle-connect", ());
                    }
                    "show" => show_main_window(app),
                    "quit" => {
                        if let Some(window) = app.get_webview_window("main") {
                            persist_current_window_bounds(&window);
                        }
                        if let Some(cm) = app.try_state::<CoreManager>() {
                            cm.stop(app.try_state::<LogState>().as_deref());
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            if let Some(ref icon) = idle_icon {
                tray_builder = tray_builder.icon(icon.clone());
            }

            app.manage(TrayState {
                toggle_item,
                idle_icon,
                connected_icon,
            });

            let _ = tray_builder.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                if let Some(ww) = window.app_handle().get_webview_window(window.label()) {
                    persist_current_window_bounds(&ww);
                }
            }
            WindowEvent::CloseRequested { .. } => {
                if let Some(ww) = window.app_handle().get_webview_window(window.label()) {
                    persist_current_window_bounds(&ww);
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            load_state,
            save_state,
            start_core,
            stop_core,
            test_proxy,
            check_ip,
            get_logs,
            append_log,
            check_update,
            install_update,
            apply_pending_update,
            get_connections,
            close_all_connections,
            update_tray_state,
            hide_to_tray
        ])
        .build(tauri::generate_context!())
        .expect("error while building Sweek");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(cm) = app_handle.try_state::<CoreManager>() {
                cm.stop(None);
            }
        }
    });
}
