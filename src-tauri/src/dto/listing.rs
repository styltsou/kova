//! Folder listings, summaries and the places sidebar.

use gallery_core::{
    CoreError, CoreResult, FileEntry, FolderEntry, FolderListing, FolderSummary, SpecialDirs,
};
use serde::Serialize;

use super::common::{ApiError, kind_str};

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
    pub photo_count: u32,
    pub video_count: u32,
    /// The files the card previews; each loads through `thumb://` like any grid tile.
    pub previews: Vec<FileEntryDto>,
}

impl From<FolderSummary> for FolderSummaryDto {
    fn from(summary: FolderSummary) -> Self {
        Self {
            folder_count: summary.folders,
            photo_count: summary.photos,
            video_count: summary.videos,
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderErrorDto {
    pub path: String,
    pub error: ApiError,
}

fn path_string(path: Option<std::path::PathBuf>) -> Option<String> {
    path.and_then(|path| path.to_str().map(str::to_string))
}
