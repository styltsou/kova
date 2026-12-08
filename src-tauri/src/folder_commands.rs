//! Folder IPC adapters. Validation, operations, receipts and undo live in gallery-core.
use std::path::PathBuf;

use gallery_core::{CoreResult, RecoveryLedger, folders};
use tauri::State;

use crate::dto::{ApiError, FlattenPlanDto, FolderActionDto, PathChangeDto};
use crate::search::SearchState;
use crate::state::AppState;

fn task_failed() -> ApiError {
    ApiError {
        code: "internal".into(),
        message: "The folder operation could not finish.".into(),
    }
}

fn recorded(change: folders::FolderChange, ledger: &RecoveryLedger) -> FolderActionDto {
    let path_changes = change
        .receipt
        .moves()
        .iter()
        .filter_map(|(from, to)| PathChangeDto::from_paths(from, to))
        .collect();
    FolderActionDto {
        path: change.path.to_string_lossy().into_owned(),
        token: Some(ledger.record_folder(change.receipt)),
        warning: change.warning,
        path_changes,
    }
}

#[tauri::command]
pub async fn create_folder(
    search: State<'_, SearchState>,
    path: String,
    name: String,
) -> Result<FolderActionDto, ApiError> {
    let created = tauri::async_runtime::spawn_blocking(move || {
        folders::create_folder(&PathBuf::from(path), &name)
    })
    .await
    .map_err(|_| task_failed())?
    .map_err(ApiError::from)?;
    search.files_changed(vec![created.clone()]);
    Ok(FolderActionDto {
        path: created.to_string_lossy().into_owned(),
        token: None,
        warning: None,
        path_changes: Vec::new(),
    })
}

async fn mutate(
    state: State<'_, AppState>,
    search: State<'_, SearchState>,
    change: impl FnOnce() -> CoreResult<folders::FolderChange> + Send + 'static,
) -> Result<FolderActionDto, ApiError> {
    let ledger = state.ledger.clone();
    let (dto, changed) = tauri::async_runtime::spawn_blocking(move || {
        let change = change()?;
        let changed = change.receipt.affected_paths();
        Ok::<_, gallery_core::CoreError>((recorded(change, &ledger), changed))
    })
    .await
    .map_err(|_| task_failed())?
    .map_err(ApiError::from)?;
    search.files_changed(changed);
    Ok(dto)
}

#[tauri::command]
pub async fn rename_folder(
    state: State<'_, AppState>,
    search: State<'_, SearchState>,
    path: String,
    name: String,
) -> Result<FolderActionDto, ApiError> {
    mutate(state, search, move || {
        folders::rename_folder(&PathBuf::from(path), &name)
    })
    .await
}

#[tauri::command]
pub async fn rename_media(
    state: State<'_, AppState>,
    search: State<'_, SearchState>,
    path: String,
    name: String,
) -> Result<FolderActionDto, ApiError> {
    mutate(state, search, move || {
        folders::rename_media(&PathBuf::from(path), &name)
    })
    .await
}

#[tauri::command]
pub async fn plan_flatten_folder(path: String) -> Result<FlattenPlanDto, ApiError> {
    let plan =
        tauri::async_runtime::spawn_blocking(move || folders::plan_flatten(&PathBuf::from(path)))
            .await
            .map_err(|_| task_failed())?
            .map_err(ApiError::from)?;
    Ok(FlattenPlanDto {
        items: plan.items,
        conflicts: plan.conflicts,
        parent: plan.parent.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub async fn flatten_folder(
    state: State<'_, AppState>,
    search: State<'_, SearchState>,
    path: String,
) -> Result<FolderActionDto, ApiError> {
    mutate(state, search, move || {
        folders::flatten_folder(&PathBuf::from(path))
    })
    .await
}

#[tauri::command]
pub async fn trash_folder(
    state: State<'_, AppState>,
    search: State<'_, SearchState>,
    path: String,
) -> Result<FolderActionDto, ApiError> {
    let ledger = state.ledger.clone();
    let dto = tauri::async_runtime::spawn_blocking(move || {
        let receipt = folders::trash_folder(&PathBuf::from(path))?;
        Ok::<_, gallery_core::CoreError>(FolderActionDto {
            path: receipt.original_path.to_string_lossy().into_owned(),
            token: Some(ledger.record_trash(receipt)),
            warning: None,
            path_changes: Vec::new(),
        })
    })
    .await
    .map_err(|_| task_failed())?
    .map_err(ApiError::from)?;
    search.files_changed(vec![PathBuf::from(&dto.path)]);
    Ok(dto)
}
