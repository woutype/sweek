use crate::storage;
use std::fs;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

static SYSPROXY_LOCK: Mutex<()> = Mutex::new(());
static SYSPROXY_GEN: AtomicU64 = AtomicU64::new(0);

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Exists while Sweek owns the OS proxy settings; holds the local port it pointed them at.
fn marker_path() -> PathBuf {
    storage::data_file_path().with_file_name("system-proxy.active")
}

/// Enables OS-level System Proxy pointing to `127.0.0.1:{port}` and returns `(applied, session_gen)`.
/// `Ok((false, gen))` means no supported desktop settings backend was found.
pub fn enable_system_proxy_for_session(port: u16, lan_bypass: bool) -> Result<(bool, u64), String> {
    let _guard = SYSPROXY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let gen = SYSPROXY_GEN.fetch_add(1, Ordering::AcqRel) + 1;
    // Written BEFORE touching OS settings so partial failures and crashes are still cleaned up.
    storage::write_private_file(&marker_path(), port.to_string().as_bytes())
        .map_err(|e| format!("Не удалось сохранить состояние системного прокси: {e}"))?;
    let applied = apply_enable_os_proxy(port, lan_bypass)?;
    Ok((applied, gen))
}

/// Enables OS-level System Proxy pointing to `127.0.0.1:{port}`.
/// `Ok(false)` means no supported desktop settings backend was found.
#[allow(dead_code)]
pub fn enable_system_proxy(port: u16, lan_bypass: bool) -> Result<bool, String> {
    enable_system_proxy_for_session(port, lan_bypass).map(|(applied, _)| applied)
}

fn apply_enable_os_proxy(port: u16, lan_bypass: bool) -> Result<bool, String> {
    #[cfg(target_os = "linux")]
    {
        enable_linux_proxy(port, lan_bypass)
    }
    #[cfg(target_os = "windows")]
    {
        enable_windows_proxy(port, lan_bypass).map(|()| true)
    }
    #[cfg(target_os = "macos")]
    {
        enable_macos_proxy(port, lan_bypass).map(|()| true)
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        let _ = (port, lan_bypass);
        Ok(false)
    }
}

/// Restores settings left behind by a crashed session (nothing listens on the recorded port).
pub fn recover_stale_system_proxy() {
    let _guard = SYSPROXY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    recover_stale_at(&marker_path(), restore_os_proxy);
}

/// Disables OS-level System Proxy, but only if Sweek enabled it: a proxy configured by the
/// user or another program is never touched.
pub fn disable_system_proxy() {
    let _guard = SYSPROXY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    SYSPROXY_GEN.fetch_add(1, Ordering::AcqRel);
    disable_at(&marker_path(), restore_os_proxy);
}

/// Disables OS-level System Proxy only if `expected_gen` is still the active generation.
/// Prevents a detached dead-child cleanup thread from disabling a newer session's proxy.
pub fn disable_system_proxy_for_session(expected_gen: u64) {
    let _guard = SYSPROXY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    disable_if_gen_at(&marker_path(), &SYSPROXY_GEN, expected_gen, restore_os_proxy);
}

fn disable_if_gen_at(
    marker: &Path,
    gen_counter: &AtomicU64,
    expected_gen: u64,
    restore: impl FnOnce(),
) -> bool {
    if gen_counter.load(Ordering::Acquire) != expected_gen {
        return false;
    }
    disable_at(marker, restore);
    true
}

fn recover_stale_at(marker: &Path, restore: impl FnOnce()) {
    let Ok(raw) = fs::read_to_string(marker) else {
        return;
    };
    let alive = raw.trim().parse::<u16>().is_ok_and(|port| {
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok()
    });
    if !alive {
        disable_at(marker, restore);
    }
}

fn disable_at(marker: &Path, restore: impl FnOnce()) {
    if !marker.exists() {
        return;
    }
    restore();
    // A leftover marker only causes one more (harmless) disable on the next stop.
    let _ = fs::remove_file(marker);
}

fn restore_os_proxy() {
    #[cfg(target_os = "linux")]
    {
        disable_linux_proxy();
    }
    #[cfg(target_os = "windows")]
    {
        disable_windows_proxy();
    }
    #[cfg(target_os = "macos")]
    {
        disable_macos_proxy();
    }
}

// ======================= LINUX =======================

#[cfg(target_os = "linux")]
fn enable_linux_proxy(port: u16, lan_bypass: bool) -> Result<bool, String> {
    let port_str = port.to_string();
    let mut applied = false;

    // 1. GNOME / Ubuntu / Cinnamon / Budgie via gsettings
    if command_exists("gsettings") {
        let ok = run_quiet("gsettings", &["set", "org.gnome.system.proxy", "mode", "manual"]);
        if ok {
            for proto in ["http", "https", "socks"] {
                let schema = format!("org.gnome.system.proxy.{proto}");
                let _ = run_quiet("gsettings", &["set", &schema, "host", "127.0.0.1"]);
                let _ = run_quiet("gsettings", &["set", &schema, "port", &port_str]);
            }
            if lan_bypass {
                let _ = run_quiet(
                    "gsettings",
                    &[
                        "set",
                        "org.gnome.system.proxy",
                        "ignore-hosts",
                        "['localhost', '127.0.0.0/8', '::1', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7', 'fe80::/10']",
                    ],
                );
            } else {
                let _ = run_quiet(
                    "gsettings",
                    &["set", "org.gnome.system.proxy", "ignore-hosts", "['localhost', '127.0.0.0/8', '::1']"],
                );
            }
            applied = true;
        }
    }

    // 2. KDE Plasma 6 / 5 via kwriteconfig6 / kwriteconfig5
    let kde_tool = if command_exists("kwriteconfig6") {
        Some("kwriteconfig6")
    } else if command_exists("kwriteconfig5") {
        Some("kwriteconfig5")
    } else {
        None
    };

    if let Some(tool) = kde_tool {
        let http_val = format!("http://127.0.0.1:{port}");
        let socks_val = format!("socks://127.0.0.1:{port}");
        let _ = run_quiet(
            tool,
            &["--file", "kioslaverc", "--group", "Proxy Settings", "--key", "ProxyType", "1"],
        );
        for (k, v) in [
            ("httpProxy", http_val.as_str()),
            ("httpsProxy", http_val.as_str()),
            ("socksProxy", socks_val.as_str()),
        ] {
            let _ = run_quiet(
                tool,
                &["--file", "kioslaverc", "--group", "Proxy Settings", "--key", k, v],
            );
        }
        let no_proxy = if lan_bypass {
            "localhost,127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7,fe80::/10"
        } else {
            "localhost,127.0.0.1,::1"
        };
        let _ = run_quiet(
            tool,
            &["--file", "kioslaverc", "--group", "Proxy Settings", "--key", "NoProxyFor", no_proxy],
        );
        notify_kde_proxy_reload();
        applied = true;
    }

    // On minimal WMs (Hyprland/i3/Sway) the local mixed port is still usable manually.
    Ok(applied)
}

#[cfg(target_os = "linux")]
fn disable_linux_proxy() {
    if command_exists("gsettings") {
        let _ = run_quiet("gsettings", &["set", "org.gnome.system.proxy", "mode", "none"]);
    }
    for tool in ["kwriteconfig6", "kwriteconfig5"] {
        if command_exists(tool) {
            let _ = run_quiet(
                tool,
                &["--file", "kioslaverc", "--group", "Proxy Settings", "--key", "ProxyType", "0"],
            );
            notify_kde_proxy_reload();
            break;
        }
    }
}

#[cfg(target_os = "linux")]
fn notify_kde_proxy_reload() {
    if command_exists("dbus-send") {
        let _ = run_quiet(
            "dbus-send",
            &[
                "--type=signal",
                "/KIO/Scheduler",
                "org.kde.KIO.Scheduler.reparseSlaveConfiguration",
                "string:",
            ],
        );
    }
}

#[cfg(target_os = "linux")]
fn command_exists(bin: &str) -> bool {
    // Scan PATH directly: `which` itself is not installed on every distro.
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|dir| dir.join(bin).is_file()))
        .unwrap_or(false)
}

#[cfg(target_os = "linux")]
fn run_quiet(bin: &str, args: &[&str]) -> bool {
    Command::new(bin)
        .args(args)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

// ======================= WINDOWS =======================

#[cfg(target_os = "windows")]
#[link(name = "wininet")]
extern "system" {
    fn InternetSetOptionW(
        hInternet: *mut core::ffi::c_void,
        dwOption: u32,
        lpBuffer: *mut core::ffi::c_void,
        dwBufferLength: u32,
    ) -> i32;
}

#[cfg(target_os = "windows")]
fn refresh_wininet() {
    const INTERNET_OPTION_SETTINGS_CHANGED: u32 = 39;
    const INTERNET_OPTION_REFRESH: u32 = 37;
    unsafe {
        InternetSetOptionW(core::ptr::null_mut(), INTERNET_OPTION_SETTINGS_CHANGED, core::ptr::null_mut(), 0);
        InternetSetOptionW(core::ptr::null_mut(), INTERNET_OPTION_REFRESH, core::ptr::null_mut(), 0);
    }
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn windows_proxy_values(port: u16, lan_bypass: bool) -> (String, &'static str) {
    let server = format!("127.0.0.1:{port}");
    let override_list = if lan_bypass {
        "localhost;127.*;::1;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.20.*;172.21.*;172.22.*;172.23.*;172.24.*;172.25.*;172.26.*;172.27.*;172.28.*;172.29.*;172.30.*;172.31.*;192.168.*;fc00::/7;fe80::/10;<local>"
    } else {
        "localhost;127.*;::1;<local>"
    };
    (server, override_list)
}

#[cfg(target_os = "windows")]
fn enable_windows_proxy(port: u16, lan_bypass: bool) -> Result<(), String> {
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    let (server, override_list) = windows_proxy_values(port, lan_bypass);

    run_reg(&["add", key, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "1", "/f"])?;
    run_reg(&["add", key, "/v", "ProxyServer", "/t", "REG_SZ", "/d", &server, "/f"])?;
    run_reg(&["add", key, "/v", "ProxyOverride", "/t", "REG_SZ", "/d", override_list, "/f"])?;
    refresh_wininet();
    Ok(())
}

#[cfg(target_os = "windows")]
fn disable_windows_proxy() {
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    let _ = run_reg(&["add", key, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "0", "/f"]);
    refresh_wininet();
}

#[cfg(target_os = "windows")]
fn run_reg(args: &[&str]) -> Result<(), String> {
    let out = Command::new("reg")
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Ошибка вызова reg.exe: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err("Не удалось обновить системный прокси в реестре Windows".to_string())
    }
}

// ======================= MACOS =======================

#[cfg(target_os = "macos")]
fn macos_network_services() -> Vec<String> {
    let Ok(out) = Command::new("networksetup")
        .arg("-listallnetworkservices")
        .output()
    else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&out.stdout);
    text.lines()
        .skip(1)
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with('*'))
        .map(ToString::to_string)
        .collect()
}

#[cfg(target_os = "macos")]
fn enable_macos_proxy(port: u16, lan_bypass: bool) -> Result<(), String> {
    let port_str = port.to_string();
    let services = macos_network_services();
    if services.is_empty() {
        return Err("Не найдены активные сетевые службы macOS".to_string());
    }
    let bypass: Vec<&str> = if lan_bypass {
        vec![
            "localhost",
            "127.0.0.1",
            "::1",
            "10.0.0.0/8",
            "172.16.0.0/12",
            "192.168.0.0/16",
            "169.254.0.0/16",
            "fc00::/7",
            "fe80::/10",
            "*.local",
        ]
    } else {
        vec!["localhost", "127.0.0.1", "::1"]
    };

    let mut any_ok = false;
    for svc in services {
        let web_ok = Command::new("networksetup")
            .args(["-setwebproxy", &svc, "127.0.0.1", &port_str])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        let sec_ok = Command::new("networksetup")
            .args(["-setsecurewebproxy", &svc, "127.0.0.1", &port_str])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        let socks_ok = Command::new("networksetup")
            .args(["-setsocksfirewallproxy", &svc, "127.0.0.1", &port_str])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        let mut bypass_args = vec!["-setproxybypassdomains", svc.as_str()];
        bypass_args.extend(bypass.iter().copied());
        let _ = Command::new("networksetup").args(&bypass_args).output();
        if web_ok || sec_ok || socks_ok {
            any_ok = true;
        }
    }
    if !any_ok {
        return Err("Не удалось настроить системный прокси через networksetup".to_string());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn disable_macos_proxy() {
    for svc in macos_network_services() {
        let _ = Command::new("networksetup")
            .args(["-setwebproxystate", &svc, "off"])
            .output();
        let _ = Command::new("networksetup")
            .args(["-setsecurewebproxystate", &svc, "off"])
            .output();
        let _ = Command::new("networksetup")
            .args(["-setsocksfirewallproxystate", &svc, "off"])
            .output();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::net::TcpListener;

    fn temp_marker(name: &str, content: Option<&str>) -> PathBuf {
        let path = std::env::temp_dir().join(format!("sweek-marker-{}-{name}", std::process::id()));
        let _ = fs::remove_file(&path);
        if let Some(text) = content {
            fs::write(&path, text).expect("write marker");
        }
        path
    }

    /// Runs recovery with a fake restore and reports how often it was called.
    fn recover(marker: &Path) -> u32 {
        let calls = Cell::new(0);
        recover_stale_at(marker, || calls.set(calls.get() + 1));
        calls.get()
    }

    #[test]
    fn keeps_foreign_proxy_without_marker() {
        let marker = temp_marker("absent", None);
        assert_eq!(recover(&marker), 0);
        disable_at(&marker, || panic!("must not touch a proxy Sweek did not set"));
    }

    #[test]
    fn restores_when_marker_port_is_dead_or_marker_is_corrupted() {
        // Nothing can listen on port 0, so it is a deterministic dead port.
        for (name, content) in [("dead", "0"), ("corrupt", "not-a-port")] {
            let marker = temp_marker(name, Some(content));
            assert_eq!(recover(&marker), 1, "{name}");
            assert!(!marker.exists(), "{name}");
        }
    }

    #[test]
    fn keeps_proxy_while_marker_port_is_alive() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port().to_string();
        let marker = temp_marker("alive", Some(&port));
        assert_eq!(recover(&marker), 0);
        assert!(marker.exists());
        let _ = fs::remove_file(marker);
    }

    #[test]
    fn stale_generation_does_not_disable_newer_session_proxy() {
        let marker = temp_marker("gen", Some("10811"));
        let gen_counter = AtomicU64::new(2);
        let calls = Cell::new(0);
        let disabled = disable_if_gen_at(&marker, &gen_counter, 1, || calls.set(calls.get() + 1));
        assert!(!disabled);
        assert_eq!(calls.get(), 0);
        assert!(marker.exists());

        let disabled_current =
            disable_if_gen_at(&marker, &gen_counter, 2, || calls.set(calls.get() + 1));
        assert!(disabled_current);
        assert_eq!(calls.get(), 1);
        assert!(!marker.exists());
    }

    #[test]
    fn formats_windows_registry_proxy_values() {
        let (server, bypass_on) = windows_proxy_values(10811, true);
        assert_eq!(server, "127.0.0.1:10811");
        assert!(bypass_on.contains("192.168.*;"));
        assert!(bypass_on.ends_with("<local>"));

        let (server2, bypass_off) = windows_proxy_values(20808, false);
        assert_eq!(server2, "127.0.0.1:20808");
        assert_eq!(bypass_off, "localhost;127.*;::1;<local>");
    }
}
