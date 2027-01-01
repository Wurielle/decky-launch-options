//! The PoC's private Steam ABI is specific to the Windows x64 client.
//! Keep all calls serialized and reject an unexpected config-store RTTI.
use crate::platform::{self, State};
use libloading::os::windows::{
    LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32, Library,
};
use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::sync::{Mutex, OnceLock};

type HSteamPipe = i32;
type HSteamUser = i32;

// EConfigStore values from Steam's internal client headers
const E_CONFIG_STORE_USER_LOCAL: i32 = 3;

// Verified against Steam x64 steamclient64.dll (CLIENTENGINE_INTERFACE_VERSION005)
const SLOT_CREATE_STEAM_PIPE: usize = 0;
const SLOT_CONNECT_TO_GLOBAL_USER: usize = 3;
const SLOT_GET_ICLIENT_CONFIG_STORE: usize = 44;

// Verified against IClientConfigStoreMap (22 methods, no virtual destructor at slot 0)
const SLOT_CS_GET_STRING: usize = 5;
const SLOT_CS_SET_STRING: usize = 13;
const SLOT_CS_REMOVE_KEY: usize = 16;
const SLOT_CS_FLUSH_TO_DISK: usize = 18;

/// Reads the MSVC x64 RTTI TypeDescriptor mangled name for a C++ object pointer.
/// Used to verify we actually got an `IClientConfigStoreMap` before calling any methods on it.
unsafe fn read_msvc_rtti_name(obj: *const c_void) -> Option<String> {
    unsafe {
        if obj.is_null() {
            return None;
        }
        let vtable = *(obj as *const *const usize);
        if vtable.is_null() {
            return None;
        }
        let col = *vtable.offset(-1) as *const u32;
        if col.is_null() {
            return None;
        }
        let signature = *col;
        if signature != 1 {
            return None;
        }
        let td_rva = *col.offset(3) as usize;
        let self_rva = *col.offset(5) as usize;
        let col_addr = col as usize;
        if col_addr < self_rva {
            return None;
        }
        let image_base = col_addr - self_rva;
        let td_addr = image_base + td_rva;
        let name_ptr = (td_addr + 16) as *const c_char;
        let cstr = CStr::from_ptr(name_ptr);
        Some(cstr.to_string_lossy().into_owned())
    }
}

/// Holds a process-lifetime connection to Steam's `steamclient64.dll` IPC.
/// IMPORTANT: `steamclient64.dll` spawns internal IPC/worker threads and MUST NOT be unloaded
/// with `FreeLibrary` while the process is still running, or those threads will crash in unmapped memory.
pub struct SteamIpcClient {
    steam_pid: u32,
    user: u32,
    config_store: *mut c_void,
}

// Guarded behind a global Mutex so only one thread invokes Steam IPC at a time.
unsafe impl Send for SteamIpcClient {}

static STEAM_MODULE: OnceLock<Result<Library, String>> = OnceLock::new();
static IPC_SINGLETON: Mutex<Option<SteamIpcClient>> = Mutex::new(None);

impl SteamIpcClient {
    fn connect_new(active_pid: u32, account: u32) -> Result<Self, String> {
        let path = platform::client_dll()?;
        let module = STEAM_MODULE
            .get_or_init(|| unsafe {
                Library::load_with_flags(
                    &path,
                    LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32,
                )
                .map_err(|e| format!("Cannot load steamclient64.dll: {e}"))
            })
            .as_ref()
            .map_err(Clone::clone)?;
        type CreateInterfaceFn = unsafe extern "C" fn(*const c_char, *mut c_int) -> *mut c_void;
        let create_interface = unsafe { module.get::<CreateInterfaceFn>(c"CreateInterface") }
            .map_err(|e| format!("Cannot access client IPC: {e}"))?;
        let iface_name = c"CLIENTENGINE_INTERFACE_VERSION005";
        let mut ret_code: c_int = 0;
        let client_engine = unsafe { create_interface(iface_name.as_ptr(), &mut ret_code) };
        if client_engine.is_null() {
            return Err(format!(
                "CreateInterface(CLIENTENGINE_INTERFACE_VERSION005) returned null (code={ret_code})."
            ));
        }

        let engine_vtable = unsafe { *(client_engine as *const *const usize) };

        if engine_vtable.is_null() {
            return Err("The store client engine is unavailable.".into());
        }
        type CreateSteamPipeFn = unsafe extern "C" fn(*mut c_void) -> HSteamPipe;
        let create_pipe: CreateSteamPipeFn =
            unsafe { std::mem::transmute(*engine_vtable.add(SLOT_CREATE_STEAM_PIPE)) };
        let pipe = unsafe { create_pipe(client_engine) };
        if pipe == 0 {
            return Err("The client returned 0 when opening the IPC pipe.".into());
        }

        type ConnectToGlobalUserFn = unsafe extern "C" fn(*mut c_void, HSteamPipe) -> HSteamUser;
        let connect_user: ConnectToGlobalUserFn =
            unsafe { std::mem::transmute(*engine_vtable.add(SLOT_CONNECT_TO_GLOBAL_USER)) };
        let user = unsafe { connect_user(client_engine, pipe) };
        if user == 0 {
            return Err(
                "IClientEngine::ConnectToGlobalUser returned 0. Check that you are signed in."
                    .into(),
            );
        }

        type GetIClientConfigStoreFn =
            unsafe extern "C" fn(*mut c_void, HSteamUser, HSteamPipe) -> *mut c_void;
        let get_config_store: GetIClientConfigStoreFn =
            unsafe { std::mem::transmute(*engine_vtable.add(SLOT_GET_ICLIENT_CONFIG_STORE)) };
        let config_store = unsafe { get_config_store(client_engine, user, pipe) };
        if config_store.is_null() {
            return Err("GetIClientConfigStore returned null.".into());
        }

        // Safety check: verify MSVC RTTI matches IClientConfigStoreMap before invoking any methods.
        let rtti_name = unsafe { read_msvc_rtti_name(config_store) };
        match rtti_name.as_deref() {
            Some(".?AVIClientConfigStoreMap@@") | Some(".?AVCConfigStore@@") => {}
            other => {
                return Err(format!(
                    "Safety check failed: slot {SLOT_GET_ICLIENT_CONFIG_STORE} returned unexpected RTTI {other:?}. The client vtable layout may have changed."
                ));
            }
        }

        Ok(Self {
            steam_pid: active_pid,
            user: account,
            config_store,
        })
    }

    fn key_for_launch_options(app_id: u32) -> String {
        format!("Software/Valve/Steam/apps/{app_id}/LaunchOptions")
    }

    fn get_string(&self, key: &str) -> Result<String, String> {
        let c_key = CString::new(key).map_err(|_| "Key contains interior NUL byte".to_string())?;
        let c_default = c"";
        unsafe {
            let vtable = *(self.config_store as *const *const usize);
            type GetStringFn = unsafe extern "C" fn(
                *mut c_void,
                i32,
                *const c_char,
                *const c_char,
            ) -> *const c_char;
            let f: GetStringFn = std::mem::transmute(*vtable.add(SLOT_CS_GET_STRING));
            let ptr = f(
                self.config_store,
                E_CONFIG_STORE_USER_LOCAL,
                c_key.as_ptr(),
                c_default.as_ptr(),
            );
            if ptr.is_null() {
                Err("The client could not read launch options.".into())
            } else {
                CStr::from_ptr(ptr)
                    .to_str()
                    .map(str::to_owned)
                    .map_err(|_| "The client returned invalid text.".into())
            }
        }
    }

    pub fn get_launch_options(&self, app_id: u32) -> Result<String, String> {
        self.get_string(&Self::key_for_launch_options(app_id))
    }

    pub fn set_launch_options(&self, app_id: u32, options: &str) -> Result<String, String> {
        let key = Self::key_for_launch_options(app_id);
        let c_key =
            CString::new(key.as_str()).map_err(|_| "Key contains interior NUL byte".to_string())?;
        let c_val = CString::new(options)
            .map_err(|_| "Launch options contain an invalid NUL character.".to_string())?;
        self.check_account()?;
        unsafe {
            let vtable = *(self.config_store as *const *const usize);
            type SetStringFn =
                unsafe extern "C" fn(*mut c_void, i32, *const c_char, *const c_char) -> bool;
            let set: SetStringFn = std::mem::transmute(*vtable.add(SLOT_CS_SET_STRING));
            if !set(
                self.config_store,
                E_CONFIG_STORE_USER_LOCAL,
                c_key.as_ptr(),
                c_val.as_ptr(),
            ) {
                return Err("The client rejected the launch options.".into());
            }
            if options.is_empty() {
                type RemoveKeyFn = unsafe extern "C" fn(*mut c_void, i32, *const c_char) -> bool;
                let remove: RemoveKeyFn = std::mem::transmute(*vtable.add(SLOT_CS_REMOVE_KEY));
                if !remove(self.config_store, E_CONFIG_STORE_USER_LOCAL, c_key.as_ptr()) {
                    return Err(
                        "The client could not remove launch options. Refresh to check the result."
                            .into(),
                    );
                }
            }

            type FlushToDiskFn = unsafe extern "C" fn(*mut c_void, bool) -> bool;
            let flush: FlushToDiskFn = std::mem::transmute(*vtable.add(SLOT_CS_FLUSH_TO_DISK));
            if !flush(self.config_store, false) {
                return Err(
                    "The client could not flush the change to disk. Refresh to check the result."
                        .into(),
                );
            }
        }
        let saved = self.get_launch_options(app_id)?;
        if saved != options {
            return Err(
                "The client returned a different value after saving. Refresh to check the result."
                    .into(),
            );
        }
        Ok(saved)
    }

    fn check_account(&self) -> Result<(), String> {
        match platform::state()? {
            State::Live { pid, user } if pid == self.steam_pid && user == self.user => Ok(()),
            _ => Err("The client session changed. Refresh before continuing.".into()),
        }
    }
}

pub fn with_steam_ipc<T>(
    pid: u32,
    user: u32,
    f: impl FnOnce(&SteamIpcClient) -> Result<T, String>,
) -> Result<T, String> {
    let mut guard = IPC_SINGLETON
        .lock()
        .map_err(|_| "Client IPC unavailable. Restart Launch Options.")?;
    if guard
        .as_ref()
        .is_none_or(|client| client.steam_pid != pid || client.user != user)
    {
        *guard = Some(SteamIpcClient::connect_new(pid, user)?);
    }
    let client = guard.as_ref().unwrap();
    client.check_account()?;
    let result = f(client)?;
    client.check_account()?;
    Ok(result)
}
