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
//!
//! **Switching models** (model-switching-plan.md §2). The model in use and the one search is
//! switching to are saved in [`ModelChoice`]. While switching, each pass prepares the model in use
//! first (new photos stay searchable) and then the incoming one; the model in use keeps answering
//! searches. When a pass has prepared the incoming model to the end, the worker commits the switch
//! by saving the choice, then deletes the old model and its vectors. A search embeds and ranks with
//! one model from start to end, and runs again with the new model if a switch commits meanwhile.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use image::{Rgb, RgbImage};

use super::catalog::Catalog;
use super::choice::ModelChoice;
use super::embed::{Embedder, EmbedderLoader};
use super::folders::{AddOutcome, SearchFolder, SearchFolders};
use super::index::{
    Control, ForegroundGate, LEASE_TTL, PassHost, PassProgress, PassReport, run_pass,
};
use super::install::{self, Fetcher, InstallState, Progress};
use super::models::{MODELS, ModelSpec};
use super::names::{NameIndex, NameResults};
use super::reconcile::{prune_unlisted, refresh_paths};
use super::search::{
    self, Coverage, MAX_RESULTS, Scope, SearchIndex, Snapshot, coverage, plan_scope, resolve_scope,
    validate_query,
};
use crate::color::ensure_palette;
use crate::error::{CoreError, CoreResult};
use crate::meta::MetadataCache;

/// A profile id no row has: what readers use for a model with no vectors yet.
const NO_PROFILE: i64 = -1;

#[derive(Debug, Clone)]
pub struct ServiceConfig {
    pub catalog: PathBuf,
    pub folders: PathBuf,
    pub models: PathBuf,
    /// The model search uses until the user chooses one.
    pub model: &'static ModelSpec,
    /// Every model the user may choose, in the order setup offers them.
    pub offered: Vec<&'static ModelSpec>,
    /// Cap on the runtime's own threads.
    pub threads: usize,
    /// Unload a model after this long without work.
    pub idle_unload: Duration,
    /// Names this process in the catalog's writer lease.
    pub holder: String,
    /// Where to store the color palette of each photo the pass embeds, if anywhere. Palettes are
    /// file metadata (`crate::color`), not part of the search catalog.
    pub palettes: Option<Arc<MetadataCache>>,
}

impl ServiceConfig {
    /// The standard locations; `model` until the user chooses another of Kova's models.
    pub fn standard(model: &'static ModelSpec) -> CoreResult<Self> {
        let threads = std::thread::available_parallelism().map_or(2, |n| (n.get() / 2).clamp(1, 4));
        let mut offered: Vec<&'static ModelSpec> = MODELS.iter().collect();
        if !offered.iter().any(|m| m.id == model.id) {
            offered.insert(0, model);
        }
        Ok(Self {
            catalog: Catalog::default_path()?,
            folders: SearchFolders::default_path()?,
            models: install::default_models_dir()?,
            model,
            offered,
            threads,
            idle_unload: Duration::from_secs(60),
            holder: format!("kova-{}", std::process::id()),
            palettes: None,
        })
    }

    fn choice_file(&self) -> PathBuf {
        ModelChoice::file_beside(&self.folders)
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
    /// The model search uses (empty while the saved choice is damaged).
    pub active_model: &'static str,
    /// The model search is switching to.
    pub incoming_model: Option<&'static str>,
    /// Switches completed since the service started: each one is announced once.
    pub switches: u64,
}

/// What choosing a model did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UseOutcome {
    /// It was already the model in use.
    Unchanged,
    /// It is the model in use now: there was no index worth keeping, and the old model is being
    /// deleted.
    Switched,
    /// It is being prepared; the model in use answers searches until it is ready.
    Switching,
}

/// How far a model's index is.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ModelProgress {
    /// Photos with a vector for this model.
    pub ready: u64,
    /// Photos the model could not use.
    pub unusable: u64,
    /// Distinct photos found.
    pub total: u64,
}

type Listener = Box<dyn Fn(&Status) + Send + Sync>;

struct QueryJob {
    request: u64,
    /// The model the search ranks with; the query must be embedded by the same one.
    spec: &'static ModelSpec,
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
    /// The catalog version and profile the index was built from.
    built_from: Option<(i64, &'static str)>,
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
    /// The saved model choice, or why it could not be read. Changed only while locked, and saved
    /// before the change is visible.
    choice: Mutex<Result<ModelChoice, String>>,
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

    fn choice(&self) -> CoreResult<ModelChoice> {
        self.choice
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
            .map_err(CoreError::SearchUnavailable)
    }

    /// Save `next` and make it the choice, then tell listeners.
    fn set_choice(
        &self,
        slot: &mut Result<ModelChoice, String>,
        next: ModelChoice,
    ) -> CoreResult<()> {
        next.save(&self.config.choice_file())?;
        *slot = Ok(next);
        Ok(())
    }

    fn announce_choice(&self, switched: bool) {
        let (active, incoming) = match self.choice() {
            Ok(choice) => (choice.active.id, choice.incoming.map(|s| s.id)),
            Err(_) => ("", None),
        };
        self.update(|s| {
            s.active_model = active;
            s.incoming_model = incoming;
            if switched {
                s.switches += 1;
            }
        });
    }

    fn installed(&self, spec: &ModelSpec) -> bool {
        matches!(
            install::state(&self.config.models, spec),
            InstallState::Installed { .. }
        )
    }
}

enum Command {
    /// Read the inbox.
    Wake,
    Pass,
    Unload,
    RemoveModel(&'static ModelSpec, Sender<CoreResult<()>>),
    /// Delete the models the saved choice lists for removal.
    Cleanup,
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
        let choice = ModelChoice::load(&config.choice_file(), &config.offered, config.model)
            .map_err(|error| error.to_string());
        let cleanup = choice.as_ref().is_ok_and(|c| !c.remove.is_empty());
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
            choice: Mutex::new(choice),
        });
        if let Err(error) = shared.choice() {
            shared.update(|s| s.last_error = Some(error.to_string()));
        }
        shared.announce_choice(false);
        if pause_marker(&shared.config).exists() {
            shared.control.paused.store(true, Ordering::Relaxed);
            shared.update(|s| s.paused = true);
        }
        // A switch committed or cancelled before the last exit may have left a model to delete.
        if cleanup {
            let _ = commands.send(Command::Cleanup);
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

    /// Every model the user may choose, in the order setup offers them.
    pub fn offered(&self) -> &[&'static ModelSpec] {
        &self.shared.config.offered
    }

    /// The saved choice: the model in use, and the one search is switching to.
    pub fn choice(&self) -> CoreResult<ModelChoice> {
        self.shared.choice()
    }

    /// The model search uses.
    pub fn active_model(&self) -> CoreResult<&'static ModelSpec> {
        Ok(self.shared.choice()?.active)
    }

    /// The model search uses, or the default while the saved choice is damaged.
    fn active_or_default(&self) -> &'static ModelSpec {
        self.active_model().unwrap_or(self.shared.config.model)
    }

    fn offered_model(&self, id: &str) -> CoreResult<&'static ModelSpec> {
        self.offered()
            .iter()
            .copied()
            .find(|m| m.id == id)
            .ok_or_else(|| CoreError::InvalidQuery("Kova does not offer that model.".into()))
    }

    /// Search with the model `id` from now on (model-switching-plan.md §2.2). When the model in
    /// use has an index worth keeping, `id` is prepared beside it and replaces it when complete;
    /// otherwise it replaces it at once. The caller downloads it if needed ([`Self::install`]).
    pub fn use_model(&self, id: &str) -> CoreResult<UseOutcome> {
        let spec = self.offered_model(id)?;
        let shared = &self.shared;
        let outcome = {
            let mut slot = shared.choice.lock().unwrap_or_else(PoisonError::into_inner);
            let current = match &*slot {
                Ok(current) => current.clone(),
                // A damaged choice names nothing to keep or delete: start afresh.
                Err(_) => {
                    shared.set_choice(&mut slot, ModelChoice::new(spec))?;
                    drop(slot);
                    shared.update(|s| s.last_error = None);
                    shared.announce_choice(false);
                    shared.queue_pass();
                    return Ok(UseOutcome::Switched);
                }
            };
            if current.active.id == spec.id {
                return Ok(UseOutcome::Unchanged);
            }
            if current.incoming.is_some_and(|i| i.id == spec.id) {
                return Ok(UseOutcome::Switching);
            }
            if current.incoming.is_some() {
                return Err(CoreError::SearchUnavailable(
                    "Finish or cancel the current switch first.".into(),
                ));
            }
            if current.remove.iter().any(|s| s.id == spec.id) {
                return Err(CoreError::SearchUnavailable(format!(
                    "Kova is still removing {}. Try again in a moment.",
                    spec.name
                )));
            }
            let keep_old = shared.installed(current.active)
                && Catalog::open(&shared.config.catalog)?
                    .vector_count(current.active.profile_key)?
                    > 0;
            if keep_old {
                let next = ModelChoice {
                    incoming: Some(spec),
                    ..current
                };
                shared.set_choice(&mut slot, next)?;
                UseOutcome::Switching
            } else {
                let mut next = ModelChoice {
                    active: spec,
                    ..current.clone()
                };
                next.queue_removal(current.active);
                shared.set_choice(&mut slot, next)?;
                UseOutcome::Switched
            }
        };
        shared.announce_choice(false);
        if outcome == UseOutcome::Switched {
            self.cancel_pass();
            let _ = self.commands.send(Command::Cleanup);
        }
        shared.queue_pass();
        Ok(outcome)
    }

    /// Stop switching: the incoming model and what was prepared with it are deleted; the model in
    /// use stays. Returns false when no switch was running.
    pub fn cancel_switch(&self) -> CoreResult<bool> {
        let shared = &self.shared;
        {
            let mut slot = shared.choice.lock().unwrap_or_else(PoisonError::into_inner);
            let Ok(current) = &*slot else {
                return Ok(false);
            };
            let Some(incoming) = current.incoming else {
                return Ok(false);
            };
            let mut next = ModelChoice {
                incoming: None,
                ..current.clone()
            };
            next.queue_removal(incoming);
            shared.set_choice(&mut slot, next)?;
        }
        shared.announce_choice(false);
        self.cancel_pass();
        let _ = self.commands.send(Command::Cleanup);
        shared.queue_pass();
        Ok(true)
    }

    /// How far `spec`'s index is.
    pub fn model_progress(&self, spec: &ModelSpec) -> CoreResult<ModelProgress> {
        self.with_reader_catalog(|catalog| {
            let profile = catalog.find_profile(spec.profile_key)?;
            let (ready, unusable, total) =
                catalog.embedding_progress(profile.unwrap_or(NO_PROFILE))?;
            Ok(ModelProgress {
                ready,
                unusable,
                total,
            })
        })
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
        let (prefixes, kind, involved) = plan_scope(&scope, &folders);
        // A switch committing while this search runs makes it run again with the new model, once.
        let mut attempts = 0;
        loop {
            attempts += 1;
            let spec = self.active_model()?;
            if !shared.installed(spec) {
                return Err(CoreError::SearchUnavailable(
                    "Photo search is not set up yet.".into(),
                ));
            }
            let switched = || self.active_model().map_or(true, |now| now.id != spec.id);
            let query = match self.embed_query(request, spec, &text) {
                Err(CoreError::Cancelled)
                    if attempts < 3
                        && shared.latest_request.load(Ordering::Acquire) <= request
                        && switched() =>
                {
                    continue;
                }
                other => other?,
            };
            if shared.latest_request.load(Ordering::Acquire) > request {
                return Err(CoreError::Cancelled);
            }
            let snapshot = self.with_index(spec, |catalog, index, profile| {
                let (hits, stale_skipped, validation_exhausted) =
                    search::search(index, &query, &prefixes, limit, spec.close_match_floor);
                Ok(Snapshot {
                    request,
                    query: text.clone(),
                    generation: index.generation,
                    hits,
                    stale_skipped,
                    validation_exhausted,
                    coverage: coverage(catalog, profile, &prefixes, kind, involved.clone())?,
                })
            })?;
            if attempts < 3 && switched() {
                continue;
            }
            return Ok(snapshot);
        }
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

    /// How much of every searchable folder the model in use has prepared (no query involved).
    pub fn coverage(&self) -> CoreResult<Coverage> {
        let folders = SearchFolders::load(&self.shared.config.folders)?;
        let (prefixes, kind, involved) = plan_scope(&Scope::All, &folders);
        let spec = self.active_or_default();
        self.with_reader_catalog(|catalog| {
            let profile = catalog
                .find_profile(spec.profile_key)?
                .unwrap_or(NO_PROFILE);
            coverage(catalog, profile, &prefixes, kind, involved)
        })
    }

    fn embed_query(
        &self,
        request: u64,
        spec: &'static ModelSpec,
        text: &str,
    ) -> CoreResult<Vec<f32>> {
        let (reply, answer) = mpsc::channel();
        let job = QueryJob {
            request,
            spec,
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

    fn with_reader_catalog<T>(&self, f: impl FnOnce(&Catalog) -> CoreResult<T>) -> CoreResult<T> {
        let mut reader = self
            .shared
            .reader
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let catalog = match reader.catalog.take() {
            Some(catalog) => catalog,
            None => Catalog::open(&self.shared.config.catalog)?,
        };
        let result = f(&catalog);
        reader.catalog = Some(catalog);
        result
    }

    /// Run `f` with `spec`'s index, rebuilding it first if the catalog changed since. Never
    /// creates the profile: a model without vectors has an empty index.
    fn with_index<T>(
        &self,
        spec: &'static ModelSpec,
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
        let result = (|| {
            let profile = catalog
                .find_profile(spec.profile_key)?
                .unwrap_or(NO_PROFILE);
            let version = catalog.data_version()?;
            let index = match &reader.index {
                Some(index) if reader.built_from == Some((version, spec.profile_key)) => {
                    Arc::clone(index)
                }
                _ => {
                    reader.generation += 1;
                    let index = Arc::new(SearchIndex::load(
                        &catalog,
                        profile,
                        spec.dims,
                        reader.generation,
                    )?);
                    reader.index = Some(Arc::clone(&index));
                    reader.built_from = Some((version, spec.profile_key));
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

    /// Unload the models now if they are idle (a running pass ends first).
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

    /// The state of the model in use.
    pub fn install_state(&self) -> InstallState {
        self.model_state(self.active_or_default())
    }

    /// Whether `spec` is downloaded, in this service's models folder.
    pub fn model_state(&self, spec: &ModelSpec) -> InstallState {
        install::state(&self.shared.config.models, spec)
    }

    /// Download, verify and activate `spec` (the model in use or the incoming one) on a thread
    /// of its own, then start a pass. `cancel` stops the download, keeping what arrived for the
    /// next attempt.
    pub fn install(
        &self,
        spec: &'static ModelSpec,
        fetcher: Arc<dyn Fetcher>,
        cancel: Arc<AtomicBool>,
        mut progress: impl FnMut(Progress) + Send + 'static,
    ) -> CoreResult<JoinHandle<CoreResult<PathBuf>>> {
        let choice = self.shared.choice()?;
        if choice.active.id != spec.id && choice.incoming.is_none_or(|i| i.id != spec.id) {
            return Err(CoreError::SearchUnavailable(format!(
                "Choose {} before downloading it.",
                spec.name
            )));
        }
        let shared = Arc::clone(&self.shared);
        let commands = self.commands.clone();
        Ok(std::thread::Builder::new()
            .name("kova-model-install".into())
            .spawn(move || {
                let config = &shared.config;
                let loader = Arc::clone(&shared.loader);
                let result = install::install(
                    &config.models,
                    spec,
                    fetcher.as_ref(),
                    &mut |dir| validate_bundle(loader.as_ref(), spec, dir),
                    &mut progress,
                    &cancel,
                );
                if result.is_ok() && !shared.pass_queued.swap(true, Ordering::AcqRel) {
                    let _ = commands.send(Command::Pass);
                }
                result
            })?)
    }

    /// Unload and delete `spec` and every vector made with it. Waits for a running pass to end
    /// (cancelling it first). The incoming model goes with [`Self::cancel_switch`] instead, and the
    /// model in use stays while a switch needs it.
    pub fn remove_model(&self, spec: &'static ModelSpec) -> CoreResult<()> {
        if let Ok(choice) = self.shared.choice() {
            if choice.incoming.is_some_and(|i| i.id == spec.id) {
                return Err(CoreError::SearchUnavailable(
                    "Cancel the switch to remove this model.".into(),
                ));
            }
            if choice.incoming.is_some() && choice.active.id == spec.id {
                return Err(CoreError::SearchUnavailable(
                    "Cancel the switch before removing the model in use.".into(),
                ));
            }
        }
        self.cancel_pass();
        let (reply, answer) = mpsc::channel();
        self.commands
            .send(Command::RemoveModel(spec, reply))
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

/// A loaded model and when it was last used.
struct Loaded {
    model: Box<dyn Embedder>,
    used: Instant,
}

/// The worker's loaded models: at most the one in use and the incoming one.
#[derive(Default)]
struct Models(Vec<Loaded>);

impl Models {
    fn position(&self, spec: &ModelSpec) -> Option<usize> {
        self.0.iter().position(|l| l.model.spec().id == spec.id)
    }

    fn after_unload(&self, shared: &Shared) {
        release_freed_memory();
        if self.0.is_empty() {
            shared.update(|s| s.runtime = Runtime::Unloaded);
        }
    }

    fn unload(&mut self, shared: &Shared, spec: &ModelSpec) {
        if let Some(at) = self.position(spec) {
            shared.update(|s| s.runtime = Runtime::Unloading);
            self.0.remove(at);
            self.after_unload(shared);
            if !self.0.is_empty() {
                shared.update(|s| s.runtime = Runtime::Ready);
            }
        }
    }

    fn unload_all(&mut self, shared: &Shared) {
        if !self.0.is_empty() {
            shared.update(|s| s.runtime = Runtime::Unloading);
            self.0.clear();
            self.after_unload(shared);
        }
    }

    /// Drop models other than `keep` not used for `idle`: while a pass prepares the incoming
    /// model, the one in use stays loaded only while searches need it.
    fn unload_idle(&mut self, shared: &Shared, keep: Option<&ModelSpec>, idle: Duration) {
        let before = self.0.len();
        self.0
            .retain(|l| keep.is_some_and(|k| k.id == l.model.spec().id) || l.used.elapsed() < idle);
        if self.0.len() != before {
            self.after_unload(shared);
        }
    }

    /// The loaded model for `spec`, loading it first if needed.
    fn get(
        &mut self,
        shared: &Shared,
        spec: &'static ModelSpec,
    ) -> CoreResult<&mut (dyn Embedder + 'static)> {
        let at = match self.position(spec) {
            Some(at) => at,
            None => {
                let config = &shared.config;
                let InstallState::Installed { dir } = install::state(&config.models, spec) else {
                    return Err(CoreError::SearchUnavailable(
                        "Photo search is not set up yet.".into(),
                    ));
                };
                let previous = shared
                    .status
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .runtime
                    .clone();
                shared.update(|s| s.runtime = Runtime::Loading);
                match shared.loader.load(spec, &dir, config.threads) {
                    Ok(model) => {
                        self.0.push(Loaded {
                            model,
                            used: Instant::now(),
                        });
                        let runtime = if previous == Runtime::Busy {
                            Runtime::Busy
                        } else {
                            Runtime::Ready
                        };
                        shared.update(|s| s.runtime = runtime);
                    }
                    Err(error) => {
                        shared.update(|s| s.runtime = Runtime::Failed(error.to_string()));
                        return Err(error);
                    }
                }
                self.0.len() - 1
            }
        };
        let loaded = &mut self.0[at];
        loaded.used = Instant::now();
        Ok(loaded.model.as_mut())
    }
}

fn worker(shared: &Shared, commands: &Receiver<Command>) {
    // Linux: nice 10, inherited by threads it starts (the runtime's pool).
    crate::priority::lower_current_thread(crate::priority::SEARCH_NICE);
    let mut models = Models::default();
    loop {
        let command = if models.0.is_empty() {
            commands.recv().unwrap_or(Command::Shutdown)
        } else {
            match commands.recv_timeout(shared.config.idle_unload) {
                Ok(command) => command,
                Err(RecvTimeoutError::Timeout) => Command::Unload,
                Err(RecvTimeoutError::Disconnected) => Command::Shutdown,
            }
        };
        if !matches!(command, Command::Shutdown) {
            serve_idle(shared, &mut models);
        }
        match command {
            Command::Wake => {}
            Command::Pass => {
                shared.pass_queued.store(false, Ordering::Release);
                if shared.stopping.load(Ordering::Relaxed) {
                    continue;
                }
                shared.control.cancel.store(false, Ordering::Relaxed);
                pass(shared, &mut models);
            }
            Command::Unload => models.unload_all(shared),
            Command::RemoveModel(spec, reply) => {
                models.unload(shared, spec);
                let _ = reply.send(delete_model(shared, spec));
            }
            Command::Cleanup => cleanup(shared, &mut models),
            Command::Shutdown => {
                models.unload_all(shared);
                return;
            }
        }
    }
}

/// Delete `spec`'s files and vectors. The caller has unloaded it.
fn delete_model(shared: &Shared, spec: &ModelSpec) -> CoreResult<()> {
    let config = &shared.config;
    install::remove(&config.models, spec)?;
    Catalog::open(&config.catalog)?.remove_profile(spec.profile_key)
}

/// Delete every model the saved choice lists for removal, dropping each line once its model is
/// gone. A failure (another installer holds the models folder) keeps the line for the next pass.
fn cleanup(shared: &Shared, models: &mut Models) {
    let Ok(choice) = shared.choice() else {
        return;
    };
    for spec in choice.remove {
        models.unload(shared, spec);
        let result = delete_model(shared, spec).and_then(|()| {
            let mut slot = shared.choice.lock().unwrap_or_else(PoisonError::into_inner);
            let Ok(current) = &*slot else {
                return Ok(());
            };
            let mut next = current.clone();
            next.remove.retain(|s| s.id != spec.id);
            shared.set_choice(&mut slot, next)
        });
        if let Err(error) = result {
            shared.update(|s| {
                s.last_error = Some(format!("{} could not be removed: {error}", spec.name));
            });
        }
    }
}

/// Make the incoming model the one in use, then delete the old one (model-switching-plan.md
/// §2.5). Saving the choice is the commit point.
fn commit_switch(shared: &Shared, models: &mut Models, incoming: &'static ModelSpec) {
    let committed = {
        let mut slot = shared.choice.lock().unwrap_or_else(PoisonError::into_inner);
        match &*slot {
            Ok(current) if current.incoming.is_some_and(|i| i.id == incoming.id) => {
                let mut next = ModelChoice {
                    active: incoming,
                    incoming: None,
                    remove: current.remove.clone(),
                };
                next.queue_removal(current.active);
                shared.set_choice(&mut slot, next)
            }
            // Cancelled meanwhile.
            _ => return,
        }
    };
    match committed {
        Ok(()) => {
            shared.announce_choice(true);
            cleanup(shared, models);
        }
        Err(error) => {
            shared
                .update(|s| s.last_error = Some(format!("The switch could not be saved: {error}")));
        }
    }
}

/// Embed a waiting query with the model it was asked for, as long as that is still the model in
/// use; otherwise the search starts again with the new one.
fn answer_query(shared: &Shared, models: &mut Models, job: QueryJob) {
    let answer = if shared.choice().is_ok_and(|c| c.active.id == job.spec.id) {
        models
            .get(shared, job.spec)
            .and_then(|model| model.embed_query(&job.text))
    } else {
        Err(CoreError::Cancelled)
    };
    let _ = job.reply.send(answer);
}

/// Answer the inbox while no pass is running.
fn serve_idle(shared: &Shared, models: &mut Models) {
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
        answer_query(shared, models, job);
    }
}

/// The worker's side of a running pass.
struct WorkerHost<'a> {
    shared: &'a Shared,
    models: &'a mut Models,
    /// The model the pass is preparing now.
    current: Option<&'static ModelSpec>,
}

impl PassHost for WorkerHost<'_> {
    /// Answer the inbox from inside a pass, with the pass's catalog (it holds the lease).
    fn serve(&mut self, catalog: &mut Catalog) -> CoreResult<()> {
        let shared = self.shared;
        self.models
            .unload_idle(shared, self.current, shared.config.idle_unload);
        let inbox = shared.take_inbox();
        if !inbox.touched.is_empty() {
            refresh_paths(catalog, &inbox.touched)?;
            // This pass may already be past those folders; check again once it ends.
            shared.queue_pass();
        }
        if let Some(job) = inbox.query {
            answer_query(shared, self.models, job);
        }
        Ok(())
    }

    fn model(&mut self, spec: &'static ModelSpec) -> CoreResult<&mut dyn Embedder> {
        self.current = Some(spec);
        // Shorten the trait object's lifetime from `'static` to this borrow.
        let model: &mut dyn Embedder = self.models.get(self.shared, spec)?;
        Ok(model)
    }

    /// The palette costs a 512 px decode and a few milliseconds of clustering, next to the
    /// model's ~110 ms; a photo whose palette is cached costs one cache read.
    fn photo_embedded(&mut self, path: &Path) {
        if let Some(cache) = &self.shared.config.palettes {
            let _ = ensure_palette(cache, path);
        }
    }
}

fn pass(shared: &Shared, models: &mut Models) {
    let config = &shared.config;
    // The incoming model to make the one in use once this pass is recorded.
    let mut complete = None;
    let result = (|| -> CoreResult<Option<PassReport>> {
        if shared.choice().is_ok_and(|c| !c.remove.is_empty()) {
            cleanup(shared, models);
        }
        let folders = SearchFolders::load(&config.folders)?;
        let mut catalog = Catalog::open(&config.catalog)?;
        let choice = shared.choice()?;
        let paused = shared.control.paused.load(Ordering::Relaxed);
        let incoming = choice.incoming.filter(|spec| shared.installed(spec));
        let specs: Vec<&'static ModelSpec> = [Some(choice.active), incoming]
            .into_iter()
            .flatten()
            .filter(|spec| shared.installed(spec))
            .collect();
        // Paused: forget removed folders, but read no photo and load no model.
        if paused || specs.is_empty() || folders.active_roots().is_empty() {
            prune_unlisted(&mut catalog, &folders.all_paths())?;
            // Nothing to prepare: an incoming model is as complete as it can be.
            if !paused && folders.active_roots().is_empty() {
                complete = incoming;
            }
            return Ok(None);
        }
        shared.update(|s| s.runtime = Runtime::Busy);
        let mut host = WorkerHost {
            shared,
            models: &mut *models,
            current: None,
        };
        let report = run_pass(
            &mut catalog,
            &folders,
            &specs,
            &mut host,
            &shared.control,
            &config.holder,
            &mut |p| shared.update(|s| s.progress = Some(p)),
        );
        let runtime = if models.0.is_empty() {
            Runtime::Unloaded
        } else {
            Runtime::Ready
        };
        shared.update(|s| s.runtime = runtime);
        let report = report?;
        // The incoming model's stage ran to the end: its index is complete.
        complete = incoming;
        Ok(Some(report))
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
    if let Some(incoming) = complete {
        commit_switch(shared, models, incoming);
    }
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
