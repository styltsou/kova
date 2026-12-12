//! One indexing pass: check folders, hash what changed, run the model on what has no vector yet.
//!
//! Driven only by persisted state (the catalog and the folder list), never by UI events, so the
//! same pass can later run in an opt-in headless indexer (T9). Holds the catalog's writer lease
//! for the whole pass. Before each photo it waits until the app has been quiet for a moment, so
//! browsing (thumbnails, the viewer) always goes first.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use super::catalog::{Catalog, EmbeddingWork};
use super::embed::{Embedder, Prepared, prepare};
use super::folders::SearchFolders;
use super::identify::{IdentifyReport, identify_pending};
use super::models::ModelSpec;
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
    /// The model whose index the counts describe (the one being prepared while embedding).
    pub model: &'static str,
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
    /// Vectors made, for every model the pass prepared.
    pub embedded: u64,
    /// Content a model could not use (corrupt or unsupported), recorded as failed.
    pub unusable: u64,
    /// Files changed since they were hashed, or unreadable just now: picked up by the next pass.
    pub deferred: u64,
}

/// What a pass needs from the worker that runs it.
pub trait PassHost {
    /// Urgent work, run before every file and while waiting: search queries, and files Kova
    /// just changed.
    fn serve(&mut self, catalog: &mut Catalog) -> CoreResult<()>;
    /// The loaded model for `spec`, loading it first if needed.
    fn model(&mut self, spec: &'static ModelSpec) -> CoreResult<&mut dyn Embedder>;
    /// The photo at `path` was just embedded. Other per-photo work that should ride along with
    /// indexing (its color palette) goes here. Best effort: it never fails the pass.
    fn photo_embedded(&mut self, _path: &Path) {}
}

/// Run one full pass: check the folders and identify files once, then prepare each of `models`
/// in order (the model in use first, then the one search is switching to). `holder` names this
/// process in the writer lease. Returns only when every model's stage ran to the end; a
/// cancelled, paused or failed pass is an error.
pub fn run_pass(
    catalog: &mut Catalog,
    folders: &SearchFolders,
    models: &[&'static ModelSpec],
    host: &mut dyn PassHost,
    control: &Control,
    holder: &str,
    progress: &mut dyn FnMut(PassProgress),
) -> CoreResult<PassReport> {
    let ttl = LEASE_TTL.as_millis() as i64;
    if !catalog.acquire_lease(holder, ttl)? {
        return Err(CoreError::Internal("another indexer is running".into()));
    }
    let result = pass(catalog, folders, models, host, control, holder, progress);
    let released = catalog.release_lease(holder);
    let report = result?;
    released?;
    Ok(report)
}

fn pass(
    catalog: &mut Catalog,
    folders: &SearchFolders,
    models: &[&'static ModelSpec],
    host: &mut dyn PassHost,
    control: &Control,
    holder: &str,
    progress: &mut dyn FnMut(PassProgress),
) -> CoreResult<PassReport> {
    let Some(&first) = models.first() else {
        return Ok(PassReport::default());
    };
    let profiles = models
        .iter()
        .map(|spec| catalog.profile(spec.profile_key, spec.dims))
        .collect::<CoreResult<Vec<i64>>>()?;
    let ttl = LEASE_TTL.as_millis() as i64;
    let mut renewed = Instant::now();
    // Before every file: answer queries, let the foreground go first, keep the lease alive.
    let mut before_each = |catalog: &mut Catalog, host: &mut dyn PassHost| -> CoreResult<()> {
        control.admit_with(&mut || host.serve(catalog))?;
        if renewed.elapsed() >= LEASE_RENEW {
            if !catalog.acquire_lease(holder, ttl)? {
                return Err(CoreError::Internal("the indexing lease was lost".into()));
            }
            renewed = Instant::now();
        }
        Ok(())
    };
    let mut report = PassReport::default();
    let snapshot = |catalog: &Catalog, stage, spec: &'static ModelSpec, profile| {
        let (ready, _, total) = catalog.embedding_progress(profile)?;
        Ok::<_, CoreError>(PassProgress {
            stage,
            model: spec.id,
            ready,
            total: (stage == Stage::Embedding).then_some(total),
        })
    };

    progress(snapshot(catalog, Stage::Checking, first, profiles[0])?);
    before_each(catalog, host)?;
    for check in check_folders(catalog, folders, Limits::default(), &control.cancel)? {
        match check.result {
            Ok(r) if r.complete => report.folders_complete += 1,
            _ => report.folders_incomplete += 1,
        }
    }
    progress(snapshot(catalog, Stage::Identifying, first, profiles[0])?);
    let roots = folders.active_roots();
    report.identify = identify_pending(
        catalog,
        &roots,
        Some(profiles[0]),
        &control.cancel,
        &mut |catalog| before_each(catalog, &mut *host),
    )?;

    for (&spec, &profile) in models.iter().zip(&profiles) {
        let mut after = 0;
        let mut last_report = Instant::now();
        progress(snapshot(catalog, Stage::Embedding, spec, profile)?);
        loop {
            let batch = catalog.needing_embedding(profile, after, BATCH)?;
            let Some(last) = batch.last() else {
                break;
            };
            after = last.content_id;
            for work in batch {
                before_each(catalog, host)?;
                let model = host.model(spec)?;
                if embed_one(catalog, &roots, model, profile, &work, &mut report)? {
                    host.photo_embedded(&work.path);
                }
                if last_report.elapsed() >= Duration::from_millis(250) {
                    progress(snapshot(catalog, Stage::Embedding, spec, profile)?);
                    last_report = Instant::now();
                }
            }
        }
        progress(snapshot(catalog, Stage::Embedding, spec, profile)?);
    }
    Ok(report)
}

fn embed_one(
    catalog: &mut Catalog,
    roots: &[PathBuf],
    embedder: &mut dyn Embedder,
    profile: i64,
    work: &EmbeddingWork,
    report: &mut PassReport,
) -> CoreResult<bool> {
    let Some(key) = pathkey::key(&work.path) else {
        report.deferred += 1;
        return Ok(false);
    };
    let Some(root) = roots.iter().find(|root| {
        pathkey::key(root).is_some_and(|r| pathkey::is_under(&pathkey::dir_prefix(&r), &key))
    }) else {
        // No searchable folder covers it any more: leave it.
        report.deferred += 1;
        return Ok(false);
    };
    match prepare(root, work, embedder.decode_side()) {
        Prepared::Image(image) => {
            // The photo decoded fine, so a model error is the runtime's, not the photo's: `?`
            // stops the pass rather than mark good photos as failed.
            let vector = embedder.embed_image(&image)?;
            if catalog.put_embedding(work.content_id, profile, &vector)? {
                report.embedded += 1;
                return Ok(true);
            }
            report.deferred += 1;
        }
        Prepared::Unusable => {
            catalog.mark_embedding_failed(work.content_id, profile)?;
            report.unusable += 1;
        }
        Prepared::Changed | Prepared::Unreadable => report.deferred += 1,
    }
    Ok(false)
}
