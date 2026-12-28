//! Decky and the desktop share one per-home library. Never run any of the
//! commands in it here. Only Steam starts the launcher when the game runs.
use crate::platform::State;
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use tempfile::NamedTempFile;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

const PYTHON: &[u8] = include_bytes!("../../../../run.py");
const SHARED: &[u8] = include_bytes!("../../../../shared.py");
const SHIM: &str = r#"#!/bin/bash
if [[ -x /usr/bin/python3 && -f "$HOME/.dlo/desktop/run.py" ]]; then
    export STEAM_COMPAT_APP_ID="${STEAM_COMPAT_APP_ID:-${SteamAppId:-}}"
    exec /usr/bin/python3 -EsB "$HOME/.dlo/desktop/run.py" "$@"
fi
exec "$@"
"#;
// Only this desktop bundle predates preset opt-in. Never replace custom code.
const LEGACY_DESKTOP: [u8; 32] = [
    0xa4, 0x35, 0x8f, 0xa8, 0x58, 0xc5, 0x2a, 0x6d, 0x64, 0x54, 0xd2, 0x2e, 0xbf, 0x6a, 0xa5, 0x2b,
    0x59, 0xe7, 0x3c, 0x73, 0x8f, 0xa, 0xaf, 0x14, 0x3f, 0xd8, 0xc2, 0x11, 0x60, 0x25, 0x5b, 0x47,
];
const OLD_DECKY: &str = "Update the Decky launch options runner before importing or using these preset commands. The installed version may run them without explicit selection.";
const STALE: &str = "~/.dlo/settings.json changed. Refresh before editing.";
const CONFLICT: &str = "Existing ~/.dlo launcher is unrecognized or incomplete. Repair it before managing launch options. No launcher was replaced.";
const FLATPAK: &str = "com.valvesoftware.Steam";
const ACCESS: &str = "Cannot verify the shared launcher in Flatpak. Check that the runtime has Bash and Python 3 and can read and execute ~/.dlo and the Decky runner, then restart the store client and retry.";

#[derive(Serialize)]
pub struct Snapshot {
    home: PathBuf,
    settings: Option<String>,
    ready: bool,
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

fn error(e: io::Error) -> String {
    format!("Cannot access ~/.dlo: {e}")
}

fn exists(path: &Path, directory: bool) -> Result<bool, String> {
    match path.symlink_metadata() {
        Ok(meta) if (directory && meta.is_dir()) || (!directory && meta.is_file()) => Ok(true),
        Ok(_) => Err(format!(
            "Expected a regular {} at {}",
            if directory { "directory" } else { "file" },
            path.display()
        )),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(error(e)),
    }
}

fn directory(path: &Path) -> Result<(), String> {
    if !exists(path, true)? {
        fs::DirBuilder::new()
            .mode(0o700)
            .create(path)
            .map_err(error)?;
    }
    Ok(())
}

fn file(path: &Path, contents: &[u8], mode: u32) -> Result<NamedTempFile, String> {
    let mut tmp = NamedTempFile::new_in(path.parent().unwrap()).map_err(error)?;
    tmp.write_all(contents).map_err(error)?;
    tmp.as_file()
        .set_permissions(fs::Permissions::from_mode(mode))
        .map_err(error)?;
    tmp.as_file().sync_all().map_err(error)?;
    Ok(tmp)
}

fn install(path: &Path, bytes: &[u8], mode: u32) -> Result<(), String> {
    if !exists(path, false)? {
        file(path, bytes, mode)?
            .persist_noclobber(path)
            .map_err(|e| error(e.error))?;
    }
    if fs::read(path).map_err(error)? != bytes {
        return Err(CONFLICT.into());
    }
    Ok(())
}

fn executable(path: &Path) -> bool {
    path.metadata()
        .is_ok_and(|m| m.is_file() && m.mode() & 0o111 != 0)
}

// Compare only commands that could execute implicitly on an older runner.
// A later dropdown sibling cannot run if an ordinary default takes precedence.
fn implicit_commands<'a>(
    settings: &'a serde_json::Value,
) -> std::collections::BTreeMap<&'a str, &'a str> {
    let mut defaults = std::collections::HashMap::new();
    let mut commands = std::collections::BTreeMap::new();
    let mut record = |option: &'a serde_json::Value, field: &str| {
        if option["requireExplicitSelection"] == true
            && option["enableGlobally"] != true
            && let (Some(id), Some(command)) = (option["id"].as_str(), option[field].as_str())
            && !command.trim().is_empty()
        {
            commands.insert(id, command);
        }
    };
    for option in settings["launchOptions"].as_array().into_iter().flatten() {
        let Some(group) = option["valueId"].as_str().filter(|s| !s.is_empty()) else {
            record(option, "off");
            continue;
        };
        let rank = if option["enableGlobally"] == true {
            2
        } else if option["fallbackValue"] == true {
            1
        } else {
            0
        };
        let entry = defaults.entry(group).or_insert((rank, option));
        if rank > entry.0 {
            *entry = (rank, option);
        }
    }
    for (_, option) in defaults.values() {
        record(option, "on");
    }
    commands
}

impl Library {
    pub fn current() -> Result<Self, String> {
        let home = std::env::home_dir()
            .filter(|p| p.is_absolute())
            .ok_or("Cannot find home directory.")?;
        Ok(Self(home.join(".dlo")))
    }

    fn home(&self) -> &Path {
        self.0.parent().unwrap()
    }

    fn settings(&self) -> Result<Option<String>, String> {
        let path = self.0.join("settings.json");
        if !exists(&self.0, true)? || !exists(&path, false)? {
            if self
                .home()
                .join(".dlo.backup/settings.json")
                .try_exists()
                .map_err(error)?
            {
                return Err(
                    "Restore your existing ~/.dlo.backup before creating a new library.".into(),
                );
            }
            return Ok(None);
        }
        fs::read_to_string(path).map(Some).map_err(error)
    }

    pub fn snapshot(&self) -> Result<Snapshot, String> {
        Ok(Snapshot {
            home: self.home().into(),
            settings: self.settings()?,
            ready: self.installed(),
        })
    }

    fn installed(&self) -> bool {
        match self.decky() {
            Ok(Some(_)) => true,
            Ok(None) => {
                executable(&self.0.join("run"))
                    && fs::read(self.0.join("desktop/run.py")).is_ok_and(|bytes| bytes == PYTHON)
                    && fs::read(self.0.join("desktop/shared.py")).is_ok_and(|bytes| bytes == SHARED)
            }
            Err(_) => false,
        }
    }

    pub fn before_apply(&self, expected: Option<&str>, value: &str) -> Result<(), String> {
        self.check(expected)?;
        if value == "~/.dlo/run %command%" {
            let raw = expected.filter(|_| self.installed()).ok_or(CONFLICT)?;
            let settings = serde_json::from_str(raw).map_err(|_| "Invalid settings")?;
            self.ensure_opt_in(&settings, None, true)?;
        }
        Ok(())
    }

    pub fn check(&self, expected: Option<&str>) -> Result<(), String> {
        if self.settings()?.as_deref() != expected {
            return Err(STALE.into());
        }
        Ok(())
    }

    // Only accept the Decky shim generated in main.py, with a literal path.
    // Unknown files are never executed, repaired or overwritten.
    fn decky(&self) -> Result<Option<PathBuf>, String> {
        let run = self.0.join("run");
        if !exists(&run, false)? {
            return Ok(None);
        }
        let text = fs::read_to_string(&run).map_err(error)?;
        if !executable(&run) {
            return Err(CONFLICT.into());
        }
        if text == SHIM {
            return Ok(None);
        }
        let path = text
            .lines()
            .nth(1)
            .and_then(|line| line.strip_prefix("if command -v python &> /dev/null && [ -f \""))
            .and_then(|line| line.strip_suffix("\" ]; then"))
            .ok_or(CONFLICT)?;
        if !path.starts_with('/')
            || !path.ends_with("/run.py")
            || path.contains(['$', '`', '"', '\\'])
            || text
                != format!(
                    "#!/bin/bash\nif command -v python &> /dev/null && [ -f \"{path}\" ]; then\n    exec python \"{path}\" \"$@\"\nelse\n    exec \"$@\"\nfi\n"
                )
            || !Path::new(path).is_file()
            || !Path::new(path).with_file_name("shared.py").is_file()
        {
            return Err(CONFLICT.into());
        }
        Ok(Some(path.into()))
    }

    fn runtime(&self, steam: &Path, state: &State, decky: Option<&Path>) -> Result<(), String> {
        let mut flatpak = steam.starts_with(self.home().join(".var/app").join(FLATPAK));
        let mut probe = Command::new("flatpak");
        #[cfg(target_arch = "x86_64")]
        let pid = if let State::Linux(session) = state {
            session.flatpak_pid()
        } else {
            None
        };
        #[cfg(not(target_arch = "x86_64"))]
        let pid: Option<u32> = None;
        if let Some(pid) = pid {
            flatpak = true;
            probe.args(["enter", &pid.to_string(), "/usr/bin/python3"]);
        } else if flatpak {
            // With Steam closed run only our fixed interpreter probe in its
            // normal sandbox. No Steam client, launcher or override is run.
            probe.args(["run", "--command=/usr/bin/python3", FLATPAK]);
        }
        if flatpak {
            self.probe(&mut probe, decky)?;
        } else if !executable(Path::new("/bin/bash"))
            || !executable(Path::new(if decky.is_some() {
                "/usr/bin/python"
            } else {
                "/usr/bin/python3"
            }))
        {
            return Err(
                "Install Bash and Python 3 (python for Decky) before enabling the shared launcher."
                    .into(),
            );
        }
        Ok(())
    }

    // Compare the actual mounted directory, not just the spelling of HOME.
    // The fixed probe only checks metadata. Never import or execute a user file.
    fn probe(&self, probe: &mut Command, decky: Option<&Path>) -> Result<(), String> {
        let meta = self.0.metadata().map_err(error)?;
        probe.args(["-IS", "-c", r#"
import os, shutil, sys
p = os.stat(os.path.expanduser('~/.dlo'))
if (p.st_dev,p.st_ino) != (int(sys.argv[1]),int(sys.argv[2])) or not os.access('/bin/bash',os.X_OK):
    sys.exit(1)
if len(sys.argv)>3 and (not shutil.which('python') or not all(os.access(f,os.R_OK) for f in sys.argv[3:])):
    sys.exit(1)
"#]).arg(meta.dev().to_string()).arg(meta.ino().to_string());
        if let Some(path) = decky {
            probe.arg(path).arg(path.with_file_name("shared.py"));
        }
        if !probe.output().is_ok_and(|result| result.status.success()) {
            return Err(ACCESS.into());
        }
        Ok(())
    }

    fn prepare(&self, steam: &Path, state: &State) -> Result<(), String> {
        let decky = self.decky()?;
        self.runtime(steam, state, decky.as_deref())?;
        if decky.is_none() {
            self.install_desktop()?;
        }
        Ok(())
    }

    fn install_desktop(&self) -> Result<(), String> {
        use sha2::{Digest, Sha256};
        let dir = self.0.join("desktop");
        directory(&dir)?;
        install(&dir.join("shared.py"), SHARED, 0o600)?;
        let script = dir.join("run.py");
        if exists(&self.0.join("run"), false)?
            && exists(&script, false)?
            && Sha256::digest(fs::read(&script).map_err(error)?).as_slice() == LEGACY_DESKTOP
        {
            file(&script, PYTHON, 0o600)?
                .persist(&script)
                .map_err(|e| error(e.error))?;
        } else {
            install(&script, PYTHON, 0o600)?;
        }
        install(&self.0.join("run"), SHIM.as_bytes(), 0o700)?;
        File::open(&dir).and_then(|f| f.sync_all()).map_err(error)
    }

    fn ensure_opt_in(
        &self,
        next: &serde_json::Value,
        expected: Option<&str>,
        managed: bool,
    ) -> Result<(), String> {
        let commands = implicit_commands(next);
        if commands.is_empty() || !exists(&self.0.join("run"), false)? {
            return Ok(());
        }
        if !managed && let Some(previous) = expected.and_then(|raw| serde_json::from_str(raw).ok())
        {
            let old = implicit_commands(&previous);
            if commands
                .iter()
                .all(|(id, value)| old.get(id) == Some(value))
            {
                return Ok(());
            }
        }
        match self.decky()? {
            Some(path) => {
                // Inspect the installed plugin without invoking it. Both the
                // implicit dropdown and the untouched Off path need the guard.
                let script = fs::read_to_string(path).map_err(error)?;
                if script
                    .lines()
                    .filter(|line| {
                        !line.trim_start().starts_with('#')
                            && (line.contains("\"requireExplicitSelection\"")
                                || line.contains("'requireExplicitSelection'"))
                    })
                    .count()
                    < 2
                {
                    return Err(OLD_DECKY.into());
                }
            }
            None if !managed => self.install_desktop()?,
            None => {} // prepare performs normal runtime checks and installation.
        }
        Ok(())
    }

    pub fn save(&self, change: &Change, steam: &Path, state: &State) -> Result<(), String> {
        self.write_settings(
            change.expected_settings.as_deref(),
            &change.settings,
            change.managed,
            || {
                if change.managed {
                    self.prepare(steam, state)?;
                }
                for command in &change.originals {
                    self.history(
                        change.app_id,
                        History::Save {
                            command: command.clone(),
                        },
                    )?;
                }
                Ok(())
            },
        )
    }

    pub fn save_catalog(&self, change: &CatalogChange) -> Result<(), String> {
        self.write_settings(
            change.expected_settings.as_deref(),
            &change.settings,
            false,
            || Ok(()),
        )
    }

    fn write_settings(
        &self,
        expected: Option<&str>,
        settings: &str,
        managed: bool,
        prepare: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let next: serde_json::Value =
            serde_json::from_str(settings).map_err(|_| "Invalid settings")?;
        if !next["profiles"].is_object() || !next["launchOptions"].is_array() {
            return Err("Invalid launch options library.".into());
        }
        self.check(expected)?;
        directory(&self.0)?;
        let dir = File::open(&self.0).map_err(error)?;
        dir.try_lock()
            .map_err(|_| "Another desktop settings save is in progress.")?;
        self.check(expected)?;
        self.ensure_opt_in(&next, expected, managed)?;
        prepare()?;
        let path = self.0.join("settings.json");
        let mode = if expected.is_some() {
            path.metadata().map_err(error)?.mode() & 0o777
        } else {
            0o600
        };
        let tmp = file(&path, settings.as_bytes(), mode)?;
        self.check(expected)?;
        if expected.is_some() {
            tmp.persist(&path).map_err(|e| error(e.error))?;
        } else {
            tmp.persist_noclobber(&path).map_err(|e| error(e.error))?;
        }
        dir.sync_all().map_err(error)?;
        self.check(Some(settings))
    }

    pub fn history(&self, app: u32, op: History) -> Result<Vec<Backup>, String> {
        let root = self.0.join("backups");
        let folder = root.join(app.to_string());
        if matches!(op, History::Save { .. }) {
            for path in [&self.0, &root, &folder] {
                directory(path)?;
            }
        } else if !exists(&self.0, true)? || !exists(&root, true)? || !exists(&folder, true)? {
            return Ok(vec![]);
        }
        let mut rows = vec![];
        for entry in fs::read_dir(&folder).map_err(error)? {
            let path = entry.map_err(error)?.path();
            let Some(stamp) = path
                .file_name()
                .and_then(|s| s.to_str())
                .and_then(|s| s.strip_suffix(".txt"))
            else {
                continue;
            };
            let Ok(date) = OffsetDateTime::parse(stamp, &Rfc3339) else {
                continue;
            };
            if !exists(&path, false)? {
                continue;
            }
            let id = format!("{stamp}.txt");
            if matches!(op, History::DeleteAll)
                || matches!(&op, History::Delete{id: target} if *target == id)
            {
                fs::remove_file(path).map_err(error)?;
                continue;
            }
            rows.push(Backup {
                id,
                date: date.format(&Rfc3339).unwrap(),
                command: fs::read_to_string(path).map_err(error)?,
            });
        }
        rows.sort_by_key(|row| {
            std::cmp::Reverse(OffsetDateTime::parse(&row.date, &Rfc3339).unwrap())
        });
        if let History::Save { command } = op {
            if !command.trim().is_empty()
                && !command.contains(".dlo/run")
                && !rows.first().is_some_and(|r| r.command == command)
            {
                let now = OffsetDateTime::now_utc();
                let date = now
                    .replace_nanosecond(now.microsecond() * 1000)
                    .unwrap()
                    .format(&Rfc3339)
                    .unwrap()
                    .replace('Z', "+00:00");
                let path = folder.join(format!("{date}.txt"));
                file(&path, command.as_bytes(), 0o600)?
                    .persist_noclobber(&path)
                    .map_err(|e| error(e.error))?;
            }
        }
        Ok(rows)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use tempfile::tempdir;

    fn change() -> Change {
        Change {
            app_id: 7,
        shortcut_id: None,
            active_user: 42,
            expected_value: "-old".into(),
            expected_settings: None,
            managed: true,
            settings: r#"{"profiles":{"7":{"state":{"a":true},"originalLaunchOptions":"-old"}},"launchOptions":[{"id":"a","on":"-new"}]}"#.into(),
            originals: vec!["-old".into()],
        }
    }

    #[test]
    fn only_installs_on_edit_and_the_actual_packaged_runner_reads_the_library() {
        let home = tempdir().unwrap();
        let library = Library(home.path().join(".dlo"));
        assert!(!library.snapshot().unwrap().ready);
        assert!(!library.0.exists());
        let next = change();
        library.save(&next, home.path(), &State::Closed).unwrap();
        assert_eq!(library.settings().unwrap(), Some(next.settings.clone()));
        assert!(library.snapshot().unwrap().ready);
        assert!(executable(&library.0.join("run")));
        assert_eq!(fs::read(library.0.join("desktop/run.py")).unwrap(), PYTHON);
        assert_eq!(
            fs::read(library.0.join("desktop/shared.py")).unwrap(),
            SHARED
        );
        // Only a fixed synthetic argument vector. Never launch a game or run a user command.
        let result = Command::new(library.0.join("run"))
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", home.path())
            .env("SteamAppId", "7")
            .arg("/usr/bin/echo")
            .arg("game")
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&result.stdout), "game -old -new\n");
        let rows = library.history(7, History::List).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].command, "-old");
        assert!(
            library
                .history(
                    7,
                    History::Delete {
                        id: rows[0].id.clone()
                    }
                )
                .unwrap()
                .is_empty()
        );
        library
            .before_apply(Some(&next.settings), "~/.dlo/run %command%")
            .unwrap();
        fs::remove_file(library.0.join("run")).unwrap();
        assert!(
            library
                .before_apply(Some(&next.settings), "~/.dlo/run %command%")
                .is_err()
        );
    }

    #[test]
    fn rejects_conflicts_and_symlinks_without_replacing_files() {
        let home = tempdir().unwrap();
        let library = Library(home.path().join(".dlo"));
        let next = change();
        directory(&library.0).unwrap();
        let path = library.0.join("settings.json");
        fs::write(&path, "external").unwrap();
        assert_eq!(
            library
                .save(&next, home.path(), &State::Closed)
                .unwrap_err(),
            STALE
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "external");
        let run = library.0.join("run");
        assert!(!run.exists());
        fs::remove_file(&path).unwrap();
        fs::write(&run, "unrelated").unwrap();
        assert!(library.save(&next, home.path(), &State::Closed).is_err());
        assert_eq!(fs::read_to_string(&run).unwrap(), "unrelated");
        assert!(!path.exists());
        symlink(&run, &path).unwrap();
        assert!(library.snapshot().is_err());
    }

    #[test]
    fn keeps_an_existing_decky_launcher_in_place() {
        let home = tempdir().unwrap();
        let library = Library(home.path().join(".dlo"));
        directory(&library.0).unwrap();
        let path = home.path().join("run.py");
        fs::write(&path, PYTHON).unwrap();
        fs::write(home.path().join("shared.py"), SHARED).unwrap();
        let path = path.display();
        let script = format!(
            "#!/bin/bash\nif command -v python &> /dev/null && [ -f \"{path}\" ]; then\n    exec python \"{path}\" \"$@\"\nelse\n    exec \"$@\"\nfi\n"
        );
        let run = library.0.join("run");
        install(&run, script.as_bytes(), 0o700).unwrap();
        let ino = run.metadata().unwrap().ino();
        assert!(library.installed());
        library
            .save(&change(), home.path(), &State::Closed)
            .unwrap();
        assert_eq!(run.metadata().unwrap().ino(), ino);
        assert!(!library.0.join("desktop").exists());
    }

    #[test]
    fn legacy_defaults_only_require_a_guard_for_implicit_preset_commands() {
        let mut settings = serde_json::json!({"launchOptions":[
            {"id":"a","valueId":"v","on":"-unsafe","requireExplicitSelection":true},
            {"id":"b","valueId":"v","on":"-ordinary","fallbackValue":true},
            {"id":"c","off":"-ordinary"},
            {"id":"d","on":"-explicit","requireExplicitSelection":true}
        ]});
        assert!(implicit_commands(&settings).is_empty());
        settings["launchOptions"][1]["fallbackValue"] = false.into();
        assert_eq!(implicit_commands(&settings).get("a"), Some(&"-unsafe"));
    }

    #[test]
    fn only_dangerous_preset_commands_require_compatible_launchers() {
        let home = tempdir().unwrap();
        let library = Library(home.path().join(".dlo"));
        let mut next = change();
        next.settings=r#"{"profiles":{},"launchOptions":[{"id":"opt","off":"-unsafe","requireExplicitSelection":true}]}"#.into();
        let catalog = CatalogChange {
            active_user: 42,
            expected_settings: None,
            settings: next.settings.clone(),
        };
        library.save_catalog(&catalog).unwrap();
        assert!(!library.0.join("run").exists());
        let script = home.path().join("run.py");
        fs::write(&script, "# legacy").unwrap();
        fs::write(home.path().join("shared.py"), SHARED).unwrap();
        let path = script.display();
        let shim = format!(
            "#!/bin/bash\nif command -v python &> /dev/null && [ -f \"{path}\" ]; then\n    exec python \"{path}\" \"$@\"\nelse\n    exec \"$@\"\nfi\n"
        );
        let run = library.0.join("run");
        install(&run, shim.as_bytes(), 0o700).unwrap();
        next.expected_settings = Some(next.settings.clone());
        assert_eq!(
            library
                .save(&next, home.path(), &State::Closed)
                .unwrap_err(),
            OLD_DECKY
        );
        assert_eq!(
            library
                .before_apply(next.expected_settings.as_deref(), "~/.dlo/run %command%")
                .unwrap_err(),
            OLD_DECKY
        );
        next.settings=r#"{"profiles":{},"launchOptions":[{"id":"choice","valueId":"v","on":"-unsafe","requireExplicitSelection":true}]}"#.into();
        assert_eq!(
            library
                .save(&next, home.path(), &State::Closed)
                .unwrap_err(),
            OLD_DECKY
        );
        assert_eq!(library.settings().unwrap(), next.expected_settings);
        next.settings=r#"{"profiles":{},"launchOptions":[{"id":"toggle","on":"-safe","requireExplicitSelection":true}]}"#.into();
        library.save(&next, home.path(), &State::Closed).unwrap();
        assert_eq!(fs::read_to_string(&script).unwrap(), "# legacy");
        fs::write(&script, PYTHON).unwrap();
        next.expected_settings = Some(next.settings);
        next.settings = catalog.settings;
        library.save(&next, home.path(), &State::Closed).unwrap();
        assert_eq!(fs::read_to_string(run).unwrap(), shim);
        assert!(!library.0.join("desktop").exists());
    }

    #[test]
    fn flatpak_runtime_must_see_the_same_home_and_python() {
        let home = tempdir().unwrap();
        let library = Library(home.path().join(".dlo"));
        directory(&library.0).unwrap();
        let hidden = tempdir().unwrap();
        directory(&hidden.path().join(".dlo")).unwrap();
        let probe =
            |root: &Path| library.probe(Command::new("/usr/bin/python3").env("HOME", root), None);
        probe(home.path()).unwrap();
        assert_eq!(probe(hidden.path()).unwrap_err(), ACCESS);
        assert_eq!(
            library
                .probe(&mut Command::new(home.path().join("missing-python")), None)
                .unwrap_err(),
            ACCESS
        );
    }
}
