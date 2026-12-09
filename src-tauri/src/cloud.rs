//! Cloud accounts (`crates/cloud`): the service and the running sign-in. The IPC commands live
//! in `commands::cloud`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use cloud::{CloudError, CloudResult, CloudService, KeyringStore, OAuthProvider};

/// The Dropbox app key. Public by design (PKCE, no secret), read from the environment at run time
/// first, so a developer can try their own Dropbox app without rebuilding, then at build time.
const DROPBOX_APP_KEY_VAR: &str = "KOVA_DROPBOX_APP_KEY";

fn dropbox_app_key() -> Option<String> {
    std::env::var(DROPBOX_APP_KEY_VAR)
        .ok()
        .or_else(|| option_env!("KOVA_DROPBOX_APP_KEY").map(str::to_owned))
        .map(|key| key.trim().to_owned())
        .filter(|key| !key.is_empty())
}

pub struct CloudState {
    service: Option<Arc<CloudService>>,
    /// The running sign-in's cancel flag. One sign-in at a time.
    signing_in: Mutex<Option<Arc<AtomicBool>>>,
}

impl CloudState {
    /// No network access here: the service only reads the account list when asked.
    pub fn new() -> Self {
        let dropbox = dropbox_app_key()
            .map(|key| Arc::new(cloud::dropbox::Dropbox::new(key)) as Arc<dyn OAuthProvider>);
        let service = CloudService::default_config_dir()
            .map(|dir| {
                Arc::new(CloudService::new(
                    &dir,
                    Arc::new(KeyringStore::new(cloud::KEYRING_SERVICE)),
                    dropbox,
                ))
            })
            .map_err(|error| eprintln!("cloud accounts unavailable: {error}"))
            .ok();
        Self {
            service,
            signing_in: Mutex::new(None),
        }
    }

    pub fn service(&self) -> CloudResult<Arc<CloudService>> {
        self.service
            .clone()
            .ok_or_else(|| CloudError::Storage("no config folder".into()))
    }

    pub fn is_signing_in(&self) -> bool {
        self.lock().is_some()
    }

    /// The cancel flag for a new sign-in, or `None` when one is already running.
    pub fn begin_sign_in(&self) -> Option<Arc<AtomicBool>> {
        let mut slot = self.lock();
        if slot.is_some() {
            return None;
        }
        let cancel = Arc::new(AtomicBool::new(false));
        *slot = Some(cancel.clone());
        Some(cancel)
    }

    pub fn end_sign_in(&self) {
        *self.lock() = None;
    }

    pub fn cancel_sign_in(&self) {
        if let Some(cancel) = self.lock().as_ref() {
            cancel.store(true, Ordering::Relaxed);
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Arc<AtomicBool>>> {
        self.signing_in
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}
