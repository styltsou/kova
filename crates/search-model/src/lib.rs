//! Runs Kova's local photo-search models and downloads them.
//!
//! gallery-core owns the catalog, the installer's rules and the background worker; this crate
//! supplies the two pieces that need heavy dependencies: [`Loader`] (ONNX Runtime, one
//! implementation per model family) and [`HttpsFetcher`] (the model download).

mod fetch;
mod gemma;
mod siglip;

use std::path::Path;
use std::sync::{Mutex, OnceLock, PoisonError};

use gallery_core::retrieval::models::Family;
use gallery_core::retrieval::{Embedder, EmbedderLoader, ModelSpec};
use gallery_core::{CoreError, CoreResult};
use ort::environment::Environment;
use ort::session::Session;
use ort::session::builder::GraphOptimizationLevel;

pub use fetch::HttpsFetcher;
pub use gemma::{Gemma, ImageInput};
pub use siglip::Siglip;

pub(crate) fn failed(error: impl std::fmt::Display) -> CoreError {
    CoreError::Internal(format!("search model: {error}"))
}

/// A CPU session for one graph, capped at `threads`.
pub(crate) fn session(env: &Environment, path: &Path, threads: usize) -> CoreResult<Session> {
    Session::builder(env)
        .map_err(failed)?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(failed)?
        .with_intra_threads(threads)
        .map_err(failed)?
        .with_inter_threads(1)
        .map_err(failed)?
        // Spinning keeps idle pool threads busy-waiting for the next run: wasted CPU for a
        // background job that yields to browsing between photos.
        .with_intra_op_spinning(false)
        .map_err(failed)?
        .commit_from_file(path)
        .map_err(failed)
}

/// `v` scaled to unit length (unchanged when it is all zeros; storage rejects those).
pub(crate) fn normalized(mut v: Vec<f32>) -> Vec<f32> {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0.0 {
        v.iter_mut().for_each(|x| *x /= norm);
    }
    v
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
            Family::EmbeddingGemma2 { soft_tokens } => Ok(Box::new(Gemma::load(
                env,
                spec,
                dir,
                soft_tokens,
                threads.max(1),
            )?)),
        }
    }
}
