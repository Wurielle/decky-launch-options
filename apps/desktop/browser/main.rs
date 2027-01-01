//! Cargo example for dev:browser. Only stdin/stdout connect this process to Node.
//! Use the desktop read paths. Only the explicit fixture process can save to disk.
#![cfg(not(test))]
#[path = "../src-tauri/src/artwork.rs"]
mod artwork;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
#[allow(dead_code)]
#[path = "../src-tauri/src/linux_ipc.rs"]
mod linux_ipc;
#[allow(dead_code)]
#[path = "../src-tauri/src/platform.rs"]
mod native;
#[path = "../src-tauri/src/offline.rs"]
mod offline;
#[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
#[path = "../src-tauri/src/preview.rs"]
mod preview;
#[cfg(target_os = "linux")]
#[path = "../src-tauri/src/runner.rs"]
mod runner;
#[path = "../src-tauri/src/shortcuts.rs"]
mod shortcuts;
#[cfg(all(windows, target_arch = "x86_64"))]
#[path = "../src-tauri/src/steam_ipc.rs"]
mod steam_ipc;
#[allow(dead_code)]
#[path = "../src-tauri/src/steam_library.rs"]
mod steam_library;
#[path = "../src-tauri/src/store.rs"]
mod store;
#[path = "../src-tauri/src/vdf.rs"]
mod vdf;
#[cfg(all(windows, target_arch = "x86_64"))]
#[allow(dead_code)]
#[path = "../src-tauri/src/windows_runtime.rs"]
mod windows_runtime;

use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};
use steam_library::Steam;

mod platform {
    use std::path::PathBuf;

    pub use crate::native::State;
    #[cfg(all(windows, target_arch = "x86_64"))]
    pub use crate::native::client_dll;

    // The browser cannot influence the process arguments or the fixture root.
    pub fn fixtures() -> bool {
        std::env::args_os()
            .nth(1)
            .is_some_and(|arg| arg == "--fixtures")
    }

    pub fn state() -> Result<State, String> {
        if fixtures() {
            Ok(State::Closed)
        } else {
            crate::native::state()
        }
    }

    pub fn steam_path() -> Result<PathBuf, String> {
        if !fixtures() {
            return crate::native::steam_path();
        }
        let home = std::env::current_dir().map_err(|e| e.to_string())?;
        if !home.join(".browser-fixture").is_file() {
            return Err("Missing temporary sample library".into());
        }
        #[cfg(target_os = "linux")]
        if std::env::home_dir().as_ref() != Some(&home) {
            return Err("Missing temporary HOME".into());
        }
        Ok(home.join("Steam"))
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "command",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    GetLibrary,
    #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
    PreviewCommand {
        app_id: u32,
        settings: preview::Draft,
    },
    ReadStoreJson {
        url: String,
    },
    Artwork {
        app_id: u32,
        #[serde(default)]
        logo: bool,
    },
    GetLiveLaunchOptions {
        app_id: u32,
        active_user: u32,
        shortcut_id: Option<String>,
    },
    SaveLaunchOptions {
        app_id: u32,
        active_user: u32,
        shortcut_id: Option<String>,
        launch_options: String,
        expected_value: String,
        expected_settings: Option<String>,
    },
    #[cfg(target_os = "linux")]
    ReadRunner {
        active_user: u32,
    },
    #[cfg(target_os = "linux")]
    SaveRunnerCatalog {
        change: runner::CatalogChange,
    },
    #[cfg(target_os = "linux")]
    SaveRunnerSettings {
        change: runner::Change,
    },
    #[cfg(target_os = "linux")]
    RunnerHistory {
        app_id: u32,
        active_user: u32,
        shortcut_id: Option<String>,
        operation: runner::History,
    },
}

fn dispatch(cache: &artwork::Cache, request: Request) -> Result<Value, String> {
    use Request::*;
    let steam = Steam::discover()?;
    Ok(match request {
        Artwork { .. } | ReadStoreJson { .. } => return Err("Invalid request".into()),
        #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
        PreviewCommand { .. } => return Err("Invalid request".into()),
        GetLibrary => {
            let mut snapshot = steam.snapshot()?;
            // Only the native Windows app uses its bundled runner. Keep
            // browser edits in the existing direct-command simulation.
            #[cfg(all(windows, target_arch = "x86_64"))]
            {
                snapshot.uses_runner = false;
            }
            cache.set_root(&snapshot.steam_path);
            if !platform::fixtures() {
                snapshot.steam_path.clear();
                for game in &mut snapshot.games {
                    game.library_path.clear();
                    game.install_dir.clear();
                }
            }
            json!(snapshot)
        }
        GetLiveLaunchOptions {
            app_id,
            active_user,
            shortcut_id,
        } => json!(steam.target_options(app_id, active_user, shortcut_id.as_deref())?),
        SaveLaunchOptions {
            app_id,
            active_user,
            shortcut_id,
            launch_options,
            expected_value,
            expected_settings,
        } => {
            if !platform::fixtures() {
                return Err("Library writes disabled".into());
            }
            #[cfg(target_os = "linux")]
            steam.validate_runner_user(active_user, true)?;
            #[cfg(target_os = "linux")]
            let _guard = runner::Library::current()?.before_apply(
                active_user,
                expected_settings.as_deref(),
                &launch_options,
                shortcut_id.is_some(),
            )?;
            #[cfg(not(target_os = "linux"))]
            let _ = expected_settings;
            json!(steam.save_target(
                app_id,
                active_user,
                &launch_options,
                &expected_value,
                shortcut_id.as_deref(),
            )?)
        }
        #[cfg(target_os = "linux")]
        ReadRunner { active_user } => {
            steam.validate_runner_user(active_user, false)?;
            json!(runner::Library::current()?.snapshot(active_user)?)
        }
        #[cfg(target_os = "linux")]
        SaveRunnerCatalog { change } => {
            if !platform::fixtures() {
                return Err("Runner writes disabled".into());
            }
            steam.save_runner_catalog(&runner::Library::current()?, &change)?;
            Value::Null
        }
        #[cfg(target_os = "linux")]
        SaveRunnerSettings { change } => {
            if !platform::fixtures() {
                return Err("Runner writes disabled".into());
            }
            steam.save_runner_settings(&runner::Library::current()?, &change)?;
            Value::Null
        }
        #[cfg(target_os = "linux")]
        RunnerHistory {
            app_id,
            active_user,
            shortcut_id,
            operation,
        } => {
            if !platform::fixtures() && !matches!(operation, runner::History::List) {
                return Err("History writes disabled".into());
            }
            steam.validate_history(
                app_id,
                active_user,
                shortcut_id.as_deref(),
                !matches!(operation, runner::History::List),
            )?;
            json!(runner::Library::current()?.history_verified(
                active_user,
                app_id,
                operation,
                || { steam.validate_runner_user(active_user, true) }
            )?)
        }
    })
}

// Framing lets us return the desktop artwork response as raw JPEG or PNG bytes.
fn main() -> io::Result<()> {
    let cache = artwork::Cache::default();
    #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
    let preview = preview::Preview::default();
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let request =
            serde_json::from_str(&line?).map_err(|_| "Unsupported browser request".to_owned());
        let reply = match request {
            #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
            Ok(Request::PreviewCommand { app_id, settings }) => {
                // Preview is independent of Steam, including in read-only sessions.
                let home = if platform::fixtures() {
                    std::env::current_dir().ok()
                } else {
                    std::env::home_dir()
                };
                serde_json::to_vec(&tauri::async_runtime::block_on(
                    preview.render(home, app_id, settings),
                ))?
            }
            Ok(Request::ReadStoreJson { url }) => {
                serde_json::to_vec(&tauri::async_runtime::block_on(store::read(&url)))?
            }
            Ok(Request::Artwork { app_id, logo }) => {
                let prefix = if logo { "logo-" } else { "" };
                cache.response(&format!("/{prefix}{app_id}")).into_body()
            }
            other => serde_json::to_vec(&other.and_then(|req| dispatch(&cache, req)))?,
        };
        out.write_all(&(reply.len() as u32).to_be_bytes())?;
        out.write_all(&reply)?;
        out.flush()?;
    }
    #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
    tauri::async_runtime::block_on(preview.stop());
    Ok(())
}
