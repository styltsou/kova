//! Decoding only as many pixels as a view needs.
//!
//! A JPEG can be decoded at 1/2, 1/4 or 1/8 of its size directly in the DCT domain, which skips
//! most of the inverse transform and leaves a much smaller image to resize. This is how native
//! thumbnailers are fast. For a 24 MP photo it took a 512 px thumbnail from ~330 ms to ~130 ms;
//! for a 100 MP photo it turns a 9 s viewer rendition into roughly a second (see `docs/perf.md`).
//!
//! Only baseline/progressive 8-bit RGB and greyscale JPEGs take the fast path. Anything else
//! (CMYK, 16-bit, arithmetic coding, a decoder error) falls back to the regular full decode, so
//! correctness never depends on the fast path.

use std::fs::File;
use std::io::{BufReader, Cursor};
use std::path::Path;

use image::imageops::FilterType;
use image::{DynamicImage, GrayImage, ImageReader, RgbImage};
use jpeg_decoder::{Decoder, PixelFormat};

use crate::error::{CoreError, CoreResult};
use crate::model::MediaKind;

/// Decode `path` so the result is at least `min_width × min_height` when the source is that big
/// (and the full image when it is not). The orientation is the *stored* one: callers apply EXIF
/// orientation afterwards, and a minimum that must hold for either orientation should be square.
pub fn decode_at_least(
    path: &Path,
    kind: MediaKind,
    min_width: u32,
    min_height: u32,
    lift_limits: bool,
) -> CoreResult<DynamicImage> {
    if kind.is_video() {
        return Err(CoreError::UnsupportedFormat(
            "videos can't be decoded as images".into(),
        ));
    }
    if kind == MediaKind::Jpeg
        && let Some(image) = scaled_jpeg(path, min_width, min_height)
    {
        return Ok(image);
    }
    full_decode(path, lift_limits)
}

/// [`decode_at_least`] for an encoded image already in memory, with the default decoder limits.
/// Used where the bytes must be checked (hashed) before they are decoded.
pub fn decode_bytes_at_least(
    bytes: &[u8],
    kind: MediaKind,
    min_width: u32,
    min_height: u32,
) -> CoreResult<DynamicImage> {
    if kind.is_video() {
        return Err(CoreError::UnsupportedFormat(
            "videos can't be decoded as images".into(),
        ));
    }
    if kind == MediaKind::Jpeg
        && let Some(image) = scaled_jpeg_from(Cursor::new(bytes), min_width, min_height)
    {
        return Ok(image);
    }
    ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|error| CoreError::DecodeFailed(error.to_string()))?
        .decode()
        .map_err(|error| CoreError::CorruptImage(error.to_string()))
}

/// The JPEG fast path. `None` means "use the full decode instead", never an error.
fn scaled_jpeg(path: &Path, min_width: u32, min_height: u32) -> Option<DynamicImage> {
    let file = File::open(path).ok()?;
    scaled_jpeg_from(BufReader::new(file), min_width, min_height)
}

fn scaled_jpeg_from(
    reader: impl std::io::Read,
    min_width: u32,
    min_height: u32,
) -> Option<DynamicImage> {
    let mut decoder = Decoder::new(reader);
    decoder.read_info().ok()?;
    let info = decoder.info()?;

    // `Decoder::scale` picks the smallest scale covering the request in *at least one* axis,
    // which for a panorama is the wrong axis. Choose the divisor so *both* sides cover the
    // request, then ask for exactly that size so `scale` cannot go smaller.
    let (full_width, full_height) = (u32::from(info.width), u32::from(info.height));
    let (need_width, need_height) = (min_width.min(full_width), min_height.min(full_height));
    let divisor = [8u32, 4, 2, 1]
        .into_iter()
        .find(|d| full_width.div_ceil(*d) >= need_width && full_height.div_ceil(*d) >= need_height)
        .unwrap_or(1);
    let request_width = u16::try_from(full_width.div_ceil(divisor)).ok()?;
    let request_height = u16::try_from(full_height.div_ceil(divisor)).ok()?;
    let (width, height) = decoder.scale(request_width, request_height).ok()?;
    if u32::from(width) < need_width || u32::from(height) < need_height {
        return None;
    }
    let pixels = decoder.decode().ok()?;

    match decoder.info()?.pixel_format {
        PixelFormat::RGB24 => RgbImage::from_raw(u32::from(width), u32::from(height), pixels)
            .map(DynamicImage::ImageRgb8),
        PixelFormat::L8 => GrayImage::from_raw(u32::from(width), u32::from(height), pixels)
            .map(DynamicImage::ImageLuma8),
        // CMYK and 16-bit need conversions the regular decoder already does correctly.
        _ => None,
    }
}

fn full_decode(path: &Path, lift_limits: bool) -> CoreResult<DynamicImage> {
    let mut reader = ImageReader::open(path)
        .map_err(|error| CoreError::DecodeFailed(error.to_string()))?
        .with_guessed_format()
        .map_err(|error| CoreError::DecodeFailed(error.to_string()))?;
    if lift_limits {
        reader.no_limits();
    }
    reader
        .decode()
        .map_err(|error| CoreError::CorruptImage(error.to_string()))
}

/// Shrink with a quality/speed trade-off suited to the amount: a fast area-averaging filter for
/// large reductions (where it is also sharper than a tent filter), a tent filter for small ones.
fn shrink(image: &DynamicImage, width: u32, height: u32) -> DynamicImage {
    let factor = f64::from(image.width()) / f64::from(width.max(1));
    if factor >= 2.0 {
        image.thumbnail_exact(width, height)
    } else {
        image.resize_exact(width, height, FilterType::Triangle)
    }
}

/// Scale down so the *shorter* side is `side`, keeping the aspect ratio. Never upscales. This is
/// the thumbnail shape: the grid crops it to a square with CSS, and the viewer can show it whole
/// as an instant placeholder.
pub fn fill_shorter_side(image: DynamicImage, side: u32) -> DynamicImage {
    let short = image.width().min(image.height());
    if short <= side {
        return image;
    }
    let scale = f64::from(side) / f64::from(short);
    let width = ((f64::from(image.width()) * scale).round() as u32).max(1);
    let height = ((f64::from(image.height()) * scale).round() as u32).max(1);
    shrink(&image, width, height)
}

/// Scale down so the *longer* side is at most `edge`, keeping the aspect ratio. Never upscales.
pub fn fit_longer_side(image: DynamicImage, edge: u32) -> DynamicImage {
    let long = image.width().max(image.height());
    if long <= edge {
        return image;
    }
    let scale = f64::from(edge) / f64::from(long);
    let width = ((f64::from(image.width()) * scale).round() as u32).max(1);
    let height = ((f64::from(image.height()) * scale).round() as u32).max(1);
    shrink(&image, width, height)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{GenericImageView, Rgb};

    fn photo(path: &Path, width: u32, height: u32) {
        RgbImage::from_fn(width, height, |x, y| {
            Rgb([
                (x * 255 / width) as u8,
                (y * 255 / height) as u8,
                ((x + y) % 200) as u8,
            ])
        })
        .save(path)
        .expect("jpeg fixture");
    }

    fn mean_difference(left: &DynamicImage, right: &DynamicImage) -> f64 {
        let (left, right) = (left.to_rgb8(), right.to_rgb8());
        let total: u64 = left
            .as_raw()
            .iter()
            .zip(right.as_raw())
            .map(|(a, b)| u64::from(a.abs_diff(*b)))
            .sum();
        total as f64 / left.as_raw().len() as f64
    }

    #[test]
    fn decodes_the_smallest_dct_scale_that_still_covers_the_request() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("big.jpg");
        photo(&path, 2000, 1600);

        let image = decode_at_least(&path, MediaKind::Jpeg, 256, 256, false).expect("decode");

        // 1/4 scale is 500 × 400; 1/8 would be 250 × 200, too small for 256.
        assert_eq!(image.dimensions(), (500, 400));
    }

    #[test]
    fn both_sides_cover_the_request_even_for_a_panorama() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("panorama.jpg");
        photo(&path, 1600, 400);

        // Half scale would be 800 × 200: the height would fall short of 256, so full scale.
        let image = decode_at_least(&path, MediaKind::Jpeg, 256, 256, false).expect("decode");
        assert_eq!(image.dimensions(), (1600, 400));

        // A request both sides of 1/4 scale can cover does use it.
        let image = decode_at_least(&path, MediaKind::Jpeg, 300, 100, false).expect("decode");
        assert_eq!(image.dimensions(), (400, 100));
    }

    #[test]
    fn the_fast_path_matches_a_full_decode_after_resizing() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("match.jpg");
        photo(&path, 800, 600);

        let fast = decode_at_least(&path, MediaKind::Jpeg, 200, 200, false).expect("fast");
        let reference = full_decode(&path, false).expect("full").resize_exact(
            fast.width(),
            fast.height(),
            FilterType::Triangle,
        );

        assert!(
            mean_difference(&fast, &reference) < 4.0,
            "visually the same image"
        );
    }

    #[test]
    fn small_images_and_requests_larger_than_the_image_decode_at_full_size() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("small.jpg");
        photo(&path, 300, 200);

        let image = decode_at_least(&path, MediaKind::Jpeg, 512, 512, false).expect("decode");

        assert_eq!(image.dimensions(), (300, 200));
    }

    #[test]
    fn greyscale_jpegs_take_the_fast_path() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("grey.jpg");
        GrayImage::from_fn(1000, 500, |x, _| image::Luma([(x % 256) as u8]))
            .save(&path)
            .expect("grey jpeg");

        let image = decode_at_least(&path, MediaKind::Jpeg, 125, 60, false).expect("decode");

        assert_eq!(image.dimensions(), (125, 63));
        assert!(matches!(image, DynamicImage::ImageLuma8(_)));
    }

    #[test]
    fn a_damaged_jpeg_falls_back_instead_of_failing_in_the_fast_path() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("truncated.jpg");
        photo(&path, 800, 600);
        let bytes = std::fs::read(&path).expect("bytes");
        std::fs::write(&path, &bytes[..bytes.len() * 2 / 3]).expect("truncate");

        // Either the lenient full decoder recovers it or a typed error comes back; never a panic.
        match decode_at_least(&path, MediaKind::Jpeg, 200, 200, false) {
            Ok(image) => assert_eq!(image.dimensions(), (800, 600)),
            Err(error) => assert!(matches!(
                error.code(),
                crate::ErrorCode::CorruptImage | crate::ErrorCode::DecodeFailed
            )),
        }
    }

    #[test]
    fn other_formats_use_the_regular_decoder() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("plain.png");
        photo(&path, 640, 480);

        let image = decode_at_least(&path, MediaKind::Png, 100, 100, false).expect("decode");

        assert_eq!(image.dimensions(), (640, 480));
    }

    #[test]
    fn fill_keeps_the_aspect_with_the_short_side_at_the_target_and_never_upscales() {
        let wide = DynamicImage::ImageRgb8(RgbImage::new(1200, 300));
        assert_eq!(fill_shorter_side(wide, 256).dimensions(), (1024, 256));

        let tall = DynamicImage::ImageRgb8(RgbImage::new(300, 900));
        assert_eq!(fill_shorter_side(tall, 100).dimensions(), (100, 300));

        let tiny = DynamicImage::ImageRgb8(RgbImage::new(40, 20));
        assert_eq!(fill_shorter_side(tiny, 256).dimensions(), (40, 20));
    }

    #[test]
    fn fit_caps_the_long_side_and_never_upscales() {
        // Same rule as the 8,000 px rendition cap, at a size that stays fast in debug builds.
        let large = DynamicImage::ImageRgb8(RgbImage::new(1_200, 300));
        assert_eq!(fit_longer_side(large, 800).dimensions(), (800, 200));

        let small = DynamicImage::ImageRgb8(RgbImage::new(500, 400));
        assert_eq!(fit_longer_side(small, 800).dimensions(), (500, 400));
    }
}
