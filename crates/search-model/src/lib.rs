//! Runs Kova's local photo-search models and downloads them.
//!
//! gallery-core owns the catalog, the installer's rules and the background worker; this crate
//! supplies the two pieces that need heavy dependencies: [`Loader`] (ONNX Runtime, one
//! implementation per model family) and [`HttpsFetcher`] (the model download).

mod fetch;
mod siglip;

use std::path::Path;
use std::sync::{Mutex, OnceLock, PoisonError};

use gallery_core::retrieval::models::Family;
use gallery_core::retrieval::{Embedder, EmbedderLoader, ModelSpec};
use gallery_core::{CoreError, CoreResult};
use ort::environment::Environment;

pub use fetch::HttpsFetcher;
pub use siglip::Siglip;

pub(crate) fn failed(error: impl std::fmt::Display) -> CoreError {
    CoreError::Internal(format!("search model: {error}"))
}

/// ONNX Runtime allows one environment per process, and it cannot be rebuilt once dropped, so it
/// lives for the process. It holds no model memory: sessions do, and they are dropped on unload.
static ENVIRONMENT: OnceLock<Environment> = OnceLock::new();

fn environment() -> CoreResult<&'static Environment> {
    // Two threads (the worker and an installer's check) must not both try to build it: the
    // second build would fail.
    static BUILDING: Mutex<()> = Mutex::new(());
    let _guard = BUILDING.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(env) = ENVIRONMENT.get() {
        return Ok(env);
    }
    let env = ort::init()
        .with_name("kova-search")
        .build()
        .map_err(failed)?;
    Ok(ENVIRONMENT.get_or_init(|| env))
}

/// Loads installed models.
#[derive(Debug, Default, Clone, Copy)]
pub struct Loader;

impl EmbedderLoader for Loader {
    fn load(
        &self,
        spec: &'static ModelSpec,
        dir: &Path,
        threads: usize,
    ) -> CoreResult<Box<dyn Embedder>> {
        let env = environment()?;
        match spec.family {
            Family::Siglip2 => Ok(Box::new(Siglip::load(env, spec, dir, threads.max(1))?)),
        }
    }
}
