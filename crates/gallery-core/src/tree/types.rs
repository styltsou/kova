//! The data a tree scan produces and the deltas it reports: options, listings, rows.

use std::path::PathBuf;
use std::thread;

use crate::model::{MediaKind, SortOptions};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeOptions {
    pub max_images: usize,
    pub max_dirs: usize,
    pub threads: usize,
    /// Include dot-prefixed files and folders. `.nomedia`, `node_modules` and `__pycache__`
    /// stay skipped either way.
    pub include_hidden: bool,
}

impl Default for TreeOptions {
    fn default() -> Self {
        let threads = thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(2)
            .clamp(2, 8);
        Self {
            max_images: 200_000,
            max_dirs: 50_000,
            threads,
            include_hidden: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TreeSort {
    pub sort: SortOptions,
    pub group_by_folder: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeImage {
    /// Index into [`TreeListing::dirs`]; stable for the listing's life.
    pub dir: u32,
    pub name: String,
    pub size: u64,
    pub modified_at_ms: u64,
    pub kind: MediaKind,
    pub date_taken_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeListing {
    /// Canonical root.
    pub root: PathBuf,
    /// Relative to `root`, '/'-separated; "" is the root. Append-only.
    pub dirs: Vec<String>,
    pub images: Vec<TreeImage>,
    pub truncated: bool,
    /// Unreadable directories, or entries with a non-UTF-8 name.
    pub skipped_dirs: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TreeProgress {
    pub dirs: usize,
    pub images: usize,
}

/// Rows to add after one anchor row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeInsert {
    /// The row these follow; `None` is the start of the listing.
    pub after: Option<PathBuf>,
    pub images: Vec<TreeImage>,
}

/// What [`crate::tree::apply_changes`] did to a listing. To bring a copy of the old order up to date, drop
/// `removed`, then apply every insert. A changed file is both removed and inserted.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TreeDelta {
    /// Entries appended to [`TreeListing::dirs`].
    pub dirs: Vec<String>,
    pub removed: Vec<PathBuf>,
    pub inserted: Vec<TreeInsert>,
}

impl TreeDelta {
    /// Removed plus inserted rows.
    pub fn rows(&self) -> usize {
        self.removed.len() + self.inserted.iter().map(|i| i.images.len()).sum::<usize>()
    }

    pub fn is_empty(&self) -> bool {
        self.dirs.is_empty() && self.rows() == 0
    }
}
