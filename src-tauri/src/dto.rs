use gallery_core::{
    CoreError, CoreResult, CropRect, EditState, ExifDetails, FileEntry, FolderEntry, FolderListing,
    FolderSummary, ImageKind, ImageMeta, SaveMode, SortDirection, SortKey, SortOptions,
    SpecialDirs, Transform,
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
}

impl From<SpecialDirs> for SpecialDirsDto {
    fn from(dirs: SpecialDirs) -> Self {
        Self {
            pictures: path_string(dirs.pictures),
            screenshots: path_string(dirs.screenshots),
            home: path_string(dirs.home),
            desktop: path_string(dirs.desktop),
            downloads: path_string(dirs.downloads),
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
}

impl From<FolderSummary> for FolderSummaryDto {
    fn from(summary: FolderSummary) -> Self {
        Self {
            folder_count: summary.folders,
            image_count: summary.images,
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

fn kind_str(kind: ImageKind) -> &'static str {
    match kind {
        ImageKind::Jpeg => "jpeg",
        ImageKind::Png => "png",
        ImageKind::WebP => "webp",
        ImageKind::Gif => "gif",
        ImageKind::Bmp => "bmp",
        ImageKind::Tiff => "tiff",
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
}

impl ImageMetaDto {
    pub fn from_core(meta: ImageMeta) -> Option<Self> {
        Some(Self {
            path: meta.path.to_str()?.to_string(),
            width: meta.width,
            height: meta.height,
            orientation: meta.orientation,
            date_taken_ms: meta.date_taken_ms,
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
pub struct UndoOutcomeDto {
    pub restored: Vec<UndoableDto>,
    pub failed: Vec<UndoFailureDto>,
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
