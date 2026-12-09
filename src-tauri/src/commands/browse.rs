//! Folder listing and the "All photos" tree.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use gallery_core::{scan_folder_with, special_dirs as core_special_dirs, summarize_folder_with};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};

use crate::dto::{
    ApiError, FolderListingDto, FolderSummaryDto, OpenTreeResultDto, SortOptionsDto,
    SpecialDirsDto, TreeMessageDto,
};
use crate::events;
use crate::state::AppState;
use crate::tree_session::{self, TreeSession};

use super::common::{ApiResult, internal};

/// Return the XDG places that actually exist. Missing places are omitted, never created.
#[tauri::command]
pub fn special_dirs() -> SpecialDirsDto {
    core_special_dirs().into()
}

/// Count the direct subfolders and photos of one folder and pick the files its card in the grid
/// previews (its own, or for a folder with no media of its own, the first ones below it).
#[tauri::command]
pub async fn folder_summary(path: String, include_hidden: bool) -> ApiResult<FolderSummaryDto> {
    let folder = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || summarize_folder_with(&folder, include_hidden))
        .await
        .map_err(|_| internal("folder summary task failed"))?
        .map(FolderSummaryDto::from)
        .map_err(ApiError::from)
}

/// Check the whole eligible subtree before hiding an empty folder. Limit concurrent disk walks.
#[tauri::command]
pub async fn folder_has_media(path: String, include_hidden: bool) -> ApiResult<Option<bool>> {
    static CHECKS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let permit = CHECKS
        .acquire()
        .await
        .map_err(|_| internal("folder check queue closed"))?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        gallery_core::folder_has_media(
            &PathBuf::from(path),
            include_hidden,
            &AtomicBool::new(false),
        )
    })
    .await
    .map_err(|_| internal("folder media check failed"))?
    .map_err(ApiError::from);
    drop(permit);
    result
}

/// Scan direct children of `path`, begin watching it, and return a typed listing.
#[tauri::command]
pub async fn list_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    sort: Option<SortOptionsDto>,
    include_hidden: bool,
) -> ApiResult<FolderListingDto> {
    let sort = sort.unwrap_or_default().to_core().map_err(ApiError::from)?;
    let folder = PathBuf::from(path);

    state.tree.close_all();
    let newest_tree = state.tree.newest();

    let listing = tauri::async_runtime::spawn_blocking(move || {
        scan_folder_with(&folder, sort, include_hidden)
    })
    .await
    .map_err(|_| internal("folder scan task failed"))?
    .map_err(ApiError::from)?;

    state.set_sort(sort);
    state.set_include_hidden(include_hidden);
    let watched = listing.path.clone();
    let dto = FolderListingDto::from_core(listing).map_err(ApiError::from)?;
    // A tree opened while this folder was being scanned owns the view now.
    if state.tree.newest() == newest_tree {
        state.watch(app, watched);
    }

    Ok(dto)
}

/// Start an "All photos" session for `path`, replacing any previous one and the folder
/// watcher. The listing arrives over `on_event`, possibly before this returns.
#[tauri::command]
pub async fn open_tree(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    sort: SortOptionsDto,
    group_by_folder: bool,
    include_hidden: bool,
    on_event: Channel<TreeMessageDto>,
) -> ApiResult<OpenTreeResultDto> {
    let sort = sort.to_tree(group_by_folder).map_err(ApiError::from)?;
    let id = state.tree.reserve();
    let (root, name) = tauri::async_runtime::spawn_blocking(move || {
        tree_session::resolve_root(&PathBuf::from(path))
    })
    .await
    .map_err(|_| internal("open tree task failed"))?
    .map_err(ApiError::from)?;

    let session = TreeSession::new(id, root, sort, on_event)
        .with_hidden(include_hidden)
        .with_details(
            state.metadata.clone(),
            Arc::new(move |completed, total| events::metadata_progress(&app, completed, total)),
        );
    if state.tree.install(session.clone()) {
        state.unwatch();
        session.start();
    }
    Ok(OpenTreeResultDto {
        root: name,
        session: id,
    })
}

/// Re-sort the open tree session; the new order arrives as a `reorder` message.
#[tauri::command]
pub async fn set_tree_sort(
    state: State<'_, AppState>,
    session: u64,
    sort: SortOptionsDto,
    group_by_folder: bool,
) -> ApiResult<()> {
    let sort = sort.to_tree(group_by_folder).map_err(ApiError::from)?;
    let Some(session) = state.tree.get(session) else {
        return Ok(());
    };
    tauri::async_runtime::spawn_blocking(move || session.set_sort(sort))
        .await
        .map_err(|_| internal("tree sort task failed"))
}

/// Cancel and drop a tree session. An unknown session is ignored.
#[tauri::command]
pub fn close_tree(state: State<'_, AppState>, session: u64) {
    state.tree.close(session);
}
