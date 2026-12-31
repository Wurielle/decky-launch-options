use super::*;
use tempfile::tempdir;

const OLD: &str = r#"{"profiles":{"7":{"originalLaunchOptions":"first"}},"launchOptions":[]}"#;
const EMPTY: &str = r#"{"profiles":{},"launchOptions":[]}"#;

fn merged(path: &Path, user: u32) -> Value {
    let raw = Account::open(path, user, false)
        .unwrap()
        .settings()
        .unwrap()
        .unwrap();
    serde_json::from_str(&raw).unwrap()
}

fn read(path: PathBuf) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

fn save(path: &Path, user: u32, expected: Option<&str>, next: &str) -> Result<(), String> {
    Account::open(path, user, true)?.save(expected, next, || Ok(()))
}

#[cfg(target_os = "linux")]
#[test]
fn library_lock_ends_with_the_operation_even_if_a_child_retains_the_descriptor() {
    let home = tempdir().unwrap();
    let path = home.path().join(".dlo");
    let writer = Account::open(&path, 42, true).unwrap();
    // try_clone shares the open file description just like an inherited fd.
    let inherited_writer = writer.dir().try_clone().unwrap();
    assert!(Account::open(&path, 43, false).is_err());
    assert!(Account::open(&path, 43, true).is_err());
    drop(writer);

    let reader = Account::open(&path, 43, false).unwrap();
    let inherited_reader = reader.dir().try_clone().unwrap();
    let other_reader = Account::open(&path, 42, false).unwrap();
    drop(reader);
    assert!(Account::open(&path, 42, true).is_err());
    drop(other_reader);
    let _next_writer = Account::open(&path, 42, true).unwrap();
    drop((inherited_writer, inherited_reader));
}

#[test]
fn shared_catalog_is_scoped_by_neither_store_nor_user_but_profiles_and_history_are() {
    let home = tempdir().unwrap();
    let path = home.path().join(".dlo");
    assert!(Account::open(&path, 0, true).is_err());
    assert!(!path.exists());
    save(&path, 42, None, OLD).unwrap();
    let formatted =
        r#"{ "launchOptions": [], "profiles": { "7": { "originalLaunchOptions": "first" } } }"#;
    Account::open(&path, 42, true)
        .unwrap()
        .pin(Some(formatted))
        .unwrap();
    let next = json!({
        "profiles":{"7":{"originalLaunchOptions":"second","state":{"x":true}}},
        "launchOptions":[{"id":"x","recipe":{"name":"recipe"}}],
        "environmentVariableMerges":[{"name":"M","delimiter":"+"}],
        "future":{"v":1}
    });
    save(&path, 43, Some(EMPTY), &next.to_string()).unwrap();
    assert_eq!(merged(&path, 43), next);
    let first = merged(&path, 42);
    assert_eq!(first["profiles"]["7"]["originalLaunchOptions"], "first");
    for key in ["launchOptions", "environmentVariableMerges", "future"] {
        assert_eq!(first[key], next[key]);
    }
    assert!(first.get("_dloVersion").is_none());
    assert_eq!(save(&path, 42, Some(formatted), OLD).unwrap_err(), STALE);
    assert_eq!(
        read(path.join("stores/steam/43/settings.json")),
        json!({"profiles":next["profiles"]})
    );
    let catalog = read(path.join(SETTINGS));
    assert_eq!(catalog["_dloVersion"], 2);
    assert!(catalog.get("profiles").is_none());

    let other = Account::for_store(&path, Store::Other, 42, true).unwrap();
    let raw = other.settings().unwrap().unwrap();
    assert_eq!(snapshot(&raw).unwrap()["profiles"], json!({}));
    other
        .save(Some(&raw), &next.to_string(), || Ok(()))
        .unwrap();
    other
        .history(
            7,
            History::Save {
                command: "other".into(),
            },
        )
        .unwrap();
    assert!(Account::open(&path, 43, true).is_err());
    assert!(Account::open(&path, 43, false).is_err());
    drop(other);
    assert!(path.join("stores/other/42/backups/7").is_dir());
    assert_eq!(merged(&path, 42), first);
    assert!(
        Account::open(&path, 42, false)
            .unwrap()
            .history(7, History::List)
            .unwrap()
            .is_empty()
    );
}

fn pending() -> Value {
    json!({
        "store":"steam", "accountId":42,
        "global":{"_dloVersion":2,"launchOptions":[{"id":"next"}]},
        "account":{"profiles":{"7":{"originalLaunchOptions":"committed"}}}
    })
}

#[test]
fn pending_commit_wins_at_every_projection_stage_and_next_writer_recovers_its_owner() {
    for completed in 0..=2 {
        let home = tempdir().unwrap();
        let path = home.path().join(".dlo");
        save(&path, 43, None, OLD).unwrap();
        let record = pending();
        fs::write(path.join(PENDING), record.to_string()).unwrap();
        let target = path.join("stores/steam/42/settings.json");
        if completed >= 1 {
            fs::create_dir_all(target.parent().unwrap()).unwrap();
            fs::write(&target, record["account"].to_string()).unwrap();
        }
        if completed >= 2 {
            fs::write(path.join(SETTINGS), record["global"].to_string()).unwrap();
        }
        assert_eq!(merged(&path, 42)["profiles"], record["account"]["profiles"]);
        let previous = merged(&path, 43);
        assert_eq!(previous["profiles"]["7"]["originalLaunchOptions"], "first");
        assert_eq!(previous["launchOptions"], record["global"]["launchOptions"]);
        assert!(path.join(PENDING).is_file());
        assert_eq!(target.exists(), completed >= 1);
        assert_eq!(save(&path, 43, Some(OLD), EMPTY).unwrap_err(), STALE);
        assert!(!path.join(PENDING).exists());
        assert_eq!(read(target), record["account"]);
        assert_eq!(read(path.join(SETTINGS)), record["global"]);
    }
}

#[test]
fn malformed_or_redirected_journal_never_projects() {
    let home = tempdir().unwrap();
    let path = home.path().join(".dlo");
    fs::create_dir(&path).unwrap();
    for (field, invalid) in [
        ("store", json!("../escape")),
        ("accountId", json!(0)),
        ("accountId", json!(4294967296u64)),
        ("accountId", json!("42")),
        ("global", json!({"_dloVersion":2.0,"launchOptions":[]})),
        (
            "global",
            json!({"_dloVersion":2,"launchOptions":[],"profiles":{}}),
        ),
        ("account", json!({"profiles":{}, "extra":true})),
        ("account", json!({"profiles":{"7":{"state":[]}}})),
        ("account", json!({"profiles":{"7":{"state":{"flag":"no"}}}})),
        (
            "account",
            json!({"profiles":{"7":{"overrideCommand":false}}}),
        ),
        ("extra", Value::Null),
    ] {
        let mut record = pending();
        record[field] = invalid;
        fs::write(path.join(PENDING), record.to_string()).unwrap();
        assert!(Account::open(&path, 42, false).unwrap().settings().is_err());
        assert!(Account::open(&path, 42, true).is_err());
        assert_eq!(read(path.join(PENDING)), record);
        assert!(!path.join(SETTINGS).exists());
        assert!(!path.join("stores").exists());
    }
    let duplicate = pending()
        .to_string()
        .replace(r#""profiles":{"#, r#""profiles":{},"profiles":{"#);
    fs::write(path.join(PENDING), duplicate).unwrap();
    assert!(Account::open(&path, 42, true).is_err());
    fs::write(path.join(PENDING), pending().to_string()).unwrap();
    fs::hard_link(path.join(PENDING), home.path().join("foreign")).unwrap();
    assert!(Account::open(&path, 42, true).is_err());
    assert!(!path.join(SETTINGS).exists());
}

fn legacy(path: &Path) -> PathBuf {
    #[cfg(windows)]
    return path.join("accounts/42");
    #[cfg(target_os = "linux")]
    return path.to_owned();
}

#[test]
fn legacy_history_is_claimed_before_the_first_delete_and_never_resurrected() {
    let home = tempdir().unwrap();
    let path = home.path().join(".dlo");
    let old = legacy(&path);
    let id = os::filename(None);
    for app in ["7", "8"] {
        let folder = old.join("backups").join(app);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(&id), app).unwrap();
    }
    fs::write(old.join(SETTINGS), OLD).unwrap();
    #[cfg(windows)]
    let library = super::super::Library(home.path().to_owned());
    #[cfg(target_os = "linux")]
    let library = super::super::Library(path.clone());
    let history = |user, app, op| library.history(user, app, op).unwrap();
    assert_eq!(history(42, 7, History::List)[0].command, "7");
    assert!(!path.join("stores").exists());
    assert!(history(42, 7, History::Delete { id }).is_empty());
    assert!(!old.join("backups").exists());
    save(&path, 42, Some(OLD), OLD).unwrap();
    assert!(history(42, 7, History::List).is_empty());
    assert_eq!(history(42, 8, History::List)[0].command, "8");
    assert!(history(43, 8, History::List).is_empty());
    assert_eq!(merged(&path, 43)["profiles"], json!({}));
}

#[test]
fn empty_scoped_backup_directory_does_not_hide_legacy_history() {
    let home = tempdir().unwrap();
    let path = home.path().join(".dlo");
    let old = legacy(&path).join("backups/7");
    let target = path.join("stores/steam/42/backups");
    fs::create_dir_all(&old).unwrap();
    fs::create_dir_all(&target).unwrap();
    let id = os::filename(None);
    fs::write(old.join(&id), "legacy").unwrap();
    let list = || {
        Account::open(&path, 42, false)
            .unwrap()
            .history(7, History::List)
            .unwrap()
    };
    assert_eq!(list()[0].command, "legacy");
    assert!(old.join(&id).is_file());
    assert!(target.read_dir().unwrap().next().is_none());
    save(&path, 42, None, EMPTY).unwrap();
    assert_eq!(list()[0].command, "legacy");
    assert!(target.join("7").join(&id).is_file());
    assert!(!old.exists());
}

#[test]
fn conflicting_backup_trees_are_preserved() {
    let home = tempdir().unwrap();
    let path = home.path().join(".dlo");
    let dirs = [legacy(&path), path.join("stores/steam/42")];
    let id = os::filename(None);
    for dir in &dirs {
        let folder = dir.join("backups/7");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(&id), "untouched").unwrap();
    }
    assert!(
        Account::open(&path, 42, false)
            .unwrap()
            .history(7, History::List)
            .is_err()
    );
    assert!(save(&path, 42, None, EMPTY).is_err());
    for dir in &dirs {
        assert!(dir.join("backups/7").join(&id).exists());
    }
    assert!(!path.join(SETTINGS).exists());
}

#[test]
fn legacy_partial_settings_migrate_on_success_only() {
    let home = tempdir().unwrap();
    let path = home.path().join(".dlo");
    let old = legacy(&path);
    fs::create_dir_all(&old).unwrap();
    let partial = r#"{ "envVariableMerges": [{"name":"X"}], "future": true }"#;
    fs::write(old.join(SETTINGS), partial).unwrap();
    let mut next = merged(&path, 42);
    assert_eq!(next, snapshot(partial).unwrap());
    assert!(!path.join("stores").exists());
    next["profiles"] = json!({"7":{"originalLaunchOptions":"new"}});
    next["launchOptions"] = json!([]);
    assert!(
        Account::open(&path, 42, true)
            .unwrap()
            .save(Some(partial), &next.to_string(), || Err("changed".into()))
            .is_err()
    );
    assert_eq!(fs::read_to_string(old.join(SETTINGS)).unwrap(), partial);
    let mut update = next.clone();
    update.as_object_mut().unwrap().remove("future");
    save(&path, 42, Some(partial), &update.to_string()).unwrap();
    assert_eq!(merged(&path, 42), next);
    assert_eq!(merged(&path, 43)["profiles"], json!({}));
    #[cfg(target_os = "linux")]
    assert_eq!(
        fs::read_to_string(path.join("settings.legacy.json")).unwrap(),
        partial
    );
    #[cfg(windows)]
    assert_eq!(fs::read_to_string(old.join(SETTINGS)).unwrap(), partial);
}

#[cfg(windows)]
#[test]
fn divergent_windows_catalog_is_readable_but_cannot_overwrite_shared_definitions() {
    let home = tempdir().unwrap();
    let path = home.path().join(".dlo");
    let old = legacy(&path);
    fs::create_dir_all(&old).unwrap();
    fs::write(old.join(SETTINGS), OLD).unwrap();
    let other = r#"{"launchOptions":[{"id":"different"}],"profiles":{}}"#;
    save(&path, 43, None, other).unwrap();
    assert_eq!(merged(&path, 42), snapshot(OLD).unwrap());
    assert!(
        save(&path, 42, Some(OLD), EMPTY)
            .unwrap_err()
            .contains("conflicts")
    );
    assert_eq!(merged(&path, 43), snapshot(other).unwrap());
    assert_eq!(fs::read_to_string(old.join(SETTINGS)).unwrap(), OLD);
    assert!(!path.join("stores/steam/42/settings.json").exists());
}

#[cfg(target_os = "linux")]
#[test]
fn first_history_change_claims_profiles_and_backups_together() {
    let home = tempdir().unwrap();
    let path = home.path().join(".dlo");
    let library = super::super::Library(path.clone());
    let old = path.join("backups/7");
    fs::create_dir_all(&old).unwrap();
    fs::write(old.join(os::filename(None)), "legacy").unwrap();
    let partial = r#"{"profiles":{"7":{"originalLaunchOptions":"first"}}}"#;
    fs::write(path.join(SETTINGS), partial).unwrap();
    library
        .history(
            42,
            7,
            History::Save {
                command: "new".into(),
            },
        )
        .unwrap();
    assert_eq!(merged(&path, 42), snapshot(OLD).unwrap());
    assert_eq!(merged(&path, 43), snapshot(EMPTY).unwrap());
    assert_eq!(save(&path, 43, Some(partial), OLD).unwrap_err(), STALE);
    save(&path, 43, Some(EMPTY), EMPTY).unwrap();
    save(&path, 42, Some(partial), OLD).unwrap();
    let rows = library.history(42, 7, History::List).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[1].command, "legacy");
    assert!(library.history(43, 7, History::List).unwrap().is_empty());
    assert_eq!(merged(&path, 42), snapshot(OLD).unwrap());
    assert_eq!(merged(&path, 43)["profiles"], json!({}));
    assert_eq!(
        fs::read_to_string(path.join("settings.legacy.json")).unwrap(),
        partial
    );
}

#[cfg(target_os = "linux")]
#[test]
fn stale_history_request_cannot_claim_legacy_data_or_delete_after_an_account_switch() {
    use std::cell::Cell;
    for rejected_check in [1, 2] {
        let home = tempdir().unwrap();
        let path = home.path().join(".dlo");
        let library = super::super::Library(path.clone());
        let old = path.join("backups/7");
        fs::create_dir_all(&old).unwrap();
        let id = os::filename(None);
        fs::write(old.join(&id), "protected").unwrap();
        fs::write(path.join(SETTINGS), OLD).unwrap();
        let checks = Cell::new(0);
        let result = library.history_verified(42, 7, History::DeleteAll, || {
            checks.set(checks.get() + 1);
            if checks.get() == rejected_check {
                Err("account changed".into())
            } else {
                Ok(())
            }
        });
        assert!(matches!(result, Err(message) if message == "account changed"));
        assert_eq!(checks.get(), rejected_check);
        assert!(!path.join(PENDING).exists());
        if rejected_check == 1 {
            assert_eq!(fs::read_to_string(path.join(SETTINGS)).unwrap(), OLD);
            assert!(!path.join("stores/steam/42/settings.json").exists());
            assert!(old.join(&id).is_file());
        } else {
            assert_eq!(merged(&path, 42), snapshot(OLD).unwrap());
            assert!(path.join("stores/steam/42/backups/7").join(&id).is_file());
        }
    }
}

#[cfg(target_os = "linux")]
#[test]
fn pending_migration_reserves_unmoved_history_for_its_owner() {
    let home = tempdir().unwrap();
    let path = home.path().join(".dlo");
    let library = super::super::Library(path.clone());
    let old = path.join("backups/7");
    fs::create_dir_all(&old).unwrap();
    fs::write(old.join(os::filename(None)), "legacy").unwrap();
    fs::write(path.join(SETTINGS), OLD).unwrap();
    fs::write(path.join(PENDING), pending().to_string()).unwrap();
    for user in [42, 43] {
        fs::create_dir_all(path.join(format!("stores/steam/{user}/backups"))).unwrap();
    }
    assert!(library.history(43, 7, History::List).unwrap().is_empty());
    assert_eq!(
        library.history(42, 7, History::List).unwrap()[0].command,
        "legacy"
    );
    assert!(old.is_dir());
    library.history(43, 7, History::DeleteAll).unwrap();
    assert!(!old.is_dir());
    assert!(!path.join(PENDING).exists());
    assert_eq!(
        library.history(42, 7, History::List).unwrap()[0].command,
        "legacy"
    );
    assert_eq!(
        merged(&path, 42)["profiles"],
        pending()["account"]["profiles"]
    );
    assert_eq!(merged(&path, 43)["profiles"], json!({}));
}

#[cfg(target_os = "linux")]
#[test]
fn unsafe_migration_keeps_recovery_data_and_cannot_mutate_another_history() {
    let home = tempdir().unwrap();
    let path = home.path().join(".dlo");
    let library = super::super::Library(path.clone());
    let old = path.join("backups/7");
    let id = os::filename(None);
    fs::create_dir_all(&old).unwrap();
    fs::write(old.join(&id), "untouched").unwrap();
    fs::write(path.join(SETTINGS), OLD).unwrap();
    fs::write(path.join("settings.legacy.json"), "foreign").unwrap();
    assert!(library.history(42, 7, History::DeleteAll).is_err());
    assert_eq!(fs::read_to_string(path.join(SETTINGS)).unwrap(), OLD);
    assert!(!path.join(PENDING).exists());
    fs::write(path.join("settings.legacy.json"), OLD).unwrap();
    fs::write(path.join(PENDING), pending().to_string()).unwrap();
    let outside = home.path().join("outside");
    fs::create_dir(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, path.join("stores/steam/42/backups")).unwrap();
    assert!(library.history(43, 7, History::DeleteAll).is_err());
    assert_eq!(fs::read_to_string(old.join(&id)).unwrap(), "untouched");
    assert_eq!(read(path.join(PENDING)), pending());
    assert_eq!(outside.read_dir().unwrap().count(), 0);
}
