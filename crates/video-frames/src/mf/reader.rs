//! Setting up the source reader: attributes, output format, processor, seek.

use windows::Win32::Foundation::RECT;
use windows::Win32::Media::MediaFoundation::{
    IMFAttributes, IMFMediaType, IMFSourceReader, IMFSourceReaderEx, IMFTransform,
    IMFVideoProcessorControl, MF_ACCESSMODE_READ, MF_FILEFLAGS_NONE, MF_MT_FRAME_SIZE,
    MF_MT_INTERLACE_MODE, MF_MT_MAJOR_TYPE, MF_MT_MINIMUM_DISPLAY_APERTURE,
    MF_MT_PIXEL_ASPECT_RATIO, MF_MT_SUBTYPE, MF_MT_VIDEO_ROTATION, MF_OPENMODE_FAIL_IF_NOT_EXIST,
    MF_PD_DURATION, MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, MF_SOURCE_READER_D3D_MANAGER,
    MF_SOURCE_READER_ENABLE_ADVANCED_VIDEO_PROCESSING, MF_SOURCE_READER_FIRST_VIDEO_STREAM,
    MF_SOURCE_READER_MEDIASOURCE, MFCreateAttributes, MFCreateFile, MFCreateMediaType,
    MFCreateSourceReaderFromByteStream, MFCreateSourceReaderFromURL, MFMediaType_Video,
    MFVideoFormat_RGB32, MFVideoInterlace_Progressive, ROTATION_NONE,
};
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::core::{GUID, Interface, PCWSTR};

use crate::FrameError;
use crate::pixels::{self, Rect};

use super::backend::{SourcePath, decode_error, failed};
use super::gpu::Gpu;

/// Transforms looked at when searching the reader's chain for the video processor.
const MAX_TRANSFORMS: u32 = 16;

fn reader_attributes(gpu: Option<&Gpu>) -> windows::core::Result<IMFAttributes> {
    let mut attributes: Option<IMFAttributes> = None;
    // SAFETY: valid out pointer, and attribute keys that are constants.
    unsafe {
        MFCreateAttributes(&mut attributes, 3)?;
        let attributes = attributes.ok_or_else(windows::core::Error::empty)?;
        attributes.SetUINT32(&MF_SOURCE_READER_ENABLE_ADVANCED_VIDEO_PROCESSING, 1)?;
        if let Some(gpu) = gpu {
            attributes.SetUnknown(&MF_SOURCE_READER_D3D_MANAGER, &gpu.manager)?;
            attributes.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1)?;
        }
        Ok(attributes)
    }
}

pub(super) fn open_reader(
    source: &SourcePath,
    gpu: Option<&Gpu>,
) -> Result<IMFSourceReader, FrameError> {
    let attributes = reader_attributes(gpu).map_err(failed("setting up the reader"))?;
    // SAFETY: zero terminated strings that outlive the calls.
    let by_name =
        unsafe { MFCreateSourceReaderFromURL(PCWSTR(source.plain.as_ptr()), &attributes) };
    by_name.or_else(|first| {
        // The name is parsed as a URL, which can trip on some file names and on long paths.
        // Opening the file ourselves avoids that. The first error is the telling one.
        // SAFETY: as above.
        unsafe {
            MFCreateFile(
                MF_ACCESSMODE_READ,
                MF_OPENMODE_FAIL_IF_NOT_EXIST,
                MF_FILEFLAGS_NONE,
                PCWSTR(source.original.as_ptr()),
            )
            .and_then(|stream| MFCreateSourceReaderFromByteStream(&stream, &attributes))
        }
        .map_err(|_| failed("opening the video")(first))
    })
}

/// The video stream's index constant, as the reader methods take it.
pub(super) const VIDEO: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;

/// What the output was set up to deliver.
#[derive(Clone, Copy)]
pub(super) struct Output {
    /// Size asked of the video processor, before rotation.
    pub(super) size: (u32, u32),
    /// Clockwise turn still to apply, in degrees.
    pub(super) rotation: u32,
}

fn unpack(value: u64) -> (u32, u32) {
    ((value >> 32) as u32, value as u32)
}

fn pack(high: u32, low: u32) -> u64 {
    (u64::from(high) << 32) | u64::from(low)
}

pub(super) fn frame_size(media: &IMFMediaType) -> Result<(u32, u32), FrameError> {
    // SAFETY: a plain attribute read.
    let size = unpack(
        unsafe { media.GetUINT64(&MF_MT_FRAME_SIZE) }.map_err(failed("reading the frame size"))?,
    );
    if size.0 == 0 || size.1 == 0 {
        return Err(decode_error("the video has no frame size"));
    }
    Ok(size)
}

/// The visible part of the coded frame, when the media type names one that fits.
pub(super) fn display_aperture(media: &IMFMediaType, frame: (u32, u32)) -> Option<Rect> {
    let mut blob = [0_u8; 16];
    // SAFETY: the buffer length is passed with the buffer.
    unsafe { media.GetBlob(&MF_MT_MINIMUM_DISPLAY_APERTURE, &mut blob, None) }.ok()?;
    pixels::parse_video_area(&blob, frame)
}

pub(super) fn configure(reader: &IMFSourceReader, max_edge: u32) -> Result<Output, FrameError> {
    // SAFETY: plain reader and media type calls with constant keys.
    let native = unsafe { reader.GetNativeMediaType(VIDEO, 0) }
        .map_err(failed("reading the video format"))?;
    let coded = frame_size(&native)?;
    let shown = display_aperture(&native, coded)
        .map_or(coded, |area| (area.width as u32, area.height as u32));
    // SAFETY: as above.
    let par = unsafe { native.GetUINT64(&MF_MT_PIXEL_ASPECT_RATIO) }.map_or((1, 1), unpack);
    // SAFETY: as above.
    let rotation =
        pixels::normalize_rotation(unsafe { native.GetUINT32(&MF_MT_VIDEO_ROTATION) }.unwrap_or(0));
    let size = pixels::output_size(shown, par, max_edge);

    // SAFETY: as above.
    unsafe {
        let wanted = MFCreateMediaType().map_err(failed("creating the output format"))?;
        let describe = || -> windows::core::Result<()> {
            wanted.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
            wanted.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32)?;
            wanted.SetUINT64(&MF_MT_FRAME_SIZE, pack(size.0, size.1))?;
            wanted.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack(1, 1))?;
            wanted.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)
        };
        describe().map_err(failed("describing the output format"))?;
        reader
            .SetCurrentMediaType(VIDEO, None, &wanted)
            .map_err(failed("choosing the output format"))?;
    }
    let output = Output { size, rotation };
    set_up_processor(reader, output)?;
    Ok(output)
}

/// Tells the reader's video processor not to rotate, because `frame_from_sample` does, and to
/// fill the whole output, so that rounding the output size leaves no black line. A chain without
/// a video processor does neither, so finding none is fine.
pub(super) fn set_up_processor(reader: &IMFSourceReader, output: Output) -> Result<(), FrameError> {
    let reader: IMFSourceReaderEx = match reader.cast() {
        Ok(reader) => reader,
        // Without a way to the processor, only an unrotated video is certain to come out right.
        Err(_) if output.rotation == 0 => return Ok(()),
        Err(error) => return Err(failed("reaching the video processor")(error)),
    };
    let whole = RECT {
        left: 0,
        top: 0,
        right: i32::try_from(output.size.0).unwrap_or(i32::MAX),
        bottom: i32::try_from(output.size.1).unwrap_or(i32::MAX),
    };
    for index in 0..MAX_TRANSFORMS {
        let mut category = GUID::zeroed();
        let mut transform: Option<IMFTransform> = None;
        // SAFETY: valid out pointers. An error means there are no more transforms.
        let found = unsafe {
            reader.GetTransformForStream(VIDEO, index, Some(&mut category), &mut transform)
        };
        if found.is_err() {
            break;
        }
        let Some(control) = transform.and_then(|t| t.cast::<IMFVideoProcessorControl>().ok())
        else {
            continue;
        };
        // SAFETY: plain setters; the rectangle lives for the call.
        let (turned_off, _) = unsafe {
            (
                control.SetRotation(ROTATION_NONE),
                // Cosmetic only, so a refusal is not an error.
                control.SetDestinationRectangle(Some(&whole)),
            )
        };
        // Only matters for a rotated video, which would otherwise be turned twice.
        if output.rotation != 0 {
            turned_off.map_err(failed("switching off the processor's rotation"))?;
        }
    }
    Ok(())
}

/// The media source's duration in 100 ns units, when it knows it.
pub(super) fn duration(reader: &IMFSourceReader) -> Option<u64> {
    // SAFETY: the returned PROPVARIANT is owned and cleared by its Drop.
    let value: PROPVARIANT = unsafe {
        reader.GetPresentationAttribute(MF_SOURCE_READER_MEDIASOURCE.0 as u32, &MF_PD_DURATION)
    }
    .ok()?;
    u64::try_from(&value).ok().filter(|d| *d > 0)
}

/// Moves to `position` (100 ns units); the source lands on the keyframe at or before it.
pub(super) fn seek(reader: &IMFSourceReader, position: i64) -> windows::core::Result<()> {
    let position = PROPVARIANT::from(position);
    // SAFETY: both arguments live for the call. The zero GUID selects 100 ns units.
    unsafe { reader.SetCurrentPosition(&GUID::zeroed(), &position) }
}
