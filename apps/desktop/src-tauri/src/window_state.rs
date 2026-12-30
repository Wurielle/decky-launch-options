// Keep only normal bounds and maximization. Physical pixels from a previous
// session (or a saved minimized/hidden flag) are unsafe on a different display.
use serde::{Deserialize, Serialize};
use std::{fs, path::Path, sync::Mutex};
use tauri::{Manager, Monitor, WebviewWindow, WebviewWindowBuilder, WindowEvent};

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

// Keep the title bar reachable if a monitor was removed or its scale changed.
fn fit(size: f64, min: f64, available: f64, offset: f64) -> (f64, f64) {
    let size = size.clamp(min, available.max(min));
    (size, offset.clamp(0., (available - size).max(0.)))
}

fn restore(app: &tauri::App, config: &mut tauri::utils::config::WindowConfig, state: &State) {
    let placement = state.placement.as_ref();
    let monitors = app.available_monitors().unwrap_or_default();
    let primary = app.primary_monitor().ok().flatten();
    let monitor = placement
        .and_then(|p| monitors.iter().find(|m| origin(m) == p.monitor))
        .or(primary.as_ref())
        .or_else(|| monitors.first());
    let Some(monitor) = monitor else { return };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let size = area.size.to_logical::<f64>(scale);
    let (width, x) = fit(
        state.width,
        config.min_width.unwrap_or(1.),
        size.width,
        placement.map_or(0., |p| p.x),
    );
    let (height, y) = fit(
        state.height,
        config.min_height.unwrap_or(1.),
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
    restore(app, &mut config, &state);
    #[cfg(all(target_os = "linux", dev))]
    if let Err(error) = crate::dev_launcher::register(crate::DESKTOP_ID) {
        eprintln!("Cannot register Launch Options development launcher: {error}");
    }
    if crate::desktop::setup(app) {
        config.visible = false;
    }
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
    crate::desktop::watch(app.handle());
    let Some(path) = path else { return Ok(()) };
    let state = Mutex::new(state);
    let main = window.clone();
    window.on_window_event(move |event| {
        if matches!(
            event,
            WindowEvent::Moved(_)
                | WindowEvent::Resized(_)
                | WindowEvent::ScaleFactorChanged { .. }
                | WindowEvent::CloseRequested { .. }
        ) {
            let mut state = state.lock().unwrap();
            let _ = capture(&main, &mut state, can_position);
            // The editor flushes before hiding or destroying this window.
            // Capture geometry on close, never from a hidden tray window.
            if matches!(event, WindowEvent::CloseRequested { .. }) {
                let _ = save(&path, &state);
            }
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_visible_normal_bounds_and_clamps_to_a_changed_work_area() {
        assert_eq!(fit(1400., 1280., 1920., 50.), (1400., 50.));
        assert_eq!(fit(1400., 1280., 1536., 800.), (1400., 136.));
        assert_eq!(fit(2000., 1280., 1536., -200.), (1536., 0.));
        assert_eq!(fit(800., 1280., 1024., -300.), (1280., 0.));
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
