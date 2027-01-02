use super::*;
use crate::runner::{CatalogChange, Change, History, Library};
use serde_json::{Value, json};
use std::os::windows::process::CommandExt;
use std::process::Command;

const EMPTY: &str = r#"{"launchOptions":[],"profiles":{}}"#;
const SETTINGS: &str = r#"{"launchOptions":[],"profiles":{"7":{"originalLaunchOptions":"old"}}}"#;

fn edit() -> Change {
    serde_json::from_value(json!({
        "appId": 7, "activeUser": 42, "expectedValue": "old",
        "expectedSettings": null, "managed": true, "needsRecipeRunner": false,
        "originals": ["old"], "settings": SETTINGS
    }))
    .unwrap()
}

fn snapshot(library: &Library, user: u32) -> Value {
    serde_json::to_value(library.snapshot(user).unwrap()).unwrap()
}

#[test]
fn discovery_keeps_games_without_an_account_and_validates_read_only_fallback() {
    let (_dir, steam) = fixture();
    assert!(steam.snapshot().unwrap().uses_runner);
    let unavailable = Steam {
        root: steam.root.clone(),
        inspect: || Err("Unavailable".into()),
    };
    let snapshot = unavailable.snapshot().unwrap();
    assert!(!snapshot.can_write && snapshot.uses_runner);
    unavailable.validate_runner_user(42, false).unwrap();
    assert!(unavailable.validate_runner_user(42, true).is_err());
    assert!(unavailable.validate_runner_user(43, false).is_err());
    fs::create_dir(steam.root.join("userdata/43")).unwrap();
    let snapshot = steam.snapshot().unwrap();
    assert!(!snapshot.can_write && !snapshot.uses_runner);
    assert_eq!(snapshot.active_user, 0);
    assert_eq!(snapshot.games[0].app_id, 7);
    assert!(steam.validate_runner_user(0, false).is_err());
    assert!(steam.validate_runner_user(42, false).is_err());
}

#[test]
fn managed_edit_checks_both_snapshots_and_launches_the_exact_windows_command() {
    let (dir, steam) = fixture();
    let home = dir.path().join("Test Profile ü !");
    fs::create_dir(&home).unwrap();
    let library = Library(home.clone());
    let first = snapshot(&library, 42);
    assert_eq!(first["activeUser"], 42);
    assert_eq!(first["home"], home.to_str().unwrap());
    assert_eq!(first["ready"], false);
    assert_eq!(first["settings"], Value::Null);
    assert!(library.history(42, 7, History::List).unwrap().is_empty());
    assert!(!home.join(".dlo").exists());
    let command = first["windowsCommand"].as_str().unwrap();
    let (exe, args) = command
        .strip_prefix('"')
        .unwrap()
        .split_once("\" ")
        .unwrap();
    assert!(Path::new(exe).is_absolute() && exe.ends_with(r"\cmd.exe"));
    assert_eq!(
        args,
        format!(
            r#"/d /v:off /s /c ""{}\.dlo\run.cmd" %command%""#,
            home.display()
        )
    );

    let mut change = edit();
    change.active_user = 43;
    assert!(steam.save_runner_settings(&library, &change).is_err());
    change.active_user = 42;
    change.expected_value = "stale".into();
    assert!(steam.save_runner_settings(&library, &change).is_err());
    assert!(!home.join(".dlo").exists());
    change.expected_value = "old".into();

    // Failed setup preserves user files and the original field. Retry repairs it.
    fs::create_dir(home.join(".dlo")).unwrap();
    let script = home.join(".dlo/run.cmd");
    fs::write(&script, "custom").unwrap();
    assert!(steam.save_runner_settings(&library, &change).is_err());
    assert_eq!(fs::read_to_string(&script).unwrap(), "custom");
    assert_eq!(snapshot(&library, 42)["settings"], Value::Null);
    fs::remove_file(&script).unwrap();
    steam.save_runner_settings(&library, &change).unwrap();
    assert_eq!(fs::read_to_string(steam.root.join(CONFIG)).unwrap(), SOURCE);
    assert_eq!(snapshot(&library, 42)["ready"], true);
    assert_eq!(snapshot(&library, 42)["settings"], SETTINGS);
    assert_eq!(
        fs::read_to_string(home.join(".dlo/stores/steam/42/settings.json")).unwrap(),
        r#"{"profiles":{"7":{"originalLaunchOptions":"old"}}}"#
    );
    let global: Value =
        serde_json::from_slice(&fs::read(home.join(".dlo/settings.json")).unwrap()).unwrap();
    assert_eq!(global, json!({"_dloVersion":2, "launchOptions":[]}));
    assert!(steam.save_runner_settings(&library, &change).is_err());
    assert!(
        library
            .before_apply(42, Some(EMPTY), command, false)
            .is_err()
    );
    assert!(
        library
            .before_apply(42, Some(SETTINGS), command, true)
            .is_err()
    );
    {
        let _guard = library
            .before_apply(42, Some(SETTINGS), command, false)
            .unwrap();
        steam.save(7, 42, command, "old").unwrap();
    }
    assert_eq!(steam.options(7, 42).unwrap(), command);

    // Replace Steam's placeholder with a harmless child. No app ID, so the
    // launcher runs its pass-through path without opening Steam's registry key.
    fs::write(home.join(".dlo/run.bat"), "@exit /b 92\r\n").unwrap();
    let probe = home.join("child probe.py");
    fs::write(&probe, "import sys\nprint(repr(sys.argv[1:]))\n").unwrap();
    let child = format!(
        r#""{}" -IB "{}" "two words" "and another""#,
        home.join(".dlo/python/python.exe").display(),
        probe.display()
    );
    let result = Command::new(exe)
        .current_dir(dir.path())
        .env("USERPROFILE", &home)
        .env_remove("SteamAppId")
        .env("PATH", "")
        .raw_arg(args.replace("%command%", &child))
        .output()
        .unwrap();
    assert!(result.status.success(), "{result:?}");
    assert_eq!(
        String::from_utf8_lossy(&result.stdout).trim(),
        "['two words', 'and another']"
    );
    assert!(home.join(".dlo/debug.log").is_file());

    fs::remove_file(&script).unwrap();
    assert!(
        library
            .before_apply(42, Some(SETTINGS), command, false)
            .is_err()
    );
    let _guard = library
        .before_apply(42, Some(SETTINGS), "old", false)
        .unwrap();
    steam.save(7, 42, "old", command).unwrap();
    assert_eq!(steam.options(7, 42).unwrap(), "old");
}

#[test]
fn percent_profile_expands_once_and_mismatch_preserves_recovery() {
    const PROFILE: &str = "Profile %PATH% %USERPROFILE%";
    const CHILD: &str = "DLO_TEST_PERCENT_PROFILE";
    if std::env::var_os(CHILD).is_some() {
        // The parent runs this branch in an isolated environment so no test
        // mutates process-wide environment variables or the real profile.
        let home = std::env::current_dir().unwrap();
        assert_eq!(home.file_name().unwrap(), PROFILE);
        assert!(home.join(".profile-fixture").is_file());
        let library = Library::current().unwrap();
        assert_eq!(library.0, home);
        let state = snapshot(&library, 42);
        assert_eq!(state["ready"], true);
        assert!(state.get("warning").is_none());
        let command = state["windowsCommand"].as_str().unwrap();
        let (exe, args) = command
            .strip_prefix('"')
            .unwrap()
            .split_once("\" ")
            .unwrap();
        assert_eq!(
            args,
            r#"/d /v:off /s /c ""%USERPROFILE%\.dlo\run.cmd" %command%""#
        );
        let _guard = library
            .before_apply(42, Some(SETTINGS), command, false)
            .unwrap();
        // A relative child path isolates the launcher path expansion. There
        // is no SteamAppId and therefore no Steam account lookup.
        let child = r#"".\.dlo\python\python.exe" -IB "probe child.py" "two words""#;
        let output = Command::new(exe)
            .raw_arg(args.replace("%command%", child))
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "two words");
        return;
    }

    let (dir, steam) = fixture();
    let home = dir.path().join(PROFILE);
    fs::create_dir(&home).unwrap();
    fs::write(home.join(".profile-fixture"), "").unwrap();
    fs::write(
        home.join("probe child.py"),
        "import sys\nprint(sys.argv[1])\n",
    )
    .unwrap();
    crate::windows_runtime::provision(&home).unwrap();
    let library = Library(home.clone());
    steam
        .save_runner_settings(
            &library,
            &Change {
                managed: false,
                ..edit()
            },
        )
        .unwrap();
    let test = format!(
        "{}::percent_profile_expands_once_and_mismatch_preserves_recovery",
        module_path!().split_once("::").unwrap().1
    );
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", &test])
        .current_dir(&home)
        .env_clear()
        .env("SystemRoot", std::env::var_os("SystemRoot").unwrap())
        .env("USERPROFILE", &home)
        .env("PATH", "")
        .env(CHILD, "1")
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    assert!(home.join(".dlo/debug.log").is_file(), "{output:?}");

    // The parent environment points elsewhere. Keep the existing identity
    // and saved Original visible, but never activate this mismatched command.
    let state = snapshot(&library, 42);
    assert_eq!(state["ready"], false);
    assert_eq!(state["settings"], SETTINGS);
    assert!(state["warning"].as_str().unwrap().contains("USERPROFILE"));
    let command = state["windowsCommand"].as_str().unwrap();
    let change = Change {
        expected_settings: Some(SETTINGS.into()),
        settings: EMPTY.into(),
        ..edit()
    };
    assert!(
        steam
            .save_runner_settings(&library, &change)
            .unwrap_err()
            .contains("USERPROFILE")
    );
    assert!(
        library
            .before_apply(42, Some(SETTINGS), command, false)
            .is_err()
    );
    steam.save(7, 42, command, "old").unwrap();
    let _guard = library
        .before_apply(42, Some(SETTINGS), "old", false)
        .unwrap();
    steam.save(7, 42, "old", command).unwrap();
    assert_eq!(steam.options(7, 42).unwrap(), "old");
}

#[test]
fn hidden_controls_are_shared_but_profile_selections_stay_account_local() {
    let (dir, steam) = fixture();
    let library = Library(dir.path().into());
    let mut catalog = CatalogChange {
        active_user: 42,
        expected_settings: None,
        settings: SETTINGS.into(),
    };
    steam.save_runner_catalog(&library, &catalog).unwrap();
    catalog.expected_settings = Some(SETTINGS.into());
    let mut next: Value = serde_json::from_str(SETTINGS).unwrap();
    next["hiddenLaunchOptions"] = json!(["option:mode", "value:mode"]);
    catalog.settings = next.to_string();
    steam.save_runner_catalog(&library, &catalog).unwrap();
    assert!(steam.save_runner_catalog(&library, &catalog).is_err());
    let other = snapshot(&library, 43);
    let inherited: Value = serde_json::from_str(other["settings"].as_str().unwrap()).unwrap();
    assert_eq!(
        inherited["hiddenLaunchOptions"],
        next["hiddenLaunchOptions"]
    );
    assert_eq!(inherited["profiles"], json!({}));
    let account = dir.path().join(".dlo/stores/steam/42/settings.json");
    let stored: Value = serde_json::from_slice(&fs::read(account).unwrap()).unwrap();
    assert_eq!(stored, json!({"profiles": next["profiles"]}));
}

#[test]
fn catalog_and_history_use_only_the_validated_account_and_reject_stale_writes() {
    let (dir, steam) = fixture();
    let library = Library(dir.path().into());
    let mut catalog = CatalogChange {
        active_user: 43,
        expected_settings: None,
        settings: EMPTY.into(),
    };
    assert!(steam.save_runner_catalog(&library, &catalog).is_err());
    assert!(!dir.path().join(".dlo").exists());
    catalog.active_user = 42;
    steam.save_runner_catalog(&library, &catalog).unwrap();
    assert!(steam.save_runner_catalog(&library, &catalog).is_err());
    assert!(!dir.path().join(".dlo/run.cmd").exists());
    let mut change = edit();
    change.expected_settings = Some(EMPTY.into());
    change.managed = false;
    let backups = dir.path().join(".dlo/stores/steam/42/backups");
    fs::write(&backups, "conflict").unwrap();
    assert!(steam.save_runner_settings(&library, &change).is_err());
    assert_eq!(snapshot(&library, 42)["settings"], EMPTY);
    assert_eq!(steam.options(7, 42).unwrap(), "old");
    fs::remove_file(&backups).unwrap();
    steam.save_runner_settings(&library, &change).unwrap();
    let rows = |user, op| serde_json::to_value(library.history(user, 7, op).unwrap()).unwrap();
    for value in ["old", "new", "new"] {
        rows(
            42,
            History::Save {
                command: value.into(),
            },
        );
    }
    let history = rows(42, History::List);
    assert_eq!(history.as_array().unwrap().len(), 2);
    assert_eq!(history[0]["command"], "new");
    assert_eq!(history[1]["command"], "old");
    let id = history[0]["id"].as_str().unwrap();
    assert!(id.ends_with(".txt") && !id.contains(':'));
    assert!(history[0]["date"].as_str().unwrap().ends_with('Z'));
    assert_eq!(
        rows(
            42,
            History::Delete {
                id: "../settings.json".into()
            }
        ),
        history
    );
    assert_eq!(
        rows(42, History::Delete { id: id.into() })[0]["command"],
        "old"
    );
    assert!(steam.validate_history(7, 43, None, true).is_err());
    assert!(steam.validate_history(8, 42, None, true).is_err());
    assert_eq!(rows(43, History::List), json!([]));
    fs::write(steam.root.join(LOGIN), "users {76561197960265771 {}}").unwrap();
    assert!(steam.validate_runner_user(42, false).is_err());
    catalog.active_user = 43;
    catalog.expected_settings = Some(EMPTY.into());
    steam.save_runner_catalog(&library, &catalog).unwrap();
    assert_eq!(snapshot(&library, 43)["settings"], EMPTY);
    assert_eq!(snapshot(&library, 42)["settings"], SETTINGS);
    assert_eq!(rows(42, History::DeleteAll), json!([]));
    assert_eq!(fs::read_to_string(steam.root.join(CONFIG)).unwrap(), SOURCE);
}

#[test]
fn rejects_redirected_settings_and_history_and_preserves_unrelated_files() {
    let outside = tempdir().unwrap();
    for subdir in [
        ".dlo",
        ".dlo/accounts",
        ".dlo/accounts/42",
        ".dlo/stores",
        ".dlo/stores/steam",
        ".dlo/stores/steam/42",
        ".dlo/stores/steam/42/backups",
        ".dlo/stores/steam/42/backups/7",
    ] {
        let (dir, steam) = fixture();
        let library = Library(dir.path().into());
        let target = dir.path().join(subdir);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        let result = Command::new("cmd.exe")
            .current_dir(target.parent().unwrap())
            .args(["/d", "/c", "mklink", "/J"])
            .arg(target.file_name().unwrap())
            .arg(outside.path())
            .output()
            .unwrap();
        assert!(result.status.success(), "{result:?}");
        let change = Change {
            managed: false,
            ..edit()
        };
        assert!(
            steam.save_runner_settings(&library, &change).is_err(),
            "{subdir}"
        );
        assert!(library.history(42, 7, History::List).is_err());
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
    }

    let (dir, steam) = fixture();
    let library = Library(dir.path().into());
    let account = dir.path().join(".dlo/stores/steam/42");
    let backups = account.join("backups/7");
    fs::create_dir_all(&backups).unwrap();
    let foreign = outside.path().join("foreign");
    fs::write(&foreign, EMPTY).unwrap();
    let settings = account.join("settings.json");
    fs::hard_link(&foreign, &settings).unwrap();
    assert!(library.snapshot(42).is_err());
    let mut change = Change {
        managed: false,
        expected_settings: Some(EMPTY.into()),
        ..edit()
    };
    assert!(steam.save_runner_settings(&library, &change).is_err());
    fs::remove_file(settings).unwrap();
    change.expected_settings = None;
    let linked = backups.join("1700000000000000000.txt");
    fs::hard_link(&foreign, &linked).unwrap();
    assert!(library.history(42, 7, History::DeleteAll).is_err());
    assert!(linked.exists());
    assert!(steam.save_runner_settings(&library, &change).is_err());
    assert_eq!(fs::read_to_string(foreign).unwrap(), EMPTY);
    assert_eq!(snapshot(&library, 42)["settings"], Value::Null);
}

#[test]
fn an_external_edit_or_session_change_during_a_save_aborts_publication() {
    let (dir, steam) = fixture();
    let library = Library(dir.path().into());
    let legacy = dir.path().join(".dlo/accounts/42");
    fs::create_dir_all(&legacy).unwrap();
    let settings = legacy.join("settings.json");
    let change = Change {
        managed: false,
        ..edit()
    };
    let checked = Cell::new(false);
    let racing = Steam {
        root: steam.root.clone(),
        inspect: || {
            if checked.replace(true) {
                fs::write(&settings, EMPTY).unwrap();
            }
            Ok(State::Closed)
        },
    };
    assert!(racing.save_runner_settings(&library, &change).is_err());
    assert_eq!(fs::read_to_string(&settings).unwrap(), EMPTY);
    checked.set(false);
    let racing = Steam {
        root: steam.root.clone(),
        inspect: || {
            Ok(if checked.replace(true) {
                State::Running
            } else {
                State::Closed
            })
        },
    };
    let change = Change {
        expected_settings: Some(EMPTY.into()),
        ..change
    };
    assert!(racing.save_runner_settings(&library, &change).is_err());
    assert_eq!(fs::read_to_string(&settings).unwrap(), EMPTY);
    let guard = library.before_apply(42, Some(EMPTY), "old", false).unwrap();
    assert!(steam.save_runner_settings(&library, &change).is_err());
    assert!(fs::write(&settings, "foreign").is_err());
    drop(guard);
    steam.save_runner_settings(&library, &change).unwrap();
    assert_eq!(fs::read_to_string(&settings).unwrap(), EMPTY);
    assert_eq!(snapshot(&library, 42)["settings"], SETTINGS);
    assert_eq!(fs::read_to_string(steam.root.join(CONFIG)).unwrap(), SOURCE);
}

#[test]
fn shortcuts_keep_direct_commands_and_use_the_same_account_library() {
    let (dir, steam) = fixture();
    let (file, token) = seed_shortcuts(&steam);
    let original = fs::read(&file).unwrap();
    let library = Library(dir.path().into());
    let mut change = Change {
        app_id: ID,
        shortcut_id: Some(token.clone()),
        expected_value: "-old".into(),
        originals: vec!["-old".into()],
        settings: json!({
            "profiles": {ID.to_string(): {"originalLaunchOptions": "-old"}},
            "launchOptions": []
        })
        .to_string(),
        ..edit()
    };
    assert!(steam.save_runner_settings(&library, &change).is_err());
    change.managed = false;
    change.shortcut_id = Some("wrong".into());
    assert!(steam.save_runner_settings(&library, &change).is_err());
    change.shortcut_id = Some(token.clone());
    let running = Steam {
        root: steam.root.clone(),
        inspect: || Ok(State::Running),
    };
    assert!(running.save_runner_settings(&library, &change).is_err());
    assert!(!dir.path().join(".dlo").exists());
    steam.save_runner_settings(&library, &change).unwrap();
    assert_eq!(fs::read(&file).unwrap(), original);
    assert!(!dir.path().join(".dlo/run.cmd").exists());
    let rows = serde_json::to_value(library.history(42, ID, History::List).unwrap()).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert_eq!(rows[0]["command"], "-old");
    assert!(rows[0]["id"].as_str().unwrap().ends_with(".txt"));
    assert!(library.history(43, ID, History::List).unwrap().is_empty());
    assert_eq!(snapshot(&library, 43)["settings"], EMPTY);
    let command = "-old -new";
    assert!(library.before_apply(42, None, command, true).is_err());
    let state = snapshot(&library, 42);
    assert_eq!(state["settings"], change.settings);
    let settings = state["settings"].as_str();
    let launcher = state["windowsCommand"].as_str().unwrap();
    assert!(library.before_apply(42, settings, launcher, true).is_err());
    let _guard = library.before_apply(42, settings, command, true).unwrap();
    steam
        .save_target(ID, 42, command, "-old", Some(&token))
        .unwrap();
    assert_eq!(steam.target_options(ID, 42, Some(&token)).unwrap(), command);
    drop(_guard);
    assert_eq!(snapshot(&library, 42)["settings"], change.settings);
}

#[test]
fn shortcut_read_only_attribute_blocks_offline_edits_until_refresh() {
    let (_dir, steam) = fixture();
    let (file, token) = seed_shortcuts(&steam);
    let original = fs::metadata(&file).unwrap().permissions();
    let mut readonly = original.clone();
    readonly.set_readonly(true);
    fs::set_permissions(&file, readonly).unwrap();
    let snapshot = steam.snapshot().unwrap();
    let save = steam.save_target(ID, 42, "blocked", "-old", Some(&token));
    fs::set_permissions(&file, original).unwrap();
    let game = snapshot.games.iter().find(|g| g.app_id == ID).unwrap();
    assert!(game.read_only_reason.is_some());
    assert!(save.is_err());
    assert_eq!(
        fs::read(&file).unwrap(),
        binary_shortcuts(&steam.root, Some("-old"))
    );
    assert!(!file.with_extension("vdf.bak").exists());
    let refreshed = steam.snapshot().unwrap();
    let game = refreshed.games.iter().find(|g| g.app_id == ID).unwrap();
    assert!(game.read_only_reason.is_none());
    steam
        .save_target(ID, 42, "", "-old", game.shortcut_id.as_deref())
        .unwrap();
    assert_eq!(
        fs::read(&file).unwrap(),
        binary_shortcuts(&steam.root, Some(""))
    );
}

#[test]
fn shortcut_reopens_literal_placeholder_and_quoted_arguments_offline() {
    let (_dir, steam) = fixture();
    let (file, token) = seed_shortcuts(&steam);
    // A pending live edit must fail after the client exits, even if the
    // identity and previous command still match the offline file.
    let live = format!("live:123:{token}");
    assert_eq!(
        steam
            .save_target(ID, 42, "lost", "-old", Some(&live))
            .unwrap_err(),
        shortcuts::LIVE
    );
    assert!(!file.with_extension("vdf.bak").exists());
    let command = r#"%command% "C:\Game Data\資料" -profile "A B" -log"#;
    steam
        .save_target(ID, 42, command, "-old", Some(&token))
        .unwrap();
    let reopened = steam.snapshot().unwrap();
    let game = reopened.games.iter().find(|g| g.app_id == ID).unwrap();
    assert_eq!(game.launch_options, command);
    assert_eq!(game.shortcut_id.as_deref(), Some(token.as_str()));

    // Pass the fixture field verbatim to a harmless argv recorder. There is
    // no Steam or command shell here to substitute the placeholder.
    let probe = Command::new("node")
        .args(["-p", "JSON.stringify(process.argv.slice(1))", "--"])
        .raw_arg(&game.launch_options)
        .output()
        .unwrap();
    assert!(probe.status.success(), "{probe:?}");
    assert_eq!(
        serde_json::from_slice::<Value>(&probe.stdout).unwrap(),
        json!(["%command%", r"C:\Game Data\資料", "-profile", "A B", "-log"])
    );
    steam
        .save_target(ID, 42, "-old", command, game.shortcut_id.as_deref())
        .unwrap();
    assert_eq!(
        fs::read(&file).unwrap(),
        binary_shortcuts(&steam.root, Some("-old"))
    );
    assert_eq!(
        fs::read(file.with_extension("vdf.bak")).unwrap(),
        binary_shortcuts(&steam.root, Some(command))
    );
}

#[test]
fn catalog_migration_requires_a_compatible_existing_launcher() {
    let (dir, steam) = fixture();
    let library = Library(dir.path().into());
    let root = dir.path().join(".dlo");
    fs::create_dir_all(root.join("accounts/42")).unwrap();
    fs::write(root.join("accounts/42/settings.json"), SETTINGS).unwrap();
    let catalog = CatalogChange {
        active_user: 42,
        expected_settings: Some(SETTINGS.into()),
        settings: SETTINGS.into(),
    };
    crate::windows_runtime::provision(dir.path()).unwrap();
    fs::write(root.join("run.py"), "custom").unwrap();
    assert!(steam.save_runner_catalog(&library, &catalog).is_err());
    assert_eq!(fs::read_to_string(root.join("run.py")).unwrap(), "custom");
    assert!(!root.join("settings.json").exists());
    fs::remove_file(root.join("run.py")).unwrap();
    steam.save_runner_catalog(&library, &catalog).unwrap();
    assert!(crate::windows_runtime::ready(dir.path()));
    assert_eq!(snapshot(&library, 42)["settings"], SETTINGS);
    assert!(root.join("stores/steam/42/settings.json").is_file());
}
