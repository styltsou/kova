//! The service itself: a queue and a set of workers per lane, the shared state they work from,
//! and a job's life (queued, rendered, cached, reported).

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use video_frames::{FrameBackend, platform_backend};

use crate::error::{CoreError, ErrorCode};
use crate::meta::{MetadataCache, modified_at_ms};
use crate::model::VIDEO_ENABLED;
use crate::scan::canonicalize_file;
use crate::video_thumbs::{self, FailureKey, FailureMemory, VideoControl};

use super::cache::{
    MemoryCache, cache_key, cache_stem, extension_for_mime, path_key, read_disk_cache,
    read_freedesktop_cache, write_disk_cache,
};
use super::config::{THUMB_BUCKETS, Thumbnail, ThumbnailConfig};
use super::palettes::{PaletteFiller, filler_loop};
use super::queue::{Job, JobError, JobQueue, Lane, Next, StalePolicy, wait_for_job};
use super::render::{Rendered, encode_thumbnail, extension_kind, render_thumbnail};

type ProgressCallback = Arc<dyn Fn(usize) + Send + Sync>;

/// Most threads a color search uses to read palettes (a quarter of the cores, at most this).
const MAX_FILLER_THREADS: usize = 4;
/// With no thumbnail work for this long, freed memory is handed back to the system. Long enough
/// that scrolling, which empties the queues again and again, does not pay for it.
pub(super) const IDLE_RELEASE_AFTER: Duration =
    Duration::from_millis(if cfg!(test) { 200 } else { 2_000 });
pub(super) struct Inner {
    pub(super) config: ThumbnailConfig,
    pub(super) memory: MemoryCache,
    pub(super) photo: JobQueue,
    pub(super) video: JobQueue,
    pub(super) pending: Mutex<std::collections::HashMap<String, Arc<Job>>>,
    visible: Mutex<HashSet<String>>,
    pub(super) shutdown: AtomicBool,
    progress: Option<ProgressCallback>,
    stale: StalePolicy,
    /// Resolved on the first video job, at most once: starting the framework costs a few
    /// milliseconds that a folder without videos should never pay.
    pub(super) backend: OnceLock<Option<Arc<dyn FrameBackend>>>,
    /// One deadline per video job, retry included.
    video_deadline: Duration,
    failures: FailureMemory,
    /// Fills in the palette of every photo whose thumbnail is served. Unset: palettes are not
    /// stored.
    pub(super) filler: OnceLock<PaletteFiller>,
    /// One thread for browsing; a color search adds more while it has photos to read.
    filler_threads: Mutex<Vec<JoinHandle<()>>>,
    /// A job has finished since freed memory was last handed back.
    unreleased: AtomicBool,
    #[cfg(test)]
    pub(super) releases: std::sync::atomic::AtomicUsize,
}

/// Bounded worker pools, disk cache, memory LRU, and in-flight deduplication.
///
/// Photos and videos have a queue and a set of workers each (`Lane`), so a slow video never
/// holds a photo back. Everything else is shared.
pub struct ThumbnailService {
    pub(super) inner: Arc<Inner>,
    pub(super) workers: Vec<JoinHandle<()>>,
}

impl ThumbnailService {
    pub fn new(config: ThumbnailConfig) -> Self {
        Self::with_progress(config, None)
    }

    pub fn with_progress(config: ThumbnailConfig, progress: Option<ProgressCallback>) -> Self {
        Self::with_policy(config, progress, StalePolicy::default())
    }

    pub(crate) fn with_policy(
        config: ThumbnailConfig,
        progress: Option<ProgressCallback>,
        stale: StalePolicy,
    ) -> Self {
        Self::build(
            config,
            progress,
            stale,
            OnceLock::new(),
            video_thumbs::JOB_DEADLINE,
        )
    }

    /// A service whose video backend is `backend` (`None` means "no framework available") and
    /// whose video deadline is `deadline`, for tests.
    #[cfg(all(test, feature = "video"))]
    pub(crate) fn with_backend(
        config: ThumbnailConfig,
        stale: StalePolicy,
        backend: Option<Arc<dyn FrameBackend>>,
        deadline: Duration,
    ) -> Self {
        let slot = OnceLock::new();
        let _ = slot.set(backend);
        Self::build(config, None, stale, slot, deadline)
    }

    fn build(
        config: ThumbnailConfig,
        progress: Option<ProgressCallback>,
        stale: StalePolicy,
        backend: OnceLock<Option<Arc<dyn FrameBackend>>>,
        video_deadline: Duration,
    ) -> Self {
        let photo_workers = config.workers.max(1);
        // Without video support no video job is ever queued, so there is nothing to wait for.
        let video_workers = if VIDEO_ENABLED {
            config.video_workers.max(1)
        } else {
            0
        };
        let inner = Arc::new(Inner {
            memory: MemoryCache::new(config.memory_bytes),
            config,
            photo: JobQueue::new(false),
            video: JobQueue::new(true),
            pending: Mutex::new(std::collections::HashMap::new()),
            visible: Mutex::new(HashSet::new()),
            shutdown: AtomicBool::new(false),
            progress,
            stale,
            backend,
            video_deadline,
            failures: FailureMemory::new(video_thumbs::FAILURE_MEMORY_ENTRIES),
            filler: OnceLock::new(),
            filler_threads: Mutex::new(Vec::new()),
            unreleased: AtomicBool::new(false),
            #[cfg(test)]
            releases: Default::default(),
        });

        let spawn = |lane: Lane, name: &str| {
            let inner = Arc::clone(&inner);
            thread::Builder::new()
                .name(name.into())
                .spawn(move || worker_loop(inner, lane))
                .expect("thumbnail worker")
        };
        let workers = (0..photo_workers)
            .map(|_| spawn(Lane::Photo, "kova-thumb"))
            .chain((0..video_workers).map(|_| spawn(Lane::Video, "kova-video-thumb")))
            .collect();

        Self { inner, workers }
    }

    /// Prioritize mounted/visible paths. Each queue is scanned for these first.
    ///
    /// When a queue is long, queued jobs that are not visible and have waited too long are
    /// finished with `Cancelled` and removed. A photo job a worker has started is never
    /// touched; a started video job that is off screen and old is asked to stop (its `cancel`
    /// flag is set) and ends with `Cancelled` as soon as the decoder notices.
    pub fn set_visible(&self, paths: &[PathBuf]) {
        let keys: HashSet<String> = paths.iter().map(|path| path_key(path)).collect();
        match self.inner.visible.lock() {
            Ok(mut visible) => visible.clone_from(&keys),
            Err(_) => return,
        }
        self.inner.cancel_stale(&keys);
    }

    pub fn pending_count(&self) -> usize {
        self.inner.pending_count()
    }

    /// From now on, every photo whose thumbnail is served, from any cache or freshly made, gets
    /// its palette stored in `cache` if it has none: in the background, while no thumbnail is
    /// waiting (`thumbs::palettes`). Set once; later calls do nothing.
    pub fn store_palettes_in(&self, cache: Arc<MetadataCache>) {
        if self.inner.filler.set(PaletteFiller::new(cache)).is_err() {
            return;
        }
        self.start_fillers(1);
    }

    /// Make sure at least `count` filler threads run.
    fn start_fillers(&self, count: usize) {
        let Ok(mut threads) = self.inner.filler_threads.lock() else {
            return;
        };
        while threads.len() < count {
            let inner = Arc::clone(&self.inner);
            let Ok(thread) = thread::Builder::new()
                .name("kova-palettes".into())
                .spawn(move || filler_loop(inner))
            else {
                return;
            };
            threads.push(thread);
        }
    }

    /// Give these photos a palette in the background, before anything else the filler has to do,
    /// replacing the photos of an earlier call: the photos a color search is waiting for, as
    /// `(path, size, modified_at_ms)` of photos that have none. An empty list ends the earlier
    /// call's work. Does nothing before [`ThumbnailService::store_palettes_in`]. Like the
    /// filler's other work it waits while a thumbnail is, and runs at background priority;
    /// a search with many photos to read uses a few threads.
    pub fn fill_palettes(&self, photos: Vec<(PathBuf, u64, u64)>) {
        let Some(filler) = self.inner.filler.get() else {
            return;
        };
        let busy = !photos.is_empty();
        filler.set_scope(photos);
        if busy {
            let cores = thread::available_parallelism().map_or(2, |count| count.get());
            self.start_fillers((cores / 4).clamp(1, MAX_FILLER_THREADS));
        }
    }

    /// How many photos given to [`ThumbnailService::fill_palettes`] are still waiting to be read.
    pub fn palettes_waiting(&self) -> usize {
        self.inner
            .filler
            .get()
            .map_or(0, PaletteFiller::scope_remaining)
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
        if !kind.is_video()
            && let Some(filler) = self.inner.filler.get()
        {
            filler.note(&canonical, size, mtime);
        }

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

        // A video that failed before is not tried again until it changes or the app restarts.
        let (lane, failure_key) = if kind.is_video() {
            let failure_key = FailureKey::new(&canonical, size, mtime);
            if self.inner.failures.contains(&failure_key) {
                return Err(video_thumbs::unavailable("this video failed before"));
            }
            (Lane::Video, Some(failure_key))
        } else {
            (Lane::Photo, None)
        };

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
                        queued_at: Instant::now(),
                        failure_key,
                        control: Arc::new(VideoControl::default()),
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
            self.inner.queue(lane).push(Arc::clone(&job))?;
            self.inner.notify_progress();
        }

        wait_for_job(&job)
    }

    /// A file was moved from `from` to `to` with its date and size unchanged: its cached
    /// thumbnails, and its palette when palettes are stored, now answer for the new path too, so
    /// they are not made again. Best effort.
    pub fn carry_over(&self, from: &Path, to: &Path) {
        let Ok(metadata) = fs::metadata(to) else {
            return;
        };
        let (mtime, size) = (modified_at_ms(&metadata), metadata.len());
        if let Some(filler) = self.inner.filler.get() {
            let _ = filler.cache.carry_over_palette(from, to, size, mtime);
        }
        for bucket in THUMB_BUCKETS {
            if let Some(thumbnail) = self.inner.memory.get(&cache_key(from, bucket, mtime, size)) {
                self.inner
                    .memory
                    .put(cache_key(to, bucket, mtime, size), thumbnail);
            }
            let old = cache_stem(&self.inner.config, from, bucket, mtime, size);
            let new = cache_stem(&self.inner.config, to, bucket, mtime, size);
            for extension in ["jpg", "png"] {
                let (old, new) = (old.with_extension(extension), new.with_extension(extension));
                if old.is_file() && fs::hard_link(&old, &new).is_err() {
                    let _ = fs::copy(&old, &new);
                }
            }
        }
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
        self.inner.photo.wake_all();
        self.inner.video.wake_all();
        for worker in self.workers.drain(..) {
            let _ = worker.join();
        }
        if let Some(filler) = self.inner.filler.get() {
            filler.wake();
        }
        let filler_threads = self
            .inner
            .filler_threads
            .lock()
            .map(|mut threads| std::mem::take(&mut *threads))
            .unwrap_or_default();
        for thread in filler_threads {
            let _ = thread.join();
        }
    }
}
impl Inner {
    fn queue(&self, lane: Lane) -> &JobQueue {
        match lane {
            Lane::Photo => &self.photo,
            Lane::Video => &self.video,
        }
    }

    /// The platform's video backend, resolved on first use.
    fn backend(&self) -> Option<Arc<dyn FrameBackend>> {
        self.backend.get_or_init(platform_backend).clone()
    }

    fn notify_progress(&self) {
        let Some(progress) = &self.progress else {
            return;
        };
        progress(self.pending_count());
    }

    fn cancel_stale(&self, visible: &HashSet<String>) {
        let now = Instant::now();
        let mut changed = false;
        for lane in [Lane::Photo, Lane::Video] {
            let (queued, interrupted) = self.queue(lane).drop_stale(visible, &self.stale, now);
            for job in queued.iter().chain(&interrupted) {
                self.remove_pending(job);
            }
            // A queued job is finished here; an interrupted one is finished by its worker.
            for job in &queued {
                job.complete(Err(JobError {
                    code: ErrorCode::Cancelled,
                    message: CoreError::Cancelled.to_string(),
                }));
            }
            changed |= !queued.is_empty() || !interrupted.is_empty();
        }
        if changed {
            self.notify_progress();
        }
    }

    /// Forget `job`, unless a newer job has since taken its key.
    fn remove_pending(&self, job: &Arc<Job>) {
        if let Ok(mut pending) = self.pending.lock()
            && pending
                .get(&job.key)
                .is_some_and(|current| Arc::ptr_eq(current, job))
        {
            pending.remove(&job.key);
        }
    }

    pub(super) fn pending_count(&self) -> usize {
        self.pending
            .lock()
            .map(|pending| pending.len())
            .unwrap_or(0)
    }

    /// Once per burst of work, and only when neither queue has any left.
    fn release_memory_if_idle(&self) {
        if self.pending_count() == 0 && self.unreleased.swap(false, Ordering::SeqCst) {
            crate::memory::release_free_memory();
            #[cfg(test)]
            self.releases.fetch_add(1, Ordering::SeqCst);
        }
    }
}
pub(super) fn worker_loop(inner: Arc<Inner>, lane: Lane) {
    // Below the interface: opening a folder of new photos keeps every worker busy, and on a laptop
    // that left the web process waiting for a core while scrolling. Threads a worker starts (a
    // video decoder's) inherit this.
    crate::priority::lower_current_thread(crate::priority::THUMBNAIL_NICE);
    loop {
        let idle_after = inner
            .unreleased
            .load(Ordering::SeqCst)
            .then_some(IDLE_RELEASE_AFTER);
        let job = match inner
            .queue(lane)
            .next(&inner.shutdown, &inner.visible, idle_after)
        {
            Next::Job(job) => job,
            Next::Idle => {
                inner.release_memory_if_idle();
                continue;
            }
            Next::Shutdown => break,
        };
        let rendered = match lane {
            Lane::Photo => render_thumbnail(&job.path, job.bucket),
            Lane::Video => render_video_thumbnail(&inner, &job),
        };
        let outcome = rendered.map(|(thumbnail, mime, bytes)| {
            let cache_path = job.cache_stem.with_extension(extension_for_mime(mime));
            if let Err(error) = write_disk_cache(&cache_path, &bytes) {
                let _ = error;
            }
            thumbnail
        });

        match &outcome {
            Ok(thumbnail) => inner.memory.put(job.key.clone(), thumbnail.clone()),
            // A stale job says nothing about the file.
            Err(CoreError::Cancelled) => {}
            Err(_) => {
                if let Some(failure_key) = &job.failure_key {
                    inner.failures.remember(failure_key.clone());
                }
            }
        }

        inner.queue(lane).finished(&job);
        inner.remove_pending(&job);
        // After the removal: whoever has its answer must no longer see the job as pending. A new
        // request in between finds the thumbnail in the memory cache.
        job.complete(outcome.map_err(|error| JobError::from(&error)));
        inner.notify_progress();
        inner.unreleased.store(true, Ordering::SeqCst);
    }
}
/// A video's thumbnail: the OS's cached frame or a decoded keyframe, resized and encoded like
/// a photo's.
fn render_video_thumbnail(inner: &Inner, job: &Job) -> Result<Rendered, CoreError> {
    let backend = inner
        .backend()
        .ok_or_else(|| video_thumbs::unavailable("no video framework"))?;
    let kind = extension_kind(&job.path)?;
    let frame = video_thumbs::render_frame(
        &*backend,
        &job.path,
        kind,
        job.bucket,
        &job.control,
        inner.video_deadline,
    )?;
    encode_thumbnail(video_thumbs::frame_to_image(frame)?, job.bucket)
}
