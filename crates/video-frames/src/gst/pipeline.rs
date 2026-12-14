//! The pipeline: building it, driving it to a frame, and the probes that shape it.

use std::cell::Cell;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app as gst_app;

use crate::{Frame, FrameError, FrameRequest};

use super::decoder_hold::{DECODER_HELD, DecoderHold};
use super::frame::frame_from_sample;

/// How often a wait loop looks at `cancel`.
const POLL: Duration = Duration::from_millis(50);
/// Give up on one request after this long (a stalled network mount, a broken demuxer).
pub(super) const DEADLINE: Duration = Duration::from_secs(15);
/// Name of the bus message that says the stream ended before a sought decoder gave a picture.
const ENDED_EARLY: &str = "kova-ended-early";
/// Owns the pipeline and sets it to NULL on every path out, including errors and cancel.
pub(super) struct Pipeline {
    pub(super) pipeline: gst::Pipeline,
    sink: gst_app::AppSink,
    at_ms: u64,
    /// Present when there is a seek to make before the preroll.
    hold: Option<Arc<DecoderHold>>,
    /// Set when the stream ended too soon for that seek.
    pub(super) ended_early: Cell<bool>,
}

/// When a pipeline seeks.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Seeking {
    early: bool,
}

impl Seeking {
    /// From a held decoder, where the file allows it.
    pub(super) const EARLY: Self = Self { early: true };
    pub(super) const AFTER_PREROLL: Self = Self { early: false };
}
/// What the pipeline did next.
pub(super) enum Progress {
    /// ASYNC_DONE: a preroll finished, after a state change or a flushing seek.
    Prerolled,
    /// A video decoder is held at this sink pad, with nothing decoded yet.
    DecoderHeld(gst::Pad),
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
    pub(super) fn new(
        uri: &str,
        request: &FrameRequest,
        seeking: Seeking,
    ) -> Result<Self, FrameError> {
        let edge = i32::try_from(request.max_edge.max(1)).unwrap_or(i32::MAX);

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
        let hold = (seeking.early && request.at_ms > 0).then(Arc::<DecoderHold>::default);
        let watcher = hold.clone();
        let bus = pipeline
            .bus()
            .ok_or_else(|| FrameError::Decode("pipeline has no bus".into()))?;
        pipeline.connect_deep_element_added(move |_, _, element| {
            thread_within_frames(element);
            skip_picture_gaps(element);
            if let Some(hold) = &watcher {
                hold.watch(element, &bus);
            }
        });
        // From here on the guard owns the pipeline, so every early return sets it to NULL.
        let this = Self {
            pipeline,
            sink: sink.clone(),
            at_ms: request.at_ms,
            hold,
            ended_early: Cell::new(false),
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

    pub(super) fn run(&self, cancel: &AtomicBool) -> Result<Frame, FrameError> {
        let deadline = Instant::now() + DEADLINE;
        let bus = self
            .pipeline
            .bus()
            .ok_or_else(|| FrameError::Decode("pipeline has no bus".into()))?;

        if self.pipeline.set_state(gst::State::Paused).is_err() {
            return Err(self.bus_failure(&bus));
        }

        let mut sought = false;
        while let Progress::DecoderHeld(pad) = self.wait(&bus, cancel, deadline)? {
            if self.video_streams() <= 1 {
                let duration = pad.peer_query_duration::<gst::ClockTime>();
                // In place before the seek, which sets the data moving again.
                let guard = stop_end_of_stream(&pad, &bus);
                sought = pad.push_event(seek_event(self.at_ms, duration));
                if let (false, Some(guard)) = (sought, guard) {
                    pad.remove_probe(guard);
                }
            }
            if !sought {
                self.release(&pad);
            }
        }

        // Not sought from a held decoder: seek the prerolled pipeline.
        if self.at_ms > 0 && !sought {
            if let Some(hold) = &self.hold {
                hold.disarm();
            }
            let duration = self.pipeline.query_duration::<gst::ClockTime>();
            // A file that cannot seek still has its first frame prerolled; use that.
            if self.pipeline.send_event(seek_event(self.at_ms, duration)) {
                // A decoder may have been held just before `disarm`.
                while let Progress::DecoderHeld(pad) = self.wait(&bus, cancel, deadline)? {
                    self.release(&pad);
                }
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

    fn release(&self, held: &gst::Pad) {
        if let Some(hold) = &self.hold {
            hold.release(held);
        }
    }

    /// How many video streams the file's demuxers expose. A demuxer adds all its pads before it
    /// hands out any data, so the count is complete once a decoder has been handed some.
    fn video_streams(&self) -> usize {
        self.pipeline
            .iterate_recurse()
            .into_iter()
            .filter_map(Result::ok)
            .filter(|element| {
                element
                    .factory()
                    .is_some_and(|factory| factory.klass().contains("Demux"))
            })
            .flat_map(|demuxer| demuxer.src_pads())
            .filter(|pad| pad.current_caps().is_some_and(|caps| is_picture(&caps)))
            .count()
    }

    /// Waits for the pipeline to preroll or for a decoder to be held, checking `cancel` every
    /// 50 ms.
    pub(super) fn wait(
        &self,
        bus: &gst::Bus,
        cancel: &AtomicBool,
        deadline: Instant,
    ) -> Result<Progress, FrameError> {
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
                    gst::MessageType::Application,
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
                        return Ok(Progress::Prerolled);
                    }
                }
                gst::MessageView::Application(application) => {
                    let Some(name) = application.structure().map(|s| s.name().as_str()) else {
                        continue;
                    };
                    if name == ENDED_EARLY {
                        self.ended_early.set(true);
                        return Err(FrameError::Decode("the video ended before a frame".into()));
                    }
                    let pad = message.src().and_then(|src| src.downcast_ref::<gst::Pad>());
                    if let (DECODER_HELD, Some(pad)) = (name, pad) {
                        return Ok(Progress::DecoderHeld(pad.clone()));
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

/// Called for every element the pipeline creates. Removes gap markers from a demuxer's picture
/// streams, whose pads qtdemux and matroskademux both name `video_N`.
fn skip_picture_gaps(element: &gst::Element) {
    let is_demuxer = element
        .factory()
        .is_some_and(|factory| factory.klass().contains("Demux"));
    if !is_demuxer {
        return;
    }
    element.connect_pad_added(|_, pad| {
        if !pad.name().starts_with("video") {
            return;
        }
        pad.add_probe(gst::PadProbeType::EVENT_DOWNSTREAM, |_, info| {
            match info.event().map(|event| event.type_()) {
                Some(gst::EventType::Gap) => gst::PadProbeReturn::Drop,
                _ => gst::PadProbeReturn::Ok,
            }
        });
    });
}

/// Keeps the end of the stream from the decoder behind `sink`, and reports it. While the pipeline
/// has not prerolled, the end can only get that far if the decoder has given no picture yet: one
/// that has is blocked handing it on.
fn stop_end_of_stream(sink: &gst::Pad, bus: &gst::Bus) -> Option<gst::PadProbeId> {
    let bus = bus.clone();
    sink.add_probe(gst::PadProbeType::EVENT_DOWNSTREAM, move |_, info| {
        let ends = info
            .event()
            .is_some_and(|e| e.type_() == gst::EventType::Eos);
        if !ends {
            return gst::PadProbeReturn::Ok;
        }
        let ended = gst::Structure::new_empty(ENDED_EARLY);
        let _ = bus.post(gst::message::Application::new(ended));
        gst::PadProbeReturn::Drop
    })
}

/// A flushing seek to the keyframe at or before `at_ms`, kept inside a known `duration`.
fn seek_event(at_ms: u64, duration: Option<gst::ClockTime>) -> gst::Event {
    // Capped (at about 49 days) because ClockTime panics outside its nanosecond range.
    let mut target = gst::ClockTime::from_mseconds(at_ms.min(u64::from(u32::MAX)));
    if let Some(duration) = duration {
        // Past the end there is no frame to find; land on the last keyframe instead.
        if target >= duration {
            target = duration.saturating_sub(gst::ClockTime::from_mseconds(1));
        }
    }
    gst::event::Seek::new(
        1.0,
        gst::SeekFlags::FLUSH | gst::SeekFlags::KEY_UNIT | gst::SeekFlags::SNAP_BEFORE,
        gst::SeekType::Set,
        target,
        gst::SeekType::None,
        gst::ClockTime::NONE,
    )
}

/// Caps of a video or still-picture stream (MJPEG tracks are `image/jpeg`).
fn is_picture(caps: &gst::Caps) -> bool {
    caps.structure(0)
        .is_some_and(|s| s.name().starts_with("video/") || s.name().starts_with("image/"))
}

pub(super) fn is_video_decoder(element: &gst::Element) -> bool {
    element.factory().is_some_and(|factory| {
        let klass = factory.klass();
        klass.contains("Decoder") && (klass.contains("Video") || klass.contains("Image"))
    })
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
