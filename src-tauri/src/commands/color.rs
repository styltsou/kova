//! Color search: photos of the open folder that have the colors the user picked.
//! The ranking, the scope and the reading of palettes live in `gallery_core::color`.

use std::path::PathBuf;

use gallery_core::CoreError;
use gallery_core::color::parse_hex;
use tauri::State;

use crate::dto::{ApiError, ColorResultsDto};
use crate::search::SearchState;
use crate::state::AppState;

use super::common::{ApiResult, internal};

/// Photos in `folder` and its subfolders that have every one of `colors` (`#rrggbb`, one to
/// five), best first. Photos whose colors are not known yet are read in the background and
/// counted in the answer's coverage; searching again later finds more. `request` must grow with
/// every search: an older one still running ends with `cancelled`.
#[tauri::command]
pub async fn color_search(
    state: State<'_, AppState>,
    search: State<'_, SearchState>,
    request: u64,
    colors: Vec<String>,
    folder: String,
    limit: usize,
) -> ApiResult<ColorResultsDto> {
    let colors = colors
        .iter()
        .map(|color| {
            parse_hex(color)
                .ok_or_else(|| CoreError::InvalidQuery(format!("{color:?} is not a color.")))
        })
        .collect::<Result<Vec<_>, _>>()
        .map_err(ApiError::from)?;
    let service = state.color_search.clone().ok_or_else(|| {
        ApiError::from(CoreError::SearchUnavailable(
            "Color search needs Kova's metadata cache, which could not be opened.".into(),
        ))
    })?;
    // Foreground work: AI Search indexing waits.
    search.touch();
    tauri::async_runtime::spawn_blocking(move || {
        service.search(request, &PathBuf::from(folder), &colors, limit)
    })
    .await
    .map_err(|_| internal("color search task failed"))?
    .map(ColorResultsDto::from)
    .map_err(ApiError::from)
}

/// Withdraw a color search (and every older one) and stop reading photos for it: call it when
/// the results are dismissed. Colors already read stay cached.
#[tauri::command]
pub fn cancel_color_search(state: State<'_, AppState>, request: u64) {
    if let Some(service) = &state.color_search {
        service.cancel(request);
    }
}
