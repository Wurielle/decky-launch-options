use super::*;
use std::os::unix::fs::{PermissionsExt, symlink};
use tempfile::tempdir;

// No Steam, session bus or Flatpak installation. Only the exact fixed check
// may run, in a temporary HOME with the requested subset of mounts visible.
fn fake_flatpak(sandbox: &Path) -> std::path::PathBuf {
    let path = sandbox.join("flatpak");
    fs::write(&path, r#"#!/bin/bash
set -eu
export HOME="${0%/*}"
case "$1" in
    enter) [[ "$2" == 177 ]] || exit 1; shift 2 ;;
    run) [[ "$2" == --command=/bin/sh && "$3" == com.valvesoftware.Steam ]] || exit 1
        shift 3; set -- /bin/sh "$@" ;;
    info) [[ "$2" == --file-access && "$3" == /*/.dlo* && "$4" == com.valvesoftware.Steam ]] || exit 1
        cat "$HOME/next"; exit ;;
    *) exit 1 ;;
esac
[[ "$1" == /bin/sh && "$2" == -c && "$4" == dlo-check ]] || exit 1
exec "$@"
"#).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    path
}

#[test]
fn direct_and_closed_checks_need_the_same_dlo_but_only_active_recipes_need_dlor() {
    let host = tempdir().unwrap();
    let library = Library(host.path().join(".dlo"));
    library.provision().unwrap();
    let sandbox = tempdir().unwrap();
    let root = sandbox.path();
    let flatpak = fake_flatpak(root);
    let probe = |pid, recipes| super::probe(&flatpak, &library, host.path(), pid, recipes);
    fs::write(root.join("next"), "hidden\n").unwrap();
    for pid in [Some(177), None] {
        assert!(
            probe(pid, false)
                .unwrap_err()
                .contains("cannot access ~/.dlo.")
        );
    }
    fs::write(root.join("next"), "read-write\n").unwrap();
    assert!(
        probe(Some(177), false)
            .unwrap_err()
            .contains("needs a restart")
    );
    assert!(!probe(None, false).unwrap_err().contains("needs a restart"));
    fs::create_dir(root.join(".dlo")).unwrap();
    assert!(
        probe(Some(177), false)
            .unwrap_err()
            .contains("different ~/.dlo")
    );
    fs::remove_dir(root.join(".dlo")).unwrap();
    symlink(&library.0, root.join(".dlo")).unwrap();
    for pid in [Some(177), None] {
        probe(pid, false).unwrap();
        assert!(probe(pid, true).unwrap_err().contains("~/.dlor."));
    }
    symlink(host.path().join(".dlor"), root.join(".dlor")).unwrap();
    probe(Some(177), true).unwrap();
    probe(None, true).unwrap();
    fs::remove_file(library.0.join("shared.py")).unwrap();
    assert!(
        probe(Some(177), false)
            .unwrap_err()
            .contains("launcher files in ~/.dlo")
    );
    assert_eq!(probe(Some(178), false).unwrap_err(), PROBE);
    fs::remove_file(flatpak).unwrap();
    assert_eq!(
        super::probe(&root.join("missing"), &library, host.path(), None, false).unwrap_err(),
        PROBE
    );
}

#[cfg(target_arch = "x86_64")]
#[test]
fn nested_client_needs_the_unique_matching_launch_service_and_library() {
    let home = tempdir().unwrap();
    let home = home.path();
    let proc = home.join("proc");
    let client = proc.join("42");
    let app = home.join(".var/app").join(APP);
    let steam = app.join("data/Steam");
    fs::create_dir_all(steam.join("steamapps")).unwrap();
    fs::create_dir_all(app.join(".steam")).unwrap();
    symlink(&steam, app.join(".steam/root")).unwrap();
    fs::write(app.join(".steam/steam.pid"), "123").unwrap();
    fs::create_dir_all(client.join("root")).unwrap();
    let info = "[Application]\nname=com.valvesoftware.Steam\n";
    fs::write(client.join("root/.flatpak-info"), info).unwrap();
    symlink(steam.join("steamrt64/steam"), client.join("exe")).unwrap();
    fs::write(client.join("status"), "NSpid:\t42\t123\n").unwrap();
    fs::write(client.join("environ"), "").unwrap();
    let find = || launch_pid(&proc, 42, home, &steam);
    assert_eq!(find(), Some(42));
    let parent = client.join("root/run/parent");
    for name in ["usr", "app"] {
        fs::create_dir_all(parent.join(name)).unwrap();
    }
    assert_eq!(find(), None);
    fs::write(
        client.join("environ"),
        b"OTHER=one\0SRT_LAUNCHER_SERVICE_ALONGSIDE_STEAM=org.example.Steam\0",
    )
    .unwrap();
    let service = |id: &str| {
        let path = proc.join(id);
        let root = path.join("root");
        let mapped = root.join(steam.strip_prefix("/").unwrap());
        fs::create_dir_all(mapped.parent().unwrap()).unwrap();
        symlink(&steam, mapped).unwrap();
        symlink(
            "/app/x86_64-linux-gnu-srt-launcher-service",
            path.join("exe"),
        )
        .unwrap();
        fs::write(root.join(".flatpak-info"), info).unwrap();
        for name in ["usr", "app"] {
            symlink(parent.join(name), root.join(name)).unwrap();
        }
        fs::write(
            path.join("cmdline"),
            b"launcher\0--alongside-steam\0--bus-name=org.example.Steam\0",
        )
        .unwrap();
        path
    };
    assert_eq!(find(), None);
    let launcher = service("177");
    assert_eq!(find(), Some(177));
    fs::write(
        launcher.join("cmdline"),
        b"launcher\0--alongside-steam\0--bus-name=org.example.Other\0",
    )
    .unwrap();
    assert_eq!(find(), None);
    fs::write(
        launcher.join("cmdline"),
        b"launcher\0--alongside-steam\0--bus-name=org.example.Steam\0",
    )
    .unwrap();
    fs::write(
        launcher.join("root/.flatpak-info"),
        "[Application]\nname=org.example.Other",
    )
    .unwrap();
    assert_eq!(find(), None);
    fs::write(launcher.join("root/.flatpak-info"), info).unwrap();
    fs::remove_file(launcher.join("root/usr")).unwrap();
    fs::create_dir(launcher.join("root/usr")).unwrap();
    assert_eq!(find(), None);
    fs::remove_dir(launcher.join("root/usr")).unwrap();
    symlink(parent.join("usr"), launcher.join("root/usr")).unwrap();
    assert_eq!(find(), Some(177));
    let duplicate = service("178");
    assert_eq!(find(), None);
    fs::remove_file(duplicate.join("exe")).unwrap();
    fs::remove_file(launcher.join("root").join(steam.strip_prefix("/").unwrap())).unwrap();
    assert_eq!(find(), None);
}

#[test]
fn distinguishes_unavailable_interpreters_and_rejects_unverified_output() {
    let host = tempdir().unwrap();
    let library = Library(host.path().join(".dlo"));
    library.provision().unwrap();
    let flatpak = host.path().join("flatpak");
    for (binary, message) in [("/usr/bin/python3", PYTHON), ("/bin/bash", BASH)] {
        let shell = SHELL.replace(binary, "/missing-interpreter");
        fs::write(&flatpak, format!("#!/bin/sh\n{shell}")).unwrap();
        fs::set_permissions(&flatpak, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(
            probe(&flatpak, &library, host.path(), None, false).unwrap_err(),
            message
        );
    }
    for script in ["exit 0", "echo dlo:ok; exit 1", "echo unexpected"] {
        fs::write(&flatpak, format!("#!/bin/sh\n{script}")).unwrap();
        assert_eq!(
            probe(&flatpak, &library, host.path(), None, false).unwrap_err(),
            PROBE
        );
    }
}
