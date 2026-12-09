//! The sort order the page sends for a folder or a tree.

use gallery_core::{CoreError, CoreResult, SortDirection, SortKey, SortOptions, TreeSort};
use serde::Deserialize;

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
            _ => return Err(CoreError::InvalidQuery("unknown sort key".into())),
        };
        let direction = match self.direction.as_str() {
            "asc" | "ascending" => SortDirection::Ascending,
            "desc" | "descending" => SortDirection::Descending,
            _ => return Err(CoreError::InvalidQuery("unknown sort direction".into())),
        };
        Ok(SortOptions { key, direction })
    }

    pub fn to_tree(&self, group_by_folder: bool) -> CoreResult<TreeSort> {
        Ok(TreeSort {
            sort: self.to_core()?,
            group_by_folder,
        })
    }
}
