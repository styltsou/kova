//! Background palette filling: every photo whose thumbnail Kova serves gets a cached palette.
//!
//! Each photo thumbnail request, whatever its size and wherever the thumbnail came from (memory,
//! the disk cache, the freedesktop cache, or a fresh render), notes the photo here. One thread at
//! search-indexing priority works through the notes, but only while no thumbnail is waiting, so it
//! never competes with tiles. For each photo it checks the metadata cache first and does nothing
//! if a palette is stored. Otherwise the palette comes from the photo's 512 px thumbnail: the
//! cached one when there is one (a decode and a few milliseconds of clustering), else one
//! rendered in memory and not written to the thumbnail cache. Videos are never decoded here: a
//! video gets its palette once its 512 px thumbnail is cached (the viewer makes it), or from the
//! info panel.
//!
//! Color search adds a second list: the photos of the folder being searched that have no palette
//! yet ([`ThumbnailService::fill_palettes`]). Someone is waiting for those, so they go before the
//! notes. A new search replaces the list.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use lru::LruCache;

use super::cache::{cache_key, read_disk_cache};
use super::service::Inner;
use crate::color::compute_palette;
use crate::color::palette::PALETTE_BUCKET;
use crate::color::store::{palette_from_thumbnail, store_if_unchanged};
use crate::error::CoreResult;
use crate::meta::MetadataCache;

/// Photos waiting for a palette. Past this, the oldest notes are dropped: the newest are the
/// photos on screen.
const QUEUE_LIMIT: usize = 4096;
/// Photo versions noted recently, so scrolling back and forth does not note them again.
const NOTED_ENTRIES: usize = 65_536;
/// How often a waiting filler looks again whether the thumbnail queues have emptied.
const BUSY_RETRY: Duration = Duration::from_millis(50);
/// How often an idle filler looks at the shutdown flag.
const IDLE_WAIT: Duration = Duration::from_millis(200);

struct Want {
    /// `size:mtime:path`, the photo version.
    key: String,
    path: PathBuf,
    size: u64,
    mtime: u64,
    video: bool,
}

struct Notes {
    queue: VecDeque<Want>,
    noted: LruCache<String, ()>,
    /// Photos a color search is waiting for; the next one is the last.
    scope: Vec<Want>,
}

pub(super) struct PaletteFiller {
    pub(super) cache: Arc<MetadataCache>,
    notes: Mutex<Notes>,
    wake: Condvar,
    limit: usize,
}

impl PaletteFiller {
    pub(super) fn new(cache: Arc<MetadataCache>) -> Self {
        Self::with_limit(cache, QUEUE_LIMIT)
    }

    fn with_limit(cache: Arc<MetadataCache>, limit: usize) -> Self {
        Self {
            cache,
            notes: Mutex::new(Notes {
                queue: VecDeque::new(),
                noted: LruCache::new(NOTED_ENTRIES.try_into().expect("non-zero")),
                scope: Vec::new(),
            }),
            wake: Condvar::new(),
            limit,
        }
    }

    /// The photo or video at `path` (canonical), at this size and date, was shown. Cheap: no
    /// cache read here, the filler thread checks.
    pub(super) fn note(&self, path: &Path, size: u64, mtime: u64, video: bool) {
        let key = format!("{size}:{mtime}:{}", path.to_string_lossy());
        let Ok(mut notes) = self.notes.lock() else {
            return;
        };
        if notes.noted.put(key.clone(), ()).is_some() {
            return;
        }
        notes.queue.push_back(Want {
            key,
            path: path.to_path_buf(),
            size,
            mtime,
            video,
        });
        if notes.queue.len() > self.limit
            && let Some(dropped) = notes.queue.pop_front()
        {
            // Forgotten, so it is noted again the next time it is shown.
            notes.noted.pop(&dropped.key);
        }
        self.wake.notify_one();
    }

    /// Replace the photos a color search is waiting for. `wants` is worked through in order.
    pub(super) fn set_scope(&self, wants: Vec<(PathBuf, u64, u64)>) {
        let Ok(mut notes) = self.notes.lock() else {
            return;
        };
        notes.scope = wants
            .into_iter()
            .rev()
            .map(|(path, size, mtime)| Want {
                key: String::new(),
                path,
                size,
                mtime,
                video: false,
            })
            .collect();
        self.wake.notify_all();
    }

    /// Photos of the current color search still to be read.
    pub(super) fn scope_remaining(&self) -> usize {
        self.notes.lock().map_or(0, |notes| notes.scope.len())
    }

    /// Forget a note, so the photo is noted again the next time it is shown.
    fn forget(&self, key: &str) {
        if let Ok(mut notes) = self.notes.lock() {
            notes.noted.pop(key);
        }
    }

    /// Wake the filler so it sees the shutdown flag.
    pub(super) fn wake(&self) {
        self.wake.notify_all();
    }

    /// The next photo a color search waits for, else the newest note, or `None` once the service
    /// shuts down.
    fn next(&self, inner: &Inner) -> Option<Want> {
        let mut notes = self.notes.lock().ok()?;
        loop {
            if inner.shutdown.load(Ordering::SeqCst) {
                return None;
            }
            if let Some(want) = notes.scope.pop() {
                return Some(want);
            }
            if let Some(want) = notes.queue.pop_back() {
                return Some(want);
            }
            notes = self.wake.wait_timeout(notes, IDLE_WAIT).ok()?.0;
        }
    }

    #[cfg(test)]
    fn queued(&self) -> Vec<PathBuf> {
        self.notes
            .lock()
            .map(|notes| notes.queue.iter().map(|want| want.path.clone()).collect())
            .unwrap_or_default()
    }
}

pub(super) fn filler_loop(inner: Arc<Inner>) {
    crate::priority::lower_current_thread(crate::priority::SEARCH_NICE);
    let Some(filler) = inner.filler.get() else {
        return;
    };
    while let Some(want) = filler.next(&inner) {
        // Thumbnails someone is waiting for go first.
        while inner.pending_count() > 0 {
            if inner.shutdown.load(Ordering::SeqCst) {
                return;
            }
            std::thread::sleep(BUSY_RETRY);
        }
        // Best effort: a photo that fails is not tried again until it is noted again.
        let _ = fill(&inner, filler, &want);
    }
}

fn fill(inner: &Inner, filler: &PaletteFiller, want: &Want) -> CoreResult<()> {
    if filler
        .cache
        .palette(&want.path, want.size, want.mtime)?
        .is_some()
    {
        return Ok(());
    }
    let cached = inner
        .memory
        .get(&cache_key(
            &want.path,
            PALETTE_BUCKET,
            want.mtime,
            want.size,
        ))
        .or_else(|| {
            read_disk_cache(
                &inner.config,
                &want.path,
                PALETTE_BUCKET,
                want.mtime,
                want.size,
            )
        });
    let palette = match cached {
        Some(thumbnail) => palette_from_thumbnail(&thumbnail.bytes)?,
        None if want.video => {
            // Not decoded here: noted again once its large thumbnail may exist.
            filler.forget(&want.key);
            return Ok(());
        }
        None => compute_palette(&want.path)?,
    };
    store_if_unchanged(&filler.cache, &want.path, (want.size, want.mtime), &palette)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_are_kept_once_and_the_oldest_are_dropped_and_forgotten() {
        let temp = tempfile::tempdir().unwrap();
        let cache = Arc::new(MetadataCache::open(&temp.path().join("m.sqlite3")).unwrap());
        let filler = PaletteFiller::with_limit(cache, 2);
        let (a, b, c) = (
            Path::new("/a.jpg"),
            Path::new("/b.jpg"),
            Path::new("/c.jpg"),
        );
        filler.note(a, 1, 1, false);
        filler.note(a, 1, 1, false);
        filler.note(b, 1, 1, false);
        assert_eq!(filler.queued(), [a, b]);
        filler.note(c, 1, 1, false);
        assert_eq!(filler.queued(), [b, c]);
        // `a` was dropped unprocessed: shown again, it is noted again.
        filler.note(a, 1, 1, false);
        assert_eq!(filler.queued(), [c, a]);
        // A new version of a photo is a new note.
        filler.note(a, 1, 2, false);
        assert_eq!(filler.queued(), [a, a]);
    }
}
