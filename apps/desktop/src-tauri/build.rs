use std::{env, path::PathBuf, process::Command};

mod windows_python;

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("x86_64")
    {
        windows_python::prepare()
            .expect("prepare bundled Windows Python (see docs/windows-python.md)");
    }
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux")
        && env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("x86_64")
    {
        // A standalone std-only binary can run in Steam's runtime without
        // loading the host's GTK and WebKit dependencies into the sandbox.
        println!("cargo:rerun-if-changed=linux/helper.rs");
        let out = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("steam-ipc");
        let status = Command::new(env::var_os("RUSTC").unwrap())
            .args([
                "--edition=2024",
                "-Copt-level=s",
                "-Cstrip=symbols",
                "--target",
            ])
            .arg(env::var_os("TARGET").unwrap())
            .args(["linux/helper.rs", "-o"])
            .arg(out)
            .status()
            .expect("compile Linux Steam IPC helper");
        assert!(status.success(), "Linux Steam IPC helper build failed");
    }
    tauri_build::build()
}
