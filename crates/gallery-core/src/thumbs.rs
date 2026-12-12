use std::collections::{HashSet, VecDeque};
use std::fs;
use std::io::Cursor;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use image::{DynamicImage, ImageFormat};
use lru::LruCache;
use md5::{Digest, Md5};
use percent_encoding::{AsciiSet, CONTROLS, utf8_percent_encode};
use video_frames::{FrameBackend, platform_backend};

use crate::error::{CoreError, ErrorCode};
use crate::meta::{MetadataCache, modified_at_ms, read_meta};
use crate::model::MediaKind;
use crate::scan::canonicalize_file;
use crate::video_thumbs::{self, FailureKey, FailureMemory, VideoControl};

mod palettes;
use palettes::{PaletteFiller, filler_loop};

/// Most threads a color search uses to read palettes (a quarter of the cores, at most this).
const MAX_FILLER_THREADS: usize = 4;

pub const THUMB_BUCKETS: [u32; 2] = [256, 512];
/// Encoded thumbnails kept in memory: a thousand or more at the larger size, many screens' worth.
/// Anything older comes back from the disk cache.
const MEMORY_TARGET_BYTES: usize = 48 * 1024 * 1024;
const DEFAULT_VIDEO_WORKERS: usize = 2;
/// With no thumbnail work for this long, freed memory is handed back to the system. Long enough
/// that scrolling, which empties the queues again and again, does not pay for it.
const IDLE_RELEASE_AFTER: Duration = Duration::from_millis(if cfg!(test) { 200 } else { 2_000 });
/// Version 2: thumbnails keep the aspect ratio (shorter side = bucket) instead of a square crop.
const CACHE_FORMAT_VERSION: u8 = 2;
/// `set_visible` only drops stale work when more than this many jobs are queued.
pub(crate) const STALE_QUEUE_THRESHOLD: usize = 64;
/// A queued job that is not visible is stale once it has waited longer than this.
pub(crate) const STALE_JOB_AGE: Duration = Duration::from_secs(1);

/// When `set_visible` cancels queued, off-screen jobs.
#[derive(Debug, Clone, Copy)]
pub(crate) struct StalePolicy {
    queue_threshold: usize,
    max_age: Duration,
}

impl Default for StalePolicy {
    fn default() -> Self {
        Self {
            queue_threshold: STALE_QUEUE_THRESHOLD,
            max_age: STALE_JOB_AGE,
        }
    }
}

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

fn default_thumbnail_cache_dir(cache_dir: Option<PathBuf>) -> PathBuf {
    cache_dir
        .map(|cache| cache.join("kova").join("thumbs"))
        .unwrap_or_else(|| PathBuf::from("/tmp/kova-thumbs"))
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
    queued_at: Instant,
    /// Set for video jobs: what to remember if the file cannot be decoded.
    failure_key: Option<FailureKey>,
    /// The cancel flag a started video job's decoder polls (unused by photo jobs).
    control: Arc<VideoControl>,
    result: Mutex<Option<Result<Thumbnail, JobError>>>,
    ready: Condvar,
}

impl Job {
    fn complete(&self, outcome: Result<Thumbnail, JobError>) {
        if let Ok(mut result) = self.result.lock() {
            *result = Some(outcome);
        }
        self.ready.notify_all();
    }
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
    photo: JobQueue,
    video: JobQueue,
    pending: Mutex<std::collections::HashMap<String, Arc<Job>>>,
    visible: Mutex<HashSet<String>>,
    shutdown: AtomicBool,
    progress: Option<ProgressCallback>,
    stale: StalePolicy,
    /// Resolved on the first video job, at most once: starting the framework costs a few
    /// milliseconds that a folder without videos should never pay.
    backend: OnceLock<Option<Arc<dyn FrameBackend>>>,
    /// One deadline per video job, retry included.
    video_deadline: Duration,
    failures: FailureMemory,
    /// Fills in the palette of every photo whose thumbnail is served. Unset: palettes are not
    /// stored.
    filler: OnceLock<PaletteFiller>,
    /// One thread for browsing; a color search adds more while it has photos to read.
    filler_threads: Mutex<Vec<JoinHandle<()>>>,
    /// A job has finished since freed memory was last handed back.
    unreleased: AtomicBool,
    #[cfg(test)]
    releases: std::sync::atomic::AtomicUsize,
}

/// Bounded worker pools, disk cache, memory LRU, and in-flight deduplication.
///
/// Photos and videos have a queue and a set of workers each (`Lane`), so a slow video never
/// holds a photo back. Everything else is shared.
pub struct ThumbnailService {
    inner: Arc<Inner>,
    workers: Vec<JoinHandle<()>>,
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
    #[cfg(test)]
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
        let video_workers = config.video_workers.max(1);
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
        if let Some(filler) = self.inner.filler.get() {
            filler.note(&canonical, size, mtime, kind.is_video());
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

/// Which pool of workers runs a job. A video job never takes a photo worker and a photo never
/// waits behind videos.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Lane {
    Photo,
    Video,
}

/// What a worker gets from its queue.
enum Next {
    Job(Arc<Job>),
    Idle,
    Shutdown,
}

/// A visible-first queue of jobs. Photos and videos each have one; the ordering and the stale
/// dropping are this code for both.
struct JobQueue {
    jobs: Mutex<VecDeque<Arc<Job>>>,
    ready: Condvar,
    /// Jobs a worker has started. Kept only for a queue whose started jobs can be interrupted
    /// (videos): photo decoding has no cancel point.
    running: Option<Mutex<Vec<Arc<Job>>>>,
}

impl JobQueue {
    fn new(interruptible: bool) -> Self {
        Self {
            jobs: Mutex::new(VecDeque::new()),
            ready: Condvar::new(),
            running: interruptible.then(|| Mutex::new(Vec::new())),
        }
    }

    fn push(&self, job: Arc<Job>) -> Result<(), CoreError> {
        let mut jobs = self
            .jobs
            .lock()
            .map_err(|_| CoreError::Internal("thumbnail queue lock poisoned".into()))?;
        jobs.push_back(job);
        drop(jobs);
        self.ready.notify_one();
        Ok(())
    }

    /// Wake every worker, for shutdown. Taking the lock first means a worker is either before
    /// its check (and sees the flag) or already waiting (and is woken).
    fn wake_all(&self) {
        let _jobs = self.jobs.lock();
        self.ready.notify_all();
    }

    /// Block until a job is queued and take the first visible one, else the oldest. With
    /// `idle_after`, give up with `Idle` when nothing arrives for that long.
    fn next(
        &self,
        shutdown: &AtomicBool,
        visible: &Mutex<HashSet<String>>,
        idle_after: Option<Duration>,
    ) -> Next {
        let Ok(jobs) = self.jobs.lock() else {
            return Next::Shutdown;
        };
        let nothing_to_do =
            |jobs: &mut VecDeque<Arc<Job>>| jobs.is_empty() && !shutdown.load(Ordering::SeqCst);
        let waited = match idle_after {
            Some(delay) => self
                .ready
                .wait_timeout_while(jobs, delay, nothing_to_do)
                .map(|(jobs, _)| jobs)
                .ok(),
            None => self.ready.wait_while(jobs, nothing_to_do).ok(),
        };
        let Some(mut jobs) = waited else {
            return Next::Shutdown;
        };
        if shutdown.load(Ordering::SeqCst) {
            return Next::Shutdown;
        }
        if jobs.is_empty() {
            return Next::Idle;
        }

        let visible = visible
            .lock()
            .map(|visible| visible.clone())
            .unwrap_or_default();
        let index = jobs
            .iter()
            .position(|job| visible.contains(&job.path_key))
            .unwrap_or(0);
        let Some(job) = jobs.remove(index) else {
            return Next::Idle;
        };
        if let Some(running) = &self.running
            && let Ok(mut running) = running.lock()
        {
            running.push(Arc::clone(&job));
        }
        Next::Job(job)
    }

    fn finished(&self, job: &Arc<Job>) {
        if let Some(running) = &self.running
            && let Ok(mut running) = running.lock()
        {
            running.retain(|other| !Arc::ptr_eq(other, job));
        }
    }

    /// When more than `policy.queue_threshold` jobs are queued, remove the queued jobs that are
    /// off screen and old (returned, for the caller to finish) and ask the started ones that
    /// are off screen and old to stop (also returned).
    fn drop_stale(
        &self,
        visible: &HashSet<String>,
        policy: &StalePolicy,
        now: Instant,
    ) -> (Vec<Arc<Job>>, Vec<Arc<Job>>) {
        let is_stale = |job: &Arc<Job>| {
            !visible.contains(&job.path_key) && now.duration_since(job.queued_at) > policy.max_age
        };

        let queued: Vec<Arc<Job>> = {
            let Ok(mut jobs) = self.jobs.lock() else {
                return (Vec::new(), Vec::new());
            };
            if jobs.len() <= policy.queue_threshold {
                return (Vec::new(), Vec::new());
            }
            let (stale, keep): (VecDeque<_>, VecDeque<_>) = jobs.drain(..).partition(is_stale);
            *jobs = keep;
            stale.into_iter().collect()
        };

        let interrupted: Vec<Arc<Job>> = self
            .running
            .as_ref()
            .and_then(|running| running.lock().ok())
            .map(|running| {
                running
                    .iter()
                    .filter(|job| is_stale(job))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        for job in &interrupted {
            job.control.interrupt();
        }
        (queued, interrupted)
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

    fn pending_count(&self) -> usize {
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

fn worker_loop(inner: Arc<Inner>, lane: Lane) {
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

/// An encoded thumbnail, its MIME type, and the bytes to write to the disk cache.
type Rendered = (Thumbnail, &'static str, Vec<u8>);

fn render_thumbnail(path: &Path, bucket: u32) -> Result<Rendered, CoreError> {
    encode_thumbnail(photo_thumbnail_image(path, bucket)?, bucket)
}

/// A photo's encoded thumbnail, rendered exactly as a worker renders it, without touching any
/// cache. Palettes computed in the background start from these bytes.
pub(crate) fn render_photo_thumbnail(path: &Path, bucket: u32) -> Result<Vec<u8>, CoreError> {
    render_thumbnail(path, bucket).map(|(_, _, bytes)| bytes)
}

/// A photo's thumbnail pixels before encoding: decoded, upright, and scaled so the shorter side
/// is `bucket`. Color palettes are computed from exactly these pixels.
pub fn photo_thumbnail_image(path: &Path, bucket: u32) -> Result<DynamicImage, CoreError> {
    let meta = read_meta(path)?;
    let kind = extension_kind(path)?;
    // Both sides at least `bucket` before orientation, so the shorter side covers it after.
    let image = crate::fastdecode::decode_at_least(path, kind, bucket, bucket, false)?;

    Ok(crate::fastdecode::fill_shorter_side(
        apply_orientation(image, meta.orientation),
        bucket,
    ))
}

/// Resize an upright image to the bucket and encode it: PNG when it has alpha, JPEG otherwise.
/// Photos and video frames both end here.
fn encode_thumbnail(image: DynamicImage, bucket: u32) -> Result<Rendered, CoreError> {
    // Keep the aspect ratio: the grid crops to a square with CSS, and the viewer can show the
    // same thumbnail whole as an instant placeholder.
    let resized = crate::fastdecode::fill_shorter_side(image, bucket);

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

fn extension_kind(path: &Path) -> Result<MediaKind, CoreError> {
    let extension = path
        .extension()
        .map(|extension| extension.to_string_lossy())
        .unwrap_or_default();
    MediaKind::from_extension(&extension)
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

    #[test]
    fn default_thumbnail_cache_path_uses_kova_including_fallback() {
        let root = PathBuf::from("/cache-root");
        assert_eq!(
            default_thumbnail_cache_dir(Some(root.clone())),
            root.join("kova/thumbs")
        );
        assert_eq!(
            default_thumbnail_cache_dir(None),
            PathBuf::from("/tmp/kova-thumbs")
        );
    }

    fn test_service(temp: &tempfile::TempDir) -> ThumbnailService {
        ThumbnailService::new(ThumbnailConfig {
            cache_dir: temp.path().join("thumbs"),
            freedesktop_cache_dir: None,
            workers: 2,
            video_workers: 1,
            memory_bytes: 8 * 1024 * 1024,
        })
    }

    /// Nice values of this process's thumbnail worker threads, read from `/proc`.
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    fn worker_nice_values() -> Vec<i32> {
        let mut values = Vec::new();
        for task in std::fs::read_dir("/proc/self/task")
            .expect("tasks")
            .flatten()
        {
            let Ok(stat) = std::fs::read_to_string(task.path().join("stat")) else {
                continue;
            };
            // `pid (name) state ...`: the name may hold spaces, so split after its last `)`.
            let Some((head, rest)) = stat.rsplit_once(')') else {
                continue;
            };
            let name = head.split_once('(').map_or("", |(_, name)| name);
            // Thread names are cut to 15 bytes: "kova-thumb", "kova-video-thum".
            if name != "kova-thumb" && name != "kova-video-thum" {
                continue;
            }
            // After the name: state is field 3, nice is field 19.
            if let Some(nice) = rest.split_whitespace().nth(16).and_then(|v| v.parse().ok()) {
                values.push(nice);
            }
        }
        values
    }

    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    #[test]
    fn workers_run_below_the_interface() {
        let temp = tempfile::tempdir().expect("tempdir");
        let _service = test_service(&temp);
        // Each worker lowers itself as it starts.
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let values = worker_nice_values();
            if values.len() >= 3
                && values
                    .iter()
                    .all(|nice| *nice >= crate::priority::THUMBNAIL_NICE)
            {
                break;
            }
            assert!(std::time::Instant::now() < deadline, "{values:?}");
            thread::sleep(Duration::from_millis(10));
        }
    }

    pub(super) fn write_photo(path: &Path, width: u32, height: u32) {
        image::RgbImage::from_fn(width, height, |x, y| {
            image::Rgb([(x % 255) as u8, (y % 255) as u8, 120])
        })
        .save(path)
        .expect("photo fixture");
    }

    #[test]
    fn a_moved_file_keeps_its_cached_thumbnails() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("a.jpg");
        write_photo(&path, 600, 400);
        let service = test_service(&temp);
        let before = service.get(&path, 256).expect("thumbnail");

        let moved = temp.path().join("b.jpg");
        fs::rename(&path, &moved).expect("move");
        service.carry_over(&path, &moved);

        let metadata = fs::metadata(&moved).expect("meta");
        let (mtime, size) = (modified_at_ms(&metadata), metadata.len());
        let config = &service.inner.config;
        assert!(
            cache_stem(config, &moved, 256, mtime, size)
                .with_extension("jpg")
                .is_file()
        );
        assert!(read_disk_cache(config, &moved, 256, mtime, size).is_some());
        assert_eq!(
            service.get(&moved, 256).expect("carried").bytes,
            before.bytes
        );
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
                video_workers: 1,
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
            video_workers: 1,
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

    /// Inject a queued job directly, as if `get` had queued it `age` ago.
    fn queue_job(service: &ThumbnailService, name: &str, age: Duration) -> Arc<Job> {
        let path = PathBuf::from(format!("/nonexistent/{name}.jpg"));
        let job = Arc::new(Job {
            key: name.to_string(),
            path_key: path_key(&path),
            path,
            bucket: 256,
            cache_stem: PathBuf::from("/nonexistent/stem"),
            queued_at: Instant::now().checked_sub(age).unwrap_or_else(Instant::now),
            failure_key: None,
            control: Arc::new(VideoControl::default()),
            result: Mutex::new(None),
            ready: Condvar::new(),
        });
        service
            .inner
            .pending
            .lock()
            .expect("pending")
            .insert(name.to_string(), Arc::clone(&job));
        service
            .inner
            .photo
            .jobs
            .lock()
            .expect("queue")
            .push_back(Arc::clone(&job));
        job
    }

    fn stale_service(temp: &tempfile::TempDir, threshold: usize) -> ThumbnailService {
        // A worker-less pool, so injected jobs stay queued.
        let mut service = ThumbnailService::with_policy(
            ThumbnailConfig {
                cache_dir: temp.path().join("thumbs"),
                freedesktop_cache_dir: None,
                workers: 1,
                video_workers: 1,
                memory_bytes: 1024 * 1024,
            },
            None,
            StalePolicy {
                queue_threshold: threshold,
                max_age: Duration::from_millis(500),
            },
        );
        // Stop the workers so injected jobs stay queued. Both queues are woken: all workers are
        // joined, and a video worker already waiting would otherwise never return.
        service.inner.shutdown.store(true, Ordering::SeqCst);
        service.inner.photo.wake_all();
        service.inner.video.wake_all();
        for worker in service.workers.drain(..) {
            let _ = worker.join();
        }
        service.inner.shutdown.store(false, Ordering::SeqCst);
        service
    }

    #[test]
    fn set_visible_cancels_old_invisible_jobs_when_the_queue_is_long() {
        let temp = tempfile::tempdir().expect("tempdir");
        let service = stale_service(&temp, 3);
        let old = Duration::from_secs(5);
        let stale = queue_job(&service, "stale", old);
        let visible = queue_job(&service, "visible", old);
        let young_a = queue_job(&service, "young-a", Duration::ZERO);
        let young_b = queue_job(&service, "young-b", Duration::ZERO);

        service.set_visible(&[PathBuf::from("/nonexistent/visible.jpg")]);

        let result = stale.result.lock().expect("lock");
        assert!(matches!(
            result.as_ref(),
            Some(Err(error)) if error.code == ErrorCode::Cancelled
        ));
        drop(result);
        // A waiter on the cancelled job gets `Cancelled`.
        let error = wait_for_job(&stale).expect_err("cancelled");
        assert_eq!(error.code(), ErrorCode::Cancelled);

        for job in [&visible, &young_a, &young_b] {
            assert!(job.result.lock().expect("lock").is_none());
        }
        assert_eq!(service.inner.photo.jobs.lock().expect("queue").len(), 3);
        let pending = service.inner.pending.lock().expect("pending");
        assert!(!pending.contains_key("stale"));
        assert!(pending.contains_key("visible"));
    }

    #[test]
    fn set_visible_keeps_everything_when_the_queue_is_short() {
        let temp = tempfile::tempdir().expect("tempdir");
        let service = stale_service(&temp, 10);
        let job = queue_job(&service, "old", Duration::from_secs(5));
        service.set_visible(&[]);
        assert!(job.result.lock().expect("lock").is_none());
        assert_eq!(service.inner.photo.jobs.lock().expect("queue").len(), 1);
    }

    #[test]
    fn a_cancelled_thumbnail_is_generated_when_requested_again() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("again.jpg");
        write_photo(&path, 64, 48);
        let canonical = canonicalize_file(&path).expect("canonical");

        let mut service = stale_service(&temp, 0);
        let metadata = fs::metadata(&canonical).expect("metadata");
        let key = cache_key(&canonical, 256, modified_at_ms(&metadata), metadata.len());
        let job = queue_job(&service, &key, Duration::from_secs(5));
        service.set_visible(&[]);
        let error = wait_for_job(&job).expect_err("cancelled");
        assert_eq!(error.code(), ErrorCode::Cancelled);

        // Start a worker again; the same request now generates normally.
        let inner = Arc::clone(&service.inner);
        service
            .workers
            .push(thread::spawn(move || worker_loop(inner, Lane::Photo)));
        service.inner.shutdown.store(false, Ordering::SeqCst);
        let thumbnail = service.get(&path, 256).expect("generated normally");
        assert_eq!(thumbnail.mime, "image/jpeg");
    }

    #[test]
    fn freed_memory_is_handed_back_once_after_the_work_stops() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("quiet.jpg");
        write_photo(&path, 64, 48);
        let service = test_service(&temp);
        let releases = || service.inner.releases.load(Ordering::SeqCst);

        thread::sleep(IDLE_RELEASE_AFTER * 2);
        assert_eq!(releases(), 0, "nothing was done, so nothing to hand back");

        service.get(&path, 256).expect("thumbnail");
        let waiting_since = Instant::now();
        while releases() == 0 {
            assert!(
                waiting_since.elapsed() < Duration::from_secs(10),
                "never released"
            );
            thread::sleep(Duration::from_millis(20));
        }
        thread::sleep(IDLE_RELEASE_AFTER * 3);
        assert_eq!(releases(), 1);

        // A cached answer is not work.
        service.get(&path, 256).expect("cached thumbnail");
        thread::sleep(IDLE_RELEASE_AFTER * 2);
        assert_eq!(releases(), 1);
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

/// Video thumbnails through the service: a fake backend for the queueing behaviour, and on
/// Linux the real GStreamer backend with the committed synthetic clips.
#[cfg(test)]
mod video_tests {
    use super::tests::write_photo;
    use super::*;
    use crate::video::read_video_info;
    use crate::video_thumbs::fake::{FakeBackend, solid};
    use image::{Rgba, RgbaImage};
    use std::sync::mpsc;
    use video_frames::{Frame, FrameError, FrameRequest, pick_time_ms};

    /// Long enough for anything that should happen, short enough that a hang fails a test.
    const PATIENCE: Duration = Duration::from_secs(10);

    fn video_config(temp: &tempfile::TempDir, video_workers: usize) -> ThumbnailConfig {
        ThumbnailConfig {
            cache_dir: temp.path().join("thumbs"),
            freedesktop_cache_dir: None,
            workers: 2,
            video_workers,
            memory_bytes: 8 * 1024 * 1024,
        }
    }

    fn service_with(
        temp: &tempfile::TempDir,
        video_workers: usize,
        backend: Option<Arc<dyn FrameBackend>>,
    ) -> ThumbnailService {
        ThumbnailService::with_backend(
            video_config(temp, video_workers),
            StalePolicy::default(),
            backend,
            video_thumbs::JOB_DEADLINE,
        )
    }

    /// A file with a video extension whose header cannot be read (so its duration is unknown).
    fn dummy_video(temp: &tempfile::TempDir, name: &str) -> PathBuf {
        let path = temp.path().join(name);
        fs::write(&path, format!("not a real video: {name}")).expect("video fixture");
        path.canonicalize().expect("canonical")
    }

    fn wait_until(what: &str, condition: impl Fn() -> bool) {
        let started = Instant::now();
        while !condition() {
            assert!(started.elapsed() < PATIENCE, "timed out waiting for {what}");
            thread::sleep(Duration::from_millis(2));
        }
    }

    /// Blocks decodes until opened; gives up after `PATIENCE` so a failing test cannot hang.
    struct Gate {
        open: Mutex<bool>,
        changed: Condvar,
    }

    impl Gate {
        fn closed() -> Arc<Self> {
            Arc::new(Self {
                open: Mutex::new(false),
                changed: Condvar::new(),
            })
        }

        fn wait(&self) {
            let started = Instant::now();
            let mut open = self.open.lock().expect("gate");
            while !*open && started.elapsed() < PATIENCE {
                open = self
                    .changed
                    .wait_timeout(open, Duration::from_millis(50))
                    .expect("gate")
                    .0;
            }
        }

        fn open(&self) {
            *self.open.lock().expect("gate") = true;
            self.changed.notify_all();
        }
    }

    /// Blocks until `cancel` is set, then reports `Cancelled`, like a real backend would.
    fn block_until_cancelled(cancel: &AtomicBool) -> Result<Frame, FrameError> {
        let started = Instant::now();
        while !cancel.load(Ordering::SeqCst) && started.elapsed() < PATIENCE {
            thread::sleep(Duration::from_millis(2));
        }
        Err(FrameError::Cancelled)
    }

    fn dimensions(thumbnail: &Thumbnail) -> (u32, u32) {
        let image = image::load_from_memory(&thumbnail.bytes).expect("decode thumbnail");
        (image.width(), image.height())
    }

    #[test]
    fn a_video_frame_is_encoded_as_a_jpeg_and_a_second_visit_never_decodes() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = dummy_video(&temp, "clip.mp4");

        let backend = FakeBackend::new(|_, _, _| Ok(solid(256, 144, 120)));
        let service = service_with(&temp, 2, Some(backend.clone()));
        let first = service.get(&path, 256).expect("thumbnail");
        assert_eq!(first.mime, "image/jpeg");
        assert_eq!(dimensions(&first), (256, 144));
        assert_eq!(backend.decode_count(), 1);
        // The memory cache.
        service.get(&path, 256).expect("memory hit");
        assert_eq!(backend.decode_count(), 1);
        drop(service);

        // A new run: the disk cache answers, and the backend is not even consulted.
        let backend = FakeBackend::new(|_, _, _| Err(FrameError::Unsupported));
        let service = service_with(&temp, 2, Some(backend.clone()));
        let second = service.get(&path, 256).expect("disk hit");
        assert_eq!(second.bytes.as_slice(), first.bytes.as_slice());
        assert_eq!(backend.decode_count(), 0);
        assert_eq!(backend.cached_calls(), 0);
    }

    #[test]
    fn a_video_frame_is_resized_to_the_bucket_like_a_photo_and_never_upscaled() {
        let temp = tempfile::tempdir().expect("tempdir");
        let large = dummy_video(&temp, "large.mp4");
        let small = dummy_video(&temp, "small.mp4");

        // A backend that ignored `max_edge` is still brought down to the bucket's short side.
        let backend = FakeBackend::new(|path, _, _| {
            Ok(if path.ends_with("large.mp4") {
                solid(1024, 576, 120)
            } else {
                solid(64, 36, 120)
            })
        });
        let service = service_with(&temp, 2, Some(backend));
        assert_eq!(
            dimensions(&service.get(&large, 256).expect("large")),
            (455, 256)
        );
        assert_eq!(
            dimensions(&service.get(&small, 256).expect("small")),
            (64, 36)
        );
    }

    #[test]
    fn the_os_cached_frame_is_used_before_any_decode() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = dummy_video(&temp, "clip.mp4");
        let backend = FakeBackend::with_cached(solid(200, 100, 90));
        let service = service_with(&temp, 2, Some(backend.clone()));
        let thumbnail = service.get(&path, 256).expect("thumbnail");
        assert_eq!(dimensions(&thumbnail), (200, 100));
        assert_eq!(backend.cached_calls(), 1);
        assert_eq!(backend.decode_count(), 0);
    }

    #[test]
    fn a_video_with_a_freedesktop_thumbnail_uses_it() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = dummy_video(&temp, "clip.mp4");
        let root = temp.path().join("thumbnails");
        let cached = freedesktop_cache_path(&root, &path);
        fs::create_dir_all(cached.parent().expect("parent")).expect("dir");
        RgbaImage::from_pixel(8, 8, Rgba([10, 20, 30, 255]))
            .save(&cached)
            .expect("freedesktop fixture");

        let backend = FakeBackend::new(|_, _, _| Err(FrameError::Unsupported));
        let service = ThumbnailService::with_backend(
            ThumbnailConfig {
                freedesktop_cache_dir: Some(root),
                ..video_config(&temp, 1)
            },
            StalePolicy::default(),
            Some(backend.clone()),
            video_thumbs::JOB_DEADLINE,
        );
        assert_eq!(
            service.get(&path, 256).expect("thumbnail").mime,
            "image/png"
        );
        assert_eq!(backend.decode_count(), 0);
    }

    #[test]
    fn no_backend_and_unsupported_are_unsupported_format() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = dummy_video(&temp, "clip.mp4");

        let service = service_with(&temp, 1, None);
        let error = service.get(&path, 256).expect_err("no framework");
        assert_eq!(error.code(), ErrorCode::UnsupportedFormat);

        let backend = FakeBackend::new(|_, _, _| Err(FrameError::Unsupported));
        let service = service_with(&temp, 1, Some(backend));
        let error = service.get(&path, 256).expect_err("unsupported");
        assert_eq!(error.code(), ErrorCode::UnsupportedFormat);

        let backend = FakeBackend::new(|_, _, _| Err(FrameError::Decode("boom".into())));
        let service = service_with(&temp, 1, Some(backend));
        let error = service.get(&path, 256).expect_err("decode error");
        assert_eq!(error.code(), ErrorCode::UnsupportedFormat);
    }

    #[test]
    fn the_platform_backend_is_not_resolved_until_a_video_is_requested() {
        let temp = tempfile::tempdir().expect("tempdir");
        let photo = temp.path().join("photo.jpg");
        write_photo(&photo, 64, 48);

        let service = ThumbnailService::new(video_config(&temp, 1));
        service.get(&photo, 256).expect("photo thumbnail");
        assert!(service.inner.backend.get().is_none());

        let video = dummy_video(&temp, "clip.mp4");
        let _ = service.get(&video, 256);
        assert!(service.inner.backend.get().is_some());
    }

    #[test]
    fn a_failed_video_is_not_retried_until_it_changes() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = dummy_video(&temp, "broken.mp4");
        let backend = FakeBackend::new(|_, _, _| Err(FrameError::Decode("no moov".into())));
        let service = service_with(&temp, 1, Some(backend.clone()));

        for _ in 0..3 {
            let error = service.get(&path, 256).expect_err("broken");
            assert_eq!(error.code(), ErrorCode::UnsupportedFormat);
        }
        assert_eq!(backend.decode_count(), 1);
        // The other bucket is the same file, so it is not tried either.
        service.get(&path, 512).expect_err("still broken");
        assert_eq!(backend.decode_count(), 1);

        // A new modified time is a new file as far as the memory is concerned.
        let file = fs::File::options().write(true).open(&path).expect("open");
        file.set_modified(std::time::SystemTime::now() + Duration::from_secs(120))
            .expect("touch");
        drop(file);
        service.get(&path, 256).expect_err("broken again");
        assert_eq!(backend.decode_count(), 2);

        // So is a new size.
        fs::write(&path, "a longer, different file than before").expect("rewrite");
        service.get(&path, 256).expect_err("broken yet again");
        assert_eq!(backend.decode_count(), 3);
    }

    #[test]
    fn a_black_first_frame_is_retried_at_twice_the_time_and_the_second_is_kept() {
        let temp = tempfile::tempdir().expect("tempdir");
        let fixtures = temp.path().join("clips");
        fs::create_dir(&fixtures).expect("dir");
        let path = fixtures.join("h264.mp4");
        fs::copy(fixture("h264.mp4"), &path).expect("copy fixture");

        let info = read_video_info(&path, MediaKind::Mp4).expect("header");
        let first_at = pick_time_ms(info.duration_ms);
        assert!(first_at > 0, "the fixture must have a known duration");

        // Black first, a different (still black) second: the second is the thumbnail.
        let backend = FakeBackend::new(move |_, request, _| {
            Ok(if request.at_ms == first_at {
                solid(64, 36, 3)
            } else {
                solid(48, 27, 0)
            })
        });
        let service = service_with(&temp, 1, Some(backend.clone()));
        let thumbnail = service.get(&path, 256).expect("thumbnail");
        assert_eq!(dimensions(&thumbnail), (48, 27));
        let times: Vec<u64> = backend.decodes().iter().map(|(_, at)| *at).collect();
        assert_eq!(times, [first_at, first_at * 2]);
    }

    #[test]
    fn a_failed_retry_keeps_the_first_frame() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = dummy_video(&temp, "fade.mp4");
        let backend = FakeBackend::new(|_, request, _| {
            if request.at_ms == 0 {
                Ok(solid(64, 36, 0))
            } else {
                Err(FrameError::Decode("seek".into()))
            }
        });
        let service = service_with(&temp, 1, Some(backend.clone()));
        let thumbnail = service.get(&path, 256).expect("thumbnail");
        assert_eq!(dimensions(&thumbnail), (64, 36));
        let times: Vec<u64> = backend.decodes().iter().map(|(_, at)| *at).collect();
        assert_eq!(times, [0, 1_000]);
    }

    #[test]
    fn a_job_that_outlives_its_deadline_ends_unsupported_and_is_remembered() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = dummy_video(&temp, "stuck.mp4");
        let backend = FakeBackend::new(|_, _, cancel| block_until_cancelled(cancel));
        let service = ThumbnailService::with_backend(
            video_config(&temp, 1),
            StalePolicy::default(),
            Some(backend.clone()),
            Duration::from_millis(150),
        );

        let started = Instant::now();
        let error = service.get(&path, 256).expect_err("timed out");
        assert_eq!(error.code(), ErrorCode::UnsupportedFormat);
        assert!(started.elapsed() < Duration::from_secs(3));

        // The worker is free again, and the file is not tried a second time.
        let started = Instant::now();
        service.get(&path, 256).expect_err("remembered");
        assert!(started.elapsed() < Duration::from_millis(100));
        assert_eq!(backend.decode_count(), 1);
    }

    #[test]
    fn visible_videos_are_decoded_before_the_rest_of_the_queue() {
        let temp = tempfile::tempdir().expect("tempdir");
        let gate = Gate::closed();
        let backend = {
            let gate = Arc::clone(&gate);
            FakeBackend::new(move |_, _, _| {
                gate.wait();
                Ok(solid(32, 18, 120))
            })
        };
        let service = Arc::new(service_with(&temp, 1, Some(backend.clone())));

        let first = dummy_video(&temp, "first.mp4");
        let others: Vec<PathBuf> = (0..4)
            .map(|index| dummy_video(&temp, &format!("other-{index}.mp4")))
            .collect();
        let visible = dummy_video(&temp, "visible.mp4");

        let mut handles = Vec::new();
        let request = |path: PathBuf| {
            let service = Arc::clone(&service);
            thread::spawn(move || service.get(&path, 256))
        };
        // The only worker takes `first` and waits at the gate; the rest queue behind it.
        handles.push(request(first));
        wait_until("the first decode", || backend.decode_count() == 1);
        for path in others {
            handles.push(request(path));
        }
        handles.push(request(visible.clone()));
        wait_until("six pending jobs", || service.pending_count() == 6);

        service.set_visible(std::slice::from_ref(&visible));
        gate.open();
        for handle in handles {
            handle.join().expect("thread").expect("thumbnail");
        }

        let order: Vec<String> = backend
            .decodes()
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        assert_eq!(order.len(), 6);
        assert_eq!(order[0], "first.mp4");
        assert_eq!(order[1], "visible.mp4", "{order:?}");
    }

    #[test]
    fn a_photo_behind_fifty_slow_videos_gets_a_worker_at_once() {
        let temp = tempfile::tempdir().expect("tempdir");
        let gate = Gate::closed();
        let backend = {
            let gate = Arc::clone(&gate);
            FakeBackend::new(move |_, _, _| {
                gate.wait();
                Ok(solid(32, 18, 120))
            })
        };
        let service = Arc::new(service_with(&temp, 2, Some(backend.clone())));

        let videos: Vec<PathBuf> = (0..50)
            .map(|index| dummy_video(&temp, &format!("slow-{index}.mp4")))
            .collect();
        let handles: Vec<_> = videos
            .into_iter()
            .map(|path| {
                let service = Arc::clone(&service);
                thread::spawn(move || service.get(&path, 256))
            })
            .collect();
        // Both video workers are stuck at the gate and 48 more videos wait behind them.
        wait_until("both video workers busy", || backend.decode_count() == 2);
        wait_until("fifty pending videos", || service.pending_count() == 50);

        let photo = temp.path().join("photo.jpg");
        write_photo(&photo, 64, 48);
        let (sender, receiver) = mpsc::channel();
        {
            let service = Arc::clone(&service);
            thread::spawn(move || {
                let _ = sender.send(service.get(&photo, 256));
            });
        }
        let photo_result = receiver.recv_timeout(Duration::from_secs(5));
        // Let the videos finish whatever the photo did, so nothing waits on the gate.
        gate.open();
        photo_result
            .expect("the photo was not blocked by the videos")
            .expect("photo thumbnail");
        assert!(backend.decode_count() >= 2);

        for handle in handles {
            handle.join().expect("thread").expect("video thumbnail");
        }
    }

    #[test]
    fn set_visible_interrupts_an_old_off_screen_decode_and_drops_the_queued_videos() {
        let temp = tempfile::tempdir().expect("tempdir");
        let running = dummy_video(&temp, "running.mp4");
        let queued = dummy_video(&temp, "queued.mp4");

        let stuck = Arc::new(AtomicBool::new(true));
        let backend = {
            let stuck = Arc::clone(&stuck);
            FakeBackend::new(move |_, _, cancel| {
                if stuck.load(Ordering::SeqCst) {
                    block_until_cancelled(cancel)
                } else {
                    Ok(solid(32, 18, 120))
                }
            })
        };
        let service = Arc::new(ThumbnailService::with_backend(
            video_config(&temp, 1),
            StalePolicy {
                queue_threshold: 0,
                max_age: Duration::from_millis(20),
            },
            Some(backend.clone()),
            video_thumbs::JOB_DEADLINE,
        ));

        let request = |path: &Path| {
            let service = Arc::clone(&service);
            let path = path.to_path_buf();
            thread::spawn(move || service.get(&path, 256))
        };
        let running_request = request(&running);
        wait_until("the decode to start", || backend.decode_count() == 1);
        let queued_request = request(&queued);
        wait_until("both pending", || service.pending_count() == 2);
        thread::sleep(Duration::from_millis(60));

        service.set_visible(&[]);

        let started = Instant::now();
        let error = running_request
            .join()
            .expect("thread")
            .expect_err("stopped");
        assert_eq!(error.code(), ErrorCode::Cancelled);
        assert!(started.elapsed() < Duration::from_secs(3));
        let error = queued_request.join().expect("thread").expect_err("dropped");
        assert_eq!(error.code(), ErrorCode::Cancelled);
        wait_until("nothing pending", || service.pending_count() == 0);

        // Neither is remembered as broken: asked for again, they are decoded normally.
        stuck.store(false, Ordering::SeqCst);
        service.get(&running, 256).expect("decoded now");
        service.get(&queued, 256).expect("decoded now");
    }

    #[cfg(target_os = "linux")]
    mod gstreamer {
        use super::*;
        use std::sync::atomic::AtomicUsize;

        /// The real backend, counting how often it is asked to decode.
        struct Counting {
            inner: Arc<dyn FrameBackend>,
            decodes: AtomicUsize,
        }

        impl FrameBackend for Counting {
            fn cached(&self, path: &Path, max_edge: u32) -> Option<Frame> {
                self.inner.cached(path, max_edge)
            }

            fn decode(
                &self,
                path: &Path,
                request: &FrameRequest,
                cancel: &AtomicBool,
            ) -> Result<Frame, FrameError> {
                self.decodes.fetch_add(1, Ordering::SeqCst);
                self.inner.decode(path, request, cancel)
            }
        }

        fn counting() -> Arc<Counting> {
            Arc::new(Counting {
                inner: video_frames::platform_backend()
                    .expect("GStreamer should start on a machine that can run these tests"),
                decodes: AtomicUsize::new(0),
            })
        }

        /// The fixture clips, copied so nothing is ever written next to the committed files.
        fn copied_fixtures(temp: &tempfile::TempDir) -> Vec<(String, PathBuf)> {
            let folder = temp.path().join("clips");
            fs::create_dir(&folder).expect("dir");
            let names = [
                "h264.mp4",
                "h264-moov-last.mp4",
                "h264-rotated90.mp4",
                "hevc.mov",
                "vp9.webm",
                "h264.mkv",
                "truncated.mp4",
            ];
            names
                .iter()
                .map(|name| {
                    let path = folder.join(name);
                    fs::copy(fixture(name), &path).expect("copy fixture");
                    ((*name).to_string(), path.canonicalize().expect("canonical"))
                })
                .collect()
        }

        #[test]
        fn every_fixture_gets_an_upright_thumbnail_and_a_second_visit_reads_the_cache() {
            let temp = tempfile::tempdir().expect("tempdir");
            let clips = copied_fixtures(&temp);

            let backend = counting();
            let service = service_with(&temp, 2, Some(backend.clone()));
            let mut good = 0;
            for (name, path) in &clips {
                if name == "truncated.mp4" {
                    let error = service.get(path, 256).expect_err("no index, no frame");
                    assert_eq!(error.code(), ErrorCode::UnsupportedFormat, "{name}");
                    continue;
                }
                let thumbnail = service
                    .get(path, 256)
                    .unwrap_or_else(|error| panic!("{name}: {error}"));
                assert_eq!(thumbnail.mime, "image/jpeg", "{name}");
                // The clips are smaller than the bucket, so they keep their size (never
                // upscaled). The one stored landscape with a rotation comes out portrait.
                let expected = match name.as_str() {
                    "h264-rotated90.mp4" => (180, 320),
                    "hevc.mov" => (256, 144),
                    _ => (320, 180),
                };
                assert_eq!(dimensions(&thumbnail), expected, "{name}");
                good += 1;
            }
            assert_eq!(good, 6);
            let decodes_after_first_pass = backend.decodes.load(Ordering::SeqCst);
            assert!(decodes_after_first_pass >= 7);

            // The broken file is not decoded again by this service...
            let before = backend.decodes.load(Ordering::SeqCst);
            let truncated = &clips
                .iter()
                .find(|(n, _)| n == "truncated.mp4")
                .expect("clip")
                .1;
            service.get(truncated, 256).expect_err("remembered");
            assert_eq!(backend.decodes.load(Ordering::SeqCst), before);
            drop(service);

            // ...and a new run reads every good thumbnail from the disk cache.
            let backend = counting();
            let service = service_with(&temp, 2, Some(backend.clone()));
            for (name, path) in clips.iter().filter(|(n, _)| n != "truncated.mp4") {
                service
                    .get(path, 256)
                    .unwrap_or_else(|error| panic!("{name}: {error}"));
            }
            assert_eq!(backend.decodes.load(Ordering::SeqCst), 0);
        }

        #[test]
        fn the_default_service_resolves_the_real_backend_on_its_first_video() {
            let temp = tempfile::tempdir().expect("tempdir");
            let clips = copied_fixtures(&temp);
            let service = ThumbnailService::new(video_config(&temp, 2));
            assert!(service.inner.backend.get().is_none());
            let (_, path) = &clips[0];
            let thumbnail = service.get(path, 512).expect("thumbnail");
            // The 320 x 180 clip is never upscaled to the 512 bucket.
            assert_eq!(dimensions(&thumbnail), (320, 180));
            assert!(matches!(service.inner.backend.get(), Some(Some(_))));
        }
    }

    fn fixture(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../video-frames/tests/fixtures")
            .join(name)
    }
}
