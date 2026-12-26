use std::process::Command;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Enables OS-level System Proxy pointing to `127.0.0.1:{port}`.
pub fn enable_system_proxy(port: u16, lan_bypass: bool) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        enable_linux_proxy(port, lan_bypass)
    }
    #[cfg(target_os = "windows")]
    {
        enable_windows_proxy(port, lan_bypass)
    }
    #[cfg(target_os = "macos")]
    {
        enable_macos_proxy(port, lan_bypass)
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        let _ = (port, lan_bypass);
        Ok(())
    }
}

/// Disables OS-level System Proxy cleanly (called on Disconnect and on App Exit).
pub fn disable_system_proxy() {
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
fn enable_linux_proxy(port: u16, lan_bypass: bool) -> Result<(), String> {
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

    if !applied {
        // Even on minimal WMs (Hyprland/i3/Sway), local mixed port 127.0.0.1:{port} is still active
        return Ok(());
    }
    Ok(())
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

#[cfg(target_os = "windows")]
fn enable_windows_proxy(port: u16, lan_bypass: bool) -> Result<(), String> {
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    let server = format!("127.0.0.1:{port}");
    let override_list = if lan_bypass {
        "localhost;127.*;::1;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.20.*;172.21.*;172.22.*;172.23.*;172.24.*;172.25.*;172.26.*;172.27.*;172.28.*;172.29.*;172.30.*;172.31.*;192.168.*;fc00::/7;fe80::/10;<local>"
    } else {
        "localhost;127.*;::1;<local>"
    };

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
