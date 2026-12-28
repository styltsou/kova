use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaKind {
    Jpeg,
    Png,
    WebP,
    Gif,
    Bmp,
    Tiff,
    Mp4,
    Mov,
    WebM,
    Mkv,
}

/// Whether this build supports videos: the `video` Cargo feature.
pub const VIDEO_ENABLED: bool = cfg!(feature = "video");

impl MediaKind {
    /// The kind of a file Kova supports, or None. Every scan, command and protocol decides through
    /// this what is media, so in a build without videos ([`VIDEO_ENABLED`]) video files are like
    /// any other file Kova does not show.
    pub fn from_extension(extension: &str) -> Option<Self> {
        let kind = match extension.to_ascii_lowercase().as_str() {
            "jpg" | "jpeg" => Some(Self::Jpeg),
            "png" => Some(Self::Png),
            "webp" => Some(Self::WebP),
            "gif" => Some(Self::Gif),
            "bmp" => Some(Self::Bmp),
            "tif" | "tiff" => Some(Self::Tiff),
            "mp4" | "m4v" => Some(Self::Mp4),
            "mov" => Some(Self::Mov),
            "webm" => Some(Self::WebM),
            "mkv" => Some(Self::Mkv),
            _ => None,
        };
        kind.filter(|kind| VIDEO_ENABLED || !kind.is_video())
    }

    pub fn mime_type(self) -> &'static str {
        match self {
            Self::Jpeg => "image/jpeg",
            Self::Png => "image/png",
            Self::WebP => "image/webp",
            Self::Gif => "image/gif",
            Self::Bmp => "image/bmp",
            Self::Tiff => "image/tiff",
            Self::Mp4 => "video/mp4",
            Self::Mov => "video/quicktime",
            Self::WebM => "video/webm",
            Self::Mkv => "video/x-matroska",
        }
    }

    pub fn is_video(self) -> bool {
        matches!(self, Self::Mp4 | Self::Mov | Self::WebM | Self::Mkv)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileEntry {
    pub path: PathBuf,
    pub name: String,
    pub size: u64,
    pub modified_at_ms: u64,
    pub kind: MediaKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderEntry {
    pub path: PathBuf,
    pub name: String,
    /// Counts are intentionally lazy; scanning a folder must not recurse.
    pub image_count: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderListing {
    pub path: PathBuf,
    pub folders: Vec<FolderEntry>,
    pub images: Vec<FileEntry>,
}

impl FolderListing {
    pub fn is_empty(&self) -> bool {
        self.folders.is_empty() && self.images.is_empty()
    }
}

/// Most files a folder card shows as its preview mosaic.
pub const FOLDER_PREVIEW_LIMIT: usize = 3;

/// Direct-child counts and preview files for a folder card. Computed lazily; the counts are
/// never recursive.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct FolderSummary {
    pub folders: u32,
    /// Supported photos of the folder's own (videos excluded; see [`Self::videos`]).
    pub photos: u32,
    /// Supported videos of the folder's own.
    pub videos: u32,
    /// Up to [`FOLDER_PREVIEW_LIMIT`] files. The folder's own photos, else its own videos (whose
    /// thumbnails cost far more), newest added first (inode change time on Unix; ties by name);
    /// else, for a folder with no media of its own, the first photos (else videos) below it in
    /// the order All photos shows with its defaults.
    pub previews: Vec<FileEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SortKey {
    Name,
    DateTaken,
    Modified,
    Size,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SortDirection {
    Ascending,
    Descending,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SortOptions {
    pub key: SortKey,
    pub direction: SortDirection,
}

impl Default for SortOptions {
    fn default() -> Self {
        Self {
            key: SortKey::Name,
            direction: SortDirection::Ascending,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageMeta {
    pub path: PathBuf,
    /// Width in display orientation, after EXIF orientation is applied.
    pub width: u32,
    /// Height in display orientation, after EXIF orientation is applied.
    pub height: u32,
    pub orientation: u8,
    pub date_taken_ms: Option<i64>,
    /// Video only.
    pub duration_ms: Option<u64>,
    /// Video only: "h264", "hevc", "vp8", "vp9", "av1", or the raw tag.
    pub codec: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SpecialDirs {
    pub pictures: Option<PathBuf>,
    pub screenshots: Option<PathBuf>,
    pub home: Option<PathBuf>,
    pub desktop: Option<PathBuf>,
    pub downloads: Option<PathBuf>,
    pub documents: Option<PathBuf>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_extensions_map_in_every_case_only_in_a_build_with_videos() {
        for (extension, kind) in [
            ("mp4", MediaKind::Mp4),
            ("MP4", MediaKind::Mp4),
            ("m4v", MediaKind::Mp4),
            ("M4V", MediaKind::Mp4),
            ("mov", MediaKind::Mov),
            ("MOV", MediaKind::Mov),
            ("webm", MediaKind::WebM),
            ("WebM", MediaKind::WebM),
            ("mkv", MediaKind::Mkv),
            ("MKV", MediaKind::Mkv),
        ] {
            assert_eq!(
                MediaKind::from_extension(extension),
                VIDEO_ENABLED.then_some(kind),
                "{extension}"
            );
            assert!(kind.is_video());
        }
        assert_eq!(MediaKind::from_extension("avi"), None);
        assert!(!MediaKind::Jpeg.is_video());
        assert!(!MediaKind::Gif.is_video());
    }

    #[test]
    fn video_mime_types() {
        assert_eq!(MediaKind::Mp4.mime_type(), "video/mp4");
        assert_eq!(MediaKind::Mov.mime_type(), "video/quicktime");
        assert_eq!(MediaKind::WebM.mime_type(), "video/webm");
        assert_eq!(MediaKind::Mkv.mime_type(), "video/x-matroska");
    }
}
