//! Listing one folder's direct children.

use std::fs;
use std::path::Path;

use crate::error::CoreResult;
use crate::model::{FileEntry, FolderEntry, FolderListing, MediaKind, SortOptions};

use super::paths::canonicalize_directory;
use super::sort::{natural_name_order, sort_images};
use super::times::modified_ms;

/// Scan only the direct children of `path`. Symlinks and hidden entries are skipped.
pub fn scan_folder(path: &Path, sort: SortOptions) -> CoreResult<FolderListing> {
    scan_folder_with(path, sort, false)
}

/// Scan only the direct children of `path`, optionally including dot-prefixed files and folders.
/// Symlinks stay skipped either way.
pub fn scan_folder_with(
    path: &Path,
    sort: SortOptions,
    include_hidden: bool,
) -> CoreResult<FolderListing> {
    let canonical = canonicalize_directory(path)?;
    let entries = fs::read_dir(&canonical)?;

    let mut folders = Vec::new();
    let mut images = Vec::new();

    for entry in entries {
        let Ok(entry) = entry else {
            continue;
        };
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        // Never follow symlinks in the initial implementation: this avoids loops and
        // unexpected reads outside the folder the user opened.
        if file_type.is_symlink() {
            continue;
        }

        let name = entry.file_name().to_string_lossy().into_owned();
        if !include_hidden && name.starts_with('.') {
            continue;
        }

        if file_type.is_dir() {
            folders.push(FolderEntry {
                path: entry.path(),
                name,
                image_count: None,
            });
            continue;
        }

        if !file_type.is_file() {
            continue;
        }

        let Some(kind) = MediaKind::from_extension(
            entry
                .path()
                .extension()
                .map(|extension| extension.to_string_lossy())
                .as_deref()
                .unwrap_or_default(),
        ) else {
            continue;
        };

        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        images.push(FileEntry {
            path: entry.path(),
            name,
            size: metadata.len(),
            modified_at_ms: modified_ms(&metadata),
            kind,
        });
    }

    folders.sort_by(|left, right| natural_name_order(&left.name, &right.name));
    sort_images(&mut images, sort);

    Ok(FolderListing {
        path: canonical,
        folders,
        images,
    })
}
