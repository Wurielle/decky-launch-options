use super::{Backup, History};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ,
    FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, FileDispositionInfo,
    GetFileInformationByHandle, SetFileInformationByHandle,
};

const STALE: &str = "The launch options library changed. Refresh before editing.";

fn error(e: io::Error) -> String {
    format!("Cannot access the launch options library. {e}")
}

// Pin each component without delete sharing before opening its child. A
// missing directory on a read is an empty library, a junction is an error.
fn directory(path: &Path, create: bool) -> Result<Option<File>, String> {
    if create {
        match fs::create_dir(path) {
            Ok(()) => (),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(error(e)),
        }
    }
    let file = match File::options()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
    {
        Ok(file) => file,
        Err(e) if !create && e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(error(e)),
    };
    let meta = file.metadata().map_err(error)?;
    if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(format!(
            "Expected a regular directory at {}",
            path.display()
        ));
    }
    Ok(Some(file))
}

fn regular(file: &File, path: &Path) -> Result<(), String> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the live file handle and writable info remain valid throughout.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(error(io::Error::last_os_error()));
    }
    if !file.metadata().map_err(error)?.is_file()
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || info.nNumberOfLinks != 1
    {
        return Err(format!("Expected a regular file at {}", path.display()));
    }
    Ok(())
}

fn read_or_delete(path: &Path, delete: bool) -> Result<Option<(File, String)>, String> {
    let mut file = match File::options()
        .access_mode(FILE_GENERIC_READ | if delete { DELETE } else { 0 })
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
    {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(error(e)),
    };
    regular(&file, path)?;
    if delete {
        // Delete only the file whose handle we checked, never a path supplied
        // by a history request or an entry swapped in after validation.
        let info = FILE_DISPOSITION_INFO { DeleteFile: true };
        // SAFETY: the handle has DELETE access and info matches the class and size.
        if unsafe {
            SetFileInformationByHandle(
                file.as_raw_handle(),
                FileDispositionInfo,
                std::ptr::from_ref(&info).cast(),
                size_of::<FILE_DISPOSITION_INFO>() as u32,
            )
        } == 0
        {
            return Err(error(io::Error::last_os_error()));
        }
        return Ok(None);
    }
    let mut contents = String::new();
    file.read_to_string(&mut contents).map_err(error)?;
    Ok(Some((file, contents)))
}

fn stage(dir: &Path, value: &str) -> Result<NamedTempFile, String> {
    let mut tmp = NamedTempFile::new_in(dir).map_err(error)?;
    tmp.write_all(value.as_bytes()).map_err(error)?;
    tmp.as_file().sync_all().map_err(error)?;
    Ok(tmp)
}

pub struct Account {
    root: PathBuf,
    exists: bool,
    _guards: Vec<File>,
}

impl Account {
    pub fn open(home: &Path, user: u32, write: bool) -> Result<Self, String> {
        if user == 0 || !home.is_absolute() {
            return Err("Cannot identify the active account.".into());
        }
        let mut guards = vec![directory(home, false)?.ok_or("Missing user profile directory.")?];
        let mut root = home.to_owned();
        for part in [".dlo", "accounts", &user.to_string()] {
            root.push(part);
            let Some(dir) = directory(&root, write)? else {
                return Ok(Self {
                    root,
                    exists: false,
                    _guards: guards,
                });
            };
            guards.push(dir);
        }
        if write {
            // Serialize cooperating writers across processes without ever
            // truncating or replacing an existing lock file.
            let path = root.join(".lock");
            let lock = File::options()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .share_mode(0)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(&path)
                .map_err(error)?;
            regular(&lock, &path)?;
            guards.push(lock);
        }
        Ok(Self {
            root,
            exists: true,
            _guards: guards,
        })
    }

    pub fn settings(&self) -> Result<Option<String>, String> {
        if !self.exists {
            return Ok(None);
        }
        Ok(read_or_delete(&self.root.join("settings.json"), false)?.map(|(_, text)| text))
    }

    // Keep an existing settings file read-only for the duration of a Steam
    // write, even against editors that don't participate in our account lock.
    pub fn pin(&mut self, expected: Option<&str>) -> Result<(), String> {
        match read_or_delete(&self.root.join("settings.json"), false)? {
            Some((file, contents)) if Some(contents.as_str()) == expected => {
                self._guards.push(file)
            }
            None if expected.is_none() => (),
            _ => return Err(STALE.into()),
        }
        Ok(())
    }

    pub fn check(&self, expected: Option<&str>) -> Result<(), String> {
        if self.settings()?.as_deref() != expected {
            return Err(STALE.into());
        }
        Ok(())
    }

    pub fn save(
        &self,
        expected: Option<&str>,
        settings: &str,
        verify: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        self.check(expected)?;
        let tmp = stage(&self.root, settings)?;
        verify()?;
        self.check(expected)?;
        let path = self.root.join("settings.json");
        if expected.is_some() {
            tmp.persist(&path).map_err(|e| error(e.error))?;
        } else {
            tmp.persist_noclobber(&path).map_err(|e| error(e.error))?;
        }
        self.check(Some(settings))
    }

    pub fn history(&self, app: u32, operation: History) -> Result<Vec<Backup>, String> {
        if !self.exists {
            return Ok(vec![]);
        }
        let create = matches!(operation, History::Save { .. });
        let root = self.root.join("backups");
        let Some(_root) = directory(&root, create)? else {
            return Ok(vec![]);
        };
        let folder = root.join(app.to_string());
        let Some(_folder) = directory(&folder, create)? else {
            return Ok(vec![]);
        };
        // RFC3339 timestamps contain colons, illegal in Windows filenames.
        // Store UTC nanoseconds on disk and return RFC3339 dates to the UI.
        let mut rows = vec![];
        for entry in fs::read_dir(&folder).map_err(error)? {
            let entry = entry.map_err(error)?;
            let Ok(id) = entry.file_name().into_string() else {
                continue;
            };
            let Some(stamp) = id
                .strip_suffix(".txt")
                .filter(|s| s.len() == 19 && s.bytes().all(|b| b.is_ascii_digit()))
            else {
                continue;
            };
            let Ok(date) = OffsetDateTime::from_unix_timestamp_nanos(stamp.parse().unwrap()) else {
                continue;
            };
            let delete = matches!(&operation, History::Delete { id: target } if target == &id)
                || matches!(operation, History::DeleteAll);
            if let Some((_, command)) = read_or_delete(&entry.path(), delete)? {
                rows.push(Backup {
                    id,
                    date: date.format(&Rfc3339).unwrap(),
                    command,
                });
            }
        }
        rows.sort_by(|a, b| b.id.cmp(&a.id));
        if let History::Save { command } = operation
            && !command.trim().is_empty()
            && !invokes_runner(&command)
            && !rows.first().is_some_and(|row| row.command == command)
        {
            // Keep distinct entries even if the system clock did not advance.
            let now = OffsetDateTime::now_utc().unix_timestamp_nanos();
            let next = rows.first().map_or(now, |row| {
                now.max(row.id[..19].parse::<i128>().unwrap() + 1)
            });
            stage(&folder, &command)?
                .persist_noclobber(folder.join(format!("{next:019}.txt")))
                .map_err(|e| error(e.error))?;
        }
        Ok(rows)
    }
}

fn invokes_runner(command: &str) -> bool {
    let normalized = command
        .to_ascii_lowercase()
        .replace('\\', "/")
        .replace(['"', '^'], "");
    normalized
        .split(|ch: char| ch.is_whitespace() || "'&|()<>;,=".contains(ch))
        .any(|word| {
            [".dlo/run", ".dlo/run.cmd", ".dlo/run.py"]
                .iter()
                .any(|name| {
                    word.strip_suffix(name)
                        .is_some_and(|prefix| prefix.is_empty() || prefix.ends_with('/'))
                })
        })
}
