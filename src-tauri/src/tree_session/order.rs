//! Ordering helpers: is the order by date taken, applying read dates, and the permutation a
//! re-sort produces.

use std::collections::HashMap;

use gallery_core::{SortKey, TreeListing, TreeSort, sort_tree, tree_image_path};

use super::dates::Undated;

pub(super) fn by_date(sort: TreeSort) -> bool {
    sort.sort.key == SortKey::DateTaken
}

/// Set the dates of photos that are still as they were when read. True if any was set.
pub(super) fn apply_dates(listing: &mut TreeListing, dates: &HashMap<Undated, i64>) -> bool {
    if dates.is_empty() {
        return false;
    }
    let mut changed = false;
    for index in 0..listing.images.len() {
        let image = &listing.images[index];
        let key = (
            tree_image_path(listing, image),
            image.size,
            image.modified_at_ms,
        );
        if let Some(&date) = dates.get(&key) {
            listing.images[index].date_taken_ms = Some(date);
            changed = true;
        }
    }
    changed
}

/// Sort and return the permutation: `order[i]` is the previous index of the row now at `i`.
pub(super) fn sort_with_order(listing: &mut TreeListing, sort: TreeSort) -> Vec<u32> {
    // Sorting moves each name's `String` but not its heap buffer, and file names are never
    // empty, so the buffer address identifies a row across the sort without cloning.
    let before: HashMap<usize, u32> = listing
        .images
        .iter()
        .zip(0u32..)
        .map(|(image, index)| (image.name.as_ptr() as usize, index))
        .collect();
    sort_tree(listing, sort);
    listing
        .images
        .iter()
        .map(|image| before[&(image.name.as_ptr() as usize)])
        .collect()
}
