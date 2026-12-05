//! Linux backend: GStreamer, in-process.
//!
//! One short-lived pipeline per request:
//!
//! ```text
//! uridecodebin (caps=video/x-raw, software decoders) -> videoscale
//!     -> capsfilter (width/height in [1, max_edge], square pixels) -> videoflip (auto)
//!     -> videoconvert -> appsink (RGBA)
//! ```
//!
//! Audio and subtitle streams never match the video-only `caps`, so decodebin exposes no pad for
//! them and nothing is linked or decoded for them.
//!
//! Software decoders only: one keyframe at thumbnail size decodes in tens of milliseconds, while a
//! hardware decoder opens a GPU device per pipeline and hands back GPU memory that has to be
//! copied out again. Playback in the webview still uses hardware decoding.
//!
//! libav decoders thread inside a frame, not across frames. Across frames, their default, they keep
//! one picture per core in flight and decode all of them before the first comes out: for two 4K
//! HEVC clips at once that was 1.7 GB on 16 cores, against 0.7 GB and half the time this way.
//!
//! Scaling comes first, so the colour conversion and the flip work on the small frame (about
//! 30 ms less per 4K frame than converting first).
//!
//! Output size: the capsfilter does not name a size, it gives a box (`width` and `height` each in
//! `[1, max_edge]`). `videoscale` fixates a range to the value closest to its input while keeping
//! the display aspect ratio, so the frame is scaled down to fit the box, never up. The box is
//! square, so the rotation `videoflip` applies afterwards keeps the frame inside it.
//! The real size is read from the caps of the pulled sample, so no source dimensions have to be
//! known in advance (they can change when the rotation tag arrives after the first caps).

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app as gst_app;
use gstreamer_video as gst_video;
use gstreamer_video::VideoFrameExt;

use crate::{Frame, FrameBackend, FrameError, FrameRequest};

/// How often a wait loop looks at `cancel`.
const POLL: Duration = Duration::from_millis(50);
/// Give up on one request after this long (a stalled network mount, a broken demuxer).
const DEADLINE: Duration = Duration::from_secs(15);

pub(crate) struct GstBackend;

/// Initializes GStreamer on first use. `None` when GStreamer cannot start.
pub(crate) fn backend() -> Option<Arc<dyn FrameBackend>> {
    static BACKEND: OnceLock<Option<Arc<GstBackend>>> = OnceLock::new();
    BACKEND
        .get_or_init(|| gst::init().ok().map(|()| Arc::new(GstBackend)))
        .clone()
        .map(|backend| backend as Arc<dyn FrameBackend>)
}

impl FrameBackend for GstBackend {
    fn cached(&self, _path: &Path, _max_edge: u32) -> Option<Frame> {
        // gallery-core already reads the freedesktop thumbnail cache.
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
        let uri = file_uri(path)?;
        let pipeline = Pipeline::new(&uri, request.max_edge)?;
        pipeline.run(request.at_ms, cancel)
    }
}

fn file_uri(path: &Path) -> Result<String, FrameError> {
    let absolute = std::path::absolute(path).map_err(|e| FrameError::Decode(e.to_string()))?;
    gst::glib::filename_to_uri(absolute, None)
        .map(|uri| uri.to_string())
        .map_err(|e| FrameError::Decode(e.to_string()))
}

/// Owns the pipeline and sets it to NULL on every path out, including errors and cancel.
struct Pipeline {
    pipeline: gst::Pipeline,
    sink: gst_app::AppSink,
}

impl Drop for Pipeline {
    fn drop(&mut self) {
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

fn make(factory: &str) -> Result<gst::Element, FrameError> {
    gst::ElementFactory::make(factory)
        .build()
        .map_err(|_| FrameError::Unsupported)
}

impl Pipeline {
    fn new(uri: &str, max_edge: u32) -> Result<Self, FrameError> {
        let edge = i32::try_from(max_edge.max(1)).unwrap_or(i32::MAX);

        let source = gst::ElementFactory::make("uridecodebin")
            .property("uri", uri)
            .property("caps", gst::Caps::builder("video/x-raw").build())
            .property("force-sw-decoders", true)
            .build()
            .map_err(|_| FrameError::Unsupported)?;
        let flip = gst::ElementFactory::make("videoflip")
            .property_from_str("video-direction", "auto")
            .build()
            .map_err(|_| FrameError::Unsupported)?;
        let convert = make("videoconvert")?;
        // Without borders: when the scaled height is not a whole number, videoscale would keep the
        // exact aspect ratio by painting a black line along one edge.
        let scale = gst::ElementFactory::make("videoscale")
            .property("add-borders", false)
            .build()
            .map_err(|_| FrameError::Unsupported)?;
        let fit = gst::ElementFactory::make("capsfilter")
            .property(
                "caps",
                gst::Caps::builder("video/x-raw")
                    .field("width", gst::IntRange::new(1, edge))
                    .field("height", gst::IntRange::new(1, edge))
                    .field("pixel-aspect-ratio", gst::Fraction::new(1, 1))
                    .build(),
            )
            .build()
            .map_err(|_| FrameError::Unsupported)?;
        let sink = gst_app::AppSink::builder()
            .caps(
                &gst::Caps::builder("video/x-raw")
                    .field("format", "RGBA")
                    .build(),
            )
            .max_buffers(1)
            .drop(true)
            .sync(false)
            .build();

        let pipeline = gst::Pipeline::new();
        pipeline.connect_deep_element_added(|_, _, element| thread_within_frames(element));
        // From here on the guard owns the pipeline, so every early return sets it to NULL.
        let this = Self {
            pipeline,
            sink: sink.clone(),
        };
        this.pipeline
            .add_many([&source, &scale, &fit, &flip, &convert, sink.upcast_ref()])
            .map_err(|e| FrameError::Decode(e.to_string()))?;
        gst::Element::link_many([&scale, &fit, &flip, &convert, sink.upcast_ref()])
            .map_err(|e| FrameError::Decode(e.to_string()))?;

        let scale_sink = scale
            .static_pad("sink")
            .ok_or_else(|| FrameError::Decode("videoscale has no sink pad".into()))?;
        source.connect_pad_added(move |_, pad| {
            if scale_sink.is_linked() {
                return;
            }
            let caps = pad.current_caps().unwrap_or_else(|| pad.query_caps(None));
            let is_video = caps
                .structure(0)
                .is_some_and(|s| s.name().starts_with("video/"));
            if is_video {
                let _ = pad.link(&scale_sink);
            }
        });
        Ok(this)
    }

    fn run(&self, at_ms: u64, cancel: &AtomicBool) -> Result<Frame, FrameError> {
        let deadline = Instant::now() + DEADLINE;
        let bus = self
            .pipeline
            .bus()
            .ok_or_else(|| FrameError::Decode("pipeline has no bus".into()))?;

        if self.pipeline.set_state(gst::State::Paused).is_err() {
            return Err(self.bus_failure(&bus));
        }
        self.wait_async_done(&bus, cancel, deadline)?;

        if at_ms > 0 {
            // Capped (at about 49 days) because ClockTime panics outside its nanosecond range.
            let mut target = gst::ClockTime::from_mseconds(at_ms.min(u64::from(u32::MAX)));
            if let Some(duration) = self.pipeline.query_duration::<gst::ClockTime>() {
                // Past the end there is no frame to find; land on the last keyframe instead.
                if target >= duration {
                    target = duration.saturating_sub(gst::ClockTime::from_mseconds(1));
                }
            }
            let flags =
                gst::SeekFlags::FLUSH | gst::SeekFlags::KEY_UNIT | gst::SeekFlags::SNAP_BEFORE;
            // A file that cannot seek still has its first frame prerolled; use that.
            if self.pipeline.seek_simple(flags, target).is_ok() {
                self.wait_async_done(&bus, cancel, deadline)?;
            }
        }

        if cancel.load(Ordering::Relaxed) {
            return Err(FrameError::Cancelled);
        }
        let sample = self
            .sink
            .try_pull_preroll(gst::ClockTime::from_mseconds(500))
            .ok_or_else(|| FrameError::Decode("the video produced no frame".into()))?;
        frame_from_sample(&sample)
    }

    /// Waits for the pipeline's next ASYNC_DONE (preroll finished, after a state change or a
    /// flushing seek), checking `cancel` every 50 ms.
    fn wait_async_done(
        &self,
        bus: &gst::Bus,
        cancel: &AtomicBool,
        deadline: Instant,
    ) -> Result<(), FrameError> {
        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err(FrameError::Cancelled);
            }
            if Instant::now() >= deadline {
                return Err(FrameError::TimedOut);
            }
            let Some(message) = bus.timed_pop_filtered(
                gst::ClockTime::from_mseconds(POLL.as_millis() as u64),
                &[
                    gst::MessageType::AsyncDone,
                    gst::MessageType::Error,
                    gst::MessageType::Eos,
                ],
            ) else {
                if self.a_demuxer_gave_up() {
                    return Err(FrameError::Decode("the file has no playable stream".into()));
                }
                continue;
            };
            match message.view() {
                gst::MessageView::AsyncDone(_) => {
                    if message.src() == Some(self.pipeline.upcast_ref::<gst::Object>()) {
                        return Ok(());
                    }
                }
                gst::MessageView::Error(error) => return Err(map_error(error)),
                gst::MessageView::Eos(_) => {
                    return Err(FrameError::Decode("the video ended before a frame".into()));
                }
                _ => {}
            }
        }
    }

    /// True when a demuxer stopped reading before it exposed any stream, so nothing can ever
    /// preroll.
    ///
    /// The demuxer posts an error when this happens, but decodebin drops errors an element posts
    /// while decodebin is still setting that element to PAUSED. A pull-mode demuxer reads on its
    /// own thread from the moment it is activated, so on a small broken file (a truncated MP4 with
    /// no index) it can fail inside that window. The error is then lost and only the deadline
    /// would end the wait. A demuxer that is still reading, even slowly, keeps its task started,
    /// so this does not fire on a slow disk or a stalled network mount.
    fn a_demuxer_gave_up(&self) -> bool {
        self.pipeline
            .iterate_recurse()
            .into_iter()
            .filter_map(Result::ok)
            .any(|element| {
                element.num_src_pads() == 0
                    && element.sink_pads().iter().any(|pad| {
                        pad.mode() == gst::PadMode::Pull
                            && pad.task_state() == gst::TaskState::Paused
                    })
            })
    }

    /// The reason a state change failed outright: the error already posted on the bus, if any.
    fn bus_failure(&self, bus: &gst::Bus) -> FrameError {
        match bus.pop_filtered(&[gst::MessageType::Error]) {
            Some(message) => match message.view() {
                gst::MessageView::Error(error) => map_error(error),
                _ => FrameError::Decode("the video pipeline failed to start".into()),
            },
            None => FrameError::Decode("the video pipeline failed to start".into()),
        }
    }
}

/// Called for every element the pipeline creates, before it opens its codec.
fn thread_within_frames(element: &gst::Element) {
    let is_libav = element
        .factory()
        .is_some_and(|factory| factory.name().starts_with("avdec_"));
    if is_libav && element.find_property("thread-type").is_some() {
        element.set_property_from_str("thread-type", "slice");
    }
}

fn map_error(error: &gst::message::Error) -> FrameError {
    let err = error.error();
    let missing = err.matches(gst::CoreError::MissingPlugin)
        || err.matches(gst::StreamError::CodecNotFound)
        || err.matches(gst::StreamError::TypeNotFound);
    if missing {
        FrameError::Unsupported
    } else {
        FrameError::Decode(err.message().to_string())
    }
}

/// Copies the RGBA plane into a tightly packed buffer (rows may be padded to a stride).
fn frame_from_sample(sample: &gst::Sample) -> Result<Frame, FrameError> {
    let decode = |what: &str| FrameError::Decode(what.to_string());
    let caps = sample
        .caps()
        .ok_or_else(|| decode("the frame has no caps"))?;
    let info = gst_video::VideoInfo::from_caps(caps).map_err(|e| decode(&e.to_string()))?;
    let buffer = sample
        .buffer()
        .ok_or_else(|| decode("the frame has no data"))?;
    let frame = gst_video::VideoFrameRef::from_buffer_ref_readable(buffer, &info)
        .map_err(|e| decode(&e.to_string()))?;

    let (width, height) = (frame.width() as usize, frame.height() as usize);
    let stride = usize::try_from(frame.plane_stride()[0]).map_err(|_| decode("bad stride"))?;
    let data = frame.plane_data(0).map_err(|e| decode(&e.to_string()))?;
    let row = width * 4;
    if width == 0 || height == 0 || stride < row || data.len() < stride * (height - 1) + row {
        return Err(decode("the frame has an unexpected layout"));
    }

    let mut rgba = Vec::with_capacity(row * height);
    for y in 0..height {
        rgba.extend_from_slice(&data[y * stride..y * stride + row]);
    }
    Ok(Frame {
        width: width as u32,
        height: height as u32,
        rgba,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn libav_decoders_do_not_thread_across_frames() {
        gst::init().expect("GStreamer");
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/h264.mp4");
        let pipeline = Pipeline::new(&file_uri(&fixture).expect("uri"), 256).expect("pipeline");
        let bus = pipeline.pipeline.bus().expect("bus");
        pipeline
            .pipeline
            .set_state(gst::State::Paused)
            .expect("preroll starts");
        pipeline
            .wait_async_done(&bus, &AtomicBool::new(false), Instant::now() + DEADLINE)
            .expect("preroll");

        let thread_types: Vec<String> = pipeline
            .pipeline
            .iterate_recurse()
            .into_iter()
            .filter_map(Result::ok)
            .filter(|element| {
                element
                    .factory()
                    .is_some_and(|factory| factory.name().starts_with("avdec_"))
            })
            // Audio decoders have no threading to choose.
            .filter(|element| element.find_property("thread-type").is_some())
            .map(|element| {
                element
                    .property_value("thread-type")
                    .serialize()
                    .expect("flags")
            })
            .map(|value| value.to_string())
            .collect();

        // Another H.264 decoder may outrank libav's on this machine; then there is nothing to set.
        for thread_type in thread_types {
            assert!(thread_type.eq_ignore_ascii_case("slice"), "{thread_type}");
        }
    }
}
