//! Encoded thumbnail bytes: bounded worker pools, a disk cache, a memory LRU, and in-flight
//! deduplication.
//!
//! Photos and videos have a queue and a set of workers each (`queue::Lane`), so a slow video
//! never holds a photo back. Everything else is shared.

mod cache;
mod config;
mod palettes;
mod queue;
mod render;
mod service;

#[cfg(test)]
mod tests;
#[cfg(all(test, feature = "video"))]
mod video_tests;

pub use config::{THUMB_BUCKETS, Thumbnail, ThumbnailConfig};
pub use render::photo_thumbnail_image;
pub use service::ThumbnailService;
// Only the tests build their own stale policy; the service uses the default (or `with_policy`).
#[cfg(test)]
pub(crate) use queue::StalePolicy;
pub(crate) use render::{apply_orientation, render_photo_thumbnail};
