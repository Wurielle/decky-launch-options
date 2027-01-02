//! Window lifetime and per-user desktop integration. No Steam or Decky paths.
mod login;
#[cfg(test)]
mod tests;
mod tray;
pub mod updates;
#[cfg(all(target_os = "linux", dev))]
pub(crate) use login::quote_exec;

use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

const LOAD: &str = "Unable to load preferences.";
const SAVE: &str = "Unable to save preferences.";
const TRAY_ERROR: &str =
    "The system tray is unavailable. Closing the window will quit Launch Options.";
const CHANGED: &str = "desktop-preferences-changed";
const TRAY_RETRIES: u8 = 5;

#[derive(Clone, Copy, Deserialize, Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Options {
    // Legacy showTrayIcon values do not determine startup behavior.
    #[serde(default = "default_on")]
    start_minimized: bool,
    close_to_tray: bool,
    #[serde(default = "default_on")]
    automatic_updates: bool,
}

fn default_on() -> bool {
    true
}

impl Default for Options {
    fn default() -> Self {
        Self {
            start_minimized: true,
            close_to_tray: true,
            automatic_updates: true,
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    generation: u64,
    start_minimized: bool,
    close_to_tray: bool,
    tray_available: bool,
    tray_error: Option<&'static str>,
    start_at_login: bool,
    login_available: bool,
    login_error: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    updates: Option<updates::Status>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Key {
    StartMinimized,
    CloseToTray,
    StartAtLogin,
    AutomaticUpdates,
}

struct Settings {
    path: Option<PathBuf>,
    options: Options,
}

impl Settings {
    fn load(app: &AppHandle) -> Result<Self, &'static str> {
        Self::read(
            app.path()
                .app_config_dir()
                .ok()
                .map(|dir| dir.join("desktop-preferences.json")),
        )
    }

    fn read(path: Option<PathBuf>) -> Result<Self, &'static str> {
        let file = path.as_deref().ok_or(LOAD)?;
        let options = match file.symlink_metadata() {
            Ok(meta) if meta.is_file() => {
                serde_json::from_slice(&fs::read(file).map_err(|_| LOAD)?).map_err(|_| LOAD)?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Options::default(),
            _ => return Err(LOAD),
        };
        Ok(Self { path, options })
    }

    fn set(&mut self, next: Options) -> Result<(), &'static str> {
        let path = self.path.as_deref().ok_or(SAVE)?;
        let dir = path.parent().ok_or(SAVE)?;
        fs::create_dir_all(dir).map_err(|_| SAVE)?;
        let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|_| SAVE)?;
        serde_json::to_writer(&mut file, &next).map_err(|_| SAVE)?;
        if path
            .symlink_metadata()
            .is_ok_and(|m| m.permissions().readonly())
            || Self::read(self.path.clone())?.options != self.options
        {
            return Err(SAVE);
        }
        file.persist(path).map_err(|_| SAVE)?;
        self.options = next;
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq)]
enum WindowState {
    Open,
    Hidden,
    Quitting,
}

pub struct Desktop {
    generation: u64,
    settings: Settings,
    updates: Option<updates::Updates>,
    login: Result<login::Login, &'static str>,
    startup_error: Option<&'static str>,
    tray: Option<tray::Tray>,
    last_available: bool,
    window: WindowState,
}

impl Desktop {
    fn available(&self) -> bool {
        self.tray.as_ref().is_some_and(tray::Tray::available)
    }

    fn preferences(&mut self) -> Preferences {
        // Events and command replies can arrive out of order after we unlock.
        self.generation += 1;
        let options = self.settings.options;
        let tray_available = self.available();
        let login = self
            .login
            .as_ref()
            .map_err(|e| *e)
            .and_then(login::Login::active);
        Preferences {
            generation: self.generation,
            start_minimized: options.start_minimized,
            close_to_tray: options.close_to_tray,
            updates: self
                .updates
                .as_ref()
                .map(|updates| updates.status(options.automatic_updates)),
            tray_available,
            tray_error: (!tray_available).then_some(TRAY_ERROR),
            start_at_login: login.unwrap_or(false),
            login_available: login.is_ok(),
            login_error: login.err().or_else(|| {
                if login == Ok(false) {
                    self.startup_error
                } else {
                    None
                }
            }),
        }
    }
}

type State<'a> = tauri::State<'a, Mutex<Desktop>>;

#[tauri::command]
pub fn get_desktop_preferences(
    app: AppHandle,
    state: State<'_>,
) -> Result<Preferences, &'static str> {
    let mut desktop = state.lock().map_err(|_| LOAD)?;
    desktop.settings = Settings::load(&app)?;
    Ok(refresh_preferences(&app, desktop))
}

#[tauri::command]
pub fn set_desktop_preference(
    app: AppHandle,
    state: State<'_>,
    key: Key,
    value: bool,
) -> Result<Preferences, &'static str> {
    let mut desktop = state.lock().map_err(|_| SAVE)?;
    let mut next = desktop.settings.options;
    match key {
        Key::AutomaticUpdates => {
            desktop.updates.as_ref().ok_or(SAVE)?;
            next.automatic_updates = value;
            desktop.settings.set(next)?;
        }
        Key::StartAtLogin => {
            desktop.login.as_ref().map_err(|e| *e)?.set(value)?;
            desktop.startup_error = None;
        }
        Key::CloseToTray => {
            next.close_to_tray = value;
            desktop.settings.set(next)?;
        }
        Key::StartMinimized => {
            next.start_minimized = value;
            desktop.settings.set(next)?;
        }
    }
    let prefs = refresh_preferences(&app, desktop);
    let _ = app.emit(CHANGED, &prefs);
    Ok(prefs)
}

// A second launch can reach the socket before GTK creates the window.
// Record it on the receiving thread, before dispatching to the UI thread.
// In particular, do not send an initial IconicState to X11 when an explicit
// Open is already queued. A WM can finish that minimize after the restore.
#[derive(Default)]
pub struct PendingOpen(Mutex<Startup>);

#[derive(Default)]
enum Startup {
    #[default]
    Starting,
    Requested(String),
    Ready,
}

impl Startup {
    fn request(&mut self, token: Option<String>) -> Option<String> {
        let token = token.unwrap_or_default();
        match self {
            Self::Ready => Some(token),
            Self::Requested(_) if token.is_empty() => None,
            _ => {
                *self = Self::Requested(token);
                None
            }
        }
    }

    fn finish(&mut self) -> Option<String> {
        match std::mem::replace(self, Self::Ready) {
            Self::Requested(token) => Some(token),
            _ => None,
        }
    }
}

pub fn finish_startup(app: &AppHandle) -> Option<String> {
    app.state::<PendingOpen>().0.lock().unwrap().finish()
}

pub fn show(app: &AppHandle) {
    open(app, None);
}

pub fn open(app: &AppHandle, token: Option<String>) {
    let Some(token) = app.state::<PendingOpen>().0.lock().unwrap().request(token) else {
        return;
    };
    #[cfg(not(target_os = "linux"))]
    let _ = token;
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(window) = handle.get_webview_window("main") else {
            return;
        };
        if let Some(state) = handle.try_state::<Mutex<Desktop>>()
            && let Ok(mut desktop) = state.lock()
            && desktop.window == WindowState::Hidden
        {
            desktop.window = WindowState::Open;
        }
        #[cfg(target_os = "linux")]
        if let Ok(gtk) = window.gtk_window() {
            use gtk::prelude::*;
            // An Open can race the first X11 map even after setup. A WM
            // may still apply the initial IconicState after deiconify.
            // Withdraw that initial request and map the same native window
            // normally. Once focused (including from the dock), never
            // withdraw an already presented window on subsequent opens.
            if !gtk.gets_focus_on_map()
                && gtk.is_visible()
                && gtk.display().type_().name() == "GdkX11Display"
            {
                gtk.hide();
                gtk.deiconify();
            }
            gtk.set_accept_focus(true);
            gtk.set_focus_on_map(true);
            gtk.show_all();
            gtk.deiconify();
            if let Some(surface) = gtk.window() {
                if let Some(x11) = surface.downcast_ref::<gdkx11::X11Window>() {
                    // A DBus menu event is not a GTK event. GTK's last user
                    // time may predate interaction with the competing window.
                    gtk.add_events(gtk::gdk::EventMask::PROPERTY_CHANGE_MASK);
                    let time = gdkx11::x11_get_server_time(x11);
                    surface.raise();
                    gtk.present_with_time(time);
                    return;
                }
                if !token.is_empty() && !token.contains('\0') {
                    // GDK consumes this xdg-activation token for the existing
                    // surface. A second present would request an unrelated one.
                    surface.set_startup_id(&token);
                    return;
                }
            }
            gtk.present();
            return;
        }
        let _ = window.show();
        if window.is_minimized().unwrap_or(true) {
            let _ = window.unminimize();
        }
        let _ = window.set_focus();
    });
}

fn refresh_preferences(
    app: &AppHandle,
    mut desktop: std::sync::MutexGuard<'_, Desktop>,
) -> Preferences {
    let prefs = desktop.preferences();
    desktop.last_available = prefs.tray_available;
    let reveal = stranded(desktop.window, prefs.tray_available);
    drop(desktop);
    if reveal {
        show(app);
    }
    prefs
}

fn stranded(window: WindowState, available: bool) -> bool {
    // A minimized fallback remains accessible from the taskbar.
    !available && window == WindowState::Hidden
}

fn quit(app: &AppHandle) {
    // Ask the normal close listener to flush edits. A failed flush must
    // restore even a hidden window and clear the pending quit intent.
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Some(state) = app.try_state::<Mutex<Desktop>>() else {
        return;
    };
    let Ok(mut desktop) = state.lock() else {
        return;
    };
    let previous = std::mem::replace(&mut desktop.window, WindowState::Quitting);
    drop(desktop);
    // Hidden means either quiet startup or an already successful flush.
    // Another close request can be ignored while the first IPC reply is
    // pending in a hidden webview. Only an open editor needs another flush.
    let result = match previous {
        WindowState::Hidden => window.destroy(),
        WindowState::Open => window.close(),
        WindowState::Quitting => return,
    };
    if result.is_err() {
        cancel_window_close(app.clone(), state);
    }
}

#[tauri::command]
pub fn cancel_window_close(app: AppHandle, state: State<'_>) {
    if let Ok(mut desktop) = state.lock() {
        desktop.window = WindowState::Open;
    }
    show(&app);
}

fn should_hide(options: Options, available: bool, quitting: bool) -> bool {
    !quitting && options.close_to_tray && available
}

#[tauri::command]
pub fn finish_window_close(window: WebviewWindow, state: State<'_>) -> Result<(), String> {
    let mut desktop = state.lock().map_err(|_| SAVE)?;
    let hide = should_hide(
        desktop.settings.options,
        desktop.available(),
        desktop.window == WindowState::Quitting,
    );
    if hide {
        desktop.last_available = true;
        desktop.window = WindowState::Hidden;
    }
    drop(desktop);
    if hide {
        #[cfg(windows)]
        if window.is_minimized().unwrap_or(false) {
            // A taskbar close can precede the first restore, while Tao
            // still considers the natively minimized window hidden.
            use windows_sys::Win32::UI::WindowsAndMessaging::{SW_HIDE, ShowWindow};
            let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
            // SAFETY: this is the live window requesting its own close.
            unsafe {
                ShowWindow(hwnd, SW_HIDE);
            }
        }
        window.hide()
    } else {
        window.destroy()
    }
    .map_err(|e| e.to_string())
}

#[cfg(target_os = "linux")]
pub fn autostart() -> bool {
    std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--autostart")
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum InitialWindow {
    Normal,
    Hidden,
    Minimized,
}

fn initial_window(start_minimized: bool, tray_available: bool) -> InitialWindow {
    if !start_minimized {
        InitialWindow::Normal
    } else if tray_available {
        InitialWindow::Hidden
    } else {
        InitialWindow::Minimized
    }
}

// Called after the single-instance lock, before constructing the main window.
pub fn setup(app: &tauri::App) -> InitialWindow {
    let settings = Settings::load(app.handle()).unwrap_or(Settings {
        path: None,
        options: Options {
            start_minimized: false,
            close_to_tray: false,
            automatic_updates: false,
        },
    });
    let login = login::Login::new(app);
    let startup_error = login
        .as_ref()
        .ok()
        .and_then(|entry| entry.initialize().err());
    #[cfg(windows)]
    tray::menus(app.handle());
    let tray = tray::Tray::create(app.handle());
    let available = tray.as_ref().is_some_and(tray::Tray::available);
    let initial = initial_window(settings.options.start_minimized, available);
    let updates = updates::Updates::new(app);
    app.manage(Mutex::new(Desktop {
        generation: 0,
        updates,
        settings,
        login,
        startup_error,
        tray,
        last_available: available,
        window: if initial == InitialWindow::Hidden {
            WindowState::Hidden
        } else {
            WindowState::Open
        },
    }));
    initial
}

fn take_tray_retry(remaining: &mut u8, has_tray: bool, window: WindowState) -> bool {
    // An existing service follows panel availability itself, even without a host.
    if has_tray {
        *remaining = 0;
    }
    if *remaining == 0 || window == WindowState::Quitting {
        return false;
    }
    *remaining -= 1;
    true
}

pub fn watch(app: &AppHandle) {
    updates::watch(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut retries = TRAY_RETRIES;
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let state = app.state::<Mutex<Desktop>>();
            if cfg!(any(windows, target_os = "linux"))
                && retries > 0
                && state.try_lock().is_ok_and(|desktop| {
                    take_tray_retry(&mut retries, desktop.tray.is_some(), desktop.window)
                })
            {
                // Linux D-Bus setup may time out. Keep the fallback window
                // responsive and the desktop lock free while creating the tray.
                let handle = app.clone();
                if let Ok(Some(tray)) =
                    tauri::async_runtime::spawn_blocking(move || tray::Tray::create(&handle)).await
                    && let Ok(mut desktop) = state.lock()
                {
                    desktop.tray = Some(tray);
                }
            }
            let handle = app.clone();
            if app
                .run_on_main_thread(move || {
                    let state = handle.state::<Mutex<Desktop>>();
                    let Ok(desktop) = state.lock() else {
                        return;
                    };
                    let available = desktop.available();
                    if available == desktop.last_available {
                        return;
                    }
                    let prefs = refresh_preferences(&handle, desktop);
                    let _ = handle.emit(CHANGED, prefs);
                })
                .is_err()
            {
                break;
            }
        }
    });
}
