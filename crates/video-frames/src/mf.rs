//! Windows backend: the Shell thumbnail cache and Media Foundation.
//!
//! One source reader per request:
//!
//! ```text
//! IMFSourceReader (media source -> decoder -> video processor) -> one RGB32 sample
//! ```
//!
//! The video processor ("advanced video processing") converts to RGB32 and scales to the output
//! size we name. Rotation is switched off in it and applied here (`pixels::rotate_clockwise`), so
//! it happens exactly once whatever the processor's default is. Audio streams are deselected, so
//! nothing is read or decoded for them.
//!
//! Decoding is tried on the GPU first (a shared D3D11 device) and again in software if that fails
//! for any reason other than cancel or the deadline.
//!
//! Cancel and the deadline: `ReadSample`, opening and seeking are blocking calls that cannot be
//! interrupted (a stalled share can hold them for a long time). So each request runs on its own
//! short-lived thread, and the caller waits for it while watching `cancel`. On cancel or timeout
//! the caller returns at once; the thread stops at its next check and releases its objects.

mod backend;
mod frame;
mod gpu;
mod reader;
mod shell;

pub(crate) use backend::backend;
