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

const INSTALLER: &str = include_str!("../../../../runner_install.py");
const PYTHON: &str = include_str!("../../../../run.py");
const SHARED: &str = include_str!("../../../../shared.py");
const RECIPES: &str = include_str!("../../../../defaults/dlor-run.sh");
const SHIM: &str = include_str!("../../../../defaults/dlo-run.sh");
const WARNING: &str = "Could not set up the shared launchers. Check Bash, Python 3 and the files and permissions in ~/.dlo and ~/.dlor, then restart Launch Options.";
static STARTUP_FAILED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

// Called once after single-instance arbitration in packaged builds only.
// Failure must never stop the window opening or trigger a background retry.
#[cfg(not(dev))]
#[allow(dead_code)] // read-only browser adapter
pub fn bootstrap() {
    if let Err(message) = Library::current().and_then(|library| library.provision()) {
        eprintln!("{message}");
        STARTUP_FAILED.store(true, std::sync::atomic::Ordering::Relaxed);
    }
}

const STALE: &str = "~/.dlo/settings.json changed. Refresh before editing.";
const CONFLICT: &str = "The shared launchers are missing, changed or incomplete. Check ~/.dlo and ~/.dlor before managing launch options.";
const FLATPAK: &str = "com.valvesoftware.Steam";
const ACCESS: &str = "Cannot verify the shared launcher in Flatpak. Check that the runtime has Bash and Python 3 and can read and execute ~/.dlo and ~/.dlor, then restart the store client and retry.";

#[derive(Serialize)]
pub struct Snapshot {
    home: PathBuf,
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

// Only count regular, user-owned runtime files as ready. Never follow a
// redirected script or accept the presence of a shell wrapper alone.
fn trusted(meta: &fs::Metadata) -> bool {
    // SAFETY: geteuid has no preconditions or failure case.
    meta.uid() == unsafe { libc::geteuid() } && meta.mode() & 0o022 == 0
}

fn matches_asset(path: &Path, contents: &str, mode: u32) -> bool {
    use std::os::unix::fs::OpenOptionsExt;
    let Ok(handle) = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    else {
        return false;
    };
    let expected = contents.replace("\r\n", "\n");
    handle.metadata().is_ok_and(|m| {
        m.is_file()
            && trusted(&m)
            && m.nlink() == 1
            && m.mode() & mode == mode
            && m.len() == expected.len() as u64
    }) && std::io::read_to_string(handle).is_ok_and(|text| text == expected)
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

fn interpreter_available() -> bool {
    ["/bin/bash", "/usr/bin/python3"]
        .iter()
        .all(|path| fs::metadata(path).is_ok_and(|m| m.is_file() && m.mode() & 0o111 != 0))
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
        let settings = self.settings()?;
        let ready = self.installed();
        Ok(Snapshot {
            home: self.home().into(),
            settings,
            ready,
            warning: (!ready && STARTUP_FAILED.load(std::sync::atomic::Ordering::Relaxed))
                .then_some(WARNING),
        })
    }

    fn installed(&self) -> bool {
        let dlor = self.home().join(".dlor");
        [&self.0, &dlor].iter().all(|dir| {
            dir.symlink_metadata()
                .is_ok_and(|m| m.is_dir() && trusted(&m))
        }) && matches_asset(&self.0.join("run"), SHIM, 0o700)
            && matches_asset(&self.0.join("run.py"), PYTHON, 0o600)
            && matches_asset(&self.0.join("shared.py"), SHARED, 0o600)
            && matches_asset(&dlor.join("run"), RECIPES, 0o700)
            && interpreter_available()
    }

    pub fn before_apply(&self, expected: Option<&str>, value: &str) -> Result<(), String> {
        self.check(expected)?;
        if value == "~/.dlo/run %command%" {
            let raw = expected.filter(|_| self.installed()).ok_or(CONFLICT)?;
            serde_json::from_str::<serde_json::Value>(raw).map_err(|_| "Invalid settings")?;
        }
        Ok(())
    }

    pub fn check(&self, expected: Option<&str>) -> Result<(), String> {
        if self.settings()?.as_deref() != expected {
            return Err(STALE.into());
        }
        Ok(())
    }

    #[cfg(any(not(dev), test))]
    #[allow(dead_code)]
    fn provision(&self) -> Result<(), String> {
        self.settings()?; // respect backup recovery before creating a library
        let dir = self.lock()?;
        self.install(&dir)
    }

    fn lock(&self) -> Result<File, String> {
        use std::os::unix::fs::OpenOptionsExt;
        directory(&self.0)?;
        let dir = File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
            .open(&self.0)
            .map_err(error)?;
        if !trusted(&dir.metadata().map_err(error)?) {
            return Err("Check ownership and permissions on ~/.dlo.".into());
        }
        dir.try_lock()
            .map_err(|_| "Another launch options save is in progress.")?;
        Ok(dir)
    }

    fn install(&self, dir: &File) -> Result<(), String> {
        use std::process::Stdio;
        if self.installed() {
            return Ok(());
        }
        if !interpreter_available() {
            return Err("Install Bash and Python 3 before enabling the shared launchers.".into());
        }
        // Match the exact directory the parent locked. Isolated Python runs
        // only the embedded installer, with bundled files supplied as data.
        let meta = dir.metadata().map_err(error)?;
        let mut child = Command::new("/usr/bin/python3")
            .args(["-ISB", "-c", INSTALLER])
            .arg(self.home())
            .arg(meta.dev().to_string())
            .arg(meta.ino().to_string())
            .stdin(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(error)?;
        let assets = [PYTHON, SHARED, RECIPES, SHIM].map(|s| s.replace("\r\n", "\n"));
        let sent = serde_json::to_writer(child.stdin.take().unwrap(), &assets);
        let result = child.wait_with_output().map_err(error)?;
        if !result.status.success() {
            let message = String::from_utf8_lossy(&result.stderr);
            return Err(if message.trim().is_empty() {
                WARNING.into()
            } else {
                message.trim().into()
            });
        }
        sent.map_err(|e| e.to_string())?;
        if !self.installed() {
            return Err(CONFLICT.into());
        }
        Ok(())
    }

    fn runtime(&self, steam: &Path, state: &State) -> Result<(), String> {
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
            self.probe(&mut probe)?;
        }
        Ok(())
    }

    // Verify both mounts inside Steam without running a user command.
    fn probe(&self, probe: &mut Command) -> Result<(), String> {
        probe.args([
            "-IS",
            "-c",
            r#"
import os, sys
if not os.access('/bin/bash', os.X_OK):
    sys.exit(1)
for name, offset in (('.dlo', 1), ('.dlor', 3)):
    root = os.path.expanduser('~/' + name)
    p = os.stat(root)
    if (p.st_dev,p.st_ino) != (int(sys.argv[offset]),int(sys.argv[offset+1])):
        sys.exit(1)
    if not os.access(root + '/run', os.R_OK | os.X_OK):
        sys.exit(1)
if not all(os.access(os.path.expanduser('~/.dlo/' + f), os.R_OK) for f in ('run.py', 'shared.py')):
    sys.exit(1)
"#,
        ]);
        for dir in [&self.0, &self.home().join(".dlor")] {
            let meta = dir.metadata().map_err(error)?;
            probe
                .arg(meta.dev().to_string())
                .arg(meta.ino().to_string());
        }
        if !probe.output().is_ok_and(|result| result.status.success()) {
            return Err(ACCESS.into());
        }
        Ok(())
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
        if !managed && !self.installed() {
            // Never enable an implicit preset through an old/custom runner.
            // Managed saves provision and validate the bundle before writing.
            return Err(CONFLICT.into());
        }
        Ok(())
    }

    pub fn save(&self, change: &Change, steam: &Path, state: &State) -> Result<(), String> {
        self.write_settings(
            change.expected_settings.as_deref(),
            &change.settings,
            change.managed,
            |dir| {
                if change.managed {
                    self.install(dir)?;
                    self.runtime(steam, state)?;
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
            |_| Ok(()),
        )
    }

    fn write_settings(
        &self,
        expected: Option<&str>,
        settings: &str,
        managed: bool,
        prepare: impl FnOnce(&File) -> Result<(), String>,
    ) -> Result<(), String> {
        let next: serde_json::Value =
            serde_json::from_str(settings).map_err(|_| "Invalid settings")?;
        if !next["profiles"].is_object() || !next["launchOptions"].is_array() {
            return Err("Invalid launch options library.".into());
        }
        self.check(expected)?;
        let dir = self.lock()?;
        self.check(expected)?;
        self.ensure_opt_in(&next, expected, managed)?;
        prepare(&dir)?;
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
    fn snapshot_is_read_only_and_managed_edit_installs_the_packaged_runners() {
        let home = tempdir().unwrap();
        let library = Library(home.path().join(".dlo"));
        assert!(!library.snapshot().unwrap().ready);
        assert!(!library.0.exists());
        let next = change();
        library.save(&next, home.path(), &State::Closed).unwrap();
        assert_eq!(library.settings().unwrap(), Some(next.settings.clone()));
        assert!(library.snapshot().unwrap().ready);
        assert!(library.installed());
        assert_eq!(
            fs::read(library.0.join("run.py")).unwrap(),
            PYTHON.as_bytes()
        );
        assert_eq!(
            fs::read(library.0.join("shared.py")).unwrap(),
            SHARED.as_bytes()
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
    fn migrates_an_existing_decky_launcher_without_modifying_its_target() {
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
        fs::write(&run, script).unwrap();
        let ino = run.metadata().unwrap().ino();
        assert!(!library.installed());
        library
            .save(&change(), home.path(), &State::Closed)
            .unwrap();
        assert_ne!(run.metadata().unwrap().ino(), ino);
        assert_eq!(fs::read_to_string(&run).unwrap(), SHIM);
        assert_eq!(
            fs::read_to_string(home.path().join("run.py")).unwrap(),
            PYTHON
        );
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
        fs::write(&run, &shim).unwrap();
        next.expected_settings = Some(next.settings.clone());
        assert!(library.save(&next, home.path(), &State::Closed).is_err());
        assert!(
            library
                .before_apply(next.expected_settings.as_deref(), "~/.dlo/run %command%")
                .is_err()
        );
        next.settings=r#"{"profiles":{},"launchOptions":[{"id":"choice","valueId":"v","on":"-unsafe","requireExplicitSelection":true}]}"#.into();
        next.managed = false;
        assert_eq!(
            library
                .save(&next, home.path(), &State::Closed)
                .unwrap_err(),
            CONFLICT
        );
        assert_eq!(library.settings().unwrap(), next.expected_settings);
        next.settings=r#"{"profiles":{},"launchOptions":[{"id":"toggle","on":"-safe","requireExplicitSelection":true}]}"#.into();
        library.save(&next, home.path(), &State::Closed).unwrap();
        assert_eq!(fs::read_to_string(&script).unwrap(), "# legacy");
        assert_eq!(fs::read_to_string(&run).unwrap(), shim);
        fs::write(&script, PYTHON).unwrap();
        next.expected_settings = Some(next.settings);
        next.settings = catalog.settings;
        next.managed = true;
        library.save(&next, home.path(), &State::Closed).unwrap();
        assert_eq!(fs::read_to_string(run).unwrap(), SHIM);
        assert!(!library.0.join("desktop").exists());
    }

    // Exercise the real packaged plugin backend with only the Decky API
    // and VDF dependency stubbed. Neither is available to the game.
    fn plugin(home: &Path) {
        let root = home.join("Launch Options");
        fs::create_dir(&root).unwrap();
        for (name, data) in [
            ("main.py", include_str!("../../../../main.py")),
            ("runner_install.py", INSTALLER),
            ("run.py", PYTHON),
            ("shared.py", SHARED),
            ("dlo-run.sh", SHIM),
            ("dlor-run.sh", RECIPES),
        ] {
            fs::write(root.join(name), data).unwrap();
        }
        let result = Command::new("/usr/bin/python3")
            .current_dir(&root)
            .env_clear()
            .env("HOME", home)
            .args([
                "-ISB",
                "-c",
                r#"
import asyncio, os, sys, types
sys.path.insert(0, os.getcwd())
sys.modules['decky'] = types.SimpleNamespace(DECKY_USER_HOME=os.environ['HOME'],
    DECKY_PLUGIN_DIR=os.getcwd(), logger=types.SimpleNamespace(info=print))
sys.modules['py_modules'] = types.SimpleNamespace(vdf=None)
import main
async def exercise():
    plugin = main.Plugin()
    await plugin._main()
    assert await plugin.has_shell_script()
    await plugin._uninstall()
asyncio.run(exercise())
"#,
            ])
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn both_install_orders_reuse_every_asset_after_uninstall_and_reinstall() {
        use sha2::{Digest, Sha256};
        for desktop_first in [true, false] {
            let home = tempfile::Builder::new()
                .prefix("test home $ ")
                .tempdir()
                .unwrap();
            let root = home.path();
            let library = Library(root.join(".dlo"));
            if desktop_first {
                library.provision().unwrap();
            } else {
                plugin(root);
            }
            assert!(library.installed());
            let inodes = || {
                [".dlo/run", ".dlo/run.py", ".dlo/shared.py", ".dlor/run"]
                    .map(|name| root.join(name).metadata().unwrap().ino())
            };
            let original = inodes();

            // Populate an integrity-checked pin without network or a checkout.
            let pin = "f".repeat(40);
            let digest = |text: &str| {
                Sha256::digest(text)
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>()
            };
            let key = digest(&format!(
                "Wurielle/decky-launch-options-recipes\n{pin}\nexample\ntool\n"
            ));
            let entry = root.join(".dlor/cache/commands").join(key);
            fs::create_dir_all(&entry).unwrap();
            let script = "printf '%s' \"$1\" > \"$HOME/helper-ran\"\n";
            fs::write(entry.join("command.sh"), script).unwrap();
            fs::write(entry.join("sha256"), digest(script)).unwrap();
            let mut next = change();
            next.settings = serde_json::json!({
                "profiles":{"7":{"state":{"a":true},"originalLaunchOptions":"-old"}},
                "launchOptions":[
                    {"id":"a","on":format!("~/.dlor/run example tool {pin} -- %command% -new")},
                    {"id":"b","off":"-unsafe","requireExplicitSelection":true},
                    {"id":"c","valueId":"group","on":"-unsafe","requireExplicitSelection":true}
                ]
            })
            .to_string();
            library.save(&next, root, &State::Closed).unwrap();
            plugin(root);
            library.provision().unwrap();
            plugin(root);
            assert_eq!(inodes(), original);
            assert_eq!(library.settings().unwrap(), Some(next.settings));
            assert_eq!(library.history(7, History::List).unwrap().len(), 1);
            // Block network even if cache selection regresses.
            let curl = root.join("curl");
            fs::write(
                &curl,
                "#!/bin/bash\ntouch \"$HOME/unexpected-network\"; exit 1",
            )
            .unwrap();
            fs::set_permissions(curl, fs::Permissions::from_mode(0o700)).unwrap();
            let output = Command::new(root.join(".dlo/run"))
                .env_clear()
                .env("HOME", root)
                .env("PATH", format!("{}:/usr/bin", root.display()))
                .env("SteamAppId", "7")
                .env("STEAM_COMPAT_INSTALL_PATH", "fake game path")
                .current_dir(root)
                .args(["/usr/bin/echo", "game"])
                .output()
                .unwrap();
            assert!(output.status.success());
            let stdout = String::from_utf8_lossy(&output.stdout);
            assert!(
                stdout.contains("Using verified cached command")
                    && stdout.contains("game -old -new")
                    && !stdout.contains("-unsafe"),
                "{stdout}"
            );
            assert_eq!(
                fs::read_to_string(root.join("helper-ran")).unwrap(),
                "fake game path"
            );
            assert!(!root.join("unexpected-network").exists());
            assert!(root.join(".dlo/debug.log").is_file());
            assert!(
                root.join(".dlor/logs/run")
                    .read_dir()
                    .unwrap()
                    .next()
                    .is_some()
            );
        }
    }

    #[test]
    fn provisioning_preserves_newer_runners_and_rejects_redirects_and_busy_libraries() {
        for name in [".dlo/run", ".dlo/run.py", ".dlo/shared.py", ".dlor/run"] {
            let home = tempdir().unwrap();
            let root = home.path();
            let library = Library(root.join(".dlo"));
            let path = root.join(name);
            directory(path.parent().unwrap()).unwrap();
            fs::write(&path, "custom or newer").unwrap();
            assert!(library.provision().is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), "custom or newer");
            assert!(!library.installed());
            fs::remove_file(&path).unwrap();
            symlink(root.join("other"), &path).unwrap();
            assert!(library.provision().is_err());
            assert!(!root.join("other").exists());
            assert!(path.is_symlink());
            fs::remove_file(&path).unwrap();
            let lock = library.lock().unwrap();
            assert!(library.provision().is_err());
            drop(lock);
            library.provision().unwrap();
            assert!(library.installed());
        }
    }

    #[test]
    fn flatpak_runtime_must_see_the_same_home_and_python() {
        let home = tempdir().unwrap();
        let library = Library(home.path().join(".dlo"));
        directory(&library.0).unwrap();
        library.provision().unwrap();
        let hidden = tempdir().unwrap();
        directory(&hidden.path().join(".dlo")).unwrap();
        let probe = |root: &Path| library.probe(Command::new("/usr/bin/python3").env("HOME", root));
        probe(home.path()).unwrap();
        assert_eq!(probe(hidden.path()).unwrap_err(), ACCESS);
        assert_eq!(
            library
                .probe(&mut Command::new(home.path().join("missing-python")))
                .unwrap_err(),
            ACCESS
        );
    }
}
