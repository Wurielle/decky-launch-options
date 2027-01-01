//! Only Tauri-stamped, signed desktop builds participate. No updater commands
//! are granted to the webview. A version, never a URL or payload, crosses IPC.
use super::{CHANGED, Desktop, Preferences};
use serde::Serialize;
use std::{sync::Mutex, time::Duration};
use tauri::{
    AppHandle, Emitter, Manager,
    utils::{config::BundleType, platform::bundle_type},
};
use tauri_plugin_updater::{Update, UpdaterExt};

const CHECK: &str = "Could not check for updates.";
const INSTALL: &str = "Could not install the update.";
const RELEASES: &str = "https://github.com/Wurielle/decky-launch-options/releases/download";

fn eligible(bundle: Option<BundleType>, development: bool, config: &serde_json::Value) -> bool {
    !development
        && matches!(bundle, Some(BundleType::AppImage | BundleType::Nsis))
        && config["pubkey"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty())
        && config["requireSignedVersion"] == true
        && config["endpoints"]
            == serde_json::json!([format!("{RELEASES}/desktop-updates/latest.json")])
}

pub fn supported(config: &tauri::Config) -> bool {
    config.plugins.0.get("updater").is_some_and(|updater| {
        eligible(
            bundle_type(),
            cfg!(any(dev, debug_assertions)) || !cfg!(target_arch = "x86_64"),
            updater,
        )
    })
}

#[derive(Default)]
pub(super) struct Updates {
    checking: bool,
    installing: bool,
    available: Option<Update>,
    error: Option<&'static str>,
}

#[derive(Clone, Serialize)]
pub(super) struct Status {
    automatic: bool,
    checking: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<&'static str>,
}

impl Updates {
    pub(super) fn new(app: &tauri::App) -> Option<Self> {
        if !supported(app.config()) {
            return None;
        }
        // Never replace an extracted executable or a package-manager installation.
        #[cfg(target_os = "linux")]
        {
            let env = app.env();
            let image = std::path::PathBuf::from(env.appimage?);
            let dir = std::path::PathBuf::from(env.appdir?);
            if !image.is_absolute()
                || !image.is_file()
                || image.is_symlink()
                || !dir.is_absolute()
                || !std::env::current_exe().ok()?.starts_with(dir)
            {
                return None;
            }
        }
        Some(Self::default())
    }

    pub(super) fn status(&self, automatic: bool) -> Status {
        Status {
            automatic,
            checking: self.checking,
            version: self.available.as_ref().map(|update| update.version.clone()),
            error: self.error,
        }
    }
}

fn expected_asset(version: &str) -> String {
    let name = if cfg!(windows) {
        "Launch-Options-setup.exe"
    } else {
        "Launch-Options.AppImage"
    };
    format!("{RELEASES}/desktop-v{version}/{name}")
}

async fn fetch(app: &AppHandle) -> Result<Option<Update>, &'static str> {
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(20))
        .configure_client(|client| {
            client
                .https_only(true)
                .redirect(reqwest::redirect::Policy::custom(|attempt| {
                    if attempt.previous().len() < 5
                        && matches!(
                            attempt.url().host_str(),
                            Some(
                                "github.com"
                                    | "release-assets.githubusercontent.com"
                                    | "objects.githubusercontent.com"
                            )
                        )
                    {
                        attempt.follow()
                    } else {
                        attempt.stop()
                    }
                }))
        })
        .build()
        .map_err(|_| CHECK)?;
    let mut result = updater.check().await.map_err(|_| CHECK)?;
    if let Some(update) = result.as_mut() {
        if update.download_url.as_str() != expected_asset(&update.version)
            || update.signature.trim().is_empty()
        {
            return Err(CHECK);
        }
        update.timeout = Some(Duration::from_secs(300));
    }
    Ok(result)
}

async fn check(app: &AppHandle, automatic: bool) -> Result<Preferences, &'static str> {
    let state = app.state::<Mutex<Desktop>>();
    let prefs = {
        let mut desktop = state.lock().map_err(|_| CHECK)?;
        let enabled = desktop.settings.options.automatic_updates;
        let updates = desktop.updates.as_mut().ok_or(CHECK)?;
        if (automatic && !enabled) || updates.checking || updates.installing {
            return Ok(desktop.preferences());
        }
        updates.checking = true;
        updates.error = None;
        desktop.preferences()
    };
    let _ = app.emit(CHANGED, prefs);
    let result = fetch(app).await;
    let mut desktop = state.lock().map_err(|_| CHECK)?;
    let enabled = desktop.settings.options.automatic_updates;
    let updates = desktop.updates.as_mut().ok_or(CHECK)?;
    updates.checking = false;
    if !automatic || enabled {
        updates.error = result.as_ref().err().copied();
        updates.available = result.ok().flatten();
    }
    let error = updates.error;
    let prefs = desktop.preferences();
    drop(desktop);
    let _ = app.emit(CHANGED, &prefs);
    error.map_or(Ok(prefs), Err)
}

pub(super) fn watch(app: &AppHandle) {
    if !supported(app.config()) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let _ = check(&app, true).await;
            tokio::time::sleep(Duration::from_secs(24 * 60 * 60)).await;
        }
    });
}

#[tauri::command]
pub async fn check_for_update(app: AppHandle) -> Result<Preferences, &'static str> {
    check(&app, false).await
}

#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> Result<(), &'static str> {
    let state = app.state::<Mutex<Desktop>>();
    let update = {
        let mut desktop = state.lock().map_err(|_| INSTALL)?;
        let updates = desktop.updates.as_mut().ok_or(INSTALL)?;
        let offer = updates
            .available
            .as_ref()
            .filter(|offer| offer.version == version && !updates.checking && !updates.installing)
            .ok_or(INSTALL)?
            .clone();
        updates.installing = true;
        offer
    };
    // Tauri verifies the signed version and package bytes before installing.
    // The Windows installer relaunches the app. AppImage needs an explicit restart.
    if update.download_and_install(|_, _| {}, || {}).await.is_ok() {
        app.restart();
    }
    if let Some(updates) = state.lock().map_err(|_| INSTALL)?.updates.as_mut() {
        updates.installing = false;
    }
    Err(INSTALL)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{fs, path::Path, process::Command};

    #[test]
    fn only_configured_release_appimages_and_nsis_are_eligible() {
        let mut config = json!({
            "pubkey":"fixture",
            "requireSignedVersion":true,
            "endpoints":[format!("{RELEASES}/desktop-updates/latest.json")]
        });
        for bundle in [BundleType::AppImage, BundleType::Nsis] {
            assert!(eligible(Some(bundle.clone()), false, &config));
            assert!(!eligible(Some(bundle), true, &config));
        }
        for bundle in [
            None,
            Some(BundleType::Deb),
            Some(BundleType::Rpm),
            Some(BundleType::Msi),
        ] {
            assert!(!eligible(bundle, false, &config));
        }
        config["requireSignedVersion"] = json!(false);
        assert!(!eligible(Some(BundleType::Nsis), false, &config));
    }

    fn updater(key: &str, path: &Path, current: &str) -> tauri_plugin_updater::Updater {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.package_info_mut().version = current.parse().unwrap();
        context.config_mut().plugins.0.insert(
            "updater".to_owned(),
            json!({
                "pubkey":key, "requireSignedVersion":true,
                "endpoints":[format!("{RELEASES}/desktop-updates/latest.json")]
            }),
        );
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        app.updater_builder().executable_path(path).build().unwrap()
    }

    fn signer(dir: &Path, args: &[&str]) {
        let cli =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../node_modules/@tauri-apps/cli/tauri.js");
        let output = Command::new("node")
            .current_dir(dir)
            .env_remove("TAURI_SIGNING_PRIVATE_KEY")
            .env_remove("TAURI_SIGNING_PRIVATE_KEY_PATH")
            .env_remove("TAURI_SIGNING_PRIVATE_KEY_PASSWORD")
            .arg(cli)
            .arg("signer")
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "Tauri signer failed");
    }

    #[test]
    #[ignore = "requires pnpm install and the Tauri CLI"]
    fn verifies_and_installs_only_the_signed_fixture() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let path = dir.join("installed.AppImage");
        let original = b"old image";
        fs::write(&path, original).unwrap();
        let mut payload = b"\x7fELF disposable test image".to_vec();
        payload.resize(128, 0);
        fs::write(dir.join("fixture"), &payload).unwrap();
        signer(dir, &["generate", "--ci", "-p", "", "-w", "key"]);
        signer(
            dir,
            &[
                "sign",
                "-p",
                "",
                "-f",
                "key",
                "--app-version",
                "1.2.3",
                "fixture",
            ],
        );
        let key = fs::read_to_string(dir.join("key.pub")).unwrap();
        let signature = fs::read_to_string(dir.join("fixture.sig")).unwrap();
        let updater = updater(key.trim(), &path, "0.1.0");
        let offer = |version: &str, sig: &str| {
            updater
                .restore_update(json!({
                    "version": version, "url":expected_asset(version),"signature":sig
                }))
                .unwrap()
        };
        assert!(offer("0.1.0", signature.trim()).is_none());
        assert!(offer("0.0.0", signature.trim()).is_none());
        let signed = offer("1.2.3", signature.trim()).unwrap();
        signed.verify(&payload).unwrap();
        assert!(signed.install(b"modified").is_err());
        assert!(
            offer("1.2.4", signature.trim())
                .unwrap()
                .install(&payload)
                .is_err()
        );
        assert!(offer("1.2.3", "").unwrap().install(&payload).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        #[cfg(target_os = "linux")]
        {
            signed.install(&payload).unwrap();
            assert_eq!(fs::read(path).unwrap(), payload);
        }
    }

    #[test]
    #[ignore = "release CI invokes this only on a signed artifact"]
    fn release_signature_matches_embedded_key() {
        // Use the exact same public key passed to tauri build, never a secret.
        let key = std::env::var("TAURI_SIGNING_PUBLIC_KEY").unwrap();
        let version = env!("CARGO_PKG_VERSION");
        let url = expected_asset(version);
        let name = url.rsplit('/').next().unwrap();
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist-release");
        let signature = std::fs::read_to_string(root.join(format!("{name}.sig"))).unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let plugin = updater(key.trim(), &tmp.path().join("unused"), "0.0.0");
        let update = plugin
            .restore_update(serde_json::json!({
                "version": version, "url":url, "signature":signature.trim()
            }))
            .unwrap()
            .unwrap();
        update
            .verify(&std::fs::read(root.join(name)).unwrap())
            .unwrap();
    }
}
