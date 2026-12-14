//! Keeping a session live: the folder watcher and the updates it brings.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::thread;

use gallery_core::sort_tree;
use gallery_core::tree::apply_changes;
use gallery_core::watcher::{TreeWatchError, TreeWatcher};

use crate::dto::{TreeLiveOffReasonDto, TreeMessageDto};

use super::TreeSession;
use super::order::by_date;

/// A larger delta is sent as a whole new listing.
pub(super) const MAX_DELTA_ROWS: usize = 5_000;
const MAX_WATCHED_DIRS: usize = 10_000;
/// Up to this many new or changed photos get their dates read as part of a live update.
const MAX_INLINE_DATES: usize = 64;

impl TreeSession {
    fn live_off(&self, reason: TreeLiveOffReasonDto) {
        self.send(TreeMessageDto::LiveOff {
            session: self.id,
            reason,
        });
    }

    /// Start live updates for the listing that was just sent.
    pub(super) fn watch(&self) {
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
    pub(super) fn apply_live(&self, paths: &[PathBuf]) {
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
}
