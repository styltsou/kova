//! Summarizing a folder for its card: counts and the previews to show.

use std::fs;
use std::path::{Path, PathBuf};

use crate::error::CoreResult;
use crate::model::{FolderSummary, MediaKind};
use crate::tree::skipped_dir_name;

use super::paths::canonicalize_directory;
use super::previews::{PreviewPicks, nested_previews};
use super::times::added_ns;

/// Count the direct subfolders and supported images of `path` with the same rules as
/// [`scan_folder`] (hidden entries and symlinks are skipped) but without reading metadata, and
/// pick the files its card previews.
///
/// Picking previews costs no extra directory read: the first names in natural order are kept
/// while counting, and only those (at most [`FOLDER_PREVIEW_LIMIT`]) are stat'ed afterwards.
pub fn summarize_folder(path: &Path) -> CoreResult<FolderSummary> {
    summarize_folder_with(path, false)
}

/// [`summarize_folder`] with hidden entries optionally included, as the folder listing shows them.
pub fn summarize_folder_with(path: &Path, include_hidden: bool) -> CoreResult<FolderSummary> {
    let canonical = canonicalize_directory(path)?;
    let mut summary = FolderSummary::default();
    let mut photos = PreviewPicks::newest();
    let mut videos = PreviewPicks::newest();
    let mut subdirs: Vec<(String, PathBuf)> = Vec::new();

    for entry in fs::read_dir(&canonical)? {
        let Ok(entry) = entry else {
            continue;
        };
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        if file_type.is_symlink() || (!include_hidden && name.starts_with('.')) {
            continue;
        }

        if file_type.is_dir() {
            summary.folders += 1;
            if !skipped_dir_name(&name, include_hidden) {
                subdirs.push((name.into_owned(), entry.path()));
            }
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let Some(kind) = Path::new(&*name)
            .extension()
            .and_then(|extension| extension.to_str())
            .and_then(MediaKind::from_extension)
        else {
            continue;
        };

        let picks = if kind.is_video() {
            summary.videos += 1;
            &mut videos
        } else {
            summary.photos += 1;
            &mut photos
        };
        let added = entry.metadata().map_or(0, |metadata| added_ns(&metadata));
        picks.offer(&name, kind, added, || entry.path());
    }

    summary.previews = if !photos.kept.is_empty() {
        photos.into_entries()
    } else if !videos.kept.is_empty() {
        videos.into_entries()
    } else {
        nested_previews(subdirs, include_hidden)
    };
    Ok(summary)
}
