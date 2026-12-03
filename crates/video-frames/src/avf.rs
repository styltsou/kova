//! macOS backend: AVFoundation, in-process.
//!
//! One short-lived `AVURLAsset` and `AVAssetImageGenerator` per request:
//!
//! ```text
//! AVURLAsset (file URL) -> AVAssetImageGenerator (track transform, maximum size)
//!     -> generateCGImagesAsynchronouslyForTimes -> CGImage -> sRGB bitmap context (RGBA)
//! ```
//!
//! The generator reads video tracks only, so no audio is decoded.
//!
//! The calling thread never waits inside AVFoundation: it waits on a channel, so it can give up
//! on `cancel` or the deadline. The completion block owns nothing but the sending half of that
//! channel and turns the borrowed `CGImage` into plain bytes before it returns, so no
//! Objective-C or Core Foundation object crosses threads and a late callback is harmless.
//!
//! Seeking: both time tolerances are infinite, which lets AVFoundation take whichever keyframe
//! is cheapest near `at_ms`. Unlike the Linux backend that keyframe may be *after* `at_ms`. A
//! zero tolerance after would give "at or before", but then the allowed window can hold no frame
//! at all (a video track that starts late), and a thumbnail does not care which side it lands on.
//!
//! Output size: `maximumSize` is a square box, so it does not matter whether AVFoundation applies
//! it before or after the track's rotation. It scales down to fit and never up. The conversion
//! applies the same rule again, so the contract holds even if AVFoundation rounds differently.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use block2::RcBlock;
use objc2::rc::{Retained, autoreleasepool};
use objc2_av_foundation::{
    AVAssetImageGenerator, AVAssetImageGeneratorResult, AVError, AVFoundationErrorDomain,
    AVURLAsset, NSValueAVFoundationExtensions,
};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGColorSpace, CGContext, CGImage, CGImageAlphaInfo,
    CGImageByteOrderInfo, CGInterpolationQuality, kCGColorSpaceSRGB,
};
use objc2_core_media::{CMTime, kCMTimePositiveInfinity};
use objc2_foundation::{
    NSArray, NSError, NSOSStatusErrorDomain, NSURL, NSUnderlyingErrorKey, NSValue,
};

use crate::{Frame, FrameBackend, FrameError, FrameRequest};

/// How often the wait loop looks at `cancel`.
const POLL: Duration = Duration::from_millis(20);
/// Give up on one request after this long (a stalled network mount, a broken demuxer).
const DEADLINE: Duration = Duration::from_secs(15);
/// `CMTime` units per second for a request given in milliseconds.
const MILLISECONDS: i32 = 1_000;
/// VideoToolbox's `kVTCouldNotFindVideoDecoderErr`, which can arrive wrapped in a generic
/// AVFoundation error.
const NO_VIDEO_DECODER_STATUS: isize = -12_906;

pub(crate) struct AvfBackend;

/// AVFoundation is part of the OS, so there is nothing that can fail to start.
pub(crate) fn backend() -> Option<Arc<dyn FrameBackend>> {
    static BACKEND: OnceLock<Arc<AvfBackend>> = OnceLock::new();
    let backend = Arc::clone(BACKEND.get_or_init(|| Arc::new(AvfBackend)));
    Some(backend)
}

impl FrameBackend for AvfBackend {
    fn cached(&self, _path: &Path, _max_edge: u32) -> Option<Frame> {
        // QuickLook is only worth adding if it measures faster than decoding, on a Mac.
        None
    }

    fn decode(
        &self,
        path: &Path,
        request: &FrameRequest,
        cancel: &AtomicBool,
    ) -> Result<Frame, FrameError> {
        if cancel.load(Ordering::Relaxed) {
            return Err(FrameError::Cancelled);
        }
        let deadline = Instant::now() + DEADLINE;
        // Worker threads have no run loop to drain autoreleased objects for them.
        autoreleasepool(|_| {
            let session = Session::new(path, request.max_edge)?;
            match session.frame_at(request.at_ms, cancel, deadline) {
                // A target past the end must still give a frame; the start always has one.
                Err(FrameError::Decode(_)) if request.at_ms > 0 => {
                    session.frame_at(0, cancel, deadline)
                }
                outcome => outcome,
            }
        })
    }
}

fn file_url(path: &Path) -> Result<Retained<NSURL>, FrameError> {
    let absolute = std::path::absolute(path).map_err(|e| FrameError::Decode(e.to_string()))?;
    // Built from the file system representation (raw bytes), never through a Rust string, so
    // spaces, `%`, `#` and names that are not valid UTF-8 are not reinterpreted.
    NSURL::from_file_path(absolute)
        .ok_or_else(|| FrameError::Decode("the path cannot be made into a file URL".into()))
}

/// The asset and its configured generator. Used only on the thread that made it.
struct Session {
    asset: Retained<AVURLAsset>,
    generator: Retained<AVAssetImageGenerator>,
    max_edge: u32,
}

impl Session {
    fn new(path: &Path, max_edge: u32) -> Result<Self, FrameError> {
        let url = file_url(path)?;
        // A zero `maximumSize` would mean "full size".
        let max_edge = max_edge.max(1);
        let edge = f64::from(max_edge);
        // SAFETY: no options dictionary is passed, so there is no generic type to get wrong.
        let asset = unsafe { AVURLAsset::URLAssetWithURL_options(&url, None) };
        // SAFETY: `asset` is a live asset; the setters get a positive size and the constant
        // positive-infinity time, both of which the properties accept without raising.
        let generator = unsafe {
            let generator = AVAssetImageGenerator::assetImageGeneratorWithAsset(&asset);
            generator.setAppliesPreferredTrackTransform(true);
            generator.setMaximumSize(CGSize {
                width: edge,
                height: edge,
            });
            generator.setRequestedTimeToleranceBefore(kCMTimePositiveInfinity);
            generator.setRequestedTimeToleranceAfter(kCMTimePositiveInfinity);
            generator
        };
        Ok(Self {
            asset,
            generator,
            max_edge,
        })
    }

    /// Asks for one image and waits for it, watching `cancel` and the deadline.
    fn frame_at(
        &self,
        at_ms: u64,
        cancel: &AtomicBool,
        deadline: Instant,
    ) -> Result<Frame, FrameError> {
        if cancel.load(Ordering::Relaxed) {
            return Err(FrameError::Cancelled);
        }
        let (sender, receiver) = mpsc::channel::<Result<Frame, FrameError>>();
        let max_edge = self.max_edge;
        let handler = RcBlock::new(sendable(
            move |_requested: CMTime,
                  image: *mut CGImage,
                  _actual: CMTime,
                  result: AVAssetImageGeneratorResult,
                  error: *mut NSError| {
                autoreleasepool(|_| {
                    // SAFETY: AVFoundation passes each pointer as null or as an object that
                    // stays alive until this block returns. Neither reference outlives it.
                    let (image, error) = unsafe { (image.as_ref(), error.as_ref()) };
                    let outcome = match (result, image) {
                        (AVAssetImageGeneratorResult::Succeeded, Some(image)) => {
                            rgba_frame(image, max_edge)
                        }
                        (AVAssetImageGeneratorResult::Cancelled, _) => Err(FrameError::Cancelled),
                        _ => Err(map_error(error)),
                    };
                    // Nobody is listening once the request has been given up.
                    let _ = sender.send(outcome);
                });
            },
        ));

        // SAFETY: the time is numeric. `handler` is a valid heap block; the method copies it
        // (as every asynchronous Cocoa API does), and its closure is `Send + Sync + 'static`,
        // so it may run and be released on any thread at any later time.
        unsafe {
            let time = CMTime::new(i64::try_from(at_ms).unwrap_or(i64::MAX), MILLISECONDS);
            let times = NSArray::from_retained_slice(&[NSValue::valueWithCMTime(time)]);
            self.generator
                .generateCGImagesAsynchronouslyForTimes_completionHandler(
                    &times,
                    RcBlock::as_ptr(&handler),
                );
        }
        // Only AVFoundation's copy is left, so a block dropped unused disconnects the channel.
        drop(handler);

        loop {
            if cancel.load(Ordering::Relaxed) {
                self.abandon();
                return Err(FrameError::Cancelled);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                self.abandon();
                return Err(FrameError::TimedOut);
            }
            match receiver.recv_timeout(POLL.min(remaining)) {
                Ok(outcome) => return outcome,
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    return Err(FrameError::Decode(
                        "AVFoundation dropped the request without an answer".into(),
                    ));
                }
            }
        }
    }

    /// Stops the work for a request nobody waits for any more. Does not wait for the callback.
    fn abandon(&self) {
        // SAFETY: both are live objects, and both methods may be called at any time.
        unsafe {
            self.generator.cancelAllCGImageGeneration();
            self.asset.cancelLoading();
        }
    }
}

/// `RcBlock` does not check this, so the compiler is asked to here.
fn sendable<F: Send + Sync + 'static>(f: F) -> F {
    f
}

/// No path or localized text goes into the message, only error domains and codes.
fn map_error(error: Option<&NSError>) -> FrameError {
    let Some(error) = error else {
        return FrameError::Decode("AVFoundation gave neither an image nor an error".into());
    };
    let underlying = error
        .userInfo()
        // SAFETY: an immutable string constant exported by Foundation.
        .objectForKey(unsafe { NSUnderlyingErrorKey })
        .and_then(|value| value.downcast::<NSError>().ok());

    if is_missing_support(error) || underlying.as_deref().is_some_and(is_missing_support) {
        return FrameError::Unsupported;
    }
    let mut message = format!("{} {}", error.domain(), error.code());
    if let Some(underlying) = underlying {
        message.push_str(&format!(
            " (underlying {} {})",
            underlying.domain(),
            underlying.code()
        ));
    }
    FrameError::Decode(message)
}

/// True when the error says this Mac has no demuxer or decoder for the file.
fn is_missing_support(error: &NSError) -> bool {
    let domain = error.domain();
    let code = error.code();
    // SAFETY: immutable string constants exported by AVFoundation and Foundation.
    let (av_domain, status_domain) = unsafe { (AVFoundationErrorDomain, NSOSStatusErrorDomain) };
    if av_domain.is_some_and(|av| *domain == *av) {
        [
            AVError::FileFormatNotRecognized,
            AVError::DecoderNotFound,
            AVError::FormatUnsupported,
        ]
        .iter()
        .any(|known| known.0 == code)
    } else {
        *domain == *status_domain && code == NO_VIDEO_DECODER_STATUS
    }
}

/// The size to draw at: longest edge at most `max_edge`, aspect kept, never upscaled.
fn fit(width: usize, height: usize, max_edge: u32) -> (usize, usize) {
    let edge = max_edge.max(1) as usize;
    let long = width.max(height);
    if long <= edge {
        return (width, height);
    }
    let scale = |side: usize| {
        let scaled = (side as u64 * edge as u64 + long as u64 / 2) / long as u64;
        (scaled as usize).max(1)
    };
    (scale(width), scale(height))
}

/// Draws the image into a tightly packed sRGB bitmap with bytes in R, G, B, A order.
fn rgba_frame(image: &CGImage, max_edge: u32) -> Result<Frame, FrameError> {
    let decode = |what: &str| FrameError::Decode(what.to_string());
    let (source_width, source_height) = (CGImage::width(Some(image)), CGImage::height(Some(image)));
    if source_width == 0 || source_height == 0 {
        return Err(decode("the frame is empty"));
    }
    let (width, height) = fit(source_width, source_height, max_edge);
    let row = width
        .checked_mul(4)
        .ok_or_else(|| decode("the frame is too large"))?;
    let length = row
        .checked_mul(height)
        .ok_or_else(|| decode("the frame is too large"))?;
    let mut rgba = vec![0_u8; length];

    // SAFETY: an immutable string constant exported by CoreGraphics.
    let space = CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB }))
        .ok_or_else(|| decode("no sRGB colour space"))?;
    // Opaque (the fourth byte is skipped), so nothing is ever premultiplied; any transparency in
    // the source lands on the zeroed, black buffer. Big-endian order puts R first in memory.
    let layout = CGImageAlphaInfo::NoneSkipLast.0 | CGImageByteOrderInfo::Order32Big.0;
    // SAFETY: `rgba` holds exactly `row * height` bytes, and the context, which is the only user
    // of the pointer, is dropped before `rgba` is read, moved or freed.
    let context = unsafe {
        CGBitmapContextCreate(
            rgba.as_mut_ptr().cast(),
            width,
            height,
            8,
            row,
            Some(&space),
            layout,
        )
    }
    .ok_or_else(|| decode("could not create a bitmap context"))?;
    CGContext::set_interpolation_quality(Some(&context), CGInterpolationQuality::High);
    CGContext::draw_image(
        Some(&context),
        CGRect {
            origin: CGPoint { x: 0.0, y: 0.0 },
            size: CGSize {
                width: width as f64,
                height: height as f64,
            },
        },
        Some(image),
    );
    drop(context);

    // The skipped byte is undefined; the contract wants opaque RGBA.
    for pixel in rgba.as_chunks_mut::<4>().0 {
        pixel[3] = u8::MAX;
    }
    let too_large = |_| decode("the frame is too large");
    Ok(Frame {
        width: u32::try_from(width).map_err(too_large)?,
        height: u32::try_from(height).map_err(too_large)?,
        rgba,
    })
}

#[cfg(test)]
mod tests {
    use super::fit;

    #[test]
    fn fit_scales_down_to_the_long_edge_and_never_up() {
        assert_eq!(fit(320, 180, 512), (320, 180));
        assert_eq!(fit(320, 180, 320), (320, 180));
        assert_eq!(fit(320, 180, 100), (100, 56));
        assert_eq!(fit(180, 320, 100), (56, 100));
        assert_eq!(fit(4_000, 2, 100), (100, 1));
        assert_eq!(fit(10, 10, 0), (1, 1));
    }
}
