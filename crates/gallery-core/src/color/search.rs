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

use super::ranking::{MAX_QUERY_COLORS, QueryColor, cutoff, normalize_query, relevance};
use super::store::file_version;
use crate::error::{CoreError, CoreResult};
use crate::meta::MetadataCache;
use crate::model::MediaKind;
use crate::scan::canonicalize_directory;
use crate::thumbs::ThumbnailService;
use crate::tree::{TreeOptions, scan_tree, tree_image_path};

/// Results per search, like text search.
pub const MAX_RESULTS: usize = 100;
/// Most photos [`ColorSearch::rank`] takes at once: a page of word results with room to spare.
pub const MAX_RANKED: usize = 500;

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
    /// The colors searched, after duplicates were merged: `#rrggbb`, or a name.
    pub colors: Vec<String>,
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
    pub fn search<C: Copy + Into<QueryColor>>(
        &self,
        request: u64,
        folder: &Path,
        colors: &[C],
        limit: usize,
    ) -> CoreResult<ColorResults> {
        check_colors(colors)?;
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
        self.fill(
            request,
            &cancel,
            unread
                .into_iter()
                .map(|(path, (size, mtime))| (PathBuf::from(path), size, mtime))
                .collect(),
        );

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
        Ok(results(request, &query, hits, coverage))
    }

    /// Order `photos` (the results of a word search) by how well they have all of `colors`,
    /// leaving out those that do not have every one: words find, colors choose (`color.md`
    /// section 7). Photos of equal relevance keep their order in `photos`. There is no cutoff
    /// beyond having every color, since the words already chose these photos. A photo whose
    /// palette is not cached yet is left out, counted as waiting and read in the background;
    /// paths that are not photos (folders, videos, missing files) are ignored. Requests work as
    /// in [`ColorSearch::search`].
    pub fn rank<C: Copy + Into<QueryColor>>(
        &self,
        request: u64,
        photos: &[PathBuf],
        colors: &[C],
    ) -> CoreResult<ColorResults> {
        check_colors(colors)?;
        if photos.len() > MAX_RANKED {
            return Err(CoreError::InvalidQuery(format!(
                "Rank at most {MAX_RANKED} photos at once."
            )));
        }
        let query = normalize_query(colors);
        let cancel = self.begin(request)?;
        let mut coverage = ColorCoverage::default();
        let mut unread = Vec::new();
        let mut found: Vec<(f32, usize, ColorHit)> = Vec::new();
        for (order, path) in photos.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                return Err(CoreError::Cancelled);
            }
            let is_photo = path.is_absolute()
                && path
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .and_then(MediaKind::from_extension)
                    .is_some_and(|kind| !kind.is_video());
            if !is_photo {
                continue;
            }
            let Ok((size, mtime)) = file_version(path) else {
                continue;
            };
            coverage.photos += 1;
            match self.cache.palette(path, size, mtime)? {
                Some(palette) => {
                    coverage.ready += 1;
                    if let Some(score) = relevance(&query, &palette) {
                        let hit = ColorHit {
                            path: path.clone(),
                            size,
                            modified_at_ms: mtime,
                            relevance: score,
                        };
                        found.push((score, order, hit));
                    }
                }
                None => unread.push((path.clone(), size, mtime)),
            }
        }
        coverage.waiting = unread.len();
        if cancel.load(Ordering::Acquire) {
            return Err(CoreError::Cancelled);
        }
        self.fill(request, &cancel, unread);
        found.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
        Ok(results(
            request,
            &query,
            found.into_iter().map(|f| f.2).collect(),
            coverage,
        ))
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
    fn fill(&self, request: u64, cancel: &AtomicBool, mut wants: Vec<(PathBuf, u64, u64)>) {
        let current = self.current.lock().unwrap_or_else(PoisonError::into_inner);
        if current.request != request || cancel.load(Ordering::Acquire) {
            return;
        }
        wants.sort();
        self.thumbs.fill_palettes(wants);
    }
}

fn check_colors<C>(colors: &[C]) -> CoreResult<()> {
    if colors.is_empty() || colors.len() > MAX_QUERY_COLORS {
        return Err(CoreError::InvalidQuery(format!(
            "Search for between 1 and {MAX_QUERY_COLORS} colors."
        )));
    }
    Ok(())
}

fn results(
    request: u64,
    query: &[QueryColor],
    hits: Vec<ColorHit>,
    coverage: ColorCoverage,
) -> ColorResults {
    ColorResults {
        request,
        colors: query.iter().map(QueryColor::label).collect(),
        hits,
        coverage,
    }
}
