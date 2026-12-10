//! Local photo search: the catalog of searchable photos and its upkeep (T3), model installation
//! and the background worker (T4).
//!
//! Search preparation is disposable and never touches photos: the catalog lives in the cache
//! directory, the list of searchable folders in the config directory, and files are only read.
//! See `docs/proposals/local-retrieval/` for the design and `t2-results.md` for the storage
//! decisions this follows.

pub mod catalog;
pub mod choice;
pub mod embed;
pub mod folders;
pub mod identify;
pub mod index;
pub mod install;
pub mod models;
pub mod names;
pub mod pathkey;
pub mod reconcile;
pub mod search;
pub mod service;
pub mod vector;
pub mod walk;

#[cfg(test)]
mod switch_tests;
#[cfg(test)]
mod t4_tests;
#[cfg(test)]
mod t5_tests;
#[cfg(test)]
mod tests;

pub use catalog::{Catalog, Counts, EmbeddingWork, Identified, Observation, WorkItem};
pub use choice::ModelChoice;
pub use embed::{Embedder, EmbedderLoader, Prepared};
pub use folders::{AddOutcome, SearchFolder, SearchFolders};
pub use identify::{HashOutcome, IdentifyReport, hash_file, identify_pending};
pub use index::{Control, ForegroundGate, PassHost, PassProgress, PassReport, Stage, run_pass};
pub use install::{Fetcher, InstallState, Phase, Progress, Response};
pub use models::{MODELS, ModelSpec};
pub use names::{NameHit, NameMatch, NameResults};
pub use reconcile::{
    FolderCheck, ReconcileReport, check_folders, prune_unlisted, reconcile_root, refresh_paths,
};
pub use search::{Coverage, CoverageKind, FolderCoverage, FolderState, Hit, Scope, Snapshot};
pub use service::{ModelProgress, Runtime, SearchService, ServiceConfig, Status, UseOutcome};
pub use walk::{Limits, Walk, walk};
