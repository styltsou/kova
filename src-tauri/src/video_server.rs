//! A private HTTP server that streams video files to the webview.
//!
//! WebKitGTK cannot play `<video>` from a custom URI scheme, so `media://` serves photos only
//! and video comes from `http://127.0.0.1:{port}/{token}/{key}` instead (proposal section 4.3).
//!
//! - **Loopback only.** The listener binds `127.0.0.1` on port 0, so the OS picks a free port
//!   and nothing else on the network can connect. The port is never fixed.
//! - **Lazy and short-lived.** It starts on the first [`VideoServer::base_url`] call and stops
//!   after the idle timeout (5 minutes) with no request and nothing in flight. The next call
//!   starts a new listener with a new port and a new token. Connections in progress finish.
//! - **A secret first path segment.** 32 random bytes, hex encoded, change on every start. A
//!   wrong token or a `Host` other than `127.0.0.1:{port}` (DNS rebinding) is a `404`.
//! - **Videos only, validated in `gallery-core`.** The rest of the path is the same base64 key
//!   `media://` uses; it must name a canonical regular file with a video extension.
//! - **Streamed.** A `200` or `206` body is fed from 256 KiB positioned reads, one
//!   `spawn_blocking` call per chunk, through a bounded channel, so a slow client holds no
//!   blocking thread and the file is never buffered whole.
//! - **Quiet errors.** Every error response has an empty body and names no path.

mod activity;
mod body;
mod request;
mod server;

#[cfg(all(test, feature = "video"))]
mod tests;

pub use server::VideoServer;
