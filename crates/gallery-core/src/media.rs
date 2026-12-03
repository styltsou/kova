//! Original-file access for the viewer's `media://` protocol.
//!
//! Ordinary images are served byte-for-byte: the webview decodes and displays them, which also
//! applies EXIF orientation. Two kinds need a *rendition* instead: TIFF (webviews cannot show
//! it) and images whose long edge exceeds [`MAX_NATIVE_EDGE`] (decoding a 100 MP JPEG inside the
//! webview can stall the UI). A rendition is decoded here, rotated upright, downscaled to fit,
//! and re-encoded. Everything is validated at this boundary: the key must decode to an absolute
//! path that canonicalizes to a regular file with a supported image extension.

use std::fs;
use std::io::Cursor;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use image::{DynamicImage, ImageFormat};
use lru::LruCache;

use crate::error::{CoreError, CoreResult};
use crate::meta::{modified_at_ms, read_meta};
use crate::model::MediaKind;
use crate::scan::canonicalize_file;
use crate::thumbs::apply_orientation;

/// Original files larger than this are refused instead of being read into memory.
pub const MAX_MEDIA_BYTES: u64 = 512 * 1024 * 1024;

/// Longest edge, in pixels, the webview is trusted to decode itself. Larger images, and TIFF,
/// are served as a downscaled rendition. A future path may load full resolution when zoom
/// exceeds 100%.
pub const MAX_NATIVE_EDGE: u32 = 8_000;

/// Renditions are JPEG at this quality (or PNG when the image has transparency).
const RENDITION_JPEG_QUALITY: u8 = 90;

/// Decoded renditions kept for quick back-and-forth stepping.
const RENDITION_CACHE_ENTRIES: usize = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaFile {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
}

/// Decode a URL-safe base64 key into an absolute path. Shared by `thumb://` and `media://`.
pub fn decode_key(encoded: &str) -> CoreResult<PathBuf> {
    let bytes = URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|_| CoreError::InvalidPath("invalid media key".into()))?;
    let path = String::from_utf8(bytes)
        .map_err(|_| CoreError::InvalidPath("media key is not UTF-8".into()))?;
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return Err(CoreError::InvalidPath("media path is not absolute".into()));
    }
    Ok(path)
}

struct Validated {
    path: PathBuf,
    kind: MediaKind,
    size: u64,
}

fn validate(path: &Path) -> CoreResult<Validated> {
    let canonical = canonicalize_file(path)?;

    let kind = canonical
        .extension()
        .and_then(|extension| extension.to_str())
        .and_then(MediaKind::from_extension)
        .ok_or_else(|| CoreError::UnsupportedFormat("not a supported image extension".into()))?;

    if kind.is_video() {
        // Range streaming arrives with task T2.
        return Err(CoreError::UnsupportedFormat(
            "video playback is not available yet".into(),
        ));
    }

    let size = fs::metadata(&canonical)?.len();
    if size > MAX_MEDIA_BYTES {
        return Err(CoreError::UnsupportedFormat(
            "file is too large to open".into(),
        ));
    }

    Ok(Validated {
        path: canonical,
        kind,
        size,
    })
}

/// Whether the webview should be handed a rendition instead of the original bytes. Decided from
/// the file header only, so it never decodes pixels.
fn needs_rendition(file: &Validated) -> bool {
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
fn render(path: &Path, kind: MediaKind) -> CoreResult<MediaFile> {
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
    if needs_rendition(&file) {
        return render(&file.path, file.kind);
    }
    let bytes = fs::read(&file.path)?;
    Ok(MediaFile {
        bytes,
        mime: file.kind.mime_type(),
    })
}

type RenditionKey = (PathBuf, u64, u64);

/// Serves viewer media with a small cache of renditions and at most one decode in flight, so
/// stepping through a folder of 100 MP photos cannot exhaust memory.
pub struct MediaService {
    renditions: Mutex<LruCache<RenditionKey, Arc<MediaFile>>>,
    decode: Mutex<()>,
}

impl Default for MediaService {
    fn default() -> Self {
        Self::new()
    }
}

impl MediaService {
    pub fn new() -> Self {
        Self {
            renditions: Mutex::new(LruCache::new(
                NonZeroUsize::new(RENDITION_CACHE_ENTRIES).expect("non-zero"),
            )),
            decode: Mutex::new(()),
        }
    }

    pub fn get(&self, path: &Path) -> CoreResult<Arc<MediaFile>> {
        let file = validate(path)?;

        if !needs_rendition(&file) {
            let bytes = fs::read(&file.path)?;
            return Ok(Arc::new(MediaFile {
                bytes,
                mime: file.kind.mime_type(),
            }));
        }

        let key = (
            file.path.clone(),
            fs::metadata(&file.path)
                .map(|m| modified_at_ms(&m))
                .unwrap_or(0),
            file.size,
        );
        if let Some(hit) = self.cached(&key) {
            return Ok(hit);
        }

        // Serialize decodes; whoever waited may find the rendition already made.
        let _decoding = self
            .decode
            .lock()
            .map_err(|_| CoreError::Internal("decode lock poisoned".into()))?;
        if let Some(hit) = self.cached(&key) {
            return Ok(hit);
        }

        let rendition = Arc::new(render(&file.path, file.kind)?);
        if let Ok(mut cache) = self.renditions.lock() {
            cache.put(key, Arc::clone(&rendition));
        }
        Ok(rendition)
    }

    fn cached(&self, key: &RenditionKey) -> Option<Arc<MediaFile>> {
        self.renditions.lock().ok()?.get(key).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ErrorCode;

    #[test]
    fn reads_supported_image_with_mime_type() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("photo.PNG");
        fs::write(&path, b"png-bytes").expect("fixture");

        let media = read_media(&path).expect("media");

        assert_eq!(media.bytes, b"png-bytes");
        assert_eq!(media.mime, "image/png");
    }

    #[test]
    fn missing_file_is_not_found() {
        let temp = tempfile::tempdir().expect("tempdir");
        let error = read_media(&temp.path().join("gone.jpg")).expect_err("missing");
        assert_eq!(error.code(), ErrorCode::NotFound);
    }

    #[test]
    fn deleted_file_after_listing_is_not_found() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("soon-gone.jpg");
        fs::write(&path, b"jpg").expect("fixture");
        assert!(read_media(&path).is_ok());

        fs::remove_file(&path).expect("remove");

        let error = read_media(&path).expect_err("deleted");
        assert_eq!(error.code(), ErrorCode::NotFound);
    }

    #[test]
    fn refuses_non_image_extensions_and_directories() {
        let temp = tempfile::tempdir().expect("tempdir");
        let text = temp.path().join("secrets.txt");
        fs::write(&text, b"hello").expect("fixture");
        fs::create_dir(temp.path().join("folder.jpg")).expect("dir");

        assert_eq!(
            read_media(&text).expect_err("txt").code(),
            ErrorCode::UnsupportedFormat
        );
        assert_eq!(
            read_media(&temp.path().join("folder.jpg"))
                .expect_err("dir")
                .code(),
            ErrorCode::InvalidPath
        );
    }

    #[test]
    fn rejects_relative_and_malformed_keys() {
        assert!(decode_key("not base64!!").is_err());

        let relative = URL_SAFE_NO_PAD.encode(b"../etc/passwd.jpg");
        assert_eq!(
            decode_key(&relative).expect_err("relative").code(),
            ErrorCode::InvalidPath
        );

        let absolute = URL_SAFE_NO_PAD.encode(b"/tmp/photo.jpg");
        assert_eq!(
            decode_key(&absolute).expect("absolute"),
            PathBuf::from("/tmp/photo.jpg")
        );
    }

    #[test]
    fn traversal_segments_resolve_before_validation() {
        let temp = tempfile::tempdir().expect("tempdir");
        let secret = temp.path().join("secret.txt");
        fs::write(&secret, b"secret").expect("fixture");
        let sneaky = temp.path().join("a/../secret.txt");

        // `a` does not exist, so canonicalization fails; even when it resolves, the
        // extension allow-list still blocks non-image files.
        assert!(read_media(&sneaky).is_err());
        assert_eq!(
            read_media(&secret).expect_err("txt").code(),
            ErrorCode::UnsupportedFormat
        );
    }

    // ---- renditions -------------------------------------------------------------------

    use image::{GenericImageView, Rgb, RgbImage, Rgba, RgbaImage};
    use little_exif::exif_tag::ExifTag;
    use little_exif::metadata::Metadata;

    fn decode(media: &MediaFile) -> DynamicImage {
        image::load_from_memory(&media.bytes).expect("rendition decodes")
    }

    #[test]
    fn ordinary_images_are_served_byte_for_byte() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("small.jpg");
        RgbImage::from_pixel(64, 48, Rgb([200, 100, 50]))
            .save(&path)
            .expect("jpeg");

        let media = read_media(&path).expect("media");

        assert_eq!(media.bytes, fs::read(&path).expect("original"));
        assert_eq!(media.mime, "image/jpeg");
    }

    #[test]
    fn tiff_is_served_as_a_decodable_rendition() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("scan.tif");
        RgbImage::from_pixel(120, 80, Rgb([10, 200, 90]))
            .save(&path)
            .expect("tiff");

        let media = read_media(&path).expect("media");

        assert_eq!(media.mime, "image/jpeg", "webviews cannot show TIFF");
        assert_ne!(media.bytes, fs::read(&path).expect("original"));
        assert_eq!(decode(&media).dimensions(), (120, 80));
    }

    #[test]
    fn an_oversized_jpeg_is_decoded_at_reduced_scale_keeping_aspect_ratio() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("panorama.jpg");
        RgbImage::from_pixel(MAX_NATIVE_EDGE + 400, 200, Rgb([30, 60, 90]))
            .save(&path)
            .expect("jpeg");

        let media = read_media(&path).expect("media");
        let (width, height) = decode(&media).dimensions();

        // Half scale (4200 × 100) still covers the minimum view size, so no full decode.
        assert_eq!((width, height), (4200, 100));
        assert!((RENDITION_MIN_EDGE..=MAX_NATIVE_EDGE).contains(&width));
    }

    #[test]
    fn an_oversized_png_is_downscaled_to_the_edge_limit() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("panorama.png");
        RgbImage::from_pixel(MAX_NATIVE_EDGE + 400, 200, Rgb([30, 60, 90]))
            .save(&path)
            .expect("png");

        let media = read_media(&path).expect("media");
        let (width, height) = decode(&media).dimensions();

        assert_eq!(width, MAX_NATIVE_EDGE);
        assert!(
            (height as i64 - 190).abs() <= 1,
            "aspect ratio kept, got {height}"
        );
    }

    #[test]
    fn an_image_exactly_at_the_limit_is_not_re_encoded() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("at-limit.png");
        RgbImage::from_pixel(MAX_NATIVE_EDGE, 8, Rgb([1, 2, 3]))
            .save(&path)
            .expect("png");

        let media = read_media(&path).expect("media");

        assert_eq!(media.bytes, fs::read(&path).expect("original"));
    }

    #[test]
    fn rendition_applies_exif_orientation_because_the_webview_will_not() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("rotated.jpg");
        // Stored 8,100 × 40 with orientation 6 (rotate 90° clockwise): displayed upright it is
        // tall and narrow.
        RgbImage::from_pixel(MAX_NATIVE_EDGE + 100, 40, Rgb([200, 0, 0]))
            .save(&path)
            .expect("jpeg");
        let mut metadata = Metadata::new();
        metadata.set_tag(ExifTag::Orientation(vec![6]));
        metadata.write_to_file(&path).expect("orientation");

        let media = read_media(&path).expect("media");
        let (width, height) = decode(&media).dimensions();

        assert!(
            height > width,
            "upright rendition is portrait, got {width}x{height}"
        );
        assert_eq!(height, MAX_NATIVE_EDGE);
    }

    #[test]
    fn rendition_keeps_transparency_as_png() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("sticker.png");
        RgbaImage::from_pixel(MAX_NATIVE_EDGE + 50, 6, Rgba([255, 0, 0, 0]))
            .save(&path)
            .expect("png");

        let media = read_media(&path).expect("media");

        assert_eq!(media.mime, "image/png");
        assert!(decode(&media).color().has_alpha());
    }

    #[test]
    fn a_corrupt_oversized_file_is_a_typed_error_not_a_panic() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("broken.tif");
        fs::write(&path, b"II*\0garbage garbage garbage").expect("fixture");

        let error = read_media(&path).expect_err("corrupt tiff");

        assert!(matches!(
            error.code(),
            ErrorCode::CorruptImage | ErrorCode::DecodeFailed
        ));
    }

    #[test]
    fn the_service_reuses_a_rendition_and_notices_a_changed_file() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("scan.tiff");
        RgbImage::from_pixel(50, 50, Rgb([9, 9, 9]))
            .save(&path)
            .expect("tiff");
        let service = MediaService::new();

        let first = service.get(&path).expect("first");
        let again = service.get(&path).expect("again");
        assert!(Arc::ptr_eq(&first, &again), "second request hits the cache");

        RgbImage::from_pixel(60, 40, Rgb([200, 9, 9]))
            .save(&path)
            .expect("rewrite");
        let changed = service.get(&path).expect("changed");
        assert!(!Arc::ptr_eq(&first, &changed));
        assert_eq!(decode(&changed).dimensions(), (60, 40));
    }

    #[test]
    fn the_service_serves_ordinary_images_without_caching_them() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("plain.png");
        RgbImage::from_pixel(10, 10, Rgb([1, 1, 1]))
            .save(&path)
            .expect("png");
        let service = MediaService::new();

        let first = service.get(&path).expect("first");
        let second = service.get(&path).expect("second");

        assert_eq!(first.bytes, second.bytes);
        assert!(!Arc::ptr_eq(&first, &second));
    }

    /// The M2 acceptance test for a 100 MP photo. It allocates several hundred MB, so it is not
    /// part of the default run. Run it with:
    /// `cargo test -p gallery-core --release -- --ignored hundred_megapixel`
    #[test]
    #[ignore = "100 MP; run explicitly in release mode"]
    fn hundred_megapixel_image_opens_as_a_bounded_upright_rendition() {
        use std::time::Instant;

        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("hundred-mp.jpg");

        // 12,500 × 8,000 = 100 MP, stored landscape with orientation 6 so the viewer must also
        // rotate it upright.
        let (width, height) = (12_500u32, 8_000u32);
        let source = RgbImage::from_fn(width, height, |x, y| {
            Rgb([(x % 251) as u8, (y % 241) as u8, ((x + y) % 239) as u8])
        });
        source.save(&path).expect("100 MP jpeg");
        drop(source);
        let mut metadata = Metadata::new();
        metadata.set_tag(ExifTag::Orientation(vec![6]));
        metadata.write_to_file(&path).expect("orientation");

        let service = MediaService::new();
        let started = Instant::now();
        let media = service.get(&path).expect("100 MP opens");
        let cold = started.elapsed();

        let (rendered_width, rendered_height) = decode(&media).dimensions();
        assert!(
            (RENDITION_MIN_EDGE..=MAX_NATIVE_EDGE).contains(&rendered_height),
            "long edge between the view minimum and the cap, got {rendered_height}"
        );
        assert!(rendered_width < rendered_height, "rotated upright");
        assert!(
            media.bytes.len() < 40 * 1024 * 1024,
            "rendition is far smaller than the original"
        );

        let started = Instant::now();
        let again = service.get(&path).expect("cached");
        let warm = started.elapsed();
        assert!(Arc::ptr_eq(&media, &again));

        eprintln!(
            "100 MP: cold {cold:?}, warm {warm:?}, rendition {}x{} ({} KiB)",
            rendered_width,
            rendered_height,
            media.bytes.len() / 1024
        );
    }
}
