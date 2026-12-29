use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct ProxyItem {
    pub id: String,
    pub name: String,
    pub protocol: String, // "socks5" | "http" | "vless" | "vmess" | "trojan" | "shadowsocks"
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
    pub uuid: Option<String>,
    pub method: Option<String>,
    pub security: Option<String>,    // "none" | "tls" | "reality"
    pub sni: Option<String>,
    pub fingerprint: Option<String>,
    pub flow: Option<String>,
    pub public_key: Option<String>,
    pub short_id: Option<String>,
    pub transport: Option<String>,   // "tcp" | "ws" | "grpc" | "http"
    pub path: Option<String>,
    pub host_header: Option<String>,
    pub alpn: Option<String>,
    pub insecure: Option<bool>,
    pub latency_ms: Option<u64>,
    pub speed_mbps: Option<f64>,
    pub exit_ip: Option<String>,
    pub country: Option<String>,
    pub country_code: Option<String>,
    pub udp_supported: Option<bool>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppSettings {
    pub capture_mode: String,  // "tun" | "system_proxy"
    pub routing_mode: String,  // "rule" | "global"
    pub local_port: u16,
    pub dns_server: String,    // "cloudflare" | "google" | "system"
    pub lan_bypass: bool,
    pub block_quic: bool,
    pub block_ads: bool,
    pub theme: String,         // "dark" | "light" | "system"
    pub minimize_to_tray: bool,
    pub autostart: bool,
    pub always_admin: bool,
    pub global_hotkey: Option<String>,
    pub hud_enabled: bool,
    pub hud_position: String,  // "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right"
    pub hud_anim_ms: u64,
    pub hud_stay_ms: u64,
    pub sidebar_expanded: bool,
    pub last_tab: String,      // "dashboard" | "proxies" | "requests" | "settings"
    pub whitelist: Vec<String>,
    pub blacklist: Vec<String>,
    pub bypass_apps: Vec<String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            #[cfg(target_os = "macos")]
            capture_mode: "system_proxy".to_string(),
            #[cfg(not(target_os = "macos"))]
            capture_mode: "tun".to_string(),
            routing_mode: "rule".to_string(),
            local_port: 10811,
            dns_server: "cloudflare".to_string(),
            lan_bypass: true,
            block_quic: true,
            block_ads: false,
            theme: "dark".to_string(),
            minimize_to_tray: true,
            autostart: false,
            always_admin: true,
            global_hotkey: None,
            hud_enabled: true,
            hud_position: "bottom-right".to_string(),
            hud_anim_ms: 340,
            hud_stay_ms: 2700,
            sidebar_expanded: false,
            last_tab: "dashboard".to_string(),
            whitelist: vec![
                "localhost".to_string(),
                "127.0.0.1".to_string(),
                "*.local".to_string(),
            ],
            blacklist: vec![],
            bypass_apps: vec![],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct WindowBounds {
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub maximized: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AppData {
    pub proxies: Vec<ProxyItem>,
    pub active_proxy_id: Option<String>,
    pub settings: AppSettings,
    pub window: Option<WindowBounds>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTestResult {
    pub ok: bool,
    pub latency_ms: Option<u64>,
    pub speed_mbps: Option<f64>,
    pub exit_ip: Option<String>,
    pub country: Option<String>,
    pub country_code: Option<String>,
    pub error: Option<String>,
    pub udp_supported: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeakCheckReport {
    pub ipv4_ok: bool,
    pub ipv4: Option<String>,
    pub country: Option<String>,
    pub country_code: Option<String>,
    pub latency_ms: Option<u64>,
    pub ipv4_error: Option<String>,
    pub ipv6_leaked: bool,
    pub ipv6_addr: Option<String>,
    pub system_doh: Vec<String>,
}
