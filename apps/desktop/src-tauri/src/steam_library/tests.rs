#[cfg(all(windows, target_arch = "x86_64"))]
#[path = "windows_runner.rs"]
mod windows_runner;

use super::*;
use std::cell::Cell;
use tempfile::{TempDir, tempdir};

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
#[test]
#[ignore = "requires a running, signed-in Steam client, reads only"]
fn live_linux_read() {
    let steam = Steam::discover().unwrap();
    let snapshot = steam.snapshot().unwrap();
    assert!(
        snapshot.ipc_connected && snapshot.can_write,
        "{}",
        snapshot.ipc_status
    );
    assert_ne!(snapshot.active_user, 0);
    if let Some(game) = snapshot.games.first() {
        let current = steam
            .target_options(
                game.app_id,
                snapshot.active_user,
                game.shortcut_id.as_deref(),
            )
            .unwrap();
        assert!(
            current == game.launch_options,
            "Read changed after snapshot"
        );
    }
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn linux_fixture() -> (tempfile::TempDir, Steam<impl Fn() -> Result<State, String>>) {
    use crate::linux_ipc::Session;
    use std::{os::unix::fs::symlink, process::Command};

    let (_dir, fixture) = fixture();
    let root = fixture.root;
    let process = root.join("proc/123");
    fs::create_dir_all(&process).unwrap();
    fs::create_dir(root.join(".steam")).unwrap();
    symlink(&root, root.join(".steam/root")).unwrap();
    symlink(root.join("steamrt64/steam"), process.join("exe")).unwrap();
    fs::write(root.join(".steam/steam.pid"), "123\n").unwrap();
    fs::create_dir(root.join("linux64")).unwrap();
    let lib = root.join("linux64/steamclient.so");
    assert!(
        Command::new("cc")
            .args(["-shared", "-fPIC", "linux/mock.c", "-o"])
            .arg(&lib)
            .status()
            .unwrap()
            .success()
    );

    let steam = Steam {
        root: root.clone(),
        inspect: move || Ok(State::Linux(Session::detect(&process, &root).unwrap())),
    };
    (_dir, steam)
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
#[test]
fn linux_helper_edits_live_store_and_never_falls_back_to_writing_vdf() {
    let (_dir, steam) = linux_fixture();
    let root = &steam.root;
    let snapshot = steam.snapshot().unwrap();
    assert!(
        snapshot.ipc_connected && snapshot.can_write,
        "{}",
        snapshot.ipc_status
    );
    assert_eq!(snapshot.active_user, 42);
    assert_eq!(snapshot.ipc_status, "Connected. Changes apply immediately.");
    let catalog = crate::runner::Library(root.join(".dlo"));
    let mut edit = crate::runner::CatalogChange {
        active_user: 43,
        expected_settings: None,
        settings: r#"{"profiles":{},"launchOptions":[]}"#.into(),
    };
    assert!(steam.save_runner_catalog(&catalog, &edit).is_err());
    edit.active_user = 42;
    steam.save_runner_catalog(&catalog, &edit).unwrap();
    assert_eq!(snapshot.games[0].launch_options, "live");
    assert_eq!(steam.options(7, 42).unwrap(), "live");
    assert!(steam.options(7, 43).is_err());
    assert_eq!(steam.launch_id(7, Some(42), None).unwrap(), 7);
    assert!(steam.launch_id(7, Some(43), None).is_err());
    assert!(steam.save(7, 43, "new", "live").is_err());
    assert_eq!(steam.save(7, 42, "new", "old").unwrap_err(), STALE);
    for next in [
        "~/.dlo/run %command%",
        "env MSG=\"日本語\" %command%\n",
        "",
        "live",
    ] {
        assert_eq!(steam.save(7, 42, next, "live").unwrap().saved_value, next);
    }
    assert!(
        steam
            .save(7, 42, "fail", "live")
            .unwrap_err()
            .contains("flush")
    );
    assert!(
        steam
            .save(7, 42, "mismatch", "live")
            .unwrap_err()
            .contains("different")
    );
    fs::remove_file(root.join("linux64/steamclient.so")).unwrap();
    let snapshot = steam.snapshot().unwrap();
    assert!(!snapshot.can_write && !snapshot.ipc_connected);
    assert_eq!(snapshot.games[0].launch_options, "old");
    assert!(steam.save(7, 42, "new", "old").is_err());
    assert_eq!(fs::read_to_string(root.join(CONFIG)).unwrap(), SOURCE);
    assert!(!root.join(CONFIG).with_extension("vdf.bak").exists());
    assert_eq!(fs::read_dir(root.join(".cache")).unwrap().count(), 0);
}

const CONFIG: &str = "userdata/42/config/localconfig.vdf";
const LOGIN: &str = "config/loginusers.vdf";
const SOURCE: &str = concat!(
    "\u{feff}\"UserLocalConfigStore\"\r\n{\r\n",
    "// 日本語 { }\r\n\"Other\" \"LaunchOptions\"\r\n",
    "Software { Valve { Steam { Apps {\r\n",
    "7 { \"launchOPTIONS\" // notes\r\n \"old\" \"data\" \"}\" }\r\n",
    "8 { \"LaunchOptions\" \"keep\" }\r\n",
    "} } } } }\r\n"
);

fn fixture() -> (TempDir, Steam) {
    let dir = tempdir().unwrap();
    let root = dir.path().to_owned();
    for path in ["userdata/42/config", "config", "steamapps"] {
        fs::create_dir_all(root.join(path)).unwrap();
    }
    fs::write(root.join(CONFIG), SOURCE).unwrap();
    fs::write(
        root.join("steamapps/appmanifest_7.acf"),
        r#"AppState { AppID 7 name "Ω Game" installdir A SizeOnDisk 12 LastPlayed 10 }"#,
    )
    .unwrap();
    (
        dir,
        Steam {
            root,
            inspect: || Ok(State::Closed),
        },
    )
}

#[test]
fn scans_both_library_formats_deduplicates_and_checks_ids() {
    let (_dir, steam) = fixture();
    let other = steam.root.join("ゲーム Library");
    fs::create_dir_all(other.join("steamapps")).unwrap();
    for (id, actual) in [(7, 7), (8, 8), (9, 10), (228980, 228980)] {
        fs::write(
            other.join(format!("steamapps/appmanifest_{id}.acf")),
            format!("AppState {{ appid {actual} name A }}"),
        )
        .unwrap();
    }
    let path = other.to_string_lossy().replace('\\', "\\\\");
    for entry in [format!("\"{path}\""), format!("{{ path \"{path}\" }}")] {
        fs::write(
            steam.root.join("steamapps/libraryfolders.vdf"),
            format!("LibraryFolders {{ 1 {entry} }}"),
        )
        .unwrap();
        let snap = steam.snapshot().unwrap();
        assert_eq!(snap.active_user, 42);
        assert!(snap.can_write && !snap.ipc_connected);
        assert!(snap.ipc_status.starts_with("The store client is closed."));
        assert_eq!(
            snap.games.iter().map(|g| g.app_id).collect::<Vec<_>>(),
            [8, 7, 228980]
        );
        let game = &snap.games[1];
        assert_eq!(
            (&game.name[..], game.size_on_disk, game.last_played),
            ("Ω Game", 12, 10)
        );
        assert_eq!(snap.games[0].launch_options, "keep");
        assert_eq!(steam.options(8, 42).unwrap(), "keep");
        assert!(steam.options(9, 42).is_err());
    }
}

#[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
#[test]
fn managed_game_launch_rechecks_the_account_without_a_read_only_fallback() {
    let (_dir, mut steam) = fixture();
    assert_eq!(steam.launch_id(7, Some(42), None).unwrap(), 7);
    assert!(steam.launch_id(99, Some(42), None).is_err());
    for user in [0, 43] {
        assert_eq!(steam.launch_id(7, Some(user), None).unwrap_err(), CHANGED);
    }

    // The disk account still matches, but the client cannot be verified.
    steam.inspect = || Ok(State::Running);
    assert_eq!(steam.launch_id(7, Some(42), None).unwrap_err(), EXIT_STEAM);
    steam.inspect = || Err("unknown".into());
    assert_eq!(steam.launch_id(7, Some(42), None).unwrap_err(), "unknown");
    assert_eq!(steam.launch_id(7, None, None).unwrap(), 7);

    steam.inspect = || Ok(State::Closed);
    fs::create_dir(steam.root.join("userdata/43")).unwrap();
    assert!(steam.launch_id(7, Some(42), None).is_err());
    assert_eq!(steam.launch_id(7, None, None).unwrap(), 7);
}

#[test]
fn app_folder_uses_the_matching_manifest_and_library() {
    let (_dir, steam) = fixture();
    let primary = steam.root.join("steamapps/common/A");
    fs::create_dir_all(&primary).unwrap();
    let other = steam.root.join("Other Library");
    let second = other.join("steamapps/common/ゲーム & Friends");
    fs::create_dir_all(&second).unwrap();
    for id in [7, 8] {
        fs::write(
            other.join(format!("steamapps/appmanifest_{id}.acf")),
            format!(r#"AppState {{ appid {id} installdir "ゲーム & Friends" }}"#),
        )
        .unwrap();
    }
    let path = other.to_string_lossy().replace('\\', "\\\\");
    for entry in [format!("\"{path}\""), format!("{{ path \"{path}\" }}")] {
        fs::write(
            steam.root.join("steamapps/libraryfolders.vdf"),
            format!("LibraryFolders {{ 1 {entry} }}"),
        )
        .unwrap();
        assert_eq!(
            steam.app_folder(7).unwrap(),
            primary.canonicalize().unwrap()
        );
        assert_eq!(steam.app_folder(8).unwrap(), second.canonicalize().unwrap());
    }
    fs::remove_file(other.join("steamapps/appmanifest_8.acf")).unwrap();
    assert!(steam.app_folder(8).is_err());
}

#[test]
fn app_folder_rejects_bad_ids_paths_missing_directories_and_files() {
    let (_dir, steam) = fixture();
    let common = steam.root.join("steamapps/common");
    fs::create_dir_all(common.join("valid")).unwrap();
    fs::write(common.join("file"), b"").unwrap();
    assert!(steam.app_folder(0).is_err());
    assert!(steam.app_folder(7).is_err()); // Registered, but A is missing.
    let manifest = steam.root.join("steamapps/appmanifest_7.acf");
    fs::write(&manifest, "AppState { appid 8 installdir valid }").unwrap();
    assert!(steam.app_folder(7).is_err());
    for name in [
        "",
        " ",
        ".",
        "..",
        "file",
        "../common/valid",
        "./valid",
        r"..\valid",
        "/tmp",
        "C:valid",
    ] {
        fs::write(
            &manifest,
            format!(r#"AppState {{ appid 7 installdir "{name}" }}"#),
        )
        .unwrap();
        assert!(steam.app_folder(7).is_err(), "{name:?}");
    }
}

#[cfg(unix)]
#[test]
fn app_folder_rejects_links_outside_the_library() {
    use std::os::unix::fs::symlink;
    let (_dir, steam) = fixture();
    let outside = tempdir().unwrap();
    let common = steam.root.join("steamapps/common");
    fs::create_dir(&common).unwrap();
    symlink(outside.path(), common.join("A")).unwrap();
    assert!(steam.app_folder(7).is_err());

    fs::rename(&common, common.with_file_name("original")).unwrap();
    fs::create_dir(outside.path().join("A")).unwrap();
    symlink(outside.path(), common).unwrap();
    assert!(steam.app_folder(7).is_err());
}

#[test]
fn round_trip_unicode_escaping_backup_and_clear_preserve_unrelated_bytes() {
    let (_dir, steam) = fixture();
    let path = steam.root.join(CONFIG);
    let value = "  \"C:\\ゲーム\\bin\" %command% 😺\n\t\r ";
    let saved = steam.save(7, 42, value, "old").unwrap();
    assert_eq!(saved.app_id, 7);
    assert_eq!(
        saved.message,
        "Saved launch options for the next client session."
    );
    assert_eq!(saved.saved_value, value);
    assert_eq!(steam.options(7, 42).unwrap(), value);
    let edited = fs::read_to_string(&path).unwrap();
    assert_eq!(
        edited,
        SOURCE.replace("\"old\"", r#""  \"C:\\ゲーム\\bin\" %command% 😺\n\t\r ""#)
    );
    assert_eq!(
        fs::read_to_string(path.with_extension("vdf.bak")).unwrap(),
        SOURCE
    );
    assert_eq!(steam.save(7, 42, "", value).unwrap().saved_value, "");
    assert_eq!(steam.options(7, 42).unwrap(), "");
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        SOURCE
            .replace("\"launchOPTIONS\"", "")
            .replace("\"old\"", "")
    );
    assert_eq!(
        fs::read_to_string(path.with_extension("vdf.bak")).unwrap(),
        edited
    );
}

#[test]
fn inserts_missing_setting_app_and_ancestors() {
    let (_dir, steam) = fixture();
    for input in [
        "UserLocalConfigStore {}",
        "UserLocalConfigStore {Software {Valve {Steam {apps {}}}}}",
        "UserLocalConfigStore { Software { Valve { Steam { apps {7 { other yes }} } } } }",
    ] {
        fs::write(steam.root.join(CONFIG), input).unwrap();
        assert_eq!(steam.options(7, 42).unwrap(), "");
        steam.save(7, 42, "--test", "").unwrap();
        assert_eq!(steam.options(7, 42).unwrap(), "--test");
    }
}

#[test]
fn malformed_or_ambiguous_documents_are_never_rewritten() {
    let (_dir, steam) = fixture();
    for input in [
        "".to_string(),
        "Other {}".to_string(),
        "UserLocalConfigStore {foo}".to_string(),
        "UserLocalConfigStore {Software invalid}".to_string(),
        SOURCE.replace("\"old\"", "\"old"),
        SOURCE.replace("\"old\"", r#""old" "LaunchOptions" "two""#),
        SOURCE.replace("7 {", "7 {} 7 {"),
        SOURCE.replace("7 {", "7 { {"),
        SOURCE.replace("\"old\"", "{}"),
        format!("{SOURCE}}}"),
        format!("{SOURCE}\0"),
    ] {
        let path = steam.root.join(CONFIG);
        fs::write(&path, &input).unwrap();
        assert!(!steam.snapshot().unwrap().can_write, "{input}");
        assert!(steam.options(7, 42).is_err());
        assert!(steam.save(7, 42, "--new", "old").is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), input);
    }
    fs::write(steam.root.join(CONFIG), [0xff]).unwrap();
    assert!(steam.save(7, 42, "--new", "").is_err());
    fs::remove_file(steam.root.join(CONFIG)).unwrap();
    assert!(!steam.snapshot().unwrap().can_write);
}

#[test]
fn requires_unambiguous_account_and_detects_changes() {
    let (_dir, steam) = fixture();
    fs::create_dir_all(steam.root.join("userdata/43/config")).unwrap();
    let login = steam.root.join(LOGIN);
    assert_eq!(steam.snapshot().unwrap().active_user, 0);
    for input in [
        "users {76561197960265770 {} 76561197960265771 {}}",
        "users {76561197960265770 {MostRecent 1} 76561197960265771 {MostRecent 1}}",
        "users {broken {MostRecent 1}}",
    ] {
        fs::write(&login, input).unwrap();
        let snap = steam.snapshot().unwrap();
        assert!(!snap.can_write && snap.ipc_status.contains("Sign in"));
        assert!(steam.save(7, 42, "new", "old").is_err());
    }
    fs::write(
        &login,
        "users {76561197960265770 {mostrecent 1} 76561197960265771 {MostRecent 0}}",
    )
    .unwrap();
    assert_eq!(steam.snapshot().unwrap().active_user, 42);
    fs::write(&login, "users {76561197960265771 {}}").unwrap();
    assert_eq!(steam.snapshot().unwrap().active_user, 43);
    assert!(steam.options(7, 42).is_err());
    assert_eq!(steam.save(7, 42, "new", "old").unwrap_err(), CHANGED);
}

#[test]
fn rejects_stale_values_bad_ids_and_nul() {
    let (_dir, steam) = fixture();
    assert_eq!(steam.save(7, 42, "new", "stale").unwrap_err(), STALE);
    for (app, user) in [(0, 42), (99, 42), (7, 0), (7, 43)] {
        assert!(steam.options(app, user).is_err());
        assert!(steam.save(app, user, "new", "old").is_err());
    }
    assert!(steam.save(7, 42, "bad\0option", "old").is_err());
    assert_eq!(fs::read_to_string(steam.root.join(CONFIG)).unwrap(), SOURCE);
}

#[test]
fn refuses_running_unknown_and_starting_steam() {
    let (_dir, mut steam) = fixture();
    steam.inspect = || Ok(State::Running);
    let snap = steam.snapshot().unwrap();
    assert!(!snap.can_write && !snap.ipc_connected && snap.ipc_status.contains(EXIT_STEAM));
    assert_eq!(steam.options(7, 42).unwrap(), "old");
    assert!(steam.save(7, 42, "new", "old").is_err());
    steam.inspect = || Err("unknown".into());
    assert!(!steam.snapshot().unwrap().can_write);
    assert!(steam.save(7, 42, "new", "old").is_err());
    let started = Cell::new(false);
    let steam = Steam {
        root: steam.root,
        inspect: || {
            if started.replace(true) {
                Ok(State::Running)
            } else {
                Ok(State::Closed)
            }
        },
    };
    assert_eq!(steam.save(7, 42, "new", "old").unwrap_err(), EXIT_STEAM);
    assert_eq!(fs::read_to_string(steam.root.join(CONFIG)).unwrap(), SOURCE);
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[test]
fn authoritative_windows_live_read_never_substitutes_saved_options() {
    let (_dir, mut steam) = fixture();
    steam.inspect = || Ok(State::Live { pid: 123, user: 42 });
    let unavailable = |_| Err("Read failed.".into());
    let error = steam.windows_options(7, 42, true, unavailable).unwrap_err();
    assert!(error.contains("Read failed.") && error.contains(EXIT_STEAM));
    assert_eq!(
        steam.windows_options(7, 42, false, unavailable).unwrap(),
        "old"
    );
    for live in ["", "live"] {
        assert_eq!(
            steam
                .windows_options(7, 42, true, |pid| {
                    assert_eq!(pid, 123);
                    Ok(live.into())
                })
                .unwrap(),
            live
        );
    }
    for user in [0, 43] {
        assert_eq!(
            steam
                .windows_options(7, user, true, |_| panic!("unexpected IPC"))
                .unwrap_err(),
            CHANGED
        );
    }
    assert_eq!(fs::read_to_string(steam.root.join(CONFIG)).unwrap(), SOURCE);
}

#[cfg(all(windows, target_arch = "x86_64"))]
#[test]
fn authoritative_windows_disk_read_requires_a_closed_client_and_verified_account() {
    let (_dir, mut steam) = fixture();
    assert_eq!(steam.game_options(7, 42, true).unwrap(), "old");
    for (app, user) in [(7, 0), (7, 43), (99, 42)] {
        assert!(steam.game_options(app, user, true).is_err());
    }
    let path = steam.root.join(CONFIG);
    let original = path.metadata().unwrap().permissions();
    let mut read_only = original.clone();
    read_only.set_readonly(true);
    fs::set_permissions(&path, read_only).unwrap();
    assert!(steam.game_options(7, 42, true).is_err());
    assert_eq!(steam.options(7, 42).unwrap(), "old");
    fs::set_permissions(path, original).unwrap();

    steam.inspect = || Ok(State::Running);
    assert_eq!(steam.game_options(7, 42, true).unwrap_err(), EXIT_STEAM);
    assert_eq!(steam.target_options(7, 42, None).unwrap(), "old");
    steam.inspect = || Err("unknown".into());
    assert!(
        steam
            .game_options(7, 42, true)
            .unwrap_err()
            .contains(EXIT_STEAM)
    );
    assert_eq!(steam.target_options(7, 42, None).unwrap(), "old");

    let started = Cell::new(false);
    let steam = Steam {
        root: steam.root,
        inspect: || {
            Ok(if started.replace(true) {
                State::Running
            } else {
                State::Closed
            })
        },
    };
    assert_eq!(steam.game_options(7, 42, true).unwrap_err(), EXIT_STEAM);
    assert_eq!(fs::read_to_string(steam.root.join(CONFIG)).unwrap(), SOURCE);
}

#[test]
fn refuses_concurrent_change_to_unrelated_content_or_backup_error() {
    let (_dir, steam) = fixture();
    let path = steam.root.join(CONFIG);
    let config = LocalConfig::read(&steam.root, 42).unwrap();
    let external = SOURCE.replace("keep", "external");
    assert!(
        config
            .save(7, "new", || {
                fs::write(&path, &external).unwrap();
                Ok(())
            })
            .is_err()
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), external);
    let backup = path.with_extension("vdf.bak");
    fs::remove_file(&backup).unwrap();
    fs::create_dir(backup).unwrap();
    assert!(
        steam
            .save(7, 42, "new", "old")
            .unwrap_err()
            .contains("back up")
    );
    assert_eq!(fs::read_to_string(path).unwrap(), external);
}

#[test]
fn simultaneous_saves_cannot_both_overwrite_the_same_value() {
    let (_dir, steam) = fixture();
    std::thread::scope(|scope| {
        let first = scope.spawn(|| steam.save(7, 42, "first", "old"));
        let second = scope.spawn(|| steam.save(7, 42, "second", "old"));
        let results = [first.join().unwrap(), second.join().unwrap()];
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        assert_eq!(
            results.iter().find_map(|r| r.as_ref().err()).unwrap(),
            STALE
        );
    });
}

#[cfg(target_os = "linux")]
#[test]
fn finds_native_xdg_flatpak_and_detects_processes() {
    for sub in [
        ".steam/steam",
        ".steam/root",
        ".local/share/Steam",
        "xdg/Steam",
        ".var/app/com.valvesoftware.Steam/.local/share/Steam",
    ] {
        let home = tempdir().unwrap();
        let path = home.path().join(sub);
        fs::create_dir_all(path.join("steamapps")).unwrap();
        fs::create_dir_all(path.join("userdata")).unwrap();
        assert_eq!(
            platform::linux_path(home.path(), Some(&home.path().join("xdg"))).unwrap(),
            path
        );
    }
    let proc = tempdir().unwrap();
    fs::create_dir(proc.path().join("123")).unwrap();
    for (name, running) in [
        ("launch-options", false),
        ("steam\n", true),
        ("steamwebhelper", true),
    ] {
        fs::write(proc.path().join("123/comm"), name).unwrap();
        assert_eq!(
            matches!(platform::linux_state(proc.path()).unwrap(), State::Running),
            running
        );
    }
}

#[test]
fn respects_other_instances_lock() {
    let (_dir, steam) = fixture();
    let path = steam.root.join(CONFIG);
    let lock = fs::File::create(path.with_extension("vdf.launch-options.lock")).unwrap();
    lock.try_lock().unwrap();
    assert!(
        steam
            .save(7, 42, "new", "old")
            .unwrap_err()
            .contains("progress")
    );
    assert_eq!(fs::read_to_string(path).unwrap(), SOURCE);
}

#[cfg(unix)]
#[test]
fn respects_file_permissions_and_refuses_symlink_replacement() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let (_dir, steam) = fixture();
    let path = steam.root.join(CONFIG);
    fs::set_permissions(&path, fs::Permissions::from_mode(0o400)).unwrap();
    assert!(!steam.snapshot().unwrap().can_write);
    assert!(steam.save(7, 42, "new", "old").is_err());
    fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
    steam.save(7, 42, "new", "old").unwrap();
    assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o640);
    let moved = path.with_extension("original");
    fs::rename(&path, &moved).unwrap();
    symlink(&moved, &path).unwrap();
    assert!(!steam.snapshot().unwrap().can_write);
    assert!(steam.save(7, 42, "again", "new").is_err());
    assert!(path.is_symlink());
}

#[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
#[test]
fn runner_settings_recheck_the_command_after_preparation() {
    let (dir, fixture) = fixture();
    let root = dir.path().join(".dlo");
    #[cfg(target_os = "linux")]
    let library = crate::runner::Library(root.clone());
    #[cfg(windows)]
    let library = crate::runner::Library(dir.path().into());
    let config = dir.path().join(CONFIG);
    let steam = Steam {
        root: fixture.root,
        inspect: || {
            // Preparation creates the library only after the first target check.
            if root.exists() {
                fs::write(&config, SOURCE.replace("\"old\"", "\"external\"")).unwrap();
            }
            Ok(State::Closed)
        },
    };
    let change = crate::runner::Change {
        app_id: 7,
        shortcut_id: None,
        active_user: 42,
        expected_value: "old".into(),
        expected_settings: None,
        settings: r#"{"launchOptions":[],"profiles":{}}"#.into(),
        managed: false,
        #[cfg(target_os = "linux")]
        needs_recipe_runner: Some(false),
        originals: vec![],
    };
    assert_eq!(
        steam.save_runner_settings(&library, &change).unwrap_err(),
        STALE
    );
    assert!(!root.join("settings.json").exists());
    assert!(!root.join(".settings-pending.json").exists());
    assert_eq!(
        fs::read_to_string(&config).unwrap(),
        SOURCE.replace("\"old\"", "\"external\"")
    );
    assert!(!config.with_extension("vdf.bak").exists());
}

#[cfg(target_os = "linux")]
#[test]
fn runner_settings_guard_account_and_steam_value_before_offline_apply_and_reset() {
    let (dir, steam) = fixture();
    let library = crate::runner::Library(dir.path().join(".dlo"));
    let mut change = crate::runner::Change {
        app_id: 7,
        shortcut_id: None,
        active_user: 43,
        expected_value: "old".into(),
        expected_settings: None,
        settings: r#"{"launchOptions":[],"profiles":{"7":{"originalLaunchOptions":"old"}}}"#.into(),
        managed: true,
        needs_recipe_runner: Some(false),
        originals: vec!["old".into()],
    };
    assert!(steam.save_runner_settings(&library, &change).is_err());
    change.active_user = 42;
    change.expected_value = "stale".into();
    assert!(steam.save_runner_settings(&library, &change).is_err());
    assert!(!library.0.exists());
    change.expected_value = "old".into();
    steam.save_runner_settings(&library, &change).unwrap();
    assert_eq!(steam.options(7, 42).unwrap(), "old");
    let value = "~/.dlo/run %command%";
    library
        .before_apply(42, Some(&change.settings), value, false)
        .unwrap();
    steam.save(7, 42, value, "old").unwrap();
    assert_eq!(steam.options(7, 42).unwrap(), value);
    steam.save(7, 42, "", value).unwrap();
    assert_eq!(steam.options(7, 42).unwrap(), "");
}

#[cfg(target_os = "linux")]
#[test]
fn catalog_save_needs_no_installed_app_and_never_touches_steam_or_launcher() {
    let (dir, steam) = fixture();
    fs::remove_file(dir.path().join("steamapps/appmanifest_7.acf")).unwrap();
    let library = crate::runner::Library(dir.path().join(".dlo"));
    let mut change = crate::runner::CatalogChange {
        active_user: 43,
        expected_settings: None,
        settings: r#"{"profiles":{},"launchOptions":[],"environmentVariableMerges":[{"name":"A","delimiter":"+"}]}"#.into(),
    };
    assert!(steam.save_runner_catalog(&library, &change).is_err());
    assert!(!library.0.exists());
    change.active_user = 42;
    steam.save_runner_catalog(&library, &change).unwrap();
    assert!(steam.save_runner_catalog(&library, &change).is_err());
    let global: serde_json::Value =
        serde_json::from_slice(&fs::read(library.0.join("settings.json")).unwrap()).unwrap();
    assert_eq!(
        global,
        serde_json::json!({"_dloVersion":2, "launchOptions":[], "environmentVariableMerges":[{"name":"A","delimiter":"+"}]})
    );
    assert!(library.0.join("stores/steam/42/settings.json").is_file());
    assert!(!library.0.join("run").exists());
    assert_eq!(fs::read_to_string(dir.path().join(CONFIG)).unwrap(), SOURCE);
}

const SHORTCUTS: &str = "userdata/42/config/shortcuts.vdf";
const ID: u32 = 0xc000002a;

fn binary_shortcuts(dir: &Path, options: Option<&str>) -> Vec<u8> {
    let mut raw = b"\0shortcuts\0\x000\0\x02appid\0".to_vec();
    raw.extend(ID.to_le_bytes());
    raw.extend(b"\x01appname\0Game\0\x01Exe\0\"app name\"\0\x01StartDir\0");
    raw.extend(format!("\"{}\"\0", dir.display()).as_bytes());
    raw.extend(b"\x02LastPlayTime\0\x34\x12\0\0");
    // Opaque non-UTF8 metadata and unknown nested fields must survive untouched.
    raw.extend(b"\x01icon\0\xfe\xff\0\x00tags\0\x010\0RPG\0\x00nested\0\x07id\0abcdefgh\x08\x08");
    if let Some(value) = options {
        raw.extend(b"\x01LaunchOptions\0");
        raw.extend(value.as_bytes());
        raw.push(0);
    }
    raw.extend(b"\x08\x003\0\x02AppID\0\x00\x00\x00\xff\x01AppName\0Game\0\x01exe\0other\0\x01launchOPTIONS\0-old\0\x08\x08\x08");
    raw
}

fn seed_shortcuts(steam: &Steam) -> (PathBuf, String) {
    let path = steam.root.join(SHORTCUTS);
    fs::write(&path, binary_shortcuts(&steam.root, Some("-old"))).unwrap();
    let snap = steam.snapshot().unwrap();
    let game = snap.games.iter().find(|g| g.app_id == ID).unwrap();
    assert_eq!(game.last_played, 0x1234);
    assert_eq!(game.name, "Game");
    assert_eq!(game.launch_options, "-old");
    assert!(game.read_only_reason.is_none());
    assert_eq!(snap.games.len(), 3);
    (path, game.shortcut_id.clone().unwrap())
}

#[test]
fn shortcuts_roundtrip_preserves_every_other_byte_including_sibling_and_tags() {
    let (_dir, steam) = fixture();
    let (path, token) = seed_shortcuts(&steam);
    let id = Some(token.as_str());
    assert_eq!(
        steam.launch_id(ID, Some(42), id).unwrap(),
        0xc000002a02000000
    );
    assert!(steam.launch_id(ID, None, id).is_err());
    assert!(steam.launch_id(ID, Some(43), id).is_err());
    assert_eq!(
        steam.target_folder(ID, Some(42), id).unwrap(),
        steam.root.canonicalize().unwrap()
    );
    assert_eq!(steam.target_options(ID, 42, id).unwrap(), "-old");
    assert!(!path.with_extension("vdf.bak").exists());
    for (before, after) in [
        (Some("-old"), "先 \"a b\"\n+test"),
        (None, "-new"),
        (Some("有"), ""),
    ] {
        let bytes = binary_shortcuts(&steam.root, before);
        fs::write(&path, &bytes).unwrap();
        let result = steam
            .save_target(ID, 42, after, before.unwrap_or(""), id)
            .unwrap();
        assert_eq!(result.saved_value, after);
        assert_eq!(steam.target_options(ID, 42, id).unwrap(), after);
        assert_eq!(
            fs::read(&path).unwrap(),
            binary_shortcuts(&steam.root, Some(after))
        );
        assert_eq!(fs::read(path.with_extension("vdf.bak")).unwrap(), bytes);
    }
    assert_eq!(fs::read_to_string(steam.root.join(CONFIG)).unwrap(), SOURCE);
    assert!(!steam.root.join(CONFIG).with_extension("vdf.bak").exists());
}

#[test]
fn shortcut_guards_account_identity_and_expected_value_even_for_same_value_saves() {
    let (_dir, steam) = fixture();
    let (path, token) = seed_shortcuts(&steam);
    let id = Some(token.as_str());
    assert!(steam.save_target(ID, 42, "new", "-old", None).is_err());
    assert!(
        steam
            .save_target(ID, 42, "new", "-old", Some("stale"))
            .is_err()
    );
    assert!(steam.save_target(7, 42, "new", "old", id).is_err());
    assert!(steam.save_target(ID, 43, "-old", "-old", id).is_err());
    assert!(steam.save_target(ID, 42, "bad\0value", "-old", id).is_err());
    assert_eq!(
        steam.save_target(ID, 42, "new", "-stale", id).unwrap_err(),
        STALE
    );
    assert!(steam.target_options(ID, 0, id).is_err());
    let mut replaced = fs::read(&path).unwrap();
    let exe = replaced.windows(8).position(|w| w == b"app name").unwrap();
    replaced[exe] = b'X';
    fs::write(&path, &replaced).unwrap();
    assert!(steam.save_target(ID, 42, "new", "-old", id).is_err());
    assert!(steam.launch_id(ID, Some(42), id).is_err());
    assert!(steam.target_folder(ID, Some(42), id).is_err());
    assert_eq!(fs::read(&path).unwrap(), replaced);
    assert!(!path.with_extension("vdf.bak").exists());
}

#[test]
fn malformed_binary_never_hides_regular_apps_or_gets_rewritten() {
    let (_dir, steam) = fixture();
    let (path, token) = seed_shortcuts(&steam);
    let good = fs::read(&path).unwrap();
    let mut duplicate_id = good.clone();
    let sibling = good.windows(4).position(|w| w == [0, 0, 0, 255]).unwrap();
    duplicate_id[sibling..sibling + 4].copy_from_slice(&ID.to_le_bytes());
    let mut duplicate_field = good.clone();
    let end = good.len() - 3;
    duplicate_field.splice(end..end, b"\x01LaunchOptions\0conflict\0".iter().copied());
    let mut unknown = good.clone();
    unknown[14] = 0xef;
    for bytes in [
        vec![],
        good[..good.len() - 1].to_vec(),
        duplicate_id,
        duplicate_field,
        unknown,
        [good.as_slice(), b"extra"].concat(),
    ] {
        fs::write(&path, &bytes).unwrap();
        let snap = steam.snapshot().unwrap();
        assert!(snap.shortcut_warning.is_some());
        assert_eq!(snap.games.len(), 1);
        assert!(snap.can_write);
        assert!(
            steam
                .save_target(ID, 42, "new", "-old", Some(&token))
                .is_err()
        );
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
}

#[test]
fn shortcuts_reject_live_and_mid_save_client_start_or_concurrent_edits() {
    let (_dir, mut steam) = fixture();
    let (path, token) = seed_shortcuts(&steam);
    let id = Some(token.as_str());
    let original = fs::read(&path).unwrap();
    steam.inspect = || Ok(State::Running);
    let snapshot = steam.snapshot().unwrap();
    let shortcut = snapshot
        .games
        .iter()
        .find(|game| game.app_id == ID)
        .unwrap();
    assert_eq!(shortcut.read_only_reason.as_deref(), Some(shortcuts::LIVE));
    assert_eq!(steam.target_options(ID, 42, id).unwrap(), "-old");
    assert_eq!(
        steam.save_target(ID, 42, "new", "-old", id).unwrap_err(),
        shortcuts::LIVE
    );
    #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
    assert!(steam.validate_history(ID, 42, id, true).is_err());
    let started = Cell::new(false);
    let changing = Steam {
        root: steam.root.clone(),
        inspect: || {
            Ok(if started.replace(true) {
                State::Running
            } else {
                State::Closed
            })
        },
    };
    assert!(changing.save_target(ID, 42, "new", "-old", id).is_err());
    assert_eq!(fs::read(&path).unwrap(), original);
    let file = shortcuts::File::read(&steam.root, 42).unwrap().unwrap();
    let entry = file.find(&steam.root, 42, ID, &token).unwrap();
    let external = binary_shortcuts(&steam.root, Some("external"));
    assert!(
        file.save(entry, "new", || {
            fs::write(&path, &external).unwrap();
            Ok(())
        })
        .is_err()
    );
    assert_eq!(fs::read(&path).unwrap(), external);
}

#[cfg(unix)]
#[test]
fn shortcuts_refuse_read_only_files_and_symbolic_links() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let (_dir, steam) = fixture();
    let (path, token) = seed_shortcuts(&steam);
    fs::set_permissions(&path, fs::Permissions::from_mode(0o400)).unwrap();
    assert!(
        steam
            .save_target(ID, 42, "new", "-old", Some(&token))
            .is_err()
    );
    let original = path.with_extension("real");
    fs::rename(&path, &original).unwrap();
    symlink(&original, &path).unwrap();
    assert!(steam.snapshot().unwrap().shortcut_warning.is_some());
    assert!(
        steam
            .save_target(ID, 42, "new", "-old", Some(&token))
            .is_err()
    );
    assert_eq!(
        fs::read(original).unwrap(),
        binary_shortcuts(&steam.root, Some("-old"))
    );
}

#[cfg(target_os = "linux")]
#[test]
fn manual_shortcut_apply_runs_packaged_override_with_original_args_and_logs() {
    use std::process::Command;
    let (dir, steam) = fixture();
    let (path, token) = seed_shortcuts(&steam);
    let library = crate::runner::Library(dir.path().join(".dlo"));
    let original = "run --branch=stable org.test.App @@u \"a b\" @@";
    fs::write(&path, binary_shortcuts(&steam.root, Some(original))).unwrap();
    let next = serde_json::json!({
        "profiles": {ID.to_string(): {
            "originalLaunchOptions":original,
            "state":{"flag":true},
            "overrideCommandEnabled":true,
            "overrideCommand":"/usr/bin/echo 'custom base'",
            "disableAutoManageLaunchOptions":true
        }},
        "launchOptions":[{"id":"flag","on":"-flag","off":""}]
    });
    let mut change = crate::runner::Change {
        app_id: ID,
        active_user: 42,
        shortcut_id: None,
        expected_value: original.into(),
        expected_settings: None,
        settings: next.to_string(),
        managed: true,
        needs_recipe_runner: Some(false),
        originals: vec![original.into()],
    };
    assert!(steam.save_runner_settings(&library, &change).is_err());
    change.shortcut_id = Some(token.clone());
    let live = Steam {
        root: steam.root.clone(),
        inspect: || Ok(State::Running),
    };
    assert!(live.save_runner_settings(&library, &change).is_err());
    assert!(!library.0.exists());
    steam.save_runner_settings(&library, &change).unwrap();
    assert_eq!(
        steam.target_options(ID, 42, Some(&token)).unwrap(),
        original
    );
    assert_eq!(
        library
            .history(42, ID, crate::runner::History::List)
            .unwrap()
            .len(),
        1
    );
    let command = "~/.dlo/run %command%";
    library
        .before_apply(42, Some(&change.settings), command, true)
        .unwrap();
    steam
        .save_target(ID, 42, command, original, Some(&token))
        .unwrap();
    assert_eq!(steam.target_options(ID, 42, Some(&token)).unwrap(), command);
    let output = Command::new(library.0.join("run"))
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", dir.path())
        .env("SteamID", "76561197960265770")
        .env("SteamAppId", ID.to_string())
        .args(["/usr/bin/echo", "unused"])
        .output()
        .unwrap();
    assert!(output.status.success());
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        "custom base run --branch=stable org.test.App @@u a b @@ -flag\n"
    );
    let log = fs::read_to_string(library.0.join("debug.log")).unwrap();
    assert!(log.contains(&format!("AppID: {ID}")));
    assert!(log.contains("01: custom base") && log.contains("06: a b"));
    steam
        .save_target(ID, 42, original, command, Some(&token))
        .unwrap();
    assert_eq!(
        fs::read(path).unwrap(),
        binary_shortcuts(&steam.root, Some(original))
    );
}

// The regular account IPC uses linux/mock.c. App details come from a second,
// process-local synthetic server. Its live value intentionally differs from disk.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
#[test]
fn live_shortcuts_use_the_authenticated_client() {
    let (_dir, steam) = linux_fixture();
    use crate::shortcuts::live::tests::{serve, serve_sequence};
    use serde_json::json;
    let path = steam.root.join(SHORTCUTS);
    let bytes = binary_shortcuts(&steam.root, Some("-disk"));
    fs::write(&path, &bytes).unwrap();
    let (snap, args) = serve(json!([{"value":"-live"},{"error":"identity"}]), || {
        steam.snapshot().unwrap()
    });
    assert_eq!(args["account"], "76561197960265770");
    assert_eq!(args["entries"][0]["id"], ID);
    assert_eq!(args["entries"][0]["exe"], "\"app name\"");
    assert!(args["change"].is_null());
    let game = snap.games.iter().find(|g| g.app_id == ID).unwrap();
    assert!(game.read_only_reason.is_none());
    assert_eq!(game.launch_options, "-live");
    assert_eq!(
        snap.games
            .iter()
            .find(|g| g.app_id == 0xff000000)
            .unwrap()
            .read_only_reason
            .as_deref(),
        Some(shortcuts::CHANGED)
    );
    let token = game.shortcut_id.as_deref();
    let (unavailable, _) = serve(json!([]), || steam.snapshot().unwrap());
    let readonly = unavailable.games.iter().find(|g| g.app_id == ID).unwrap();
    let plain = readonly.shortcut_id.as_deref();
    assert_eq!(readonly.read_only_reason.as_deref(), Some(shortcuts::LIVE));
    assert_eq!(steam.target_options(ID, 42, plain).unwrap(), "-disk");
    assert!(steam.save_target(ID, 42, "new", "-disk", plain).is_err());
    let (read, _) = serve(json!([{"value":"-live"}]), || {
        steam.target_options(ID, 42, token).unwrap()
    });
    assert_eq!(read, "-live");
    assert!(steam.save_target(ID, 43, "new", "-live", token).is_err());
    let library = crate::runner::Library(steam.root.join("live-settings"));
    let change = crate::runner::Change {
        app_id: ID,
        active_user: 42,
        shortcut_id: game.shortcut_id.clone(),
        expected_value: "-live".into(),
        expected_settings: None,
        settings: json!({"launchOptions":[],"profiles":{ID.to_string():{"originalLaunchOptions":"-live"}}})
            .to_string(),
        managed: false,
        needs_recipe_runner: Some(false),
        originals: vec!["-live".into()],
    };
    let (stale, _) = serve(json!([{"error":"stale"}]), || {
        steam.save_runner_settings(&library, &change)
    });
    assert_eq!(stale.unwrap_err(), STALE);
    assert!(!library.0.exists());
    // Validate before preparation, before backing up Original and before commit.
    let live = |_: &serde_json::Value| json!([{"value":"-live"}]);
    let (saved, checks) =
        serve_sequence([live; 3], || steam.save_runner_settings(&library, &change));
    saved.unwrap();
    for check in checks {
        assert_eq!(check["change"], json!({"expected":"-live","value":"-live"}));
    }
    assert_eq!(
        library
            .history(42, ID, crate::runner::History::List)
            .unwrap()
            .len(),
        1
    );
    serve(json!([{"value":"-live"}]), || {
        steam.validate_history(ID, 42, token, true).unwrap()
    });
    for (response, error) in [
        (json!({"error":"stale"}), STALE),
        (json!({"error":"identity"}), shortcuts::CHANGED),
        (json!({"error":"account"}), CHANGED),
        (json!({"error":"unconfirmed"}), "did not confirm"),
        (json!({"value":"-other"}), "did not confirm"),
    ] {
        let (result, _) = serve(json!([response]), || {
            steam.save_target(ID, 42, "-next", "-live", token)
        });
        assert!(result.unwrap_err().contains(error));
    }
    for value in ["~/.dlo/run %command%", "", "\" ' ) ; $() \n日本語"] {
        let (result, args) = serve(json!([{"value":value}]), || {
            steam.save_target(ID, 42, value, "-live", token).unwrap()
        });
        assert_eq!(result.saved_value, value);
        assert!(result.message.contains("in the store client"));
        assert_eq!(args["change"], json!({"expected":"-live","value":value}));
        assert_eq!(args["entries"].as_array().unwrap().len(), 1);
    }
    let closed = Steam {
        root: steam.root.clone(),
        inspect: || Ok(State::Closed),
    };
    assert!(closed.save_target(ID, 42, "-new", "-disk", token).is_err());
    assert_eq!(fs::read(&path).unwrap(), bytes);
    assert!(!path.with_extension("vdf.bak").exists());
    assert_eq!(fs::read_to_string(steam.root.join(CONFIG)).unwrap(), SOURCE);
}
