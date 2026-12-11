//! The search catalog: one disposable SQLite database (T2 design, `t2-results.md` §2).
//!
//! - `file` rows are keyed by native path bytes; a folder is a byte range on the path index.
//! - A file is `PENDING` until its content is hashed, then `IDENTIFIED` (or `FAILED`). Which
//!   identified files still need a vector depends on the profile, so that is a query, not a state.
//! - Embeddings belong to content + profile, so copies and moves reuse them.
//! - Losing this database loses search preparation only: the searchable-folder list lives in
//!   [`super::folders`], and photos are never touched.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};

use super::pathkey;
use super::vector;
use crate::error::{CoreError, CoreResult};

/// Bumped when the schema changes. The catalog is disposable: another version is dropped and
/// rebuilt from the filesystem, never migrated.
pub const SCHEMA_VERSION: i64 = 2;

pub mod state {
    /// Seen, content not yet hashed (new, or changed since it was hashed).
    pub const PENDING: i64 = 0;
    /// Could not be read or identified; retried when the file changes.
    pub const FAILED: i64 = 1;
    /// Content hashed and linked.
    pub const IDENTIFIED: i64 = 2;
}

/// What a scan saw for one file. Two observations are equal when the file is presumed unchanged.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Observation {
    pub dev: u64,
    pub ino: u64,
    pub size: u64,
    /// Modification time in nanoseconds since the epoch.
    pub mtime_ns: i64,
}

impl Observation {
    /// Freshness: size and full-precision mtime. Not ctime, which a rename also changes.
    pub fn same_content_signature(&self, other: &Observation) -> bool {
        self.size == other.size && self.mtime_ns == other.mtime_ns
    }

    /// The same file on disk, presumed unchanged: what a move keeps.
    pub fn same_file(&self, other: &Observation) -> bool {
        self.dev == other.dev
            && self.ino == other.ino
            && self.dev != 0
            && self.same_content_signature(other)
    }

    pub fn of(metadata: &std::fs::Metadata) -> Self {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            Observation {
                dev: metadata.dev(),
                ino: metadata.ino(),
                size: metadata.size(),
                mtime_ns: metadata
                    .mtime()
                    .saturating_mul(1_000_000_000)
                    .saturating_add(metadata.mtime_nsec()),
            }
        }
        #[cfg(not(unix))]
        {
            // Porting gap: Windows file IDs (and so offline move detection) are not wired yet.
            let mtime_ns = metadata
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos() as i64);
            Observation {
                dev: 0,
                ino: 0,
                size: metadata.len(),
                mtime_ns,
            }
        }
    }
}

/// A file waiting to be identified.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkItem {
    pub file_id: i64,
    pub path: PathBuf,
    pub observation: Observation,
}

/// Result of linking a file to its hashed content.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Identified {
    /// Linked; the content already has a vector for the profile asked about, so no inference.
    Reused { content_id: i64 },
    /// Linked; the content still needs a vector.
    NeedsEmbedding { content_id: i64 },
    /// The file changed on disk since the scan saw it. Its new size and time were recorded and it
    /// stays pending; the hash was discarded.
    Changed,
    /// The file row changed or vanished since the work item was taken (a newer scan or event
    /// won). Nothing was written.
    Superseded,
}

/// Content that still needs a vector for one profile, with one file to read it from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmbeddingWork {
    pub content_id: i64,
    /// The content's BLAKE3 hash: what is read from `path` must match it before its vector is
    /// stored, so a file changed since it was hashed never lends its pixels to old content.
    pub hash: [u8; 32],
    pub path: PathBuf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Counts {
    pub files: u64,
    pub pending: u64,
    pub failed: u64,
    pub identified: u64,
    pub contents: u64,
    pub embeddings: u64,
}

pub struct Catalog {
    pub(crate) conn: Connection,
}

pub(crate) fn db_error(error: rusqlite::Error) -> CoreError {
    CoreError::Internal(format!("search catalog: {error}"))
}

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS profile (
        id INTEGER PRIMARY KEY,
        key TEXT NOT NULL UNIQUE,
        dims INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS root (
        id INTEGER PRIMARY KEY,
        path BLOB NOT NULL UNIQUE,
        last_scan_ms INTEGER,
        last_complete_scan_ms INTEGER
    );
    -- AUTOINCREMENT: a content id is never reused, so model work queued for content that was
    -- since collected can never attach its vector to other content.
    CREATE TABLE IF NOT EXISTS content (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        hash BLOB NOT NULL UNIQUE,
        size INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS file (
        id INTEGER PRIMARY KEY,
        path BLOB NOT NULL UNIQUE,
        dev INTEGER NOT NULL,
        ino INTEGER NOT NULL,
        size INTEGER NOT NULL,
        mtime_ns INTEGER NOT NULL,
        content_id INTEGER,
        state INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS file_inode ON file (dev, ino);
    CREATE INDEX IF NOT EXISTS file_content ON file (content_id);
    CREATE INDEX IF NOT EXISTS file_pending ON file (state) WHERE state != 2;
    -- An ordinary rowid table: WITHOUT ROWID would spill each 1.5 KB vector to an overflow page.
    CREATE TABLE IF NOT EXISTS embedding (
        content_id INTEGER NOT NULL,
        profile_id INTEGER NOT NULL,
        vector BLOB NOT NULL,
        PRIMARY KEY (content_id, profile_id)
    );
    -- Content the model could not read (corrupt, unsupported): not retried for that profile.
    CREATE TABLE IF NOT EXISTS embedding_failure (
        content_id INTEGER NOT NULL,
        profile_id INTEGER NOT NULL,
        PRIMARY KEY (content_id, profile_id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS lease (
        name TEXT PRIMARY KEY,
        holder TEXT NOT NULL,
        expires_ms INTEGER NOT NULL
    );
";

const TABLES: [&str; 7] = [
    "profile",
    "root",
    "content",
    "file",
    "embedding",
    "embedding_failure",
    "lease",
];

impl Catalog {
    pub fn open(path: &Path) -> CoreResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path).map_err(db_error)?;
        Self::init(conn)
    }

    /// `<cache>/kova/search.sqlite3`.
    pub fn default_path() -> CoreResult<PathBuf> {
        Ok(dirs::cache_dir()
            .ok_or_else(|| CoreError::Internal("no cache directory".into()))?
            .join("kova")
            .join("search.sqlite3"))
    }

    #[cfg(test)]
    pub fn open_in_memory() -> CoreResult<Self> {
        Self::init(Connection::open_in_memory().map_err(db_error)?)
    }

    fn init(conn: Connection) -> CoreResult<Self> {
        conn.busy_timeout(Duration::from_secs(5))
            .map_err(db_error)?;
        // Switching a new catalog to WAL needs it to itself for a moment, and SQLite does not
        // apply the busy timeout to that: two connections opening a fresh catalog at once (the
        // worker and a status read at first launch) would otherwise fail with "locked".
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;") {
                Ok(()) => break,
                Err(rusqlite::Error::SqliteFailure(e, _))
                    if e.code == rusqlite::ErrorCode::DatabaseBusy && Instant::now() < deadline =>
                {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(error) => return Err(db_error(error)),
            }
        }
        let version = |conn: &Connection| -> CoreResult<i64> {
            conn.query_row("PRAGMA user_version", [], |row| row.get(0))
                .map_err(db_error)
        };
        // An up-to-date catalog is opened without writing, so readers never contend with the
        // indexer. Otherwise check again and rebuild inside one write transaction taken up
        // front: two connections opening a fresh catalog at once must not both see the old
        // version, and the second must not drop tables the first has already filled.
        if version(&conn)? != SCHEMA_VERSION {
            let tx = Transaction::new_unchecked(&conn, TransactionBehavior::Immediate)
                .map_err(db_error)?;
            if version(&tx)? != SCHEMA_VERSION {
                let drops: String = TABLES
                    .iter()
                    .map(|t| format!("DROP TABLE IF EXISTS {t};"))
                    .collect();
                tx.execute_batch(&format!(
                    "{drops} {SCHEMA} PRAGMA user_version = {SCHEMA_VERSION};"
                ))
                .map_err(db_error)?;
            }
            tx.commit().map_err(db_error)?;
        }
        Ok(Self { conn })
    }

    /// The id of a model profile, created on first use. `key` names everything that makes vectors
    /// comparable (model, revision, preprocessing version); `dims` is the vector length.
    pub fn profile(&self, key: &str, dims: usize) -> CoreResult<i64> {
        // Insert-or-keep, then read: two connections creating it at once get the same row.
        self.conn
            .execute(
                "INSERT OR IGNORE INTO profile (key, dims) VALUES (?1, ?2)",
                params![key, dims as i64],
            )
            .map_err(db_error)?;
        let (id, stored) = self
            .conn
            .query_row(
                "SELECT id, dims FROM profile WHERE key = ?1",
                params![key],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
            )
            .map_err(db_error)?;
        if stored != dims as i64 {
            return Err(CoreError::Internal(format!(
                "search profile {key} has {stored} dimensions, not {dims}"
            )));
        }
        Ok(id)
    }

    // ---- Single-writer lease -------------------------------------------------------------

    /// Take or renew the writer lease for `holder`. Returns false while another holder's lease is
    /// unexpired, so a later headless indexer and the app never index at the same time.
    pub fn acquire_lease(&self, holder: &str, ttl_ms: i64) -> CoreResult<bool> {
        self.acquire_lease_at(holder, ttl_ms, now_ms())
    }

    pub(crate) fn acquire_lease_at(&self, holder: &str, ttl_ms: i64, now: i64) -> CoreResult<bool> {
        let changed = self
            .conn
            .execute(
                "INSERT INTO lease (name, holder, expires_ms) VALUES ('writer', ?1, ?2)
                 ON CONFLICT(name) DO UPDATE SET holder = excluded.holder,
                     expires_ms = excluded.expires_ms
                 WHERE lease.holder = excluded.holder OR lease.expires_ms <= ?3",
                params![holder, now + ttl_ms, now],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    pub fn release_lease(&self, holder: &str) -> CoreResult<()> {
        self.conn
            .execute(
                "DELETE FROM lease WHERE name = 'writer' AND holder = ?1",
                params![holder],
            )
            .map_err(db_error)?;
        Ok(())
    }

    // ---- Work queues -----------------------------------------------------------------------

    /// Files whose content must be hashed, in row order after `after_id` (0 to start).
    pub fn pending(&self, after_id: i64, limit: usize) -> CoreResult<Vec<WorkItem>> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, path, dev, ino, size, mtime_ns FROM file
                 WHERE state = ?1 AND id > ?3 ORDER BY id LIMIT ?2",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map(params![state::PENDING, limit as i64, after_id], |r| {
                Ok(WorkItem {
                    file_id: r.get(0)?,
                    path: pathkey::path(&r.get::<_, Vec<u8>>(1)?),
                    observation: Observation {
                        dev: r.get::<_, i64>(2)? as u64,
                        ino: r.get::<_, i64>(3)? as u64,
                        size: r.get::<_, i64>(4)? as u64,
                        mtime_ns: r.get(5)?,
                    },
                })
            })
            .map_err(db_error)?;
        rows.collect::<Result<_, _>>().map_err(db_error)
    }

    /// Link a hashed file to its content. Writes nothing unless the row still has the path and
    /// observation the work item was taken with, so a newer scan or event always wins.
    pub fn identify(
        &mut self,
        item: &WorkItem,
        hash: &[u8; 32],
        observed: &Observation,
        profile: Option<i64>,
    ) -> CoreResult<Identified> {
        let key = pathkey::key(&item.path)
            .ok_or_else(|| CoreError::InvalidPath("path is not representable".into()))?;
        let tx = self.conn.transaction().map_err(db_error)?;
        if !row_matches(&tx, item.file_id, &key, &item.observation)? {
            return Ok(Identified::Superseded);
        }
        if *observed != item.observation {
            // The file changed after the scan saw it: record what is there now and keep it
            // pending; the hash may describe either version.
            update_observation(&tx, item.file_id, observed, state::PENDING)?;
            tx.commit().map_err(db_error)?;
            return Ok(Identified::Changed);
        }
        tx.execute(
            "INSERT INTO content (hash, size) VALUES (?1, ?2) ON CONFLICT(hash) DO NOTHING",
            params![hash.as_slice(), observed.size as i64],
        )
        .map_err(db_error)?;
        let content_id: i64 = tx
            .query_row(
                "SELECT id FROM content WHERE hash = ?1",
                params![hash.as_slice()],
                |r| r.get(0),
            )
            .map_err(db_error)?;
        tx.execute(
            "UPDATE file SET content_id = ?2, state = ?3 WHERE id = ?1",
            params![item.file_id, content_id, state::IDENTIFIED],
        )
        .map_err(db_error)?;
        let reused = match profile {
            Some(profile) => tx
                .query_row(
                    "SELECT 1 FROM embedding WHERE content_id = ?1 AND profile_id = ?2",
                    params![content_id, profile],
                    |_| Ok(()),
                )
                .optional()
                .map_err(db_error)?
                .is_some(),
            None => false,
        };
        tx.commit().map_err(db_error)?;
        Ok(if reused {
            Identified::Reused { content_id }
        } else {
            Identified::NeedsEmbedding { content_id }
        })
    }

    /// The file changed after the scan saw it: record what is there now and keep it pending.
    /// Returns false when the row had already moved on (a newer scan or event won).
    pub fn record_change(&mut self, item: &WorkItem, observed: &Observation) -> CoreResult<bool> {
        let key = pathkey::key(&item.path)
            .ok_or_else(|| CoreError::InvalidPath("path is not representable".into()))?;
        let tx = self.conn.transaction().map_err(db_error)?;
        if !row_matches(&tx, item.file_id, &key, &item.observation)? {
            return Ok(false);
        }
        update_observation(&tx, item.file_id, observed, state::PENDING)?;
        tx.commit().map_err(db_error)?;
        Ok(true)
    }

    /// Mark a file that could not be read or hashed. Retried when a scan sees it change.
    pub fn mark_failed(&self, item: &WorkItem) -> CoreResult<()> {
        self.conn
            .execute(
                "UPDATE file SET state = ?2 WHERE id = ?1 AND state = ?3",
                params![item.file_id, state::FAILED, state::PENDING],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Identified content without a vector (or a recorded failure) for `profile`, one file each,
    /// in content order after `after_content` (0 to start).
    pub fn needing_embedding(
        &self,
        profile: i64,
        after_content: i64,
        limit: usize,
    ) -> CoreResult<Vec<EmbeddingWork>> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT f.content_id, c.hash, MIN(f.path) FROM file f
                 JOIN content c ON c.id = f.content_id
                 WHERE f.state = ?1 AND f.content_id > ?4
                   AND NOT EXISTS (SELECT 1 FROM embedding e
                                   WHERE e.content_id = f.content_id AND e.profile_id = ?2)
                   AND NOT EXISTS (SELECT 1 FROM embedding_failure x
                                   WHERE x.content_id = f.content_id AND x.profile_id = ?2)
                 GROUP BY f.content_id ORDER BY f.content_id LIMIT ?3",
            )
            .map_err(db_error)?;
        let rows = stmt
            .query_map(
                params![state::IDENTIFIED, profile, limit as i64, after_content],
                |r| {
                    let hash: Vec<u8> = r.get(1)?;
                    Ok(EmbeddingWork {
                        content_id: r.get(0)?,
                        hash: hash.try_into().unwrap_or([0; 32]),
                        path: pathkey::path(&r.get::<_, Vec<u8>>(2)?),
                    })
                },
            )
            .map_err(db_error)?;
        rows.collect::<Result<_, _>>().map_err(db_error)
    }

    /// How much of the identified content has a vector for `profile`: (done, failed, total).
    pub fn embedding_progress(&self, profile: i64) -> CoreResult<(u64, u64, u64)> {
        self.conn
            .query_row(
                "SELECT
                     (SELECT COUNT(*) FROM embedding WHERE profile_id = ?1),
                     (SELECT COUNT(*) FROM embedding_failure WHERE profile_id = ?1),
                     (SELECT COUNT(DISTINCT content_id) FROM file WHERE state = ?2)",
                params![profile, state::IDENTIFIED],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)? as u64,
                        r.get::<_, i64>(1)? as u64,
                        r.get::<_, i64>(2)? as u64,
                    ))
                },
            )
            .map_err(db_error)
    }

    /// The model could not use this content (corrupt or unsupported image). Recorded so it is not
    /// retried for this profile; a changed file becomes new content and is tried afresh.
    pub fn mark_embedding_failed(&self, content_id: i64, profile: i64) -> CoreResult<()> {
        self.conn
            .execute(
                "INSERT OR IGNORE INTO embedding_failure (content_id, profile_id)
                 SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM content WHERE id = ?1)",
                params![content_id, profile],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// The id of an existing profile, without creating it. Searches and status use this, so a
    /// reader racing a model switch can never bring a removed profile back.
    pub fn find_profile(&self, key: &str) -> CoreResult<Option<i64>> {
        self.conn
            .query_row("SELECT id FROM profile WHERE key = ?1", params![key], |r| {
                r.get(0)
            })
            .optional()
            .map_err(db_error)
    }

    /// How many vectors the profile `key` has; 0 when it does not exist.
    pub fn vector_count(&self, key: &str) -> CoreResult<u64> {
        self.conn
            .query_row(
                "SELECT COUNT(*) FROM embedding
                 WHERE profile_id = (SELECT id FROM profile WHERE key = ?1)",
                params![key],
                |r| r.get::<_, i64>(0),
            )
            .map(|n| n as u64)
            .map_err(db_error)
    }

    /// Forget a profile and every vector made with it (after switching models).
    pub fn remove_profile(&mut self, key: &str) -> CoreResult<()> {
        let tx = self.conn.transaction().map_err(db_error)?;
        tx.execute(
            "DELETE FROM embedding WHERE profile_id IN (SELECT id FROM profile WHERE key = ?1)",
            params![key],
        )
        .map_err(db_error)?;
        tx.execute(
            "DELETE FROM embedding_failure
             WHERE profile_id IN (SELECT id FROM profile WHERE key = ?1)",
            params![key],
        )
        .map_err(db_error)?;
        tx.execute("DELETE FROM profile WHERE key = ?1", params![key])
            .map_err(db_error)?;
        tx.commit().map_err(db_error)
    }

    /// Store a vector for content under a profile. Rejects wrong lengths and non-finite or zero
    /// vectors, so nothing unusable ever reaches search. Returns false, storing nothing, when the
    /// content no longer exists (every file with it changed or went away meanwhile).
    pub fn put_embedding(&self, content_id: i64, profile: i64, vector: &[f32]) -> CoreResult<bool> {
        let dims: i64 = self
            .conn
            .query_row(
                "SELECT dims FROM profile WHERE id = ?1",
                params![profile],
                |r| r.get(0),
            )
            .map_err(db_error)?;
        if vector.len() as i64 != dims {
            return Err(CoreError::Internal(format!(
                "vector has {} dimensions, profile expects {dims}",
                vector.len()
            )));
        }
        let encoded = vector::encode(vector);
        let decoded = vector::decode(&encoded);
        if decoded.iter().any(|x| !x.is_finite()) || decoded.iter().all(|&x| x == 0.0) {
            return Err(CoreError::Internal("vector is not usable".into()));
        }
        let stored = self
            .conn
            .execute(
                "INSERT INTO embedding (content_id, profile_id, vector)
                 SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM content WHERE id = ?1)
                 ON CONFLICT(content_id, profile_id) DO UPDATE SET vector = excluded.vector",
                params![content_id, profile, encoded],
            )
            .map_err(db_error)?;
        Ok(stored == 1)
    }

    pub fn embedding(&self, content_id: i64, profile: i64) -> CoreResult<Option<Vec<f32>>> {
        let blob: Option<Vec<u8>> = self
            .conn
            .query_row(
                "SELECT vector FROM embedding WHERE content_id = ?1 AND profile_id = ?2",
                params![content_id, profile],
                |r| r.get(0),
            )
            .optional()
            .map_err(db_error)?;
        Ok(blob.map(|b| vector::decode(&b)))
    }

    // ---- Roots and cleanup -----------------------------------------------------------------

    /// Forget everything under `root` that no other searchable folder in `keep` still covers,
    /// then collect content and vectors no file uses. `keep` are the remaining folders.
    pub fn remove_root(&mut self, root: &Path, keep: &[PathBuf]) -> CoreResult<u64> {
        let root_prefix = prefix_of(root)?;
        let keep_prefixes: Vec<Vec<u8>> = keep
            .iter()
            .filter_map(|p| pathkey::key(p).map(|k| pathkey::dir_prefix(&k)))
            .collect();
        let tx = self.conn.transaction().map_err(db_error)?;
        let removed = delete_range_except(&tx, &root_prefix, &keep_prefixes)?;
        tx.execute(
            "DELETE FROM root WHERE path = ?1",
            params![pathkey::key(root)],
        )
        .map_err(db_error)?;
        collect_garbage(&tx)?;
        tx.commit().map_err(db_error)?;
        Ok(removed)
    }

    pub fn counts(&self) -> CoreResult<Counts> {
        self.conn
            .query_row(
                "SELECT
                     (SELECT COUNT(*) FROM file),
                     (SELECT COUNT(*) FROM file WHERE state = 0),
                     (SELECT COUNT(*) FROM file WHERE state = 1),
                     (SELECT COUNT(*) FROM file WHERE state = 2),
                     (SELECT COUNT(*) FROM content),
                     (SELECT COUNT(*) FROM embedding)",
                [],
                |r| {
                    Ok(Counts {
                        files: r.get::<_, i64>(0)? as u64,
                        pending: r.get::<_, i64>(1)? as u64,
                        failed: r.get::<_, i64>(2)? as u64,
                        identified: r.get::<_, i64>(3)? as u64,
                        contents: r.get::<_, i64>(4)? as u64,
                        embeddings: r.get::<_, i64>(5)? as u64,
                    })
                },
            )
            .map_err(db_error)
    }

    /// The file row at `path`: (id, state, content id).
    pub fn file(&self, path: &Path) -> CoreResult<Option<(i64, i64, Option<i64>)>> {
        let Some(key) = pathkey::key(path) else {
            return Ok(None);
        };
        self.conn
            .query_row(
                "SELECT id, state, content_id FROM file WHERE path = ?1",
                params![key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(db_error)
    }
}

pub(crate) fn prefix_of(dir: &Path) -> CoreResult<Vec<u8>> {
    pathkey::key(dir)
        .map(|k| pathkey::dir_prefix(&k))
        .ok_or_else(|| CoreError::InvalidPath("folder path is not representable".into()))
}

fn row_matches(tx: &Transaction<'_>, id: i64, key: &[u8], obs: &Observation) -> CoreResult<bool> {
    let row: Option<(Vec<u8>, i64, i64, i64, i64, i64)> = tx
        .query_row(
            "SELECT path, dev, ino, size, mtime_ns, state FROM file WHERE id = ?1",
            params![id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .optional()
        .map_err(db_error)?;
    Ok(row.is_some_and(|(path, dev, ino, size, mtime, st)| {
        path == key
            && dev as u64 == obs.dev
            && ino as u64 == obs.ino
            && size as u64 == obs.size
            && mtime == obs.mtime_ns
            && st == state::PENDING
    }))
}

pub(crate) fn update_observation(
    tx: &Transaction<'_>,
    id: i64,
    obs: &Observation,
    new_state: i64,
) -> CoreResult<()> {
    tx.execute(
        "UPDATE file SET dev = ?2, ino = ?3, size = ?4, mtime_ns = ?5, state = ?6,
             content_id = CASE WHEN ?6 = 2 THEN content_id ELSE NULL END
         WHERE id = ?1",
        params![
            id,
            obs.dev as i64,
            obs.ino as i64,
            obs.size as i64,
            obs.mtime_ns,
            new_state
        ],
    )
    .map_err(db_error)?;
    Ok(())
}

/// Delete file rows under `prefix` except those under any of `keep` (other searchable folders).
pub(crate) fn delete_range_except(
    tx: &Transaction<'_>,
    prefix: &[u8],
    keep: &[Vec<u8>],
) -> CoreResult<u64> {
    let end = pathkey::subtree_end(prefix);
    let doomed: Vec<(i64, Vec<u8>)> = {
        let mut stmt = tx
            .prepare("SELECT id, path FROM file WHERE path >= ?1 AND path < ?2")
            .map_err(db_error)?;
        stmt.query_map(params![prefix, end], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(db_error)?
            .collect::<Result<_, _>>()
            .map_err(db_error)?
    };
    let mut delete = tx
        .prepare_cached("DELETE FROM file WHERE id = ?1")
        .map_err(db_error)?;
    let mut removed = 0;
    for (id, path) in doomed {
        if keep
            .iter()
            .any(|k| k.as_slice() != prefix && pathkey::is_under(k, &path))
        {
            continue;
        }
        removed += delete.execute(params![id]).map_err(db_error)? as u64;
    }
    Ok(removed)
}

/// Remove content no file references, and every vector of removed content.
pub(crate) fn collect_garbage(tx: &Transaction<'_>) -> CoreResult<()> {
    tx.execute_batch(
        "DELETE FROM content WHERE NOT EXISTS
             (SELECT 1 FROM file WHERE file.content_id = content.id);
         DELETE FROM embedding WHERE NOT EXISTS
             (SELECT 1 FROM content WHERE content.id = embedding.content_id);
         DELETE FROM embedding_failure WHERE NOT EXISTS
             (SELECT 1 FROM content WHERE content.id = embedding_failure.content_id);",
    )
    .map_err(db_error)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;

    #[test]
    fn another_schema_version_is_dropped_and_rebuilt() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("search.sqlite3");
        {
            let catalog = Catalog::open(&path).unwrap();
            catalog.profile("p", 4).unwrap();
            catalog
                .conn
                .execute_batch("PRAGMA user_version = 999;")
                .unwrap();
        }
        let catalog = Catalog::open(&path).unwrap();
        let profiles: i64 = catalog
            .conn
            .query_row("SELECT COUNT(*) FROM profile", [], |r| r.get(0))
            .unwrap();
        assert_eq!(profiles, 0);
    }

    #[test]
    fn profiles_are_stable_and_dimension_checked() {
        let catalog = Catalog::open_in_memory().unwrap();
        let a = catalog.profile("siglip2-base-224@dedd1e3/v1", 768).unwrap();
        assert_eq!(
            catalog.profile("siglip2-base-224@dedd1e3/v1", 768).unwrap(),
            a
        );
        assert!(catalog.profile("siglip2-base-224@dedd1e3/v1", 512).is_err());
        assert_ne!(catalog.profile("other", 768).unwrap(), a);
    }

    #[test]
    fn many_connections_can_open_a_new_catalog_at_once() {
        for _ in 0..20 {
            let dir = tempfile::tempdir().unwrap();
            let path = Arc::new(dir.path().join("search.sqlite3"));
            let barrier = Arc::new(std::sync::Barrier::new(8));
            let openers: Vec<_> = (0..8)
                .map(|_| {
                    let (path, barrier) = (Arc::clone(&path), Arc::clone(&barrier));
                    std::thread::spawn(move || {
                        barrier.wait();
                        let catalog = Catalog::open(&path).map_err(|e| e.to_string())?;
                        catalog.profile("p", 4).map_err(|e| e.to_string())
                    })
                })
                .collect();
            let ids: Vec<i64> = openers
                .into_iter()
                .map(|t| t.join().unwrap().unwrap())
                .collect();
            assert!(
                ids.iter().all(|&id| id == ids[0]),
                "one schema, one profile"
            );
        }
    }

    #[test]
    fn looking_a_profile_up_never_creates_it() {
        let mut catalog = Catalog::open_in_memory().unwrap();
        assert_eq!(catalog.find_profile("p").unwrap(), None);
        assert_eq!(catalog.vector_count("p").unwrap(), 0);
        assert_eq!(catalog.find_profile("p").unwrap(), None);
        let id = catalog.profile("p", 4).unwrap();
        assert_eq!(catalog.find_profile("p").unwrap(), Some(id));
        catalog.remove_profile("p").unwrap();
        assert_eq!(catalog.find_profile("p").unwrap(), None);
    }

    #[test]
    fn lease_has_one_holder_until_it_expires_or_is_released() {
        let catalog = Catalog::open_in_memory().unwrap();
        assert!(catalog.acquire_lease_at("app", 1_000, 10_000).unwrap());
        assert!(!catalog.acquire_lease_at("indexer", 1_000, 10_500).unwrap());
        assert!(
            catalog.acquire_lease_at("app", 1_000, 10_600).unwrap(),
            "renewal"
        );
        assert!(
            catalog.acquire_lease_at("indexer", 1_000, 11_601).unwrap(),
            "expired"
        );
        catalog.release_lease("indexer").unwrap();
        assert!(catalog.acquire_lease_at("app", 1_000, 11_700).unwrap());
    }

    #[test]
    fn unusable_vectors_are_rejected() {
        let catalog = Catalog::open_in_memory().unwrap();
        let profile = catalog.profile("p", 3).unwrap();
        assert!(
            !catalog.put_embedding(1, profile, &[0.6, 0.8, 0.0]).unwrap(),
            "no such content"
        );
        catalog
            .conn
            .execute("INSERT INTO content (hash, size) VALUES (x'01', 1)", [])
            .unwrap();
        assert!(catalog.put_embedding(1, profile, &[0.1, 0.2]).is_err());
        assert!(catalog.put_embedding(1, profile, &[0.0, 0.0, 0.0]).is_err());
        assert!(
            catalog
                .put_embedding(1, profile, &[f32::NAN, 0.1, 0.2])
                .is_err()
        );
        assert!(catalog.put_embedding(1, profile, &[1e9, 0.1, 0.2]).is_err());
        assert!(catalog.put_embedding(1, profile, &[0.6, 0.8, 0.0]).unwrap());
        assert_eq!(catalog.embedding(1, profile).unwrap().unwrap().len(), 3);
    }
}
