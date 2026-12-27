//! Standalone Linux x86-64 process, embedded by build.rs. The private client
//! ABI and its threads must never be loaded into the Tauri/WebKit process.
use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::io::{self, Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

type Ptr = *mut c_void;
type Result<T> = std::result::Result<T, &'static str>;
const USER_LOCAL: i32 = 3;
const SESSION: &str = "The client session changed. Refresh the library.";
const INTERFACE: &str = "Unsupported store client interface.";

#[link(name = "dl")]
unsafe extern "C" {
    fn dlopen(name: *const c_char, flags: c_int) -> Ptr;
    fn dlsym(handle: Ptr, symbol: *const c_char) -> Ptr;
    fn alarm(seconds: u32) -> u32;
}

// Linux uses Itanium C++ RTTI. vptr[-1] points to std::type_info, whose
// second word is the mangled type name. Reject unfamiliar implementations.
#[derive(Clone, Copy)]
struct Interface(Ptr);

impl Interface {
    unsafe fn checked(object: Ptr, name: &CStr) -> Result<Self> {
        unsafe {
            let table = *object.cast::<*const Ptr>().as_ref().ok_or(INTERFACE)?;
            if table.is_null() {
                return Err(INTERFACE);
            }
            let info = *table.sub(1);
            if info.is_null() {
                return Err(INTERFACE);
            }
            let actual = *info.cast::<*const c_char>().add(1);
            if actual.is_null() || CStr::from_ptr(actual) != name {
                return Err(INTERFACE);
            }
        }
        Ok(Self(object))
    }

    unsafe fn slot(self, index: usize) -> Ptr {
        unsafe { *(*self.0.cast::<*const Ptr>()).add(index) }
    }
}

// Each call spells out the ABI of the specific versioned interface.
macro_rules! method {
    ($obj:expr, $idx:literal, ($($arg:ty),*) -> $ret:ty) => {
        std::mem::transmute::<Ptr, unsafe extern "C" fn(Ptr, $($arg),*) -> $ret>(
            $obj.slot($idx),
        )
    };
}

struct Client {
    api: Interface,
    pipe: i32,
    user: i32,
    account: Interface,
    config: Interface,
}

impl Client {
    fn connect(path: &Path) -> Result<Self> {
        let path = CString::new(path.as_os_str().as_bytes()).map_err(|_| INTERFACE)?;
        unsafe {
            // RTLD_NOW. Steam starts worker threads, so keep the module loaded until exit.
            let module = dlopen(path.as_ptr(), 2);
            if module.is_null() {
                return Err("Cannot load linux64/steamclient.so.");
            }
            let symbol = dlsym(module, c"CreateInterface".as_ptr());
            if symbol.is_null() {
                return Err(INTERFACE);
            }
            let create = std::mem::transmute::<
                Ptr,
                unsafe extern "C" fn(*const c_char, *mut i32) -> Ptr,
            >(symbol);
            let mut status = 0;
            let api = Interface::checked(
                create(c"SteamClient020".as_ptr(), &mut status),
                c"22CAdapterSteamClient020",
            )?;
            let engine = Interface::checked(
                create(c"CLIENTENGINE_INTERFACE_VERSION005".as_ptr(), &mut status),
                c"12CSteamClient",
            )?;
            let pipe = method!(api, 0, () -> i32)(api.0);
            if pipe == 0 {
                return Err("The client did not open an IPC pipe.");
            }
            let user = method!(api, 2, (i32) -> i32)(api.0, pipe);
            if user == 0 {
                return Err("Sign in to the store client and refresh.");
            }
            let account = Interface::checked(
                method!(api, 5, (i32, i32, *const c_char) -> Ptr)(
                    api.0,
                    user,
                    pipe,
                    c"SteamUser023".as_ptr(),
                ),
                c"14CSteamUserV023",
            )?;
            let config = Interface::checked(
                method!(engine, 44, (i32, i32) -> Ptr)(engine.0, user, pipe),
                c"21IClientConfigStoreMap",
            )?;
            Ok(Self {
                api,
                pipe,
                user,
                account,
                config,
            })
        }
    }

    fn account_id(&self) -> Result<u32> {
        let user = self.account;
        unsafe {
            if !method!(user, 1, () -> bool)(user.0) {
                return Err("Sign in to the store client and refresh.");
            }
            let id = method!(user, 2, () -> u64)(user.0);
            if id >> 32 != 0x0110_0001 || id as u32 == 0 {
                return Err(SESSION);
            }
            Ok(id as u32)
        }
    }

    fn get(&self, key: &CStr) -> Result<String> {
        let store = self.config;
        unsafe {
            let get = method!(store, 5, (i32, *const c_char, *const c_char) -> *const c_char);
            let ptr = get(store.0, USER_LOCAL, key.as_ptr(), c"".as_ptr());
            if ptr.is_null() {
                return Err("The client could not read launch options.");
            }
            CStr::from_ptr(ptr)
                .to_str()
                .map(str::to_owned)
                .map_err(|_| "The client returned invalid text.")
        }
    }

    fn set(&self, key: &CStr, value: &str) -> Result<()> {
        let value = CString::new(value).map_err(|_| "Invalid launch options.")?;
        let store = self.config;
        unsafe {
            let set = method!(store, 13, (i32, *const c_char, *const c_char) -> bool);
            if !set(store.0, USER_LOCAL, key.as_ptr(), value.as_ptr()) {
                return Err("The client rejected the launch options.");
            }
            if value.as_bytes().is_empty()
                && !method!(store, 16, (i32, *const c_char) -> bool)(
                    store.0,
                    USER_LOCAL,
                    key.as_ptr(),
                )
            {
                return Err("The client could not clear the options. Reload to check the result.");
            }
            if !method!(store, 18, (bool) -> bool)(store.0, false) {
                return Err(
                    "The client could not flush the change to disk. Reload to check the result.",
                );
            }
        }
        Ok(())
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        unsafe {
            let api = self.api;
            method!(api, 4, (i32, i32) -> ())(api.0, self.pipe, self.user);
            method!(api, 1, (i32) -> bool)(api.0, self.pipe);
        }
    }
}

fn run(input: &str) -> Result<String> {
    let bad = "Invalid client IPC request.";
    let mut args = std::env::args_os().skip(1);
    let lib = args.next().ok_or(bad)?;
    let pid_path = args.next().ok_or(bad)?;
    let pid = args.next().ok_or(bad)?.into_string().map_err(|_| bad)?;
    let check_pid = || {
        if std::fs::read_to_string(&pid_path)
            .map_err(|_| SESSION)?
            .trim()
            != pid
        {
            return Err(SESSION);
        }
        Ok(())
    };
    let parts: Vec<_> = input.split('\0').collect();
    let (user, apps, change) = match parts.as_slice() {
        [user, apps] => (*user, *apps, None),
        [user, app, old, new] if app.parse::<u32>().is_ok() => (*user, *app, Some((*old, *new))),
        _ => return Err(bad),
    };
    let expected_user: u32 = user.parse().map_err(|_| bad)?;
    if expected_user == 0 && change.is_some() {
        return Err(bad);
    }
    check_pid()?;
    let client = Client::connect(Path::new(&lib))?;
    let account = client.account_id()?;
    if expected_user != 0 && expected_user != account {
        return Err(SESSION);
    }
    let mut response = account.to_string();
    for app in apps.split(',').filter(|id| !id.is_empty()) {
        let id = app.parse::<u32>().ok().filter(|v| *v > 0).ok_or(bad)?;
        let key = CString::new(format!("Software/Valve/Steam/apps/{id}/LaunchOptions")).unwrap();
        let mut current = client.get(&key)?;
        if let Some((old, new)) = change {
            if current != old {
                return Err("Launch options changed. Refresh before saving.");
            }
            if current != new {
                check_pid()?;
                if client.account_id()? != account {
                    return Err(SESSION);
                }
                client.set(&key, new)?;
                current = client.get(&key)?;
                if current != new {
                    return Err(
                        "The client returned a different value. Reload to check the result.",
                    );
                }
            }
        }
        response.push('\0');
        response.push_str(&current);
    }
    check_pid()?;
    if client.account_id()? != account {
        return Err(SESSION);
    }
    Ok(response)
}

fn main() {
    // Limit a hung native IPC call, including calls inside the Flatpak sandbox.
    unsafe { alarm(15) };
    let mut input = String::new();
    if io::stdin().read_to_string(&mut input).is_err() {
        return;
    }
    let result = match run(&input) {
        Ok(values) => format!("OK\0{values}"),
        Err(message) => format!("ERR\0{message}"),
    };
    let _ = io::stdout().write_all(result.as_bytes());
}
