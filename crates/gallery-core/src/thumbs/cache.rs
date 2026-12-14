//! Where thumbnails are kept: the memory LRU, Kova's disk cache, and the freedesktop one.

use std::fs;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use lru::LruCache;
use md5::{Digest, Md5};
use percent_encoding::{AsciiSet, CONTROLS, utf8_percent_encode};

use crate::meta::modified_at_ms;

use super::config::{Thumbnail, ThumbnailConfig};

/// Version 2: thumbnails keep the aspect ratio (shorter side = bucket) instead of a square crop.
const CACHE_FORMAT_VERSION: u8 = 2;
pub(super) struct MemoryCache {
    entries: Mutex<MemoryState>,
    byte_limit: usize,
    entry_limit: usize,
}

struct MemoryState {
    entries: LruCache<String, Thumbnail>,
    bytes: usize,
}

impl MemoryCache {
    pub(super) fn new(byte_limit: usize) -> Self {
        let entry_limit = 4096;
        Self {
            entries: Mutex::new(MemoryState {
                entries: LruCache::new(NonZeroUsize::new(entry_limit).expect("non-zero")),
                bytes: 0,
            }),
            byte_limit,
            entry_limit,
        }
    }

    pub(super) fn get(&self, key: &str) -> Option<Thumbnail> {
        let mut state = self.entries.lock().ok()?;
        state.entries.get(key).cloned()
    }

    pub(super) fn put(&self, key: String, thumbnail: Thumbnail) {
        let Ok(mut state) = self.entries.lock() else {
            return;
        };

        if let Some(previous) = state.entries.put(key, thumbnail.clone()) {
            state.bytes = state.bytes.saturating_sub(previous.len());
        }
        state.bytes += thumbnail.len();

        while (state.bytes > self.byte_limit || state.entries.len() > self.entry_limit)
            && !state.entries.is_empty()
        {
            if let Some((_, removed)) = state.entries.pop_lru() {
                state.bytes = state.bytes.saturating_sub(removed.len());
            }
        }
    }
}
pub(super) fn cache_key(path: &Path, bucket: u32, mtime: u64, size: u64) -> String {
    format!(
        "v{CACHE_FORMAT_VERSION}:{bucket}:{mtime}:{size}:{}",
        path.to_string_lossy()
    )
}

fn path_hash(path: &Path) -> String {
    hex_digest(Md5::digest(path.to_string_lossy().as_bytes()).as_slice())
}

pub(super) fn path_key(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

pub(super) fn cache_stem(
    config: &ThumbnailConfig,
    path: &Path,
    bucket: u32,
    mtime: u64,
    size: u64,
) -> PathBuf {
    config
        .cache_dir
        .join(bucket.to_string())
        .join(format!("{}-{mtime}-{size}", path_hash(path)))
}

pub(super) fn read_disk_cache(
    config: &ThumbnailConfig,
    path: &Path,
    bucket: u32,
    mtime: u64,
    size: u64,
) -> Option<Thumbnail> {
    let stem = cache_stem(config, path, bucket, mtime, size);
    for (extension, mime) in [("jpg", "image/jpeg"), ("png", "image/png")] {
        let candidate = stem.with_extension(extension);
        if let Ok(bytes) = fs::read(candidate)
            && !bytes.is_empty()
        {
            return Some(Thumbnail::new(bytes, mime));
        }
    }
    None
}

pub(super) fn write_disk_cache(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temporary = path.with_extension(format!("tmp-{}", std::process::id()));
    fs::write(&temporary, bytes)?;
    fs::rename(temporary, path)
}

pub(super) fn extension_for_mime(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        _ => "jpg",
    }
}

pub(super) fn read_freedesktop_cache(
    config: &ThumbnailConfig,
    path: &Path,
    bucket: u32,
    source_mtime: u64,
) -> Option<Thumbnail> {
    if bucket != 256 {
        return None;
    }
    let root = config.freedesktop_cache_dir.as_ref()?;
    let candidate = freedesktop_cache_path(root, path);
    let metadata = fs::metadata(&candidate).ok()?;
    if modified_at_ms(&metadata) < source_mtime {
        return None;
    }
    let bytes = fs::read(candidate).ok()?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return None;
    }
    Some(Thumbnail::new(bytes, "image/png"))
}

pub(super) fn freedesktop_cache_path(root: &Path, path: &Path) -> PathBuf {
    const ESCAPE: &AsciiSet = &CONTROLS
        .add(b' ')
        .add(b'"')
        .add(b'#')
        .add(b'<')
        .add(b'>')
        .add(b'?')
        .add(b'`')
        .add(b'{')
        .add(b'}')
        .add(b'%')
        .add(b'\\')
        .add(b'^')
        .add(b'[')
        .add(b']')
        .add(b'|');

    let path_string = path.to_string_lossy();
    let escaped = utf8_percent_encode(&path_string, ESCAPE);
    let uri = format!("file://{escaped}");
    let digest = hex_digest(Md5::digest(uri.as_bytes()).as_slice());
    root.join("large").join(format!("{digest}.png"))
}

fn hex_digest(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(output, "{byte:02x}");
    }
    output
}
