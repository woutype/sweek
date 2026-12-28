use crate::LogState;
use crate::core::CoreManager;
use crate::storage;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const RELEASE_DOWNLOAD_PREFIX: &str = "https://github.com/woutype/sweek/releases/download/";

#[derive(Default)]
pub struct PendingUpdateState(pub Mutex<Option<(PathBuf, String)>>);

#[derive(Debug, Clone)]
pub struct CheckedRelease {
    pub download_url: String,
    pub asset_name: String,
    pub expected_sha256: Option<String>,
}

#[derive(Default)]
pub struct CheckedUpdateState(pub Mutex<Option<CheckedRelease>>);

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
    #[cfg(target_os = "linux")]
    if std::env::var_os("APPIMAGE").is_some() {
        return true;
    }
    storage::is_portable_dir_active().is_some()
}

fn validate_asset_name(asset_name: &str) -> Result<String, String> {
    if asset_name.is_empty()
        || asset_name == "."
        || asset_name == ".."
        || !asset_name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(format!("Некорректное имя файла обновления: {asset_name}"));
    }
    Ok(asset_name.to_string())
}

fn validate_release_download_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Недопустимый источник обновления".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| "Некорректный URL обновления".to_string())?;
    if parsed.scheme() != "https"
        || parsed.host_str() != Some("github.com")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || !parsed.path().starts_with("/woutype/sweek/releases/download/")
    {
        return Err("Недопустимый источник обновления".to_string());
    }
    if !parsed.as_str().starts_with(RELEASE_DOWNLOAD_PREFIX) {
        return Err("Недопустимый источник обновления".to_string());
    }
    Ok(())
}

fn parse_sha256_for_asset(sums_text: &str, asset_name: &str) -> Option<String> {
    for line in sums_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.splitn(2, char::is_whitespace);
        let hash = parts.next()?.trim();
        let file_part = parts.next()?.trim().trim_start_matches('*');
        let file_base = Path::new(file_part)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(file_part);
        if hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()) && file_base == asset_name
        {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

async fn fetch_expected_sha256(
    client: &reqwest::Client,
    assets: &[GhAsset],
    asset_name: &str,
) -> Option<String> {
    let sums_asset = assets
        .iter()
        .find(|a| a.name == "SHA256SUMS.txt" || a.name == "SHA256SUMS")?;
    if validate_release_download_url(&sums_asset.browser_download_url).is_err() {
        return None;
    }
    let resp = client
        .get(&sums_asset.browser_download_url)
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    if resp.content_length().unwrap_or(0) > 64 * 1024 {
        return None;
    }
    let text = resp.text().await.ok()?;
    if text.len() > 64 * 1024 {
        return None;
    }
    parse_sha256_for_asset(&text, asset_name)
}

fn update_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_cache_dir()
        .ok()
        .or_else(|| {
            storage::data_file_path()
                .parent()
                .map(|p| p.join("cache"))
        })
        .ok_or_else(|| "Не удалось определить папку кеша для обновлений".to_string())?;
    let dir = base.join("updates");
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Не удалось создать папку кеша обновлений: {e}"))?;
    storage::set_private_dir_perms(&dir);
    Ok(dir)
}

fn cleanup_stale_update_files(app: &AppHandle, dir: &Path) {
    if let Some(pending) = app.try_state::<PendingUpdateState>() {
        if let Ok(mut guard) = pending.0.lock() {
            *guard = None;
        }
    }
    cleanup_stale_update_files_in_dir(dir);
}

fn cleanup_stale_update_files_in_dir(dir: &Path) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                let _ = fs::remove_dir_all(&p);
            } else {
                let _ = fs::remove_file(&p);
            }
        }
    }
}

/// Picks the matching asset from the official release artifacts:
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

    #[cfg(target_os = "macos")]
    {
        if portable {
            assets
                .iter()
                .find(|a| a.name.to_lowercase().contains("macos") && a.name.ends_with(".zip"))
                .or_else(|| assets.iter().find(|a| a.name.ends_with(".dmg")))
        } else {
            assets
                .iter()
                .find(|a| a.name.ends_with(".dmg"))
                .or_else(|| {
                    assets
                        .iter()
                        .find(|a| a.name.to_lowercase().contains("macos") && a.name.ends_with(".zip"))
                })
        }
    }

    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        let _ = (assets, portable);
        None
    }
}

pub async fn check_github_update(app: &AppHandle, logs: &LogState) -> Result<UpdateInfo, String> {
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

    let mut verified_download_url: Option<String> = None;
    let mut verified_asset_name: Option<String> = None;

    if let Some(asset) = chosen {
        if validate_release_download_url(&asset.browser_download_url).is_ok() {
            if let Ok(safe_name) = validate_asset_name(&asset.name) {
                let expected_sha256 =
                    fetch_expected_sha256(&client, &release.assets, &safe_name).await;
                if let Some(checked_state) = app.try_state::<CheckedUpdateState>() {
                    if let Ok(mut guard) = checked_state.0.lock() {
                        *guard = Some(CheckedRelease {
                            download_url: asset.browser_download_url.clone(),
                            asset_name: safe_name.clone(),
                            expected_sha256,
                        });
                    }
                }
                verified_download_url = Some(asset.browser_download_url.clone());
                verified_asset_name = Some(safe_name);
            }
        }
    }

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
        download_url: verified_download_url,
        asset_name: verified_asset_name,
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

/// Fail closed: nothing is installed unless it was checked and has a published SHA-256.
fn verified_sha256(
    checked: Option<&CheckedRelease>,
    download_url: &str,
    safe_name: &str,
) -> Result<String, String> {
    let checked = checked.ok_or_else(|| "Сначала проверьте наличие обновлений".to_string())?;
    if checked.download_url != download_url.trim() || checked.asset_name != safe_name {
        return Err("Параметры обновления не совпадают с проверенным релизом".to_string());
    }
    checked
        .expected_sha256
        .clone()
        .ok_or_else(|| "Не удалось получить SHA-256 релиза — установка отменена".to_string())
}

/// Downloads the selected release artifact with live progress events and stages it for restart.
pub async fn download_and_install_update(
    app: &AppHandle,
    download_url: &str,
    asset_name: &str,
    logs: &LogState,
) -> Result<(), String> {
    validate_release_download_url(download_url)?;
    let safe_name = validate_asset_name(asset_name)?;

    let expected_sha256 = {
        let checked_state = app
            .try_state::<CheckedUpdateState>()
            .ok_or_else(|| "Внутренняя ошибка состояния обновления".to_string())?;
        let guard = checked_state
            .0
            .lock()
            .map_err(|_| "Внутренняя ошибка состояния обновления".to_string())?;
        verified_sha256(guard.as_ref(), download_url, &safe_name)?
    };

    logs.push(format!("[Updater] Скачивание обновления {safe_name}..."));
    emit_update_progress(
        app,
        "downloading",
        0,
        format!("Подключение к GitHub Releases ({safe_name})..."),
    );

    let redirect_policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 6 {
            return attempt.error("Слишком много перенаправлений");
        }
        if attempt.url().scheme() != "https" {
            return attempt.error("Небезопасный редирект обновления (не HTTPS)");
        }
        attempt.follow()
    });

    let client = reqwest::Client::builder()
        .redirect(redirect_policy)
        .user_agent(format!("Sweek/{CURRENT_VERSION}"))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| format!("Ошибка HTTP-клиента: {e}"))?;

    let mut resp = client
        .get(download_url.trim())
        .send()
        .await
        .map_err(|e| format!("Не удалось скачать обновление: {e}"))?;

    if !resp.status().is_success() {
        let msg = format!("Ошибка загрузки обновления: HTTP {}", resp.status());
        emit_update_progress(app, "error", 0, msg.clone());
        return Err(msg);
    }

    let total_len = resp.content_length();
    let cache_dir = update_cache_dir(app)?;
    cleanup_stale_update_files(app, &cache_dir);

    let part_path = cache_dir.join(format!("{safe_name}.part"));
    let file_path = cache_dir.join(&safe_name);

    let file = {
        let mut opts = OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        opts.open(&part_path)
            .map_err(|e| format!("Не удалось создать файл обновления: {e}"))?
    };
    let mut writer = std::io::BufWriter::with_capacity(64 * 1024, file);
    let mut hasher = Sha256::new();

    let mut downloaded_bytes: usize = 0;
    let mut last_emit = Instant::now();
    let mut last_percent: u8 = 0;

    loop {
        let chunk = match resp.chunk().await {
            Ok(Some(c)) => c,
            Ok(None) => break,
            Err(e) => {
                drop(writer);
                let _ = fs::remove_file(&part_path);
                let msg = format!("Ошибка чтения файла обновления: {e}");
                emit_update_progress(app, "error", last_percent, msg.clone());
                return Err(msg);
            }
        };

        if let Err(e) = writer.write_all(&chunk) {
            drop(writer);
            let _ = fs::remove_file(&part_path);
            let msg = format!("Не удалось записать файл обновления: {e}");
            emit_update_progress(app, "error", last_percent, msg.clone());
            return Err(msg);
        }
        hasher.update(&chunk);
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
                    format!("Скачивание {safe_name}: {downloaded_mb:.1} / {total_mb:.1} МБ")
                }
                _ => format!("Скачивание {safe_name}: {downloaded_mb:.1} МБ"),
            };
            emit_update_progress(app, "downloading", percent, msg);
        }
    }

    if let Err(e) = writer.flush() {
        drop(writer);
        let _ = fs::remove_file(&part_path);
        return Err(format!("Не удалось сохранить файл обновления: {e}"));
    }
    drop(writer);

    let mut actual_hex = String::with_capacity(64);
    for b in hasher.finalize() {
        actual_hex.push_str(&format!("{b:02x}"));
    }
    if !actual_hex.eq_ignore_ascii_case(&expected_sha256) {
        let _ = fs::remove_file(&part_path);
        let msg = "Контрольная сумма SHA-256 обновления не совпала".to_string();
        emit_update_progress(app, "error", 0, msg.clone());
        return Err(msg);
    }
    logs.push("[Updater] Контрольная сумма SHA-256 подтверждена".to_string());

    fs::rename(&part_path, &file_path).map_err(|e| {
        let _ = fs::remove_file(&part_path);
        format!("Не удалось подготовить файл обновления: {e}")
    })?;
    storage::set_private_file_perms(&file_path);

    if let Some(pending) = app.try_state::<PendingUpdateState>() {
        if let Ok(mut guard) = pending.0.lock() {
            *guard = Some((file_path, safe_name));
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

    if !file_path.is_file() {
        return Err("Файл обновления не найден на диске. Скачайте обновление заново.".to_string());
    }

    let safe_name = validate_asset_name(&asset_name)?;
    emit_update_progress(app, "installing", 100, "Остановка прокси и установка обновления...");

    if let Some(cm) = app.try_state::<CoreManager>() {
        cm.stop(Some(logs));
    }

    if let Err(e) = apply_update_and_relaunch(&file_path, &safe_name) {
        // Keep the download for a retry and tell the UI that the core is now stopped.
        if let Some(pending) = app.try_state::<PendingUpdateState>() {
            if let Ok(mut guard) = pending.0.lock() {
                *guard = Some((file_path, safe_name));
            }
        }
        let _ = app.emit("core-stopped", ());
        return Err(e);
    }
    app.exit(0);
    Ok(())
}

/// Escapes a value for use inside a single-quoted PowerShell string.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn ps_quote(value: &str) -> String {
    value.replace('\'', "''")
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn build_windows_zip_update_script(
    pid: u32,
    zip_path: &Path,
    extract_dir: &Path,
    backup_dir: &Path,
    install_dir: &Path,
    exe_path: &Path,
) -> String {
    format!(
        "$ErrorActionPreference = 'Stop'; \
         $i = 0; while ($i -lt 150 -and (Get-Process -Id {pid} -ErrorAction SilentlyContinue)) {{ Start-Sleep -Milliseconds 100; $i++ }}; \
         if (Test-Path -LiteralPath '{ext}') {{ Remove-Item -LiteralPath '{ext}' -Recurse -Force }}; \
         if (Test-Path -LiteralPath '{bak}') {{ Remove-Item -LiteralPath '{bak}' -Recurse -Force }}; \
         Expand-Archive -LiteralPath '{zip}' -DestinationPath '{ext}' -Force; \
         $items = @(Get-ChildItem -LiteralPath '{ext}' -Force); \
         if ($items.Count -eq 0) {{ throw 'Empty update archive' }}; \
         New-Item -ItemType Directory -Path '{bak}' -Force | Out-Null; \
         try {{ \
           foreach ($item in $items) {{ \
             $existing = Join-Path '{dst}' $item.Name; \
             if (Test-Path -LiteralPath $existing) {{ Copy-Item -LiteralPath $existing -Destination '{bak}' -Recurse -Force }} \
           }}; \
           foreach ($item in $items) {{ \
             Copy-Item -LiteralPath $item.FullName -Destination '{dst}' -Recurse -Force \
           }} \
         }} catch {{ \
           Get-ChildItem -LiteralPath '{bak}' -Force -ErrorAction SilentlyContinue | ForEach-Object {{ Copy-Item -LiteralPath $_.FullName -Destination '{dst}' -Recurse -Force -ErrorAction SilentlyContinue }}; \
           Remove-Item -LiteralPath '{bak}' -Recurse -Force -ErrorAction SilentlyContinue; \
           Remove-Item -LiteralPath '{ext}' -Recurse -Force -ErrorAction SilentlyContinue; \
           throw \
         }}; \
         Remove-Item -LiteralPath '{bak}' -Recurse -Force -ErrorAction SilentlyContinue; \
         Remove-Item -LiteralPath '{ext}' -Recurse -Force -ErrorAction SilentlyContinue; \
         Remove-Item -LiteralPath '{zip}' -Force -ErrorAction SilentlyContinue; \
         Start-Process -FilePath '{exe}'",
        ext = ps_quote(&extract_dir.display().to_string()),
        bak = ps_quote(&backup_dir.display().to_string()),
        zip = ps_quote(&zip_path.display().to_string()),
        dst = ps_quote(&install_dir.display().to_string()),
        exe = ps_quote(&exe_path.display().to_string())
    )
}

fn apply_update_and_relaunch(file_path: &Path, asset_name: &str) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        let pid_str = std::process::id().to_string();

        if asset_name.ends_with(".AppImage") {
            if let Ok(mut meta) = fs::metadata(file_path).map(|m| m.permissions()) {
                meta.set_mode(0o755);
                let _ = fs::set_permissions(file_path, meta);
            }

            if let Ok(current_appimage) = std::env::var("APPIMAGE") {
                let script = r#"
old_pid="$1"
src="$2"
dst="$3"
i=0
while [ "$i" -lt 150 ] && kill -0 "$old_pid" 2>/dev/null; do
  sleep 0.1
  i=$((i + 1))
done
dst_dir="$(dirname "$dst")"
staged="$dst_dir/.$(basename "$dst").new.$$"
if cp -f "$src" "$staged" && chmod +x "$staged" && mv -f "$staged" "$dst"; then
  rm -f "$src"
else
  rm -f "$staged"
fi
nohup "$dst" >/dev/null 2>&1 &
"#;
                Command::new("sh")
                    .args(["-c", script, "sweek-update", &pid_str])
                    .arg(file_path)
                    .arg(&current_appimage)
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
            let script = r#"
old_pid="$1"
deb="$2"
exe="$3"
i=0
while [ "$i" -lt 150 ] && kill -0 "$old_pid" 2>/dev/null; do
  sleep 0.1
  i=$((i + 1))
done
if pkexec dpkg -i "$deb"; then
  rm -f "$deb"
  nohup "$exe" >/dev/null 2>&1 &
else
  rc=$?
  nohup "$exe" >/dev/null 2>&1 &
  exit "$rc"
fi
"#;
            Command::new("sh")
                .args(["-c", script, "sweek-deb-update", &pid_str])
                .arg(file_path)
                .arg(&relaunch)
                .spawn()
                .map_err(|e| format!("Не удалось запустить установщик .deb: {e}"))?;
            return Ok(());
        }

        Err(format!("Неподдерживаемый формат пакета: {asset_name}"))
    }

    #[cfg(target_os = "windows")]
    {
        let pid = std::process::id();

        if asset_name.ends_with(".exe") {
            let current = std::env::current_exe()
                .map(|p| ps_quote(&p.display().to_string()))
                .unwrap_or_default();
            let ps_script = format!(
                "$ErrorActionPreference = 'Stop'; \
                 $i = 0; while ($i -lt 150 -and (Get-Process -Id {pid} -ErrorAction SilentlyContinue)) {{ Start-Sleep -Milliseconds 100; $i++ }}; \
                 $proc = Start-Process -FilePath '{inst}' -ArgumentList '/S' -Wait -PassThru; \
                 if ($proc.ExitCode -ne 0) {{ throw \"Installer exited with $($proc.ExitCode)\" }}; \
                 Remove-Item -LiteralPath '{inst}' -Force -ErrorAction SilentlyContinue; \
                 $exe = '{cur}'; if (-not $exe -or -not (Test-Path -LiteralPath $exe)) {{ $exe = Join-Path $env:LOCALAPPDATA 'Sweek\\Sweek.exe' }}; \
                 if (Test-Path -LiteralPath $exe) {{ Start-Process -FilePath $exe }}",
                inst = ps_quote(&file_path.display().to_string()),
                cur = current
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
            let extract_dir = file_path
                .parent()
                .map(|p| p.join("extracted"))
                .unwrap_or_else(|| std::env::temp_dir().join("sweek-update-extracted"));
            let backup_dir = file_path
                .parent()
                .map(|p| p.join("backup"))
                .unwrap_or_else(|| std::env::temp_dir().join("sweek-update-backup"));

            let ps_script = build_windows_zip_update_script(
                pid,
                file_path,
                &extract_dir,
                &backup_dir,
                install_dir,
                &exe,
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

    #[cfg(target_os = "macos")]
    {
        let pid_str = std::process::id().to_string();
        let current_app = std::env::current_exe()
            .ok()
            .and_then(|exe| {
                exe.ancestors()
                    .find(|p| p.extension().and_then(|e| e.to_str()) == Some("app"))
                    .map(Path::to_path_buf)
            })
            .unwrap_or_else(|| PathBuf::from("/Applications/Sweek.app"));

        if asset_name.ends_with(".zip") {
            let extract_dir = file_path
                .parent()
                .map(|p| p.join("extracted"))
                .unwrap_or_else(|| std::env::temp_dir().join("sweek-update-extracted"));
            let script = r#"
old_pid="$1"
zip="$2"
ext="$3"
dst_app="$4"
i=0
while [ "$i" -lt 150 ] && kill -0 "$old_pid" 2>/dev/null; do
  sleep 0.1
  i=$((i + 1))
done
rm -rf "$ext" && mkdir -p "$ext"
ditto -x -k "$zip" "$ext" || exit 1
new_app="$(find "$ext" -maxdepth 3 -name 'Sweek.app' -type d | head -n 1)"
if [ -n "$new_app" ] && [ -w "$(dirname "$dst_app")" ] && ditto "$new_app" "$dst_app.new"; then
  rm -rf "$dst_app.bak"
  if [ -d "$dst_app" ] && ! mv "$dst_app" "$dst_app.bak"; then
    rm -rf "$dst_app.new"
    exit 1
  fi
  if mv "$dst_app.new" "$dst_app"; then
    rm -rf "$dst_app.bak" "$ext" "$zip"
    open -n "$dst_app"
    exit 0
  else
    rm -rf "$dst_app" "$dst_app.new"
    if [ -d "$dst_app.bak" ]; then
      mv "$dst_app.bak" "$dst_app"
    fi
    exit 1
  fi
else
  rm -rf "$dst_app.new"
  open "$zip"
fi
"#;
            Command::new("sh")
                .args(["-c", script, "sweek-macos-zip-update", &pid_str])
                .arg(file_path)
                .arg(&extract_dir)
                .arg(&current_app)
                .spawn()
                .map_err(|e| format!("Не удалось запустить обновление macOS ZIP: {e}"))?;
            return Ok(());
        }

        if asset_name.ends_with(".dmg") {
            let mount_dir = file_path
                .parent()
                .map(|p| p.join("mnt"))
                .unwrap_or_else(|| std::env::temp_dir().join("sweek-update-mnt"));
            let script = r#"
old_pid="$1"
dmg="$2"
mnt="$3"
dst_app="$4"
i=0
while [ "$i" -lt 150 ] && kill -0 "$old_pid" 2>/dev/null; do
  sleep 0.1
  i=$((i + 1))
done
if [ -w "$(dirname "$dst_app")" ]; then
  mkdir -p "$mnt"
  if hdiutil attach "$dmg" -nobrowse -quiet -mountpoint "$mnt"; then
    attached=1
    cleanup_dmg() {
      if [ "$attached" = "1" ]; then
        hdiutil detach "$mnt" -quiet || hdiutil detach "$mnt" -force -quiet || true
        attached=0
      fi
    }
    trap cleanup_dmg EXIT INT TERM
    if [ -d "$mnt/Sweek.app" ] && ditto "$mnt/Sweek.app" "$dst_app.new"; then
      rm -rf "$dst_app.bak"
      if [ -d "$dst_app" ] && ! mv "$dst_app" "$dst_app.bak"; then
        rm -rf "$dst_app.new"
        cleanup_dmg
        exit 1
      fi
      if mv "$dst_app.new" "$dst_app"; then
        rm -rf "$dst_app.bak"
        cleanup_dmg
        rm -rf "$mnt" "$dmg"
        open -n "$dst_app"
        exit 0
      else
        rm -rf "$dst_app" "$dst_app.new"
        if [ -d "$dst_app.bak" ]; then
          mv "$dst_app.bak" "$dst_app"
        fi
        cleanup_dmg
        exit 1
      fi
    fi
    rm -rf "$dst_app.new"
    cleanup_dmg
    exit 1
  fi
fi
open "$dmg"
"#;
            Command::new("sh")
                .args(["-c", script, "sweek-macos-dmg-update", &pid_str])
                .arg(file_path)
                .arg(&mount_dir)
                .arg(&current_app)
                .spawn()
                .map_err(|e| format!("Не удалось запустить обновление macOS DMG: {e}"))?;
            return Ok(());
        }

        Err(format!("Неподдерживаемый формат обновления: {asset_name}"))
    }

    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        let _ = (file_path, asset_name);
        Err("Автообновление поддерживается на Linux, Windows и macOS".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_release_urls_and_asset_names() {
        assert!(validate_asset_name("Sweek-Linux-x64.deb").is_ok());
        assert!(validate_asset_name("../evil").is_err());
        assert!(validate_asset_name("foo/bar").is_err());
        assert!(validate_asset_name("foo bar").is_err());

        assert!(validate_release_download_url(
            "https://github.com/woutype/sweek/releases/download/v0.2.5/Sweek-Linux-x64.deb"
        )
        .is_ok());
        assert!(validate_release_download_url(
            "https://evil.example.com/Sweek-Linux-x64.deb"
        )
        .is_err());
        assert!(validate_release_download_url(
            "http://github.com/woutype/sweek/releases/download/v0.2.5/a.deb"
        )
        .is_err());
        assert!(validate_release_download_url(
            "https://user:pass@github.com/woutype/sweek/releases/download/v0.2.5/a.deb"
        )
        .is_err());
        assert!(validate_release_download_url(
            "https://github.com/woutype/sweek/releases/download/../../other/repo/evil.zip"
        )
        .is_err());
    }

    #[test]
    fn builds_windows_zip_update_script_with_literal_path_and_rollback() {
        let script = build_windows_zip_update_script(
            4242,
            Path::new(r"C:\Users\O'Brien\AppData\Local\Sweek\updates\Sweek[1].zip"),
            Path::new(r"C:\Users\O'Brien\AppData\Local\Sweek\updates\extracted"),
            Path::new(r"C:\Users\O'Brien\AppData\Local\Sweek\updates\backup"),
            Path::new(r"C:\Program Files\Sweek"),
            Path::new(r"C:\Program Files\Sweek\Sweek.exe"),
        );
        assert!(script.contains("$ErrorActionPreference = 'Stop'"));
        assert!(script.contains("-LiteralPath"));
        assert!(script.contains("O''Brien"));
        assert!(script.contains("try {"));
        assert!(script.contains("} catch {"));
        assert!(script.contains("Get-Process -Id 4242"));
    }

    #[test]
    fn refuses_unverified_or_mismatched_updates() {
        let url = "https://github.com/woutype/sweek/releases/download/v9.9.9/a.deb";
        let mut release = CheckedRelease {
            download_url: url.to_string(),
            asset_name: "a.deb".to_string(),
            expected_sha256: Some("ab".repeat(32)),
        };
        assert!(verified_sha256(None, url, "a.deb").is_err());
        assert!(verified_sha256(Some(&release), &format!("{url}x"), "a.deb").is_err());
        assert!(verified_sha256(Some(&release), url, "b.deb").is_err());
        assert_eq!(verified_sha256(Some(&release), url, "a.deb"), Ok("ab".repeat(32)));

        release.expected_sha256 = None;
        assert!(verified_sha256(Some(&release), url, "a.deb").is_err());
    }

    #[test]
    fn parses_sha256sums() {
        let txt = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef  Sweek-Linux-x64.deb\n";
        assert_eq!(
            parse_sha256_for_asset(txt, "Sweek-Linux-x64.deb").as_deref(),
            Some("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
        );
        assert!(parse_sha256_for_asset(txt, "other.deb").is_none());
    }
}
