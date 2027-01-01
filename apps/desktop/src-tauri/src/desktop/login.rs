//! The user's native startup entry is the source of truth. A separate
//! first-run marker prevents recreating an entry the user later removes.
use std::{fs, path::PathBuf};
use tauri::Manager;

const DEVELOPMENT: &str = "Start at login is available in the installed app.";
const CONFLICT: &str = "An existing startup entry belongs to another application.";
const CHECK: &str = "Could not check the startup entry.";
const UPDATE: &str = "Could not update the startup entry.";

type Result<T> = std::result::Result<T, &'static str>;

pub struct Login {
    initialized: PathBuf,
    entry: Entry,
}

impl Login {
    pub fn new(app: &tauri::App) -> Result<Self> {
        // cargo tauri dev, cargo run and debug packages must never change
        // normal login registration or mark the installed app as initialized.
        if cfg!(dev) || cfg!(debug_assertions) {
            return Err(DEVELOPMENT);
        }
        let dir = app.path().app_config_dir().map_err(|_| CHECK)?;
        let exe = std::env::current_exe().map_err(|_| CHECK)?;
        #[cfg(target_os = "linux")]
        let exe = app.env().appimage.map(PathBuf::from).unwrap_or(exe);
        let path = exe
            .to_str()
            .filter(|_| exe.is_absolute() && exe.is_file())
            .ok_or(CHECK)?;
        Ok(Self {
            initialized: dir.join("login-initialized"),
            entry: Entry::new(app, path)?,
        })
    }

    pub fn initialize(&self) -> Result<()> {
        if self.initialized.try_exists().map_err(|_| CHECK)? {
            return Ok(());
        }
        // Remember first run even if an existing entry is disabled or not
        // ours. Never replace such entries or undo an external opt-out.
        self.set(true)
    }

    fn mark(&self) -> Result<()> {
        let dir = self.initialized.parent().ok_or(UPDATE)?;
        fs::create_dir_all(dir).map_err(|_| UPDATE)?;
        match fs::File::create_new(&self.initialized) {
            Ok(_) => Ok(()),
            Err(e)
                if e.kind() == std::io::ErrorKind::AlreadyExists && self.initialized.is_file() =>
            {
                Ok(())
            }
            _ => Err(UPDATE),
        }
    }

    pub fn active(&self) -> Result<bool> {
        self.entry.active()
    }

    pub fn set(&self, value: bool) -> Result<()> {
        self.mark()?;
        if self.active()? != value {
            self.entry.set(value)?;
        }
        if self.active()? != value {
            return Err(UPDATE);
        }
        Ok(())
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn quote_exec(exe: &str) -> String {
    // GLib checks the first token before expanding doubled percent signs.
    let mut command = if exe.contains('%') {
        String::from("/usr/bin/env -- \"")
    } else {
        String::from("\"")
    };
    for c in exe.chars() {
        match c {
            '"' | '$' | '\x60' | '\\' => command.push('\\'),
            '%' => command.push('%'),
            _ => (),
        }
        command.push(c);
    }
    command.push('"');
    command
}

#[cfg(target_os = "linux")]
struct Entry {
    path: PathBuf,
    contents: String,
}

#[cfg(target_os = "linux")]
impl Entry {
    fn new(app: &tauri::App, exe: &str) -> Result<Self> {
        let path = app
            .path()
            .config_dir()
            .map_err(|_| CHECK)?
            .join("autostart")
            .join(format!("{}.desktop", app.config().identifier));
        Ok(Self::at(path, exe))
    }

    fn at(path: PathBuf, exe: &str) -> Self {
        // GLib escapes the key file layer separately from the Exec argument.
        let entry = gtk::glib::KeyFile::new();
        let group = "Desktop Entry";
        entry.set_string(group, "Type", "Application");
        entry.set_string(group, "Name", "Launch Options");
        entry.set_string(group, "TryExec", exe);
        entry.set_string(group, "Exec", &format!("{} --autostart", quote_exec(exe)));
        entry.set_string(group, "Icon", "launch-options");
        Self {
            path,
            contents: entry.to_data().to_string(),
        }
    }

    fn active(&self) -> Result<bool> {
        match self.path.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(_) => Err(CHECK),
            Ok(meta) if meta.is_file() => {
                let current = fs::read(&self.path).map_err(|_| CHECK)?;
                if current != self.contents.as_bytes() {
                    return Err(CONFLICT);
                }
                Ok(true)
            }
            Ok(_) => Err(CONFLICT),
        }
    }

    fn set(&self, value: bool) -> Result<()> {
        use std::io::Write;
        if !value {
            if self.active()? {
                fs::remove_file(&self.path).map_err(|_| UPDATE)?;
            }
            return Ok(());
        }
        let dir = self.path.parent().ok_or(UPDATE)?;
        fs::create_dir_all(dir).map_err(|_| UPDATE)?;
        let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|_| UPDATE)?;
        file.write_all(self.contents.as_bytes())
            .map_err(|_| UPDATE)?;
        file.persist_noclobber(&self.path).map_err(|_| UPDATE)?;
        Ok(())
    }
}

#[cfg(windows)]
struct Entry {
    name: String,
    command: String,
}

#[cfg(windows)]
impl Entry {
    const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const APPROVAL: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    const DISABLED: &str = "To start at login, turn on Launch Options in Windows Startup Apps.";

    fn new(app: &tauri::App, exe: &str) -> Result<Self> {
        let command = format!("\"{exe}\" --autostart");
        if command.encode_utf16().count() >= 260 {
            return Err(CHECK);
        }
        Ok(Self {
            name: app.config().identifier.clone(),
            command,
        })
    }

    fn active(&self) -> Result<bool> {
        use winreg::{RegKey, enums::*};
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let run = user
            .open_subkey_with_flags(Self::KEY, KEY_QUERY_VALUE)
            .and_then(|key| key.get_value::<String, _>(&self.name));
        self.effective(run, || {
            user.open_subkey_with_flags(Self::APPROVAL, KEY_QUERY_VALUE)
                .and_then(|key| key.get_raw_value(&self.name))
        })
    }

    // Startup Apps can disable a registered command without removing it.
    // Never edit Windows' approval record or rewrite a disabled Run entry.
    fn effective(
        &self,
        run: std::io::Result<String>,
        approval: impl FnOnce() -> std::io::Result<winreg::RegValue<'static>>,
    ) -> Result<bool> {
        match run {
            Ok(value) if value == self.command => (),
            Ok(_) => return Err(CONFLICT),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(_) => return Err(CHECK),
        }
        match approval() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(true),
            Ok(value) if value.vtype == winreg::enums::REG_BINARY && value.bytes.len() == 12 => {
                match value.bytes[..4] {
                    [2 | 6, 0, 0, 0] => Ok(true),
                    [3 | 7, 0, 0, 0] => Err(Self::DISABLED),
                    _ => Err(CHECK),
                }
            }
            _ => Err(CHECK),
        }
    }

    fn set(&self, value: bool) -> Result<()> {
        use winreg::{RegKey, enums::*};
        if self.active()? == value {
            return Ok(());
        }
        let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
            .create_subkey_with_flags(Self::KEY, KEY_SET_VALUE)
            .map_err(|_| UPDATE)?;
        if value {
            key.set_value(&self.name, &self.command)
        } else {
            key.delete_value(&self.name)
        }
        .map_err(|_| UPDATE)
    }
}

#[cfg(all(test, windows))]
#[test]
fn windows_startup_opt_out_overrides_a_registered_command() {
    use std::io::ErrorKind;
    use winreg::{RegValue, enums::*};
    let entry = Entry {
        name: "test".into(),
        command: "app.exe --autostart".into(),
    };
    let registered = |approval| entry.effective(Ok(entry.command.clone()), || approval);
    let status = |flag| {
        let mut bytes = vec![0; 12];
        bytes[0] = flag;
        bytes[4] = 123; // timestamp bytes do not affect approval
        registered(Ok(RegValue {
            vtype: REG_BINARY,
            bytes: bytes.into(),
        }))
    };
    assert_eq!(
        entry.effective(Err(ErrorKind::NotFound.into()), || unreachable!()),
        Ok(false)
    );
    assert_eq!(
        entry.effective(Ok("other".into()), || unreachable!()),
        Err(CONFLICT)
    );
    assert_eq!(registered(Err(ErrorKind::NotFound.into())), Ok(true));
    assert_eq!(status(2), Ok(true));
    assert_eq!(status(6), Ok(true));
    assert_eq!(status(3), Err(Entry::DISABLED));
    assert_eq!(status(7), Err(Entry::DISABLED));
    assert_eq!(status(255), Err(CHECK));
    assert_eq!(
        registered(Err(ErrorKind::PermissionDenied.into())),
        Err(CHECK)
    );
    assert_eq!(
        registered(Ok(RegValue {
            vtype: REG_BINARY,
            bytes: vec![2].into(),
        })),
        Err(CHECK)
    );
}

#[cfg(not(any(windows, target_os = "linux")))]
struct Entry;
#[cfg(not(any(windows, target_os = "linux")))]
impl Entry {
    fn new(_: &tauri::App, _: &str) -> Result<Self> {
        Err("Start at login is unavailable on this system.")
    }
    fn active(&self) -> Result<bool> {
        Err(CHECK)
    }
    fn set(&self, _: bool) -> Result<()> {
        Err(UPDATE)
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::{os::unix::fs::symlink, path::Path};

    fn fixture(home: &Path) -> Login {
        Login {
            initialized: home.join("app/login-initialized"),
            entry: Entry::at(
                home.join("autostart/launch-options.desktop"),
                r#"/home/A & B/Test "$cash" 100%\bin"#,
            ),
        }
    }

    #[test]
    fn register_once_and_respect_opt_out_even_after_an_external_removal() {
        let home = tempfile::tempdir().unwrap();
        let login = fixture(home.path());
        login.initialize().unwrap();
        assert_eq!(login.active(), Ok(true));
        let path = &login.entry.path;
        let keyfile = gtk::glib::KeyFile::new();
        keyfile
            .load_from_file(path, gtk::glib::KeyFileFlags::NONE)
            .unwrap();
        let cmd = keyfile.string("Desktop Entry", "Exec").unwrap();
        assert_eq!(
            cmd.as_str(),
            r#"/usr/bin/env -- "/home/A & B/Test \"\$cash\" 100%%\\bin" --autostart"#
        );
        login.set(false).unwrap();
        assert!(!path.exists());
        let next = fixture(home.path());
        next.initialize().unwrap();
        assert_eq!(next.active(), Ok(false));
        next.set(true).unwrap();
        assert_eq!(next.active(), Ok(true));
        fs::remove_file(path).unwrap();
        next.initialize().unwrap();
        assert_eq!(next.active(), Ok(false));
    }

    #[test]
    fn refuse_foreign_entries_and_links_and_recover_after_registration_failure() {
        let home = tempfile::tempdir().unwrap();
        let login = fixture(home.path());
        let path = &login.entry.path;
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let other = home.path().join("other");
        fs::write(&other, "foreign").unwrap();
        symlink(&other, path).unwrap();
        assert_eq!(login.initialize(), Err(CONFLICT));
        assert_eq!(login.set(false), Err(CONFLICT));
        assert_eq!(fs::read_to_string(&other).unwrap(), "foreign");
        fs::remove_file(path).unwrap();
        fs::write(path, "foreign").unwrap();
        assert_eq!(login.set(true), Err(CONFLICT));
        assert_eq!(login.set(false), Err(CONFLICT));
        assert_eq!(fs::read_to_string(path).unwrap(), "foreign");
        fs::remove_file(path).unwrap();
        login.set(true).unwrap();
        assert_eq!(login.active(), Ok(true));
    }
}
