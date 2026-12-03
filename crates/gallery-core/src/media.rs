//! Original-file access for the viewer's `media://` protocol.
//!
//! Ordinary images are served byte-for-byte: the webview decodes and displays them, which also
//! applies EXIF orientation. Two kinds need a *rendition* instead: TIFF (webviews cannot show
//! it) and images whose long edge exceeds [`MAX_NATIVE_EDGE`] (decoding a 100 MP JPEG inside the
//! webview can stall the UI). A rendition is decoded here, rotated upright, downscaled to fit,
//! and re-encoded. Everything is validated at this boundary: the key must decode to an absolute
//! path that canonicalizes to a regular file with a supported image extension.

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

/// Largest body one video response carries. The protocol cannot stream a body, so a video is
/// served as a series of ranged responses of at most this size; the webview asks for the next
/// chunk as it plays. Fixed at 4 MiB until the WebKitGTK measurement in task T2 step 4 says
/// otherwise.
pub const VIDEO_CHUNK_BYTES: u64 = 4 * 1024 * 1024;

/// Renditions are JPEG at this quality (or PNG when the image has transparency).
const RENDITION_JPEG_QUALITY: u8 = 90;

/// Decoded renditions kept for quick back-and-forth stepping.
const RENDITION_CACHE_ENTRIES: usize = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaFile {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
}

/// One slice of a video file, ready to become a `206` (or, for a whole small file, `200`) body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaSlice {
    pub bytes: Vec<u8>,
    pub start: u64,
    /// Offset of the last byte in `bytes`. Meaningless when `total` is 0 (and `bytes` is empty).
    pub end_inclusive: u64,
    pub total: u64,
    pub mime: &'static str,
}

impl MediaSlice {
    /// Whether this slice is the entire file.
    pub fn is_whole_file(&self) -> bool {
        self.start == 0 && self.bytes.len() as u64 == self.total
    }
}

/// A satisfiable byte range, resolved against a file size: both ends are offsets inside the file.
/// It is not yet limited to [`VIDEO_CHUNK_BYTES`]; [`MediaService::read_range`] does that.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ByteRange {
    pub start: u64,
    pub end_inclusive: u64,
}

/// A `Range` header that names no byte of the file (answer `416`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unsatisfiable;

/// What a video request resolves to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VideoReply {
    Slice(MediaSlice),
    Unsatisfiable { total: u64 },
}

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

/// Validate a path that must be a video (as opposed to the image paths above).
fn validate_video(path: &Path) -> CoreResult<Validated> {
    let file = validate(path)?;
    if !file.kind.is_video() {
        return Err(CoreError::UnsupportedFormat("not a video".into()));
    }
    Ok(file)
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

fn read_slice(
    handle: &File,
    total: u64,
    kind: MediaKind,
    range: Option<ByteRange>,
) -> CoreResult<MediaSlice> {
    if total == 0 {
        return Ok(MediaSlice {
            bytes: Vec::new(),
            start: 0,
            end_inclusive: 0,
            total,
            mime: kind.mime_type(),
        });
    }
    let range = range.unwrap_or(ByteRange {
        start: 0,
        end_inclusive: total - 1,
    });
    if range.start > range.end_inclusive || range.start >= total {
        return Err(CoreError::InvalidPath("range is outside the file".into()));
    }
    let end_inclusive = range
        .end_inclusive
        .min(total - 1)
        .min(range.start.saturating_add(VIDEO_CHUNK_BYTES - 1));
    let length = usize::try_from(end_inclusive - range.start + 1)
        .map_err(|_| CoreError::Internal("slice too large".into()))?;
    let mut bytes = vec![0u8; length];
    read_exact_at(handle, &mut bytes, range.start)?;
    Ok(MediaSlice {
        bytes,
        start: range.start,
        end_inclusive,
        total,
        mime: kind.mime_type(),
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

    /// Whether `path` names a video, judged by extension alone (no file access). The protocol
    /// uses it to choose between [`MediaService::get`] and [`MediaService::serve_range`].
    pub fn is_video_path(path: &Path) -> bool {
        path.extension()
            .and_then(|extension| extension.to_str())
            .and_then(MediaKind::from_extension)
            .is_some_and(MediaKind::is_video)
    }

    /// Read one slice of a video with a positioned read. `None` means `bytes=0-`. The slice is
    /// at most [`VIDEO_CHUNK_BYTES`] long, so it may end before `range` does. The file is opened
    /// for this call and closed before it returns.
    pub fn read_range(&self, path: &Path, range: Option<ByteRange>) -> CoreResult<MediaSlice> {
        let file = validate_video(path)?;
        let handle = File::open(&file.path)?;
        let total = handle.metadata()?.len();
        read_slice(&handle, total, file.kind, range)
    }

    /// Resolve a video request: parse the `Range` header (if any) against the file's size and
    /// read the slice. Without a header the answer is the first chunk.
    pub fn serve_range(&self, path: &Path, header: Option<&str>) -> CoreResult<VideoReply> {
        let file = validate_video(path)?;
        let handle = File::open(&file.path)?;
        let total = handle.metadata()?.len();
        if total == 0 {
            return read_slice(&handle, 0, file.kind, None).map(VideoReply::Slice);
        }
        let range = match header {
            None => None,
            Some(header) => match parse_range(header, total) {
                Ok(range) => Some(range),
                Err(Unsatisfiable) => return Ok(VideoReply::Unsatisfiable { total }),
            },
        };
        read_slice(&handle, total, file.kind, range).map(VideoReply::Slice)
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

    /// A three-chunk file where every byte encodes its chunk, so slices are easy to check.
    fn three_chunk_video(dir: &Path) -> (PathBuf, u64) {
        let chunk = VIDEO_CHUNK_BYTES as usize;
        let total = chunk * 2 + 1000;
        let mut data = vec![0u8; total];
        for (index, byte) in data.iter_mut().enumerate() {
            *byte = (index / chunk) as u8 + 1;
        }
        let path = dir.join("clip.MP4");
        fs::write(&path, data).expect("video fixture");
        (path, total as u64)
    }

    fn slice(reply: CoreResult<VideoReply>) -> MediaSlice {
        match reply.expect("reply") {
            VideoReply::Slice(slice) => slice,
            other => panic!("expected a slice, got {other:?}"),
        }
    }

    #[test]
    fn serves_slices_from_the_start_middle_and_end() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (path, total) = three_chunk_video(temp.path());
        let service = MediaService::new();
        let chunk = VIDEO_CHUNK_BYTES;

        let first = slice(service.serve_range(&path, Some("bytes=0-")));
        assert_eq!((first.start, first.end_inclusive), (0, chunk - 1));
        assert_eq!(first.total, total);
        assert_eq!(first.mime, "video/mp4");
        assert_eq!(first.bytes.len() as u64, chunk);
        assert!(first.bytes.iter().all(|byte| *byte == 1));

        let middle = slice(service.serve_range(&path, Some(&format!("bytes={}-", chunk + 10))));
        assert_eq!(middle.start, chunk + 10);
        assert_eq!(middle.end_inclusive, 2 * chunk + 9, "capped at one chunk");
        assert_eq!(middle.bytes.len() as u64, chunk);
        let (second_part, third_part) = middle.bytes.split_at((chunk - 10) as usize);
        assert!(second_part.iter().all(|byte| *byte == 2));
        assert!(third_part.iter().all(|byte| *byte == 3));

        let tail = slice(service.serve_range(&path, Some("bytes=-1000")));
        assert_eq!((tail.start, tail.end_inclusive), (total - 1000, total - 1));
        assert_eq!(tail.bytes.len(), 1000);
        assert!(tail.bytes.iter().all(|byte| *byte == 3));

        let small = slice(service.serve_range(&path, Some("bytes=5-9")));
        assert_eq!(small.bytes, vec![1; 5]);
        assert!(!small.is_whole_file());
    }

    #[test]
    fn a_request_without_a_range_gets_the_first_chunk() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (path, total) = three_chunk_video(temp.path());

        let first = slice(MediaService::new().serve_range(&path, None));

        assert_eq!(
            (first.start, first.end_inclusive),
            (0, VIDEO_CHUNK_BYTES - 1)
        );
        assert_eq!(first.total, total);
        assert!(!first.is_whole_file());
    }

    #[test]
    fn a_small_video_without_a_range_is_one_whole_slice() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("tiny.webm");
        fs::write(&path, b"webm-bytes").expect("fixture");

        let whole = slice(MediaService::new().serve_range(&path, None));

        assert!(whole.is_whole_file());
        assert_eq!(whole.bytes, b"webm-bytes");
        assert_eq!(whole.mime, "video/webm");
    }

    #[test]
    fn an_unsatisfiable_range_is_reported_with_the_total() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (path, total) = three_chunk_video(temp.path());

        let reply = MediaService::new()
            .serve_range(&path, Some(&format!("bytes={total}-")))
            .expect("reply");

        assert_eq!(reply, VideoReply::Unsatisfiable { total });
    }

    #[test]
    fn read_range_clamps_to_the_chunk_and_rejects_ranges_outside_the_file() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (path, total) = three_chunk_video(temp.path());
        let service = MediaService::new();

        let slice = service
            .read_range(
                &path,
                Some(ByteRange {
                    start: 0,
                    end_inclusive: total - 1,
                }),
            )
            .expect("slice");
        assert_eq!(slice.bytes.len() as u64, VIDEO_CHUNK_BYTES);

        let error = service
            .read_range(
                &path,
                Some(ByteRange {
                    start: total,
                    end_inclusive: total,
                }),
            )
            .expect_err("past the end");
        assert_eq!(error.code(), ErrorCode::InvalidPath);
    }

    #[test]
    fn an_empty_video_is_an_empty_slice() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("empty.mkv");
        fs::write(&path, b"").expect("fixture");

        let empty = slice(MediaService::new().serve_range(&path, Some("bytes=0-")));

        assert!(empty.bytes.is_empty());
        assert_eq!(empty.total, 0);
    }

    #[test]
    fn range_reads_refuse_images_and_whole_reads_refuse_videos() {
        let temp = tempfile::tempdir().expect("tempdir");
        let image = temp.path().join("photo.png");
        fs::write(&image, b"png").expect("fixture");
        let video = temp.path().join("clip.mov");
        fs::write(&video, b"mov").expect("fixture");
        let service = MediaService::new();

        assert_eq!(
            service.serve_range(&image, None).expect_err("image").code(),
            ErrorCode::UnsupportedFormat
        );
        assert_eq!(
            service.get(&video).expect_err("whole video").code(),
            ErrorCode::UnsupportedFormat
        );
        assert_eq!(
            read_media(&video).expect_err("whole video").code(),
            ErrorCode::UnsupportedFormat
        );
        assert!(MediaService::is_video_path(&video));
        assert!(!MediaService::is_video_path(&image));
    }

    #[test]
    fn video_requests_do_not_apply_the_image_size_cap_and_images_are_unchanged() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("big.mp4");
        let file = File::create(&path).expect("create");
        file.set_len(MAX_MEDIA_BYTES + 1).expect("sparse");
        let service = MediaService::new();

        let first = slice(service.serve_range(&path, None));
        assert_eq!(first.total, MAX_MEDIA_BYTES + 1);

        let image = temp.path().join("plain.png");
        RgbImage::from_pixel(8, 8, Rgb([5, 5, 5]))
            .save(&image)
            .expect("png");
        assert_eq!(
            service.get(&image).expect("image").bytes,
            fs::read(&image).expect("original")
        );
    }

    #[test]
    fn a_one_gib_file_is_read_in_bounded_slices() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("huge.mkv");
        let total = 1024u64 * 1024 * 1024;
        let file = File::create(&path).expect("create");
        file.set_len(total).expect("sparse file");
        drop(file);
        let service = MediaService::new();

        let mut offset = 0u64;
        let mut slices = 0u64;
        let mut largest = 0usize;
        while offset < total {
            let slice = slice(service.serve_range(&path, Some(&format!("bytes={offset}-"))));
            assert_eq!(slice.start, offset);
            assert!(slice.bytes.len() as u64 <= VIDEO_CHUNK_BYTES);
            largest = largest.max(slice.bytes.len());
            offset = slice.end_inclusive + 1;
            slices += 1;
        }

        assert_eq!(slices, total / VIDEO_CHUNK_BYTES);
        assert_eq!(largest as u64, VIDEO_CHUNK_BYTES);
    }
}
