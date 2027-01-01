//! One isolated interpreter per desktop session. Only the embedded launcher
//! is imported. A draft is a single UTF-8 JSON frame, never code or argv.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tempfile::TempDir;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdout, Command};
use tokio::sync::{Mutex, watch};
use tokio::time::timeout;

const LIMIT: usize = 1024 * 1024;
const DEADLINE: Duration = Duration::from_secs(5);
const ERROR: &str = "Failed to load launch command";

const BRIDGE: &str = r#"
import json, sys
sys.path.insert(0, sys.argv.pop())
import run

for line in sys.stdin.buffer:
    appid, settings = json.loads(line.decode('utf-8'))
    run.validate_settings(settings)
    command = run.preview_command(settings, appid)
    sys.stdout.buffer.write(json.dumps(command, ensure_ascii=False).encode('utf-8') + b'\n')
    sys.stdout.buffer.flush()
    del line, appid, settings, command
"#;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Draft {
    profiles: Map<String, Value>,
    launch_options: Vec<Map<String, Value>>,
    environment_variable_merges: Vec<Map<String, Value>>,
}

impl Draft {
    fn request(self, app_id: u32) -> Result<Vec<u8>, String> {
        if app_id == 0 || self.profiles.keys().any(|id| id != &app_id.to_string()) {
            return Err(ERROR.into());
        }
        // A delimiter can be repeated once per option in a merged variable.
        for rule in &self.environment_variable_merges {
            if let Some(delimiter) = rule.get("delimiter")
                && delimiter
                    .as_str()
                    .is_none_or(|s| s.len() > LIMIT / self.launch_options.len().max(1))
            {
                return Err(ERROR.into());
            }
        }
        let mut bytes = serde_json::to_vec(&(app_id, self)).map_err(|_| ERROR)?;
        if bytes.len() > LIMIT {
            return Err(ERROR.into());
        }
        bytes.push(b'\n');
        Ok(bytes)
    }
}

// Use a fresh private directory for each process. Never reuse files after
// the interpreter exits, or search the installed launcher or current directory.
fn prepare() -> io::Result<(TempDir, PathBuf)> {
    let mut builder = tempfile::Builder::new();
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    let dir = builder.prefix("dlo-preview-").tempdir()?;
    let root = dir.path();
    if !root.is_absolute() {
        return Err(io::Error::other(ERROR));
    }
    #[cfg(windows)]
    let executable = {
        for &(name, bytes) in crate::windows_runtime::ASSETS {
            if let Some(file) = name.strip_prefix(".dlo/python/") {
                // In the installed runtime ".." contains shared.py. Here both
                // modules live beside Python and the parent is untrusted.
                if let Some(version) = file.strip_suffix("._pth") {
                    std::fs::write(root.join(file), format!("{version}.zip\r\n.\r\n"))?;
                } else {
                    std::fs::write(root.join(file), bytes)?;
                }
            }
        }
        root.join("python.exe")
    };
    #[cfg(target_os = "linux")]
    let executable = PathBuf::from("/usr/bin/python3");
    std::fs::write(
        root.join("shared.py"),
        include_bytes!("../../../../shared.py"),
    )?;
    std::fs::write(root.join("run.py"), include_bytes!("../../../../run.py"))?;
    Ok((dir, executable))
}

struct Interpreter {
    child: Child,
    output: BufReader<ChildStdout>,
    _dir: TempDir,
}

impl Interpreter {
    async fn start(home: &Path) -> Result<Self, String> {
        let (dir, executable) = tauri::async_runtime::spawn_blocking(prepare)
            .await
            .map_err(|_| ERROR)?
            .map_err(|_| ERROR)?;
        let mut command = Command::new(executable);
        command
            .env_clear()
            .current_dir(dir.path())
            .env("HOME", home)
            .args(["-ISB", "-X", "utf8", "-c", BRIDGE])
            .arg(dir.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        command
            .env("USERPROFILE", home)
            .env("SystemRoot", std::env::var_os("SystemRoot").ok_or(ERROR)?)
            .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        let mut child = command.spawn().map_err(|_| ERROR)?;
        let output = BufReader::new(child.stdout.take().ok_or(ERROR)?);
        Ok(Self {
            child,
            output,
            _dir: dir,
        })
    }

    async fn exchange(&mut self, frame: &[u8]) -> io::Result<String> {
        let input = self.child.stdin.as_mut().unwrap();
        input.write_all(frame).await?;
        input.flush().await?;
        let mut reply = Vec::new();
        (&mut self.output)
            .take((LIMIT + 1) as u64)
            .read_until(b'\n', &mut reply)
            .await?;
        if reply.last() != Some(&b'\n') {
            return Err(io::Error::other(ERROR));
        }
        Ok(serde_json::from_slice(&reply)?)
    }

    async fn stop(mut self) {
        // Wait for Windows to release the executable before dropping TempDir.
        // kill_on_drop is the fallback if the OS doesn't report exit in time.
        let _ = timeout(DEADLINE, self.child.kill()).await;
    }
}

#[derive(Default)]
pub struct Preview {
    worker: Mutex<Option<Interpreter>>,
    stopping: watch::Sender<bool>,
}

impl Preview {
    pub async fn render(
        &self,
        home: Option<PathBuf>,
        app_id: u32,
        settings: Draft,
    ) -> Result<String, String> {
        let home = home.filter(|p| p.is_absolute()).ok_or(ERROR)?;
        let frame = settings.request(app_id)?;
        let mut slot = timeout(DEADLINE, self.worker.lock())
            .await
            .map_err(|_| ERROR)?;
        let mut stopping = self.stopping.subscribe();
        if *stopping.borrow() {
            return Err(ERROR.into());
        }
        // A cancelled or timed-out exchange must never supply a stale reply
        // to the next caller. Only put a healthy interpreter back.
        let mut worker = match slot.take() {
            Some(worker) => worker,
            None => timeout(DEADLINE, Interpreter::start(&home))
                .await
                .map_err(|_| ERROR)??,
        };
        tokio::select! {
            _ = stopping.wait_for(|stop| *stop) => {}
            result = timeout(DEADLINE, worker.exchange(&frame)) => {
                if let Ok(Ok(reply)) = result {
                    *slot = Some(worker);
                    return Ok(reply);
                }
            }
        }
        worker.stop().await;
        Err(ERROR.into())
    }

    pub async fn stop(&self) {
        // Wake a blocked exchange and reject any queued IPC work before
        // waiting for the interpreter on the native exit event.
        self.stopping.send_replace(true);
        if let Some(worker) = self.worker.lock().await.take() {
            worker.stop().await;
        }
    }
}

#[cfg(test)]
#[path = "preview_tests.rs"]
mod tests;
