mod app_icon;
mod cloud;
mod commands;
mod dto;
mod events;
#[cfg(target_os = "linux")]
mod hover;
#[cfg(target_os = "linux")]
mod mouse_history;
#[cfg(target_os = "linux")]
mod pinch;
mod protocols;
mod search;
mod state;
mod tree_session;
mod video_server;
#[cfg(target_os = "linux")]
mod webkit_env;
mod window_size;

use std::path::Path;
use std::sync::Arc;

use tauri::{DragDropEvent, Manager, RunEvent, WindowEvent};

use crate::app_icon::AppIconState;
use crate::cloud::CloudState;
use crate::search::SearchState;
use crate::state::AppState;
use crate::window_size::WindowSizeState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before the first thumbnail: large buffers go back to the system when freed.
    gallery_core::tune_allocator();
    // Before Tauri starts any thread: WebKit's processes inherit the environment.
    #[cfg(target_os = "linux")]
    webkit_env::configure();

    tauri::Builder::default()
        // Must be the first plugin: a second launch ("Open with" while running) hands its
        // arguments to this instance and exits, instead of opening another window.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let target = gallery_core::launch_target_from_args(&argv, Some(Path::new(&cwd)))
                .and_then(dto::LaunchTargetDto::from_core);
            if let Some(target) = target {
                events::open_target(app, target);
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(features_plugin())
        // A folder or photo dragged onto the window opens like a launch argument. Handled here
        // so dropped paths are validated in Rust and the page never sees unresolved ones.
        .on_window_event(|window, event| {
            WindowSizeState::on_window_event(window, event);
            if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                events::dropped(window.app_handle(), paths);
            }
        })
        .setup(|app| {
            // The chosen app icon, before the window first shows.
            let icons = AppIconState::load();
            icons.start(app.handle());
            app.manage(icons);
            // The size the window had when Kova last closed, before it first draws.
            if let Some(window) = app.get_webview_window("main") {
                app.manage(WindowSizeState::restore(&window));
            }
            #[cfg(target_os = "linux")]
            if let Some(window) = app.get_webview_window("main") {
                pinch::install(&window)?;
                hover::install(&window)?;
                mouse_history::install(&window)?;
            }
            let handle = app.handle().clone();
            let progress = Arc::new(move |pending: usize| {
                events::thumb_progress(&handle, pending);
            });
            app.manage(AppState::new(Some(progress)));
            app.manage(SearchState::start(app.handle().clone()));
            app.manage(CloudState::new());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::browse::special_dirs,
            commands::system::launch_target,
            commands::browse::list_folder,
            commands::browse::open_tree,
            commands::browse::set_tree_sort,
            commands::browse::close_tree,
            commands::browse::folder_summary,
            commands::browse::folder_has_media,
            commands::media::image_details,
            commands::media::photo_palette,
            commands::color::color_search,
            commands::color::cancel_color_search,
            commands::color::color_rank,
            commands::color::color_search_waiting,
            commands::files::trash_images,
            commands::files::move_files,
            commands::folders::create_folder,
            commands::folders::rename_folder,
            commands::folders::rename_media,
            commands::clipboard::copy_media_files,
            commands::clipboard::clipboard_media,
            commands::clipboard::paste_files,
            commands::clipboard::copy_files,
            commands::folders::plan_flatten_folder,
            commands::folders::flatten_folder,
            commands::folders::trash_folder,
            commands::files::undo_file_actions,
            commands::files::save_edit,
            commands::files::rotate_images,
            commands::media::load_metadata,
            commands::media::set_visible,
            commands::system::reveal,
            commands::system::open_default,
            commands::system::video_base_url,
            commands::search::search_status,
            commands::search::search_photos,
            commands::search::search_names,
            commands::search::cancel_search,
            commands::search::search_add_folder,
            commands::search::search_remove_folder,
            commands::search::search_set_paused,
            commands::search::search_check_now,
            commands::search::search_install_model,
            commands::search::search_cancel_install,
            commands::search::search_remove_model,
            commands::search::search_use_model,
            commands::search::search_cancel_switch,
            commands::cloud::cloud_status,
            commands::cloud::cloud_connect,
            commands::cloud::cloud_cancel_connect,
            commands::cloud::cloud_check,
            commands::cloud::cloud_disconnect,
            commands::app_icon::app_icon_status,
            commands::app_icon::set_app_icon,
        ])
        .register_asynchronous_uri_scheme_protocol("thumb", protocols::thumb)
        .register_asynchronous_uri_scheme_protocol("media", protocols::media)
        .build(tauri::generate_context!())
        .expect("error while building the Kova application")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                if let Some(window_size) = app.try_state::<WindowSizeState>() {
                    window_size.save();
                }
                if let Some(search) = app.try_state::<SearchState>() {
                    search.shutdown();
                }
            }
        });
}

/// Tells the page, before its own scripts run, what this build supports. The Cargo feature is the
/// only switch: `src/lib/features.ts` reads this instead of having a setting of its own.
fn features_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("kova-features")
        .js_init_script(format!(
            "window.__KOVA_VIDEO__ = {};",
            gallery_core::VIDEO_ENABLED
        ))
        .build()
}
