use super::*;

use std::fs;
use std::path::PathBuf;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use image::DynamicImage;

use crate::ErrorCode;
use std::sync::Arc;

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
#[cfg(feature = "video")]
fn patterned_video(dir: &std::path::Path, name: &str, total: usize) -> PathBuf {
    let data: Vec<u8> = (0..total).map(|index| (index % 251) as u8).collect();
    let path = dir.join(name);
    fs::write(&path, data).expect("video fixture");
    path
}

#[cfg(feature = "video")]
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

#[cfg(feature = "video")]
#[test]
fn a_read_past_the_end_is_an_error() {
    let temp = tempfile::tempdir().expect("tempdir");
    let path = patterned_video(temp.path(), "clip.webm", 100);
    let reader = open_video(&path).expect("reader");

    let error = reader.read_at(90, 20).expect_err("past the end");

    assert_eq!(error.kind(), std::io::ErrorKind::UnexpectedEof);
}

#[cfg(feature = "video")]
#[test]
fn an_empty_video_opens_with_a_total_of_zero() {
    let temp = tempfile::tempdir().expect("tempdir");
    let path = temp.path().join("empty.mkv");
    fs::write(&path, b"").expect("fixture");

    let reader = open_video(&path).expect("reader");

    assert_eq!(reader.total(), 0);
    assert_eq!(reader.mime(), "video/x-matroska");
}

#[cfg(feature = "video")]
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
        open_video(std::path::Path::new("relative.mp4"))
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

#[cfg(feature = "video")]
#[test]
fn videos_do_not_apply_the_image_size_cap_and_images_are_unchanged() {
    let temp = tempfile::tempdir().expect("tempdir");
    let path = temp.path().join("big.mp4");
    let file = fs::File::create(&path).expect("create");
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
