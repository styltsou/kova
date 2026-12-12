//! Color search: the photos of a folder (and its subfolders) whose palettes hold the colors the
//! user asked for. See `docs/proposals/color/color.md` section 5.
//!
//! The scope is enumerated the way All photos does it ([`crate::tree::scan_tree`]: same skip
//! rules, photos only here), then every palette cached for the scope is read in one pass over the
//! cache and ranked ([`super::ranking`]). A palette counts only if the file still has the size
//! and date it was computed for. Photos without a usable palette cannot be found yet: they are
//! handed to the background filler, which reads them while nothing else waits, and the answer
//! says how many are still waiting. Searching again later finds more.
//!
//! Search is exact, with no index: ranking a palette costs microseconds, and a palette that no
//! searched color is near is turned away after a few distance checks. Reading the cached palettes
//! is the larger cost.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use super::ranking::{MAX_QUERY_COLORS, cutoff, normalize_query, relevance};
use crate::error::{CoreError, CoreResult};
use crate::meta::MetadataCache;
use crate::scan::canonicalize_directory;
use crate::thumbs::ThumbnailService;
use crate::tree::{TreeOptions, scan_tree, tree_image_path};

/// Results per search, like text search.
pub const MAX_RESULTS: usize = 100;

/// A photo that has the searched colors.
#[derive(Debug, Clone, PartialEq)]
pub struct ColorHit {
    pub path: PathBuf,
    pub size: u64,
    pub modified_at_ms: u64,
    /// 0 to 1: how close and how prominent the matching colors are.
    pub relevance: f32,
}

/// How much of the scope could be searched.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ColorCoverage {
    /// Photos in the scope (videos are not searched).
    pub photos: usize,
    /// Photos whose palette was read.
    pub ready: usize,
    /// Photos whose palette is still to be computed; being read in the background.
    pub waiting: usize,
    /// The scope was too large to list whole, so some photos are not counted at all.
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ColorResults {
    pub request: u64,
    /// The colors searched, after near-duplicates were merged.
    pub colors: Vec<[u8; 3]>,
    pub hits: Vec<ColorHit>,
    pub coverage: ColorCoverage,
}

struct Current {
    request: u64,
    cancel: Arc<AtomicBool>,
}

pub struct ColorSearch {
    cache: Arc<MetadataCache>,
    thumbs: Arc<ThumbnailService>,
    current: Mutex<Current>,
}

impl ColorSearch {
    pub fn new(cache: Arc<MetadataCache>, thumbs: Arc<ThumbnailService>) -> Self {
        Self {
            cache,
            thumbs,
            current: Mutex::new(Current {
                request: 0,
                cancel: Arc::new(AtomicBool::new(false)),
            }),
        }
    }

    /// Search `folder` and its subfolders for photos with all of `colors` (one to five, as sRGB).
    /// `request` must grow with every search: an older one still running ends with `Cancelled`,
    /// so a late answer never replaces a newer one.
    pub fn search(
        &self,
        request: u64,
        folder: &Path,
        colors: &[[u8; 3]],
        limit: usize,
    ) -> CoreResult<ColorResults> {
        if colors.is_empty() || colors.len() > MAX_QUERY_COLORS {
            return Err(CoreError::InvalidQuery(format!(
                "Search for between 1 and {MAX_QUERY_COLORS} colors."
            )));
        }
        if limit == 0 || limit > MAX_RESULTS {
            return Err(CoreError::InvalidQuery(format!(
                "Ask for between 1 and {MAX_RESULTS} results."
            )));
        }
        let root = canonicalize_directory(folder)?;
        let query = normalize_query(colors);
        let cancel = self.begin(request)?;

        let listing = scan_tree(&root, &TreeOptions::default(), &cancel, &|_| {})?;
        // The cache keys files by path text; what is left in `unread` has no palette to use.
        let mut unread: HashMap<String, (u64, u64)> = HashMap::new();
        for image in listing.images.iter().filter(|image| !image.kind.is_video()) {
            let key = tree_image_path(&listing, image)
                .to_string_lossy()
                .into_owned();
            unread.insert(key, (image.size, image.modified_at_ms));
        }
        let photos = unread.len();
        let mut found: Vec<(f32, String, u64, u64)> = Vec::new();
        self.cache.palettes_under(&root, |row| {
            if cancel.load(Ordering::Relaxed) {
                return false;
            }
            if unread.get(&row.path) == Some(&(row.size, row.modified_at_ms)) {
                unread.remove(&row.path);
                if let Some(score) = relevance(&query, &row.colors) {
                    found.push((score, row.path, row.size, row.modified_at_ms));
                }
            }
            true
        })?;
        if cancel.load(Ordering::Acquire) {
            return Err(CoreError::Cancelled);
        }

        let coverage = ColorCoverage {
            photos,
            ready: photos - unread.len(),
            waiting: unread.len(),
            truncated: listing.truncated,
        };
        self.fill(request, &cancel, unread);

        found.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        let floor = found.first().map_or(0.0, |best| cutoff(best.0));
        let hits = found
            .into_iter()
            .take_while(|hit| hit.0 >= floor)
            .take(limit)
            .map(|(relevance, path, size, modified_at_ms)| ColorHit {
                path: PathBuf::from(path),
                size,
                modified_at_ms,
                relevance,
            })
            .collect();
        Ok(ColorResults {
            request,
            colors: query.iter().map(|color| color.rgb).collect(),
            hits,
            coverage,
        })
    }

    /// Withdraw request `request` and every older one, and stop reading palettes for the search:
    /// call it when the results are dismissed. What was read stays cached.
    pub fn cancel(&self, request: u64) {
        let mut current = self.current.lock().unwrap_or_else(PoisonError::into_inner);
        if request < current.request {
            return;
        }
        current.cancel.store(true, Ordering::Release);
        current.request = request.saturating_add(1);
        current.cancel = Arc::new(AtomicBool::new(false));
        drop(current);
        self.thumbs.fill_palettes(Vec::new());
    }

    /// Photos of the last search still to be read in the background.
    pub fn waiting(&self) -> usize {
        self.thumbs.palettes_waiting()
    }

    /// Start `request`: any older one is cancelled. `Cancelled` if a newer one already started.
    fn begin(&self, request: u64) -> CoreResult<Arc<AtomicBool>> {
        let mut current = self.current.lock().unwrap_or_else(PoisonError::into_inner);
        if request < current.request {
            return Err(CoreError::Cancelled);
        }
        current.cancel.store(true, Ordering::Release);
        current.request = request;
        current.cancel = Arc::new(AtomicBool::new(false));
        Ok(Arc::clone(&current.cancel))
    }

    /// Hand the photos without a palette to the background filler, unless a newer search took
    /// over meanwhile.
    fn fill(&self, request: u64, cancel: &AtomicBool, unread: HashMap<String, (u64, u64)>) {
        let current = self.current.lock().unwrap_or_else(PoisonError::into_inner);
        if current.request != request || cancel.load(Ordering::Acquire) {
            return;
        }
        let mut wants: Vec<(PathBuf, u64, u64)> = unread
            .into_iter()
            .map(|(path, (size, mtime))| (PathBuf::from(path), size, mtime))
            .collect();
        wants.sort();
        self.thumbs.fill_palettes(wants);
    }
}
