//! The one "All photos" tree session: scan on a background thread, stream the listing over a
//! Tauri channel, re-sort on request, keep it live. Scanning, ordering and watching live in
//! `gallery-core`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;

use gallery_core::tree::{TreeDelta, apply_changes};
use gallery_core::watcher::{TreeWatchError, TreeWatcher};
use gallery_core::{CoreError, TreeListing, TreeOptions, TreeSort, scan_tree, sort_tree};
use tauri::ipc::Channel;

use crate::dto::{ApiError, TreeInsertDto, TreeLiveOffReasonDto, TreeMessageDto, tree_row};

const CHUNK_ROWS: usize = 5_000;
/// A larger delta is sent as a whole new listing.
const MAX_DELTA_ROWS: usize = 5_000;
const MAX_WATCHED_DIRS: usize = 10_000;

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
        }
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
        let mut scanned =
            match scan_tree(&self.root, &TreeOptions::default(), &self.cancel, &progress) {
                Ok(listing) => listing,
                Err(CoreError::Cancelled) => return,
                Err(error) => return self.fail(ApiError::from(error)),
            };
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
        let delta = apply_changes(&mut listing, applied, paths, &TreeOptions::default());
        if delta.rows() > MAX_DELTA_ROWS {
            self.generation.fetch_add(1, Ordering::Relaxed);
            self.send_listing(&listing);
        } else if !delta.is_empty() {
            self.send_delta(delta);
        }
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
        let order = sort_with_order(&mut listing, wanted);
        self.send(TreeMessageDto::Reorder {
            session: self.id,
            generation: self.generation.load(Ordering::Relaxed),
            order,
        });
        if let Ok(mut sort) = self.sort.lock() {
            sort.applied = Some(wanted);
        }
    }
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
                std::env::temp_dir().join(format!("folio-tree-{label}-{}", std::process::id()));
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
