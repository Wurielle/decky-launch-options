//! Windows x64 only. No process launches, downloads or settings writes here.
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use tempfile::NamedTempFile;
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE,
    GetFileInformationByHandle,
};

pub(crate) const ASSETS: &[(&str, &[u8])] =
    include!(concat!(env!("OUT_DIR"), "/windows-assets.rs"));
// Retain prior hashes from windows-assets.sha256 here
// on upgrades. Never trust a version number or manifest in the user's profile.
const PREVIOUS: &str = "\
09bb5939b7180ef4a9b2685611eb3a1943cc5e6772b0ef699b930f4eafc60c9c  .dlo/run.py
755f44d0e1029b72e536b41804b3ce0e2ec844f2d3ef7466cf4cc24dad56b72b  .dlo/run.py
ae4e9bbd5ec31b0eb96c4878dc8682a8bcb0bd01d7e85ad5e1609615cc6cfa36  .dlo/run.py
0868176f00c1e5d5da0df34845b1550158b526c62b982871471b1f09c97e2c39  .dlo/run.py
9270658511524a09568ce70b04ff369615bf2c0582d81ca8d8a4839dd2e543ac  .dlor/run.py";

fn preserve(path: &Path) -> io::Error {
    io::Error::other(format!("Preserving {}", path.display()))
}

// Hold directory handles without delete sharing while inspecting and publishing.
// Open each level independently, so a junction cannot redirect the next level.
fn directories(home: &Path, create: bool) -> io::Result<Vec<File>> {
    if !home.is_absolute() {
        return Err(io::Error::other("Missing absolute user profile path"));
    }
    let mut guards = Vec::new();
    for dir in ["", ".dlo", ".dlor", ".dlo/python"] {
        let path = home.join(dir);
        if create && !dir.is_empty() {
            match fs::create_dir(&path) {
                Ok(()) => (),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
                Err(e) => return Err(e),
            }
        }
        let guard = File::options()
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&path)?;
        let meta = guard.metadata()?;
        if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(preserve(&path));
        }
        guards.push(guard);
    }
    // This directory is on the DLL and Python search paths.
    for entry in fs::read_dir(home.join(".dlo/python"))? {
        let entry = entry?;
        let filename = entry.file_name();
        if !ASSETS.iter().any(|(path, _)| {
            path.strip_prefix(".dlo/python/")
                .is_some_and(|name| filename == name)
        }) {
            return Err(preserve(&entry.path()));
        }
    }
    // A package, native extension or cached bytecode could override shared.py.
    // -B prevents writing bytecode, but does not stop Python from reading it.
    for name in [
        "shared",
        "shared.pyd",
        "shared.cp314-win_amd64.pyd",
        "__pycache__",
    ] {
        let path = home.join(".dlo").join(name);
        match path.symlink_metadata() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(e),
            Ok(_) => return Err(preserve(&path)),
        }
    }
    Ok(guards)
}

fn read(path: &Path) -> io::Result<Option<Vec<u8>>> {
    let mut file = match File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
    {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns the live handle and info is writable for the entire call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let meta = file.metadata()?;
    if !meta.is_file()
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || info.nNumberOfLinks != 1
        || meta.len() > 32 * 1024 * 1024
    {
        return Err(preserve(path));
    }
    let mut data = Vec::with_capacity(meta.len() as usize);
    file.read_to_end(&mut data)?;
    Ok(Some(data))
}

pub fn ready(home: &Path) -> bool {
    let Ok(_guards) = directories(home, false) else {
        return false;
    };
    ASSETS.iter().all(|&(name, data)| {
        read(&home.join(name)).is_ok_and(|bytes| bytes.as_deref() == Some(data))
    })
}

pub fn provision(home: &Path) -> Result<(), String> {
    install(home, PREVIOUS).map_err(|e| format!("Could not set up the shared launchers. {e}"))
}

fn install(home: &Path, previous: &str) -> io::Result<()> {
    let _guards = directories(home, true)?;
    let mut changes = Vec::new();
    for &(name, data) in ASSETS {
        let path = home.join(name);
        let old = read(&path)?;
        if let Some(bytes) = &old {
            if bytes == data {
                continue;
            }
            let hash: String = Sha256::digest(bytes)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect();
            let known = format!("{hash}  {name}");
            if !previous.lines().any(|line| line == known) {
                return Err(preserve(&path));
            }
        }
        changes.push((path, data, old));
    }
    if changes.is_empty() {
        return Ok(());
    }

    // Stage everything before replacing anything. Keep temporary files outside
    // python/ so an interrupted install can be safely retried.
    let mut staged = Vec::new();
    for (path, data, old) in changes {
        let mut file = NamedTempFile::new_in(home.join(".dlo"))?;
        file.write_all(data)?;
        file.as_file().sync_all()?;
        staged.push((path, file, old));
    }
    for (path, file, old) in staged {
        if old.is_none() {
            file.persist_noclobber(path)?;
        } else {
            if read(&path)? != old {
                return Err(preserve(&path));
            }
            file.persist(path)?;
        }
    }
    if !ready(home) {
        return Err(io::Error::other(
            "The shared launchers changed during installation.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    fn run_python_suite(suite: &str) {
        let profile = tempfile::tempdir().unwrap();
        let home = profile.path();
        provision(home).unwrap();
        let tests = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tests");
        // Keep the child processes and their nested fixtures off the real profile.
        let output = Command::new(home.join(".dlo/python/python.exe"))
            .current_dir(home)
            .env_clear()
            .env("SystemRoot", std::env::var_os("SystemRoot").unwrap())
            .env("USERPROFILE", home)
            .env("HOME", home)
            .env("TEMP", home)
            .env("TMP", home)
            .env("PATH", "")
            .arg("-IB")
            .arg(tests.join(suite))
            .arg("-v")
            .output()
            .unwrap_or_else(|e| panic!("Could not run {suite}: {e}"));
        let stderr = String::from_utf8_lossy(&output.stderr);
        eprintln!(
            "{suite}\n{}{stderr}",
            String::from_utf8_lossy(&output.stdout)
        );
        // unittest exits successfully even when the embedded-only checks skip.
        assert!(
            output.status.success() && stderr.lines().last() == Some("OK"),
            "{suite} failed or skipped checks ({})",
            output.status
        );
    }

    #[test]
    fn bundled_python_runs_windows_runner_suite() {
        run_python_suite("test_windows_runner.py");
    }

    #[test]
    fn bundled_python_runs_windows_recipe_suite() {
        run_python_suite("test_windows_dlor.py");
    }

    #[test]
    fn provisions_offline_and_runs_both_isolated_entry_points() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("Profile with spaces ü");
        fs::create_dir(&home).unwrap();
        assert!(!ready(&home));
        assert!(!home.join(".dlo").exists());
        provision(&home).unwrap();
        assert!(ready(&home));
        let exe = home.join(".dlo/python/python.exe");
        let modified = exe.metadata().unwrap().modified().unwrap();
        provision(&home).unwrap();
        assert_eq!(exe.metadata().unwrap().modified().unwrap(), modified);
        fs::write(temp.path().join("shared.py"), "raise ImportError").unwrap();
        let output = Command::new(&exe)
            .current_dir(temp.path())
            .env("USERPROFILE", &home)
            .env("PYTHONPATH", temp.path())
            .env("PATH", "")
            .args([
                "-IB",
                "-c",
                r#"
import sys, shared, ssl, ctypes, winreg
from pathlib import Path
assert sys.flags.isolated and sys.flags.dont_write_bytecode
assert "site" not in sys.modules
assert Path(shared.__file__).samefile(Path.home() / ".dlo" / "shared.py")
"#,
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );

        // No app ID, game or recipe. Neither launcher should access Steam or the network.
        for (shim, code) in [(".dlo/run.cmd", 1), (".dlor/run.cmd", 2)] {
            let output = Command::new("cmd.exe")
                .current_dir(temp.path())
                .env("USERPROFILE", &home)
                .env("PATH", "")
                .env_remove("SteamAppId")
                .env("SHIM", home.join(shim))
                .raw_arg(r#"/d /v:off /s /c ""%SHIM%"""#)
                .output()
                .unwrap();
            let stderr = String::from_utf8_lossy(&output.stderr);
            assert_eq!(output.status.code(), Some(code), "{shim}: {stderr}");
            assert!(!stderr.contains("Traceback"), "{stderr}");
        }
        assert!(!home.join(".dlo/__pycache__").exists());
        assert!(ready(&home));
    }

    #[test]
    fn repairs_missing_assets_and_upgrades_only_recognized_releases() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path();
        provision(root).unwrap();
        let missing = root.join(".dlo/python/python314.dll");
        fs::remove_file(&missing).unwrap();
        let shim = root.join(".dlo/run.cmd");
        fs::write(&shim, "custom").unwrap();
        assert!(!ready(root));
        assert!(provision(root).is_err());
        assert_eq!(fs::read(&shim).unwrap(), b"custom");
        assert!(!missing.exists());
        fs::write(&shim, b"abc").unwrap();
        let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(install(root, &format!("{hash}  .dlor/run.cmd")).is_err());
        install(root, &format!("{hash}  .dlo/run.cmd")).unwrap();
        assert!(ready(root));
        for name in [
            ".dlo/python/python.exe",
            ".dlo/python/python314._pth",
            ".dlo/python/python314.zip",
            ".dlo/shared.py",
            ".dlo/run.py",
            ".dlor/run.cmd",
            ".dlor/run.py",
        ] {
            let path = root.join(name);
            fs::write(&path, "custom").unwrap();
            assert!(!ready(root), "{name}");
            assert!(provision(root).is_err());
            assert_eq!(fs::read(&path).unwrap(), b"custom");
            fs::remove_file(path).unwrap();
            provision(root).unwrap();
        }
    }

    #[test]
    fn rejects_junctions_even_for_the_profile_and_preserves_unmanaged_files() {
        let outside = tempfile::tempdir().unwrap();
        for name in [
            "profile",
            "profile/.dlo",
            "profile/.dlor",
            "profile/.dlo/python",
        ] {
            let temp = tempfile::tempdir().unwrap();
            let path = temp.path().join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            let output = Command::new("cmd.exe")
                .current_dir(path.parent().unwrap())
                .args(["/d", "/c", "mklink", "/J"])
                .arg(path.file_name().unwrap())
                .arg(outside.path())
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            let home = temp.path().join("profile");
            assert!(!ready(&home));
            assert!(provision(&home).is_err(), "{name}");
            assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
        }
        let home = tempfile::tempdir().unwrap();
        let root = home.path();
        provision(root).unwrap();
        for name in [".dlo/python/shared.py", ".dlo/shared.pyd"] {
            let foreign = root.join(name);
            fs::write(&foreign, "custom").unwrap();
            assert!(!ready(root));
            assert!(provision(root).is_err());
            assert_eq!(fs::read(&foreign).unwrap(), b"custom");
            fs::remove_file(foreign).unwrap();
        }
        fs::hard_link(root.join(".dlo/run.py"), root.join("copy")).unwrap();
        assert!(!ready(root));
        assert!(provision(root).is_err());
    }
}
