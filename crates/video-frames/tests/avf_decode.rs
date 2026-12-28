//! Decodes the committed synthetic clips with the AVFoundation backend. The clips come from
//! `scripts/make-video-fixtures.sh`; nothing here touches a real video.
//!
//! On a Mac, run this and keep the whole output, which has one line per decode:
//!
//! ```text
//! cargo test -p video-frames -- --nocapture --test-threads=1
//! ```
#![cfg(all(target_os = "macos", feature = "native"))]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use video_frames::{
    Frame, FrameBackend, FrameError, FrameRequest, is_nearly_black, platform_backend,
};

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

fn backend() -> Arc<dyn FrameBackend> {
    platform_backend().expect("AVFoundation is part of macOS")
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

/// The clips AVFoundation has to decode. The HEVC one is tagged `hvc1`, which it accepts.
const PLAYABLE: &[Clip] = &[
    clip("h264.mp4", 320, 180),
    clip("h264-moov-last.mp4", 320, 180),
    // Stored 320x180 with a 90 degree rotation: displays portrait.
    clip("h264-rotated90.mp4", 180, 320),
    clip("hevc.mov", 256, 144),
];

/// Containers AVFoundation does not read.
const FOREIGN: &[&str] = &["vp9.webm", "h264.mkv"];

/// Decodes and prints one line saying what happened and how long it took.
fn decode_path(
    label: &str,
    path: &Path,
    at_ms: u64,
    max_edge: u32,
) -> (Result<Frame, FrameError>, Duration) {
    let backend = backend();
    let start = Instant::now();
    let result = backend.decode(
        path,
        &FrameRequest { at_ms, max_edge },
        &AtomicBool::new(false),
    );
    let elapsed = start.elapsed();
    let outcome = match &result {
        Ok(frame) => format!("ok {} x {}", frame.width, frame.height),
        Err(error) => format!("error {error:?}"),
    };
    println!("avf {label:<22} at {at_ms:>5} ms, max {max_edge:>3}: {outcome} in {elapsed:?}");
    (result, elapsed)
}

fn decode(name: &str, at_ms: u64, max_edge: u32) -> Result<Frame, FrameError> {
    decode_path(name, &fixture(name), at_ms, max_edge).0
}

/// Fails once, after every clip has had its turn and printed its line.
fn assert_none(failures: Vec<String>) {
    assert!(failures.is_empty(), "\n{}", failures.join("\n"));
}

#[test]
fn every_playable_fixture_decodes_at_its_upright_size_when_it_fits() {
    let mut failures = Vec::new();
    for &Clip { name, upright } in PLAYABLE {
        match decode(name, 0, 512) {
            Ok(frame) => {
                // Never upscaled: the 512 px limit is larger than the clip.
                if (frame.width, frame.height) != upright {
                    failures.push(format!(
                        "{name}: {} x {}, expected {upright:?}",
                        frame.width, frame.height
                    ));
                }
                if frame.rgba.len() != (frame.width * frame.height * 4) as usize {
                    failures.push(format!("{name}: {} bytes", frame.rgba.len()));
                }
                if is_nearly_black(&frame) {
                    failures.push(format!("{name}: black, but it is a test pattern"));
                }
                if frame
                    .rgba
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .any(|pixel| pixel[3] != 255)
                {
                    failures.push(format!("{name}: not opaque"));
                }
            }
            Err(error) => failures.push(format!("{name}: {error:?}")),
        }
    }
    assert_none(failures);
}

#[test]
fn every_playable_fixture_is_scaled_down_to_max_edge_keeping_its_aspect() {
    let mut failures = Vec::new();
    for &Clip {
        name,
        upright: (width, height),
    } in PLAYABLE
    {
        let frame = match decode(name, 0, 100) {
            Ok(frame) => frame,
            Err(error) => {
                failures.push(format!("{name}: {error:?}"));
                continue;
            }
        };
        let long = frame.width.max(frame.height);
        // AVFoundation may round the long edge down a little; it must never exceed the limit.
        if !(98..=100).contains(&long) {
            failures.push(format!("{name}: long edge {long}"));
        }
        if (frame.width > frame.height) != (width > height) {
            failures.push(format!("{name}: wrong orientation"));
        }
        let expected_short =
            f64::from(long) * f64::from(width.min(height)) / f64::from(width.max(height));
        let short = f64::from(frame.width.min(frame.height));
        if (short - expected_short).abs() > 2.0 {
            failures.push(format!(
                "{name}: short edge {short}, about {expected_short}"
            ));
        }
        if frame.rgba.len() != (frame.width * frame.height * 4) as usize {
            failures.push(format!("{name}: {} bytes", frame.rgba.len()));
        }
    }
    assert_none(failures);
}

#[test]
fn the_rotated_clip_comes_back_portrait() {
    for max_edge in [512, 100, 64] {
        let frame = decode("h264-rotated90.mp4", 0, max_edge).unwrap();
        assert!(
            frame.height > frame.width,
            "{} x {}",
            frame.width,
            frame.height
        );
        assert!(frame.height <= max_edge && frame.width <= max_edge);
    }
}

type Point = (u32, u32, [bool; 3]);

const RED: [bool; 3] = [true, false, false];
const GREEN: [bool; 3] = [false, true, false];
const BLUE: [bool; 3] = [false, false, true];
const YELLOW: [bool; 3] = [true, true, false];
const MAGENTA: [bool; 3] = [true, false, true];
const CYAN: [bool; 3] = [false, true, true];

/// Flat spots in the colour bars of the test pattern, read from FFmpeg's decode of the clips.
/// Red against blue catches a swapped byte order; the rotated clip (red bar at the bottom) also
/// catches a vertical flip and a rotation in the wrong direction.
const SAMPLES: &[(&str, &[Point])] = &[
    (
        "h264.mp4",
        &[
            (27, 160, RED),
            (81, 160, GREEN),
            (134, 160, YELLOW),
            (187, 160, BLUE),
            (241, 160, MAGENTA),
            (294, 160, CYAN),
        ],
    ),
    (
        "hevc.mov",
        &[
            (21, 130, RED),
            (64, 130, GREEN),
            (107, 130, YELLOW),
            (149, 130, BLUE),
            (192, 130, MAGENTA),
            (235, 130, CYAN),
        ],
    ),
    (
        "h264-rotated90.mp4",
        &[
            (165, 293, RED),
            (165, 239, GREEN),
            (165, 186, YELLOW),
            (165, 133, BLUE),
            (165, 79, MAGENTA),
            (165, 26, CYAN),
        ],
    ),
];

#[test]
fn colours_come_back_in_rgba_order_and_upright() {
    let mut failures = Vec::new();
    for &(name, points) in SAMPLES {
        let frame = match decode(name, 0, 512) {
            Ok(frame) => frame,
            Err(error) => {
                failures.push(format!("{name}: {error:?}"));
                continue;
            }
        };
        for &(x, y, high) in points {
            let offset = ((y * frame.width + x) * 4) as usize;
            let Some(pixel) = frame.rgba.get(offset..offset + 4) else {
                failures.push(format!("{name}: no pixel at {x},{y}"));
                continue;
            };
            println!("avf {name:<22} pixel {x:>3},{y:<3} = {pixel:?}");
            // Loose limits: the colour matrix and colour management differ between systems.
            let matches = (0..3).all(|channel| {
                if high[channel] {
                    pixel[channel] > 160
                } else {
                    pixel[channel] < 100
                }
            });
            if !matches {
                failures.push(format!(
                    "{name}: {pixel:?} at {x},{y}, high channels {high:?}"
                ));
            }
        }
    }
    assert_none(failures);
}

#[test]
fn seeking_returns_a_frame_and_a_target_past_the_end_still_does() {
    let mut failures = Vec::new();
    for &Clip { name, upright } in PLAYABLE {
        for at_ms in [300, 900, 60_000] {
            match decode(name, at_ms, 512) {
                Ok(frame) if (frame.width, frame.height) == upright => {}
                Ok(frame) => {
                    failures.push(format!(
                        "{name} at {at_ms}: {} x {}",
                        frame.width, frame.height
                    ));
                }
                Err(error) => failures.push(format!("{name} at {at_ms}: {error:?}")),
            }
        }
    }
    assert_none(failures);
}

#[test]
fn webm_and_mkv_are_reported_as_unsupported_or_undecodable() {
    let mut failures = Vec::new();
    for name in FOREIGN {
        for at_ms in [0, 300] {
            match decode(name, at_ms, 512) {
                Err(FrameError::Unsupported | FrameError::Decode(_)) => {}
                other => failures.push(format!(
                    "{name} at {at_ms}: {:?}",
                    other.map(|frame| (frame.width, frame.height))
                )),
            }
        }
    }
    assert_none(failures);
}

#[track_caller]
fn assert_fails(label: &str, path: &Path) {
    let (result, _) = decode_path(label, path, 0, 512);
    let error = result.map(|frame| (frame.width, frame.height)).unwrap_err();
    assert!(
        matches!(error, FrameError::Decode(_) | FrameError::Unsupported),
        "{label}: {error:?}"
    );
}

#[test]
fn the_truncated_file_is_an_error() {
    assert_fails("truncated.mp4", &fixture("truncated.mp4"));
}

#[test]
fn a_missing_file_is_an_error() {
    assert_fails("does-not-exist.mp4", &fixture("does-not-exist.mp4"));
}

#[test]
fn a_file_that_is_not_video_is_an_error() {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
    assert_fails("Cargo.toml", &manifest);
}

/// A fresh directory under the system temporary directory, removed again on drop.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("kova-avf-test-{}", std::process::id()));
        std::fs::create_dir(&dir).expect("a new temporary directory");
        Self(dir)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn paths_with_spaces_and_url_characters_decode() {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    let scratch = Scratch::new();
    let folder = scratch.0.join("a folder #1 100% ?&");
    std::fs::create_dir(&folder).unwrap();
    let path = folder.join("my clip %20 #2 [x] café Ελληνικά.mp4");
    std::fs::copy(fixture("h264.mp4"), &path).unwrap();
    let (result, _) = decode_path("awkward name", &path, 0, 512);
    let frame = result.expect("a path that needs escaping");
    assert_eq!((frame.width, frame.height), (320, 180));

    // APFS refuses names that are not UTF-8; this only runs where the file system allows one.
    let raw = folder.join(OsStr::from_bytes(b"latin1-\xe9.mp4"));
    match std::fs::copy(fixture("h264.mp4"), &raw) {
        Ok(_) => {
            // Reported, not asserted: Foundation's handling of such names is unreliable.
            let _ = decode_path("non-UTF-8 name", &raw, 0, 512);
        }
        Err(error) => println!("avf non-UTF-8 name: the file system refused it ({error})"),
    }
}

#[test]
fn cancel_set_at_once_returns_cancelled_within_100_ms() {
    let backend = backend();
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
    println!("avf cancelled before the start: {:?}", start.elapsed());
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
    decode("hevc.mov", 0, 64).unwrap(); // warm up
    // Several delays, to catch the request in different stages.
    for delay_ms in [0, 1, 2, 5, 10, 20] {
        let cancel = AtomicBool::new(false);
        let cancelled_at = Mutex::new(None);
        let result = std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(delay_ms));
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
        let cancelled_at = cancelled_at.lock().unwrap().expect("the cancel thread ran");
        let after = finished.saturating_duration_since(cancelled_at);
        println!(
            "avf cancel after {delay_ms:>2} ms: {:?}, returned {after:?} after the cancel",
            result.as_ref().map(|frame| (frame.width, frame.height))
        );
        // A fast decode may win the race; either way it must not take long after the cancel.
        assert!(
            matches!(result, Ok(_) | Err(FrameError::Cancelled)),
            "{result:?}"
        );
        assert!(after < Duration::from_millis(100), "{after:?}");
    }
}

#[test]
fn the_backend_has_no_cached_thumbnail_on_macos() {
    assert!(backend().cached(&fixture("h264.mp4"), 128).is_none());
}

#[test]
fn many_decodes_in_parallel_all_succeed() {
    let results: Vec<_> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..16)
            .map(|i| scope.spawn(move || decode(PLAYABLE[i % PLAYABLE.len()].name, 0, 128)))
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect()
    });
    for result in results {
        result.expect("decode");
    }
}

#[test]
fn repeated_decodes_stay_healthy() {
    // Shows the steady-state time per clip and would surface an ownership mistake as a crash.
    for &Clip { name, .. } in PLAYABLE {
        let path = fixture(name);
        let backend = backend();
        let start = Instant::now();
        for _ in 0..50 {
            backend
                .decode(
                    &path,
                    &FrameRequest {
                        at_ms: 100,
                        max_edge: 128,
                    },
                    &AtomicBool::new(false),
                )
                .unwrap_or_else(|e| panic!("{name}: {e:?}"));
        }
        println!(
            "avf {name:<22} 50 decodes, {:?} each on average",
            start.elapsed() / 50
        );
    }
}
