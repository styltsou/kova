//! The walk itself: a shared stack of directories read by worker threads.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering as AtomicOrdering};
use std::sync::{Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant, UNIX_EPOCH};

use crate::error::{CoreError, CoreResult};
use crate::model::MediaKind;
use crate::scan::canonicalize_directory;

use super::types::{TreeImage, TreeListing, TreeOptions, TreeProgress};

const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
pub(crate) const NOMEDIA: &str = ".nomedia";
struct State {
    /// Directories waiting to be read: (dir id, absolute path).
    stack: Vec<(u32, PathBuf)>,
    /// Workers currently reading a directory.
    active: usize,
    dirs: Vec<String>,
    done: bool,
}

struct Shared<'a> {
    options: &'a TreeOptions,
    cancel: &'a AtomicBool,
    progress: &'a (dyn Fn(TreeProgress) + Sync),
    state: Mutex<State>,
    wake: Condvar,
    images: AtomicUsize,
    truncated: AtomicBool,
    skipped: AtomicUsize,
    last_progress: Mutex<Instant>,
}

impl Shared<'_> {
    fn finish(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.done = true;
        }
        self.wake.notify_all();
    }

    fn report_progress(&self) {
        let Ok(mut last) = self.last_progress.try_lock() else {
            return;
        };
        if last.elapsed() < PROGRESS_INTERVAL {
            return;
        }
        *last = Instant::now();
        drop(last);
        let dirs = self.state.lock().map(|s| s.dirs.len()).unwrap_or(0);
        (self.progress)(TreeProgress {
            dirs,
            images: self.images.load(AtomicOrdering::Relaxed),
        });
    }
}

/// Walk `root` with `options.threads` threads. Order of `images` is unspecified.
/// Returns `Err(CoreError::Cancelled)` when `cancel` is set. Calls `progress` at most every
/// 100 ms.
pub fn scan_tree(
    root: &Path,
    options: &TreeOptions,
    cancel: &AtomicBool,
    progress: &(dyn Fn(TreeProgress) + Sync),
) -> CoreResult<TreeListing> {
    let canonical = canonicalize_directory(root)?;
    if cancel.load(AtomicOrdering::Relaxed) {
        return Err(CoreError::Cancelled);
    }

    let shared = Shared {
        options,
        cancel,
        progress,
        state: Mutex::new(State {
            stack: vec![(0, canonical.clone())],
            active: 0,
            dirs: vec![String::new()],
            done: false,
        }),
        wake: Condvar::new(),
        images: AtomicUsize::new(0),
        truncated: AtomicBool::new(false),
        skipped: AtomicUsize::new(0),
        last_progress: Mutex::new(Instant::now()),
    };

    let threads = options.threads.max(1);
    let mut images: Vec<TreeImage> = Vec::new();
    let mut panicked = false;
    thread::scope(|scope| {
        let handles: Vec<_> = (0..threads)
            .map(|_| scope.spawn(|| worker(&shared)))
            .collect();
        for handle in handles {
            match handle.join() {
                Ok(mut part) => {
                    if images.is_empty() {
                        images = part;
                    } else {
                        images.append(&mut part);
                    }
                }
                Err(_) => panicked = true,
            }
        }
    });

    if panicked {
        return Err(CoreError::Internal("tree scan worker panicked".into()));
    }
    if cancel.load(AtomicOrdering::Relaxed) {
        return Err(CoreError::Cancelled);
    }

    let state = shared
        .state
        .into_inner()
        .map_err(|_| CoreError::Internal("tree scan state poisoned".into()))?;
    Ok(TreeListing {
        root: canonical,
        dirs: state.dirs,
        images,
        truncated: shared.truncated.load(AtomicOrdering::Relaxed),
        skipped_dirs: shared.skipped.load(AtomicOrdering::Relaxed) as u32,
    })
}

fn worker(shared: &Shared<'_>) -> Vec<TreeImage> {
    let mut found = Vec::new();
    loop {
        let (id, path) = {
            let Ok(mut state) = shared.state.lock() else {
                return found;
            };
            loop {
                if state.done {
                    return found;
                }
                if shared.cancel.load(AtomicOrdering::Relaxed) {
                    drop(state);
                    shared.finish();
                    return found;
                }
                if let Some(item) = state.stack.pop() {
                    state.active += 1;
                    break item;
                }
                if state.active == 0 {
                    state.done = true;
                    shared.wake.notify_all();
                    return found;
                }
                // Wake periodically so a cancel is noticed even while others are busy.
                state = match shared.wake.wait_timeout(state, PROGRESS_INTERVAL) {
                    Ok((state, _)) => state,
                    Err(_) => return found,
                };
            }
        };

        let (images, subdirs) =
            read_one_dir(&shared.skipped, &path, id, shared.options.include_hidden);

        let mut stop = false;
        let reserved = reserve_images(shared, images.len());
        if reserved < images.len() {
            stop = true;
        }
        found.extend(images.into_iter().take(reserved));

        if let Ok(mut state) = shared.state.lock() {
            if !stop {
                let parent_rel = state.dirs[id as usize].clone();
                for (name, child_path) in subdirs {
                    if state.dirs.len() >= shared.options.max_dirs {
                        shared.truncated.store(true, AtomicOrdering::Relaxed);
                        break;
                    }
                    let rel = if parent_rel.is_empty() {
                        name
                    } else {
                        format!("{parent_rel}/{name}")
                    };
                    let child_id = state.dirs.len() as u32;
                    state.dirs.push(rel);
                    state.stack.push((child_id, child_path));
                }
            }
            state.active -= 1;
            if stop {
                state.done = true;
            }
        }
        shared.wake.notify_all();
        shared.report_progress();
    }
}

/// Reserve room for `wanted` images under `max_images`; returns how many may be kept.
fn reserve_images(shared: &Shared<'_>, wanted: usize) -> usize {
    if wanted == 0 {
        return 0;
    }
    let previous = shared.images.fetch_add(wanted, AtomicOrdering::Relaxed);
    let max = shared.options.max_images;
    if previous + wanted > max {
        shared.truncated.store(true, AtomicOrdering::Relaxed);
        shared.images.store(max, AtomicOrdering::Relaxed);
        return max.saturating_sub(previous);
    }
    wanted
}

type SubDirs = Vec<(String, PathBuf)>;

/// A directory name no walk visits: `node_modules`, `__pycache__`, and (unless hidden entries
/// are shown) any dot-prefixed name.
pub(crate) fn skipped_dir_name(name: &str, include_hidden: bool) -> bool {
    (!include_hidden && name.starts_with('.')) || name == "node_modules" || name == "__pycache__"
}

/// Read one directory: the supported images it holds and the subdirectories worth visiting.
/// A folder holding `.nomedia` yields nothing, and its subtree is not visited, whether or not
/// hidden entries are shown.
pub(super) fn read_one_dir(
    skipped: &AtomicUsize,
    path: &Path,
    id: u32,
    include_hidden: bool,
) -> (Vec<TreeImage>, SubDirs) {
    let is_root = id == 0;
    let Ok(entries) = fs::read_dir(path) else {
        if !is_root {
            skipped.fetch_add(1, AtomicOrdering::Relaxed);
        }
        return (Vec::new(), Vec::new());
    };

    let mut images = Vec::new();
    let mut subdirs = Vec::new();
    for entry in entries {
        let Ok(entry) = entry else {
            continue;
        };
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            if file_type.is_dir() || file_type.is_file() {
                skipped.fetch_add(1, AtomicOrdering::Relaxed);
            }
            continue;
        };
        if name.starts_with('.') {
            if !is_root && file_type.is_file() && name == NOMEDIA {
                return (Vec::new(), Vec::new());
            }
            if !include_hidden {
                continue;
            }
        }

        if file_type.is_dir() {
            if !skipped_dir_name(name, include_hidden) {
                subdirs.push((name.to_owned(), entry.path()));
            }
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let Some(kind) = Path::new(name)
            .extension()
            .and_then(|extension| extension.to_str())
            .and_then(MediaKind::from_extension)
        else {
            continue;
        };
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let modified_at_ms = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0);
        images.push(TreeImage {
            dir: id,
            name: name.to_owned(),
            size: metadata.len(),
            modified_at_ms,
            kind,
            date_taken_ms: None,
        });
    }
    (images, subdirs)
}
