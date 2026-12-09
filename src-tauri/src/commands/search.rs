//! Local photo search commands. The worker and its lifecycle live in [`crate::search`].

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use gallery_core::CoreError;
use gallery_core::retrieval::InstallState;
use tauri::State;
use tauri::ipc::Channel;

use crate::dto::{
    AddFolderOutcomeDto, ApiError, InstallProgressDto, NameResultsDto, SearchActivityDto,
    SearchFolderDto, SearchModelDto, SearchResultsDto, SearchStatusDto,
};
use crate::search::SearchState;

use super::common::{ApiResult, internal};

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, CoreError> + Send + 'static,
) -> ApiResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| internal("search task failed"))?
        .map_err(ApiError::from)
}

/// Model, folders, coverage and what the worker is doing.
#[tauri::command]
pub async fn search_status(state: State<'_, SearchState>) -> ApiResult<SearchStatusDto> {
    let service = state.require()?;
    let installing = state.is_installing();
    blocking(move || {
        let spec = service.config().model;
        let (model_state, downloaded_bytes) = match service.install_state() {
            InstallState::Absent => ("absent", 0),
            InstallState::Partial { downloaded } => ("partial", downloaded),
            InstallState::Installed { .. } => ("installed", 0),
            InstallState::Damaged => ("damaged", 0),
        };
        Ok(SearchStatusDto {
            model: SearchModelDto {
                id: spec.id,
                label: spec.label,
                size_bytes: spec.total_bytes(),
                license: spec.license,
                attribution: spec.attribution,
                state: model_state,
                downloaded_bytes,
            },
            activity: SearchActivityDto::from(&service.status()),
            folders: service
                .folders()?
                .into_iter()
                .map(|folder| SearchFolderDto {
                    path: folder.path.to_string_lossy().into_owned(),
                    paused: folder.paused,
                })
                .collect(),
            coverage: service.coverage()?.into(),
            installing,
        })
    })
    .await
}

/// Search `folder` and its subfolders (all searchable folders when absent). `request` must grow
/// with every search the page sends; an older one still running ends with `cancelled`.
#[tauri::command]
pub async fn search_photos(
    state: State<'_, SearchState>,
    request: u64,
    query: String,
    folder: Option<String>,
    limit: usize,
) -> ApiResult<SearchResultsDto> {
    let service = state.require()?;
    blocking(move || {
        service
            .search(request, &query, folder.as_deref().map(Path::new), limit)
            .map(SearchResultsDto::from)
    })
    .await
}

/// Photos and folders by name, in `folder` and its subfolders or (without one) across every
/// searchable folder. Needs no model; answers at once.
#[tauri::command]
pub async fn search_names(
    state: State<'_, SearchState>,
    query: String,
    folder: Option<String>,
    limit: usize,
) -> ApiResult<NameResultsDto> {
    let service = state.require()?;
    blocking(move || {
        service
            .find_names(&query, folder.as_deref().map(Path::new), limit)
            .map(NameResultsDto::from)
    })
    .await
}

/// Withdraw a search (and every older one) the page no longer wants.
#[tauri::command]
pub fn cancel_search(state: State<'_, SearchState>, request: u64) {
    if let Some(service) = state.get() {
        service.cancel_search(request);
    }
}

#[tauri::command]
pub async fn search_add_folder(
    state: State<'_, SearchState>,
    path: String,
) -> ApiResult<AddFolderOutcomeDto> {
    let service = state.require()?;
    blocking(move || {
        service
            .add_folder(Path::new(&path))
            .map(AddFolderOutcomeDto::from)
    })
    .await
}

/// Returns false when the folder was not listed.
#[tauri::command]
pub async fn search_remove_folder(state: State<'_, SearchState>, path: String) -> ApiResult<bool> {
    let service = state.require()?;
    blocking(move || service.remove_folder(Path::new(&path))).await
}

/// Pause or resume preparing one folder; it stays searchable as it is.
#[tauri::command]
pub async fn search_set_folder_paused(
    state: State<'_, SearchState>,
    path: String,
    paused: bool,
) -> ApiResult<bool> {
    let service = state.require()?;
    blocking(move || service.set_folder_paused(Path::new(&path), paused)).await
}

/// Pause or resume all background preparation. Searching keeps working while paused.
#[tauri::command]
pub fn search_set_paused(state: State<'_, SearchState>, paused: bool) -> ApiResult<()> {
    let service = state.require()?;
    if paused {
        service.pause();
    } else {
        service.resume();
    }
    Ok(())
}

/// Check the searchable folders for changes now.
#[tauri::command]
pub fn search_check_now(state: State<'_, SearchState>) -> ApiResult<()> {
    state.require()?.request_pass();
    Ok(())
}

/// Download, verify and activate the search model, reporting progress, then start preparing.
/// Resolves when the model is installed; `search_cancel_install` ends it with `cancelled`,
/// keeping what was downloaded.
#[tauri::command]
pub async fn search_install_model(
    state: State<'_, SearchState>,
    on_progress: Channel<InstallProgressDto>,
) -> ApiResult<()> {
    let service = state.require()?;
    let cancel = Arc::new(AtomicBool::new(false));
    state.begin_install(Arc::clone(&cancel))?;
    let result = blocking(move || {
        let worker = service.install(
            Arc::new(search_model::HttpsFetcher::default()),
            cancel,
            move |progress| {
                let _ = on_progress.send(progress.into());
            },
        )?;
        worker
            .join()
            .map_err(|_| CoreError::Internal("the model download stopped unexpectedly".into()))?
            .map(|_| ())
    })
    .await;
    state.finish_install();
    result
}

#[tauri::command]
pub fn search_cancel_install(state: State<'_, SearchState>) {
    state.cancel_install();
}

/// Delete the model and everything prepared with it. Folder choices are kept.
#[tauri::command]
pub async fn search_remove_model(state: State<'_, SearchState>) -> ApiResult<()> {
    let service = state.require()?;
    if state.is_installing() {
        return Err(ApiError::from(CoreError::SearchUnavailable(
            "Wait for the download to finish or cancel it first.".into(),
        )));
    }
    blocking(move || service.remove_model()).await
}
