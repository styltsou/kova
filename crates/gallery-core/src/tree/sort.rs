//! Ordering a listing: the sort keys, folder grouping, and where a row lives on disk.

use std::cmp::Ordering;
use std::path::PathBuf;

use crate::model::{SortDirection, SortKey, SortOptions};
use crate::scan::natural_name_order;

use super::types::{TreeImage, TreeListing, TreeSort};

/// Deterministic order. Grouped: by the natural A-Z order of the dir's relative path, then by
/// the sort key. Not grouped: by the sort key. Ties: natural order of the full relative path.
/// Date taken uses `date_taken_ms`, else `modified_at_ms`. Never renumbers `dir` ids.
pub fn sort_tree(listing: &mut TreeListing, sort: TreeSort) {
    let dirs = &listing.dirs;
    let mut order: Vec<usize> = (0..dirs.len()).collect();
    order.sort_by(|&a, &b| natural_name_order(&dirs[a], &dirs[b]));
    let mut rank = vec![0u32; dirs.len()];
    for (position, &dir) in order.iter().enumerate() {
        rank[dir] = position as u32;
    }

    let SortOptions { key, direction } = sort.sort;
    listing.images.sort_by(|left, right| {
        let group = if sort.group_by_folder {
            rank[left.dir as usize].cmp(&rank[right.dir as usize])
        } else {
            Ordering::Equal
        };
        group
            .then_with(|| {
                let ordering = match key {
                    SortKey::Name => natural_name_order(&left.name, &right.name),
                    SortKey::Size => left.size.cmp(&right.size),
                    SortKey::Modified => left.modified_at_ms.cmp(&right.modified_at_ms),
                    SortKey::DateTaken => taken_ms(left).cmp(&taken_ms(right)),
                };
                match direction {
                    SortDirection::Ascending => ordering,
                    SortDirection::Descending => ordering.reverse(),
                }
            })
            .then_with(|| {
                // Same dir: compare names only; across dirs: the full relative paths.
                if left.dir == right.dir {
                    natural_name_order(&left.name, &right.name)
                } else {
                    natural_name_order(&relative_path(dirs, left), &relative_path(dirs, right))
                }
            })
    });
}

fn taken_ms(image: &TreeImage) -> i64 {
    image
        .date_taken_ms
        .unwrap_or_else(|| i64::try_from(image.modified_at_ms).unwrap_or(i64::MAX))
}

pub(super) fn relative_path(dirs: &[String], image: &TreeImage) -> String {
    let dir = &dirs[image.dir as usize];
    if dir.is_empty() {
        image.name.clone()
    } else {
        format!("{dir}/{}", image.name)
    }
}

pub fn tree_image_path(listing: &TreeListing, image: &TreeImage) -> PathBuf {
    let dir = &listing.dirs[image.dir as usize];
    if dir.is_empty() {
        listing.root.join(&image.name)
    } else {
        listing.root.join(dir).join(&image.name)
    }
}
