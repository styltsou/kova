use std::collections::{HashSet, VecDeque};
use std::fs;
use std::io::Cursor;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use image::{DynamicImage, ImageFormat};
use lru::LruCache;
use md5::{Digest, Md5};
use percent_encoding::{AsciiSet, CONTROLS, utf8_percent_encode};

use crate::error::{CoreError, ErrorCode};
use crate::meta::{modified_at_ms, read_meta};
use crate::model::ImageKind;
use crate::scan::canonicalize_file;

pub const THUMB_BUCKETS: [u32; 2] = [256, 512];
const MEMORY_TARGET_BYTES: usize = 150 * 1024 * 1024;
/// Version 2: thumbnails keep the aspect ratio (shorter side = bucket) instead of a square crop.
const CACHE_FORMAT_VERSION: u8 = 2;

/// Encoded thumbnail bytes. The bytes never travel through Tauri IPC.
#[derive(Debug, Clone)]
pub struct Thumbnail {
    pub bytes: Arc<Vec<u8>>,
    pub mime: &'static str,
}

impl Thumbnail {
    fn new(bytes: Vec<u8>, mime: &'static str) -> Self {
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
    pub workers: usize,
    pub memory_bytes: usize,
}

impl Default for ThumbnailConfig {
    fn default() -> Self {
        let workers = thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(4)
            .clamp(2, 8);

        Self {
            cache_dir: dirs::cache_dir()
                .map(|cache| cache.join("folio").join("thumbs"))
                .unwrap_or_else(|| PathBuf::from("/tmp/folio-thumbs")),
            freedesktop_cache_dir: dirs::cache_dir().map(|cache| cache.join("thumbnails")),
            workers,
            memory_bytes: MEMORY_TARGET_BYTES,
        }
    }
}

type ProgressCallback = Arc<dyn Fn(usize) + Send + Sync>;

#[derive(Debug, Clone)]
struct JobError {
    code: ErrorCode,
    message: String,
}

impl From<&CoreError> for JobError {
    fn from(error: &CoreError) -> Self {
        Self {
            code: error.code(),
            message: error.to_string(),
        }
    }
}

struct Job {
    key: String,
    path: PathBuf,
    path_key: String,
    bucket: u32,
    cache_stem: PathBuf,
    result: Mutex<Option<Result<Thumbnail, JobError>>>,
    ready: Condvar,
}

struct MemoryCache {
    entries: Mutex<MemoryState>,
    byte_limit: usize,
    entry_limit: usize,
}

struct MemoryState {
    entries: LruCache<String, Thumbnail>,
    bytes: usize,
}

impl MemoryCache {
    fn new(byte_limit: usize) -> Self {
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

    fn get(&self, key: &str) -> Option<Thumbnail> {
        let mut state = self.entries.lock().ok()?;
        state.entries.get(key).cloned()
    }

    fn put(&self, key: String, thumbnail: Thumbnail) {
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

struct Inner {
    config: ThumbnailConfig,
    memory: MemoryCache,
    queue: Mutex<VecDeque<Arc<Job>>>,
    queue_ready: Condvar,
    pending: Mutex<std::collections::HashMap<String, Arc<Job>>>,
    visible: Mutex<HashSet<String>>,
    shutdown: AtomicBool,
    progress: Option<ProgressCallback>,
}

/// Bounded worker pool, disk cache, memory LRU, and in-flight deduplication.
pub struct ThumbnailService {
    inner: Arc<Inner>,
    workers: Vec<JoinHandle<()>>,
}

impl ThumbnailService {
    pub fn new(config: ThumbnailConfig) -> Self {
        Self::with_progress(config, None)
    }

    pub fn with_progress(config: ThumbnailConfig, progress: Option<ProgressCallback>) -> Self {
        let worker_count = config.workers.max(1);
        let inner = Arc::new(Inner {
            memory: MemoryCache::new(config.memory_bytes),
            config,
            queue: Mutex::new(VecDeque::new()),
            queue_ready: Condvar::new(),
            pending: Mutex::new(std::collections::HashMap::new()),
            visible: Mutex::new(HashSet::new()),
            shutdown: AtomicBool::new(false),
            progress,
        });

        let workers = (0..worker_count)
            .map(|_| {
                let inner = Arc::clone(&inner);
                thread::Builder::new()
                    .name("folio-thumb".into())
                    .spawn(move || worker_loop(inner))
                    .expect("thumbnail worker")
            })
            .collect();

        Self { inner, workers }
    }

    /// Prioritize mounted/visible paths. The queue is scanned for these first.
    pub fn set_visible(&self, paths: &[PathBuf]) {
        let mut visible = match self.inner.visible.lock() {
            Ok(visible) => visible,
            Err(_) => return,
        };
        visible.clear();
        visible.extend(paths.iter().map(|path| path_key(path)));
    }

    pub fn pending_count(&self) -> usize {
        self.inner.pending_count()
    }

    pub fn get(&self, path: &Path, bucket: u32) -> Result<Thumbnail, CoreError> {
        if !THUMB_BUCKETS.contains(&bucket) {
            return Err(CoreError::InvalidPath(
                "unsupported thumbnail bucket".into(),
            ));
        }

        let canonical = canonicalize_file(path)?;
        let kind = extension_kind(&canonical)?;
        let metadata = fs::metadata(&canonical)?;
        let mtime = modified_at_ms(&metadata);
        let size = metadata.len();
        let key = cache_key(&canonical, bucket, mtime, size);

        if let Some(thumbnail) = self.inner.memory.get(&key) {
            return Ok(thumbnail);
        }

        if let Some(thumbnail) =
            read_disk_cache(&self.inner.config, &canonical, bucket, mtime, size)
        {
            self.inner.memory.put(key, thumbnail.clone());
            return Ok(thumbnail);
        }

        if let Some(thumbnail) =
            read_freedesktop_cache(&self.inner.config, &canonical, bucket, mtime)
        {
            self.inner.memory.put(key, thumbnail.clone());
            return Ok(thumbnail);
        }

        let (job, created) = {
            let mut pending = self
                .inner
                .pending
                .lock()
                .map_err(|_| CoreError::Internal("thumbnail queue lock poisoned".into()))?;

            match pending.get(&key).cloned() {
                Some(existing) => (existing, false),
                None => {
                    let cache_stem =
                        cache_stem(&self.inner.config, &canonical, bucket, mtime, size);
                    let job = Arc::new(Job {
                        key: key.clone(),
                        path: canonical.clone(),
                        path_key: path_key(&canonical),
                        bucket,
                        cache_stem,
                        result: Mutex::new(None),
                        ready: Condvar::new(),
                    });
                    pending.insert(key, Arc::clone(&job));
                    (job, true)
                }
            }
        };

        // Never call the progress callback while `pending` is locked: it counts pending
        // jobs, and `std::sync::Mutex` is not reentrant.
        if created {
            let mut queue = self
                .inner
                .queue
                .lock()
                .map_err(|_| CoreError::Internal("thumbnail queue lock poisoned".into()))?;
            queue.push_back(Arc::clone(&job));
            drop(queue);
            self.inner.queue_ready.notify_one();
            self.inner.notify_progress();
        }

        // Let the caller know which image type we will return when generation fails late.
        let _ = kind;

        wait_for_job(&job)
    }

    /// Encode a path so the thumb protocol can refer to it without exposing raw filesystem
    /// separators in a URL path segment.
    pub fn encode_path(path: &Path) -> String {
        URL_SAFE_NO_PAD.encode(path.to_string_lossy().as_bytes())
    }

    pub fn decode_path(encoded: &str) -> Result<PathBuf, CoreError> {
        crate::media::decode_key(encoded)
    }
}

impl Drop for ThumbnailService {
    fn drop(&mut self) {
        self.inner.shutdown.store(true, Ordering::SeqCst);
        self.inner.queue_ready.notify_all();
        for worker in self.workers.drain(..) {
            let _ = worker.join();
        }
    }
}

impl Inner {
    fn notify_progress(&self) {
        let Some(progress) = &self.progress else {
            return;
        };
        progress(self.pending_count());
    }

    fn pending_count(&self) -> usize {
        self.pending
            .lock()
            .map(|pending| pending.len())
            .unwrap_or(0)
    }
}

fn worker_loop(inner: Arc<Inner>) {
    loop {
        let job = {
            let mut queue = match inner.queue.lock() {
                Ok(queue) => queue,
                Err(_) => return,
            };

            while queue.is_empty() && !inner.shutdown.load(Ordering::SeqCst) {
                queue = match inner.queue_ready.wait(queue) {
                    Ok(queue) => queue,
                    Err(_) => return,
                };
            }

            if inner.shutdown.load(Ordering::SeqCst) {
                return;
            }

            let visible = inner
                .visible
                .lock()
                .map(|visible| visible.clone())
                .unwrap_or_default();
            let index = queue
                .iter()
                .position(|job| visible.contains(&job.path_key))
                .unwrap_or(0);
            queue.remove(index)
        };

        let Some(job) = job else {
            continue;
        };

        let outcome = render_thumbnail(&job.path, job.bucket).map(|(thumbnail, mime, bytes)| {
            let cache_path = job.cache_stem.with_extension(extension_for_mime(mime));
            if let Err(error) = write_disk_cache(&cache_path, &bytes) {
                let _ = error;
            }
            (thumbnail, mime)
        });

        match outcome {
            Ok((thumbnail, _mime)) => {
                inner.memory.put(job.key.clone(), thumbnail.clone());
                if let Ok(mut result) = job.result.lock() {
                    *result = Some(Ok(thumbnail));
                }
            }
            Err(error) => {
                if let Ok(mut result) = job.result.lock() {
                    *result = Some(Err(JobError::from(&error)));
                }
            }
        }

        job.ready.notify_all();
        if let Ok(mut pending) = inner.pending.lock() {
            pending.remove(&job.key);
        }
        inner.notify_progress();
    }
}

fn wait_for_job(job: &Job) -> Result<Thumbnail, CoreError> {
    let mut result = job
        .result
        .lock()
        .map_err(|_| CoreError::Internal("thumbnail job lock poisoned".into()))?;

    loop {
        if let Some(outcome) = result.as_ref() {
            return outcome
                .clone()
                .map_err(|error| CoreError::from_code(error.code, error.message));
        }

        let (next, timeout) = job
            .ready
            .wait_timeout(result, Duration::from_secs(60))
            .map_err(|_| CoreError::Internal("thumbnail job lock poisoned".into()))?;
        result = next;

        if timeout.timed_out() && result.is_none() {
            return Err(CoreError::Internal("thumbnail generation timed out".into()));
        }
    }
}

fn render_thumbnail(
    path: &Path,
    bucket: u32,
) -> Result<(Thumbnail, &'static str, Vec<u8>), CoreError> {
    let meta = read_meta(path)?;
    let kind = extension_kind(path)?;
    // Both sides at least `bucket` before orientation, so the shorter side covers it after.
    let image = crate::fastdecode::decode_at_least(path, kind, bucket, bucket, false)?;

    let oriented = apply_orientation(image, meta.orientation);
    // Keep the aspect ratio: the grid crops to a square with CSS, and the viewer can show the
    // same thumbnail whole as an instant placeholder.
    let resized = crate::fastdecode::fill_shorter_side(oriented, bucket);

    if resized.color().has_alpha() {
        let mut bytes = Vec::new();
        resized
            .write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png)
            .map_err(|error| CoreError::EncodeFailed(error.to_string()))?;
        let thumbnail = Thumbnail::new(bytes.clone(), "image/png");
        Ok((thumbnail, "image/png", bytes))
    } else {
        let mut bytes = Vec::new();
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 82);
        encoder
            .encode_image(&DynamicImage::ImageRgb8(resized.to_rgb8()))
            .map_err(|error| CoreError::EncodeFailed(error.to_string()))?;
        let thumbnail = Thumbnail::new(bytes.clone(), "image/jpeg");
        Ok((thumbnail, "image/jpeg", bytes))
    }
}

pub(crate) fn apply_orientation(image: DynamicImage, orientation: u8) -> DynamicImage {
    match orientation {
        2 => image.fliph(),
        3 => image.rotate180(),
        4 => image.flipv(),
        5 => image.rotate90().fliph(),
        6 => image.rotate90(),
        7 => image.rotate90().flipv(),
        8 => image.rotate270(),
        _ => image,
    }
}

fn extension_kind(path: &Path) -> Result<ImageKind, CoreError> {
    let extension = path
        .extension()
        .map(|extension| extension.to_string_lossy())
        .unwrap_or_default();
    ImageKind::from_extension(&extension)
        .ok_or_else(|| CoreError::UnsupportedFormat("unsupported image extension".into()))
}

fn cache_key(path: &Path, bucket: u32, mtime: u64, size: u64) -> String {
    format!(
        "v{CACHE_FORMAT_VERSION}:{bucket}:{mtime}:{size}:{}",
        path.to_string_lossy()
    )
}

fn path_hash(path: &Path) -> String {
    hex_digest(Md5::digest(path.to_string_lossy().as_bytes()).as_slice())
}

fn path_key(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn cache_stem(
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

fn read_disk_cache(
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

fn write_disk_cache(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temporary = path.with_extension(format!("tmp-{}", std::process::id()));
    fs::write(&temporary, bytes)?;
    fs::rename(temporary, path)
}

fn extension_for_mime(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        _ => "jpg",
    }
}

fn read_freedesktop_cache(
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

fn freedesktop_cache_path(root: &Path, path: &Path) -> PathBuf {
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

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};
    use little_exif::exif_tag::ExifTag;
    use little_exif::metadata::Metadata;
    use std::sync::Arc;

    fn test_service(temp: &tempfile::TempDir) -> ThumbnailService {
        ThumbnailService::new(ThumbnailConfig {
            cache_dir: temp.path().join("thumbs"),
            freedesktop_cache_dir: None,
            workers: 2,
            memory_bytes: 8 * 1024 * 1024,
        })
    }

    fn write_photo(path: &Path, width: u32, height: u32) {
        image::RgbImage::from_fn(width, height, |x, y| {
            image::Rgb([(x % 255) as u8, (y % 255) as u8, 120])
        })
        .save(path)
        .expect("photo fixture");
    }

    #[test]
    fn produces_aspect_preserving_jpeg_thumbnails_and_caches_them_on_disk() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("wide.jpg");
        write_photo(&path, 1600, 400);

        let service = test_service(&temp);
        let first = service.get(&path, 256).expect("thumbnail");
        assert_eq!(first.mime, "image/jpeg");
        let decoded = image::load_from_memory(&first.bytes).expect("decode thumbnail");
        // The shorter side is the bucket; the grid crops to a square with CSS.
        assert_eq!((decoded.width(), decoded.height()), (1024, 256));

        drop(service);
        let service = test_service(&temp);
        let second = service.get(&path, 256).expect("cached thumbnail");
        assert_eq!(first.bytes.as_slice(), second.bytes.as_slice());
    }

    #[test]
    fn preserves_alpha_as_png() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("alpha.png");
        RgbaImage::from_pixel(12, 12, Rgba([200, 20, 60, 0]))
            .save(&path)
            .expect("png fixture");

        let service = test_service(&temp);
        let thumbnail = service.get(&path, 256).expect("thumbnail");
        assert_eq!(thumbnail.mime, "image/png");
        assert!(thumbnail.bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
    }

    #[test]
    fn corrupt_images_return_a_typed_error_without_panicking() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("broken.jpg");
        fs::write(&path, b"not really a jpeg").expect("corrupt fixture");

        let service = test_service(&temp);
        let error = service.get(&path, 256).expect_err("corrupt file must fail");
        assert!(matches!(
            error.code(),
            ErrorCode::CorruptImage | ErrorCode::MetadataFailed | ErrorCode::DecodeFailed
        ));
    }

    #[test]
    fn rejects_unsupported_extensions_and_buckets() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("notes.txt");
        fs::write(&path, b"text").expect("text fixture");

        let service = test_service(&temp);
        assert!(service.get(&path, 256).is_err());
        assert!(service.get(&path, 128).is_err());
    }

    #[test]
    fn deduplicates_concurrent_requests_for_the_same_image() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("shared.jpg");
        write_photo(&path, 64, 48);

        let service = Arc::new(test_service(&temp));
        let mut handles = Vec::new();
        for _ in 0..6 {
            let service = Arc::clone(&service);
            let path = path.clone();
            handles.push(thread::spawn(move || service.get(&path, 256)));
        }

        let thumbnails: Vec<_> = handles
            .into_iter()
            .map(|handle| handle.join().expect("thread").expect("thumbnail"))
            .collect();

        assert!(
            thumbnails
                .iter()
                .all(|thumbnail| thumbnail.bytes.as_slice() == thumbnails[0].bytes.as_slice())
        );
    }

    #[test]
    fn generates_distinct_images_with_a_progress_callback() {
        let temp = tempfile::tempdir().expect("tempdir");
        let paths: Vec<PathBuf> = (0..4)
            .map(|index| temp.path().join(format!("distinct-{index}.jpg")))
            .collect();
        for (index, path) in paths.iter().enumerate() {
            write_photo(path, 40 + index as u32 * 8, 30 + index as u32 * 6);
        }

        let service = Arc::new(ThumbnailService::with_progress(
            ThumbnailConfig {
                cache_dir: temp.path().join("thumbs"),
                freedesktop_cache_dir: None,
                workers: 4,
                memory_bytes: 8 * 1024 * 1024,
            },
            Some(Arc::new(|_pending| {})),
        ));

        let handles: Vec<_> = paths
            .iter()
            .cloned()
            .map(|path| {
                let service = Arc::clone(&service);
                thread::spawn(move || service.get(&path, 256))
            })
            .collect();

        for handle in handles {
            assert!(handle.join().expect("thread").is_ok());
        }
        assert_eq!(service.pending_count(), 0);
    }

    #[test]
    fn uses_a_valid_freedesktop_thumbnail_cache_entry() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("photo.jpg");
        write_photo(&path, 50, 40);

        let freedesktop_root = temp.path().join("thumbnails");
        let cached = freedesktop_cache_path(&freedesktop_root, &path);
        fs::create_dir_all(cached.parent().expect("parent")).expect("dir");
        RgbaImage::from_pixel(8, 8, Rgba([10, 20, 30, 255]))
            .save(&cached)
            .expect("freedesktop fixture");

        let service = ThumbnailService::new(ThumbnailConfig {
            cache_dir: temp.path().join("thumbs"),
            freedesktop_cache_dir: Some(freedesktop_root),
            workers: 1,
            memory_bytes: 1024 * 1024,
        });

        let thumbnail = service.get(&path, 256).expect("thumbnail");
        assert_eq!(thumbnail.mime, "image/png");
    }

    #[test]
    fn applies_exif_orientation_before_resizing() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("rotated.jpg");
        let image = image::RgbImage::from_fn(40, 40, |x, _| {
            if x < 20 {
                image::Rgb([255, 0, 0])
            } else {
                image::Rgb([0, 0, 255])
            }
        });
        image.save(&path).expect("jpeg");

        let mut metadata = Metadata::new();
        metadata.set_tag(ExifTag::Orientation(vec![6]));
        metadata.write_to_file(&path).expect("orientation");

        let service = test_service(&temp);
        let thumbnail = service.get(&path, 256).expect("thumbnail");
        let decoded = image::load_from_memory(&thumbnail.bytes).expect("decode");
        let (width, height) = (decoded.width(), decoded.height());
        let top = decoded.to_rgb8().get_pixel(width / 2, height / 4).0;
        let bottom = decoded.to_rgb8().get_pixel(width / 2, height * 3 / 4).0;
        // A 90° clockwise rotation puts the original left (red) half at the top.
        assert!(top[0] > top[2], "expected rotated red area at top");
        assert!(
            bottom[2] > bottom[0],
            "expected rotated blue area at bottom"
        );
    }

    #[test]
    fn never_upscales_a_small_image() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("tiny.jpg");
        write_photo(&path, 80, 20);

        let service = test_service(&temp);
        let thumbnail = service.get(&path, 256).expect("thumbnail");
        let decoded = image::load_from_memory(&thumbnail.bytes).expect("decode");
        assert_eq!((decoded.width(), decoded.height()), (80, 20));
    }

    #[test]
    fn encodes_and_decodes_protocol_paths() {
        let path = PathBuf::from("/home/user/Pictures/a b&c.jpg");
        let encoded = ThumbnailService::encode_path(&path);
        assert!(!encoded.contains('/'));
        assert_eq!(ThumbnailService::decode_path(&encoded).expect("path"), path);
        assert!(ThumbnailService::decode_path("relative").is_err());
    }
}
