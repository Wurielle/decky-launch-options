//! The journal is the commit point for one catalog and one account. All
//! cooperating writers (including Decky) serialize on the library root.
use super::{Backup, History, filesystem as os};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs::{self, File};
use std::io::{self, Write};
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;
use time::format_description::well_known::Rfc3339;

const STALE: &str = "The launch options library changed. Refresh before editing.";
const INVALID: &str = "Invalid launch options library.";
const PENDING: &str = ".settings-pending.json";
const SETTINGS: &str = "settings.json";

pub(super) fn error(e: io::Error) -> String {
    format!("Cannot access the launch options library. {e}")
}

#[derive(Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Store {
    Steam,
    #[cfg(test)]
    Other,
}

impl Store {
    fn key(self) -> &'static str {
        match self {
            Self::Steam => "steam",
            #[cfg(test)]
            Self::Other => "other",
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Pending {
    store: Store,
    account_id: NonZeroU32,
    global: Value,
    account: Value,
}

// serde_json::Value normally discards duplicate keys. Like the launcher,
// reject them at every depth so a migration cannot discard a profile or
// give an ambiguous journal a different meaning on the two clients.
fn decode(raw: &str) -> Result<Value, String> {
    use serde::de::{DeserializeSeed, Error, MapAccess, SeqAccess, Visitor};
    struct Unique;
    impl<'de> DeserializeSeed<'de> for Unique {
        type Value = Value;
        fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> Result<Value, D::Error> {
            d.deserialize_any(self)
        }
    }
    impl<'de> Visitor<'de> for Unique {
        type Value = Value;
        fn expecting(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
            out.write_str("JSON with unique object keys")
        }
        fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Value, M::Error> {
            let mut object = serde_json::Map::new();
            while let Some(key) = map.next_key::<String>()? {
                if object.contains_key(&key) {
                    return Err(M::Error::custom("Duplicate settings key."));
                }
                object.insert(key, map.next_value_seed(Unique)?);
            }
            Ok(Value::Object(object))
        }
        fn visit_seq<S: SeqAccess<'de>>(self, mut seq: S) -> Result<Value, S::Error> {
            let mut items = vec![];
            while let Some(item) = seq.next_element_seed(Unique)? {
                items.push(item);
            }
            Ok(Value::Array(items))
        }
        fn visit_unit<E>(self) -> Result<Value, E> {
            Ok(Value::Null)
        }
        fn visit_bool<E>(self, v: bool) -> Result<Value, E> {
            Ok(v.into())
        }
        fn visit_i64<E>(self, v: i64) -> Result<Value, E> {
            Ok(v.into())
        }
        fn visit_u64<E>(self, v: u64) -> Result<Value, E> {
            Ok(v.into())
        }
        fn visit_f64<E>(self, v: f64) -> Result<Value, E> {
            Ok(v.into())
        }
        fn visit_str<E>(self, v: &str) -> Result<Value, E> {
            Ok(v.into())
        }
    }
    let mut decoder = serde_json::Deserializer::from_str(raw);
    let value = Unique.deserialize(&mut decoder).map_err(|_| INVALID)?;
    decoder.end().map_err(|_| INVALID)?;
    Ok(value)
}

pub(super) fn has_hidden_options(value: &Value) -> bool {
    value["hiddenLaunchOptions"]
        .as_array()
        .is_some_and(|keys| !keys.is_empty())
}

fn catalog(value: &Value) -> bool {
    if let Some(keys) = value.get("hiddenLaunchOptions")
        && !keys
            .as_array()
            .is_some_and(|items| items.iter().all(Value::is_string))
    {
        return false;
    }
    [
        "launchOptions",
        "environmentVariableMerges",
        "envVariableMerges",
    ]
    .iter()
    .all(|key| {
        value.get(*key).is_none_or(|entries| {
            entries
                .as_array()
                .is_some_and(|items| items.iter().all(Value::is_object))
        })
    })
}

fn profiles(value: &Value) -> bool {
    value["profiles"].as_object().is_some_and(|profiles| {
        profiles.values().all(|profile| {
            profile.is_object()
                && profile.get("state").is_none_or(|state| {
                    state
                        .as_object()
                        .is_some_and(|choices| choices.values().all(Value::is_boolean))
                })
                && ["originalLaunchOptions", "overrideCommand"]
                    .iter()
                    .all(|key| profile.get(*key).is_none_or(Value::is_string))
                && ["overrideCommandEnabled", "disableAutoManageLaunchOptions"]
                    .iter()
                    .all(|key| profile.get(*key).is_none_or(Value::is_boolean))
        })
    })
}

fn global(value: &Value) -> bool {
    value["_dloVersion"].as_u64() == Some(2)
        && value.get("profiles").is_none()
        && value.get("launchOptions").is_some()
        && catalog(value)
}

fn scoped(value: &Value) -> bool {
    profiles(value) && value.as_object().unwrap().len() == 1
}

// Older Decky files can omit profiles and definitions. Compare the original
// shape with expectedSettings until the frontend saves a complete library.
fn legacy_settings(value: &Value) -> bool {
    value.is_object()
        && value.get("_dloVersion").is_none()
        && catalog(value)
        && (value.get("profiles").is_none() || profiles(value))
}

fn snapshot(raw: &str) -> Result<Value, String> {
    let value = decode(raw)?;
    if !legacy_settings(&value) {
        return Err(INVALID.into());
    }
    Ok(value)
}

pub(super) fn validate_settings(raw: &str) -> Result<Value, String> {
    let value = snapshot(raw)?;
    if value.get("launchOptions").is_none() || value.get("profiles").is_none() {
        return Err(INVALID.into());
    }
    Ok(value)
}

// A history-only migration must leave a partial legacy snapshot usable as
// expectedSettings. These are the only fields the split format requires.
fn complete(mut settings: Value) -> Value {
    let map = settings.as_object_mut().unwrap();
    map.entry("profiles").or_insert_with(|| json!({}));
    map.entry("launchOptions").or_insert_with(|| json!([]));
    settings
}

fn split(mut settings: Value) -> (Value, Value) {
    let profiles = settings
        .as_object_mut()
        .unwrap()
        .remove("profiles")
        .unwrap_or_else(|| json!({}));
    settings["_dloVersion"] = 2.into();
    (settings, json!({"profiles":profiles}))
}

// Hold all parent handles while accessing children. In particular Windows
// prohibits junction swaps and directory removal while these handles live.
struct Folder {
    path: PathBuf,
    _guards: Vec<File>,
}

impl Folder {
    fn open(base: &Path, parts: &[&str], create: bool) -> Result<Option<Self>, String> {
        let mut path = base.to_owned();
        let mut guards = vec![];
        for part in parts {
            path.push(part);
            let Some(dir) = os::directory(&path, create)? else {
                return Ok(None);
            };
            guards.push(dir);
        }
        Ok(Some(Self {
            path,
            _guards: guards,
        }))
    }

    fn account(&self, store: Store, id: NonZeroU32, create: bool) -> Result<Option<Self>, String> {
        Self::open(
            &self.path,
            &["stores", store.key(), &id.to_string()],
            create,
        )
    }

    #[cfg(target_os = "linux")]
    fn dir(&self) -> &File {
        self._guards.last().unwrap()
    }

    fn sync(&self) -> Result<(), String> {
        #[cfg(target_os = "linux")]
        self.dir().sync_all().map_err(error)?;
        Ok(())
    }

    fn read(&self, name: &str) -> Result<Option<String>, String> {
        Ok(os::read_or_delete(&self.path.join(name), false)?.map(|(_, text)| text))
    }

    fn stage(&self, text: &str) -> Result<NamedTempFile, String> {
        let mut tmp = NamedTempFile::new_in(&self.path).map_err(error)?;
        tmp.write_all(text.as_bytes()).map_err(error)?;
        tmp.as_file().sync_all().map_err(error)?;
        Ok(tmp)
    }

    fn create(&self, name: &str, tmp: NamedTempFile) -> Result<(), String> {
        tmp.persist_noclobber(self.path.join(name))
            .map_err(|e| error(e.error))?;
        self.sync()
    }

    fn project(&self, value: &Value) -> Result<(), String> {
        let text = value.to_string();
        let path = self.path.join(SETTINGS);
        let Some((previous, existing)) = os::read_or_delete(&path, false)? else {
            return self.create(SETTINGS, self.stage(&text)?);
        };
        if existing == text {
            return Ok(());
        }
        let tmp = self.stage(&text)?;
        #[cfg(target_os = "linux")]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = previous.metadata().map_err(error)?.permissions().mode() & 0o777;
            tmp.as_file()
                .set_permissions(fs::Permissions::from_mode(mode))
                .map_err(error)?;
            tmp.as_file().sync_all().map_err(error)?;
        }
        drop(previous);
        tmp.persist(path).map_err(|e| error(e.error))?;
        self.sync()
    }

    fn pending(&self) -> Result<Option<Pending>, String> {
        let Some(text) = self.read(PENDING)? else {
            return Ok(None);
        };
        let record: Pending = serde_json::from_value(decode(&text)?).map_err(|_| INVALID)?;
        if !global(&record.global) || !scoped(&record.account) {
            return Err(INVALID.into());
        }
        Ok(Some(record))
    }

    #[cfg(target_os = "linux")]
    fn unscoped(&self, store: Store) -> Result<bool, String> {
        Ok(store == Store::Steam
            && self.read(SETTINGS)?.as_deref().map(raw_is_v2).transpose()? != Some(true))
    }

    // Listing, preflight and projection must agree on the source. An empty
    // destination is safe to replace and must not hide a legacy history.
    fn use_legacy_history(&self, folder: &Folder) -> Result<bool, String> {
        let source = self.path.join("backups");
        let target = folder.path.join("backups");
        let destination = os::directory(&target, false)?;
        let Some(_source) = os::directory(&source, false)? else {
            return Ok(false);
        };
        if destination.is_some() {
            let empty = |path: &Path| -> Result<bool, String> {
                Ok(fs::read_dir(path)
                    .map_err(error)?
                    .next()
                    .transpose()
                    .map_err(error)?
                    .is_none())
            };
            if empty(&source)? {
                return Ok(false);
            }
            if !empty(&target)? {
                return Err("Both legacy and account backup folders contain data. Check the folders before saving.".into());
            }
        }
        Ok(true)
    }

    fn transfer_history(&self, folder: &Folder, publish: bool) -> Result<(), String> {
        if self.use_legacy_history(folder)? && publish {
            let source = self.path.join("backups");
            let target = folder.path.join("backups");
            #[cfg(windows)]
            if os::directory(&target, false)?.is_some() {
                fs::remove_dir(&target).map_err(error)?;
            }
            fs::rename(&source, &target).map_err(error)?;
            folder.sync()?;
            self.sync()?;
        }
        Ok(())
    }

    fn recover(&self, record: &Pending) -> Result<(), String> {
        let folder = self
            .account(record.store, record.account_id, true)?
            .unwrap();
        // A crash after publication but before this move still has a single
        // identified history owner. Replay the move before replacing the
        // unversioned root that identifies a legacy history.
        #[cfg(target_os = "linux")]
        if self.unscoped(record.store)? {
            self.transfer_history(&folder, true)?;
        }
        folder.project(&record.account)?;
        self.project(&record.global)?;
        os::read_or_delete(&self.path.join(PENDING), true)?;
        self.sync()
    }
}

pub struct Account {
    store: Store,
    id: NonZeroU32,
    root: Option<Folder>,
    folder: Option<Folder>,
    #[cfg(windows)]
    legacy: Option<Folder>,
    guards: Vec<File>,
    #[cfg(target_os = "linux")]
    _lock: Option<os::Lock>,
    #[cfg(windows)]
    _lock: Option<File>,
}

impl Account {
    pub fn open(path: &Path, user: u32, write: bool) -> Result<Self, String> {
        Self::for_store(path, Store::Steam, user, write)
    }

    fn for_store(path: &Path, store: Store, user: u32, write: bool) -> Result<Self, String> {
        let id = NonZeroU32::new(user).ok_or("Cannot identify the active account.")?;
        let home = path
            .parent()
            .filter(|p| p.is_absolute())
            .ok_or("Invalid library directory.")?;
        let guards = vec![os::directory(home, false)?.ok_or("Missing user profile directory.")?];
        let mut lock = None;
        let mut root = None;
        let mut folder = None;
        #[cfg(windows)]
        let mut legacy = None;
        if let Some(dir) = os::directory(path, write)? {
            lock = os::lock(path, &dir, write)?;
            let library = Folder {
                path: path.into(),
                _guards: vec![dir],
            };
            if write && let Some(record) = library.pending()? {
                library.recover(&record)?;
            }
            folder = library.account(store, id, write)?;
            #[cfg(windows)]
            if store == Store::Steam {
                legacy = Folder::open(path, &["accounts", &user.to_string()], false)?;
            }
            root = Some(library);
        }
        Ok(Self {
            store,
            id,
            root,
            folder,
            #[cfg(windows)]
            legacy,
            guards,
            _lock: lock,
        })
    }

    #[cfg(target_os = "linux")]
    pub fn dir(&self) -> &File {
        self.root.as_ref().unwrap().dir()
    }

    pub fn migrating(&self) -> Result<bool, String> {
        #[cfg(windows)]
        return Ok(self.folder.as_ref().unwrap().read(SETTINGS)?.is_none()
            && self
                .legacy
                .as_ref()
                .is_some_and(|dir| dir.path.join(SETTINGS).is_file()));
        #[cfg(target_os = "linux")]
        Ok(self
            .root
            .as_ref()
            .unwrap()
            .read(SETTINGS)?
            .as_deref()
            .map(raw_is_v2)
            .transpose()?
            == Some(false))
    }

    pub fn settings(&self) -> Result<Option<String>, String> {
        let settings = self.load(false, &mut vec![])?;
        // A first Windows writer may have created the initially absent lock
        // during our read. Discard that snapshot rather than mix revisions.
        #[cfg(windows)]
        if let Some(root) = &self.root
            && self._lock.is_none()
            && root.path.join(".lock").try_exists().map_err(error)?
        {
            return Err(STALE.into());
        }
        Ok(settings.map(|settings| settings.to_string()))
    }

    fn load(&self, saving: bool, pins: &mut Vec<File>) -> Result<Option<Value>, String> {
        let Some(root) = &self.root else {
            return Ok(None);
        };
        let mut read = |folder: &Folder| -> Result<Option<String>, String> {
            Ok(
                os::read_or_delete(&folder.path.join(SETTINGS), false)?.map(|(guard, text)| {
                    pins.push(guard);
                    text
                }),
            )
        };
        let (shared, local) = if let Some(record) = root.pending()? {
            let mine = record.store == self.store && record.account_id == self.id;
            (Some(record.global), mine.then_some(record.account))
        } else {
            let shared = read(root)?.map(|raw| decode(&raw)).transpose()?;
            (shared, None)
        };
        let local = match (&self.folder, local) {
            (Some(folder), None) => read(folder)?.map(|raw| decode(&raw)).transpose()?,
            (_, local) => local,
        };
        if local.as_ref().is_some_and(|value| !scoped(value)) {
            return Err(INVALID.into());
        }
        #[cfg(target_os = "linux")]
        if self.store == Store::Steam
            && let Some(value) = &shared
            && value.get("_dloVersion").is_none()
        {
            if !legacy_settings(value) || local.is_some() {
                return Err(INVALID.into());
            }
            return Ok(shared);
        }
        if shared.as_ref().is_some_and(|value| !global(value)) {
            return Err(INVALID.into());
        }
        // Unmigrated Windows accounts keep their existing catalog until
        // their first edit. Never replace a different shared catalog.
        #[cfg(windows)]
        if local.is_none()
            && let Some(legacy) = &self.legacy
            && let Some(raw) = read(legacy)?
        {
            let old = snapshot(&raw)?;
            if saving
                && let Some(global) = &shared
                && split(complete(old.clone())).0 != *global
            {
                return Err("The existing account catalog conflicts with the shared launch options library. Reconcile the catalogs before saving.".into());
            }
            return Ok(Some(old));
        }
        #[cfg(target_os = "linux")]
        let _ = saving;
        let Some(mut settings) = shared else {
            return if local.is_some() {
                Err(INVALID.into())
            } else {
                Ok(None)
            };
        };
        settings.as_object_mut().unwrap().remove("_dloVersion");
        settings["profiles"] =
            local.map_or_else(|| json!({}), |mut value| value["profiles"].take());
        Ok(Some(settings))
    }

    fn compare(
        &self,
        expected: Option<&str>,
        saving: bool,
        pins: &mut Vec<File>,
    ) -> Result<(), String> {
        let expected = expected.map(snapshot).transpose()?;
        if self.load(saving, pins)?.map(complete) != expected.map(complete) {
            return Err(STALE.into());
        }
        Ok(())
    }

    pub fn pin(&mut self, expected: Option<&str>) -> Result<(), String> {
        let mut pins = vec![];
        self.compare(expected, false, &mut pins)?;
        self.guards.extend(pins);
        Ok(())
    }

    pub fn check(&self, expected: Option<&str>) -> Result<(), String> {
        self.compare(expected, true, &mut vec![])
    }

    pub fn save(
        &self,
        expected: Option<&str>,
        settings: &str,
        verify: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        self.check(expected)?;
        let root = self.root.as_ref().unwrap();
        // Older adapters may omit catalog fields they do not recognize.
        let mut next = validate_settings(settings)?;
        if let Some(raw) = expected {
            let previous = snapshot(raw)?;
            for (key, value) in previous.as_object().unwrap() {
                if next.get(key).is_none() {
                    next[key] = value.clone();
                }
            }
        }
        let committed = next.to_string();
        let (global, account) = split(next);
        let record = Pending {
            store: self.store,
            account_id: self.id,
            global,
            account,
        };
        let staged = root.stage(&serde_json::to_string(&record).map_err(|_| INVALID)?)?;
        // Windows histories already have an owner. Unscoped Linux history
        // must stay in place until the journal binds it to this account.
        self.migrate_history(cfg!(windows))?;
        #[cfg(target_os = "linux")]
        if let Some(raw) = root.read(SETTINGS)?
            && !raw_is_v2(&raw)?
        {
            let rollback = "settings.legacy.json";
            match root.read(rollback)? {
                None => root.create(rollback, root.stage(&raw)?)?,
                Some(text) if text == raw => (),
                Some(_) => {
                    return Err(
                        "An existing rollback copy conflicts with the launch options library."
                            .into(),
                    );
                }
            }
        }
        verify()?;
        let mut pins = vec![];
        self.compare(expected, true, &mut pins)?;
        root.create(PENDING, staged)?;
        drop(pins);
        // Once the journal is durable, readers already see the committed
        // change. Reporting a failed save would invite a stale rollback.
        if let Err(message) = root.recover(&record) {
            eprintln!("Settings saved. Projection will retry on the next write. {message}");
        }
        self.check(Some(&committed))
    }

    fn legacy_history(&self) -> Result<Option<&Folder>, String> {
        #[cfg(windows)]
        return Ok(self.legacy.as_ref());
        #[cfg(target_os = "linux")]
        {
            if let Some(root) = &self.root
                && root
                    .pending()?
                    .is_none_or(|record| record.store == self.store && record.account_id == self.id)
                && root.unscoped(self.store)?
            {
                return Ok(Some(root));
            }
            Ok(None)
        }
    }

    // Move the entire history exactly once, including before a deletion.
    // Copy-on-read could resurrect a deleted original from the old tree.
    fn migrate_history(&self, publish: bool) -> Result<(), String> {
        let folder = self.folder.as_ref().unwrap();
        if let Some(old) = self.legacy_history()? {
            old.transfer_history(folder, publish)?;
        } else {
            os::directory(&folder.path.join("backups"), false)?;
        }
        Ok(())
    }

    #[cfg(target_os = "linux")]
    pub fn claim_legacy(
        &self,
        expected: &str,
        verify: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let normalized = complete(snapshot(expected)?).to_string();
        self.save(Some(expected), &normalized, verify)?;
        // A committed but unprojected journal must be retried before editing
        // any files under backups, including a required backup before Apply.
        if self.root.as_ref().unwrap().pending()?.is_some() {
            return Err("Could not migrate backup history. Retry the operation.".into());
        }
        Ok(())
    }

    pub fn history(&self, app: u32, operation: History) -> Result<Vec<Backup>, String> {
        let create = matches!(operation, History::Save { .. });
        let mut folder = self.folder.as_ref();
        if matches!(operation, History::List) {
            if let Some(old) = self.legacy_history()? {
                match folder {
                    Some(current) if !old.use_legacy_history(current)? => (),
                    _ => folder = Some(old),
                }
            }
        } else {
            self.migrate_history(true)?;
        }
        let Some(folder) = folder else {
            return Ok(vec![]);
        };
        let Some(folder) = Folder::open(&folder.path, &["backups", &app.to_string()], create)?
        else {
            return Ok(vec![]);
        };
        let mut rows = vec![];
        for entry in fs::read_dir(&folder.path).map_err(error)? {
            let entry = entry.map_err(error)?;
            let Ok(id) = entry.file_name().into_string() else {
                continue;
            };
            let Some(date) = id.strip_suffix(".txt").and_then(os::timestamp) else {
                continue;
            };
            let delete = matches!(&operation, History::Delete { id: target } if target == &id)
                || matches!(operation, History::DeleteAll);
            if let Some((_, command)) = os::read_or_delete(&entry.path(), delete)? {
                rows.push((
                    date,
                    Backup {
                        id,
                        date: date.format(&Rfc3339).map_err(|_| "Invalid backup date.")?,
                        command,
                    },
                ));
            }
        }
        rows.sort_by_key(|row| std::cmp::Reverse(row.0));
        if let History::Save { command } = &operation {
            if !command.trim().is_empty()
                && !os::invokes_runner(command)
                && !rows.first().is_some_and(|(_, row)| row.command == *command)
            {
                let name = os::filename(rows.first().map(|(_, row)| row.id.as_str()));
                folder.create(&name, folder.stage(command)?)?;
            }
        } else if !matches!(operation, History::List) {
            folder.sync()?;
        }
        Ok(rows.into_iter().map(|(_, row)| row).collect())
    }
}

#[cfg(target_os = "linux")]
fn raw_is_v2(raw: &str) -> Result<bool, String> {
    let value = decode(raw)?;
    if global(&value) {
        Ok(true)
    } else {
        if !legacy_settings(&value) {
            return Err(INVALID.into());
        }
        Ok(false)
    }
}

#[cfg(test)]
#[path = "storage_tests.rs"]
mod tests;
