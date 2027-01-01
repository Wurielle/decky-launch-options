//! Accept only the selected installation's web helper, descended from the
//! already authenticated client PID. No application data is sent until the
//! server side of the loopback connection also passes the ownership check.
use std::path::Path;

#[cfg(target_os = "linux")]
pub fn matches(root: &Path, pid: u32, port: u16, peer: Option<u16>) -> bool {
    linux(Path::new("/proc"), root, pid, port, peer).is_some()
}

#[cfg(target_os = "linux")]
pub(super) fn linux(
    proc: &Path,
    root: &Path,
    pid: u32,
    port: u16,
    peer: Option<u16>,
) -> Option<()> {
    use std::{fs, os::unix::fs::MetadataExt};
    let local = format!("0100007F:{port:04X}");
    let remote = peer.map_or_else(|| "00000000:0000".into(), |p| format!("0100007F:{p:04X}"));
    let state = if peer.is_some() { "01" } else { "0A" };
    let tcp = fs::read_to_string(proc.join("net/tcp")).ok()?;
    let uid = fs::metadata(proc.join("self")).ok()?.uid();
    let mut sockets = tcp.lines().filter_map(|line| {
        let mut fields = line.split_ascii_whitespace();
        if fields.nth(1)? != local
            || fields.next()? != remote
            || fields.next()? != state
            || fields.nth(3)?.parse::<u32>().ok()? != uid
        {
            return None;
        }
        fields.nth(1)?.parse::<u64>().ok().filter(|v| *v != 0)
    });
    let socket = format!("socket:[{}]", sockets.next()?);
    if sockets.next().is_some() {
        return None;
    }
    for entry in fs::read_dir(proc).ok()?.flatten() {
        let process = entry.path();
        if entry.file_name().to_string_lossy().parse::<u32>().is_err()
            || fs::read(process.join("comm")).ok().as_deref() != Some(b"steamwebhelper\n")
            || !process.metadata().is_ok_and(|meta| meta.uid() == uid)
        {
            continue;
        }
        let Ok(exe) = fs::read_link(process.join("exe")) else {
            continue;
        };
        if !exe.starts_with(root) || exe.file_name()? != "steamwebhelper" {
            continue;
        }
        let Ok(fds) = fs::read_dir(process.join("fd")) else {
            continue;
        };
        if !fds
            .flatten()
            .any(|fd| fs::read_link(fd.path()).is_ok_and(|link| link == Path::new(&socket)))
        {
            continue;
        }
        let mut parent = process;
        for _ in 0..32 {
            let ppid = fs::read_to_string(parent.join("status"))
                .ok()?
                .lines()
                .find_map(|s| s.strip_prefix("PPid:"))?
                .trim()
                .parse::<u32>()
                .ok()?;
            if ppid == pid {
                return Some(());
            }
            if ppid <= 1 {
                return None;
            }
            parent = proc.join(ppid.to_string());
        }
    }
    None
}

#[cfg(windows)]
pub fn matches(root: &Path, pid: u32, port: u16, peer: Option<u16>) -> bool {
    use std::collections::HashMap;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, ERROR_INSUFFICIENT_BUFFER, INVALID_HANDLE_VALUE},
        NetworkManagement::IpHelper::*,
        Networking::WinSock::AF_INET,
        System::{Diagnostics::ToolHelp::*, Threading::*},
    };
    // The returned TCP table starts with a DWORD count and has DWORD alignment.
    // Allocate the size reported by the OS, checking again in case of churn.
    unsafe {
        let mut size = 0;
        if GetExtendedTcpTable(
            std::ptr::null_mut(),
            &mut size,
            0,
            AF_INET.into(),
            TCP_TABLE_OWNER_PID_ALL,
            0,
        ) != ERROR_INSUFFICIENT_BUFFER
            || !(4..=16_777_216).contains(&size)
        {
            return false;
        }
        let mut buf = vec![0_u32; (size as usize).div_ceil(4)];
        if GetExtendedTcpTable(
            buf.as_mut_ptr().cast(),
            &mut size,
            0,
            AF_INET.into(),
            TCP_TABLE_OWNER_PID_ALL,
            0,
        ) != 0
        {
            return false;
        }
        let count = buf[0] as usize;
        if count > (buf.len() - 1) * 4 / size_of::<MIB_TCPROW_OWNER_PID>() {
            return false;
        }
        let rows =
            std::slice::from_raw_parts(buf.as_ptr().add(1).cast::<MIB_TCPROW_OWNER_PID>(), count);
        let localhost = u32::from_ne_bytes([127, 0, 0, 1]);
        let mut owners = rows.iter().filter(|r| {
            r.dwLocalAddr == localhost
                && u16::from_be(r.dwLocalPort as u16) == port
                && match peer {
                    None => r.dwState == MIB_TCP_STATE_LISTEN as u32,
                    Some(p) => {
                        r.dwState == MIB_TCP_STATE_ESTAB as u32
                            && r.dwRemoteAddr == localhost
                            && u16::from_be(r.dwRemotePort as u16) == p
                    }
                }
        });
        let Some(row) = owners.next() else {
            return false;
        };
        if owners.next().is_some() {
            return false;
        }
        let owner = row.dwOwningPid;
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, owner);
        if process.is_null() {
            return false;
        }
        let mut path = vec![0u16; 32768];
        let mut len = path.len() as u32;
        let ok = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut len);
        CloseHandle(process);
        if ok == 0 {
            return false;
        }
        let Ok(name) = String::from_utf16(&path[..len as usize]) else {
            return false;
        };
        let path = Path::new(&name);
        if !path
            .file_name()
            .is_some_and(|s| s.eq_ignore_ascii_case("steamwebhelper.exe"))
            || !path
                .ancestors()
                .any(|p| p.as_os_str().eq_ignore_ascii_case(root.as_os_str()))
        {
            return false;
        }
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return false;
        }
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut parents = HashMap::new();
        let mut next = Process32FirstW(snapshot, &mut entry);
        while next != 0 {
            parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
            next = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
        let mut current = owner;
        for _ in 0..32 {
            let Some(&parent) = parents.get(&current) else {
                break;
            };
            if parent == pid {
                return true;
            }
            current = parent;
        }
        false
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn matches(_: &Path, _: u32, _: u16, _: Option<u16>) -> bool {
    false
}
