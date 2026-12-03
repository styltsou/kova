//! Video container metadata. Reads headers only; never decodes.

use std::path::Path;

use crate::error::{CoreError, CoreResult};
use crate::model::MediaKind;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoInfo {
    pub duration_ms: Option<u64>,
    /// Displayed size, rotation applied.
    pub width: u32,
    pub height: u32,
    /// 0, 90, 180 or 270, clockwise, as stored in the file.
    pub rotation: u16,
    /// `None` for 0 or anything before 1990-01-01.
    pub created_ms: Option<i64>,
    pub codec: Option<String>,
}

/// Reads headers only: never decodes, reads at most a few hundred KB. Dispatches on `kind`.
/// Not implemented yet (task T3).
pub fn read_video_info(_path: &Path, _kind: MediaKind) -> CoreResult<VideoInfo> {
    Err(CoreError::UnsupportedFormat(
        "video metadata is not available yet".into(),
    ))
}
