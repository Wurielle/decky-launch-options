//! Steam's binary KeyValues file is also used by other tools. Preserve the
//! original bytes, including entry order, field casing and unknown metadata.
//! Never round-trip the file through a map or derive an ID from a name.
use crate::offline;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::ops::Range;
use std::path::{Path, PathBuf};

#[path = "shortcuts/live.rs"]
pub mod live;

const INVALID: &str =
    "Malformed or ambiguous shortcuts.vdf. Check the shortcuts and refresh the library.";
pub const CHANGED: &str = "The shortcut changed. Refresh the library and try again.";
pub const LIVE: &str = "Live shortcut editing is unavailable. Exit the store client fully and refresh to edit shortcuts.";

pub struct File {
    path: PathBuf,
    bytes: Vec<u8>,
    pub entries: Vec<Entry>,
}

#[derive(Default)]
pub struct Entry {
    pub app_id: u32,
    pub name: String,
    pub last_played: u64,
    pub options: String,
    executable: String,
    start_dir: String,
    // Empty range at the closing marker when LaunchOptions is absent.
    field: Range<usize>,
}

impl Entry {
    // Bind an editor to the same installation, account and shortcut even
    // when the app ID gets reused. LaunchOptions is checked independently.
    pub fn identity(&self, root: &Path, user: u32) -> String {
        let mut hash = Sha256::new();
        hash.update(root.as_os_str().as_encoded_bytes());
        hash.update(user.to_le_bytes());
        hash.update(self.app_id.to_le_bytes());
        for value in [&self.name, &self.executable, &self.start_dir] {
            hash.update([0]);
            hash.update(value.as_bytes());
        }
        use std::fmt::Write;
        let mut token = String::with_capacity(64);
        for byte in hash.finalize() {
            write!(&mut token, "{byte:02x}").unwrap();
        }
        token
    }

    pub fn folder(&self) -> Result<PathBuf, String> {
        let dir = Path::new(self.start_dir.trim().trim_matches('"'));
        let executable = Path::new(self.executable.trim().trim_matches('"'));
        for path in [Some(dir), executable.parent()].into_iter().flatten() {
            if !path.is_absolute() {
                continue;
            }
            // Never open a network path or device namespace from a shortcut.
            #[cfg(windows)]
            if !matches!(path.components().next(), Some(std::path::Component::Prefix(prefix))
                if matches!(prefix.kind(), std::path::Prefix::Disk(_)))
            {
                continue;
            }
            if let Ok(folder) = path.canonicalize()
                && folder.is_dir()
            {
                return Ok(folder);
            }
        }
        Err("Cannot locate the shortcut folder. Check the shortcut’s start directory.".into())
    }
}

impl File {
    pub fn read(root: &Path, user: u32) -> Result<Option<Self>, String> {
        let mut path = root.to_path_buf();
        for part in ["userdata", &user.to_string(), "config", "shortcuts.vdf"] {
            path.push(part);
            match path.symlink_metadata() {
                Ok(meta) => {
                    let valid = if part == "shortcuts.vdf" {
                        meta.is_file()
                    } else {
                        meta.is_dir()
                    };
                    if !valid {
                        return Err(
                            "Cannot read shortcuts.vdf through a link or invalid path.".into()
                        );
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(format!("Cannot access shortcuts.vdf: {e}")),
            }
        }
        let bytes = fs::read(&path).map_err(|e| format!("Cannot read shortcuts.vdf: {e}"))?;
        let entries = parse(&bytes)?;
        Ok(Some(Self {
            path,
            bytes,
            entries,
        }))
    }

    pub fn find(&self, root: &Path, user: u32, app: u32, id: &str) -> Result<&Entry, String> {
        self.entries
            .iter()
            .find(|e| e.app_id == app && e.identity(root, user) == id)
            .ok_or_else(|| CHANGED.into())
    }

    pub fn check_writable(&self) -> Result<(), String> {
        offline::check_writable(&self.path)
    }

    pub fn save(
        &self,
        entry: &Entry,
        value: &str,
        check_session: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let mut edited = Vec::with_capacity(self.bytes.len() + value.len() + 16);
        edited.extend_from_slice(&self.bytes[..entry.field.start]);
        if entry.field.is_empty() {
            edited.extend_from_slice(b"\x01LaunchOptions\0");
        }
        edited.extend_from_slice(value.as_bytes());
        edited.push(0);
        edited.extend_from_slice(&self.bytes[entry.field.end..]);
        if !parse(&edited)?
            .iter()
            .any(|e| e.app_id == entry.app_id && e.options == value)
        {
            return Err("Cannot verify the edited shortcut.".into());
        }
        offline::replace_config(&self.path, &self.bytes, &edited, check_session)
    }
}

// Decode only fields we consume. All other supported values, including nested
// tags and non-UTF-8 strings, are skipped according to their binary types.
struct Reader<'a> {
    bytes: &'a [u8],
    offset: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        let data = self
            .bytes
            .get(self.offset..self.offset + n)
            .ok_or(INVALID)?;
        self.offset += n;
        Ok(data)
    }

    fn string(&mut self) -> Result<&'a [u8], String> {
        let len = self.bytes[self.offset..]
            .iter()
            .position(|&b| b == 0)
            .ok_or(INVALID)?;
        Ok(&self.take(len + 1)?[..len])
    }

    fn text(&mut self) -> Result<String, String> {
        String::from_utf8(self.string()?.to_vec()).map_err(|_| INVALID.into())
    }

    fn number(&mut self) -> Result<u32, String> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }

    fn skip(&mut self, kind: u8, depth: usize) -> Result<(), String> {
        match kind {
            0 if depth < 32 => loop {
                let child = self.take(1)?[0];
                if child == 8 {
                    break;
                }
                self.string()?;
                self.skip(child, depth + 1)?;
            },
            1 => {
                self.string()?;
            }
            2..=4 | 6 => {
                self.take(4)?;
            }
            5 => while self.take(2)? != [0, 0] {},
            7 | 10 => {
                self.take(8)?;
            }
            _ => return Err(INVALID.into()),
        }
        Ok(())
    }

    fn entry(&mut self) -> Result<Entry, String> {
        let mut entry = Entry::default();
        let mut seen = HashSet::new();
        loop {
            let kind = self.take(1)?[0];
            if kind == 8 {
                if entry.field.is_empty() {
                    let end = self.offset - 1;
                    entry.field = end..end;
                }
                break;
            }
            let key = self.string()?.to_ascii_lowercase();
            let expected = match key.as_slice() {
                b"appid" | b"lastplaytime" => 2,
                b"appname" | b"exe" | b"startdir" | b"launchoptions" => 1,
                _ => {
                    self.skip(kind, 0)?;
                    continue;
                }
            };
            if kind != expected || !seen.insert(key.clone()) {
                return Err(INVALID.into());
            }
            match key.as_slice() {
                b"appid" => entry.app_id = self.number()?,
                b"lastplaytime" => entry.last_played = self.number()?.into(),
                b"appname" => entry.name = self.text()?,
                b"exe" => entry.executable = self.text()?,
                b"startdir" => entry.start_dir = self.text()?,
                b"launchoptions" => {
                    let start = self.offset;
                    entry.options = self.text()?;
                    entry.field = start..self.offset;
                }
                _ => unreachable!(),
            }
        }
        if entry.app_id < 0x80000000
            || entry.name.trim().is_empty()
            || entry.executable.trim().is_empty()
        {
            return Err(INVALID.into());
        }
        Ok(entry)
    }
}

fn parse(bytes: &[u8]) -> Result<Vec<Entry>, String> {
    let mut r = Reader { bytes, offset: 0 };
    if r.take(1)? != [0] || !r.string()?.eq_ignore_ascii_case(b"shortcuts") {
        return Err(INVALID.into());
    }
    let mut entries = Vec::new();
    let mut indices = HashSet::new();
    let mut ids = HashSet::new();
    loop {
        match r.take(1)?[0] {
            8 => break,
            0 => {
                let index = r.text()?.parse::<u32>().map_err(|_| INVALID)?;
                let entry = r.entry()?;
                if !indices.insert(index) || !ids.insert(entry.app_id) {
                    return Err(INVALID.into());
                }
                entries.push(entry);
            }
            _ => return Err(INVALID.into()),
        }
    }
    if r.take(1)? != [8] || r.offset != bytes.len() {
        return Err(INVALID.into());
    }
    Ok(entries)
}
