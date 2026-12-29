mod autostart;
mod core;
mod elevation;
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

impl Default for LogState {
    fn default() -> Self {
        Self::new()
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

pub struct AutostartSyncState(Mutex<Option<(bool, bool)>>);
pub struct AlwaysAdminSyncState(Mutex<Option<bool>>);
pub struct CompactWindowState(std::sync::atomic::AtomicBool);
pub struct RegisteredHotkeyState(Mutex<Option<String>>);

pub struct WindowBoundsDebouncer {
    scheduled: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl WindowBoundsDebouncer {
    pub fn new() -> Self {
        Self {
            scheduled: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
        }
    }

    pub fn schedule(&self, app: AppHandle) {
        if !self
            .scheduled
            .swap(true, std::sync::atomic::Ordering::AcqRel)
        {
            let scheduled = self.scheduled.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(450)).await;
                scheduled.store(false, std::sync::atomic::Ordering::Release);
                if let Some(window) = app.get_webview_window("main") {
                    if is_window_minimized(&window) {
                        return;
                    }
                    let is_compact = app
                        .try_state::<CompactWindowState>()
                        .map(|s| s.0.load(std::sync::atomic::Ordering::Acquire))
                        .unwrap_or(false);
                    let bounds = collect_window_bounds(&window, is_compact);
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        storage::save_window_bounds(bounds);
                    })
                    .await;
                }
            });
        }
    }

    pub fn flush_now(&self, bounds: WindowBounds) {
        self.scheduled
            .store(false, std::sync::atomic::Ordering::Release);
        storage::save_window_bounds(bounds);
    }
}

impl Default for WindowBoundsDebouncer {
    fn default() -> Self {
        Self::new()
    }
}

#[tauri::command]
fn load_state(
    logs: State<LogState>,
    autostart_state: State<AutostartSyncState>,
    admin_state: State<AlwaysAdminSyncState>,
) -> AppData {
    let data = storage::load_app_data();
    let autostart_pair = (data.settings.autostart, data.settings.always_admin);
    let first_autostart = autostart_state
        .0
        .lock()
        .map(|mut g| {
            let is_first = g.is_none();
            *g = Some(autostart_pair);
            is_first
        })
        .unwrap_or(false);
    let first_admin = admin_state
        .0
        .lock()
        .map(|mut g| {
            let is_first = g.is_none();
            *g = Some(data.settings.always_admin);
            is_first
        })
        .unwrap_or(false);

    if first_admin || (first_autostart && autostart_pair.0) {
        let always_admin = data.settings.always_admin;
        let autostart_enabled = data.settings.autostart;
        tauri::async_runtime::spawn_blocking(move || {
            if first_admin {
                elevation::sync_always_admin(always_admin);
            }
            if first_autostart && autostart_enabled {
                let _ = autostart::sync_autostart(autostart_enabled, always_admin);
            }
        });
    }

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
async fn save_state(
    data: AppData,
    app: AppHandle,
    autostart_state: State<'_, AutostartSyncState>,
    admin_state: State<'_, AlwaysAdminSyncState>,
) -> Result<(), String> {
    let next_autostart = data.settings.autostart;
    let next_always_admin = data.settings.always_admin;
    let should_sync_autostart = autostart_state
        .0
        .lock()
        .map(|mut g| {
            let pair = (next_autostart, next_always_admin);
            let changed = *g != Some(pair);
            if changed {
                *g = Some(pair);
            }
            changed
        })
        .unwrap_or(true);

    let should_sync_admin = admin_state
        .0
        .lock()
        .map(|mut g| {
            let changed = *g != Some(next_always_admin);
            if changed {
                *g = Some(next_always_admin);
            }
            changed
        })
        .unwrap_or(true);

    tauri::async_runtime::spawn_blocking(move || {
        if should_sync_admin {
            elevation::sync_always_admin(next_always_admin);
        }
        let autostart_res = if should_sync_autostart {
            autostart::sync_autostart(next_autostart, next_always_admin)
        } else {
            Ok(())
        };
        storage::save_app_data(data)?;
        if let Err(ref e) = autostart_res {
            if let Some(ls) = app.try_state::<LogState>() {
                ls.push(format!("[Autostart] Ошибка синхронизации: {e}"));
            }
        }
        autostart_res
    })
    .await
    .map_err(|e| format!("Failed to join save task: {e}"))?
}

#[tauri::command]
fn take_auto_connect() -> bool {
    elevation::take_auto_connect_flag()
}

#[tauri::command]
fn relaunch_as_admin(auto_connect: bool, app: AppHandle) -> Result<(), String> {
    elevation::relaunch_as_admin(auto_connect)?;
    if let Some(cm) = app.try_state::<CoreManager>() {
        cm.stop(None);
    }
    app.exit(0);
    Ok(())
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
async fn stop_core(core_mgr: State<'_, CoreManager>, logs: State<'_, LogState>) -> Result<(), String> {
    core_mgr.stop_async(Some(&logs)).await;
    Ok(())
}

#[tauri::command]
fn get_core_status(core_mgr: State<CoreManager>) -> Option<u64> {
    core_mgr.status()
}

#[tauri::command]
async fn test_proxy(
    proxy: ProxyItem,
    app: AppHandle,
    logs: State<'_, LogState>,
) -> Result<ProxyTestResult, String> {
    logs.push(format!(
        "[Test] Проверка {} ({} {}:{})...",
        proxy.name,
        proxy.protocol.to_uppercase(),
        proxy.host,
        proxy.port
    ));
    let res = proxy_test::test_proxy(&app, &proxy).await;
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
async fn run_leak_check(logs: State<'_, LogState>) -> Result<models::LeakCheckReport, String> {
    logs.push("[LeakTest] Запуск проверки утечек (IPv4, IPv6, системный DoH)...".to_string());
    let report = proxy_test::run_leak_check().await;
    if report.ipv4_ok {
        logs.push(format!(
            "[LeakTest] IPv4: {} ({})",
            report.ipv4.as_deref().unwrap_or("—"),
            report.country.as_deref().unwrap_or("—")
        ));
    }
    if report.ipv6_leaked {
        logs.push(format!(
            "[LeakTest] Обнаружен IPv6: {}",
            report.ipv6_addr.as_deref().unwrap_or("—")
        ));
    }
    if !report.system_doh.is_empty() {
        logs.push(format!(
            "[LeakTest] Найден системный DoH: {}",
            report.system_doh.join(", ")
        ));
    }
    Ok(report)
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    // Strict allowlist so the frontend can only launch approved external pages.
    let trimmed = url.trim();
    const ALLOWED: &[&str] = &[
        "https://ipleak.net/",
        "https://ipleak.net",
        "https://github.com/woutype/sweek/releases/latest",
    ];
    if !ALLOWED.contains(&trimmed) {
        return Err("Открытие этой ссылки не разрешено".to_string());
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Не удалось открыть браузер: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Не удалось открыть браузер: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|e| format!("Не удалось открыть браузер: {e}"))?;
        Ok(())
    }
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
async fn check_update(app: AppHandle, logs: State<'_, LogState>) -> Result<UpdateInfo, String> {
    updater::check_github_update(&app, &logs).await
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

static COMPACT_ANIM_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

async fn animate_window_size(
    window: &tauri::WebviewWindow,
    start_w: f64,
    start_h: f64,
    end_w: f64,
    end_h: f64,
    duration_ms: u64,
    seq: u64,
) {
    use std::sync::atomic::Ordering;
    use std::time::{Duration, Instant};

    if (end_w - start_w).abs() < 1.0 && (end_h - start_h).abs() < 1.0 {
        let _ = window.set_size(tauri::LogicalSize::new(end_w, end_h));
        return;
    }

    let start = Instant::now();
    let total = duration_ms as f64;
    let frame_step = Duration::from_micros(16_667); // 60 FPS
    let mut last_w = start_w.round() as i32;
    let mut last_h = start_h.round() as i32;

    loop {
        if COMPACT_ANIM_SEQ.load(Ordering::Acquire) != seq {
            return;
        }
        let elapsed = start.elapsed().as_secs_f64() * 1000.0;
        let p = (elapsed / total).clamp(0.0, 1.0);
        // Smooth cubic ease-out matching CSS var(--ease)
        let eased = 1.0 - (1.0 - p).powi(3);

        let cur_w = (start_w + (end_w - start_w) * eased).round();
        let cur_h = (start_h + (end_h - start_h) * eased).round();
        let iw = cur_w as i32;
        let ih = cur_h as i32;

        if iw != last_w || ih != last_h {
            last_w = iw;
            last_h = ih;
            let _ = window.set_size(tauri::LogicalSize::new(cur_w, cur_h));
        }

        if p >= 1.0 {
            break;
        }
        tokio::time::sleep(frame_step).await;
    }

    if COMPACT_ANIM_SEQ.load(Ordering::Acquire) == seq {
        let _ = window.set_size(tauri::LogicalSize::new(end_w, end_h));
    }
}

#[tauri::command]
async fn set_compact_window(
    compact: bool,
    prev_width: Option<f64>,
    prev_height: Option<f64>,
    window: tauri::WebviewWindow,
    compact_state: State<'_, CompactWindowState>,
) -> Result<(f64, f64), String> {
    let seq = COMPACT_ANIM_SEQ.fetch_add(1, std::sync::atomic::Ordering::AcqRel) + 1;
    let scale = window.scale_factor().unwrap_or(1.0).max(1.0);
    let current = window
        .inner_size()
        .map(|sz| (sz.width as f64 / scale, sz.height as f64 / scale))
        .unwrap_or((920.0, 690.0));

    if compact {
        compact_state
            .0
            .store(true, std::sync::atomic::Ordering::Release);
        let mut saved = (920.0_f64, 690.0_f64);
        let (start_w, start_h) = if window.is_maximized().unwrap_or(false) {
            let _ = window.unmaximize();
            tokio::time::sleep(std::time::Duration::from_millis(32)).await;
            window
                .inner_size()
                .map(|sz| (sz.width as f64 / scale, sz.height as f64 / scale))
                .unwrap_or((920.0, 690.0))
        } else {
            saved = (
                current.0.round().clamp(800.0, 7680.0),
                current.1.round().clamp(600.0, 4320.0),
            );
            current
        };

        let _ = window.set_min_size(Some(tauri::LogicalSize::new(340.0, 560.0)));
        animate_window_size(&window, start_w, start_h, 368.0, 650.0, 230, seq).await;
        Ok(saved)
    } else {
        let end_w = prev_width
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(800.0, 7680.0))
            .unwrap_or(920.0);
        let end_h = prev_height
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(600.0, 4320.0))
            .unwrap_or(690.0);
        animate_window_size(&window, current.0, current.1, end_w, end_h, 230, seq).await;
        if COMPACT_ANIM_SEQ.load(std::sync::atomic::Ordering::Acquire) == seq {
            let _ = window.set_min_size(Some(tauri::LogicalSize::new(800.0, 600.0)));
            compact_state
                .0
                .store(false, std::sync::atomic::Ordering::Release);
        }
        Ok((end_w, end_h))
    }
}

#[tauri::command]
async fn fetch_subscription(url: String, logs: State<'_, LogState>) -> Result<String, String> {
    // The URL carries the subscription token in its path/query: log the host only.
    let host = reqwest::Url::parse(url.trim())
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_else(|| "?".to_string());
    logs.push(format!("[Sub] Загрузка подписки с {host}"));
    proxy_test::fetch_subscription_text(&url).await
}

#[tauri::command]
async fn list_running_processes() -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(collect_running_processes)
        .await
        .map_err(|e| format!("Ошибка чтения процессов: {e}"))
}

fn collect_running_processes() -> Vec<String> {
    use std::collections::BTreeSet;
    let mut set: BTreeSet<String> = BTreeSet::new();

    #[cfg(target_os = "linux")]
    {
        if let Ok(entries) = std::fs::read_dir("/proc") {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if !name_str.chars().all(|c| c.is_ascii_digit()) {
                    continue;
                }
                if let Ok(exe_path) = std::fs::read_link(entry.path().join("exe")) {
                    if let Some(base) = exe_path.file_name().and_then(|s| s.to_str()) {
                        let clean = base.trim_end_matches(" (deleted)").trim();
                        if !clean.is_empty() && !clean.starts_with("kworker") {
                            set.insert(clean.to_string());
                        }
                        continue;
                    }
                }
                if let Ok(comm) = std::fs::read_to_string(entry.path().join("comm")) {
                    let clean = comm.trim();
                    if !clean.is_empty()
                        && !clean.starts_with("kworker")
                        && !clean.starts_with("ksoftirqd")
                        && !clean.starts_with("migration")
                        && !clean.starts_with("rcu_")
                        && !clean.starts_with("irq/")
                    {
                        set.insert(clean.to_string());
                    }
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        if let Ok(out) = std::process::Command::new("tasklist")
            .args(["/FO", "CSV", "/NH"])
            .creation_flags(0x08000000)
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                if let Some(first) = line.split(',').next() {
                    let proc_name = first.trim().trim_matches('"').trim();
                    if !proc_name.is_empty()
                        && !proc_name.eq_ignore_ascii_case("System Idle Process")
                        && !proc_name.eq_ignore_ascii_case("System")
                        && !proc_name.eq_ignore_ascii_case("svchost.exe")
                    {
                        set.insert(proc_name.to_string());
                    }
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = std::process::Command::new("ps")
            .args(["-A", "-o", "comm="])
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let base = std::path::Path::new(trimmed)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or(trimmed);
                if !base.is_empty() && !base.starts_with('-') {
                    set.insert(base.to_string());
                }
            }
        }
    }

    set.into_iter().collect()
}

#[tauri::command]
fn create_desktop_shortcut(logs: State<LogState>) -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| format!("Не удалось найти путь к Sweek: {e}"))?;

    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        let exe = std::env::var_os("APPIMAGE")
            .map(std::path::PathBuf::from)
            .filter(|p| p.is_file())
            .unwrap_or(exe);

        let user_dirs = directories::UserDirs::new()
            .ok_or_else(|| "Не удалось определить домашнюю папку".to_string())?;
        let base_dirs = directories::BaseDirs::new()
            .ok_or_else(|| "Не удалось определить системные папки".to_string())?;

        let icons_dir = base_dirs.data_local_dir().join("icons");
        let _ = std::fs::create_dir_all(&icons_dir);
        let icon_path = icons_dir.join("sweek.png");
        let _ = std::fs::write(&icon_path, include_bytes!("../icons/128x128.png"));

        let escaped_exec = autostart::escape_desktop_exec(&exe.to_string_lossy());
        let desktop_entry = format!(
            "[Desktop Entry]\nType=Application\nName=Sweek\nComment=Sweek VPN & Proxy Client\nExec=\"{escaped_exec}\"\nIcon={}\nTerminal=false\nCategories=Network;\nStartupWMClass=sweek\n",
            icon_path.display()
        );

        let desktop_dir = user_dirs
            .desktop_dir()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| user_dirs.home_dir().join("Desktop"));
        let _ = std::fs::create_dir_all(&desktop_dir);
        let desktop_file = desktop_dir.join("Sweek.desktop");
        std::fs::write(&desktop_file, &desktop_entry)
            .map_err(|e| format!("Не удалось создать ярлык на рабочем столе: {e}"))?;
        let _ = std::fs::set_permissions(&desktop_file, std::fs::Permissions::from_mode(0o755));

        let apps_dir = base_dirs.data_local_dir().join("applications");
        let _ = std::fs::create_dir_all(&apps_dir);
        let app_file = apps_dir.join("sweek.desktop");
        let _ = std::fs::write(&app_file, &desktop_entry);
        let _ = std::fs::set_permissions(&app_file, std::fs::Permissions::from_mode(0o755));

        let msg = format!("Ярлык создан: {}", desktop_file.display());
        logs.push(format!("[Shortcut] {msg}"));
        Ok(msg)
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let user_dirs = directories::UserDirs::new()
            .ok_or_else(|| "Не удалось определить рабочий стол".to_string())?;
        let desktop_dir = user_dirs
            .desktop_dir()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| user_dirs.home_dir().join("Desktop"));
        let _ = std::fs::create_dir_all(&desktop_dir);
        let lnk_path = desktop_dir.join("Sweek.lnk");

        let esc = |s: &str| s.replace('\'', "''");
        let ps_script = format!(
            "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut('{}'); $s.TargetPath = '{}'; $s.WorkingDirectory = '{}'; $s.IconLocation = '{},0'; $s.Description = 'Sweek VPN & Proxy Client'; $s.Save()",
            esc(&lnk_path.to_string_lossy()),
            esc(&exe.to_string_lossy()),
            esc(&exe.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()),
            esc(&exe.to_string_lossy())
        );

        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &ps_script])
            .creation_flags(0x08000000)
            .output()
            .map_err(|e| format!("Не удалось запустить PowerShell: {e}"))?;

        if !out.status.success() {
            return Err("Не удалось создать ярлык Sweek.lnk на рабочем столе".to_string());
        }
        let msg = format!("Ярлык создан: {}", lnk_path.display());
        logs.push(format!("[Shortcut] {msg}"));
        Ok(msg)
    }

    #[cfg(target_os = "macos")]
    {
        let user_dirs = directories::UserDirs::new()
            .ok_or_else(|| "Не удалось определить рабочий стол".to_string())?;
        let desktop_dir = user_dirs
            .desktop_dir()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| user_dirs.home_dir().join("Desktop"));
        let _ = std::fs::create_dir_all(&desktop_dir);

        let target = exe
            .ancestors()
            .find(|p| p.extension().and_then(|e| e.to_str()) == Some("app"))
            .map(|p| p.to_path_buf())
            .unwrap_or(exe);
        let link_name = if target.extension().and_then(|e| e.to_str()) == Some("app") {
            "Sweek.app"
        } else {
            "Sweek"
        };
        let link_path = desktop_dir.join(link_name);
        let _ = std::fs::remove_file(&link_path);
        std::os::unix::fs::symlink(&target, &link_path)
            .map_err(|e| format!("Не удалось создать ярлык на рабочем столе: {e}"))?;

        let msg = format!("Ярлык создан: {}", link_path.display());
        logs.push(format!("[Shortcut] {msg}"));
        Ok(msg)
    }
}

#[tauri::command]
async fn get_connections(core_mgr: State<'_, CoreManager>) -> Result<Vec<ConnectionEntry>, String> {
    if let Some((port, secret)) = core_mgr.clash_auth() {
        Ok(core::fetch_connections(port, &secret).await)
    } else {
        Ok(Vec::new())
    }
}

#[tauri::command]
async fn close_all_connections(core_mgr: State<'_, CoreManager>) -> Result<(), String> {
    if let Some((port, secret)) = core_mgr.clash_auth() {
        core::close_all_connections(port, &secret).await;
    }
    Ok(())
}

#[tauri::command]
fn update_tray_state(state: String, app: AppHandle) {
    apply_tray_state_ui(&app, &state);
}

pub struct KeepAliveInTray(std::sync::atomic::AtomicBool);

fn apply_tray_state_ui(app: &AppHandle, state: &str) {
    let (label, enabled, tooltip, is_connected) = match state {
        "connected" => ("Выключить VPN", true, "Sweek — Подключено", true),
        "connecting" => ("Подключение...", false, "Sweek — Подключение...", false),
        _ => ("Включить VPN", true, "Sweek — Отключено", false),
    };

    if let Some(tray_state) = app.try_state::<TrayState>() {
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
}

#[tauri::command]
fn hide_to_tray(app: AppHandle, keep_alive: State<KeepAliveInTray>) {
    keep_alive.0.store(true, std::sync::atomic::Ordering::Release);
    if let Some(window) = app.get_webview_window("main") {
        persist_current_window_bounds(&window, true);
        let _ = window.hide();
    }
}

fn collect_window_bounds(window: &tauri::WebviewWindow, is_compact: bool) -> WindowBounds {
    let maximized = window.is_maximized().unwrap_or(false);
    let scale = window.scale_factor().unwrap_or(1.0).max(1.0);
    let size = window.inner_size().ok().filter(|s| {
        let logical_w = s.width as f64 / scale;
        let logical_h = s.height as f64 / scale;
        !is_compact && logical_w >= 780.0 && logical_h >= 580.0
    });
    let pos = window.outer_position().ok();

    WindowBounds {
        width: size.map(|s| s.width),
        height: size.map(|s| s.height),
        x: pos.map(|p| p.x),
        y: pos.map(|p| p.y),
        maximized,
    }
}

/// Minimized windows report bogus geometry (Windows: x/y = -32000, size 0x0),
/// which must not overwrite the saved bounds.
fn is_window_minimized(window: &tauri::WebviewWindow) -> bool {
    if window.is_minimized().unwrap_or(false) {
        return true;
    }
    matches!(window.outer_position(), Ok(p) if p.x <= -30000 || p.y <= -30000)
}

fn persist_current_window_bounds(window: &tauri::WebviewWindow, immediate: bool) {
    if is_window_minimized(window) {
        return;
    }
    let is_compact = window
        .app_handle()
        .try_state::<CompactWindowState>()
        .map(|s| s.0.load(std::sync::atomic::Ordering::Acquire))
        .unwrap_or(false);
    if immediate {
        let bounds = collect_window_bounds(window, is_compact);
        if let Some(debouncer) = window.app_handle().try_state::<WindowBoundsDebouncer>() {
            debouncer.flush_now(bounds);
        } else {
            storage::save_window_bounds(bounds);
        }
    } else if !is_compact {
        if let Some(debouncer) = window.app_handle().try_state::<WindowBoundsDebouncer>() {
            debouncer.schedule(window.app_handle().clone());
        }
    }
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
    if let Some(keep_alive) = app.try_state::<KeepAliveInTray>() {
        keep_alive.0.store(false, std::sync::atomic::Ordering::Release);
    }

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }

    if let Some(win_cfg) = app.config().app.windows.first() {
        if let Ok(builder) = tauri::WebviewWindowBuilder::from_config(app, win_cfg) {
            if let Ok(window) = builder.build() {
                restore_window_bounds(app);
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct HudPayload {
    connected: bool,
    #[serde(default)]
    loading: bool,
    #[serde(default)]
    overlay: bool,
    title: String,
    country: Option<String>,
    latency_ms: Option<u64>,
    speed_mbps: Option<f64>,
    position: String,
    preview: bool,
    theme: String,
    anim_ms: u64,
    stay_ms: u64,
}

static HUD_ANIM_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static PENDING_HUD_PAYLOAD: Mutex<Option<HudPayload>> = Mutex::new(None);
static HUD_READY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn queue_or_should_emit_hud(
    pending_lock: &Mutex<Option<HudPayload>>,
    ready_flag: &std::sync::atomic::AtomicBool,
    payload: &HudPayload,
) -> bool {
    if let Ok(mut pending) = pending_lock.lock() {
        if ready_flag.load(std::sync::atomic::Ordering::Acquire) {
            *pending = None;
            true
        } else {
            *pending = Some(payload.clone());
            false
        }
    } else {
        true
    }
}

fn take_pending_hud_payload(
    pending_lock: &Mutex<Option<HudPayload>>,
    ready_flag: &std::sync::atomic::AtomicBool,
) -> Option<HudPayload> {
    let mut guard = pending_lock.lock().ok()?;
    ready_flag.store(true, std::sync::atomic::Ordering::Release);
    guard.take()
}

#[tauri::command]
fn hud_take_pending() -> Option<HudPayload> {
    take_pending_hud_payload(&PENDING_HUD_PAYLOAD, &HUD_READY)
}

const HUD_WIDTH: f64 = 440.0;
const HUD_HEIGHT: f64 = 88.0;

fn is_linux_wayland() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::env::var_os("WAYLAND_DISPLAY")
            .map(|v| !v.is_empty())
            .unwrap_or(false)
            || std::env::var("XDG_SESSION_TYPE")
                .map(|v| v.eq_ignore_ascii_case("wayland"))
                .unwrap_or(false)
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

fn ensure_hud_window(app: &AppHandle) -> Result<tauri::WebviewWindow, String> {
    if let Some(win) = app.get_webview_window("hud") {
        return Ok(win);
    }

    HUD_READY.store(false, std::sync::atomic::Ordering::Release);
    let wayland = is_linux_wayland();
    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        "hud",
        tauri::WebviewUrl::App("index.html?hud=1".into()),
    )
    .title("Sweek HUD")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focusable(false)
    .visible(false);

    if wayland {
        // Wayland ignores xdg_toplevel set_position() and centers small windows.
        // Use a maximized transparent click-through overlay and place the pill via CSS.
        builder = builder.resizable(true).maximized(true);
    } else {
        builder = builder.inner_size(HUD_WIDTH, HUD_HEIGHT).resizable(false);
    }

    let win = builder
        .build()
        .map_err(|e| format!("Не удалось создать HUD-окно: {e}"))?;

    Ok(win)
}

fn position_hud_window(app: &AppHandle, hud: &tauri::WebviewWindow, position: &str) {
    let monitor = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| hud.primary_monitor().ok().flatten());

    let Some(mon) = monitor else {
        return;
    };
    let scale = mon.scale_factor().max(1.0);
    let mon_pos = mon.position();
    let mon_size = mon.size();

    let hud_w = (HUD_WIDTH * scale).round() as i32;
    let hud_h = (HUD_HEIGHT * scale).round() as i32;
    let margin_x = (16.0 * scale).round() as i32;
    let margin_top = (16.0 * scale).round() as i32;
    let margin_bottom = (52.0 * scale).round() as i32;

    let left_x = mon_pos.x + margin_x;
    let center_x = mon_pos.x + (mon_size.width as i32 - hud_w) / 2;
    let right_x = mon_pos.x + mon_size.width as i32 - hud_w - margin_x;

    let top_y = mon_pos.y + margin_top;
    let bottom_y = mon_pos.y + mon_size.height as i32 - hud_h - margin_bottom;

    let (x, y) = match position {
        "top-left" => (left_x, top_y),
        "top-center" => (center_x, top_y),
        "bottom-left" => (left_x, bottom_y),
        "bottom-center" => (center_x, bottom_y),
        "bottom-right" => (right_x, bottom_y),
        _ => (right_x, top_y), // "top-right"
    };

    let _ = hud.set_position(PhysicalPosition::new(x, y));
    let _ = hud.set_size(tauri::LogicalSize::new(HUD_WIDTH, HUD_HEIGHT));
}

#[tauri::command]
async fn show_hud_notification(mut payload: HudPayload, app: AppHandle) -> Result<(), String> {
    let seq = HUD_ANIM_SEQ.fetch_add(1, std::sync::atomic::Ordering::AcqRel) + 1;
    let hud = ensure_hud_window(&app)?;
    let wayland = is_linux_wayland();
    payload.overlay = wayland;

    if wayland {
        let _ = hud.maximize();
    } else {
        position_hud_window(&app, &hud, &payload.position);
    }

    if queue_or_should_emit_hud(&PENDING_HUD_PAYLOAD, &HUD_READY, &payload) {
        let _ = app.emit_to("hud", "hud-show", &payload);
    }
    let _ = hud.show();
    if wayland {
        let _ = hud.maximize();
    } else {
        // Re-apply position after show() for X11 WMs that ignore pre-map coordinates
        position_hud_window(&app, &hud, &payload.position);
    }

    // IMPORTANT (Linux / tao 0.38): set_ignore_cursor_events(true) panics with SIGABRT
    // if called on an unrealized/hidden GTK window. Always call it strictly AFTER hud.show().
    #[cfg(target_os = "linux")]
    {
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        if hud.is_visible().unwrap_or(false) {
            let _ = hud.set_ignore_cursor_events(true);
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = hud.set_ignore_cursor_events(true);
    }

    if !payload.preview {
        let stay_ms = if payload.loading {
            15000
        } else {
            payload.stay_ms.clamp(800, 15000)
        };
        let anim_ms = payload.anim_ms.clamp(120, 1500);
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(stay_ms)).await;
            if HUD_ANIM_SEQ.load(std::sync::atomic::Ordering::Acquire) != seq {
                return;
            }
            let _ = app_clone.emit_to("hud", "hud-hide", ());
            tokio::time::sleep(std::time::Duration::from_millis(anim_ms + 60)).await;
            if HUD_ANIM_SEQ.load(std::sync::atomic::Ordering::Acquire) != seq {
                return;
            }
            if let Some(win) = app_clone.get_webview_window("hud") {
                let _ = win.hide();
            }
        });
    }

    Ok(())
}

#[tauri::command]
async fn hide_hud_preview(app: AppHandle) -> Result<(), String> {
    let seq = HUD_ANIM_SEQ.fetch_add(1, std::sync::atomic::Ordering::AcqRel) + 1;
    let _ = app.emit_to("hud", "hud-hide", ());
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(260)).await;
        if HUD_ANIM_SEQ.load(std::sync::atomic::Ordering::Acquire) != seq {
            return;
        }
        if let Some(win) = app_clone.get_webview_window("hud") {
            let _ = win.hide();
        }
    });
    Ok(())
}

fn apply_global_hotkey(app: &AppHandle, hotkey: Option<&str>) -> Result<(), String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let manager = app.global_shortcut();
    let next = hotkey
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let prev = app
        .try_state::<RegisteredHotkeyState>()
        .and_then(|s| s.0.lock().ok().and_then(|g| g.clone()));

    if next == prev {
        return Ok(());
    }

    let _ = manager.unregister_all();
    if let Some(ref raw) = next {
        if let Err(e) = manager.register(raw.as_str()) {
            if let Some(ref old) = prev {
                let _ = manager.register(old.as_str());
            }
            return Err(format!("Не удалось назначить клавишу «{raw}»: {e}"));
        }
    }

    if let Some(state) = app.try_state::<RegisteredHotkeyState>() {
        if let Ok(mut guard) = state.0.lock() {
            *guard = next;
        }
    }
    Ok(())
}

fn toggle_core_headless(app_handle: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let Some(cm) = app_handle.try_state::<CoreManager>() else {
            return;
        };
        let logs = app_handle.try_state::<LogState>();
        if cm.status().is_some() {
            cm.stop_async(logs.as_deref()).await;
            apply_tray_state_ui(&app_handle, "disconnected");
            return;
        }

        let data = storage::load_app_data();
        let active_proxy = data
            .active_proxy_id
            .as_deref()
            .and_then(|id| data.proxies.iter().find(|p| p.id == id))
            .cloned();

        let Some(proxy) = active_proxy else {
            show_main_window(&app_handle);
            return;
        };

        apply_tray_state_ui(&app_handle, "connecting");
        let test_res = proxy_test::test_proxy(&app_handle, &proxy).await;
        if !test_res.ok {
            apply_tray_state_ui(&app_handle, "disconnected");
            show_main_window(&app_handle);
            return;
        }

        let Some(ls) = logs else {
            apply_tray_state_ui(&app_handle, "disconnected");
            return;
        };
        match cm.start(&app_handle, &proxy, &data.settings, &ls).await {
            Ok(()) => apply_tray_state_ui(&app_handle, "connected"),
            Err(_) => {
                apply_tray_state_ui(&app_handle, "disconnected");
                show_main_window(&app_handle);
            }
        }
    });
}

#[tauri::command]
fn set_global_hotkey(
    hotkey: Option<String>,
    app: AppHandle,
    logs: State<LogState>,
) -> Result<(), String> {
    apply_global_hotkey(&app, hotkey.as_deref())?;
    match hotkey.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(k) => logs.push(format!("[Hotkey] Назначена глобальная клавиша: {k}")),
        None => logs.push("[Hotkey] Глобальная клавиша отключена".to_string()),
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        if app.get_webview_window("main").is_some() {
                            let _ = app.emit("tray-toggle-connect", ());
                        } else {
                            toggle_core_headless(app.clone());
                        }
                    }
                })
                .build(),
        )
        .manage(LogState::new())
        .manage(CoreManager::new())
        .manage(AutostartSyncState(Mutex::new(None)))
        .manage(AlwaysAdminSyncState(Mutex::new(None)))
        .manage(CompactWindowState(std::sync::atomic::AtomicBool::new(false)))
        .manage(RegisteredHotkeyState(Mutex::new(None)))
        .manage(WindowBoundsDebouncer::new())
        .manage(KeepAliveInTray(std::sync::atomic::AtomicBool::new(false)))
        .manage(updater::CheckedUpdateState::default())
        .manage(updater::PendingUpdateState::default())
        .setup(|app| {
            #[cfg(target_os = "windows")]
            {
                let should_elevate = storage::load_app_data().settings.always_admin
                    && !elevation::is_elevated()
                    && !std::env::args().any(|a| a == "--elevated-attempt");
                if should_elevate && elevation::relaunch_as_admin(false).is_ok() {
                    std::process::exit(0);
                }
            }

            // Undo a system proxy left behind by a crash or power loss.
            sysproxy::recover_stale_system_proxy();

            // Restore saved window size, position, and maximized state
            restore_window_bounds(app.handle());

            // Pre-create hidden HUD overlay window and register saved global hotkey if set
            let _ = ensure_hud_window(app.handle());
            let saved_hotkey = storage::load_app_data().settings.global_hotkey;
            let _ = apply_global_hotkey(app.handle(), saved_hotkey.as_deref());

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
                        if app.get_webview_window("main").is_some() {
                            let _ = app.emit("tray-toggle-connect", ());
                        } else {
                            toggle_core_headless(app.clone());
                        }
                    }
                    "show" => show_main_window(app),
                    "quit" => {
                        if let Some(keep_alive) = app.try_state::<KeepAliveInTray>() {
                            keep_alive.0.store(false, std::sync::atomic::Ordering::Release);
                        }
                        if let Some(window) = app.get_webview_window("main") {
                            persist_current_window_bounds(&window, true);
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
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                    if let Some(ww) = window.app_handle().get_webview_window(window.label()) {
                        persist_current_window_bounds(&ww, false);
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    if let Some(ww) = window.app_handle().get_webview_window(window.label()) {
                        persist_current_window_bounds(&ww, true);
                        // Alt+F4 / taskbar "Close" must respect "minimize to tray" just like
                        // the title-bar button does. Explicit exit (tray "Quit", updater)
                        // goes through app.exit() and does not reach this branch.
                        if storage::load_app_data().settings.minimize_to_tray {
                            api.prevent_close();
                            if let Some(keep_alive) = window.app_handle().try_state::<KeepAliveInTray>() {
                                keep_alive.0.store(true, std::sync::atomic::Ordering::Release);
                            }
                            let _ = ww.hide();
                        } else {
                            // The hidden HUD window would otherwise keep the process
                            // (and sing-box with the system proxy) alive.
                            let app = window.app_handle();
                            if let Some(cm) = app.try_state::<CoreManager>() {
                                cm.stop(app.try_state::<LogState>().as_deref());
                            }
                            app.exit(0);
                        }
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            load_state,
            save_state,
            start_core,
            stop_core,
            get_core_status,
            test_proxy,
            check_ip,
            run_leak_check,
            open_external_url,
            get_logs,
            append_log,
            check_update,
            install_update,
            apply_pending_update,
            get_connections,
            close_all_connections,
            update_tray_state,
            hide_to_tray,
            set_compact_window,
            take_auto_connect,
            relaunch_as_admin,
            fetch_subscription,
            list_running_processes,
            create_desktop_shortcut,
            show_hud_notification,
            hide_hud_preview,
            hud_take_pending,
            set_global_hotkey
        ])
        .build(tauri::generate_context!())
        .expect("error while building Sweek");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() {
                let keep_alive = app_handle
                    .try_state::<KeepAliveInTray>()
                    .map(|s| s.0.load(std::sync::atomic::Ordering::Acquire))
                    .unwrap_or(false);
                if keep_alive {
                    api.prevent_exit();
                }
            }
        }
        RunEvent::Exit => {
            if let Some(cm) = app_handle.try_state::<CoreManager>() {
                cm.stop(None);
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    fn sample_hud_payload(title: &str) -> HudPayload {
        HudPayload {
            connected: true,
            loading: false,
            overlay: false,
            title: title.to_string(),
            country: None,
            latency_ms: Some(42),
            speed_mbps: None,
            position: "bottom-right".to_string(),
            preview: false,
            theme: "dark".to_string(),
            anim_ms: 340,
            stay_ms: 2700,
        }
    }

    #[test]
    fn hud_ready_handshake_queues_before_ready_and_emits_after() {
        let pending = Mutex::new(None);
        let ready = AtomicBool::new(false);

        let p1 = sample_hud_payload("First");
        assert!(!queue_or_should_emit_hud(&pending, &ready, &p1));

        let p2 = sample_hud_payload("Second");
        assert!(!queue_or_should_emit_hud(&pending, &ready, &p2));

        let taken = take_pending_hud_payload(&pending, &ready).expect("pending payload");
        assert_eq!(taken.title, "Second");
        assert!(ready.load(std::sync::atomic::Ordering::Acquire));
        assert!(take_pending_hud_payload(&pending, &ready).is_none());

        let p3 = sample_hud_payload("Third");
        assert!(queue_or_should_emit_hud(&pending, &ready, &p3));
        assert!(pending.lock().unwrap().is_none());
    }
}
