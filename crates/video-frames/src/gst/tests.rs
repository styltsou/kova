use super::*;

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use gstreamer as gst;
use gstreamer::prelude::*;

use crate::{Frame, FrameBackend, FrameError, FrameRequest};

use super::backend::{GstBackend, file_uri};
use super::hardware::{Decoder, first_is_hardware};
use super::pipeline::{DEADLINE, Pipeline, Seeking, is_video_decoder};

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
        let path = std::env::temp_dir().join(format!("kova-frames-{}-{name}", std::process::id()));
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
    let pipeline =
        Pipeline::new(&file_uri(path).expect("uri"), &request, Seeking::EARLY).expect("pipeline");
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
