//! Local photo search: starts the background worker with the app (launch catch-up), adapts the
//! `gallery_core::retrieval` service to commands and events, and stops it on exit. The model
//! runtime is `search-model`.
//!
//! Inert until the user has installed a model and chosen searchable folders: without both, a
//! pass loads nothing and reads no photo.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use gallery_core::retrieval::models::SIGLIP2_BASE;
use gallery_core::retrieval::{
    AddOutcome, Coverage, CoverageKind, FolderState, Hit, InstallState, NameResults, Phase,
    Progress, Runtime, SearchService, ServiceConfig, Snapshot, Stage, Status,
};
use gallery_core::{CoreError, MediaKind};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, State};

use crate::dto::{ApiError, kind_str};

type ApiResult<T> = Result<T, ApiError>;

/// At most this often while a pass is running; changes of state are sent at once.
const STATUS_EVENT_INTERVAL: Duration = Duration::from_millis(250);

pub struct SearchState {
    service: Mutex<Option<Arc<SearchService>>>,
    /// The running model download's cancel flag.
    installing: Mutex<Option<Arc<AtomicBool>>>,
}

impl SearchState {
    /// Start the worker and ask for a catch-up pass. A failure to start only disables search.
    pub fn start(app: AppHandle) -> Self {
        let events = StatusEvents::new(app);
        let service = ServiceConfig::standard(&SIGLIP2_BASE)
            .and_then(|config| {
                SearchService::start(config, Arc::new(search_model::Loader), move |status| {
                    events.send(status)
                })
            })
            .map_err(|error| eprintln!("photo search unavailable: {error}"))
            .ok()
            .map(Arc::new);
        if let Some(service) = &service {
            service.request_pass();
        }
        Self {
            service: Mutex::new(service),
            installing: Mutex::new(None),
        }
    }

    /// Thumbnail and viewer requests: indexing waits until browsing has been quiet a moment.
    pub fn touch(&self) {
        if let Some(service) = self.get() {
            service.foreground().touch();
        }
    }

    /// Kova saved, trashed or restored these files.
    pub fn files_changed(&self, paths: Vec<PathBuf>) {
        if let Some(service) = self.get() {
            service.files_changed(paths);
        }
    }

    fn get(&self) -> Option<Arc<SearchService>> {
        self.service
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn require(&self) -> ApiResult<Arc<SearchService>> {
        self.get().ok_or_else(|| {
            ApiError::from(CoreError::SearchUnavailable(
                "Photo search could not start.".into(),
            ))
        })
    }

    /// Stop admitting work, end a running pass at the next photo, unload, join.
    pub fn shutdown(&self) {
        if let Some(cancel) = self
            .installing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
        {
            cancel.store(true, Ordering::Relaxed);
        }
        let service = self
            .service
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(service) = service {
            match Arc::try_unwrap(service) {
                Ok(service) => service.shutdown(),
                // A command or protocol handler still holds it for a moment: cancelling is
                // enough; the last reference joins the worker when it drops.
                Err(service) => service.cancel_pass(),
            }
        }
    }
}

/// Sends `search-status` events: counts and states only, never paths.
struct StatusEvents {
    app: AppHandle,
    last: Mutex<Option<(Instant, SearchActivityDto)>>,
}

impl StatusEvents {
    fn new(app: AppHandle) -> Self {
        Self {
            app,
            last: Mutex::new(None),
        }
    }

    fn send(&self, status: &Status) {
        if let Runtime::Failed(error) = &status.runtime {
            eprintln!("photo search: the model failed to load: {error}");
        }
        let activity = SearchActivityDto::from(status);
        let mut last = self.last.lock().unwrap_or_else(PoisonError::into_inner);
        let due = match last.as_ref() {
            None => true,
            Some((at, previous)) => {
                !previous.same_state(&activity) || at.elapsed() >= STATUS_EVENT_INTERVAL
            }
        };
        if due {
            let _ = self.app.emit("search-status", &activity);
            *last = Some((Instant::now(), activity));
        }
    }
}

// --- DTOs -----------------------------------------------------------------------------------

/// What the worker is doing. Sent as the `search-status` event and inside [`SearchStatusDto`].
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchActivityDto {
    /// unloaded | loading | ready | busy | unloading | failed
    pub runtime: &'static str,
    pub runtime_error: Option<String>,
    pub paused: bool,
    pub progress: Option<PassProgressDto>,
    pub last_error: Option<String>,
}

impl SearchActivityDto {
    /// Everything but the running counts.
    fn same_state(&self, other: &Self) -> bool {
        self.runtime == other.runtime
            && self.runtime_error == other.runtime_error
            && self.paused == other.paused
            && self.last_error == other.last_error
            && self.progress.as_ref().map(|p| p.stage) == other.progress.as_ref().map(|p| p.stage)
    }
}

impl From<&Status> for SearchActivityDto {
    fn from(status: &Status) -> Self {
        let (runtime, runtime_error) = match &status.runtime {
            Runtime::Unloaded => ("unloaded", None),
            Runtime::Loading => ("loading", None),
            Runtime::Ready => ("ready", None),
            Runtime::Busy => ("busy", None),
            Runtime::Unloading => ("unloading", None),
            Runtime::Failed(error) => ("failed", Some(error.clone())),
        };
        Self {
            runtime,
            runtime_error,
            paused: status.paused,
            progress: status.progress.map(|p| PassProgressDto {
                stage: match p.stage {
                    Stage::Checking => "checking",
                    Stage::Identifying => "identifying",
                    Stage::Embedding => "embedding",
                },
                ready: p.ready,
                total: p.total,
            }),
            last_error: status.last_error.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PassProgressDto {
    /// checking | identifying | embedding
    pub stage: &'static str,
    pub ready: u64,
    pub total: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchModelDto {
    pub id: &'static str,
    pub label: &'static str,
    pub size_bytes: u64,
    pub license: &'static str,
    pub attribution: &'static str,
    /// absent | partial | installed | damaged
    pub state: &'static str,
    /// For `partial`: what a resumed download keeps.
    pub downloaded_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchFolderDto {
    pub path: String,
    pub paused: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderCoverageDto {
    pub path: String,
    /// ready | paused | unavailable
    pub state: &'static str,
    pub last_complete_check_ms: Option<i64>,
    pub last_check_incomplete: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverageDto {
    /// full | partial | none: whether the scope's folders are all ready to search.
    pub kind: &'static str,
    /// Photos with a vector: what a search looks at.
    pub searched: u64,
    /// Photos still being prepared.
    pub waiting: u64,
    /// Photos that could not be prepared.
    pub unusable: u64,
    pub folders: Vec<FolderCoverageDto>,
}

impl From<Coverage> for CoverageDto {
    fn from(coverage: Coverage) -> Self {
        Self {
            kind: match coverage.kind {
                CoverageKind::Full => "full",
                CoverageKind::Partial => "partial",
                CoverageKind::None => "none",
            },
            searched: coverage.searched,
            waiting: coverage.waiting,
            unusable: coverage.unusable,
            folders: coverage
                .folders
                .into_iter()
                .filter_map(|folder| {
                    Some(FolderCoverageDto {
                        path: folder.path.to_str()?.to_owned(),
                        state: match folder.state {
                            FolderState::Ready => "ready",
                            FolderState::Paused => "paused",
                            FolderState::Unavailable => "unavailable",
                        },
                        last_complete_check_ms: folder.last_complete_check_ms,
                        last_check_incomplete: folder.last_check_incomplete,
                    })
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchStatusDto {
    pub model: SearchModelDto,
    pub activity: SearchActivityDto,
    pub folders: Vec<SearchFolderDto>,
    pub coverage: CoverageDto,
    pub installing: bool,
}

/// A result: a file entry (like a grid tile) with its score.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHitDto {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified_at_ms: u64,
    pub kind: &'static str,
    pub score: f32,
    /// The score reaches the active model's close-match floor.
    pub close: bool,
}

fn hit_dto(hit: Hit) -> Option<SearchHitDto> {
    let path = hit.path.to_str()?.to_owned();
    let name = hit.path.file_name()?.to_str()?.to_owned();
    let kind = MediaKind::from_extension(hit.path.extension()?.to_str()?)?;
    Some(SearchHitDto {
        path,
        name,
        size: hit.size,
        modified_at_ms: hit.modified_ms,
        kind: kind_str(kind),
        score: hit.score,
        close: hit.close,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NameHitDto {
    pub path: String,
    pub name: String,
    /// The whole name, its start, or a word in it: ranked above photos found by meaning.
    pub strong: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NameFileDto {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified_at_ms: u64,
    pub kind: &'static str,
    pub strong: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NameResultsDto {
    pub folders: Vec<NameHitDto>,
    pub files: Vec<NameFileDto>,
}

impl From<NameResults> for NameResultsDto {
    fn from(results: NameResults) -> Self {
        Self {
            folders: results
                .folders
                .into_iter()
                .filter_map(|hit| {
                    Some(NameHitDto {
                        name: hit.path.file_name()?.to_str()?.to_owned(),
                        path: hit.path.to_str()?.to_owned(),
                        strong: hit.grade.is_strong(),
                    })
                })
                .collect(),
            files: results
                .files
                .into_iter()
                .filter_map(|hit| {
                    let kind = MediaKind::from_extension(hit.path.extension()?.to_str()?)?;
                    Some(NameFileDto {
                        name: hit.path.file_name()?.to_str()?.to_owned(),
                        path: hit.path.to_str()?.to_owned(),
                        size: hit.size,
                        modified_at_ms: hit.modified_ms,
                        kind: kind_str(kind),
                        strong: hit.grade.is_strong(),
                    })
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResultsDto {
    pub request: u64,
    pub query: String,
    /// Changes whenever the searched index was rebuilt.
    pub generation: u64,
    pub hits: Vec<SearchHitDto>,
    /// Results dropped because the file changed or disappeared since it was prepared.
    pub stale_skipped: u32,
    /// Too many results were stale to fill the page; a later search may find more.
    pub validation_exhausted: bool,
    pub coverage: CoverageDto,
}

impl From<Snapshot> for SearchResultsDto {
    fn from(snapshot: Snapshot) -> Self {
        Self {
            request: snapshot.request,
            query: snapshot.query,
            generation: snapshot.generation,
            hits: snapshot.hits.into_iter().filter_map(hit_dto).collect(),
            stale_skipped: snapshot.stale_skipped,
            validation_exhausted: snapshot.validation_exhausted,
            coverage: snapshot.coverage.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AddFolderOutcomeDto {
    /// `covers`: listed folders inside the new one, now searched through it.
    Added {
        path: String,
        covers: Vec<String>,
    },
    /// Already inside a listed folder, which keeps searching it.
    AddedCovered {
        path: String,
        covered_by: String,
    },
    AlreadyListed {
        path: String,
    },
}

fn lossy(path: PathBuf) -> String {
    path.to_string_lossy().into_owned()
}

impl From<AddOutcome> for AddFolderOutcomeDto {
    fn from(outcome: AddOutcome) -> Self {
        match outcome {
            AddOutcome::Added { path, covers } => Self::Added {
                path: lossy(path),
                covers: covers.into_iter().map(lossy).collect(),
            },
            AddOutcome::AddedCovered { path, covered_by } => Self::AddedCovered {
                path: lossy(path),
                covered_by: lossy(covered_by),
            },
            AddOutcome::AlreadyListed { path } => Self::AlreadyListed { path: lossy(path) },
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgressDto {
    /// downloading | verifying | activating
    pub phase: &'static str,
    pub done_bytes: u64,
    pub total_bytes: u64,
}

impl From<Progress> for InstallProgressDto {
    fn from(progress: Progress) -> Self {
        Self {
            phase: match progress.phase {
                Phase::Downloading => "downloading",
                Phase::Verifying => "verifying",
                Phase::Activating => "activating",
            },
            done_bytes: progress.done_bytes,
            total_bytes: progress.total_bytes,
        }
    }
}

// --- Commands -------------------------------------------------------------------------------

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, CoreError> + Send + 'static,
) -> ApiResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| ApiError {
            code: "internal".into(),
            message: "search task failed".into(),
        })?
        .map_err(ApiError::from)
}

/// Model, folders, coverage and what the worker is doing.
#[tauri::command]
pub async fn search_status(state: State<'_, SearchState>) -> ApiResult<SearchStatusDto> {
    let service = state.require()?;
    let installing = state
        .installing
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .is_some();
    blocking(move || {
        let spec = service.config().model;
        let (model_state, downloaded_bytes) = match service.install_state() {
            InstallState::Absent => ("absent", 0),
            InstallState::Partial { downloaded } => ("partial", downloaded),
            InstallState::Installed { .. } => ("installed", 0),
            InstallState::Damaged => ("damaged", 0),
        };
        Ok(SearchStatusDto {
            model: SearchModelDto {
                id: spec.id,
                label: spec.label,
                size_bytes: spec.total_bytes(),
                license: spec.license,
                attribution: spec.attribution,
                state: model_state,
                downloaded_bytes,
            },
            activity: SearchActivityDto::from(&service.status()),
            folders: service
                .folders()?
                .into_iter()
                .map(|folder| SearchFolderDto {
                    path: lossy(folder.path),
                    paused: folder.paused,
                })
                .collect(),
            coverage: service.coverage()?.into(),
            installing,
        })
    })
    .await
}

/// Search `folder` and its subfolders (all searchable folders when absent). `request` must grow
/// with every search the page sends; an older one still running ends with `cancelled`.
#[tauri::command]
pub async fn search_photos(
    state: State<'_, SearchState>,
    request: u64,
    query: String,
    folder: Option<String>,
    limit: usize,
) -> ApiResult<SearchResultsDto> {
    let service = state.require()?;
    blocking(move || {
        service
            .search(request, &query, folder.as_deref().map(Path::new), limit)
            .map(SearchResultsDto::from)
    })
    .await
}

/// Photos and folders by name, in `folder` and its subfolders or (without one) across every
/// searchable folder. Needs no model; answers at once.
#[tauri::command]
pub async fn search_names(
    state: State<'_, SearchState>,
    query: String,
    folder: Option<String>,
    limit: usize,
) -> ApiResult<NameResultsDto> {
    let service = state.require()?;
    blocking(move || {
        service
            .find_names(&query, folder.as_deref().map(Path::new), limit)
            .map(NameResultsDto::from)
    })
    .await
}

/// Withdraw a search (and every older one) the page no longer wants.
#[tauri::command]
pub fn cancel_search(state: State<'_, SearchState>, request: u64) {
    if let Some(service) = state.get() {
        service.cancel_search(request);
    }
}

#[tauri::command]
pub async fn search_add_folder(
    state: State<'_, SearchState>,
    path: String,
) -> ApiResult<AddFolderOutcomeDto> {
    let service = state.require()?;
    blocking(move || {
        service
            .add_folder(Path::new(&path))
            .map(AddFolderOutcomeDto::from)
    })
    .await
}

/// Returns false when the folder was not listed.
#[tauri::command]
pub async fn search_remove_folder(state: State<'_, SearchState>, path: String) -> ApiResult<bool> {
    let service = state.require()?;
    blocking(move || service.remove_folder(Path::new(&path))).await
}

/// Pause or resume preparing one folder; it stays searchable as it is.
#[tauri::command]
pub async fn search_set_folder_paused(
    state: State<'_, SearchState>,
    path: String,
    paused: bool,
) -> ApiResult<bool> {
    let service = state.require()?;
    blocking(move || service.set_folder_paused(Path::new(&path), paused)).await
}

/// Pause or resume all background preparation. Searching keeps working while paused.
#[tauri::command]
pub fn search_set_paused(state: State<'_, SearchState>, paused: bool) -> ApiResult<()> {
    let service = state.require()?;
    if paused {
        service.pause();
    } else {
        service.resume();
    }
    Ok(())
}

/// Check the searchable folders for changes now.
#[tauri::command]
pub fn search_check_now(state: State<'_, SearchState>) -> ApiResult<()> {
    state.require()?.request_pass();
    Ok(())
}

/// Download, verify and activate the search model, reporting progress, then start preparing.
/// Resolves when the model is installed; `search_cancel_install` ends it with `cancelled`,
/// keeping what was downloaded.
#[tauri::command]
pub async fn search_install_model(
    state: State<'_, SearchState>,
    on_progress: Channel<InstallProgressDto>,
) -> ApiResult<()> {
    let service = state.require()?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut installing = state
            .installing
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if installing.is_some() {
            return Err(ApiError::from(CoreError::SearchUnavailable(
                "The search model is already downloading.".into(),
            )));
        }
        *installing = Some(Arc::clone(&cancel));
    }
    let result = blocking(move || {
        let worker = service.install(
            Arc::new(search_model::HttpsFetcher::default()),
            cancel,
            move |progress| {
                let _ = on_progress.send(progress.into());
            },
        )?;
        worker
            .join()
            .map_err(|_| CoreError::Internal("the model download stopped unexpectedly".into()))?
            .map(|_| ())
    })
    .await;
    *state
        .installing
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = None;
    result
}

#[tauri::command]
pub fn search_cancel_install(state: State<'_, SearchState>) {
    if let Some(cancel) = state
        .installing
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .as_ref()
    {
        cancel.store(true, Ordering::Relaxed);
    }
}

/// Delete the model and everything prepared with it. Folder choices are kept.
#[tauri::command]
pub async fn search_remove_model(state: State<'_, SearchState>) -> ApiResult<()> {
    let service = state.require()?;
    if state
        .installing
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .is_some()
    {
        return Err(ApiError::from(CoreError::SearchUnavailable(
            "Wait for the download to finish or cancel it first.".into(),
        )));
    }
    blocking(move || service.remove_model()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The shape `AddFolderOutcome` in `src/types/search.ts` expects.
    #[test]
    fn add_folder_outcomes_use_camel_case_names() {
        let outcome = AddFolderOutcomeDto::from(AddOutcome::AddedCovered {
            path: PathBuf::from("/photos/trips"),
            covered_by: PathBuf::from("/photos"),
        });
        assert_eq!(
            serde_json::to_value(outcome).unwrap(),
            serde_json::json!({
                "kind": "addedCovered",
                "path": "/photos/trips",
                "coveredBy": "/photos",
            })
        );
    }
}
