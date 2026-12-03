//! Loading an image for editing, and writing an edited image back out in its original format.
//!
//! Output format is always the input format. JPEG is re-encoded (see `docs/decisions.md` for why
//! there is no lossless transform path), PNG, TIFF and BMP are lossless, and WebP is written
//! lossless. EXIF, the ICC profile and (for JPEG) XMP are carried over where the libraries allow;
//! anything that could not be preserved is reported as a warning rather than silently dropped.

use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

use exif::{In, Reader as ExifReader};
use image::codecs::bmp::BmpEncoder;
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{CompressionType, FilterType as PngFilter, PngEncoder};
use image::codecs::tiff::TiffEncoder;
use image::codecs::webp::WebPEncoder;
use image::{DynamicImage, ImageDecoder, ImageEncoder, ImageReader};
use little_exif::exif_tag::ExifTag;
use little_exif::metadata::Metadata;

use crate::error::{CoreError, CoreResult};
use crate::meta::{modified_at_ms, read_meta};
use crate::model::MediaKind;
use crate::thumbs::apply_orientation;
use crate::trash;

/// JPEG quality for ordinary edit saves (crops).
pub const JPEG_QUALITY: u8 = 92;
/// JPEG quality when the edit is rotation/flips only. These would be lossless with a libjpeg
/// transform; since we re-encode instead, the higher quality limits generation loss.
pub const JPEG_TRANSFORM_QUALITY: u8 = 95;

const XMP_NAMESPACE: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";

/// An image loaded for editing, already upright (EXIF orientation applied).
pub struct Source {
    /// Canonical path of the file.
    pub path: PathBuf,
    pub kind: MediaKind,
    pub image: DynamicImage,
    pub icc: Option<Vec<u8>>,
    /// The raw XMP packet (with its namespace header). Carried over for JPEG only.
    pub xmp: Option<Vec<u8>>,
    pub modified_ms: u64,
    pub size: u64,
}

/// Validate an edit source and return its path: a plain, supported image file, not a symlink.
/// GIF is refused because editing would flatten an animation.
pub fn validate_source(path: &Path) -> CoreResult<(PathBuf, MediaKind)> {
    let canonical = trash::validate(path)?;
    let kind = canonical
        .extension()
        .and_then(|extension| extension.to_str())
        .and_then(MediaKind::from_extension)
        .ok_or_else(|| CoreError::UnsupportedFormat("not a supported image".into()))?;
    if kind.is_video() {
        return Err(videos_cant_be_edited());
    }
    if kind == MediaKind::Gif {
        return Err(CoreError::UnsupportedFormat(
            "editing GIF images is not supported".into(),
        ));
    }
    Ok((canonical, kind))
}

pub(crate) fn videos_cant_be_edited() -> CoreError {
    CoreError::UnsupportedFormat("videos can't be edited".into())
}

pub fn load_source(path: &Path) -> CoreResult<Source> {
    let (canonical, kind) = validate_source(path)?;
    let metadata = fs::metadata(&canonical)?;
    if metadata.len() > crate::media::MAX_MEDIA_BYTES {
        return Err(CoreError::UnsupportedFormat(
            "file is too large to edit".into(),
        ));
    }

    let orientation = read_meta(&canonical)
        .map(|meta| meta.orientation)
        .unwrap_or(1);

    let mut reader = ImageReader::open(&canonical)
        .map_err(|error| CoreError::DecodeFailed(error.to_string()))?
        .with_guessed_format()
        .map_err(|error| CoreError::DecodeFailed(error.to_string()))?;
    reader.no_limits();
    let mut decoder = reader
        .into_decoder()
        .map_err(|error| CoreError::CorruptImage(error.to_string()))?;
    let icc = decoder.icc_profile().ok().flatten();
    let image = DynamicImage::from_decoder(decoder)
        .map_err(|error| CoreError::CorruptImage(error.to_string()))?;

    let xmp = if kind == MediaKind::Jpeg {
        fs::read(&canonical)
            .ok()
            .and_then(|bytes| read_jpeg_xmp(&bytes))
    } else {
        None
    };

    Ok(Source {
        path: canonical,
        kind,
        image: apply_orientation(image, orientation),
        icc,
        xmp,
        modified_ms: modified_at_ms(&metadata),
        size: metadata.len(),
    })
}

/// Encode `image` into a brand-new file at `path` (it must not exist) and fsync it.
pub fn encode_to_file(
    image: &DynamicImage,
    kind: MediaKind,
    icc: Option<&[u8]>,
    jpeg_quality: u8,
    path: &Path,
) -> CoreResult<Vec<String>> {
    let file = OpenOptions::new().write(true).create_new(true).open(path)?;
    let mut writer = BufWriter::new(file);
    let mut warnings = Vec::new();
    let encode_error = |error: image::ImageError| CoreError::EncodeFailed(error.to_string());

    macro_rules! with_icc {
        ($encoder:expr) => {{
            let mut encoder = $encoder;
            if let Some(profile) = icc {
                if encoder.set_icc_profile(profile.to_vec()).is_err() {
                    warnings.push("The colour profile could not be kept.".to_string());
                }
            }
            encoder
        }};
    }

    match kind {
        MediaKind::Jpeg => {
            let encoder = with_icc!(JpegEncoder::new_with_quality(&mut writer, jpeg_quality));
            image
                .to_rgb8()
                .write_with_encoder(encoder)
                .map_err(encode_error)?;
        }
        MediaKind::Png => {
            let encoder = with_icc!(PngEncoder::new_with_quality(
                &mut writer,
                CompressionType::Default,
                PngFilter::Adaptive
            ));
            image.write_with_encoder(encoder).map_err(encode_error)?;
        }
        MediaKind::WebP => {
            let encoder = with_icc!(WebPEncoder::new_lossless(&mut writer));
            let converted = if image.color().has_alpha() {
                DynamicImage::ImageRgba8(image.to_rgba8())
            } else {
                DynamicImage::ImageRgb8(image.to_rgb8())
            };
            converted
                .write_with_encoder(encoder)
                .map_err(encode_error)?;
        }
        MediaKind::Tiff => {
            let encoder = with_icc!(TiffEncoder::new(&mut writer));
            image.write_with_encoder(encoder).map_err(encode_error)?;
        }
        MediaKind::Bmp => {
            let converted = if image.color().has_alpha() {
                DynamicImage::ImageRgba8(image.to_rgba8())
            } else {
                DynamicImage::ImageRgb8(image.to_rgb8())
            };
            converted
                .write_with_encoder(BmpEncoder::new(&mut writer))
                .map_err(encode_error)?;
        }
        MediaKind::Gif => {
            return Err(CoreError::UnsupportedFormat(
                "editing GIF images is not supported".into(),
            ));
        }
        MediaKind::Mp4 | MediaKind::Mov | MediaKind::WebM | MediaKind::Mkv => {
            return Err(videos_cant_be_edited());
        }
    }

    writer.flush()?;
    let file = writer
        .into_inner()
        .map_err(|error| CoreError::Io(error.into_error()))?;
    file.sync_all()?;
    Ok(warnings)
}

/// Carry EXIF, and for JPEG XMP, from the source into the freshly written `destination`.
///
/// EXIF Orientation is reset to 1 because the rotation is now baked into the pixels (a stale
/// value would rotate the image a second time), and the pixel-dimension tags are updated. Date
/// taken, camera and lens tags come across untouched. An embedded EXIF thumbnail is not removed.
/// Returns warnings for anything that could not be preserved.
pub fn carry_metadata(source: &Source, destination: &Path, size: (u32, u32)) -> Vec<String> {
    let mut warnings = Vec::new();

    if let Some(xmp) = &source.xmp {
        let spliced = fs::read(destination)
            .ok()
            .and_then(|bytes| insert_jpeg_xmp(&bytes, xmp))
            .map(|bytes| fs::write(destination, bytes));
        if !matches!(spliced, Some(Ok(()))) {
            warnings.push("The XMP metadata could not be kept.".to_string());
        }
    }

    let has_exif = File::open(&source.path)
        .ok()
        .and_then(|file| {
            ExifReader::new()
                .read_from_container(&mut std::io::BufReader::new(file))
                .ok()
        })
        .is_some_and(|exif| exif.fields().any(|field| field.ifd_num == In::PRIMARY));

    if has_exif {
        let carried = Metadata::new_from_path(&source.path).map_err(|error| error.to_string());
        let written = carried.and_then(|mut metadata| {
            metadata.set_tag(ExifTag::Orientation(vec![1]));
            metadata.set_tag(ExifTag::ExifImageWidth(vec![size.0]));
            metadata.set_tag(ExifTag::ExifImageHeight(vec![size.1]));
            metadata
                .write_to_file(destination)
                .map_err(|error| error.to_string())
        });
        if written.is_err() {
            warnings.push("The camera details (EXIF) could not be kept.".to_string());
        }
    }

    warnings
}

/// Walk the JPEG segments before the image data, yielding `(marker, start, end)` where
/// `start..end` is the whole segment including its marker bytes.
fn jpeg_segments(bytes: &[u8]) -> Vec<(u8, usize, usize)> {
    let mut segments = Vec::new();
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return segments;
    }
    let mut position = 2;
    while position + 4 <= bytes.len() && bytes[position] == 0xFF {
        let marker = bytes[position + 1];
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        let length = usize::from(u16::from_be_bytes([
            bytes[position + 2],
            bytes[position + 3],
        ]));
        let end = position + 2 + length;
        if length < 2 || end > bytes.len() {
            break;
        }
        segments.push((marker, position, end));
        position = end;
    }
    segments
}

/// The first XMP packet (namespace header included) found in a JPEG's APP1 segments.
pub fn read_jpeg_xmp(bytes: &[u8]) -> Option<Vec<u8>> {
    jpeg_segments(bytes)
        .into_iter()
        .find(|&(marker, start, end)| {
            marker == 0xE1 && bytes[start + 4..end].starts_with(XMP_NAMESPACE)
        })
        .map(|(_, start, end)| bytes[start + 4..end].to_vec())
}

/// Insert an XMP packet as an APP1 segment after SOI and any leading APP0 (JFIF) segment.
/// Returns `None` if the packet does not fit in one segment or the input is not a JPEG.
pub fn insert_jpeg_xmp(bytes: &[u8], payload: &[u8]) -> Option<Vec<u8>> {
    let length = payload.len() + 2;
    if length > usize::from(u16::MAX) {
        return None;
    }
    let segments = jpeg_segments(bytes);
    if bytes.len() < 2 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return None;
    }
    let insert_at = segments
        .iter()
        .take_while(|&&(marker, _, _)| marker == 0xE0)
        .last()
        .map_or(2, |&(_, _, end)| end);

    let mut output = Vec::with_capacity(bytes.len() + length + 2);
    output.extend_from_slice(&bytes[..insert_at]);
    output.extend_from_slice(&[0xFF, 0xE1]);
    output.extend_from_slice(&(length as u16).to_be_bytes());
    output.extend_from_slice(payload);
    output.extend_from_slice(&bytes[insert_at..]);
    Some(output)
}
