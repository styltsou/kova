//! Ordering a folder's files.

use crate::model::{FileEntry, SortDirection, SortKey, SortOptions};

/// Natural, case-insensitive name ordering with a deterministic path tiebreak.
pub fn natural_name_order(left: &str, right: &str) -> std::cmp::Ordering {
    natord::compare_ignore_case(left, right).then_with(|| left.cmp(right))
}

pub(super) fn sort_images(images: &mut [FileEntry], sort: SortOptions) {
    images.sort_by(|left, right| {
        let ordering = match sort.key {
            SortKey::Name => natural_name_order(&left.name, &right.name),
            SortKey::Size => left.size.cmp(&right.size),
            // Date-taken sorting is refined by the metadata cache in M1.3. Listing
            // must never block on EXIF, so modified time is the deterministic fallback.
            SortKey::DateTaken | SortKey::Modified => {
                left.modified_at_ms.cmp(&right.modified_at_ms)
            }
        }
        .then_with(|| natural_name_order(&left.name, &right.name));

        match sort.direction {
            SortDirection::Ascending => ordering,
            SortDirection::Descending => ordering.reverse(),
        }
    });
}
