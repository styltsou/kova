//! The one "All photos" tree session: scan on a background thread, stream the listing over a
//! Tauri channel, re-sort on request, keep it live. Scanning, ordering and watching live in
//! `gallery-core`.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;

use gallery_core::meta::{MetadataCache, load_metadata_parallel, modified_at_ms};
use gallery_core::tree::{TreeDelta, apply_changes};
use gallery_core::watcher::{TreeWatchError, TreeWatcher};
use gallery_core::{
    CoreError, SortKey, TreeListing, TreeOptions, TreeSort, scan_tree, sort_tree, tree_image_path,
};
use tauri::ipc::Channel;

use crate::dto::{ApiError, TreeInsertDto, TreeLiveOffReasonDto, TreeMessageDto, tree_row};

const CHUNK_ROWS: usize = 5_000;
/// A larger delta is sent as a whole new listing.
const MAX_DELTA_ROWS: usize = 5_000;
const MAX_WATCHED_DIRS: usize = 10_000;
/// Reading photo dates stays out of the way of thumbnails.
const DATE_THREADS: usize = 2;
/// Up to this many new or changed photos get their dates read as part of a live update.
const MAX_INLINE_DATES: usize = 64;

/// Called with completed and total while missing photo dates are read.
pub type DateProgress = Arc<dyn Fn(usize, usize) + Send + Sync>;

/// A photo whose date has to be read from the file, as it was when that was decided.
type Undated = (PathBuf, u64, u64);

struct SortState {
    wanted: TreeSort,
    /// The order the frontend holds; `None` until the listing has been sent.
    applied: Option<TreeSort>,
}

/// A handle to a session. Clones share everything, so the scan thread and commands see the
/// same listing. The listing lock is held while sending, which keeps messages in order.
#[derive(Clone)]
pub struct TreeSession {
    pub id: u64,
    pub root: PathBuf,
    listing: Arc<Mutex<TreeListing>>,
    sort: Arc<Mutex<SortState>>,
    cancel: Arc<AtomicBool>,
    channel: Channel<TreeMessageDto>,
    generation: Arc<AtomicU32>,
    watcher: Arc<Mutex<Option<TreeWatcher>>>,
    cache: Option<Arc<MetadataCache>>,
    include_hidden: bool,
    date_progress: DateProgress,
    /// True while a thread is reading missing dates. Only changed under the listing lock.
    reading_dates: Arc<AtomicBool>,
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
    fn options(&self) -> TreeOptions {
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

    fn stop_watching(&self) {
        let old = self.watcher.lock().ok().and_then(|mut slot| slot.take());
        drop(old);
    }

    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    /// Send unless the session was closed. A send failure means the page is gone.
    fn send(&self, message: TreeMessageDto) {
        if self.cancelled() {
            return;
        }
        if self.channel.send(message).is_err() {
            self.cancel();
        }
    }

    fn fail(&self, error: ApiError) {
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

    fn run(&self) {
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

    fn live_off(&self, reason: TreeLiveOffReasonDto) {
        self.send(TreeMessageDto::LiveOff {
            session: self.id,
            reason,
        });
    }

    /// Start live updates for the listing that was just sent.
    fn watch(&self) {
        let Some(dirs) = self.listing.lock().ok().map(|listing| listing.dirs.len()) else {
            return;
        };
        if self.cancelled() {
            return;
        }
        if dirs > MAX_WATCHED_DIRS {
            return self.live_off(TreeLiveOffReasonDto::TooManyFolders);
        }
        // Re-reading happens on its own thread so the watcher's is never blocked. The thread
        // ends when the watcher, and with it the sender, is dropped.
        let (sender, receiver) = mpsc::channel::<Vec<PathBuf>>();
        let watcher = match TreeWatcher::new(&self.root, move |paths| {
            let _ = sender.send(paths);
        }) {
            Ok(watcher) => watcher,
            Err(TreeWatchError::WatchLimit) => {
                return self.live_off(TreeLiveOffReasonDto::WatchLimit);
            }
            Err(TreeWatchError::Other(_)) => return self.live_off(TreeLiveOffReasonDto::Error),
        };
        let limit = watcher.limit_flag();
        let session = self.clone();
        let spawned = thread::Builder::new()
            .name("tree-live".into())
            .spawn(move || {
                while let Ok(mut paths) = receiver.recv() {
                    paths.extend(receiver.try_iter().flatten());
                    if session.cancelled() {
                        return;
                    }
                    session.apply_live(&paths);
                    if limit.load(Ordering::Relaxed) {
                        session.stop_watching();
                        return session.live_off(TreeLiveOffReasonDto::WatchLimit);
                    }
                }
            });
        if spawned.is_err() {
            return self.live_off(TreeLiveOffReasonDto::Error);
        }
        if let Ok(mut slot) = self.watcher.lock()
            && !self.cancelled()
        {
            *slot = Some(watcher);
        }
        // The tree was read before it was watched: read it once more, so that changes made in
        // between are not missed. Nothing is sent if nothing changed.
        self.apply_live(std::slice::from_ref(&self.root));
    }

    /// Update the listing for changed paths and tell the frontend.
    fn apply_live(&self, paths: &[PathBuf]) {
        let Ok(mut listing) = self.listing.lock() else {
            return;
        };
        let Some(applied) = self.sort.lock().ok().and_then(|sort| sort.applied) else {
            return;
        };
        if self.cancelled() {
            return;
        }
        let delta = apply_changes(&mut listing, applied, paths, &self.options());
        if delta.rows() > MAX_DELTA_ROWS {
            self.generation.fetch_add(1, Ordering::Relaxed);
            if !self.fill_cached_dates(&mut listing).1.is_empty() && by_date(applied) {
                sort_tree(&mut listing, applied);
            }
            self.send_listing(&listing);
        } else if !delta.is_empty() {
            let fresh: HashSet<(u32, String)> = delta
                .inserted
                .iter()
                .flat_map(|insert| &insert.images)
                .map(|image| (image.dir, image.name.clone()))
                .collect();
            self.send_delta(delta);
            if !fresh.is_empty() && fresh.len() <= MAX_INLINE_DATES {
                self.date_inline(&mut listing, &fresh);
            }
        }
        drop(listing);
        self.request_dates();
    }

    /// Read the dates of a few new or changed photos, moving them if the order depends on it.
    fn date_inline(&self, listing: &mut TreeListing, fresh: &HashSet<(u32, String)>) {
        let wanted: Vec<Undated> = listing
            .images
            .iter()
            .filter(|image| fresh.contains(&(image.dir, image.name.clone())))
            .map(|image| {
                let path = tree_image_path(listing, image);
                (path, image.size, image.modified_at_ms)
            })
            .collect();
        let dates = self.read_dates(&wanted, 1, &|_, _| {});
        if apply_dates(listing, &dates) {
            self.reorder_if_dated(listing);
        }
    }

    /// Fill in dates the cache already knows. Returns the photos it does not know, and the
    /// ones that gained a date.
    fn fill_cached_dates(&self, listing: &mut TreeListing) -> (Vec<Undated>, Vec<usize>) {
        if listing
            .images
            .iter()
            .all(|image| image.date_taken_ms.is_some())
        {
            return Default::default();
        }
        let cached = self
            .cache
            .as_deref()
            .and_then(|cache| cache.cached_under(&listing.root).ok())
            .unwrap_or_default();
        let mut unknown = Vec::new();
        let mut filled = Vec::new();
        for index in 0..listing.images.len() {
            let image = &listing.images[index];
            if image.date_taken_ms.is_some() {
                continue;
            }
            let path = tree_image_path(listing, image);
            match cached.get(&path) {
                Some(meta)
                    if meta.size == image.size && meta.modified_at_ms == image.modified_at_ms =>
                {
                    // A cached photo without a date has been read: it is not missing.
                    if meta.date_taken_ms.is_some() {
                        listing.images[index].date_taken_ms = meta.date_taken_ms;
                        filled.push(index);
                    }
                }
                _ => unknown.push((path, image.size, image.modified_at_ms)),
            }
        }
        (unknown, filled)
    }

    /// Read dates from the files (and cache them). Photos that changed meanwhile are left out.
    fn read_dates(
        &self,
        wanted: &[Undated],
        threads: usize,
        progress: &(dyn Fn(usize, usize) + Sync),
    ) -> HashMap<Undated, i64> {
        let paths: Vec<PathBuf> = wanted.iter().map(|(path, ..)| path.clone()).collect();
        let metas = load_metadata_parallel(
            &paths,
            self.cache.as_deref(),
            threads,
            &self.cancel,
            progress,
        );
        let mut dates: HashMap<PathBuf, i64> = metas
            .into_iter()
            .filter_map(|meta| Some((meta.path, meta.date_taken_ms?)))
            .collect();
        wanted
            .iter()
            .filter_map(|key| {
                let date = dates.remove(&key.0)?;
                let now = std::fs::metadata(&key.0).ok()?;
                (now.len() == key.1 && modified_at_ms(&now) == key.2).then(|| (key.clone(), date))
            })
            .collect()
    }

    /// If the order is by date taken and dates are missing, read them on a background thread
    /// and then reorder.
    fn request_dates(&self) {
        {
            // Under the listing lock, so a finishing reader cannot miss new photos.
            let Ok(_listing) = self.listing.lock() else {
                return;
            };
            if self.cancelled() || !self.dated() || self.reading_dates.swap(true, Ordering::SeqCst)
            {
                return;
            }
        }
        let session = self.clone();
        let spawned = thread::Builder::new()
            .name("tree-dates".into())
            .spawn(move || session.load_dates());
        if spawned.is_err() {
            self.reading_dates.store(false, Ordering::SeqCst);
        }
    }

    fn load_dates(&self) {
        // Photos already tried: unreadable or undated ones are not read again and again.
        let mut tried: HashSet<Undated> = HashSet::new();
        loop {
            let wanted: Vec<Undated> = {
                let Ok(mut listing) = self.listing.lock() else {
                    return;
                };
                let (mut unknown, filled) = self.fill_cached_dates(&mut listing);
                if !filled.is_empty() {
                    self.reorder_if_dated(&mut listing);
                }
                unknown.retain(|photo| !tried.contains(photo));
                if unknown.is_empty() || self.cancelled() {
                    self.reading_dates.store(false, Ordering::SeqCst);
                    return;
                }
                unknown
            };
            let total = wanted.len();
            (self.date_progress)(0, total);
            let dates = self.read_dates(&wanted, DATE_THREADS, &|completed, total| {
                if !self.cancelled() {
                    (self.date_progress)(completed, total);
                }
            });
            if self.cancelled() {
                // Finish the count, or the activity indicator would stay on.
                (self.date_progress)(total, total);
                return;
            }
            tried.extend(wanted);
            let Ok(mut listing) = self.listing.lock() else {
                return;
            };
            if apply_dates(&mut listing, &dates) {
                self.reorder_if_dated(&mut listing);
            }
        }
    }

    /// Whether the order the frontend holds is by date taken.
    fn dated(&self) -> bool {
        self.sort
            .lock()
            .is_ok_and(|sort| sort.applied.is_some_and(by_date))
    }

    /// Re-sort after dates changed and send the new order, if it is different.
    fn reorder_if_dated(&self, listing: &mut TreeListing) {
        let Some(applied) = self.sort.lock().ok().and_then(|sort| sort.applied) else {
            return;
        };
        if !by_date(applied) || self.cancelled() {
            return;
        }
        let order = sort_with_order(listing, applied);
        if order.iter().zip(0u32..).any(|(&from, to)| from != to) {
            self.send_reorder(order);
        }
    }

    fn send_reorder(&self, order: Vec<u32>) {
        self.send(TreeMessageDto::Reorder {
            session: self.id,
            generation: self.generation.load(Ordering::Relaxed),
            order,
        });
    }

    fn send_delta(&self, delta: TreeDelta) {
        // Every path in a listing is the UTF-8 root joined with UTF-8 names.
        let text = |path: PathBuf| path.to_string_lossy().into_owned();
        self.send(TreeMessageDto::Changed {
            session: self.id,
            generation: self.generation.load(Ordering::Relaxed),
            dirs: delta.dirs,
            removed: delta.removed.into_iter().map(text).collect(),
            inserted: delta
                .inserted
                .into_iter()
                .map(|insert| TreeInsertDto {
                    after: insert.after.map(text),
                    rows: insert.images.iter().map(tree_row).collect(),
                })
                .collect(),
        });
    }

    fn send_listing(&self, listing: &TreeListing) {
        let session = self.id;
        let generation = self.generation.load(Ordering::Relaxed);
        let Some(root) = listing.root.to_str() else {
            return self.fail(ApiError::from(non_utf8_root()));
        };
        self.send(TreeMessageDto::Begin {
            session,
            generation,
            root: root.to_owned(),
            total: listing.images.len(),
        });

        // The whole dir table goes with the first chunk, which is sent even without rows.
        let mut dirs = listing.dirs.clone();
        let mut chunks = listing.images.chunks(CHUNK_ROWS);
        let mut next = Some(chunks.next().unwrap_or_default());
        while let Some(images) = next {
            if self.cancelled() {
                return;
            }
            self.send(TreeMessageDto::Chunk {
                session,
                generation,
                dirs: std::mem::take(&mut dirs),
                rows: images.iter().map(tree_row).collect(),
            });
            next = chunks.next();
        }

        self.send(TreeMessageDto::Done {
            session,
            generation,
            truncated: listing.truncated,
            skipped_dirs: listing.skipped_dirs,
        });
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

fn by_date(sort: TreeSort) -> bool {
    sort.sort.key == SortKey::DateTaken
}

/// Set the dates of photos that are still as they were when read. True if any was set.
fn apply_dates(listing: &mut TreeListing, dates: &HashMap<Undated, i64>) -> bool {
    if dates.is_empty() {
        return false;
    }
    let mut changed = false;
    for index in 0..listing.images.len() {
        let image = &listing.images[index];
        let key = (
            tree_image_path(listing, image),
            image.size,
            image.modified_at_ms,
        );
        if let Some(&date) = dates.get(&key) {
            listing.images[index].date_taken_ms = Some(date);
            changed = true;
        }
    }
    changed
}

/// Sort and return the permutation: `order[i]` is the previous index of the row now at `i`.
fn sort_with_order(listing: &mut TreeListing, sort: TreeSort) -> Vec<u32> {
    // Sorting moves each name's `String` but not its heap buffer, and file names are never
    // empty, so the buffer address identifies a row across the sort without cloning.
    let before: HashMap<usize, u32> = listing
        .images
        .iter()
        .zip(0u32..)
        .map(|(image, index)| (image.name.as_ptr() as usize, index))
        .collect();
    sort_tree(listing, sort);
    listing
        .images
        .iter()
        .map(|image| before[&(image.name.as_ptr() as usize)])
        .collect()
}

pub fn non_utf8_root() -> CoreError {
    CoreError::InvalidPath("folder path is not UTF-8".into())
}

/// Canonicalize a requested root and check that it can be named to the frontend.
pub fn resolve_root(path: &Path) -> Result<(PathBuf, String), CoreError> {
    let root = gallery_core::scan::canonicalize_directory(path)?;
    let name = root.to_str().ok_or_else(non_utf8_root)?.to_owned();
    Ok((root, name))
}

#[derive(Default)]
struct Slot {
    current: Option<TreeSession>,
    /// Session ids up to this one were closed and must not be installed any more.
    closed_up_to: u64,
}

/// Holds the only tree session. Ids are reserved when `open_tree` begins, so a slow open that
/// was overtaken by a newer open or a close is discarded.
#[derive(Default)]
pub struct TreeSessions {
    slot: Mutex<Slot>,
    reserved: AtomicU64,
}

impl TreeSessions {
    pub fn reserve(&self) -> u64 {
        self.reserved.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// The newest id handed out; unchanged means no tree was opened in the meantime.
    pub fn newest(&self) -> u64 {
        self.reserved.load(Ordering::SeqCst)
    }

    /// Make `session` current, cancelling the previous one. A superseded session is cancelled
    /// instead and `false` returned.
    pub fn install(&self, session: TreeSession) -> bool {
        let Ok(mut slot) = self.slot.lock() else {
            session.cancel();
            return false;
        };
        let current = slot.current.as_ref().map_or(0, |current| current.id);
        if session.id <= slot.closed_up_to.max(current) {
            session.cancel();
            return false;
        }
        if let Some(old) = slot.current.replace(session) {
            old.cancel();
        }
        true
    }

    pub fn get(&self, id: u64) -> Option<TreeSession> {
        let slot = self.slot.lock().ok()?;
        slot.current.clone().filter(|current| current.id == id)
    }

    /// Cancel and drop session `id`. Unknown ids are ignored.
    pub fn close(&self, id: u64) {
        if let Ok(mut slot) = self.slot.lock()
            && slot
                .current
                .as_ref()
                .is_some_and(|current| current.id == id)
            && let Some(old) = slot.current.take()
        {
            old.cancel();
        }
    }

    /// Close the current session and discard any open still in flight.
    pub fn close_all(&self) {
        if let Ok(mut slot) = self.slot.lock() {
            slot.closed_up_to = self.newest();
            if let Some(old) = slot.current.take() {
                old.cancel();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gallery_core::{SortDirection, SortKey, SortOptions};
    use serde_json::Value;
    use std::fs;
    use tauri::ipc::InvokeResponseBody;

    fn by_name(direction: SortDirection) -> TreeSort {
        TreeSort {
            sort: SortOptions {
                key: SortKey::Name,
                direction,
            },
            group_by_folder: false,
        }
    }

    fn recording_channel() -> (Channel<TreeMessageDto>, Arc<Mutex<Vec<Value>>>) {
        let messages = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&messages);
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                let value = serde_json::from_str(&json).expect("json");
                sink.lock().expect("sink").push(value);
            }
            Ok(())
        });
        (channel, messages)
    }

    struct TempTree(PathBuf);

    impl TempTree {
        fn new(label: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("kova-tree-{label}-{}", std::process::id()));
            fs::create_dir_all(path.join("sub")).expect("dirs");
            Self(path.canonicalize().expect("canonical"))
        }
    }

    impl Drop for TempTree {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn session(sessions: &TreeSessions) -> TreeSession {
        let (channel, _) = recording_channel();
        TreeSession::new(
            sessions.reserve(),
            PathBuf::from("/unused"),
            by_name(SortDirection::Ascending),
            channel,
        )
    }

    #[test]
    fn installing_a_session_cancels_the_old_one() {
        let sessions = TreeSessions::default();
        let first = session(&sessions);
        let second = session(&sessions);
        assert!(sessions.install(first.clone()));
        assert!(sessions.install(second.clone()));
        assert!(first.cancelled());
        assert!(!second.cancelled());
        assert!(sessions.get(first.id).is_none());

        sessions.close(first.id);
        assert!(!second.cancelled());
        sessions.close(second.id);
        assert!(second.cancelled());
        assert!(sessions.get(second.id).is_none());
    }

    #[test]
    fn a_superseded_open_is_discarded() {
        let sessions = TreeSessions::default();
        let slow = session(&sessions);
        let fast = session(&sessions);
        assert!(sessions.install(fast.clone()));
        assert!(!sessions.install(slow.clone()));
        assert!(slow.cancelled());
        assert!(!fast.cancelled());

        let pending = session(&sessions);
        sessions.close_all();
        assert!(fast.cancelled());
        assert!(!sessions.install(pending.clone()));
        assert!(pending.cancelled());
        assert!(sessions.install(session(&sessions)));
    }

    #[test]
    fn streams_a_listing_then_reorders_it() {
        let tree = TempTree::new("stream");
        fs::write(tree.0.join("a.jpg"), b"x").expect("file");
        fs::write(tree.0.join("sub/b.png"), b"xy").expect("file");
        let (channel, messages) = recording_channel();
        let session = TreeSession::new(
            7,
            tree.0.clone(),
            by_name(SortDirection::Ascending),
            channel,
        );

        session.run();
        session.set_sort(by_name(SortDirection::Descending));

        let messages = messages.lock().expect("messages");
        let types: Vec<&str> = messages
            .iter()
            .filter_map(|message| message["type"].as_str())
            .filter(|kind| *kind != "progress")
            .collect();
        assert_eq!(types, ["begin", "chunk", "done", "reorder"]);
        let chunk = messages
            .iter()
            .find(|m| m["type"] == "chunk")
            .expect("chunk");
        assert_eq!(chunk["dirs"], serde_json::json!(["", "sub"]));
        assert_eq!(chunk["rows"][0][1], "a.jpg");
        assert_eq!(chunk["rows"][1][0], 1);
        assert_eq!(
            messages.last().expect("last")["order"],
            serde_json::json!([1, 0])
        );
    }

    /// A JPEG header with just enough for its size and EXIF `DateTimeOriginal`.
    fn dated_jpeg(date: &str) -> Vec<u8> {
        let mut tiff = b"II*\0\x08\0\0\0".to_vec();
        // IFD0 holds the EXIF IFD pointer; that IFD holds the date.
        for (tag, kind, count, value) in [(0x8769u16, 4u16, 1u32, 26u32), (0x9003, 2, 20, 44)] {
            tiff.extend(1u16.to_le_bytes());
            tiff.extend(tag.to_le_bytes());
            tiff.extend(kind.to_le_bytes());
            tiff.extend(count.to_le_bytes());
            tiff.extend(value.to_le_bytes());
            tiff.extend(0u32.to_le_bytes());
        }
        tiff.extend(date.as_bytes());
        tiff.push(0);
        let mut jpeg = vec![0xff, 0xd8, 0xff, 0xe1];
        jpeg.extend((tiff.len() as u16 + 8).to_be_bytes());
        jpeg.extend(b"Exif\0\0");
        jpeg.extend(tiff);
        jpeg.extend([0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0, 0xff, 0xd9]);
        jpeg
    }

    #[test]
    fn date_taken_order_is_exact_after_reading_uncached_dates() {
        let tree = TempTree::new("dates");
        let cache_dir = TempTree::new("dates-cache");
        let cache = Arc::new(MetadataCache::open(&cache_dir.0.join("meta.db")).expect("cache"));
        // Provisionally c (cached), then a and b by modification time; exactly: c, b, a.
        for (name, year) in [("a.jpg", 2003), ("b.jpg", 2002), ("c.jpg", 2001)] {
            fs::write(
                tree.0.join(name),
                dated_jpeg(&format!("{year}:01:01 00:00:00")),
            )
            .expect("file");
        }
        load_metadata_parallel(
            &[tree.0.join("c.jpg")],
            Some(&cache),
            1,
            &AtomicBool::new(false),
            |_, _| {},
        );

        let progress = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&progress);
        let (channel, messages) = recording_channel();
        let mut by_taken = by_name(SortDirection::Ascending);
        by_taken.sort.key = SortKey::DateTaken;
        let session = TreeSession::new(4, tree.0.clone(), by_taken, channel).with_details(
            Some(cache),
            Arc::new(move |done, total| sink.lock().expect("progress").push((done, total))),
        );
        session.run();
        for _ in 0..500 {
            if !session.reading_dates.load(Ordering::SeqCst) {
                break;
            }
            thread::sleep(std::time::Duration::from_millis(10));
        }
        session.cancel();

        let messages = messages.lock().expect("messages");
        let chunk = messages
            .iter()
            .find(|m| m["type"] == "chunk")
            .expect("chunk");
        // The cached date is used at once.
        assert_eq!(chunk["rows"][0][1], "c.jpg");
        assert_eq!(chunk["rows"][1][1], "a.jpg");
        let reorders: Vec<&Value> = messages.iter().filter(|m| m["type"] == "reorder").collect();
        assert_eq!(reorders.len(), 1);
        assert_eq!(reorders[0]["order"], serde_json::json!([0, 2, 1]));
        let listing = session.listing.lock().expect("listing");
        let names: Vec<&str> = listing.images.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(names, ["c.jpg", "b.jpg", "a.jpg"]);
        assert!(listing.images.iter().all(|i| i.date_taken_ms.is_some()));
        // Only the two uncached photos were read.
        assert_eq!(progress.lock().expect("progress").last(), Some(&(2, 2)));
    }

    #[test]
    fn a_cancelled_session_sends_nothing() {
        let tree = TempTree::new("cancel");
        let (channel, messages) = recording_channel();
        let session = TreeSession::new(
            1,
            tree.0.clone(),
            by_name(SortDirection::Ascending),
            channel,
        );
        session.cancel();
        session.run();
        assert!(messages.lock().expect("messages").is_empty());
    }

    #[test]
    fn changes_made_before_watching_starts_are_not_missed() {
        let tree = TempTree::new("gap");
        fs::write(tree.0.join("sub/a.jpg"), b"x").expect("file");
        let messages = Arc::new(Mutex::new(Vec::<Value>::new()));
        let sink = Arc::clone(&messages);
        let root = tree.0.clone();
        // "done" is sent after the search and before the watch: change the tree right then.
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                let value: Value = serde_json::from_str(&json).expect("json");
                if value["type"] == "done" {
                    fs::write(root.join("sub/b.jpg"), b"x").expect("file");
                    fs::remove_file(root.join("sub/a.jpg")).expect("remove");
                }
                sink.lock().expect("sink").push(value);
            }
            Ok(())
        });
        let session = TreeSession::new(
            5,
            tree.0.clone(),
            by_name(SortDirection::Ascending),
            channel,
        );

        session.run();
        session.cancel();

        let messages = messages.lock().expect("messages");
        let changed = messages
            .iter()
            .find(|message| message["type"] == "changed")
            .expect("changed");
        let gone = tree.0.join("sub/a.jpg");
        assert_eq!(changed["removed"][0], gone.to_str().expect("utf-8"));
        assert_eq!(changed["inserted"][0]["rows"][0][1], "b.jpg");
    }

    #[test]
    fn live_changes_are_sent_as_a_delta_or_a_new_listing() {
        let tree = TempTree::new("live");
        fs::write(tree.0.join("sub/a.jpg"), b"x").expect("file");
        let (channel, messages) = recording_channel();
        let session = TreeSession::new(
            3,
            tree.0.clone(),
            by_name(SortDirection::Ascending),
            channel,
        );
        session.run();
        // Drive updates by hand.
        session.stop_watching();
        let last = || {
            messages
                .lock()
                .expect("messages")
                .last()
                .cloned()
                .expect("message")
        };

        fs::write(tree.0.join("sub/b.jpg"), b"x").expect("file");
        session.apply_live(&[tree.0.join("sub/b.jpg")]);
        let changed = last();
        assert_eq!(changed["type"], "changed");
        assert_eq!(changed["generation"], 1);
        let anchor = tree.0.join("sub/a.jpg");
        assert_eq!(
            changed["inserted"][0]["after"],
            anchor.to_str().expect("utf-8")
        );
        assert_eq!(changed["inserted"][0]["rows"][0][1], "b.jpg");

        fs::create_dir(tree.0.join("many")).expect("dir");
        for index in 0..=MAX_DELTA_ROWS {
            fs::write(tree.0.join(format!("many/{index}.jpg")), b"x").expect("file");
        }
        session.apply_live(&[tree.0.join("many")]);
        let messages = messages.lock().expect("messages");
        let begin = messages
            .iter()
            .rfind(|message| message["type"] == "begin")
            .expect("begin");
        assert_eq!(begin["generation"], 2);
        assert_eq!(begin["total"], MAX_DELTA_ROWS + 3);
    }
}
