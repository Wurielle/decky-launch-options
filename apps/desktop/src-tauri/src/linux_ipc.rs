//! Run one isolated steamclient session per request. A library scan uses
//! a single connection for all games, even inside Steam's Flatpak.
use std::fs;
use std::io::Write;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const HELPER: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/steam-ipc"));
const FLATPAK: &str = "com.valvesoftware.Steam";
const INVALID: &str = "Invalid client IPC response. Refresh the library.";

pub struct Session {
    pub root: PathBuf,
    home: PathBuf,
    host_pid: u32,
    client_pid: u32,
    flatpak: bool,
}

impl Session {
    // Match the Steam process itself, not the launcher, web helpers, or
    // another user's client. Steam's pid file uses its *inner* PID.
    pub fn detect(process: &Path, home: &Path) -> Option<Self> {
        let host_pid = process.file_name()?.to_str()?.parse().ok()?;
        if process.metadata().ok()?.uid() != fs::metadata("/proc/self").ok()?.uid() {
            return None;
        }
        let exe = fs::read_link(process.join("exe")).ok()?;
        if exe.file_name()? != "steam" {
            return None;
        }
        let root = exe.parent()?.parent()?.to_owned();
        if !root.is_absolute() || !root.join("steamapps").is_dir() {
            return None;
        }
        let flatpak = match fs::read_to_string(process.join("root/.flatpak-info")) {
            Ok(info)
                if info
                    .lines()
                    .any(|line| line == "name=com.valvesoftware.Steam") =>
            {
                true
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
            _ => return None,
        };
        let (home, client_pid) = if flatpak {
            let status = fs::read_to_string(process.join("status")).ok()?;
            let pids = status
                .lines()
                .find_map(|line| line.strip_prefix("NSpid:"))?;
            (
                home.join(".var/app").join(FLATPAK),
                pids.split_whitespace().last()?.parse().ok()?,
            )
        } else {
            (home.to_owned(), host_pid)
        };
        // Only load the library from this user's registered Steam installation.
        if ![".steam/root", ".steam/steam"].iter().any(|link| {
            home.join(link)
                .canonicalize()
                .is_ok_and(|path| path == root)
        }) {
            return None;
        }
        let session = Self {
            root,
            home,
            host_pid,
            client_pid,
            flatpak,
        };
        let pid = fs::read_to_string(session.pid_path()).ok()?;
        (pid.trim().parse::<u32>().ok()? == client_pid).then_some(session)
    }

    pub fn host_pid(&self) -> u32 {
        self.host_pid
    }

    pub fn flatpak_pid(&self) -> Option<u32> {
        self.flatpak.then_some(self.host_pid)
    }

    fn pid_path(&self) -> PathBuf {
        self.home.join(".steam/steam.pid")
    }

    fn command(&self, helper: &Path) -> Command {
        let mut command = if self.flatpak {
            // The PID selects the real Steam sandbox even when flatpak ps
            // lists multiple instances. No overrides or elevated privileges.
            let mut cmd = Command::new("flatpak");
            cmd.arg("enter").arg(self.host_pid.to_string()).arg(helper);
            cmd
        } else {
            Command::new(helper)
        };
        command
            .arg(self.root.join("linux64/steamclient.so"))
            .arg(self.pid_path())
            .arg(self.client_pid.to_string());
        command
    }

    pub fn read(
        &self,
        root: &Path,
        apps: &[u32],
        user: Option<u32>,
    ) -> Result<(u32, Vec<String>), String> {
        self.request(root, apps, user, None)
    }

    pub fn save(
        &self,
        root: &Path,
        app: u32,
        user: u32,
        expected: &str,
        value: &str,
    ) -> Result<String, String> {
        let (_, mut values) = self.request(root, &[app], Some(user), Some((expected, value)))?;
        let saved = values.pop().ok_or(INVALID)?;
        if saved != value {
            return Err(INVALID.into());
        }
        Ok(saved)
    }

    fn request(
        &self,
        root: &Path,
        apps: &[u32],
        user: Option<u32>,
        change: Option<(&str, &str)>,
    ) -> Result<(u32, Vec<String>), String> {
        if self.root != root || user == Some(0) {
            return Err("The client session changed. Refresh the library.".into());
        }
        // Only numeric IDs and NUL-delimited values cross the pipe. Never
        // put the user's options in the command line or pass them to a shell.
        let ids = apps
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(",");
        let mut request = format!("{}\0{ids}", user.unwrap_or(0));
        if let Some((old, new)) = change {
            if old.contains('\0') || new.contains('\0') {
                return Err("Invalid launch options.".into());
            }
            request.push('\0');
            request.push_str(old);
            request.push('\0');
            request.push_str(new);
        }
        let output = self
            .execute(&request)
            .map_err(|e| format!("Cannot run the client IPC helper: {e}"))?;
        if !output.status.success() {
            return Err(
                "The client IPC helper stopped unexpectedly. Refresh before retrying.".into(),
            );
        }
        let text = std::str::from_utf8(&output.stdout).map_err(|_| INVALID)?;
        if let Some(message) = text.strip_prefix("ERR\0") {
            return Err(message.into());
        }
        let mut fields = text.strip_prefix("OK\0").ok_or(INVALID)?.split('\0');
        let active = fields
            .next()
            .and_then(|v| v.parse::<u32>().ok())
            .filter(|v| *v != 0)
            .ok_or(INVALID)?;
        let values = fields.map(str::to_owned).collect::<Vec<_>>();
        if values.len() != apps.len() || user.is_some_and(|id| id != active) {
            return Err(INVALID.into());
        }
        Ok((active, values))
    }

    fn execute(&self, request: &str) -> std::io::Result<std::process::Output> {
        // Steam Flatpak cannot see host /tmp. Its per-app cache is visible
        // at the same path on both sides and needs no filesystem grants.
        let cache = self.home.join(".cache");
        fs::create_dir_all(&cache)?;
        let dir = tempfile::Builder::new()
            .prefix("launch-options-")
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in(cache)?;
        let path = dir.path().join("steam-ipc");
        fs::write(&path, HELPER)?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700))?;
        let mut command = self.command(&path);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = retry_busy_executable(|| command.spawn())?;
        let sent = child.stdin.take().unwrap().write_all(request.as_bytes());
        let output = child.wait_with_output()?;
        sent?;
        Ok(output)
    }
}

// A concurrent fork can inherit the helper's write descriptor until exec.
// Retry only a refused exec, never a request sent to a running helper.
fn retry_busy_executable<T>(mut spawn: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    for ms in [1, 4, 16, 64] {
        match spawn() {
            Err(e) if e.raw_os_error() == Some(libc::ETXTBSY) => {
                std::thread::sleep(std::time::Duration::from_millis(ms));
            }
            result => return result,
        }
    }
    spawn()
}

#[test]
fn busy_executable_retries_stop_at_success_other_errors_or_the_limit() {
    let busy = || std::io::Error::from_raw_os_error(libc::ETXTBSY);
    let mut attempts = 0;
    let result = retry_busy_executable(|| {
        attempts += 1;
        if attempts == 1 { Err(busy()) } else { Ok(()) }
    });
    result.unwrap();
    assert_eq!(attempts, 2);

    for (code, expected) in [(libc::EACCES, 1), (libc::ETXTBSY, 5)] {
        let mut attempts = 0;
        let error = retry_busy_executable::<()>(|| {
            attempts += 1;
            Err(std::io::Error::from_raw_os_error(code))
        })
        .unwrap_err();
        assert_eq!(error.raw_os_error(), Some(code));
        assert_eq!(attempts, expected);
    }
}

#[test]
fn flatpak_requires_steam_identity_and_matches_inner_pid_but_enters_host_pid() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let process = home.join("4321");
    let app = home.join(".var/app").join(FLATPAK);
    let root = app.join("data/Steam");
    fs::create_dir_all(root.join("steamapps")).unwrap();
    fs::create_dir_all(process.join("root")).unwrap();
    fs::create_dir_all(app.join(".steam")).unwrap();
    symlink(&root, app.join(".steam/root")).unwrap();
    symlink(root.join("ubuntu12_32/steam"), process.join("exe")).unwrap();
    fs::write(process.join("status"), "NSpid:\t4321\t234\t1374\n").unwrap();
    let info = process.join("root/.flatpak-info");
    let pid = app.join(".steam/steam.pid");
    let detect = || Session::detect(&process, home);
    fs::write(&pid, "1374").unwrap();
    fs::write(&info, "[Application]\nname=org.example.Other\n").unwrap();
    assert!(detect().is_none());
    fs::write(&info, "[Application]\nname=com.valvesoftware.Steam\n").unwrap();
    let session = detect().unwrap();
    let command = session.command(Path::new("/test helper"));
    assert_eq!(command.get_program(), "flatpak");
    let args: Vec<_> = command.get_args().collect();
    assert_eq!(&args[..3], ["enter", "4321", "/test helper"]);
    assert_eq!(args[3], root.join("linux64/steamclient.so"));
    assert_eq!(args[4], pid);
    assert_eq!(args[5], "1374");
    fs::write(&pid, "4321").unwrap();
    assert!(detect().is_none());
}
