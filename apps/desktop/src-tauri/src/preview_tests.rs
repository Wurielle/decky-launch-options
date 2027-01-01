use super::*;
use serde_json::json;
use std::fs;

fn draft(original: &str) -> Draft {
    serde_json::from_value(json!({
        "profiles": {"42": {"originalLaunchOptions": original}},
        "launchOptions": [],
        "environmentVariableMerges": [],
    }))
    .unwrap()
}

#[test]
fn rejects_other_profiles_and_oversized_requests_before_starting_python() {
    assert!(draft("").request(0).is_err());
    assert!(draft("").request(7).is_err());
    assert!(draft(&"x".repeat(LIMIT)).request(42).is_err());
    let mut invalid = serde_json::to_value(draft("")).unwrap();
    invalid["run"] = json!("other.py");
    assert!(serde_json::from_value::<Draft>(invalid).is_err());
}

#[test]
fn uses_only_the_draft_and_bundled_sources_and_reuses_the_process() {
    tauri::async_runtime::block_on(async {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("Profile 雪");
        let preview = Preview::default();
        let render = |draft| preview.render(Some(home.clone()), 42, draft);
        // Even a missing profile and no Steam installation must work.
        let original = concat!(
            r#"export WINEDLLOVERRIDES="${WINEDLLOVERRIDES:+$WINEDLLOVERRIDES;}${DLOR_OPTISCALER_PROXY:-dxgi}=n,b" && "#,
            "SteamDeck=0 ~/.dlor/run dlor-optiscaler install -- %command%"
        );
        let command = render(draft(original)).await.unwrap();
        #[cfg(windows)]
        assert_eq!(
            command,
            format!(
                r#"STEAMDECK=0 "{0}\.dlo\python\python.exe" -IB "{0}\.dlor\run.py" dlor-optiscaler install -- %command%"#,
                home.display()
            )
        );
        #[cfg(target_os = "linux")]
        assert_eq!(command, original);
        assert!(!home.exists());
        let (pid, root) = {
            let slot = preview.worker.lock().await;
            let interpreter = slot.as_ref().unwrap();
            (
                interpreter.child.id().unwrap(),
                interpreter._dir.path().to_owned(),
            )
        };
        let mut next = draft("%command% -雪");
        next.profiles["42"]["overrideCommandEnabled"] = json!(true);
        next.profiles["42"]["overrideCommand"] = json!("missing-game --custom");
        let command = render(next).await.unwrap();
        assert!(command.starts_with("missing-game --custom "));
        assert!(command.contains("-雪"));
        assert_eq!(render(draft("")).await.unwrap(), "%command%");
        assert_eq!(
            preview.worker.lock().await.as_ref().unwrap().child.id(),
            Some(pid)
        );
        assert!(!home.exists());
        timeout(DEADLINE, preview.stop()).await.unwrap();
        assert!(!root.exists());
        // A late IPC task may still run as the native event loop exits.
        // It must not recreate the interpreter after shutdown.
        assert_eq!(render(draft("")).await.unwrap_err(), ERROR);
        preview.stop().await;
    });
}

#[test]
fn shutdown_interrupts_blocked_io_and_rejects_queued_work() {
    tauri::async_runtime::block_on(async {
        let home = tempfile::tempdir().unwrap();
        let preview = Preview::default();
        let render = || preview.render(Some(home.path().to_owned()), 42, draft(""));
        let mut active = Interpreter::start(home.path()).await.unwrap();
        let root = active._dir.path().to_owned();
        // Read from an idle interpreter so the exchange can never get a reply.
        let mut idle = Interpreter::start(home.path()).await.unwrap();
        std::mem::swap(&mut active.output, &mut idle.output);
        *preview.worker.lock().await = Some(active);
        let (first, queued, ()) = timeout(DEADLINE, async {
            tokio::join!(biased; render(), render(), preview.stop())
        })
        .await
        .expect("shutdown waited for the preview deadline");
        idle.stop().await;
        assert_eq!(first.unwrap_err(), ERROR);
        assert_eq!(queued.unwrap_err(), ERROR);
        assert!(preview.worker.lock().await.is_none());
        assert!(!root.exists());
    });
}

#[test]
fn oversized_reply_is_discarded_without_blocking_the_next_request() {
    tauri::async_runtime::block_on(async {
        let temp = tempfile::tempdir().unwrap();
        let preview = Preview::default();
        let render = |draft| preview.render(Some(temp.path().to_owned()), 42, draft);
        // A small number of repeated assignments expands beyond a single
        // response frame. Both directions exceed the system pipe capacity.
        let large: Draft = serde_json::from_value(json!({
            "profiles": {"42": {"originalLaunchOptions": "X=a"}},
            "launchOptions": [
                {"id": "b", "off": "X=b"},
                {"id": "c", "off": "X=c"}
            ],
            "environmentVariableMerges": [{"name": "X", "delimiter": "x".repeat(LIMIT / 2)}],
        }))
        .unwrap();
        assert_eq!(render(large).await.unwrap_err(), ERROR);
        assert!(preview.worker.lock().await.is_none());
        assert_eq!(render(draft("")).await.unwrap(), "%command%");
        preview.stop().await;
    });
}

#[test]
fn ignores_custom_launchers_and_recovers_after_a_failed_preview() {
    tauri::async_runtime::block_on(async {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        let preview = Preview::default();
        let render = |draft| preview.render(Some(home.to_owned()), 42, draft);
        let installed = home.join(".dlo");
        fs::create_dir(&installed).unwrap();
        for file in ["run.py", "shared.py", "sitecustomize.py", "settings.json"] {
            fs::write(installed.join(file), "raise AssertionError()").unwrap();
        }
        let mut bad = draft("");
        bad.profiles["42"]["state"] = json!("invalid");
        assert_eq!(render(bad).await.unwrap_err(), ERROR);
        assert!(preview.worker.lock().await.is_none());
        let command = r#"echo %PATH% > should-never-exist && missing-wrapper %command% -ok"#;
        let result = render(draft(command)).await.unwrap();
        assert!(result.contains("%PATH%"));
        assert!(result.contains("missing-wrapper %command% -ok"));
        let slot = preview.worker.lock().await;
        let root = slot.as_ref().unwrap()._dir.path();
        assert!(!root.join("should-never-exist").exists());
        assert!(!home.join(".dlor").exists());
        assert_eq!(fs::read_dir(&installed).unwrap().count(), 4);
        drop(slot);
        preview.stop().await;
    });
}
