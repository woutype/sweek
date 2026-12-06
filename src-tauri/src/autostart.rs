use std::fs;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(target_os = "windows")]
use std::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Syncs OS autostart registration on Linux (~/.config/autostart/sweek.desktop)
/// and Windows (HKCU\Software\Microsoft\Windows\CurrentVersion\Run).
pub fn sync_autostart(enabled: bool) {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };

    #[cfg(target_os = "linux")]
    {
        // Inside an AppImage `current_exe` points to a temporary mount
        // (/tmp/.mount_XXXX) that disappears after exit; use the AppImage itself.
        let exe = std::env::var_os("APPIMAGE")
            .map(std::path::PathBuf::from)
            .filter(|p| p.is_file())
            .unwrap_or(exe);
        if let Some(base) = directories::BaseDirs::new() {
            let autostart_dir = base.config_dir().join("autostart");
            let desktop_file = autostart_dir.join("sweek.desktop");
            if enabled {
                let _ = fs::create_dir_all(&autostart_dir);
                let content = format!(
                    "[Desktop Entry]\nType=Application\nName=Sweek\nComment=Sweek VPN & Proxy Client\nExec=\"{}\"\nTerminal=false\nStartupNotify=false\nX-GNOME-Autostart-enabled=true\n",
                    exe.display()
                );
                let _ = fs::write(desktop_file, content);
            } else {
                let _ = fs::remove_file(desktop_file);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        let _ = fs::metadata(&exe);
        let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        if enabled {
            let val = format!("\"{}\"", exe.display());
            let _ = Command::new("reg")
                .args(["add", key, "/v", "Sweek", "/t", "REG_SZ", "/d", &val, "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        } else {
            let _ = Command::new("reg")
                .args(["delete", key, "/v", "Sweek", "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
    }
}
