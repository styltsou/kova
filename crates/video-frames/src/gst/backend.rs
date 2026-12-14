//! The backend: one short-lived GStreamer pipeline per request.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

use gstreamer as gst;

use crate::{Frame, FrameBackend, FrameError, FrameRequest};

use super::pipeline::{Pipeline, Seeking};

pub(super) struct GstBackend;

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

pub(super) fn file_uri(path: &Path) -> Result<String, FrameError> {
    let absolute = std::path::absolute(path).map_err(|e| FrameError::Decode(e.to_string()))?;
    gst::glib::filename_to_uri(absolute, None)
        .map(|uri| uri.to_string())
        .map_err(|e| FrameError::Decode(e.to_string()))
}
