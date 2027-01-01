//! Native file selection is user-initiated. The webview never supplies a path
//! to open: a recipe log is read through the handle retained from the picker.
use serde::Serialize;
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::WebviewWindow;

const INVALID: &str = "Choose a .log file inside ~/.dlor/logs.";
const MISSING: &str = "This log no longer exists or is not a regular file.";
const MAX_LOG_BYTES: u64 = 1024 * 1024;

#[derive(Default)]
pub struct LogSelection(Mutex<Option<(String, File)>>);

#[derive(Serialize)]
pub struct LogFile {
    path: String,
    content: String,
    truncated: bool,
}

fn home() -> Result<PathBuf, String> {
    std::env::home_dir()
        .filter(|p| p.is_absolute())
        .ok_or_else(|| "Cannot find home directory.".into())
}

#[cfg(target_os = "linux")]
async fn choose(
    window: WebviewWindow,
    directory: PathBuf,
    logs: bool,
) -> Result<Option<PathBuf>, String> {
    use gtk::{FileChooserAction, FileChooserNative, FileFilter, ResponseType, prelude::*};
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            gtk::glib::MainContext::default().spawn_local(async move {
                let Ok(parent) = owner.gtk_window() else {
                    return;
                };
                let dialog = FileChooserNative::new(
                    Some(if logs { "Browse recipe logs" } else { "Browse" }),
                    Some(&parent),
                    FileChooserAction::Open,
                    None,
                    None,
                );
                dialog.set_modal(true);
                dialog.set_local_only(true);
                dialog.set_current_folder(directory);
                if logs {
                    let filter = FileFilter::new();
                    filter.add_pattern("*.[lL][oO][gG]");
                    dialog.add_filter(filter);
                }
                let selected = match dialog.run_future().await {
                    ResponseType::Accept => dialog.filename(),
                    _ => None,
                };
                dialog.destroy();
                let _ = tx.try_send(selected);
            });
        })
        .map_err(|e| e.to_string())?;
    rx.recv()
        .await
        .ok_or_else(|| "Could not open file picker.".into())
}

#[cfg(windows)]
async fn choose(
    window: WebviewWindow,
    directory: PathBuf,
    logs: bool,
) -> Result<Option<PathBuf>, String> {
    use std::{
        ffi::OsString,
        os::windows::ffi::{OsStrExt, OsStringExt},
    };
    use windows_sys::Win32::UI::Controls::Dialogs::*;
    tauri::async_runtime::spawn_blocking(move || {
        let directory: Vec<_> = directory.as_os_str().encode_wide().chain([0]).collect();
        let mut path = vec![0u16; 32768];
        let mut options = OPENFILENAMEW {
            lStructSize: size_of::<OPENFILENAMEW>() as u32,
            hwndOwner: window.hwnd().map_err(|e| e.to_string())?.0,
            lpstrFile: path.as_mut_ptr(),
            nMaxFile: path.len() as u32,
            lpstrInitialDir: directory.as_ptr(),
            lpstrFilter: if logs {
                windows_sys::w!("*.log\0*.log\0")
            } else {
                std::ptr::null()
            },
            Flags: OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR | OFN_DONTADDTORECENT,
            ..Default::default()
        };
        // All strings and the mutable output buffer live through this synchronous call.
        if unsafe { GetOpenFileNameW(&mut options) } == 0 {
            let error = unsafe { CommDlgExtendedError() };
            if error == 0 {
                return Ok(None);
            }
            return Err(format!("Could not open file picker ({error})."));
        }
        let end = path.iter().position(|&n| n == 0).unwrap_or(path.len());
        Ok(Some(OsString::from_wide(&path[..end]).into()))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn executable_path(path: PathBuf) -> Result<String, String> {
    if !path.is_absolute() || !path.is_file() {
        return Err("Choose a regular file.".into());
    }
    path.into_os_string()
        .into_string()
        .map_err(|_| "Invalid file name.".into())
}

#[tauri::command]
pub async fn pick_file(window: WebviewWindow) -> Result<Option<String>, String> {
    choose(window, home()?, false)
        .await?
        .map(executable_path)
        .transpose()
}

fn open_regular(path: &Path) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // Don't block on named pipes or follow a replaced final symlink.
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).map_err(|_| MISSING)?;
    if !file.metadata().is_ok_and(|meta| meta.is_file()) {
        return Err(MISSING.into());
    }
    Ok(file)
}

fn debug_log(home: &Path) -> Option<String> {
    let root = home.join(".dlo");
    if !root.symlink_metadata().ok()?.is_dir() {
        return None;
    }
    let mut file = open_regular(&root.join("debug.log")).ok()?;
    let mut text = String::new();
    file.read_to_string(&mut text).ok()?;
    Some(text)
}

#[tauri::command]
pub async fn get_debug_log() -> Result<Option<String>, String> {
    let home = home()?;
    tauri::async_runtime::spawn_blocking(move || debug_log(&home))
        .await
        .map_err(|e| e.to_string())
}

fn log_directory(home: &Path) -> Result<PathBuf, String> {
    let mut directory = home.to_owned();
    for component in [".dlor", "logs"] {
        directory.push(component);
        match fs::create_dir(&directory) {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(e.to_string()),
        }
        if !directory.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            return Err(INVALID.into());
        }
    }
    Ok(directory)
}

impl LogSelection {
    fn select(&self, root: &Path, path: &Path) -> Result<String, String> {
        let path = path.canonicalize().map_err(|_| MISSING)?;
        let root = root.canonicalize().map_err(|_| INVALID)?;
        let relative = path.strip_prefix(root).map_err(|_| INVALID)?;
        if !relative
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("log"))
        {
            return Err(INVALID.into());
        }
        let name = relative.to_string_lossy().to_string();
        let file = open_regular(&path)?;
        *self.0.lock().map_err(|_| MISSING)? = Some((name.clone(), file));
        Ok(name)
    }

    fn read(&self, path: String) -> Result<LogFile, String> {
        let mut guard = self.0.lock().map_err(|_| MISSING)?;
        let (_, file) = guard
            .as_mut()
            .filter(|(name, _)| name == &path)
            .ok_or(INVALID)?;
        let size = file.seek(SeekFrom::End(0)).map_err(|e| e.to_string())?;
        file.seek(SeekFrom::Start(size.saturating_sub(MAX_LOG_BYTES)))
            .map_err(|e| e.to_string())?;
        let mut bytes = Vec::new();
        file.take(MAX_LOG_BYTES)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        Ok(LogFile {
            path,
            content: String::from_utf8_lossy(&bytes).into_owned(),
            truncated: size > MAX_LOG_BYTES,
        })
    }
}

#[tauri::command]
pub async fn pick_log_file(
    window: WebviewWindow,
    selection: tauri::State<'_, LogSelection>,
) -> Result<Option<String>, String> {
    // Like the plugin, prepare the logs folder only on an explicit Browse action.
    let root = log_directory(&home()?)?;
    let selected = choose(window, root.clone(), true).await?;
    selected
        .map(|path| selection.select(&root, &path))
        .transpose()
}

#[tauri::command]
pub async fn read_log_file(
    path: String,
    selection: tauri::State<'_, LogSelection>,
) -> Result<LogFile, String> {
    selection.read(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn override_returns_the_selected_path_without_running_or_quoting_it() {
        let home = tempdir().unwrap();
        let file = home.path().join("Sample Game's launcher.exe");
        fs::write(&file, "").unwrap();
        assert_eq!(
            executable_path(file.clone()).unwrap(),
            file.to_str().unwrap()
        );
        assert!(executable_path(home.path().to_owned()).is_err());
        assert!(executable_path("relative".into()).is_err());
    }

    #[test]
    fn run_log_reads_only_the_shared_launcher_log() {
        let home = tempdir().unwrap();
        assert_eq!(debug_log(home.path()), None);
        let root = home.path().join(".dlo");
        assert!(!root.exists());
        fs::create_dir(&root).unwrap();
        fs::write(root.join("debug.log"), "Launch details\n").unwrap();
        assert_eq!(debug_log(home.path()).as_deref(), Some("Launch details\n"));
    }

    #[test]
    fn recipe_log_matches_the_picker_and_returns_only_the_latest_mib() {
        let home = tempdir().unwrap();
        let root = log_directory(home.path()).unwrap();
        let nested = root.join("run");
        fs::create_dir(&nested).unwrap();
        let file = nested.join("sample.LOG");
        let selection = LogSelection::default();
        fs::write(&file, "").unwrap();
        let name = selection.select(&root, &file).unwrap();
        assert_eq!(Path::new(&name), Path::new("run/sample.LOG"));
        assert_eq!(selection.read(name.clone()).unwrap().content, "");
        assert!(selection.read("other.log".into()).is_err());
        let mut bytes = vec![b'x'; MAX_LOG_BYTES as usize];
        bytes.extend_from_slice(b"latest\xff\n");
        fs::write(&file, bytes).unwrap();
        let result = selection.read(name).unwrap();
        assert!(result.truncated);
        assert!(result.content.ends_with("latest�\n"));
        assert_eq!(result.content.chars().count(), MAX_LOG_BYTES as usize);
    }

    #[test]
    fn reject_other_files_and_outside_logs() {
        let home = tempdir().unwrap();
        let root = log_directory(home.path()).unwrap();
        let selection = LogSelection::default();
        for path in [root.join("sample.ini"), home.path().join("outside.log")] {
            fs::write(&path, "other").unwrap();
            assert_eq!(selection.select(&root, &path).unwrap_err(), INVALID);
        }
        let directory = root.join("directory.log");
        fs::create_dir(&directory).unwrap();
        for path in [directory, root.join("deleted.log")] {
            assert_eq!(selection.select(&root, &path).unwrap_err(), MISSING);
        }
        #[cfg(target_os = "linux")]
        {
            use std::os::unix::fs::symlink;
            let link = root.join("linked.log");
            symlink(home.path().join("outside.log"), &link).unwrap();
            assert_eq!(selection.select(&root, &link).unwrap_err(), INVALID);
            fs::create_dir(home.path().join(".dlo")).unwrap();
            symlink(&link, home.path().join(".dlo/debug.log")).unwrap();
            assert!(debug_log(home.path()).is_none());
        }
    }
}
