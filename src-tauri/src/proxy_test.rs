use crate::core as sweek_core;
use crate::models::{ProxyItem, ProxyTestResult};
use serde::Deserialize;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Deserialize)]
struct IpWhoResponse {
    success: Option<bool>,
    ip: Option<String>,
    country: Option<String>,
    country_code: Option<String>,
}

#[derive(Debug, Deserialize)]
struct IpInfoResponse {
    ip: Option<String>,
    country: Option<String>,
}

fn pct_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push('%');
                out.push_str(&format!("{b:02X}"));
            }
        }
    }
    out
}

fn build_socks5_url(proxy: &ProxyItem, scheme: &str) -> String {
    // IPv6 literals must be wrapped in brackets inside a URL authority.
    let bare_host = proxy.host.trim().trim_start_matches('[').trim_end_matches(']');
    let host = if bare_host.contains(':') {
        format!("[{bare_host}]")
    } else {
        bare_host.to_string()
    };
    match (&proxy.username, &proxy.password) {
        (Some(user), Some(pass)) if !user.is_empty() => {
            format!(
                "{scheme}://{}:{}@{}:{}",
                pct_encode(user),
                pct_encode(pass),
                host,
                proxy.port
            )
        }
        (Some(user), None) if !user.is_empty() => {
            format!("{scheme}://{}@{}:{}", pct_encode(user), host, proxy.port)
        }
        _ => format!("{scheme}://{}:{}", host, proxy.port),
    }
}

fn build_proxy_client(proxy_url: &str) -> Result<reqwest::Client, String> {
    let reqwest_proxy =
        reqwest::Proxy::all(proxy_url).map_err(|e| format!("Некорректный адрес прокси: {e}"))?;
    reqwest::Client::builder()
        .proxy(reqwest_proxy)
        .pool_max_idle_per_host(2)
        .timeout(Duration::from_secs(10))
        .connect_timeout(Duration::from_secs(7))
        .build()
        .map_err(|e| format!("Ошибка клиента: {e:?}"))
}

/// Tests any supported proxy protocol (SOCKS5, HTTP/HTTPS, VLESS, VMess, Trojan, Shadowsocks).
pub async fn test_proxy(app: &tauri::AppHandle, proxy: &ProxyItem) -> ProxyTestResult {
    match proxy.protocol.trim().to_lowercase().as_str() {
        "" | "socks5" | "socks" => test_socks5_proxy(proxy).await,
        "http" => test_http_proxy(proxy).await,
        _ => test_via_temp_singbox(app, proxy).await,
    }
}

async fn test_http_proxy(proxy: &ProxyItem) -> ProxyTestResult {
    let scheme = if proxy.security.as_deref() == Some("tls") {
        "https"
    } else {
        "http"
    };
    let proxy_url = build_socks5_url(proxy, scheme);
    let client = match build_proxy_client(&proxy_url) {
        Ok(c) => c,
        Err(e) => {
            return ProxyTestResult {
                ok: false,
                latency_ms: None,
                speed_mbps: None,
                exit_ip: None,
                country: None,
                country_code: None,
                error: Some(e),
            };
        }
    };
    match measure_real_ping(&client).await {
        Ok(ping_ms) => {
            let speed_mbps = measure_download_speed_mbps(&client).await;
            let (exit_ip, country, country_code) = fetch_exit_ip_info(&client).await;
            ProxyTestResult {
                ok: true,
                latency_ms: Some(ping_ms),
                speed_mbps,
                exit_ip,
                country,
                country_code,
                error: None,
            }
        }
        Err(e) => ProxyTestResult {
            ok: false,
            latency_ms: None,
            speed_mbps: None,
            exit_ip: None,
            country: None,
            country_code: None,
            error: Some(format!("{e}. Проверьте данные HTTP-прокси.")),
        },
    }
}

/// Spawns a short-lived local sing-box instance on an ephemeral port to test VLESS/VMess/Trojan/SS.
async fn test_via_temp_singbox(app: &tauri::AppHandle, proxy: &ProxyItem) -> ProxyTestResult {
    let fail = |msg: String| ProxyTestResult {
        ok: false,
        latency_ms: None,
        speed_mbps: None,
        exit_ip: None,
        country: None,
        country_code: None,
        error: Some(msg),
    };

    let bin = match sweek_core::resolve_singbox_binary(app) {
        Ok(b) => b,
        Err(e) => return fail(e),
    };
    let port = match sweek_core::pick_free_port() {
        Some(p) => p,
        None => return fail("Не удалось выделить локальный порт для теста".to_string()),
    };

    let outbound = sweek_core::build_proxy_outbound(proxy);
    let cfg = serde_json::json!({
        "log": { "level": "error" },
        "inbounds": [{
            "type": "mixed",
            "tag": "test-in",
            "listen": "127.0.0.1",
            "listen_port": port
        }],
        "outbounds": [
            outbound,
            { "type": "direct", "tag": "direct" }
        ],
        "route": {
            "final": "proxy"
        }
    });

    let cfg_path = std::env::temp_dir().join(format!(
        "sweek-test-{}-{port}.json",
        std::process::id()
    ));
    if let Err(e) = std::fs::write(&cfg_path, cfg.to_string()) {
        return fail(format!("Ошибка временного конфига: {e}"));
    }

    let mut cmd = Command::new(&bin);
    cmd.args(["run", "-c"])
        .arg(&cfg_path)
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let _ = std::fs::remove_file(&cfg_path);
            return fail(format!("Не удалось запустить sing-box для теста: {e}"));
        }
    };

    // Wait up to 2s for local test port to open
    let addr = format!("127.0.0.1:{port}");
    let mut ready = false;
    for _ in 0..25 {
        tokio::time::sleep(Duration::from_millis(80)).await;
        if let Ok(Some(_)) = child.try_wait() {
            break;
        }
        if matches!(
            tokio::time::timeout(
                Duration::from_millis(60),
                tokio::net::TcpStream::connect(&addr),
            )
            .await,
            Ok(Ok(_))
        ) {
            ready = true;
            break;
        }
    }

    let result = if !ready {
        fail("Некорректная конфигурация узла или сервер не отвечает".to_string())
    } else {
        let local_proxy_url = format!("socks5h://127.0.0.1:{port}");
        match build_proxy_client(&local_proxy_url) {
            Ok(client) => match measure_real_ping(&client).await {
                Ok(ping_ms) => {
                    let speed_mbps = measure_download_speed_mbps(&client).await;
                    let (exit_ip, country, country_code) = fetch_exit_ip_info(&client).await;
                    ProxyTestResult {
                        ok: true,
                        latency_ms: Some(ping_ms),
                        speed_mbps,
                        exit_ip,
                        country,
                        country_code,
                        error: None,
                    }
                }
                Err(e) => fail(format!("{e}. Проверьте параметры подключения.")),
            },
            Err(e) => fail(e),
        }
    };

    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::remove_file(&cfg_path);
    result
}

/// Fetches a remote subscription URL and returns its raw body (decoding happens on frontend or here).
pub async fn fetch_subscription_text(url: &str) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .connect_timeout(Duration::from_secs(6))
        .user_agent("Sweek/0.2.4")
        .build()
        .map_err(|e| format!("Ошибка HTTP-клиента: {e}"))?;

    let resp = client
        .get(url.trim())
        .send()
        .await
        .map_err(|e| format!("Не удалось загрузить подписку: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Сервер подписки вернул HTTP {}", resp.status()));
    }

    resp.text()
        .await
        .map_err(|e| format!("Ошибка чтения ответа подписки: {e}"))
}

/// Measures true proxy round-trip ping (like v2rayN / Clash urltest) using a keep-alive
/// HTTPS endpoint, plus download speed in MB/s and exit IP/country.
pub async fn test_socks5_proxy(proxy: &ProxyItem) -> ProxyTestResult {
    // Try socks5h:// (remote DNS) first, then fallback to socks5:// (local DNS)
    // in case the SOCKS5 server does not support ATYP=0x03 domain requests.
    let mut last_err = String::from("Нет ответа от прокси");

    for scheme in ["socks5h", "socks5"] {
        let proxy_url = build_socks5_url(proxy, scheme);
        let client = match build_proxy_client(&proxy_url) {
            Ok(c) => c,
            Err(e) => {
                last_err = e;
                continue;
            }
        };

        match measure_real_ping(&client).await {
            Ok(ping_ms) => {
                let speed_mbps = measure_download_speed_mbps(&client).await;
                let (exit_ip, country, country_code) = fetch_exit_ip_info(&client).await;

                return ProxyTestResult {
                    ok: true,
                    latency_ms: Some(ping_ms),
                    speed_mbps,
                    exit_ip,
                    country,
                    country_code,
                    error: None,
                };
            }
            Err(e) => {
                last_err = e;
            }
        }
    }

    let friendly_err = format!(
        "{last_err}. Попробуйте выключить дополнительный VPN или проверьте данные прокси."
    );

    ProxyTestResult {
        ok: false,
        latency_ms: None,
        speed_mbps: None,
        exit_ip: None,
        country: None,
        country_code: None,
        error: Some(friendly_err),
    }
}

/// Checks current direct/system exit IP & speed (used for Leak Test in Settings).
pub async fn check_direct_ip() -> ProxyTestResult {
    static DIRECT_CLIENT: std::sync::OnceLock<Option<reqwest::Client>> = std::sync::OnceLock::new();
    let client = match DIRECT_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(8))
                .connect_timeout(Duration::from_secs(5))
                .build()
                .ok()
        })
        .as_ref()
    {
        Some(c) => c,
        None => {
            return ProxyTestResult {
                ok: false,
                latency_ms: None,
                speed_mbps: None,
                exit_ip: None,
                country: None,
                country_code: None,
                error: Some("Ошибка клиента".to_string()),
            };
        }
    };

    let ping_ms = measure_real_ping(&client).await.ok();
    let (exit_ip, country, country_code) = fetch_exit_ip_info(&client).await;

    if exit_ip.is_none() && ping_ms.is_none() {
        return ProxyTestResult {
            ok: false,
            latency_ms: None,
            speed_mbps: None,
            exit_ip: None,
            country: None,
            country_code: None,
            error: Some("Нет ответа от сети".to_string()),
        };
    }

    ProxyTestResult {
        ok: true,
        latency_ms: ping_ms,
        speed_mbps: None,
        exit_ip,
        country,
        country_code,
        error: None,
    }
}

async fn measure_real_ping(client: &reqwest::Client) -> Result<u64, String> {
    let endpoints = [
        "https://www.gstatic.com/generate_204",
        "https://cp.cloudflare.com/generate_204",
        "https://1.1.1.1/cdn-cgi/trace",
        "https://ipwho.is/",
    ];

    let mut last_err = String::from("Нет ответа от прокси");
    for url in endpoints {
        match client.get(url).send().await {
            Ok(resp) if resp.status().is_success() => {
                let _ = resp.bytes().await;
                let start = Instant::now();
                if let Ok(resp2) = client.get(url).send().await {
                    let _ = resp2.bytes().await;
                    let ms = start.elapsed().as_millis() as u64;
                    return Ok(ms.max(1));
                }
            }
            Ok(resp) => {
                last_err = format!("HTTP {}", resp.status());
            }
            Err(e) => {
                if e.is_timeout() {
                    last_err = String::from("Таймаут ответа от прокси");
                } else if e.is_connect() {
                    last_err = String::from("Не удалось подключиться к прокси");
                } else {
                    last_err = String::from("Нет ответа от прокси");
                }
            }
        }
    }
    Err(last_err)
}

async fn measure_download_speed_mbps(client: &reqwest::Client) -> Option<f64> {
    let url = "https://speed.cloudflare.com/__down?bytes=25000000";
    let mut resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }

    let start = Instant::now();
    let warmup = Duration::from_millis(250);
    let max_duration = Duration::from_millis(2500);
    let mut total_bytes: usize = 0;
    let mut sustained_bytes: usize = 0;
    let mut sustained_start: Option<Instant> = None;

    while start.elapsed() < max_duration {
        let remaining = max_duration.saturating_sub(start.elapsed());
        match tokio::time::timeout(remaining, resp.chunk()).await {
            Ok(Ok(Some(chunk))) => {
                total_bytes += chunk.len();
                let now = Instant::now();
                if now.duration_since(start) >= warmup {
                    if sustained_start.is_none() {
                        sustained_start = Some(now);
                    } else {
                        sustained_bytes += chunk.len();
                    }
                }
            }
            _ => break,
        }
    }

    let (bytes, elapsed) = if let Some(s_start) = sustained_start {
        let s_elapsed = s_start.elapsed().as_secs_f64();
        if sustained_bytes > 0 && s_elapsed >= 0.45 {
            (sustained_bytes, s_elapsed)
        } else {
            (total_bytes, start.elapsed().as_secs_f64())
        }
    } else {
        (total_bytes, start.elapsed().as_secs_f64())
    };

    if bytes == 0 || elapsed <= 0.01 {
        return None;
    }

    let mb_per_sec = (bytes as f64) / (1024.0 * 1024.0) / elapsed;
    Some((mb_per_sec * 100.0).round() / 100.0)
}

async fn fetch_exit_ip_info(
    client: &reqwest::Client,
) -> (Option<String>, Option<String>, Option<String>) {
    if let Ok(resp) = client.get("https://ipwho.is/").send().await {
        if resp.status().is_success() {
            if let Ok(info) = resp.json::<IpWhoResponse>().await {
                if info.success.unwrap_or(true) && info.ip.is_some() {
                    return (info.ip, info.country, info.country_code);
                }
            }
        }
    }

    if let Ok(resp) = client.get("https://ipinfo.io/json").send().await {
        if resp.status().is_success() {
            if let Ok(info) = resp.json::<IpInfoResponse>().await {
                return (info.ip, info.country.clone(), info.country);
            }
        }
    }

    (None, None, None)
}
