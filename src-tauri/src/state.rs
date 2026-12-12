use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use gallery_core::color::ColorSearch;
use gallery_core::{
    FolderWatcher, MediaService, MetadataCache, RecoveryLedger, SortOptions, ThumbnailService,
    scan_folder_with,
};
use tauri::AppHandle;

use crate::dto::{ApiError, FolderListingDto, LaunchTargetDto};
use crate::events;
use crate::tree_session::TreeSessions;
use crate::video_server::VideoServer;

/// Shared application state. All filesystem and image work lives in `gallery-core`.
pub struct AppState {
    pub thumbs: Arc<ThumbnailService>,
    pub media: Arc<MediaService>,
    /// Issues and validates the tokens that undo a trash or a replace.
    pub ledger: Arc<RecoveryLedger>,
    pub metadata: Option<Arc<MetadataCache>>,
    /// Color search over cached palettes; absent when the metadata cache could not be opened.
    pub color_search: Option<Arc<ColorSearch>>,
    /// The "All photos" session, if one is open.
    pub tree: TreeSessions,
    /// The private loopback server that streams video; started on first use.
    pub video: VideoServer,
    active_sort: Arc<Mutex<SortOptions>>,
    /// Whether the active folder listing includes dot-prefixed entries.
    active_include_hidden: Arc<AtomicBool>,
    active_path: Arc<Mutex<Option<PathBuf>>>,
    watcher: Mutex<Option<FolderWatcher>>,
    /// The file or folder Kova was started with, handed to the frontend once.
    launch: Mutex<Option<LaunchTargetDto>>,
}

impl AppState {
    pub fn new(progress: Option<Arc<dyn Fn(usize) + Send + Sync>>) -> Self {
        let metadata = MetadataCache::open_default().ok().map(Arc::new);
        let thumbs = Arc::new(ThumbnailService::with_progress(
            Default::default(),
            progress,
        ));
        // Every photo whose thumbnail is served gets its color palette cached, in the background.
        if let Some(metadata) = &metadata {
            thumbs.store_palettes_in(Arc::clone(metadata));
        }
        let color_search = metadata
            .as_ref()
            .map(|metadata| Arc::new(ColorSearch::new(Arc::clone(metadata), Arc::clone(&thumbs))));

        Self {
            thumbs,
            media: Arc::new(MediaService::new()),
            ledger: Arc::new(RecoveryLedger::new()),
            metadata,
            color_search,
            tree: TreeSessions::default(),
            video: VideoServer::new(),
            active_sort: Arc::new(Mutex::new(SortOptions::default())),
            active_include_hidden: Arc::new(AtomicBool::new(false)),
            active_path: Arc::new(Mutex::new(None)),
            watcher: Mutex::new(None),
            launch: Mutex::new(
                gallery_core::launch_target_from_args(std::env::args(), None)
                    .and_then(LaunchTargetDto::from_core),
            ),
        }
    }

    /// The startup target, once: a reload of the page does not re-open it.
    pub fn take_launch_target(&self) -> Option<LaunchTargetDto> {
        self.launch.lock().ok()?.take()
    }

    pub fn set_sort(&self, sort: SortOptions) {
        if let Ok(mut active) = self.active_sort.lock() {
            *active = sort;
        }
    }

    /// Remember whether the active folder listing includes hidden entries, for the watcher.
    pub fn set_include_hidden(&self, include_hidden: bool) {
        self.active_include_hidden
            .store(include_hidden, Ordering::Relaxed);
    }

    /// Drop the folder watcher, if any.
    pub fn unwatch(&self) {
        if let Ok(mut active) = self.active_path.lock() {
            *active = None;
        }
        if let Ok(mut slot) = self.watcher.lock() {
            *slot = None;
        }
    }

    /// Watch the new active folder, replacing any previous watcher.
    ///
    /// A watcher failure is not fatal: the initial listing still works and the frontend
    /// simply will not receive live updates.
    pub fn watch(&self, app: AppHandle, path: PathBuf) {
        if let Ok(mut active) = self.active_path.lock() {
            *active = Some(path.clone());
        }

        let active_path = Arc::clone(&self.active_path);
        let active_sort = Arc::clone(&self.active_sort);
        let active_include_hidden = Arc::clone(&self.active_include_hidden);
        let watched_path = path.clone();

        let watcher = FolderWatcher::new(&path, move || {
            let is_current = active_path
                .lock()
                .map(|active| active.as_deref() == Some(watched_path.as_path()))
                .unwrap_or(false);
            if !is_current {
                return;
            }

            let sort = active_sort.lock().map(|sort| *sort).unwrap_or_default();
            let include_hidden = active_include_hidden.load(Ordering::Relaxed);

            let result = scan_folder_with(&watched_path, sort, include_hidden)
                .map_err(ApiError::from)
                .and_then(|listing| FolderListingDto::from_core(listing).map_err(ApiError::from));
            match result {
                Ok(listing) => events::folder_changed(&app, listing),
                Err(error) => {
                    events::folder_error(&app, watched_path.to_string_lossy().into_owned(), error)
                }
            }
        });

        let Ok(watcher) = watcher else {
            return;
        };

        if let Ok(mut slot) = self.watcher.lock() {
            *slot = Some(watcher);
        }
    }
}
