//! Recursive scan of a folder tree for the "All photos" view.
//!
//! Directories are handed out to worker threads through a shared stack. Skip rules match
//! [`crate::scan::scan_folder`] (dot-prefixed entries unless `include_hidden`, symlinks,
//! non-regular files, unsupported extensions) plus folders holding a `.nomedia` file and folders
//! named `node_modules` or `__pycache__`. The root folder itself is never skipped by name or by
//! `.nomedia`, because the user opened it explicitly.

mod changes;
mod sort;
mod types;
mod walk;

#[cfg(test)]
mod tests;

pub use changes::apply_changes;
pub use sort::{sort_tree, tree_image_path};
pub use types::{
    TreeDelta, TreeImage, TreeInsert, TreeListing, TreeOptions, TreeProgress, TreeSort,
};
pub use walk::scan_tree;
pub(crate) use walk::{NOMEDIA, skipped_dir_name};
