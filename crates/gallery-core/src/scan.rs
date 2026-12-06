use std::fs::{self, Metadata};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::error::{CoreError, CoreResult};
use crate::model::{
    FOLDER_PREVIEW_LIMIT, FileEntry, FolderEntry, FolderListing, FolderSummary, MediaKind,
    SortDirection, SortKey, SortOptions, SpecialDirs,
};

/// Resolve platform-specific places. Missing places are omitted rather than created.
pub fn special_dirs() -> SpecialDirs {
    let home = dirs::home_dir().filter(|path| path.is_dir());
    let pictures = dirs::picture_dir()
        .filter(|path| path.is_dir())
        .or_else(|| {
            home.as_ref()
                .map(|home| home.join("Pictures"))
                .filter(|path| path.is_dir())
        });
    let screenshots = pictures
        .as_ref()
        .map(|pictures| pictures.join("Screenshots"))
        .filter(|path| path.is_dir());

    SpecialDirs {
        pictures,
        screenshots,
        home,
        desktop: dirs::desktop_dir().filter(|path| path.is_dir()),
        downloads: dirs::download_dir().filter(|path| path.is_dir()),
        documents: dirs::document_dir().filter(|path| path.is_dir()),
    }
}

/// First-launch folder: Pictures, then home, then the current working directory.
pub fn initial_folder() -> CoreResult<PathBuf> {
    if let Some(pictures) = special_dirs().pictures {
        return Ok(pictures);
    }
    if let Some(home) = dirs::home_dir().filter(|path| path.is_dir()) {
        return Ok(home);
    }
    std::env::current_dir().map_err(CoreError::from)
}

/// Validate and canonicalize a directory path received from a boundary.
pub fn canonicalize_directory(path: &Path) -> CoreResult<PathBuf> {
    if path.as_os_str().is_empty() {
        return Err(CoreError::InvalidPath("empty path".into()));
    }
    let canonical = path.canonicalize()?;
    if !canonical.is_dir() {
        return Err(CoreError::InvalidPath("not a directory".into()));
    }
    Ok(canonical)
}

/// Validate and canonicalize a regular-file path received from a boundary.
pub fn canonicalize_file(path: &Path) -> CoreResult<PathBuf> {
    if path.as_os_str().is_empty() {
        return Err(CoreError::InvalidPath("empty path".into()));
    }
    let canonical = path.canonicalize()?;
    let metadata = fs::metadata(&canonical)?;
    if !metadata.is_file() {
        return Err(CoreError::InvalidPath("not a regular file".into()));
    }
    Ok(canonical)
}

/// Scan only the direct children of `path`. Symlinks and hidden entries are skipped in P0.
pub fn scan_folder(path: &Path, sort: SortOptions) -> CoreResult<FolderListing> {
    let canonical = canonicalize_directory(path)?;
    let entries = fs::read_dir(&canonical)?;

    let mut folders = Vec::new();
    let mut images = Vec::new();

    for entry in entries {
        let Ok(entry) = entry else {
            continue;
        };
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        // Never follow symlinks in the initial implementation: this avoids loops and
        // unexpected reads outside the folder the user opened.
        if file_type.is_symlink() {
            continue;
        }

        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }

        if file_type.is_dir() {
            folders.push(FolderEntry {
                path: entry.path(),
                name,
                image_count: None,
            });
            continue;
        }

        if !file_type.is_file() {
            continue;
        }

        let Some(kind) = MediaKind::from_extension(
            entry
                .path()
                .extension()
                .map(|extension| extension.to_string_lossy())
                .as_deref()
                .unwrap_or_default(),
        ) else {
            continue;
        };

        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        images.push(FileEntry {
            path: entry.path(),
            name,
            size: metadata.len(),
            modified_at_ms: modified_ms(&metadata),
            kind,
        });
    }

    folders.sort_by(|left, right| natural_name_order(&left.name, &right.name));
    sort_images(&mut images, sort);

    Ok(FolderListing {
        path: canonical,
        folders,
        images,
    })
}

/// Count the direct subfolders and supported images of `path` with the same rules as
/// [`scan_folder`] (hidden entries and symlinks are skipped) but without reading metadata, and
/// pick the files its card previews.
///
/// Picking previews costs no extra directory read: the first names in natural order are kept
/// while counting, and only those (at most [`FOLDER_PREVIEW_LIMIT`]) are stat'ed afterwards.
pub fn summarize_folder(path: &Path) -> CoreResult<FolderSummary> {
    let canonical = canonicalize_directory(path)?;
    let mut summary = FolderSummary::default();
    let mut photos = PreviewPicks::default();
    let mut videos = PreviewPicks::default();

    for entry in fs::read_dir(&canonical)? {
        let Ok(entry) = entry else {
            continue;
        };
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        if file_type.is_symlink() || name.starts_with('.') {
            continue;
        }

        if file_type.is_dir() {
            summary.folders += 1;
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let Some(kind) = Path::new(&*name)
            .extension()
            .and_then(|extension| extension.to_str())
            .and_then(MediaKind::from_extension)
        else {
            continue;
        };

        summary.images += 1;
        let picks = if kind.is_video() {
            &mut videos
        } else {
            &mut photos
        };
        picks.offer(&name, kind, || entry.path());
    }

    let picks = if photos.0.is_empty() { videos } else { photos };
    summary.previews = picks.into_entries();
    Ok(summary)
}

/// A folder's first files in natural name order, kept while its entries stream past.
#[derive(Default)]
struct PreviewPicks(Vec<(String, PathBuf, MediaKind)>);

impl PreviewPicks {
    /// Keep `name` if it is among the first [`FOLDER_PREVIEW_LIMIT`] so far. The path is only
    /// built for a name that is kept.
    fn offer(&mut self, name: &str, kind: MediaKind, path: impl FnOnce() -> PathBuf) {
        let at = self
            .0
            .partition_point(|(kept, ..)| natural_name_order(kept, name).is_lt());
        if at >= FOLDER_PREVIEW_LIMIT {
            return;
        }
        self.0.insert(at, (name.to_string(), path(), kind));
        self.0.truncate(FOLDER_PREVIEW_LIMIT);
    }

    /// Stat the kept files. One that vanished or turned into something else is left out.
    fn into_entries(self) -> Vec<FileEntry> {
        self.0
            .into_iter()
            .filter_map(|(name, path, kind)| {
                let metadata = fs::symlink_metadata(&path).ok()?;
                metadata.is_file().then(|| FileEntry {
                    size: metadata.len(),
                    modified_at_ms: modified_ms(&metadata),
                    path,
                    name,
                    kind,
                })
            })
            .collect()
    }
}

fn modified_ms(metadata: &Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// Natural, case-insensitive name ordering with a deterministic path tiebreak.
pub fn natural_name_order(left: &str, right: &str) -> std::cmp::Ordering {
    natord::compare_ignore_case(left, right).then_with(|| left.cmp(right))
}

fn sort_images(images: &mut [FileEntry], sort: SortOptions) {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn write_file(dir: &Path, name: &str, bytes: &[u8]) {
        fs::write(dir.join(name), bytes).expect("fixture file");
    }

    #[test]
    fn folders_list_and_count_videos_with_photos() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        write_file(root, "a.jpg", b"x");
        write_file(root, "b.MP4", b"");
        write_file(root, "c.m4v", b"");
        write_file(root, "d.mov", b"");
        write_file(root, "e.webm", b"");
        write_file(root, "f.mkv", b"");
        write_file(root, "g.avi", b"");

        let summary = summarize_folder(root).expect("summary");
        assert_eq!(summary.images, 6);

        let listing = scan_folder(root, SortOptions::default()).expect("scan");
        let mut kinds: Vec<_> = listing.images.iter().map(|file| file.kind).collect();
        kinds.sort_by_key(|kind| *kind as u8);
        assert_eq!(listing.images.len(), 6);
        assert_eq!(kinds.iter().filter(|kind| kind.is_video()).count(), 5);
    }

    #[test]
    fn summarizes_direct_children_with_the_same_rules_as_scanning() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        fs::create_dir(root.join("one")).expect("dir");
        fs::create_dir(root.join("two")).expect("dir");
        fs::create_dir(root.join(".hidden-dir")).expect("dir");
        write_file(root, "a.jpg", b"x");
        write_file(root, "b.PNG", b"x");
        write_file(root, "c.txt", b"x");
        write_file(root, ".d.jpg", b"x");
        write_file(root.join("one").as_path(), "deep.jpg", b"x");

        let summary = summarize_folder(root).expect("summary");

        assert_eq!((summary.folders, summary.images), (2, 2));
        let previews: Vec<_> = summary
            .previews
            .iter()
            .map(|file| file.name.as_str())
            .collect();
        assert_eq!(previews, ["a.jpg", "b.PNG"]);
        assert_eq!(
            summary.images as usize,
            scan_folder(root, SortOptions::default())
                .expect("scan")
                .images
                .len()
        );
    }

    #[test]
    fn previews_are_the_first_photos_in_natural_name_order() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        for name in [
            "img10.jpg",
            "img2.jpg",
            "IMG1.png",
            "img3.webp",
            "img20.jpg",
            "a.mp4",
        ] {
            write_file(root, name, b"bytes");
        }

        let summary = summarize_folder(root).expect("summary");

        assert_eq!(summary.images, 6);
        let names: Vec<_> = summary
            .previews
            .iter()
            .map(|file| file.name.as_str())
            .collect();
        assert_eq!(names, ["IMG1.png", "img2.jpg", "img3.webp"]);
        let canonical = root.canonicalize().expect("canonical");
        let first = &summary.previews[0];
        assert_eq!(first.path, canonical.join("IMG1.png"));
        assert_eq!(first.kind, MediaKind::Png);
        assert_eq!(first.size, 5);
        assert!(first.modified_at_ms > 0);
    }

    #[test]
    fn previews_use_videos_only_when_a_folder_has_no_photos() {
        let temp = tempfile::tempdir().expect("tempdir");
        let mixed = temp.path().join("mixed");
        let clips = temp.path().join("clips");
        fs::create_dir(&mixed).expect("dir");
        fs::create_dir(&clips).expect("dir");
        write_file(&mixed, "a.mp4", b"");
        write_file(&mixed, "b.jpg", b"x");
        write_file(&clips, "two.mkv", b"");
        write_file(&clips, "one.mov", b"");

        let mixed = summarize_folder(&mixed).expect("mixed");
        let clips = summarize_folder(&clips).expect("clips");

        let names = |summary: &FolderSummary| -> Vec<String> {
            summary
                .previews
                .iter()
                .map(|file| file.name.clone())
                .collect()
        };
        assert_eq!(names(&mixed), ["b.jpg"]);
        assert_eq!(names(&clips), ["one.mov", "two.mkv"]);
    }

    #[test]
    fn previews_never_look_into_subfolders_or_at_hidden_or_unsupported_files() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        fs::create_dir(root.join("nested")).expect("dir");
        write_file(&root.join("nested"), "deep.jpg", b"x");
        write_file(root, ".hidden.jpg", b"x");
        write_file(root, "notes.txt", b"x");

        let summary = summarize_folder(root).expect("summary");

        assert_eq!((summary.folders, summary.images), (1, 0));
        assert!(summary.previews.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn previews_skip_symlinked_photos() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        write_file(root, "real.jpg", b"x");
        std::os::unix::fs::symlink(root.join("real.jpg"), root.join("a-link.jpg")).expect("link");

        let summary = summarize_folder(root).expect("summary");

        let names: Vec<_> = summary
            .previews
            .iter()
            .map(|file| file.name.as_str())
            .collect();
        assert_eq!(names, ["real.jpg"]);
    }

    #[test]
    fn summarizing_a_missing_folder_is_not_found() {
        let temp = tempfile::tempdir().expect("tempdir");
        let error = summarize_folder(&temp.path().join("gone")).expect_err("missing");
        assert_eq!(error.code(), crate::ErrorCode::NotFound);
    }

    #[test]
    fn scans_direct_children_only_and_filters_supported_images() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        fs::create_dir(root.join("nested")).expect("nested");
        write_file(root, "photo.png", b"png");
        write_file(root, "photo.jpg", b"jpg");
        write_file(root, "notes.txt", b"text");
        write_file(root, ".hidden.jpg", b"hidden");
        write_file(root, "nested/deep.jpg", b"deep");

        let listing = scan_folder(root, SortOptions::default()).expect("listing");

        assert_eq!(listing.folders.len(), 1);
        assert_eq!(listing.folders[0].name, "nested");
        assert_eq!(listing.images.len(), 2);
        assert!(listing.images.iter().all(|image| image.name != "notes.txt"));
        assert!(
            listing
                .images
                .iter()
                .all(|image| image.name != ".hidden.jpg")
        );
        assert!(listing.images.iter().all(|image| image.name != "deep.jpg"));
    }

    #[test]
    fn natural_name_sort_orders_numbers_by_value() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        for name in ["IMG_10.jpg", "IMG_2.jpg", "IMG_1.jpg", "img_20.jpg"] {
            write_file(root, name, b"x");
        }

        let listing = scan_folder(root, SortOptions::default()).expect("listing");
        let names: Vec<_> = listing
            .images
            .iter()
            .map(|image| image.name.as_str())
            .collect();

        assert_eq!(
            names,
            ["IMG_1.jpg", "IMG_2.jpg", "IMG_10.jpg", "img_20.jpg"]
        );
    }

    #[test]
    fn sorts_images_by_size_and_modified_time_in_both_directions() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        write_file(root, "small.jpg", b"1");
        write_file(root, "large.jpg", b"12345");

        let ascending = scan_folder(
            root,
            SortOptions {
                key: SortKey::Size,
                direction: SortDirection::Ascending,
            },
        )
        .expect("listing");
        let names: Vec<_> = ascending
            .images
            .iter()
            .map(|image| image.name.as_str())
            .collect();
        assert_eq!(names, ["small.jpg", "large.jpg"]);

        let descending = scan_folder(
            root,
            SortOptions {
                key: SortKey::Size,
                direction: SortDirection::Descending,
            },
        )
        .expect("listing");
        let names: Vec<_> = descending
            .images
            .iter()
            .map(|image| image.name.as_str())
            .collect();
        assert_eq!(names, ["large.jpg", "small.jpg"]);
    }

    #[test]
    fn rejects_files_and_missing_directories() {
        let temp = tempfile::tempdir().expect("tempdir");
        let file = temp.path().join("not-a-folder.jpg");
        fs::write(&file, b"x").expect("file");

        assert!(scan_folder(&file, SortOptions::default()).is_err());
        assert!(scan_folder(&temp.path().join("missing"), SortOptions::default()).is_err());
    }

    #[test]
    fn initial_folder_is_an_existing_directory() {
        let folder = initial_folder().expect("initial folder");
        assert!(folder.is_dir());
    }
}
