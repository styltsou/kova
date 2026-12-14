//! Turning a pulled sample into a tightly packed RGBA frame.

use gstreamer as gst;
use gstreamer_video as gst_video;
use gstreamer_video::VideoFrameExt;

use crate::{Frame, FrameError};

/// Copies the RGBA plane into a tightly packed buffer (rows may be padded to a stride).
pub(super) fn frame_from_sample(sample: &gst::Sample) -> Result<Frame, FrameError> {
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
