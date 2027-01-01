use super::*;
use std::cell::Cell;
use std::net::SocketAddr;
use std::net::TcpListener;

thread_local! {
    pub static SERVER: Cell<Option<SocketAddr>> = const { Cell::new(None) };
}

fn target() -> Value {
    json!({"title":"SharedJSContext","url":"https://steamloopback.host/routes/library/home","type":"page","id":"0123ABC"})
}

fn http(targets: Value) -> String {
    let len = targets.to_string().len();
    format!("HTTP/1.1 200 OK\r\nContent-Length: {len}\r\n\r\n{targets}")
}

#[test]
fn rejects_ambiguous_contexts_spoofed_origins_and_invalid_ids() {
    assert_eq!(
        shared_context(http(json!([target()])).as_bytes()).unwrap(),
        "0123ABC"
    );
    assert!(shared_context(http(json!([target(), target()])).as_bytes()).is_none());
    for (field, value) in [
        ("url", "https://steamloopback.host.example/"),
        ("type", "worker"),
        ("id", "../x"),
        ("title", "Library"),
    ] {
        let mut bad = target();
        bad[field] = json!(value);
        assert!(shared_context(http(json!([bad])).as_bytes()).is_none());
    }
}

#[cfg(target_os = "linux")]
#[test]
fn owner_checks_the_accepted_connection_pid_and_installation() {
    use std::{
        fs,
        os::unix::{fs::MetadataExt, fs::symlink},
    };
    let temp = tempfile::tempdir().unwrap();
    let proc = temp.path();
    let uid = proc.metadata().unwrap().uid();
    for dir in ["net", "self", "231/fd"] {
        fs::create_dir_all(proc.join(dir)).unwrap();
    }
    fs::write(proc.join("231/comm"), "steamwebhelper\n").unwrap();
    fs::write(proc.join("231/status"), "PPid:\t123\n").unwrap();
    symlink("/fixture/ubuntu12_64/steamwebhelper", proc.join("231/exe")).unwrap();
    symlink("socket:[987]", proc.join("231/fd/5")).unwrap();
    fs::write(proc.join("net/tcp"),format!(" 0: 0100007F:1F90 00000000:0000 0A 0:0 00:0 0 {uid} 0 987\n 1: 0100007F:1F90 0100007F:1234 01 0:0 00:0 0 {uid} 0 988\n")).unwrap();
    let root = Path::new("/fixture");
    assert!(owner::linux(proc, root, 123, 8080, None).is_some());
    assert!(owner::linux(proc, root, 123, 8080, Some(0x1234)).is_none());
    symlink("socket:[988]", proc.join("231/fd/6")).unwrap();
    assert!(owner::linux(proc, root, 123, 8080, Some(0x1234)).is_some());
    assert!(owner::linux(proc, root, 123, 8080, Some(0x1235)).is_none());
    assert!(owner::linux(proc, root, 124, 8080, None).is_none());
    assert!(owner::linux(proc, Path::new("/other"), 123, 8080, None).is_none());
}

// Synthetic transport. Only the server address changes for these calls.
// The normal client handshake and request serialization are exercised.
#[cfg(target_os = "linux")]
pub fn serve<T>(reply: Value, operation: impl FnOnce() -> T) -> (T, Value) {
    serve_with(move |_| reply, operation)
}

fn serve_with<T>(
    respond: impl FnOnce(&Value) -> Value + Send + 'static,
    operation: impl FnOnce() -> T,
) -> (T, Value) {
    let (result, mut requests) = serve_sequence([respond], operation);
    (result, requests.pop().unwrap())
}

pub fn serve_sequence<T, const N: usize>(
    responses: [impl FnOnce(&Value) -> Value + Send + 'static; N],
    operation: impl FnOnce() -> T,
) -> (T, Vec<Value>) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    SERVER.set(Some(listener.local_addr().unwrap()));
    fn request(listener: &TcpListener, respond: impl FnOnce(&Value) -> Value) -> Value {
        listener.set_nonblocking(true).unwrap();
        let accept = || {
            let start = Instant::now();
            loop {
                match listener.accept() {
                    Ok((socket, _)) => {
                        socket.set_nonblocking(false).unwrap();
                        socket
                            .set_read_timeout(Some(Duration::from_secs(3)))
                            .unwrap();
                        return socket;
                    }
                    Err(e)
                        if e.kind() == std::io::ErrorKind::WouldBlock
                            && start.elapsed().as_secs() < 3 =>
                    {
                        std::thread::sleep(Duration::from_millis(5))
                    }
                    Err(e) => panic!("missing synthetic IPC request: {e}"),
                }
            }
        };
        let mut client = accept();
        let mut lines = BufReader::new(&client).lines();
        assert_eq!(lines.next().unwrap().unwrap(), "GET /json/list HTTP/1.1");
        while !lines.next().unwrap().unwrap().is_empty() {}
        client
            .write_all(http(json!([target()])).as_bytes())
            .unwrap();
        let mut socket = tungstenite::accept(accept()).unwrap();
        fn rpc(
            socket: &mut WebSocket<TcpStream>,
            id: u64,
            response: impl FnOnce(&Value) -> Value,
        ) -> Value {
            let msg: Value =
                serde_json::from_str(socket.read().unwrap().to_text().unwrap()).unwrap();
            assert_eq!(msg["id"], id);
            let result = response(&msg);
            socket
                .send(Message::Text(
                    json!({"id":id,"result":{"result":result}})
                        .to_string()
                        .into(),
                ))
                .unwrap();
            msg
        }
        let first = rpc(&mut socket, 1, |_| json!({"objectId":"global"}));
        assert_eq!(first["params"]["expression"], "globalThis");
        let second = rpc(&mut socket, 2, |msg| {
            assert_eq!(msg["method"], "Runtime.callFunctionOn");
            let params = &msg["params"];
            assert_eq!(params["functionDeclaration"], DETAILS);
            assert_eq!(params["objectId"], "global");
            assert_eq!(params["awaitPromise"], true);
            assert_eq!(params["returnByValue"], true);
            json!({"value":respond(&params["arguments"][0]["value"])})
        });
        second["params"]["arguments"][0]["value"].clone()
    }
    let server = std::thread::spawn(move || {
        responses
            .into_iter()
            .map(|respond| request(&listener, respond))
            .collect()
    });
    let result = operation();
    SERVER.set(None);
    (result, server.join().unwrap())
}

// Unlike the canned protocol replies, this fixture runs the actual details
// callback against a persistent, synthetic shortcut. No Steam client needed.
#[test]
fn live_shortcut_roundtrip_through_javascript() {
    use std::process::{Command, Stdio};
    let temp = tempfile::tempdir().unwrap();
    let state = temp.path().join("synthetic-value");
    std::fs::write(&state, "-initial").unwrap();
    let entry = Entry {
        app_id: 0xc000002a,
        name: "Game".into(),
        executable: r#""C:\Games Beta\Game.exe""#.into(),
        start_dir: r#"C:\Games Beta"#.into(),
        ..Default::default()
    };
    let request = |change: Option<(&str, &str)>| {
        let file = state.clone();
        serve_with(
            move |args| {
                let mut node = Command::new("node")
                    .arg("tests/shortcut-client.cjs")
                    .arg(file)
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .spawn()
                    .unwrap();
                serde_json::to_writer(node.stdin.take().unwrap(), args).unwrap();
                let output = node.wait_with_output().unwrap();
                assert!(output.status.success());
                serde_json::from_slice(&output.stdout).unwrap()
            },
            || {
                Client::connect(temp.path(), 1, 42)
                    .unwrap()
                    .details(std::slice::from_ref(&entry), change)
                    .pop()
                    .unwrap()
            },
        )
        .0
    };
    let placeholder = r#"%command% "C:\Game Data\資料" -profile "A B" -log"#;
    let direct = r#""C:\Games Beta\替代.exe" "C:\Game Data\資料" -profile "A B" -log"#;
    assert_eq!(request(None).unwrap(), "-initial");
    assert_eq!(
        request(Some(("-initial", placeholder))).unwrap(),
        placeholder
    );
    assert_eq!(request(None).unwrap(), placeholder);
    assert_eq!(request(Some((placeholder, direct))).unwrap(), direct);
    assert_eq!(request(None).unwrap(), direct);
    assert_eq!(request(Some(("-initial", "stale"))).unwrap_err(), STALE);
    assert_eq!(request(None).unwrap(), direct);
    assert_eq!(request(Some((direct, ""))).unwrap(), "");
    assert_eq!(request(None).unwrap(), "");
}
