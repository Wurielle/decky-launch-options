use super::*;

#[test]
fn preference_generations_order_snapshots_even_when_values_repeat() {
    let mut desktop = Desktop {
        generation: 0,
        settings: Settings {
            path: None,
            options: Options::default(),
        },
        updates: None,
        login: Err("unavailable"),
        startup_error: None,
        tray: None,
        last_available: false,
        window: WindowState::Open,
    };
    let first = desktop.preferences();
    let second = desktop.preferences();
    desktop.settings.options.start_minimized = false;
    desktop.settings.options.close_to_tray = false;
    let saved = desktop.preferences();
    let first = serde_json::to_value(first).unwrap();
    assert_eq!(first["generation"], 1);
    assert_eq!(first["startMinimized"], true);
    assert!(first.get("showTrayIcon").is_none());
    assert_eq!(first["trayAvailable"], false);
    assert_eq!(first["trayError"], TRAY_ERROR);
    assert_eq!(second.generation, 2);
    assert_eq!(saved.generation, 3);
    assert!(second.start_minimized && !saved.start_minimized);
    assert_eq!(saved.tray_error, Some(TRAY_ERROR));
    assert!(desktop.window == WindowState::Open);
    assert!(second.close_to_tray && !saved.close_to_tray);
}

#[test]
fn fresh_launch_uses_the_start_preference_and_tray_availability() {
    assert_eq!(initial_window(true, true), InitialWindow::Hidden);
    assert_eq!(initial_window(true, false), InitialWindow::Minimized);
    assert_eq!(initial_window(false, true), InitialWindow::Normal);
    assert_eq!(initial_window(false, false), InitialWindow::Normal);
}

#[test]
fn failed_tray_creation_retries_until_recovery_or_exhaustion() {
    let mut retries = TRAY_RETRIES;
    for _ in 0..TRAY_RETRIES {
        assert!(take_tray_retry(&mut retries, false, WindowState::Open));
    }
    assert!(!take_tray_retry(&mut retries, false, WindowState::Open));

    let mut retries = TRAY_RETRIES;
    assert!(!take_tray_retry(&mut retries, false, WindowState::Quitting));
    assert!(take_tray_retry(&mut retries, false, WindowState::Open));
    // Keep an existing tray service even while the panel is unavailable.
    assert!(!take_tray_retry(&mut retries, true, WindowState::Open));
    assert_eq!(retries, 0);
}

#[test]
fn losing_the_tray_only_reveals_a_hidden_window() {
    assert!(stranded(WindowState::Hidden, false));
    assert!(!stranded(WindowState::Hidden, true));
    assert!(!stranded(WindowState::Open, false));
    assert!(!stranded(WindowState::Quitting, false));
}

#[test]
fn closing_requires_a_live_icon_and_quit_always_exits() {
    for start_minimized in [false, true] {
        for close_to_tray in [false, true] {
            let options = Options {
                start_minimized,
                close_to_tray,
                ..Options::default()
            };
            assert!(!should_hide(options, true, true));
            assert!(!should_hide(options, false, false));
            assert_eq!(should_hide(options, true, false), close_to_tray);
        }
    }
}

#[test]
fn tray_preferences_survive_restart_and_refuse_external_changes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("desktop-preferences.json");
    let load = || Settings::read(Some(path.clone()));
    let mut current = load().unwrap();
    assert!(current.options.start_minimized && current.options.close_to_tray);
    assert!(!path.exists());
    let off = Options {
        start_minimized: false,
        close_to_tray: true,
        ..Options::default()
    };
    current.set(off).unwrap();
    let mut reopened = load().unwrap();
    assert_eq!(reopened.options, off);
    reopened.set(Options::default()).unwrap();
    assert_eq!(current.set(off).unwrap_err(), SAVE);
    assert_eq!(load().unwrap().options, Options::default());
    for corrupt in ["{", r#"{"startMinimized":"yes","closeToTray":true}"#] {
        fs::write(&path, corrupt).unwrap();
        assert!(matches!(load(), Err(LOAD)));
        assert!(reopened.set(off).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), corrupt);
    }
    fs::write(&path, serde_json::to_string(&off).unwrap()).unwrap();
    assert_eq!(load().unwrap().options, off);
}

#[test]
fn legacy_icon_opt_out_does_not_opt_out_of_hidden_startup() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("desktop-preferences.json");
    let old = r#"{"showTrayIcon":false,"closeToTray":false,"automaticUpdates":false}"#;
    fs::write(&path, old).unwrap();
    let mut settings = Settings::read(Some(path.clone())).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), old);
    assert!(settings.options.start_minimized);
    assert!(!settings.options.close_to_tray);
    assert!(!settings.options.automatic_updates);
    let key: Key = serde_json::from_str(r#""startMinimized""#).unwrap();
    assert!(matches!(key, Key::StartMinimized));
    settings
        .set(Options {
            start_minimized: false,
            ..settings.options
        })
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&fs::read(&path).unwrap()).unwrap(),
        serde_json::json!({"startMinimized":false,"closeToTray":false,"automaticUpdates":false})
    );
    assert_eq!(
        Settings::read(Some(path)).unwrap().options,
        settings.options
    );
}

#[test]
fn keeps_read_only_preferences_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("desktop-preferences.json");
    let mut settings = Settings::read(Some(path.clone())).unwrap();
    settings.set(Options::default()).unwrap();
    let original = path.metadata().unwrap().permissions();
    let mut read_only = original.clone();
    read_only.set_readonly(true);
    fs::set_permissions(&path, read_only).unwrap();
    let changed = Options {
        close_to_tray: false,
        ..Options::default()
    };
    assert_eq!(settings.set(changed), Err(SAVE));
    assert_eq!(settings.options, Options::default());
    fs::set_permissions(&path, original).unwrap();
    assert_eq!(
        Settings::read(Some(path)).unwrap().options,
        Options::default()
    );
}

#[test]
fn existing_settings_default_to_checks_and_preserve_an_opt_out() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    fs::write(&path, r#"{"showTrayIcon":false,"closeToTray":true}"#).unwrap();
    let mut settings = Settings::read(Some(path.clone())).unwrap();
    assert!(settings.options.automatic_updates);
    settings
        .set(Options {
            automatic_updates: false,
            ..settings.options
        })
        .unwrap();
    assert!(
        !Settings::read(Some(path))
            .unwrap()
            .options
            .automatic_updates
    );
}

#[test]
fn startup_opens_override_minimization_once_and_keep_the_latest_activation_token() {
    let mut normal = Startup::default();
    assert_eq!(normal.finish(), None);
    assert_eq!(normal.request(None).as_deref(), Some(""));

    let mut early = Startup::default();
    assert_eq!(early.request(None), None);
    assert_eq!(early.finish().as_deref(), Some(""));
    assert_eq!(early.finish(), None);

    let mut burst = Startup::default();
    assert_eq!(burst.request(Some("first".into())), None);
    assert_eq!(burst.request(Some("second".into())), None);
    assert_eq!(burst.request(Some(String::new())), None);
    assert_eq!(burst.finish().as_deref(), Some("second"));
    assert_eq!(burst.request(Some("late".into())).as_deref(), Some("late"));
}
