//! Loading metadata for many files: sequentially, in parallel, through the cache.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use crate::error::CoreResult;
use crate::model::ImageMeta;

use super::cache::{MetadataCache, modified_at_ms};
use super::read::read_meta;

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
