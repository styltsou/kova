//! Destructive file actions: trash, move, undo, save and rotate.

use std::path::PathBuf;

use tauri::{AppHandle, State};

use crate::dto::{
    ApiError, EditDto, FileFailureDto, MoveOutcomeDto, MovedDto, PathChangeDto, RotateOutcomeDto,
    SaveModeDto, SaveResultDto, TrashOutcomeDto, UndoFailureDto, UndoOutcomeDto, UndoableDto,
};
use crate::events;
use crate::search::SearchState;
use crate::state::AppState;

use super::common::{ApiResult, internal};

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
