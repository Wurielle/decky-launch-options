//! Windows shares the launcher binaries and catalog across accounts.
//! A settings edit and the subsequent Steam field change are separate commands.
//! Validate both snapshots on each side of that boundary.
use crate::{platform::State, steam_library::Steam, windows_runtime};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;

#[path = "runner_windows/storage.rs"]
mod filesystem;
#[path = "runner/storage.rs"]
mod storage;
use storage::{Account, validate_settings};

static STARTUP_FAILED: AtomicBool = AtomicBool::new(false);
const WARNING: &str = "Could not set up the shared launchers. Check the files and permissions in .dlo and .dlor in your user profile, then restart Launch Options.";
const PROFILE_WARNING: &str = "USERPROFILE does not match your Windows profile. Check USERPROFILE and restart Launch Options before applying or copying the DLO command.";

#[cfg(not(dev))]
pub fn bootstrap() {
    if let Err(message) = Library::current().and_then(|library| library.provision()) {
        eprintln!("{message}");
        STARTUP_FAILED.store(true, Ordering::Relaxed);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    home: PathBuf,
    active_user: u32,
    windows_command: String,
    settings: Option<String>,
    ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<&'static str>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub app_id: u32,
    pub shortcut_id: Option<String>,
    pub active_user: u32,
    pub expected_value: String,
    pub expected_settings: Option<String>,
    pub settings: String,
    pub managed: bool,
    // Both launchers are bundled. Linux's needsRecipeRunner is irrelevant here.
    pub originals: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CatalogChange {
    pub active_user: u32,
    pub expected_settings: Option<String>,
    pub settings: String,
}

#[derive(Serialize)]
pub struct Backup {
    id: String,
    date: String,
    command: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", tag = "action")]
pub enum History {
    List,
    Save { command: String },
    Delete { id: String },
    DeleteAll,
}

pub struct Library(pub(crate) PathBuf);

impl Library {
    pub fn current() -> Result<Self, String> {
        std::env::home_dir()
            .filter(|p| p.is_absolute())
            .map(Self)
            .ok_or_else(|| "Cannot find home directory.".into())
    }

    fn uses_profile_variable(&self) -> bool {
        self.0.to_str().is_some_and(|home| home.contains('%'))
    }

    fn check_profile(&self) -> Result<(), &'static str> {
        if self.uses_profile_variable()
            && std::env::var_os("USERPROFILE").as_deref() != Some(self.0.as_os_str())
        {
            return Err(PROFILE_WARNING);
        }
        Ok(())
    }

    fn provision(&self) -> Result<(), String> {
        self.check_profile()?;
        windows_runtime::provision(&self.0)
    }

    fn prepare_catalog(&self, account: &Account, next: &serde_json::Value) -> Result<(), String> {
        // An older installed launcher would still execute hidden commands.
        if (account.migrating()? || storage::has_hidden_options(next))
            && self
                .0
                .join(".dlo/run.cmd")
                .try_exists()
                .map_err(storage::error)?
        {
            self.provision()?;
        }
        Ok(())
    }

    fn command(&self) -> Result<String, String> {
        // Never consult PATH or ComSpec. An extensionless command could select
        // run.exe, run.com or run.bat ahead of the installed run.cmd.
        let mut buf = [0u16; 260];
        // SAFETY: the buffer is writable for exactly the requested WCHAR count.
        let len = unsafe { GetSystemDirectoryW(buf.as_mut_ptr(), buf.len() as u32) } as usize;
        if len == 0 || len >= buf.len() {
            return Err("Cannot locate the Windows system directory.".into());
        }
        let system = String::from_utf16(&buf[..len]).map_err(|_| "Invalid system directory.")?;
        let home = self.0.to_str().ok_or("Invalid user profile directory.")?;
        if !self.0.is_absolute() || home.contains(['"', '\r', '\n']) {
            return Err("Cannot safely launch from this user profile directory.".into());
        }
        // cmd expands %variables% even inside quotes, but does not rescan
        // the expanded value. Keep this identity available for Revert even
        // if the profile check currently prevents provisioning or applying.
        let home = if self.uses_profile_variable() {
            "%USERPROFILE%"
        } else {
            home
        };
        Ok(format!(
            r#""{system}\cmd.exe" /d /v:off /s /c ""{home}\.dlo\run.cmd" %command%""#
        ))
    }

    pub fn snapshot(&self, user: u32) -> Result<Snapshot, String> {
        let windows_command = self.command()?;
        let settings = Account::open(&self.0.join(".dlo"), user, false)?.settings()?;
        let profile = self.check_profile();
        let ready = profile.is_ok() && windows_runtime::ready(&self.0);
        Ok(Snapshot {
            home: self.0.clone(),
            active_user: user,
            windows_command,
            settings,
            ready,
            warning: profile
                .err()
                .or_else(|| (!ready && STARTUP_FAILED.load(Ordering::Relaxed)).then_some(WARNING)),
        })
    }

    pub fn history(&self, user: u32, app: u32, op: History) -> Result<Vec<Backup>, String> {
        Account::open(&self.0.join(".dlo"), user, !matches!(op, History::List))?.history(app, op)
    }

    // Keep the account locked through save_target, including direct shortcut
    // writes. Restoring an original or clearing the field needs no runtime.
    pub fn before_apply(
        &self,
        user: u32,
        expected: Option<&str>,
        value: &str,
        shortcut: bool,
    ) -> Result<Account, String> {
        let mut account = Account::open(&self.0.join(".dlo"), user, true)?;
        account.pin(expected)?;
        if value == self.command()? {
            self.check_profile()?;
            if shortcut {
                return Err("Shortcuts require a direct launch command.".into());
            }
            validate_settings(expected.ok_or("Missing launch options library.")?)?;
            if !windows_runtime::ready(&self.0) {
                return Err(WARNING.into());
            }
        }
        Ok(account)
    }
}

impl<F: Fn() -> Result<State, String>> Steam<F> {
    pub fn save_runner_catalog(
        &self,
        library: &Library,
        change: &CatalogChange,
    ) -> Result<(), String> {
        self.validate_runner_user(change.active_user, true)?;
        let next = validate_settings(&change.settings)?;
        let account = Account::open(&library.0.join(".dlo"), change.active_user, true)?;
        account.check(change.expected_settings.as_deref())?;
        library.prepare_catalog(&account, &next)?;
        account.save(
            change.expected_settings.as_deref(),
            &change.settings,
            || self.validate_runner_user(change.active_user, true),
        )
    }

    pub fn save_runner_settings(&self, library: &Library, change: &Change) -> Result<(), String> {
        if change.managed && change.shortcut_id.is_some() {
            return Err("Shortcuts require a direct launch command.".into());
        }
        // A same-value save checks the client, account, installed game or
        // shortcut token and previous field without issuing a setter.
        let verify = || {
            self.save_target(
                change.app_id,
                change.active_user,
                &change.expected_value,
                &change.expected_value,
                change.shortcut_id.as_deref(),
            )
            .map(|_| ())
        };
        verify()?;
        let next = validate_settings(&change.settings)?;
        let expected = change.expected_settings.as_deref();
        let account = Account::open(&library.0.join(".dlo"), change.active_user, true)?;
        account.check(expected)?;
        if change.managed {
            library.provision()?;
        } else {
            library.prepare_catalog(&account, &next)?;
        }
        for command in &change.originals {
            account.history(
                change.app_id,
                History::Save {
                    command: command.clone(),
                },
            )?;
        }
        // Provisioning and required backups may take time. Revalidate before
        // publishing the file that an already-managed game will run.
        account.save(expected, &change.settings, verify)
    }
}
