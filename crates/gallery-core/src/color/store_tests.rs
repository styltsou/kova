//! Where palettes come from: every path agrees, the cache is used and kept honest, every served
//! thumbnail fills its photo's palette in, and moves carry palettes over. All fixtures are generated in temporary
//! folders.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use image::{Rgb, RgbImage};

use super::store::{
    compute_palette, decode_palette, encode_palette, ensure_palette, file_version, media_palette,
    palette_from_thumbnail, store_if_unchanged,
};
use super::{PALETTE_BUCKET, PaletteColor};
use std::sync::atomic::AtomicBool;

use video_frames::{Frame, FrameBackend, FrameError, FrameRequest};

use crate::meta::MetadataCache;
use crate::thumbs::{StalePolicy, ThumbnailConfig, ThumbnailService};

struct Fixture {
    temp: tempfile::TempDir,
    photo: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let photos = temp.path().join("Pictures");
        fs::create_dir(&photos).unwrap();
        let photo = photos.join("blocks.jpg");
        write_photo(&photo, [200, 40, 30]);
        let photo = photo.canonicalize().unwrap();
        Self { temp, photo }
    }

    fn service(&self) -> ThumbnailService {
        ThumbnailService::new(ThumbnailConfig {
            cache_dir: self.temp.path().join("thumbs"),
            freedesktop_cache_dir: None,
            workers: 2,
            video_workers: 1,
            memory_bytes: 8 * 1024 * 1024,
        })
    }

    fn cache(&self) -> Arc<MetadataCache> {
        Arc::new(MetadataCache::open(&self.temp.path().join("metadata.sqlite3")).unwrap())
    }

    fn thumbnail_files(&self) -> usize {
        let root = self.temp.path().join("thumbs");
        fs::read_dir(&root).map_or(0, |buckets| {
            buckets
                .flatten()
                .map(|bucket| fs::read_dir(bucket.path()).map_or(0, |files| files.count()))
                .sum()
        })
    }
}

/// A 1200×900 JPEG: a large blue-grey field, a green band and a small vivid `accent` patch, with
/// a little noise so the clusters have real spread.
fn write_photo(path: &Path, accent: [u8; 3]) {
    let image = RgbImage::from_fn(1200, 900, |x, y| {
        let noise = ((x * 7 + y * 13) % 9) as u8;
        if (500..620).contains(&x) && (300..400).contains(&y) {
            Rgb(accent)
        } else if y > 650 {
            Rgb([40 + noise, 120 + noise, 60])
        } else {
            Rgb([90 + noise, 110 + noise, 150])
        }
    });
    image.save(path).unwrap();
}

fn version_of(path: &Path) -> (u64, u64) {
    file_version(path).unwrap()
}

fn cached(cache: &MetadataCache, path: &Path) -> Option<Vec<PaletteColor>> {
    let (size, mtime) = version_of(path);
    cache.palette(path, size, mtime).unwrap()
}

/// The thumbnail service fills palettes in the background: wait for it.
fn wait_for_palette(cache: &MetadataCache, path: &Path) -> Vec<PaletteColor> {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(palette) = cached(cache, path) {
            return palette;
        }
        assert!(Instant::now() < deadline, "no palette was filled in");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn a_palette_survives_encoding_and_bad_bytes_are_refused() {
    let fixture = Fixture::new();
    let palette = compute_palette(&fixture.photo).unwrap();
    assert!(palette.len() >= 3, "{palette:?}");
    let bytes = encode_palette(&palette);
    assert_eq!(bytes.len(), palette.len() * 12);
    assert_eq!(decode_palette(&bytes).unwrap(), palette);
    assert_eq!(decode_palette(&[]).unwrap(), Vec::new());

    // A torn record, an unknown accent flag, a share above one, too many colors.
    assert!(decode_palette(&bytes[..bytes.len() - 1]).is_none());
    let mut flag = bytes.clone();
    flag[3] = 2;
    assert!(decode_palette(&flag).is_none());
    let mut share = bytes.clone();
    share[4..8].copy_from_slice(&1.5f32.to_le_bytes());
    assert!(decode_palette(&share).is_none());
    assert!(decode_palette(&bytes[..12].repeat(11)).is_none());
}

#[test]
fn every_path_gives_the_same_palette() {
    let fixture = Fixture::new();
    let computed = compute_palette(&fixture.photo).unwrap();

    // A thumbnail the service renders now, the same one served again from memory, and from disk
    // by a new service.
    let service = fixture.service();
    let rendered = service.get(&fixture.photo, PALETTE_BUCKET).unwrap();
    assert_eq!(palette_from_thumbnail(&rendered.bytes).unwrap(), computed);
    assert_eq!(
        media_palette(&fixture.photo, &service, None).unwrap(),
        computed
    );
    drop(service);
    let from_disk = fixture.service();
    assert_eq!(
        media_palette(&fixture.photo, &from_disk, None).unwrap(),
        computed
    );
}

#[test]
fn the_info_panel_uses_the_cache_and_a_changed_photo_misses_it() {
    let fixture = Fixture::new();
    let service = fixture.service();
    let cache = fixture.cache();

    let first = media_palette(&fixture.photo, &service, Some(&cache)).unwrap();
    assert_eq!(cached(&cache, &fixture.photo), Some(first.clone()));

    // Whatever the cache holds for this size and date is the answer.
    let (size, mtime) = version_of(&fixture.photo);
    let marker = vec![first[0].clone()];
    cache
        .put_palette(&fixture.photo, size, mtime, &marker)
        .unwrap();
    assert_eq!(
        media_palette(&fixture.photo, &service, Some(&cache)).unwrap(),
        marker
    );

    // The photo is replaced: computed again and cached under its new size and date.
    std::thread::sleep(Duration::from_millis(20));
    write_photo(&fixture.photo, [250, 200, 0]);
    let changed = media_palette(&fixture.photo, &service, Some(&cache)).unwrap();
    assert_ne!(changed, marker);
    assert_eq!(cached(&cache, &fixture.photo), Some(changed));
}

#[test]
fn only_photos_and_videos_by_absolute_path_have_palettes() {
    let fixture = Fixture::new();
    let service = fixture.service();
    let text = fixture.photo.with_file_name("notes.txt");
    fs::write(&text, b"not media").unwrap();
    assert!(media_palette(&text, &service, None).is_err());
    assert!(media_palette(Path::new("Pictures/blocks.jpg"), &service, None).is_err());
    assert!(media_palette(&fixture.photo.with_file_name("gone.jpg"), &service, None).is_err());

    // The indexer's background path is for photos only.
    let video = fixture.photo.with_file_name("clip.mp4");
    fs::write(&video, b"not really a video").unwrap();
    let cache = fixture.cache();
    assert!(!ensure_palette(&cache, &video).unwrap());
}

/// A video decoder that returns one upright frame: red on the left third, blue elsewhere.
struct TwoColorFrames;

impl FrameBackend for TwoColorFrames {
    fn cached(&self, _path: &Path, _max_edge: u32) -> Option<Frame> {
        None
    }

    fn decode(
        &self,
        _path: &Path,
        _request: &FrameRequest,
        _cancel: &AtomicBool,
    ) -> Result<Frame, FrameError> {
        let (width, height) = (960u32, 540u32);
        let rgba = (0..width * height)
            .flat_map(|index| {
                if index % width < width / 3 {
                    [220, 30, 30, 255]
                } else {
                    [30, 60, 200, 255]
                }
            })
            .collect();
        Ok(Frame {
            width,
            height,
            rgba,
        })
    }
}

#[test]
fn a_video_has_the_palette_of_its_thumbnail_frame() {
    let fixture = Fixture::new();
    let video = fixture.photo.with_file_name("clip.mp4");
    fs::write(&video, b"a video the fake decoder reads").unwrap();
    let service = ThumbnailService::with_backend(
        ThumbnailConfig {
            cache_dir: fixture.temp.path().join("thumbs"),
            freedesktop_cache_dir: None,
            workers: 1,
            video_workers: 1,
            memory_bytes: 8 * 1024 * 1024,
        },
        StalePolicy::default(),
        Some(Arc::new(TwoColorFrames)),
        Duration::from_secs(5),
    );
    let cache = fixture.cache();
    service.store_palettes_in(Arc::clone(&cache));

    // A small thumbnail alone: the background filler never decodes a video.
    service.get(&video, 256).unwrap();
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(cached(&cache, &video), None);

    let palette = media_palette(&video, &service, Some(&cache)).unwrap();
    let close = |rgb: [u8; 3], to: [u8; 3]| rgb.iter().zip(to).all(|(a, b)| a.abs_diff(b) <= 12);
    assert!(
        palette.iter().any(|c| close(c.rgb, [220, 30, 30])),
        "{palette:?}"
    );
    assert!(
        palette.iter().any(|c| close(c.rgb, [30, 60, 200])),
        "{palette:?}"
    );
    assert_eq!(cached(&cache, &video), Some(palette));
}

#[test]
fn a_small_thumbnail_fills_the_palette_in_without_writing_a_large_one() {
    let fixture = Fixture::new();
    let service = fixture.service();
    let cache = fixture.cache();
    service.store_palettes_in(Arc::clone(&cache));

    service.get(&fixture.photo, 256).unwrap();
    let stored = wait_for_palette(&cache, &fixture.photo);
    assert_eq!(stored, compute_palette(&fixture.photo).unwrap());
    assert_eq!(fixture.thumbnail_files(), 1, "only the 256 px thumbnail");
}

#[test]
fn a_thumbnail_made_before_palettes_were_stored_still_gets_one() {
    let fixture = Fixture::new();
    let earlier = fixture.service();
    earlier.get(&fixture.photo, 256).unwrap();
    earlier.get(&fixture.photo, PALETTE_BUCKET).unwrap();
    drop(earlier);
    let cache = fixture.cache();
    assert_eq!(cached(&cache, &fixture.photo), None);

    // A later session serves both thumbnails from the disk cache.
    let service = fixture.service();
    service.store_palettes_in(Arc::clone(&cache));
    service.get(&fixture.photo, 256).unwrap();
    let stored = wait_for_palette(&cache, &fixture.photo);
    assert_eq!(stored, compute_palette(&fixture.photo).unwrap());

    // Shown again with a palette stored: nothing to do, nothing changes.
    service.get(&fixture.photo, PALETTE_BUCKET).unwrap();
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(cached(&cache, &fixture.photo), Some(stored));
    assert_eq!(fixture.thumbnail_files(), 2);
}

#[test]
fn background_palettes_are_computed_once_and_write_no_thumbnails() {
    let fixture = Fixture::new();
    let cache = fixture.cache();
    assert!(ensure_palette(&cache, &fixture.photo).unwrap());
    assert!(!ensure_palette(&cache, &fixture.photo).unwrap());
    assert_eq!(
        cached(&cache, &fixture.photo),
        Some(compute_palette(&fixture.photo).unwrap())
    );
    assert_eq!(fixture.thumbnail_files(), 0);
}

#[test]
fn a_palette_is_not_stored_for_a_photo_that_changed_meanwhile() {
    let fixture = Fixture::new();
    let cache = fixture.cache();
    let before = version_of(&fixture.photo);
    let palette = compute_palette(&fixture.photo).unwrap();

    std::thread::sleep(Duration::from_millis(20));
    write_photo(&fixture.photo, [0, 200, 250]);
    store_if_unchanged(&cache, &fixture.photo, before, &palette).unwrap();
    assert_eq!(
        cache.palette(&fixture.photo, before.0, before.1).unwrap(),
        None
    );
    assert_eq!(cached(&cache, &fixture.photo), None);
}

#[test]
fn a_moved_photo_keeps_its_palette() {
    let fixture = Fixture::new();
    let service = fixture.service();
    let cache = fixture.cache();
    service.store_palettes_in(Arc::clone(&cache));
    service.get(&fixture.photo, PALETTE_BUCKET).unwrap();
    let palette = wait_for_palette(&cache, &fixture.photo);

    // A rename keeps the size and date, as a move on one filesystem does.
    let elsewhere = fixture.temp.path().join("Elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    let moved = elsewhere.canonicalize().unwrap().join("blocks.jpg");
    fs::rename(&fixture.photo, &moved).unwrap();
    service.carry_over(&fixture.photo, &moved);
    assert_eq!(cached(&cache, &moved), Some(palette));
}
