use std::fs::{self, File};
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use exif::{In, Reader, Tag};
use rusqlite::{Connection, OptionalExtension, params};
use time::{Date, Month, PrimitiveDateTime, Time};

use crate::error::{CoreError, CoreResult};
use crate::model::ImageMeta;

/// Read dimensions and the small subset of EXIF Folio needs for browsing.
///
/// Dimensions are returned in display orientation: orientations 5–8 rotate the
/// source by 90°, so width and height are swapped.
pub fn read_meta(path: &Path) -> CoreResult<ImageMeta> {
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

/// SQLite-backed metadata cache keyed by canonical path and validated by size + mtime.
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
                 PRAGMA synchronous = NORMAL;
                 CREATE TABLE IF NOT EXISTS image_meta (
                     path TEXT PRIMARY KEY,
                     size INTEGER NOT NULL,
                     mtime_ms INTEGER NOT NULL,
                     width INTEGER NOT NULL,
                     height INTEGER NOT NULL,
                     orientation INTEGER NOT NULL,
                     date_taken_ms INTEGER
                 );",
            )
            .map_err(cache_error)?;

        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    pub fn open_default() -> CoreResult<Self> {
        let cache_dir = dirs::cache_dir()
            .ok_or_else(|| CoreError::Internal("no cache directory".into()))?
            .join("folio");
        Self::open(&cache_dir.join("metadata.sqlite3"))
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
                "SELECT width, height, orientation, date_taken_ms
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
                     (path, size, mtime_ms, width, height, orientation, date_taken_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(path) DO UPDATE SET
                     size = excluded.size,
                     mtime_ms = excluded.mtime_ms,
                     width = excluded.width,
                     height = excluded.height,
                     orientation = excluded.orientation,
                     date_taken_ms = excluded.date_taken_ms",
                params![
                    cache_key(&meta.path),
                    size as i64,
                    modified_at_ms as i64,
                    meta.width,
                    meta.height,
                    meta.orientation,
                    meta.date_taken_ms,
                ],
            )
            .map_err(cache_error)?;

        Ok(())
    }

    /// Drop every cached row, for a future "clear cache" action and for tests.
    pub fn clear(&self) -> CoreResult<()> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| CoreError::Internal("metadata cache lock poisoned".into()))?;
        connection
            .execute("DELETE FROM image_meta", [])
            .map_err(cache_error)?;
        Ok(())
    }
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
}
