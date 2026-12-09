//! Enumerate the photos under one searchable folder, with the gallery's skip rules.
//!
//! Same rules as the folder tree (`tree.rs`): no symlinks, nothing hidden, no `node_modules` or
//! `__pycache__`, and no folder below the root that holds a `.nomedia` file. Unlike the tree it
//! keeps names that are not UTF-8 (catalog keys are native bytes), records the identity a later move
//! is matched by, and reports what it could not read so reconciliation never treats an unreadable
//! folder as empty. Videos are not searchable in v1.

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use super::catalog::Observation;
use super::pathkey;
use crate::error::{CoreError, CoreResult};
use crate::model::MediaKind;
use crate::tree::{NOMEDIA, skipped_dir_name};

/// Shared scan limits (technical-plan §4.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub max_images: usize,
    pub max_dirs: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_images: 200_000,
            max_dirs: 50_000,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WalkedFile {
    pub key: Vec<u8>,
    pub observation: Observation,
}

#[derive(Debug, Default)]
pub struct Walk {
    pub files: Vec<WalkedFile>,
    /// A limit stopped the walk: absence proves nothing anywhere under the root.
    pub truncated: bool,
    /// Key prefixes (ending in the separator) of folders that could not be read. Absence under
    /// them proves nothing.
    pub unreadable: Vec<Vec<u8>>,
    pub dirs: usize,
}

impl Walk {
    /// True when every folder was read and no limit was hit.
    pub fn complete(&self) -> bool {
        !self.truncated && self.unreadable.is_empty()
    }
}

/// Walk `root` (canonical). Fails only when the root itself is unavailable or the walk is
/// cancelled; problems below the root are reported in [`Walk`].
pub fn walk(root: &Path, limits: Limits, cancel: &AtomicBool) -> CoreResult<Walk> {
    let mut out = Walk::default();
    let root_entries =
        fs::read_dir(root).map_err(|_| CoreError::NotFound("folder is not available".into()))?;
    let mut stack: Vec<(PathBuf, Option<fs::ReadDir>)> =
        vec![(root.to_owned(), Some(root_entries))];
    while let Some((dir, entries)) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            return Err(CoreError::Cancelled);
        }
        if out.dirs >= limits.max_dirs {
            out.truncated = true;
            break;
        }
        out.dirs += 1;
        let is_root = dir == root;
        let entries = match entries.map_or_else(|| fs::read_dir(&dir), Ok) {
            Ok(entries) => entries,
            Err(_) => {
                push_unreadable(&mut out, &dir);
                continue;
            }
        };
        let mut images = Vec::new();
        let mut subdirs = Vec::new();
        let mut nomedia = false;
        let mut failed = false;
        for entry in entries {
            let Ok(entry) = entry else {
                failed = true;
                break;
            };
            let Ok(file_type) = entry.file_type() else {
                failed = true;
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            let name = entry.file_name();
            if is_hidden(&name) {
                if !is_root && file_type.is_file() && name == NOMEDIA {
                    nomedia = true;
                    break;
                }
                continue;
            }
            if file_type.is_dir() {
                // Search never indexes hidden trees, whatever the browser is showing.
                if !skipped_dir_name(&name.to_string_lossy(), false) {
                    subdirs.push(entry.path());
                }
            } else if file_type.is_file() && is_photo(&name) {
                match entry.metadata() {
                    // `DirEntry::metadata` does not follow symlinks; recheck the type anyway.
                    Ok(metadata) if metadata.is_file() => images.push((entry.path(), metadata)),
                    Ok(_) => {}
                    Err(_) => failed = true,
                }
            }
        }
        if nomedia {
            continue;
        }
        if failed {
            // Part of the folder could not be listed: keep what was seen, prove nothing else.
            push_unreadable(&mut out, &dir);
        }
        for (path, metadata) in images {
            if out.files.len() >= limits.max_images {
                out.truncated = true;
                return Ok(out);
            }
            if let Some(key) = pathkey::key(&path) {
                out.files.push(WalkedFile {
                    key,
                    observation: Observation::of(&metadata),
                });
            }
        }
        stack.extend(subdirs.into_iter().map(|d| (d, None)));
    }
    Ok(out)
}

fn push_unreadable(out: &mut Walk, dir: &Path) {
    if let Some(key) = pathkey::key(dir) {
        out.unreadable.push(pathkey::dir_prefix(&key));
    }
}

fn is_hidden(name: &OsStr) -> bool {
    name.as_encoded_bytes().first() == Some(&b'.')
}

fn is_photo(name: &OsStr) -> bool {
    Path::new(name)
        .extension()
        .and_then(OsStr::to_str)
        .and_then(MediaKind::from_extension)
        .is_some_and(|kind| !kind.is_video())
}
