use std::collections::HashMap;
use std::fs::{self, File};
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant, UNIX_EPOCH};

use exif::{In, Reader, Tag};
use rusqlite::{Connection, OptionalExtension, params};
use time::{Date, Month, PrimitiveDateTime, Time};

use crate::color::PaletteColor;
use crate::color::palette::PALETTE_VERSION;
use crate::color::store::{decode_palette, encode_palette};
use crate::error::{CoreError, CoreResult};
use crate::model::{ImageMeta, MediaKind};
use crate::video::read_video_info;

/// One row of the palette cache, as [`MetadataCache::palettes_under`] hands it out.
#[derive(Debug, Clone, PartialEq)]
pub struct StoredPalette {
    /// The cache's key for the file: its path as text.
    pub path: String,
    /// The size and date the palette was computed for.
    pub size: u64,
    pub modified_at_ms: u64,
    pub colors: Vec<PaletteColor>,
}

/// Read dimensions and the small subset of EXIF Kova needs for browsing.
///
/// Dimensions are returned in display orientation: orientations 5–8 rotate the
/// source by 90°, so width and height are swapped.
pub fn read_meta(path: &Path) -> CoreResult<ImageMeta> {
    if let Some(kind) = path
        .extension()
        .and_then(|extension| extension.to_str())
        .and_then(MediaKind::from_extension)
        .filter(|kind| kind.is_video())
    {
        let info = read_video_info(path, kind)?;
        return Ok(ImageMeta {
            path: path.to_path_buf(),
            width: info.width,
            height: info.height,
            orientation: 1,
            date_taken_ms: info.created_ms,
            duration_ms: info.duration_ms,
            codec: info.codec,
        });
    }

    let dimensions =
        imagesize::size(path).map_err(|error| CoreError::MetadataFailed(error.to_string()))?;

    let mut orientation = 1u8;
    let mut date_taken_ms = None;

    if let Ok(file) = File::open(path) {
        let mut reader = BufReader::new(file);
        if let Ok(exif) = Reader::new().read_from_container(&mut reader) {
            if let Some(field) = exif.get_field(Tag::Orientation, In::PRIMARY) {
                orientation = field.value.get_uint(0).unwrap_or(1).clamp(1, 8) as u8;
            }

            for tag in [Tag::DateTimeOriginal, Tag::DateTimeDigitized, Tag::DateTime] {
                if let Some(field) = exif.get_field(tag, In::PRIMARY) {
                    let value = field.display_value().to_string();
                    if let Some(parsed) = parse_exif_datetime(&value) {
                        date_taken_ms = Some(parsed);
                        break;
                    }
                }
            }
        }
    }

    let (width, height) = if orientation >= 5 {
        (dimensions.height as u32, dimensions.width as u32)
    } else {
        (dimensions.width as u32, dimensions.height as u32)
    };

    Ok(ImageMeta {
        path: path.to_path_buf(),
        width,
        height,
        orientation,
        date_taken_ms,
        duration_ms: None,
        codec: None,
    })
}

/// Parse the EXIF `YYYY:MM:DD HH:MM:SS` form as UTC milliseconds.
fn parse_exif_datetime(value: &str) -> Option<i64> {
    let value =
        value.trim_matches(|character: char| character == '\0' || character.is_whitespace());
    if value.len() < 19 {
        return None;
    }

    let year = value.get(0..4)?.parse::<i32>().ok()?;
    let month = value.get(5..7)?.parse::<u8>().ok()?;
    let day = value.get(8..10)?.parse::<u8>().ok()?;
    let hour = value.get(11..13)?.parse::<u8>().ok()?;
    let minute = value.get(14..16)?.parse::<u8>().ok()?;
    let second = value.get(17..19)?.parse::<u8>().ok()?;

    let date = Date::from_calendar_date(year, Month::try_from(month).ok()?, day).ok()?;
    let time = Time::from_hms(hour, minute, second).ok()?;
    let timestamp = PrimitiveDateTime::new(date, time)
        .assume_utc()
        .unix_timestamp();

    Some(timestamp.saturating_mul(1000))
}

/// One cached row, returned without validation. The caller compares `size` and
/// `modified_at_ms` against the file on disk and treats a mismatch as stale.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CachedMeta {
    pub size: u64,
    pub modified_at_ms: u64,
    pub date_taken_ms: Option<i64>,
    pub width: u32,
    pub height: u32,
    pub orientation: u8,
}

/// Bumped whenever the `image_meta` columns change. Version 2 added `duration_ms` and `codec`.
const SCHEMA_VERSION: i64 = 2;

/// SQLite-backed metadata cache keyed by canonical path and validated by size + mtime.
///
/// It holds two tables: `image_meta` (dimensions, orientation, dates) and `palettes` (each photo's
/// color palette, `crate::color`). A palette is computed later than the rest, from the thumbnail,
/// so it has its own row and its own key.
#[derive(Debug)]
pub struct MetadataCache {
    connection: Mutex<Connection>,
}

impl MetadataCache {
    pub fn open(path: &Path) -> CoreResult<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }

        let connection = Connection::open(path).map_err(cache_error)?;
        connection
            .execute_batch(
                "PRAGMA journal_mode = WAL;
                 PRAGMA synchronous = NORMAL;",
            )
            .map_err(cache_error)?;

        // The cache is disposable: a different schema version drops the table and starts over
        // instead of migrating rows.
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(cache_error)?;
        if version != SCHEMA_VERSION {
            connection
                .execute_batch(&format!(
                    "BEGIN;
                     DROP TABLE IF EXISTS image_meta;
                     DROP TABLE IF EXISTS palettes;
                     PRAGMA user_version = {SCHEMA_VERSION};
                     COMMIT;"
                ))
                .map_err(cache_error)?;
        }
        connection
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS image_meta (
                     path TEXT PRIMARY KEY,
                     size INTEGER NOT NULL,
                     mtime_ms INTEGER NOT NULL,
                     width INTEGER NOT NULL,
                     height INTEGER NOT NULL,
                     orientation INTEGER NOT NULL,
                     date_taken_ms INTEGER,
                     duration_ms INTEGER,
                     codec TEXT
                 );
                 CREATE TABLE IF NOT EXISTS palettes (
                     path TEXT PRIMARY KEY,
                     size INTEGER NOT NULL,
                     mtime_ms INTEGER NOT NULL,
                     version INTEGER NOT NULL,
                     colors BLOB NOT NULL
                 );",
            )
            .map_err(cache_error)?;

        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    pub fn open_default() -> CoreResult<Self> {
        let path = default_metadata_cache_path(dirs::cache_dir())?;
        Self::open(&path)
    }

    pub fn get(
        &self,
        path: &Path,
        size: u64,
        modified_at_ms: u64,
    ) -> CoreResult<Option<ImageMeta>> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| CoreError::Internal("metadata cache lock poisoned".into()))?;

        let row = connection
            .query_row(
                "SELECT width, height, orientation, date_taken_ms, duration_ms, codec
                 FROM image_meta
                 WHERE path = ?1 AND size = ?2 AND mtime_ms = ?3",
                params![cache_key(path), size as i64, modified_at_ms as i64],
                |row| {
                    Ok(ImageMeta {
                        path: path.to_path_buf(),
                        width: row.get::<_, u32>(0)?,
                        height: row.get::<_, u32>(1)?,
                        orientation: row.get::<_, u8>(2)?,
                        date_taken_ms: row.get::<_, Option<i64>>(3)?,
                        duration_ms: row
                            .get::<_, Option<i64>>(4)?
                            .and_then(|value| u64::try_from(value).ok()),
                        codec: row.get::<_, Option<String>>(5)?,
                    })
                },
            )
            .optional()
            .map_err(cache_error)?;

        Ok(row)
    }

    pub fn put(&self, meta: &ImageMeta) -> CoreResult<()> {
        let metadata = fs::metadata(&meta.path)?;
        let size = metadata.len();
        let modified_at_ms = modified_at_ms(&metadata);

        let connection = self
            .connection
            .lock()
            .map_err(|_| CoreError::Internal("metadata cache lock poisoned".into()))?;

        connection
            .execute(
                "INSERT INTO image_meta
                     (path, size, mtime_ms, width, height, orientation, date_taken_ms,
                      duration_ms, codec)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(path) DO UPDATE SET
                     size = excluded.size,
                     mtime_ms = excluded.mtime_ms,
                     width = excluded.width,
                     height = excluded.height,
                     orientation = excluded.orientation,
                     date_taken_ms = excluded.date_taken_ms,
                     duration_ms = excluded.duration_ms,
                     codec = excluded.codec",
                params![
                    cache_key(&meta.path),
                    size as i64,
                    modified_at_ms as i64,
                    meta.width,
                    meta.height,
                    meta.orientation,
                    meta.date_taken_ms,
                    meta.duration_ms.and_then(|value| i64::try_from(value).ok()),
                    meta.codec,
                ],
            )
            .map_err(cache_error)?;

        Ok(())
    }

    /// Every cached row whose path lies under `root`, in one range query on the primary key.
    ///
    /// Stale rows (size or mtime changed) are returned too; the caller must check them.
    pub fn cached_under(&self, root: &Path) -> CoreResult<HashMap<PathBuf, CachedMeta>> {
        let key = cache_key(root);
        let trimmed = key.trim_end_matches('/');
        // '0' is the character right after '/', so this bounds exactly "root/…".
        let lower = format!("{trimmed}/");
        let upper = format!("{trimmed}0");

        let connection = self
            .connection
            .lock()
            .map_err(|_| CoreError::Internal("metadata cache lock poisoned".into()))?;
        let mut statement = connection
            .prepare_cached(
                "SELECT path, size, mtime_ms, date_taken_ms, width, height, orientation
                 FROM image_meta
                 WHERE path >= ?1 AND path < ?2",
            )
            .map_err(cache_error)?;
        let rows = statement
            .query_map(params![lower, upper], |row| {
                Ok((
                    PathBuf::from(row.get::<_, String>(0)?),
                    CachedMeta {
                        size: row.get::<_, i64>(1)? as u64,
                        modified_at_ms: row.get::<_, i64>(2)? as u64,
                        date_taken_ms: row.get::<_, Option<i64>>(3)?,
                        width: row.get::<_, u32>(4)?,
                        height: row.get::<_, u32>(5)?,
                        orientation: row.get::<_, u8>(6)?,
                    },
                ))
            })
            .map_err(cache_error)?;

        let mut result = HashMap::new();
        for row in rows {
            let (path, meta) = row.map_err(cache_error)?;
            result.insert(path, meta);
        }
        Ok(result)
    }

    /// The cached palette of the file at `path`, if one was stored for this size and date by the
    /// current palette version. An empty palette (a fully transparent image) is a valid answer.
    pub fn palette(
        &self,
        path: &Path,
        size: u64,
        modified_at_ms: u64,
    ) -> CoreResult<Option<Vec<PaletteColor>>> {
        let connection = self.lock()?;
        let colors = connection
            .prepare_cached(
                "SELECT colors FROM palettes
                 WHERE path = ?1 AND size = ?2 AND mtime_ms = ?3 AND version = ?4",
            )
            .and_then(|mut statement| {
                statement
                    .query_row(
                        params![
                            cache_key(path),
                            size as i64,
                            modified_at_ms as i64,
                            PALETTE_VERSION
                        ],
                        |row| row.get::<_, Vec<u8>>(0),
                    )
                    .optional()
            })
            .map_err(cache_error)?;
        // Bytes that are not a palette are a miss: the palette is computed and stored again.
        Ok(colors.and_then(|bytes| decode_palette(&bytes)))
    }

    /// Store the palette computed for the file at `path` when it had this size and date.
    pub fn put_palette(
        &self,
        path: &Path,
        size: u64,
        modified_at_ms: u64,
        palette: &[PaletteColor],
    ) -> CoreResult<()> {
        let connection = self.lock()?;
        connection
            .prepare_cached(
                "INSERT INTO palettes (path, size, mtime_ms, version, colors)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(path) DO UPDATE SET
                     size = excluded.size,
                     mtime_ms = excluded.mtime_ms,
                     version = excluded.version,
                     colors = excluded.colors",
            )
            .and_then(|mut statement| {
                statement.execute(params![
                    cache_key(path),
                    size as i64,
                    modified_at_ms as i64,
                    PALETTE_VERSION,
                    encode_palette(palette),
                ])
            })
            .map_err(cache_error)?;
        Ok(())
    }

    /// A file moved from `from` to `to` and still has this size and date: its palette answers for
    /// the new path too. The old row stays, so undoing the move finds it. Returns whether a
    /// palette was carried over.
    pub fn carry_over_palette(
        &self,
        from: &Path,
        to: &Path,
        size: u64,
        modified_at_ms: u64,
    ) -> CoreResult<bool> {
        let connection = self.lock()?;
        let copied = connection
            .execute(
                "INSERT INTO palettes (path, size, mtime_ms, version, colors)
                 SELECT ?2, size, mtime_ms, version, colors FROM palettes
                 WHERE path = ?1 AND size = ?3 AND mtime_ms = ?4
                 ON CONFLICT(path) DO UPDATE SET
                     size = excluded.size,
                     mtime_ms = excluded.mtime_ms,
                     version = excluded.version,
                     colors = excluded.colors",
                params![
                    cache_key(from),
                    cache_key(to),
                    size as i64,
                    modified_at_ms as i64
                ],
            )
            .map_err(cache_error)?;
        Ok(copied > 0)
    }

    /// Hand `each` the current-version palette of every file stored under `folder` (its
    /// subfolders too), in path order, until it returns `false`. Read a page at a time, so the
    /// cache is free for other work between pages. A row whose bytes are not a palette is
    /// skipped. Rows for files that changed or went away are included: the caller knows the
    /// files and compares size and date.
    pub fn palettes_under(
        &self,
        folder: &Path,
        mut each: impl FnMut(StoredPalette) -> bool,
    ) -> CoreResult<()> {
        const PAGE: i64 = 4096;
        let mut start = cache_key(folder);
        if !start.ends_with(std::path::MAIN_SEPARATOR) {
            start.push(std::path::MAIN_SEPARATOR);
        }
        // Every key under the folder starts with `start`; the first key past them all is `start`
        // with its last character raised by one.
        let end = {
            let mut end = start.clone();
            let last = end.pop().unwrap_or(std::path::MAIN_SEPARATOR);
            end.push(char::from_u32(last as u32 + 1).unwrap_or(char::MAX));
            end
        };
        let mut after = start;
        loop {
            let page: Vec<(String, i64, i64, Vec<u8>)> = {
                let connection = self.lock()?;
                let mut statement = connection
                    .prepare_cached(
                        "SELECT path, size, mtime_ms, colors FROM palettes
                         WHERE path > ?1 AND path < ?2 AND version = ?3
                         ORDER BY path LIMIT ?4",
                    )
                    .map_err(cache_error)?;
                statement
                    .query_map(params![after, end, PALETTE_VERSION, PAGE], |row| {
                        Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                    })
                    .and_then(Iterator::collect)
                    .map_err(cache_error)?
            };
            let Some(last) = page.last().map(|row| row.0.clone()) else {
                return Ok(());
            };
            let full = page.len() as i64 == PAGE;
            for (path, size, mtime, bytes) in page {
                let Some(colors) = decode_palette(&bytes) else {
                    continue;
                };
                let row = StoredPalette {
                    path,
                    size: size as u64,
                    modified_at_ms: mtime as u64,
                    colors,
                };
                if !each(row) {
                    return Ok(());
                }
            }
            if !full {
                return Ok(());
            }
            after = last;
        }
    }

    /// Drop every cached row, for a future "clear cache" action and for tests.
    pub fn clear(&self) -> CoreResult<()> {
        let connection = self.lock()?;
        connection
            .execute_batch("DELETE FROM image_meta; DELETE FROM palettes;")
            .map_err(cache_error)?;
        Ok(())
    }

    fn lock(&self) -> CoreResult<std::sync::MutexGuard<'_, Connection>> {
        self.connection
            .lock()
            .map_err(|_| CoreError::Internal("metadata cache lock poisoned".into()))
    }
}

fn default_metadata_cache_path(cache_dir: Option<PathBuf>) -> CoreResult<PathBuf> {
    Ok(cache_dir
        .ok_or_else(|| CoreError::Internal("no cache directory".into()))?
        .join("kova")
        .join("metadata.sqlite3"))
}

/// Load metadata for image paths, using and updating the cache when available.
///
/// Missing files are skipped so a folder change during a scan cannot fail the whole batch.
/// Cache write failures never cause a metadata read to fail.
pub fn load_metadata(
    paths: &[PathBuf],
    cache: Option<&MetadataCache>,
) -> CoreResult<Vec<ImageMeta>> {
    load_metadata_with_progress(paths, cache, |_, _| {})
}

/// Same as [`load_metadata`], with a callback for completed/total progress.
pub fn load_metadata_with_progress<F>(
    paths: &[PathBuf],
    cache: Option<&MetadataCache>,
    mut progress: F,
) -> CoreResult<Vec<ImageMeta>>
where
    F: FnMut(usize, usize),
{
    let total = paths.len();
    let mut result = Vec::with_capacity(total);

    for (index, path) in paths.iter().enumerate() {
        let Ok(metadata) = fs::metadata(path) else {
            progress(index + 1, total);
            continue;
        };
        if !metadata.is_file() {
            progress(index + 1, total);
            continue;
        }

        let size = metadata.len();
        let modified_at_ms = modified_at_ms(&metadata);

        if let Some(cache) = cache {
            match cache.get(path, size, modified_at_ms) {
                Ok(Some(meta)) => {
                    result.push(meta);
                    progress(index + 1, total);
                    continue;
                }
                Ok(None) => {}
                Err(_) => {}
            }
        }

        let Ok(meta) = read_meta(path) else {
            progress(index + 1, total);
            continue;
        };

        if let Some(cache) = cache {
            let _ = cache.put(&meta);
        }

        result.push(meta);
        progress(index + 1, total);
    }

    Ok(result)
}

/// Load metadata for one path: cache first, then the file. `None` when the file is missing,
/// is not a regular file, or cannot be read.
fn load_one(path: &Path, cache: Option<&MetadataCache>) -> Option<ImageMeta> {
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    let size = metadata.len();
    let modified = modified_at_ms(&metadata);

    if let Some(cache) = cache
        && let Ok(Some(meta)) = cache.get(path, size, modified)
    {
        return Some(meta);
    }

    let meta = read_meta(path).ok()?;
    if let Some(cache) = cache {
        let _ = cache.put(&meta);
    }
    Some(meta)
}

/// Same results (and order) as [`load_metadata_with_progress`], on `threads` worker threads.
///
/// `cancel` is checked before each file; once set, workers stop and the metadata read so far
/// is returned. `progress(completed, total)` is called at most every 100 ms from worker
/// threads, plus one final call with `(completed, total)` after all workers finish.
pub fn load_metadata_parallel<F>(
    paths: &[PathBuf],
    cache: Option<&MetadataCache>,
    threads: usize,
    cancel: &AtomicBool,
    progress: F,
) -> Vec<ImageMeta>
where
    F: Fn(usize, usize) + Sync,
{
    const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

    let total = paths.len();
    let threads = threads.clamp(1, total.max(1));
    let next = AtomicUsize::new(0);
    let completed = AtomicUsize::new(0);
    let last_report = Mutex::new(Instant::now());

    let mut indexed: Vec<(usize, ImageMeta)> = std::thread::scope(|scope| {
        let workers: Vec<_> = (0..threads)
            .map(|_| {
                scope.spawn(|| {
                    let mut local = Vec::new();
                    while !cancel.load(Ordering::Relaxed) {
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(path) = paths.get(index) else { break };
                        if let Some(meta) = load_one(path, cache) {
                            local.push((index, meta));
                        }
                        let done = completed.fetch_add(1, Ordering::Relaxed) + 1;
                        if let Ok(mut last) = last_report.try_lock()
                            && last.elapsed() >= PROGRESS_INTERVAL
                        {
                            *last = Instant::now();
                            progress(done, total);
                        }
                    }
                    local
                })
            })
            .collect();
        workers
            .into_iter()
            .flat_map(|worker| worker.join().unwrap_or_default())
            .collect()
    });

    progress(completed.load(Ordering::Relaxed), total);
    indexed.sort_by_key(|(index, _)| *index);
    indexed.into_iter().map(|(_, meta)| meta).collect()
}

pub fn modified_at_ms(metadata: &fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn cache_key(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn cache_error(error: rusqlite::Error) -> CoreError {
    CoreError::Internal(format!("metadata cache: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use little_exif::exif_tag::ExifTag;
    use little_exif::metadata::Metadata;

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
}
