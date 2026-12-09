//! The search worker: one thread that owns the model runtime (technical-plan §5, §7).
//!
//! The model is loaded for a pass and unloaded after a quiet period, so an idle Kova does not
//! keep it in memory. Pass requests are coalesced. Pausing stops admitting work without losing
//! any; cancelling ends the pass at the next photo; shutdown cancels, then joins. Removing a model
//! goes through the worker, so it can never race a running inference.
//!
//! On Linux the worker runs at a lower CPU priority (nice 10). Threads the runtime starts from it
//! inherit that, so indexing yields the CPU to browsing as well as pausing for it
//! ([`super::index::ForegroundGate`]).
//!
//! Search queries go to the worker too (it owns the model) through a small inbox it reads between
//! commands and between photos of a running pass, so a search never waits for indexing. Only the
//! newest query is kept: a new submission answers the one it replaces with `Cancelled`. Ranking
//! itself runs on the caller's thread against an in-memory index that is rebuilt only when the
//! catalog has changed.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::Duration;

use image::{Rgb, RgbImage};

use super::catalog::Catalog;
use super::embed::{Embedder, EmbedderLoader};
use super::folders::{AddOutcome, SearchFolder, SearchFolders};
use super::index::{Control, ForegroundGate, LEASE_TTL, PassProgress, PassReport, run_pass};
use super::install::{self, Fetcher, InstallState, Progress};
use super::models::ModelSpec;
use super::names::{NameIndex, NameResults};
use super::reconcile::{prune_unlisted, refresh_paths};
use super::search::{
    self, Coverage, MAX_RESULTS, Scope, SearchIndex, Snapshot, coverage, plan_scope, resolve_scope,
    validate_query,
};
use crate::error::{CoreError, CoreResult};

#[derive(Debug, Clone)]
pub struct ServiceConfig {
    pub catalog: PathBuf,
    pub folders: PathBuf,
    pub models: PathBuf,
    pub model: &'static ModelSpec,
    /// Cap on the runtime's own threads.
    pub threads: usize,
    /// Unload the model after this long without work.
    pub idle_unload: Duration,
    /// Names this process in the catalog's writer lease.
    pub holder: String,
}

impl ServiceConfig {
    /// The standard locations, for `model`.
    pub fn standard(model: &'static ModelSpec) -> CoreResult<Self> {
        let threads = std::thread::available_parallelism().map_or(2, |n| (n.get() / 2).clamp(1, 4));
        Ok(Self {
            catalog: Catalog::default_path()?,
            folders: SearchFolders::default_path()?,
            models: install::default_models_dir()?,
            model,
            threads,
            idle_unload: Duration::from_secs(60),
            holder: format!("kova-{}", std::process::id()),
        })
    }
}

/// The runtime's execution state (installation state is [`InstallState`]).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum Runtime {
    #[default]
    Unloaded,
    Loading,
    Ready,
    Busy,
    Unloading,
    Failed(String),
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Status {
    pub runtime: Runtime,
    pub paused: bool,
    pub progress: Option<PassProgress>,
    pub last_pass: Option<PassReport>,
    pub last_error: Option<String>,
}

type Listener = Box<dyn Fn(&Status) + Send + Sync>;

struct QueryJob {
    request: u64,
    text: String,
    reply: Sender<CoreResult<Vec<f32>>>,
}

/// Urgent work for the worker, read between commands and between photos.
#[derive(Default)]
struct Inbox {
    query: Option<QueryJob>,
    /// Files Kova itself just saved, trashed or restored.
    touched: Vec<PathBuf>,
}

/// The search side: its own read connection and the index built from it.
#[derive(Default)]
struct Reader {
    catalog: Option<Catalog>,
    data_version: i64,
    index: Option<Arc<SearchIndex>>,
    generation: u64,
    /// The name list and the catalog version it was built from.
    names: Option<(i64, Arc<NameIndex>)>,
}

struct Shared {
    config: ServiceConfig,
    loader: Arc<dyn EmbedderLoader>,
    control: Control,
    status: Mutex<Status>,
    pass_queued: AtomicBool,
    stopping: AtomicBool,
    listener: Listener,
    commands: Sender<Command>,
    inbox: Mutex<Inbox>,
    reader: Mutex<Reader>,
    /// The newest search request seen; older ones are answered with `Cancelled`.
    latest_request: AtomicU64,
    /// Serializes changes to the folder list (read, change, save).
    folders_lock: Mutex<()>,
}

impl Shared {
    fn update(&self, change: impl FnOnce(&mut Status)) {
        let snapshot = {
            let mut status = self.status.lock().unwrap_or_else(PoisonError::into_inner);
            change(&mut status);
            status.clone()
        };
        (self.listener)(&snapshot);
    }

    fn queue_pass(&self) {
        if !self.pass_queued.swap(true, Ordering::AcqRel) {
            let _ = self.commands.send(Command::Pass);
        }
    }

    fn take_inbox(&self) -> Inbox {
        std::mem::take(&mut *self.inbox.lock().unwrap_or_else(PoisonError::into_inner))
    }
}

enum Command {
    /// Read the inbox.
    Wake,
    Pass,
    Unload,
    RemoveModel(Sender<CoreResult<()>>),
    Shutdown,
}

pub struct SearchService {
    shared: Arc<Shared>,
    commands: Sender<Command>,
    worker: Option<JoinHandle<()>>,
}

impl SearchService {
    pub fn start(
        config: ServiceConfig,
        loader: Arc<dyn EmbedderLoader>,
        listener: impl Fn(&Status) + Send + Sync + 'static,
    ) -> CoreResult<Self> {
        let (commands, receiver) = mpsc::channel();
        let shared = Arc::new(Shared {
            config,
            loader,
            control: Control::default(),
            status: Mutex::new(Status::default()),
            pass_queued: AtomicBool::new(false),
            stopping: AtomicBool::new(false),
            listener: Box::new(listener),
            commands: commands.clone(),
            inbox: Mutex::default(),
            reader: Mutex::default(),
            latest_request: AtomicU64::new(0),
            folders_lock: Mutex::new(()),
        });
        if pause_marker(&shared.config).exists() {
            shared.control.paused.store(true, Ordering::Relaxed);
            shared.update(|s| s.paused = true);
        }
        let worker_shared = Arc::clone(&shared);
        let worker = std::thread::Builder::new()
            .name("kova-search".into())
            .spawn(move || worker(&worker_shared, &receiver))?;
        Ok(Self {
            shared,
            commands,
            worker: Some(worker),
        })
    }

    /// Ask for a pass: check folders, hash, embed. Several requests before it starts are one.
    pub fn request_pass(&self) {
        self.shared.queue_pass();
    }

    pub fn config(&self) -> &ServiceConfig {
        &self.shared.config
    }

    /// The searchable folders the user chose.
    pub fn folders(&self) -> CoreResult<Vec<SearchFolder>> {
        Ok(SearchFolders::load(&self.shared.config.folders)?
            .list()
            .to_vec())
    }

    /// Make a folder searchable and start preparing it.
    pub fn add_folder(&self, dir: &Path) -> CoreResult<AddOutcome> {
        let outcome = self.change_folders(|folders| folders.add(dir))?;
        self.request_pass();
        Ok(outcome)
    }

    /// Stop searching a folder. Its photos leave results at once (search only looks inside listed
    /// folders); the pass that follows forgets them.
    pub fn remove_folder(&self, dir: &Path) -> CoreResult<bool> {
        let removed = self.change_folders(|folders| folders.remove(dir))?;
        if removed {
            self.request_pass();
        }
        Ok(removed)
    }

    /// Pause or resume preparing one folder. A paused folder stays searchable as it is.
    pub fn set_folder_paused(&self, dir: &Path, paused: bool) -> CoreResult<bool> {
        let changed = self.change_folders(|folders| folders.set_paused(dir, paused))?;
        if changed {
            self.request_pass();
        }
        Ok(changed)
    }

    fn change_folders<T>(
        &self,
        change: impl FnOnce(&mut SearchFolders) -> CoreResult<T>,
    ) -> CoreResult<T> {
        let _guard = self
            .shared
            .folders_lock
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        change(&mut SearchFolders::load(&self.shared.config.folders)?)
    }

    /// Kova saved, trashed or restored these files: update their rows now (a changed photo's old
    /// vector leaves search at once), then check for anything new.
    pub fn files_changed(&self, paths: Vec<PathBuf>) {
        if paths.is_empty() {
            return;
        }
        self.shared
            .inbox
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .touched
            .extend(paths);
        let _ = self.commands.send(Command::Wake);
    }

    /// Search `folder` and its subfolders (`None`: every searchable folder) for `text`.
    /// `request` must grow with each submission: an older request still running is answered with
    /// `Cancelled`, so a late answer can never replace a newer one.
    pub fn search(
        &self,
        request: u64,
        text: &str,
        folder: Option<&Path>,
        limit: usize,
    ) -> CoreResult<Snapshot> {
        let text = validate_query(text)?;
        if limit == 0 || limit > MAX_RESULTS {
            return Err(CoreError::InvalidQuery(format!(
                "Ask for between 1 and {MAX_RESULTS} results."
            )));
        }
        let shared = &self.shared;
        if shared.latest_request.fetch_max(request, Ordering::AcqRel) > request {
            return Err(CoreError::Cancelled);
        }
        let scope = resolve_scope(folder)?;
        let folders = SearchFolders::load(&shared.config.folders)?;
        if folders.list().is_empty() {
            return Err(CoreError::SearchUnavailable(
                "Choose a folder for photo search first.".into(),
            ));
        }
        if !matches!(self.install_state(), InstallState::Installed { .. }) {
            return Err(CoreError::SearchUnavailable(
                "Photo search is not set up yet.".into(),
            ));
        }
        let (prefixes, kind, involved) = plan_scope(&scope, &folders);
        let query = self.embed_query(request, &text)?;
        if shared.latest_request.load(Ordering::Acquire) > request {
            return Err(CoreError::Cancelled);
        }
        self.with_index(|catalog, index, profile| {
            let (hits, stale_skipped, validation_exhausted) = search::search(
                index,
                &query,
                &prefixes,
                limit,
                shared.config.model.close_match_floor,
            );
            Ok(Snapshot {
                request,
                query: text,
                generation: index.generation,
                hits,
                stale_skipped,
                validation_exhausted,
                coverage: coverage(catalog, profile, &prefixes, kind, involved)?,
            })
        })
    }

    /// Photos and folders whose name matches `text`, across every searchable folder (see
    /// [`super::names`]). Needs no model, so it works before setup finishes and answers at once.
    /// With no searchable folder there is nothing to search, and nothing is found.
    pub fn find_names(
        &self,
        text: &str,
        folder: Option<&Path>,
        limit: usize,
    ) -> CoreResult<NameResults> {
        if text.trim().is_empty() {
            return Ok(NameResults::default());
        }
        let scope = resolve_scope(folder)?;
        let folders = SearchFolders::load(&self.shared.config.folders)?;
        let (prefixes, _, _) = plan_scope(&scope, &folders);
        if prefixes.is_empty() {
            return Ok(NameResults::default());
        }
        let mut reader = self
            .shared
            .reader
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let catalog = match reader.catalog.take() {
            Some(catalog) => catalog,
            None => Catalog::open(&self.shared.config.catalog)?,
        };
        let names = (|| -> CoreResult<Arc<NameIndex>> {
            let version = catalog.data_version()?;
            match &reader.names {
                Some((built, names)) if *built == version => Ok(Arc::clone(names)),
                _ => {
                    let names = Arc::new(NameIndex::load(&catalog)?);
                    reader.names = Some((version, Arc::clone(&names)));
                    Ok(names)
                }
            }
        })();
        reader.catalog = Some(catalog);
        drop(reader);
        let names = names?;
        Ok(match &scope {
            Scope::All => names.find(text, &prefixes, limit),
            // A searchable folder's own name may match, but searching inside a folder never
            // offers that folder back: one extra is asked for in its place.
            Scope::Folder(root) => {
                let mut found = names.find(text, &prefixes, limit.saturating_add(1));
                found.folders.retain(|hit| hit.path != *root);
                found.folders.truncate(limit);
                found.files.truncate(limit);
                found
            }
        })
    }

    /// Withdraw request `request` and every older one: a query still waiting for the model is
    /// dropped, and one being embedded ends with `Cancelled` instead of ranking.
    pub fn cancel_search(&self, request: u64) {
        let shared = &self.shared;
        shared
            .latest_request
            .fetch_max(request.saturating_add(1), Ordering::AcqRel);
        let mut inbox = shared.inbox.lock().unwrap_or_else(PoisonError::into_inner);
        if inbox
            .query
            .as_ref()
            .is_some_and(|job| job.request <= request)
            && let Some(job) = inbox.query.take()
        {
            let _ = job.reply.send(Err(CoreError::Cancelled));
        }
    }

    /// How much of every searchable folder is prepared (no query involved).
    pub fn coverage(&self) -> CoreResult<Coverage> {
        let folders = SearchFolders::load(&self.shared.config.folders)?;
        let (prefixes, kind, involved) = plan_scope(&Scope::All, &folders);
        self.with_catalog(|catalog, profile| coverage(catalog, profile, &prefixes, kind, involved))
    }

    fn embed_query(&self, request: u64, text: &str) -> CoreResult<Vec<f32>> {
        let (reply, answer) = mpsc::channel();
        let job = QueryJob {
            request,
            text: text.to_owned(),
            reply,
        };
        {
            let mut inbox = self
                .shared
                .inbox
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            match &inbox.query {
                // A newer search got here first (two submissions racing): this one is over.
                Some(waiting) if waiting.request > request => return Err(CoreError::Cancelled),
                _ => {
                    if let Some(old) = inbox.query.replace(job) {
                        let _ = old.reply.send(Err(CoreError::Cancelled));
                    }
                }
            }
        }
        self.commands
            .send(Command::Wake)
            .map_err(|_| CoreError::Internal("search worker has stopped".into()))?;
        answer
            .recv_timeout(Duration::from_secs(120))
            .map_err(|_| CoreError::Internal("the search model did not answer".into()))?
    }

    fn with_catalog<T>(&self, f: impl FnOnce(&Catalog, i64) -> CoreResult<T>) -> CoreResult<T> {
        let mut reader = self
            .shared
            .reader
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let catalog = match reader.catalog.take() {
            Some(catalog) => catalog,
            None => Catalog::open(&self.shared.config.catalog)?,
        };
        let spec = self.shared.config.model;
        let result = catalog
            .profile(spec.profile_key, spec.dims)
            .and_then(|profile| f(&catalog, profile));
        reader.catalog = Some(catalog);
        result
    }

    /// Run `f` with the current index, rebuilding it first if the catalog changed since.
    fn with_index<T>(
        &self,
        f: impl FnOnce(&Catalog, &SearchIndex, i64) -> CoreResult<T>,
    ) -> CoreResult<T> {
        let mut reader = self
            .shared
            .reader
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let catalog = match reader.catalog.take() {
            Some(catalog) => catalog,
            None => Catalog::open(&self.shared.config.catalog)?,
        };
        let spec = self.shared.config.model;
        let result = (|| {
            let profile = catalog.profile(spec.profile_key, spec.dims)?;
            let version = catalog.data_version()?;
            let index = match &reader.index {
                Some(index) if reader.data_version == version => Arc::clone(index),
                _ => {
                    reader.generation += 1;
                    let index = Arc::new(SearchIndex::load(
                        &catalog,
                        profile,
                        spec.dims,
                        reader.generation,
                    )?);
                    reader.index = Some(Arc::clone(&index));
                    reader.data_version = version;
                    index
                }
            };
            f(&catalog, &index, profile)
        })();
        reader.catalog = Some(catalog);
        result
    }

    /// Stop background preparation, also after a restart, until [`Self::resume`]. A running
    /// pass ends at the next photo and the model is unloaded. Searching still works: a query
    /// loads the model for as long as it is in use.
    pub fn pause(&self) {
        self.set_paused(true);
        self.unload();
    }

    pub fn resume(&self) {
        self.set_paused(false);
        self.request_pass();
    }

    fn set_paused(&self, paused: bool) {
        self.shared.control.paused.store(paused, Ordering::Relaxed);
        let marker = pause_marker(&self.shared.config);
        let saved = if paused {
            marker
                .parent()
                .map_or(Ok(()), std::fs::create_dir_all)
                .and_then(|()| std::fs::write(&marker, b""))
        } else {
            std::fs::remove_file(&marker).or_else(|error| match error.kind() {
                std::io::ErrorKind::NotFound => Ok(()),
                _ => Err(error),
            })
        };
        self.shared.update(|s| {
            s.paused = paused;
            if let Err(error) = saved {
                s.last_error = Some(format!("Pause could not be saved: {}", error.kind()));
            }
        });
    }

    /// End the running pass at the next photo. Completed work is kept.
    pub fn cancel_pass(&self) {
        self.shared.control.cancel.store(true, Ordering::Relaxed);
    }

    /// Unload the model now if it is idle (a running pass ends first).
    pub fn unload(&self) {
        let _ = self.commands.send(Command::Unload);
    }

    /// Thumbnail and viewer requests call `touch` on this.
    pub fn foreground(&self) -> &ForegroundGate {
        &self.shared.control.foreground
    }

    pub fn status(&self) -> Status {
        self.shared
            .status
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub fn install_state(&self) -> InstallState {
        install::state(&self.shared.config.models, self.shared.config.model)
    }

    /// Download, verify and activate the configured model on a thread of its own, then start a
    /// pass. `cancel` stops the download, keeping what arrived for the next attempt.
    pub fn install(
        &self,
        fetcher: Arc<dyn Fetcher>,
        cancel: Arc<AtomicBool>,
        mut progress: impl FnMut(Progress) + Send + 'static,
    ) -> CoreResult<JoinHandle<CoreResult<PathBuf>>> {
        let shared = Arc::clone(&self.shared);
        let commands = self.commands.clone();
        Ok(std::thread::Builder::new()
            .name("kova-model-install".into())
            .spawn(move || {
                let config = &shared.config;
                let loader = Arc::clone(&shared.loader);
                let result = install::install(
                    &config.models,
                    config.model,
                    fetcher.as_ref(),
                    &mut |dir| validate_bundle(loader.as_ref(), config.model, dir),
                    &mut progress,
                    &cancel,
                );
                if result.is_ok() && !shared.pass_queued.swap(true, Ordering::AcqRel) {
                    let _ = commands.send(Command::Pass);
                }
                result
            })?)
    }

    /// Unload and delete the model and every vector made with it. Waits for a running pass to end
    /// (cancelling it first).
    pub fn remove_model(&self) -> CoreResult<()> {
        self.cancel_pass();
        let (reply, answer) = mpsc::channel();
        self.commands
            .send(Command::RemoveModel(reply))
            .map_err(|_| CoreError::Internal("search worker has stopped".into()))?;
        answer
            .recv()
            .map_err(|_| CoreError::Internal("search worker has stopped".into()))?
    }

    /// Stop admitting work, end the running pass, unload, and join the worker.
    pub fn shutdown(mut self) {
        self.stop();
    }

    fn stop(&mut self) {
        self.shared.stopping.store(true, Ordering::Relaxed);
        self.shared.control.cancel.store(true, Ordering::Relaxed);
        let _ = self.commands.send(Command::Shutdown);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

impl Drop for SearchService {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Load a freshly downloaded bundle and check that it produces sane vectors for an image and a
/// query before it is activated.
pub fn validate_bundle(
    loader: &dyn EmbedderLoader,
    spec: &'static ModelSpec,
    dir: &Path,
) -> CoreResult<()> {
    let mut embedder = loader.load(spec, dir, 1)?;
    let image = RgbImage::from_fn(64, 48, |x, y| Rgb([(x * 4) as u8, (y * 5) as u8, 128]));
    for vector in [
        embedder.embed_image(&image)?,
        embedder.embed_query("a photo")?,
    ] {
        let norm = vector.iter().map(|x| x * x).sum::<f32>().sqrt();
        if vector.len() != spec.dims
            || vector.iter().any(|x| !x.is_finite())
            || (norm - 1.0).abs() > 1e-3
        {
            return Err(CoreError::Internal(
                "the downloaded model did not produce usable results".into(),
            ));
        }
    }
    Ok(())
}

/// The global pause is remembered by this file next to the folder list: it exists while paused.
fn pause_marker(config: &ServiceConfig) -> PathBuf {
    config.folders.with_file_name("search-paused")
}

fn worker(shared: &Shared, commands: &Receiver<Command>) {
    lower_priority();
    let mut embedder: Option<Box<dyn Embedder>> = None;
    loop {
        let command = if embedder.is_some() {
            match commands.recv_timeout(shared.config.idle_unload) {
                Ok(command) => command,
                Err(RecvTimeoutError::Timeout) => Command::Unload,
                Err(RecvTimeoutError::Disconnected) => Command::Shutdown,
            }
        } else {
            commands.recv().unwrap_or(Command::Shutdown)
        };
        if !matches!(command, Command::Shutdown) {
            serve_idle(shared, &mut embedder);
        }
        match command {
            Command::Wake => {}
            Command::Pass => {
                shared.pass_queued.store(false, Ordering::Release);
                if shared.stopping.load(Ordering::Relaxed) {
                    continue;
                }
                shared.control.cancel.store(false, Ordering::Relaxed);
                pass(shared, &mut embedder);
            }
            Command::Unload => unload(shared, &mut embedder),
            Command::RemoveModel(reply) => {
                unload(shared, &mut embedder);
                let config = &shared.config;
                let result = install::remove(&config.models, config.model).and_then(|()| {
                    Catalog::open(&config.catalog)?.remove_profile(config.model.profile_key)
                });
                let _ = reply.send(result);
            }
            Command::Shutdown => {
                unload(shared, &mut embedder);
                return;
            }
        }
    }
}

/// Answer the inbox while no pass is running.
fn serve_idle(shared: &Shared, embedder: &mut Option<Box<dyn Embedder>>) {
    let inbox = shared.take_inbox();
    if !inbox.touched.is_empty() {
        let config = &shared.config;
        let refreshed = (|| -> CoreResult<()> {
            let mut catalog = Catalog::open(&config.catalog)?;
            // Another indexer holds the catalog: the pass that follows will see the change.
            if catalog.acquire_lease(&config.holder, LEASE_TTL.as_millis() as i64)? {
                let result = refresh_paths(&mut catalog, &inbox.touched);
                catalog.release_lease(&config.holder)?;
                result?;
            }
            Ok(())
        })();
        if let Err(error) = refreshed {
            shared.update(|s| s.last_error = Some(error.to_string()));
        }
        shared.queue_pass();
    }
    if let Some(job) = inbox.query {
        let answer = ensure_loaded(shared, embedder).and_then(|model| model.embed_query(&job.text));
        let _ = job.reply.send(answer);
    }
}

/// Answer the inbox from inside a pass, with the pass's catalog (it holds the lease) and model.
fn serve_busy(shared: &Shared, catalog: &mut Catalog, model: &mut dyn Embedder) -> CoreResult<()> {
    let inbox = shared.take_inbox();
    if !inbox.touched.is_empty() {
        refresh_paths(catalog, &inbox.touched)?;
        // This pass may already be past those folders; check again once it ends.
        shared.queue_pass();
    }
    if let Some(job) = inbox.query {
        let _ = job.reply.send(model.embed_query(&job.text));
    }
    Ok(())
}

/// The loaded model, loading it first if needed.
fn ensure_loaded<'a>(
    shared: &Shared,
    embedder: &'a mut Option<Box<dyn Embedder>>,
) -> CoreResult<&'a mut (dyn Embedder + 'static)> {
    let config = &shared.config;
    if embedder.is_none() {
        let InstallState::Installed { dir } = install::state(&config.models, config.model) else {
            return Err(CoreError::SearchUnavailable(
                "Photo search is not set up yet.".into(),
            ));
        };
        shared.update(|s| s.runtime = Runtime::Loading);
        match shared.loader.load(config.model, &dir, config.threads) {
            Ok(loaded) => {
                *embedder = Some(loaded);
                shared.update(|s| s.runtime = Runtime::Ready);
            }
            Err(error) => {
                shared.update(|s| s.runtime = Runtime::Failed(error.to_string()));
                return Err(error);
            }
        }
    }
    embedder
        .as_deref_mut()
        .ok_or_else(|| CoreError::Internal("the search model is not loaded".into()))
}

fn unload(shared: &Shared, embedder: &mut Option<Box<dyn Embedder>>) {
    if embedder.is_some() {
        shared.update(|s| s.runtime = Runtime::Unloading);
        *embedder = None;
        release_freed_memory();
        shared.update(|s| s.runtime = Runtime::Unloaded);
    }
}

fn pass(shared: &Shared, embedder: &mut Option<Box<dyn Embedder>>) {
    let config = &shared.config;
    let result = (|| -> CoreResult<Option<PassReport>> {
        let folders = SearchFolders::load(&config.folders)?;
        let mut catalog = Catalog::open(&config.catalog)?;
        let installed = matches!(
            install::state(&config.models, config.model),
            InstallState::Installed { .. }
        );
        // Paused: forget removed folders, but read no photo and load no model.
        let paused = shared.control.paused.load(Ordering::Relaxed);
        if paused || !installed || folders.active_roots().is_empty() {
            prune_unlisted(&mut catalog, &folders.all_paths())?;
            return Ok(None);
        }
        let model = ensure_loaded(shared, embedder)?;
        shared.update(|s| s.runtime = Runtime::Busy);
        let report = run_pass(
            &mut catalog,
            &folders,
            model,
            &shared.control,
            &config.holder,
            &mut |p| shared.update(|s| s.progress = Some(p)),
            &mut |catalog, model| serve_busy(shared, catalog, model),
        );
        shared.update(|s| s.runtime = Runtime::Ready);
        report.map(Some)
    })();
    shared.update(|s| {
        s.progress = None;
        match result {
            Ok(Some(report)) => {
                s.last_pass = Some(report);
                s.last_error = None;
            }
            Ok(None) | Err(CoreError::Cancelled) => {}
            Err(error) => s.last_error = Some(error.to_string()),
        }
    });
}

/// Hand memory freed by an unloaded model back to the system. glibc otherwise keeps most of it
/// in the process for reuse, so an idle Kova would still look like it holds the model.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
pub fn release_freed_memory() {
    // SAFETY: malloc_trim only returns free heap memory to the kernel.
    unsafe {
        libc::malloc_trim(0);
    }
}

/// Porting gap: other allocators may keep freed memory; measure before promising anything.
#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
pub fn release_freed_memory() {}

/// Linux: nice 10 for this thread, inherited by threads it starts (the runtime's pool).
#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn lower_priority() {
    // SAFETY: gettid has no preconditions; setpriority on our own thread id only lowers it.
    unsafe {
        let tid = libc::gettid();
        libc::setpriority(libc::PRIO_PROCESS, tid as libc::id_t, 10);
    }
}

/// Porting gap: background priority is not set outside Linux glibc yet.
#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
fn lower_priority() {}
