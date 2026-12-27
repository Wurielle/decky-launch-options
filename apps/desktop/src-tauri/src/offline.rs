use crate::vdf::{self, Object};
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;

const ROOT: &str = "UserLocalConfigStore";
const ACCOUNT_ERROR: &str = "Cannot identify the active account. Sign in to the intended account, exit the store client fully and refresh.";

fn account_id(steam_id: &str) -> Option<u32> {
    // Public, individual SteamID64 with the default desktop instance.
    let id = steam_id
        .parse::<u64>()
        .ok()?
        .checked_sub(76561197960265728)?;
    u32::try_from(id).ok().filter(|id| *id != 0)
}

pub fn account(root: &Path) -> Result<u32, String> {
    let path = root.join("config/loginusers.vdf");
    let mut ids = Vec::new();
    let mut recent = None;
    match fs::read_to_string(path) {
        Ok(content) => {
            let login = vdf::parse(&content).map_err(|_| ACCOUNT_ERROR)?;
            for user in &login.section("users").map_err(|_| ACCOUNT_ERROR)?.entries {
                let id = account_id(&user.key).ok_or(ACCOUNT_ERROR)?;
                if ids.contains(&id) {
                    return Err(ACCOUNT_ERROR.into());
                }
                ids.push(id);
                let details = user.object().map_err(|_| ACCOUNT_ERROR)?;
                if let Some(flag) = details.get("MostRecent").map_err(|_| ACCOUNT_ERROR)? {
                    match flag.text() {
                        Some("1") if recent.is_none() => recent = Some(id),
                        Some("0") => {}
                        _ => return Err(ACCOUNT_ERROR.into()),
                    }
                }
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(ACCOUNT_ERROR.into()),
    }
    if let Some(id) = recent {
        return Ok(id);
    }
    if ids.is_empty() {
        for entry in fs::read_dir(root.join("userdata")).map_err(|_| ACCOUNT_ERROR)? {
            let dir = entry.map_err(|_| ACCOUNT_ERROR)?;
            if let Ok(id) = dir.file_name().to_string_lossy().parse::<u32>()
                && id > 0
                && dir.file_type().map_err(|_| ACCOUNT_ERROR)?.is_dir()
            {
                ids.push(id);
            }
        }
    }
    match ids.as_slice() {
        [id] => Ok(*id),
        _ => Err(ACCOUNT_ERROR.into()),
    }
}

pub struct LocalConfig {
    path: PathBuf,
    content: String,
    doc: Object,
}

impl LocalConfig {
    pub fn read(root: &Path, user: u32) -> Result<Self, String> {
        let path = root
            .join("userdata")
            .join(user.to_string())
            .join("config/localconfig.vdf");
        let content =
            fs::read_to_string(&path).map_err(|e| format!("Cannot read localconfig.vdf: {e}"))?;
        let doc = vdf::parse(&content).map_err(|e| format!("Malformed localconfig.vdf: {e}"))?;
        doc.section(ROOT)?;
        Ok(Self { path, content, doc })
    }

    pub fn check_writable(&self) -> Result<(), String> {
        let metadata = self.path.symlink_metadata().map_err(io_error)?;
        if !metadata.is_file()
            || metadata.permissions().readonly()
            || self
                .path
                .parent()
                .unwrap()
                .metadata()
                .map_err(io_error)?
                .permissions()
                .readonly()
        {
            return Err(
                "localconfig.vdf must be a writable regular file in a writable directory.".into(),
            );
        }
        Ok(())
    }

    pub fn options(&self, app: u32) -> Result<&str, String> {
        self.doc.section(ROOT)?.options(app)
    }

    pub fn save(
        &self,
        app: u32,
        value: &str,
        check_session: impl FnOnce() -> Result<(), String>,
    ) -> Result<String, String> {
        self.check_writable()?;
        let edited = self.doc.section(ROOT)?.edit(&self.content, app, value)?;
        if vdf::parse(&edited)?.section(ROOT)?.options(app)? != value {
            return Err("Cannot verify the edited launch options.".into());
        }

        // Lock a stable sibling: replacing the config changes its inode.
        let lock = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.path.with_extension("vdf.launch-options.lock"))
            .map_err(io_error)?;
        lock.try_lock()
            .map_err(|_| "Another save is in progress. Refresh and retry.")?;
        let dir = self.path.parent().unwrap();
        let pending = stage(dir, &edited).map_err(io_error)?;
        #[cfg(unix)]
        {
            pending
                .as_file()
                .set_permissions(self.path.metadata().map_err(io_error)?.permissions())
                .map_err(io_error)?;
            pending.as_file().sync_all().map_err(io_error)?;
        }

        self.check_unchanged()?;
        let backup = self.path.with_extension("vdf.bak");
        let original = stage(dir, &self.content).map_err(io_error)?;
        replace(original, &backup).map_err(|e| format!("Cannot back up localconfig.vdf: {e}"))?;
        check_session()?;
        self.check_unchanged()?;
        replace(pending, &self.path).map_err(io_error)?;
        if fs::read_to_string(&self.path).map_err(io_error)? != edited {
            return Err(
                "The client configuration changed during save. Refresh to check the result.".into(),
            );
        }
        Ok(value.to_owned())
    }

    fn check_unchanged(&self) -> Result<(), String> {
        self.check_writable()?;
        if fs::read_to_string(&self.path).map_err(io_error)? != self.content {
            return Err("The client configuration changed. Refresh before saving.".into());
        }
        Ok(())
    }
}

fn io_error(e: io::Error) -> String {
    format!("Cannot update localconfig.vdf: {e}")
}

fn stage(dir: &Path, content: &str) -> io::Result<NamedTempFile> {
    let mut file = NamedTempFile::new_in(dir)?;
    file.write_all(content.as_bytes())?;
    file.as_file().sync_all()?;
    Ok(file)
}

#[cfg(not(windows))]
fn replace(file: NamedTempFile, path: &Path) -> io::Result<()> {
    file.persist(path)?;
    File::open(path.parent().unwrap())?.sync_all()
}

#[cfg(windows)]
fn replace(file: NamedTempFile, path: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
    };
    let (handle, temp) = file.keep()?;
    drop(handle);
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    // Both names are absolute, NUL-terminated and in the same directory.
    if unsafe {
        MoveFileExW(
            wide(&temp).as_ptr(),
            wide(path).as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    } == 0
    {
        let error = io::Error::last_os_error();
        let _ = fs::remove_file(temp);
        return Err(error);
    }
    Ok(())
}
