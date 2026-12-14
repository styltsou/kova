//! Holding a video decoder at its first buffer so the seek can be made before the preroll.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use gstreamer as gst;
use gstreamer::prelude::*;

use super::pipeline::is_video_decoder;

/// Name of the bus message that says a video decoder is being held at its first buffer.
pub(super) const DECODER_HELD: &str = "kova-decoder-held";

/// Stops the first video decoder that is handed data, before it decodes any of it.
#[derive(Default)]
pub(super) struct DecoderHold {
    /// Set by the first decoder to reach its first buffer. Every other buffer passes.
    taken: AtomicBool,
    /// The blocking probe of each video decoder, so that a held one can be let go.
    probes: Mutex<Vec<(gst::Pad, gst::PadProbeId)>>,
}

impl DecoderHold {
    /// Called for every element the pipeline creates, before it is linked.
    pub(super) fn watch(self: &Arc<Self>, element: &gst::Element, bus: &gst::Bus) {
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
    pub(super) fn disarm(&self) {
        self.taken.store(true, Ordering::SeqCst);
    }

    /// Lets a held decoder carry on without a seek. Only a probe that is holding may be removed
    /// here: the others remove themselves.
    pub(super) fn release(&self, held: &gst::Pad) {
        let Ok(mut probes) = self.probes.lock() else {
            return;
        };
        if let Some(index) = probes.iter().position(|(pad, _)| pad == held) {
            let (pad, probe) = probes.swap_remove(index);
            pad.remove_probe(probe);
        }
    }
}
