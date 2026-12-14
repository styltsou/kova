//! Live updates: which directories a set of changed paths affects, and the delta that brings
//! a listing up to date.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicUsize;

use super::sort::{sort_tree, tree_image_path};
use super::types::{TreeDelta, TreeImage, TreeInsert, TreeListing, TreeOptions, TreeSort};
use super::walk::{NOMEDIA, read_one_dir, skipped_dir_name};

/// Bring `listing`, already ordered by `sort`, up to date after `changed_paths` (absolute,
/// under the root) changed. Only the parents of changed files are re-read; a changed directory,
/// a new one, or one whose `.nomedia` changed is re-read with everything under it. The root
/// path itself stands for the whole tree.
pub fn apply_changes(
    listing: &mut TreeListing,
    sort: TreeSort,
    changed_paths: &[PathBuf],
    options: &TreeOptions,
) -> TreeDelta {
    let mut ids: HashMap<String, u32> = listing.dirs.iter().cloned().zip(0u32..).collect();
    let (deep, shallow) =
        classify_changes(&listing.root, &ids, changed_paths, options.include_hidden);

    let mut rescan = Rescan {
        root: &listing.root,
        dirs: &mut listing.dirs,
        ids: &mut ids,
        max_dirs: options.max_dirs,
        include_hidden: options.include_hidden,
        visited: HashSet::new(),
        found: Vec::new(),
        skipped: AtomicUsize::new(0),
        truncated: false,
        delta_dirs: Vec::new(),
    };
    for rel in &deep {
        if dir_is_visible(rescan.root, rel, options.include_hidden) {
            rescan.walk(rel.clone());
        }
    }
    for rel in shallow {
        if has_ancestor_in(&deep, &rel) || !rescan.visited.insert(rel.clone()) {
            continue;
        }
        for child in rescan.read(&rel) {
            if !rescan.ids.contains_key(&child) {
                rescan.walk(child);
            }
        }
    }
    let Rescan {
        visited,
        found,
        truncated,
        delta_dirs,
        ..
    } = rescan;
    listing.truncated |= truncated;

    // Only images of re-read directories, or of ones under a vanished subtree, can differ.
    let affected: Vec<bool> = listing
        .dirs
        .iter()
        .map(|rel| visited.contains(rel) || has_ancestor_in(&deep, rel))
        .collect();

    let old: HashMap<(u32, &str), usize> = listing
        .images
        .iter()
        .enumerate()
        .filter(|(_, image)| affected[image.dir as usize])
        .map(|(index, image)| ((image.dir, image.name.as_str()), index))
        .collect();
    let mut unchanged = HashSet::new();
    let mut fresh = Vec::new();
    for image in found {
        match old.get(&(image.dir, image.name.as_str())) {
            Some(&index) if same_file(&listing.images[index], &image) => {
                unchanged.insert(index);
            }
            _ => fresh.push(image),
        }
    }
    let gone: HashSet<usize> = old
        .into_values()
        .filter(|index| !unchanged.contains(index))
        .collect();

    let mut delta = TreeDelta {
        dirs: delta_dirs,
        ..TreeDelta::default()
    };
    let room = options
        .max_images
        .saturating_sub(listing.images.len() - gone.len());
    if fresh.len() > room {
        fresh.truncate(room);
        listing.truncated = true;
    }
    if gone.is_empty() && fresh.is_empty() {
        return delta;
    }
    delta.removed = listing
        .images
        .iter()
        .enumerate()
        .filter(|(index, _)| gone.contains(index))
        .map(|(_, image)| tree_image_path(listing, image))
        .collect();
    let mut index = 0;
    listing.images.retain(|_| {
        index += 1;
        !gone.contains(&(index - 1))
    });
    let added: HashSet<(u32, String)> = fresh
        .iter()
        .map(|image| (image.dir, image.name.clone()))
        .collect();
    listing.images.append(&mut fresh);
    // The order is total, so rows that stayed keep their relative order.
    sort_tree(listing, sort);

    if added.is_empty() {
        return delta;
    }
    let mut anchor: Option<&TreeImage> = None;
    let mut open = false;
    for image in &listing.images {
        if added.contains(&(image.dir, image.name.clone())) {
            if !open {
                delta.inserted.push(TreeInsert {
                    after: anchor.map(|anchor| tree_image_path(listing, anchor)),
                    images: Vec::new(),
                });
                open = true;
            }
            if let Some(insert) = delta.inserted.last_mut() {
                insert.images.push(image.clone());
            }
        } else {
            anchor = Some(image);
            open = false;
        }
    }
    delta
}

fn same_file(old: &TreeImage, new: &TreeImage) -> bool {
    old.size == new.size && old.modified_at_ms == new.modified_at_ms && old.kind == new.kind
}

/// Split changed paths into directories to re-read with their subtrees, and directories to
/// re-read alone. Both are relative to the root.
fn classify_changes(
    root: &Path,
    ids: &HashMap<String, u32>,
    changed_paths: &[PathBuf],
    include_hidden: bool,
) -> (HashSet<String>, HashSet<String>) {
    let mut deep = HashSet::new();
    let mut shallow = HashSet::new();
    for path in changed_paths {
        let Ok(relative) = path.strip_prefix(root) else {
            continue;
        };
        if relative.as_os_str().is_empty() {
            deep.insert(String::new());
            continue;
        }
        let parent = relative.parent().and_then(Path::to_str);
        let (Some(parent), Some(name)) = (parent, path.file_name().and_then(|name| name.to_str()))
        else {
            continue;
        };
        if parent
            .split('/')
            .any(|part| !part.is_empty() && skipped_dir_name(part, include_hidden))
        {
            continue;
        }
        if name == NOMEDIA {
            deep.insert(parent.to_owned());
            continue;
        }
        if !include_hidden && name.starts_with('.') {
            continue;
        }
        let rel = join_rel(parent, name);
        let is_dir = fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_dir());
        if is_dir || ids.contains_key(&rel) {
            deep.insert(rel);
        } else {
            shallow.insert(parent.to_owned());
        }
    }
    // A parent that is gone, hidden or not yet known is handled as a whole subtree.
    shallow.retain(|rel| {
        let alone = ids.contains_key(rel) && dir_is_visible(root, rel, include_hidden);
        if !alone {
            deep.insert(rel.clone());
        }
        alone
    });
    let all = deep.clone();
    deep.retain(|rel| rel.is_empty() || !has_ancestor_in(&all, parent_rel(rel)));
    (deep, shallow)
}

fn join_rel(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_owned()
    } else {
        format!("{parent}/{name}")
    }
}

fn parent_rel(rel: &str) -> &str {
    rel.rsplit_once('/').map_or("", |(parent, _)| parent)
}

/// Whether `rel` or one of its ancestors (the root included) is in `set`.
fn has_ancestor_in(set: &HashSet<String>, mut rel: &str) -> bool {
    loop {
        if set.contains(rel) {
            return true;
        }
        if rel.is_empty() {
            return false;
        }
        rel = parent_rel(rel);
    }
}

/// Whether a scan of the tree would visit `rel` and list its images.
fn dir_is_visible(root: &Path, rel: &str, include_hidden: bool) -> bool {
    let mut path = root.to_path_buf();
    if rel.is_empty() {
        return path.is_dir();
    }
    rel.split('/').all(|part| {
        path.push(part);
        !skipped_dir_name(part, include_hidden)
            && fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.is_dir())
            && !fs::symlink_metadata(path.join(NOMEDIA)).is_ok_and(|metadata| metadata.is_file())
    })
}

/// The single-threaded re-read behind [`apply_changes`].
struct Rescan<'a> {
    root: &'a Path,
    dirs: &'a mut Vec<String>,
    ids: &'a mut HashMap<String, u32>,
    max_dirs: usize,
    include_hidden: bool,
    visited: HashSet<String>,
    found: Vec<TreeImage>,
    skipped: AtomicUsize,
    truncated: bool,
    delta_dirs: Vec<String>,
}

impl Rescan<'_> {
    /// Read one directory, registering it if new; returns its subdirectories.
    fn read(&mut self, rel: &str) -> Vec<String> {
        let id = match self.ids.get(rel) {
            Some(&id) => id,
            None if self.dirs.len() >= self.max_dirs => {
                self.truncated = true;
                return Vec::new();
            }
            None => {
                let id = self.dirs.len() as u32;
                self.dirs.push(rel.to_owned());
                self.delta_dirs.push(rel.to_owned());
                self.ids.insert(rel.to_owned(), id);
                id
            }
        };
        let path = if rel.is_empty() {
            self.root.to_path_buf()
        } else {
            self.root.join(rel)
        };
        let (mut images, subdirs) = read_one_dir(&self.skipped, &path, id, self.include_hidden);
        self.found.append(&mut images);
        subdirs
            .into_iter()
            .map(|(name, _)| join_rel(rel, &name))
            .collect()
    }

    fn walk(&mut self, rel: String) {
        let mut stack = vec![rel];
        while let Some(rel) = stack.pop() {
            if self.visited.insert(rel.clone()) {
                stack.extend(self.read(&rel));
            }
        }
    }
}
