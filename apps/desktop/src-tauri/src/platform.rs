use std::path::{Path, PathBuf};

pub enum State {
    Closed,
    Running,
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    Linux(crate::linux_ipc::Session),
    #[cfg(all(windows, target_arch = "x86_64"))]
    Live {
        pid: u32,
        user: u32,
    },
}

#[cfg(target_os = "linux")]
pub fn steam_path() -> Result<PathBuf, String> {
    #[cfg(target_arch = "x86_64")]
    if let Ok(State::Linux(session)) = state() {
        return Ok(session.root);
    }
    let home = std::env::home_dir().ok_or("Cannot find your home directory.")?;
    let data = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from);
    linux_path(&home, data.as_deref())
}

#[cfg(target_os = "linux")]
pub fn linux_path(home: &Path, data: Option<&Path>) -> Result<PathBuf, String> {
    let flatpak = home.join(".var/app/com.valvesoftware.Steam");
    let mut roots = vec![
        home.join(".steam/steam"),
        home.join(".steam/root"),
        home.join(".local/share/Steam"),
        home.join(".steam/debian-installation"),
        flatpak.join(".local/share/Steam"),
        flatpak.join(".steam/steam"),
        flatpak.join("data/Steam"),
    ];
    if let Some(data) = data.filter(|p| p.is_absolute()) {
        roots.insert(0, data.join("Steam"));
    }
    for path in roots {
        if path.join("steamapps").is_dir() && path.join("userdata").is_dir() {
            return path
                .canonicalize()
                .map_err(|e| format!("Cannot open the client folder: {e}"));
        }
    }
    Err("Cannot find the store client. Install it and sign in first.".into())
}

#[cfg(target_os = "linux")]
pub fn state() -> Result<State, String> {
    linux_state(Path::new("/proc"))
        .map_err(|e| format!("Cannot check for running store processes: {e}"))
}

#[cfg(target_os = "linux")]
pub fn linux_state(proc: &Path) -> std::io::Result<State> {
    use std::{fs, io};
    let mut running = false;
    #[cfg(target_arch = "x86_64")]
    let mut live = None;
    for entry in fs::read_dir(proc)? {
        let process = entry?;
        if process
            .file_name()
            .to_string_lossy()
            .parse::<u32>()
            .is_err()
        {
            continue;
        }
        let name = match fs::read(process.path().join("comm")) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == io::ErrorKind::NotFound || !process.path().try_exists()? => {
                continue;
            } // process exited
            Err(e) => return Err(e),
        };
        let name = name.trim_ascii().to_ascii_lowercase();
        if matches!(
            name.as_slice(),
            b"steam" | b"steam.sh" | b"steamwebhelper" | b"steam-runtime-l"
        ) {
            running = true;
        }
        #[cfg(target_arch = "x86_64")]
        if name == b"steam"
            && let Some(home) = std::env::home_dir()
            && let Some(session) = crate::linux_ipc::Session::detect(&process.path(), &home)
        {
            if live.is_some() {
                // More than one active installation. Never guess which to change.
                return Ok(State::Running);
            }
            live = Some(session);
        }
    }
    #[cfg(target_arch = "x86_64")]
    if let Some(session) = live {
        return Ok(State::Linux(session));
    }
    Ok(if running {
        State::Running
    } else {
        State::Closed
    })
}

#[cfg(windows)]
fn steam_key() -> Result<winreg::RegKey, String> {
    winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .open_subkey(r"Software\Valve\Steam")
        .map_err(|e| format!("Cannot read the store client’s registry settings: {e}"))
}

#[cfg(windows)]
pub fn steam_path() -> Result<PathBuf, String> {
    let root = steam_key()
        .ok()
        .and_then(|key| key.get_value::<String, _>("SteamPath").ok())
        .map(|path| PathBuf::from(path.replace('/', "\\")))
        .filter(|root| root.is_absolute() && root.is_dir())
        .unwrap_or_else(|| PathBuf::from(r"C:\Program Files (x86)\Steam"));
    if !root.is_dir() {
        return Err("Cannot find the store client. Install it and sign in first.".into());
    }
    Ok(root)
}

#[cfg(all(windows, target_arch = "x86_64"))]
pub fn client_dll() -> Result<PathBuf, String> {
    let root = steam_path()?;
    let registered = steam_key()?
        .open_subkey("ActiveProcess")
        .ok()
        .and_then(|key| key.get_value::<String, _>("SteamClientDll64").ok())
        .map(PathBuf::from);
    // Only load the named client DLL from this installation.
    if let Some(path) = registered
        && path.is_absolute()
        && path
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case("steamclient64.dll"))
        && path
            .parent()
            .is_some_and(|parent| parent.as_os_str().eq_ignore_ascii_case(root.as_os_str()))
        && path.is_file()
    {
        return Ok(path);
    }
    Ok(root.join("steamclient64.dll"))
}

#[cfg(windows)]
pub fn state() -> Result<State, String> {
    use std::io;
    use windows_sys::Win32::Foundation::{CloseHandle, ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::*;
    let active = steam_key()?.open_subkey("ActiveProcess").ok();
    let pid: u32 = active
        .as_ref()
        .and_then(|k| k.get_value("pid").ok())
        .unwrap_or_default();
    let mut state = State::Closed;
    // Inspect processes independently of ActiveProcess: the registry can be
    // missing during startup, or stale after an unclean exit.
    unsafe {
        let handle = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if handle == INVALID_HANDLE_VALUE {
            return Err(format!(
                "Cannot inspect processes: {}",
                io::Error::last_os_error()
            ));
        }
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut ok = Process32FirstW(handle, &mut entry);
        while ok != 0 {
            let end = entry
                .szExeFile
                .iter()
                .position(|v| *v == 0)
                .unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
            if name.eq_ignore_ascii_case("steam.exe")
                || name.eq_ignore_ascii_case("steamwebhelper.exe")
                || entry.th32ProcessID == pid && pid != 0
            {
                state = State::Running;
                #[cfg(target_arch = "x86_64")]
                if name.eq_ignore_ascii_case("steam.exe")
                    && entry.th32ProcessID == pid
                    && let Some(user) = active
                        .as_ref()
                        .and_then(|k| k.get_value::<u32, _>("ActiveUser").ok())
                        .filter(|u| *u != 0)
                {
                    CloseHandle(handle);
                    return Ok(State::Live { pid, user });
                }
            }
            ok = Process32NextW(handle, &mut entry);
        }
        let error = io::Error::last_os_error();
        CloseHandle(handle);
        if error.raw_os_error() != Some(ERROR_NO_MORE_FILES as i32) {
            return Err(format!("Cannot inspect processes: {error}"));
        }
    }
    Ok(state)
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn steam_path() -> Result<PathBuf, String> {
    Err("Store integration requires Linux or Windows.".into())
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn state() -> Result<State, String> {
    Err("Store integration requires Linux or Windows.".into())
}

#[cfg(target_os = "linux")]
pub fn open_steam(uri: &str) -> Result<(), String> {
    let status = std::process::Command::new("xdg-open")
        .arg(uri)
        .status()
        .map_err(|e| format!("Cannot open the store client: {e}"))?;
    if !status.success() {
        return Err("Cannot open the store client. Check its URL handler.".into());
    }
    Ok(())
}

#[cfg(windows)]
pub fn open_steam(uri: &str) -> Result<(), String> {
    shell_open(uri.as_ref(), false)
}

#[cfg(target_os = "linux")]
pub fn open_folder(path: &Path) -> Result<(), String> {
    let status = std::process::Command::new("xdg-open")
        .arg(path)
        .status()
        .map_err(|e| format!("Cannot open the file manager: {e}"))?;
    if !status.success() {
        return Err("The file manager could not open the app folder.".into());
    }
    Ok(())
}

#[cfg(windows)]
pub fn open_folder(path: &Path) -> Result<(), String> {
    // Explorer expects ordinary drive paths rather than verbatim paths.
    shell_open(dunce::simplified(path).as_os_str(), true)
}

#[cfg(windows)]
fn shell_open(target: &std::ffi::OsStr, explore: bool) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::null;
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let target: Vec<u16> = target.encode_wide().chain([0]).collect();
    let verb = if explore {
        windows_sys::w!("explore")
    } else {
        null()
    };
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb,
            target.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        let name = if explore {
            "app folder"
        } else {
            "store client"
        };
        return Err(format!(
            "Cannot open {name} (shell error {}).",
            result as isize
        ));
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn open_steam(_: &str) -> Result<(), String> {
    Err("Store integration requires Linux or Windows.".into())
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn open_folder(_: &Path) -> Result<(), String> {
    Err("Opening app folders requires Linux or Windows.".into())
}
