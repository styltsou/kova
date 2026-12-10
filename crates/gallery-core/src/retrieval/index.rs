//! One indexing pass: check folders, hash what changed, run the model on what has no vector yet.
//!
//! Driven only by persisted state (the catalog and the folder list), never by UI events, so the
//! same pass can later run in an opt-in headless indexer (T9). Holds the catalog's writer lease
//! for the whole pass. Before each photo it waits until the app has been quiet for a moment, so
//! browsing (thumbnails, the viewer) always goes first.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use super::catalog::{Catalog, EmbeddingWork};
use super::embed::{Embedder, Prepared, prepare};
use super::folders::SearchFolders;
use super::identify::{IdentifyReport, identify_pending};
use super::pathkey;
use super::reconcile::check_folders;
use super::walk::Limits;
use crate::error::{CoreError, CoreResult};

/// How long the writer lease lasts without renewal. A crashed holder blocks others this long.
pub const LEASE_TTL: Duration = Duration::from_secs(60);
const LEASE_RENEW: Duration = Duration::from_secs(15);
const BATCH: usize = 64;

/// Marks foreground activity. Thumbnail and viewer requests call [`ForegroundGate::touch`];
/// background work waits for a quiet moment before taking its next item.
#[derive(Debug)]
pub struct ForegroundGate {
    origin: Instant,
    last_ms: AtomicU64,
    quiet: Duration,
}

impl ForegroundGate {
    pub fn new(quiet: Duration) -> Self {
        Self {
            origin: Instant::now(),
            last_ms: AtomicU64::new(0),
            quiet,
        }
    }

    pub fn touch(&self) {
        let now = self.origin.elapsed().as_millis() as u64;
        self.last_ms.fetch_max(now.max(1), Ordering::Relaxed);
    }

    fn busy_for(&self) -> Option<Duration> {
        let last = self.last_ms.load(Ordering::Relaxed);
        if last == 0 {
            return None;
        }
        let since = self
            .origin
            .elapsed()
            .saturating_sub(Duration::from_millis(last));
        (since < self.quiet).then(|| self.quiet - since)
    }
}

impl Default for ForegroundGate {
    fn default() -> Self {
        Self::new(Duration::from_millis(400))
    }
}

/// Shared switches for a running pass.
#[derive(Debug, Default)]
pub struct Control {
    /// Stop the current pass at the next item; completed work is kept.
    pub cancel: AtomicBool,
    /// Admit no work until cleared. A running pass ends like a cancelled one, so that the model
    /// can be unloaded; the next pass carries on from what was finished.
    pub paused: AtomicBool,
    pub foreground: ForegroundGate,
}

impl Control {
    /// Wait while the foreground is busy. Errs when cancelled or paused.
    pub fn admit(&self) -> CoreResult<()> {
        self.admit_with(&mut || Ok(()))
    }

    /// [`Control::admit`], running `tick` first and on every wake-up while waiting (the worker
    /// answers search queries there, so a yielding pass never delays a search).
    pub fn admit_with(&self, tick: &mut dyn FnMut() -> CoreResult<()>) -> CoreResult<()> {
        loop {
            tick()?;
            if self.cancel.load(Ordering::Relaxed) || self.paused.load(Ordering::Relaxed) {
                return Err(CoreError::Cancelled);
            }
            match self.foreground.busy_for() {
                Some(wait) => std::thread::sleep(wait.min(Duration::from_millis(25))),
                None => return Ok(()),
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    Checking,
    Identifying,
    Embedding,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PassProgress {
    pub stage: Stage,
    /// Photos with a vector for this model.
    pub ready: u64,
    /// Distinct photo contents found so far (unknown until identification has run).
    pub total: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PassReport {
    /// Folders whose walk was complete.
    pub folders_complete: usize,
    /// Folders that were unavailable, unreadable in part, or cut off by a limit.
    pub folders_incomplete: usize,
    pub identify: IdentifyReport,
    pub embedded: u64,
    /// Content the model could not use (corrupt or unsupported), recorded as failed.
    pub unusable: u64,
    /// Files changed since they were hashed, or unreadable just now: picked up by the next pass.
    pub deferred: u64,
}

/// Urgent work served between photos of a pass: search queries, and files Kova just changed.
pub type Serve<'a> = dyn FnMut(&mut Catalog, &mut dyn Embedder) -> CoreResult<()> + 'a;

/// Run one full pass for `embedder`'s model. `holder` names this process in the writer lease.
/// `serve` runs before every file and while waiting.
pub fn run_pass(
    catalog: &mut Catalog,
    folders: &SearchFolders,
    embedder: &mut dyn Embedder,
    control: &Control,
    holder: &str,
    progress: &mut dyn FnMut(PassProgress),
    serve: &mut Serve<'_>,
) -> CoreResult<PassReport> {
    let ttl = LEASE_TTL.as_millis() as i64;
    if !catalog.acquire_lease(holder, ttl)? {
        return Err(CoreError::Internal("another indexer is running".into()));
    }
    let result = pass(catalog, folders, embedder, control, holder, progress, serve);
    let released = catalog.release_lease(holder);
    let report = result?;
    released?;
    Ok(report)
}

fn pass(
    catalog: &mut Catalog,
    folders: &SearchFolders,
    embedder: &mut dyn Embedder,
    control: &Control,
    holder: &str,
    progress: &mut dyn FnMut(PassProgress),
    serve: &mut Serve<'_>,
) -> CoreResult<PassReport> {
    let spec = embedder.spec();
    let profile = catalog.profile(spec.profile_key, spec.dims)?;
    let ttl = LEASE_TTL.as_millis() as i64;
    let mut renewed = Instant::now();
    // Before every file: answer queries, let the foreground go first, keep the lease alive.
    let mut before_each = |catalog: &mut Catalog, embedder: &mut dyn Embedder| -> CoreResult<()> {
        control.admit_with(&mut || serve(catalog, embedder))?;
        if renewed.elapsed() >= LEASE_RENEW {
            if !catalog.acquire_lease(holder, ttl)? {
                return Err(CoreError::Internal("the indexing lease was lost".into()));
            }
            renewed = Instant::now();
        }
        Ok(())
    };
    let mut report = PassReport::default();
    let snapshot = |catalog: &Catalog, stage| -> CoreResult<PassProgress> {
        let (ready, _, total) = catalog.embedding_progress(profile)?;
        Ok(PassProgress {
            stage,
            ready,
            total: (stage == Stage::Embedding).then_some(total),
        })
    };

    progress(snapshot(catalog, Stage::Checking)?);
    before_each(catalog, embedder)?;
    for check in check_folders(catalog, folders, Limits::default(), &control.cancel)? {
        match check.result {
            Ok(r) if r.complete => report.folders_complete += 1,
            _ => report.folders_incomplete += 1,
        }
    }
    progress(snapshot(catalog, Stage::Identifying)?);
    let roots = folders.active_roots();
    report.identify = identify_pending(
        catalog,
        &roots,
        Some(profile),
        &control.cancel,
        &mut |catalog| before_each(catalog, &mut *embedder),
    )?;

    let mut after = 0;
    let mut last_report = Instant::now();
    progress(snapshot(catalog, Stage::Embedding)?);
    loop {
        let batch = catalog.needing_embedding(profile, after, BATCH)?;
        let Some(last) = batch.last() else {
            break;
        };
        after = last.content_id;
        for work in batch {
            before_each(catalog, embedder)?;
            embed_one(catalog, &roots, embedder, profile, &work, &mut report)?;
            if last_report.elapsed() >= Duration::from_millis(250) {
                progress(snapshot(catalog, Stage::Embedding)?);
                last_report = Instant::now();
            }
        }
    }
    progress(snapshot(catalog, Stage::Embedding)?);
    Ok(report)
}

fn embed_one(
    catalog: &mut Catalog,
    roots: &[PathBuf],
    embedder: &mut dyn Embedder,
    profile: i64,
    work: &EmbeddingWork,
    report: &mut PassReport,
) -> CoreResult<()> {
    let Some(key) = pathkey::key(&work.path) else {
        report.deferred += 1;
        return Ok(());
    };
    let Some(root) = roots.iter().find(|root| {
        pathkey::key(root).is_some_and(|r| pathkey::is_under(&pathkey::dir_prefix(&r), &key))
    }) else {
        // No searchable folder covers it any more: leave it.
        report.deferred += 1;
        return Ok(());
    };
    match prepare(root, work, embedder.decode_side()) {
        Prepared::Image(image) => {
            // The photo decoded fine, so a model error is the runtime's, not the photo's: `?`
            // stops the pass rather than mark good photos as failed.
            let vector = embedder.embed_image(&image)?;
            if catalog.put_embedding(work.content_id, profile, &vector)? {
                report.embedded += 1;
            } else {
                report.deferred += 1;
            }
        }
        Prepared::Unusable => {
            catalog.mark_embedding_failed(work.content_id, profile)?;
            report.unusable += 1;
        }
        Prepared::Changed | Prepared::Unreadable => report.deferred += 1,
    }
    Ok(())
}
