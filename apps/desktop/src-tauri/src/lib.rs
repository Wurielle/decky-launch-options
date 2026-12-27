mod artwork;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod linux_ipc;
mod offline;
mod platform;
#[cfg(all(windows, target_arch = "x86_64"))]
mod steam_ipc;
mod steam_library;
mod vdf;

use steam_library::{LibrarySnapshot, SaveResult, Steam};
use tauri::Manager;

async fn with_steam<T: Send + 'static>(
    operation: impl FnOnce(Steam) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || operation(Steam::discover()?))
        .await
        .map_err(|e| format!("Cannot complete Steam operation: {e}"))?
}

#[tauri::command]
async fn get_library(cache: tauri::State<'_, artwork::Cache>) -> Result<LibrarySnapshot, String> {
    let snapshot = with_steam(|steam| steam.snapshot()).await?;
    cache.set_root(&snapshot.steam_path);
    Ok(snapshot)
}

#[tauri::command]
async fn run_app(app_id: u32) -> Result<(), String> {
    with_steam(move |steam| {
        steam.validate_app(app_id)?;
        platform::open_steam(&format!("steam://rungameid/{app_id}"))
    })
    .await
}

#[tauri::command]
async fn open_app_folder(app_id: u32) -> Result<(), String> {
    with_steam(move |steam| platform::open_folder(&steam.app_folder(app_id)?)).await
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
        .manage(artwork::Cache::default())
        .register_asynchronous_uri_scheme_protocol("artwork", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(app.state::<artwork::Cache>().response(request.uri().path()));
            });
        })
        .invoke_handler(tauri::generate_handler![
            get_library,
            run_app,
            open_app_folder,
            get_live_launch_options,
            save_launch_options
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
