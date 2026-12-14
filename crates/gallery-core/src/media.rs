//! Original-file access for the viewer's `media://` protocol.
//!
//! Ordinary images are served byte-for-byte: the webview decodes and displays them, which also
//! applies EXIF orientation. Two kinds need a *rendition* instead: TIFF (webviews cannot show
//! it) and images whose long edge exceeds [`MAX_NATIVE_EDGE`] (decoding a 100 MP JPEG inside the
//! webview can stall the UI). A rendition is decoded here, rotated upright, downscaled to fit,
//! and re-encoded. Everything is validated at this boundary: the key must decode to an absolute
//! path that canonicalizes to a regular file with a supported image extension.
//!
//! Videos never come through here as bytes. [`open_video`] validates one and returns a
//! [`VideoReader`] for positioned reads; the local video server in `src-tauri` streams them.

mod key;
mod photo;
mod range;
mod service;
mod validate;
mod video;

#[cfg(test)]
mod tests;

pub use key::decode_key;
pub use photo::{MAX_NATIVE_EDGE, MediaFile, RENDITION_MIN_EDGE, read_media};
pub use range::{ByteRange, Unsatisfiable, parse_range};
pub use service::MediaService;
pub use validate::{MAX_MEDIA_BYTES, VideoFile, validate_video};
pub use video::{VideoReader, open_video};
