use super::storage::error;
use std::fs::{self, File};
use std::io::{self, Read};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use time::OffsetDateTime;
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ,
    FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, FileDispositionInfo,
    GetFileInformationByHandle, SetFileInformationByHandle,
};

// Pin each component without delete sharing before opening its child. A
// missing directory on a read is an empty library, a junction is an error.
pub(super) fn directory(path: &Path, create: bool) -> Result<Option<File>, String> {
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

pub(super) fn read_or_delete(path: &Path, delete: bool) -> Result<Option<(File, String)>, String> {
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

pub(super) fn lock(root: &Path, _: &File, write: bool) -> Result<Option<File>, String> {
    let path = root.join(".lock");
    let lock = match File::options()
        .read(true)
        .write(write)
        .create(write)
        .truncate(false)
        .share_mode(if write { 0 } else { FILE_SHARE_READ })
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&path)
    {
        Ok(file) => file,
        Err(e) if !write && e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(error(e)),
    };
    regular(&lock, &path)?;
    Ok(Some(lock))
}

pub(super) fn timestamp(stamp: &str) -> Option<OffsetDateTime> {
    if stamp.len() != 19 || !stamp.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    OffsetDateTime::from_unix_timestamp_nanos(stamp.parse().ok()?).ok()
}

pub(super) fn filename(latest: Option<&str>) -> String {
    // Colons are illegal on Windows. Keep distinct entries even if the
    // system clock did not advance.
    let now = OffsetDateTime::now_utc().unix_timestamp_nanos();
    let next = latest.map_or(now, |id| now.max(id[..19].parse::<i128>().unwrap() + 1));
    format!("{next:019}.txt")
}

pub(super) fn invokes_runner(command: &str) -> bool {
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
