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
    desktop.settings.options.close_to_tray = false;
    let saved = desktop.preferences();
    assert_eq!(serde_json::to_value(first).unwrap()["generation"], 1);
    assert_eq!(second.generation, 2);
    assert_eq!(saved.generation, 3);
    assert!(second.close_to_tray && !saved.close_to_tray);
}

#[test]
fn only_login_with_a_usable_tray_skips_taskbar_startup() {
    assert!(!start_in_tray(false, true));
    assert!(!start_in_tray(false, false));
    assert!(!start_in_tray(true, false));
    assert!(start_in_tray(true, true));
}

#[test]
fn closing_requires_a_live_icon_and_quit_always_exits() {
    for show_tray_icon in [false, true] {
        for close_to_tray in [false, true] {
            let options = Options {
                show_tray_icon,
                close_to_tray,
                ..Options::default()
            };
            assert!(!should_hide(options, true, true));
            assert!(!should_hide(options, false, false));
            assert_eq!(
                should_hide(options, true, false),
                show_tray_icon && close_to_tray
            );
        }
    }
}

#[test]
fn tray_preferences_survive_restart_and_refuse_external_changes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("desktop-preferences.json");
    let load = || Settings::read(Some(path.clone()));
    let mut current = load().unwrap();
    assert!(current.options.show_tray_icon && current.options.close_to_tray);
    assert!(!path.exists());
    let off = Options {
        show_tray_icon: false,
        close_to_tray: true,
        ..Options::default()
    };
    current.set(off).unwrap();
    let mut reopened = load().unwrap();
    assert_eq!(reopened.options, off);
    reopened.set(Options::default()).unwrap();
    assert_eq!(current.set(off).unwrap_err(), SAVE);
    assert_eq!(load().unwrap().options, Options::default());
    fs::write(&path, "{").unwrap();
    assert!(matches!(load(), Err(LOAD)));
    assert!(reopened.set(off).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "{");
    fs::write(&path, serde_json::to_string(&off).unwrap()).unwrap();
    assert_eq!(load().unwrap().options, off);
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
