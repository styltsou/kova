use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use notify_debouncer_full::notify::{
    self, ErrorKind, EventKindMask, RecommendedWatcher, RecursiveMode,
};
use notify_debouncer_full::{
    Config, DebounceEventResult, Debouncer, RecommendedCache, new_debouncer, new_debouncer_opt,
};

use crate::error::{CoreError, CoreResult};

/// A single non-recursive watcher for the active folder. Dropping it stops watching.
pub struct FolderWatcher {
    _debouncer: Debouncer<RecommendedWatcher, RecommendedCache>,
}

impl FolderWatcher {
    /// Watch `path`, calling `on_change` at most once per debounce window.
    ///
    /// The callback runs on a watcher thread. It must not block; the Tauri layer hands work
    /// back to its own event loop.
    pub fn new<F>(path: &Path, on_change: F) -> CoreResult<Self>
    where
        F: Fn() + Send + 'static,
    {
        let mut debouncer = new_debouncer(
            Duration::from_millis(250),
            None,
            move |result: DebounceEventResult| {
                if result.is_ok() {
                    on_change();
                }
            },
        )
        .map_err(|error| CoreError::Internal(format!("folder watcher: {error}")))?;

        debouncer
            .watch(path, RecursiveMode::NonRecursive)
            .map_err(|error| CoreError::Internal(format!("folder watcher: {error}")))?;

        Ok(Self {
            _debouncer: debouncer,
        })
    }
}

/// Why a [`TreeWatcher`] could not start.
#[derive(Debug)]
pub enum TreeWatchError {
    /// The system's watch limit was reached.
    WatchLimit,
    Other(CoreError),
}

impl From<notify::Error> for TreeWatchError {
    fn from(error: notify::Error) -> Self {
        if matches!(error.kind, ErrorKind::MaxFilesWatch) {
            Self::WatchLimit
        } else {
            Self::Other(CoreError::Internal(format!("tree watcher: {error}")))
        }
    }
}

/// A recursive watcher for the tree under one root. Dropping it stops watching.
pub struct TreeWatcher {
    _debouncer: Debouncer<RecommendedWatcher, RecommendedCache>,
    limit_reached: Arc<AtomicBool>,
}

impl TreeWatcher {
    /// Watch everything under `root` without following symlinks, calling `on_change` with the
    /// changed paths at most once per debounce window. `root` itself among them means events
    /// were lost. The callback runs on a watcher thread and must not block.
    pub fn new<F>(root: &Path, on_change: F) -> Result<Self, TreeWatchError>
    where
        F: Fn(Vec<PathBuf>) + Send + 'static,
    {
        let limit_reached = Arc::new(AtomicBool::new(false));
        let limit = Arc::clone(&limit_reached);
        let watched = root.to_path_buf();
        // Access events are left out: re-reading a folder must not report it as changed.
        let backend = notify::Config::default()
            .with_follow_symlinks(false)
            .with_event_kinds(EventKindMask::CORE);
        let mut debouncer = new_debouncer_opt::<_, RecommendedWatcher, _>(
            Config::default()
                .with_timeout(Duration::from_millis(250))
                .with_notify_config(backend),
            move |result: DebounceEventResult| match result {
                Ok(events) => {
                    let mut paths = Vec::new();
                    for event in events {
                        if event.need_rescan() {
                            paths.push(watched.clone());
                        }
                        paths.extend(event.event.paths);
                    }
                    on_change(paths);
                }
                Err(errors) => {
                    if errors
                        .iter()
                        .any(|error| matches!(error.kind, ErrorKind::MaxFilesWatch))
                    {
                        limit.store(true, Ordering::Relaxed);
                        on_change(Vec::new());
                    }
                }
            },
            RecommendedCache::new(),
        )?;
        debouncer.watch(root, RecursiveMode::Recursive)?;
        Ok(Self {
            _debouncer: debouncer,
            limit_reached,
        })
    }

    /// Set when a folder added later could not be watched; `on_change` is then called.
    pub fn limit_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.limit_reached)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Instant;

    #[test]
    fn debounces_and_reports_folder_changes() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (sender, receiver) = mpsc::channel();
        let _watcher = FolderWatcher::new(temp.path(), move || {
            let _ = sender.send(());
        })
        .expect("watcher");

        std::fs::write(temp.path().join("new-file.jpg"), b"x").expect("write");

        let deadline = Instant::now() + Duration::from_secs(5);
        let mut changes = 0;
        while Instant::now() < deadline {
            if receiver.recv_timeout(Duration::from_millis(250)).is_ok() {
                changes += 1;
                if changes >= 1 {
                    break;
                }
            }
        }

        assert!(changes >= 1, "expected at least one debounced change");
    }

    #[test]
    fn tree_watcher_reports_deep_paths() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path().canonicalize().expect("canonical");
        std::fs::create_dir_all(root.join("a/b")).expect("dirs");
        let (sender, receiver) = mpsc::channel();
        let _watcher = TreeWatcher::new(&root, move |paths| {
            let _ = sender.send(paths);
        })
        .expect("watcher");

        let file = root.join("a/b/new.jpg");
        std::fs::write(&file, b"x").expect("write");

        let deadline = Instant::now() + Duration::from_secs(5);
        let mut seen = false;
        while !seen && Instant::now() < deadline {
            if let Ok(paths) = receiver.recv_timeout(Duration::from_millis(250)) {
                seen = paths.contains(&file);
            }
        }
        assert!(seen, "expected the deep path");
    }
}
