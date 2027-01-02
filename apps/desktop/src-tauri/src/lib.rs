mod artwork;
mod desktop;
mod desktop_files;
#[cfg(all(target_os = "linux", dev))]
mod dev_launcher;
#[cfg(target_os = "linux")]
mod instance;

#[cfg(target_os = "linux")]
const DESKTOP_ID: &str = if cfg!(dev) {
    "io.github.wurielle.launchoptions.dev"
} else {
    env!("CARGO_PKG_NAME")
};
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod linux_ipc;
mod offline;
mod platform;
#[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
mod preview;
#[cfg(target_os = "linux")]
mod runner;
#[cfg(all(windows, target_arch = "x86_64"))]
#[path = "runner_windows.rs"]
mod runner;
mod shortcuts;
#[cfg(all(windows, target_arch = "x86_64"))]
mod steam_ipc;
mod steam_library;
mod store;
mod vdf;
mod window_state;
#[cfg(all(windows, target_arch = "x86_64"))]
mod windows_runtime;

use steam_library::{LibrarySnapshot, SaveResult, Steam};
use tauri::Manager;

async fn with_steam<T: Send + 'static>(
    operation: impl FnOnce(Steam) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || operation(Steam::discover()?))
        .await
        .map_err(|e| format!("Cannot complete the library operation: {e}"))?
}

#[tauri::command]
async fn get_library(cache: tauri::State<'_, artwork::Cache>) -> Result<LibrarySnapshot, String> {
    let snapshot = with_steam(|steam| steam.snapshot()).await?;
    cache.set_root(&snapshot.steam_path);
    Ok(snapshot)
}

#[tauri::command]
async fn run_app(
    app_id: u32,
    active_user: Option<u32>,
    shortcut_id: Option<String>,
) -> Result<(), String> {
    with_steam(move |steam| {
        let app_id = steam.launch_id(app_id, active_user, shortcut_id.as_deref())?;
        platform::open_steam(&format!("steam://rungameid/{app_id}"))
    })
    .await
}

#[tauri::command]
async fn open_app_folder(
    app_id: u32,
    active_user: Option<u32>,
    shortcut_id: Option<String>,
) -> Result<(), String> {
    with_steam(move |steam| {
        platform::open_folder(&steam.target_folder(app_id, active_user, shortcut_id.as_deref())?)
    })
    .await
}

#[tauri::command]
async fn get_live_launch_options(
    app_id: u32,
    active_user: u32,
    shortcut_id: Option<String>,
    require_authoritative: Option<bool>,
) -> Result<String, String> {
    with_steam(move |steam| match shortcut_id.as_deref() {
        Some(id) => steam.target_options(app_id, active_user, Some(id)),
        None => steam.game_options(app_id, active_user, require_authoritative.unwrap_or(false)),
    })
    .await
}

#[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
#[tauri::command]
async fn preview_command(
    preview: tauri::State<'_, preview::Preview>,
    app_id: u32,
    settings: preview::Draft,
) -> Result<String, String> {
    preview.render(std::env::home_dir(), app_id, settings).await
}

#[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
#[tauri::command]
async fn read_runner(active_user: u32) -> Result<runner::Snapshot, String> {
    with_steam(move |steam| {
        steam.validate_runner_user(active_user, false)?;
        runner::Library::current()?.snapshot(active_user)
    })
    .await
}

#[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
#[tauri::command]
async fn save_runner_catalog(change: runner::CatalogChange) -> Result<(), String> {
    with_steam(move |steam| steam.save_runner_catalog(&runner::Library::current()?, &change)).await
}

#[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
#[tauri::command]
async fn save_runner_settings(change: runner::Change) -> Result<(), String> {
    with_steam(move |steam| steam.save_runner_settings(&runner::Library::current()?, &change)).await
}

#[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
#[tauri::command]
async fn runner_history(
    app_id: u32,
    active_user: u32,
    operation: runner::History,
    shortcut_id: Option<String>,
) -> Result<Vec<runner::Backup>, String> {
    with_steam(move |steam| {
        steam.validate_history(
            app_id,
            active_user,
            shortcut_id.as_deref(),
            !matches!(operation, runner::History::List),
        )?;
        let library = runner::Library::current()?;
        #[cfg(target_os = "linux")]
        return library.history_verified(active_user, app_id, operation, || {
            steam.validate_runner_user(active_user, true)
        });
        #[cfg(windows)]
        return library.history(active_user, app_id, operation);
    })
    .await
}

#[tauri::command]
async fn save_launch_options(
    app_id: u32,
    active_user: u32,
    launch_options: String,
    expected_value: String,
    expected_settings: Option<String>,
    shortcut_id: Option<String>,
) -> Result<SaveResult, String> {
    with_steam(move |steam| {
        #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
        steam.validate_runner_user(active_user, true)?;
        #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
        let _guard = runner::Library::current()?.before_apply(
            active_user,
            expected_settings.as_deref(),
            &launch_options,
            shortcut_id.is_some(),
        )?;
        #[cfg(not(any(target_os = "linux", all(windows, target_arch = "x86_64"))))]
        let _ = expected_settings;
        steam.save_target(
            app_id,
            active_user,
            &launch_options,
            &expected_value,
            shortcut_id.as_deref(),
        )
    })
    .await
}

#[tauri::command]
async fn read_store_json(url: String) -> Result<store::Response, String> {
    store::read(&url).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(target_os = "linux")]
    let socket = match instance::acquire(&context.config().identifier) {
        Ok(Some(socket)) => socket,
        Ok(None) => return,
        Err(error) => {
            eprintln!("Cannot contact the Launch Options instance: {error}");
            std::process::exit(1);
        }
    };
    #[cfg(target_os = "linux")]
    {
        // Match the development or installed desktop launcher.
        gtk::glib::set_prgname(Some(DESKTOP_ID));
        gtk::glib::set_application_name(&context.package_info().name);
    }
    // Keep the installed D-Bus identity for compatibility with existing
    // releases. The distinct dev launcher ID is only for shell presentation.
    let single = tauri_plugin_single_instance::init(|app, args, _| {
        if args.get(1).map(String::as_str) != Some("--autostart") {
            desktop::show(app);
        }
    });
    let mut builder = tauri::Builder::default()
        .manage(desktop::PendingOpen::default())
        .plugin(single);
    if desktop::updates::supported(context.config()) {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }
    #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
    let builder = builder.manage(preview::Preview::default());
    builder
        .setup(move |app| {
            #[cfg(target_os = "linux")]
            instance::listen(app.handle(), socket)?;
            #[cfg(all(
                not(dev),
                any(target_os = "linux", all(windows, target_arch = "x86_64"))
            ))]
            runner::bootstrap();
            window_state::setup(app)?;
            Ok(())
        })
        .manage(artwork::Cache::default())
        .manage(desktop_files::LogSelection::default())
        .register_asynchronous_uri_scheme_protocol("artwork", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(app.state::<artwork::Cache>().response(request.uri().path()));
            });
        })
        .invoke_handler(tauri::generate_handler![
            desktop::get_desktop_preferences,
            desktop::set_desktop_preference,
            desktop::updates::check_for_update,
            desktop::updates::install_update,
            desktop::cancel_window_close,
            desktop::finish_window_close,
            get_library,
            desktop_files::pick_file,
            desktop_files::get_debug_log,
            desktop_files::pick_log_file,
            desktop_files::read_log_file,
            read_store_json,
            run_app,
            open_app_folder,
            get_live_launch_options,
            #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
            preview_command,
            #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
            read_runner,
            #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
            save_runner_catalog,
            #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
            save_runner_settings,
            #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
            runner_history,
            save_launch_options
        ])
        .build(context)
        .expect("error while building tauri application")
        .run(|app, event| {
            #[cfg(any(target_os = "linux", all(windows, target_arch = "x86_64")))]
            if matches!(event, tauri::RunEvent::Exit) {
                tauri::async_runtime::block_on(app.state::<preview::Preview>().stop());
            }
        });
}
