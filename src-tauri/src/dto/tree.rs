//! Messages streamed for the "All photos" tree.

use gallery_core::TreeImage;
use serde::Serialize;

use super::common::{ApiError, kind_str};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTreeResultDto {
    pub root: String,
    pub session: u64,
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
    Changed {
        session: u64,
        generation: u32,
        dirs: Vec<String>,
        removed: Vec<String>,
        inserted: Vec<TreeInsertDto>,
    },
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
    use gallery_core::MediaKind;
    use serde_json::json;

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
