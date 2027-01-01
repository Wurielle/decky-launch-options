//! Optional, already available Steam UI interface. The regular config-store
//! IPC cannot edit shortcuts. Never enable debugging, launch another process,
//! follow a supplied URL, or accept a script or endpoint from the frontend.
use super::{CHANGED, Entry, LIVE};
use crate::steam_library::{CHANGED as ACCOUNT, STALE};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddrV4, TcpStream};
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tungstenite::{Message, WebSocket, client::client_with_config, protocol::WebSocketConfig};

#[path = "owner.rs"]
mod owner;

const PORT: u16 = 8080;
const LIMIT: usize = 4 * 1024 * 1024;
const DETAILS: &str = include_str!("details.js");
const UNCONFIRMED: &str =
    "The client did not confirm the shortcut launch options. Refresh to check the result.";

pub struct Client {
    socket: WebSocket<TcpStream>,
    window: String,
    user: u32,
}

#[cfg(test)]
#[path = "tests.rs"]
pub(crate) mod tests;

impl Client {
    pub fn connect(root: &Path, pid: u32, user: u32) -> Option<Self> {
        #[cfg(test)]
        if let Some(addr) = tests::SERVER.get() {
            return Self::open(user, || TcpStream::connect(addr).ok());
        }
        if user == 0 || !owner::matches(root, pid, PORT, None) {
            return None;
        }
        let connect = || {
            let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, PORT);
            let stream =
                TcpStream::connect_timeout(&address.into(), Duration::from_secs(1)).ok()?;
            // Check the accepted socket too. A listener can disappear and
            // another process can bind the same port between connections.
            let peer = stream.local_addr().ok()?.port();
            // The kernel can finish connect before the helper calls accept.
            let accepted = (0..5).any(|attempt| {
                if attempt != 0 {
                    std::thread::sleep(Duration::from_millis(20));
                }
                owner::matches(root, pid, PORT, Some(peer))
            });
            if !accepted {
                return None;
            }
            stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
            stream
                .set_write_timeout(Some(Duration::from_secs(2)))
                .ok()?;
            Some(stream)
        };
        Self::open(user, connect)
    }

    fn open(user: u32, connect: impl Fn() -> Option<TcpStream>) -> Option<Self> {
        let mut http = connect()?;
        http.write_all(
            b"GET /json/list HTTP/1.1\r\nHost: 127.0.0.1:8080\r\nConnection: close\r\n\r\n",
        )
        .ok()?;
        let id = shared_context(http)?;
        let url = format!("ws://127.0.0.1:{PORT}/devtools/page/{id}");
        let config = WebSocketConfig::default()
            .max_message_size(Some(LIMIT))
            .max_frame_size(Some(LIMIT));
        let (mut socket, _) = client_with_config(url, connect()?, Some(config)).ok()?;
        // Obtain the global object's handle. Passing user data as CDP
        // CallArgument values keeps it out of the function source.
        let message = json!({"id":1, "method":"Runtime.evaluate",
            "params":{"expression":"globalThis","silent":true}});
        let window = call(&mut socket, message, 2)?["objectId"]
            .as_str()?
            .to_owned();
        Some(Self {
            socket,
            window,
            user,
        })
    }

    pub fn details(
        &mut self,
        entries: &[Entry],
        change: Option<(&str, &str)>,
    ) -> Vec<Result<String, String>> {
        let mut results = Vec::with_capacity(entries.len());
        // Bound each batch and keep only one connection per library scan.
        for batch in entries.chunks(256) {
            let Some(values) = self.request(batch, change) else {
                break;
            };
            for value in values {
                let current = match value["value"].as_str() {
                    Some(v) if !v.contains('\0') && change.is_none_or(|(_, next)| v == next) => {
                        Ok(v.to_owned())
                    }
                    _ => Err(match value["error"].as_str() {
                        Some("account") => ACCOUNT,
                        Some("identity") => CHANGED,
                        Some("stale") => STALE,
                        Some("unconfirmed") => UNCONFIRMED,
                        _ if change.is_some() => UNCONFIRMED,
                        _ => LIVE,
                    }
                    .to_owned()),
                };
                results.push(current);
            }
        }
        let error = if change.is_some() { UNCONFIRMED } else { LIVE };
        results.resize_with(entries.len(), || Err(error.into()));
        results
    }

    fn request(&mut self, entries: &[Entry], change: Option<(&str, &str)>) -> Option<Vec<Value>> {
        if change.is_some() && entries.len() != 1 {
            return None;
        }
        let entries = entries
            .iter()
            .map(|e| {
                json!({
                    "id":e.app_id, "name":e.name, "exe":e.executable, "dir":e.start_dir
                })
            })
            .collect::<Vec<_>>();
        let deadline = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis() as u64
            + 3000;
        let args = json!({
            "account":(0x0110_0001_0000_0000_u64 | u64::from(self.user)).to_string(),
            "entries":entries,
            "change":change.map(|(expected,value)|json!({"expected":expected,"value":value})),
            "deadline":deadline
        });
        let message = json!({"id":2, "method":"Runtime.callFunctionOn", "params":{
            "objectId":self.window, "functionDeclaration":DETAILS, "arguments":[{"value":args}],
            "awaitPromise":true, "returnByValue":true, "silent":true
        }});
        let mut result = call(
            &mut self.socket,
            message,
            if change.is_some() { 10 } else { 5 },
        )?;
        let Value::Array(values) = result["value"].take() else {
            return None;
        };
        (values.len() == entries.len()).then_some(values)
    }
}

fn call(socket: &mut WebSocket<TcpStream>, message: Value, seconds: u64) -> Option<Value> {
    let payload = message.to_string();
    if payload.len() > LIMIT {
        return None;
    }
    let deadline = Instant::now() + Duration::from_secs(seconds);
    socket.send(Message::Text(payload.into())).ok()?;
    loop {
        socket
            .get_ref()
            .set_read_timeout(Some(deadline.checked_duration_since(Instant::now())?))
            .ok()?;
        match socket.read().ok()? {
            Message::Text(body) => {
                let mut reply: Value = serde_json::from_str(&body).ok()?;
                if reply.get("id").is_none() {
                    continue;
                }
                if reply["id"] != message["id"] || !reply["result"]["exceptionDetails"].is_null() {
                    return None;
                }
                return Some(reply["result"]["result"].take());
            }
            Message::Ping(_) | Message::Pong(_) => continue,
            _ => return None,
        }
    }
}

fn shared_context(http: impl Read) -> Option<String> {
    let mut reader = BufReader::new(http.take(LIMIT as u64));
    let mut lines = reader.by_ref().lines();
    if lines.next()?.ok()?.split_ascii_whitespace().nth(1)? != "200" {
        return None;
    }
    let mut len = None;
    for line in lines {
        let line = line.ok()?;
        if line.is_empty() {
            break;
        }
        let (name, value) = line.split_once(':')?;
        if name.eq_ignore_ascii_case("content-length") {
            len = Some(value.trim().parse::<usize>().ok()?);
        }
    }
    let mut body = vec![0; len.filter(|v| *v <= LIMIT)?];
    reader.read_exact(&mut body).ok()?;
    let targets: Vec<Value> = serde_json::from_slice(&body).ok()?;
    let mut matches = targets.iter().filter(|target| {
        target["type"] == "page"
            && matches!(
                target["title"].as_str(),
                Some("SharedJSContext" | "Steam Shared Context presented by Valve™")
            )
            && target["url"]
                .as_str()
                .is_some_and(|url| url.starts_with("https://steamloopback.host/"))
    });
    let id = matches.next()?["id"].as_str()?;
    (matches.next().is_none()
        && !id.is_empty()
        && id.len() <= 128
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
    .then(|| id.to_owned())
}
