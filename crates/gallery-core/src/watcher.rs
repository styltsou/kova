use std::path::Path;
use std::time::Duration;

use notify_debouncer_full::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{DebounceEventResult, Debouncer, RecommendedCache, new_debouncer};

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
}
