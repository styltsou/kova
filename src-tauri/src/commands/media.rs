//! Image metadata, thumbnail visibility and viewer details.

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

use tauri::{AppHandle, State};

use crate::dto::{ApiError, ExifDetailsDto, ImageMetaDto};
use crate::events;
use crate::state::AppState;

use super::common::{ApiResult, internal};

/// Parallel readers for `load_metadata`; thumbnails and the tree's date reader also need cores.
const METADATA_THREADS: usize = 4;

/// Read dimensions, orientation, and date-taken for a batch of images.
///
/// Metadata is deliberately separate from `list_folder`: name sorting must never wait on EXIF.
/// With `quiet`, no `metadata-progress` is emitted (used for on-screen tiles).
#[tauri::command]
pub async fn load_metadata(
    app: AppHandle,
    state: State<'_, AppState>,
    paths: Vec<String>,
    quiet: Option<bool>,
) -> ApiResult<Vec<ImageMetaDto>> {
    let quiet = quiet.unwrap_or(false);
    let cache = state.metadata.clone();
    let total = paths.len();
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    let progress_app = app.clone();

    // Several readers: a cold folder (or a masonry layout's whole tree) is mostly file reads.
    let metadata = tauri::async_runtime::spawn_blocking(move || {
        gallery_core::meta::load_metadata_parallel(
            &paths,
            cache.as_deref(),
            METADATA_THREADS,
            &AtomicBool::new(false),
            |completed, total| {
                if !quiet {
                    events::metadata_progress(&progress_app, completed, total);
                }
            },
        )
    })
    .await
    .map_err(|_| internal("metadata task failed"))?;

    if total > 0 && !quiet {
        events::metadata_progress(&app, total, total);
    }

    Ok(metadata
        .into_iter()
        .filter_map(ImageMetaDto::from_core)
        .collect())
}

/// Tell the thumbnail queue which images are currently mounted.
#[tauri::command]
pub fn set_visible(state: State<'_, AppState>, paths: Vec<String>) {
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    state.thumbs.set_visible(&paths);
}

/// Camera, lens and exposure details for the image open in the viewer's info panel.
#[tauri::command]
pub async fn image_details(path: String) -> ApiResult<ExifDetailsDto> {
    let path = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || gallery_core::read_details(&path))
        .await
        .map_err(|_| internal("details task failed"))?
        .map(ExifDetailsDto::from)
        .map_err(ApiError::from)
}
