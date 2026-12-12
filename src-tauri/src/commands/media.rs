//! Image metadata, thumbnail visibility and viewer details.

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

use tauri::{AppHandle, State};

use crate::dto::{ApiError, ExifDetailsDto, ImageMetaDto, PaletteColorDto};
use crate::events;
use crate::search::SearchState;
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

/// A photo's or video's color palette for the viewer's info panel, most salient color first (up to
/// ten; the panel shows the first six). Cached in the metadata cache; otherwise computed from the
/// 512 px thumbnail, which the viewer loads anyway. A video's palette is its thumbnail frame's.
#[tauri::command]
pub async fn media_palette(
    state: State<'_, AppState>,
    search: State<'_, SearchState>,
    path: String,
) -> ApiResult<Vec<PaletteColorDto>> {
    // Foreground work: indexing waits.
    search.touch();
    let thumbs = state.thumbs.clone();
    let cache = state.metadata.clone();
    let path = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || {
        gallery_core::color::media_palette(&path, &thumbs, cache.as_deref())
    })
    .await
    .map_err(|_| internal("palette task failed"))?
    .map(|palette| palette.iter().map(PaletteColorDto::from).collect())
    .map_err(ApiError::from)
}
