//! Reading samples: the read loop, turning one into a frame, and copying its buffer.

use windows::Win32::Media::MediaFoundation::{
    IMF2DBuffer, IMF2DBuffer2, IMFMediaBuffer, IMFSample, IMFSourceReader,
    MF_E_INVALIDSTREAMNUMBER, MF_MT_DEFAULT_STRIDE, MF_SOURCE_READER_ALL_STREAMS,
    MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED, MF_SOURCE_READERF_ENDOFSTREAM,
    MF_SOURCE_READERF_ERROR, MF_SOURCE_READERF_NATIVEMEDIATYPECHANGED, MF2DBuffer_LockFlags_Read,
    MFGetStrideForBitmapInfoHeader, MFVideoFormat_RGB32,
};

use windows::core::Interface;

use crate::pixels::{self, Rect};
use crate::{Frame, FrameError, FrameRequest};

use super::backend::{SourcePath, Stop, decode_error, failed};
use super::gpu::Gpu;
use super::reader::{
    Output, VIDEO, configure, display_aperture, duration, frame_size, open_reader, seek,
    set_up_processor,
};

/// Reads that return neither a frame nor the end of the stream before giving up.
const MAX_EMPTY_READS: u32 = 10_000;
/// Times the output is set up again because the source changed its format.
const MAX_RECONFIGURES: u32 = 3;

pub(super) fn read_frame(
    source: &SourcePath,
    request: &FrameRequest,
    gpu: Option<&Gpu>,
    stop: &Stop,
) -> Result<Frame, FrameError> {
    stop.check()?;
    let reader = open_reader(source, gpu)?;
    stop.check()?;
    // SAFETY: plain stream selection calls.
    unsafe {
        reader
            .SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)
            .map_err(failed("deselecting the streams"))?;
        reader.SetStreamSelection(VIDEO, true).map_err(|error| {
            if error.code() == MF_E_INVALIDSTREAMNUMBER {
                decode_error("the file has no video stream")
            } else {
                failed("selecting the video stream")(error)
            }
        })?;
    }
    let mut output = configure(&reader, request.max_edge)?;

    let mut target = i64::try_from(request.at_ms.saturating_mul(10_000)).unwrap_or(i64::MAX);
    if let Some(duration) = duration(&reader) {
        // Past the end there is no frame to find; land on the last keyframe instead.
        let last = i64::try_from(duration.saturating_sub(10_000)).unwrap_or(i64::MAX);
        target = target.min(last);
    }
    // A file that cannot seek still has its first frame; use that.
    let mut sought = target > 0 && seek(&reader, target).is_ok();

    let mut empty_reads = 0;
    let mut reconfigures = 0;
    let mut rotation_checked = false;
    loop {
        stop.check()?;
        let (mut stream, mut flags, mut timestamp) = (0_u32, 0_u32, 0_i64);
        let mut sample: Option<IMFSample> = None;
        // SAFETY: synchronous mode with valid out pointers.
        unsafe {
            reader.ReadSample(
                VIDEO,
                0,
                Some(&mut stream),
                Some(&mut flags),
                Some(&mut timestamp),
                Some(&mut sample),
            )
        }
        .map_err(failed("reading a frame"))?;
        stop.check()?;
        let has = |flag: i32| flags & flag as u32 != 0;

        if has(MF_SOURCE_READERF_ERROR.0) {
            return Err(decode_error("the source reader reported an error"));
        }
        if has(MF_SOURCE_READERF_NATIVEMEDIATYPECHANGED.0) {
            reconfigures += 1;
            if reconfigures > MAX_RECONFIGURES {
                return Err(decode_error("the video format keeps changing"));
            }
            output = configure(&reader, request.max_edge)?;
            sought = seek(&reader, target.max(0)).is_ok() && target > 0;
            continue;
        }
        if has(MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED.0)
            && output.rotation != 0
            && !rotation_checked
        {
            // The processor may have been set up again with its default rotation: switch it
            // off once more and read the frame again.
            rotation_checked = true;
            set_up_processor(&reader, output)?;
            if seek(&reader, target.max(0)).is_ok() {
                sought = target > 0;
                continue;
            }
        }
        if let Some(sample) = sample {
            return frame_from_sample(&reader, &sample, output);
        }
        if has(MF_SOURCE_READERF_ENDOFSTREAM.0) {
            // The seek landed after the last frame; the first one is better than none.
            if sought && seek(&reader, 0).is_ok() {
                sought = false;
                continue;
            }
            return Err(decode_error("the video ended before a frame"));
        }
        // A stream tick (a gap) or a format change without a frame: read on.
        empty_reads += 1;
        if empty_reads > MAX_EMPTY_READS {
            return Err(decode_error("the video produced no frame"));
        }
    }
}

fn frame_from_sample(
    reader: &IMFSourceReader,
    sample: &IMFSample,
    output: Output,
) -> Result<Frame, FrameError> {
    // SAFETY: plain reader, sample and media type calls.
    let current = unsafe { reader.GetCurrentMediaType(VIDEO) }
        .map_err(failed("reading the output format"))?;
    let coded = frame_size(&current)?;
    // Normally the size we asked for. If the processor delivered another, take its visible part
    // and scale that here.
    let visible = if coded == output.size {
        None
    } else {
        display_aperture(&current, coded)
    }
    .unwrap_or_else(|| Rect::full(coded.0 as usize, coded.1 as usize));
    // SAFETY: as above. The attribute is a signed stride stored as UINT32.
    let stride = unsafe {
        current
            .GetUINT32(&MF_MT_DEFAULT_STRIDE)
            .map(|stride| stride as i32)
            .or_else(|_| MFGetStrideForBitmapInfoHeader(MFVideoFormat_RGB32.data1, coded.0))
    }
    .map_err(failed("finding the row stride"))?;
    // SAFETY: as above. A single buffer is taken as it is, which keeps its 2D interface.
    let buffer = unsafe {
        sample.GetBufferCount().and_then(|count| {
            if count == 1 {
                sample.GetBufferByIndex(0)
            } else {
                sample.ConvertToContiguousBuffer()
            }
        })
    }
    .map_err(failed("reading the frame buffer"))?;

    let mut rgba = copy_buffer(&buffer, coded, stride as isize, visible)?;
    let delivered = (visible.width as u32, visible.height as u32);
    if delivered != output.size {
        rgba = pixels::resize_rgba(&rgba, delivered, output.size)
            .ok_or_else(|| decode_error("the frame could not be scaled"))?;
    }
    let (rgba, width, height) =
        pixels::rotate_clockwise(rgba, output.size.0, output.size.1, output.rotation)
            .ok_or_else(|| decode_error("the frame has an unexpected layout"))?;
    Ok(Frame {
        width,
        height,
        rgba,
    })
}

/// Unlocks a locked buffer on every path out.
enum Lock<'a> {
    Planar(&'a IMF2DBuffer),
    Linear(&'a IMFMediaBuffer),
}

impl Drop for Lock<'_> {
    fn drop(&mut self) {
        // SAFETY: constructed only after the matching lock call succeeded.
        let _ = unsafe {
            match self {
                Self::Planar(buffer) => buffer.Unlock2D(),
                Self::Linear(buffer) => buffer.Unlock(),
            }
        };
    }
}

/// Copies `visible` out of a locked RGB32 buffer of `coded` size as RGBA. Through the 2D
/// interface the buffer itself says where the top row is and how far apart rows are; a plain
/// buffer relies on the media type's stride, negative meaning bottom-up.
fn copy_buffer(
    buffer: &IMFMediaBuffer,
    coded: (u32, u32),
    type_stride: isize,
    visible: Rect,
) -> Result<Vec<u8>, FrameError> {
    let (width, rows) = (coded.0 as usize, coded.1 as usize);
    let layout = || decode_error("the frame has an unexpected layout");

    if let Ok(planar) = buffer.cast::<IMF2DBuffer>() {
        let mut top_row: *mut u8 = std::ptr::null_mut();
        let mut pitch = 0_i32;
        // The newer interface also reports the memory's bounds.
        let sized = buffer.cast::<IMF2DBuffer2>().ok();
        let mut bounds_start: *mut u8 = std::ptr::null_mut();
        let mut bounds_len = 0_u32;
        // SAFETY: valid out pointers; unlocked by the guard below.
        unsafe {
            match &sized {
                Some(sized) => sized.Lock2DSize(
                    MF2DBuffer_LockFlags_Read,
                    &mut top_row,
                    &mut pitch,
                    &mut bounds_start,
                    &mut bounds_len,
                ),
                None => planar.Lock2D(&mut top_row, &mut pitch),
            }
        }
        .map_err(failed("locking the frame"))?;
        let _lock = Lock::Planar(&planar);

        let span = pixels::plane_span(pitch as isize, width, rows).ok_or_else(layout)?;
        if top_row.is_null() {
            return Err(layout());
        }
        let lowest = top_row.wrapping_offset(span.start);
        if sized.is_some() {
            let first = lowest.addr();
            let start = bounds_start.addr();
            if first < start || first - start + span.len > bounds_len as usize {
                return Err(layout());
            }
        }
        // SAFETY: while locked, the buffer holds `rows` rows of at least `width` pixels spaced
        // `pitch` bytes apart from `top_row`; the span covers exactly those.
        let data = unsafe { std::slice::from_raw_parts(lowest, span.len) };
        return pixels::bgrx_to_rgba(data, span.top, pitch as isize, visible).ok_or_else(layout);
    }

    let mut start: *mut u8 = std::ptr::null_mut();
    let mut length = 0_u32;
    // SAFETY: valid out pointers; unlocked by the guard below.
    unsafe { buffer.Lock(&mut start, None, Some(&mut length)) }
        .map_err(failed("locking the frame"))?;
    let _lock = Lock::Linear(buffer);
    let span = pixels::plane_span(type_stride, width, rows).ok_or_else(layout)?;
    if start.is_null() || (length as usize) < span.len {
        return Err(layout());
    }
    // SAFETY: the locked buffer has `length` readable bytes from `start`.
    let data = unsafe { std::slice::from_raw_parts(start, length as usize) };
    pixels::bgrx_to_rgba(data, span.top, type_stride, visible).ok_or_else(layout)
}
