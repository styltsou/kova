//! IPC payloads shared by commands, events and protocols. The serialized shapes are the frontend
//! contract; keep them in sync with `src/types`.
//!
//! Only the types named outside this module are re-exported; the rest stay in their submodule.

mod app_icon;
mod cloud;
mod common;
mod edit;
mod files;
mod launch;
mod listing;
mod metadata;
mod search;
mod sort;
mod tree;

pub use app_icon::AppIconStatusDto;
pub use cloud::{CloudAccountDto, CloudProviderDto, CloudStatusDto, DisconnectOutcomeDto};
pub use common::ApiError;
pub use edit::{EditDto, EditProgressDto, RotateOutcomeDto, SaveModeDto, SaveResultDto};
pub use files::{
    CopiedDto, CopyOutcomeDto, FileFailureDto, FlattenPlanDto, FolderActionDto, MoveOutcomeDto,
    MovedDto, PathChangeDto, TrashOutcomeDto, UndoFailureDto, UndoOutcomeDto, UndoableDto,
};
pub use launch::LaunchTargetDto;
pub use listing::{FolderErrorDto, FolderListingDto, FolderSummaryDto, SpecialDirsDto};
pub use metadata::{
    ColorResultsDto, ExifDetailsDto, ImageMetaDto, MetadataProgressDto, PaletteColorDto,
    ThumbProgressDto,
};
pub use search::{
    AddFolderOutcomeDto, InstallProgressDto, ModelChangedDto, NameResultsDto, SearchActivityDto,
    SearchFolderDto, SearchModelDto, SearchResultsDto, SearchStatusDto, use_outcome_str,
};
pub use sort::SortOptionsDto;
pub use tree::{OpenTreeResultDto, TreeInsertDto, TreeLiveOffReasonDto, TreeMessageDto, tree_row};
