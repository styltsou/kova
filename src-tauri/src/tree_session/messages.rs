//! Turning a listing or a delta into the messages the frontend receives.

use std::path::PathBuf;
use std::sync::atomic::Ordering;

use gallery_core::TreeListing;
use gallery_core::tree::TreeDelta;

use crate::dto::{ApiError, TreeInsertDto, TreeMessageDto, tree_row};

use super::TreeSession;
use super::non_utf8_root;

const CHUNK_ROWS: usize = 5_000;

impl TreeSession {
    pub(super) fn send_reorder(&self, order: Vec<u32>) {
        self.send(TreeMessageDto::Reorder {
            session: self.id,
            generation: self.generation.load(Ordering::Relaxed),
            order,
        });
    }

    pub(super) fn send_delta(&self, delta: TreeDelta) {
        // Every path in a listing is the UTF-8 root joined with UTF-8 names.
        let text = |path: PathBuf| path.to_string_lossy().into_owned();
        self.send(TreeMessageDto::Changed {
            session: self.id,
            generation: self.generation.load(Ordering::Relaxed),
            dirs: delta.dirs,
            removed: delta.removed.into_iter().map(text).collect(),
            inserted: delta
                .inserted
                .into_iter()
                .map(|insert| TreeInsertDto {
                    after: insert.after.map(text),
                    rows: insert.images.iter().map(tree_row).collect(),
                })
                .collect(),
        });
    }

    pub(super) fn send_listing(&self, listing: &TreeListing) {
        let session = self.id;
        let generation = self.generation.load(Ordering::Relaxed);
        let Some(root) = listing.root.to_str() else {
            return self.fail(ApiError::from(non_utf8_root()));
        };
        self.send(TreeMessageDto::Begin {
            session,
            generation,
            root: root.to_owned(),
            total: listing.images.len(),
        });

        // The whole dir table goes with the first chunk, which is sent even without rows.
        let mut dirs = listing.dirs.clone();
        let mut chunks = listing.images.chunks(CHUNK_ROWS);
        let mut next = Some(chunks.next().unwrap_or_default());
        while let Some(images) = next {
            if self.cancelled() {
                return;
            }
            self.send(TreeMessageDto::Chunk {
                session,
                generation,
                dirs: std::mem::take(&mut dirs),
                rows: images.iter().map(tree_row).collect(),
            });
            next = chunks.next();
        }

        self.send(TreeMessageDto::Done {
            session,
            generation,
            truncated: listing.truncated,
            skipped_dirs: listing.skipped_dirs,
        });
    }
}
