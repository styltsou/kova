//! Turning a photo into an encoded thumbnail: decode, make upright, resize, encode.

use std::io::Cursor;
use std::path::Path;

use image::{DynamicImage, ImageFormat};

use crate::error::CoreError;
use crate::meta::read_meta;
use crate::model::MediaKind;

use super::config::Thumbnail;

/// An encoded thumbnail, its MIME type, and the bytes to write to the disk cache.
pub(super) type Rendered = (Thumbnail, &'static str, Vec<u8>);

pub(super) fn render_thumbnail(path: &Path, bucket: u32) -> Result<Rendered, CoreError> {
    encode_thumbnail(photo_thumbnail_image(path, bucket)?, bucket)
}

/// A photo's encoded thumbnail, rendered exactly as a worker renders it, without touching any
/// cache. Palettes computed in the background start from these bytes.
pub(crate) fn render_photo_thumbnail(path: &Path, bucket: u32) -> Result<Vec<u8>, CoreError> {
    render_thumbnail(path, bucket).map(|(_, _, bytes)| bytes)
}

/// A photo's thumbnail pixels before encoding: decoded, upright, and scaled so the shorter side
/// is `bucket`. Color palettes are computed from exactly these pixels.
pub fn photo_thumbnail_image(path: &Path, bucket: u32) -> Result<DynamicImage, CoreError> {
    let meta = read_meta(path)?;
    let kind = extension_kind(path)?;
    // Both sides at least `bucket` before orientation, so the shorter side covers it after.
    let image = crate::fastdecode::decode_at_least(path, kind, bucket, bucket, false)?;

    Ok(crate::fastdecode::fill_shorter_side(
        apply_orientation(image, meta.orientation),
        bucket,
    ))
}

/// Resize an upright image to the bucket and encode it: PNG when it has alpha, JPEG otherwise.
/// Photos and video frames both end here.
pub(super) fn encode_thumbnail(image: DynamicImage, bucket: u32) -> Result<Rendered, CoreError> {
    // Keep the aspect ratio: the grid crops to a square with CSS, and the viewer can show the
    // same thumbnail whole as an instant placeholder.
    let resized = crate::fastdecode::fill_shorter_side(image, bucket);

    if resized.color().has_alpha() {
        let mut bytes = Vec::new();
        resized
            .write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png)
            .map_err(|error| CoreError::EncodeFailed(error.to_string()))?;
        let thumbnail = Thumbnail::new(bytes.clone(), "image/png");
        Ok((thumbnail, "image/png", bytes))
    } else {
        let mut bytes = Vec::new();
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 82);
        encoder
            .encode_image(&DynamicImage::ImageRgb8(resized.to_rgb8()))
            .map_err(|error| CoreError::EncodeFailed(error.to_string()))?;
        let thumbnail = Thumbnail::new(bytes.clone(), "image/jpeg");
        Ok((thumbnail, "image/jpeg", bytes))
    }
}

pub(crate) fn apply_orientation(image: DynamicImage, orientation: u8) -> DynamicImage {
    match orientation {
        2 => image.fliph(),
        3 => image.rotate180(),
        4 => image.flipv(),
        5 => image.rotate90().fliph(),
        6 => image.rotate90(),
        7 => image.rotate90().flipv(),
        8 => image.rotate270(),
        _ => image,
    }
}
pub(super) fn extension_kind(path: &Path) -> Result<MediaKind, CoreError> {
    let extension = path
        .extension()
        .map(|extension| extension.to_string_lossy())
        .unwrap_or_default();
    MediaKind::from_extension(&extension)
        .ok_or_else(|| CoreError::UnsupportedFormat("unsupported image extension".into()))
}
