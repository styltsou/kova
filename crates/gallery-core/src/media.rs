//! Original-file access for the viewer's `media://` protocol.
//!
//! Ordinary images are served byte-for-byte: the webview decodes and displays them, which also
//! applies EXIF orientation. Two kinds need a *rendition* instead: TIFF (webviews cannot show
//! it) and images whose long edge exceeds [`MAX_NATIVE_EDGE`] (decoding a 100 MP JPEG inside the
//! webview can stall the UI). A rendition is decoded here, rotated upright, downscaled to fit,
//! and re-encoded. Everything is validated at this boundary: the key must decode to an absolute
//! path that canonicalizes to a regular file with a supported image extension.
//!
//! Videos never come through here as bytes. [`open_video`] validates one and returns a
//! [`VideoReader`] for positioned reads; the local video server in `src-tauri` streams them.

use std::fs::{self, File};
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

/// A satisfiable byte range, resolved against a file size: both ends are offsets inside the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ByteRange {
    pub start: u64,
    pub end_inclusive: u64,
}

/// A `Range` header that names no byte of the file (answer `416`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unsatisfiable;

/// Parse an HTTP `Range` header value against a file of `total` bytes.
///
/// Accepts `bytes=a-b`, `bytes=a-` and `bytes=-n`. `b` past the end is clamped, `-n` larger than
/// the file means the whole file, and numbers too large for `u64` saturate. A range that starts at
/// or after the end, `bytes=-0`, or any range on an empty file is [`Unsatisfiable`]. A header that
/// is malformed (another unit, `a > b`, junk, several ranges) is treated as `bytes=0-`.
pub fn parse_range(header: &str, total: u64) -> Result<ByteRange, Unsatisfiable> {
    if total == 0 {
        return Err(Unsatisfiable);
    }
    let last = total - 1;
    let whole = ByteRange {
        start: 0,
        end_inclusive: last,
    };

    let Some((unit, spec)) = header.trim().split_once('=') else {
        return Ok(whole);
    };
    if !unit.trim().eq_ignore_ascii_case("bytes") || spec.contains(',') {
        return Ok(whole);
    }
    let Some((first, end)) = spec.split_once('-') else {
        return Ok(whole);
    };
    let (first, end) = (first.trim(), end.trim());

    match (first.is_empty(), end.is_empty()) {
        (true, true) => Ok(whole),
        (true, false) => match parse_digits(end) {
            None => Ok(whole),
            Some(0) => Err(Unsatisfiable),
            Some(count) => Ok(ByteRange {
                start: total.saturating_sub(count),
                end_inclusive: last,
            }),
        },
        (false, true) => match parse_digits(first) {
            None => Ok(whole),
            Some(start) if start >= total => Err(Unsatisfiable),
            Some(start) => Ok(ByteRange {
                start,
                end_inclusive: last,
            }),
        },
        (false, false) => match (parse_digits(first), parse_digits(end)) {
            (Some(start), Some(end)) if start <= end => {
                if start >= total {
                    Err(Unsatisfiable)
                } else {
                    Ok(ByteRange {
                        start,
                        end_inclusive: end.min(last),
                    })
                }
            }
            _ => Ok(whole),
        },
    }
}

/// Decimal digits only; a value too large for `u64` saturates instead of failing.
fn parse_digits(text: &str) -> Option<u64> {
    if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    Some(text.parse::<u64>().unwrap_or(u64::MAX))
}

/// Positioned read that does not move a shared cursor.
#[cfg(unix)]
fn read_exact_at(file: &File, buffer: &mut [u8], offset: u64) -> std::io::Result<()> {
    use std::os::unix::fs::FileExt;
    file.read_exact_at(buffer, offset)
}

#[cfg(windows)]
fn read_exact_at(file: &File, mut buffer: &mut [u8], mut offset: u64) -> std::io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buffer.is_empty() {
        let read = file.seek_read(buffer, offset)?;
        if read == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        buffer = &mut buffer[read..];
        offset += read as u64;
    }
    Ok(())
}

#[cfg(not(any(unix, windows)))]
fn read_exact_at(file: &File, buffer: &mut [u8], offset: u64) -> std::io::Result<()> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = file;
    file.seek(SeekFrom::Start(offset))?;
    file.read_exact(buffer)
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

    let size = fs::metadata(&canonical)?.len();
    // Videos are never read whole, so the in-memory cap does not apply to them.
    if !kind.is_video() && size > MAX_MEDIA_BYTES {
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

/// A validated video: a canonical regular file with a video extension.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoFile {
    pub path: PathBuf,
    /// Size at validation time. [`VideoReader::total`] is the size of the opened file.
    pub size: u64,
    pub mime: &'static str,
}

/// Validate a path that must be a video (as opposed to the image paths above): it must
/// canonicalize to a regular file with a video extension. The image size cap does not apply.
pub fn validate_video(path: &Path) -> CoreResult<VideoFile> {
    let file = validate(path)?;
    if !file.kind.is_video() {
        return Err(CoreError::UnsupportedFormat("not a video".into()));
    }
    Ok(VideoFile {
        path: file.path,
        size: file.size,
        mime: file.kind.mime_type(),
    })
}

/// An open video for positioned reads. It holds one file handle and no cursor, so many
/// requests may read through one `Arc<VideoReader>` at once. A video is never read whole.
#[derive(Debug)]
pub struct VideoReader {
    file: File,
    total: u64,
    mime: &'static str,
}

impl VideoReader {
    /// Size of the opened file, in bytes.
    pub fn total(&self) -> u64 {
        self.total
    }

    pub fn mime(&self) -> &'static str {
        self.mime
    }

    /// Read exactly `len` bytes at `offset`. A read that reaches past the end of the file is an
    /// `UnexpectedEof` error, so a file that shrank while streaming surfaces as an error instead
    /// of a short body.
    pub fn read_at(&self, offset: u64, len: usize) -> std::io::Result<Vec<u8>> {
        let mut bytes = vec![0u8; len];
        read_exact_at(&self.file, &mut bytes, offset)?;
        Ok(bytes)
    }
}

/// Validate `path` as a video and open it for positioned reads.
pub fn open_video(path: &Path) -> CoreResult<VideoReader> {
    let video = validate_video(path)?;
    let file = File::open(&video.path)?;
    let total = file.metadata()?.len();
    Ok(VideoReader {
        file,
        total,
        mime: video.mime,
    })
}

fn refuse_whole_video(file: &Validated) -> CoreResult<()> {
    if file.kind.is_video() {
        return Err(CoreError::UnsupportedFormat(
            "videos are streamed in ranges, not read whole".into(),
        ));
    }
    Ok(())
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
        refuse_whole_video(&file)?;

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

    // ---- video ranges -----------------------------------------------------------------

    fn range(start: u64, end_inclusive: u64) -> Result<ByteRange, Unsatisfiable> {
        Ok(ByteRange {
            start,
            end_inclusive,
        })
    }

    #[test]
    fn parse_range_accepts_every_form() {
        assert_eq!(parse_range("bytes=0-99", 1000), range(0, 99));
        assert_eq!(parse_range("bytes=500-", 1000), range(500, 999));
        assert_eq!(parse_range("bytes=-100", 1000), range(900, 999));
        assert_eq!(parse_range("bytes=0-0", 1000), range(0, 0));
        assert_eq!(parse_range(" Bytes = 10 - 20 ", 1000), range(10, 20));
    }

    #[test]
    fn parse_range_clamps_to_the_file() {
        assert_eq!(parse_range("bytes=900-5000", 1000), range(900, 999));
        assert_eq!(parse_range("bytes=-5000", 1000), range(0, 999));
        assert_eq!(parse_range("bytes=999-", 1000), range(999, 999));
    }

    #[test]
    fn parse_range_reports_unsatisfiable_ranges() {
        assert_eq!(parse_range("bytes=1000-", 1000), Err(Unsatisfiable));
        assert_eq!(parse_range("bytes=1000-1010", 1000), Err(Unsatisfiable));
        assert_eq!(parse_range("bytes=-0", 1000), Err(Unsatisfiable));
        assert_eq!(parse_range("bytes=0-", 0), Err(Unsatisfiable));
    }

    #[test]
    fn parse_range_saturates_instead_of_overflowing() {
        let huge = "99999999999999999999999999";
        assert_eq!(
            parse_range(&format!("bytes={huge}-"), 1000),
            Err(Unsatisfiable)
        );
        assert_eq!(parse_range(&format!("bytes=5-{huge}"), 1000), range(5, 999));
        assert_eq!(parse_range(&format!("bytes=-{huge}"), 1000), range(0, 999));
        assert_eq!(
            parse_range("bytes=18446744073709551615-", u64::MAX),
            Err(Unsatisfiable)
        );
    }

    #[test]
    fn parse_range_treats_malformed_and_multi_range_as_the_whole_file() {
        for header in [
            "",
            "bytes",
            "bytes=",
            "bytes=-",
            "bytes=abc",
            "bytes=a-b",
            "bytes=5-2",
            "bytes=+5-9",
            "bytes=1-2-3",
            "items=0-5",
            "bytes=0-5,10-15",
            "bytes=-5,-10",
        ] {
            assert_eq!(parse_range(header, 1000), range(0, 999), "{header:?}");
        }
    }

    /// A file where every byte is its offset modulo 251, so any slice is easy to check.
    fn patterned_video(dir: &Path, name: &str, total: usize) -> PathBuf {
        let data: Vec<u8> = (0..total).map(|index| (index % 251) as u8).collect();
        let path = dir.join(name);
        fs::write(&path, data).expect("video fixture");
        path
    }

    #[test]
    fn a_video_reader_reads_positioned_slices_and_reports_the_size() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = patterned_video(temp.path(), "clip.MP4", 1000);

        let reader = open_video(&path).expect("reader");

        assert_eq!(reader.total(), 1000);
        assert_eq!(reader.mime(), "video/mp4");
        assert_eq!(reader.read_at(0, 3).expect("start"), vec![0, 1, 2]);
        assert_eq!(
            reader.read_at(248, 5).expect("middle"),
            vec![248, 249, 250, 0, 1]
        );
        assert_eq!(reader.read_at(995, 5).expect("tail").len(), 5);
        // Reads do not share a cursor, so the order of calls does not matter.
        assert_eq!(reader.read_at(1, 1).expect("again"), vec![1]);
    }

    #[test]
    fn a_read_past_the_end_is_an_error() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = patterned_video(temp.path(), "clip.webm", 100);
        let reader = open_video(&path).expect("reader");

        let error = reader.read_at(90, 20).expect_err("past the end");

        assert_eq!(error.kind(), std::io::ErrorKind::UnexpectedEof);
    }

    #[test]
    fn an_empty_video_opens_with_a_total_of_zero() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("empty.mkv");
        fs::write(&path, b"").expect("fixture");

        let reader = open_video(&path).expect("reader");

        assert_eq!(reader.total(), 0);
        assert_eq!(reader.mime(), "video/x-matroska");
    }

    #[test]
    fn validate_video_canonicalizes_and_refuses_images_and_missing_files() {
        let temp = tempfile::tempdir().expect("tempdir");
        let video = temp.path().join("clip.mov");
        fs::write(&video, b"mov").expect("fixture");
        let image = temp.path().join("photo.png");
        fs::write(&image, b"png").expect("fixture");

        let valid = validate_video(&video).expect("video");
        assert_eq!(valid.path, video.canonicalize().expect("canonical"));
        assert_eq!(valid.size, 3);
        assert_eq!(
            validate_video(&image).expect_err("image").code(),
            ErrorCode::UnsupportedFormat
        );
        assert_eq!(
            open_video(&temp.path().join("missing.mp4"))
                .expect_err("missing")
                .code(),
            ErrorCode::NotFound
        );
        assert_eq!(
            open_video(Path::new("relative.mp4"))
                .expect_err("relative")
                .code(),
            ErrorCode::NotFound
        );
    }

    #[test]
    fn whole_reads_refuse_videos() {
        let temp = tempfile::tempdir().expect("tempdir");
        let video = temp.path().join("clip.mov");
        fs::write(&video, b"mov").expect("fixture");
        let service = MediaService::new();

        assert_eq!(
            service.get(&video).expect_err("whole video").code(),
            ErrorCode::UnsupportedFormat
        );
        assert_eq!(
            read_media(&video).expect_err("whole video").code(),
            ErrorCode::UnsupportedFormat
        );
    }

    #[test]
    fn videos_do_not_apply_the_image_size_cap_and_images_are_unchanged() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("big.mp4");
        let file = File::create(&path).expect("create");
        file.set_len(MAX_MEDIA_BYTES + 1).expect("sparse");
        let service = MediaService::new();

        assert_eq!(
            open_video(&path).expect("reader").total(),
            MAX_MEDIA_BYTES + 1
        );

        let image = temp.path().join("plain.png");
        RgbImage::from_pixel(8, 8, Rgb([5, 5, 5]))
            .save(&image)
            .expect("png");
        assert_eq!(
            service.get(&image).expect("image").bytes,
            fs::read(&image).expect("original")
        );
    }
}
