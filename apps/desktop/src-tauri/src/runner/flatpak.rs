//! Check the Steam launch environment using fixed commands only. The client
//! IPC session deliberately remains in the registered Steam PID's namespace.
use super::{Library, State};
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::process::Command;

const APP: &str = "com.valvesoftware.Steam";
const ENVIRONMENT: &str = "Could not verify the active Flatpak Steam launch environment. Fully exit Steam and refresh the library, then retry.";
const PROBE: &str = "Could not check the Steam Flatpak runtime. Check that Flatpak and Steam are installed, then retry.";
const PYTHON: &str = "Python 3 is unavailable in the Steam Flatpak runtime. Update Flatpak Steam and its runtime, then restart Steam.";
const BASH: &str = "Bash is unavailable in the Steam Flatpak runtime. Update Flatpak Steam and its runtime, then restart Steam.";
const WRITE: &str = "Flatpak Steam needs write access to ~/.dlor for the recipe cache. Allow write access and fully restart Steam.";

fn identity(path: &Path) -> Option<(u64, u64)> {
    let meta = path.metadata().ok()?;
    Some((meta.dev(), meta.ino()))
}

// SteamRT's client sends launch options to its --alongside-steam service
// before entering the game container (ValveSoftware/steam-for-linux #13012,
// #13031). Never substitute a different instance merely because Python works.
#[cfg(target_arch = "x86_64")]
fn launch_pid(proc: &Path, pid: u32, home: &Path, steam: &Path) -> Option<u32> {
    let process = proc.join(pid.to_string());
    let session = crate::linux_ipc::Session::detect(&process, home)?;
    if session.flatpak_pid() != Some(pid) || session.root != steam {
        return None;
    }
    let root = process.join("root");
    let parent = root.join("run/parent");
    let env = fs::read(process.join("environ")).ok()?;
    let bus = env
        .split(|&v| v == 0)
        .find_map(|v| v.strip_prefix(b"SRT_LAUNCHER_SERVICE_ALONGSIDE_STEAM="));
    if !parent.join("usr").try_exists().ok()? {
        return bus.is_none().then_some(pid);
    }
    let bus = bus.filter(|s| !s.is_empty())?;
    let uid = process.metadata().ok()?.uid();
    let usr = identity(&parent.join("usr"))?;
    let app = identity(&parent.join("app"))?;
    let library = identity(steam)?;
    let relative = steam.strip_prefix("/").ok()?;
    let mut matched = None;
    for entry in fs::read_dir(proc).ok()?.flatten() {
        let Ok(candidate) = entry.file_name().to_string_lossy().parse::<u32>() else {
            continue;
        };
        let path = entry.path();
        if !entry.metadata().is_ok_and(|m| m.uid() == uid) {
            continue;
        }
        let Ok(exe) = fs::read_link(path.join("exe")) else {
            continue;
        };
        if !matches!(
            exe.file_name().and_then(|n| n.to_str()),
            Some("x86_64-linux-gnu-srt-launcher-service" | "steam-runtime-launcher-service")
        ) {
            continue;
        }
        let Ok(args) = fs::read(path.join("cmdline")) else {
            continue;
        };
        let mut args = args.split(|&v| v == 0);
        if !args.clone().any(|arg| arg == b"--alongside-steam")
            || !args.any(|arg| arg.strip_prefix(b"--bus-name=") == Some(bus))
        {
            continue;
        }
        let root = path.join("root");
        if !fs::read_to_string(root.join(".flatpak-info"))
            .ok()?
            .lines()
            .any(|s| s == "name=com.valvesoftware.Steam")
            || identity(&root.join("usr")) != Some(usr)
            || identity(&root.join("app")) != Some(app)
            || identity(&root.join(relative)) != Some(library)
            || matched.is_some()
        {
            return None;
        }
        matched = Some(candidate);
    }
    matched
}

pub(super) fn check(
    library: &Library,
    steam: &Path,
    state: &State,
    recipes: bool,
) -> Result<(), String> {
    #[cfg(target_arch = "x86_64")]
    let pid = if let State::Linux(session) = state {
        session
            .flatpak_pid()
            .map(|pid| {
                launch_pid(Path::new("/proc"), pid, library.home(), steam).ok_or(ENVIRONMENT)
            })
            .transpose()?
    } else {
        None
    };
    #[cfg(not(target_arch = "x86_64"))]
    let pid: Option<u32> = None;
    if pid.is_none() && !steam.starts_with(library.home().join(".var/app").join(APP)) {
        return Ok(());
    }
    probe(Path::new("flatpak"), library, steam, pid, recipes)
}

// The marker distinguishes a probe result from an unrelated Flatpak error.
// No shell interpolation of paths, commands or settings. No user imports.
const SHELL: &str = r#"
if ! test -x /bin/bash; then echo dlo:bash; exit; fi
if ! test -x /usr/bin/python3; then echo dlo:python; exit; fi
exec /usr/bin/python3 -ISB "$@"
"#;
const CHECK: &str = r#"
import os, sys
def stop(reason):
    print("dlo:" + reason)
    sys.exit(0)
def same(path, index):
    info = os.stat(path)
    return (info.st_dev, info.st_ino) == (int(sys.argv[index]), int(sys.argv[index + 1]))
try:
    if not same(sys.argv[1], 2):
        stop("identity")
except OSError:
    stop("identity")
for index, name in ((4, ".dlo"), (6, ".dlor")):
    if index >= len(sys.argv):
        break
    root = os.path.expanduser("~/" + name)
    try:
        if not same(root, index):
            stop("different:" + name)
    except OSError:
        stop("missing:" + name)
    if not os.access(root + "/run", os.R_OK | os.X_OK):
        stop("files:" + name)
    if name == ".dlo":
        if not all(os.access(root + "/" + f, os.R_OK) for f in ("run.py", "shared.py")):
            stop("files:" + name)
    elif not os.access(root, os.W_OK):
        stop("write")
stop("ok")
"#;

fn probe(
    flatpak: &Path,
    library: &Library,
    steam: &Path,
    pid: Option<u32>,
    recipes: bool,
) -> Result<(), String> {
    let mut command = Command::new(flatpak);
    if let Some(pid) = pid {
        command.args(["enter", &pid.to_string(), "/bin/sh"]);
    } else {
        // Start just the fixed check in the app sandbox, never Steam.
        command.args(["run", "--command=/bin/sh", APP]);
    }
    command
        .args(["-c", SHELL, "dlo-check", "-c", CHECK])
        .arg(steam);
    let dlor = library.home().join(".dlor");
    for path in [steam, library.0.as_path()]
        .into_iter()
        .chain(recipes.then_some(dlor.as_path()))
    {
        let (dev, ino) = identity(path).ok_or(PROBE)?;
        command.arg(dev.to_string()).arg(ino.to_string());
    }
    let result = command.output().map_err(|_| PROBE)?;
    if !result.status.success() {
        return Err(PROBE.into());
    }
    let message = match result.stdout.trim_ascii() {
        b"dlo:ok" => return Ok(()),
        b"dlo:identity" => ENVIRONMENT,
        b"dlo:bash" => BASH,
        b"dlo:python" => PYTHON,
        b"dlo:write" => WRITE,
        b"dlo:files:.dlo" => {
            "Flatpak Steam cannot use the launcher files in ~/.dlo. Check file permissions, then retry."
        }
        b"dlo:files:.dlor" => {
            "Flatpak Steam cannot use the launcher files in ~/.dlor. Check file permissions, then retry."
        }
        b"dlo:different:.dlo" => {
            "Flatpak Steam sees a different ~/.dlo. Share the same folder and fully restart Steam."
        }
        b"dlo:different:.dlor" => {
            "Flatpak Steam sees a different ~/.dlor. Share the same folder and fully restart Steam."
        }
        b"dlo:missing:.dlo" | b"dlo:missing:.dlor" => {
            let folder = if result.stdout.trim_ascii() == b"dlo:missing:.dlo" {
                ".dlo"
            } else {
                ".dlor"
            };
            let path = library.home().join(folder);
            let pending = pid.is_some()
                && Command::new(flatpak)
                    .arg("info")
                    .arg("--file-access")
                    .arg(&path)
                    .arg(APP)
                    .output()
                    .is_ok_and(|out| {
                        out.status.success()
                            && (out.stdout.trim_ascii() == b"read-write"
                                || (folder == ".dlo" && out.stdout.trim_ascii() == b"read-only"))
                    });
            return Err(if pending {
                format!(
                    "Flatpak Steam needs a restart to access ~/{folder}. Fully exit and restart Steam, then retry."
                )
            } else {
                format!(
                    "Flatpak Steam cannot access ~/{folder}. Allow access to this folder in Flatseal, then fully exit and restart Steam."
                )
            });
        }
        _ => PROBE,
    };
    Err(message.into())
}

#[cfg(test)]
#[path = "flatpak_tests.rs"]
mod tests;
