//! Local photo search: starts the background worker with the app (launch catch-up) and stops it
//! on exit. The model runtime is `search-model`; the IPC commands live in `commands::search`.
//!
//! Inert until the user has installed a model and chosen searchable folders: without both, a
//! pass loads nothing and reads no photo.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use gallery_core::CoreError;
use gallery_core::retrieval::models::{self, SIGLIP2_BASE};
use gallery_core::retrieval::{Runtime, SearchService, ServiceConfig, Status};
use tauri::{AppHandle, Emitter, Manager};

use crate::dto::{ApiError, ModelChangedDto, SearchActivityDto};
use crate::state::AppState;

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
        // Indexing also caches each photo's color palette, in the metadata cache.
        let palettes = app
            .try_state::<AppState>()
            .and_then(|state| state.metadata.clone());
        let events = StatusEvents::new(app);
        let service = ServiceConfig::standard(&SIGLIP2_BASE)
            .map(|config| ServiceConfig { palettes, ..config })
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

    pub(crate) fn get(&self) -> Option<Arc<SearchService>> {
        self.service
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub(crate) fn require(&self) -> Result<Arc<SearchService>, ApiError> {
        self.get().ok_or_else(|| {
            ApiError::from(CoreError::SearchUnavailable(
                "AI Search could not start.".into(),
            ))
        })
    }

    pub(crate) fn is_installing(&self) -> bool {
        self.installing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_some()
    }

    pub(crate) fn begin_install(&self, cancel: Arc<AtomicBool>) -> Result<(), ApiError> {
        let mut installing = self
            .installing
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if installing.is_some() {
            return Err(ApiError::from(CoreError::SearchUnavailable(
                "The search model is already downloading.".into(),
            )));
        }
        *installing = Some(cancel);
        Ok(())
    }

    pub(crate) fn finish_install(&self) {
        *self
            .installing
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = None;
    }

    pub(crate) fn cancel_install(&self) {
        if let Some(cancel) = self
            .installing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
        {
            cancel.store(true, Ordering::Relaxed);
        }
    }

    /// Stop admitting work, end a running pass at the next photo, unload, join.
    pub fn shutdown(&self) {
        self.cancel_install();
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
        let switched = last
            .as_ref()
            .is_some_and(|(_, previous)| previous.switches != activity.switches);
        if switched && let Some(model) = models::by_id(activity.active_model) {
            let _ = self.app.emit(
                "search-model-changed",
                &ModelChangedDto {
                    id: model.id,
                    name: model.name,
                },
            );
        }
        if due {
            let _ = self.app.emit("search-status", &activity);
            *last = Some((Instant::now(), activity));
        }
    }
}
