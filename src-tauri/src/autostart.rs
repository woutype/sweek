use std::fs;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(target_os = "windows")]
use std::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Syncs OS autostart registration on Linux (~/.config/autostart/sweek.desktop)
/// and Windows (HKCU\...\Run or Task Scheduler with highest privileges when always_admin is enabled).
pub fn sync_autostart(enabled: bool, always_admin: bool) {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };

    #[cfg(target_os = "linux")]
    {
        let _ = always_admin;
        // Inside an AppImage `current_exe` points to a temporary mount
        // (/tmp/.mount_XXXX) that disappears after exit; use the AppImage itself.
        let exe = std::env::var_os("APPIMAGE")
            .map(std::path::PathBuf::from)
            .filter(|p| p.is_file())
            .unwrap_or(exe);
        if let Some(base) = directories::BaseDirs::new() {
            let autostart_dir = base.config_dir().join("autostart");
            let desktop_file = autostart_dir.join("sweek.desktop");
            // Remove legacy capitalized duplicate if present
            let _ = fs::remove_file(autostart_dir.join("Sweek.desktop"));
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
        let exe_quoted = format!("\"{}\"", exe.display());

        if enabled && always_admin {
            // Remove standard Run key (UAC blocks elevated apps in Run) and use Task Scheduler
            let _ = Command::new("reg")
                .args(["delete", key, "/v", "Sweek", "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            let _ = Command::new("schtasks")
                .args([
                    "/Create",
                    "/TN",
                    "Sweek",
                    "/TR",
                    &exe_quoted,
                    "/SC",
                    "ONLOGON",
                    "/RL",
                    "HIGHEST",
                    "/F",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        } else if enabled {
            let _ = Command::new("schtasks")
                .args(["/Delete", "/TN", "Sweek", "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            let _ = Command::new("reg")
                .args(["add", key, "/v", "Sweek", "/t", "REG_SZ", "/d", &exe_quoted, "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        } else {
            let _ = Command::new("reg")
                .args(["delete", key, "/v", "Sweek", "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            let _ = Command::new("schtasks")
                .args(["/Delete", "/TN", "Sweek", "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
    }

    #[cfg(target_os = "macos")]
    {
        let _ = always_admin;
        if let Some(user_dirs) = directories::UserDirs::new() {
            let agents_dir = user_dirs.home_dir().join("Library").join("LaunchAgents");
            let plist_path = agents_dir.join("app.sweek.client.plist");
            if enabled {
                let _ = fs::create_dir_all(&agents_dir);
                let plist = format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>app.sweek.client</string>
  <key>ProgramArguments</key>
  <array>
    <string>{}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
"#,
                    exe.display()
                );
                let _ = fs::write(plist_path, plist);
            } else {
                let _ = fs::remove_file(plist_path);
            }
        }
    }
}
