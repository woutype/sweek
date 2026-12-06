use crate::LogState;
use crate::core::CoreManager;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Default)]
pub struct PendingUpdateState(pub Mutex<Option<(PathBuf, String)>>);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressPayload {
    pub stage: String, // "downloading" | "ready" | "installing" | "error"
    pub percent: u8,
    pub message: String,
}

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const GITHUB_LATEST_RELEASE_URL: &str = "https://api.github.com/repos/woutype/sweek/releases/latest";
pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    html_url: String,
    body: Option<String>,
    assets: Vec<GhAsset>,
}

#[derive(Debug, Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub has_update: bool,
    pub current_version: String,
    pub latest_version: String,
    pub release_url: String,
    pub download_url: Option<String>,
    pub asset_name: Option<String>,
    pub notes: Option<String>,
}

fn parse_semver(v: &str) -> (u64, u64, u64) {
    let cleaned = v.trim().trim_start_matches('v').trim_start_matches('V');
    let mut parts = cleaned.split('.');
    let major = parts
        .next()
        .and_then(|s| s.split('-').next())
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let minor = parts
        .next()
        .and_then(|s| s.split('-').next())
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let patch = parts
        .next()
        .and_then(|s| s.split('-').next())
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    (major, minor, patch)
}

fn is_newer(latest: &str, current: &str) -> bool {
    parse_semver(latest) > parse_semver(current)
}

fn is_portable_mode() -> bool {
    if std::env::var_os("APPIMAGE").is_some() {
        return true;
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join("portable").exists() || dir.join("data").is_dir() {
                return true;
            }
        }
    }
    false
}

/// Picks the matching asset from the 4 official release artifacts:
/// 1) Sweek-Linux-x64.deb
/// 2) Sweek-Linux-x64-Portable.AppImage
/// 3) Sweek-Windows-x64-Setup.exe
/// 4) Sweek-Windows-x64-Portable.zip
fn select_asset(assets: &[GhAsset]) -> Option<&GhAsset> {
    let portable = is_portable_mode();

    #[cfg(target_os = "linux")]
    {
        if portable {
            assets
                .iter()
                .find(|a| a.name.ends_with(".AppImage"))
                .or_else(|| assets.iter().find(|a| a.name.ends_with(".deb")))
        } else {
            assets
                .iter()
                .find(|a| a.name.ends_with(".deb"))
                .or_else(|| assets.iter().find(|a| a.name.ends_with(".AppImage")))
        }
    }

    #[cfg(target_os = "windows")]
    {
        if portable {
            assets
                .iter()
                .find(|a| a.name.to_lowercase().contains("portable") && a.name.ends_with(".zip"))
                .or_else(|| assets.iter().find(|a| a.name.ends_with(".exe")))
        } else {
            assets
                .iter()
                .find(|a| a.name.ends_with(".exe"))
                .or_else(|| assets.iter().find(|a| a.name.ends_with(".zip")))
        }
    }

    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        let _ = (assets, portable);
        None
    }
}

pub async fn check_github_update(logs: &LogState) -> Result<UpdateInfo, String> {
    let client = reqwest::Client::builder()
        .user_agent(format!("Sweek/{CURRENT_VERSION}"))
        .timeout(Duration::from_secs(10))
        .connect_timeout(Duration::from_secs(6))
        .build()
        .map_err(|e| format!("Ошибка HTTP-клиента: {e}"))?;

    let resp = client
        .get(GITHUB_LATEST_RELEASE_URL)
        .send()
        .await
        .map_err(|e| format!("Нет доступа к GitHub: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("GitHub API вернул статус {}", resp.status()));
    }

    let release: GhRelease = resp
        .json()
        .await
        .map_err(|e| format!("Ошибка разбора релиза GitHub: {e}"))?;

    let latest_clean = release
        .tag_name
        .trim()
        .trim_start_matches('v')
        .trim_start_matches('V')
        .to_string();
    let has_update = is_newer(&latest_clean, CURRENT_VERSION);
    let chosen = select_asset(&release.assets);

    if has_update {
        logs.push(format!(
            "[Updater] Найдено обновление: v{latest_clean} (текущая v{CURRENT_VERSION})"
        ));
    } else {
        logs.push(format!(
            "[Updater] Установлена актуальная версия v{CURRENT_VERSION}"
        ));
    }

    Ok(UpdateInfo {
        has_update,
        current_version: CURRENT_VERSION.to_string(),
        latest_version: latest_clean,
        release_url: release.html_url,
        download_url: chosen.map(|a| a.browser_download_url.clone()),
        asset_name: chosen.map(|a| a.name.clone()),
        notes: release.body,
    })
}

fn emit_update_progress(app: &AppHandle, stage: &str, percent: u8, message: impl Into<String>) {
    let _ = app.emit(
        "update-progress",
        UpdateProgressPayload {
            stage: stage.to_string(),
            percent,
            message: message.into(),
        },
    );
}

/// Downloads the selected release artifact with live progress events and stages it for restart.
pub async fn download_and_install_update(
    app: &AppHandle,
    download_url: &str,
    asset_name: &str,
    logs: &LogState,
) -> Result<(), String> {
    logs.push(format!("[Updater] Скачивание обновления {asset_name}..."));
    emit_update_progress(
        app,
        "downloading",
        0,
        format!("Подключение к GitHub Releases ({asset_name})..."),
    );

    let client = reqwest::Client::builder()
        .user_agent(format!("Sweek/{CURRENT_VERSION}"))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| format!("Ошибка HTTP-клиента: {e}"))?;

    let mut resp = client
        .get(download_url)
        .send()
        .await
        .map_err(|e| format!("Не удалось скачать обновление: {e}"))?;

    if !resp.status().is_success() {
        let msg = format!("Ошибка загрузки обновления: HTTP {}", resp.status());
        emit_update_progress(app, "error", 0, msg.clone());
        return Err(msg);
    }

    let total_len = resp.content_length();
    let temp_dir = std::env::temp_dir().join("sweek-update");
    let _ = fs::create_dir_all(&temp_dir);
    // The asset name comes from the GitHub API: keep only the bare file name so it
    // can never escape the temp directory.
    let safe_name = std::path::Path::new(asset_name)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty() && *n != "." && *n != "..")
        .ok_or_else(|| format!("Некорректное имя файла обновления: {asset_name}"))?
        .to_string();
    let file_path = temp_dir.join(&safe_name);
    let file = fs::File::create(&file_path)
        .map_err(|e| format!("Не удалось создать файл обновления: {e}"))?;
    let mut writer = std::io::BufWriter::with_capacity(64 * 1024, file);

    let mut downloaded_bytes: usize = 0;
    let mut last_emit = Instant::now();
    let mut last_percent: u8 = 0;

    while let Some(chunk) = resp.chunk().await.map_err(|e| {
        let msg = format!("Ошибка чтения файла обновления: {e}");
        emit_update_progress(app, "error", last_percent, msg.clone());
        msg
    })? {
        use std::io::Write;
        writer.write_all(&chunk).map_err(|e| {
            let msg = format!("Не удалось записать файл обновления: {e}");
            emit_update_progress(app, "error", last_percent, msg.clone());
            msg
        })?;
        downloaded_bytes += chunk.len();

        let percent = match total_len {
            Some(total) if total > 0 => {
                ((downloaded_bytes as f64 / total as f64) * 100.0).min(99.0) as u8
            }
            _ => (last_percent + 1).min(95),
        };

        if percent != last_percent || last_emit.elapsed() >= Duration::from_millis(120) {
            last_percent = percent;
            last_emit = Instant::now();
            let downloaded_mb = downloaded_bytes as f64 / (1024.0 * 1024.0);
            let msg = match total_len {
                Some(total) if total > 0 => {
                    let total_mb = total as f64 / (1024.0 * 1024.0);
                    format!("Скачивание {asset_name}: {downloaded_mb:.1} / {total_mb:.1} МБ")
                }
                _ => format!("Скачивание {asset_name}: {downloaded_mb:.1} МБ"),
            };
            emit_update_progress(app, "downloading", percent, msg);
        }
    }

    use std::io::Write;
    writer
        .flush()
        .map_err(|e| format!("Не удалось сохранить файл обновления: {e}"))?;
    drop(writer);

    if let Some(pending) = app.try_state::<PendingUpdateState>() {
        if let Ok(mut guard) = pending.0.lock() {
            *guard = Some((file_path, asset_name.to_string()));
        }
    }

    logs.push(format!(
        "[Updater] Загрузка завершена ({} КБ), готово к перезапуску",
        downloaded_bytes / 1024
    ));
    emit_update_progress(
        app,
        "ready",
        100,
        "Загрузка завершена — нажмите «Перезагрузить приложение»",
    );

    Ok(())
}

/// Applies a previously downloaded update, stops sing-box cleanly, and relaunches Sweek.
pub fn apply_pending_update(app: &AppHandle, logs: &LogState) -> Result<(), String> {
    let pending_pair = app
        .try_state::<PendingUpdateState>()
        .and_then(|s| s.0.lock().ok().and_then(|mut g| g.take()));

    let Some((file_path, asset_name)) = pending_pair else {
        return Err("Нет скачанного обновления для установки".to_string());
    };

    emit_update_progress(app, "installing", 100, "Остановка прокси и установка обновления...");

    if let Some(cm) = app.try_state::<CoreManager>() {
        cm.stop(Some(logs));
    }

    apply_update_and_relaunch(&file_path, &asset_name)?;
    app.exit(0);
    Ok(())
}

/// Escapes a value for use inside a single-quoted PowerShell string.
#[cfg(target_os = "windows")]
fn ps_quote(value: &str) -> String {
    value.replace('\'', "''")
}

fn apply_update_and_relaunch(file_path: &PathBuf, asset_name: &str) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;

        if asset_name.ends_with(".AppImage") {
            if let Ok(mut meta) = fs::metadata(file_path).map(|m| m.permissions()) {
                meta.set_mode(0o755);
                let _ = fs::set_permissions(file_path, meta);
            }

            if let Ok(current_appimage) = std::env::var("APPIMAGE") {
                let script = format!(
                    "sleep 1.2 && mv -f \"{}\" \"{}\" && chmod +x \"{}\" && nohup \"{}\" >/dev/null 2>&1 &",
                    file_path.display(),
                    current_appimage,
                    current_appimage,
                    current_appimage
                );
                Command::new("sh")
                    .args(["-c", &script])
                    .spawn()
                    .map_err(|e| format!("Не удалось запустить обновление AppImage: {e}"))?;
                return Ok(());
            }

            // Fallback: launch downloaded AppImage directly
            Command::new(file_path)
                .spawn()
                .map_err(|e| format!("Не удалось запустить новый AppImage: {e}"))?;
            return Ok(());
        }

        if asset_name.ends_with(".deb") {
            let relaunch = std::env::current_exe()
                .map(|p| p.display().to_string())
                .unwrap_or_else(|_| "sweek".to_string());
            let script = format!(
                "sleep 0.8 && pkexec dpkg -i \"{}\" && nohup \"{}\" >/dev/null 2>&1 &",
                file_path.display(),
                relaunch
            );
            Command::new("sh")
                .args(["-c", &script])
                .spawn()
                .map_err(|e| format!("Не удалось запустить установщик .deb: {e}"))?;
            return Ok(());
        }

        Err(format!("Неподдерживаемый формат пакета: {asset_name}"))
    }

    #[cfg(target_os = "windows")]
    {
        if asset_name.ends_with(".exe") {
            // NSIS silent update + relaunch
            // Relaunch the exe that is running now (works for per-user and per-machine installs);
            // fall back to the default per-user location.
            let current = std::env::current_exe()
                .map(|p| ps_quote(&p.display().to_string()))
                .unwrap_or_default();
            let ps_script = format!(
                "Start-Sleep -Seconds 1; Start-Process -FilePath '{}' -ArgumentList '/S' -Wait; $exe = '{}'; if (-not $exe -or -not (Test-Path $exe)) {{ $exe = Join-Path $env:LOCALAPPDATA 'Sweek\\Sweek.exe' }}; if (Test-Path $exe) {{ Start-Process $exe }}",
                ps_quote(&file_path.display().to_string()),
                current
            );
            Command::new("powershell")
                .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &ps_script])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Не удалось запустить установщик обновления: {e}"))?;
            return Ok(());
        }

        if asset_name.ends_with(".zip") {
            let exe = std::env::current_exe()
                .map_err(|e| format!("Не удалось определить путь к Sweek.exe: {e}"))?;
            let install_dir = exe
                .parent()
                .ok_or_else(|| "Не удалось определить папку установки".to_string())?;
            let extract_dir = std::env::temp_dir().join("sweek-update-extracted");

            let ps_script = format!(
                "Start-Sleep -Seconds 2; \
                 if (Test-Path '{ext}') {{ Remove-Item -Recurse -Force '{ext}' }}; \
                 Expand-Archive -Path '{zip}' -DestinationPath '{ext}' -Force; \
                 Get-ChildItem -Path '{ext}' -Force | ForEach-Object {{ Copy-Item -Path $_.FullName -Destination '{dst}' -Recurse -Force }}; \
                 Start-Process -FilePath '{exe}'",
                ext = ps_quote(&extract_dir.display().to_string()),
                zip = ps_quote(&file_path.display().to_string()),
                dst = ps_quote(&install_dir.display().to_string()),
                exe = ps_quote(&exe.display().to_string())
            );

            Command::new("powershell")
                .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &ps_script])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Не удалось запустить portable-обновление: {e}"))?;
            return Ok(());
        }

        Err(format!("Неподдерживаемый формат обновления: {asset_name}"))
    }

    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        let _ = (file_path, asset_name);
        Err("Автообновление поддерживается на Linux и Windows".to_string())
    }
}
