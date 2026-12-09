//! Trash, move, copy, undo and folder-action outcomes.

use serde::Serialize;

use super::common::ApiError;

/// A file that was moved or changed, with the opaque token that undoes it. The token is issued
/// by Rust and only means something to Rust's recovery ledger.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoableDto {
    pub path: String,
    pub token: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileFailureDto {
    pub path: String,
    pub error: ApiError,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashOutcomeDto {
    pub trashed: Vec<UndoableDto>,
    pub failed: Vec<FileFailureDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MovedDto {
    pub path: String,
    pub new_path: String,
    pub token: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopiedDto {
    pub path: String,
    pub new_path: String,
    pub token: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyOutcomeDto {
    pub copied: Vec<CopiedDto>,
    pub failed: Vec<FileFailureDto>,
    /// Clipboard entries that are not photos or videos Kova supports (paste only).
    pub skipped: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveOutcomeDto {
    pub moved: Vec<MovedDto>,
    pub failed: Vec<FileFailureDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoOutcomeDto {
    pub restored: Vec<UndoableDto>,
    pub failed: Vec<UndoFailureDto>,
    pub path_changes: Vec<PathChangeDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathChangeDto {
    pub from: String,
    pub to: String,
}

impl PathChangeDto {
    pub fn from_paths(from: &std::path::Path, to: &std::path::Path) -> Option<Self> {
        Some(Self {
            from: from.to_str()?.into(),
            to: to.to_str()?.into(),
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderActionDto {
    pub path: String,
    pub token: Option<String>,
    pub warning: Option<String>,
    pub path_changes: Vec<PathChangeDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlattenPlanDto {
    pub items: usize,
    pub conflicts: usize,
    pub parent: String,
}

/// An undo that did not happen. The token is still valid (the entry is kept) so it can be retried.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoFailureDto {
    pub token: String,
    pub error: ApiError,
}
