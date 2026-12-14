//! The SQLite-backed metadata and palette cache.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use rusqlite::{Connection, OptionalExtension, params};

use crate::color::PaletteColor;
use crate::color::palette::PALETTE_VERSION;
use crate::color::store::{decode_palette, encode_palette};
use crate::error::{CoreError, CoreResult};
use crate::model::ImageMeta;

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
pub(super) const SCHEMA_VERSION: i64 = 2;

/// SQLite-backed metadata cache keyed by canonical path and validated by size + mtime.
///
/// It holds two tables: `image_meta` (dimensions, orientation, dates) and `palettes` (each photo's
/// color palette, `crate::color`). A palette is computed later than the rest, from the thumbnail,
/// so it has its own row and its own key.
#[derive(Debug)]
pub struct MetadataCache {
    pub(super) connection: Mutex<Connection>,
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

    pub(super) fn lock(&self) -> CoreResult<std::sync::MutexGuard<'_, Connection>> {
        self.connection
            .lock()
            .map_err(|_| CoreError::Internal("metadata cache lock poisoned".into()))
    }
}

pub(super) fn default_metadata_cache_path(cache_dir: Option<PathBuf>) -> CoreResult<PathBuf> {
    Ok(cache_dir
        .ok_or_else(|| CoreError::Internal("no cache directory".into()))?
        .join("kova")
        .join("metadata.sqlite3"))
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
