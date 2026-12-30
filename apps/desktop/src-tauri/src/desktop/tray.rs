use super::quit;
#[cfg(windows)]
use super::show;
use tauri::AppHandle;

const OPEN: &str = "Open Launch Options";
const QUIT: &str = "Quit";

#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use ksni::{TrayMethods, menu::StandardItem};
    use std::{
        sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        },
        time::Duration,
    };

    // Linux tray creation alone says nothing about whether a shell actually
    // displays the item. ksni checks IsStatusNotifierHostRegistered, follows
    // watcher/host loss and re-registers when the desktop panel returns.
    struct Item {
        app: AppHandle,
        icon: ksni::Icon,
        available: Arc<AtomicBool>,
    }

    impl ksni::Tray for Item {
        fn id(&self) -> String {
            crate::DESKTOP_ID.to_owned()
        }
        fn title(&self) -> String {
            "Launch Options".to_owned()
        }
        fn icon_pixmap(&self) -> Vec<ksni::Icon> {
            vec![self.icon.clone()]
        }
        fn activate(&mut self, _: i32, _: i32, token: Option<String>) {
            crate::desktop::open(&self.app, token);
        }
        fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
            vec![
                StandardItem {
                    label: OPEN.into(),
                    activate: Box::new(|item: &mut Self, token| {
                        crate::desktop::open(&item.app, token)
                    }),
                    ..Default::default()
                }
                .into(),
                StandardItem {
                    label: QUIT.into(),
                    activate: Box::new(|item: &mut Self, _| quit(&item.app)),
                    ..Default::default()
                }
                .into(),
            ]
        }
        fn tray_unavailable(&self, _: ksni::Error) -> bool {
            self.available.store(false, Ordering::Release);
            true
        }
        fn tray_available(&self) {
            self.available.store(true, Ordering::Release);
        }
    }

    pub struct Tray {
        service: ksni::Handle<Item>,
        available: Arc<AtomicBool>,
    }

    impl Drop for Tray {
        fn drop(&mut self) {
            // Dropping the handle alone leaves the service watching D-Bus.
            drop(self.service.shutdown());
        }
    }

    impl Tray {
        pub fn create(app: &AppHandle) -> Option<Self> {
            let image = app.default_window_icon()?;
            let mut data = image.rgba().to_vec();
            for px in data.chunks_exact_mut(4) {
                px.rotate_right(1);
            } // RGBA to ARGB
            let icon = ksni::Icon {
                width: image.width() as i32,
                height: image.height() as i32,
                data,
            };
            // The initial unavailable callback runs before spawn returns.
            let available = Arc::new(AtomicBool::new(true));
            let item = Item {
                app: app.clone(),
                icon,
                available: available.clone(),
            };
            let service = tauri::async_runtime::block_on(async {
                tokio::time::timeout(
                    Duration::from_secs(2),
                    item.assume_sni_available(true).spawn(),
                )
                .await
            })
            .ok()?
            .ok()?;
            Some(Self { service, available })
        }

        pub fn available(&self) -> bool {
            self.available.load(Ordering::Acquire) && !self.service.is_stopped()
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use tauri::{
        menu::{Menu, MenuItem},
        tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    };

    pub struct Tray(TrayIcon);

    impl Tray {
        pub fn create(app: &AppHandle) -> Option<Self> {
            let open =
                MenuItem::with_id(app, "launch-options-show", OPEN, true, None::<&str>).ok()?;
            let exit =
                MenuItem::with_id(app, "launch-options-quit", QUIT, true, None::<&str>).ok()?;
            let menu = Menu::with_items(app, &[&open, &exit]).ok()?;
            TrayIconBuilder::with_id("launch-options")
                .icon(app.default_window_icon()?.clone())
                .tooltip("Launch Options")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|icon, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                    ) {
                        show(icon.app_handle());
                    }
                })
                .build(app)
                .ok()
                .map(Self)
        }
        pub fn available(&self) -> bool {
            self.0.rect().ok().flatten().is_some()
        }
    }

    // Register the menu callback just once, even across icon toggles.
    pub fn menus(app: &AppHandle) {
        app.on_menu_event(|app, event| match event.id().as_ref() {
            "launch-options-show" => show(app),
            "launch-options-quit" => quit(app),
            _ => {}
        });
    }

    impl Drop for Tray {
        fn drop(&mut self) {
            self.0.app_handle().remove_tray_by_id(self.0.id());
        }
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod platform {
    use super::*;
    pub struct Tray;
    impl Tray {
        pub fn create(_: &AppHandle) -> Option<Self> {
            None
        }
        pub fn available(&self) -> bool {
            false
        }
    }
}

pub use platform::*;
