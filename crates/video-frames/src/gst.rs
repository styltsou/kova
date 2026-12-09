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
//! Seeking happens before the pipeline prerolls. Prerolling needs a decoded picture, so seeking
//! afterwards would decode the first frame of the file only to throw it away (tens of
//! milliseconds at 4K). Instead the video decoder is held at its first compressed buffer, when the
//! demuxer already knows the duration and can seek, and the seek is sent upstream from there. The
//! flush releases the decoder, and the keyframe at the target is the first thing it decodes. A
//! file that cannot be handled that way is prerolled first and sought afterwards: one with several
//! video tracks (which of them gets linked would then be down to timing), one the demuxer refuses
//! to seek, and one that prerolls without its decoder being handed anything.
//!
//! Gap markers are removed where a demuxer hands out pictures. A demuxer sends one where a stream
//! has nothing yet, as in a file whose picture starts seconds after its sound, and the pipeline
//! would preroll on it with no picture to show. Matroska's also reach the parser before it has seen
//! any data, which for VP9 ends in a failed negotiation. Without them the pipeline waits for the
//! first picture there is.
//!
//! The end of the stream must not reach a decoder that was sought this way. It would make the
//! decoder give up the pictures it holds, and in GStreamer's libav plugin (seen with 1.28.2) a
//! pipeline closing during that, as on cancel, crashes the process. So where the stream ends before
//! the first picture is out (a clip with a frame or two after the keyframe, a truncated file), the
//! end is stopped at the decoder and the file is decoded again, prerolled first.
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

use std::cell::Cell;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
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
/// Name of the bus message that says a video decoder is being held at its first buffer.
const DECODER_HELD: &str = "kova-decoder-held";
/// Name of the bus message that says the stream ended before a sought decoder gave a picture.
const ENDED_EARLY: &str = "kova-ended-early";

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
        let pipeline = Pipeline::new(&uri, request, Seeking::EARLY)?;
        let result = pipeline.run(cancel);
        if !pipeline.ended_early.get() {
            return result;
        }
        drop(pipeline);
        // The early end says nothing about the file, so a cancelled request must not report it.
        if cancel.load(Ordering::Relaxed) {
            return Err(FrameError::Cancelled);
        }
        Pipeline::new(&uri, request, Seeking::AFTER_PREROLL)?.run(cancel)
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
    at_ms: u64,
    /// Present when there is a seek to make before the preroll.
    hold: Option<Arc<DecoderHold>>,
    /// Set when the stream ended too soon for that seek.
    ended_early: Cell<bool>,
}

/// When a pipeline seeks.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Seeking {
    early: bool,
}

impl Seeking {
    /// From a held decoder, where the file allows it.
    const EARLY: Self = Self { early: true };
    const AFTER_PREROLL: Self = Self { early: false };
}

/// Stops the first video decoder that is handed data, before it decodes any of it.
#[derive(Default)]
struct DecoderHold {
    /// Set by the first decoder to reach its first buffer. Every other buffer passes.
    taken: AtomicBool,
    /// The blocking probe of each video decoder, so that a held one can be let go.
    probes: Mutex<Vec<(gst::Pad, gst::PadProbeId)>>,
}

impl DecoderHold {
    /// Called for every element the pipeline creates, before it is linked.
    fn watch(self: &Arc<Self>, element: &gst::Element, bus: &gst::Bus) {
        if !is_video_decoder(element) {
            return;
        }
        let Some(pad) = element.static_pad("sink") else {
            return;
        };
        // Weak: the pad owns the probe, and `probes` owns the pad.
        let hold = Arc::downgrade(self);
        let bus = bus.clone();
        let probe = pad.add_probe(
            gst::PadProbeType::BLOCK | gst::PadProbeType::BUFFER,
            move |pad, _| {
                let first = hold
                    .upgrade()
                    .is_some_and(|hold| !hold.taken.swap(true, Ordering::SeqCst));
                if !first {
                    return gst::PadProbeReturn::Remove;
                }
                let message =
                    gst::message::Application::builder(gst::Structure::new_empty(DECODER_HELD))
                        .src(pad)
                        .build();
                match bus.post(message) {
                    // Stays blocked until the seek flushes the pad, or the probe is removed.
                    Ok(()) => gst::PadProbeReturn::Ok,
                    Err(_) => gst::PadProbeReturn::Remove,
                }
            },
        );
        if let (Some(probe), Ok(mut probes)) = (probe, self.probes.lock()) {
            probes.push((pad, probe));
        }
    }

    /// No decoder that is not already held will be.
    fn disarm(&self) {
        self.taken.store(true, Ordering::SeqCst);
    }

    /// Lets a held decoder carry on without a seek. Only a probe that is holding may be removed
    /// here: the others remove themselves.
    fn release(&self, held: &gst::Pad) {
        let Ok(mut probes) = self.probes.lock() else {
            return;
        };
        if let Some(index) = probes.iter().position(|(pad, _)| pad == held) {
            let (pad, probe) = probes.swap_remove(index);
            pad.remove_probe(probe);
        }
    }
}

/// What the pipeline did next.
enum Progress {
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
    fn new(uri: &str, request: &FrameRequest, seeking: Seeking) -> Result<Self, FrameError> {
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

    fn run(&self, cancel: &AtomicBool) -> Result<Frame, FrameError> {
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
    fn wait(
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

fn is_video_decoder(element: &gst::Element) -> bool {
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

/// One video decoder that takes H.264, as the registry describes it.
#[derive(Debug, Clone, Copy)]
struct Decoder<'a> {
    name: &'a str,
    rank: i32,
    klass: &'a str,
}

/// Whether the decoder playback would pick, by rank and then by name as decodebin orders them, is
/// a hardware one. Legacy `vaapi*` decoders do not count: WebKitGTK leaves them out unless
/// `WEBKIT_GST_ENABLE_LEGACY_VAAPI` is set.
fn first_is_hardware<'a>(decoders: impl IntoIterator<Item = Decoder<'a>>) -> Option<bool> {
    decoders
        .into_iter()
        .filter(|decoder| !decoder.name.starts_with("vaapi"))
        .max_by(|a, b| a.rank.cmp(&b.rank).then_with(|| b.name.cmp(a.name)))
        .map(|decoder| decoder.klass.split('/').any(|part| part == "Hardware"))
}

/// See [`crate::h264_decoder_is_hardware`].
pub(crate) fn h264_decoder_is_hardware() -> Option<bool> {
    gst::init().ok()?;
    let caps = gst::Caps::builder("video/x-h264")
        .field("stream-format", "avc")
        .field("alignment", "au")
        .build();
    // decodebin only plugs decoders from MARGINAL up, so a rank lowered to NONE drops out here too.
    let factories = gst::ElementFactory::factories_with_type(
        gst::ElementFactoryType::DECODER | gst::ElementFactoryType::MEDIA_VIDEO,
        gst::Rank::MARGINAL,
    );
    let decoders: Vec<_> = factories
        .iter()
        .filter(|factory| factory.can_sink_any_caps(&caps))
        .map(|factory| {
            (
                factory.name().to_string(),
                i32::from(factory.rank()),
                factory
                    .metadata(gst::ELEMENT_METADATA_KLASS)
                    .unwrap_or_default()
                    .to_owned(),
            )
        })
        .collect();
    first_is_hardware(decoders.iter().map(|(name, rank, klass)| Decoder {
        name,
        rank: *rank,
        klass,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decoder(name: &'static str, rank: i32, klass: &'static str) -> Decoder<'static> {
        Decoder { name, rank, klass }
    }

    #[test]
    fn the_highest_ranked_h264_decoder_decides() {
        let software = decoder("avdec_h264", 256, "Codec/Decoder/Video");
        let va = decoder("vah264dec", 257, "Codec/Decoder/Video/Hardware");
        assert_eq!(first_is_hardware([software, va]), Some(true));
        assert_eq!(first_is_hardware([software]), Some(false));
        // VA ranked down (GST_PLUGIN_FEATURE_RANK, or a driver that does not take H.264).
        let lowered = decoder("vah264dec", 128, "Codec/Decoder/Video/Hardware");
        assert_eq!(first_is_hardware([lowered, software]), Some(false));
        assert_eq!(first_is_hardware([]), None);
    }

    #[test]
    fn equal_ranks_go_by_name_and_legacy_vaapi_does_not_count() {
        let hardware = decoder("a_hw_h264dec", 256, "Codec/Decoder/Video/Hardware");
        let software = decoder("avdec_h264", 256, "Codec/Decoder/Video");
        assert_eq!(first_is_hardware([software, hardware]), Some(true));
        let legacy = decoder("vaapih264dec", 258, "Codec/Decoder/Video/Hardware");
        assert_eq!(first_is_hardware([legacy, software]), Some(false));
        let named = decoder("hardwareish", 300, "Codec/Decoder/Video/Hardwareish");
        assert_eq!(first_is_hardware([named]), Some(false));
    }

    #[test]
    fn asks_the_system_registry() {
        // Machine-dependent: only that GStreamer answers. The human's laptop says Some(true).
        let answer = h264_decoder_is_hardware();
        eprintln!("H.264 decoder is hardware: {answer:?}");
        assert!(
            answer.is_some(),
            "GStreamer has an H.264 decoder in the test environment"
        );
    }

    #[test]
    fn libav_decoders_do_not_thread_across_frames() {
        gst::init().expect("GStreamer");
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/h264.mp4");
        let request = FrameRequest {
            at_ms: 0,
            max_edge: 256,
        };
        let pipeline = Pipeline::new(&file_uri(&fixture).expect("uri"), &request, Seeking::EARLY)
            .expect("pipeline");
        let bus = pipeline.pipeline.bus().expect("bus");
        pipeline
            .pipeline
            .set_state(gst::State::Paused)
            .expect("preroll starts");
        pipeline
            .wait(&bus, &AtomicBool::new(false), Instant::now() + DEADLINE)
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

    /// A clip written to the temporary directory and removed again.
    struct TempClip(std::path::PathBuf);

    impl TempClip {
        /// `launch` describes sources feeding a Matroska muxer called `mux`.
        fn matroska(name: &str, launch: &str) -> Self {
            Self::new(name, &format!("{launch} matroskamux name=mux"))
        }

        /// `launch` describes a pipeline short of its file sink.
        fn new(name: &str, launch: &str) -> Self {
            gst::init().expect("GStreamer");
            let path =
                std::env::temp_dir().join(format!("kova-frames-{}-{name}", std::process::id()));
            let clip = Self(path);
            let description = format!("{launch} ! filesink location=\"{}\"", clip.0.display());
            let pipeline = gst::parse::launch(&description).expect("a test pipeline");
            pipeline
                .set_state(gst::State::Playing)
                .expect("encoding starts");
            let message = pipeline.bus().expect("bus").timed_pop_filtered(
                gst::ClockTime::from_seconds(30),
                &[gst::MessageType::Eos, gst::MessageType::Error],
            );
            pipeline.set_state(gst::State::Null).expect("stops");
            assert!(
                matches!(
                    message.as_ref().map(|m| m.type_()),
                    Some(gst::MessageType::Eos)
                ),
                "{message:?}"
            );
            clip
        }
    }

    impl Drop for TempClip {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    /// A 3 s VP8 stream at 10 pictures a second with a keyframe every second.
    fn vp8(width: u32, height: u32) -> String {
        format!(
            "videotestsrc num-buffers=30 pattern=ball ! \
             video/x-raw,width={width},height={height},framerate=10/1 ! \
             vp8enc keyframe-max-dist=10 deadline=1 ! mux."
        )
    }

    /// Decodes at `at_ms`, noting the time of every picture a video decoder puts out.
    fn decode_watching(path: &Path, at_ms: u64) -> (Frame, Vec<gst::ClockTime>) {
        let request = FrameRequest {
            at_ms,
            max_edge: 256,
        };
        let pipeline = Pipeline::new(&file_uri(path).expect("uri"), &request, Seeking::EARLY)
            .expect("pipeline");
        let decoded = Arc::new(Mutex::new(Vec::new()));
        let seen = decoded.clone();
        pipeline
            .pipeline
            .connect_deep_element_added(move |_, _, element| {
                if !is_video_decoder(element) {
                    return;
                }
                let seen = seen.clone();
                element.static_pad("src").expect("src pad").add_probe(
                    gst::PadProbeType::BUFFER,
                    move |_, info| {
                        if let Some(pts) = info.buffer().and_then(|buffer| buffer.pts()) {
                            seen.lock().expect("pictures").push(pts);
                        }
                        gst::PadProbeReturn::Ok
                    },
                );
            });
        let frame = pipeline.run(&AtomicBool::new(false)).expect("a frame");
        let decoded = decoded.lock().expect("pictures").clone();
        (frame, decoded)
    }

    #[test]
    fn a_seek_decodes_nothing_before_the_target_keyframe() {
        let clip = TempClip::matroska("keyframes", &vp8(160, 90));

        let (first, decoded) = decode_watching(&clip.0, 0);
        assert_eq!(decoded.first(), Some(&gst::ClockTime::ZERO));

        let (sought, decoded) = decode_watching(&clip.0, 1_500);
        // Prerolling first would put the picture at 0 ahead of this one.
        assert_eq!(
            decoded.first(),
            Some(&gst::ClockTime::from_seconds(1)),
            "{decoded:?}"
        );
        assert_ne!(sought.rgba, first.rgba, "the ball has moved");
    }

    #[test]
    fn two_video_tracks_are_prerolled_first_and_the_first_one_is_returned() {
        let tracks = format!("{} {}", vp8(160, 90), vp8(64, 64));
        let clip = TempClip::matroska("two-tracks", &tracks);
        for _ in 0..10 {
            let (frame, decoded) = decode_watching(&clip.0, 1_500);
            assert_eq!((frame.width, frame.height), (160, 90));
            // Which track an early seek would link is down to timing, so none is made.
            assert_eq!(decoded.first(), Some(&gst::ClockTime::ZERO), "{decoded:?}");
        }
    }

    /// 7 s of sound, with 2 s of picture that starts 5 s into it. `encoder` turns raw video, and
    /// `sound` raw audio, into what `muxer` takes.
    fn late_picture(name: &str, encoder: &str, sound: &str, muxer: &str) -> TempClip {
        TempClip::new(
            name,
            &format!(
                "videotestsrc num-buffers=20 pattern=ball timestamp-offset=5000000000 ! \
                 video/x-raw,format=I420,width=160,height=90,framerate=10/1 ! {encoder} ! mux. \
                 audiotestsrc num-buffers=280 samplesperbuffer=800 ! \
                 audio/x-raw,format=S16LE,rate=32000,channels=1 ! {sound} ! mux. \
                 {muxer} name=mux"
            ),
        )
    }

    /// qtdemux, matroskademux, and the VP9 parser that matroskademux's gap markers upset. The
    /// pipeline used to preroll on such a marker and then report that there was no picture.
    #[test]
    fn a_picture_that_starts_after_the_sound_is_still_found() {
        gst::init().expect("GStreamer");
        let vp8 = "vp8enc keyframe-max-dist=10 deadline=1";
        let vp9 = "vp9enc keyframe-max-dist=10 deadline=1";
        let vorbis = "audioconvert ! vorbisenc";
        // The first picture's own timestamp: a MOV keeps the delay in its edit list instead.
        let (five, zero) = (gst::ClockTime::from_seconds(5), gst::ClockTime::ZERO);
        let clips = [
            ("late.mkv", vp8, vorbis, "matroskamux", five),
            ("late.webm", vp9, vorbis, "webmmux", five),
            ("late.mov", "jpegenc", "audioconvert", "qtmux", zero),
        ];
        for (name, encoder, sound, muxer, first) in clips {
            let clip = late_picture(name, encoder, sound, muxer);
            // Before the picture starts, with and without a seek.
            for at_ms in [0, 1_000] {
                let (frame, decoded) = decode_watching(&clip.0, at_ms);
                assert_eq!((frame.width, frame.height), (160, 90), "{name} at {at_ms}");
                assert_eq!(
                    decoded.first(),
                    Some(&first),
                    "{name} at {at_ms}: {decoded:?}"
                );
            }
        }
    }

    #[test]
    fn the_end_of_the_stream_does_not_reach_a_sought_decoder() {
        gst::init().expect("GStreamer");
        if gst::ElementFactory::find("avdec_h264").is_none() {
            return;
        }
        // The committed clip cut after its second picture. Its H.264 decoder holds the keyframe
        // until a third arrives or the stream ends.
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/h264.mp4");
        let whole = std::fs::read(source).expect("the fixture");
        let clip = TempClip(
            std::env::temp_dir().join(format!("kova-frames-{}-short.mp4", std::process::id())),
        );
        std::fs::write(&clip.0, &whole[..6_307]).expect("a short clip");
        let request = FrameRequest {
            at_ms: 50,
            max_edge: 256,
        };
        let uri = file_uri(&clip.0).expect("uri");
        let early = Pipeline::new(&uri, &request, Seeking::EARLY).expect("pipeline");
        let result = early.run(&AtomicBool::new(false));
        assert!(early.ended_early.get(), "{result:?}");
        let frame = GstBackend
            .decode(&clip.0, &request, &AtomicBool::new(false))
            .expect("the picture all the same");
        assert_eq!((frame.width, frame.height), (256, 144));

        // Cancelled at all sorts of moments, it is the picture or "cancelled", never a failure:
        // a failure would be remembered against the file.
        let start = Instant::now();
        let _ = GstBackend.decode(&clip.0, &request, &AtomicBool::new(false));
        let whole = start.elapsed().as_micros().max(1) as u64;
        for round in 0..150 {
            let cancel = AtomicBool::new(false);
            let result = std::thread::scope(|scope| {
                scope.spawn(|| {
                    // Spread over the whole of a decode.
                    std::thread::sleep(Duration::from_micros(round * 7_919 % whole));
                    cancel.store(true, Ordering::Relaxed);
                });
                GstBackend.decode(&clip.0, &request, &cancel)
            });
            assert!(
                matches!(result, Ok(_) | Err(FrameError::Cancelled)),
                "round {round}: {result:?}"
            );
        }
    }
}
