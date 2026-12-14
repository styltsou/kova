//! Photo dates: filling them from the cache, reading the missing ones in the background, and
//! reordering when the order is by date taken.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::thread;

use gallery_core::meta::{load_metadata_parallel, modified_at_ms};
use gallery_core::{TreeListing, tree_image_path};

use super::TreeSession;
use super::order::{apply_dates, by_date, sort_with_order};

/// Reading photo dates stays out of the way of thumbnails.
const DATE_THREADS: usize = 2;

/// Called with completed and total while missing photo dates are read.
pub type DateProgress = Arc<dyn Fn(usize, usize) + Send + Sync>;

/// A photo whose date has to be read from the file, as it was when that was decided.
pub(super) type Undated = (PathBuf, u64, u64);

impl TreeSession {
    /// Read the dates of a few new or changed photos, moving them if the order depends on it.
    pub(super) fn date_inline(&self, listing: &mut TreeListing, fresh: &HashSet<(u32, String)>) {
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
    pub(super) fn fill_cached_dates(
        &self,
        listing: &mut TreeListing,
    ) -> (Vec<Undated>, Vec<usize>) {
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
    pub(super) fn request_dates(&self) {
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
}
