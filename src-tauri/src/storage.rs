use crate::models::{AppData, WindowBounds};
use directories::ProjectDirs;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static STORAGE_LOCK: Mutex<()> = Mutex::new(());
static CACHED_WINDOW_BOUNDS: Mutex<Option<WindowBounds>> = Mutex::new(None);

pub fn set_private_dir_perms(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
    }
    #[cfg(not(unix))]
    let _ = path;
}

pub fn set_private_file_perms(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    let _ = path;
}

pub fn write_private_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(path)?;
    file.write_all(bytes)?;
    file.sync_all().ok();
    set_private_file_perms(path);
    Ok(())
}

/// Resolves the directory next to the distributable binary/bundle for portable mode:
/// - Linux AppImage: parent directory of `$APPIMAGE`
/// - macOS `.app`: parent directory of the `*.app` bundle when inside `*.app/Contents/MacOS`
/// - Windows / other: parent directory of `current_exe()`
pub fn portable_base_dir() -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    {
        if let Some(appimage) = std::env::var_os("APPIMAGE").filter(|v| !v.is_empty()) {
            let p = PathBuf::from(appimage);
            if let Some(parent) = p.parent().filter(|par| !par.as_os_str().is_empty()) {
                return Some(parent.to_path_buf());
            }
        }
    }

    let exe_path = std::env::current_exe().ok()?;

    #[cfg(target_os = "macos")]
    {
        if let Some(app_bundle) = exe_path
            .ancestors()
            .find(|p| p.extension().and_then(|e| e.to_str()) == Some("app"))
        {
            if let Some(parent) = app_bundle.parent() {
                return Some(parent.to_path_buf());
            }
        }
    }

    exe_path.parent().map(Path::to_path_buf)
}

/// Returns `Some(base_dir)` when portable mode is enabled via `data/` dir or `portable` marker file.
pub fn is_portable_dir_active() -> Option<PathBuf> {
    let base_dir = portable_base_dir()?;
    let portable_dir = base_dir.join("data");
    let portable_marker = base_dir.join("portable");
    if portable_dir.is_dir() || portable_marker.exists() {
        Some(base_dir)
    } else {
        None
    }
}

/// Returns the data file path.
/// Portable mode: if a `data` directory or `portable` marker file exists next to the executable
/// (or AppImage / `.app` bundle), stores `sweek.json` inside that portable `data/` folder.
pub fn data_file_path() -> PathBuf {
    if let Some(base_dir) = is_portable_dir_active() {
        let portable_dir = base_dir.join("data");
        let _ = fs::create_dir_all(&portable_dir);
        set_private_dir_perms(&portable_dir);
        return portable_dir.join("sweek.json");
    }

    if let Some(proj_dirs) = ProjectDirs::from("app", "sweek", "Sweek") {
        let dir = proj_dirs.config_dir();
        let _ = fs::create_dir_all(dir);
        set_private_dir_perms(dir);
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

/// Parses the data file, tolerating the UTF-8 BOM that some editors (Notepad) add.
fn decode_app_data(bytes: &[u8]) -> serde_json::Result<AppData> {
    serde_json::from_slice(bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes))
}

fn load_unlocked() -> AppData {
    let path = data_file_path();
    // Read raw bytes: a file with broken encoding must be backed up too, not silently dropped.
    if let Ok(raw) = fs::read(&path) {
        match decode_app_data(&raw) {
            Ok(data) => return data,
            Err(_) if !raw.iter().all(u8::is_ascii_whitespace) => {
                // Keep a copy of the unreadable file: the next save would otherwise
                // silently replace the user's proxies and settings with defaults.
                let backup = path.with_extension("json.corrupt.bak");
                let _ = write_private_file(&backup, &raw);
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
        set_private_dir_perms(parent);
    }
    let tmp_path = path.with_extension("json.tmp");
    let json =
        serde_json::to_string_pretty(data).map_err(|e| format!("Failed to serialize data: {e}"))?;
    write_private_file(&tmp_path, json.as_bytes())
        .map_err(|e| format!("Failed to write temp data file: {e}"))?;
    fs::rename(&tmp_path, &path).map_err(|e| format!("Failed to commit data file: {e}"))?;
    set_private_file_perms(&path);
    Ok(())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_data_file_with_bom_and_rejects_broken_bytes() {
        let data = decode_app_data(b"\xEF\xBB\xBF{\"activeProxyId\":\"a\"}").expect("bom");
        assert_eq!(data.active_proxy_id.as_deref(), Some("a"));
        assert!(decode_app_data(b"\xFF\xFE{}").is_err());
    }
}
