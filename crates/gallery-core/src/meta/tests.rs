use super::*;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use little_exif::exif_tag::ExifTag;
use little_exif::metadata::Metadata;
use rusqlite::{Connection, params};

use crate::color::PaletteColor;
use crate::meta::cache::{SCHEMA_VERSION, default_metadata_cache_path};

#[test]
fn default_metadata_cache_path_uses_kova_and_requires_a_cache_directory() {
    let root = PathBuf::from("/cache-root");
    assert_eq!(
        default_metadata_cache_path(Some(root.clone())).expect("cache path"),
        root.join("kova/metadata.sqlite3")
    );
    assert!(default_metadata_cache_path(None).is_err());
}

fn write_jpeg_with_exif(path: &Path, width: u32, height: u32, orientation: u16) {
    let image = image::RgbImage::from_fn(width, height, |x, y| {
        image::Rgb([(x * 40) as u8, (y * 40) as u8, 128])
    });
    image.save(path).expect("jpeg fixture");

    let mut metadata = Metadata::new();
    metadata.set_tag(ExifTag::Orientation(vec![orientation]));
    metadata.write_to_file(path).expect("write orientation");
}

#[test]
fn applies_orientation_to_display_dimensions_for_all_values() {
    let temp = tempfile::tempdir().expect("tempdir");

    for orientation in 1..=8u16 {
        let path = temp.path().join(format!("orientation-{orientation}.jpg"));
        write_jpeg_with_exif(&path, 8, 4, orientation);

        let meta = read_meta(&path).expect("metadata");
        assert_eq!(meta.orientation, orientation as u8, "orientation tag");

        let expected = if orientation >= 5 { (4, 8) } else { (8, 4) };
        assert_eq!(
            (meta.width, meta.height),
            expected,
            "display dimensions for orientation {orientation}"
        );
    }
}

#[test]
fn reads_date_taken_and_falls_back_cleanly_when_absent() {
    let temp = tempfile::tempdir().expect("tempdir");
    let dated = temp.path().join("dated.jpg");
    let undated = temp.path().join("undated.jpg");

    for path in [&dated, &undated] {
        image::RgbImage::new(3, 2).save(path).expect("jpeg");
    }

    let mut metadata = Metadata::new();
    metadata.set_tag(ExifTag::DateTimeOriginal("2026:11:28 09:18:00".into()));
    metadata.write_to_file(&dated).expect("write date");

    assert_eq!(
        read_meta(&dated).expect("dated").date_taken_ms,
        Some(1_795_857_480_000)
    );
    assert_eq!(read_meta(&undated).expect("undated").date_taken_ms, None);
}

#[test]
fn cache_hit_requires_matching_size_and_mtime() {
    let temp = tempfile::tempdir().expect("tempdir");
    let image_path = temp.path().join("cached.png");
    image::RgbImage::new(5, 7).save(&image_path).expect("png");

    let cache = MetadataCache::open(&temp.path().join("cache.sqlite3")).expect("cache");
    let meta = read_meta(&image_path).expect("meta");
    cache.put(&meta).expect("put");

    let metadata = fs::metadata(&image_path).expect("stat");
    let hit = cache
        .get(&image_path, metadata.len(), modified_at_ms(&metadata))
        .expect("get");
    assert_eq!(hit, Some(meta.clone()));

    let miss = cache
        .get(&image_path, metadata.len() + 1, modified_at_ms(&metadata))
        .expect("get");
    assert_eq!(miss, None);
}

fn palette_color(rgb: [u8; 3], coverage: f32) -> PaletteColor {
    PaletteColor {
        rgb,
        oklab: crate::color::Oklab::from_srgb(rgb),
        coverage,
        salience: 0.5,
        accent: false,
    }
}

#[test]
fn a_palette_needs_the_same_size_date_and_palette_version() {
    let temp = tempfile::tempdir().expect("tempdir");
    let cache = MetadataCache::open(&temp.path().join("cache.sqlite3")).expect("cache");
    let path = Path::new("/photos/a.jpg");
    let palette = vec![
        palette_color([10, 20, 30], 0.7),
        palette_color([200, 10, 10], 0.3),
    ];
    cache.put_palette(path, 100, 5_000, &palette).expect("put");

    assert_eq!(cache.palette(path, 100, 5_000).expect("get"), Some(palette));
    assert_eq!(cache.palette(path, 101, 5_000).expect("get"), None);
    assert_eq!(cache.palette(path, 100, 5_001).expect("get"), None);
    // A palette from another extraction version is computed again.
    cache
        .lock()
        .expect("lock")
        .execute("UPDATE palettes SET version = version + 1", [])
        .expect("update");
    assert_eq!(cache.palette(path, 100, 5_000).expect("get"), None);
    // An empty palette is an answer, not a miss.
    cache.put_palette(path, 100, 5_000, &[]).expect("put");
    assert_eq!(
        cache.palette(path, 100, 5_000).expect("get"),
        Some(Vec::new())
    );
}

#[test]
fn palettes_under_a_folder_come_in_path_order_across_pages_and_stop_on_request() {
    let temp = tempfile::tempdir().expect("tempdir");
    let cache = MetadataCache::open(&temp.path().join("cache.sqlite3")).expect("cache");
    let palette = vec![palette_color([10, 20, 30], 1.0)];
    // Enough rows for two pages, in the folder, below it, and beside it under a similar name.
    for n in 0..4200 {
        let path = format!("/photos/a/{n:05}.jpg");
        cache
            .put_palette(Path::new(&path), 1, 1, &palette)
            .expect("put");
    }
    for path in [
        "/photos/a/sub/deep.jpg",
        "/photos/ab/other.jpg",
        "/photos/a.jpg",
        "/other/x.jpg",
    ] {
        cache
            .put_palette(Path::new(path), 1, 1, &palette)
            .expect("put");
    }
    let mut seen = Vec::new();
    cache
        .palettes_under(Path::new("/photos/a"), |row| {
            seen.push(row.path);
            true
        })
        .expect("scan");
    assert_eq!(
        seen.len(),
        4201,
        "the folder's files and the subfolder's, nothing beside it"
    );
    assert!(
        seen.windows(2).all(|pair| pair[0] < pair[1]),
        "in path order"
    );
    assert!(!seen.iter().any(|path| path.starts_with("/photos/ab")));
    assert_eq!(
        seen.last().map(String::as_str),
        Some("/photos/a/sub/deep.jpg")
    );
    // Stopping stops, even mid-page.
    let mut count = 0;
    cache
        .palettes_under(Path::new("/photos/a"), |_| {
            count += 1;
            count < 10
        })
        .expect("scan");
    assert_eq!(count, 10);
    // A palette from another extraction version is not offered.
    cache
        .lock()
        .expect("lock")
        .execute("UPDATE palettes SET version = version + 1", [])
        .expect("update");
    let mut any = false;
    cache
        .palettes_under(Path::new("/"), |_| {
            any = true;
            false
        })
        .expect("scan");
    assert!(!any);
}

#[test]
fn a_palette_is_carried_over_only_for_the_same_size_and_date() {
    let temp = tempfile::tempdir().expect("tempdir");
    let cache = MetadataCache::open(&temp.path().join("cache.sqlite3")).expect("cache");
    let (from, to) = (Path::new("/photos/a.jpg"), Path::new("/moved/a.jpg"));
    let palette = vec![palette_color([10, 20, 30], 1.0)];
    cache.put_palette(from, 100, 5_000, &palette).expect("put");

    assert!(
        !cache
            .carry_over_palette(from, to, 100, 6_000)
            .expect("carry")
    );
    assert_eq!(cache.palette(to, 100, 6_000).expect("get"), None);
    assert!(
        cache
            .carry_over_palette(from, to, 100, 5_000)
            .expect("carry")
    );
    assert_eq!(
        cache.palette(to, 100, 5_000).expect("get"),
        Some(palette.clone())
    );
    // The old row stays for an undo.
    assert_eq!(cache.palette(from, 100, 5_000).expect("get"), Some(palette));

    cache.clear().expect("clear");
    assert_eq!(cache.palette(to, 100, 5_000).expect("get"), None);
}

#[cfg(feature = "video")]
fn write_video(path: &Path) {
    use crate::video::testgen::Mp4Spec;
    fs::write(
        path,
        Mp4Spec {
            rotation: 90,
            tag: *b"hvc1",
            ..Mp4Spec::default()
        }
        .build(),
    )
    .expect("video fixture");
}

#[cfg(feature = "video")]
#[test]
fn read_meta_fills_video_fields() {
    let temp = tempfile::tempdir().expect("tempdir");
    let path = temp.path().join("clip.MP4");
    write_video(&path);

    let meta = read_meta(&path).expect("video meta");
    assert_eq!((meta.width, meta.height), (1080, 1920));
    assert_eq!(meta.orientation, 1);
    assert_eq!(meta.duration_ms, Some(5000));
    assert_eq!(meta.codec.as_deref(), Some("hevc"));
    assert_eq!(meta.date_taken_ms, Some(1_704_067_200_000));

    let broken = temp.path().join("broken.mov");
    fs::write(&broken, b"not a movie at all").expect("write");
    assert!(read_meta(&broken).is_err());
}

#[cfg(feature = "video")]
#[test]
fn video_meta_round_trips_through_the_cache() {
    let temp = tempfile::tempdir().expect("tempdir");
    let path = temp.path().join("clip.mp4");
    write_video(&path);
    let cache = MetadataCache::open(&temp.path().join("cache.sqlite3")).expect("cache");

    let meta = read_meta(&path).expect("meta");
    cache.put(&meta).expect("put");
    let stat = fs::metadata(&path).expect("stat");
    let hit = cache
        .get(&path, stat.len(), modified_at_ms(&stat))
        .expect("get")
        .expect("hit");
    assert_eq!(hit, meta);
    assert_eq!(hit.duration_ms, Some(5000));
    assert_eq!(hit.codec.as_deref(), Some("hevc"));

    // Through the loaders too, twice: the second call is served from the cache.
    for _ in 0..2 {
        let loaded = load_metadata(std::slice::from_ref(&path), Some(&cache)).expect("load");
        assert_eq!(loaded, vec![meta.clone()]);
    }
}

#[test]
fn an_old_cache_schema_is_recreated() {
    let temp = tempfile::tempdir().expect("tempdir");
    let db = temp.path().join("cache.sqlite3");
    {
        let connection = Connection::open(&db).expect("old db");
        connection
            .execute_batch(
                "CREATE TABLE image_meta (
                     path TEXT PRIMARY KEY,
                     size INTEGER NOT NULL,
                     mtime_ms INTEGER NOT NULL,
                     width INTEGER NOT NULL,
                     height INTEGER NOT NULL,
                     orientation INTEGER NOT NULL,
                     date_taken_ms INTEGER
                 );
                 INSERT INTO image_meta VALUES ('/old.jpg', 1, 2, 3, 4, 1, NULL);",
            )
            .expect("old schema");
    }

    let cache = MetadataCache::open(&db).expect("open");
    {
        let connection = cache.connection.lock().unwrap();
        let rows: i64 = connection
            .query_row("SELECT COUNT(*) FROM image_meta", [], |row| row.get(0))
            .expect("count");
        assert_eq!(rows, 0, "old rows are dropped");
        connection
            .execute(
                "INSERT INTO image_meta (path, size, mtime_ms, width, height, orientation,
                                         duration_ms, codec)
                 VALUES ('/new.mp4', 1, 2, 3, 4, 1, 5, 'vp9')",
                [],
            )
            .expect("new columns exist");
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("version");
        assert_eq!(version, SCHEMA_VERSION);
    }
    drop(cache);

    // Reopening a current database keeps its rows.
    let cache = MetadataCache::open(&db).expect("reopen");
    let connection = cache.connection.lock().unwrap();
    let rows: i64 = connection
        .query_row("SELECT COUNT(*) FROM image_meta", [], |row| row.get(0))
        .expect("count");
    assert_eq!(rows, 1);
}

#[test]
fn load_metadata_skips_missing_files_and_uses_the_cache() {
    let temp = tempfile::tempdir().expect("tempdir");
    let present = temp.path().join("present.png");
    image::RgbImage::new(6, 4).save(&present).expect("png");
    let missing = temp.path().join("missing.png");

    let cache = MetadataCache::open(&temp.path().join("cache.sqlite3")).expect("cache");
    let loaded = load_metadata(&[present.clone(), missing], Some(&cache)).expect("load");
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].width, 6);

    cache.clear().expect("clear");
    let loaded_again = load_metadata(&[present], Some(&cache)).expect("load");
    assert_eq!(loaded_again.len(), 1);
}

#[test]
fn tolerates_paths_with_spaces_and_unicode() {
    let temp = tempfile::tempdir().expect("tempdir");
    let path = temp.path().join("café photo.png");
    image::RgbImage::new(2, 3).save(&path).expect("png");

    let meta = read_meta(&path).expect("meta");
    assert_eq!(meta.path, path);
    assert_eq!((meta.width, meta.height), (2, 3));
}

fn make_pngs(dir: &Path, count: usize) -> Vec<PathBuf> {
    fs::create_dir_all(dir).expect("dir");
    (0..count)
        .map(|index| {
            let path = dir.join(format!("img-{index:03}.png"));
            image::RgbImage::new(2 + index as u32, 3)
                .save(&path)
                .expect("png");
            path
        })
        .collect()
}

#[test]
fn cached_under_returns_only_entries_under_the_root() {
    let temp = tempfile::tempdir().expect("tempdir");
    let inside = make_pngs(&temp.path().join("root/sub"), 2);
    let sibling = make_pngs(&temp.path().join("root-other"), 1);
    let cache = MetadataCache::open(&temp.path().join("cache.sqlite3")).expect("cache");
    for path in inside.iter().chain(&sibling) {
        cache.put(&read_meta(path).expect("meta")).expect("put");
    }

    let found = cache
        .cached_under(&temp.path().join("root"))
        .expect("query");
    assert_eq!(found.len(), 2);
    assert!(inside.iter().all(|path| found.contains_key(path)));

    let with_slash = cache
        .cached_under(&temp.path().join("root/"))
        .expect("query");
    assert_eq!(with_slash.len(), 2);
}

#[test]
fn cached_under_returns_stale_entries_for_the_caller_to_check() {
    let temp = tempfile::tempdir().expect("tempdir");
    let path = make_pngs(temp.path(), 1).remove(0);
    let cache = MetadataCache::open(&temp.path().join("cache.sqlite3")).expect("cache");
    cache.put(&read_meta(&path).expect("meta")).expect("put");
    let before = fs::metadata(&path).expect("stat");

    image::RgbImage::new(40, 40).save(&path).expect("rewrite");
    let after = fs::metadata(&path).expect("stat");
    assert_ne!(before.len(), after.len());

    let found = cache.cached_under(temp.path()).expect("query");
    let entry = found.get(&path).expect("stale entry still returned");
    assert_eq!(entry.size, before.len());
    assert_ne!(entry.size, after.len());
    assert_eq!((entry.width, entry.height), (2, 3));
}

#[test]
fn parallel_results_equal_sequential_results() {
    let temp = tempfile::tempdir().expect("tempdir");
    let mut paths = make_pngs(temp.path(), 24);
    paths.insert(5, temp.path().join("missing.png"));
    let cache = MetadataCache::open(&temp.path().join("cache.sqlite3")).expect("cache");

    let sequential = load_metadata(&paths, Some(&cache)).expect("sequential");
    let cancel = AtomicBool::new(false);
    let last = Mutex::new((0, 0));
    let cold = load_metadata_parallel(&paths, None, 4, &cancel, |done, total| {
        *last.lock().unwrap() = (done, total);
    });
    let warm = load_metadata_parallel(&paths, Some(&cache), 3, &cancel, |_, _| {});

    assert_eq!(sequential.len(), 24);
    assert_eq!(cold, sequential);
    assert_eq!(warm, sequential);
    assert_eq!(*last.lock().unwrap(), (paths.len(), paths.len()));
}

#[test]
fn parallel_load_stops_early_when_cancelled() {
    let temp = tempfile::tempdir().expect("tempdir");
    let paths = make_pngs(temp.path(), 20);
    let cancel = AtomicBool::new(true);
    let loaded = load_metadata_parallel(&paths, None, 4, &cancel, |_, _| {});
    assert!(loaded.is_empty());

    let cancel = AtomicBool::new(false);
    let many: Vec<PathBuf> = (0..50_000).map(|_| paths[0].clone()).collect();
    let loaded = std::thread::scope(|scope| {
        scope.spawn(|| {
            std::thread::sleep(Duration::from_millis(5));
            cancel.store(true, Ordering::Relaxed);
        });
        load_metadata_parallel(&many, None, 2, &cancel, |_, _| {})
    });
    assert!(loaded.len() < 50_000, "cancel should stop before finishing");
}

#[test]
#[ignore = "timing measurement; run with --ignored --nocapture"]
fn cached_under_time_for_100k_rows() {
    let temp = tempfile::tempdir().expect("tempdir");
    let cache = MetadataCache::open(&temp.path().join("cache.sqlite3")).expect("cache");
    {
        let mut connection = cache.connection.lock().unwrap();
        let transaction = connection.transaction().expect("tx");
        {
            let mut insert = transaction
                .prepare(
                    "INSERT INTO image_meta
                     (path, size, mtime_ms, width, height, orientation, date_taken_ms)
                     VALUES (?1, 1, 2, 3, 4, 1, NULL)",
                )
                .expect("prepare");
            for index in 0..100_000 {
                let folder = if index % 10 == 0 { "other" } else { "root" };
                insert
                    .execute(params![format!(
                        "/pics/{folder}/d{}/{index}.jpg",
                        index % 50
                    )])
                    .expect("insert");
            }
        }
        transaction.commit().expect("commit");
    }
    let started = Instant::now();
    let found = cache.cached_under(Path::new("/pics/root")).expect("query");
    println!(
        "cached_under: {} rows in {:?}",
        found.len(),
        started.elapsed()
    );
    assert_eq!(found.len(), 90_000);
}
