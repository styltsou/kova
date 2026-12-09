use gallery_core::{
    CoreError, CoreResult, CropRect, EditState, ExifDetails, FileEntry, FolderEntry, FolderListing,
    FolderSummary, ImageMeta, MediaKind, SaveMode, SortDirection, SortKey, SortOptions,
    SpecialDirs, Transform, TreeImage, TreeSort,
};
use serde::{Deserialize, Serialize};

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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpecialDirsDto {
    pub pictures: Option<String>,
    pub screenshots: Option<String>,
    pub home: Option<String>,
    pub desktop: Option<String>,
    pub downloads: Option<String>,
    pub documents: Option<String>,
}

impl From<SpecialDirs> for SpecialDirsDto {
    fn from(dirs: SpecialDirs) -> Self {
        Self {
            pictures: path_string(dirs.pictures),
            screenshots: path_string(dirs.screenshots),
            home: path_string(dirs.home),
            desktop: path_string(dirs.desktop),
            downloads: path_string(dirs.downloads),
            documents: path_string(dirs.documents),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntryDto {
    pub path: String,
    pub name: String,
    pub image_count: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSummaryDto {
    pub folder_count: u32,
    pub image_count: u32,
    /// The files the card previews; each loads through `thumb://` like any grid tile.
    pub previews: Vec<FileEntryDto>,
}

impl From<FolderSummary> for FolderSummaryDto {
    fn from(summary: FolderSummary) -> Self {
        Self {
            folder_count: summary.folders,
            image_count: summary.images,
            previews: summary.previews.into_iter().filter_map(file_dto).collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntryDto {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified_at_ms: u64,
    pub kind: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderListingDto {
    pub path: String,
    pub folders: Vec<FolderEntryDto>,
    pub images: Vec<FileEntryDto>,
}

impl FolderListingDto {
    pub fn from_core(listing: FolderListing) -> CoreResult<Self> {
        let path = listing
            .path
            .to_str()
            .ok_or_else(|| CoreError::InvalidPath("folder path is not UTF-8".into()))?
            .to_string();

        let folders = listing.folders.into_iter().filter_map(folder_dto).collect();
        let images = listing.images.into_iter().filter_map(file_dto).collect();

        Ok(Self {
            path,
            folders,
            images,
        })
    }
}

fn folder_dto(folder: FolderEntry) -> Option<FolderEntryDto> {
    Some(FolderEntryDto {
        path: folder.path.to_str()?.to_string(),
        name: folder.name,
        image_count: folder.image_count,
    })
}

fn file_dto(file: FileEntry) -> Option<FileEntryDto> {
    Some(FileEntryDto {
        path: file.path.to_str()?.to_string(),
        name: file.name,
        size: file.size,
        modified_at_ms: file.modified_at_ms,
        kind: kind_str(file.kind),
    })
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageMetaDto {
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub orientation: u8,
    pub date_taken_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codec: Option<String>,
}

impl ImageMetaDto {
    pub fn from_core(meta: ImageMeta) -> Option<Self> {
        Some(Self {
            path: meta.path.to_str()?.to_string(),
            width: meta.width,
            height: meta.height,
            orientation: meta.orientation,
            date_taken_ms: meta.date_taken_ms,
            duration_ms: meta.duration_ms,
            codec: meta.codec,
        })
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SortOptionsDto {
    pub key: String,
    pub direction: String,
}

impl Default for SortOptionsDto {
    fn default() -> Self {
        Self {
            key: "name".into(),
            direction: "asc".into(),
        }
    }
}

impl SortOptionsDto {
    pub fn to_core(&self) -> CoreResult<SortOptions> {
        let key = match self.key.as_str() {
            "name" => SortKey::Name,
            "dateTaken" => SortKey::DateTaken,
            "modified" => SortKey::Modified,
            "size" => SortKey::Size,
            _ => return Err(CoreError::InvalidPath("unknown sort key".into())),
        };
        let direction = match self.direction.as_str() {
            "asc" | "ascending" => SortDirection::Ascending,
            "desc" | "descending" => SortDirection::Descending,
            _ => return Err(CoreError::InvalidPath("unknown sort direction".into())),
        };
        Ok(SortOptions { key, direction })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderErrorDto {
    pub path: String,
    pub error: ApiError,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataProgressDto {
    pub completed: usize,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbProgressDto {
    pub pending: usize,
}

fn path_string(path: Option<std::path::PathBuf>) -> Option<String> {
    path.and_then(|path| path.to_str().map(str::to_string))
}

/// A file that was moved or changed, with the opaque token that undoes it. The token is issued
/// by Rust and only means something to Rust's recovery ledger.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoableDto {
    pub path: String,
    pub token: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileFailureDto {
    pub path: String,
    pub error: ApiError,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashOutcomeDto {
    pub trashed: Vec<UndoableDto>,
    pub failed: Vec<FileFailureDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MovedDto {
    pub path: String,
    pub new_path: String,
    pub token: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopiedDto {
    pub path: String,
    pub new_path: String,
    pub token: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyOutcomeDto {
    pub copied: Vec<CopiedDto>,
    pub failed: Vec<FileFailureDto>,
    /// Clipboard entries that are not photos or videos Kova supports (paste only).
    pub skipped: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveOutcomeDto {
    pub moved: Vec<MovedDto>,
    pub failed: Vec<FileFailureDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoOutcomeDto {
    pub restored: Vec<UndoableDto>,
    pub failed: Vec<UndoFailureDto>,
    pub path_changes: Vec<PathChangeDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathChangeDto {
    pub from: String,
    pub to: String,
}

impl PathChangeDto {
    pub fn from_paths(from: &std::path::Path, to: &std::path::Path) -> Option<Self> {
        Some(Self {
            from: from.to_str()?.into(),
            to: to.to_str()?.into(),
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderActionDto {
    pub path: String,
    pub token: Option<String>,
    pub warning: Option<String>,
    pub path_changes: Vec<PathChangeDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlattenPlanDto {
    pub items: usize,
    pub conflicts: usize,
    pub parent: String,
}

/// An undo that did not happen. The token is still valid (the entry is kept) so it can be retried.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoFailureDto {
    pub token: String,
    pub error: ApiError,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CropDto {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// An edit in the form the frontend holds it: mirror horizontally first (when `mirrored`), then
/// rotate clockwise by `quarter_turns`, then crop in that rotated space.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditDto {
    pub quarter_turns: u8,
    pub mirrored: bool,
    pub crop: Option<CropDto>,
}

impl EditDto {
    pub fn to_core(self) -> CoreResult<EditState> {
        if self.quarter_turns > 3 {
            return Err(CoreError::InvalidEdit(
                "rotation must be 0-3 quarter turns".into(),
            ));
        }
        let crop = self
            .crop
            .map(|crop| CropRect::new(crop.x, crop.y, crop.w, crop.h))
            .transpose()?;
        Ok(EditState {
            transform: Transform::from_parts(self.quarter_turns, self.mirrored),
            crop,
        })
    }
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SaveModeDto {
    Copy,
    Replace,
}

impl From<SaveModeDto> for SaveMode {
    fn from(mode: SaveModeDto) -> Self {
        match mode {
            SaveModeDto::Copy => SaveMode::Copy,
            SaveModeDto::Replace => SaveMode::Replace,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveResultDto {
    pub path: String,
    /// Present for a replace: the token that restores the original.
    pub token: Option<String>,
    pub warnings: Vec<String>,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RotateOutcomeDto {
    pub rotated: Vec<SaveResultDto>,
    pub failed: Vec<FileFailureDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditProgressDto {
    pub completed: usize,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExifDetailsDto {
    pub make: Option<String>,
    pub model: Option<String>,
    pub lens: Option<String>,
    pub focal_length_mm: Option<f64>,
    pub aperture: Option<f64>,
    /// `[numerator, denominator]` seconds.
    pub exposure_time: Option<[u32; 2]>,
    pub iso: Option<u32>,
}

impl From<ExifDetails> for ExifDetailsDto {
    fn from(details: ExifDetails) -> Self {
        Self {
            make: details.make,
            model: details.model,
            lens: details.lens,
            focal_length_mm: details.focal_length_mm,
            aperture: details.aperture,
            exposure_time: details.exposure_time.map(|(num, denom)| [num, denom]),
            iso: details.iso,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchTargetDto {
    pub folder: String,
    pub file: Option<String>,
}

impl LaunchTargetDto {
    pub fn from_core(target: gallery_core::LaunchTarget) -> Option<Self> {
        Some(Self {
            folder: target.folder.to_str()?.to_string(),
            file: match target.file {
                Some(file) => Some(file.to_str()?.to_string()),
                None => None,
            },
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTreeResultDto {
    pub root: String,
    pub session: u64,
}

impl SortOptionsDto {
    pub fn to_tree(&self, group_by_folder: bool) -> CoreResult<TreeSort> {
        Ok(TreeSort {
            sort: self.to_core()?,
            group_by_folder,
        })
    }
}

/// `[dir id, file name, size in bytes, modified ms, kind]`; a tuple keeps large listings small.
#[derive(Debug, Clone, Serialize)]
pub struct TreeRowDto(u32, String, u64, u64, &'static str);

pub fn tree_row(image: &TreeImage) -> TreeRowDto {
    TreeRowDto(
        image.dir,
        image.name.clone(),
        image.size,
        image.modified_at_ms,
        kind_str(image.kind),
    )
}

#[derive(Debug, Clone, Serialize)]
pub struct TreeInsertDto {
    /// Absolute path of the row to insert after; `None` is the start.
    pub after: Option<String>,
    pub rows: Vec<TreeRowDto>,
}

// Constructed by live updates (T8).
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TreeLiveOffReasonDto {
    TooManyFolders,
    WatchLimit,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum TreeMessageDto {
    Progress {
        session: u64,
        dirs: usize,
        images: usize,
    },
    Begin {
        session: u64,
        generation: u32,
        root: String,
        total: usize,
    },
    Chunk {
        session: u64,
        generation: u32,
        dirs: Vec<String>,
        rows: Vec<TreeRowDto>,
    },
    Done {
        session: u64,
        generation: u32,
        truncated: bool,
        skipped_dirs: u32,
    },
    Reorder {
        session: u64,
        generation: u32,
        order: Vec<u32>,
    },
    // Sent by live updates (T8).
    #[allow(dead_code)]
    Changed {
        session: u64,
        generation: u32,
        dirs: Vec<String>,
        removed: Vec<String>,
        inserted: Vec<TreeInsertDto>,
    },
    #[allow(dead_code)]
    LiveOff {
        session: u64,
        reason: TreeLiveOffReasonDto,
    },
    Error {
        session: u64,
        error: ApiError,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn video_kinds_serialize_to_their_lowercase_names() {
        assert_eq!(kind_str(MediaKind::Mp4), "mp4");
        assert_eq!(kind_str(MediaKind::Mov), "mov");
        assert_eq!(kind_str(MediaKind::WebM), "webm");
        assert_eq!(kind_str(MediaKind::Mkv), "mkv");
    }

    #[test]
    fn image_meta_omits_video_fields_when_absent() {
        let meta = |duration_ms, codec| ImageMeta {
            path: "/a/b.jpg".into(),
            width: 1,
            height: 2,
            orientation: 1,
            date_taken_ms: None,
            duration_ms,
            codec,
        };
        let image = ImageMetaDto::from_core(meta(None, None)).expect("dto");
        let value = serde_json::to_value(image).expect("json");
        assert!(value.get("durationMs").is_none() && value.get("codec").is_none());
        let video = ImageMetaDto::from_core(meta(Some(42_000), Some("h264".into()))).expect("dto");
        let value = serde_json::to_value(video).expect("json");
        assert_eq!(value["durationMs"], 42_000);
        assert_eq!(value["codec"], "h264");
    }

    #[test]
    fn tree_rows_are_tuples_in_contract_order() {
        let row = tree_row(&TreeImage {
            dir: 3,
            name: "a.webp".into(),
            size: 10,
            modified_at_ms: 20,
            kind: MediaKind::WebP,
            date_taken_ms: None,
        });
        assert_eq!(
            serde_json::to_value(row).expect("json"),
            json!([3, "a.webp", 10, 20, "webp"])
        );
    }

    #[test]
    fn tree_messages_use_camel_case_tags_and_fields() {
        let done = TreeMessageDto::Done {
            session: 1,
            generation: 2,
            truncated: false,
            skipped_dirs: 4,
        };
        assert_eq!(
            serde_json::to_value(done).expect("json"),
            json!({"type": "done", "session": 1, "generation": 2, "truncated": false, "skippedDirs": 4})
        );
        let live_off = TreeMessageDto::LiveOff {
            session: 1,
            reason: TreeLiveOffReasonDto::TooManyFolders,
        };
        assert_eq!(
            serde_json::to_value(live_off).expect("json"),
            json!({"type": "liveOff", "session": 1, "reason": "tooManyFolders"})
        );
        let changed = TreeMessageDto::Changed {
            session: 1,
            generation: 1,
            dirs: Vec::new(),
            removed: Vec::new(),
            inserted: vec![TreeInsertDto {
                after: None,
                rows: Vec::new(),
            }],
        };
        let value = serde_json::to_value(changed).expect("json");
        assert_eq!(value["type"], "changed");
        assert_eq!(value["inserted"], json!([{"after": null, "rows": []}]));
    }
}
