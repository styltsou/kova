use super::*;

use std::fs;
use std::path::{Path, PathBuf};

use crate::model::{FolderSummary, MediaKind, SortDirection, SortKey, SortOptions, VIDEO_ENABLED};
use crate::scan::previews::{PREVIEW_SEARCH_DIRS, PreviewPicks};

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
    // Without video support a clip is a file like any other: not listed and not counted.
    let videos = if VIDEO_ENABLED { 5 } else { 0 };
    assert_eq!((summary.photos, summary.videos), (1, videos));

    let listing = scan_folder(root, SortOptions::default()).expect("scan");
    let mut kinds: Vec<_> = listing.images.iter().map(|file| file.kind).collect();
    kinds.sort_by_key(|kind| *kind as u8);
    assert_eq!(listing.images.len(), 1 + videos as usize);
    assert_eq!(
        kinds.iter().filter(|kind| kind.is_video()).count(),
        videos as usize
    );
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

    assert_eq!(
        (summary.photos, summary.videos),
        (5, u32::from(VIDEO_ENABLED))
    );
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

#[cfg(feature = "video")]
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

#[cfg(feature = "video")]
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

#[cfg(feature = "video")]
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
