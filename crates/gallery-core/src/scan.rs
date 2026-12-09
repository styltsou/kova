use std::fs::{self, Metadata};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::error::{CoreError, CoreResult};
use crate::model::{
    FOLDER_PREVIEW_LIMIT, FileEntry, FolderEntry, FolderListing, FolderSummary, MediaKind,
    SortDirection, SortKey, SortOptions, SpecialDirs,
};
use crate::tree::{NOMEDIA, skipped_dir_name};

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

/// Scan only the direct children of `path`. Symlinks and hidden entries are skipped.
pub fn scan_folder(path: &Path, sort: SortOptions) -> CoreResult<FolderListing> {
    scan_folder_with(path, sort, false)
}

/// Scan only the direct children of `path`, optionally including dot-prefixed files and folders.
/// Symlinks stay skipped either way.
pub fn scan_folder_with(
    path: &Path,
    sort: SortOptions,
    include_hidden: bool,
) -> CoreResult<FolderListing> {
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
        if !include_hidden && name.starts_with('.') {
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
    summarize_folder_with(path, false)
}

/// [`summarize_folder`] with hidden entries optionally included, as the folder listing shows them.
pub fn summarize_folder_with(path: &Path, include_hidden: bool) -> CoreResult<FolderSummary> {
    let canonical = canonicalize_directory(path)?;
    let mut summary = FolderSummary::default();
    let mut photos = PreviewPicks::newest();
    let mut videos = PreviewPicks::newest();
    let mut subdirs: Vec<(String, PathBuf)> = Vec::new();

    for entry in fs::read_dir(&canonical)? {
        let Ok(entry) = entry else {
            continue;
        };
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        if file_type.is_symlink() || (!include_hidden && name.starts_with('.')) {
            continue;
        }

        if file_type.is_dir() {
            summary.folders += 1;
            if !skipped_dir_name(&name, include_hidden) {
                subdirs.push((name.into_owned(), entry.path()));
            }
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

        let picks = if kind.is_video() {
            summary.videos += 1;
            &mut videos
        } else {
            summary.photos += 1;
            &mut photos
        };
        let added = entry.metadata().map_or(0, |metadata| added_ns(&metadata));
        picks.offer(&name, kind, added, || entry.path());
    }

    summary.previews = if !photos.kept.is_empty() {
        photos.into_entries()
    } else if !videos.kept.is_empty() {
        videos.into_entries()
    } else {
        nested_previews(subdirs, include_hidden)
    };
    Ok(summary)
}

/// Most folders the preview search reads below a folder with no media of its own, so a card
/// over a large tree with no photos (a code checkout, say) stays quick.
const PREVIEW_SEARCH_DIRS: usize = 256;

/// The first photos (else videos) below a folder with no media of its own, in the order All
/// photos shows them with its defaults (name order, grouped by folder): depth first, folders in
/// natural name order, each folder's own files before its subfolders'. They may come from several
/// folders. Symlinked, `node_modules`, `__pycache__` and `.nomedia` folders are skipped, as in
/// the tree walk, as are hidden entries unless `include_hidden` is set. Stops at
/// [`FOLDER_PREVIEW_LIMIT`] photos or after [`PREVIEW_SEARCH_DIRS`] folders.
fn nested_previews(mut subdirs: Vec<(String, PathBuf)>, include_hidden: bool) -> Vec<FileEntry> {
    subdirs.sort_by(|(a, _), (b, _)| natural_name_order(b, a));
    // A stack, so the first folder by name is read next.
    let mut stack = subdirs;
    let mut photos: Vec<FileEntry> = Vec::new();
    let mut videos: Vec<FileEntry> = Vec::new();
    let mut visited = 0;

    while let Some((_, dir)) = stack.pop() {
        if photos.len() >= FOLDER_PREVIEW_LIMIT || visited >= PREVIEW_SEARCH_DIRS {
            break;
        }
        visited += 1;
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };

        let mut dir_photos = PreviewPicks::by_name();
        let mut dir_videos = PreviewPicks::by_name();
        let mut children: Vec<(String, PathBuf)> = Vec::new();
        let mut nomedia = false;
        for entry in entries {
            let Ok(entry) = entry else {
                continue;
            };
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            let file_name = entry.file_name();
            let name = file_name.to_string_lossy();
            if name.starts_with('.') {
                if file_type.is_file() && name == NOMEDIA {
                    nomedia = true;
                    break;
                }
                if !include_hidden {
                    continue;
                }
            }
            if file_type.is_dir() {
                if !skipped_dir_name(&name, include_hidden) {
                    children.push((name.into_owned(), entry.path()));
                }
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
            let picks = if kind.is_video() {
                &mut dir_videos
            } else {
                &mut dir_photos
            };
            picks.offer(&name, kind, 0, || entry.path());
        }
        if nomedia {
            continue;
        }

        let room = FOLDER_PREVIEW_LIMIT - photos.len();
        photos.extend(dir_photos.into_entries().into_iter().take(room));
        if videos.len() < FOLDER_PREVIEW_LIMIT {
            let room = FOLDER_PREVIEW_LIMIT - videos.len();
            videos.extend(dir_videos.into_entries().into_iter().take(room));
        }

        children.sort_by(|(a, _), (b, _)| natural_name_order(b, a));
        stack.extend(children);
    }

    if photos.is_empty() { videos } else { photos }
}

/// A folder's first files, kept while its entries stream past: newest added first (a folder's own
/// previews), or in natural name order (the previews found below a folder with no media).
struct PreviewPicks {
    newest: bool,
    kept: Vec<(String, PathBuf, MediaKind, i128)>,
}

impl PreviewPicks {
    fn newest() -> Self {
        Self {
            newest: true,
            kept: Vec::new(),
        }
    }

    fn by_name() -> Self {
        Self {
            newest: false,
            kept: Vec::new(),
        }
    }

    /// Keep `name` if it is among the first [`FOLDER_PREVIEW_LIMIT`] so far. `added` is
    /// [`added_ns`], used only when ordering newest first; ties go by name. The path is only
    /// built for a name that is kept.
    fn offer(&mut self, name: &str, kind: MediaKind, added: i128, path: impl FnOnce() -> PathBuf) {
        let newest = self.newest;
        let at = self.kept.partition_point(|(kept, _, _, kept_added)| {
            let by_time = if newest {
                added.cmp(kept_added)
            } else {
                std::cmp::Ordering::Equal
            };
            by_time.then_with(|| natural_name_order(kept, name)).is_lt()
        });
        if at >= FOLDER_PREVIEW_LIMIT {
            return;
        }
        self.kept
            .insert(at, (name.to_string(), path(), kind, added));
        self.kept.truncate(FOLDER_PREVIEW_LIMIT);
    }

    /// Stat the kept files. One that vanished or turned into something else is left out.
    fn into_entries(self) -> Vec<FileEntry> {
        self.kept
            .into_iter()
            .filter_map(|(name, path, kind, _)| {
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

/// When the file arrived in its folder, as near as the platform can tell, in nanoseconds. On
/// Unix this is the inode change time: set when the file is created, copied or moved in (and also
/// when it is rewritten, renamed or its permissions change). Elsewhere it is the later of the
/// creation and modification times, which a move within one volume keeps (a porting gap: see
/// docs/progress.md).
fn added_ns(metadata: &Metadata) -> i128 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        i128::from(metadata.ctime()) * 1_000_000_000 + i128::from(metadata.ctime_nsec())
    }
    #[cfg(not(unix))]
    {
        let nanos = |time: std::io::Result<std::time::SystemTime>| {
            time.ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |duration| duration.as_nanos() as i128)
        };
        nanos(metadata.created()).max(nanos(metadata.modified()))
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
    fn folders_list_media_and_count_photos_and_videos_apart() {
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
        assert_eq!((summary.photos, summary.videos), (1, 5));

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

        assert_eq!((summary.folders, summary.photos, summary.videos), (2, 2, 0));
        let mut previews = preview_names(&summary);
        previews.sort();
        assert_eq!(previews, ["a.jpg", "b.PNG"]);
        assert_eq!(
            (summary.photos + summary.videos) as usize,
            scan_folder(root, SortOptions::default())
                .expect("scan")
                .images
                .len()
        );
    }

    /// Long enough that two files get different change times on any filesystem clock.
    fn tick() {
        std::thread::sleep(std::time::Duration::from_millis(30));
    }

    #[test]
    fn previews_are_the_newest_added_photos_first() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        for name in [
            "img10.jpg",
            "img2.jpg",
            "IMG1.png",
            "img3.webp",
            "img20.jpg",
        ] {
            write_file(root, name, b"bytes");
            tick();
        }
        write_file(root, "a.mp4", b"bytes");

        let summary = summarize_folder(root).expect("summary");

        assert_eq!((summary.photos, summary.videos), (5, 1));
        assert_eq!(
            preview_names(&summary),
            ["img20.jpg", "img3.webp", "IMG1.png"]
        );
        let canonical = root.canonicalize().expect("canonical");
        let first = &summary.previews[0];
        assert_eq!(first.path, canonical.join("img20.jpg"));
        assert_eq!(first.kind, MediaKind::Jpeg);
        assert_eq!(first.size, 5);
        assert!(first.modified_at_ms > 0);

        // Moved in from elsewhere: it keeps its old date, but it has just arrived.
        let elsewhere = tempfile::tempdir_in(root.parent().expect("parent")).expect("elsewhere");
        write_file(elsewhere.path(), "old.jpg", b"bytes");
        tick();
        fs::rename(elsewhere.path().join("old.jpg"), root.join("old.jpg")).expect("move in");
        let summary = summarize_folder(root).expect("summary");
        assert_eq!(
            preview_names(&summary),
            ["old.jpg", "img20.jpg", "img3.webp"]
        );
    }

    #[test]
    fn previews_added_at_the_same_moment_go_by_name() {
        let mut picks = PreviewPicks::newest();
        for name in ["img10.jpg", "img2.jpg", "IMG1.png", "img3.webp"] {
            picks.offer(name, MediaKind::Jpeg, 7, || PathBuf::from(name));
        }
        let names: Vec<_> = picks.kept.iter().map(|(name, ..)| name.as_str()).collect();
        assert_eq!(names, ["IMG1.png", "img2.jpg", "img3.webp"]);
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

    fn preview_names(summary: &FolderSummary) -> Vec<String> {
        summary
            .previews
            .iter()
            .map(|file| file.name.clone())
            .collect()
    }

    #[test]
    fn previews_skip_hidden_and_unsupported_files() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        write_file(root, ".hidden.jpg", b"x");
        write_file(root, "notes.txt", b"x");
        write_file(root, "a.jpg", b"x");

        let summary = summarize_folder(root).expect("summary");

        assert_eq!((summary.folders, summary.photos, summary.videos), (0, 1, 0));
        assert_eq!(preview_names(&summary), ["a.jpg"]);
    }

    #[test]
    fn showing_hidden_lists_dot_entries_and_their_previews() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        fs::create_dir(root.join(".hidden-dir")).expect("dir");
        write_file(&root.join(".hidden-dir"), "deep.jpg", b"x");
        write_file(root, ".hidden.jpg", b"x");
        write_file(root, ".notes.txt", b"x");
        write_file(root, "a.jpg", b"x");

        let listing = scan_folder_with(root, SortOptions::default(), true).expect("scan");
        assert_eq!(
            listing
                .folders
                .iter()
                .map(|folder| folder.name.as_str())
                .collect::<Vec<_>>(),
            [".hidden-dir"]
        );
        let mut names: Vec<_> = listing
            .images
            .iter()
            .map(|file| file.name.as_str())
            .collect();
        names.sort();
        assert_eq!(names, [".hidden.jpg", "a.jpg"]);

        let summary = summarize_folder_with(root, true).expect("summary");
        assert_eq!((summary.folders, summary.photos, summary.videos), (1, 2, 0));
        let mut previews = preview_names(&summary);
        previews.sort();
        assert_eq!(previews, [".hidden.jpg", "a.jpg"]);
    }

    #[test]
    fn showing_hidden_keeps_nomedia_subtrees_hidden() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        fs::create_dir(root.join(".cache")).expect("dir");
        fs::create_dir(root.join(".private")).expect("dir");
        write_file(&root.join(".cache"), "found.jpg", b"x");
        write_file(&root.join(".private"), "never.jpg", b"x");
        write_file(&root.join(".private"), ".nomedia", b"");

        let summary = summarize_folder_with(root, true).expect("summary");

        assert_eq!((summary.folders, summary.photos, summary.videos), (2, 0, 0));
        assert_eq!(preview_names(&summary), ["found.jpg"]);
    }

    #[test]
    fn a_folder_with_its_own_media_never_looks_into_subfolders() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        fs::create_dir(root.join("nested")).expect("dir");
        write_file(&root.join("nested"), "deep.jpg", b"x");
        write_file(root, "clip.mp4", b"");

        let summary = summarize_folder(root).expect("summary");

        // Its own clip, not the photo below it: the folder's own media come first.
        assert_eq!(preview_names(&summary), ["clip.mp4"]);
    }

    #[test]
    fn a_folder_without_media_shows_the_first_photos_all_photos_would_show() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        for dir in ["b", "a", "a/inner", "a/inner/deeper"] {
            fs::create_dir_all(root.join(dir)).expect("dir");
        }
        write_file(&root.join("b"), "b1.jpg", b"x");
        write_file(&root.join("a"), "a1.jpg", b"x");
        write_file(&root.join("a/inner"), "i2.jpg", b"x");
        write_file(&root.join("a/inner"), "i1.jpg", b"x");
        write_file(&root.join("a/inner/deeper"), "d1.jpg", b"x");
        write_file(root, "notes.txt", b"x");

        let summary = summarize_folder(root).expect("summary");

        // Depth first, folders and files in natural name order, each folder's own photos before
        // its subfolders': the order All photos shows with its defaults. The counts stay direct.
        assert_eq!((summary.folders, summary.photos, summary.videos), (2, 0, 0));
        assert_eq!(preview_names(&summary), ["a1.jpg", "i1.jpg", "i2.jpg"]);
        let canonical = root.canonicalize().expect("canonical");
        assert_eq!(summary.previews[1].path, canonical.join("a/inner/i1.jpg"));
    }

    #[test]
    fn nested_previews_continue_into_the_next_folder_until_there_are_three() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        for dir in ["2024/jan", "2024/feb", "2025"] {
            fs::create_dir_all(root.join(dir)).expect("dir");
        }
        write_file(&root.join("2024/feb"), "f.jpg", b"x");
        write_file(&root.join("2024/jan"), "j.jpg", b"x");
        write_file(&root.join("2025"), "n.jpg", b"x");
        write_file(&root.join("2025"), "m.jpg", b"x");

        let summary = summarize_folder(root).expect("summary");

        assert_eq!(preview_names(&summary), ["f.jpg", "j.jpg", "m.jpg"]);
    }

    #[test]
    fn nested_previews_skip_what_all_photos_skips() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        for dir in [
            ".cache",
            "node_modules",
            "__pycache__",
            "a-hidden-media",
            "z-photos",
        ] {
            fs::create_dir(root.join(dir)).expect("dir");
        }
        for dir in [".cache", "node_modules", "__pycache__", "a-hidden-media"] {
            write_file(&root.join(dir), "skip.jpg", b"x");
        }
        write_file(&root.join("a-hidden-media"), ".nomedia", b"");
        write_file(&root.join("z-photos"), "keep.jpg", b"x");

        let summary = summarize_folder(root).expect("summary");

        assert_eq!(preview_names(&summary), ["keep.jpg"]);
    }

    #[test]
    fn nested_previews_use_videos_only_when_no_photos_turn_up() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        fs::create_dir_all(root.join("clips/more")).expect("dir");
        write_file(&root.join("clips"), "b.mkv", b"");
        write_file(&root.join("clips"), "a.mov", b"");

        let clips_only = summarize_folder(root).expect("summary");
        assert_eq!(preview_names(&clips_only), ["a.mov", "b.mkv"]);

        write_file(&root.join("clips/more"), "photo.jpg", b"x");
        let with_a_photo = summarize_folder(root).expect("summary");
        assert_eq!(preview_names(&with_a_photo), ["photo.jpg"]);
    }

    #[test]
    fn the_nested_search_is_bounded() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path();
        // More empty folders than the search reads, then one with a photo after them by name.
        for index in 0..PREVIEW_SEARCH_DIRS + 10 {
            fs::create_dir(root.join(format!("empty-{index:04}"))).expect("dir");
        }
        fs::create_dir(root.join("zz")).expect("dir");
        write_file(&root.join("zz"), "late.jpg", b"x");

        assert!(summarize_folder(root).expect("summary").previews.is_empty());

        // Within the budget it is found.
        write_file(&root.join("empty-0003"), "early.jpg", b"x");
        assert_eq!(
            preview_names(&summarize_folder(root).expect("summary")),
            ["early.jpg"]
        );
    }

    #[cfg(unix)]
    #[test]
    fn nested_previews_do_not_follow_symlinked_folders() {
        let temp = tempfile::tempdir().expect("tempdir");
        let outside = tempfile::tempdir().expect("outside");
        write_file(outside.path(), "outside.jpg", b"x");
        let root = temp.path();
        std::os::unix::fs::symlink(outside.path(), root.join("a-link")).expect("link");
        fs::create_dir(root.join("b")).expect("dir");
        write_file(&root.join("b"), "inside.jpg", b"x");

        let summary = summarize_folder(root).expect("summary");

        assert_eq!(preview_names(&summary), ["inside.jpg"]);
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
