//! Decodes the committed synthetic clips with the platform backend. The clips come from
//! `scripts/make-video-fixtures.sh`; nothing here touches a real video.
#![cfg(all(target_os = "linux", feature = "native"))]

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use video_frames::{FrameBackend, FrameError, FrameRequest, is_nearly_black, platform_backend};

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

fn backend() -> std::sync::Arc<dyn FrameBackend> {
    platform_backend().expect("GStreamer should start on a machine that can run these tests")
}

struct Clip {
    name: &'static str,
    /// Displayed size, rotation applied.
    upright: (u32, u32),
}

const fn clip(name: &'static str, width: u32, height: u32) -> Clip {
    Clip {
        name,
        upright: (width, height),
    }
}

const CLIPS: &[Clip] = &[
    clip("h264.mp4", 320, 180),
    clip("h264-moov-last.mp4", 320, 180),
    // Stored 320x180 with a 90 degree rotation: displays portrait.
    clip("h264-rotated90.mp4", 180, 320),
    clip("hevc.mov", 256, 144),
    clip("vp9.webm", 320, 180),
    clip("h264.mkv", 320, 180),
];

fn decode(name: &str, at_ms: u64, max_edge: u32) -> Result<video_frames::Frame, FrameError> {
    backend().decode(
        &fixture(name),
        &FrameRequest { at_ms, max_edge },
        &AtomicBool::new(false),
    )
}

#[test]
fn every_fixture_decodes_at_its_upright_size_when_it_fits() {
    for &Clip {
        name,
        upright: (width, height),
    } in CLIPS
    {
        let start = Instant::now();
        let frame = decode(name, 0, 512).unwrap_or_else(|e| panic!("{name}: {e}"));
        println!(
            "decode {name:<22} {:>3} x {:<3} {:?}",
            frame.width,
            frame.height,
            start.elapsed()
        );
        // Never upscaled: the 512 px limit is larger than the clip.
        assert_eq!((frame.width, frame.height), (width, height), "{name}");
        assert_eq!(frame.rgba.len(), (width * height * 4) as usize, "{name}");
        assert!(
            !is_nearly_black(&frame),
            "{name} is a test pattern, not black"
        );
    }
}

#[test]
fn every_fixture_is_scaled_down_to_max_edge_keeping_its_aspect() {
    for &Clip {
        name,
        upright: (width, height),
    } in CLIPS
    {
        let frame = decode(name, 0, 100).unwrap_or_else(|e| panic!("{name}: {e}"));
        let long = frame.width.max(frame.height);
        assert_eq!(
            long, 100,
            "{name}: long edge {} x {}",
            frame.width, frame.height
        );
        assert_eq!(
            frame.width > frame.height,
            width > height,
            "{name}: orientation"
        );
        // Same aspect ratio as the displayed clip, within a pixel of rounding.
        let expected_short =
            (f64::from(width.min(height)) * 100.0 / f64::from(width.max(height))).round();
        let short = f64::from(frame.width.min(frame.height));
        assert!(
            (short - expected_short).abs() <= 1.0,
            "{name}: short edge {short}"
        );
        assert_eq!(frame.rgba.len(), (frame.width * frame.height * 4) as usize);
    }
}

#[test]
fn the_rotated_clip_comes_back_portrait() {
    // With and without a seek: they take different paths through the pipeline.
    for at_ms in [0, 500] {
        for max_edge in [512, 100, 64] {
            let frame = decode("h264-rotated90.mp4", at_ms, max_edge).unwrap();
            assert!(
                frame.height > frame.width,
                "at {at_ms}: {} x {}",
                frame.width,
                frame.height
            );
            assert!(frame.height <= max_edge && frame.width <= max_edge);
        }
    }
}

#[test]
fn seeking_returns_a_frame_and_a_target_past_the_end_still_does() {
    for at_ms in [300, 900, 60_000] {
        let frame = decode("h264.mp4", at_ms, 512).unwrap_or_else(|e| panic!("at {at_ms}: {e}"));
        assert_eq!((frame.width, frame.height), (320, 180));
    }
}

#[test]
fn the_truncated_file_is_an_error() {
    // Repeated because the demuxer's error can race decodebin and be dropped (see
    // `a_demuxer_gave_up` in gst.rs); one run in twenty used to wait out the 15 s deadline.
    for _ in 0..20 {
        let error = decode("truncated.mp4", 0, 512).expect_err("no index, nothing to decode");
        assert!(
            matches!(error, FrameError::Decode(_) | FrameError::Unsupported),
            "{error:?}"
        );
    }
}

#[test]
fn a_missing_file_is_an_error() {
    let error = decode("does-not-exist.mp4", 0, 512).expect_err("missing");
    assert!(
        matches!(error, FrameError::Decode(_) | FrameError::Unsupported),
        "{error:?}"
    );
}

#[test]
fn a_file_that_is_not_video_is_an_error() {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
    let error = backend()
        .decode(
            &manifest,
            &FrameRequest {
                at_ms: 0,
                max_edge: 64,
            },
            &AtomicBool::new(false),
        )
        .expect_err("a text file");
    assert!(
        matches!(error, FrameError::Decode(_) | FrameError::Unsupported),
        "{error:?}"
    );
}

#[test]
fn cancel_set_at_once_returns_cancelled_within_100_ms() {
    let backend = backend(); // start the framework first so only the request is timed
    let cancel = AtomicBool::new(true);
    let start = Instant::now();
    let result = backend.decode(
        &fixture("h264.mp4"),
        &FrameRequest {
            at_ms: 0,
            max_edge: 512,
        },
        &cancel,
    );
    assert_eq!(result, Err(FrameError::Cancelled));
    assert!(
        start.elapsed() < Duration::from_millis(100),
        "{:?}",
        start.elapsed()
    );
}

#[test]
fn cancel_set_while_decoding_returns_within_100_ms() {
    let backend = backend();
    backend
        .decode(
            &fixture("hevc.mov"),
            &FrameRequest {
                at_ms: 0,
                max_edge: 64,
            },
            &AtomicBool::new(false),
        )
        .unwrap(); // warm up
    let cancel = AtomicBool::new(false);
    let cancelled_at = std::sync::Mutex::new(None);
    let result = std::thread::scope(|scope| {
        scope.spawn(|| {
            std::thread::sleep(Duration::from_millis(2));
            *cancelled_at.lock().unwrap() = Some(Instant::now());
            cancel.store(true, Ordering::Relaxed);
        });
        backend.decode(
            &fixture("hevc.mov"),
            &FrameRequest {
                at_ms: 500,
                max_edge: 512,
            },
            &cancel,
        )
    });
    let finished = Instant::now();
    // A fast decode may win the race; either way it must not take long after the cancel.
    assert!(
        matches!(result, Ok(_) | Err(FrameError::Cancelled)),
        "{result:?}"
    );
    let cancelled_at = cancelled_at.lock().unwrap().expect("the cancel thread ran");
    assert!(finished.saturating_duration_since(cancelled_at) < Duration::from_millis(100));
}

#[test]
fn the_backend_has_no_cached_thumbnail_on_linux() {
    assert!(backend().cached(&fixture("h264.mp4"), 128).is_none());
}

#[test]
fn many_decodes_in_parallel_all_succeed() {
    let backend = backend();
    std::thread::scope(|scope| {
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let backend = backend.clone();
                scope.spawn(move || {
                    let name = CLIPS[i % CLIPS.len()].name;
                    backend.decode(
                        &fixture(name),
                        &FrameRequest {
                            at_ms: 0,
                            max_edge: 128,
                        },
                        &AtomicBool::new(false),
                    )
                })
            })
            .collect();
        for handle in handles {
            handle.join().unwrap().expect("decode");
        }
    });
}

#[test]
fn scaled_frames_have_no_black_border() {
    // Sizes where the scaled height is not a whole number, including the ones thumbnails ask for.
    for max_edge in [101, 150, 228, 301, 456] {
        for (&Clip { name, .. }, at_ms) in CLIPS.iter().flat_map(|clip| [(clip, 0), (clip, 500)]) {
            let frame = decode(name, at_ms, max_edge).unwrap_or_else(|e| panic!("{name}: {e}"));
            let (width, height) = (frame.width as usize, frame.height as usize);
            let black = |x: usize, y: usize| {
                let at = (y * width + x) * 4;
                frame.rgba[at..at + 3].iter().all(|&channel| channel < 8)
            };
            let edges = [
                ("top", (0..width).all(|x| black(x, 0))),
                ("bottom", (0..width).all(|x| black(x, height - 1))),
                ("left", (0..height).all(|y| black(0, y))),
                ("right", (0..height).all(|y| black(width - 1, y))),
            ];
            for (side, is_black) in edges {
                assert!(
                    !is_black,
                    "{name} at {max_edge} ({width}x{height}) has a black {side} edge"
                );
            }
        }
    }
}

#[test]
fn a_seek_target_beyond_the_clock_range_still_gives_a_frame() {
    decode("h264.mp4", u64::MAX, 128).expect("the last keyframe");
}
