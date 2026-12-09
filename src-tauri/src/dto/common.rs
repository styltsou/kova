//! The error shape every command returns, and shared conversions.

use gallery_core::{CoreError, MediaKind};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiError {
    pub code: String,
    pub message: String,
}

impl From<CoreError> for ApiError {
    fn from(error: CoreError) -> Self {
        Self {
            code: error.code().as_str().to_string(),
            message: error.user_message(),
        }
    }
}

pub(crate) fn kind_str(kind: MediaKind) -> &'static str {
    match kind {
        MediaKind::Jpeg => "jpeg",
        MediaKind::Png => "png",
        MediaKind::WebP => "webp",
        MediaKind::Gif => "gif",
        MediaKind::Bmp => "bmp",
        MediaKind::Tiff => "tiff",
        MediaKind::Mp4 => "mp4",
        MediaKind::Mov => "mov",
        MediaKind::WebM => "webm",
        MediaKind::Mkv => "mkv",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_kinds_serialize_to_their_lowercase_names() {
        assert_eq!(kind_str(MediaKind::Mp4), "mp4");
        assert_eq!(kind_str(MediaKind::Mov), "mov");
        assert_eq!(kind_str(MediaKind::WebM), "webm");
        assert_eq!(kind_str(MediaKind::Mkv), "mkv");
    }
}
