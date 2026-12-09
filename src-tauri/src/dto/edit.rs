//! Edit payloads, save modes and their outcomes.

use gallery_core::{CoreError, CoreResult, CropRect, EditState, SaveMode, Transform};
use serde::{Deserialize, Serialize};

use super::files::FileFailureDto;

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
