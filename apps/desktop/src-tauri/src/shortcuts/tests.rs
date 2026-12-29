use super::*;
use std::cell::Cell;
use std::net::SocketAddr;
#[cfg(target_os = "linux")]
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
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    SERVER.set(Some(listener.local_addr().unwrap()));
    let server = std::thread::spawn(move || {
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
        let mut rpc = |id: u64, result: Value| {
            let msg: Value =
                serde_json::from_str(socket.read().unwrap().to_text().unwrap()).unwrap();
            assert_eq!(msg["id"], id);
            socket
                .send(Message::Text(
                    json!({"id":id,"result":{"result":result}})
                        .to_string()
                        .into(),
                ))
                .unwrap();
            msg
        };
        let first = rpc(1, json!({"objectId":"global"}));
        assert_eq!(first["params"]["expression"], "globalThis");
        let second = rpc(2, json!({"value":reply}));
        assert_eq!(second["method"], "Runtime.callFunctionOn");
        assert_eq!(second["params"]["functionDeclaration"], DETAILS);
        second["params"]["arguments"][0]["value"].clone()
    });
    let result = operation();
    SERVER.set(None);
    (result, server.join().unwrap())
}
