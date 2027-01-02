//! Copied into the native integration tests only by windows-validation.yml.
//! Installation, Known Folders and HKCU must belong to a throwaway runner.
#![cfg(windows)]

use std::{
    env, fs, io,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command},
    ptr::{null, null_mut},
    thread::sleep,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{HWND, RECT},
    UI::WindowsAndMessaging::*,
};
use winreg::{RegKey, enums::*};

const ID: &str = "io.github.wurielle.launchoptions";
const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

fn wait_for<T>(label: &str, mut check: impl FnMut() -> Option<T>) -> T {
    let start = Instant::now();
    loop {
        if let Some(value) = check() {
            return value;
        }
        assert!(
            start.elapsed() < Duration::from_secs(30),
            "Timed out waiting for {label}"
        );
        sleep(Duration::from_millis(100));
    }
}

fn absent<T>(result: io::Result<T>) {
    assert!(
        matches!(result, Err(e) if e.kind() == io::ErrorKind::NotFound),
        "Refusing to use a populated or inaccessible profile"
    );
}

struct App(Child);

impl Drop for App {
    fn drop(&mut self) {
        if let Ok(None) = self.0.try_wait() {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

impl App {
    fn exit(&mut self) {
        assert!(wait_for("clean shutdown", || self.0.try_wait().unwrap()).success());
    }

    fn window(&self, name: &str) -> HWND {
        wait_for(name, || unsafe {
            let mut handle = null_mut();
            loop {
                handle = FindWindowExW(null_mut(), handle, null(), null());
                if handle.is_null() {
                    return None;
                }
                let mut pid = 0;
                GetWindowThreadProcessId(handle, &mut pid);
                if pid != self.0.id() {
                    continue;
                }
                let mut buf = [0u16; 128];
                let len = if name == "Launch Options" {
                    GetWindowTextW(handle, buf.as_mut_ptr(), buf.len() as i32)
                } else {
                    GetClassNameW(handle, buf.as_mut_ptr(), buf.len() as i32)
                };
                if String::from_utf16_lossy(&buf[..len as usize]) == name {
                    return Some(handle);
                }
            }
        })
    }

    fn main(&self, visible: bool) -> HWND {
        let w = self.window("Launch Options");
        // Give the WebView time to attach its close-request listener.
        sleep(Duration::from_secs(3));
        visibility(w, visible);
        w
    }
}

fn visibility(w: HWND, visible: bool) {
    wait_for("window visibility", || unsafe {
        (IsWindow(w) != 0 && (IsWindowVisible(w) != 0) == visible).then_some(())
    });
}

fn started_minimized(w: HWND, shell: bool) {
    visibility(w, !shell);
    if !shell {
        assert_ne!(unsafe { IsIconic(w) }, 0);
    }
    assert_ne!(unsafe { GetForegroundWindow() }, w);
}

fn restored(w: HWND, maximized: bool) {
    wait_for("restored original window", || unsafe {
        (IsWindowVisible(w) != 0 && IsIconic(w) == 0 && (IsZoomed(w) != 0) == maximized)
            .then_some(())
    });
}

fn post(w: HWND, msg: u32, wp: usize, lp: isize) {
    assert_ne!(unsafe { PostMessageW(w, msg, wp, lp) }, 0);
}

fn query(w: HWND, msg: u32, lp: isize) -> usize {
    let mut result = 0;
    assert_ne!(
        unsafe { SendMessageTimeoutW(w, msg, 0, lp, SMTO_ABORTIFHUNG, 5000, &mut result) },
        0
    );
    result
}

#[link(name = "user32")]
unsafe extern "system" {
    fn GetDpiForWindow(hwnd: HWND) -> u32;
}

fn client(w: HWND) -> (i32, i32) {
    let mut inner = RECT::default();
    assert_ne!(unsafe { GetClientRect(w, &mut inner) }, 0);
    (inner.right, inner.bottom)
}

// Check the actual track constraint, including nonclient decorations, on
// the hosted runner's primary display. The app allows 48px for the title bar.
fn minimum_and_resize(w: HWND) -> (i32, i32) {
    let mut area = RECT::default();
    let inner = client(w);
    let mut outer = RECT::default();
    let mut info = MINMAXINFO::default();
    unsafe {
        assert_ne!(
            SystemParametersInfoW(SPI_GETWORKAREA, 0, (&raw mut area).cast(), 0),
            0
        );
        assert_ne!(GetWindowRect(w, &mut outer), 0);
    }
    query(w, WM_GETMINMAXINFO, (&raw mut info) as isize);
    let border = outer.right - outer.left - inner.0;
    let title = outer.bottom - outer.top - inner.1;
    let scale = f64::from(unsafe { GetDpiForWindow(w) }) / 96.;
    assert!(scale > 0.);
    let logical = |n| (f64::from(n) / scale).floor() as i32;
    let physical = |n| (f64::from(n) * scale).round() as i32;
    let available = (
        logical(area.right - area.left),
        logical(area.bottom - area.top) - 48,
    );
    let width = physical(1280.min(available.0));
    let height = physical(720.min(available.1));
    assert_eq!(info.ptMinTrackSize.x - border, width);
    assert_eq!(info.ptMinTrackSize.y - title, height);
    assert!(inner.0 >= width && inner.1 >= height);
    // Exercise a non-default size when the work area permits one.
    let target = (
        physical(1320.min(available.0)),
        physical(752.min(available.1)),
    );
    assert_ne!(
        unsafe {
            SetWindowPos(
                w,
                null_mut(),
                area.left,
                area.top,
                target.0 + border,
                target.1 + title,
                SWP_NOZORDER,
            )
        },
        0
    );
    wait_for("normal size", || (client(w) == target).then_some(target))
}

// Simulate the shell's notification and menu command on this child only.
// These constants and the hidden class belong to the pinned tray-icon crate.
const TRAY_EVENT: u32 = 6002;

fn tray_action(app: &App, tray: HWND, action: &str) {
    post(tray, TRAY_EVENT, 0, WM_RBUTTONUP as isize);
    let popup = app.window("#32768");
    let menu = query(popup, MN_GETHMENU, 0) as HMENU;
    assert_eq!(unsafe { GetMenuItemCount(menu) }, 2);
    let labels = ["Open Launch Options", "Quit"];
    for (index, label) in labels.iter().enumerate() {
        let mut buf = [0u16; 64];
        let len = unsafe {
            GetMenuStringW(
                menu,
                index as u32,
                buf.as_mut_ptr(),
                buf.len() as i32,
                MF_BYPOSITION,
            )
        };
        assert_eq!(String::from_utf16_lossy(&buf[..len as usize]), *label);
    }
    let index = labels.iter().position(|label| *label == action).unwrap();
    let id = unsafe { GetMenuItemID(menu, index as i32) };
    assert!(id <= u16::MAX as u32);
    query(tray, WM_CANCELMODE, 0);
    wait_for("menu dismissal", || {
        (unsafe { IsWindowVisible(popup) } == 0).then_some(())
    });
    post(tray, WM_COMMAND, id as usize, 0);
}

#[test]
#[ignore = "installs the release build on a disposable hosted Windows runner only"]
fn installed_desktop() {
    assert_eq!(env::var("GITHUB_ACTIONS").as_deref(), Ok("true"));
    assert_eq!(env::var("DLO_RUNNER").as_deref(), Ok("github-hosted"));
    assert_eq!(env::var("RUNNER_OS").as_deref(), Ok("Windows"));
    unsafe {
        SetProcessDPIAware();
    }
    let user = RegKey::predef(HKEY_CURRENT_USER);
    absent(user.open_subkey(r"Software\Valve\Steam"));
    absent(fs::symlink_metadata(r"C:\Program Files (x86)\Steam"));
    absent(user.open_subkey(RUN).and_then(|key| key.get_raw_value(ID)));
    let config = PathBuf::from(env::var_os("APPDATA").unwrap()).join(ID);
    absent(fs::symlink_metadata(&config));
    let local = PathBuf::from(env::var_os("LOCALAPPDATA").unwrap());
    absent(fs::symlink_metadata(local.join(ID)));
    absent(fs::symlink_metadata(local.join("Launch Options")));

    let temp = tempfile::tempdir_in(env::var_os("RUNNER_TEMP").unwrap()).unwrap();
    let dir = temp.path().join("Launch Options");
    let exe = dir.join("launch-options.exe");
    let setup = PathBuf::from(env::var_os("DLO_SETUP").unwrap());
    assert_eq!(
        setup.parent().unwrap().canonicalize().unwrap(),
        Path::new("target/release/bundle/nsis")
            .canonicalize()
            .unwrap()
    );
    // NSIS requires the final /D argument to be unquoted even with spaces.
    assert!(
        Command::new(setup)
            .arg("/S")
            .raw_arg(format!("/D={}", dir.display()))
            .status()
            .unwrap()
            .success()
    );
    assert!(exe.is_file());
    let launch = |login| {
        let mut cmd = Command::new(&exe);
        if login {
            cmd.arg("--autostart");
        }
        App(cmd
            .env("HOME", temp.path())
            .env("WEBVIEW2_USER_DATA_FOLDER", temp.path().join("webview"))
            .spawn()
            .unwrap())
    };
    let shell = !unsafe { GetShellWindow() }.is_null();
    let mut app = launch(false);
    let main = app.main(!shell);
    started_minimized(main, shell);
    launch(true).exit();
    started_minimized(main, shell);
    launch(false).exit();
    restored(main, false);
    let run = user
        .open_subkey_with_flags(RUN, KEY_QUERY_VALUE | KEY_SET_VALUE)
        .unwrap();
    let expected = format!("\"{}\" --autostart", exe.display());
    assert_eq!(run.get_value::<String, _>(ID).unwrap(), expected);
    assert!(config.join("login-initialized").is_file());
    let normal = minimum_and_resize(main);
    unsafe {
        ShowWindowAsync(main, SW_MAXIMIZE);
    }
    wait_for("maximization", || {
        (unsafe { IsZoomed(main) } != 0).then_some(())
    });
    post(main, WM_CLOSE, 0, 0);
    if shell {
        visibility(main, false);
        launch(true).exit();
        visibility(main, false);
        launch(false).exit();
        visibility(main, true);
        assert_ne!(unsafe { IsZoomed(main) }, 0);
        let tray = app.window("tray_icon_app");
        post(main, WM_CLOSE, 0, 0);
        visibility(main, false);
        tray_action(&app, tray, "Open Launch Options");
        visibility(main, true);
        assert_ne!(unsafe { IsZoomed(main) }, 0);
        tray_action(&app, tray, "Quit");
    } else {
        println!("::warning::No Explorer shell. Tray activation and quiet startup unverified.");
    }
    app.exit();
    let saved: serde_json::Value =
        serde_json::from_slice(&fs::read(config.join("window-state.json")).unwrap()).unwrap();
    assert_eq!(saved["maximized"], true);
    assert!(saved["width"].as_f64().unwrap() > 0. && saved["height"].as_f64().unwrap() > 0.);

    // The old icon opt-out must neither suppress the tray nor opt out of
    // hidden startup. A missing shell still needs an accessible taskbar.
    let preferences = config.join("desktop-preferences.json");
    fs::write(
        &preferences,
        br#"{"showTrayIcon":false,"closeToTray":true}"#,
    )
    .unwrap();
    let mut quiet = launch(true);
    let hidden = quiet.main(!shell);
    started_minimized(hidden, shell);
    if shell {
        let tray = quiet.window("tray_icon_app");
        post(tray, TRAY_EVENT, 0, WM_LBUTTONUP as isize);
        restored(hidden, true);
        post(hidden, WM_CLOSE, 0, 0);
        visibility(hidden, false);
        tray_action(&quiet, tray, "Quit");
    } else {
        unsafe {
            ShowWindowAsync(hidden, SW_RESTORE);
        }
        restored(hidden, true);
        post(hidden, WM_CLOSE, 0, 0);
    }
    quiet.exit();

    // The startup preference applies to login and ordinary launches alike.
    // Disabling it must preserve the tray and an external login opt-out.
    assert_eq!(run.get_value::<String, _>(ID).unwrap(), expected);
    run.delete_value(ID).unwrap();
    fs::write(
        &preferences,
        br#"{"startMinimized":false,"closeToTray":false}"#,
    )
    .unwrap();
    let mut login = launch(true);
    let visible = login.main(true);
    restored(visible, true);
    unsafe {
        ShowWindowAsync(visible, SW_RESTORE);
    }
    wait_for("restored normal bounds", || {
        (unsafe { IsZoomed(visible) } == 0 && client(visible) == normal).then_some(())
    });
    absent(run.get_raw_value(ID));
    post(visible, WM_CLOSE, 0, 0);
    login.exit();

    let mut manual = launch(false);
    let main = manual.main(true);
    restored(main, false);
    assert_eq!(client(main), normal);
    if shell {
        let tray = manual.window("tray_icon_app");
        unsafe {
            ShowWindowAsync(main, SW_MINIMIZE);
        }
        wait_for("taskbar minimization", || {
            (unsafe { IsIconic(main) } != 0).then_some(())
        });
        post(tray, TRAY_EVENT, 0, WM_LBUTTONUP as isize);
        restored(main, false);
    }
    post(main, WM_CLOSE, 0, 0);
    manual.exit();
    assert!(
        Command::new(dir.join("uninstall.exe"))
            .arg("/S")
            .status()
            .unwrap()
            .success()
    );
    wait_for("uninstallation", || (!exe.exists()).then_some(()));
}
