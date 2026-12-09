mod clipboard;
mod commands;
mod dto;
mod events;
mod folder_commands;
#[cfg(target_os = "linux")]
mod pinch;
mod protocols;
mod search;
mod state;
mod tree_session;
mod video_server;
#[cfg(target_os = "linux")]
mod webkit_env;

use std::path::Path;
use std::sync::Arc;

use tauri::{DragDropEvent, Manager, RunEvent, WindowEvent};

use crate::search::SearchState;
use crate::state::AppState;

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
        // A folder or photo dragged onto the window opens like a launch argument. Handled here
        // so dropped paths are validated in Rust and the page never sees unresolved ones.
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                events::dropped(window.app_handle(), paths);
            }
        })
        .setup(|app| {
            #[cfg(target_os = "linux")]
            if let Some(window) = app.get_webview_window("main") {
                pinch::install(&window)?;
            }
            let handle = app.handle().clone();
            let progress = Arc::new(move |pending: usize| {
                events::thumb_progress(&handle, pending);
            });
            app.manage(AppState::new(Some(progress)));
            app.manage(SearchState::start(app.handle().clone()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::special_dirs,
            commands::launch_target,
            commands::list_folder,
            commands::open_tree,
            commands::set_tree_sort,
            commands::close_tree,
            commands::folder_summary,
            commands::image_details,
            commands::trash_images,
            commands::move_files,
            folder_commands::create_folder,
            folder_commands::rename_folder,
            folder_commands::rename_media,
            clipboard::copy_media_file,
            clipboard::clipboard_media,
            clipboard::paste_files,
            clipboard::copy_files,
            folder_commands::plan_flatten_folder,
            folder_commands::flatten_folder,
            folder_commands::trash_folder,
            commands::undo_file_actions,
            commands::save_edit,
            commands::rotate_images,
            commands::load_metadata,
            commands::set_visible,
            commands::reveal,
            commands::open_default,
            commands::video_base_url,
            search::search_status,
            search::search_photos,
            search::search_names,
            search::cancel_search,
            search::search_add_folder,
            search::search_remove_folder,
            search::search_set_folder_paused,
            search::search_set_paused,
            search::search_check_now,
            search::search_install_model,
            search::search_cancel_install,
            search::search_remove_model,
        ])
        .register_asynchronous_uri_scheme_protocol("thumb", protocols::thumb)
        .register_asynchronous_uri_scheme_protocol("media", protocols::media)
        .build(tauri::generate_context!())
        .expect("error while building the Kova application")
        .run(|app, event| {
            if let RunEvent::Exit = event
                && let Some(search) = app.try_state::<SearchState>()
            {
                search.shutdown();
            }
        });
}
