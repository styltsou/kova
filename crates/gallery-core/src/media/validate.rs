//! What may be opened at all: a canonical regular file with a supported extension, and the size
//! limits that apply to reading one whole.

use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{CoreError, CoreResult};
use crate::model::MediaKind;
use crate::scan::canonicalize_file;

/// Original files larger than this are refused instead of being read into memory.
pub const MAX_MEDIA_BYTES: u64 = 512 * 1024 * 1024;
pub(super) struct Validated {
    pub(super) path: PathBuf,
    pub(super) kind: MediaKind,
    pub(super) size: u64,
}

pub(super) fn validate(path: &Path) -> CoreResult<Validated> {
    let canonical = canonicalize_file(path)?;

    let kind = canonical
        .extension()
        .and_then(|extension| extension.to_str())
        .and_then(MediaKind::from_extension)
        .ok_or_else(|| CoreError::UnsupportedFormat("not a supported image extension".into()))?;

    let size = fs::metadata(&canonical)?.len();
    // Videos are never read whole, so the in-memory cap does not apply to them.
    if !kind.is_video() && size > MAX_MEDIA_BYTES {
        return Err(CoreError::UnsupportedFormat(
            "file is too large to open".into(),
        ));
    }

    Ok(Validated {
        path: canonical,
        kind,
        size,
    })
}

/// A validated video: a canonical regular file with a video extension.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoFile {
    pub path: PathBuf,
    /// Size at validation time. [`VideoReader::total`] is the size of the opened file.
    pub size: u64,
    pub mime: &'static str,
}

/// Validate a path that must be a video (as opposed to the image paths above): it must
/// canonicalize to a regular file with a video extension. The image size cap does not apply.
pub fn validate_video(path: &Path) -> CoreResult<VideoFile> {
    let file = validate(path)?;
    if !file.kind.is_video() {
        return Err(CoreError::UnsupportedFormat("not a video".into()));
    }
    Ok(VideoFile {
        path: file.path,
        size: file.size,
        mime: file.kind.mime_type(),
    })
}
pub(super) fn refuse_whole_video(file: &Validated) -> CoreResult<()> {
    if file.kind.is_video() {
        return Err(CoreError::UnsupportedFormat(
            "videos are streamed in ranges, not read whole".into(),
        ));
    }
    Ok(())
}
