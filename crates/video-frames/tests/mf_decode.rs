//! Decodes the committed synthetic clips with the Windows backend. The clips come from
//! `scripts/make-video-fixtures.sh`; nothing here touches a real video.
//!
//! Run with the output shown, so the results and times of each file can be read:
//!
//! ```text
//! cargo test -p video-frames --test mf_decode -- --nocapture --test-threads=1
//! ```
//!
//! H.264 MP4 must decode. HEVC, VP9 WebM and MKV depend on what the Windows installation can
//! play (Store extensions, Windows version), so "Unsupported" is accepted for them.
#![cfg(all(windows, feature = "native"))]

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use video_frames::{
    Frame, FrameBackend, FrameError, FrameRequest, is_nearly_black, platform_backend,
};

/// Canonical, as the app passes it: on Windows that is the `\\?\` spelling.
fn fixture(name: &str) -> PathBuf {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name);
    std::fs::canonicalize(&path).unwrap_or(path)
}

fn backend() -> Arc<dyn FrameBackend> {
    platform_backend().expect("Media Foundation should start (Windows N needs the Media Pack)")
}

struct Clip {
    name: &'static str,
    /// Displayed size, rotation applied.
    upright: (u32, u32),
    /// Every Windows with Media Foundation can decode it.
    required: bool,
}

const fn clip(name: &'static str, width: u32, height: u32, required: bool) -> Clip {
    Clip {
        name,
        upright: (width, height),
        required,
    }
}

const CLIPS: &[Clip] = &[
    clip("h264.mp4", 320, 180, true),
    clip("h264-moov-last.mp4", 320, 180, true),
    // Stored 320x180 with a 90 degree rotation: displays portrait.
    clip("h264-rotated90.mp4", 180, 320, true),
    clip("hevc.mov", 256, 144, false),
    clip("vp9.webm", 320, 180, false),
    clip("h264.mkv", 320, 180, false),
];

fn decode_path(path: &Path, at_ms: u64, max_edge: u32) -> Result<Frame, FrameError> {
    backend().decode(
        path,
        &FrameRequest { at_ms, max_edge },
        &AtomicBool::new(false),
    )
}

fn decode(name: &str, at_ms: u64, max_edge: u32) -> Result<Frame, FrameError> {
    decode_path(&fixture(name), at_ms, max_edge)
}

/// Decodes every clip, prints one line each, and returns what is wrong with the results.
fn check_all(max_edge: u32, check: impl Fn(&Clip, &Frame) -> Result<(), String>) {
    let mut problems = Vec::new();
    for clip in CLIPS {
        let start = Instant::now();
        let result = decode(clip.name, 0, max_edge);
        let took = start.elapsed();
        match result {
            Ok(frame) => {
                println!(
                    "decode {:<22} max {max_edge:<4} -> {} x {} in {took:?}",
                    clip.name, frame.width, frame.height
                );
                if frame.rgba.len() != (frame.width * frame.height * 4) as usize {
                    problems.push(format!("{}: buffer length", clip.name));
                } else if let Err(problem) = check(clip, &frame) {
                    problems.push(format!("{}: {problem}", clip.name));
                }
            }
            Err(error) => {
                println!(
                    "decode {:<22} max {max_edge:<4} -> {error:?} in {took:?}",
                    clip.name
                );
                if clip.required || error != FrameError::Unsupported {
                    problems.push(format!("{}: {error:?}", clip.name));
                }
            }
        }
    }
    assert!(problems.is_empty(), "{problems:#?}");
}

#[test]
fn every_fixture_decodes_at_its_upright_size_when_it_fits() {
    check_all(512, |clip, frame| {
        // Never upscaled: the 512 px limit is larger than the clip.
        if (frame.width, frame.height) != clip.upright {
            return Err(format!("expected {:?}", clip.upright));
        }
        if is_nearly_black(frame) {
            return Err("the frame is nearly black".into());
        }
        if frame.rgba.as_chunks::<4>().0.iter().any(|p| p[3] != 255) {
            return Err("the frame is not opaque".into());
        }
        Ok(())
    });
}

#[test]
fn every_fixture_is_scaled_down_to_max_edge_keeping_its_aspect() {
    check_all(100, |clip, frame| {
        let (width, height) = clip.upright;
        if frame.width.max(frame.height) != 100 {
            return Err("the long edge is not 100".into());
        }
        if (frame.width > frame.height) != (width > height) {
            return Err("wrong orientation".into());
        }
        let expected =
            (f64::from(width.min(height)) * 100.0 / f64::from(width.max(height))).round();
        if (f64::from(frame.width.min(frame.height)) - expected).abs() > 1.0 {
            return Err(format!("the short edge should be {expected}"));
        }
        Ok(())
    });
}

fn pixel(frame: &Frame, x: u32, y: u32) -> [u8; 3] {
    let at = ((y * frame.width + x) * 4) as usize;
    [frame.rgba[at], frame.rgba[at + 1], frame.rgba[at + 2]]
}

fn mean_brightness(frame: &Frame, xs: std::ops::Range<u32>, ys: std::ops::Range<u32>) -> f64 {
    let mut sum = 0_u64;
    let mut count = 0_u64;
    for y in ys {
        for x in xs.clone() {
            sum += pixel(frame, x, y)
                .iter()
                .map(|&c| u64::from(c))
                .sum::<u64>();
            count += 3;
        }
    }
    sum as f64 / count as f64
}

/// Whether a pixel has the colour a probe expects.
type Colour = fn([u8; 3]) -> bool;

/// The test pattern has known colours at known places: catches swapped channels, a bottom-up
/// copy, a bad stride and coded padding squeezed into the picture.
#[test]
fn colours_and_rows_are_where_the_test_pattern_puts_them() {
    let frame = decode("h264.mp4", 0, 512).expect("H.264 MP4");
    assert_eq!((frame.width, frame.height), (320, 180));
    let probes: [(&str, u32, u32, Colour); 7] = [
        ("red bar", 30, 100, |[r, g, b]| r > 180 && g < 90 && b < 90),
        ("green bar", 80, 170, |[r, g, b]| {
            g > 180 && r < 90 && b < 90
        }),
        ("blue bar", 185, 170, |[r, g, b]| {
            b > 180 && r < 90 && g < 90
        }),
        ("cyan bar", 300, 100, |[r, g, b]| {
            r < 90 && g > 180 && b > 180
        }),
        ("yellow bar", 135, 100, |[r, g, b]| {
            r > 180 && g > 180 && b < 90
        }),
        ("above the grey box", 80, 110, |[r, g, b]| {
            g > 180 && r < 90 && b < 90
        }),
        ("in the grey box", 80, 139, |[r, g, b]| {
            r.abs_diff(g) < 40 && g.abs_diff(b) < 40 && (80..180).contains(&g)
        }),
    ];
    let mut problems = Vec::new();
    for (label, x, y, expected) in probes {
        let found = pixel(&frame, x, y);
        println!("probe {label:<20} ({x}, {y}) = {found:?}");
        if !expected(found) {
            problems.push(format!("{label}: {found:?}"));
        }
    }
    // The dark timecode box is at the top left, a plain red bar at the bottom left.
    let top = mean_brightness(&frame, 0..96, 4..34);
    let bottom = mean_brightness(&frame, 0..96, 146..176);
    println!("brightness top left {top:.1}, bottom left {bottom:.1}");
    if top >= bottom {
        problems.push("the picture is upside down".into());
    }
    assert!(problems.is_empty(), "{problems:#?}");
}

/// The pattern is bright right up to its edges, so a dark outermost row or column means the
/// video processor letterboxed or the copy ran past the picture.
#[test]
fn scaled_frames_have_no_black_border() {
    for max_edge in [512, 319, 101, 100, 97] {
        let frame = decode("h264.mp4", 0, max_edge).expect("H.264 MP4");
        let (w, h) = (frame.width, frame.height);
        let edges = [
            ("top", mean_brightness(&frame, 0..w, 0..1)),
            ("bottom", mean_brightness(&frame, 0..w, h - 1..h)),
            ("left", mean_brightness(&frame, 0..1, 0..h)),
            ("right", mean_brightness(&frame, w - 1..w, 0..h)),
        ];
        println!("edges at {w} x {h}: {edges:.0?}");
        for (side, brightness) in edges {
            assert!(
                brightness > 35.0,
                "{side} edge at {w} x {h}: {brightness:.1}"
            );
        }
    }
}

/// A quarter turn anticlockwise: the top right corner becomes the top left one.
fn turned_anticlockwise(frame: &Frame) -> Frame {
    let (width, height) = (frame.height, frame.width);
    let mut rgba = Vec::with_capacity(frame.rgba.len());
    for y in 0..height {
        for x in 0..width {
            let [r, g, b] = pixel(frame, frame.width - 1 - y, x);
            rgba.extend_from_slice(&[r, g, b, 255]);
        }
    }
    Frame {
        width,
        height,
        rgba,
    }
}

fn mean_difference(a: &Frame, b: &Frame) -> f64 {
    assert_eq!((a.width, a.height), (b.width, b.height));
    let sum: u64 = a
        .rgba
        .iter()
        .zip(&b.rgba)
        .map(|(x, y)| u64::from(x.abs_diff(*y)))
        .sum();
    sum as f64 / (a.rgba.len() as f64 * 0.75)
}

/// The rotated clip holds the same pictures as `h264.mp4` and is tagged to be shown a quarter
/// turn anticlockwise. Comparing pixels catches a turn applied twice, not at all, or the wrong
/// way round, which the size alone would not.
#[test]
fn the_rotated_clip_comes_back_upright() {
    let plain = decode("h264.mp4", 0, 512).expect("H.264 MP4");
    let rotated = decode("h264-rotated90.mp4", 0, 512).expect("rotated H.264 MP4");
    assert_eq!((rotated.width, rotated.height), (180, 320));
    let expected = turned_anticlockwise(&plain);
    let right = mean_difference(&rotated, &expected);
    let half_turn_off = {
        let other = turned_anticlockwise(&turned_anticlockwise(&expected));
        mean_difference(&rotated, &other)
    };
    println!("rotation: difference {right:.2} upright, {half_turn_off:.2} if upside down");
    assert!(
        right < 8.0,
        "difference from the upright picture: {right:.2}"
    );
}

#[test]
fn the_rotated_clip_is_portrait_at_every_size() {
    for max_edge in [512, 100, 64] {
        let frame = decode("h264-rotated90.mp4", 0, max_edge).expect("rotated H.264 MP4");
        assert!(
            frame.height > frame.width,
            "{} x {}",
            frame.width,
            frame.height
        );
        assert!(frame.height <= max_edge && frame.width <= max_edge);
    }
}

#[test]
fn seeking_returns_a_frame_and_a_target_past_the_end_still_does() {
    for name in ["h264.mp4", "h264-moov-last.mp4"] {
        for at_ms in [300, 900, 1_000, 60_000, u64::MAX] {
            let start = Instant::now();
            let frame =
                decode(name, at_ms, 512).unwrap_or_else(|e| panic!("{name} at {at_ms}: {e}"));
            println!("seek {name:<22} at {at_ms:<20} {:?}", start.elapsed());
            assert_eq!((frame.width, frame.height), (320, 180));
        }
    }
}

fn assert_refused(label: &str, path: &Path) {
    let result = decode_path(path, 0, 64);
    match &result {
        Ok(frame) => println!("{label}: decoded {} x {}", frame.width, frame.height),
        Err(error) => println!("{label}: {error:?}"),
    }
    assert!(
        matches!(result, Err(FrameError::Decode(_) | FrameError::Unsupported)),
        "{label}"
    );
}

#[test]
fn files_that_cannot_be_decoded_are_errors() {
    assert_refused("truncated.mp4", &fixture("truncated.mp4"));
    assert_refused("a missing file", &fixture("does-not-exist.mp4"));
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
    assert_refused("a text file", &manifest);
}

/// A folder under the system's temporary directory, removed afterwards.
struct Scratch(PathBuf);

impl Scratch {
    fn new(label: &str) -> Self {
        let path = std::env::temp_dir().join(format!("kova-mf-{label}-{}", std::process::id()));
        std::fs::create_dir_all(&path).expect("temporary folder");
        Self(path)
    }

    fn copy_of(&self, fixture_name: &str, to: &Path) -> PathBuf {
        let target = self.0.join(to);
        std::fs::create_dir_all(target.parent().expect("a parent")).expect("folders");
        std::fs::copy(fixture(fixture_name), &target).expect("copy a fixture");
        std::fs::canonicalize(target).expect("canonical path")
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn awkward_file_names_decode() {
    let scratch = Scratch::new("names");
    for name in [
        "clip with spaces.mp4",
        "clip #1.mp4",
        "100% done %20.mp4",
        "Vidéo 動画.mp4",
    ] {
        let path = scratch.copy_of("h264.mp4", Path::new(name));
        let result = decode_path(&path, 0, 64);
        println!(
            "name {name:<24} {:?}",
            result.as_ref().map(|f| (f.width, f.height))
        );
        assert!(result.is_ok(), "{name}: {result:?}");
    }
}

/// Reported, not required: long paths depend on the system and on the byte stream fallback.
#[test]
fn report_a_path_longer_than_260_characters() {
    let scratch = Scratch::new("long");
    let deep: PathBuf = (0..6)
        .map(|_| "a-rather-long-folder-name-for-a-test-0123456789")
        .collect();
    let path = scratch.copy_of("h264.mp4", &deep.join("clip.mp4"));
    let result = decode_path(&path, 0, 64);
    println!(
        "long path ({} characters): {:?}",
        path.as_os_str().len(),
        result.map(|f| (f.width, f.height))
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
    let request = FrameRequest {
        at_ms: 500,
        max_edge: 512,
    };
    let path = fixture("h264.mp4");
    backend
        .decode(&path, &request, &AtomicBool::new(false))
        .expect("warm up");
    let cancel = AtomicBool::new(false);
    let cancelled_at = std::sync::Mutex::new(None);
    let result = std::thread::scope(|scope| {
        scope.spawn(|| {
            std::thread::sleep(Duration::from_millis(2));
            *cancelled_at.lock().unwrap() = Some(Instant::now());
            cancel.store(true, Ordering::Relaxed);
        });
        backend.decode(&path, &request, &cancel)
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
fn many_decodes_in_parallel_all_succeed() {
    let backend = backend();
    let start = Instant::now();
    std::thread::scope(|scope| {
        let handles: Vec<_> = (0..12)
            .map(|i| {
                let backend = backend.clone();
                scope.spawn(move || {
                    let name = CLIPS[i % 3].name; // the H.264 MP4 clips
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
    println!("12 decodes in parallel: {:?}", start.elapsed());
}

/// A file Explorer has never seen cannot be in its cache, and asking must not extract one.
#[test]
fn a_new_file_has_no_cached_thumbnail() {
    let scratch = Scratch::new("cache");
    let path = scratch.copy_of("h264.mp4", Path::new("never-seen.mp4"));
    let start = Instant::now();
    let frame = backend().cached(&path, 128);
    println!(
        "cached, new file: {:?} in {:?}",
        frame.is_some(),
        start.elapsed()
    );
    assert!(frame.is_none());
}

/// Usually prints "none". To exercise the Shell cache path, first open `tests/fixtures` in
/// Explorer with large icons, then run this again: the H.264 clips should be listed with a size,
/// the rotated one portrait.
#[test]
fn report_cached_thumbnails_of_the_fixtures() {
    for clip in CLIPS {
        for max_edge in [64, 256] {
            let start = Instant::now();
            let frame = backend().cached(&fixture(clip.name), max_edge);
            let took = start.elapsed();
            let Some(frame) = frame else {
                println!("cached {:<22} at {max_edge:<3}: none ({took:?})", clip.name);
                continue;
            };
            let opaque = frame
                .rgba
                .as_chunks::<4>()
                .0
                .iter()
                .filter(|p| p[3] == 255)
                .count();
            println!(
                "cached {:<22} at {max_edge:<3}: {} x {}, {opaque} opaque pixels, black: {} ({took:?})",
                clip.name,
                frame.width,
                frame.height,
                is_nearly_black(&frame)
            );
            assert!(frame.width.max(frame.height) >= max_edge);
            assert_eq!(frame.rgba.len(), (frame.width * frame.height * 4) as usize);
            assert_eq!(
                frame.width > frame.height,
                clip.upright.0 > clip.upright.1,
                "{}: orientation",
                clip.name
            );
        }
    }
}
