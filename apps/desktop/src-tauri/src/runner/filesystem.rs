use super::storage::error;
use super::trusted;
use std::fs::{self, File};
use std::io;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::Path;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub(super) fn directory(path: &Path, create: bool) -> Result<Option<File>, String> {
    if create {
        match fs::DirBuilder::new().mode(0o700).create(path) {
            Ok(()) => File::open(path.parent().unwrap())
                .and_then(|d| d.sync_all())
                .map_err(error)?,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(error(e)),
        }
    }
    let dir = match File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
        .open(path)
    {
        Ok(dir) => dir,
        Err(e) if !create && e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(error(e)),
    };
    if !trusted(&dir.metadata().map_err(error)?) {
        return Err(format!(
            "Check ownership and permissions on {}.",
            path.display()
        ));
    }
    Ok(Some(dir))
}

pub(super) struct Lock(File);

impl Drop for Lock {
    fn drop(&mut self) {
        // A concurrent fork can retain this open file description until exec.
        // Release the flock at the end of our operation, even on early returns.
        let _ = self.0.unlock();
    }
}

pub(super) fn lock(_: &Path, dir: &File, write: bool) -> Result<Option<Lock>, String> {
    // Decky and the installer both flock the .dlo directory itself.
    let dir = dir.try_clone().map_err(error)?;
    if write {
        dir.try_lock()
    } else {
        dir.try_lock_shared()
    }
    .map_err(|_| "Another launch options save is in progress.")?;
    Ok(Some(Lock(dir)))
}

pub(super) fn read_or_delete(path: &Path, delete: bool) -> Result<Option<(File, String)>, String> {
    let mut file = match File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(error(e)),
    };
    let meta = file.metadata().map_err(error)?;
    if !meta.is_file() || meta.nlink() != 1 || !trusted(&meta) {
        return Err(format!("Expected a regular file at {}", path.display()));
    }
    if delete {
        fs::remove_file(path).map_err(error)?;
        return Ok(None);
    }
    let text = io::read_to_string(&mut file).map_err(error)?;
    Ok(Some((file, text)))
}

pub(super) fn timestamp(stamp: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(stamp, &Rfc3339).ok()
}

pub(super) fn filename(_: Option<&str>) -> String {
    let now = OffsetDateTime::now_utc();
    let date = now
        .replace_nanosecond(now.microsecond() * 1000)
        .unwrap()
        .format(&Rfc3339)
        .unwrap()
        .replace('Z', "+00:00");
    format!("{date}.txt")
}

pub(super) fn invokes_runner(command: &str) -> bool {
    command.contains(".dlo/run")
}
