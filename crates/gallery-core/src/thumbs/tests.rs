use super::*;

use crate::thumbs::cache::{
    cache_key, cache_stem, freedesktop_cache_path, path_key, read_disk_cache,
};
use crate::thumbs::config::default_thumbnail_cache_dir;
use crate::thumbs::queue::{Job, Lane, wait_for_job};
use crate::thumbs::service::{IDLE_RELEASE_AFTER, worker_loop};
use crate::video_thumbs::VideoControl;
use crate::{error::ErrorCode, meta::modified_at_ms, scan::canonicalize_file};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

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
