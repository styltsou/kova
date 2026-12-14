//! Serving a photo to the viewer: the original bytes, or a bounded rendition for TIFF and very
//! large images.

use std::fs;
use std::io::Cursor;
use std::path::Path;

use image::{DynamicImage, ImageFormat};

use crate::error::{CoreError, CoreResult};
use crate::meta::read_meta;
use crate::model::MediaKind;
use crate::thumbs::apply_orientation;

use super::validate::{Validated, refuse_whole_video, validate};

/// Longest edge, in pixels, the webview is trusted to decode itself. Larger images, and TIFF,
/// are served as a downscaled rendition. A future path may load full resolution when zoom
/// exceeds 100%.
pub const MAX_NATIVE_EDGE: u32 = 8_000;

/// Renditions are JPEG at this quality (or PNG when the image has transparency).
const RENDITION_JPEG_QUALITY: u8 = 90;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaFile {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
}
/// Whether the webview should be handed a rendition instead of the original bytes. Decided from
/// the file header only, so it never decodes pixels.
pub(super) fn needs_rendition(file: &Validated) -> bool {
    if file.kind == MediaKind::Tiff {
        return true;
    }
    imagesize::size(&file.path)
        .map(|dimensions| dimensions.width.max(dimensions.height) as u32 > MAX_NATIVE_EDGE)
        .unwrap_or(false)
}

/// Long edge, in pixels, a rendition is decoded to at least. Enough to fill a 4K or 5K display;
/// for a 100 MP JPEG this lets the decoder work at half scale instead of decoding every pixel.
pub const RENDITION_MIN_EDGE: u32 = 4_096;

/// Decode (at a reduced JPEG scale where possible), rotate upright, cap the long edge at
/// [`MAX_NATIVE_EDGE`], and re-encode.
pub(super) fn render(path: &Path, kind: MediaKind) -> CoreResult<MediaFile> {
    let orientation = read_meta(path).map(|meta| meta.orientation).unwrap_or(1);

    // Ask for at least RENDITION_MIN_EDGE on the long side, proportionally on the short side.
    let (min_width, min_height) = imagesize::size(path)
        .ok()
        .map(|size| {
            let (width, height) = (size.width as f64, size.height as f64);
            let scale = (f64::from(RENDITION_MIN_EDGE) / width.max(height)).min(1.0);
            (
                (width * scale).ceil() as u32,
                (height * scale).ceil() as u32,
            )
        })
        .unwrap_or((u32::MAX, u32::MAX));

    // Huge images are the point of this path, so the default allocation guard is lifted; the
    // file size cap and the single-decode lock bound the memory instead.
    let image = crate::fastdecode::decode_at_least(path, kind, min_width, min_height, true)?;
    let image =
        crate::fastdecode::fit_longer_side(apply_orientation(image, orientation), MAX_NATIVE_EDGE);

    let mut bytes = Vec::new();
    if image.color().has_alpha() {
        image
            .write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png)
            .map_err(|error| CoreError::EncodeFailed(error.to_string()))?;
        Ok(MediaFile {
            bytes,
            mime: "image/png",
        })
    } else {
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, RENDITION_JPEG_QUALITY)
            .encode_image(&DynamicImage::ImageRgb8(image.to_rgb8()))
            .map_err(|error| CoreError::EncodeFailed(error.to_string()))?;
        Ok(MediaFile {
            bytes,
            mime: "image/jpeg",
        })
    }
}

/// Read what the viewer should display for `path`: the original bytes, or a rendition for TIFF
/// and very large images. Blocks on file I/O and decoding; run it off the protocol thread.
pub fn read_media(path: &Path) -> CoreResult<MediaFile> {
    let file = validate(path)?;
    refuse_whole_video(&file)?;
    if needs_rendition(&file) {
        return render(&file.path, file.kind);
    }
    let bytes = fs::read(&file.path)?;
    Ok(MediaFile {
        bytes,
        mime: file.kind.mime_type(),
    })
}
