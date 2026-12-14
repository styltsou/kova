/// Video thumbnails through the service: a fake backend for the queueing behaviour, and on
/// Linux the real GStreamer backend with the committed synthetic clips.
use crate::error::ErrorCode;
use crate::model::MediaKind;
use crate::thumbs::cache::freedesktop_cache_path;
use crate::video_thumbs;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use video_frames::FrameBackend;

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
