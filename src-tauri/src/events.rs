use std::path::PathBuf;

use tauri::{AppHandle, Emitter};

use crate::dto::{
    EditProgressDto, FolderErrorDto, FolderListingDto, LaunchTargetDto, MetadataProgressDto,
    ThumbProgressDto,
};

pub fn folder_changed(app: &AppHandle, listing: FolderListingDto) {
    let _ = app.emit("folder-changed", listing);
}

pub fn folder_error(app: &AppHandle, path: String, error: crate::dto::ApiError) {
    let _ = app.emit("folder-error", FolderErrorDto { path, error });
}

pub fn thumb_progress(app: &AppHandle, pending: usize) {
    let _ = app.emit("thumb-progress", ThumbProgressDto { pending });
}

pub fn metadata_progress(app: &AppHandle, completed: usize, total: usize) {
    let _ = app.emit(
        "metadata-progress",
        MetadataProgressDto { completed, total },
    );
}

pub fn edit_progress(app: &AppHandle, completed: usize, total: usize) {
    let _ = app.emit("edit-progress", EditProgressDto { completed, total });
}

/// A later launch ("Open with" while Folio is already running) forwarded to this window.
pub fn open_target(app: &AppHandle, target: LaunchTargetDto) {
    let _ = app.emit("open-target", target);
}

/// Open the first dropped path that is a folder or a supported photo, or say that none is.
pub fn dropped(app: &AppHandle, paths: &[PathBuf]) {
    let target = paths
        .iter()
        .filter_map(|path| path.to_str())
        .find_map(|path| gallery_core::resolve_launch_target(path, None).ok())
        .and_then(LaunchTargetDto::from_core);
    match target {
        Some(target) => open_target(app, target),
        None => {
            let _ = app.emit("open-rejected", ());
        }
    }
}
