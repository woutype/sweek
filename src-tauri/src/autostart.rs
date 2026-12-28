#[cfg(unix)]
use std::fs;
use std::sync::Mutex;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(target_os = "windows")]
use std::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

static AUTOSTART_SYNC_LOCK: Mutex<()> = Mutex::new(());

/// Escapes an executable path for use inside double quotes in an XDG `.desktop` `Exec=` line.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn escape_desktop_exec(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for ch in path.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '$' => out.push_str("\\$"),
            '`' => out.push_str("\\`"),
            '%' => out.push_str("%%"),
            _ => out.push(ch),
        }
    }
    out
}

/// Escapes text for safe inclusion inside an XML element (macOS LaunchAgent plist).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn escape_xml_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Syncs OS autostart registration on Linux (~/.config/autostart/sweek.desktop),
/// Windows (HKCU\...\Run or Task Scheduler with highest privileges when always_admin is enabled),
/// and macOS (~/Library/LaunchAgents/app.sweek.client.plist).
pub fn sync_autostart(enabled: bool, always_admin: bool) -> Result<(), String> {
    let _guard = AUTOSTART_SYNC_LOCK.lock().ok();
    let exe = std::env::current_exe()
        .map_err(|e| format!("Не удалось определить путь к приложению: {e}"))?;

    #[cfg(target_os = "linux")]
    {
        let _ = always_admin;
        // Inside an AppImage `current_exe` points to a temporary mount
        // (/tmp/.mount_XXXX) that disappears after exit; use the AppImage itself.
        let exe = std::env::var_os("APPIMAGE")
            .map(std::path::PathBuf::from)
            .filter(|p| p.is_file())
            .unwrap_or(exe);
        let base = directories::BaseDirs::new()
            .ok_or_else(|| "Не удалось определить папку конфигурации автозапуска".to_string())?;
        let autostart_dir = base.config_dir().join("autostart");
        let desktop_file = autostart_dir.join("sweek.desktop");
        // Remove legacy capitalized duplicate if present
        let _ = fs::remove_file(autostart_dir.join("Sweek.desktop"));
        if enabled {
            fs::create_dir_all(&autostart_dir)
                .map_err(|e| format!("Не удалось создать папку автозапуска: {e}"))?;
            let escaped_exec = escape_desktop_exec(&exe.to_string_lossy());
            let content = format!(
                "[Desktop Entry]\nType=Application\nName=Sweek\nComment=Sweek VPN & Proxy Client\nExec=\"{escaped_exec}\"\nTerminal=false\nStartupNotify=false\nX-GNOME-Autostart-enabled=true\n"
            );
            fs::write(desktop_file, content)
                .map_err(|e| format!("Не удалось записать файл автозапуска: {e}"))?;
        } else if desktop_file.exists() {
            fs::remove_file(desktop_file)
                .map_err(|e| format!("Не удалось удалить файл автозапуска: {e}"))?;
        }
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        let exe_quoted = format!("\"{}\"", exe.display());

        if enabled && always_admin {
            // Remove standard Run key (UAC blocks elevated apps in Run) and use Task Scheduler
            let _ = Command::new("reg")
                .args(["delete", key, "/v", "Sweek", "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            let out = Command::new("schtasks")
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
                .output()
                .map_err(|e| format!("Не удалось запустить schtasks: {e}"))?;
            if !out.status.success() {
                let err_txt = String::from_utf8_lossy(&out.stderr).trim().to_string();
                let detail = if err_txt.is_empty() {
                    String::from_utf8_lossy(&out.stdout).trim().to_string()
                } else {
                    err_txt
                };
                return Err(format!(
                    "Не удалось настроить автозапуск с правами администратора (schtasks): {detail}"
                ));
            }
        } else if enabled {
            let _ = Command::new("schtasks")
                .args(["/Delete", "/TN", "Sweek", "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            let out = Command::new("reg")
                .args(["add", key, "/v", "Sweek", "/t", "REG_SZ", "/d", &exe_quoted, "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| format!("Не удалось запустить reg.exe: {e}"))?;
            if !out.status.success() {
                return Err("Не удалось добавить запись автозапуска в реестр Windows".to_string());
            }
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
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        let _ = always_admin;
        let user_dirs = directories::UserDirs::new()
            .ok_or_else(|| "Не удалось определить домашнюю папку".to_string())?;
        let agents_dir = user_dirs.home_dir().join("Library").join("LaunchAgents");
        let plist_path = agents_dir.join("app.sweek.client.plist");
        if enabled {
            fs::create_dir_all(&agents_dir)
                .map_err(|e| format!("Не удалось создать папку LaunchAgents: {e}"))?;
            let escaped_exe = escape_xml_text(&exe.to_string_lossy());
            let plist = format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>app.sweek.client</string>
  <key>ProgramArguments</key>
  <array>
    <string>{escaped_exe}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
"#
            );
            fs::write(plist_path, plist)
                .map_err(|e| format!("Не удалось записать LaunchAgent plist: {e}"))?;
        } else if plist_path.exists() {
            fs::remove_file(plist_path)
                .map_err(|e| format!("Не удалось удалить LaunchAgent plist: {e}"))?;
        }
        Ok(())
    }
}
