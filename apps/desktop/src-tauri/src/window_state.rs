// Keep only normal bounds and maximization. Physical pixels from a previous
// session (or a saved minimized/hidden flag) are unsafe on a different display.
use crate::desktop::InitialWindow;
use serde::{Deserialize, Serialize};
use std::{fs, path::Path, sync::Mutex};
use tauri::{
    LogicalSize, Manager, Monitor, PhysicalSize, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

#[derive(Debug, Deserialize, Serialize, PartialEq)]
struct State {
    // Logical pixels, relative to the monitor's work area for the position.
    width: f64,
    height: f64,
    placement: Option<Placement>,
    maximized: bool,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
struct Placement {
    monitor: (i32, i32),
    x: f64,
    y: f64,
}

fn load(path: &Path) -> Option<State> {
    let state: State = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    (state.width > 0. && state.height > 0.).then_some(state)
}

fn save(path: &Path, state: &State) -> std::io::Result<()> {
    let dir = path.parent().unwrap();
    fs::create_dir_all(dir)?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut file, state)?;
    file.persist(path)?;
    Ok(())
}

fn origin(monitor: &Monitor) -> (i32, i32) {
    (monitor.position().x, monitor.position().y)
}

// Allow room for the title bar when fitting a window to a short display.
// Work areas are physical pixels, GTK widget requests are already logical.
fn client_area(work: PhysicalSize<u32>, scale: f64) -> LogicalSize<f64> {
    const TITLE_BAR_ALLOWANCE: f64 = 48.;
    let size = work.to_logical::<f64>(scale);
    LogicalSize::new(
        size.width.floor().max(1.),
        (size.height.floor() - TITLE_BAR_ALLOWANCE).max(1.),
    )
}

fn minimum(target: LogicalSize<f64>, area: LogicalSize<f64>) -> LogicalSize<f64> {
    LogicalSize::new(target.width.min(area.width), target.height.min(area.height))
}

fn apply_minimum(window: &WebviewWindow, size: LogicalSize<f64>) -> tauri::Result<()> {
    // On Wayland, GTK counts client-side decorations towards the window
    // geometry hints. Give the webview container its own content minimum.
    #[cfg(target_os = "linux")]
    gtk::prelude::WidgetExt::set_size_request(
        &window.default_vbox()?,
        size.width as i32,
        size.height as i32,
    );
    window.set_min_size(Some(size))
}

// Keep the title bar reachable if a monitor was removed or its scale changed.
fn fit(size: f64, min: f64, available: f64, offset: f64) -> (f64, f64) {
    let size = size.clamp(min.min(available), available);
    (size, offset.clamp(0., available - size))
}

fn restore(
    app: &tauri::App,
    config: &mut tauri::utils::config::WindowConfig,
    state: &State,
    target: LogicalSize<f64>,
) -> LogicalSize<f64> {
    let placement = state.placement.as_ref();
    let monitors = app.available_monitors().unwrap_or_default();
    let primary = app.primary_monitor().ok().flatten();
    let monitor = placement
        .and_then(|p| monitors.iter().find(|m| origin(m) == p.monitor))
        .or(primary.as_ref())
        .or_else(|| monitors.first());
    let Some(monitor) = monitor else {
        return target;
    };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let size = client_area(area.size, scale);
    let min = minimum(target, size);
    config.min_width = Some(min.width);
    config.min_height = Some(min.height);
    let (width, x) = fit(
        state.width,
        min.width,
        size.width,
        placement.map_or(0., |p| p.x),
    );
    let (height, y) = fit(
        state.height,
        min.height,
        size.height,
        placement.map_or(0., |p| p.y),
    );
    config.width = width;
    config.height = height;
    config.maximized = state.maximized;
    if placement.is_some() {
        let start = area.position.to_logical::<f64>(scale);
        config.x = Some(start.x + x);
        config.y = Some(start.y + y);
    }
    min
}

fn capture(window: &WebviewWindow, state: &mut State, can_position: bool) -> tauri::Result<()> {
    if !window.is_visible()? || window.is_minimized()? || window.is_fullscreen()? {
        return Ok(());
    }
    state.maximized = window.is_maximized()?;
    if state.maximized {
        return Ok(());
    }
    let scale = window.scale_factor()?;
    // Wayland configure events can include the client-side title bar and
    // shadows. GTK's own logical size round-trips through set_default_size.
    #[cfg(target_os = "linux")]
    let size = {
        let (width, height) = gtk::prelude::GtkWindowExt::size(&window.gtk_window()?);
        tauri::LogicalSize::new(f64::from(width), f64::from(height))
    };
    #[cfg(not(target_os = "linux"))]
    let size = window.inner_size()?.to_logical::<f64>(scale);
    if size.width > 0. && size.height > 0. {
        state.width = size.width;
        state.height = size.height;
        if can_position && let Some(monitor) = window.current_monitor()? {
            let pos = window.outer_position()?;
            let start = monitor.work_area().position;
            state.placement = Some(Placement {
                monitor: origin(&monitor),
                x: (f64::from(pos.x) - f64::from(start.x)) / scale,
                y: (f64::from(pos.y) - f64::from(start.y)) / scale,
            });
        }
    }
    Ok(())
}

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "linux")]
    let can_position = {
        use gtk::prelude::*;
        gtk::gdk::set_program_class(crate::DESKTOP_ID);
        // Wayland compositors own global placement.
        gtk::gdk::Display::default()
            .is_some_and(|display| display.type_().name() == "GdkX11Display")
    };
    #[cfg(not(target_os = "linux"))]
    let can_position = true;
    let mut config = app.config().app.windows[0].clone();
    let path = app
        .path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("window-state.json"));
    let mut state = path.as_deref().and_then(load).unwrap_or(State {
        width: config.width,
        height: config.height,
        placement: None,
        maximized: config.maximized,
    });
    if !can_position {
        state.placement = None;
    }
    // Keep the configured floor independent of the last normal or maximized
    // bounds and of any temporary limit on a smaller monitor.
    let target = LogicalSize::new(
        config.min_width.unwrap_or(config.width),
        config.min_height.unwrap_or(config.height),
    );
    let initial = restore(app, &mut config, &state, target);
    #[cfg(all(target_os = "linux", dev))]
    if let Err(error) = crate::dev_launcher::register(crate::DESKTOP_ID) {
        eprintln!("Cannot register Launch Options development launcher: {error}");
    }
    let startup = crate::desktop::setup(app);
    #[cfg(target_os = "linux")]
    if startup != InitialWindow::Normal {
        use gtk::prelude::*;
        // Avoid activating a minimized surface with the primary Wayland
        // launch token. Explicit Open uses its own token.
        if gtk::gdk::Display::default().is_some_and(|d| d.type_().name() == "GdkWaylandDisplay") {
            gtk::Window::set_auto_startup_notification(false);
        }
    }
    // Build offscreen. Showing a normal window and minimizing it afterward
    // can briefly take focus or expose its contents.
    config.visible = false;
    config.focus = false;
    #[cfg(windows)]
    let first_restore = {
        // Start from the saved normal rectangle. Apply maximization when the
        // user restores from the taskbar, the tray or a second launch.
        if startup == InitialWindow::Minimized {
            config.maximized = false;
        }
        std::sync::atomic::AtomicBool::new(startup == InitialWindow::Minimized)
    };
    #[cfg(windows)]
    let restore_maximized = state.maximized;
    let window = WebviewWindowBuilder::from_config(app, &config)?.build()?;
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::*;
        // Tauri uses the first PNG as the window icon. Keep it small enough
        // for X11's _NET_WM_ICON and reuse it for GTK application windows.
        if let Some(icon) = window.gtk_window()?.icon() {
            gtk::Window::set_default_icon(&icon);
        }
    }
    apply_minimum(&window, initial)?;
    let applied = Mutex::new(initial);
    let state = Mutex::new(state);
    let main = window.clone();
    window.on_window_event(move |event| {
        #[cfg(windows)]
        if matches!(event, WindowEvent::Resized(_))
            && main.is_visible().unwrap_or(false)
            && !main.is_minimized().unwrap_or(true)
            && first_restore.swap(false, std::sync::atomic::Ordering::Relaxed)
        {
            // Synchronize Tao visibility after native taskbar activation.
            let _ = main.show();
            if restore_maximized {
                let _ = main.maximize();
                return;
            }
        }
        if matches!(
            event,
            WindowEvent::Moved(_)
                | WindowEvent::Resized(_)
                | WindowEvent::ScaleFactorChanged { .. }
                | WindowEvent::CloseRequested { .. }
        ) {
            if let Ok(Some(monitor)) = main.current_monitor() {
                let area = client_area(monitor.work_area().size, monitor.scale_factor());
                let next = minimum(target, area);
                // Setting bounds can itself dispatch a resize. Release the
                // lock and record the new request before calling the toolkit.
                let previous = std::mem::replace(&mut *applied.lock().unwrap(), next);
                if next != previous && apply_minimum(&main, next).is_err() {
                    *applied.lock().unwrap() = previous;
                }
            }
            let Some(path) = &path else { return };
            let mut state = state.lock().unwrap();
            let _ = capture(&main, &mut state, can_position);
            // The editor flushes before hiding or destroying this window.
            // Capture geometry on close, never from a hidden tray window.
            if matches!(event, WindowEvent::CloseRequested { .. }) {
                let _ = save(path, &state);
            }
        }
    });
    if let Some(token) = crate::desktop::finish_startup(app.handle()) {
        crate::desktop::open(app.handle(), Some(token));
    } else {
        match startup {
            InitialWindow::Normal => crate::desktop::show(app.handle()),
            InitialWindow::Minimized => start_minimized(&window)?,
            InitialWindow::Hidden => (),
        }
    }
    crate::desktop::watch(app.handle());
    Ok(())
}

#[cfg(target_os = "linux")]
fn start_minimized(window: &WebviewWindow) -> tauri::Result<()> {
    use gtk::prelude::*;
    let gtk = window.gtk_window()?;
    gtk.set_focus_on_map(false);
    if gtk.display().type_().name() == "GdkWaylandDisplay" {
        // Wayland only accepts set_minimized once GTK has created the
        // xdg_toplevel. Request it synchronously before the first frame.
        gtk.show_all();
        gtk.iconify();
    } else {
        // The taskbar can restore the window independently of our Open
        // handler. Retire the startup-only focus policy on that path too.
        gtk.connect_focus_in_event(|window, _| {
            window.set_focus_on_map(true);
            gtk::glib::Propagation::Proceed
        });
        gtk.iconify();
        gtk.show_all();
    }
    Ok(())
}

#[cfg(windows)]
fn start_minimized(window: &WebviewWindow) -> tauri::Result<()> {
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    let hwnd = window.hwnd()?.0;
    let mut placement = WINDOWPLACEMENT {
        length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    // Preserve the normal rectangle and avoid ShowWindow's first-call
    // STARTUPINFO override. SW_SHOWMINNOACTIVE keeps the current foreground.
    // SAFETY: the live main window and placement belong to this UI thread.
    unsafe {
        if GetWindowPlacement(hwnd, &mut placement) != 0 {
            placement.showCmd = SW_SHOWMINNOACTIVE as u32;
            if SetWindowPlacement(hwnd, &placement) != 0 {
                return Ok(());
            }
        }
        ShowWindow(hwnd, SW_SHOWMINNOACTIVE);
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn start_minimized(window: &WebviewWindow) -> tauri::Result<()> {
    window.minimize()?;
    window.show()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_visible_normal_bounds_and_clamps_to_a_changed_work_area() {
        assert_eq!(fit(1400., 1280., 1920., 50.), (1400., 50.));
        assert_eq!(fit(1400., 1280., 1536., 800.), (1400., 136.));
        assert_eq!(fit(2000., 1280., 1536., -200.), (1536., 0.));
        assert_eq!(fit(800., 1280., 1024., -300.), (1024., 0.));
    }

    #[test]
    fn minimum_is_the_configured_client_size_at_every_scale() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let main = &config["app"]["windows"][0];
        let target = LogicalSize::new(
            main["minWidth"].as_f64().unwrap(),
            main["minHeight"].as_f64().unwrap(),
        );
        assert_eq!(target, LogicalSize::new(1280., 720.));
        assert_eq!(main["width"], main["minWidth"]);
        assert_eq!(main["height"], main["minHeight"]);
        let full = client_area(PhysicalSize::new(2880, 1620), 1.5);
        let small = client_area(PhysicalSize::new(2048, 1400), 2.);
        assert_eq!(minimum(target, full), target);
        assert_eq!(minimum(target, small), LogicalSize::new(1024., 652.));
        assert_eq!(
            minimum(target, LogicalSize::new(1100., 900.)),
            LogicalSize::new(1100., 720.)
        );
        assert_eq!(
            minimum(target, LogicalSize::new(1500., 680.)),
            LogicalSize::new(1280., 680.)
        );
        assert_eq!(fit(1228., target.width, full.width, 0.).0, 1280.);
        assert_eq!(fit(631., target.height, full.height, 0.).0, 720.);
    }

    #[test]
    fn persists_normal_bounds_separately_from_maximization() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("config/window-state.json");
        assert!(load(&path).is_none());
        let mut state = State {
            width: 1440.,
            height: 900.,
            maximized: false,
            placement: Some(Placement {
                monitor: (-1920, 0),
                x: 80.,
                y: 40.,
            }),
        };
        save(&path, &state).unwrap();
        assert_eq!(load(&path).as_ref(), Some(&state));
        state.maximized = true;
        save(&path, &state).unwrap();
        assert_eq!(load(&path).as_ref(), Some(&state));
        for corrupt in ["{", "{}", r#"{"width":0,"height":-1,"maximized":true}"#] {
            fs::write(&path, corrupt).unwrap();
            assert!(load(&path).is_none());
        }
    }
}
