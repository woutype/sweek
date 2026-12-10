use crate::models::{ProxyItem, ProxyTestResult};
use serde::Deserialize;
use std::time::{Duration, Instant};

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
