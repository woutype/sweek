use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

static AUTO_CONNECT_CONSUMED: AtomicBool = AtomicBool::new(false);
static ADMIN_SYNC_LOCK: Mutex<()> = Mutex::new(());

/// Returns `true` once if the app was launched with `--auto-connect` (after UAC relaunch).
pub fn take_auto_connect_flag() -> bool {
    if AUTO_CONNECT_CONSUMED.swap(true, Ordering::AcqRel) {
        return false;
    }
    std::env::args().any(|a| a == "--auto-connect")
}

/// Returns `true` if the current process has Administrator privileges on Windows
/// (or root on Unix).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn is_elevated() -> bool {
    #[cfg(target_os = "windows")]
    {
        is_windows_elevated()
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

/// Relaunches the current executable with Administrator privileges (UAC prompt on Windows).
pub fn relaunch_as_admin(auto_connect: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        relaunch_windows_admin(auto_connect)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = auto_connect;
        Err("Запрос прав администратора поддерживается только на Windows".to_string())
    }
}

/// Registers or removes the `RUNASADMIN` compatibility layer flag in Windows Registry
/// so Windows remembers to always launch Sweek as Administrator.
pub fn sync_always_admin(enabled: bool) {
    let _guard = ADMIN_SYNC_LOCK.lock().ok();
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;

        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        let exe_str = exe.display().to_string();
        let key = r"HKCU\Software\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers";

        if enabled {
            let _ = Command::new("reg")
                .args(["add", key, "/v", &exe_str, "/t", "REG_SZ", "/d", "~ RUNASADMIN", "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        } else {
            let _ = Command::new("reg")
                .args(["delete", key, "/v", &exe_str, "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = enabled;
    }
}

#[cfg(target_os = "windows")]
fn is_windows_elevated() -> bool {
    use core::ffi::c_void;

    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_ELEVATION_CLASS: u32 = 20;

    #[repr(C)]
    struct TokenElevation {
        token_is_elevated: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn CloseHandle(hObject: *mut c_void) -> i32;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn OpenProcessToken(
            ProcessHandle: *mut c_void,
            DesiredAccess: u32,
            TokenHandle: *mut *mut c_void,
        ) -> i32;
        fn GetTokenInformation(
            TokenHandle: *mut c_void,
            TokenInformationClass: u32,
            TokenInformation: *mut c_void,
            TokenInformationLength: u32,
            ReturnLength: *mut u32,
        ) -> i32;
    }

    unsafe {
        let mut token: *mut c_void = core::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 || token.is_null() {
            return false;
        }
        let mut elevation = TokenElevation {
            token_is_elevated: 0,
        };
        let mut ret_len: u32 = 0;
        let ok = GetTokenInformation(
            token,
            TOKEN_ELEVATION_CLASS,
            (&mut elevation as *mut TokenElevation).cast::<c_void>(),
            core::mem::size_of::<TokenElevation>() as u32,
            &mut ret_len,
        );
        CloseHandle(token);
        ok != 0 && elevation.token_is_elevated != 0
    }
}

#[cfg(target_os = "windows")]
fn relaunch_windows_admin(auto_connect: bool) -> Result<(), String> {
    use core::ffi::c_void;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            lpOperation: *const u16,
            lpFile: *const u16,
            lpParameters: *const u16,
            lpDirectory: *const u16,
            nShowCmd: i32,
        ) -> isize;
    }

    let exe = std::env::current_exe()
        .map_err(|e| format!("Не удалось определить путь к программе: {e}"))?;
    let exe_w: Vec<u16> = exe.display().to_string().encode_utf16().chain(Some(0)).collect();
    let verb_w: Vec<u16> = "runas".encode_utf16().chain(Some(0)).collect();
    let params_str = if auto_connect {
        "--elevated-attempt --auto-connect"
    } else {
        "--elevated-attempt"
    };
    let params_w: Vec<u16> = params_str.encode_utf16().chain(Some(0)).collect();

    const SW_SHOWNORMAL: i32 = 1;
    let res = unsafe {
        ShellExecuteW(
            core::ptr::null_mut(),
            verb_w.as_ptr(),
            exe_w.as_ptr(),
            params_w.as_ptr(),
            core::ptr::null(),
            SW_SHOWNORMAL,
        )
    };

    if res > 32 {
        Ok(())
    } else {
        Err("Запрос прав администратора отменён. Вы можете использовать режим System Proxy.".to_string())
    }
}
