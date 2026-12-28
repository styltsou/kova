use super::*;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use crate::error::CoreError;
use crate::model::{MediaKind, SortDirection, SortKey, SortOptions};
use crate::tree::sort::relative_path;

fn touch(root: &Path, relative: &str) {
    let path = root.join(relative);
    fs::create_dir_all(path.parent().expect("parent")).expect("dirs");
    fs::write(path, b"x").expect("file");
}

fn scan(root: &Path, options: &TreeOptions) -> TreeListing {
    scan_tree(root, options, &AtomicBool::new(false), &|_| {}).expect("scan")
}

fn relative_names(listing: &TreeListing) -> Vec<String> {
    listing
        .images
        .iter()
        .map(|image| relative_path(&listing.dirs, image))
        .collect()
}

fn sorted_names(
    listing: &mut TreeListing,
    key: SortKey,
    dir: SortDirection,
    group: bool,
) -> Vec<String> {
    sort_tree(
        listing,
        TreeSort {
            sort: SortOptions {
                key,
                direction: dir,
            },
            group_by_folder: group,
        },
    );
    relative_names(listing)
}

#[cfg(feature = "video")]
#[test]
fn lists_videos_in_the_tree() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path();
    touch(root, "a/clip.MP4");
    touch(root, "a/b/take.mkv");
    touch(root, "photo.jpg");

    let listing = scan(root, &TreeOptions::default());
    let mut names = relative_names(&listing);
    names.sort();
    assert_eq!(names, ["a/b/take.mkv", "a/clip.MP4", "photo.jpg"]);
}

#[test]
fn walks_nested_folders_to_depth_five() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path();
    touch(root, "top.jpg");
    touch(root, "a/one.png");
    touch(root, "a/b/c/d/e/deep.JPG");
    touch(root, "a/b/two.webp");

    let listing = scan(root, &TreeOptions::default());
    let mut names = relative_names(&listing);
    names.sort();
    assert_eq!(
        names,
        ["a/b/c/d/e/deep.JPG", "a/b/two.webp", "a/one.png", "top.jpg"]
    );
    assert_eq!(listing.dirs[0], "");
    assert!(listing.dirs.contains(&"a/b/c/d/e".to_owned()));
    assert!(!listing.truncated);
    assert_eq!(listing.skipped_dirs, 0);
}

#[test]
fn applies_the_skip_rules() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path();
    touch(root, "keep.jpg");
    touch(root, "notes.txt");
    touch(root, ".hidden.jpg");
    touch(root, ".hidden-dir/x.jpg");
    touch(root, "node_modules/x.jpg");
    touch(root, "__pycache__/x.jpg");
    touch(root, "private/x.jpg");
    touch(root, "private/.nomedia");
    touch(root, "private/inner/y.jpg");
    touch(root, "ok/z.jpg");
    std::os::unix::fs::symlink(root.join("ok"), root.join("link-dir")).expect("symlink");
    std::os::unix::fs::symlink(root.join("keep.jpg"), root.join("link.jpg")).expect("symlink");

    let listing = scan(root, &TreeOptions::default());
    let mut names = relative_names(&listing);
    names.sort();
    assert_eq!(names, ["keep.jpg", "ok/z.jpg"]);
}

#[test]
fn showing_hidden_walks_dot_names_but_keeps_the_other_skips() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path();
    touch(root, "keep.jpg");
    touch(root, ".hidden.jpg");
    touch(root, ".hidden-dir/x.jpg");
    touch(root, ".git/objects/pack.jpg");
    touch(root, "node_modules/x.jpg");
    touch(root, "__pycache__/x.jpg");
    touch(root, "private/x.jpg");
    touch(root, "private/.nomedia");
    touch(root, "private/inner/y.jpg");

    let listing = scan(
        root,
        &TreeOptions {
            include_hidden: true,
            ..TreeOptions::default()
        },
    );
    let mut names = relative_names(&listing);
    names.sort();
    assert_eq!(
        names,
        [
            ".git/objects/pack.jpg",
            ".hidden-dir/x.jpg",
            ".hidden.jpg",
            "keep.jpg"
        ]
    );
}

#[test]
fn live_updates_see_hidden_files_when_enabled() {
    let temp = tempfile::tempdir().expect("tempdir");
    touch(temp.path(), "a.jpg");
    touch(temp.path(), ".keep/b.jpg");
    let options = TreeOptions {
        include_hidden: true,
        ..TreeOptions::default()
    };
    let mut listing = scan(temp.path(), &options);
    sort_tree(&mut listing, by_name_grouped());
    let root = listing.root.clone();

    touch(&root, ".keep/c.jpg");
    let delta = apply_changes(
        &mut listing,
        by_name_grouped(),
        &[root.join(".keep/c.jpg")],
        &options,
    );

    assert_eq!(delta.rows(), 1);
    let names = relative_names(&listing);
    assert!(names.contains(&".keep/c.jpg".to_owned()));
    // A hidden path is ignored while hidden entries are off.
    let mut off = scan(&root, &TreeOptions::default());
    sort_tree(&mut off, by_name_grouped());
    touch(&root, ".keep/d.jpg");
    assert!(
        apply_changes(
            &mut off,
            by_name_grouped(),
            &[root.join(".keep/d.jpg")],
            &TreeOptions::default()
        )
        .is_empty()
    );
}

#[test]
fn a_symlink_loop_does_not_hang() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path();
    touch(root, "a/one.jpg");
    std::os::unix::fs::symlink(root, root.join("a/loop")).expect("symlink");

    let listing = scan(root, &TreeOptions::default());
    assert_eq!(listing.images.len(), 1);
}

#[test]
fn caps_set_truncated() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path();
    for dir in 0..5 {
        for file in 0..4 {
            touch(root, &format!("d{dir}/{file}.jpg"));
        }
    }

    let images = scan(
        root,
        &TreeOptions {
            max_images: 7,
            ..TreeOptions::default()
        },
    );
    assert!(images.truncated);
    assert_eq!(images.images.len(), 7);

    let dirs = scan(
        root,
        &TreeOptions {
            max_dirs: 3,
            ..TreeOptions::default()
        },
    );
    assert!(dirs.truncated);
    assert_eq!(dirs.dirs.len(), 3);
}

#[test]
fn cancel_returns_cancelled() {
    let temp = tempfile::tempdir().expect("tempdir");
    touch(temp.path(), "a.jpg");
    let cancel = AtomicBool::new(true);
    let error =
        scan_tree(temp.path(), &TreeOptions::default(), &cancel, &|_| {}).expect_err("cancelled");
    assert!(matches!(error, CoreError::Cancelled));
}

#[test]
fn missing_root_is_an_error() {
    let temp = tempfile::tempdir().expect("tempdir");
    let result = scan_tree(
        &temp.path().join("gone"),
        &TreeOptions::default(),
        &AtomicBool::new(false),
        &|_| {},
    );
    assert!(result.is_err());
}

#[test]
fn one_and_many_threads_find_the_same_images() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path();
    for dir in 0..20 {
        touch(root, &format!("d{dir}/s/a.jpg"));
        touch(root, &format!("d{dir}/b.png"));
    }
    let names = |threads| {
        let mut names = relative_names(&scan(
            root,
            &TreeOptions {
                threads,
                ..TreeOptions::default()
            },
        ));
        names.sort();
        names
    };
    assert_eq!(names(1), names(8));
    assert_eq!(names(1).len(), 40);
}

fn fixture() -> TreeListing {
    let image = |dir: u32, name: &str, size: u64, modified: u64, taken: Option<i64>| TreeImage {
        dir,
        name: name.into(),
        size,
        modified_at_ms: modified,
        kind: MediaKind::Jpeg,
        date_taken_ms: taken,
    };
    TreeListing {
        root: PathBuf::from("/root"),
        // Ids deliberately not in A-Z order.
        dirs: vec!["".into(), "zeta".into(), "alpha".into(), "alpha/sub".into()],
        images: vec![
            image(1, "a.jpg", 5, 30, None),
            image(0, "b.jpg", 1, 20, Some(5)),
            image(2, "c.jpg", 3, 10, None),
            image(3, "a.jpg", 3, 10, Some(40)),
            image(2, "a.jpg", 9, 30, None),
            image(0, "a.jpg", 1, 20, Some(5)),
        ],
        truncated: false,
        skipped_dirs: 0,
    }
}

#[test]
fn grouped_order_follows_path_then_key_for_every_key() {
    use SortDirection::*;
    use SortKey::*;
    let mut listing = fixture();
    assert_eq!(
        sorted_names(&mut listing, Name, Ascending, true),
        [
            "a.jpg",
            "b.jpg",
            "alpha/a.jpg",
            "alpha/c.jpg",
            "alpha/sub/a.jpg",
            "zeta/a.jpg"
        ]
    );
    assert_eq!(
        sorted_names(&mut listing, Name, Descending, true),
        [
            "b.jpg",
            "a.jpg",
            "alpha/c.jpg",
            "alpha/a.jpg",
            "alpha/sub/a.jpg",
            "zeta/a.jpg"
        ]
    );
    // Size ties (a.jpg/b.jpg at 1, alpha/c.jpg vs none) fall back to name.
    assert_eq!(
        sorted_names(&mut listing, Size, Ascending, true),
        [
            "a.jpg",
            "b.jpg",
            "alpha/c.jpg",
            "alpha/a.jpg",
            "alpha/sub/a.jpg",
            "zeta/a.jpg"
        ]
    );
    assert_eq!(
        sorted_names(&mut listing, Modified, Descending, true),
        [
            "a.jpg",
            "b.jpg",
            "alpha/a.jpg",
            "alpha/c.jpg",
            "alpha/sub/a.jpg",
            "zeta/a.jpg"
        ]
    );
    assert_eq!(
        sorted_names(&mut listing, DateTaken, Ascending, true),
        [
            "a.jpg",
            "b.jpg",
            "alpha/c.jpg",
            "alpha/a.jpg",
            "alpha/sub/a.jpg",
            "zeta/a.jpg"
        ]
    );
}

#[test]
fn ungrouped_order_follows_the_key_with_path_ties() {
    use SortDirection::*;
    use SortKey::*;
    let mut listing = fixture();
    assert_eq!(
        sorted_names(&mut listing, Name, Ascending, false),
        [
            "a.jpg",
            "alpha/a.jpg",
            "alpha/sub/a.jpg",
            "zeta/a.jpg",
            "b.jpg",
            "alpha/c.jpg"
        ]
    );
    assert_eq!(
        sorted_names(&mut listing, Size, Ascending, false),
        [
            "a.jpg",
            "b.jpg",
            "alpha/c.jpg",
            "alpha/sub/a.jpg",
            "zeta/a.jpg",
            "alpha/a.jpg"
        ]
    );
    // Date taken: 5, 5 (taken), 10 (c, modified), 30 (zeta), 30 (alpha/a), 40 (sub).
    assert_eq!(
        sorted_names(&mut listing, DateTaken, Ascending, false),
        [
            "a.jpg",
            "b.jpg",
            "alpha/c.jpg",
            "alpha/a.jpg",
            "zeta/a.jpg",
            "alpha/sub/a.jpg"
        ]
    );
    assert_eq!(
        sorted_names(&mut listing, Modified, Ascending, false),
        [
            "alpha/c.jpg",
            "alpha/sub/a.jpg",
            "a.jpg",
            "b.jpg",
            "alpha/a.jpg",
            "zeta/a.jpg"
        ]
    );
}

#[test]
fn sorting_is_deterministic_and_keeps_dir_ids() {
    let mut first = fixture();
    let mut second = fixture();
    second.images.reverse();
    let sort = TreeSort {
        sort: SortOptions::default(),
        group_by_folder: true,
    };
    sort_tree(&mut first, sort);
    sort_tree(&mut second, sort);
    assert_eq!(first.images, second.images);
    assert_eq!(first.dirs, fixture().dirs);
}

#[test]
fn tree_image_path_round_trips() {
    let temp = tempfile::tempdir().expect("tempdir");
    touch(temp.path(), "top.jpg");
    touch(temp.path(), "a/b/deep.jpg");
    let listing = scan(temp.path(), &TreeOptions::default());
    assert_eq!(listing.images.len(), 2);
    for image in &listing.images {
        let path = tree_image_path(&listing, image);
        assert!(path.is_file(), "{path:?}");
        assert_eq!(
            path.file_name().and_then(|n| n.to_str()),
            Some(image.name.as_str())
        );
    }
}

fn by_name_grouped() -> TreeSort {
    TreeSort {
        sort: SortOptions {
            key: SortKey::Name,
            direction: SortDirection::Ascending,
        },
        group_by_folder: true,
    }
}

fn paths(listing: &TreeListing) -> Vec<PathBuf> {
    listing
        .images
        .iter()
        .map(|image| tree_image_path(listing, image))
        .collect()
}

/// What the frontend does with a delta.
fn apply_delta(mut order: Vec<PathBuf>, listing: &TreeListing, delta: &TreeDelta) -> Vec<PathBuf> {
    order.retain(|path| !delta.removed.contains(path));
    for insert in &delta.inserted {
        let at = insert.after.as_ref().map_or(0, |after| {
            order.iter().position(|path| path == after).expect("anchor") + 1
        });
        let rows = insert.images.iter().map(|i| tree_image_path(listing, i));
        order.splice(at..at, rows);
    }
    order
}

/// Apply the changes, then check the delta and a fresh scan agree with the listing.
fn update(listing: &mut TreeListing, changed: &[&str]) -> TreeDelta {
    let before = paths(listing);
    let dirs_before = listing.dirs.clone();
    let changed: Vec<PathBuf> = changed.iter().map(|rel| listing.root.join(rel)).collect();
    let delta = apply_changes(
        listing,
        by_name_grouped(),
        &changed,
        &TreeOptions::default(),
    );
    assert_eq!(apply_delta(before, listing, &delta), paths(listing));
    assert_eq!(listing.dirs, [dirs_before, delta.dirs.clone()].concat());
    let mut fresh = scan(&listing.root, &TreeOptions::default());
    sort_tree(&mut fresh, by_name_grouped());
    assert_eq!(paths(&fresh), paths(listing));
    delta
}

fn sorted_scan(root: &Path) -> TreeListing {
    let mut listing = scan(root, &TreeOptions::default());
    sort_tree(&mut listing, by_name_grouped());
    listing
}

#[test]
fn changes_to_a_deep_photo_are_applied() {
    let temp = tempfile::tempdir().expect("tempdir");
    for file in [
        "a.jpg",
        "x/y/z/b.jpg",
        "x/y/z/d.jpg",
        "x/y/z/deeper/e.jpg",
        "z.jpg",
    ] {
        touch(temp.path(), file);
    }
    let mut listing = sorted_scan(temp.path());
    let root = listing.root.clone();

    touch(&root, "x/y/z/c.jpg");
    touch(&root, "0.jpg");
    let delta = update(&mut listing, &["x/y/z/c.jpg", "0.jpg"]);
    assert_eq!(delta.rows(), 2);
    assert_eq!(delta.inserted[0].after, None);

    fs::write(root.join("x/y/z/b.jpg"), b"longer").expect("modify");
    let delta = update(&mut listing, &["x/y/z/b.jpg"]);
    assert_eq!(delta.removed, [root.join("x/y/z/b.jpg")]);
    assert_eq!(delta.rows(), 2);

    fs::remove_file(root.join("x/y/z/d.jpg")).expect("remove");
    let delta = update(&mut listing, &["x/y/z/d.jpg"]);
    assert_eq!(delta.removed, [root.join("x/y/z/d.jpg")]);
    assert_eq!(delta.rows(), 1);

    assert!(update(&mut listing, &["x/y/z/b.jpg", ".hidden"]).is_empty());
}

#[test]
fn whole_subfolders_come_and_go() {
    let temp = tempfile::tempdir().expect("tempdir");
    touch(temp.path(), "a.jpg");
    touch(temp.path(), "m/keep.jpg");
    let mut listing = sorted_scan(temp.path());
    let root = listing.root.clone();

    touch(&root, "m/new/one.jpg");
    touch(&root, "m/new/sub/two.jpg");
    touch(&root, "m/new/node_modules/no.jpg");
    // The new folder and a file inside it are reported together.
    let delta = update(&mut listing, &["m/new", "m/new/sub/two.jpg", "m/keep.jpg"]);
    assert_eq!(delta.dirs, ["m/new", "m/new/sub"]);
    assert_eq!(delta.rows(), 2);

    fs::remove_dir_all(root.join("m/new")).expect("remove");
    let delta = update(&mut listing, &["m/new/sub/two.jpg", "m/new"]);
    assert_eq!(delta.rows(), 2);
    assert!(delta.dirs.is_empty());

    // Recreated under the same name: the old dir id is reused.
    touch(&root, "m/new/sub/three.jpg");
    let delta = update(&mut listing, &["m/new"]);
    assert!(delta.dirs.is_empty());
    assert_eq!(delta.rows(), 1);

    fs::rename(root.join("m"), root.join("n")).expect("rename");
    update(&mut listing, &["m", "n"]);

    // A lost-events report names the root.
    touch(&root, "n/new/four.jpg");
    update(&mut listing, &[""]);
}

#[test]
fn nomedia_hides_and_shows_a_folder() {
    let temp = tempfile::tempdir().expect("tempdir");
    touch(temp.path(), "a.jpg");
    touch(temp.path(), "p/b.jpg");
    touch(temp.path(), "p/q/c.jpg");
    let mut listing = sorted_scan(temp.path());
    let root = listing.root.clone();

    touch(&root, "p/.nomedia");
    assert_eq!(update(&mut listing, &["p/.nomedia"]).removed.len(), 2);
    touch(&root, "p/q/d.jpg");
    assert!(update(&mut listing, &["p/q/d.jpg"]).is_empty());

    fs::remove_file(root.join("p/.nomedia")).expect("remove");
    assert_eq!(update(&mut listing, &["p/.nomedia"]).rows(), 3);
}
