use crate::dto::ApiError;
use std::path::PathBuf;
use tauri::AppHandle;

#[tauri::command]
pub async fn copy_media_file(app: AppHandle, path: String) -> Result<(), ApiError> {
    let path = tauri::async_runtime::spawn_blocking(move || {
        gallery_core::trash::validate_media(&PathBuf::from(path))
    })
    .await
    .map_err(|_| error("Could not check the file."))?
    .map_err(ApiError::from)?;
    copy_file(app, path).await
}

fn error(message: &str) -> ApiError {
    ApiError {
        code: "internal".into(),
        message: message.into(),
    }
}

#[cfg(target_os = "linux")]
async fn copy_file(app: AppHandle, path: PathBuf) -> Result<(), ApiError> {
    use gtk::{gdk, gio, prelude::*};
    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let Some(display) = gdk::Display::default() else {
            let _ = send.send(false);
            return;
        };
        let clipboard = gtk::Clipboard::for_display(&display, &gdk::Atom::intern("CLIPBOARD"));
        let uri = gio::File::for_path(path).uri().to_string();
        let targets = [
            gtk::TargetEntry::new("text/uri-list", gtk::TargetFlags::empty(), 0),
            gtk::TargetEntry::new("x-special/gnome-copied-files", gtk::TargetFlags::empty(), 1),
        ];
        let ok = clipboard.set_with_data(&targets, move |_, selection, info| {
            if info == 0 {
                selection.set_uris(&[&uri]);
            } else {
                selection.set(
                    &gdk::Atom::intern("x-special/gnome-copied-files"),
                    8,
                    format!("copy\n{uri}\n").as_bytes(),
                );
            }
        });
        let _ = send.send(ok);
    })
    .map_err(|_| error("Could not access the clipboard."))?;
    if receive.await.unwrap_or(false) {
        Ok(())
    } else {
        Err(error("Could not copy the file to the clipboard."))
    }
}

#[cfg(not(target_os = "linux"))]
async fn copy_file(_app: AppHandle, _path: PathBuf) -> Result<(), ApiError> {
    Err(error(
        "Copying files to the clipboard is not yet available on this platform.",
    ))
}
