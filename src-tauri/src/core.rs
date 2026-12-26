use crate::LogState;
use crate::models::{AppSettings, ProxyItem};
use crate::storage;
use crate::sysproxy;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::io::{BufRead, BufReader};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

fn clash_http_client() -> Option<&'static reqwest::Client> {
    static CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(2))
                .build()
                .ok()
        })
        .as_ref()
}

fn clash_stream_client() -> Option<&'static reqwest::Client> {
    static STREAM_CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();
    STREAM_CLIENT
        .get_or_init(|| reqwest::Client::builder().no_proxy().build().ok())
        .as_ref()
}

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrafficPayload {
    pub up: u64,
    pub down: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionEntry {
    pub id: String,
    pub host: String,
    pub port: String,
    pub network: String,
    pub inbound_type: String,
    pub chains: Vec<String>,
    pub process: String,
    pub upload: u64,
    pub download: u64,
    pub start: String,
}

struct RunningCore {
    child: Child,
    system_proxy_enabled: bool,
    clash_api_port: u16,
    started_at_ms: u64,
    stop_flag: Arc<std::sync::atomic::AtomicBool>,
}

fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn stop_running_core(to_stop: Option<RunningCore>) -> bool {
    if let Some(mut running) = to_stop {
        running
            .stop_flag
            .store(true, std::sync::atomic::Ordering::Relaxed);
        if running.system_proxy_enabled {
            sysproxy::disable_system_proxy();
        }
        let _ = running.child.kill();
        let _ = running.child.wait();
        true
    } else {
        // Defensive cleanup in case System Proxy was left enabled
        sysproxy::disable_system_proxy();
        false
    }
}

pub struct CoreManager {
    inner: Mutex<Option<RunningCore>>,
}

impl CoreManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }

    pub fn clash_port(&self) -> Option<u16> {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(core) = guard.as_mut() {
                if let Ok(None) = core.child.try_wait() {
                    return Some(core.clash_api_port);
                }
            }
        }
        None
    }

    /// Returns `Some(started_at_ms)` if sing-box is currently running.
    pub fn status(&self) -> Option<u64> {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(core) = guard.as_mut() {
                if let Ok(None) = core.child.try_wait() {
                    return Some(core.started_at_ms);
                }
            }
        }
        None
    }

    /// Synchronously stops sing-box and resets OS System Proxy (for app exit).
    pub fn stop(&self, logs: Option<&LogState>) {
        let to_stop = self.inner.lock().ok().and_then(|mut g| g.take());
        if stop_running_core(to_stop) {
            if let Some(l) = logs {
                l.push("[Core] Ядро sing-box остановлено, системные настройки очищены");
            }
        }
    }

    /// Asynchronously stops sing-box and resets OS System Proxy without blocking UI/async threads.
    pub async fn stop_async(&self, logs: Option<&LogState>) {
        let to_stop = self.inner.lock().ok().and_then(|mut g| g.take());
        let stopped = tokio::task::spawn_blocking(move || stop_running_core(to_stop))
            .await
            .unwrap_or(false);
        if stopped {
            if let Some(l) = logs {
                l.push("[Core] Ядро sing-box остановлено, системные настройки очищены");
            }
        }
    }

    /// Starts sing-box with the selected SOCKS5 proxy and settings.
    pub async fn start(
        &self,
        app: &AppHandle,
        proxy: &ProxyItem,
        settings: &AppSettings,
        logs: &LogState,
    ) -> Result<(), String> {
        // Ensure any previous session is stopped first without blocking tokio worker
        self.stop_async(None).await;

        #[cfg(target_os = "windows")]
        if settings.capture_mode == "tun" && !crate::elevation::is_elevated() {
            logs.push("[TUN] Требуются права администратора — запрос UAC...".to_string());
            return Err("NEEDS_ELEVATION".to_string());
        }

        if !is_port_available(settings.local_port) {
            let suggested = suggest_free_port(settings.local_port);
            logs.push(format!(
                "[Core] Ошибка: локальный порт {} уже занят другой программой (рекомендуемый: {suggested})",
                settings.local_port
            ));
            return Err(format!("PORT_IN_USE:{}:{suggested}", settings.local_port));
        }

        let base_bin = resolve_singbox_binary(app)?;
        let exec_bin = if settings.capture_mode == "tun" {
            let app_clone = app.clone();
            let base_clone = base_bin.clone();
            tokio::task::spawn_blocking(move || {
                let mut buffered_logs = Vec::new();
                let res = prepare_tun_binary_buffered(&base_clone, &mut buffered_logs);
                if let Some(ls) = app_clone.try_state::<LogState>() {
                    for msg in buffered_logs {
                        ls.push(msg);
                    }
                }
                res
            })
            .await
            .map_err(|e| format!("Ошибка подготовки TUN: {e}"))??
        } else {
            base_bin
        };

        let clash_api_port = pick_free_port().unwrap_or(19091);
        let config_path = runtime_config_path()?;

        #[cfg(target_os = "windows")]
        {
            let bin_for_cleanup = exec_bin.clone();
            let _ = tokio::task::spawn_blocking(move || {
                cleanup_orphaned_singbox_windows(&bin_for_cleanup);
            })
            .await;
        }

        let max_attempts = if cfg!(target_os = "windows") && settings.capture_mode == "tun" {
            2
        } else {
            1
        };

        let mut child_opt: Option<Child> = None;
        let mut last_exit_err: Option<String> = None;
        let fallback_iface = format!("SweekTun_{}", std::process::id() % 10000);

        for attempt in 0..max_attempts {
            let iface_override = if attempt == 1 {
                logs.push(format!(
                    "[TUN] Интерфейс SweekTun занят, повторный запуск с {fallback_iface}..."
                ));
                Some(fallback_iface.as_str())
            } else {
                None
            };

            let config_json =
                build_singbox_config_with_iface(proxy, settings, clash_api_port, iface_override);
            let serialized = serde_json::to_string_pretty(&config_json)
                .map_err(|e| format!("Ошибка генерации конфига: {e}"))?;
            fs::write(&config_path, serialized)
                .map_err(|e| format!("Не удалось записать конфиг sing-box: {e}"))?;

            if attempt == 0 {
                logs.push(format!(
                    "[Core] Запуск sing-box ({}) -> {}:{} (режим: {}/{})",
                    exec_bin.display(),
                    proxy.host,
                    proxy.port,
                    settings.capture_mode,
                    settings.routing_mode
                ));
            }

            let mut cmd = Command::new(&exec_bin);
            cmd.args(["run", "-c"])
                .arg(&config_path)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());

            #[cfg(target_os = "windows")]
            {
                cmd.creation_flags(CREATE_NO_WINDOW);
            }

            let mut child = cmd
                .spawn()
                .map_err(|e| format!("Не удалось запустить sing-box: {e}"))?;

            // Forward stderr & stdout lines into Sweek's kernel log buffer
            if let Some(stderr) = child.stderr.take() {
                let app_clone = app.clone();
                std::thread::spawn(move || {
                    let reader = BufReader::new(stderr);
                    for line in reader.lines().map_while(Result::ok) {
                        if let Some(ls) = app_clone.try_state::<LogState>() {
                            ls.push(format!("[sing-box] {line}"));
                        }
                    }
                });
            }
            if let Some(stdout) = child.stdout.take() {
                let app_clone = app.clone();
                std::thread::spawn(move || {
                    let reader = BufReader::new(stdout);
                    for line in reader.lines().map_while(Result::ok) {
                        if let Some(ls) = app_clone.try_state::<LogState>() {
                            ls.push(format!("[sing-box] {line}"));
                        }
                    }
                });
            }

            // Wait up to ~4s for local mixed port to come up (or catch immediate exit).
            let addr = format!("127.0.0.1:{}", settings.local_port);
            let mut ready = false;
            let mut exited_status = None;
            for _ in 0..40 {
                tokio::time::sleep(Duration::from_millis(100)).await;
                if let Ok(Some(status)) = child.try_wait() {
                    exited_status = Some(status);
                    break;
                }
                if matches!(
                    tokio::time::timeout(
                        Duration::from_millis(80),
                        tokio::net::TcpStream::connect(&addr),
                    )
                    .await,
                    Ok(Ok(_))
                ) {
                    ready = true;
                    break;
                }
            }

            if ready {
                child_opt = Some(child);
                break;
            }

            if let Some(status) = exited_status {
                let hint = if settings.capture_mode == "tun" {
                    #[cfg(target_os = "windows")]
                    {
                        "Для режима TUN на Windows запустите Sweek от имени администратора или переключите перехват на System Proxy."
                    }
                    #[cfg(target_os = "linux")]
                    {
                        "Не удалось поднять интерфейс TUN (проверьте права администратора или переключитесь на System Proxy)."
                    }
                    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
                    {
                        "Не удалось поднять TUN."
                    }
                } else {
                    "Проверьте свободен ли локальный порт в Настройках и откройте Логи ядра."
                };
                last_exit_err = Some(format!("sing-box завершился с кодом {status}. {hint}"));
                if attempt + 1 < max_attempts {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    continue;
                }
            } else {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "Локальный порт {} не ответил вовремя. Проверьте Логи ядра.",
                    settings.local_port
                ));
            }
        }

        let child = match child_opt {
            Some(c) => c,
            None => {
                return Err(last_exit_err
                    .unwrap_or_else(|| "Не удалось запустить ядро sing-box.".to_string()));
            }
        };

        // Enable OS System Proxy if selected (offloaded to blocking pool)
        let mut sys_proxy_on = false;
        if settings.capture_mode == "system_proxy" {
            let local_port = settings.local_port;
            let lan_bypass = settings.lan_bypass;
            let res = tokio::task::spawn_blocking(move || {
                sysproxy::enable_system_proxy(local_port, lan_bypass)
            })
            .await
            .map_err(|e| format!("Ошибка включения системного прокси: {e}"))?;

            if let Err(e) = res {
                logs.push(format!("[SysProxy] Предупреждение: {e}"));
            } else {
                sys_proxy_on = true;
                logs.push(format!(
                    "[SysProxy] Системный прокси включён на 127.0.0.1:{local_port}",
                ));
            }
        } else {
            logs.push("[TUN] Виртуальный сетевой интерфейс sweek0 активен".to_string());
        }

        let stop_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_flag_clone = stop_flag.clone();

        if let Ok(mut guard) = self.inner.lock() {
            *guard = Some(RunningCore {
                child,
                system_proxy_enabled: sys_proxy_on,
                clash_api_port,
                started_at_ms: now_unix_ms(),
                stop_flag,
            });
        }

        // Spawn live Clash API traffic reader (`GET /traffic` streams JSON lines every 1s)
        let app_handle = app.clone();
        tokio::spawn(async move {
            stream_clash_traffic(app_handle, clash_api_port, stop_flag_clone).await;
        });

        Ok(())
    }
}

pub async fn fetch_connections(clash_port: u16) -> Vec<ConnectionEntry> {
    let url = format!("http://127.0.0.1:{clash_port}/connections");
    let Some(client) = clash_http_client() else {
        return Vec::new();
    };

    let Ok(resp) = client.get(&url).send().await else {
        return Vec::new();
    };
    let Ok(json) = resp.json::<Value>().await else {
        return Vec::new();
    };

    let Some(arr) = json.get("connections").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    arr.iter()
        .filter_map(|item| {
            let id = item.get("id")?.as_str()?.to_string();
            let meta = item.get("metadata")?;
            let host_str = meta
                .get("host")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .or_else(|| meta.get("destinationIP").and_then(|v| v.as_str()))
                .unwrap_or("")
                .to_string();
            if host_str.is_empty() {
                return None;
            }
            let port = meta
                .get("destinationPort")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let network = meta
                .get("network")
                .and_then(|v| v.as_str())
                .unwrap_or("tcp")
                .to_string();
            let inbound_type = meta
                .get("type")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let process = meta
                .get("processPath")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let chains = item
                .get("chains")
                .and_then(|v| v.as_array())
                .map(|c| {
                    c.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let upload = item.get("upload").and_then(|v| v.as_u64()).unwrap_or(0);
            let download = item.get("download").and_then(|v| v.as_u64()).unwrap_or(0);
            let start = item
                .get("start")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            Some(ConnectionEntry {
                id,
                host: host_str,
                port,
                network,
                inbound_type,
                chains,
                process,
                upload,
                download,
                start,
            })
        })
        .collect()
}

pub async fn close_all_connections(clash_port: u16) {
    let url = format!("http://127.0.0.1:{clash_port}/connections");
    if let Some(client) = clash_http_client() {
        let _ = client.delete(&url).send().await;
    }
}

async fn stream_clash_traffic(
    app: AppHandle,
    clash_port: u16,
    stop_flag: Arc<std::sync::atomic::AtomicBool>,
) {
    let url = format!("http://127.0.0.1:{clash_port}/traffic");
    let Some(client) = clash_stream_client() else {
        return;
    };

    while !stop_flag.load(std::sync::atomic::Ordering::Relaxed) {
        let mut resp_opt = None;
        for _ in 0..6 {
            if stop_flag.load(std::sync::atomic::Ordering::Relaxed) {
                return;
            }
            if let Ok(r) = client.get(&url).send().await {
                resp_opt = Some(r);
                break;
            }
            tokio::time::sleep(Duration::from_millis(120)).await;
        }

        if let Some(mut resp) = resp_opt {
            let mut line_buf = String::new();
            while !stop_flag.load(std::sync::atomic::Ordering::Relaxed) {
                match resp.chunk().await {
                    Ok(Some(bytes)) => {
                        if let Ok(text) = std::str::from_utf8(&bytes) {
                            line_buf.push_str(text);
                            while let Some(pos) = line_buf.find('\n') {
                                let line = line_buf[..pos].trim();
                                if !line.is_empty() {
                                    if let Ok(sample) = serde_json::from_str::<TrafficPayload>(line) {
                                        let _ = app.emit("core-traffic", sample);
                                    }
                                }
                                line_buf.drain(..=pos);
                            }
                            if line_buf.len() > 16 * 1024 {
                                line_buf.clear();
                            }
                        }
                    }
                    _ => break,
                }
            }
        }

        if stop_flag.load(std::sync::atomic::Ordering::Relaxed) {
            return;
        }

        // Only stop & notify UI if sing-box actually exited; otherwise wait briefly and reconnect.
        let still_running = app
            .try_state::<CoreManager>()
            .map(|cm| cm.status().is_some())
            .unwrap_or(false);

        if !still_running {
            if let Some(cm) = app.try_state::<CoreManager>() {
                cm.stop_async(app.try_state::<LogState>().as_deref()).await;
                let _ = app.emit("core-stopped", ());
            }
            return;
        }

        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

fn is_port_available(port: u16) -> bool {
    std::net::TcpListener::bind(("127.0.0.1", port)).is_ok()
}

fn suggest_free_port(current: u16) -> u16 {
    let next = current.saturating_add(1).max(1024);
    for candidate in [next, 10809, 20808, 10810] {
        if candidate != current && is_port_available(candidate) {
            return candidate;
        }
    }
    pick_free_port().unwrap_or(20808)
}

pub fn pick_free_port() -> Option<u16> {
    std::net::TcpListener::bind("127.0.0.1:0")
        .ok()
        .and_then(|l| l.local_addr().ok())
        .map(|a| a.port())
}

fn runtime_config_path() -> Result<PathBuf, String> {
    let data_file = storage::data_file_path();
    let dir = data_file
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    fs::create_dir_all(&dir).map_err(|e| format!("Не удалось создать рабочую папку: {e}"))?;
    Ok(dir.join("runtime-singbox.json"))
}

/// Resolves bundled sing-box binary across dev, portable, AppImage, deb, macOS, and Windows builds.
pub fn resolve_singbox_binary(app: &AppHandle) -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    #[cfg(target_os = "windows")]
    let names = [
        "sing-box.exe",
        "sing-box-x86_64-pc-windows-msvc.exe",
        "sing-box-x86_64-pc-windows-gnu.exe",
    ];
    #[cfg(target_os = "macos")]
    let names = [
        "sing-box",
        "sing-box-aarch64-apple-darwin",
        "sing-box-x86_64-apple-darwin",
    ];
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let names = ["sing-box", "sing-box-x86_64-unknown-linux-gnu"];

    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            for name in names {
                candidates.push(exe_dir.join(name));
                candidates.push(exe_dir.join("binaries").join(name));
            }
        }
    }

    if let Ok(res_dir) = app.path().resource_dir() {
        for name in names {
            candidates.push(res_dir.join(name));
            candidates.push(res_dir.join("binaries").join(name));
        }
    }

    // Development workspace fallback (`src-tauri/binaries/...`)
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
    for name in names {
        candidates.push(manifest_dir.join(name));
    }

    for path in candidates {
        if path.is_file() {
            return Ok(path);
        }
    }

    Err("Встроенное ядро sing-box не найдено в пакете приложения".to_string())
}

/// On Linux, TUN creation requires CAP_NET_ADMIN.
/// Copies sing-box to Sweek's local data dir and grants `cap_net_admin,cap_net_raw,cap_net_bind_service+ep`
/// via `pkexec setcap` ONCE so Sweek can start/stop TUN cleanly without repeated password prompts.
fn prepare_tun_binary_buffered(base_bin: &Path, logs: &mut Vec<String>) -> Result<PathBuf, String> {
    #[cfg(target_os = "linux")]
    {
        // If already running as root, base_bin can create TUN directly
        if is_linux_root() {
            return Ok(base_bin.to_path_buf());
        }

        let data_dir = storage::data_file_path()
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        let bin_dir = data_dir.join("bin");
        fs::create_dir_all(&bin_dir)
            .map_err(|e| format!("Не удалось создать папку bin для TUN: {e}"))?;
        let local_bin = bin_dir.join("sing-box");

        let need_copy = match (fs::metadata(base_bin), fs::metadata(&local_bin)) {
            (Ok(src_m), Ok(dst_m)) => {
                let src_newer = match (src_m.modified(), dst_m.modified()) {
                    (Ok(src_t), Ok(dst_t)) => src_t > dst_t,
                    _ => false,
                };
                src_m.len() != dst_m.len() || src_newer
            }
            _ => true,
        };

        if need_copy {
            fs::copy(base_bin, &local_bin)
                .map_err(|e| format!("Не удалось подготовить ядро для TUN: {e}"))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if let Ok(meta) = fs::metadata(&local_bin) {
                    let mut perms = meta.permissions();
                    perms.set_mode(0o755);
                    let _ = fs::set_permissions(&local_bin, perms);
                }
            }
        }

        let polkit_marker = bin_dir.join(".tun_polkit_v1");
        let needs_polkit = Path::new("/etc/polkit-1").exists() && !polkit_marker.exists();

        if has_linux_net_admin_cap(&local_bin) && !needs_polkit {
            return Ok(local_bin);
        }

        logs.push(
            "[TUN] Запрос прав администратора (pkexec) для однократной настройки TUN и маршрутов..."
                .to_string(),
        );

        let setcap_bin = if Path::new("/usr/sbin/setcap").exists() {
            "/usr/sbin/setcap"
        } else if Path::new("/sbin/setcap").exists() {
            "/sbin/setcap"
        } else {
            "setcap"
        };

        let setup_script = r#"
"$1" cap_net_admin,cap_net_raw,cap_net_bind_service=+ep "$2" || exit 1
if [ -d /etc/polkit-1/rules.d ]; then
  cat <<'EOF' > /etc/polkit-1/rules.d/50-sweek-tun.rules
/* Allow active local sessions to configure TUN DNS and default route for Sweek */
polkit.addRule(function(action, subject) {
    if ((action.id.indexOf("org.freedesktop.resolve1.") === 0 ||
         action.id.indexOf("org.freedesktop.network1.") === 0) &&
        subject.local && subject.active) {
        return polkit.Result.YES;
    }
});
EOF
  chmod 644 /etc/polkit-1/rules.d/50-sweek-tun.rules
fi
"#;

        let status = Command::new("pkexec")
            .args(["sh", "-c", setup_script, "sweek-tun-setup", setcap_bin])
            .arg(&local_bin)
            .status()
            .map_err(|e| {
                format!("Не удалось вызвать pkexec для настройки TUN ({e}). Переключитесь на System Proxy.")
            })?;

        if !status.success() {
            return Err(
                "Выдача прав для TUN отменена. Вы можете использовать режим System Proxy без прав администратора."
                    .to_string(),
            );
        }

        let _ = fs::write(&polkit_marker, b"1");
        logs.push("[TUN] Права CAP_NET_ADMIN и правило Polkit успешно настроены".to_string());
        Ok(local_bin)
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = logs;
        Ok(base_bin.to_path_buf())
    }
}

#[cfg(target_os = "linux")]
fn is_linux_root() -> bool {
    Command::new("id")
        .arg("-u")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim() == "0")
        .unwrap_or(false)
}

#[cfg(target_os = "linux")]
fn has_linux_net_admin_cap(bin: &Path) -> bool {
    let getcap_bin = if Path::new("/usr/sbin/getcap").exists() {
        "/usr/sbin/getcap"
    } else if Path::new("/sbin/getcap").exists() {
        "/sbin/getcap"
    } else {
        "getcap"
    };

    Command::new(getcap_bin)
        .arg(bin)
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|out| out.contains("cap_net_admin"))
        .unwrap_or(false)
}

struct ClassifiedRules {
    domains: Vec<String>,
    domain_suffixes: Vec<String>,
    ip_cidrs: Vec<String>,
}

fn classify_rule_list(entries: &[String]) -> ClassifiedRules {
    let mut domains = Vec::new();
    let mut domain_suffixes = Vec::new();
    let mut ip_cidrs = Vec::new();

    for raw in entries {
        let item = raw.trim().to_lowercase();
        if item.is_empty() {
            continue;
        }
        if item.contains('/') {
            if let Some(cidr) = normalize_cidr(&item) {
                ip_cidrs.push(cidr);
                continue;
            }
        }
        if let Ok(ip) = item.trim_matches(|c| c == '[' || c == ']').parse::<IpAddr>() {
            let suffix = if ip.is_ipv4() { "32" } else { "128" };
            ip_cidrs.push(format!("{ip}/{suffix}"));
            continue;
        }
        let Some(domain) = normalize_rule_domain(&item) else {
            // Invalid entry (typo, URL fragment, ...): skip it instead of letting
            // sing-box reject the whole config and refuse to start.
            continue;
        };
        if domain == "localhost" {
            domains.push(domain);
        } else {
            domain_suffixes.push(domain);
        }
    }

    ClassifiedRules {
        domains,
        domain_suffixes,
        ip_cidrs,
    }
}

/// Returns a canonical `ip/prefix` string or `None` when the entry is not a valid CIDR.
fn normalize_cidr(item: &str) -> Option<String> {
    let (ip_part, prefix_part) = item.split_once('/')?;
    let ip = ip_part
        .trim()
        .trim_matches(|c| c == '[' || c == ']')
        .parse::<IpAddr>()
        .ok()?;
    let prefix = prefix_part.trim().parse::<u8>().ok()?;
    let max = if ip.is_ipv4() { 32 } else { 128 };
    if prefix > max {
        return None;
    }
    Some(format!("{ip}/{prefix}"))
}

/// Normalizes user-entered domain rules: strips scheme, path, port and wildcard
/// prefixes. Returns `None` for entries that cannot be a domain name.
fn normalize_rule_domain(item: &str) -> Option<String> {
    let mut value = item.trim();
    if let Some(idx) = value.find("://") {
        value = &value[idx + 3..];
    }
    if let Some(idx) = value.find(|c| c == '/' || c == '?' || c == '#') {
        value = &value[..idx];
    }
    if let Some(idx) = value.rfind('@') {
        value = &value[idx + 1..];
    }
    if let Some((host, port)) = value.rsplit_once(':') {
        if !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) {
            value = host;
        }
    }
    let cleaned = value
        .trim_start_matches("*.")
        .trim_start_matches('.')
        .trim_end_matches('.');
    if cleaned.is_empty()
        || !cleaned
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.' || c == '_' || !c.is_ascii())
        || cleaned.contains("..")
    {
        return None;
    }
    Some(cleaned.to_string())
}

/// Builds a clean, validated sing-box v1.14 JSON configuration.
#[cfg(target_os = "windows")]
fn cleanup_orphaned_singbox_windows(exec_bin: &Path) {
    let target = exec_bin.display().to_string().replace('\'', "''");
    let script = format!(
        "Get-CimInstance Win32_Process -Filter \"Name='sing-box.exe'\" -ErrorAction SilentlyContinue | \
         Where-Object {{ $_.ExecutablePath -eq '{target}' }} | \
         ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}"
    );
    let _ = Command::new("powershell")
        .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
}

const AD_TRACKER_DOMAINS: &[&str] = &[
    "doubleclick.net",
    "googlesyndication.com",
    "googleadservices.com",
    "google-analytics.com",
    "googletagmanager.com",
    "adservice.google.com",
    "pagead2.googlesyndication.com",
    "an.yandex.ru",
    "mc.yandex.ru",
    "adfox.ru",
    "yabs.yandex.ru",
    "ads.vk.com",
    "top-fwz1.mail.ru",
    "ad.mail.ru",
    "r.mail.ru",
    "facebook.net",
    "ads-twitter.com",
    "ads.tiktok.com",
    "analytics.tiktok.com",
    "taboola.com",
    "outbrain.com",
    "criteo.com",
    "criteo.net",
    "adnxs.com",
    "pubmatic.com",
    "rubiconproject.com",
    "openx.net",
    "casalemedia.com",
    "smartadserver.com",
    "amazon-adsystem.com",
    "appsflyer.com",
    "adjust.com",
    "branch.io",
    "amplitude.com",
    "mixpanel.com",
    "hotjar.com",
    "scorecardresearch.com",
    "quantserve.com",
    "moatads.com",
    "adsrvr.org",
    "unityads.unity3d.com",
    "vungle.com",
    "applovin.com",
    "chartboost.com",
    "inmobi.com",
    "mopub.com",
    "flurry.com",
    "bugsnag.com",
    "sentry.io",
];

fn build_tls_object(proxy: &ProxyItem) -> Option<Value> {
    let sec = proxy.security.as_deref().unwrap_or("none").to_lowercase();
    if sec != "tls" && sec != "reality" {
        return None;
    }

    let mut tls = serde_json::Map::new();
    tls.insert("enabled".to_string(), json!(true));

    let sni = proxy
        .sni
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(proxy.host.trim());
    if !sni.is_empty() {
        tls.insert("server_name".to_string(), json!(sni));
    }

    if proxy.insecure == Some(true) {
        tls.insert("insecure".to_string(), json!(true));
    }

    if let Some(alpn_raw) = proxy.alpn.as_deref() {
        let alpns: Vec<&str> = alpn_raw
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        if !alpns.is_empty() {
            tls.insert("alpn".to_string(), json!(alpns));
        }
    }

    let fp = proxy
        .fingerprint
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(if sec == "reality" { Some("chrome") } else { None });
    if let Some(fingerprint) = fp {
        tls.insert(
            "utls".to_string(),
            json!({
                "enabled": true,
                "fingerprint": fingerprint
            }),
        );
    }

    if sec == "reality" {
        let mut reality = serde_json::Map::new();
        reality.insert("enabled".to_string(), json!(true));
        if let Some(pbk) = proxy.public_key.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            reality.insert("public_key".to_string(), json!(pbk));
        }
        if let Some(sid) = proxy.short_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            reality.insert("short_id".to_string(), json!(sid));
        }
        tls.insert("reality".to_string(), Value::Object(reality));
    }

    Some(Value::Object(tls))
}

fn build_transport_object(proxy: &ProxyItem) -> Option<Value> {
    let tr = proxy.transport.as_deref().unwrap_or("tcp").to_lowercase();
    match tr.as_str() {
        "ws" => {
            let mut obj = serde_json::Map::new();
            obj.insert("type".to_string(), json!("ws"));
            if let Some(path) = proxy.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                obj.insert("path".to_string(), json!(path));
            }
            if let Some(hh) = proxy
                .host_header
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                obj.insert("headers".to_string(), json!({ "Host": hh }));
            }
            Some(Value::Object(obj))
        }
        "grpc" => {
            let mut obj = serde_json::Map::new();
            obj.insert("type".to_string(), json!("grpc"));
            if let Some(sn) = proxy.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                obj.insert("service_name".to_string(), json!(sn));
            }
            Some(Value::Object(obj))
        }
        "http" => {
            let mut obj = serde_json::Map::new();
            obj.insert("type".to_string(), json!("http"));
            if let Some(path) = proxy.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                obj.insert("path".to_string(), json!(path));
            }
            if let Some(hh) = proxy
                .host_header
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                obj.insert("host".to_string(), json!([hh]));
            }
            Some(Value::Object(obj))
        }
        _ => None,
    }
}

/// Builds a sing-box outbound JSON object for any supported protocol.
pub fn build_proxy_outbound(proxy: &ProxyItem) -> Value {
    let proto = proxy.protocol.trim().to_lowercase();
    let mut obj = serde_json::Map::new();
    obj.insert("tag".to_string(), json!("proxy"));
    obj.insert("server".to_string(), json!(proxy.host.trim()));
    obj.insert("server_port".to_string(), json!(proxy.port));

    match proto.as_str() {
        "http" => {
            obj.insert("type".to_string(), json!("http"));
            if let Some(user) = proxy.username.as_deref().filter(|s| !s.is_empty()) {
                obj.insert("username".to_string(), json!(user));
            }
            if let Some(pass) = proxy.password.as_deref().filter(|s| !s.is_empty()) {
                obj.insert("password".to_string(), json!(pass));
            }
            if let Some(tls) = build_tls_object(proxy) {
                obj.insert("tls".to_string(), tls);
            }
        }
        "vless" => {
            obj.insert("type".to_string(), json!("vless"));
            if let Some(uuid) = proxy.uuid.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                obj.insert("uuid".to_string(), json!(uuid));
            }
            if let Some(flow) = proxy.flow.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                obj.insert("flow".to_string(), json!(flow));
            }
            if let Some(tls) = build_tls_object(proxy) {
                obj.insert("tls".to_string(), tls);
            }
            if let Some(tr) = build_transport_object(proxy) {
                obj.insert("transport".to_string(), tr);
            }
        }
        "vmess" => {
            obj.insert("type".to_string(), json!("vmess"));
            if let Some(uuid) = proxy.uuid.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                obj.insert("uuid".to_string(), json!(uuid));
            }
            let cipher = proxy
                .method
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("auto");
            obj.insert("security".to_string(), json!(cipher));
            if let Some(tls) = build_tls_object(proxy) {
                obj.insert("tls".to_string(), tls);
            }
            if let Some(tr) = build_transport_object(proxy) {
                obj.insert("transport".to_string(), tr);
            }
        }
        "trojan" => {
            obj.insert("type".to_string(), json!("trojan"));
            if let Some(pass) = proxy.password.as_deref().filter(|s| !s.is_empty()) {
                obj.insert("password".to_string(), json!(pass));
            }
            if let Some(tls) = build_tls_object(proxy) {
                obj.insert("tls".to_string(), tls);
            }
            if let Some(tr) = build_transport_object(proxy) {
                obj.insert("transport".to_string(), tr);
            }
        }
        "shadowsocks" => {
            obj.insert("type".to_string(), json!("shadowsocks"));
            let method = proxy
                .method
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("aes-256-gcm");
            obj.insert("method".to_string(), json!(method));
            if let Some(pass) = proxy.password.as_deref().filter(|s| !s.is_empty()) {
                obj.insert("password".to_string(), json!(pass));
            }
        }
        _ => {
            // Default: SOCKS5
            obj.insert("type".to_string(), json!("socks"));
            obj.insert("version".to_string(), json!("5"));
            if let Some(user) = proxy.username.as_deref().filter(|s| !s.is_empty()) {
                obj.insert("username".to_string(), json!(user));
            }
            if let Some(pass) = proxy.password.as_deref().filter(|s| !s.is_empty()) {
                obj.insert("password".to_string(), json!(pass));
            }
        }
    }

    Value::Object(obj)
}

pub fn build_singbox_config_with_iface(
    proxy: &ProxyItem,
    settings: &AppSettings,
    clash_api_port: u16,
    tun_iface_override: Option<&str>,
) -> Value {
    // 1. DNS servers
    let mut dns_servers: Vec<Value> = Vec::new();
    match settings.dns_server.as_str() {
        "google" => {
            dns_servers.push(json!({
                "type": "https",
                "tag": "dns-remote",
                "server": "8.8.8.8",
                "detour": "proxy"
            }));
        }
        "system" => {
            dns_servers.push(json!({
                "type": "local",
                "tag": "dns-remote"
            }));
        }
        _ => {
            dns_servers.push(json!({
                "type": "https",
                "tag": "dns-remote",
                "server": "1.1.1.1",
                "detour": "proxy"
            }));
        }
    }
    dns_servers.push(json!({
        "type": "local",
        "tag": "dns-direct"
    }));

    // 2. Inbounds
    let mut inbounds: Vec<Value> = vec![json!({
        "type": "mixed",
        "tag": "mixed-in",
        "listen": "127.0.0.1",
        "listen_port": settings.local_port
    })];

    if settings.capture_mode == "tun" {
        let default_iface = if cfg!(target_os = "windows") {
            "SweekTun"
        } else if cfg!(target_os = "macos") {
            "utun199"
        } else {
            "sweek0"
        };
        let iface = tun_iface_override.unwrap_or(default_iface);
        inbounds.push(json!({
            "type": "tun",
            "tag": "tun-in",
            "interface_name": iface,
            "address": ["172.19.0.1/30"],
            "mtu": 9000,
            "auto_route": true,
            "strict_route": true,
            "stack": "mixed"
        }));
    }

    // 3. Outbounds
    let proxy_out = build_proxy_outbound(proxy);

    let outbounds = vec![
        proxy_out,
        json!({
            "type": "direct",
            "tag": "direct"
        }),
    ];

    // 4. Routing & DNS rules (Rule mode vs Global mode)
    let mut route_rules: Vec<Value> = vec![
        json!({ "action": "sniff" }),
        json!({ "protocol": "dns", "action": "hijack-dns" }),
    ];
    if settings.block_quic {
        route_rules.push(json!({
            "protocol": "quic",
            "action": "reject"
        }));
    }
    let mut dns_rules: Vec<Value> = Vec::new();

    if settings.lan_bypass {
        route_rules.push(json!({
            "ip_is_private": true,
            "outbound": "direct"
        }));
    }

    // Never route traffic destined for the active proxy server itself back through the proxy
    let proxy_host = proxy.host.trim();
    if let Ok(ip) = proxy_host.parse::<std::net::IpAddr>() {
        let cidr = match ip {
            std::net::IpAddr::V4(v4) => format!("{v4}/32"),
            std::net::IpAddr::V6(v6) => format!("{v6}/128"),
        };
        route_rules.push(json!({
            "ip_cidr": [cidr],
            "outbound": "direct"
        }));
    } else if !proxy_host.is_empty() {
        dns_rules.push(json!({
            "domain": [proxy_host],
            "server": "dns-direct"
        }));
        route_rules.push(json!({
            "domain": [proxy_host],
            "outbound": "direct"
        }));
    }

    if settings.routing_mode == "rule" {
        // Built-in offline Ad & Tracker blocker
        if settings.block_ads {
            let ad_list: Vec<&str> = AD_TRACKER_DOMAINS.to_vec();
            dns_rules.push(json!({ "domain_suffix": ad_list.clone(), "action": "reject" }));
            route_rules.push(json!({ "domain_suffix": ad_list, "action": "reject" }));
        }

        // Blacklist -> action: reject
        let bl = classify_rule_list(&settings.blacklist);
        if !bl.domains.is_empty() {
            route_rules.push(json!({ "domain": bl.domains, "action": "reject" }));
        }
        if !bl.domain_suffixes.is_empty() {
            dns_rules.push(json!({ "domain_suffix": bl.domain_suffixes.clone(), "action": "reject" }));
            route_rules.push(json!({ "domain_suffix": bl.domain_suffixes, "action": "reject" }));
        }
        if !bl.ip_cidrs.is_empty() {
            route_rules.push(json!({ "ip_cidr": bl.ip_cidrs, "action": "reject" }));
        }

        // Whitelist -> outbound: direct (+ direct local DNS)
        let wl = classify_rule_list(&settings.whitelist);
        if !wl.domains.is_empty() {
            dns_rules.push(json!({ "domain": wl.domains.clone(), "server": "dns-direct" }));
            route_rules.push(json!({ "domain": wl.domains, "outbound": "direct" }));
        }
        if !wl.domain_suffixes.is_empty() {
            dns_rules.push(json!({ "domain_suffix": wl.domain_suffixes.clone(), "server": "dns-direct" }));
            route_rules.push(json!({ "domain_suffix": wl.domain_suffixes, "outbound": "direct" }));
        }
        if !wl.ip_cidrs.is_empty() {
            route_rules.push(json!({ "ip_cidr": wl.ip_cidrs, "outbound": "direct" }));
        }

        // Process bypass -> outbound: direct (e.g. Discord.exe, discord)
        let mut process_names: Vec<String> = Vec::new();
        let mut process_paths: Vec<String> = Vec::new();
        for raw in &settings.bypass_apps {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            if trimmed.contains('/') || trimmed.contains('\\') {
                process_paths.push(trimmed.to_string());
            } else {
                process_names.push(trimmed.to_string());
            }
        }
        if !process_names.is_empty() {
            route_rules.push(json!({ "process_name": process_names, "outbound": "direct" }));
        }
        if !process_paths.is_empty() {
            route_rules.push(json!({ "process_path": process_paths, "outbound": "direct" }));
        }
    }

    json!({
        "log": {
            "level": "warn",
            "timestamp": true
        },
        "dns": {
            "servers": dns_servers,
            "rules": dns_rules,
            "final": "dns-remote"
        },
        "inbounds": inbounds,
        "outbounds": outbounds,
        "route": {
            "auto_detect_interface": true,
            "default_domain_resolver": "dns-direct",
            "rules": route_rules,
            "final": "proxy"
        },
        "experimental": {
            "clash_api": {
                "external_controller": format!("127.0.0.1:{clash_api_port}")
            }
        }
    })
}
