//! Recursive scan of a folder tree for the "All photos" view.
//!
//! Directories are handed out to worker threads through a shared stack. Skip rules match
//! [`crate::scan::scan_folder`] (hidden entries, symlinks, non-regular files, unsupported
//! extensions) plus folders holding a `.nomedia` file and folders named `node_modules` or
//! `__pycache__`. The root folder itself is never skipped by name or by `.nomedia`, because the
//! user opened it explicitly.

use std::cmp::Ordering;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering as AtomicOrdering};
use std::sync::{Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant, UNIX_EPOCH};

use crate::error::{CoreError, CoreResult};
use crate::model::{ImageKind, SortDirection, SortKey, SortOptions};
use crate::scan::{canonicalize_directory, natural_name_order};

const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
const NOMEDIA: &str = ".nomedia";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeOptions {
    pub max_images: usize,
    pub max_dirs: usize,
    pub threads: usize,
}

impl Default for TreeOptions {
    fn default() -> Self {
        let threads = thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(2)
            .clamp(2, 8);
        Self {
            max_images: 200_000,
            max_dirs: 50_000,
            threads,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TreeSort {
    pub sort: SortOptions,
    pub group_by_folder: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeImage {
    /// Index into [`TreeListing::dirs`]; stable for the listing's life.
    pub dir: u32,
    pub name: String,
    pub size: u64,
    pub modified_at_ms: u64,
    pub kind: ImageKind,
    pub date_taken_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeListing {
    /// Canonical root.
    pub root: PathBuf,
    /// Relative to `root`, '/'-separated; "" is the root. Append-only.
    pub dirs: Vec<String>,
    pub images: Vec<TreeImage>,
    pub truncated: bool,
    /// Unreadable directories, or entries with a non-UTF-8 name.
    pub skipped_dirs: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TreeProgress {
    pub dirs: usize,
    pub images: usize,
}

struct State {
    /// Directories waiting to be read: (dir id, absolute path).
    stack: Vec<(u32, PathBuf)>,
    /// Workers currently reading a directory.
    active: usize,
    dirs: Vec<String>,
    done: bool,
}

struct Shared<'a> {
    options: &'a TreeOptions,
    cancel: &'a AtomicBool,
    progress: &'a (dyn Fn(TreeProgress) + Sync),
    state: Mutex<State>,
    wake: Condvar,
    images: AtomicUsize,
    truncated: AtomicBool,
    skipped: AtomicUsize,
    last_progress: Mutex<Instant>,
}

impl Shared<'_> {
    fn finish(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.done = true;
        }
        self.wake.notify_all();
    }

    fn report_progress(&self) {
        let Ok(mut last) = self.last_progress.try_lock() else {
            return;
        };
        if last.elapsed() < PROGRESS_INTERVAL {
            return;
        }
        *last = Instant::now();
        drop(last);
        let dirs = self.state.lock().map(|s| s.dirs.len()).unwrap_or(0);
        (self.progress)(TreeProgress {
            dirs,
            images: self.images.load(AtomicOrdering::Relaxed),
        });
    }
}

/// Walk `root` with `options.threads` threads. Order of `images` is unspecified.
/// Returns `Err(CoreError::Cancelled)` when `cancel` is set. Calls `progress` at most every
/// 100 ms.
pub fn scan_tree(
    root: &Path,
    options: &TreeOptions,
    cancel: &AtomicBool,
    progress: &(dyn Fn(TreeProgress) + Sync),
) -> CoreResult<TreeListing> {
    let canonical = canonicalize_directory(root)?;
    if cancel.load(AtomicOrdering::Relaxed) {
        return Err(CoreError::Cancelled);
    }

    let shared = Shared {
        options,
        cancel,
        progress,
        state: Mutex::new(State {
            stack: vec![(0, canonical.clone())],
            active: 0,
            dirs: vec![String::new()],
            done: false,
        }),
        wake: Condvar::new(),
        images: AtomicUsize::new(0),
        truncated: AtomicBool::new(false),
        skipped: AtomicUsize::new(0),
        last_progress: Mutex::new(Instant::now()),
    };

    let threads = options.threads.max(1);
    let mut images: Vec<TreeImage> = Vec::new();
    let mut panicked = false;
    thread::scope(|scope| {
        let handles: Vec<_> = (0..threads)
            .map(|_| scope.spawn(|| worker(&shared)))
            .collect();
        for handle in handles {
            match handle.join() {
                Ok(mut part) => {
                    if images.is_empty() {
                        images = part;
                    } else {
                        images.append(&mut part);
                    }
                }
                Err(_) => panicked = true,
            }
        }
    });

    if panicked {
        return Err(CoreError::Internal("tree scan worker panicked".into()));
    }
    if cancel.load(AtomicOrdering::Relaxed) {
        return Err(CoreError::Cancelled);
    }

    let state = shared
        .state
        .into_inner()
        .map_err(|_| CoreError::Internal("tree scan state poisoned".into()))?;
    Ok(TreeListing {
        root: canonical,
        dirs: state.dirs,
        images,
        truncated: shared.truncated.load(AtomicOrdering::Relaxed),
        skipped_dirs: shared.skipped.load(AtomicOrdering::Relaxed) as u32,
    })
}

fn worker(shared: &Shared<'_>) -> Vec<TreeImage> {
    let mut found = Vec::new();
    loop {
        let (id, path) = {
            let Ok(mut state) = shared.state.lock() else {
                return found;
            };
            loop {
                if state.done {
                    return found;
                }
                if shared.cancel.load(AtomicOrdering::Relaxed) {
                    drop(state);
                    shared.finish();
                    return found;
                }
                if let Some(item) = state.stack.pop() {
                    state.active += 1;
                    break item;
                }
                if state.active == 0 {
                    state.done = true;
                    shared.wake.notify_all();
                    return found;
                }
                // Wake periodically so a cancel is noticed even while others are busy.
                state = match shared.wake.wait_timeout(state, PROGRESS_INTERVAL) {
                    Ok((state, _)) => state,
                    Err(_) => return found,
                };
            }
        };

        let (images, subdirs) = read_one_dir(shared, &path, id);

        let mut stop = false;
        let reserved = reserve_images(shared, images.len());
        if reserved < images.len() {
            stop = true;
        }
        found.extend(images.into_iter().take(reserved));

        if let Ok(mut state) = shared.state.lock() {
            if !stop {
                let parent_rel = state.dirs[id as usize].clone();
                for (name, child_path) in subdirs {
                    if state.dirs.len() >= shared.options.max_dirs {
                        shared.truncated.store(true, AtomicOrdering::Relaxed);
                        break;
                    }
                    let rel = if parent_rel.is_empty() {
                        name
                    } else {
                        format!("{parent_rel}/{name}")
                    };
                    let child_id = state.dirs.len() as u32;
                    state.dirs.push(rel);
                    state.stack.push((child_id, child_path));
                }
            }
            state.active -= 1;
            if stop {
                state.done = true;
            }
        }
        shared.wake.notify_all();
        shared.report_progress();
    }
}

/// Reserve room for `wanted` images under `max_images`; returns how many may be kept.
fn reserve_images(shared: &Shared<'_>, wanted: usize) -> usize {
    if wanted == 0 {
        return 0;
    }
    let previous = shared.images.fetch_add(wanted, AtomicOrdering::Relaxed);
    let max = shared.options.max_images;
    if previous + wanted > max {
        shared.truncated.store(true, AtomicOrdering::Relaxed);
        shared.images.store(max, AtomicOrdering::Relaxed);
        return max.saturating_sub(previous);
    }
    wanted
}

type SubDirs = Vec<(String, PathBuf)>;

/// Read one directory: the supported images it holds and the subdirectories worth visiting.
/// A folder holding `.nomedia` yields nothing, and its subtree is not visited.
fn read_one_dir(shared: &Shared<'_>, path: &Path, id: u32) -> (Vec<TreeImage>, SubDirs) {
    let is_root = id == 0;
    let Ok(entries) = fs::read_dir(path) else {
        if !is_root {
            shared.skipped.fetch_add(1, AtomicOrdering::Relaxed);
        }
        return (Vec::new(), Vec::new());
    };

    let mut images = Vec::new();
    let mut subdirs = Vec::new();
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
        let Some(name) = file_name.to_str() else {
            if file_type.is_dir() || file_type.is_file() {
                shared.skipped.fetch_add(1, AtomicOrdering::Relaxed);
            }
            continue;
        };
        if name.starts_with('.') {
            if !is_root && file_type.is_file() && name == NOMEDIA {
                return (Vec::new(), Vec::new());
            }
            continue;
        }

        if file_type.is_dir() {
            if name != "node_modules" && name != "__pycache__" {
                subdirs.push((name.to_owned(), entry.path()));
            }
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let Some(kind) = Path::new(name)
            .extension()
            .and_then(|extension| extension.to_str())
            .and_then(ImageKind::from_extension)
        else {
            continue;
        };
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let modified_at_ms = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0);
        images.push(TreeImage {
            dir: id,
            name: name.to_owned(),
            size: metadata.len(),
            modified_at_ms,
            kind,
            date_taken_ms: None,
        });
    }
    (images, subdirs)
}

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

fn relative_path(dirs: &[String], image: &TreeImage) -> String {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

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
        let error = scan_tree(temp.path(), &TreeOptions::default(), &cancel, &|_| {})
            .expect_err("cancelled");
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
        let image =
            |dir: u32, name: &str, size: u64, modified: u64, taken: Option<i64>| TreeImage {
                dir,
                name: name.into(),
                size,
                modified_at_ms: modified,
                kind: ImageKind::Jpeg,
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
}
