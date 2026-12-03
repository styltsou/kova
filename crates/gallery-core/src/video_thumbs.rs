//! The video-specific parts of thumbnail generation: choosing and decoding a frame, the
//! per-job deadline, and the memory of files that could not be decoded.
//!
//! The queues, the caches and the encoding are shared with photos and live in `thumbs.rs`. This
//! module knows nothing about queues; it only turns "a video path and a bucket" into a `Frame`.
//!
//! Frame errors can carry file paths (from GStreamer, say), so none of their text reaches a
//! `CoreError` or a log.

use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use image::{DynamicImage, RgbaImage};
use lru::LruCache;
use video_frames::{Frame, FrameBackend, FrameError, FrameRequest, is_nearly_black, pick_time_ms};

use crate::error::CoreError;
use crate::model::MediaKind;
use crate::video::read_video_info;

/// One deadline for a whole video job, the black-frame retry included.
pub(crate) const JOB_DEADLINE: Duration = Duration::from_secs(5);
/// How many broken files are remembered before the oldest is forgotten.
pub(crate) const FAILURE_MEMORY_ENTRIES: usize = 10_000;
/// Where the retry looks when the first attempt was at the very start of the file.
const RETRY_FROM_START_MS: u64 = 1_000;

/// An error that says a thumbnail could not be made, without a path in it. The UI shows the film
/// placeholder for `UnsupportedFormat`.
pub(crate) fn unavailable(reason: &str) -> CoreError {
    CoreError::UnsupportedFormat(format!("video thumbnail unavailable: {reason}"))
}

fn from_frame_error(error: &FrameError) -> CoreError {
    unavailable(match error {
        FrameError::Unsupported => "no decoder for this video",
        FrameError::Decode(_) => "the video could not be decoded",
        FrameError::TimedOut => "decoding timed out",
        FrameError::Cancelled => "decoding was cancelled",
    })
}

/// The cancel flag a backend polls, and whether the deadline (rather than stale-job dropping or
/// shutdown) is what set it.
#[derive(Debug, Default)]
pub(crate) struct VideoControl {
    cancel: AtomicBool,
    timed_out: AtomicBool,
}

impl VideoControl {
    /// Ask the decode to stop: the job went stale, or the service is shutting down.
    pub(crate) fn interrupt(&self) {
        self.cancel.store(true, Ordering::SeqCst);
    }

    fn time_out(&self) {
        self.timed_out.store(true, Ordering::SeqCst);
        self.cancel.store(true, Ordering::SeqCst);
    }

    fn cancel_flag(&self) -> &AtomicBool {
        &self.cancel
    }

    /// Stopped by `interrupt`, not by the deadline.
    fn was_interrupted(&self) -> bool {
        self.cancel.load(Ordering::SeqCst) && !self.timed_out.load(Ordering::SeqCst)
    }
}

/// Sets the job's `cancel` flag when the deadline passes. Dropping the guard ends the wait at
/// once, so a job that finishes in time costs one short-lived thread and no sleeping.
struct Deadline {
    done: Option<mpsc::Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl Deadline {
    fn start(control: Arc<VideoControl>, after: Duration) -> Result<Self, CoreError> {
        let (done, wait) = mpsc::channel::<()>();
        let thread = thread::Builder::new()
            .name("kova-thumb-deadline".into())
            .spawn(move || {
                if let Err(RecvTimeoutError::Timeout) = wait.recv_timeout(after) {
                    control.time_out();
                }
            })
            .map_err(|_| CoreError::Internal("could not start the thumbnail deadline".into()))?;
        Ok(Self {
            done: Some(done),
            thread: Some(thread),
        })
    }
}

impl Drop for Deadline {
    fn drop(&mut self) {
        self.done.take();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Pick, decode and (if needed) retry one frame for a video.
///
/// 1. The OS's own cached thumbnail, if the backend has one (no decode, no deadline).
/// 2. A keyframe at `pick_time_ms(duration)`; the duration comes from the file's header, and an
///    unreadable header means "unknown".
/// 3. If that frame is nearly black, one more at twice that time (1,000 ms when the first was at
///    0). The second frame is kept whatever it looks like; if the second decode fails, the first
///    frame is kept.
///
/// The deadline covers the whole job. A deadline or a decode error is `UnsupportedFormat`; only
/// `VideoControl::interrupt` gives `Cancelled`.
pub(crate) fn render_frame(
    backend: &dyn FrameBackend,
    path: &Path,
    kind: MediaKind,
    bucket: u32,
    control: &Arc<VideoControl>,
    deadline: Duration,
) -> Result<Frame, CoreError> {
    let info = read_video_info(path, kind).ok();
    let max_edge = frame_edge(bucket, info.as_ref().map(|info| (info.width, info.height)));
    if let Some(frame) = backend.cached(path, max_edge) {
        return Ok(frame);
    }

    let _deadline = Deadline::start(Arc::clone(control), deadline)?;

    let first_at_ms = pick_time_ms(info.and_then(|info| info.duration_ms));

    let first = backend
        .decode(
            path,
            &FrameRequest {
                at_ms: first_at_ms,
                max_edge,
            },
            control.cancel_flag(),
        )
        .map_err(|error| {
            if matches!(error, FrameError::Cancelled) && control.was_interrupted() {
                CoreError::Cancelled
            } else {
                from_frame_error(&error)
            }
        })?;
    if !is_nearly_black(&first) {
        return Ok(first);
    }

    let retry_at_ms = if first_at_ms == 0 {
        RETRY_FROM_START_MS
    } else {
        first_at_ms * 2
    };
    match backend.decode(
        path,
        &FrameRequest {
            at_ms: retry_at_ms,
            max_edge,
        },
        control.cancel_flag(),
    ) {
        Ok(second) => Ok(second),
        Err(FrameError::Cancelled) if control.was_interrupted() => Err(CoreError::Cancelled),
        Err(_) => Ok(first),
    }
}

/// The longest edge to ask the backend for. Thumbnails fill the bucket on their shorter side, as
/// photos do (the grid crops tiles to squares), so a 16:9 clip at bucket 256 needs a 456 px wide
/// frame, not 256. The header's displayed size gives the ratio; without it, twice the bucket
/// covers 16:9 and 2:1. Very long panoramas are capped at four times the bucket.
pub(crate) fn frame_edge(bucket: u32, size: Option<(u32, u32)>) -> u32 {
    match size {
        Some((width, height)) if width > 0 && height > 0 => {
            let (long, short) = (width.max(height) as u64, width.min(height) as u64);
            let edge = (u64::from(bucket) * long).div_ceil(short);
            edge.min(u64::from(bucket) * 4) as u32
        }
        _ => bucket.saturating_mul(2),
    }
}

/// An opaque RGB image from a decoded frame, so the thumbnail is encoded as a JPEG.
pub(crate) fn frame_to_image(frame: Frame) -> Result<DynamicImage, CoreError> {
    let Frame {
        width,
        height,
        rgba,
    } = frame;
    if width == 0 || height == 0 {
        return Err(unavailable("the decoder returned an empty frame"));
    }
    let image = RgbaImage::from_raw(width, height, rgba)
        .ok_or_else(|| unavailable("the decoder returned a malformed frame"))?;
    Ok(DynamicImage::ImageRgb8(
        DynamicImage::ImageRgba8(image).to_rgb8(),
    ))
}

/// What identifies a file's content closely enough to say "this failed before".
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct FailureKey {
    path: PathBuf,
    size: u64,
    mtime_ms: u64,
}

impl FailureKey {
    pub(crate) fn new(path: &Path, size: u64, mtime_ms: u64) -> Self {
        Self {
            path: path.to_path_buf(),
            size,
            mtime_ms,
        }
    }
}

/// Files that could not be decoded, so a broken file is not retried every time its tile mounts.
/// An entry stops matching when the file's size or modified time changes, and the whole memory
/// starts empty with each run of the app.
pub(crate) struct FailureMemory {
    entries: Mutex<LruCache<FailureKey, ()>>,
}

impl FailureMemory {
    pub(crate) fn new(capacity: usize) -> Self {
        Self {
            entries: Mutex::new(LruCache::new(
                NonZeroUsize::new(capacity.max(1)).expect("non-zero"),
            )),
        }
    }

    pub(crate) fn contains(&self, key: &FailureKey) -> bool {
        self.entries
            .lock()
            .is_ok_and(|mut entries| entries.get(key).is_some())
    }

    pub(crate) fn remember(&self, key: FailureKey) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.put(key, ());
        }
    }
}

/// A scriptable `FrameBackend` for tests, here and in `thumbs.rs`.
#[cfg(test)]
pub(crate) mod fake {
    use super::*;

    type Behaviour =
        dyn Fn(&Path, &FrameRequest, &AtomicBool) -> Result<Frame, FrameError> + Send + Sync;

    pub(crate) struct FakeBackend {
        behaviour: Box<Behaviour>,
        cached: Option<Frame>,
        decodes: Mutex<Vec<(String, u64)>>,
        cached_calls: Mutex<usize>,
    }

    impl FakeBackend {
        pub(crate) fn new(
            behaviour: impl Fn(&Path, &FrameRequest, &AtomicBool) -> Result<Frame, FrameError>
            + Send
            + Sync
            + 'static,
        ) -> Arc<Self> {
            Arc::new(Self {
                behaviour: Box::new(behaviour),
                cached: None,
                decodes: Mutex::new(Vec::new()),
                cached_calls: Mutex::new(0),
            })
        }

        pub(crate) fn with_cached(frame: Frame) -> Arc<Self> {
            Arc::new(Self {
                behaviour: Box::new(|_, _, _| Err(FrameError::Unsupported)),
                cached: Some(frame),
                decodes: Mutex::new(Vec::new()),
                cached_calls: Mutex::new(0),
            })
        }

        /// `(file name, at_ms)` of every decode started, in order.
        pub(crate) fn decodes(&self) -> Vec<(String, u64)> {
            self.decodes.lock().expect("decodes").clone()
        }

        pub(crate) fn decode_count(&self) -> usize {
            self.decodes.lock().expect("decodes").len()
        }

        pub(crate) fn cached_calls(&self) -> usize {
            *self.cached_calls.lock().expect("cached calls")
        }
    }

    impl FrameBackend for FakeBackend {
        fn cached(&self, _path: &Path, _max_edge: u32) -> Option<Frame> {
            *self.cached_calls.lock().expect("cached calls") += 1;
            self.cached.clone()
        }

        fn decode(
            &self,
            path: &Path,
            request: &FrameRequest,
            cancel: &AtomicBool,
        ) -> Result<Frame, FrameError> {
            let name = path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default();
            self.decodes
                .lock()
                .expect("decodes")
                .push((name, request.at_ms));
            (self.behaviour)(path, request, cancel)
        }
    }

    /// An opaque frame of one grey level.
    pub(crate) fn solid(width: u32, height: u32, luma: u8) -> Frame {
        Frame {
            width,
            height,
            rgba: (0..width * height)
                .flat_map(|_| [luma, luma, luma, 255])
                .collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::{FakeBackend, solid};
    use super::*;

    const FAST: Duration = Duration::from_secs(30);

    fn control() -> Arc<VideoControl> {
        Arc::new(VideoControl::default())
    }

    /// A file that is not a video: its header cannot be read, so the duration is unknown.
    fn headerless(temp: &tempfile::TempDir) -> PathBuf {
        let path = temp.path().join("clip.mp4");
        std::fs::write(&path, b"not a real video").expect("fixture");
        path
    }

    #[test]
    fn failure_memory_matches_path_size_and_mtime() {
        let memory = FailureMemory::new(10);
        let key = FailureKey::new(Path::new("/a/b.mp4"), 10, 20);
        assert!(!memory.contains(&key));
        memory.remember(key.clone());
        assert!(memory.contains(&key));
        assert!(!memory.contains(&FailureKey::new(Path::new("/a/b.mp4"), 11, 20)));
        assert!(!memory.contains(&FailureKey::new(Path::new("/a/b.mp4"), 10, 21)));
        assert!(!memory.contains(&FailureKey::new(Path::new("/a/c.mp4"), 10, 20)));
    }

    #[test]
    fn failure_memory_is_bounded_and_forgets_the_least_recently_used() {
        let memory = FailureMemory::new(3);
        let key = |n: u64| FailureKey::new(Path::new("/a.mp4"), n, 0);
        for n in 0..3 {
            memory.remember(key(n));
        }
        // Looking up 0 makes it recent, so 1 is the one that goes.
        assert!(memory.contains(&key(0)));
        memory.remember(key(3));
        assert!(memory.contains(&key(0)));
        assert!(!memory.contains(&key(1)));
        assert!(memory.contains(&key(2)));
        assert!(memory.contains(&key(3)));
    }

    #[test]
    fn a_good_first_frame_is_the_only_decode_and_asks_for_twice_the_bucket_without_a_header() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = headerless(&temp);
        let backend = FakeBackend::new(|_, request, _| {
            assert_eq!(request.max_edge, 512);
            Ok(solid(8, 4, 128))
        });
        let frame =
            render_frame(&*backend, &path, MediaKind::Mp4, 256, &control(), FAST).expect("frame");
        assert_eq!((frame.width, frame.height), (8, 4));
        assert_eq!(backend.decodes(), [("clip.mp4".to_string(), 0)]);
    }

    #[test]
    fn a_black_frame_is_retried_once_at_one_second_when_the_first_was_at_the_start() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = headerless(&temp);
        let backend = FakeBackend::new(|_, request, _| {
            Ok(if request.at_ms == 0 {
                solid(8, 4, 0)
            } else {
                solid(6, 3, 200)
            })
        });
        let frame =
            render_frame(&*backend, &path, MediaKind::Mp4, 256, &control(), FAST).expect("frame");
        assert_eq!((frame.width, frame.height), (6, 3));
        let times: Vec<u64> = backend.decodes().iter().map(|(_, at)| *at).collect();
        assert_eq!(times, [0, 1_000]);
    }

    #[test]
    fn the_second_frame_is_kept_even_when_it_is_black_too() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = headerless(&temp);
        let backend = FakeBackend::new(|_, request, _| {
            Ok(if request.at_ms == 0 {
                solid(8, 4, 5)
            } else {
                solid(6, 3, 0)
            })
        });
        let frame =
            render_frame(&*backend, &path, MediaKind::Mp4, 256, &control(), FAST).expect("frame");
        assert_eq!((frame.width, frame.height), (6, 3));
        // Exactly one retry, not a search.
        assert_eq!(backend.decode_count(), 2);
    }

    #[test]
    fn the_first_frame_is_kept_when_the_retry_fails() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = headerless(&temp);
        let backend = FakeBackend::new(|_, request, _| {
            if request.at_ms == 0 {
                Ok(solid(8, 4, 0))
            } else {
                Err(FrameError::Decode("seek failed".into()))
            }
        });
        let frame =
            render_frame(&*backend, &path, MediaKind::Mp4, 256, &control(), FAST).expect("frame");
        assert_eq!((frame.width, frame.height), (8, 4));
        assert_eq!(backend.decode_count(), 2);
    }

    #[test]
    fn a_cached_os_thumbnail_is_used_without_decoding() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = headerless(&temp);
        let backend = FakeBackend::with_cached(solid(10, 5, 90));
        let frame =
            render_frame(&*backend, &path, MediaKind::Mp4, 256, &control(), FAST).expect("frame");
        assert_eq!((frame.width, frame.height), (10, 5));
        assert_eq!(backend.cached_calls(), 1);
        assert_eq!(backend.decode_count(), 0);
    }

    #[test]
    fn decode_errors_are_unsupported_format_without_the_backend_text() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = headerless(&temp);
        for error in [
            FrameError::Unsupported,
            FrameError::Decode("/home/someone/private/clip.mp4: no moov".into()),
            FrameError::TimedOut,
            // A cancel nobody asked for is still a failure, not a stale job.
            FrameError::Cancelled,
        ] {
            let backend = FakeBackend::new(move |_, _, _| Err(error.clone()));
            let error = render_frame(&*backend, &path, MediaKind::Mp4, 256, &control(), FAST)
                .expect_err("must fail");
            assert!(matches!(error, CoreError::UnsupportedFormat(_)), "{error}");
            assert!(!error.to_string().contains("/home"), "{error}");
        }
    }

    #[test]
    fn interrupting_the_job_gives_cancelled() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = headerless(&temp);
        let control = control();
        let backend = FakeBackend::new(|_, _, cancel| {
            while !cancel.load(Ordering::SeqCst) {
                thread::sleep(Duration::from_millis(2));
            }
            Err(FrameError::Cancelled)
        });
        let interrupter = {
            let control = Arc::clone(&control);
            thread::spawn(move || {
                thread::sleep(Duration::from_millis(30));
                control.interrupt();
            })
        };
        let error = render_frame(&*backend, &path, MediaKind::Mp4, 256, &control, FAST)
            .expect_err("interrupted");
        interrupter.join().expect("thread");
        assert!(matches!(error, CoreError::Cancelled), "{error}");
    }

    #[test]
    fn the_deadline_sets_cancel_and_the_job_ends_unsupported() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = headerless(&temp);
        let backend = FakeBackend::new(|_, _, cancel| {
            while !cancel.load(Ordering::SeqCst) {
                thread::sleep(Duration::from_millis(2));
            }
            Err(FrameError::Cancelled)
        });
        let started = std::time::Instant::now();
        let error = render_frame(
            &*backend,
            &path,
            MediaKind::Mp4,
            256,
            &control(),
            Duration::from_millis(100),
        )
        .expect_err("timed out");
        assert!(matches!(error, CoreError::UnsupportedFormat(_)), "{error}");
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn one_deadline_covers_the_retry_and_a_timed_out_retry_keeps_the_first_frame() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = headerless(&temp);
        let backend = FakeBackend::new(|_, request, cancel| {
            if request.at_ms == 0 {
                // Uses up part of the deadline, then returns a black frame.
                thread::sleep(Duration::from_millis(60));
                return Ok(solid(8, 4, 0));
            }
            while !cancel.load(Ordering::SeqCst) {
                thread::sleep(Duration::from_millis(2));
            }
            Err(FrameError::Cancelled)
        });
        let started = std::time::Instant::now();
        let frame = render_frame(
            &*backend,
            &path,
            MediaKind::Mp4,
            256,
            &control(),
            Duration::from_millis(150),
        )
        .expect("the first frame survives");
        assert_eq!((frame.width, frame.height), (8, 4));
        // The retry did not get a fresh deadline of its own.
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn the_frame_edge_lets_the_shorter_side_fill_the_bucket() {
        assert_eq!(frame_edge(256, Some((1920, 1080))), 456);
        assert_eq!(frame_edge(256, Some((1080, 1920))), 456);
        assert_eq!(frame_edge(256, Some((500, 500))), 256);
        assert_eq!(frame_edge(256, Some((10_000, 100))), 1024);
        assert_eq!(frame_edge(256, None), 512);
        assert_eq!(frame_edge(256, Some((0, 0))), 512);
    }

    #[test]
    fn frames_become_opaque_rgb_images() {
        let image = frame_to_image(solid(4, 2, 100)).expect("image");
        assert!(matches!(image, DynamicImage::ImageRgb8(_)));
        assert_eq!((image.width(), image.height()), (4, 2));

        assert!(frame_to_image(solid(0, 0, 0)).is_err());
        let malformed = Frame {
            width: 4,
            height: 4,
            rgba: vec![0; 10],
        };
        assert!(frame_to_image(malformed).is_err());
    }
}
