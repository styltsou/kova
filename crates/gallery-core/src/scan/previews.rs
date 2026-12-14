//! Picking a folder's previews: its own first files, else the first found below it.

use std::fs;
use std::path::{Path, PathBuf};

use crate::model::{FOLDER_PREVIEW_LIMIT, FileEntry, MediaKind};
use crate::tree::{NOMEDIA, skipped_dir_name};

use super::sort::natural_name_order;
use super::times::modified_ms;

/// Most folders the preview search reads below a folder with no media of its own, so a card
/// over a large tree with no photos (a code checkout, say) stays quick.
pub(super) const PREVIEW_SEARCH_DIRS: usize = 256;

/// The first photos (else videos) below a folder with no media of its own, in the order All
/// photos shows them with its defaults (name order, grouped by folder): depth first, folders in
/// natural name order, each folder's own files before its subfolders'. They may come from several
/// folders. Symlinked, `node_modules`, `__pycache__` and `.nomedia` folders are skipped, as in
/// the tree walk, as are hidden entries unless `include_hidden` is set. Stops at
/// [`FOLDER_PREVIEW_LIMIT`] photos or after [`PREVIEW_SEARCH_DIRS`] folders.
pub(super) fn nested_previews(
    mut subdirs: Vec<(String, PathBuf)>,
    include_hidden: bool,
) -> Vec<FileEntry> {
    subdirs.sort_by(|(a, _), (b, _)| natural_name_order(b, a));
    // A stack, so the first folder by name is read next.
    let mut stack = subdirs;
    let mut photos: Vec<FileEntry> = Vec::new();
    let mut videos: Vec<FileEntry> = Vec::new();
    let mut visited = 0;

    while let Some((_, dir)) = stack.pop() {
        if photos.len() >= FOLDER_PREVIEW_LIMIT || visited >= PREVIEW_SEARCH_DIRS {
            break;
        }
        visited += 1;
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };

        let mut dir_photos = PreviewPicks::by_name();
        let mut dir_videos = PreviewPicks::by_name();
        let mut children: Vec<(String, PathBuf)> = Vec::new();
        let mut nomedia = false;
        for entry in entries {
            let Ok(entry) = entry else {
                continue;
            };
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            let file_name = entry.file_name();
            let name = file_name.to_string_lossy();
            if name.starts_with('.') {
                if file_type.is_file() && name == NOMEDIA {
                    nomedia = true;
                    break;
                }
                if !include_hidden {
                    continue;
                }
            }
            if file_type.is_dir() {
                if !skipped_dir_name(&name, include_hidden) {
                    children.push((name.into_owned(), entry.path()));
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
                &mut dir_videos
            } else {
                &mut dir_photos
            };
            picks.offer(&name, kind, 0, || entry.path());
        }
        if nomedia {
            continue;
        }

        let room = FOLDER_PREVIEW_LIMIT - photos.len();
        photos.extend(dir_photos.into_entries().into_iter().take(room));
        if videos.len() < FOLDER_PREVIEW_LIMIT {
            let room = FOLDER_PREVIEW_LIMIT - videos.len();
            videos.extend(dir_videos.into_entries().into_iter().take(room));
        }

        children.sort_by(|(a, _), (b, _)| natural_name_order(b, a));
        stack.extend(children);
    }

    if photos.is_empty() { videos } else { photos }
}

/// A folder's first files, kept while its entries stream past: newest added first (a folder's own
/// previews), or in natural name order (the previews found below a folder with no media).
pub(super) struct PreviewPicks {
    newest: bool,
    pub(super) kept: Vec<(String, PathBuf, MediaKind, i128)>,
}

impl PreviewPicks {
    pub(super) fn newest() -> Self {
        Self {
            newest: true,
            kept: Vec::new(),
        }
    }

    pub(super) fn by_name() -> Self {
        Self {
            newest: false,
            kept: Vec::new(),
        }
    }

    /// Keep `name` if it is among the first [`FOLDER_PREVIEW_LIMIT`] so far. `added` is
    /// [`added_ns`], used only when ordering newest first; ties go by name. The path is only
    /// built for a name that is kept.
    pub(super) fn offer(
        &mut self,
        name: &str,
        kind: MediaKind,
        added: i128,
        path: impl FnOnce() -> PathBuf,
    ) {
        let newest = self.newest;
        let at = self.kept.partition_point(|(kept, _, _, kept_added)| {
            let by_time = if newest {
                added.cmp(kept_added)
            } else {
                std::cmp::Ordering::Equal
            };
            by_time.then_with(|| natural_name_order(kept, name)).is_lt()
        });
        if at >= FOLDER_PREVIEW_LIMIT {
            return;
        }
        self.kept
            .insert(at, (name.to_string(), path(), kind, added));
        self.kept.truncate(FOLDER_PREVIEW_LIMIT);
    }

    /// Stat the kept files. One that vanished or turned into something else is left out.
    pub(super) fn into_entries(self) -> Vec<FileEntry> {
        self.kept
            .into_iter()
            .filter_map(|(name, path, kind, _)| {
                let metadata = fs::symlink_metadata(&path).ok()?;
                metadata.is_file().then(|| FileEntry {
                    size: metadata.len(),
                    modified_at_ms: modified_ms(&metadata),
                    path,
                    name,
                    kind,
                })
            })
            .collect()
    }
}
