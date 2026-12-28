//! `gallery-core` owns all filesystem, metadata, thumbnail, cache, watcher, and safe-save
//! behavior for Kova. It must never depend on Tauri.

pub mod color;
pub mod copy;
pub mod details;
pub mod edit;
pub mod encode;
pub mod error;
pub mod fastdecode;
pub mod folder_media;
pub mod folders;
pub mod launch;
pub mod ledger;
pub mod media;
mod memory;
pub mod meta;
pub mod model;
mod priority;
pub mod relocate;
pub mod retrieval;
pub mod save;
pub mod scan;
pub mod thumbs;
pub mod trash;
pub mod tree;
pub mod video;
mod video_thumbs;
pub mod watcher;

pub use copy::{CopyReceipt, copy_media};
pub use details::{ExifDetails, read_details};
pub use edit::{CropRect, EditState, PixelRect, Transform};
pub use error::{CoreError, CoreResult, ErrorCode};
pub use folder_media::folder_has_media;
pub use launch::{LaunchTarget, launch_target_from_args, resolve_launch_target};
pub use ledger::RecoveryLedger;
pub use media::{
    MAX_MEDIA_BYTES, MAX_NATIVE_EDGE, MediaFile, MediaService, decode_key, read_media,
};
pub use memory::tune_allocator;
pub use meta::{MetadataCache, load_metadata, load_metadata_with_progress, read_meta};
pub use model::{
    FOLDER_PREVIEW_LIMIT, FileEntry, FolderEntry, FolderListing, FolderSummary, ImageMeta,
    MediaKind, SortDirection, SortKey, SortOptions, SpecialDirs, VIDEO_ENABLED,
};
pub use relocate::{MoveReceipt, move_media};
pub use save::{
    Faults, RotateResult, SaveMode, SaveOutcome, SaveRequest, Stage, revert_replace, rotate_images,
    save as save_edit, save_with_faults,
};
pub use scan::{
    initial_folder, scan_folder, scan_folder_with, special_dirs, summarize_folder,
    summarize_folder_with,
};
pub use thumbs::{THUMB_BUCKETS, Thumbnail, ThumbnailConfig, ThumbnailService};
pub use trash::{TrashReceipt, restore as restore_trashed, trash_image};
pub use tree::{
    TreeImage, TreeListing, TreeOptions, TreeProgress, TreeSort, scan_tree, sort_tree,
    tree_image_path,
};
pub use watcher::FolderWatcher;
