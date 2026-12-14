//! A session's shared state, its creation and its lifecycle: scanning, cancel, sort.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use gallery_core::meta::MetadataCache;
use gallery_core::watcher::TreeWatcher;
use gallery_core::{CoreError, TreeListing, TreeOptions, TreeSort, scan_tree, sort_tree};
use tauri::ipc::Channel;

use crate::dto::{ApiError, TreeMessageDto};

use super::DateProgress;
use super::order::{by_date, sort_with_order};

pub(super) struct SortState {
    pub(super) wanted: TreeSort,
    /// The order the frontend holds; `None` until the listing has been sent.
    pub(super) applied: Option<TreeSort>,
}

/// A handle to a session. Clones share everything, so the scan thread and commands see the
/// same listing. The listing lock is held while sending, which keeps messages in order.
#[derive(Clone)]
pub struct TreeSession {
    pub id: u64,
    pub root: PathBuf,
    pub(super) listing: Arc<Mutex<TreeListing>>,
    pub(super) sort: Arc<Mutex<SortState>>,
    pub(super) cancel: Arc<AtomicBool>,
    channel: Channel<TreeMessageDto>,
    pub(super) generation: Arc<AtomicU32>,
    pub(super) watcher: Arc<Mutex<Option<TreeWatcher>>>,
    pub(super) cache: Option<Arc<MetadataCache>>,
    include_hidden: bool,
    pub(super) date_progress: DateProgress,
    /// True while a thread is reading missing dates. Only changed under the listing lock.
    pub(super) reading_dates: Arc<AtomicBool>,
}

impl TreeSession {
    /// `root` must already be canonical.
    pub fn new(id: u64, root: PathBuf, sort: TreeSort, channel: Channel<TreeMessageDto>) -> Self {
        let listing = TreeListing {
            root: root.clone(),
            dirs: Vec::new(),
            images: Vec::new(),
            truncated: false,
            skipped_dirs: 0,
        };
        Self {
            id,
            root,
            listing: Arc::new(Mutex::new(listing)),
            sort: Arc::new(Mutex::new(SortState {
                wanted: sort,
                applied: None,
            })),
            cancel: Arc::new(AtomicBool::new(false)),
            channel,
            generation: Arc::new(AtomicU32::new(1)),
            watcher: Arc::new(Mutex::new(None)),
            cache: None,
            include_hidden: false,
            date_progress: Arc::new(|_, _| {}),
            reading_dates: Arc::new(AtomicBool::new(false)),
        }
    }

    /// Include dot-prefixed files and folders in the tree, as the frontend asked.
    pub fn with_hidden(mut self, include_hidden: bool) -> Self {
        self.include_hidden = include_hidden;
        self
    }

    /// The scan and live-update rules this session uses.
    pub(super) fn options(&self) -> TreeOptions {
        TreeOptions {
            include_hidden: self.include_hidden,
            ..TreeOptions::default()
        }
    }

    /// Where photo dates are cached, and where to report reading the missing ones.
    pub fn with_details(
        mut self,
        cache: Option<Arc<MetadataCache>>,
        progress: DateProgress,
    ) -> Self {
        self.cache = cache;
        self.date_progress = progress;
        self
    }
    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::Relaxed);
        self.stop_watching();
    }

    pub(super) fn stop_watching(&self) {
        let old = self.watcher.lock().ok().and_then(|mut slot| slot.take());
        drop(old);
    }

    pub(super) fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    /// Send unless the session was closed. A send failure means the page is gone.
    pub(super) fn send(&self, message: TreeMessageDto) {
        if self.cancelled() {
            return;
        }
        if self.channel.send(message).is_err() {
            self.cancel();
        }
    }

    pub(super) fn fail(&self, error: ApiError) {
        self.send(TreeMessageDto::Error {
            session: self.id,
            error,
        });
    }
    /// Scan on a background thread and return at once.
    pub fn start(&self) {
        let session = self.clone();
        let spawned = thread::Builder::new()
            .name("tree-scan".into())
            .spawn(move || session.run());
        if let Err(error) = spawned {
            self.fail(ApiError::from(CoreError::from(error)));
        }
    }

    pub(super) fn run(&self) {
        let progress = |progress: gallery_core::TreeProgress| {
            self.send(TreeMessageDto::Progress {
                session: self.id,
                dirs: progress.dirs,
                images: progress.images,
            });
        };
        let mut scanned = match scan_tree(&self.root, &self.options(), &self.cancel, &progress) {
            Ok(listing) => listing,
            Err(CoreError::Cancelled) => return,
            Err(error) => return self.fail(ApiError::from(error)),
        };
        self.fill_cached_dates(&mut scanned);
        let Some(wanted) = self.sort.lock().ok().map(|sort| sort.wanted) else {
            return;
        };
        sort_tree(&mut scanned, wanted);

        {
            let Ok(mut listing) = self.listing.lock() else {
                return;
            };
            *listing = scanned;
            self.send_listing(&listing);
            if let Ok(mut sort) = self.sort.lock() {
                sort.applied = Some(wanted);
            }
        }
        // The sort may have changed while this thread was sorting.
        self.resort();
        self.request_dates();
        self.watch();
    }
    /// Change the order. Before the listing is sent, the scan thread picks the new order up.
    /// Blocks while sorting: call off the main thread.
    pub fn set_sort(&self, wanted: TreeSort) {
        if let Ok(mut sort) = self.sort.lock() {
            sort.wanted = wanted;
        }
        self.resort();
        self.request_dates();
    }

    fn resort(&self) {
        let Ok(mut listing) = self.listing.lock() else {
            return;
        };
        let wanted = match self.sort.lock() {
            Ok(sort) if sort.applied.is_some_and(|applied| applied != sort.wanted) => sort.wanted,
            _ => return,
        };
        if self.cancelled() {
            return;
        }
        if by_date(wanted) {
            // Other views may have cached more dates since the scan. The old order is still
            // the one the frontend holds, so these only affect the new one.
            self.fill_cached_dates(&mut listing);
        }
        let order = sort_with_order(&mut listing, wanted);
        self.send_reorder(order);
        if let Ok(mut sort) = self.sort.lock() {
            sort.applied = Some(wanted);
        }
    }
}
