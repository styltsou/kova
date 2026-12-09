use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

/// Parallel readers for `load_metadata`; thumbnails and the tree's date reader also need cores.
const METADATA_THREADS: usize = 4;

use gallery_core::{scan_folder, special_dirs as core_special_dirs, summarize_folder};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};

use crate::dto::{
    ApiError, EditDto, ExifDetailsDto, FileFailureDto, FolderListingDto, FolderSummaryDto,
    ImageMetaDto, LaunchTargetDto, MoveOutcomeDto, MovedDto, OpenTreeResultDto, PathChangeDto,
    RotateOutcomeDto, SaveModeDto, SaveResultDto, SortOptionsDto, SpecialDirsDto, TrashOutcomeDto,
    TreeMessageDto, UndoFailureDto, UndoOutcomeDto, UndoableDto,
};
use crate::events;
use crate::search::SearchState;
use crate::state::AppState;
use crate::tree_session::{self, TreeSession};

type ApiResult<T> = Result<T, ApiError>;

fn internal(message: &str) -> ApiError {
    ApiError {
        code: "internal".into(),
        message: message.into(),
    }
}

/// Return the XDG places that actually exist. Missing places are omitted, never created.
#[tauri::command]
pub fn special_dirs() -> SpecialDirsDto {
    core_special_dirs().into()
}

/// Count the direct subfolders and photos of one folder and pick the files its card in the grid
/// previews (its own, or for a folder with no media of its own, the first ones below it).
#[tauri::command]
pub async fn folder_summary(path: String) -> ApiResult<FolderSummaryDto> {
    let folder = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || summarize_folder(&folder))
        .await
        .map_err(|_| internal("folder summary task failed"))?
        .map(FolderSummaryDto::from)
        .map_err(ApiError::from)
}

/// Scan direct children of `path`, begin watching it, and return a typed listing.
#[tauri::command]
pub async fn list_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    sort: Option<SortOptionsDto>,
) -> ApiResult<FolderListingDto> {
    let sort = sort.unwrap_or_default().to_core().map_err(ApiError::from)?;
    let folder = PathBuf::from(path);

    state.tree.close_all();
    let newest_tree = state.tree.newest();

    let listing = tauri::async_runtime::spawn_blocking(move || scan_folder(&folder, sort))
        .await
        .map_err(|_| internal("folder scan task failed"))?
        .map_err(ApiError::from)?;

    state.set_sort(sort);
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

    let session = TreeSession::new(id, root, sort, on_event).with_details(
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

/// Move images to the freedesktop Trash. Each path is validated in Rust; a failure on one file
/// never stops the others, and nothing is ever deleted permanently. Each success comes back with
/// an opaque token that [`undo_file_actions`] accepts.
#[tauri::command]
pub async fn trash_images(
    state: State<'_, AppState>,
    search: State<'_, SearchState>,
    paths: Vec<String>,
) -> ApiResult<TrashOutcomeDto> {
    let ledger = state.ledger.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let mut outcome = TrashOutcomeDto {
            trashed: Vec::new(),
            failed: Vec::new(),
        };
        for path in paths {
            match gallery_core::trash_image(&PathBuf::from(&path)) {
                Ok(receipt) => {
                    let original = receipt.original_path.to_string_lossy().into_owned();
                    outcome.trashed.push(UndoableDto {
                        path: original,
                        token: ledger.record_trash(receipt),
                    });
                }
                Err(error) => outcome.failed.push(FileFailureDto {
                    path,
                    error: ApiError::from(error),
                }),
            }
        }
        outcome
    })
    .await
    .map_err(|_| internal("trash task failed"))?;
    search.files_changed(
        outcome
            .trashed
            .iter()
            .map(|t| PathBuf::from(&t.path))
            .collect(),
    );
    Ok(outcome)
}

/// Move photos and videos into another folder, in the order given. Never overwrites. Each moved
/// file gets a token that undoes it; one that fails never stops the others.
#[tauri::command]
pub async fn move_files(
    state: State<'_, AppState>,
    search: State<'_, SearchState>,
    paths: Vec<String>,
    folder: String,
) -> ApiResult<MoveOutcomeDto> {
    let ledger = state.ledger.clone();
    let thumbs = state.thumbs.clone();
    let (outcome, changed) = tauri::async_runtime::spawn_blocking(move || {
        let folder = PathBuf::from(folder);
        let mut outcome = MoveOutcomeDto {
            moved: Vec::new(),
            failed: Vec::new(),
        };
        let mut changed = Vec::new();
        for path in paths {
            match gallery_core::move_media(&PathBuf::from(&path), &folder) {
                Ok(receipt) => {
                    thumbs.carry_over(&receipt.from, &receipt.to);
                    changed.extend([receipt.from.clone(), receipt.to.clone()]);
                    outcome.moved.push(MovedDto {
                        path: receipt.from.to_string_lossy().into_owned(),
                        new_path: receipt.to.to_string_lossy().into_owned(),
                        token: ledger.record_move(receipt),
                    });
                }
                Err(error) => outcome.failed.push(FileFailureDto {
                    path,
                    error: ApiError::from(error),
                }),
            }
        }
        (outcome, changed)
    })
    .await
    .map_err(|_| internal("move task failed"))?;
    search.files_changed(changed);
    Ok(outcome)
}

/// Undo trashes, replaces and moves by token. A token Rust did not issue, or already used, does nothing.
/// Never overwrites a file that has appeared at the original path.
#[tauri::command]
pub async fn undo_file_actions(
    state: State<'_, AppState>,
    search: State<'_, SearchState>,
    tokens: Vec<String>,
) -> ApiResult<UndoOutcomeDto> {
    let ledger = state.ledger.clone();
    let thumbs = state.thumbs.clone();
    let (outcome, vacated) = tauri::async_runtime::spawn_blocking(move || {
        let mut outcome = UndoOutcomeDto {
            restored: Vec::new(),
            failed: Vec::new(),
            path_changes: Vec::new(),
        };
        // Paths that an undone move left empty.
        let mut vacated = Vec::new();
        for token in tokens {
            let moved_to = ledger.moved_to(&token);
            vacated.extend(ledger.affected_paths(&token));
            let folder_moves = ledger.folder_moves(&token);
            match ledger.undo(&token) {
                Ok(path) => {
                    if let Some(moved_to) = moved_to {
                        thumbs.carry_over(&moved_to, &path);
                        vacated.push(moved_to);
                    }
                    outcome.restored.push(UndoableDto {
                        path: path.to_string_lossy().into_owned(),
                        token: token.clone(),
                    });
                }
                Err(error) => outcome.failed.push(UndoFailureDto {
                    token: token.clone(),
                    error: ApiError::from(error),
                }),
            }
            let remaining = ledger.folder_moves(&token);
            outcome.path_changes.extend(
                folder_moves
                    .iter()
                    .filter(|m| !remaining.contains(m))
                    .filter_map(|(from, to)| PathChangeDto::from_paths(to, from)),
            );
        }
        (outcome, vacated)
    })
    .await
    .map_err(|_| internal("undo task failed"))?;
    search.files_changed(
        outcome
            .restored
            .iter()
            .map(|r| PathBuf::from(&r.path))
            .chain(vacated)
            .collect(),
    );
    Ok(outcome)
}

fn save_result(
    ledger: &gallery_core::RecoveryLedger,
    outcome: gallery_core::SaveOutcome,
) -> SaveResultDto {
    let token = outcome
        .original
        .map(|original| ledger.record_replace(outcome.path.clone(), original));
    SaveResultDto {
        path: outcome.path.to_string_lossy().into_owned(),
        token,
        warnings: outcome.warnings,
        width: outcome.width,
        height: outcome.height,
    }
}

/// Save an edit as a new `-edited` copy or by replacing the original (which goes to the Trash).
/// `expected_modified_ms` is the file's modification time when editing began; the save is refused
/// if the file has changed since.
#[tauri::command]
pub async fn save_edit(
    state: State<'_, AppState>,
    search: State<'_, SearchState>,
    path: String,
    edit: EditDto,
    mode: SaveModeDto,
    expected_modified_ms: Option<u64>,
) -> ApiResult<SaveResultDto> {
    let edit = edit.to_core().map_err(ApiError::from)?;
    let ledger = state.ledger.clone();
    let source = PathBuf::from(path);

    let saved = tauri::async_runtime::spawn_blocking(move || {
        gallery_core::save_edit(&gallery_core::SaveRequest {
            source: &source,
            edit,
            mode: mode.into(),
            expected_modified_ms,
        })
        .map(|outcome| save_result(&ledger, outcome))
    })
    .await
    .map_err(|_| internal("save task failed"))?
    .map_err(ApiError::from)?;
    search.files_changed(vec![PathBuf::from(&saved.path)]);
    Ok(saved)
}

/// Rotate photos a quarter turn through the same safe replace as a normal edit, reporting
/// progress and a per-file outcome. Successes are undoable by token.
#[tauri::command]
pub async fn rotate_images(
    app: AppHandle,
    state: State<'_, AppState>,
    search: State<'_, SearchState>,
    paths: Vec<String>,
    clockwise: bool,
) -> ApiResult<RotateOutcomeDto> {
    let ledger = state.ledger.clone();
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();

    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let results = gallery_core::rotate_images(&paths, clockwise, |completed, total| {
            events::edit_progress(&app, completed, total);
        });

        let mut outcome = RotateOutcomeDto {
            rotated: Vec::new(),
            failed: Vec::new(),
        };
        for (path, result) in results {
            match result {
                Ok(saved) => outcome.rotated.push(save_result(&ledger, saved)),
                Err(error) => outcome.failed.push(FileFailureDto {
                    path: path.to_string_lossy().into_owned(),
                    error: ApiError::from(error),
                }),
            }
        }
        outcome
    })
    .await
    .map_err(|_| internal("rotate task failed"))?;
    search.files_changed(
        outcome
            .rotated
            .iter()
            .map(|r| PathBuf::from(&r.path))
            .collect(),
    );
    Ok(outcome)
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

/// Show a photo in the system file manager, with the file selected.
#[tauri::command]
pub async fn reveal(path: String) -> ApiResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        // A photo, video or folder: either is shown selected in its parent folder.
        let path = PathBuf::from(path);
        let target = gallery_core::scan::canonicalize_file(&path)
            .or_else(|_| gallery_core::scan::canonicalize_directory(&path))?;
        tauri_plugin_opener::reveal_item_in_dir(target).map_err(|_| {
            gallery_core::CoreError::Internal("could not open the file manager".into())
        })
    })
    .await
    .map_err(|_| internal("reveal task failed"))?
    .map_err(ApiError::from)
}

/// Open a photo or video in the system's default application. Only supported media files are
/// accepted, so the webview cannot use this to launch arbitrary files.
#[tauri::command]
pub async fn open_default(path: String) -> ApiResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let file = gallery_core::scan::canonicalize_file(&PathBuf::from(path))?;
        let supported = file
            .extension()
            .and_then(|extension| extension.to_str())
            .and_then(gallery_core::MediaKind::from_extension)
            .is_some();
        if !supported {
            return Err(gallery_core::CoreError::UnsupportedFormat(
                "not a supported media file".into(),
            ));
        }
        let target = file
            .to_str()
            .ok_or_else(|| gallery_core::CoreError::InvalidPath("path is not valid text".into()))?;
        tauri_plugin_opener::open_path(target, None::<&str>)
            .map_err(|_| gallery_core::CoreError::Internal("could not open the default app".into()))
    })
    .await
    .map_err(|_| internal("open task failed"))?
    .map_err(ApiError::from)
}

/// The file or folder Kova was launched with ("Open with", `kova photo.jpg`), if any. Returned
/// once per run.
#[tauri::command]
pub fn launch_target(state: State<'_, AppState>) -> Option<LaunchTargetDto> {
    state.take_launch_target()
}

/// The base URL of the private video server, `http://127.0.0.1:{port}/{token}`, starting it if
/// it is stopped. The port and token change on every start, so the page asks again when a video
/// request fails. Video bytes flow over that loopback connection, never through IPC.
#[tauri::command]
pub async fn video_base_url(state: State<'_, AppState>) -> ApiResult<String> {
    state.video.base_url().await
}
