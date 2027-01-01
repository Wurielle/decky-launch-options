//! Build-time only. Embed the verified distribution and both launchers in the exe.
use sha2::{Digest, Sha256};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::{env, fs};

// https://www.python.org/downloads/release/python-31411/
const ARCHIVE: &str = "python-3.14.11-embed-amd64.zip";
const SHA256: &str = "52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964";

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn archive(out: &Path) -> io::Result<Vec<u8>> {
    println!("cargo:rerun-if-env-changed=DLO_WINDOWS_PYTHON_ZIP");
    let supplied = env::var_os("DLO_WINDOWS_PYTHON_ZIP").map(PathBuf::from);
    let path = supplied.clone().unwrap_or_else(|| out.join(ARCHIVE));
    println!("cargo:rerun-if-changed={}", path.display());
    let download = supplied.is_none() && !path.try_exists()?;
    let bytes = if download {
        let url = format!("https://www.python.org/ftp/python/3.14.11/{ARCHIVE}");
        let result = Command::new(if cfg!(windows) { "curl.exe" } else { "curl" })
            .args([
                "-q",
                "--fail",
                "--silent",
                "--show-error",
                "--retry",
                "2",
                "--max-time",
                "180",
            ])
            .arg(&url)
            .stderr(Stdio::inherit())
            .output()?;
        if !result.status.success() {
            return Err(io::Error::other(format!(
                "Cannot download {url}. Set DLO_WINDOWS_PYTHON_ZIP for an offline build."
            )));
        }
        result.stdout
    } else {
        fs::read(&path)?
    };
    if sha256(&bytes) != SHA256 {
        return Err(io::Error::other(format!(
            "SHA-256 mismatch for {}. Supply the official {ARCHIVE}.",
            path.display()
        )));
    }
    if download {
        fs::write(path, &bytes)?;
    }
    Ok(bytes)
}

pub fn prepare() -> io::Result<()> {
    println!("cargo:rerun-if-changed=windows_python.rs");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let zip = archive(&out)?;
    // bsdtar can silently skip ZIP entries on a non-seekable pipe.
    // Give it a seekable copy of the exact bytes we verified.
    let mut verified = tempfile::NamedTempFile::new_in(&out)?;
    verified.write_all(&zip)?;
    let extracted = tempfile::tempdir_in(&out)?;
    let status = Command::new(if cfg!(windows) { "tar.exe" } else { "bsdtar" })
        .current_dir(extracted.path())
        .arg("-xf")
        .arg(verified.path())
        .status()?;
    if !status.success() {
        return Err(io::Error::other(
            "Could not unpack Windows Python with bsdtar",
        ));
    }
    for required in [
        "python.exe",
        "python314.dll",
        "python314.zip",
        "python314._pth",
        "LICENSE.txt",
    ] {
        assert!(
            extracted.path().join(required).is_file(),
            "Missing Windows Python file: {required}"
        );
    }
    // Keep site disabled. Resolve shared.py relative to the runtime, never the game.
    fs::write(
        extracted.path().join("python314._pth"),
        b"python314.zip\r\n.\r\n..\r\n",
    )?;
    let mut files = fs::read_dir(extracted.path())?
        .map(|entry| entry.map(|e| e.file_name().into_string().unwrap()))
        .collect::<io::Result<Vec<_>>>()?;
    files.sort();
    assert_eq!(files.len(), 37, "Incomplete Windows Python distribution");
    let mut assets = String::from("&[\n");
    let mut hashes = String::new();
    let mut embed = |path: &str, data: &[u8]| -> io::Result<()> {
        assert!(!data.is_empty(), "Empty launcher asset: {path}");
        let name = path.replace('/', "_");
        fs::write(out.join(&name), data)?;
        assets.push_str(&format!(
            "    ({path:?}, include_bytes!({name:?}) as &[u8]),\n"
        ));
        hashes.push_str(&format!("{}  {path}\n", sha256(data)));
        Ok(())
    };
    for name in files {
        embed(
            &format!(".dlo/python/{name}"),
            &fs::read(extracted.path().join(name))?,
        )?;
    }
    // Normalize Git checkout line endings, and publish entry points last.
    for (source, path) in [
        ("shared.py", ".dlo/shared.py"),
        ("run.py", ".dlo/run.py"),
        ("defaults/dlor-run.py", ".dlor/run.py"),
        ("defaults/dlor-run.cmd", ".dlor/run.cmd"),
        ("defaults/dlo-run.cmd", ".dlo/run.cmd"),
    ] {
        let source = format!("../../../{source}");
        println!("cargo:rerun-if-changed={source}");
        let mut text = fs::read_to_string(source)?.replace("\r\n", "\n");
        if path.ends_with(".cmd") {
            text = text.replace('\n', "\r\n");
        }
        embed(path, text.as_bytes())?;
    }
    assets.push_str("]\n");
    fs::write(out.join("windows-assets.rs"), assets)?;
    fs::write(out.join("windows-assets.sha256"), hashes)
}
