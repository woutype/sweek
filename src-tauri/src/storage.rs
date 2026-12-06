use crate::models::{AppData, WindowBounds};
use directories::ProjectDirs;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

static STORAGE_LOCK: Mutex<()> = Mutex::new(());
static CACHED_WINDOW_BOUNDS: Mutex<Option<WindowBounds>> = Mutex::new(None);

/// Returns the data file path.
/// Portable mode: if a `data` directory or `portable` marker file exists next to the executable,
/// stores `sweek.json` inside that portable `data/` folder so nothing leaks to AppData / ~/.config.
pub fn data_file_path() -> PathBuf {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let portable_dir = exe_dir.join("data");
            let portable_marker = exe_dir.join("portable");
            if portable_dir.is_dir() || portable_marker.exists() {
                let _ = fs::create_dir_all(&portable_dir);
                return portable_dir.join("sweek.json");
            }
        }
    }

    if let Some(proj_dirs) = ProjectDirs::from("app", "sweek", "Sweek") {
        let dir = proj_dirs.config_dir();
        let _ = fs::create_dir_all(dir);
        return dir.join("sweek.json");
    }

    PathBuf::from("sweek.json")
}

pub fn load_app_data() -> AppData {
    let _guard = STORAGE_LOCK.lock().ok();
    let data = load_unlocked();
    if let Ok(mut cached) = CACHED_WINDOW_BOUNDS.lock() {
        *cached = data.window.clone();
    }
    data
}

fn load_unlocked() -> AppData {
    let path = data_file_path();
    if let Ok(raw) = fs::read_to_string(&path) {
        match serde_json::from_str::<AppData>(&raw) {
            Ok(data) => return data,
            Err(_) if !raw.trim().is_empty() => {
                // Keep a copy of the unreadable file: the next save would otherwise
                // silently replace the user's proxies and settings with defaults.
                let backup = path.with_extension("json.corrupt.bak");
                let _ = fs::write(&backup, raw);
            }
            Err(_) => {}
        }
    }
    AppData::default()
}

fn write_atomic_unlocked(data: &AppData) -> Result<(), String> {
    let path = data_file_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create config dir: {e}"))?;
    }
    let tmp_path = path.with_extension("json.tmp");
    let json =
        serde_json::to_string_pretty(data).map_err(|e| format!("Failed to serialize data: {e}"))?;
    fs::write(&tmp_path, json).map_err(|e| format!("Failed to write temp data file: {e}"))?;
    fs::rename(&tmp_path, &path).map_err(|e| format!("Failed to commit data file: {e}"))
}

/// Saves UI state while preserving the latest saved window geometry.
pub fn save_app_data(mut data: AppData) -> Result<(), String> {
    let _guard = STORAGE_LOCK.lock().ok();
    if data.window.is_none() {
        let cached = CACHED_WINDOW_BOUNDS.lock().ok().and_then(|g| g.clone());
        data.window = cached.or_else(|| load_unlocked().window);
    } else if let Ok(mut cached) = CACHED_WINDOW_BOUNDS.lock() {
        *cached = data.window.clone();
    }
    write_atomic_unlocked(&data)
}

/// Saves window geometry (size, position, maximized) without overwriting proxies/settings.
pub fn save_window_bounds(bounds: WindowBounds) {
    let _guard = STORAGE_LOCK.lock().ok();
    let mut current = load_unlocked();
    // Preserve previous non-maximized width/height/pos if now maximized
    if bounds.maximized {
        if let Some(prev) = current.window {
            current.window = Some(WindowBounds {
                width: prev.width.or(bounds.width),
                height: prev.height.or(bounds.height),
                x: prev.x.or(bounds.x),
                y: prev.y.or(bounds.y),
                maximized: true,
            });
        } else {
            current.window = Some(bounds);
        }
    } else if let Some(prev) = current.window {
        // Fields that could not be measured (e.g. compact mode below the minimum
        // size) keep their previously saved values.
        current.window = Some(WindowBounds {
            width: bounds.width.or(prev.width),
            height: bounds.height.or(prev.height),
            x: bounds.x.or(prev.x),
            y: bounds.y.or(prev.y),
            maximized: false,
        });
    } else {
        current.window = Some(bounds);
    }
    if let Ok(mut cached) = CACHED_WINDOW_BOUNDS.lock() {
        *cached = current.window.clone();
    }
    let _ = write_atomic_unlocked(&current);
}
