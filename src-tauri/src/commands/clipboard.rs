use crate::dto::{ApiError, CopiedDto, CopyOutcomeDto, FileFailureDto};
use crate::search::SearchState;
use crate::state::AppState;
use std::path::PathBuf;
use tauri::{AppHandle, State};

use super::common::internal;

/// Put photos and videos on the clipboard as files, in the order given, so they paste into a file
/// manager. Every path is checked first; one that is not supported media copies nothing.
#[tauri::command]
pub async fn copy_media_files(app: AppHandle, paths: Vec<String>) -> Result<(), ApiError> {
    if paths.is_empty() {
        return Err(internal("Nothing to copy."));
    }
    let paths = tauri::async_runtime::spawn_blocking(move || {
        paths
            .into_iter()
            .map(|path| gallery_core::trash::validate_media(&PathBuf::from(path)))
            .collect::<Result<Vec<_>, _>>()
    })
    .await
    .map_err(|_| internal("Could not check the files."))?
    .map_err(ApiError::from)?;
    copy_to_clipboard(app, paths).await
}

/// The photos and videos on the clipboard as files (what another app's or Kova's Copy leaves
/// there), in order. Entries that are not supported media are left out.
#[tauri::command]
pub async fn clipboard_media(app: AppHandle) -> Result<Vec<String>, ApiError> {
    let (media, _) = supported(read_clipboard_files(&app).await?).await?;
    Ok(media
        .into_iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect())
}

/// Paste the clipboard's photos and videos into `folder`. Never overwrites; each copy gets a token
/// that undoes it, and one that fails never stops the others.
#[tauri::command]
pub async fn paste_files(
    app: AppHandle,
    state: State<'_, AppState>,
    search: State<'_, SearchState>,
    folder: String,
) -> Result<CopyOutcomeDto, ApiError> {
    let (media, skipped) = supported(read_clipboard_files(&app).await?).await?;
    copy_all(&state, &search, media, folder, skipped).await
}

/// Copy photos and videos into `folder` (the same one, to duplicate them), in the order given.
#[tauri::command]
pub async fn copy_files(
    state: State<'_, AppState>,
    search: State<'_, SearchState>,
    paths: Vec<String>,
    folder: String,
) -> Result<CopyOutcomeDto, ApiError> {
    copy_all(
        &state,
        &search,
        paths.into_iter().map(PathBuf::from).collect(),
        folder,
        0,
    )
    .await
}

/// Split clipboard files into the supported media and the count of everything else.
async fn supported(files: Vec<PathBuf>) -> Result<(Vec<PathBuf>, usize), ApiError> {
    tauri::async_runtime::spawn_blocking(move || {
        let total = files.len();
        let media: Vec<PathBuf> = files
            .into_iter()
            .filter(|path| gallery_core::trash::validate_media(path).is_ok())
            .collect();
        let skipped = total - media.len();
        (media, skipped)
    })
    .await
    .map_err(|_| internal("Could not check the clipboard."))
}

async fn copy_all(
    state: &AppState,
    search: &SearchState,
    paths: Vec<PathBuf>,
    folder: String,
    skipped: usize,
) -> Result<CopyOutcomeDto, ApiError> {
    let ledger = state.ledger.clone();
    let (outcome, changed) = tauri::async_runtime::spawn_blocking(move || {
        let folder = PathBuf::from(folder);
        let mut outcome = CopyOutcomeDto {
            copied: Vec::new(),
            failed: Vec::new(),
            skipped,
        };
        let mut changed = Vec::new();
        for path in paths {
            match gallery_core::copy_media(&path, &folder) {
                Ok(receipt) => {
                    changed.push(receipt.to.clone());
                    outcome.copied.push(CopiedDto {
                        path: receipt.from.to_string_lossy().into_owned(),
                        new_path: receipt.to.to_string_lossy().into_owned(),
                        token: ledger.record_copy(receipt),
                    });
                }
                Err(error) => outcome.failed.push(FileFailureDto {
                    path: path.to_string_lossy().into_owned(),
                    error: ApiError::from(error),
                }),
            }
        }
        (outcome, changed)
    })
    .await
    .map_err(|_| internal("The copy task failed."))?;
    search.files_changed(changed);
    Ok(outcome)
}

#[cfg(target_os = "linux")]
async fn copy_to_clipboard(app: AppHandle, paths: Vec<PathBuf>) -> Result<(), ApiError> {
    use gtk::{gdk, gio, prelude::*};
    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let Some(display) = gdk::Display::default() else {
            let _ = send.send(false);
            return;
        };
        let clipboard = gtk::Clipboard::for_display(&display, &gdk::Atom::intern("CLIPBOARD"));
        let uris: Vec<String> = paths
            .iter()
            .map(|path| gio::File::for_path(path).uri().to_string())
            .collect();
        let targets = [
            gtk::TargetEntry::new("text/uri-list", gtk::TargetFlags::empty(), 0),
            gtk::TargetEntry::new("x-special/gnome-copied-files", gtk::TargetFlags::empty(), 1),
        ];
        let ok = clipboard.set_with_data(&targets, move |_, selection, info| {
            if info == 0 {
                let uris: Vec<&str> = uris.iter().map(String::as_str).collect();
                selection.set_uris(&uris);
            } else {
                selection.set(
                    &gdk::Atom::intern("x-special/gnome-copied-files"),
                    8,
                    format!("copy\n{}\n", uris.join("\n")).as_bytes(),
                );
            }
        });
        let _ = send.send(ok);
    })
    .map_err(|_| internal("Could not access the clipboard."))?;
    if receive.await.unwrap_or(false) {
        Ok(())
    } else {
        Err(internal("Could not copy the file to the clipboard."))
    }
}

#[cfg(not(target_os = "linux"))]
async fn copy_to_clipboard(_app: AppHandle, _paths: Vec<PathBuf>) -> Result<(), ApiError> {
    Err(error(
        "Copying files to the clipboard is not yet available on this platform.",
    ))
}

#[cfg(target_os = "linux")]
async fn read_clipboard_files(app: &AppHandle) -> Result<Vec<PathBuf>, ApiError> {
    use gtk::{gdk, gio, prelude::*};
    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let Some(display) = gdk::Display::default() else {
            let _ = send.send(Vec::new());
            return;
        };
        let clipboard = gtk::Clipboard::for_display(&display, &gdk::Atom::intern("CLIPBOARD"));
        clipboard.request_uris(move |_, uris| {
            let files = uris
                .iter()
                .filter_map(|uri| gio::File::for_uri(uri.as_str()).path())
                .collect();
            let _ = send.send(files);
        });
    })
    .map_err(|_| internal("Could not access the clipboard."))?;
    // The app that owns the clipboard may be slow, or gone: do not wait for it forever.
    tokio::time::timeout(std::time::Duration::from_secs(3), receive)
        .await
        .map_err(|_| internal("The clipboard did not answer."))?
        .map_err(|_| internal("Could not read the clipboard."))
}

#[cfg(not(target_os = "linux"))]
async fn read_clipboard_files(_app: &AppHandle) -> Result<Vec<PathBuf>, ApiError> {
    Err(error(
        "Pasting files from the clipboard is not yet available on this platform.",
    ))
}
