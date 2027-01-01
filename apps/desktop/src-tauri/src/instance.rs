//! Arbitrate before GTK consumes the activation token or Tauri runs setup.
//! Linux abstract sockets are atomically bound and disappear with the last
//! descriptor, even after a crash. Neither a session bus nor a lock file is
//! required. The listener queues early opens until the window is ready.
use rustix::{
    io::Errno,
    net::{self, AddressFamily, SocketAddrUnix, SocketFlags, SocketType, sockopt},
    process::geteuid,
};
use std::{io, os::fd::OwnedFd, os::unix::fs::MetadataExt, thread, time::Duration};
use tauri::{AppHandle, Manager};

const MAX_TOKEN: usize = 4096;

pub fn acquire(id: &str) -> io::Result<Option<OwnedFd>> {
    let uid = geteuid().as_raw();
    let runtime = std::env::var_os("XDG_RUNTIME_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| format!("/run/user/{uid}").into());
    let scope = runtime
        .metadata()
        .ok()
        .map(|m| (m.dev(), m.ino()))
        .unwrap_or_default();
    let address = SocketAddrUnix::new_abstract_name(
        format!("{id}.{uid}.{}.{}", scope.0, scope.1).as_bytes(),
    )?;
    let token = ["XDG_ACTIVATION_TOKEN", "DESKTOP_STARTUP_ID"]
        .into_iter()
        .filter_map(|key| std::env::var(key).ok())
        .find(|s| !s.is_empty() && s.len() <= MAX_TOKEN)
        .unwrap_or_default();
    claim(&address, (!crate::desktop::autostart()).then_some(&token))
}

fn claim(address: &SocketAddrUnix, open: Option<&str>) -> io::Result<Option<OwnedFd>> {
    for _ in 0..50 {
        let socket = net::socket_with(
            AddressFamily::UNIX,
            SocketType::SEQPACKET,
            SocketFlags::CLOEXEC,
            None,
        )?;
        match net::bind(&socket, address) {
            Ok(()) => {
                net::listen(&socket, 128)?;
                return Ok(Some(socket));
            }
            Err(Errno::ADDRINUSE) => (),
            Err(e) => return Err(e.into()),
        }
        // A competing launch may still be between bind and listen, or the
        // owner may have just exited. Never turn a send failure into a second UI.
        rustix::io::ioctl_fionbio(&socket, true)?;
        match net::connect(&socket, address) {
            Ok(()) => {
                if sockopt::socket_peercred(&socket)?.uid != geteuid() {
                    return Err(io::ErrorKind::PermissionDenied.into());
                }
                if let Some(token) = open {
                    net::send(
                        &socket,
                        format!("open:{token}").as_bytes(),
                        net::SendFlags::NOSIGNAL,
                    )?;
                }
                return Ok(None);
            }
            Err(Errno::CONNREFUSED | Errno::AGAIN) => thread::sleep(Duration::from_millis(10)),
            Err(e) => return Err(e.into()),
        }
    }
    Err(io::ErrorKind::TimedOut.into())
}

fn request(peer: OwnedFd) -> Option<String> {
    if sockopt::socket_peercred(&peer).ok()?.uid != geteuid() {
        return None;
    }
    sockopt::set_socket_timeout(
        &peer,
        sockopt::Timeout::Recv,
        Some(Duration::from_millis(250)),
    )
    .ok()?;
    let mut buf = [0; MAX_TOKEN + 5];
    let (_, size) = net::recv(peer, &mut buf[..], net::RecvFlags::TRUNC).ok()?;
    let token = std::str::from_utf8(buf.get(..size)?)
        .ok()?
        .strip_prefix("open:")?;
    (!token.contains('\0')).then(|| token.to_owned())
}

// Tauri releases resources before an updater restart. Stop accepting requests
// and close both copies of the descriptor before the new process starts.
struct Listener(OwnedFd, Option<thread::JoinHandle<()>>);
impl tauri::Resource for Listener {}
impl Drop for Listener {
    fn drop(&mut self) {
        let _ = net::shutdown(&self.0, net::Shutdown::Both);
        if let Some(worker) = self.1.take() {
            let _ = worker.join();
        }
    }
}

pub fn listen(app: &AppHandle, socket: OwnedFd) -> io::Result<()> {
    let handle = app.clone();
    let fd = socket.try_clone()?;
    let worker = thread::Builder::new()
        .name("desktop-open".into())
        .spawn(move || {
            loop {
                match net::accept_with(&fd, SocketFlags::CLOEXEC) {
                    Ok(peer) => {
                        if let Some(token) = request(peer) {
                            crate::desktop::open(&handle, Some(token));
                        }
                    }
                    Err(Errno::INTR) => continue,
                    Err(_) => break,
                }
            }
        })?;
    app.resources_table().add(Listener(socket, Some(worker)));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;

    fn private(tag: &str) -> SocketAddrUnix {
        let name = format!("launch-options-test.{}.{tag}", std::process::id());
        SocketAddrUnix::new_abstract_name(name.as_bytes()).unwrap()
    }

    fn next(socket: &OwnedFd) -> Option<String> {
        request(net::accept_with(socket, SocketFlags::CLOEXEC).unwrap())
    }

    #[test]
    fn one_owner_queues_every_open_during_a_startup_race() {
        let addr = private("race");
        let barrier = Barrier::new(12);
        let mut results = thread::scope(|scope| {
            let launches: Vec<_> = (0..12)
                .map(|_| {
                    scope.spawn(|| {
                        barrier.wait();
                        claim(&addr, Some("launch-token")).unwrap()
                    })
                })
                .collect();
            launches
                .into_iter()
                .filter_map(|t| t.join().unwrap())
                .collect::<Vec<_>>()
        });
        assert_eq!(results.len(), 1);
        let listener = results.pop().unwrap();
        rustix::io::ioctl_fionbio(&listener, true).unwrap();
        for _ in 1..12 {
            assert_eq!(next(&listener).as_deref(), Some("launch-token"));
        }
        drop(listener);
        assert!(claim(&addr, None).unwrap().is_some());
    }

    #[test]
    fn quiet_login_is_silent_and_only_bounded_open_requests_are_accepted() {
        let addr = private("handoff");
        let listener = claim(&addr, None).unwrap().unwrap();
        rustix::io::ioctl_fionbio(&listener, true).unwrap();
        for token in [
            None,
            Some(""),
            Some("startup_TIME1234"),
            Some("bad\0id"),
            Some(&"a".repeat(MAX_TOKEN + 1)),
        ] {
            assert!(claim(&addr, token).unwrap().is_none());
            assert_eq!(
                next(&listener).as_deref(),
                token.filter(|t| !t.contains('\0') && t.len() <= MAX_TOKEN)
            );
        }
    }

    #[test]
    fn listener_releases_before_restart() {
        let addr = private("restart");
        let socket = claim(&addr, None).unwrap().unwrap();
        let fd = socket.try_clone().unwrap();
        let worker = thread::spawn(move || {
            let _ = net::accept(&fd);
        });
        drop(Listener(socket, Some(worker)));
        assert!(claim(&addr, None).unwrap().is_some());
    }
}
