//! `tree_bench make <empty-dir> <dirs> <photos-per-dir>` builds a nested tree of empty `.jpg`
//! files; `tree_bench walk <dir>` times scanning and sorting it with 1, 4 and 8 threads.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use gallery_core::{
    SortDirection, SortKey, SortOptions, TreeOptions, TreeSort, scan_tree, sort_tree,
};

const FANOUT: usize = 8;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["make", dir, dirs, photos] => match (dirs.parse(), photos.parse()) {
            (Ok(dirs), Ok(photos)) => make(Path::new(dir), dirs, photos),
            _ => Err("dirs and photos-per-dir must be numbers".into()),
        },
        ["walk", dir] => walk(Path::new(dir)),
        _ => Err("usage: tree_bench make <empty-dir> <dirs> <photos-per-dir> | walk <dir>".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

fn make(root: &Path, dirs: usize, photos: usize) -> Result<(), String> {
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let non_empty = fs::read_dir(root)
        .map_err(|e| e.to_string())?
        .next()
        .is_some();
    if non_empty {
        return Err("refusing to use a non-empty directory".into());
    }
    for index in 0..dirs {
        // Directory `index` is the child of `(index - 1) / FANOUT`, so the tree is FANOUT-ary.
        let mut chain = vec![index];
        let mut current = index;
        while current > 0 {
            current = (current - 1) / FANOUT;
            chain.push(current);
        }
        let mut path: PathBuf = root.to_path_buf();
        for id in chain.iter().rev().skip(1) {
            path.push(format!("d{id}"));
        }
        fs::create_dir_all(&path).map_err(|e| e.to_string())?;
        for photo in 0..photos {
            fs::write(path.join(format!("IMG_{photo:04}.jpg")), b"").map_err(|e| e.to_string())?;
        }
    }
    println!(
        "made {dirs} dirs x {photos} photos = {} files",
        dirs * photos
    );
    Ok(())
}

fn walk(root: &Path) -> Result<(), String> {
    for threads in [1, 4, 8] {
        let options = TreeOptions {
            max_images: usize::MAX,
            max_dirs: usize::MAX,
            threads,
            include_hidden: false,
        };
        let started = Instant::now();
        let mut listing = scan_tree(root, &options, &AtomicBool::new(false), &|_| {})
            .map_err(|e| e.to_string())?;
        let scan = started.elapsed();

        let started = Instant::now();
        sort_tree(
            &mut listing,
            TreeSort {
                sort: SortOptions {
                    key: SortKey::Name,
                    direction: SortDirection::Ascending,
                },
                group_by_folder: true,
            },
        );
        let sort = started.elapsed();
        println!(
            "threads={threads}: {} images in {} dirs, scan {scan:?}, sort {sort:?}",
            listing.images.len(),
            listing.dirs.len()
        );
    }
    Ok(())
}
