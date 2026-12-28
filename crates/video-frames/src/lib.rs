//! Decode one thumbnail frame from a video file with the OS's own video framework.
//!
//! One interface ([`FrameBackend`]) and one backend per OS: GStreamer on Linux (`gst.rs`),
//! Media Foundation on Windows (`mf.rs`) and AVFoundation on macOS (`avf.rs`). On any other OS
//! [`platform_backend`] returns `None`, and so it does without the `native` feature, which leaves
//! every backend out of the build. This crate depends on nothing in Kova and never on Tauri.

use std::fmt;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

#[cfg(all(target_os = "macos", feature = "native"))]
mod avf;
#[cfg(all(target_os = "linux", feature = "native"))]
mod gst;
#[cfg(all(windows, feature = "native"))]
mod mf;
/// Pixel-buffer helpers for the Windows backend; also built for tests so they run anywhere.
#[cfg(any(all(windows, feature = "native"), test))]
mod pixels;

/// One decoded frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub width: u32,
    pub height: u32,
    /// Upright (rotation applied), tightly packed, `width * height * 4`.
    pub rgba: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameRequest {
    /// Seek target; the backend returns the nearest keyframe at or before it.
    pub at_ms: u64,
    /// Longest edge of the returned frame, never upscaled.
    pub max_edge: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FrameError {
    /// The framework cannot handle this file (no decoder or demuxer for it).
    Unsupported,
    /// The file could not be read or decoded.
    Decode(String),
    TimedOut,
    Cancelled,
}

impl fmt::Display for FrameError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unsupported => f.write_str("no decoder for this video"),
            Self::Decode(message) => write!(f, "could not decode a video frame: {message}"),
            Self::TimedOut => f.write_str("decoding a video frame timed out"),
            Self::Cancelled => f.write_str("decoding a video frame was cancelled"),
        }
    }
}

impl std::error::Error for FrameError {}

pub trait FrameBackend: Send + Sync {
    /// The OS's own cached thumbnail, if one exists and is at least `max_edge` on its long side.
    /// Must not decode anything. Linux returns None: gallery-core already reads freedesktop.
    fn cached(&self, path: &Path, max_edge: u32) -> Option<Frame>;
    /// Decode one keyframe. No audio is decoded. Must return within ~100 ms of `cancel` being set.
    fn decode(
        &self,
        path: &Path,
        request: &FrameRequest,
        cancel: &AtomicBool,
    ) -> Result<Frame, FrameError>;
}

/// The version of the system GStreamer (major, minor, micro). Needs no initialization, so it can
/// be asked before anything else runs.
#[cfg(all(target_os = "linux", feature = "native"))]
pub fn gstreamer_version() -> (u32, u32, u32) {
    let (major, minor, micro, _) = gstreamer::version();
    (major, minor, micro)
}

/// Whether the decoder GStreamer ranks first for H.264 is a hardware one: what WebKitGTK's player
/// will use for most videos. None when GStreamer cannot start or has no H.264 decoder. Starts
/// GStreamer in the calling process (about 10 ms with a current registry; much longer the first
/// time after plugins change, while the registry is rebuilt).
#[cfg(all(target_os = "linux", feature = "native"))]
pub fn h264_decoder_is_hardware() -> Option<bool> {
    gst::h264_decoder_is_hardware()
}

/// The backend for this OS, or None when the framework is missing or fails to start (for
/// example GStreamer not installed), or left out of the build (no `native` feature). Cheap to call more than once; initializes once.
pub fn platform_backend() -> Option<Arc<dyn FrameBackend>> {
    #[cfg(all(target_os = "linux", feature = "native"))]
    {
        gst::backend()
    }
    #[cfg(all(windows, feature = "native"))]
    {
        mf::backend()
    }
    #[cfg(all(target_os = "macos", feature = "native"))]
    {
        avf::backend()
    }
    #[cfg(not(all(
        any(target_os = "linux", windows, target_os = "macos"),
        feature = "native"
    )))]
    {
        None
    }
}

/// 10% of the duration, capped at 3,000 ms; 0 when the duration is unknown.
pub fn pick_time_ms(duration_ms: Option<u64>) -> u64 {
    duration_ms.map_or(0, |duration| (duration / 10).min(3_000))
}

/// True when the mean luma is under 16 of 255 (fade-ins, lens caps). An empty frame is not
/// "nearly black": there is nothing to judge.
pub fn is_nearly_black(frame: &Frame) -> bool {
    let (pixels, _) = frame.rgba.as_chunks::<4>();
    let count = pixels.len() as u64;
    if count == 0 {
        return false;
    }
    // Rec. 601 luma in integer math, scaled by 1000.
    let sum: u64 = pixels
        .iter()
        .map(|p| 299 * u64::from(p[0]) + 587 * u64::from(p[1]) + 114 * u64::from(p[2]))
        .sum();
    sum / count < 16 * 1000
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(width: u32, height: u32, rgb: [u8; 3]) -> Frame {
        let rgba = (0..width * height)
            .flat_map(|_| [rgb[0], rgb[1], rgb[2], 255])
            .collect();
        Frame {
            width,
            height,
            rgba,
        }
    }

    #[test]
    fn pick_time_is_ten_percent_capped_at_three_seconds() {
        assert_eq!(pick_time_ms(None), 0);
        assert_eq!(pick_time_ms(Some(0)), 0);
        assert_eq!(pick_time_ms(Some(9)), 0);
        assert_eq!(pick_time_ms(Some(1_000)), 100);
        assert_eq!(pick_time_ms(Some(29_999)), 2_999);
        assert_eq!(pick_time_ms(Some(30_000)), 3_000);
        assert_eq!(pick_time_ms(Some(3_600_000)), 3_000);
        assert_eq!(pick_time_ms(Some(u64::MAX)), 3_000);
    }

    #[test]
    fn black_and_near_black_frames_are_nearly_black() {
        assert!(is_nearly_black(&solid(4, 4, [0, 0, 0])));
        assert!(is_nearly_black(&solid(4, 4, [15, 15, 15])));
    }

    #[test]
    fn the_threshold_is_a_mean_luma_of_16() {
        assert!(!is_nearly_black(&solid(4, 4, [16, 16, 16])));
        assert!(!is_nearly_black(&solid(4, 4, [128, 128, 128])));
        assert!(!is_nearly_black(&solid(4, 4, [255, 255, 255])));
    }

    #[test]
    fn luma_weights_green_most_and_blue_least() {
        // Pure blue at full strength has luma ~29, green ~150, red ~76.
        assert!(!is_nearly_black(&solid(2, 2, [0, 0, 255])));
        assert!(is_nearly_black(&solid(2, 2, [0, 0, 130])));
        assert!(!is_nearly_black(&solid(2, 2, [0, 30, 0])));
    }

    #[test]
    fn the_mean_decides_not_a_single_bright_pixel() {
        let mut frame = solid(10, 10, [0, 0, 0]);
        frame.rgba[0..4].copy_from_slice(&[255, 255, 255, 255]);
        assert!(is_nearly_black(&frame));
        // Half white is clearly not black.
        for pixel in frame.rgba.as_chunks_mut::<4>().0.iter_mut().take(50) {
            *pixel = [255, 255, 255, 255];
        }
        assert!(!is_nearly_black(&frame));
    }

    #[test]
    fn an_empty_frame_is_not_nearly_black() {
        let frame = Frame {
            width: 0,
            height: 0,
            rgba: Vec::new(),
        };
        assert!(!is_nearly_black(&frame));
    }
}
