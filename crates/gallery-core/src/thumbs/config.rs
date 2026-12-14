//! What a thumbnail is, and the sizes and limits the service works within.

use std::path::PathBuf;
use std::sync::Arc;
use std::thread;

pub const THUMB_BUCKETS: [u32; 2] = [256, 512];
/// Encoded thumbnails kept in memory: a thousand or more at the larger size, many screens' worth.
/// Anything older comes back from the disk cache.
const MEMORY_TARGET_BYTES: usize = 48 * 1024 * 1024;
const DEFAULT_VIDEO_WORKERS: usize = 2;
/// Encoded thumbnail bytes. The bytes never travel through Tauri IPC.
#[derive(Debug, Clone)]
pub struct Thumbnail {
    pub bytes: Arc<Vec<u8>>,
    pub mime: &'static str,
}

impl Thumbnail {
    pub(super) fn new(bytes: Vec<u8>, mime: &'static str) -> Self {
        Self {
            bytes: Arc::new(bytes),
            mime,
        }
    }

    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }
}

#[derive(Debug, Clone)]
pub struct ThumbnailConfig {
    pub cache_dir: PathBuf,
    pub freedesktop_cache_dir: Option<PathBuf>,
    /// Photo workers.
    pub workers: usize,
    /// Video workers: a separate pool, so videos never slow photos down.
    pub video_workers: usize,
    pub memory_bytes: usize,
}

impl Default for ThumbnailConfig {
    fn default() -> Self {
        let workers = thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(4)
            .clamp(2, 8);

        Self {
            cache_dir: default_thumbnail_cache_dir(dirs::cache_dir()),
            freedesktop_cache_dir: dirs::cache_dir().map(|cache| cache.join("thumbnails")),
            workers,
            video_workers: DEFAULT_VIDEO_WORKERS,
            memory_bytes: MEMORY_TARGET_BYTES,
        }
    }
}

pub(super) fn default_thumbnail_cache_dir(cache_dir: Option<PathBuf>) -> PathBuf {
    cache_dir
        .map(|cache| cache.join("kova").join("thumbs"))
        .unwrap_or_else(|| PathBuf::from("/tmp/kova-thumbs"))
}
