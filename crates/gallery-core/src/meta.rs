//! File metadata and the cache it is served from: reading one file, the SQLite cache (metadata
//! and palettes), and the bulk loaders the UI and the tree session call.

mod cache;
mod load;
mod read;

#[cfg(test)]
mod tests;

pub use cache::{CachedMeta, MetadataCache, StoredPalette, modified_at_ms};
pub use load::{load_metadata, load_metadata_parallel, load_metadata_with_progress};
pub use read::read_meta;
