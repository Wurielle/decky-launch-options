#[cfg(all(windows, target_arch = "x86_64"))]
use crate::steam_ipc::with_steam_ipc;
use crate::{
    offline::{self, LocalConfig},
    platform::{self, State},
    shortcuts, vdf,
};

use serde::Serialize;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledGame {
    pub app_id: u32,
    pub name: String,
    pub install_dir: String,
    pub library_path: String,
    pub size_on_disk: u64,
    pub last_played: u64,
    pub launch_options: String,
    pub is_redist: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shortcut_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_only_reason: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySnapshot {
    pub steam_path: String,
    pub active_user: u32,
    pub ipc_connected: bool,
    pub ipc_status: String,
    pub games: Vec<InstalledGame>,
    pub can_write: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shortcut_warning: Option<String>,
    #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
    pub uses_runner: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveResult {
    pub app_id: u32,
    pub saved_value: String,
    pub message: String,
}

fn library_folders(root: &Path) -> Vec<PathBuf> {
    let mut libraries = vec![root.to_owned()];
    for path in ["steamapps/libraryfolders.vdf", "config/libraryfolders.vdf"] {
        let Ok(content) = fs::read_to_string(root.join(path)) else {
            continue;
        };
        let Ok(doc) = vdf::parse(&content) else {
            continue;
        };
        let Ok(folders) = doc.section("libraryfolders") else {
            continue;
        };
        for entry in &folders.entries {
            if entry.key.parse::<u32>().is_err() {
                continue;
            }
            let Some(path) = entry.text().or_else(|| entry.object().ok()?.text("path")) else {
                continue;
            };
            let path = PathBuf::from(path);
            if path.is_absolute() && path.join("steamapps").is_dir() && !libraries.contains(&path) {
                libraries.push(path);
            }
        }
        break;
    }
    libraries
}

fn manifest(lib: &Path, app_id: u32) -> Option<InstalledGame> {
    if app_id == 0 || app_id >= 0x80000000 {
        return None;
    }
    let path = lib
        .join("steamapps")
        .join(format!("appmanifest_{app_id}.acf"));
    let doc = vdf::parse(&fs::read_to_string(path).ok()?).ok()?;
    let state = doc.section("AppState").ok()?;
    if state.text("appid")?.parse::<u32>().ok()? != app_id {
        return None;
    }
    let name = state
        .text("name")
        .map(str::to_owned)
        .unwrap_or_else(|| format!("App {app_id}"));
    let is_redist = app_id == 228980 || name.to_ascii_lowercase().contains("redistributables");
    Some(InstalledGame {
        app_id,
        name,
        is_redist,
        install_dir: state.text("installdir").unwrap_or_default().into(),
        library_path: lib.to_string_lossy().into_owned(),
        size_on_disk: state
            .text("SizeOnDisk")
            .and_then(|s| s.parse().ok())
            .unwrap_or_default(),
        last_played: state
            .text("LastPlayed")
            .and_then(|s| s.parse().ok())
            .unwrap_or_default(),
        launch_options: String::new(),
        shortcut_id: None,
        read_only_reason: None,
    })
}

fn games(root: &Path) -> Result<Vec<InstalledGame>, String> {
    let mut installed = BTreeMap::new();
    for lib in library_folders(root) {
        let entries = match fs::read_dir(lib.join("steamapps")) {
            Ok(entries) => entries,
            Err(e) if lib == root => return Err(format!("Cannot read the app library: {e}")),
            Err(_) => continue,
        };
        for file in entries.flatten() {
            let name = file.file_name();
            if let Some(id) = name
                .to_string_lossy()
                .strip_prefix("appmanifest_")
                .and_then(|s| s.strip_suffix(".acf"))
                .and_then(|s| s.parse().ok())
                && let Some(game) = manifest(&lib, id)
            {
                installed.entry(id).or_insert(game);
            }
        }
    }
    Ok(installed.into_values().collect())
}

pub(crate) const CHANGED: &str = "The active account changed. Refresh the library and try again.";
const EXIT_STEAM: &str = "Exit the store client fully and refresh to enable saving.";
pub(crate) const STALE: &str = "Launch options changed. Refresh before saving.";

pub struct Steam<F = fn() -> Result<State, String>> {
    root: PathBuf,
    inspect: F,
}

impl Steam {
    pub fn discover() -> Result<Self, String> {
        Ok(Self {
            root: platform::steam_path()?,
            inspect: platform::state,
        })
    }
}

impl<F: Fn() -> Result<State, String>> Steam<F> {
    pub fn snapshot(&self) -> Result<LibrarySnapshot, String> {
        let mut snapshot = LibrarySnapshot {
            steam_path: self.root.to_string_lossy().into_owned(),
            active_user: 0,
            ipc_connected: false,
            ipc_status: String::new(),
            can_write: false,
            shortcut_warning: None,
            #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
            uses_runner: true,
            games: games(&self.root)?,
        };
        if let Err(message) = self.populate(&mut snapshot) {
            snapshot.ipc_status = format!("Read only. {message}");
        }
        // A library without a known account still lists installed
        // games, but cannot load an account's settings.
        #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
        {
            snapshot.uses_runner = snapshot.active_user != 0;
        }
        // Use the file for discovery. A live editor additionally requires
        // a matching shortcut from this client's own app details API.
        let user = snapshot.active_user;
        if user != 0 {
            match shortcuts::File::read(&self.root, user) {
                Ok(Some(file)) => {
                    let offline =
                        !snapshot.ipc_connected && matches!((self.inspect)(), Ok(State::Closed));
                    let reason = if offline {
                        file.check_writable().err()
                    } else {
                        Some(shortcuts::LIVE.to_owned())
                    };
                    let mut live = if snapshot.ipc_connected && !file.entries.is_empty() {
                        self.live_shortcuts(user).ok().map(|(pid, mut client)| {
                            (pid, client.details(&file.entries, None).into_iter())
                        })
                    } else {
                        None
                    };
                    for mut entry in file.entries {
                        let mut id = entry.identity(&self.root, user);
                        let mut read_only_reason = reason.clone();
                        if let Some((pid, values)) = &mut live {
                            match values.next() {
                                Some(Ok(value)) => {
                                    entry.options = value;
                                    id = format!("live:{pid}:{id}");
                                    read_only_reason = None;
                                }
                                Some(Err(error)) => read_only_reason = Some(error),
                                None => {}
                            }
                        }
                        snapshot.games.push(InstalledGame {
                            app_id: entry.app_id,
                            shortcut_id: Some(id),
                            read_only_reason,
                            name: entry.name,
                            last_played: entry.last_played,
                            launch_options: entry.options,
                            install_dir: String::new(),
                            library_path: String::new(),
                            size_on_disk: 0,
                            is_redist: false,
                        });
                    }
                }
                Ok(None) => {}
                Err(error) => snapshot.shortcut_warning = Some(error),
            }
        }
        snapshot
            .games
            .sort_by_cached_key(|g| (g.is_redist, g.name.to_lowercase()));
        Ok(snapshot)
    }

    fn populate(&self, snapshot: &mut LibrarySnapshot) -> Result<(), String> {
        let reason = match (self.inspect)() {
            #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
            Ok(State::Linux(session)) => {
                let apps = snapshot.games.iter().map(|g| g.app_id).collect::<Vec<_>>();
                match session.read(&self.root, &apps, None) {
                    Ok((user, options)) => {
                        snapshot.active_user = user;
                        for (game, value) in snapshot.games.iter_mut().zip(options) {
                            game.launch_options = value;
                        }
                        snapshot.ipc_connected = true;
                        snapshot.can_write = true;
                        snapshot.ipc_status = "Connected. Changes apply immediately.".into();
                        return Ok(());
                    }
                    Err(e) => Some(format!("Client IPC unavailable. {e} {EXIT_STEAM}")),
                }
            }
            #[cfg(all(windows, target_arch = "x86_64"))]
            Ok(State::Live { pid, user }) => {
                snapshot.active_user = user;
                match with_steam_ipc(pid, user, |client| {
                    for game in &mut snapshot.games {
                        game.launch_options = client.get_launch_options(game.app_id)?;
                    }
                    Ok(())
                }) {
                    Ok(()) => {
                        snapshot.ipc_connected = true;
                        snapshot.can_write = true;
                        snapshot.ipc_status = "Connected. Changes apply immediately.".into();
                        return Ok(());
                    }
                    Err(e) => Some(format!("Client IPC unavailable. {e} {EXIT_STEAM}")),
                }
            }
            Ok(State::Running) => Some(format!("The store client is running. {EXIT_STEAM}")),
            Err(e) => Some(format!("{e} {EXIT_STEAM}")),
            Ok(State::Closed) => None,
        };
        if snapshot.active_user == 0 {
            snapshot.active_user = offline::account(&self.root)?;
        }
        let config = LocalConfig::read(&self.root, snapshot.active_user)
            .map_err(|e| format!("{e} Sign in, exit the store client fully and refresh."))?;
        for game in &mut snapshot.games {
            game.launch_options = config
                .options(game.app_id)
                .map_err(|e| format!("{e} Repair localconfig.vdf and refresh."))?
                .into();
        }
        if let Some(message) = reason {
            return Err(message);
        }
        config
            .check_writable()
            .map_err(|e| format!("{e} Check file permissions and refresh."))?;
        snapshot.can_write = true;
        snapshot.ipc_status =
            "The store client is closed. Changes will apply the next time it starts.".into();
        Ok(())
    }

    pub(crate) fn validate_app(&self, app: u32) -> Result<(PathBuf, InstalledGame), String> {
        // Match the first valid manifest, just as the library snapshot does.
        library_folders(&self.root)
            .into_iter()
            .find_map(|lib| manifest(&lib, app).map(|game| (lib, game)))
            .ok_or_else(|| "Game is no longer installed. Refresh the library.".into())
    }

    pub(crate) fn app_folder(&self, app: u32) -> Result<PathBuf, String> {
        let (library, game) = self.validate_app(app)?;
        let name = game.install_dir;
        // Steam supplies a directory name, never a path or a drive prefix.
        if name.trim().is_empty()
            || matches!(name.as_str(), "." | "..")
            || name.contains(['/', '\\', ':'])
        {
            return Err("Invalid app folder in the installation manifest.".into());
        }
        let resolve = |path: &Path| {
            path.canonicalize()
                .map_err(|e| format!("Cannot locate app folder: {e}"))
        };
        let library = resolve(&library)?;
        let common = resolve(&library.join("steamapps").join("common"))?;
        // Check the resolved paths so symlinks and junctions cannot redirect
        // the file manager outside the selected library.
        if !common.starts_with(&library) || common == library {
            return Err("Invalid library folder.".into());
        }
        let folder = resolve(&common.join(name))?;
        if folder.parent() != Some(&common) || !folder.is_dir() {
            return Err("Invalid app folder. Check the installation in the store client.".into());
        }
        Ok(folder)
    }

    fn validate_user(&self, user: u32) -> Result<(), String> {
        if user == 0 || offline::account(&self.root)? != user {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    fn shortcut_account(&self, user: u32, write: bool) -> Result<(), String> {
        if user == 0 {
            return Err(CHANGED.into());
        }
        match (self.inspect)()? {
            State::Closed => self.validate_user(user),
            _ if write => Err(shortcuts::LIVE.into()),
            #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
            State::Linux(session) => session.read(&self.root, &[], Some(user)).map(|_| ()),
            #[cfg(all(windows, target_arch = "x86_64"))]
            State::Live { user: active, .. } => {
                if user == active {
                    Ok(())
                } else {
                    Err(CHANGED.into())
                }
            }
            State::Running => self.validate_user(user),
        }
    }

    fn shortcuts(&self, user: u32, write: bool) -> Result<shortcuts::File, String> {
        self.shortcut_account(user, write)?;
        let file = shortcuts::File::read(&self.root, user)?
            .ok_or("Shortcut not found. Refresh the library.")?;
        if write {
            file.check_writable()?;
        }
        Ok(file)
    }

    fn live_shortcuts(&self, user: u32) -> Result<(u32, shortcuts::live::Client), String> {
        #[cfg(all(target_arch = "x86_64", any(windows, target_os = "linux")))]
        {
            let pid = match (self.inspect)()? {
                #[cfg(target_os = "linux")]
                State::Linux(session) => {
                    session.read(&self.root, &[], Some(user))?;
                    session.host_pid()
                }
                #[cfg(windows)]
                State::Live { pid, user: active } if active == user => {
                    with_steam_ipc(pid, user, |_| Ok(()))?;
                    pid
                }
                _ => return Err(shortcuts::LIVE.into()),
            };
            let client =
                shortcuts::live::Client::connect(&self.root, pid, user).ok_or(shortcuts::LIVE)?;
            Ok((pid, client))
        }
        #[cfg(not(all(target_arch = "x86_64", any(windows, target_os = "linux"))))]
        {
            let _ = user;
            Err(shortcuts::LIVE.into())
        }
    }

    // A live edit must never downgrade to a file edit when the session
    // disappears. Plain offline tokens likewise cannot initiate live writes.
    fn shortcut_value(
        &self,
        app: u32,
        user: u32,
        id: &str,
        change: Option<(&str, &str)>,
        write: bool,
    ) -> Result<String, String> {
        if let Some(token) = id.strip_prefix("live:") {
            let (pid, mut client) = self.live_shortcuts(user)?;
            let identity = token
                .strip_prefix(&format!("{pid}:"))
                .ok_or(shortcuts::CHANGED)?;
            let file = shortcuts::File::read(&self.root, user)?.ok_or(shortcuts::CHANGED)?;
            let entry = file.find(&self.root, user, app, identity)?;
            return client
                .details(std::slice::from_ref(entry), change)
                .pop()
                .ok_or(shortcuts::LIVE)?;
        }
        let file = self.shortcuts(user, write)?;
        let entry = file.find(&self.root, user, app, id)?;
        if let Some((expected, value)) = change {
            if entry.options != expected {
                return Err(STALE.into());
            }
            if value != expected {
                file.save(entry, value, || self.shortcut_account(user, true))?;
            }
            return Ok(value.to_owned());
        }
        Ok(entry.options.clone())
    }

    pub fn target_options(&self, app: u32, user: u32, id: Option<&str>) -> Result<String, String> {
        match id {
            Some(id) => self.shortcut_value(app, user, id, None, false),
            None => self.options(app, user),
        }
    }

    #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
    pub fn validate_runner_user(&self, user: u32, write: bool) -> Result<(), String> {
        match (self.inspect)() {
            Ok(State::Closed) => self.validate_user(user),
            // Match populate's read-only fallback for unverified sessions.
            Err(_) | Ok(State::Running) if !write => self.validate_user(user),
            Err(message) => Err(message),
            Ok(State::Running) => Err(EXIT_STEAM.into()),
            #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
            Ok(State::Linux(session)) => session.read(&self.root, &[], Some(user)).map(|_| ()),
            #[cfg(windows)]
            Ok(State::Live { user: active, .. }) if active != user || user == 0 => {
                Err(CHANGED.into())
            }
            #[cfg(windows)]
            Ok(State::Live { pid, .. }) if write => with_steam_ipc(pid, user, |_| Ok(())),
            #[cfg(windows)]
            Ok(State::Live { .. }) => Ok(()),
        }
    }

    #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
    pub fn validate_history(
        &self,
        app: u32,
        user: u32,
        id: Option<&str>,
        write: bool,
    ) -> Result<(), String> {
        self.validate_runner_user(user, write)?;
        if let Some(id) = id {
            self.shortcut_value(app, user, id, None, write)?;
        } else {
            self.options(app, user)?;
        }
        Ok(())
    }

    fn shortcut_file_id<'a>(&self, app: u32, user: u32, id: &'a str) -> Result<&'a str, String> {
        if id.starts_with("live:") {
            self.target_options(app, user, Some(id))?;
            return id
                .rsplit_once(':')
                .map(|(_, token)| token)
                .ok_or_else(|| shortcuts::CHANGED.into());
        }
        Ok(id)
    }

    pub fn launch_id(&self, app: u32, user: Option<u32>, id: Option<&str>) -> Result<u64, String> {
        if let Some(id) = id {
            let user = user.ok_or(CHANGED)?;
            let id = self.shortcut_file_id(app, user, id)?;
            self.shortcuts(user, false)?
                .find(&self.root, user, app, id)?;
            // Steam shortcut GameID: mod ID in the high word, type 2 in bits 24..31.
            Ok((u64::from(app) << 32) | 0x02000000)
        } else {
            self.validate_app(app)?;
            // Managed Run may have waited for Apply. Recheck the account
            // before handing off to Steam, without a read-only fallback.
            #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
            if let Some(user) = user {
                self.validate_runner_user(user, true)?;
            }
            Ok(app.into())
        }
    }

    pub fn target_folder(
        &self,
        app: u32,
        user: Option<u32>,
        id: Option<&str>,
    ) -> Result<PathBuf, String> {
        if let Some(id) = id {
            let user = user.ok_or(CHANGED)?;
            let id = self.shortcut_file_id(app, user, id)?;
            self.shortcuts(user, false)?
                .find(&self.root, user, app, id)?
                .folder()
        } else {
            self.app_folder(app)
        }
    }

    pub fn options(&self, app: u32, user: u32) -> Result<String, String> {
        self.game_options(app, user, false)
    }

    pub fn game_options(
        &self,
        app: u32,
        user: u32,
        require_authoritative: bool,
    ) -> Result<String, String> {
        self.validate_app(app)?;
        #[cfg(all(windows, target_arch = "x86_64"))]
        {
            self.windows_options(app, user, require_authoritative, |pid| {
                with_steam_ipc(pid, user, |client| client.get_launch_options(app))
            })
        }
        #[cfg(not(all(windows, target_arch = "x86_64")))]
        {
            let _ = require_authoritative;
            #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
            if let Ok(State::Linux(session)) = (self.inspect)() {
                let (_, mut values) = session.read(&self.root, &[app], Some(user))?;
                return Ok(values.remove(0));
            }
            self.validate_user(user)?;
            Ok(LocalConfig::read(&self.root, user)?.options(app)?.into())
        }
    }

    #[cfg(all(windows, target_arch = "x86_64"))]
    fn windows_options(
        &self,
        app: u32,
        user: u32,
        require_authoritative: bool,
        read_live: impl FnOnce(u32) -> Result<String, String>,
    ) -> Result<String, String> {
        // A writable library scan does not guarantee the editor's later
        // per-game IPC read succeeded. Only browsing may fall back to disk.
        match (self.inspect)() {
            Ok(State::Live { pid, user: active }) => {
                if user == 0 || user != active {
                    return Err(CHANGED.into());
                }
                match read_live(pid) {
                    Ok(value) => return Ok(value),
                    Err(e) if require_authoritative => {
                        return Err(format!("Client IPC unavailable. {e} {EXIT_STEAM}"));
                    }
                    Err(_) => {}
                }
            }
            Ok(State::Running) if require_authoritative => return Err(EXIT_STEAM.into()),
            Err(e) if require_authoritative => return Err(format!("{e} {EXIT_STEAM}")),
            _ => self.validate_user(user)?,
        }
        let config = LocalConfig::read(&self.root, user)?;
        let value = config.options(app)?;
        if require_authoritative {
            config
                .check_writable()
                .map_err(|e| format!("{e} Check file permissions and refresh."))?;
            if !matches!((self.inspect)(), Ok(State::Closed)) {
                return Err(EXIT_STEAM.into());
            }
            self.validate_user(user)?;
        }
        Ok(value.into())
    }

    #[cfg(target_os = "linux")]
    pub fn save_runner_catalog(
        &self,
        library: &crate::runner::Library,
        change: &crate::runner::CatalogChange,
    ) -> Result<(), String> {
        self.validate_runner_user(change.active_user, true)?;
        library.save_catalog(change, || {
            self.validate_runner_user(change.active_user, true)
        })
    }

    #[cfg(target_os = "linux")]
    pub fn save_runner_settings(
        &self,
        library: &crate::runner::Library,
        change: &crate::runner::Change,
    ) -> Result<(), String> {
        let state = (self.inspect)()?;
        if matches!(state, State::Running) {
            return Err(EXIT_STEAM.into());
        }
        // Same-value saves validate the account and field in the real Steam
        // session without issuing a setter, including for already managed apps.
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
        library.save_verified(change, &self.root, &state, verify)
    }

    #[cfg(test)]
    pub fn save(
        &self,
        app: u32,
        user: u32,
        value: &str,
        expected: &str,
    ) -> Result<SaveResult, String> {
        self.save_target(app, user, value, expected, None)
    }

    pub fn save_target(
        &self,
        app: u32,
        user: u32,
        value: &str,
        expected: &str,
        shortcut_id: Option<&str>,
    ) -> Result<SaveResult, String> {
        static SAVES: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = SAVES
            .lock()
            .map_err(|_| "Restart Launch Options before saving.")?;
        if value.contains('\0') {
            return Err("Launch options contain a NUL character.".into());
        }
        let (saved_value, target) = if let Some(id) = shortcut_id {
            let saved = self.shortcut_value(app, user, id, Some((expected, value)), true)?;
            let target = if id.starts_with("live:") {
                "in the store client"
            } else {
                "for the next client session"
            };
            (saved, target)
        } else {
            self.validate_app(app)?;
            match (self.inspect)()? {
                #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
                State::Linux(session) => (
                    session.save(&self.root, app, user, expected, value)?,
                    "in the store client",
                ),
                #[cfg(all(windows, target_arch = "x86_64"))]
                State::Live { pid, user: active } => {
                    if active != user {
                        return Err(CHANGED.into());
                    }
                    let saved = with_steam_ipc(pid, user, |client| {
                        let current = client.get_launch_options(app)?;
                        if current != expected {
                            return Err(STALE.into());
                        }
                        if current == value {
                            return Ok(current);
                        }
                        client.set_launch_options(app, value)
                    })?;
                    (saved, "in the store client")
                }
                State::Running => return Err(EXIT_STEAM.into()),
                State::Closed => {
                    self.validate_user(user)?;
                    let config = LocalConfig::read(&self.root, user)?;
                    if config.options(app)? != expected {
                        return Err(STALE.into());
                    }
                    let saved = if value == expected {
                        value.to_owned()
                    } else {
                        config.save(app, value, || {
                            self.validate_app(app)?;
                            self.validate_user(user)?;
                            if !matches!((self.inspect)()?, State::Closed) {
                                return Err(EXIT_STEAM.into());
                            }
                            Ok(())
                        })?
                    };
                    (saved, "for the next client session")
                }
            }
        };
        let action = if saved_value.is_empty() {
            "Cleared"
        } else {
            "Saved"
        };
        Ok(SaveResult {
            app_id: app,
            saved_value,
            message: format!("{action} launch options {target}."),
        })
    }
}

#[cfg(test)]
#[path = "steam_library/tests.rs"]
mod tests;
