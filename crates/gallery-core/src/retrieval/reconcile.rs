//! Bring the catalog in line with what is on disk now (technical-plan §4).
//!
//! The existing rows under a folder are compared with a fresh walk in memory, so an unchanged
//! rescan writes nothing. A new path whose inode, size and mtime match a row whose path is gone is
//! a move: the row (and so its content and vectors) follows the file, with no rehash. Rows are
//! removed only when the walk proves them gone: a truncated walk removes nothing, and nothing under
//! an unreadable folder is removed.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use rusqlite::{OptionalExtension, Transaction, params};

use super::catalog::{
    Catalog, Observation, collect_garbage, db_error, now_ms, prefix_of, state, update_observation,
};
use super::folders::SearchFolders;
use super::pathkey;
use super::walk::{Limits, Walk, walk};
use crate::error::{CoreError, CoreResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ReconcileReport {
    pub added: u64,
    pub changed: u64,
    pub moved: u64,
    pub removed: u64,
    pub unchanged: u64,
    /// Every folder was read and no limit was hit, so the catalog now matches the disk.
    pub complete: bool,
}

#[derive(Debug)]
pub struct FolderCheck {
    pub root: PathBuf,
    /// An unavailable folder (unmounted, deleted, no permission) keeps all its rows.
    pub result: CoreResult<ReconcileReport>,
}

/// Rows a walk did not see, as (row id, path key): removed once every folder is reconciled.
type Unseen = Vec<(i64, Vec<u8>)>;

struct Row {
    id: i64,
    observation: Observation,
}

/// Walk every active searchable folder and reconcile it, sharing one image limit, then forget rows
/// no listed folder covers any more. Paused folders keep their rows untouched.
///
/// Rows a walk did not see are removed only after every folder has been reconciled, so a photo
/// moved from one searchable folder to another keeps its row, content and vectors whichever
/// folder is checked first.
pub fn check_folders(
    catalog: &mut Catalog,
    folders: &SearchFolders,
    limits: Limits,
    cancel: &AtomicBool,
) -> CoreResult<Vec<FolderCheck>> {
    prune_unlisted(catalog, &folders.all_paths())?;
    let mut remaining = limits.max_images;
    let mut checks = Vec::new();
    let mut unseen = Vec::new();
    for root in folders.active_roots() {
        let budget = Limits {
            max_images: remaining,
            ..limits
        };
        let result = match walk(&root, budget, cancel) {
            Ok(walked) => {
                remaining = remaining.saturating_sub(walked.files.len());
                apply_walk(catalog, &root, &walked).map(|(report, doomed)| {
                    unseen.push((checks.len(), doomed));
                    report
                })
            }
            Err(CoreError::Cancelled) => return Err(CoreError::Cancelled),
            Err(error) => Err(error),
        };
        checks.push(FolderCheck { root, result });
    }
    for (at, doomed) in unseen {
        let removed = remove_unseen(catalog, &doomed)?;
        if let Some(Ok(report)) = checks.get_mut(at).map(|c| c.result.as_mut()) {
            report.removed = removed;
        }
    }
    Ok(checks)
}

/// Apply one walk of `root` to the catalog, removing what the walk proves gone.
pub fn reconcile_root(
    catalog: &mut Catalog,
    root: &Path,
    walked: &Walk,
) -> CoreResult<ReconcileReport> {
    let (mut report, doomed) = apply_walk(catalog, root, walked)?;
    report.removed = remove_unseen(catalog, &doomed)?;
    Ok(report)
}

/// Remove rows a walk proved gone, unless they have moved since (their path changed), then
/// collect content and vectors nothing uses.
fn remove_unseen(catalog: &mut Catalog, doomed: &[(i64, Vec<u8>)]) -> CoreResult<u64> {
    let tx = catalog.conn.transaction().map_err(db_error)?;
    let mut removed = 0;
    {
        let mut delete = tx
            .prepare_cached("DELETE FROM file WHERE id = ?1 AND path = ?2")
            .map_err(db_error)?;
        for (id, key) in doomed {
            removed += delete.execute(params![id, key]).map_err(db_error)? as u64;
        }
    }
    collect_garbage(&tx)?;
    tx.commit().map_err(db_error)?;
    Ok(removed)
}

/// Record one walk of `root` in a single transaction: changes, additions and moves. Returns the
/// rows the walk proves gone, for [`remove_unseen`].
fn apply_walk(
    catalog: &mut Catalog,
    root: &Path,
    walked: &Walk,
) -> CoreResult<(ReconcileReport, Unseen)> {
    let prefix = prefix_of(root)?;
    let tx = catalog.conn.transaction().map_err(db_error)?;
    let mut existing = rows_in(&tx, &prefix)?;
    let mut report = ReconcileReport {
        complete: walked.complete(),
        ..ReconcileReport::default()
    };

    let mut new_files = Vec::new();
    for file in &walked.files {
        match existing.remove(&file.key) {
            Some(row) if row.observation == file.observation => report.unchanged += 1,
            Some(row) => {
                update_observation(&tx, row.id, &file.observation, state::PENDING)?;
                report.changed += 1;
            }
            None => new_files.push(file),
        }
    }

    // What is left was not seen: candidates for moves within the folder, then for removal.
    let mut missing_by_inode: HashMap<(u64, u64), Vec<Vec<u8>>> = HashMap::new();
    for (key, row) in &existing {
        missing_by_inode
            .entry((row.observation.dev, row.observation.ino))
            .or_default()
            .push(key.clone());
    }

    for file in new_files {
        let obs = &file.observation;
        let local = missing_by_inode
            .get_mut(&(obs.dev, obs.ino))
            .and_then(|keys| {
                let at = keys
                    .iter()
                    .position(|k| existing[k].observation.same_file(obs))?;
                Some(keys.swap_remove(at))
            });
        let moved_id = match local {
            Some(old_key) => existing.remove(&old_key).map(|row| row.id),
            None => moved_from_elsewhere(&tx, &prefix, obs)?,
        };
        match moved_id {
            Some(id) => {
                tx.execute(
                    "UPDATE file SET path = ?2 WHERE id = ?1",
                    params![id, &file.key],
                )
                .map_err(db_error)?;
                report.moved += 1;
            }
            None => {
                tx.execute(
                    "INSERT INTO file (path, dev, ino, size, mtime_ns, content_id, state)
                     VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6)",
                    params![
                        &file.key,
                        obs.dev as i64,
                        obs.ino as i64,
                        obs.size as i64,
                        obs.mtime_ns,
                        state::PENDING
                    ],
                )
                .map_err(db_error)?;
                report.added += 1;
            }
        }
    }

    let doomed = if walked.truncated {
        Vec::new()
    } else {
        existing
            .into_iter()
            .filter(|(key, _)| {
                !walked
                    .unreadable
                    .iter()
                    .any(|dir| pathkey::is_under(dir, key))
            })
            .map(|(key, row)| (row.id, key))
            .collect()
    };
    record_scan(&tx, root, report.complete)?;
    tx.commit().map_err(db_error)?;
    Ok((report, doomed))
}

fn rows_in(tx: &Transaction<'_>, prefix: &[u8]) -> CoreResult<HashMap<Vec<u8>, Row>> {
    let end = pathkey::subtree_end(prefix);
    let mut stmt = tx
        .prepare(
            "SELECT id, path, dev, ino, size, mtime_ns FROM file WHERE path >= ?1 AND path < ?2",
        )
        .map_err(db_error)?;
    let rows = stmt
        .query_map(params![prefix, end], |r| {
            Ok((
                r.get::<_, Vec<u8>>(1)?,
                Row {
                    id: r.get(0)?,
                    observation: Observation {
                        dev: r.get::<_, i64>(2)? as u64,
                        ino: r.get::<_, i64>(3)? as u64,
                        size: r.get::<_, i64>(4)? as u64,
                        mtime_ns: r.get(5)?,
                    },
                },
            ))
        })
        .map_err(db_error)?;
    rows.collect::<Result<_, _>>().map_err(db_error)
}

/// A row outside this folder for the same unchanged file whose old path is gone: the file moved
/// in from another searchable folder. A hard link (old path still there) is not a move.
fn moved_from_elsewhere(
    tx: &Transaction<'_>,
    prefix: &[u8],
    obs: &Observation,
) -> CoreResult<Option<i64>> {
    if obs.dev == 0 {
        return Ok(None);
    }
    let mut stmt = tx
        .prepare_cached("SELECT id, path, size, mtime_ns FROM file WHERE dev = ?1 AND ino = ?2")
        .map_err(db_error)?;
    let candidates: Vec<(i64, Vec<u8>, i64, i64)> = stmt
        .query_map(params![obs.dev as i64, obs.ino as i64], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)?;
    Ok(candidates
        .into_iter()
        .find(|(_, path, size, mtime)| {
            *size as u64 == obs.size
                && *mtime == obs.mtime_ns
                && !pathkey::is_under(prefix, path)
                && is_gone(&pathkey::path(path))
        })
        .map(|(id, ..)| id))
}

/// Only a definite "not found" counts: a permission error proves nothing.
fn is_gone(path: &Path) -> bool {
    matches!(std::fs::symlink_metadata(path), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
}

fn record_scan(tx: &Transaction<'_>, root: &Path, complete: bool) -> CoreResult<()> {
    let now = now_ms();
    tx.execute(
        "INSERT INTO root (path, last_scan_ms, last_complete_scan_ms) VALUES (?1, ?2, ?3)
         ON CONFLICT(path) DO UPDATE SET last_scan_ms = excluded.last_scan_ms,
             last_complete_scan_ms = COALESCE(excluded.last_complete_scan_ms,
                                              root.last_complete_scan_ms)",
        params![pathkey::key(root), now, complete.then_some(now)],
    )
    .map_err(db_error)?;
    Ok(())
}

/// Forget files and folder bookkeeping that no listed folder covers: a leftover catalog row must
/// never keep a removed folder searchable.
pub fn prune_unlisted(catalog: &mut Catalog, listed: &[PathBuf]) -> CoreResult<u64> {
    let prefixes: Vec<Vec<u8>> = listed.iter().filter_map(|p| prefix_of(p).ok()).collect();
    let covered = |key: &[u8]| prefixes.iter().any(|p| pathkey::is_under(p, key));
    let tx = catalog.conn.transaction().map_err(db_error)?;
    let rows: Vec<(i64, Vec<u8>)> = {
        let mut stmt = tx.prepare("SELECT id, path FROM file").map_err(db_error)?;
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(db_error)?
            .collect::<Result<_, _>>()
            .map_err(db_error)?
    };
    let mut removed = 0;
    {
        let mut delete = tx
            .prepare_cached("DELETE FROM file WHERE id = ?1")
            .map_err(db_error)?;
        for (id, _) in rows.iter().filter(|(_, key)| !covered(key)) {
            removed += delete.execute(params![id]).map_err(db_error)? as u64;
        }
        let roots: Vec<Vec<u8>> = {
            let mut stmt = tx.prepare("SELECT path FROM root").map_err(db_error)?;
            stmt.query_map([], |r| r.get(0))
                .map_err(db_error)?
                .collect::<Result<_, _>>()
                .map_err(db_error)?
        };
        let listed_keys: Vec<Vec<u8>> = listed.iter().filter_map(|p| pathkey::key(p)).collect();
        for root in roots.iter().filter(|r| !listed_keys.contains(r)) {
            tx.execute("DELETE FROM root WHERE path = ?1", params![root])
                .map_err(db_error)?;
        }
    }
    if removed > 0 {
        collect_garbage(&tx)?;
    }
    tx.commit().map_err(db_error)?;
    Ok(removed)
}

/// Bring the rows of specific files up to date right away, after Kova itself saved, trashed or
/// restored them: a gone file's row is removed, a changed file's row goes back to pending (so its
/// old vector leaves search at once). New files are left to the next check, which walks their
/// folder with the normal skip rules. Returns how many rows changed.
pub fn refresh_paths(catalog: &mut Catalog, paths: &[PathBuf]) -> CoreResult<u64> {
    let tx = catalog.conn.transaction().map_err(db_error)?;
    let mut changed = 0;
    for path in paths {
        let Some(key) = pathkey::key(path) else {
            continue;
        };
        let row: Option<(i64, Observation)> = tx
            .query_row(
                "SELECT id, dev, ino, size, mtime_ns FROM file WHERE path = ?1",
                params![key],
                |r| {
                    Ok((
                        r.get(0)?,
                        Observation {
                            dev: r.get::<_, i64>(1)? as u64,
                            ino: r.get::<_, i64>(2)? as u64,
                            size: r.get::<_, i64>(3)? as u64,
                            mtime_ns: r.get(4)?,
                        },
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        let Some((id, known)) = row else {
            continue;
        };
        match std::fs::symlink_metadata(path) {
            Ok(meta) if meta.is_file() => {
                let now = Observation::of(&meta);
                if now != known {
                    update_observation(&tx, id, &now, state::PENDING)?;
                    changed += 1;
                }
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {}
            // Gone, or no longer a regular file.
            _ => {
                tx.execute("DELETE FROM file WHERE id = ?1", params![id])
                    .map_err(db_error)?;
                changed += 1;
            }
        }
    }
    if changed > 0 {
        collect_garbage(&tx)?;
    }
    tx.commit().map_err(db_error)?;
    Ok(changed)
}

impl Catalog {
    /// When `root` was last fully checked (milliseconds since the epoch).
    pub fn last_complete_check(&self, root: &Path) -> CoreResult<Option<i64>> {
        Ok(self
            .conn
            .query_row(
                "SELECT last_complete_scan_ms FROM root WHERE path = ?1",
                params![pathkey::key(root)],
                |r| r.get::<_, Option<i64>>(0),
            )
            .optional()
            .map_err(db_error)?
            .flatten())
    }
}
