#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod linux_ipc;
mod offline;
mod platform;
#[cfg(all(windows, target_arch = "x86_64"))]
mod steam_ipc;
mod steam_library;
mod vdf;

use steam_library::{LibrarySnapshot, SaveResult, Steam};

async fn with_steam<T: Send + 'static>(
    operation: impl FnOnce(Steam) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || operation(Steam::discover()?))
        .await
        .map_err(|e| format!("Cannot complete Steam operation: {e}"))?
}

#[tauri::command]
async fn get_library() -> Result<LibrarySnapshot, String> {
    with_steam(|steam| steam.snapshot()).await
}

#[tauri::command]
async fn get_live_launch_options(app_id: u32, active_user: u32) -> Result<String, String> {
    with_steam(move |steam| steam.options(app_id, active_user)).await
}

#[tauri::command]
async fn save_launch_options(
    app_id: u32,
    active_user: u32,
    launch_options: String,
    expected_value: String,
) -> Result<SaveResult, String> {
    with_steam(move |steam| steam.save(app_id, active_user, &launch_options, &expected_value)).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_library,
            get_live_launch_options,
            save_launch_options
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
