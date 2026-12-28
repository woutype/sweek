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
    sysproxy_gen: Option<u64>,
    clash_api_port: u16,
    clash_secret: String,
    started_at_ms: u64,
    stop_flag: Arc<std::sync::atomic::AtomicBool>,
}

fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn generate_clash_secret() -> String {
    let mut bytes = [0u8; 16];
    if getrandom::getrandom(&mut bytes).is_err() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let pid = std::process::id() as u128;
        let fallback = nanos ^ (pid << 64) ^ 0x517cc1b727220a95;
        bytes = fallback.to_le_bytes();
    }
    let mut out = String::with_capacity(32);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

pub fn strip_host_brackets(host: &str) -> &str {
    host.trim().trim_start_matches('[').trim_end_matches(']')
}

fn punycode_host(host: &str) -> Option<String> {
    if host.is_ascii() {
        return Some(host.to_string());
    }
    reqwest::Url::parse(&format!("http://{host}"))
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
}

/// Host as sing-box needs it: no IPv6 brackets, IDN names in punycode.
pub fn wire_host(host: &str) -> String {
    let bare = strip_host_brackets(host);
    punycode_host(bare).unwrap_or_else(|| bare.to_string())
}

pub fn validate_proxy_item(proxy: &ProxyItem) -> Result<(), String> {
    let host = strip_host_brackets(&proxy.host);
    if host.is_empty()
        || host.chars().any(|c| {
            c.is_whitespace() || c.is_control() || matches!(c, '@' | '/' | '?' | '#')
        })
    {
        return Err("Некорректный адрес сервера (host) прокси".to_string());
    }
    if proxy.port == 0 {
        return Err("Порт прокси должен быть в диапазоне 1–65535".to_string());
    }

    let proto = proxy.protocol.trim().to_ascii_lowercase();
    let tr = proxy
        .transport
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let sec = proxy
        .security
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    if !matches!(sec.as_str(), "" | "none" | "tls" | "reality") {
        return Err(format!("Неподдерживаемый режим безопасности: {sec}"));
    }

    match proto.as_str() {
        "socks5" | "socks" => {
            if !tr.is_empty() && tr != "tcp" {
                return Err(format!(
                    "Протокол SOCKS5 не поддерживает транспорт «{tr}»"
                ));
            }
            if matches!(sec.as_str(), "tls" | "reality") {
                return Err("Протокол SOCKS5 не поддерживает TLS/Reality".to_string());
            }
        }
        "http" => {
            if !tr.is_empty() && tr != "tcp" {
                return Err(format!(
                    "Протокол HTTP не поддерживает транспорт «{tr}»"
                ));
            }
            if sec == "reality" {
                return Err("Протокол HTTP не поддерживает Reality".to_string());
            }
        }
        "vless" | "vmess" => {
            if proxy.uuid.as_deref().map(str::trim).unwrap_or("").is_empty() {
                return Err(format!(
                    "Для протокола {} необходимо указать UUID",
                    proto.to_uppercase()
                ));
            }
            if !matches!(tr.as_str(), "" | "tcp" | "ws" | "grpc" | "http") {
                return Err(format!(
                    "Транспорт «{tr}» не поддерживается в Sweek (поддерживаются: tcp, ws, grpc, http)"
                ));
            }
        }
        "trojan" => {
            if proxy.password.as_deref().unwrap_or("").is_empty() {
                return Err("Для протокола TROJAN необходимо указать пароль".to_string());
            }
            if !matches!(tr.as_str(), "" | "tcp" | "ws" | "grpc" | "http") {
                return Err(format!(
                    "Транспорт «{tr}» не поддерживается в Sweek (поддерживаются: tcp, ws, grpc, http)"
                ));
            }
        }
        "shadowsocks" | "ss" => {
            if proxy.password.as_deref().unwrap_or("").is_empty() {
                return Err("Для протокола SHADOWSOCKS необходимо указать пароль".to_string());
            }
            if !tr.is_empty() && tr != "tcp" {
                return Err(format!(
                    "Протокол Shadowsocks не поддерживает транспорт «{tr}»"
                ));
            }
            if matches!(sec.as_str(), "tls" | "reality") {
                return Err("Протокол Shadowsocks не поддерживает TLS/Reality".to_string());
            }
        }
        "" => {
            return Err("Не указан протокол прокси".to_string());
        }
        other => {
            return Err(format!("Неподдерживаемый протокол прокси: {other}"));
        }
    }

    if sec == "reality"
        && proxy
            .public_key
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .is_empty()
    {
        return Err("Для Reality необходимо указать Public Key (pbk)".to_string());
    }

    Ok(())
}

pub fn validate_core_inputs(proxy: &ProxyItem, settings: &AppSettings) -> Result<(), String> {
    validate_proxy_item(proxy)?;
    if settings.local_port < 1024 {
        return Err(
            "Локальный порт должен быть не ниже 1024 (например, 10811)".to_string(),
        );
    }
    Ok(())
}

fn cleanup_runtime_files() {
    if let Ok(cfg_path) = runtime_config_path() {
        let _ = fs::remove_file(cfg_path);
    }
    if let Ok(pid_path) = runtime_pid_path() {
        let _ = fs::remove_file(pid_path);
    }
}

fn stop_running_core(to_stop: Option<RunningCore>) -> bool {
    let stopped = if let Some(mut running) = to_stop {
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
    };
    cleanup_runtime_files();
    stopped
}

pub struct CoreManager {
    inner: Mutex<Option<RunningCore>>,
    lifecycle_lock: tokio::sync::Mutex<()>,
    stop_epoch: std::sync::atomic::AtomicU64,
}

impl CoreManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
            lifecycle_lock: tokio::sync::Mutex::new(()),
            stop_epoch: std::sync::atomic::AtomicU64::new(0),
        }
    }

    fn is_start_cancelled(&self, start_epoch: u64) -> bool {
        self.stop_epoch.load(std::sync::atomic::Ordering::Acquire) != start_epoch
    }

    fn handle_dead_child(dead: RunningCore) {
        // `stop_flag` stays unset: it marks intentional stops only, so the traffic reader
        // still reports this unexpected exit to the UI even if another caller reaped it first.
        cleanup_runtime_files();
        if dead.system_proxy_enabled {
            let gen_opt = dead.sysproxy_gen;
            std::thread::spawn(move || {
                if let Some(gen) = gen_opt {
                    sysproxy::disable_system_proxy_for_session(gen);
                } else {
                    sysproxy::disable_system_proxy();
                }
            });
        }
    }

    pub fn clash_auth(&self) -> Option<(u16, String)> {
        let dead = {
            let mut guard = self.inner.lock().ok()?;
            let core = guard.as_mut()?;
            match core.child.try_wait() {
                Ok(None) => return Some((core.clash_api_port, core.clash_secret.clone())),
                _ => guard.take(),
            }
        };
        if let Some(d) = dead {
            Self::handle_dead_child(d);
        }
        None
    }

    /// Returns `Some(started_at_ms)` if sing-box is currently running.
    pub fn status(&self) -> Option<u64> {
        let dead = {
            let mut guard = self.inner.lock().ok()?;
            let core = guard.as_mut()?;
            match core.child.try_wait() {
                Ok(None) => return Some(core.started_at_ms),
                _ => guard.take(),
            }
        };
        if let Some(d) = dead {
            Self::handle_dead_child(d);
        }
        None
    }

    fn is_current_session(&self, session: &Arc<std::sync::atomic::AtomicBool>) -> bool {
        self.inner
            .lock()
            .ok()
            .is_some_and(|g| g.as_ref().is_some_and(|c| Arc::ptr_eq(&c.stop_flag, session)))
    }

    /// True when this session's sing-box exited on its own and nothing replaced it.
    async fn session_died(&self, session: &Arc<std::sync::atomic::AtomicBool>) -> bool {
        let _lifecycle = self.lifecycle_lock.lock().await;
        self.status().is_none() && !session.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Synchronously stops sing-box and resets OS System Proxy (for app exit).
    pub fn stop(&self, logs: Option<&LogState>) {
        self.stop_epoch
            .fetch_add(1, std::sync::atomic::Ordering::AcqRel);
        let to_stop = self.inner.lock().ok().and_then(|mut g| g.take());
        if stop_running_core(to_stop) {
            if let Some(l) = logs {
                l.push("[Core] Ядро sing-box остановлено, системные настройки очищены");
            }
        }
    }

    async fn stop_async_unlocked(&self, logs: Option<&LogState>) {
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

    /// Asynchronously stops sing-box and resets OS System Proxy without blocking UI/async threads.
    pub async fn stop_async(&self, logs: Option<&LogState>) {
        self.stop_epoch
            .fetch_add(1, std::sync::atomic::Ordering::AcqRel);
        let _lifecycle = self.lifecycle_lock.lock().await;
        self.stop_async_unlocked(logs).await;
    }

    /// Starts sing-box with the selected proxy and settings.
    pub async fn start(
        &self,
        app: &AppHandle,
        proxy: &ProxyItem,
        settings: &AppSettings,
        logs: &LogState,
    ) -> Result<(), String> {
        let start_epoch = self.stop_epoch.load(std::sync::atomic::Ordering::Acquire);
        let _lifecycle = self.lifecycle_lock.lock().await;

        if self.is_start_cancelled(start_epoch) {
            return Err("Запуск отменён остановкой ядра".to_string());
        }

        // Stop the previous session first: a start that fails for any reason (including
        // validation) must never leave the old core running behind a "disconnected" UI.
        self.stop_async_unlocked(None).await;

        validate_core_inputs(proxy, settings)?;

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
        let pid_path = runtime_pid_path()?;

        // Must run before preparing the TUN copy: an orphan still executing it would make
        // the overwrite fail with "Text file busy".
        {
            let bin_for_cleanup = base_bin.clone();
            let pid_for_cleanup = pid_path.clone();
            tokio::task::spawn_blocking(move || {
                cleanup_orphaned_singbox(&bin_for_cleanup, &pid_for_cleanup);
            })
            .await
            .map_err(|e| format!("Ошибка очистки прошлой сессии: {e}"))?;
        }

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

        if self.is_start_cancelled(start_epoch) {
            cleanup_runtime_files();
            return Err("Запуск отменён остановкой ядра".to_string());
        }

        let clash_api_port = pick_free_port().unwrap_or(19091);
        let clash_secret = generate_clash_secret();
        let config_path = runtime_config_path()?;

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

            let config_json = build_singbox_config_with_iface_and_secret(
                proxy,
                settings,
                clash_api_port,
                &clash_secret,
                iface_override,
            );
            let serialized = serde_json::to_string_pretty(&config_json)
                .map_err(|e| format!("Ошибка генерации конфига: {e}"))?;
            storage::write_private_file(&config_path, serialized.as_bytes())
                .map_err(|e| format!("Не удалось записать конфиг sing-box: {e}"))?;

            if attempt == 0 {
                logs.push(format!(
                    "[Core] Запуск sing-box ({}) -> {}:{} (режим: {}/{})",
                    exec_bin.display(),
                    strip_host_brackets(&proxy.host),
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

            let mut child = cmd.spawn().map_err(|e| {
                cleanup_runtime_files();
                format!("Не удалось запустить sing-box: {e}")
            })?;

            let _ = storage::write_private_file(&pid_path, child.id().to_string().as_bytes());

            let recent_stderr: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));

            // Forward stderr & stdout lines into Sweek's kernel log buffer
            if let Some(stderr) = child.stderr.take() {
                let app_clone = app.clone();
                let stderr_buf = recent_stderr.clone();
                std::thread::spawn(move || {
                    let reader = BufReader::new(stderr);
                    for line in reader.lines().map_while(Result::ok) {
                        if let Ok(mut buf) = stderr_buf.lock() {
                            if buf.len() >= 15 {
                                buf.remove(0);
                            }
                            buf.push(line.clone());
                        }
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

            // Wait up to ~4s for both local mixed port and Clash API port to come up
            // (mixed-in binds before tun-in initializes; clash_api binds after all inbounds are ready).
            let addr = format!("127.0.0.1:{}", settings.local_port);
            let clash_addr = format!("127.0.0.1:{clash_api_port}");
            let mut ready = false;
            let mut exited_status = None;
            let mut cancelled = false;
            for _ in 0..40 {
                tokio::time::sleep(Duration::from_millis(100)).await;
                if self.is_start_cancelled(start_epoch) {
                    cancelled = true;
                    break;
                }
                if let Ok(Some(status)) = child.try_wait() {
                    exited_status = Some(status);
                    break;
                }
                let local_ok = matches!(
                    tokio::time::timeout(
                        Duration::from_millis(60),
                        tokio::net::TcpStream::connect(&addr),
                    )
                    .await,
                    Ok(Ok(_))
                );
                if local_ok {
                    let clash_ok = matches!(
                        tokio::time::timeout(
                            Duration::from_millis(60),
                            tokio::net::TcpStream::connect(&clash_addr),
                        )
                        .await,
                        Ok(Ok(_))
                    );
                    if clash_ok {
                        ready = true;
                        break;
                    }
                }
            }

            if cancelled {
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = child.kill();
                    let _ = child.wait();
                })
                .await;
                cleanup_runtime_files();
                return Err("Запуск отменён остановкой ядра".to_string());
            }

            if ready {
                child_opt = Some(child);
                break;
            }

            if let Some(status) = exited_status {
                let stderr_tail = recent_stderr
                    .lock()
                    .ok()
                    .and_then(|b| b.last().cloned())
                    .filter(|s| !s.trim().is_empty());
                let hint = if settings.capture_mode == "tun" {
                    #[cfg(target_os = "windows")]
                    {
                        "Для режима TUN на Windows запустите Sweek от имени администратора или переключите перехват на System Proxy."
                    }
                    #[cfg(target_os = "linux")]
                    {
                        "Не удалось поднять интерфейс TUN (проверьте права администратора или переключитесь на System Proxy)."
                    }
                    #[cfg(target_os = "macos")]
                    {
                        "Для режима TUN на macOS требуются права администратора (utun). Запустите Sweek с правами администратора или переключите перехват на System Proxy."
                    }
                    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
                    {
                        "Не удалось поднять TUN."
                    }
                } else {
                    "Проверьте свободен ли локальный порт в Настройках и откройте Логи ядра."
                };
                let detail = stderr_tail
                    .map(|s| format!(" ({s})"))
                    .unwrap_or_default();
                last_exit_err = Some(format!("sing-box завершился с кодом {status}{detail}. {hint}"));
                if attempt + 1 < max_attempts {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    continue;
                }
            } else {
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = child.kill();
                    let _ = child.wait();
                })
                .await;
                cleanup_runtime_files();
                return Err(format!(
                    "Локальный порт {} не ответил вовремя. Проверьте Логи ядра.",
                    settings.local_port
                ));
            }
        }

        let mut child = match child_opt {
            Some(c) => c,
            None => {
                cleanup_runtime_files();
                return Err(last_exit_err
                    .unwrap_or_else(|| "Не удалось запустить ядро sing-box.".to_string()));
            }
        };

        if self.is_start_cancelled(start_epoch) {
            let _ = tokio::task::spawn_blocking(move || {
                let _ = child.kill();
                let _ = child.wait();
            })
            .await;
            cleanup_runtime_files();
            return Err("Запуск отменён остановкой ядра".to_string());
        }

        // Enable OS System Proxy if selected (offloaded to blocking pool)
        let mut sys_proxy_on = false;
        let mut sysproxy_gen: Option<u64> = None;
        if settings.capture_mode == "system_proxy" {
            let local_port = settings.local_port;
            let lan_bypass = settings.lan_bypass;
            let res = tokio::task::spawn_blocking(move || {
                sysproxy::enable_system_proxy_for_session(local_port, lan_bypass)
            })
            .await
            .map_err(|e| format!("Ошибка включения системного прокси: {e}"))
            .and_then(|r| r);

            match res {
                Ok((applied, gen)) => {
                    sys_proxy_on = true;
                    sysproxy_gen = Some(gen);
                    if applied {
                        logs.push(format!(
                            "[SysProxy] Системный прокси включён на 127.0.0.1:{local_port}",
                        ));
                    } else {
                        logs.push(format!(
                            "[SysProxy] Настройки прокси окружения не поддерживаются: укажите 127.0.0.1:{local_port} в программах вручную",
                        ));
                    }
                }
                Err(e) => {
                    // Reporting "connected" here would silently send all traffic directly.
                    let _ = tokio::task::spawn_blocking(move || {
                        sysproxy::disable_system_proxy();
                        let _ = child.kill();
                        let _ = child.wait();
                    })
                    .await;
                    cleanup_runtime_files();
                    logs.push(format!("[SysProxy] Ошибка: {e}"));
                    return Err(e);
                }
            }
        } else {
            logs.push("[TUN] Виртуальный сетевой интерфейс sweek0 активен".to_string());
        }

        let stop_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_flag_clone = stop_flag.clone();
        let secret_clone = clash_secret.clone();

        let mut candidate = Some(RunningCore {
            child,
            system_proxy_enabled: sys_proxy_on,
            sysproxy_gen,
            clash_api_port,
            clash_secret,
            started_at_ms: now_unix_ms(),
            stop_flag,
        });

        if let Ok(mut guard) = self.inner.lock() {
            if !self.is_start_cancelled(start_epoch) {
                *guard = candidate.take();
            }
        }

        if let Some(mut aborted) = candidate {
            let _ = tokio::task::spawn_blocking(move || {
                if aborted.system_proxy_enabled {
                    if let Some(gen) = aborted.sysproxy_gen {
                        sysproxy::disable_system_proxy_for_session(gen);
                    } else {
                        sysproxy::disable_system_proxy();
                    }
                }
                let _ = aborted.child.kill();
                let _ = aborted.child.wait();
            })
            .await;
            cleanup_runtime_files();
            return Err("Запуск отменён остановкой ядра".to_string());
        }

        // Spawn live Clash API traffic reader (`GET /traffic` streams JSON lines every 1s)
        let app_handle = app.clone();
        tokio::spawn(async move {
            stream_clash_traffic(app_handle, clash_api_port, secret_clone, stop_flag_clone).await;
        });

        Ok(())
    }
}

pub async fn fetch_connections(clash_port: u16, clash_secret: &str) -> Vec<ConnectionEntry> {
    let url = format!("http://127.0.0.1:{clash_port}/connections");
    let Some(client) = clash_http_client() else {
        return Vec::new();
    };

    let Ok(resp) = client.get(&url).bearer_auth(clash_secret).send().await else {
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
            let process = clean_process_path(
                meta.get("processPath")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
            )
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

/// sing-box reports `"/usr/bin/app (user)"`, or a bare uid when the path is unknown.
fn clean_process_path(raw: &str) -> &str {
    if raw.bytes().all(|b| b.is_ascii_digit()) {
        return "";
    }
    match raw.rfind(" (") {
        Some(idx) if raw.ends_with(')') => &raw[..idx],
        _ => raw,
    }
}

pub async fn close_all_connections(clash_port: u16, clash_secret: &str) {
    let url = format!("http://127.0.0.1:{clash_port}/connections");
    if let Some(client) = clash_http_client() {
        let _ = client.delete(&url).bearer_auth(clash_secret).send().await;
    }
}

async fn stream_clash_traffic(
    app: AppHandle,
    clash_port: u16,
    clash_secret: String,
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
            if let Ok(r) = client.get(&url).bearer_auth(&clash_secret).send().await {
                if r.status().is_success() {
                    resp_opt = Some(r);
                    break;
                }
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

        // Report only an unexpected exit: intentional stops set the flag, and a newer session
        // has its own reader. Otherwise wait briefly and reconnect.
        let Some(cm) = app.try_state::<CoreManager>() else {
            return;
        };
        if cm.status().is_some() {
            if !cm.is_current_session(&stop_flag) {
                return;
            }
        } else {
            if cm.session_died(&stop_flag).await {
                if let Some(ls) = app.try_state::<LogState>() {
                    ls.push("[Core] Ядро sing-box неожиданно завершило работу");
                }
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

fn runtime_dir() -> Result<PathBuf, String> {
    let data_file = storage::data_file_path();
    let dir = data_file
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    fs::create_dir_all(&dir).map_err(|e| format!("Не удалось создать рабочую папку: {e}"))?;
    storage::set_private_dir_perms(&dir);
    Ok(dir)
}

fn runtime_config_path() -> Result<PathBuf, String> {
    Ok(runtime_dir()?.join("runtime-singbox.json"))
}

fn runtime_pid_path() -> Result<PathBuf, String> {
    Ok(runtime_dir()?.join("runtime-singbox.pid"))
}

/// Resolves bundled sing-box binary across dev, portable, AppImage, deb, macOS, and Windows builds.
pub fn resolve_singbox_binary(app: &AppHandle) -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    #[cfg(target_os = "windows")]
    let names = [
        "sing-box.exe",
        "sing-box-x86_64-pc-windows-msvc.exe",
        "sing-box-aarch64-pc-windows-msvc.exe",
        "sing-box-x86_64-pc-windows-gnu.exe",
    ];
    #[cfg(target_os = "macos")]
    let names = [
        "sing-box",
        "sing-box-aarch64-apple-darwin",
        "sing-box-x86_64-apple-darwin",
    ];
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let names = [
        "sing-box",
        "sing-box-x86_64-unknown-linux-gnu",
        "sing-box-aarch64-unknown-linux-gnu",
    ];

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

        let polkit_marker = bin_dir.join(".tun_polkit_v2");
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

        let current_user = current_linux_username();
        let setup_script = if let Some(ref user) = current_user {
            let _ = user;
            r#"
"$1" cap_net_admin,cap_net_raw,cap_net_bind_service=+ep "$2" || exit 1
if [ -d /etc/polkit-1/rules.d ]; then
  cat <<EOF > /etc/polkit-1/rules.d/50-sweek-tun.rules
/* Allow active local user session to configure TUN DNS links for Sweek */
polkit.addRule(function(action, subject) {
    if (subject.local && subject.active &&
        subject.user === "$3" &&
        (action.id === "org.freedesktop.resolve1.set-dns-servers" ||
         action.id === "org.freedesktop.resolve1.set-domains" ||
         action.id === "org.freedesktop.resolve1.set-default-route" ||
         action.id === "org.freedesktop.resolve1.set-dns-over-tls" ||
         action.id === "org.freedesktop.resolve1.set-dnssec" ||
         action.id === "org.freedesktop.resolve1.revert-link")) {
        return polkit.Result.YES;
    }
});
EOF
  chmod 644 /etc/polkit-1/rules.d/50-sweek-tun.rules
fi
"#
        } else {
            r#"
"$1" cap_net_admin,cap_net_raw,cap_net_bind_service=+ep "$2" || exit 1
if [ -d /etc/polkit-1/rules.d ]; then
  cat <<'EOF' > /etc/polkit-1/rules.d/50-sweek-tun.rules
/* Allow active local session to configure TUN DNS links for Sweek */
polkit.addRule(function(action, subject) {
    if (subject.local && subject.active &&
        (action.id === "org.freedesktop.resolve1.set-dns-servers" ||
         action.id === "org.freedesktop.resolve1.set-domains" ||
         action.id === "org.freedesktop.resolve1.set-default-route" ||
         action.id === "org.freedesktop.resolve1.set-dns-over-tls" ||
         action.id === "org.freedesktop.resolve1.set-dnssec" ||
         action.id === "org.freedesktop.resolve1.revert-link")) {
        return polkit.Result.YES;
    }
});
EOF
  chmod 644 /etc/polkit-1/rules.d/50-sweek-tun.rules
fi
"#
        };

        let mut pkexec_cmd = Command::new("pkexec");
        pkexec_cmd
            .args(["sh", "-c", setup_script, "sweek-tun-setup", setcap_bin])
            .arg(&local_bin);
        if let Some(ref user) = current_user {
            pkexec_cmd.arg(user);
        }

        let status = pkexec_cmd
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

        let _ = storage::write_private_file(&polkit_marker, b"1");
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
fn current_linux_username() -> Option<String> {
    if let Ok(user) = std::env::var("USER") {
        let u = user.trim();
        if !u.is_empty()
            && u.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
        {
            return Some(u.to_string());
        }
    }
    Command::new("id")
        .arg("-un")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|u| {
            !u.is_empty()
                && u.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
        })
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
    if let Some(idx) = value.find(['/', '?', '#']) {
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
    // DNS names and SNI are punycode on the wire, so Unicode rules would never match.
    punycode_host(cleaned)
}

fn cleanup_orphaned_singbox(exec_bin: &Path, pid_path: &Path) {
    #[cfg(target_os = "windows")]
    {
        cleanup_orphaned_singbox_windows(exec_bin);
        let _ = fs::remove_file(pid_path);
    }

    #[cfg(unix)]
    {
        let _ = exec_bin;
        let Ok(raw) = fs::read_to_string(pid_path) else {
            return;
        };
        let Ok(pid) = raw.trim().parse::<u32>() else {
            let _ = fs::remove_file(pid_path);
            return;
        };
        if pid == 0 || pid == std::process::id() {
            let _ = fs::remove_file(pid_path);
            return;
        }

        if is_pid_singbox(pid) {
            let pid_str = pid.to_string();
            let _ = Command::new("kill").args(["-TERM", &pid_str]).output();
            for _ in 0..10 {
                std::thread::sleep(Duration::from_millis(50));
                if !is_pid_singbox(pid) {
                    break;
                }
            }
            if is_pid_singbox(pid) {
                let _ = Command::new("kill").args(["-KILL", &pid_str]).output();
            }
        }
        let _ = fs::remove_file(pid_path);
    }
}

#[cfg(target_os = "linux")]
fn is_pid_singbox(pid: u32) -> bool {
    let proc_dir = PathBuf::from(format!("/proc/{pid}"));
    if !proc_dir.exists() {
        return false;
    }
    if let Ok(exe) = fs::read_link(proc_dir.join("exe")) {
        if exe.to_string_lossy().contains("sing-box") {
            return true;
        }
    }
    if let Ok(cmdline) = fs::read(proc_dir.join("cmdline")) {
        let text = String::from_utf8_lossy(&cmdline);
        if text.contains("sing-box") {
            return true;
        }
    }
    false
}

#[cfg(target_os = "macos")]
fn is_pid_singbox(pid: u32) -> bool {
    Command::new("ps")
        .args(["-p", &pid.to_string(), "-o", "comm="])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.contains("sing-box"))
        .unwrap_or(false)
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn build_windows_orphan_cleanup_script(exec_bin: &Path) -> String {
    let proc_name = exec_bin
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(|s| s.rsplit(['/', '\\']).next())
        .filter(|s| !s.is_empty())
        .unwrap_or("sing-box.exe")
        .replace('\'', "''");
    let target = exec_bin.display().to_string().replace('\'', "''");
    format!(
        "Get-CimInstance Win32_Process -Filter \"Name='{proc_name}'\" -ErrorAction SilentlyContinue | \
         Where-Object {{ $_.ExecutablePath -eq '{target}' }} | \
         ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}"
    )
}

#[cfg(target_os = "windows")]
fn cleanup_orphaned_singbox_windows(exec_bin: &Path) {
    let script = build_windows_orphan_cleanup_script(exec_bin);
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
    let sec = proxy
        .security
        .as_deref()
        .unwrap_or("none")
        .trim()
        .to_ascii_lowercase();
    if sec != "tls" && sec != "reality" {
        return None;
    }

    let mut tls = serde_json::Map::new();
    tls.insert("enabled".to_string(), json!(true));

    let explicit_sni = proxy.sni.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let host_bare = wire_host(&proxy.host);
    let sni = match explicit_sni {
        Some(s) => Some(s),
        None if !host_bare.is_empty() && host_bare.parse::<IpAddr>().is_err() => {
            Some(host_bare.as_str())
        }
        None => None,
    };
    if let Some(sni_val) = sni {
        tls.insert("server_name".to_string(), json!(sni_val));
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
    let tr = proxy
        .transport
        .as_deref()
        .unwrap_or("tcp")
        .trim()
        .to_ascii_lowercase();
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
    let proto = proxy.protocol.trim().to_ascii_lowercase();
    let mut obj = serde_json::Map::new();
    obj.insert("tag".to_string(), json!("proxy"));
    obj.insert("server".to_string(), json!(wire_host(&proxy.host)));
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
            let tr = proxy
                .transport
                .as_deref()
                .map(|s| s.trim().to_ascii_lowercase());
            let sec = proxy
                .security
                .as_deref()
                .map(|s| s.trim().to_ascii_lowercase());
            let allow_flow = matches!(tr.as_deref(), None | Some("") | Some("tcp"))
                && matches!(sec.as_deref(), Some("tls") | Some("reality"));
            if allow_flow {
                if let Some(flow) = proxy.flow.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    obj.insert("flow".to_string(), json!(flow));
                }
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
        "shadowsocks" | "ss" => {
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

fn is_usable_upstream_dns(ip: IpAddr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    match ip {
        IpAddr::V4(v4) => !v4.is_link_local(),
        IpAddr::V6(v6) => (v6.segments()[0] & 0xffc0) != 0xfe80,
    }
}

fn parse_resolv_nameservers(path: &Path) -> Vec<IpAddr> {
    let Ok(content) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for line in content.lines() {
        let trimmed = line.split('#').next().unwrap_or("").split(';').next().unwrap_or("").trim();
        let mut parts = trimmed.split_whitespace();
        if parts.next() == Some("nameserver") {
            if let Some(addr_raw) = parts.next() {
                let addr_no_zone = addr_raw.split('%').next().unwrap_or(addr_raw);
                if let Ok(ip) = addr_no_zone.parse::<IpAddr>() {
                    out.push(ip);
                }
            }
        }
    }
    out
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn linux_resolv_has_loopback() -> bool {
    parse_resolv_nameservers(Path::new("/etc/resolv.conf"))
        .into_iter()
        .any(|ip| ip.is_loopback())
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn resolve_linux_upstream_dns_from_paths(candidates: &[&Path]) -> (String, bool) {
    let mut first_v6: Option<IpAddr> = None;
    for path in candidates {
        for ip in parse_resolv_nameservers(path) {
            if is_usable_upstream_dns(ip) {
                if ip.is_ipv4() {
                    return (ip.to_string(), false);
                }
                if first_v6.is_none() {
                    first_v6 = Some(ip);
                }
            }
        }
    }
    if let Some(v6) = first_v6 {
        return (v6.to_string(), false);
    }
    ("1.1.1.1".to_string(), true)
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn resolve_linux_upstream_dns() -> (String, bool) {
    let candidates = [
        Path::new("/run/systemd/resolve/resolv.conf"),
        Path::new("/etc/resolv.conf"),
    ];
    resolve_linux_upstream_dns_from_paths(&candidates)
}

fn build_system_dns_remote(linux_upstream: Option<(&str, bool)>) -> Value {
    if let Some((upstream, is_public_fallback)) = linux_upstream {
        let mut obj = serde_json::Map::new();
        obj.insert("type".to_string(), json!("udp"));
        obj.insert("tag".to_string(), json!("dns-remote"));
        obj.insert("server".to_string(), json!(upstream));
        if is_public_fallback {
            // Avoid leaking raw UDP/53 to 1.1.1.1 over ISP when resolv.conf had no usable DNS.
            obj.insert("detour".to_string(), json!("proxy"));
        }
        Value::Object(obj)
    } else {
        json!({
            "type": "local",
            "tag": "dns-remote"
        })
    }
}

#[allow(dead_code)]
pub fn build_singbox_config_with_iface(
    proxy: &ProxyItem,
    settings: &AppSettings,
    clash_api_port: u16,
    tun_iface_override: Option<&str>,
) -> Value {
    build_singbox_config_with_iface_and_secret(
        proxy,
        settings,
        clash_api_port,
        "sweek-local-test",
        tun_iface_override,
    )
}

pub fn build_singbox_config_with_iface_and_secret(
    proxy: &ProxyItem,
    settings: &AppSettings,
    clash_api_port: u16,
    clash_secret: &str,
    tun_iface_override: Option<&str>,
) -> Value {
    // 1. DNS servers
    let mut dns_servers: Vec<Value> = Vec::new();
    let linux_avoid_local_dns =
        cfg!(target_os = "linux") && (settings.capture_mode == "tun" || linux_resolv_has_loopback());
    let linux_upstream = if linux_avoid_local_dns {
        Some(resolve_linux_upstream_dns())
    } else {
        None
    };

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
            dns_servers.push(build_system_dns_remote(
                linux_upstream
                    .as_ref()
                    .map(|(upstream, is_fallback)| (upstream.as_str(), *is_fallback)),
            ));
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
    if let Some((ref upstream, _)) = linux_upstream {
        dns_servers.push(json!({
            "type": "udp",
            "tag": "dns-direct",
            "server": upstream
        }));
    } else {
        dns_servers.push(json!({
            "type": "local",
            "tag": "dns-direct"
        }));
    }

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
            "address": ["172.19.0.1/30", "fdfe:dcba:9876::1/126"],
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
        route_rules.push(json!({
            "network": "udp",
            "port": 443,
            "action": "reject"
        }));
    }
    // Always keep loopback traffic direct, even in global mode with lan_bypass disabled.
    route_rules.push(json!({
        "ip_cidr": ["127.0.0.0/8", "::1/128"],
        "outbound": "direct"
    }));
    let mut dns_rules: Vec<Value> = Vec::new();

    if settings.lan_bypass {
        route_rules.push(json!({
            "ip_is_private": true,
            "outbound": "direct"
        }));
    }

    // Never route traffic destined for the active proxy server itself back through the proxy
    let proxy_host = wire_host(&proxy.host);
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

    // Return empty NOERROR for AAAA queries so browsers/OS over TUN or proxy always use IPv4
    // and never hit ERR_CONNECTION_RESET on IPv4-only proxies, while tun-in still captures
    // IPv6 traffic to prevent leaks.
    dns_rules.push(json!({
        "query_type": ["AAAA"],
        "action": "predefined",
        "rcode": "NOERROR"
    }));

    if settings.routing_mode == "rule" {
        // Whitelist -> outbound: direct (+ direct DNS) BEFORE block_ads / blacklist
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

        // Process bypass -> outbound: direct (+ direct DNS) BEFORE block_ads / blacklist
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
            dns_rules.push(json!({ "process_name": process_names.clone(), "server": "dns-direct" }));
            route_rules.push(json!({ "process_name": process_names, "outbound": "direct" }));
        }
        if !process_paths.is_empty() {
            dns_rules.push(json!({ "process_path": process_paths.clone(), "server": "dns-direct" }));
            route_rules.push(json!({ "process_path": process_paths, "outbound": "direct" }));
        }

        // Built-in offline Ad & Tracker blocker
        if settings.block_ads {
            let ad_list: Vec<&str> = AD_TRACKER_DOMAINS.to_vec();
            dns_rules.push(json!({ "domain_suffix": ad_list.clone(), "action": "reject" }));
            route_rules.push(json!({ "domain_suffix": ad_list, "action": "reject" }));
        }

        // Blacklist -> action: reject
        let bl = classify_rule_list(&settings.blacklist);
        if !bl.domains.is_empty() {
            dns_rules.push(json!({ "domain": bl.domains.clone(), "action": "reject" }));
            route_rules.push(json!({ "domain": bl.domains, "action": "reject" }));
        }
        if !bl.domain_suffixes.is_empty() {
            dns_rules.push(json!({ "domain_suffix": bl.domain_suffixes.clone(), "action": "reject" }));
            route_rules.push(json!({ "domain_suffix": bl.domain_suffixes, "action": "reject" }));
        }
        if !bl.ip_cidrs.is_empty() {
            route_rules.push(json!({ "ip_cidr": bl.ip_cidrs, "action": "reject" }));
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
            "strategy": "ipv4_only",
            "final": "dns-remote"
        },
        "inbounds": inbounds,
        "outbounds": outbounds,
        "route": {
            "auto_detect_interface": true,
            "find_process": true,
            "default_domain_resolver": "dns-direct",
            "rules": route_rules,
            "final": "proxy"
        },
        "experimental": {
            "clash_api": {
                "external_controller": format!("127.0.0.1:{clash_api_port}"),
                "secret": clash_secret
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_proxy(proto: &str) -> ProxyItem {
        ProxyItem {
            id: "test-1".to_string(),
            name: "Test".to_string(),
            protocol: proto.to_string(),
            host: "example.com".to_string(),
            port: 443,
            ..Default::default()
        }
    }

    fn test_singbox_binary() -> PathBuf {
        let name = if cfg!(target_os = "windows") {
            "sing-box-x86_64-pc-windows-msvc.exe"
        } else if cfg!(target_os = "macos") {
            "sing-box-aarch64-apple-darwin"
        } else {
            "sing-box-x86_64-unknown-linux-gnu"
        };
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(name)
    }

    fn check_with_singbox(cfg: &Value) {
        let bin = test_singbox_binary();
        if !bin.is_file() {
            return;
        }
        let tmp = std::env::temp_dir().join(format!(
            "sweek-ut-{}-{:?}.json",
            std::process::id(),
            std::thread::current().id()
        ));
        let serialized = serde_json::to_string_pretty(cfg).expect("serialize config");
        fs::write(&tmp, serialized).expect("write temp config");
        let out = Command::new(&bin)
            .args(["check", "-c"])
            .arg(&tmp)
            .output()
            .expect("run sing-box check");
        let _ = fs::remove_file(&tmp);
        assert!(
            out.status.success(),
            "sing-box check failed: stdout={} stderr={}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    fn validates_proxy_and_settings_before_start() {
        let settings = AppSettings::default();
        let mut p = base_proxy("socks5");
        p.host = "bad host/path".to_string();
        assert!(validate_core_inputs(&p, &settings).is_err());

        p.host = "1.2.3.4".to_string();
        p.port = 0;
        assert!(validate_core_inputs(&p, &settings).is_err());

        p.port = 1080;
        let mut bad_settings = settings.clone();
        bad_settings.local_port = 80;
        assert!(validate_core_inputs(&p, &bad_settings).is_err());

        let mut vless = base_proxy("vless");
        vless.security = Some("reality".to_string());
        assert!(validate_core_inputs(&vless, &settings).is_err());
        vless.uuid = Some("11111111-1111-1111-1111-111111111111".to_string());
        assert!(validate_core_inputs(&vless, &settings).is_err());
        vless.public_key = Some("pubkey123".to_string());
        assert!(validate_core_inputs(&vless, &settings).is_ok());

        let mut trojan = base_proxy("trojan");
        assert!(validate_core_inputs(&trojan, &settings).is_err());
        trojan.password = Some("secret".to_string());
        assert!(validate_core_inputs(&trojan, &settings).is_ok());
    }

    #[test]
    fn cleans_process_paths_and_punycodes_unicode_rules() {
        assert_eq!(clean_process_path("/usr/bin/curl (alice)"), "/usr/bin/curl");
        assert_eq!(clean_process_path("1000"), "");
        assert_eq!(
            clean_process_path(r"C:\Program Files (x86)\a.exe"),
            r"C:\Program Files (x86)\a.exe"
        );
        assert_eq!(wire_host("[2001:db8::1]"), "2001:db8::1");
        assert_eq!(wire_host("сайт.рф"), "xn--80aswg.xn--p1ai");
        assert_eq!(
            normalize_rule_domain("*.сайт.рф").as_deref(),
            Some("xn--80aswg.xn--p1ai")
        );
    }

    #[test]
    fn generates_valid_singbox_configs_for_all_protocols_and_modes() {
        let settings = AppSettings {
            capture_mode: "tun".to_string(),
            routing_mode: "rule".to_string(),
            block_ads: true,
            block_quic: true,
            lan_bypass: true,
            whitelist: vec!["localhost".to_string(), "example.org".to_string()],
            blacklist: vec!["bad.example".to_string(), "ads.example.net".to_string()],
            bypass_apps: vec!["firefox".to_string(), "/usr/bin/curl".to_string()],
            ..Default::default()
        };

        // 1. SOCKS5 with IPv6 brackets
        let mut socks = base_proxy("socks5");
        socks.host = "[2001:db8::1]".to_string();
        socks.port = 1080;
        let cfg_socks = build_singbox_config_with_iface_and_secret(&socks, &settings, 19091, "sec123", None);
        assert_eq!(cfg_socks["outbounds"][0]["server"], "2001:db8::1");
        assert_eq!(cfg_socks["dns"]["strategy"], "ipv4_only");
        assert_eq!(cfg_socks["route"]["find_process"], true);
        let socks_rules = cfg_socks["route"]["rules"].as_array().expect("socks rules");
        assert!(socks_rules.iter().any(|r| r["network"] == "udp" && r["port"] == 443 && r["action"] == "reject"));
        assert_eq!(cfg_socks["experimental"]["clash_api"]["secret"], "sec123");
        assert_eq!(
            cfg_socks["inbounds"][1]["address"],
            json!(["172.19.0.1/30", "fdfe:dcba:9876::1/126"])
        );
        check_with_singbox(&cfg_socks);

        // 2. HTTP with TLS and IP literal (no server_name set to IP)
        let mut http = base_proxy("http");
        http.host = "198.51.100.10".to_string();
        http.security = Some("tls".to_string());
        let cfg_http = build_singbox_config_with_iface_and_secret(&http, &settings, 19092, "sec123", None);
        assert!(cfg_http["outbounds"][0]["tls"].get("server_name").is_none());
        check_with_singbox(&cfg_http);

        // 3. VLESS Reality TCP (flow kept)
        let mut vless_reality = base_proxy("vless");
        vless_reality.uuid = Some("11111111-1111-1111-1111-111111111111".to_string());
        vless_reality.security = Some("reality".to_string());
        vless_reality.sni = Some("www.microsoft.com".to_string());
        vless_reality.public_key = Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string());
        vless_reality.short_id = Some("01234567".to_string());
        vless_reality.flow = Some("xtls-rprx-vision".to_string());
        let cfg_vless_r = build_singbox_config_with_iface_and_secret(&vless_reality, &settings, 19093, "sec123", None);
        assert_eq!(cfg_vless_r["outbounds"][0]["flow"], "xtls-rprx-vision");
        check_with_singbox(&cfg_vless_r);

        // 4. VLESS WS TLS (flow MUST be omitted)
        let mut vless_ws = base_proxy("vless");
        vless_ws.uuid = Some("11111111-1111-1111-1111-111111111111".to_string());
        vless_ws.security = Some("tls".to_string());
        vless_ws.transport = Some("ws".to_string());
        vless_ws.path = Some("/ws".to_string());
        vless_ws.flow = Some("xtls-rprx-vision".to_string());
        let cfg_vless_ws = build_singbox_config_with_iface_and_secret(&vless_ws, &settings, 19094, "sec123", None);
        assert!(cfg_vless_ws["outbounds"][0].get("flow").is_none());
        check_with_singbox(&cfg_vless_ws);

        // 5. VLESS gRPC TLS
        let mut vless_grpc = base_proxy("vless");
        vless_grpc.uuid = Some("11111111-1111-1111-1111-111111111111".to_string());
        vless_grpc.security = Some("tls".to_string());
        vless_grpc.transport = Some("grpc".to_string());
        vless_grpc.path = Some("grpc-svc".to_string());
        let cfg_vless_grpc = build_singbox_config_with_iface_and_secret(&vless_grpc, &settings, 19095, "sec123", None);
        check_with_singbox(&cfg_vless_grpc);

        // 6. VMess
        let mut vmess = base_proxy("vmess");
        vmess.uuid = Some("11111111-1111-1111-1111-111111111111".to_string());
        vmess.security = Some("tls".to_string());
        vmess.transport = Some("ws".to_string());
        let cfg_vmess = build_singbox_config_with_iface_and_secret(&vmess, &settings, 19096, "sec123", None);
        check_with_singbox(&cfg_vmess);

        // 7. Trojan
        let mut trojan = base_proxy("trojan");
        trojan.password = Some("pass:123".to_string());
        trojan.security = Some("tls".to_string());
        let cfg_trojan = build_singbox_config_with_iface_and_secret(&trojan, &settings, 19097, "sec123", None);
        check_with_singbox(&cfg_trojan);

        // 8. Shadowsocks + Global mode + lan_bypass = false + system DNS
        let mut ss = base_proxy("shadowsocks");
        ss.method = Some("2022-blake3-aes-128-gcm".to_string());
        ss.password = Some("aaaaaaaaaaaaaaaaaaaaaa==".to_string());
        let mut global_settings = settings.clone();
        global_settings.routing_mode = "global".to_string();
        global_settings.lan_bypass = false;
        global_settings.dns_server = "system".to_string();
        let cfg_ss = build_singbox_config_with_iface_and_secret(&ss, &global_settings, 19098, "sec123", None);
        let rules = cfg_ss["route"]["rules"].as_array().expect("route rules");
        assert!(rules.iter().any(|r| r["ip_cidr"] == json!(["127.0.0.0/8", "::1/128"])));
        check_with_singbox(&cfg_ss);
    }

    #[test]
    fn singbox_dns_rules_and_all_protocols_start_cleanly() {
        let bin = test_singbox_binary();
        if !bin.is_file() {
            return;
        }

        let cases: Vec<(&str, &str, ProxyItem)> = vec![
            ("socks5-cf", "cloudflare", {
                let mut p = base_proxy("socks5");
                p.host = "198.51.100.10".to_string();
                p.port = 1080;
                p
            }),
            ("socks5-google", "google", {
                let mut p = base_proxy("socks5");
                p.host = "198.51.100.10".to_string();
                p.port = 1080;
                p
            }),
            ("socks5-system", "system", {
                let mut p = base_proxy("socks5");
                p.host = "198.51.100.10".to_string();
                p.port = 1080;
                p
            }),
            ("http-tls", "cloudflare", {
                let mut p = base_proxy("http");
                p.host = "198.51.100.10".to_string();
                p.port = 8443;
                p.security = Some("tls".to_string());
                p
            }),
            ("vless-reality", "cloudflare", {
                let mut p = base_proxy("vless");
                p.uuid = Some("11111111-1111-1111-1111-111111111111".to_string());
                p.security = Some("reality".to_string());
                p.sni = Some("www.microsoft.com".to_string());
                p.public_key = Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string());
                p.short_id = Some("01234567".to_string());
                p.flow = Some("xtls-rprx-vision".to_string());
                p
            }),
            ("vless-ws", "cloudflare", {
                let mut p = base_proxy("vless");
                p.uuid = Some("11111111-1111-1111-1111-111111111111".to_string());
                p.security = Some("tls".to_string());
                p.transport = Some("ws".to_string());
                p.path = Some("/ws".to_string());
                p
            }),
            ("vless-grpc", "cloudflare", {
                let mut p = base_proxy("vless");
                p.uuid = Some("11111111-1111-1111-1111-111111111111".to_string());
                p.security = Some("tls".to_string());
                p.transport = Some("grpc".to_string());
                p.path = Some("grpc-svc".to_string());
                p
            }),
            ("vmess-ws", "cloudflare", {
                let mut p = base_proxy("vmess");
                p.uuid = Some("11111111-1111-1111-1111-111111111111".to_string());
                p.security = Some("tls".to_string());
                p.transport = Some("ws".to_string());
                p
            }),
            ("trojan-tls", "cloudflare", {
                let mut p = base_proxy("trojan");
                p.password = Some("pass:123".to_string());
                p.security = Some("tls".to_string());
                p
            }),
            ("ss-2022", "cloudflare", {
                let mut p = base_proxy("shadowsocks");
                p.method = Some("2022-blake3-aes-128-gcm".to_string());
                p.password = Some("aaaaaaaaaaaaaaaaaaaaaa==".to_string());
                p
            }),
        ];

        for (label, dns_mode, proxy) in cases {
            let local_port = std::net::TcpListener::bind("127.0.0.1:0")
                .expect("ephemeral local port")
                .local_addr()
                .unwrap()
                .port();
            let clash_port = std::net::TcpListener::bind("127.0.0.1:0")
                .expect("ephemeral clash port")
                .local_addr()
                .unwrap()
                .port();

            let settings = AppSettings {
                capture_mode: "proxy".to_string(),
                routing_mode: "rule".to_string(),
                local_port,
                dns_server: dns_mode.to_string(),
                block_ads: true,
                block_quic: true,
                lan_bypass: true,
                whitelist: vec!["localhost".to_string(), "example.org".to_string()],
                blacklist: vec!["bad.example".to_string()],
                bypass_apps: vec!["firefox".to_string()],
                ..Default::default()
            };

            let cfg = build_singbox_config_with_iface_and_secret(
                &proxy,
                &settings,
                clash_port,
                "runtime-test-secret",
                None,
            );

            // Verify AAAA NOERROR guard and ipv4_only strategy are always present
            assert_eq!(cfg["dns"]["strategy"], "ipv4_only", "case={label}");
            let dns_rules = cfg["dns"]["rules"].as_array().expect("dns rules");
            assert!(
                dns_rules.iter().any(|r| {
                    r["query_type"] == json!(["AAAA"])
                        && r["action"] == "predefined"
                        && r["rcode"] == "NOERROR"
                }),
                "missing AAAA NOERROR rule for {label}"
            );

            // Verify whitelist/bypass_apps precede block_ads/blacklist
            let route_rules = cfg["route"]["rules"].as_array().expect("route rules");
            let wl_pos = route_rules.iter().position(|r| r["domain_suffix"] == json!(["example.org"]));
            let app_pos = route_rules.iter().position(|r| r["process_name"] == json!(["firefox"]));
            let bl_pos = route_rules.iter().position(|r| r["domain_suffix"] == json!(["bad.example"]));
            assert!(wl_pos < bl_pos && app_pos < bl_pos, "rule order invalid for {label}");

            let tmp = std::env::temp_dir().join(format!(
                "sweek-run-{}-{label}.json",
                std::process::id()
            ));
            fs::write(&tmp, serde_json::to_string_pretty(&cfg).unwrap()).unwrap();

            let mut child = Command::new(&bin)
                .args(["run", "-c"])
                .arg(&tmp)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .expect("spawn sing-box run");

            std::thread::sleep(Duration::from_millis(250));
            let exited = child.try_wait().expect("try_wait sing-box");
            let _ = child.kill();
            let output = child.wait_with_output().expect("wait_with_output");
            let _ = fs::remove_file(&tmp);

            assert!(
                exited.is_none(),
                "sing-box exited prematurely for {label}: status={:?} stderr={}",
                exited,
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }

    #[test]
    fn clean_process_path_edge_cases() {
        assert_eq!(clean_process_path(""), "");
        assert_eq!(clean_process_path("/opt/App (beta)/run (alice)"), "/opt/App (beta)/run");
        assert_eq!(clean_process_path("/opt/app (v2)/bin"), "/opt/app (v2)/bin");
    }

    #[test]
    fn core_inputs_port_boundary_and_blank_uuid() {
        let mut settings = AppSettings::default();
        let socks = base_proxy("socks5");
        settings.local_port = 1023;
        assert!(validate_core_inputs(&socks, &settings).is_err());
        settings.local_port = 1024;
        assert!(validate_core_inputs(&socks, &settings).is_ok());

        let mut vmess = base_proxy("vmess");
        vmess.uuid = Some("   ".to_string());
        assert!(validate_core_inputs(&vmess, &settings).is_err());
    }

    /// A session whose child has already exited; the tests never reap it through `status()`.
    fn finished_session(stop_flag: Arc<std::sync::atomic::AtomicBool>) -> RunningCore {
        let mut child = Command::new(std::env::current_exe().expect("test binary"))
            .arg("--list")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn dummy child");
        let _ = child.wait();
        RunningCore {
            child,
            system_proxy_enabled: false,
            sysproxy_gen: None,
            clash_api_port: 0,
            clash_secret: String::new(),
            started_at_ms: 0,
            stop_flag,
        }
    }

    #[test]
    fn only_the_stored_stop_flag_is_the_current_session() {
        let manager = CoreManager::new();
        let old = Arc::new(std::sync::atomic::AtomicBool::new(false));
        assert!(!manager.is_current_session(&old));

        *manager.inner.lock().unwrap() = Some(finished_session(old.clone()));
        assert!(manager.is_current_session(&old));

        let new = Arc::new(std::sync::atomic::AtomicBool::new(false));
        *manager.inner.lock().unwrap() = Some(finished_session(new.clone()));
        assert!(!manager.is_current_session(&old));
        assert!(manager.is_current_session(&new));
    }

    #[tokio::test]
    async fn session_death_is_reported_only_without_intentional_stop() {
        let manager = CoreManager::new();
        let flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        assert!(manager.session_died(&flag).await);
        flag.store(true, std::sync::atomic::Ordering::Relaxed);
        assert!(!manager.session_died(&flag).await);
    }

    #[test]
    fn validates_and_normalizes_protocols_transports_and_security() {
        // Unsupported protocol
        let bad_proto = base_proxy("wireguard");
        assert!(validate_proxy_item(&bad_proto).is_err());

        // Unsupported transports explicitly rejected
        for tr in ["xhttp", "splithttp", "httpupgrade", "kcp", "mkcp", "quic", "weird"] {
            let mut p = base_proxy("vless");
            p.uuid = Some("11111111-1111-1111-1111-111111111111".to_string());
            p.transport = Some(format!(" {tr} ").to_uppercase());
            assert!(validate_proxy_item(&p).is_err(), "should reject {tr}");
        }

        // Case/whitespace normalization for valid VLESS WS TLS
        let mut vless_ws = base_proxy("  VLESS ");
        vless_ws.uuid = Some("11111111-1111-1111-1111-111111111111".to_string());
        vless_ws.transport = Some(" WS ".to_string());
        vless_ws.security = Some(" TLS ".to_string());
        assert!(validate_proxy_item(&vless_ws).is_ok());
        let out = build_proxy_outbound(&vless_ws);
        assert_eq!(out["type"], "vless");
        assert_eq!(out["transport"]["type"], "ws");
        assert_eq!(out["tls"]["enabled"], true);

        // SOCKS5 rejects TLS/Reality and non-tcp transport
        let mut socks_tls = base_proxy("socks5");
        socks_tls.security = Some("tls".to_string());
        assert!(validate_proxy_item(&socks_tls).is_err());

        let mut socks_ws = base_proxy("socks");
        socks_ws.transport = Some("ws".to_string());
        assert!(validate_proxy_item(&socks_ws).is_err());

        // HTTP rejects non-tcp transport and reality
        let mut http_ws = base_proxy("http");
        http_ws.transport = Some("ws".to_string());
        assert!(validate_proxy_item(&http_ws).is_err());

        let mut http_reality = base_proxy("http");
        http_reality.security = Some("reality".to_string());
        http_reality.public_key = Some("abc".to_string());
        assert!(validate_proxy_item(&http_reality).is_err());

        // Shadowsocks ("ss" alias) works with password & rejects TLS/WS
        let mut ss = base_proxy(" SS ");
        ss.password = Some("secret".to_string());
        assert!(validate_proxy_item(&ss).is_ok());
        assert_eq!(build_proxy_outbound(&ss)["type"], "shadowsocks");

        let mut ss_tls = ss.clone();
        ss_tls.security = Some("tls".to_string());
        assert!(validate_proxy_item(&ss_tls).is_err());

        let mut ss_ws = ss;
        ss_ws.transport = Some("ws".to_string());
        assert!(validate_proxy_item(&ss_ws).is_err());

        // Trojan + Reality remains supported when public_key is provided
        let mut trojan_reality = base_proxy("trojan");
        trojan_reality.password = Some("pw".to_string());
        trojan_reality.security = Some("reality".to_string());
        assert!(validate_proxy_item(&trojan_reality).is_err());
        trojan_reality.public_key = Some("pbk123".to_string());
        assert!(validate_proxy_item(&trojan_reality).is_ok());
    }

    #[test]
    fn builds_dynamic_windows_orphan_cleanup_script() {
        let bin = Path::new(r"C:\Program Files\Sweek's\binaries\sing-box-x86_64-pc-windows-msvc.exe");
        let script = build_windows_orphan_cleanup_script(bin);
        assert!(script.contains("Name='sing-box-x86_64-pc-windows-msvc.exe'"));
        assert!(script.contains(r"ExecutablePath -eq 'C:\Program Files\Sweek''s\binaries\sing-box-x86_64-pc-windows-msvc.exe'"));

        let bin2 = Path::new(r"D:\Sweek\sing-box.exe");
        let script2 = build_windows_orphan_cleanup_script(bin2);
        assert!(script2.contains("Name='sing-box.exe'"));
    }

    #[test]
    fn linux_system_dns_fallback_detours_through_proxy() {
        let dir = std::env::temp_dir().join(format!("sweek-dns-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("mkdir");

        // Case 1: Only loopback in resolv.conf -> falls back to 1.1.1.1 with detour: proxy
        let loopback_conf = dir.join("resolv_loopback.conf");
        fs::write(&loopback_conf, "nameserver 127.0.0.53\n").expect("write");
        let (upstream, is_fallback) = resolve_linux_upstream_dns_from_paths(&[&loopback_conf]);
        assert_eq!(upstream, "1.1.1.1");
        assert!(is_fallback);
        let remote_fb = build_system_dns_remote(Some((&upstream, is_fallback)));
        assert_eq!(remote_fb["server"], "1.1.1.1");
        assert_eq!(remote_fb["detour"], "proxy");

        // Case 2: Usable ISP/LAN resolver in resolv.conf -> no detour
        let isp_conf = dir.join("resolv_isp.conf");
        fs::write(&isp_conf, "nameserver 192.168.1.1\n").expect("write");
        let (upstream2, is_fallback2) = resolve_linux_upstream_dns_from_paths(&[&isp_conf]);
        assert_eq!(upstream2, "192.168.1.1");
        assert!(!is_fallback2);
        let remote_isp = build_system_dns_remote(Some((&upstream2, is_fallback2)));
        assert_eq!(remote_isp["server"], "192.168.1.1");
        assert!(remote_isp.get("detour").is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stop_increments_epoch_to_cancel_inflight_start() {
        let manager = CoreManager::new();
        let initial_epoch = manager.stop_epoch.load(std::sync::atomic::Ordering::Acquire);
        assert!(!manager.is_start_cancelled(initial_epoch));
        manager.stop(None);
        assert!(manager.is_start_cancelled(initial_epoch));
    }
}
