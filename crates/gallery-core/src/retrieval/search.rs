//! Ranking photos for a query (technical-plan §6, §8).
//!
//! The index is every identified file with a vector for the active model, sorted by path, with
//! vectors kept as 16-bit floats (one copy per content, shared by its copies). A folder scope is a
//! byte range of that order, so "this folder and subfolders" is filtered before ranking, never
//! after: the right matches cannot be crowded out by better ones elsewhere. Search is exact, a
//! dot product with every vector in scope (T2: ~6 ms for 50,000 photos).
//!
//! Before results are returned, each is checked against the disk without decoding anything: a
//! photo that changed or went away since it was indexed is skipped and the next one taken, within
//! a bounded budget that is reported honestly when it runs out.

use std::collections::HashMap;
use std::ops::Range;
use std::path::{Path, PathBuf};

use rusqlite::params;

use super::catalog::{Catalog, Observation, db_error, state};
use super::folders::SearchFolders;
use super::pathkey;
use super::vector;
use crate::error::{CoreError, CoreResult};

/// Results per submission (local-retrieval.md §5, "Top 100 matches").
pub const MAX_RESULTS: usize = 100;
/// Longer queries are refused; the model reads at most 64 tokens anyway.
pub const MAX_QUERY_CHARS: usize = 500;

/// Where to search.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Scope {
    /// A folder and everything under it (canonical path).
    Folder(PathBuf),
    /// Every searchable folder.
    All,
}

struct Entry {
    key: Vec<u8>,
    file_id: i64,
    slot: u32,
    size: u64,
    mtime_ns: i64,
}

/// An immutable, in-memory snapshot of the searchable photos for one model profile.
pub struct SearchIndex {
    /// Increases every time the index is rebuilt; results carry it.
    pub generation: u64,
    dims: usize,
    entries: Vec<Entry>,
    halves: Vec<u16>,
}

impl SearchIndex {
    pub fn load(catalog: &Catalog, profile: i64, dims: usize, generation: u64) -> CoreResult<Self> {
        let mut stmt = catalog
            .conn
            .prepare(
                "SELECT f.id, f.path, f.size, f.mtime_ns, f.content_id, e.vector
                 FROM file f JOIN embedding e
                   ON e.content_id = f.content_id AND e.profile_id = ?1
                 WHERE f.state = ?2
                 ORDER BY f.path",
            )
            .map_err(db_error)?;
        let mut rows = stmt
            .query(params![profile, state::IDENTIFIED])
            .map_err(db_error)?;
        let mut slots: HashMap<i64, u32> = HashMap::new();
        let mut entries = Vec::new();
        let mut halves = Vec::new();
        while let Some(row) = rows.next().map_err(db_error)? {
            let content: i64 = row.get(4).map_err(db_error)?;
            let slot = match slots.get(&content) {
                Some(&slot) => slot,
                None => {
                    let blob: Vec<u8> = row.get(5).map_err(db_error)?;
                    if blob.len() != dims * 2 {
                        continue;
                    }
                    let slot = slots.len() as u32;
                    halves.extend(vector::halves(&blob));
                    slots.insert(content, slot);
                    slot
                }
            };
            entries.push(Entry {
                file_id: row.get(0).map_err(db_error)?,
                key: row.get(1).map_err(db_error)?,
                size: row.get::<_, i64>(2).map_err(db_error)? as u64,
                mtime_ns: row.get(3).map_err(db_error)?,
                slot,
            });
        }
        Ok(Self {
            generation,
            dims,
            entries,
            halves,
        })
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    fn range(&self, prefix: &[u8]) -> Range<usize> {
        let end = pathkey::subtree_end(prefix);
        let start = self.entries.partition_point(|e| e.key.as_slice() < prefix);
        let stop = self
            .entries
            .partition_point(|e| e.key.as_slice() < end.as_slice());
        start..stop
    }

    fn score(&self, query: &[f32], entry: &Entry) -> f32 {
        let start = entry.slot as usize * self.dims;
        vector::dot_f16(query, &self.halves[start..start + self.dims])
    }

    /// The best `k` entries of `ranges` (disjoint), best first. Ties go to path order, so the
    /// same index and query always give the same order.
    fn rank(&self, query: &[f32], ranges: &[Range<usize>], k: usize) -> Vec<(f32, usize)> {
        let mut scored: Vec<(f32, usize)> = ranges
            .iter()
            .flat_map(|r| r.clone())
            .map(|i| (self.score(query, &self.entries[i]), i))
            .collect();
        let order = |a: &(f32, usize), b: &(f32, usize)| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1));
        if scored.len() > k {
            scored.select_nth_unstable_by(k, order);
            scored.truncate(k);
        }
        scored.sort_by(order);
        scored
    }
}

/// One result.
#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub path: PathBuf,
    /// The catalog's id for the location: stable across rebuilds of the index.
    pub file_id: i64,
    /// Higher is closer. Not a probability; only the order means anything.
    pub score: f32,
    /// The score reaches the model's [`ModelSpec::close_match_floor`].
    ///
    /// [`ModelSpec::close_match_floor`]: super::models::ModelSpec::close_match_floor
    pub close: bool,
    pub size: u64,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoverageKind {
    /// The whole scope lies inside searchable folders.
    Full,
    /// Only some folders inside the scope are searchable.
    Partial,
    /// No searchable folder covers any of the scope.
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FolderState {
    Ready,
    /// Missing, unmounted or unreadable: left out of this search, its index kept.
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderCoverage {
    pub path: PathBuf,
    pub state: FolderState,
    /// When it was last checked completely (no unreadable folder, no limit hit).
    pub last_complete_check_ms: Option<i64>,
    /// The most recent check was incomplete, so changes may be missing.
    pub last_check_incomplete: bool,
    /// Photos found in this folder (its whole subtree, nested searchable folders included).
    pub photos: u64,
    /// Of those, photos ready to search.
    pub ready: u64,
    /// Of those, photos that could not be prepared.
    pub unusable: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Coverage {
    pub kind: CoverageKind,
    /// Photos in scope that were searched.
    pub searched: u64,
    /// Photos in scope not prepared yet (new, changed, or waiting for the model).
    pub waiting: u64,
    /// Photos in scope that could not be read or used by the model.
    pub unusable: u64,
    pub folders: Vec<FolderCoverage>,
}

/// The answer to one submitted query. A snapshot: later indexing does not change it.
#[derive(Debug, Clone, PartialEq)]
pub struct Snapshot {
    pub request: u64,
    pub query: String,
    pub generation: u64,
    pub hits: Vec<Hit>,
    /// Matches left out because the photo changed or went away since it was indexed.
    pub stale_skipped: u32,
    /// Checking stopped at its budget with fewer than `limit` results: there may be more.
    pub validation_exhausted: bool,
    pub coverage: Coverage,
}

/// Trim and check a query. Returns the text to embed.
pub fn validate_query(text: &str) -> CoreResult<String> {
    let text = text.trim();
    if text.is_empty() {
        return Err(CoreError::InvalidQuery(
            "Type what you are looking for.".into(),
        ));
    }
    if text.chars().count() > MAX_QUERY_CHARS {
        return Err(CoreError::InvalidQuery(format!(
            "Search for something shorter (at most {MAX_QUERY_CHARS} characters)."
        )));
    }
    Ok(text.to_owned())
}

/// Resolve a scope folder sent by the frontend: it must exist and be a folder.
pub fn resolve_scope(folder: Option<&Path>) -> CoreResult<Scope> {
    let Some(folder) = folder else {
        return Ok(Scope::All);
    };
    let path = std::fs::canonicalize(folder)
        .map_err(|_| CoreError::NotFound("folder is not available".into()))?;
    if !path.is_dir() {
        return Err(CoreError::InvalidPath("not a folder".into()));
    }
    Ok(Scope::Folder(path))
}

/// The key prefixes to search for `scope`, and what they cover. Only listed, available folders
/// count; nested listed folders are searched once.
pub fn plan_scope(
    scope: &Scope,
    folders: &SearchFolders,
) -> (Vec<Vec<u8>>, CoverageKind, Vec<FolderCoverage>) {
    let scope_key = match scope {
        Scope::Folder(path) => pathkey::key(path),
        Scope::All => None,
    };
    let mut prefixes: Vec<Vec<u8>> = Vec::new();
    let mut kind = CoverageKind::None;
    let mut involved = Vec::new();
    for folder in folders.list() {
        let Some(root_key) = pathkey::key(&folder.path) else {
            continue;
        };
        let root_prefix = pathkey::dir_prefix(&root_key);
        let prefix = match &scope_key {
            None => Some(root_prefix.clone()),
            Some(scope_key) => {
                let scope_prefix = pathkey::dir_prefix(scope_key);
                if *scope_key == root_key || pathkey::is_under(&root_prefix, scope_key) {
                    Some(scope_prefix)
                } else if pathkey::is_under(&scope_prefix, &root_key) {
                    Some(root_prefix.clone())
                } else {
                    None
                }
            }
        };
        let Some(prefix) = prefix else {
            continue;
        };
        let available = folder.path.is_dir();
        involved.push(FolderCoverage {
            path: folder.path.clone(),
            state: if available {
                FolderState::Ready
            } else {
                FolderState::Unavailable
            },
            last_complete_check_ms: None,
            last_check_incomplete: false,
            photos: 0,
            ready: 0,
            unusable: 0,
        });
        if !available {
            continue;
        }
        let whole_scope = match &scope_key {
            None => true,
            Some(key) => pathkey::dir_prefix(key) == prefix,
        };
        kind = match (kind, whole_scope) {
            (_, true) => CoverageKind::Full,
            (CoverageKind::Full, false) => CoverageKind::Full,
            _ => CoverageKind::Partial,
        };
        prefixes.push(prefix);
    }
    // Outermost only: a nested folder's photos are already in its parent's range.
    prefixes.sort();
    prefixes.dedup();
    let outermost: Vec<Vec<u8>> = prefixes
        .iter()
        .filter(|p| !prefixes.iter().any(|q| q != *p && pathkey::is_under(q, p)))
        .cloned()
        .collect();
    (outermost, kind, involved)
}

impl Catalog {
    /// (files, ready, unusable) under `prefix` for `profile`.
    fn range_counts(&self, prefix: &[u8], profile: i64) -> CoreResult<(u64, u64, u64)> {
        let end = pathkey::subtree_end(prefix);
        self.conn
            .query_row(
                "SELECT COUNT(*),
                    COALESCE(SUM(CASE WHEN f.state = ?4 AND EXISTS (SELECT 1 FROM embedding e
                        WHERE e.content_id = f.content_id AND e.profile_id = ?3)
                        THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN f.state = ?5 OR EXISTS (SELECT 1 FROM embedding_failure x
                        WHERE x.content_id = f.content_id AND x.profile_id = ?3)
                        THEN 1 ELSE 0 END), 0)
                 FROM file f WHERE f.path >= ?1 AND f.path < ?2",
                params![prefix, end, profile, state::IDENTIFIED, state::FAILED],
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

    /// (last check, last complete check) for a searchable folder.
    fn root_checks(&self, root: &Path) -> CoreResult<Option<(Option<i64>, Option<i64>)>> {
        use rusqlite::OptionalExtension;
        self.conn
            .query_row(
                "SELECT last_scan_ms, last_complete_scan_ms FROM root WHERE path = ?1",
                params![pathkey::key(root)],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(db_error)
    }

    /// SQLite's count of commits by other connections: when it changes, the index is stale.
    pub fn data_version(&self) -> CoreResult<i64> {
        self.conn
            .query_row("PRAGMA data_version", [], |r| r.get(0))
            .map_err(db_error)
    }
}

/// How much of `scope` the index covers right now.
pub fn coverage(
    catalog: &Catalog,
    profile: i64,
    prefixes: &[Vec<u8>],
    kind: CoverageKind,
    mut folders: Vec<FolderCoverage>,
) -> CoreResult<Coverage> {
    // Each range is counted once: a folder's own range is usually one of the scope's prefixes.
    let mut counted: HashMap<Vec<u8>, (u64, u64, u64)> = HashMap::new();
    let mut counts = |prefix: &[u8]| -> CoreResult<(u64, u64, u64)> {
        if let Some(found) = counted.get(prefix) {
            return Ok(*found);
        }
        let found = catalog.range_counts(prefix, profile)?;
        counted.insert(prefix.to_vec(), found);
        Ok(found)
    };
    let (mut files, mut searched, mut unusable) = (0, 0, 0);
    for prefix in prefixes {
        let (f, r, u) = counts(prefix)?;
        files += f;
        searched += r;
        unusable += u;
    }
    for folder in &mut folders {
        if let Some(root_key) = pathkey::key(&folder.path) {
            let (f, r, u) = counts(&pathkey::dir_prefix(&root_key))?;
            folder.photos = f;
            folder.ready = r;
            folder.unusable = u;
        }
        if let Some((last, complete)) = catalog.root_checks(&folder.path)? {
            folder.last_complete_check_ms = complete;
            folder.last_check_incomplete = last.is_some() && last != complete;
        }
    }
    Ok(Coverage {
        kind,
        searched,
        waiting: files.saturating_sub(searched + unusable),
        unusable,
        folders,
    })
}

/// Rank `query` (a unit vector) within `prefixes`, then check the best candidates against the
/// disk until `limit` are confirmed or the budget is spent.
pub fn search(
    index: &SearchIndex,
    query: &[f32],
    prefixes: &[Vec<u8>],
    limit: usize,
    close_match_floor: f32,
) -> (Vec<Hit>, u32, bool) {
    let limit = limit.clamp(1, MAX_RESULTS);
    if query.len() != index.dims {
        return (Vec::new(), 0, false);
    }
    let ranges: Vec<Range<usize>> = prefixes.iter().map(|p| index.range(p)).collect();
    let in_scope: usize = ranges.iter().map(ExactSizeIterator::len).sum();
    // Room to replace stale entries without checking the whole library.
    let budget = (limit * 3 + 20).min(in_scope);
    let ranked = index.rank(query, &ranges, budget);
    let mut hits = Vec::new();
    let mut stale = 0;
    for (score, i) in &ranked {
        if hits.len() == limit {
            break;
        }
        let entry = &index.entries[*i];
        let path = pathkey::path(&entry.key);
        if still_indexed(&path, entry) {
            hits.push(Hit {
                path,
                file_id: entry.file_id,
                score: *score,
                close: *score >= close_match_floor,
                size: entry.size,
                modified_ms: (entry.mtime_ns.max(0) / 1_000_000) as u64,
            });
        } else {
            stale += 1;
        }
    }
    let exhausted = hits.len() < limit && ranked.len() < in_scope;
    (hits, stale, exhausted)
}

/// The file at `path` is still a regular file with the size and time it was indexed with.
fn still_indexed(path: &Path, entry: &Entry) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| {
        let now = Observation::of(&m);
        m.is_file() && now.size == entry.size && now.mtime_ns == entry.mtime_ns
    })
}
