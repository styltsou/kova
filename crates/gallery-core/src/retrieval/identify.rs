//! Hash pending files and link them to content, read-only and safely.
//!
//! A scan saw each file once; by the time it is read the path may have been swapped for a symlink,
//! a parent folder may have become a link to somewhere else, or the photo may be mid-write. Before
//! hashing, the file must still be a regular file, not reached through any link, with the inode
//! the scan recorded, under its searchable folder. After hashing, its size and time must be
//! unchanged, or the hash is thrown away. Photos are opened read-only and never written.

use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use super::catalog::{Catalog, Identified, Observation, WorkItem};
use super::pathkey;
use crate::error::{CoreError, CoreResult};

const CHUNK: usize = 64 * 1024;
const BATCH: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HashOutcome {
    Hashed {
        hash: [u8; 32],
        observation: Observation,
    },
    /// The file is not what the scan saw (other inode, size or time). Nothing was hashed, or the
    /// hash was discarded because the file changed while it was read.
    Changed { observation: Observation },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct IdentifyReport {
    /// Linked to content that still needs a vector.
    pub identified: u64,
    /// Linked to content that already had a vector: no model work.
    pub reused: u64,
    /// Changed on disk while waiting; requeued with the new signature.
    pub changed: u64,
    /// Unreadable or unsafe to read; retried when a scan sees them change.
    pub failed: u64,
    /// Left alone because a newer scan replaced the row, or no enabled folder covers it now.
    pub skipped: u64,
}

/// Hash every pending file once. `roots` are the active searchable folders (canonical);
/// `profile` is the model profile that reuse is reported against. `before_each` runs before every
/// file: a background pass uses it to yield to the foreground and renew its lease.
pub fn identify_pending(
    catalog: &mut Catalog,
    roots: &[PathBuf],
    profile: Option<i64>,
    cancel: &AtomicBool,
    before_each: &mut dyn FnMut(&mut Catalog) -> CoreResult<()>,
) -> CoreResult<IdentifyReport> {
    let mut report = IdentifyReport::default();
    let mut after = 0;
    loop {
        let batch = catalog.pending(after, BATCH)?;
        let Some(last) = batch.last() else {
            return Ok(report);
        };
        after = last.file_id;
        for item in batch {
            if cancel.load(Ordering::Relaxed) {
                return Err(CoreError::Cancelled);
            }
            before_each(catalog)?;
            let Some(root) = covering_root(roots, &item.path) else {
                report.skipped += 1;
                continue;
            };
            match hash_file(root, &item, cancel) {
                Ok(HashOutcome::Hashed { hash, observation }) => {
                    match catalog.identify(&item, &hash, &observation, profile)? {
                        Identified::Reused { .. } => report.reused += 1,
                        Identified::NeedsEmbedding { .. } => report.identified += 1,
                        Identified::Changed => report.changed += 1,
                        Identified::Superseded => report.skipped += 1,
                    }
                }
                Ok(HashOutcome::Changed { observation }) => {
                    if catalog.record_change(&item, &observation)? {
                        report.changed += 1;
                    } else {
                        report.skipped += 1;
                    }
                }
                Err(CoreError::Cancelled) => return Err(CoreError::Cancelled),
                Err(_) => {
                    catalog.mark_failed(&item)?;
                    report.failed += 1;
                }
            }
        }
    }
}

/// The content hash the catalog uses (BLAKE3).
pub fn content_hash(bytes: &[u8]) -> [u8; 32] {
    *blake3::hash(bytes).as_bytes()
}

fn covering_root<'a>(roots: &'a [PathBuf], path: &Path) -> Option<&'a Path> {
    let key = pathkey::key(path)?;
    roots
        .iter()
        .find(|root| {
            pathkey::key(root).is_some_and(|r| pathkey::is_under(&pathkey::dir_prefix(&r), &key))
        })
        .map(PathBuf::as_path)
}

/// Hash the file a work item names, if it is still the file the scan saw. `root` is the canonical
/// searchable folder the file must lie in.
pub fn hash_file(root: &Path, item: &WorkItem, cancel: &AtomicBool) -> CoreResult<HashOutcome> {
    let unsafe_path =
        || CoreError::InvalidPath("file is no longer inside its searchable folder".into());
    let root_key = pathkey::key(root).ok_or_else(unsafe_path)?;
    let key = pathkey::key(&item.path).ok_or_else(unsafe_path)?;
    if !pathkey::is_under(&pathkey::dir_prefix(&root_key), &key) {
        return Err(unsafe_path());
    }

    let link = std::fs::symlink_metadata(&item.path)?;
    if !link.file_type().is_file() {
        return Err(CoreError::UnsupportedFormat("not a regular file".into()));
    }
    let mut file = open_read_only(&item.path)?;
    let before = file.metadata()?;
    if !before.is_file() {
        return Err(CoreError::UnsupportedFormat("not a regular file".into()));
    }
    if !opened_path_is(&file, &item.path)? {
        return Err(unsafe_path());
    }
    let before = Observation::of(&before);
    if before != item.observation {
        return Ok(HashOutcome::Changed {
            observation: before,
        });
    }

    let mut hasher = blake3::Hasher::new();
    let mut buffer = vec![0; CHUNK];
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(CoreError::Cancelled);
        }
        let read = match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e.into()),
        };
        hasher.update(&buffer[..read]);
    }
    let after = Observation::of(&file.metadata()?);
    if after != before {
        return Ok(HashOutcome::Changed { observation: after });
    }
    Ok(HashOutcome::Hashed {
        hash: *hasher.finalize().as_bytes(),
        observation: after,
    })
}

/// Open without following a final symlink and without blocking on a FIFO swapped in since the
/// check. The inode comparison after opening is the guarantee on every platform; these flags
/// only close the window on Linux.
pub(crate) fn open_read_only(path: &Path) -> std::io::Result<File> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_NOCTTY);
    }
    options.open(path)
}

/// True when the open file is reached by exactly `expected`: no folder on the way became a link.
#[cfg(target_os = "linux")]
pub(crate) fn opened_path_is(file: &File, expected: &Path) -> std::io::Result<bool> {
    use std::os::fd::AsRawFd;
    let real = std::fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd()))?;
    Ok(real == expected)
}

/// Porting gap: without /proc, resolve the path again and compare. A swap between this check and
/// the open is still caught by the inode comparison.
#[cfg(not(target_os = "linux"))]
pub(crate) fn opened_path_is(_file: &File, expected: &Path) -> std::io::Result<bool> {
    Ok(std::fs::canonicalize(expected)? == expected)
}
