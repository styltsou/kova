//! The one "All photos" tree session: scan on a background thread, stream the listing over a
//! Tauri channel, re-sort on request, keep it live. Scanning, ordering and watching live in
//! `gallery-core`.

mod dates;
mod live;
mod messages;
mod order;
mod registry;
mod session;

#[cfg(test)]
mod tests;

pub use dates::DateProgress;
pub use registry::{TreeSessions, non_utf8_root, resolve_root};
pub use session::TreeSession;
