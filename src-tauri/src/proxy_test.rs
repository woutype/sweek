use crate::core as sweek_core;
use crate::models::{ProxyItem, ProxyTestResult};
use crate::storage;
use serde::Deserialize;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::Manager;

const MAX_SUBSCRIPTION_BYTES: usize = 10 * 1024 * 1024;
/// The UDP probe runs next to the ping/speed test, which normally takes longer than this.
const UDP_PROBE_TIMEOUT: Duration = Duration::from_secs(2);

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

fn fail_result(msg: impl Into<String>) -> ProxyTestResult {
    ProxyTestResult {
        ok: false,
        latency_ms: None,
        speed_mbps: None,
        exit_ip: None,
        country: None,
        country_code: None,
        error: Some(msg.into()),
        udp_supported: None,
    }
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
    let bare_host = sweek_core::strip_host_brackets(&proxy.host);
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

fn build_proxy_client(proxy_url: &str, danger_insecure: bool) -> Result<reqwest::Client, String> {
    let reqwest_proxy =
        reqwest::Proxy::all(proxy_url).map_err(|e| format!("Некорректный адрес прокси: {e}"))?;
    reqwest::Client::builder()
        .proxy(reqwest_proxy)
        .danger_accept_invalid_certs(danger_insecure)
        .pool_max_idle_per_host(2)
        .timeout(Duration::from_secs(10))
        .connect_timeout(Duration::from_secs(7))
        .build()
        .map_err(|e| format!("Ошибка клиента: {e:?}"))
}

/// Tests any supported proxy protocol (SOCKS5, HTTP/HTTPS, VLESS, VMess, Trojan, Shadowsocks).
pub async fn test_proxy(app: &tauri::AppHandle, proxy: &ProxyItem) -> ProxyTestResult {
    if let Err(e) = sweek_core::validate_proxy_item(proxy) {
        return fail_result(e);
    }
    match proxy.protocol.trim().to_lowercase().as_str() {
        "" | "socks5" | "socks" => test_socks5_proxy(proxy).await,
        "http" => test_http_proxy(proxy).await,
        _ => test_via_temp_singbox(app, proxy).await,
    }
}

async fn test_http_proxy(proxy: &ProxyItem) -> ProxyTestResult {
    let scheme = if proxy
        .security
        .as_deref()
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("tls"))
    {
        "https"
    } else {
        "http"
    };
    let proxy_url = build_socks5_url(proxy, scheme);
    let insecure = proxy.insecure == Some(true);
    let client = match build_proxy_client(&proxy_url, insecure) {
        Ok(c) => c,
        Err(e) => return fail_result(e),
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
                udp_supported: None,
            }
        }
        Err(e) => fail_result(format!("{e}. Проверьте данные HTTP-прокси.")),
    }
}

struct TempSingboxGuard {
    child: Option<Child>,
    cfg_path: PathBuf,
}

impl Drop for TempSingboxGuard {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = std::fs::remove_file(&self.cfg_path);
    }
}

fn temp_test_config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_cache_dir()
        .ok()
        .or_else(|| {
            storage::data_file_path()
                .parent()
                .map(|p| p.join("cache"))
        })
        .ok_or_else(|| "Не удалось определить папку кеша для теста".to_string())?;
    let dir = base.join("proxy-tests");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Не удалось создать папку кеша для теста: {e}"))?;
    storage::set_private_dir_perms(&dir);
    Ok(dir)
}

fn build_temp_config(proxy: &ProxyItem, port: u16) -> serde_json::Value {
    serde_json::json!({
        "log": { "level": "error" },
        "inbounds": [{
            "type": "mixed",
            "tag": "test-in",
            "listen": "127.0.0.1",
            "listen_port": port
        }],
        "outbounds": [
            sweek_core::build_proxy_outbound(proxy),
            { "type": "direct", "tag": "direct" }
        ],
        "route": {
            "final": "proxy"
        }
    })
}

/// Asks a SOCKS5 server for `UDP ASSOCIATE` (RFC 1928, password auth per RFC 1929).
/// `Some(true)`: granted, `Some(false)`: refused, `None`: could not tell.
/// A granted request does not prove that datagrams actually get through.
fn probe_socks5_udp(
    host: &str,
    port: u16,
    username: &str,
    password: &str,
    budget: Duration,
) -> Option<bool> {
    let deadline = Instant::now() + budget;
    let remaining = || {
        deadline
            .checked_duration_since(Instant::now())
            .filter(|d| !d.is_zero())
    };
    let mut stream = (host, port)
        .to_socket_addrs()
        .ok()?
        .find_map(|addr| TcpStream::connect_timeout(&addr, remaining()?).ok())?;
    let mut exchange = |request: &[u8]| -> Option<[u8; 2]> {
        let left = remaining()?;
        stream.set_write_timeout(Some(left)).ok()?;
        stream.set_read_timeout(Some(left)).ok()?;
        stream.write_all(request).ok()?;
        let mut reply = [0u8; 2];
        stream.read_exact(&mut reply).ok()?;
        Some(reply)
    };

    let has_auth = !username.is_empty();
    let greeting: &[u8] = if has_auth { &[5, 2, 0, 2] } else { &[5, 1, 0] };
    match exchange(greeting)? {
        [5, 0] => {}
        [5, 2] if has_auth => {
            let mut auth = vec![1, u8::try_from(username.len()).ok()?];
            auth.extend_from_slice(username.as_bytes());
            auth.push(u8::try_from(password.len()).ok()?);
            auth.extend_from_slice(password.as_bytes());
            if exchange(&auth)?[1] != 0 {
                return None;
            }
        }
        _ => return None,
    }

    // CMD 3 = UDP ASSOCIATE; 0.0.0.0:0 because the client address is not known in advance.
    let [version, status] = exchange(&[5, 3, 0, 1, 0, 0, 0, 0, 0, 0])?;
    (version == 5).then_some(status == 0)
}

/// Spawns a short-lived local sing-box instance on an ephemeral port to test VLESS/VMess/Trojan/SS.
async fn test_via_temp_singbox(app: &tauri::AppHandle, proxy: &ProxyItem) -> ProxyTestResult {
    let bin = match sweek_core::resolve_singbox_binary(app) {
        Ok(b) => b,
        Err(e) => return fail_result(e),
    };
    let port = match sweek_core::pick_free_port() {
        Some(p) => p,
        None => return fail_result("Не удалось выделить локальный порт для теста"),
    };
    let cfg_dir = match temp_test_config_dir(app) {
        Ok(d) => d,
        Err(e) => return fail_result(e),
    };

    let cfg = build_temp_config(proxy, port);

    let cfg_path = cfg_dir.join(format!(
        "sweek-test-{}-{port}.json",
        std::process::id()
    ));
    if let Err(e) = storage::write_private_file(&cfg_path, cfg.to_string().as_bytes()) {
        return fail_result(format!("Ошибка временного конфига: {e}"));
    }

    let mut cmd = Command::new(&bin);
    cmd.args(["run", "-c"])
        .arg(&cfg_path)
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let _ = std::fs::remove_file(&cfg_path);
            return fail_result(format!("Не удалось запустить sing-box для теста: {e}"));
        }
    };

    let stderr_tail: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    if let Some(stderr) = child.stderr.take() {
        let buf = stderr_tail.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                if let Ok(mut guard) = buf.lock() {
                    if guard.len() >= 10 {
                        guard.remove(0);
                    }
                    guard.push(line);
                }
            }
        });
    }

    let mut guard = TempSingboxGuard {
        child: Some(child),
        cfg_path: cfg_path.clone(),
    };

    // Wait up to 2s for local test port to open
    let addr = format!("127.0.0.1:{port}");
    let mut ready = false;
    let mut exited_early = false;
    for _ in 0..25 {
        tokio::time::sleep(Duration::from_millis(80)).await;
        if let Some(child_ref) = guard.child.as_mut() {
            if let Ok(Some(_)) = child_ref.try_wait() {
                exited_early = true;
                break;
            }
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
        let err_detail = stderr_tail
            .lock()
            .ok()
            .and_then(|b| b.last().cloned())
            .filter(|s| !s.trim().is_empty());
        if exited_early {
            if let Some(detail) = err_detail {
                fail_result(format!("Некорректная конфигурация узла: {detail}"))
            } else {
                fail_result("Некорректная конфигурация узла или ядро завершилось с ошибкой")
            }
        } else {
            fail_result("Некорректная конфигурация узла или сервер не отвечает")
        }
    } else {
        let local_proxy_url = format!("socks5h://127.0.0.1:{port}");
        match build_proxy_client(&local_proxy_url, false) {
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
                        udp_supported: None,
                    }
                }
                Err(e) => fail_result(format!("{e}. Проверьте параметры подключения.")),
            },
            Err(e) => fail_result(e),
        }
    };

    if let Some(mut c) = guard.child.take() {
        let _ = tokio::task::spawn_blocking(move || {
            let _ = c.kill();
            let _ = c.wait();
        })
        .await;
    }
    let _ = std::fs::remove_file(&guard.cfg_path);
    result
}

fn is_blocked_ssrf_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            let is_cgnat = octets[0] == 100 && (octets[1] & 0b1100_0000) == 64;
            let is_ietf_protocol = octets[0] == 192 && octets[1] == 0 && octets[2] == 0;
            let is_benchmark = octets[0] == 198 && (octets[1] == 18 || octets[1] == 19);
            let is_reserved = octets[0] >= 240;
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                || is_cgnat
                || is_ietf_protocol
                || is_benchmark
                || is_reserved
                || octets[0] == 0
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_blocked_ssrf_ip(IpAddr::V4(mapped));
            }
            if let Some(compat) = v6.to_ipv4() {
                return is_blocked_ssrf_ip(IpAddr::V4(compat));
            }
            let segs = v6.segments();
            let seg0 = segs[0];
            let is_ula = (seg0 & 0xfe00) == 0xfc00;
            let is_link_local = (seg0 & 0xffc0) == 0xfe80;
            let is_site_local = (seg0 & 0xffc0) == 0xfec0;
            let is_nat64 = segs[0] == 0x0064
                && segs[1] == 0xff9b
                && segs[2] == 0
                && segs[3] == 0
                && segs[4] == 0
                && segs[5] == 0;
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || is_ula
                || is_link_local
                || is_site_local
                || is_nat64
        }
    }
}

fn validate_subscription_url_syntax(url: &reqwest::Url) -> Result<String, String> {
    match url.scheme() {
        "http" | "https" => {}
        other => {
            return Err(format!(
                "Неподдерживаемая схема URL подписки: {other} (разрешены только http/https)"
            ));
        }
    }

    let Some(host_raw) = url.host_str() else {
        return Err("URL подписки должен содержать имя хоста".to_string());
    };
    let host = sweek_core::strip_host_brackets(host_raw).to_ascii_lowercase();
    let host_no_dot = host.trim_end_matches('.');
    if host_no_dot.is_empty()
        || host_no_dot == "localhost"
        || host_no_dot.ends_with(".localhost")
        || host_no_dot.ends_with(".local")
        || host_no_dot.ends_with(".internal")
    {
        return Err("Запрещён локальный адрес подписки".to_string());
    }

    Ok(host)
}

async fn validate_and_resolve_subscription_hop(
    url: &reqwest::Url,
) -> Result<(String, Vec<SocketAddr>), String> {
    let host = validate_subscription_url_syntax(url)?;
    let port = url.port_or_known_default().unwrap_or(443);

    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_blocked_ssrf_ip(ip) {
            return Err("Запрещён внутренний или зарезервированный IP-адрес подписки".to_string());
        }
        return Ok((host, vec![SocketAddr::new(ip, port)]));
    }

    // Fail closed if DNS lookup fails or yields 0 addresses, and verify every returned IP.
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), port))
        .await
        .map_err(|e| format!("Не удалось разрешить домен подписки: {e}"))?
        .collect();
    if addrs.is_empty() {
        return Err("Домен подписки не вернул ни одного IP-адреса".to_string());
    }
    for addr in &addrs {
        if is_blocked_ssrf_ip(addr.ip()) {
            return Err("Домен подписки указывает на внутренний IP-адрес".to_string());
        }
    }

    Ok((host, addrs))
}

/// Fetches a remote subscription URL and returns its raw body (decoding happens on frontend or here).
pub async fn fetch_subscription_text(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    let mut current_url = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("Некорректный URL подписки: {e}"))?;

    let mut final_resp: Option<reqwest::Response> = None;
    for hop in 0..=5 {
        let (host, validated_addrs) = validate_and_resolve_subscription_hop(&current_url).await?;

        let mut builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(12))
            .connect_timeout(Duration::from_secs(6))
            .user_agent("Sweek/0.2.4");

        if host.parse::<IpAddr>().is_err() {
            // Pin validated SocketAddrs so reqwest cannot re-resolve DNS to a private IP (TOCTOU/DNS rebinding).
            builder = builder.resolve_to_addrs(&host, &validated_addrs);
        }

        let client = builder
            .build()
            .map_err(|e| format!("Ошибка HTTP-клиента: {e}"))?;

        let resp = client
            .get(current_url.clone())
            .send()
            .await
            .map_err(|e| format!("Не удалось загрузить подписку: {}", e.without_url()))?;

        if resp.status().is_redirection() {
            if hop >= 5 {
                return Err("Слишком много перенаправлений".to_string());
            }
            let location = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "Некорректный заголовок перенаправления подписки".to_string())?;
            current_url = current_url
                .join(location)
                .map_err(|e| format!("Некорректный URL перенаправления подписки: {e}"))?;
            continue;
        }

        final_resp = Some(resp);
        break;
    }

    let mut resp = final_resp.ok_or_else(|| "Слишком много перенаправлений".to_string())?;

    if !resp.status().is_success() {
        return Err(format!("Сервер подписки вернул HTTP {}", resp.status()));
    }

    if let Some(len) = resp.content_length() {
        if len > MAX_SUBSCRIPTION_BYTES as u64 {
            return Err("Ответ подписки превышает лимит 10 МБ".to_string());
        }
    }

    let mut body: Vec<u8> = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Ошибка чтения ответа подписки: {}", e.without_url()))?
    {
        if body.len().saturating_add(chunk.len()) > MAX_SUBSCRIPTION_BYTES {
            return Err("Ответ подписки превышает лимит 10 МБ".to_string());
        }
        body.extend_from_slice(&chunk);
    }

    String::from_utf8(body).map_err(|_| "Ответ подписки не является корректным UTF-8 текстом".to_string())
}

/// Measures true proxy round-trip ping (like v2rayN / Clash urltest) using a keep-alive
/// HTTPS endpoint, plus download speed in MB/s and exit IP/country.
pub async fn test_socks5_proxy(proxy: &ProxyItem) -> ProxyTestResult {
    // Always use socks5h:// (remote DNS) so DNS never leaks locally on timeout or failure.
    let proxy_url = build_socks5_url(proxy, "socks5h");
    let client = match build_proxy_client(&proxy_url, false) {
        Ok(c) => c,
        Err(e) => return fail_result(e),
    };

    let host = sweek_core::wire_host(&proxy.host);
    let port = proxy.port;
    let username = proxy.username.clone().unwrap_or_default();
    let password = proxy.password.clone().unwrap_or_default();
    let udp_probe = tokio::task::spawn_blocking(move || {
        probe_socks5_udp(&host, port, &username, &password, UDP_PROBE_TIMEOUT)
    });

    match measure_real_ping(&client).await {
        Ok(ping_ms) => {
            let speed_mbps = measure_download_speed_mbps(&client).await;
            let (exit_ip, country, country_code) = fetch_exit_ip_info(&client).await;
            let udp_supported = tokio::time::timeout(UDP_PROBE_TIMEOUT, udp_probe)
                .await
                .ok()
                .and_then(Result::ok)
                .flatten();

            ProxyTestResult {
                ok: true,
                latency_ms: Some(ping_ms),
                speed_mbps,
                exit_ip,
                country,
                country_code,
                error: None,
                udp_supported,
            }
        }
        Err(e) => fail_result(format!(
            "{e}. Попробуйте выключить дополнительный VPN или проверьте данные прокси."
        )),
    }
}

/// Checks current direct/system exit IP & speed (used for Leak Test in Settings).
pub async fn check_direct_ip() -> ProxyTestResult {
    let client = match reqwest::Client::builder()
        .pool_max_idle_per_host(0)
        .timeout(Duration::from_secs(8))
        .connect_timeout(Duration::from_secs(5))
        .build()
    {
        Ok(c) => c,
        Err(_) => return fail_result("Ошибка клиента"),
    };

    let ping_ms = measure_real_ping(&client).await.ok();
    let (exit_ip, country, country_code) = fetch_exit_ip_info(&client).await;

    if exit_ip.is_none() && ping_ms.is_none() {
        return fail_result("Нет ответа от сети");
    }

    ProxyTestResult {
        ok: true,
        latency_ms: ping_ms,
        speed_mbps: None,
        exit_ip,
        country,
        country_code,
        error: None,
        udp_supported: None,
    }
}

/// Checks if an IPv6-only endpoint is reachable (returns `Some(ip)` if IPv6 leaks).
async fn check_ipv6_leak() -> Option<String> {
    #[derive(Deserialize)]
    struct IpifyResp {
        ip: String,
    }
    let client = reqwest::Client::builder()
        .pool_max_idle_per_host(0)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(3))
        .connect_timeout(Duration::from_secs(2))
        .build()
        .ok()?;
    let resp = client
        .get("https://api6.ipify.org?format=json")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let data = resp.json::<IpifyResp>().await.ok()?;
    let ip = data.ip.trim();
    ip.parse::<std::net::Ipv6Addr>().ok().map(|v| v.to_string())
}

/// Extracts custom DoH URLs (e.g. `DoH: https://xbox-dns.ru/dns-query`) from `ipconfig /all`.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn parse_windows_doh_lines(output: &str) -> Vec<String> {
    let mut urls: Vec<String> = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        let rest = if let Some(after) = trimmed.strip_prefix("DoH:") {
            after.trim()
        } else if let Some(idx) = trimmed.find("https://") {
            if trimmed.to_ascii_lowercase().contains("doh") {
                trimmed[idx..].trim()
            } else {
                continue;
            }
        } else {
            continue;
        };
        let url = rest.split_whitespace().next().unwrap_or("").trim();
        if url.starts_with("https://") && !urls.iter().any(|u| u.eq_ignore_ascii_case(url)) {
            urls.push(url.to_string());
        }
    }
    urls
}

fn detect_system_doh() -> Vec<String> {
    #[cfg(target_os = "windows")]
    {
        let out = Command::new("ipconfig")
            .arg("/all")
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        match out {
            Ok(o) => {
                let text = String::from_utf8_lossy(&o.stdout);
                parse_windows_doh_lines(&text)
            }
            Err(_) => Vec::new(),
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        Vec::new()
    }
}

/// Runs IPv4 exit check, IPv6 reachability check, and Windows system DoH detection.
pub async fn run_leak_check() -> crate::models::LeakCheckReport {
    let (ipv4_res, ipv6_addr) = tokio::join!(check_direct_ip(), check_ipv6_leak());
    let system_doh = tokio::task::spawn_blocking(detect_system_doh)
        .await
        .unwrap_or_default();

    crate::models::LeakCheckReport {
        ipv4_ok: ipv4_res.ok,
        ipv4: ipv4_res.exit_ip,
        country: ipv4_res.country,
        country_code: ipv4_res.country_code,
        latency_ms: ipv4_res.latency_ms,
        ipv4_error: ipv4_res.error,
        ipv6_leaked: ipv6_addr.is_some(),
        ipv6_addr,
        system_doh,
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
                match client.get(url).send().await {
                    Ok(resp2) if resp2.status().is_success() => {
                        let _ = resp2.bytes().await;
                        let ms = start.elapsed().as_millis() as u64;
                        return Ok(ms.max(1));
                    }
                    Ok(resp2) => {
                        last_err = format!("HTTP {}", resp2.status());
                    }
                    Err(e) => {
                        last_err = if e.is_timeout() {
                            String::from("Таймаут ответа от прокси")
                        } else if e.is_connect() {
                            String::from("Не удалось подключиться к прокси")
                        } else {
                            String::from("Нет ответа от прокси")
                        };
                    }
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

fn iso2_country_name(code: &str) -> Option<&'static str> {
    match code.trim().to_ascii_uppercase().as_str() {
        "AD" => Some("Andorra"),
        "AE" => Some("United Arab Emirates"),
        "AM" => Some("Armenia"),
        "AR" => Some("Argentina"),
        "AT" => Some("Austria"),
        "AU" => Some("Australia"),
        "AZ" => Some("Azerbaijan"),
        "BE" => Some("Belgium"),
        "BG" => Some("Bulgaria"),
        "BR" => Some("Brazil"),
        "BY" => Some("Belarus"),
        "CA" => Some("Canada"),
        "CH" => Some("Switzerland"),
        "CL" => Some("Chile"),
        "CN" => Some("China"),
        "CY" => Some("Cyprus"),
        "CZ" => Some("Czechia"),
        "DE" => Some("Germany"),
        "DK" => Some("Denmark"),
        "EE" => Some("Estonia"),
        "ES" => Some("Spain"),
        "FI" => Some("Finland"),
        "FR" => Some("France"),
        "GB" => Some("United Kingdom"),
        "GE" => Some("Georgia"),
        "GR" => Some("Greece"),
        "HK" => Some("Hong Kong"),
        "HR" => Some("Croatia"),
        "HU" => Some("Hungary"),
        "ID" => Some("Indonesia"),
        "IE" => Some("Ireland"),
        "IL" => Some("Israel"),
        "IN" => Some("India"),
        "IS" => Some("Iceland"),
        "IT" => Some("Italy"),
        "JP" => Some("Japan"),
        "KR" => Some("South Korea"),
        "KZ" => Some("Kazakhstan"),
        "LT" => Some("Lithuania"),
        "LU" => Some("Luxembourg"),
        "LV" => Some("Latvia"),
        "MD" => Some("Moldova"),
        "MX" => Some("Mexico"),
        "MY" => Some("Malaysia"),
        "NL" => Some("Netherlands"),
        "NO" => Some("Norway"),
        "NZ" => Some("New Zealand"),
        "PL" => Some("Poland"),
        "PT" => Some("Portugal"),
        "RO" => Some("Romania"),
        "RS" => Some("Serbia"),
        "RU" => Some("Russia"),
        "SE" => Some("Sweden"),
        "SG" => Some("Singapore"),
        "SK" => Some("Slovakia"),
        "TH" => Some("Thailand"),
        "TR" => Some("Turkey"),
        "TW" => Some("Taiwan"),
        "UA" => Some("Ukraine"),
        "US" => Some("United States"),
        "UZ" => Some("Uzbekistan"),
        "VN" => Some("Vietnam"),
        "ZA" => Some("South Africa"),
        _ => None,
    }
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
                let country_code = info
                    .country
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_ascii_uppercase());
                let country = country_code
                    .as_deref()
                    .and_then(|c| iso2_country_name(c).map(str::to_string))
                    .or_else(|| country_code.clone());
                return (info.ip, country, country_code);
            }
        }
    }

    (None, None, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_ssrf_ips_and_allows_public() {
        assert!(is_blocked_ssrf_ip("127.0.0.1".parse().unwrap()));
        assert!(is_blocked_ssrf_ip("10.0.0.1".parse().unwrap()));
        assert!(is_blocked_ssrf_ip("172.16.5.4".parse().unwrap()));
        assert!(is_blocked_ssrf_ip("192.168.1.1".parse().unwrap()));
        assert!(is_blocked_ssrf_ip("192.0.0.1".parse().unwrap()));
        assert!(is_blocked_ssrf_ip("240.0.0.1".parse().unwrap()));
        assert!(is_blocked_ssrf_ip("169.254.169.254".parse().unwrap()));
        assert!(is_blocked_ssrf_ip("100.64.0.1".parse().unwrap()));
        assert!(is_blocked_ssrf_ip("::1".parse().unwrap()));
        assert!(is_blocked_ssrf_ip("fc00::1".parse().unwrap()));
        assert!(is_blocked_ssrf_ip("fe80::1".parse().unwrap()));
        assert!(is_blocked_ssrf_ip("fec0::1".parse().unwrap()));
        assert!(is_blocked_ssrf_ip("64:ff9b::10.0.0.1".parse().unwrap()));
        assert!(is_blocked_ssrf_ip("::ffff:127.0.0.1".parse().unwrap()));
        assert!(is_blocked_ssrf_ip("::10.0.0.1".parse().unwrap()));
        assert!(!is_blocked_ssrf_ip("1.1.1.1".parse().unwrap()));
        assert!(!is_blocked_ssrf_ip("2606:4700:4700::1111".parse().unwrap()));
    }

    #[tokio::test]
    async fn rejects_ssrf_urls_and_unresolvable_hosts_fail_closed() {
        assert!(fetch_subscription_text("http://127.0.0.1:8080/sub").await.is_err());
        assert!(fetch_subscription_text("http://localhost./sub").await.is_err());
        assert!(fetch_subscription_text("https://foo.internal./sub").await.is_err());
        assert!(fetch_subscription_text("http://[::ffff:127.0.0.1]/sub").await.is_err());
        assert!(fetch_subscription_text("http://[64:ff9b::1]/sub").await.is_err());
        assert!(fetch_subscription_text("https://nonexistent.invalid/sub").await.is_err());
    }

    #[test]
    fn builds_socks5_url_with_ipv6_and_encoding() {
        let proxy = ProxyItem {
            host: "[2001:db8::1]".to_string(),
            port: 1080,
            username: Some("u@ser".to_string()),
            password: Some("p:a/s?".to_string()),
            ..Default::default()
        };
        assert_eq!(
            build_socks5_url(&proxy, "socks5h"),
            "socks5h://u%40ser:p%3Aa%2Fs%3F@[2001:db8::1]:1080"
        );
    }

    /// One-connection SOCKS5 server: answers each client message with the next reply.
    fn fake_socks5(replies: Vec<Vec<u8>>) -> u16 {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        std::thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            let mut buf = [0u8; 600];
            for reply in replies {
                if !matches!(stream.read(&mut buf), Ok(n) if n > 0) {
                    return;
                }
                let _ = stream.write_all(&reply);
            }
            // Stay open (silent) until the client gives up.
            let _ = stream.read(&mut buf);
        });
        port
    }

    #[test]
    fn detects_socks5_udp_associate_support() {
        let probe = |replies: Vec<Vec<u8>>, user: &str| {
            let port = fake_socks5(replies);
            probe_socks5_udp("127.0.0.1", port, user, "pw", Duration::from_millis(500))
        };
        let granted = vec![5, 0, 0, 1, 127, 0, 0, 1, 4, 56];
        assert_eq!(probe(vec![vec![5, 0], granted.clone()], ""), Some(true));
        assert_eq!(probe(vec![vec![5, 2], vec![1, 0], granted], "u"), Some(true));
        // 0x07 = command not supported.
        assert_eq!(probe(vec![vec![5, 0], vec![5, 7]], ""), Some(false));
        assert_eq!(probe(vec![vec![5, 2], vec![1, 1]], "u"), None);
        assert_eq!(probe(vec![vec![5, 0]], ""), None);
    }

    /// Runs the real bundled core on every temp config, so that fatal startup or dial errors
    /// of the current sing-box version fail the test. Skipped when the binary is absent.
    #[test]
    fn temp_configs_run_on_bundled_singbox() {
        let name = if cfg!(target_os = "windows") {
            "sing-box-x86_64-pc-windows-msvc.exe"
        } else if cfg!(target_os = "macos") {
            "sing-box-aarch64-apple-darwin"
        } else {
            "sing-box-x86_64-unknown-linux-gnu"
        };
        let bin = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries").join(name);
        if !bin.is_file() {
            eprintln!("skipped: {} not found", bin.display());
            return;
        }

        let base = |protocol: &str| ProxyItem {
            protocol: protocol.to_string(),
            host: "198.51.100.10".to_string(),
            port: 443,
            uuid: Some("11111111-1111-1111-1111-111111111111".to_string()),
            password: Some("secret".to_string()),
            security: Some("tls".to_string()),
            sni: Some("www.microsoft.com".to_string()),
            ..Default::default()
        };
        let transport = |protocol: &str, kind: &str| ProxyItem {
            transport: Some(kind.to_string()),
            path: Some("/path".to_string()),
            ..base(protocol)
        };
        let cases = [
            ("vless-reality", ProxyItem {
                security: Some("reality".to_string()),
                public_key: Some("a".repeat(43)),
                short_id: Some("01234567".to_string()),
                flow: Some("xtls-rprx-vision".to_string()),
                ..base("vless")
            }),
            ("vless-ws", transport("vless", "ws")),
            ("vless-grpc", transport("vless", "grpc")),
            ("vmess-ws", transport("vmess", "ws")),
            ("trojan", base("trojan")),
            ("shadowsocks", ProxyItem {
                security: None,
                method: Some("aes-256-gcm".to_string()),
                ..base("shadowsocks")
            }),
            // A domain server goes through sing-box's resolver path, unlike an IP.
            ("trojan-domain", ProxyItem {
                host: "proxy.invalid".to_string(),
                ..base("trojan")
            }),
        ];

        for (label, proxy) in cases {
            let port = sweek_core::pick_free_port().expect("free port");
            let cfg_path = std::env::temp_dir()
                .join(format!("sweek-temp-{}-{label}.json", std::process::id()));
            std::fs::write(&cfg_path, build_temp_config(&proxy, port).to_string())
                .expect("write config");
            let child = Command::new(&bin)
                .args(["run", "-c"])
                .arg(&cfg_path)
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .expect("spawn sing-box");
            let mut guard = TempSingboxGuard {
                child: Some(child),
                cfg_path,
            };

            let stream = (0..40).find_map(|_| {
                std::thread::sleep(Duration::from_millis(100));
                TcpStream::connect(("127.0.0.1", port)).ok()
            });
            // Send one CONNECT so the outbound is really dialled, not only parsed.
            let ready = stream.is_some();
            if let Some(mut stream) = stream {
                let _ = stream.write_all(&[5, 1, 0]);
                let _ = stream.read(&mut [0u8; 2]);
                let _ = stream.write_all(&[5, 1, 0, 1, 203, 0, 113, 1, 1, 187]);
                std::thread::sleep(Duration::from_millis(300));
            }

            let mut child = guard.child.take().expect("child");
            let alive = child.try_wait().expect("try_wait").is_none();
            let _ = child.kill();
            let output = child.wait_with_output().expect("output");
            assert!(
                ready && alive,
                "sing-box failed for {label}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }

    #[test]
    fn parses_windows_doh_urls_from_ipconfig() {
        let sample = "\
   DNS-серверы . . . . . . . . . : 111.88.96.50\n\
                                     DoH: https://xbox-dns.ru/dns-query\n\
                                     DoH: https://xbox-dns.ru/dns-query\n\
                                     DoH: https://dns.google/dns-query (active)\n\
   Default Gateway . . . . . . . : 192.168.1.1\n";
        let found = parse_windows_doh_lines(sample);
        assert_eq!(
            found,
            vec![
                "https://xbox-dns.ru/dns-query".to_string(),
                "https://dns.google/dns-query".to_string(),
            ]
        );
        assert!(parse_windows_doh_lines("DNS Servers: 1.1.1.1\n").is_empty());
    }
}
